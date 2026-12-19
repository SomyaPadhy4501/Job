//! Pinecone: a search index over the *questions* of each user's saved
//! answers, so a form question worded differently ("When can you start?")
//! still finds the saved one ("What is the earliest date you are available
//! to work?"). It only narrows the candidates: the model still picks which
//! saved answer fits, and the typed value is always the user's own (R-A8).
//!
//! A separate service on purpose (owner's call, 2026-12-17): Neon keeps the
//! encrypted answer bank and the job vectors; this index holds no answer and
//! nothing that names the user. Each document is
//! `{ _id: <answer row UUID>, question: <question text>, owner: <tag> }`,
//! with `owner` a one-way tag of the user id ([`owner_tag`]). The index is
//! created with integrated embedding on its `question` field, so Pinecone
//! embeds the text itself and no other AI provider is involved.
//!
//! Starter plan, free with no card: integrated embedding included (5M tokens
//! a month per model), 1M read units and 2M write units a month, AWS
//! us-east-1 only. The caller caps its own daily use below that. An API key
//! and the index host, both server-side (`PINECONE_API_KEY`,
//! `PINECONE_INDEX_HOST`); the key goes in the `Api-Key` header. Only
//! statuses and counts are logged, never questions.
//!
//! Everything here is optional: without the env, or while Pinecone is
//! failing, matching runs on word overlap alone, as before.
//!
//! Errors are [`GeminiError`]s so callers handle every provider alike.

use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::answers::normalize_question;
use crate::gemini::GeminiError;
use crate::token::{hex, sha256_parts};

/// The REST API version every request names.
pub const API_VERSION: &str = "2026-10";
/// The one namespace answers live in (users are told apart by `owner`).
pub const NAMESPACE: &str = "answers";
/// The text field the index embeds (its schema's `embed` field).
pub const FIELD: &str = "question";
/// Documents sent in one upsert request (Pinecone's cap with embedding).
pub const MAX_UPSERT: usize = 96;
/// Form questions searched per match.
pub const MAX_QUERIES: usize = 10;
/// Saved questions returned per form question.
pub const TOP_K: usize = 5;
/// Cosine similarity below which a hit is noise rather than the same
/// question in other words. Measured on the live index (llama-text-embed-v2,
/// query vs passage, 2026-12-18): real rewordings scored 0.27–0.42 ("How
/// soon can you join us?" → "earliest date available to work" 0.27), the
/// best hit for an unrelated question at most 0.23. Low on purpose: hits
/// only go first among candidates, the model still decides.
pub const MIN_SCORE: f64 = 0.25;

/// One saved question to index.
#[derive(Debug, Clone, PartialEq)]
pub struct Indexed {
    pub id: Uuid,
    pub question: String,
}

/// A saved question that came back for a form question.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub id: Uuid,
    pub score: f64,
}

#[derive(Clone)]
pub struct PineconeClient {
    host: String,
    key: String,
    http: reqwest::Client,
    /// After a failure, requests aren't sent until then (per server
    /// instance): matching uses word overlap meanwhile, at once.
    resting: Arc<Mutex<Option<Instant>>>,
}

impl fmt::Debug for PineconeClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PineconeClient")
            .field("host", &self.host)
            .field("key", &"<hidden>")
            .finish()
    }
}

/// A Pinecone index host (`answers-abc123.svc.aped-4627-b74a.pinecone.io`,
/// with or without `https://`): nothing that could send the key anywhere
/// else (no path, port, user or query). Returns the bare host.
pub fn valid_host(host: &str) -> Option<String> {
    let host = host.trim().trim_end_matches('/');
    let host = host.strip_prefix("https://").unwrap_or(host);
    let ok = host.ends_with(".pinecone.io")
        && host.len() <= 200
        && host
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-'));
    ok.then(|| host.to_owned())
}

/// The user's tag in the index: one-way, so the index never holds the user
/// id.
pub fn owner_tag(user_id: &Uuid) -> String {
    hex(&sha256_parts(&[b"answer-index/owner/v1", user_id.as_bytes()])[..16])
}

/// One answer's share of the index fingerprint ([`fingerprint`]). 32 bits,
/// so a sum over every answer (at most 300) never overflows a BIGINT counter
/// and can be kept up to date by adding and subtracting.
pub fn item_sum(id: &Uuid, question: &str) -> i64 {
    let h = sha256_parts(&[
        b"answer-index/item/v1",
        id.as_bytes(),
        normalize_question(question).as_bytes(),
    ]);
    i64::from(u32::from_be_bytes([h[0], h[1], h[2], h[3]]))
}

