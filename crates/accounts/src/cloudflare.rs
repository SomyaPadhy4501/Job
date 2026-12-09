//! Cloudflare Workers AI, for the resume match's embeddings
//! ([`crate::matching::semantic`]): `@cf/baai/bge-m3` by default, 1,024
//! numbers a text. Also the last fallback for the AI match review
//! ([`CloudflareClient::chat`], `crate::match_review::workers_body`). The free plan gives 10,000 "neurons" a day (about nine
//! million tokens of bge-m3) with no card, and isn't counted per text the
//! way Gemini's free embeddings are (about 100 a minute, 1,000 a day).
//!
//! One account id and API token (Workers AI read), both server-side. The
//! token goes in the `Authorization` header, never in a URL. Only statuses
//! and counts are logged, never texts.
//!
//! Errors are [`GeminiError`]s so callers handle both providers alike.

use std::collections::VecDeque;
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::gemini::GeminiError;

pub const DEFAULT_BASE: &str = "https://api.cloudflare.com";
pub const DEFAULT_MODEL: &str = "@cf/baai/bge-m3";
/// The match review's last fallback: Llama 3.3 70B, JSON mode, quick.
pub const REVIEW_MODEL: &str = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
/// The most texts one request takes.
pub const MAX_BATCH: usize = 100;
/// Characters per request, about 15,000 tokens of English: well inside
/// bge-m3's 60,000-token context even for text that takes more tokens a
/// character (German, code, links). A request Cloudflare still refuses as
/// too big is split ([`CloudflareClient::embed`]).
pub const MAX_BATCH_CHARS: usize = 60_000;
/// A single text Cloudflare refuses is sent once more cut to this.
const SHORT_TEXT_CHARS: usize = 2_000;

#[derive(Clone)]
pub struct CloudflareClient {
    base: String,
    account: String,
    token: String,
    http: reqwest::Client,
    /// After a failure, requests aren't sent until then (per server
    /// instance): the match is scored by rules meanwhile, at once.
    resting: Arc<Mutex<Option<Instant>>>,
}

impl fmt::Debug for CloudflareClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CloudflareClient")
            .field("base", &self.base)
            .field("account", &"<hidden>")
            .field("token", &"<hidden>")
            .finish()
    }
}

/// A Cloudflare account id: 32 hex digits, nothing that could change the
/// request path.
pub fn valid_account(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A Workers AI model id (`@cf/baai/bge-m3`): nothing that could change the
/// request path beyond its own segments.
pub fn valid_model(model: &str) -> bool {
    model.starts_with("@cf/")
        && model.len() <= 100
        && !model.contains("..")
        && model[4..].bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'_' | b'/')
        })
}

/// How long the client stops asking after a failure. Cloudflare's 429
/// (code 3036) means the day's free neurons are spent; it may also be the
/// per-minute limit, so an hour, not the whole day.
fn rest_for(e: &GeminiError) -> Option<Duration> {
    match e {
        GeminiError::Busy(429) => Some(Duration::from_secs(3600)),
        GeminiError::Busy(_) => Some(Duration::from_secs(60)),
        // A slow answer is the caller's time running out (the cron's share
        // of 30 s), not the account: the next request may go at once.
        GeminiError::TimedOut => None,
        GeminiError::Unavailable(_) => Some(Duration::from_secs(60)),
        // A bad request is about those texts, not the account.
        GeminiError::Refused(400) => None,
        GeminiError::Refused(_) => Some(Duration::from_secs(600)),
        GeminiError::Blocked | GeminiError::Truncated | GeminiError::BadResponse => None,
    }
}

