//! Resume match scores: every resume of the user scored against one job.
//!
//! - `GET /api/me/jobs/{id}/match`: a job on the board.
//! - `POST /api/autofill/match`: the extension's page, found on the board by
//!   its address, else scored from the page text it sends (not stored), else
//!   from the title alone.
//! - `GET /api/agent/jobs/{id}/match`: a board job for an apply agent, with
//!   the job's text and the picked resume's text, so the agent can read the
//!   two side by side as well as take the score.
//! - `POST .../match/choice`: the resume the user picked. The numbers stored
//!   with it are recomputed here, never taken from the client.
//!
//! With Gemini set up (and the user's AI match on), each match also gets a
//! semantic part from embeddings (`crate::semantic`); Gemini's written
//! review is its own route (`POST .../match/review`).
//!
//! The scoring itself is `accounts::matching` (no HTTP or SQL). Resumes are
//! read from their stored file text; one parsed before migration 011 has
//! its text read from the file on its first match (a few per request) or by
//! the daily cron, and meanwhile is scored from its parsed fields.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::matching::checks::{JobFacts, PersonFacts, checks};
use accounts::matching::skills::vocabulary;
use accounts::matching::urls::apply_url_candidates;
use accounts::matching::{
    Candidate, Corpus, JobInput, JobProfile, MATCH_VERSION, MatchResult, Month, ResumeInput,
    ResumeProfile, Weights, score_with,
};
use accounts::parser::extract_text;
use accounts::upload::FileKind;

use crate::AppState;
use crate::auth::Signed;
use crate::autofill::TokenUser;
use crate::error::{ApiError, ApiResult};
use crate::http::JsonBody;

/// Page text the extension may send, in characters.
const MAX_PAGE_TEXT: usize = 30_000;
const MAX_TITLE: usize = 300;
/// Resumes whose text is read from their file during one match request.
const BACKFILL_PER_REQUEST: usize = 2;
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long skill rarity counts are reused before they're read again.
const CORPUS_TTL: Duration = Duration::from_secs(3600);
/// The daily cron's share of the function's time.
const CRON_BUDGET: Duration = Duration::from_secs(8);
const CRON_JOB_BATCH: i64 = 200;
const CRON_TEXT_BATCH: i64 = 10;

pub fn today() -> Month {
    let now = OffsetDateTime::now_utc();
    Month {
        year: now.year(),
        month: u32::from(u8::from(now.month())),
    }
}

// ---------------------------------------------------------------------------
// Reading the user's resumes

pub struct Loaded {
    pub resume: db::Resume,
    pub profile: Option<ResumeProfile>,
    /// The file's text, when stored (what embeddings and the AI read).
    pub text: Option<String>,
}

/// The user's stored resumes with their match profiles. Up to `backfill`
/// resumes without stored text have it read from their file first.
pub async fn load_resumes(
    state: &AppState,
    user_id: Uuid,
    backfill: usize,
) -> ApiResult<Vec<Loaded>> {
    let pool = state.pool()?;
    let keys = state.keyring()?;
    // A resume tailored to one company is never the pick for another's job.
    let tailored = crate::tailor::tailored_ids(state, user_id).await;
    let resumes: Vec<db::Resume> = db::list_resumes(pool, user_id)
        .await?
        .into_iter()
        .filter(|r| !tailored.contains(&r.id))
        .collect();
    let texts: HashMap<Uuid, Vec<u8>> = db::matching::resume_texts(pool, user_id)
        .await?
        .into_iter()
        .filter_map(|(id, t)| t.map(|t| (id, t)))
        .collect();
    let today = today();
    let mut left = backfill;
    let mut out = Vec::with_capacity(resumes.len());
    for resume in resumes {
        let mut text: Option<String> = texts
            .get(&resume.id)
            .and_then(|t| keys.decrypt(Field::ResumeText, &user_id, t).ok())
            .and_then(|b| String::from_utf8(b).ok());
        if text.is_none() && left > 0 && resume.parse_status == "parsed" {
            left -= 1;
            text = read_file_text(state, &resume.mime_type, &resume.object_key).await;
            if let Some(t) = &text {
                crate::resumes::store_text(state, user_id, resume.id, Some(t)).await;
            }
        }
        let profile = match &text {
            Some(t) => Some(ResumeProfile::read(
                &ResumeInput {
                    title: &resume.title,
                    tags: &resume.tags,
                    text: t,
                },
                today,
            )),
            None => crate::resumes::parsed_of(state, user_id, &resume)
                .ok()
                .flatten()
                .map(|p| ResumeProfile::from_parsed(&resume.title, &resume.tags, &p, today)),
        };
        out.push(Loaded {
            resume,
            profile,
            text,
        });
    }
    Ok(out)
}

