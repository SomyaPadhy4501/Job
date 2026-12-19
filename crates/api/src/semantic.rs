//! AI resume match: text embeddings searched with pgvector, and Gemini's
//! review of how the user's resumes fit one job
//! (migrations/020_semantic_match.sql, 021_embeddings_1024.sql).
//!
//! Embeddings come from Cloudflare Workers AI (`@cf/baai/bge-m3`) when
//! `CF_ACCOUNT_ID` and `CF_API_TOKEN` are set, else from Gemini
//! ([`Embedder`]). Gemini's free embeddings stop at about 100 texts a
//! minute and 1,000 a day, too few for the board; Cloudflare's free plan
//! embeds it in a day.
//!
//! - Every match (`matching::evaluate`) asks [`similarities`] for each
//!   resume's cosine to the job, which becomes the score's semantic part.
//!   The job's vector is stored (public data); each resume's is stored
//!   encrypted and made again when its text changes. Any failure (no key,
//!   quota, migration 020 not applied, the user turned it off) leaves the
//!   match as it was: rules only.
//! - `POST /api/me/jobs/{id}/match/review`: [`review`], the AI's read of the
//!   best resumes against the job (Gemini, falling back to Groq, then
//!   Cloudflare Workers AI), cached per user and job.
//! - `GET /api/me/resumes/{id}/jobs`: [`jobs_for_resume`], the board's jobs
//!   nearest a resume, by pgvector's HNSW index.
//! - `POST /api/cron/embed` (`CRON_SECRET`): [`cron`], embeds new and
//!   changed jobs, called after each collect (`.github/scripts/embed-jobs.sh`).
//!
//! What's sent (to Cloudflare or Google for embeddings; Google, Groq or
//! Cloudflare for reviews):
//! job postings, and resume text with contact details removed
//! (`drafting::redact`), the same as AI drafts. Only for users who haven't
//! turned "AI resume match" off on their Profile.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use accounts::cloudflare::{self, CloudflareClient};
use accounts::crypto::Field;
use accounts::drafting::{private_bits, redact};
use accounts::gemini::{self, EmbedInput, GeminiClient, GeminiError, MAX_EMBED_BATCH};
use accounts::match_review::{self, Fit, FitInputs, ResumeReview, Review, ReviewJob, ReviewResume};
use accounts::matching::semantic::{self, DIMS, Side, Stored};
use accounts::matching::{JobProfile, Weights};
use accounts::profile::Profile;

use crate::AppState;
use crate::auth::Signed;
use crate::error::{ApiError, ApiResult};
use crate::matching::Loaded;
use crate::roles::Role;

/// The most a match request waits for embeddings (first view of a job).
const MATCH_EMBED_TIME: Duration = Duration::from_secs(6);
/// The cron's share of the function's 30 s.
const CRON_TIME: Duration = Duration::from_secs(20);
/// Reviews a user (not the owner) may ask for in a day; cached ones are free.
const REVIEWS_PER_USER_PER_DAY: i64 = 40;
const NEAR_JOBS: i64 = 25;

// ---------------------------------------------------------------------------
// The provider

/// Which embedding provider and model (`Config::embed`).
#[derive(Clone)]
pub struct Settings {
    /// `CF_ACCOUNT_ID` and `CF_API_TOKEN`: Cloudflare Workers AI, first.
    pub cf_account: Option<String>,
    pub cf_token: Option<String>,
    pub cf_base: String,
    /// `CF_EMBED_MODEL`, else `@cf/baai/bge-m3`.
    pub cf_model: String,
    /// `CF_REVIEW_MODEL`, else Llama 3.3 70B: the review's last fallback.
    pub cf_review_model: String,
    /// `GEMINI_EMBED_MODEL`, else `gemini-embedding-2`, without Cloudflare.
    pub gemini_model: String,
    /// What the cron may embed in a day (`EMBED_CHARS_PER_DAY`,
    /// `EMBED_TEXTS_PER_DAY`), leaving the rest of the free quota to
    /// matches. Cloudflare's 10,000 neurons are about nine million bge-m3
    /// tokens, some 36 million characters; Gemini's free tier, about 1,000
    /// texts.
    pub cron_chars_per_day: i64,
    pub cron_texts_per_day: i64,
}

impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Settings")
            .field("cf_account", &self.cf_account.as_ref().map(|_| "<hidden>"))
            .field("cf_token", &self.cf_token.as_ref().map(|_| "<hidden>"))
            .field("cf_base", &self.cf_base)
            .field("cf_model", &self.cf_model)
            .field("cf_review_model", &self.cf_review_model)
            .field("gemini_model", &self.gemini_model)
            .field("cron_chars_per_day", &self.cron_chars_per_day)
            .field("cron_texts_per_day", &self.cron_texts_per_day)
            .finish()
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            cf_account: None,
            cf_token: None,
            cf_base: cloudflare::DEFAULT_BASE.into(),
            cf_model: cloudflare::DEFAULT_MODEL.into(),
            cf_review_model: cloudflare::REVIEW_MODEL.into(),
            gemini_model: semantic::DEFAULT_MODEL.into(),
            cron_chars_per_day: 28_000_000,
            cron_texts_per_day: 800,
        }
    }
}