/// What the index should hold for a user: the sum of [`item_sum`]s. When the
/// stored sum differs, the index is rebuilt.
pub fn fingerprint(items: &[Indexed]) -> i64 {
    items.iter().map(|i| item_sum(&i.id, &i.question)).sum()
}

/// `gen` marks which rebuild wrote a document ([`PineconeClient::forget_except`]).
pub fn upsert_body(owner: &str, gen_tag: &str, items: &[Indexed]) -> Value {
    let documents: Vec<Value> = items
        .iter()
        .map(|i| {
            json!({ "_id": i.id.to_string(), FIELD: i.question, "owner": owner, "gen": gen_tag })
        })
        .collect();
    json!({ "documents": documents })
}

fn owner_filter(owner: &str) -> Value {
    json!({ "owner": { "$eq": owner } })
}

/// The owner's documents written by any other rebuild than `gen_tag`.
pub fn stale_filter(owner: &str, gen_tag: &str) -> Value {
    json!({ "$and": [owner_filter(owner), { "gen": { "$ne": gen_tag } }] })
}

/// A search for one question, only among this owner's documents.
pub fn search_body(owner: &str, question: &str) -> Value {
    json!({
        "top_k": TOP_K,
        "score_by": [{ "type": "embed", "fields": [FIELD], "query": question }],
        "filter": owner_filter(owner),
        "include_fields": [],
    })
}

/// The hits in one search reply, those under [`MIN_SCORE`] left out; `None`
/// when the reply isn't the shape asked for.
pub fn parse_hits(raw: &Value) -> Option<Vec<Hit>> {
    let mut out = Vec::new();
    for hit in raw.get("matches")?.as_array()? {
        let id = hit.get("_id")?.as_str()?.parse().ok()?;
        let score = hit.get("_score")?.as_f64()?;
        if score.is_finite() && score >= MIN_SCORE {
            out.push(Hit { id, score });
        }
    }
    Some(out)
}

fn rest_for(e: &GeminiError) -> Option<Duration> {
    match e {
        // 429: the month's free units are spent, or a burst limit.
        GeminiError::Busy(429) => Some(Duration::from_secs(3600)),
        GeminiError::Busy(_) | GeminiError::Unavailable(_) => Some(Duration::from_secs(60)),
        GeminiError::TimedOut | GeminiError::Refused(400) => None,
        // A bad key, a quota (403) or a missing index: no point asking soon.
        GeminiError::Refused(_) => Some(Duration::from_secs(600)),
        GeminiError::Blocked | GeminiError::Truncated | GeminiError::BadResponse => None,
    }
}

fn status_error(status: u16) -> GeminiError {
    match status {
        429 | 502 | 503 | 504 => GeminiError::Busy(status),
        _ => GeminiError::Refused(status),
    }
}