/// Downloads a resume's file and extracts its text, with a time limit.
async fn read_file_text(state: &AppState, mime: &str, key: &str) -> Option<String> {
    let kind = FileKind::from_mime(mime)?;
    let bytes = state.storage.get(key).await.ok()?;
    let job = tokio::task::spawn_blocking(move || extract_text(kind, &bytes).ok());
    tokio::time::timeout(EXTRACT_TIMEOUT, job)
        .await
        .ok()?
        .ok()
        .flatten()
}

// ---------------------------------------------------------------------------
// Skill rarity across the board

static CORPUS: Mutex<Option<(Instant, Arc<Corpus>)>> = Mutex::new(None);

/// How many cached jobs mention each skill, reused for an hour. Empty (every
/// skill counts the same) when the cache can't be read.
async fn corpus(state: &AppState) -> Arc<Corpus> {
    if let Some((at, c)) = CORPUS.lock().unwrap().as_ref()
        && at.elapsed() < CORPUS_TTL
    {
        return c.clone();
    }
    let Ok(pool) = state.pool() else {
        return Arc::new(Corpus::default());
    };
    let corpus = match db::matching::skill_counts(pool, MATCH_VERSION).await {
        Ok((docs, counts)) => {
            let vocab = vocabulary();
            let df = counts
                .into_iter()
                .filter_map(|(name, n)| Some((vocab.lookup(&name)?, u32::try_from(n).ok()?)))
                .collect();
            Arc::new(Corpus::new(u32::try_from(docs).unwrap_or(0), df))
        }
        Err(e) => {
            tracing::warn!("skill counts unavailable: {e}");
            return Arc::new(Corpus::default());
        }
    };
    *CORPUS.lock().unwrap() = Some((Instant::now(), corpus.clone()));
    corpus
}

/// Whether the user needs visa sponsorship, from their profile.
pub(crate) fn needs_sponsorship(profile: &accounts::profile::Profile) -> Option<bool> {
    let auth = &profile.work_auth;
    match (
        auth.requires_sponsorship_now,
        auth.requires_sponsorship_future,
    ) {
        (Some(true), _) | (_, Some(true)) => Some(true),
        (Some(false), Some(false)) | (Some(false), None) => Some(false),
        _ => None,
    }
}

/// The first hard stop among a job's checks (citizenship, clearance, no
/// sponsorship when it's needed), as its sentence.
pub(crate) fn knockout(
    job: &db::matching::MatchJob,
    needs: Option<bool>,
    years: f32,
) -> Option<String> {
    checks(
        &JobFacts {
            sponsorship: &job.sponsorship,
            restriction: &job.restriction,
            yoe_min: job.yoe_min,
            country: &job.country,
        },
        &PersonFacts {
            needs_sponsorship: needs,
            years,
        },
    )
    .into_iter()
    .find(|c| c.status == accounts::matching::checks::Status::Block)
    .map(|c| c.text)
}

/// A board job's rule score for the list: the best resume's score (skills,
/// lines, role, focus, and meaning from stored vectors only: nothing is
/// sent anywhere), and the hard stop if there is one.
pub(crate) struct Quick {
    pub score: u8,
    pub resume_id: Uuid,
    pub knockout: Option<String>,
}