fn env_opt(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

fn env_count(name: &str, default: i64) -> i64 {
    env_opt(name)
        .and_then(|v| v.parse().ok())
        .filter(|&n: &i64| n >= 0)
        .unwrap_or(default)
}

impl Settings {
    pub fn from_env() -> Self {
        let d = Settings::default();
        let cf_account = env_opt("CF_ACCOUNT_ID").filter(|a| {
            let ok = cloudflare::valid_account(a);
            if !ok {
                tracing::warn!("CF_ACCOUNT_ID isn't a Cloudflare account id; not using Cloudflare");
            }
            ok
        });
        let cf_model = match env_opt("CF_EMBED_MODEL") {
            Some(m) if cloudflare::valid_model(&m) => m,
            Some(m) => {
                tracing::warn!(
                    "CF_EMBED_MODEL {m:?} isn't a model id; using {}",
                    d.cf_model
                );
                d.cf_model.clone()
            }
            None => d.cf_model.clone(),
        };
        let cf_review_model = match env_opt("CF_REVIEW_MODEL") {
            Some(m) if cloudflare::valid_model(&m) => m,
            Some(m) => {
                tracing::warn!(
                    "CF_REVIEW_MODEL {m:?} isn't a model id; using {}",
                    d.cf_review_model
                );
                d.cf_review_model.clone()
            }
            None => d.cf_review_model.clone(),
        };
        let gemini_model = match env_opt("GEMINI_EMBED_MODEL") {
            Some(m) if gemini::valid_model(&m) => m,
            Some(m) => {
                tracing::warn!(
                    "GEMINI_EMBED_MODEL {m:?} isn't a model id; using {}",
                    d.gemini_model
                );
                d.gemini_model.clone()
            }
            None => d.gemini_model.clone(),
        };
        Self {
            cf_account,
            cf_token: env_opt("CF_API_TOKEN"),
            cf_base: d.cf_base,
            cf_model,
            cf_review_model,
            gemini_model,
            cron_chars_per_day: env_count("EMBED_CHARS_PER_DAY", d.cron_chars_per_day),
            cron_texts_per_day: env_count("EMBED_TEXTS_PER_DAY", d.cron_texts_per_day),
        }
    }

    /// Cloudflare when both its settings are there, else Gemini (the drafts'
    /// client), else none.
    pub fn embedder(&self, gemini: Option<&GeminiClient>) -> Option<Embedder> {
        if let (Some(account), Some(token)) = (&self.cf_account, &self.cf_token) {
            return Some(Embedder::Cloudflare {
                client: CloudflareClient::new(&self.cf_base, account, token),
                model: self.cf_model.clone(),
                chars_per_day: self.cron_chars_per_day,
            });
        }
        gemini.map(|g| Embedder::Gemini {
            client: g.clone(),
            model: self.gemini_model.clone(),
            texts_per_day: self.cron_texts_per_day,
        })
    }
}

/// Makes the vectors: Cloudflare Workers AI or Gemini.
#[derive(Clone, Debug)]
pub enum Embedder {
    Cloudflare {
        client: CloudflareClient,
        model: String,
        chars_per_day: i64,
    },
    Gemini {
        client: GeminiClient,
        model: String,
        texts_per_day: i64,
    },
}

impl Embedder {
    pub fn model(&self) -> &str {
        match self {
            Embedder::Cloudflare { model, .. } | Embedder::Gemini { model, .. } => model.as_str(),
        }
    }

    /// The Cloudflare client, when embeddings come from Cloudflare: the
    /// review's last fallback uses the same account.
    pub fn cloudflare(&self) -> Option<&CloudflareClient> {
        match self {
            Embedder::Cloudflare { client, .. } => Some(client),
            Embedder::Gemini { .. } => None,
        }
    }

    pub fn provider(&self) -> &'static str {
        match self {
            Embedder::Cloudflare { .. } => "cloudflare",
            Embedder::Gemini { .. } => "gemini",
        }
    }

    /// Jobs per cron request, and requests per cron call. Gemini's free
    /// tier takes about 100 texts a minute, so one request a call;
    /// Cloudflare takes 3,000 requests a minute, so as many as fit in time.
    fn cron_batch(&self) -> (usize, usize) {
        match self {
            Embedder::Cloudflare { .. } => (40, 10),
            Embedder::Gemini { .. } => (MAX_EMBED_BATCH, 1),
        }
    }

    /// Seconds the caller should wait between cron calls (never under 30:
    /// faster loops trip Vercel's firewall).
    fn cron_wait(&self) -> u64 {
        match self {
            Embedder::Cloudflare { .. } => 30,
            Embedder::Gemini { .. } => 65,
        }
    }

    /// The daily counter the cron stops at: its name, its limit, and what
    /// these texts add to it.
    fn cron_cap(&self, texts: &[EmbedInput]) -> (&'static str, i64, i64) {
        match self {
            Embedder::Cloudflare { chars_per_day, .. } => (
                "embed_chars",
                *chars_per_day,
                texts.iter().map(|t| t.text.chars().count() as i64).sum(),
            ),
            Embedder::Gemini { texts_per_day, .. } => {
                ("embed_texts", *texts_per_day, texts.len() as i64)
            }
        }
    }

    /// One vector per input, [`DIMS`] long, in order.
    pub async fn embed(
        &self,
        inputs: &[EmbedInput],
        timeout: Duration,
    ) -> Result<Vec<Vec<f32>>, GeminiError> {
        match self {
            Embedder::Cloudflare { client, model, .. } => {
                let texts: Vec<String> = inputs.iter().map(|i| i.text.clone()).collect();
                client.embed(model, &texts, DIMS, timeout).await
            }
            Embedder::Gemini { client, model, .. } => {
                client.embed(model, inputs, DIMS, timeout).await
            }
        }
    }
}