impl CloudflareClient {
    pub fn new(
        base: impl Into<String>,
        account: impl Into<String>,
        token: impl Into<String>,
    ) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(5))
            // Cloudflare's answers are never redirects; following one could
            // send the token somewhere else.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("a TLS client");
        Self {
            base: base.into().trim_end_matches('/').to_owned(),
            account: account.into(),
            token: token.into(),
            http,
            resting: Arc::default(),
        }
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

    /// Embeds `texts` with `model`, each vector `dims` long and scaled to
    /// length 1, in the order given. Texts are sent in requests of at most
    /// [`MAX_BATCH`] texts and [`MAX_BATCH_CHARS`] characters, one after
    /// another, all within `timeout`. A request refused as bad (HTTP 400,
    /// too long for the model) is split in two and each half sent again; a
    /// single text refused is sent once more cut short. Any other failure
    /// fails the whole call.
    pub async fn embed(
        &self,
        model: &str,
        texts: &[String],
        dims: usize,
        timeout: Duration,
    ) -> Result<Vec<Vec<f32>>, GeminiError> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        if self.is_resting() {
            return Err(GeminiError::Busy(429));
        }
        let deadline = Instant::now() + timeout;
        let mut out = Vec::with_capacity(texts.len());
        let mut queue: VecDeque<&[String]> = chunks(texts).into();
        while let Some(part) = queue.pop_front() {
            let left = deadline.saturating_duration_since(Instant::now());
            if left < Duration::from_millis(500) {
                return Err(GeminiError::TimedOut);
            }
            let got = match self.run(model, part, dims, left).await {
                Err(GeminiError::Refused(400)) if part.len() > 1 => {
                    eprintln!(
                        "cloudflare: {model}: refused {} texts; sending them in halves",
                        part.len()
                    );
                    let (a, b) = part.split_at(part.len() / 2);
                    queue.push_front(b);
                    queue.push_front(a);
                    continue;
                }
                Err(GeminiError::Refused(400)) if part[0].chars().count() > SHORT_TEXT_CHARS => {
                    eprintln!("cloudflare: {model}: refused one text; sending it cut short");
                    let short = [crate::truncate_chars(&part[0], SHORT_TEXT_CHARS).to_owned()];
                    let left = deadline.saturating_duration_since(Instant::now());
                    self.run(model, &short, dims, left).await
                }
                got => got,
            };
            match got {
                Ok(vectors) => out.extend(vectors),
                Err(e) => {
                    eprintln!("cloudflare: {model}: embed: {e}");
                    self.rest(&e);
                    return Err(e);
                }
            }
        }
        eprintln!("cloudflare: {model}: embedded {}", out.len());
        Ok(out)
    }

    async fn run(
        &self,
        model: &str,
        texts: &[String],
        dims: usize,
        timeout: Duration,
    ) -> Result<Vec<Vec<f32>>, GeminiError> {
        let reply = self.post(model, &json!({ "text": texts }), timeout).await?;
        parse_embeddings(&reply, texts.len(), dims)
    }

    /// Runs a text-generation `model` on `body` (`messages`, JSON mode) and
    /// returns the answer's text. Shares the account's neurons, and its
    /// rest after a failure, with the embeddings.
    pub async fn chat(
        &self,
        model: &str,
        body: &Value,
        timeout: Duration,
    ) -> Result<String, GeminiError> {
        if self.is_resting() {
            return Err(GeminiError::Busy(429));
        }
        let reply = match self.post(model, body, timeout).await {
            Ok(reply) => reply,
            Err(e) => {
                self.rest(&e);
                return Err(e);
            }
        };
        let text = parse_chat(&reply)?;
        eprintln!("cloudflare: {model}: answered, {} chars", text.len());
        Ok(text)
    }

    /// POSTs `body` to `/ai/run/{model}`; the reply's JSON on HTTP 200.
    async fn post(
        &self,
        model: &str,
        body: &Value,
        timeout: Duration,
    ) -> Result<Value, GeminiError> {
        if !valid_model(model) {
            return Err(GeminiError::Refused(400));
        }
        let url = format!(
            "{}/client/v4/accounts/{}/ai/run/{model}",
            self.base, self.account
        );
        let res = self
            .http
            .post(url)
            .timeout(timeout)
            .bearer_auth(&self.token)
            .json(body)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    GeminiError::TimedOut
                } else {
                    GeminiError::Unavailable(e.without_url().to_string())
                }
            })?;
        let status = res.status().as_u16();
        if status != 200 {
            // Cloudflare's errors carry a numeric code (3036: out of daily
            // neurons); only that is logged.
            let code = res
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v.pointer("/errors/0/code")?.as_u64())
                .map(|c| format!(" code {c}"))
                .unwrap_or_default();
            eprintln!("cloudflare: {model}: HTTP {status}{code}");
            return Err(match status {
                429 | 503 | 504 => GeminiError::Busy(status),
                s if s >= 500 => GeminiError::Unavailable(format!("HTTP {s}")),
                s => GeminiError::Refused(s),
            });
        }
        res.json().await.map_err(|e| {
            if e.is_timeout() {
                GeminiError::TimedOut
            } else {
                GeminiError::BadResponse
            }
        })
    }
}

