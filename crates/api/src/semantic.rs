//! AI resume match: Gemini embeddings searched with pgvector, and Gemini's
//! review of how the user's resumes fit one job
//! (migrations/020_semantic_match.sql).
//!
//! - Every match (`matching::evaluate`) asks [`similarities`] for each
//!   resume's cosine to the job, which becomes the score's semantic part.
//!   The job's vector is stored (public data); each resume's is stored
//!   encrypted and made again when its text changes. Any failure (no key,
//!   quota, migration 020 not applied, the user turned it off) leaves the
//!   match as it was: rules only.
//! - `POST /api/me/jobs/{id}/match/review`: [`review`], Gemini's read of the
//!   best resumes against the job, cached per user and job.
//! - `GET /api/me/resumes/{id}/jobs`: [`jobs_for_resume`], the board's jobs
//!   nearest a resume, by pgvector's HNSW index.
//! - `POST /api/cron/embed` (`CRON_SECRET`): [`cron`], embeds new and
//!   changed jobs, called after each collect (`.github/scripts/embed-jobs.sh`).
//!
//! What's sent to Google: job postings, and resume text with contact details
//! removed (`drafting::redact`), the same as AI drafts. Only for users who
//! haven't turned "AI resume match" off on their Profile.

use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::drafting::{private_bits, redact};
use accounts::gemini::{self, EmbedInput, GeminiClient, GeminiError, MAX_EMBED_BATCH};
use accounts::match_review::{self, Review, ReviewJob, ReviewResume};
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
const CRON_BATCHES: usize = 3;
/// Reviews a user (not the owner) may ask for in a day; cached ones are free.
const REVIEWS_PER_USER_PER_DAY: i64 = 40;
const NEAR_JOBS: i64 = 25;

/// `GEMINI_EMBED_MODEL`, else `gemini-embedding-2`.
pub static MODEL: LazyLock<String> = LazyLock::new(|| {
    let set = std::env::var("GEMINI_EMBED_MODEL")
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty());
    match set {
        Some(m) if gemini::valid_model(&m) => m,
        Some(m) => {
            eprintln!(
                "GEMINI_EMBED_MODEL {m:?} isn't a model id; using {}",
                semantic::DEFAULT_MODEL
            );
            semantic::DEFAULT_MODEL.into()
        }
        None => semantic::DEFAULT_MODEL.into(),
    }
});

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
const NOT_SET_UP: &str = "AI resume match isn't set up on this server (no Gemini key).";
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

async fn save_resume_vector(state: &AppState, user_id: Uuid, side: &ResumeSide, vector: &[f32]) {
    let (Ok(keys), Ok(pool)) = (state.keyring(), state.pool()) else {
        return;
    };
    let stored = Stored {
        model: MODEL.clone(),
        key: side.key.clone(),
        vector: vector.to_vec(),
    };
    let enc = keys.encrypt_json(Field::ResumeEmbedding, &user_id, &stored);
    if let Err(e) = db::semantic::set_resume_vector(pool, user_id, side.id, Some(&enc)).await {
        eprintln!("resume vector not stored: {e}");
    }
}

async fn save_job_vector(state: &AppState, job_id: i32, vector: &[f32]) {
    let Ok(pool) = state.pool() else { return };
    if let Err(e) =
        db::semantic::set_job_vector(pool, job_id, &MODEL, &semantic::literal(vector)).await
    {
        eprintln!("job vector not stored: {e}");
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
    state.gemini.is_some() && profile.ai.resume_match_on()
}

/// Each readable resume's embedding cosine to the job, by resume id. Empty
/// (the match is scored by rules alone) when AI match is off or not set up,
/// before migration 020, or when Gemini can't answer in time. All or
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
            eprintln!("semantic match skipped: {e:?}");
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
    let Some(gemini) = state
        .gemini
        .as_ref()
        .filter(|_| profile.ai.resume_match_on())
    else {
        return Ok(HashMap::new());
    };
    let model = MODEL.as_str();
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
        let mut got = gemini
            .embed(model, &inputs, DIMS, MATCH_EMBED_TIME)
            .await
            .map_err(|e| ApiError::Unavailable(e.to_string()))?
            .into_iter();
        if embed_job {
            let v = got.next().ok_or(ApiError::Internal)?;
            if let Some(id) = job.board_id {
                save_job_vector(state, id, &v).await;
            }
            job_vec = Some(v);
        }
        for (side, v) in need.iter().zip(got) {
            save_resume_vector(state, user_id, side, &v).await;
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
        eprintln!("resume vector not cleared: {e}");
    }
    if let Err(e) = db::semantic::clear_reviews(pool, user_id).await {
        eprintln!("match reviews not cleared: {e}");
    }
}

// ---------------------------------------------------------------------------
// The AI review