/// Counts what was embedded toward the day's cap (live matches too, so the
/// cron leaves them room). Best effort.
async fn count_use(state: &AppState, embedder: &Embedder, inputs: &[EmbedInput]) {
    let Ok(pool) = state.pool() else { return };
    let (bucket, _, used) = embedder.cron_cap(inputs);
    if let Err(e) = db::bump_counter(pool, "global", bucket, &crate::http::today(), used).await {
        tracing::warn!("embed counter: {e}");
    }
}

/// Reviews per day for the whole server (`MATCH_REVIEWS_PER_DAY`), under
/// the key's own daily limit.
fn reviews_per_day() -> i64 {
    std::env::var("MATCH_REVIEWS_PER_DAY")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .filter(|&n: &i64| n >= 0)
        .unwrap_or(300)
}

const OFF: &str = "AI resume match is off. Turn it on in Profile → AI.";
const NOT_SET_UP: &str = "AI resume match isn't set up on this server (no AI key).";
const NO_REVIEWS: &str = "AI reviews aren't set up on this server (no AI key).";
const NO_TABLES: &str = "AI resume match needs the database update (migration 020).";

// ---------------------------------------------------------------------------
// Vectors

/// A resume as embedded: its redacted text and that text's fingerprint.
struct ResumeSide {
    id: Uuid,
    key: String,
    text: String,
}

fn resume_side(model: &str, private: &[String], id: Uuid, text: &str) -> Option<ResumeSide> {
    let text = semantic::resume_text(&redact(text, private));
    if text.is_empty() {
        return None;
    }
    Some(ResumeSide {
        id,
        key: semantic::fingerprint(model, &text),
        text,
    })
}

fn input(model: &str, side: Side, title: &str, text: &str) -> EmbedInput {
    let (text, task) = semantic::request_text(model, side, title, text);
    EmbedInput { text, task }
}

/// The user's stored resume vectors, decrypted. `Err` before migration 020.
async fn stored_vectors(state: &AppState, user_id: Uuid) -> ApiResult<HashMap<Uuid, Stored>> {
    let keys = state.keyring()?;
    let rows = db::semantic::resume_vectors(state.pool()?, user_id).await?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, enc)| {
            let s = keys
                .decrypt_json::<Stored>(Field::ResumeEmbedding, &user_id, &enc?)
                .ok()?;
            Some((id, s))
        })
        .collect())
}

async fn save_resume_vector(
    state: &AppState,
    model: &str,
    user_id: Uuid,
    side: &ResumeSide,
    vector: &[f32],
) {
    let (Ok(keys), Ok(pool)) = (state.keyring(), state.pool()) else {
        return;
    };
    let stored = Stored {
        model: model.to_owned(),
        key: side.key.clone(),
        vector: vector.to_vec(),
    };
    let enc = keys.encrypt_json(Field::ResumeEmbedding, &user_id, &stored);
    if let Err(e) = db::semantic::set_resume_vector(pool, user_id, side.id, Some(&enc)).await {
        tracing::warn!("resume vector not stored: {e}");
    }
}

async fn save_job_vector(state: &AppState, model: &str, job_id: i32, vector: &[f32]) {
    let Ok(pool) = state.pool() else { return };
    if let Err(e) =
        db::semantic::set_job_vector(pool, job_id, model, &semantic::literal(vector)).await
    {
        tracing::warn!("job vector not stored: {e}");
    }
}

/// The job being matched, for embedding.
pub struct JobSide<'a> {
    /// Its board id: its vector is read and stored. `None` for a page the
    /// extension sent, embedded each time and never stored.
    pub board_id: Option<i32>,
    pub profile: &'a JobProfile,
    /// Plain text.
    pub description: &'a str,
}

/// Whether this user's resumes may be matched with AI here.
pub fn allowed(state: &AppState, profile: &Profile) -> bool {
    state.embedder.is_some() && profile.ai.resume_match_on()
}

/// Each readable resume's embedding cosine to the job, by resume id. Empty
/// (the match is scored by rules alone) when AI match is off or not set up,
/// before migration 020, or when the provider can't answer in time. All or
/// nothing: resumes are only compared on the same parts.
pub async fn similarities(
    state: &AppState,
    user_id: Uuid,
    profile: &Profile,
    job: &JobSide<'_>,
    loaded: &[Loaded],
) -> HashMap<Uuid, f32> {
    match try_similarities(state, user_id, profile, job, loaded).await {
        Ok(sims) => sims,
        Err(e) => {
            tracing::warn!("semantic match skipped: {e:?}");
            HashMap::new()
        }
    }
}