impl PineconeClient {
    /// `host` as [`valid_host`] returns it.
    pub fn new(host: impl Into<String>, key: impl Into<String>) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .connect_timeout(Duration::from_secs(3))
            // Pinecone never redirects; following one could leak the key.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("a TLS client");
        Self {
            host: host.into(),
            key: key.into(),
            http,
            resting: Arc::default(),
        }
    }

    /// From `PINECONE_INDEX_HOST` and `PINECONE_API_KEY`; `None` (and a log
    /// line for a bad host) when either is missing.
    pub fn from_env() -> Option<Self> {
        let host = std::env::var("PINECONE_INDEX_HOST").ok()?;
        let key = std::env::var("PINECONE_API_KEY").ok()?;
        let key = key.trim();
        if host.trim().is_empty() || key.is_empty() {
            return None;
        }
        let Some(host) = valid_host(&host) else {
            tracing::warn!(
                "PINECONE_INDEX_HOST isn't a Pinecone index host; answer search stays off"
            );
            return None;
        };
        Some(Self::new(host, key))
    }

    fn is_resting(&self) -> bool {
        let mut resting = self.resting.lock().unwrap_or_else(|e| e.into_inner());
        match *resting {
            Some(until) if until > Instant::now() => true,
            Some(_) => {
                *resting = None;
                false
            }
            None => false,
        }
    }

    fn rest(&self, e: &GeminiError) {
        if let Some(time) = rest_for(e) {
            *self.resting.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + time);
        }
    }

    /// POSTs `body` to `/namespaces/answers/documents/<action>`. An empty
    /// reply (deletes answer 202 with `{}` or nothing) is `Value::Null`.
    async fn send(
        &self,
        action: &str,
        body: &Value,
        timeout: Duration,
    ) -> Result<Value, GeminiError> {
        if self.is_resting() {
            return Err(GeminiError::Busy(429));
        }
        let sent = self
            .http
            .post(format!(
                "https://{}/namespaces/{NAMESPACE}/documents/{action}",
                self.host
            ))
            .header("Api-Key", &self.key)
            .header("X-Pinecone-Api-Version", API_VERSION)
            .timeout(timeout)
            .json(body)
            .send()
            .await;
        let result = match sent {
            Err(e) if e.is_timeout() => Err(GeminiError::TimedOut),
            Err(e) => Err(GeminiError::Unavailable(e.without_url().to_string())),
            Ok(res) if !res.status().is_success() => Err(status_error(res.status().as_u16())),
            Ok(res) => match res.bytes().await {
                Ok(b) if b.iter().all(u8::is_ascii_whitespace) => Ok(Value::Null),
                Ok(b) => serde_json::from_slice(&b).map_err(|_| GeminiError::BadResponse),
                Err(_) => Err(GeminiError::BadResponse),
            },
        };
        if let Err(e) = &result {
            tracing::warn!("pinecone {action}: {e}");
            self.rest(e);
        }
        result
    }

    /// Adds or replaces these questions under `owner`, marked `gen_tag` (an
    /// existing `_id` is replaced whole), [`MAX_UPSERT`] a request.
    pub async fn upsert(
        &self,
        owner: &str,
        gen_tag: &str,
        items: &[Indexed],
        timeout: Duration,
    ) -> Result<(), GeminiError> {
        for chunk in items.chunks(MAX_UPSERT) {
            self.send("upsert", &upsert_body(owner, gen_tag, chunk), timeout)
                .await?;
        }
        Ok(())
    }

    /// Removes the owner's documents that a rebuild marked `gen_tag` didn't
    /// write. Pinecone applies filtered deletes a moment after answering, so
    /// a rebuild upserts first and then calls this: a "delete everything"
    /// could land after the upsert and take the new documents with it.
    pub async fn forget_except(
        &self,
        owner: &str,
        gen_tag: &str,
        timeout: Duration,
    ) -> Result<(), GeminiError> {
        self.send(
            "delete",
            &json!({ "filter": stale_filter(owner, gen_tag) }),
            timeout,
        )
        .await
        .map(drop)
    }

    /// The saved questions nearest each of `questions` (the first
    /// [`MAX_QUERIES`]; any after that get none), among `owner`'s only. One
    /// request per question, all at once; any failure fails the call.
    pub async fn search(
        &self,
        owner: &str,
        questions: &[String],
        timeout: Duration,
    ) -> Result<Vec<Vec<Hit>>, GeminiError> {
        let asked = &questions[..questions.len().min(MAX_QUERIES)];
        let bodies: Vec<Value> = asked.iter().map(|q| search_body(owner, q)).collect();
        let replies = join_all(bodies.iter().map(|b| self.send("search", b, timeout))).await;
        let mut lists = Vec::with_capacity(questions.len());
        for reply in replies {
            lists.push(parse_hits(&reply?).ok_or(GeminiError::BadResponse)?);
        }
        lists.resize(questions.len(), Vec::new());
        Ok(lists)
    }

    /// Removes these documents.
    pub async fn delete(&self, ids: &[Uuid], timeout: Duration) -> Result<(), GeminiError> {
        if ids.is_empty() {
            return Ok(());
        }
        let ids: Vec<String> = ids.iter().map(Uuid::to_string).collect();
        self.send("delete", &json!({ "ids": ids }), timeout)
            .await
            .map(drop)
    }

    /// Removes every document of `owner` (an account deleted). Pinecone
    /// applies it shortly after answering.
    pub async fn forget(&self, owner: &str, timeout: Duration) -> Result<(), GeminiError> {
        self.send("delete", &json!({ "filter": owner_filter(owner) }), timeout)
            .await
            .map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        let h = "answers-abc123.svc.aped-4627-b74a.pinecone.io";
        assert_eq!(valid_host(h).as_deref(), Some(h));
        assert_eq!(valid_host(&format!("https://{h}/")).as_deref(), Some(h));
        assert!(valid_host("http://answers.pinecone.io").is_none());
        assert!(valid_host("answers.pinecone.io/x").is_none());
        assert!(valid_host("answers.pinecone.io:8443").is_none());
        assert!(valid_host("evil.com/.pinecone.io").is_none());
        assert!(valid_host("user@answers.pinecone.io").is_none());
        assert!(valid_host("pinecone.io.evil.com").is_none());
    }

    /// Against the real index, only when asked:
    /// `PINECONE_API_KEY=… PINECONE_INDEX_HOST=… cargo test -p accounts pinecone_live -- --ignored`.
    /// Writes two questions under a throwaway owner, finds one by other
    /// wording, and deletes them again.
    #[tokio::test]
    #[ignore = "calls the real Pinecone index"]
    async fn pinecone_live() {
        let index = PineconeClient::from_env().expect("PINECONE_API_KEY and PINECONE_INDEX_HOST");
        let owner = owner_tag(&Uuid::new_v4());
        let start = Indexed {
            id: Uuid::new_v4(),
            question: "What is the earliest date you are available to work?".into(),
        };
        let travel = Indexed {
            id: Uuid::new_v4(),
            question: "What % of days are you willing to travel?".into(),
        };
        let wait = Duration::from_secs(10);
        index
            .upsert(&owner, "live", &[start.clone(), travel.clone()], wait)
            .await
            .expect("upsert");
        // New documents become searchable a few seconds after the upsert.
        let mut found = Vec::new();
        for _ in 0..20 {
            found = index
                .search(&owner, &["When could you start?".into()], wait)
                .await
                .expect("search");
            if !found[0].is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        let forgot = index.forget(&owner, wait).await;
        println!("hits: {found:?}");
        assert_eq!(found[0].first().map(|h| h.id), Some(start.id), "{found:?}");
        // Nobody else's documents come back.
        let other = index
            .search(
                &owner_tag(&Uuid::new_v4()),
                &["When could you start?".into()],
                wait,
            )
            .await
            .expect("search");
        assert!(other[0].is_empty());
        forgot.expect("forget");
    }

    #[test]
    fn owner_tags_are_hex_and_stable() {
        let user = Uuid::new_v4();
        let tag = owner_tag(&user);
        assert_eq!(tag.len(), 32);
        assert!(tag.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(tag, owner_tag(&user));
        assert_ne!(tag, owner_tag(&Uuid::new_v4()));
        assert_ne!(tag, user.simple().to_string());
    }

    #[test]
    fn fingerprint_moves_by_item_sums() {
        let a = Indexed {
            id: Uuid::new_v4(),
            question: "Willing to relocate?".into(),
        };
        let b = Indexed {
            id: Uuid::new_v4(),
            question: "Earliest start date?".into(),
        };
        let both = fingerprint(&[a.clone(), b.clone()]);
        assert_eq!(both, fingerprint(&[b.clone(), a.clone()]));
        assert_eq!(
            both - item_sum(&b.id, &b.question),
            fingerprint(std::slice::from_ref(&a))
        );
        // Same question in other punctuation: same share.
        assert_eq!(
            item_sum(&a.id, &a.question),
            item_sum(&a.id, "willing to relocate")
        );
        assert_eq!(fingerprint(&[]), 0);
    }

    #[test]
    fn bodies() {
        let id = Uuid::new_v4();
        let body = upsert_body(
            "ab12",
            "g7",
            &[Indexed {
                id,
                question: "Why us?".into(),
            }],
        );
        assert_eq!(
            body,
            json!({ "documents": [{
                "_id": id.to_string(), "question": "Why us?", "owner": "ab12", "gen": "g7"
            }] })
        );
        assert_eq!(
            stale_filter("ab12", "g7"),
            json!({ "$and": [{ "owner": { "$eq": "ab12" } }, { "gen": { "$ne": "g7" } }] })
        );
        let q = search_body("ab12", "When can you start?");
        assert_eq!(q["filter"], json!({ "owner": { "$eq": "ab12" } }));
        assert_eq!(q["top_k"], TOP_K);
        assert_eq!(q["score_by"][0]["fields"], json!(["question"]));
        assert_eq!(q["score_by"][0]["query"], "When can you start?");
    }

    #[test]
    fn hits() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let reply = json!({
            "matches": [
                { "_id": a.to_string(), "_score": 0.81 },
                { "_id": b.to_string(), "_score": 0.12 },
            ],
            "namespace": "answers",
            "usage": { "read_units": 5 },
        });
        assert_eq!(
            parse_hits(&reply).unwrap(),
            vec![Hit { id: a, score: 0.81 }]
        );
        assert_eq!(parse_hits(&json!({ "matches": [] })).unwrap(), vec![]);
        // Junk ids, missing scores and other shapes are refused.
        assert!(parse_hits(&json!({ "matches": [{ "_id": "x", "_score": 1.0 }] })).is_none());
        assert!(parse_hits(&json!({ "matches": [{ "_id": a.to_string() }] })).is_none());
        assert!(parse_hits(&json!({ "error": "bad" })).is_none());
        assert!(parse_hits(&Value::Null).is_none());
    }
}