/// A review as cached (encrypted): what it was made from, and which resume
/// each short id stood for.
#[derive(Serialize, Deserialize)]
struct CachedReview {
    key: String,
    model: String,
    ids: Vec<(String, Uuid)>,
    review: Review,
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
    json!({
        "status": "ok",
        "model": c.model,
        "cached": cached,
        "pick": uuid(c.review.pick.as_str()),
        "why": c.review.why,
        "resumes": c.review.resumes.iter().map(|r| {
            let id = uuid(r.key.as_str());
            json!({
                "id": id,
                "title": title(id),
                "fit": r.fit,
                "verdict": r.verdict,
                "strengths": r.strengths,
                "gaps": r.gaps,
            })
        }).collect::<Vec<_>>(),
    })
}

/// `POST /api/me/jobs/{id}/match/review`: Gemini's review of the user's
/// best resumes (the scorer's top few) for a board job. Cached until the
/// job or one of those resumes changes; `{"status":"off"}` when the user
/// turned AI match off, `{"status":"none"}` with no readable resume.
pub async fn review(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let started = Instant::now();
    let gemini: &GeminiClient = state
        .gemini
        .as_ref()
        .ok_or_else(|| ApiError::Unavailable(NOT_SET_UP.into()))?;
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

    let key = {
        let mut made_of = format!("{}\n{}\n", job.job_title, target.description);
        for (id, r) in &picked {
            made_of.push_str(&format!("{id}\n{}\n", r.text));
        }
        semantic::fingerprint(&format!("review-{}", match_review::VERSION), &made_of)
    };
    let cached = db::semantic::review(pool, user_id, job.id)
        .await
        .map_err(|e| {
            eprintln!("match review cache: {e}");
            ApiError::Unavailable(NO_TABLES.into())
        })?
        .and_then(|enc| {
            keys.decrypt_json::<CachedReview>(Field::MatchReview, &user_id, &enc)
                .ok()
        })
        .filter(|c| c.key == key);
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
    let settings = &state.config.drafts;
    let budget = settings.budget.saturating_sub(started.elapsed());
    let (model, raw) = gemini
        .generate_first("match", &settings.models, budget, |m| {
            match_review::gemini_body(m, &prompt, &resumes)
        })
        .await
        .map_err(|e| {
            eprintln!("match review: {e}");
            busy(&e)
        })?;
    let review = match_review::read_reply(&raw, &resumes).ok_or_else(|| {
        eprintln!("match review: {model}: answer wasn't the JSON asked for");
        busy(&GeminiError::BadResponse)
    })?;
    let c = CachedReview {
        key,
        model,
        ids: picked.iter().map(|(id, r)| (r.key.clone(), *id)).collect(),
        review,
    };
    let enc = keys.encrypt_json(Field::MatchReview, &user_id, &c);
    if let Err(e) = db::semantic::set_review(pool, user_id, job.id, &enc).await {
        eprintln!("match review not cached: {e}");
    }
    Ok(Json(review_body(&c, &scored.loaded, false)))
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
    let gemini = state
        .gemini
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
    let model = MODEL.as_str();
    let side = l
        .text
        .as_deref()
        .and_then(|t| resume_side(model, &private_bits(&stored.profile), resume_id, t))
        .ok_or_else(|| {
            ApiError::bad("This resume's text couldn't be read (is it a scanned PDF?).")
        })?;

    let no_tables = |e: ApiError| {
        eprintln!("jobs for resume: {e:?}");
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
            let v = gemini
                .embed(
                    model,
                    &[input(model, Side::Resume, "", &side.text)],
                    DIMS,
                    MATCH_EMBED_TIME,
                )
                .await
                .map_err(|e| busy(&e))?
                .pop()
                .ok_or(ApiError::Internal)?;
            save_resume_vector(&state, user_id, &side, &v).await;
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

/// `POST /api/cron/embed` (`Authorization: Bearer $CRON_SECRET`): embeds up
/// to a few hundred new or changed jobs. Answers how many it embedded and
/// how many are left; `error` when Gemini stopped it (quota), so the caller
/// stops too.
pub async fn cron(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    crate::alerts::require_cron(&state, &headers)?;
    let gemini = state
        .gemini
        .as_ref()
        .ok_or_else(|| ApiError::Unavailable(NOT_SET_UP.into()))?;
    let pool = state.pool()?;
    let model = MODEL.as_str();
    let started = Instant::now();
    let mut embedded = 0usize;
    let mut error: Option<String> = None;
    for _ in 0..CRON_BATCHES {
        let left = CRON_TIME.saturating_sub(started.elapsed());
        if left < Duration::from_secs(4) {
            break;
        }
        let jobs = db::semantic::jobs_to_embed(pool, model, MAX_EMBED_BATCH as i64).await?;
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
        match gemini.embed(model, &inputs, DIMS, left).await {
            Ok(vectors) => {
                for (j, v) in jobs.iter().zip(vectors) {
                    db::semantic::set_job_vector(pool, j.id, model, &semantic::literal(&v)).await?;
                    embedded += 1;
                }
            }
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
        "model": model,
        "error": error,
    })))
}