async fn try_similarities(
    state: &AppState,
    user_id: Uuid,
    profile: &Profile,
    job: &JobSide<'_>,
    loaded: &[Loaded],
) -> ApiResult<HashMap<Uuid, f32>> {
    let Some(embedder) = state
        .embedder
        .as_ref()
        .filter(|_| profile.ai.resume_match_on())
    else {
        return Ok(HashMap::new());
    };
    let model = embedder.model();
    let pool = state.pool()?;
    let private = private_bits(profile);
    let sides: Vec<ResumeSide> = loaded
        .iter()
        .filter(|l| l.profile.is_some())
        .filter_map(|l| resume_side(model, &private, l.resume.id, l.text.as_deref()?))
        .collect();
    if sides.is_empty() {
        return Ok(HashMap::new());
    }

    let mut job_vec = match job.board_id {
        Some(id) => db::semantic::job_vector(pool, id, model)
            .await?
            .and_then(|t| semantic::parse_literal(&t))
            .filter(|v| v.len() == DIMS),
        None => None,
    };
    let stored = stored_vectors(state, user_id).await?;
    let mut vecs: HashMap<Uuid, Vec<f32>> = HashMap::new();
    let mut need: Vec<&ResumeSide> = Vec::new();
    for side in &sides {
        match stored.get(&side.id) {
            Some(s) if s.fits(model, &side.key) => {
                vecs.insert(side.id, s.vector.clone());
            }
            _ => need.push(side),
        }
    }
    need.truncate(MAX_EMBED_BATCH - 1);

    let mut inputs = Vec::with_capacity(need.len() + 1);
    let embed_job = job_vec.is_none();
    if embed_job {
        let text = semantic::job_text(job.profile, job.description);
        inputs.push(input(model, Side::Job, &job.profile.title, &text));
    }
    inputs.extend(need.iter().map(|s| input(model, Side::Resume, "", &s.text)));
    if !inputs.is_empty() {
        let mut got = embedder
            .embed(&inputs, MATCH_EMBED_TIME)
            .await
            .map_err(|e| ApiError::Unavailable(e.to_string()))?
            .into_iter();
        count_use(state, embedder, &inputs).await;
        if embed_job {
            let v = got.next().ok_or(ApiError::Internal)?;
            if let Some(id) = job.board_id {
                save_job_vector(state, model, id, &v).await;
            }
            job_vec = Some(v);
        }
        for (side, v) in need.iter().zip(got) {
            save_resume_vector(state, model, user_id, side, &v).await;
            vecs.insert(side.id, v);
        }
    }
    let job_vec = job_vec.ok_or(ApiError::Internal)?;
    if vecs.len() != sides.len() {
        return Ok(HashMap::new());
    }
    Ok(vecs
        .into_iter()
        .map(|(id, v)| (id, semantic::cosine(&job_vec, &v)))
        .collect())
}

/// Forgets a resume's vector and the user's cached reviews: its text
/// changed or it was deleted. Best effort (nothing to forget before
/// migration 020).
pub async fn forget_resume(state: &AppState, user_id: Uuid, resume_id: Option<Uuid>) {
    let Ok(pool) = state.pool() else { return };
    if let Some(id) = resume_id
        && let Err(e) = db::semantic::set_resume_vector(pool, user_id, id, None).await
    {
        tracing::warn!("resume vector not cleared: {e}");
    }
    if let Err(e) = db::semantic::clear_reviews(pool, user_id).await {
        tracing::warn!("match reviews not cleared: {e}");
    }
}

// ---------------------------------------------------------------------------
// The AI review

/// A review as cached (encrypted): what it was made from, which resume each
/// short id stood for, and each resume's fit as scored when it was made.
#[derive(Serialize, Deserialize)]
struct CachedReview {
    key: String,
    model: String,
    ids: Vec<(String, Uuid)>,
    review: Review,
    fits: Vec<(String, Fit)>,
}

impl CachedReview {
    /// The resume to send: the best fit (the model's pick breaks a tie),
    /// with its fit.
    fn best(&self) -> Option<(&str, &Fit)> {
        let pick = self.review.pick.as_str();
        self.fits
            .iter()
            .max_by_key(|(k, f)| (f.score, k == pick))
            .map(|(k, f)| (k.as_str(), f))
    }
}

fn busy(e: &GeminiError) -> ApiError {
    match e {
        GeminiError::Busy(_) => {
            ApiError::Unavailable("The AI is busy. Try again in a minute.".into())
        }
        GeminiError::TimedOut => {
            ApiError::Unavailable("The AI took too long this time. Try again in a minute.".into())
        }
        _ => {
            ApiError::Unavailable("The AI review isn't working right now. Try again later.".into())
        }
    }
}

fn review_body(c: &CachedReview, loaded: &[Loaded], cached: bool) -> Value {
    let uuid = |key: &str| c.ids.iter().find(|(k, _)| k == key).map(|(_, id)| *id);
    let title = |id: Option<Uuid>| {
        id.and_then(|id| loaded.iter().find(|l| l.resume.id == id))
            .map(|l| l.resume.title.clone())
            .unwrap_or_default()
    };
    let best = c.best();
    let mut resumes: Vec<(&ResumeReview, &Fit)> = c
        .review
        .resumes
        .iter()
        .filter_map(|r| {
            let f = c.fits.iter().find(|(k, _)| *k == r.key)?;
            Some((r, &f.1))
        })
        .collect();
    resumes.sort_by_key(|(_, f)| std::cmp::Reverse(f.score));
    let requirement = |id: &str| c.review.requirements.iter().find(|q| q.id == id);
    // The model's reason, when its pick is the one shown.
    let why = if best.map(|(k, _)| k) == Some(c.review.pick.as_str()) {
        c.review.why.as_str()
    } else {
        ""
    };
    json!({
        "status": "ok",
        "version": match_review::VERSION,
        "model": c.model,
        "cached": cached,
        "pick": best.and_then(|(k, _)| uuid(k)),
        "why": why,
        "resumes": resumes.iter().map(|(r, f)| {
            let id = uuid(&r.key);
            json!({
                "id": id,
                "title": title(id),
                "fit": f.score,
                "band": f.band,
                "must": (f.must * 100.0).round(),
                "nice": (f.nice * 100.0).round(),
                "years": f.years,
                "eligible": f.eligible,
                "blocked": f.blocked,
                "caps": f.caps,
                "verdict": r.verdict,
                "requirements": r.checks.iter().filter_map(|j| {
                    let q = requirement(&j.req)?;
                    Some(json!({
                        "text": q.text,
                        "tier": q.tier,
                        "weight": q.weight,
                        "status": j.status,
                        "evidence": j.evidence,
                    }))
                }).collect::<Vec<_>>(),
            })
        }).collect::<Vec<_>>(),
    })
}