/// [`Quick`] scores for these jobs. Resumes are read once; vectors are the
/// stored ones (a job or resume without one is scored without meaning).
pub(crate) async fn quick_scores(
    state: &AppState,
    user_id: Uuid,
    profile: &accounts::profile::Profile,
    jobs: &[db::matching::MatchJob],
    vectors: &HashMap<i32, Vec<f32>>,
    resume_vectors: &HashMap<Uuid, Vec<f32>>,
) -> ApiResult<HashMap<i32, Quick>> {
    let loaded = load_resumes(state, user_id, 0).await?;
    let corpus = corpus(state).await;
    let candidates: Vec<Candidate<'_>> = loaded
        .iter()
        .map(|l| Candidate {
            id: l.resume.id,
            title: &l.resume.title,
            is_default: l.resume.is_default,
            profile: l.profile.as_ref(),
        })
        .collect();
    if !candidates.iter().any(|c| c.profile.is_some()) {
        return Ok(HashMap::new());
    }
    let needs = needs_sponsorship(profile);
    let mut out = HashMap::new();
    for job in jobs {
        let semantic: HashMap<Uuid, f32> = match vectors.get(&job.id) {
            Some(jv) => resume_vectors
                .iter()
                .map(|(id, rv)| (*id, accounts::matching::semantic::cosine(jv, rv)))
                .collect(),
            None => HashMap::new(),
        };
        // All or nothing, as on the card.
        let semantic = if candidates
            .iter()
            .filter(|c| c.profile.is_some())
            .all(|c| semantic.contains_key(&c.id))
        {
            semantic
        } else {
            HashMap::new()
        };
        let result = score_with(
            &job_profile(job),
            &candidates,
            &corpus,
            &profile.skills,
            &Weights::default(),
            &semantic,
        );
        let Some(best) = result.resumes.iter().find(|r| r.readable) else {
            continue;
        };
        out.insert(
            job.id,
            Quick {
                score: best.score,
                resume_id: best.id,
                knockout: knockout(job, needs, best.years),
            },
        );
    }
    Ok(out)
}

pub(crate) fn job_profile(job: &db::matching::MatchJob) -> JobProfile {
    JobProfile::read(&JobInput {
        title: &job.job_title,
        description: job.description.as_deref().unwrap_or(""),
        role_type: &job.role_type,
    })
}

fn skill_names(job: &JobProfile) -> Vec<String> {
    let vocab = vocabulary();
    job.skills
        .iter()
        .map(|s| vocab.skill(s.skill).name.clone())
        .collect()
}

/// The most keywords the tailoring page scores a resume on.
const MAX_KEYWORDS: usize = 20;

/// The job's skills for the tailoring page's keyword score, heaviest first:
/// `mustHave` when asked for in the title, requirements or duties, else a
/// nice-to-have. Boilerplate and role words ("engineer") are left out.
fn keywords(job: &JobProfile) -> Vec<Value> {
    let vocab = vocabulary();
    let mut skills: Vec<_> = job
        .skills
        .iter()
        .filter(|s| s.section.weight() > 0.0 && !vocab.is_role_word(s.skill))
        .collect();
    skills.sort_by(|a, b| b.weight.total_cmp(&a.weight));
    skills
        .into_iter()
        .take(MAX_KEYWORDS)
        .map(|s| json!({ "name": vocab.skill(s.skill).name, "mustHave": s.section.is_core() }))
        .collect()
}

/// Caches a board job's skills, so the next rarity count includes it.
async fn cache_job(state: &AppState, job_id: i32, profile: &JobProfile) {
    if let Ok(pool) = state.pool()
        && let Err(e) =
            db::matching::cache_job_skills(pool, job_id, MATCH_VERSION, &skill_names(profile)).await
    {
        tracing::warn!("job skills not cached: {e}");
    }
}

// ---------------------------------------------------------------------------
// Scoring

/// The job being scored and where it came from.
pub(crate) struct Target {
    pub job: Option<db::matching::MatchJob>,
    profile: JobProfile,
    /// The description (or page text) as plain text.
    pub description: String,
    /// `board`, `page` or `title`.
    found: &'static str,
    title: String,
    company: String,
}