/// The answer of a Workers AI text-generation reply: `result.response`, a
/// string, or the object itself in JSON mode; or an OpenAI-style
/// `result.choices[0].message.content`. A cut-off answer is
/// [`GeminiError::Truncated`].
pub fn parse_chat(reply: &Value) -> Result<String, GeminiError> {
    if reply.get("success").and_then(Value::as_bool) == Some(false) {
        return Err(GeminiError::BadResponse);
    }
    let result = reply.get("result").unwrap_or(reply);
    let finish = result
        .pointer("/choices/0/finish_reason")
        .or_else(|| result.get("finish_reason"))
        .and_then(Value::as_str);
    if finish == Some("length") {
        return Err(GeminiError::Truncated);
    }
    let answer = result
        .get("response")
        .or_else(|| result.pointer("/choices/0/message/content"))
        .ok_or(GeminiError::BadResponse)?;
    let text = match answer {
        Value::String(s) => s.trim().to_owned(),
        Value::Object(_) => answer.to_string(),
        _ => return Err(GeminiError::BadResponse),
    };
    if text.is_empty() {
        return Err(GeminiError::BadResponse);
    }
    Ok(text)
}

/// `texts` split into requests: at most [`MAX_BATCH`] texts and
/// [`MAX_BATCH_CHARS`] characters each (a longer text goes alone).
fn chunks(texts: &[String]) -> Vec<&[String]> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut chars = 0;
    for (i, t) in texts.iter().enumerate() {
        let n = t.chars().count();
        if i > start && (i - start >= MAX_BATCH || chars + n > MAX_BATCH_CHARS) {
            out.push(&texts[start..i]);
            start = i;
            chars = 0;
        }
        chars += n;
    }
    out.push(&texts[start..]);
    out
}