/// Resumes need this many embedded board jobs before a job's meaning can
/// be read as a percentile.
const MIN_RANKED_JOBS: i64 = 200;
const QUANTILES_TTL: Duration = Duration::from_secs(6 * 3600);

/// The board's similarity spread for each resume vector, by the vector's
/// fingerprint (one full scan of the board each, so kept a while).
type Spread = HashMap<String, (Instant, Vec<f64>)>;
static QUANTILES: std::sync::LazyLock<std::sync::Mutex<Spread>> =
    std::sync::LazyLock::new(Default::default);

/// Where `cosine` falls among `q` (21 cosines, lowest first): 0–1.
fn percentile(q: &[f64], cosine: f64) -> f32 {
    if q.len() < 2 {
        return 0.5;
    }
    let step = 1.0 / (q.len() - 1) as f64;
    if cosine <= q[0] {
        return 0.0;
    }
    for (i, pair) in q.windows(2).enumerate() {
        if cosine <= pair[1] {
            let span = (pair[1] - pair[0]).max(1e-9);
            return ((i as f64 + (cosine - pair[0]) / span) * step) as f32;
        }
    }
    1.0
}

/// How each resume ranks this job in meaning among the board's jobs, 0–1,
/// by resume id. Best effort: empty without embeddings or enough jobs.
async fn meaning_ranks(state: &AppState, user_id: Uuid, job_id: i32) -> HashMap<Uuid, f32> {
    let (Some(embedder), Ok(pool)) = (state.embedder.as_ref(), state.pool()) else {
        return HashMap::new();
    };
    let model = embedder.model();
    let Some(job) = db::semantic::job_vector(pool, job_id, model)
        .await
        .ok()
        .flatten()
        .and_then(|t| semantic::parse_literal(&t))
    else {
        return HashMap::new();
    };
    let Ok(stored) = stored_vectors(state, user_id).await else {
        return HashMap::new();
    };
    let mut out = HashMap::new();
    for (id, s) in stored {
        if s.model != model || s.vector.len() != DIMS {
            continue;
        }
        let key = semantic::fingerprint(model, &s.key);
        let cached = QUANTILES
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
            .filter(|(at, _)| at.elapsed() < QUANTILES_TTL)
            .map(|(_, q)| q.clone());
        let q = match cached {
            Some(q) => q,
            None => {
                match db::semantic::similarity_quantiles(
                    pool,
                    &semantic::literal(&s.vector),
                    model,
                    MIN_RANKED_JOBS,
                )
                .await
                {
                    Ok(Some(q)) => {
                        QUANTILES
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .insert(key, (Instant::now(), q.clone()));
                        q
                    }
                    Ok(None) => continue,
                    Err(e) => {
                        tracing::warn!("meaning rank: {e}");
                        continue;
                    }
                }
            }
        };
        let cos = semantic::cosine(&job, &s.vector) as f64;
        out.insert(id, percentile(&q, cos));
    }
    out
}