impl Target {
    fn board(job: db::matching::MatchJob) -> Target {
        Target {
            profile: job_profile(&job),
            description: plain_text(job.description.as_deref().unwrap_or("")),
            found: "board",
            title: job.job_title.clone(),
            company: job.company_name.clone(),
            job: Some(job),
        }
    }

    fn page(title: &str, text: &str) -> Target {
        let found = if text.trim().is_empty() {
            "title"
        } else {
            "page"
        };
        Target {
            profile: JobProfile::read(&JobInput {
                title,
                description: text,
                role_type: "",
            }),
            description: plain_text(text),
            found,
            title: title.to_owned(),
            company: String::new(),
            job: None,
        }
    }
}

pub(crate) struct Scored {
    pub result: MatchResult,
    pub loaded: Vec<Loaded>,
    body: Value,
}

async fn evaluate(
    state: &AppState,
    user_id: Uuid,
    target: &Target,
    preferred: Option<Uuid>,
) -> ApiResult<Scored> {
    let loaded = load_resumes(state, user_id, BACKFILL_PER_REQUEST).await?;
    let stored = crate::profile::load(state, user_id).await?;
    if let Some(job) = &target.job {
        cache_job(state, job.id, &target.profile).await;
    }
    let corpus = corpus(state).await;
    // A tie goes to the resume the extension prefers, else the default.
    let tie_break = |r: &db::Resume| match preferred {
        Some(p) if loaded.iter().any(|l| l.resume.id == p) => r.id == p,
        _ => r.is_default,
    };
    let candidates: Vec<Candidate<'_>> = loaded
        .iter()
        .map(|l| Candidate {
            id: l.resume.id,
            title: &l.resume.title,
            is_default: tie_break(&l.resume),
            profile: l.profile.as_ref(),
        })
        .collect();
    let semantic = crate::semantic::similarities(
        state,
        user_id,
        &stored.profile,
        &crate::semantic::JobSide {
            board_id: target.job.as_ref().map(|j| j.id),
            profile: &target.profile,
            description: &target.description,
        },
        &loaded,
    )
    .await;
    let result = score_with(
        &target.profile,
        &candidates,
        &corpus,
        &stored.profile.skills,
        &Weights::default(),
        &semantic,
    );

    let needs = needs_sponsorship(&stored.profile);
    let best_years = result.resumes.first().map_or(0.0, |r| r.years);
    let job_checks = match &target.job {
        Some(job) => checks(
            &JobFacts {
                sponsorship: &job.sponsorship,
                restriction: &job.restriction,
                yoe_min: job.yoe_min,
                country: &job.country,
            },
            &PersonFacts {
                needs_sponsorship: needs,
                years: best_years,
            },
        ),
        None => Vec::new(),
    };

    let focus: HashMap<Uuid, Vec<&'static str>> = loaded
        .iter()
        .map(|l| {
            (
                l.resume.id,
                l.profile.as_ref().map(|p| p.focus()).unwrap_or_default(),
            )
        })
        .collect();
    let resumes: Vec<Value> = result
        .resumes
        .iter()
        .map(|r| {
            let mut v = serde_json::to_value(r).unwrap_or(Value::Null);
            v["focus"] = json!(focus.get(&r.id).cloned().unwrap_or_default());
            v
        })
        .collect();
    let body = json!({
        "job": {
            "id": target.job.as_ref().map(|j| j.id),
            "title": target.title,
            "company": target.company,
            "found": target.found,
            "titleOnly": result.title_only,
            "skills": result.job_skills,
            "keywords": keywords(&target.profile),
        },
        "checks": job_checks,
        "resumes": resumes,
        "pick": result.pick,
        "version": MATCH_VERSION,
        "ai": {
            // The user may use AI match here (a key is set, it isn't off).
            "allowed": crate::semantic::allowed(state, &stored.profile),
            // This score has the semantic part.
            "semantic": !semantic.is_empty(),
            "model": state
                .embedder
                .as_ref()
                .filter(|_| !semantic.is_empty())
                .map(|e| e.model()),
        },
    });
    Ok(Scored {
        result,
        loaded,
        body,
    })
}