/// The vectors of a Workers AI embedding reply, `{"result": {"data":
/// [[…], …]}}` (older replies put them in `result.response`): exactly `n`,
/// each `dims` long, finite, and scaled to length 1.
pub fn parse_embeddings(
    reply: &Value,
    n: usize,
    dims: usize,
) -> Result<Vec<Vec<f32>>, GeminiError> {
    if reply.get("success").and_then(Value::as_bool) == Some(false) {
        return Err(GeminiError::BadResponse);
    }
    let result = reply.get("result").unwrap_or(reply);
    let list = ["data", "response"]
        .iter()
        .find_map(|k| result.get(*k)?.as_array())
        .ok_or(GeminiError::BadResponse)?;
    if list.len() != n {
        return Err(GeminiError::BadResponse);
    }
    list.iter()
        .map(|e| {
            let mut v: Vec<f32> = e
                .as_array()
                .ok_or(GeminiError::BadResponse)?
                .iter()
                .map(|x| x.as_f64().map(|x| x as f32).filter(|x| x.is_finite()))
                .collect::<Option<_>>()
                .ok_or(GeminiError::BadResponse)?;
            if v.len() != dims {
                return Err(GeminiError::BadResponse);
            }
            crate::matching::semantic::normalize(&mut v);
            Ok(v)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn ids_are_checked() {
        assert!(valid_account(ACCOUNT));
        assert!(!valid_account("0123/../x"));
        assert!(!valid_account(""));
        assert!(valid_model("@cf/baai/bge-m3"));
        assert!(valid_model("@cf/baai/bge-large-en-v1.5"));
        assert!(!valid_model("@cf/../../x"));
        assert!(!valid_model("@cf/a?b"));
        assert!(!valid_model("baai/bge-m3"));
    }

    #[test]
    fn replies_are_read() {
        let reply = json!({ "success": true, "result": {
            "shape": [2, 3], "data": [[3.0, 4.0, 0.0], [0.0, 0.0, 2.0]] } });
        let got = parse_embeddings(&reply, 2, 3).unwrap();
        assert_eq!(got, vec![vec![0.6, 0.8, 0.0], vec![0.0, 0.0, 1.0]]);
        let older = json!({ "result": { "response": [[1.0, 0.0, 0.0]] } });
        assert_eq!(parse_embeddings(&older, 1, 3).unwrap().len(), 1);
        // Wrong count, wrong size, not numbers, a failure: all refused.
        assert!(parse_embeddings(&reply, 3, 3).is_err());
        assert!(parse_embeddings(&reply, 2, 4).is_err());
        let bad = json!({ "result": { "data": [["x", 1.0, 0.0]] } });
        assert!(parse_embeddings(&bad, 1, 3).is_err());
        let failed = json!({ "success": false, "result": { "data": [[1.0, 0.0, 0.0]] } });
        assert!(parse_embeddings(&failed, 1, 3).is_err());
    }

    #[test]
    fn chat_answers_are_read() {
        let text = json!({ "result": { "response": "  {\"a\":1} " } });
        assert_eq!(parse_chat(&text).unwrap(), "{\"a\":1}");
        let object = json!({ "success": true, "result": { "response": { "a": 1 } } });
        assert_eq!(parse_chat(&object).unwrap(), r#"{"a":1}"#);
        let openai = json!({ "result": { "choices": [
            { "message": { "content": "hi" }, "finish_reason": "stop" }] } });
        assert_eq!(parse_chat(&openai).unwrap(), "hi");
        let cut = json!({ "result": { "response": "{\"a\":", "finish_reason": "length" } });
        assert!(matches!(parse_chat(&cut), Err(GeminiError::Truncated)));
        assert!(parse_chat(&json!({ "result": { "response": "" } })).is_err());
        assert!(parse_chat(&json!({ "success": false })).is_err());
    }

    #[tokio::test]
    async fn chats_and_shares_the_rest_with_embeddings() {
        let (base, seen) = fake(200).await;
        let client = CloudflareClient::new(&base, ACCOUNT, "tok");
        let body = json!({ "messages": [{ "role": "user", "content": "hi" }] });
        let model = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
        let got = client.chat(model, &body, Duration::from_secs(5)).await;
        assert_eq!(got.unwrap(), r#"{"ok":true}"#);
        assert!(
            seen.lock().unwrap()[0]
                .0
                .contains("/ai/run/@cf/meta/llama-3.3-70b")
        );
        assert!(
            client
                .chat("@cf/../x", &body, Duration::from_secs(5))
                .await
                .is_err()
        );

        // Out of neurons for embeddings: no chat either, nothing sent.
        let (base, seen) = fake(429).await;
        let client = CloudflareClient::new(&base, ACCOUNT, "tok");
        let texts = vec!["a".to_owned()];
        assert!(
            client
                .embed(DEFAULT_MODEL, &texts, 3, Duration::from_secs(5))
                .await
                .is_err()
        );
        let got = client.chat(model, &body, Duration::from_secs(5)).await;
        assert!(matches!(got, Err(GeminiError::Busy(429))));
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn texts_are_split_by_count_and_size() {
        let small: Vec<String> = (0..250).map(|i| format!("t{i}")).collect();
        let sizes: Vec<usize> = chunks(&small).iter().map(|c| c.len()).collect();
        assert_eq!(sizes, [100, 100, 50]);
        let big: Vec<String> = (0..5).map(|_| "x".repeat(25_000)).collect();
        let sizes: Vec<usize> = chunks(&big).iter().map(|c| c.len()).collect();
        assert_eq!(sizes, [2, 2, 1]);
        let huge = vec!["x".repeat(200_000), "y".into()];
        let sizes: Vec<usize> = chunks(&huge).iter().map(|c| c.len()).collect();
        assert_eq!(sizes, [1, 1]);
    }

    /// A fake Workers AI that answers `status` and records each request's
    /// first line and `Authorization` header.
    async fn fake(status: u16) -> (String, Arc<Mutex<Vec<(String, String)>>>) {
        fake_limited(status, usize::MAX).await
    }

    /// Like `fake`, answering 400 to a request over `max_chars` in all.
    async fn fake_limited(
        status: u16,
        max_chars: usize,
    ) -> (String, Arc<Mutex<Vec<(String, String)>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let seen: Arc<Mutex<Vec<(String, String)>>> = Arc::default();
        let log = seen.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let log = log.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = vec![0u8; 16 * 1024];
                    // Read the head, then the body by Content-Length.
                    let (head, body) = loop {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        let text = String::from_utf8_lossy(&buf).into_owned();
                        if let Some(at) = text.find("\r\n\r\n") {
                            let head = text[..at].to_owned();
                            let len = head
                                .lines()
                                .find_map(|l| {
                                    let (k, v) = l.split_once(':')?;
                                    k.eq_ignore_ascii_case("content-length")
                                        .then(|| v.trim().parse::<usize>().ok())?
                                })
                                .unwrap_or(0);
                            if buf.len() >= at + 4 + len {
                                break (head, buf[at + 4..at + 4 + len].to_vec());
                            }
                        }
                    };
                    let auth = head
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            k.eq_ignore_ascii_case("authorization")
                                .then(|| v.trim().to_owned())
                        })
                        .unwrap_or_default();
                    let first = head.lines().next().unwrap_or("").to_owned();
                    log.lock().unwrap().push((first, auth));
                    let sent: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                    let n = sent["text"].as_array().map_or(0, Vec::len);
                    let chars: usize = sent["text"].as_array().map_or(0, |a| {
                        a.iter().map(|t| t.as_str().unwrap_or("").len()).sum()
                    });
                    let status = if chars > max_chars { 400 } else { status };
                    let reply = if status == 200 && sent.get("messages").is_some() {
                        // JSON mode: the answer comes back as an object.
                        json!({ "success": true, "result": { "response": { "ok": true } } })
                    } else if status == 200 {
                        let data: Vec<Value> = (0..n).map(|_| json!([1.0, 0.0, 0.0])).collect();
                        json!({ "success": true, "result": { "shape": [n, 3], "data": data } })
                    } else {
                        json!({ "success": false, "errors": [{ "code": 3036, "message": "x" }] })
                    }
                    .to_string();
                    let out = format!(
                        "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                        reply.len()
                    );
                    let _ = socket.write_all(out.as_bytes()).await;
                });
            }
        });
        (format!("http://{addr}"), seen)
    }

    #[tokio::test]
    async fn embeds_in_chunks_with_the_token() {
        let (base, seen) = fake(200).await;
        let client = CloudflareClient::new(base, ACCOUNT, "tok");
        let texts: Vec<String> = (0..150).map(|i| format!("text {i}")).collect();
        let got = client
            .embed(DEFAULT_MODEL, &texts, 3, Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(got.len(), 150);
        let log = seen.lock().unwrap();
        assert_eq!(log.len(), 2, "two requests: 100 and 50");
        assert_eq!(
            log[0].0,
            format!("POST /client/v4/accounts/{ACCOUNT}/ai/run/@cf/baai/bge-m3 HTTP/1.1")
        );
        assert_eq!(log[0].1, "Bearer tok");
    }

    #[tokio::test]
    async fn a_request_too_big_is_split_and_a_text_too_long_cut() {
        let (base, seen) = fake_limited(200, 3_000).await;
        let client = CloudflareClient::new(base, ACCOUNT, "tok");
        // Four texts of 1,000: refused together, fine in halves.
        let texts: Vec<String> = (0..4).map(|_| "x".repeat(1_000)).collect();
        let got = client
            .embed(DEFAULT_MODEL, &texts, 3, Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(got.len(), 4);
        assert_eq!(seen.lock().unwrap().len(), 3, "all four, then two and two");
        // One text too long on its own: sent again cut to 2,000.
        let long = vec!["y".repeat(5_000)];
        assert_eq!(
            client
                .embed(DEFAULT_MODEL, &long, 3, Duration::from_secs(5))
                .await
                .unwrap()
                .len(),
            1
        );
        // A bad request doesn't rest the client.
        assert!(!client.is_resting());
    }

    #[tokio::test]
    async fn out_of_neurons_rests_the_client() {
        let (base, seen) = fake(429).await;
        let client = CloudflareClient::new(base, ACCOUNT, "tok");
        let texts = vec!["a".to_owned()];
        for _ in 0..2 {
            assert_eq!(
                client
                    .embed(DEFAULT_MODEL, &texts, 3, Duration::from_secs(5))
                    .await,
                Err(GeminiError::Busy(429))
            );
        }
        assert_eq!(seen.lock().unwrap().len(), 1, "the second call wasn't sent");
    }
}