/// Who can write reviews here, in the order asked.
pub fn review_providers(state: &AppState) -> Vec<&'static str> {
    [
        state.gemini.as_ref().map(|_| "gemini"),
        state.groq.as_ref().map(|_| "groq"),
        state
            .embedder
            .as_ref()
            .and_then(Embedder::cloudflare)
            .map(|_| "cloudflare"),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// The least time worth giving a provider.
const MIN_ASK: Duration = Duration::from_secs(2);

/// Asks for the review, within the drafts' time budget: Gemini (its models
/// in turn), then Groq, then Cloudflare Workers AI, each that's set up. A
/// provider that fails, or answers with something [`match_review::read_reply`]
/// refuses, passes to the next. While a later one is waiting, an earlier
/// one gets only part of the time: Gemini half, Groq 60% of what's left
/// (a busy provider fails in a second, leaving the rest to the next). The
/// model's name comes back with the review ("groq:…", "cloudflare:…").
async fn ask_review(
    state: &AppState,
    prompt: &str,
    resumes: &[ReviewResume],
    started: Instant,
) -> Result<(String, Review), GeminiError> {
    let settings = &state.config.drafts;
    let left = || settings.budget.saturating_sub(started.elapsed());
    let cloudflare = state.embedder.as_ref().and_then(Embedder::cloudflare);
    let groq = state.groq.as_ref();
    let mut last = GeminiError::Unavailable("no AI provider".into());
    let checked = |model: String, raw: &str, last: &mut GeminiError| {
        let got = match_review::read_reply(raw, resumes).map(|r| (model.clone(), r));
        if got.is_none() {
            tracing::warn!("match review: {model}: answer wasn't the JSON asked for");
            *last = GeminiError::BadResponse;
        }
        got
    };

    if let Some(gemini) = &state.gemini {
        let time = if groq.is_some() || cloudflare.is_some() {
            left().mul_f32(0.5)
        } else {
            left()
        };
        match gemini
            .generate_first("match", &settings.models, time, |m| {
                match_review::gemini_body(m, prompt, resumes)
            })
            .await
        {
            Ok((model, raw)) => {
                if let Some(done) = checked(model, &raw, &mut last) {
                    return Ok(done);
                }
            }
            Err(e) => {
                tracing::warn!("match review: gemini: {e}");
                last = e;
            }
        }
    }

    if let Some(groq) = groq
        && left() >= MIN_ASK
    {
        let time = if cloudflare.is_some() {
            left().mul_f32(0.6).max(MIN_ASK)
        } else {
            left()
        };
        let model = &settings.groq_model;
        let body = match_review::chat_body(model, prompt, resumes);
        match groq.chat(&body, time).await {
            Ok(raw) => {
                if let Some(done) = checked(format!("groq:{model}"), &raw, &mut last) {
                    return Ok(done);
                }
            }
            Err(e) => {
                tracing::warn!("match review: groq: {e}");
                last = e;
            }
        }
    }

    if let Some(cf) = cloudflare
        && left() >= MIN_ASK
    {
        let model = &state.config.embed.cf_review_model;
        let body = match_review::workers_body(prompt, resumes);
        match cf.chat(model, &body, left()).await {
            Ok(raw) => {
                if let Some(done) = checked(format!("cloudflare:{model}"), &raw, &mut last) {
                    return Ok(done);
                }
            }
            Err(e) => {
                tracing::warn!("match review: cloudflare: {e}");
                last = e;
            }
        }
    }
    Err(last)
}

/// `POST /api/me/jobs/{id}/match/review`: the AI review of the user's best
/// resumes (the scorer's top few) for a board job. The AI ([`ask_review`]:
/// Gemini, else Groq, else Cloudflare) judges each of the job's
/// requirements with evidence; the fit is computed from those
/// judgments, the years asked for, any hard stop and where the job ranks
/// in meaning ([`match_review::fit`]). Cached until the job or one of
/// those resumes changes; `{"status":"off"}` when the user turned AI match
/// off, `{"status":"none"}` with no readable resume.
pub async fn review(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let started = Instant::now();
    if review_providers(&state).is_empty() {
        return Err(ApiError::Unavailable(NO_REVIEWS.into()));
    }
    let user_id = signed.user.id;
    let stored = crate::profile::load(&state, user_id).await?;
    if !stored.profile.ai.resume_match_on() {
        return Ok(Json(json!({ "status": "off", "message": OFF })));
    }
    let (target, scored) = crate::matching::board_scored(&state, user_id, &id).await?;
    let job = target.job.as_ref().ok_or(ApiError::NotFound)?;
    let pool = state.pool()?;
    let keys = state.keyring()?;

    let private = private_bits(&stored.profile);
    let picked: Vec<(Uuid, ReviewResume)> = scored
        .result
        .resumes
        .iter()
        .filter(|r| r.readable)
        .filter_map(|r| {
            let l = scored.loaded.iter().find(|l| l.resume.id == r.id)?;
            let text = redact(l.text.as_deref()?, &private);
            (!text.trim().is_empty()).then(|| (r.id, l.resume.title.clone(), text))
        })
        .take(match_review::MAX_RESUMES)
        .enumerate()
        .map(|(i, (id, title, text))| (id, ReviewResume::new(i, &title, &text)))
        .collect();
    if picked.is_empty() {
        return Ok(Json(json!({ "status": "none" })));
    }

    // What the review was made from: the job and the picked resumes, taken
    // by id so a reshuffle of the rule ranking (skill weights move hourly,
    // meaning arrives later) still finds the saved review. Reviews saved
    // before this used the ranking order; those are still accepted.
    let key_of = |by_id: bool| {
        let mut parts: Vec<&(Uuid, ReviewResume)> = picked.iter().collect();
        if by_id {
            parts.sort_by_key(|(id, _)| *id);
        }
        let mut made_of = format!("{}\n{}\n", job.job_title, target.description);
        for (id, r) in parts {
            made_of.push_str(&format!("{id}\n{}\n", r.text));
        }
        semantic::fingerprint(&format!("review-{}", match_review::VERSION), &made_of)
    };
    let key = key_of(true);
    let ranked_key = key_of(false);
    let cached = db::semantic::review(pool, user_id, job.id)
        .await
        .map_err(|e| {
            tracing::warn!("match review cache: {e}");
            ApiError::Unavailable(NO_TABLES.into())
        })?
        .and_then(|enc| {
            keys.decrypt_json::<CachedReview>(Field::MatchReview, &user_id, &enc)
                .ok()
        })
        .filter(|c| c.key == key || c.key == ranked_key);
    if let Some(c) = cached {
        return Ok(Json(review_body(&c, &scored.loaded, true)));
    }

    if Role::of(&state.config, &signed.user) != Role::Owner {
        crate::auth::rate_limit(
            &state,
            &format!("user:{user_id}"),
            "match_review",
            REVIEWS_PER_USER_PER_DAY,
            &format!(
                "You can get {REVIEWS_PER_USER_PER_DAY} AI reviews a day. Try again tomorrow."
            ),
        )
        .await?;
    }
    if db::bump_counter(pool, "global", "match_review", &crate::http::today(), 1).await?
        > reviews_per_day()
    {
        return Err(ApiError::Unavailable(
            "AI reviews are paused for today. Try again tomorrow.".into(),
        ));
    }

    let resumes: Vec<ReviewResume> = picked.iter().map(|(_, r)| r.clone()).collect();
    let prompt = match_review::prompt(
        &ReviewJob {
            title: &job.job_title,
            company: &job.company_name,
            description: &target.description,
        },
        &resumes,
    );
    let (model, review) = ask_review(&state, &prompt, &resumes, started)
        .await
        .map_err(|e| {
            tracing::error!("match review: every provider failed; last: {e}");
            busy(&e)
        })?;

    // The number: from the judgments, the years, any hard stop, meaning.
    let needs = crate::matching::needs_sponsorship(&stored.profile);
    let ranks = meaning_ranks(&state, user_id, job.id).await;
    let fits: Vec<(String, Fit)> = review
        .resumes
        .iter()
        .filter_map(|r| {
            let id = picked.iter().find(|(_, s)| s.key == r.key)?.0;
            let years = scored
                .result
                .resumes
                .iter()
                .find(|s| s.id == id)
                .map_or(0.0, |s| s.years);
            let inputs = FitInputs {
                years: (job.yoe_min > 0).then_some((years, job.yoe_min as f32)),
                knockout: crate::matching::knockout(job, needs, years),
                meaning: ranks.get(&id).copied(),
            };
            Some((
                r.key.clone(),
                match_review::fit(&review.requirements, r, &inputs),
            ))
        })
        .collect();
    let c = CachedReview {
        key,
        model,
        ids: picked.iter().map(|(id, r)| (r.key.clone(), *id)).collect(),
        review,
        fits,
    };
    let enc = keys.encrypt_json(Field::MatchReview, &user_id, &c);
    if let Err(e) = db::semantic::set_review(pool, user_id, job.id, &enc).await {
        tracing::warn!("match review not cached: {e}");
    }
    Ok(Json(review_body(&c, &scored.loaded, false)))
}

// ---------------------------------------------------------------------------
// Scores for the job list

/// The most jobs one list request scores.
const MAX_LIST_JOBS: usize = 60;

#[derive(Deserialize)]
pub struct FitQuery {
    /// Comma-separated board job ids.
    #[serde(default)]
    ids: String,
}

/// `GET /api/me/jobs/fit?ids=1,2,3`: a score for each listed job. A job
/// with a saved AI review gets its AI fit (`source: "ai"`); the others get
/// the rule score from the same scorer as the card, with stored vectors
/// only and capped at 39 for a hard stop (`source: "rules"`). Nothing is
/// sent to an AI here, so the list costs no quota.
pub async fn fit_for_list(
    State(state): State<AppState>,
    signed: Signed,
    Query(q): Query<FitQuery>,
) -> ApiResult<Json<Value>> {
    let user_id = signed.user.id;
    let mut ids: Vec<i32> = q
        .ids
        .split(',')
        .filter_map(|s| s.trim().parse().ok())
        .collect();
    ids.sort_unstable();
    ids.dedup();
    ids.truncate(MAX_LIST_JOBS);
    if ids.is_empty() {
        return Ok(Json(json!({ "scores": {} })));
    }
    let pool = state.pool()?;
    let keys = state.keyring()?;
    let stored = crate::profile::load(&state, user_id).await?;
    let ai_on = allowed(&state, &stored.profile);

    // Saved AI reviews (none before migration 020, or with AI match off).
    let mut ai: HashMap<i32, Value> = HashMap::new();
    if ai_on && let Ok(rows) = db::semantic::reviews(pool, user_id, &ids).await {
        for (job_id, enc) in rows {
            let Ok(c) = keys.decrypt_json::<CachedReview>(Field::MatchReview, &user_id, &enc)
            else {
                continue; // an older review's shape: made again when opened
            };
            if let Some((k, f)) = c.best() {
                let id = c.ids.iter().find(|(key, _)| key == k).map(|(_, id)| *id);
                ai.insert(
                    job_id,
                    json!({ "score": f.score, "band": f.band, "source": "ai",
                            "resumeId": id, "eligible": f.eligible }),
                );
            }
        }
    }

    let rest: Vec<i32> = ids
        .iter()
        .copied()
        .filter(|id| !ai.contains_key(id))
        .collect();
    let mut scores: serde_json::Map<String, Value> =
        ai.into_iter().map(|(id, v)| (id.to_string(), v)).collect();
    if !rest.is_empty() {
        let jobs = db::matching::jobs(pool, &rest).await?;
        let (vectors, resume_vectors) = match state.embedder.as_ref().filter(|_| ai_on) {
            Some(e) => {
                let model = e.model();
                let vectors: HashMap<i32, Vec<f32>> = db::semantic::job_vectors(pool, &rest, model)
                    .await
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|(id, t)| Some((id, semantic::parse_literal(&t)?)))
                    .filter(|(_, v)| v.len() == DIMS)
                    .collect();
                let resume_vectors: HashMap<Uuid, Vec<f32>> = stored_vectors(&state, user_id)
                    .await
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|(_, s)| s.model == model && s.vector.len() == DIMS)
                    .map(|(id, s)| (id, s.vector))
                    .collect();
                (vectors, resume_vectors)
            }
            None => (HashMap::new(), HashMap::new()),
        };
        let quick = crate::matching::quick_scores(
            &state,
            user_id,
            &stored.profile,
            &jobs,
            &vectors,
            &resume_vectors,
        )
        .await?;
        for (id, s) in quick {
            let score = if s.knockout.is_some() {
                s.score.min(39)
            } else {
                s.score
            };
            scores.insert(
                id.to_string(),
                json!({ "score": score, "band": match_review::Band::of(score), "source": "rules",
                        "resumeId": s.resume_id, "eligible": s.knockout.is_none() }),
            );
        }
    }
    Ok(Json(json!({ "scores": scores })))
}