/// A board job scored for the user (the AI review starts from this).
pub(crate) async fn board_scored(
    state: &AppState,
    user_id: Uuid,
    id: &str,
) -> ApiResult<(Target, Scored)> {
    let target = board_target(state, id).await?;
    let scored = evaluate(state, user_id, &target, None).await?;
    Ok((target, scored))
}

async fn board_target(state: &AppState, id: &str) -> ApiResult<Target> {
    let id: i32 = id.parse().map_err(|_| ApiError::NotFound)?;
    let job = db::matching::job(state.pool()?, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    Ok(Target::board(job))
}

/// `GET /api/me/jobs/{id}/match`
pub async fn for_board(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let target = board_target(&state, &id).await?;
    Ok(Json(
        evaluate(&state, signed.user.id, &target, None).await?.body,
    ))
}

/// The most of a resume's text `GET /api/agent/jobs/{id}/match` sends.
const MAX_AGENT_RESUME_TEXT: usize = 20_000;

/// `GET /api/agent/jobs/{id}/match`: the board's score, plus the job's
/// description and the picked resume (the pick, else the best readable one)
/// with its stored text (`null` when none is stored yet).
pub async fn for_agent(
    State(state): State<AppState>,
    who: crate::queue::AgentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let user_id = who.user.id;
    let target = board_target(&state, &id).await?;
    let scored = evaluate(&state, user_id, &target, None).await?;
    let mut body = scored.body;
    let description = target
        .job
        .as_ref()
        .and_then(|j| j.description.as_deref())
        .map(plain_text)
        .unwrap_or_default();
    body["job"]["description"] = json!(accounts::truncate_chars(&description, MAX_DESCRIPTION));
    let picked = scored
        .result
        .pick
        .as_ref()
        .map(|p| p.resume_id)
        .or_else(|| {
            scored
                .result
                .resumes
                .iter()
                .find(|r| r.readable)
                .map(|r| r.id)
        });
    body["resume"] = match picked.and_then(|p| scored.loaded.iter().find(|l| l.resume.id == p)) {
        Some(l) => {
            let text = match db::matching::resume_text(state.pool()?, user_id, l.resume.id).await? {
                Some(enc) => state
                    .keyring()?
                    .decrypt(Field::ResumeText, &user_id, &enc)
                    .ok()
                    .and_then(|b| String::from_utf8(b).ok())
                    .map(|t| accounts::truncate_chars(&t, MAX_AGENT_RESUME_TEXT).to_owned()),
                None => None,
            };
            json!({ "id": l.resume.id, "title": l.resume.title, "text": text })
        }
        None => Value::Null,
    };
    crate::queue::log(
        &state,
        user_id,
        Uuid::nil(),
        crate::queue::Actor::Agent,
        "match",
        None,
        None,
    )
    .await?;
    Ok(Json(body))
}

/// The resume the match picks for a board job and its score, for an agent
/// that fills the form itself (muse.rs): the pick, else the best readable
/// resume. None when the user has no readable resume.
pub(crate) async fn pick_for(
    state: &AppState,
    user_id: Uuid,
    job_id: i32,
) -> ApiResult<Option<(Uuid, String, u8)>> {
    let target = board_target(state, &job_id.to_string()).await?;
    let scored = evaluate(state, user_id, &target, None).await?;
    let result = &scored.result;
    let id = result
        .pick
        .as_ref()
        .map(|p| p.resume_id)
        .or_else(|| result.resumes.iter().find(|r| r.readable).map(|r| r.id));
    Ok(id.and_then(|id| {
        let score = result.resumes.iter().find(|r| r.id == id)?.score;
        Some((
            id,
            result.resumes.iter().find(|r| r.id == id)?.title.clone(),
            score,
        ))
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBody {
    #[serde(default)]
    url: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    preferred_resume_id: Option<String>,
    /// Only for a choice.
    #[serde(default)]
    resume_id: Option<String>,
}

/// The board's job for a page address (an apply link, with its variants),
/// if the board has it. Also used by `POST /api/autofill/draft`.
pub(crate) async fn board_job(
    state: &AppState,
    url: &str,
) -> ApiResult<Option<db::matching::MatchJob>> {
    let urls = apply_url_candidates(accounts::truncate_chars(url, 2000));
    Ok(db::matching::job_by_urls(state.pool()?, &urls).await?)
}

async fn page_target(state: &AppState, b: &PageBody) -> ApiResult<Target> {
    if let Some(job) = board_job(state, &b.url).await? {
        return Ok(Target::board(job));
    }
    let title = accounts::clean_line(accounts::truncate_chars(&b.title, MAX_TITLE));
    if title.is_empty() && b.text.trim().is_empty() {
        return Err(ApiError::bad("Send the job's title or page text."));
    }
    Ok(Target::page(
        &title,
        accounts::truncate_chars(&b.text, MAX_PAGE_TEXT),
    ))
}

fn preferred(b: &PageBody) -> Option<Uuid> {
    b.preferred_resume_id
        .as_deref()
        .and_then(|s| Uuid::parse_str(s).ok())
}

/// `POST /api/autofill/match`
pub async fn for_extension(
    State(state): State<AppState>,
    who: TokenUser,
    JsonBody(b): JsonBody<PageBody>,
) -> ApiResult<Json<Value>> {
    let target = page_target(&state, &b).await?;
    let mut body = evaluate(&state, who.user.id, &target, preferred(&b))
        .await?
        .body;
    // A board job's text, so the extension can show it without re-reading
    // the page. Page and title matches send nothing back.
    if let Some(text) = target.job.as_ref().and_then(|j| j.description.as_deref()) {
        let text = plain_text(text);
        if !text.is_empty() {
            body["job"]["description"] = json!(accounts::truncate_chars(&text, MAX_DESCRIPTION));
        }
    }
    Ok(Json(body))
}

/// The most of a job's description `POST /api/autofill/match` sends.
const MAX_DESCRIPTION: usize = 20_000;

/// Stored descriptions are already plain text (the collector strips HTML);
/// this drops any tag that slipped through and collapses runs of spaces and
/// blank lines. A `<` not followed by a letter, `/` or `!` is text
/// ("< 5 years"), not a tag.
pub(crate) fn plain_text(s: &str) -> String {
    let mut text = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        let tag = c == '<'
            && chars
                .peek()
                .is_some_and(|n| n.is_ascii_alphabetic() || matches!(n, '/' | '!'));
        if !tag {
            text.push(c);
            continue;
        }
        // Skip to the tag's end; an unclosed one ends the text.
        for n in chars.by_ref() {
            if n == '>' {
                break;
            }
        }
        text.push(' ');
    }
    let mut out = String::with_capacity(text.len());
    let mut blank = false;
    for line in text.lines() {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if line.is_empty() {
            blank = !out.is_empty();
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blank { "\n\n" } else { "\n" });
        }
        out.push_str(&line);
        blank = false;
    }
    out
}

// ---------------------------------------------------------------------------
// Recording picks

/// The numbers the scorer gave each resume, for tuning its weights later.
fn features(result: &MatchResult, chosen: Uuid) -> Value {
    json!(
        result
            .resumes
            .iter()
            .enumerate()
            .map(|(rank, r)| json!({
                "chosen": r.id == chosen,
                "rank": rank,
                "readable": r.readable,
                "score": r.score,
                "skills": r.parts.skills,
                "bullets": r.parts.bullets,
                "role": r.parts.role,
                "focus": r.parts.focus,
                "semantic": r.parts.semantic,
                "years": r.years,
            }))
            .collect::<Vec<_>>()
    )
}

async fn record(
    state: &AppState,
    user_id: Uuid,
    scored: &Scored,
    job_id: Option<i32>,
    resume_id: &str,
    source: &str,
) -> ApiResult<Json<Value>> {
    let chosen = Uuid::parse_str(resume_id).map_err(|_| ApiError::NotFound)?;
    if !scored.loaded.iter().any(|l| l.resume.id == chosen) {
        return Err(ApiError::NotFound);
    }
    let top = scored.result.resumes.first().map(|r| r.id);
    db::matching::record_choice(
        state.pool()?,
        &db::matching::NewChoice {
            user_id,
            job_id,
            resume_id: chosen,
            source,
            changed_from_top: top != Some(chosen),
            features: features(&scored.result, chosen),
            scorer_version: MATCH_VERSION,
        },
    )
    .await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChoiceBody {
    resume_id: String,
}

/// `POST /api/me/jobs/{id}/match/choice` `{resumeId}`
pub async fn choose_on_board(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
    JsonBody(b): JsonBody<ChoiceBody>,
) -> ApiResult<Json<Value>> {
    let target = board_target(&state, &id).await?;
    let scored = evaluate(&state, signed.user.id, &target, None).await?;
    let job_id = target.job.as_ref().map(|j| j.id);
    record(
        &state,
        signed.user.id,
        &scored,
        job_id,
        &b.resume_id,
        "board",
    )
    .await
}

/// `POST /api/autofill/match/choice`: the match body plus `resumeId`.
pub async fn choose_in_extension(
    State(state): State<AppState>,
    who: TokenUser,
    JsonBody(b): JsonBody<PageBody>,
) -> ApiResult<Json<Value>> {
    let resume_id = b
        .resume_id
        .clone()
        .ok_or_else(|| ApiError::bad("Say which resume was picked."))?;
    let target = page_target(&state, &b).await?;
    let scored = evaluate(&state, who.user.id, &target, preferred(&b)).await?;
    let job_id = target.job.as_ref().map(|j| j.id);
    record(
        &state,
        who.user.id,
        &scored,
        job_id,
        &resume_id,
        "extension",
    )
    .await
}

// ---------------------------------------------------------------------------
// Resumes page and the daily cron

/// What each resume reads as (families) and its top skills, by id. Empty
/// when the match data can't be read (e.g. before migration 011).
pub async fn focus_by_resume(state: &AppState, user_id: Uuid) -> HashMap<Uuid, Value> {
    let Ok(loaded) = load_resumes(state, user_id, 0).await else {
        return HashMap::new();
    };
    loaded
        .into_iter()
        .filter_map(|l| {
            let p = l.profile?;
            Some((
                l.resume.id,
                json!({ "reads": p.focus(), "topSkills": p.top_skills(5) }),
            ))
        })
        .collect()
}

/// Caches skills for new and changed jobs, reads the text of resumes parsed
/// before migration 011, and sweeps year-old picks, within a time budget.
pub async fn cron(state: &AppState) -> ApiResult<Value> {
    let pool = state.pool()?;
    let started = Instant::now();
    let mut cached = 0usize;
    while started.elapsed() < CRON_BUDGET {
        let jobs = db::matching::jobs_to_cache(pool, MATCH_VERSION, CRON_JOB_BATCH).await?;
        if jobs.is_empty() {
            break;
        }
        for job in &jobs {
            db::matching::cache_job_skills(
                pool,
                job.id,
                MATCH_VERSION,
                &skill_names(&job_profile(job)),
            )
            .await?;
            cached += 1;
            if started.elapsed() >= CRON_BUDGET {
                break;
            }
        }
    }
    let mut texts = 0usize;
    if started.elapsed() < CRON_BUDGET {
        for r in db::matching::resumes_missing_text(pool, CRON_TEXT_BATCH).await? {
            if started.elapsed() >= CRON_BUDGET {
                break;
            }
            if let Some(t) = read_file_text(state, &r.mime_type, &r.object_key).await {
                crate::resumes::store_text(state, r.user_id, r.id, Some(&t)).await;
                texts += 1;
            }
        }
    }
    let swept = db::matching::sweep_choices(pool).await?;
    Ok(json!({ "jobsCached": cached, "resumeTexts": texts, "choicesSwept": swept }))
}