// ---------------------------------------------------------------------------
// Jobs that fit a resume

#[derive(Deserialize)]
pub struct NearQuery {
    #[serde(default)]
    country: Option<String>,
}

/// `GET /api/me/resumes/{id}/jobs[?country=US|DE]`: the board's jobs whose
/// meaning is closest to this resume, best first, with how much of the
/// board has been embedded so far.
pub async fn jobs_for_resume(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
    Query(q): Query<NearQuery>,
) -> ApiResult<Json<Value>> {
    let embedder = state
        .embedder
        .as_ref()
        .ok_or_else(|| ApiError::Unavailable(NOT_SET_UP.into()))?;
    let user_id = signed.user.id;
    let stored = crate::profile::load(&state, user_id).await?;
    if !stored.profile.ai.resume_match_on() {
        return Ok(Json(json!({ "status": "off", "message": OFF })));
    }
    let resume_id = Uuid::parse_str(id.trim()).map_err(|_| ApiError::NotFound)?;
    let loaded = crate::matching::load_resumes(&state, user_id, 1).await?;
    let l = loaded
        .iter()
        .find(|l| l.resume.id == resume_id)
        .ok_or(ApiError::NotFound)?;
    let model = embedder.model();
    let side = l
        .text
        .as_deref()
        .and_then(|t| resume_side(model, &private_bits(&stored.profile), resume_id, t))
        .ok_or_else(|| {
            ApiError::bad("This resume's text couldn't be read (is it a scanned PDF?).")
        })?;

    let no_tables = |e: ApiError| {
        tracing::error!("jobs for resume: {e:?}");
        ApiError::Unavailable(NO_TABLES.into())
    };
    let vector = match stored_vectors(&state, user_id)
        .await
        .map_err(no_tables)?
        .remove(&resume_id)
        .filter(|s| s.fits(model, &side.key))
    {
        Some(s) => s.vector,
        None => {
            let inputs = [input(model, Side::Resume, "", &side.text)];
            let v = embedder
                .embed(&inputs, MATCH_EMBED_TIME)
                .await
                .map_err(|e| busy(&e))?
                .pop()
                .ok_or(ApiError::Internal)?;
            count_use(&state, embedder, &inputs).await;
            save_resume_vector(&state, model, user_id, &side, &v).await;
            v
        }
    };
    let country = q
        .country
        .as_deref()
        .map(str::trim)
        .filter(|c| matches!(*c, "US" | "DE"));
    let pool = state.pool()?;
    let near =
        db::semantic::nearest_jobs(pool, &semantic::literal(&vector), model, country, NEAR_JOBS)
            .await
            .map_err(|e| no_tables(e.into()))?;
    let (embedded, total) = db::semantic::coverage(pool, model)
        .await
        .map_err(|e| no_tables(e.into()))?;
    let w = Weights::default();
    let fit = |sim: f64| {
        let part =
            ((sim as f32 - w.semantic_low) / (w.semantic_high - w.semantic_low)).clamp(0.0, 1.0);
        (part * 100.0).round() as u8
    };
    Ok(Json(json!({
        "status": "ok",
        "resume": { "id": resume_id, "title": l.resume.title },
        "searched": embedded,
        "total": total,
        "jobs": near.iter().map(|j| json!({
            "id": j.id,
            "company": j.company_name,
            "title": j.job_title,
            "location": j.location,
            "sponsorship": j.sponsorship,
            "country": j.country,
            "entry": j.is_entry_level != 0,
            "mid": j.is_mid_level != 0,
            "similarity": (j.similarity * 1000.0).round() / 1000.0,
            "fit": fit(j.similarity),
        })).collect::<Vec<_>>(),
    })))
}

// ---------------------------------------------------------------------------
// Embedding the board

/// `POST /api/cron/embed` (`Authorization: Bearer $CRON_SECRET`): embeds
/// new and changed jobs for a call's worth of time (a few hundred with
/// Cloudflare, 100 with Gemini). Answers how many it embedded, how many are
/// left, and how long to `wait` before the next call; `error` when the
/// provider stopped it (quota) and `capped` at the day's cap, so the caller
/// stops too.
pub async fn cron(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    crate::alerts::require_cron(&state, &headers)?;
    let embedder = state
        .embedder
        .as_ref()
        .ok_or_else(|| ApiError::Unavailable(NOT_SET_UP.into()))?;
    let pool = state.pool()?;
    let model = embedder.model();
    let (batch, batches) = embedder.cron_batch();
    let started = Instant::now();
    let mut embedded = 0usize;
    let mut error: Option<String> = None;
    let mut capped = false;
    for _ in 0..batches {
        let left = CRON_TIME.saturating_sub(started.elapsed());
        if left < Duration::from_secs(4) {
            break;
        }
        let jobs = db::semantic::jobs_to_embed(pool, model, batch as i64).await?;
        if jobs.is_empty() {
            break;
        }
        let inputs: Vec<EmbedInput> = jobs
            .iter()
            .map(|j| {
                let description =
                    crate::matching::plain_text(j.description.as_deref().unwrap_or(""));
                let profile = crate::matching::job_profile(j);
                let text = semantic::job_text(&profile, &description);
                input(model, Side::Job, &j.job_title, &text)
            })
            .collect();
        let (bucket, cap, adds) = embedder.cron_cap(&inputs);
        let used = db::bump_counter(pool, "global", bucket, &crate::http::today(), 0).await?;
        if used + adds > cap {
            capped = true;
            break;
        }
        match embedder.embed(&inputs, left).await {
            Ok(vectors) => {
                db::bump_counter(pool, "global", bucket, &crate::http::today(), adds).await?;
                for (j, v) in jobs.iter().zip(vectors) {
                    db::semantic::set_job_vector(pool, j.id, model, &semantic::literal(&v)).await?;
                    embedded += 1;
                }
            }
            // Out of this call's time: the next call goes on.
            Err(GeminiError::TimedOut) if embedded > 0 => break,
            Err(e) => {
                error = Some(e.to_string());
                break;
            }
        }
    }
    let (have, total) = db::semantic::coverage(pool, model).await?;
    Ok(Json(json!({
        "embedded": embedded,
        "remaining": (total - have).max(0),
        "provider": embedder.provider(),
        "model": model,
        "wait": embedder.cron_wait(),
        "capped": capped,
        "error": error,
        "seconds": (started.elapsed().as_secs_f32() * 10.0).round() / 10.0,
    })))
}
