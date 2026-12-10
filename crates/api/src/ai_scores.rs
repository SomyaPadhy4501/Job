//! AI resume scores: every resume of the user scored against one board job
//! by the AI (`accounts::scoring`), in one request, kept so reopening the job
//! shows the same scores (migrations/024_ai_resume_scores.sql).
//!
//! - `GET /api/me/jobs/{id}/ai-scores`: the kept scores, or new ones when
//!   there are none yet or the user's resumes or the job changed since.
//! - `POST /api/me/jobs/{id}/ai-scores`: score again.
//!
//! Groq first, then Gemini (the drafts' keys and models). Counted per user
//! per day (`AI_SCORES_PER_DAY`, owners aren't) and, for the whole server,
//! against the drafts' own daily limit.

use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::{Path, State};
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::gemini::GeminiError;
use accounts::scoring::{self, JobIn, MAX_RESUMES, ResumeIn, Scored};
use accounts::token::sha256;

use crate::AppState;
use crate::auth::Signed;
use crate::error::{ApiError, ApiResult};
use crate::http::today;
use crate::roles::Role;

/// A description shorter than this says too little to score against.
const MIN_DESCRIPTION: usize = 200;

pub async fn show(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    scores(&state, &signed, &id, false).await
}

pub async fn rescore(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    scores(&state, &signed, &id, true).await
}

async fn scores(
    state: &AppState,
    signed: &Signed,
    id: &str,
    fresh: bool,
) -> ApiResult<Json<Value>> {
    let job_id: i32 = id.parse().map_err(|_| ApiError::NotFound)?;
    let user_id = signed.user.id;
    let pool = state.pool()?;
    let job = db::matching::job(pool, job_id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let mut resumes = db::list_resumes(pool, user_id).await?;
    resumes.truncate(MAX_RESUMES);
    if resumes.is_empty() {
        return Ok(Json(json!({ "scores": [], "noResumes": true })));
    }
    let description = job.description.clone().unwrap_or_default();
    let fingerprint = fingerprint(&description, &resumes);
    let keys = state.keyring()?;
    let kept = db::ai_scores::get(pool, user_id, job_id).await?;
    if !fresh && let Some(row) = kept.as_ref().filter(|r| r.fingerprint == fingerprint) {
        let list: Vec<Scored> = keys
            .decrypt(Field::AiScores, &user_id, &row.scores)
            .ok()
            .and_then(|b| serde_json::from_slice::<Vec<Value>>(&b).ok())
            .map(|v| v.into_iter().filter_map(from_json).collect())
            .unwrap_or_default();
        return Ok(Json(answer(
            &resumes,
            &list,
            &row.model,
            row.created_at,
            true,
        )));
    }
    if description.trim().chars().count() < MIN_DESCRIPTION {
        return Err(ApiError::bad(
            "This job has no description to score your resumes against.",
        ));
    }
    if state.groq.is_none() && state.gemini.is_none() {
        return Err(ApiError::Unavailable(
            "AI scores aren't set up on this server.".into(),
        ));
    }
    if Role::of(&state.config, &signed.user) != Role::Owner {
        let max = state.config.ai_scores_per_day;
        crate::auth::rate_limit(
            state,
            &format!("user:{user_id}"),
            "aiscore",
            max,
            &format!("You can get AI scores for {max} jobs a day. Try again tomorrow."),
        )
        .await?;
    }
    if db::bump_counter(pool, "global", "draft", &today(), 1).await? > state.config.drafts.per_day {
        return Err(ApiError::Unavailable(
            "AI scores are paused for today. Try again tomorrow.".into(),
        ));
    }

    // Each resume's text: its stored file text, else what was read from it.
    let texts: std::collections::HashMap<Uuid, String> = db::matching::resume_texts(pool, user_id)
        .await?
        .into_iter()
        .filter_map(|(id, enc)| {
            let text = keys.decrypt(Field::ResumeText, &user_id, &enc?).ok()?;
            Some((id, String::from_utf8(text).ok()?))
        })
        .collect();
    let input: Vec<ResumeIn> = resumes
        .iter()
        .map(|r| ResumeIn {
            id: r.id.to_string(),
            title: shown_title(r),
            text: texts
                .get(&r.id)
                .cloned()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| {
                    crate::resumes::parsed_of(state, user_id, r)
                        .ok()
                        .flatten()
                        .map(|p| crate::drafts::parsed_text(&p))
                        .unwrap_or_default()
                }),
        })
        .filter(|r| !r.text.trim().is_empty())
        .collect();
    if input.is_empty() {
        return Err(ApiError::bad(
            "Your resumes haven't been read yet. Try again in a minute.",
        ));
    }
    let profile = crate::profile::load(state, user_id).await?.profile;
    let prompt = scoring::prompt(
        &JobIn {
            title: job.job_title.clone(),
            company: job.company_name.clone(),
            description,
        },
        &input,
        &profile,
    );
    let ids: Vec<String> = input.iter().map(|r| r.id.clone()).collect();
    let (model, list) = ask(state, &prompt, &ids).await?;
    let bytes = serde_json::to_vec(&list).map_err(|_| ApiError::Internal)?;
    let enc = keys.encrypt(Field::AiScores, &user_id, &bytes);
    let row = db::ai_scores::put(pool, user_id, job_id, &fingerprint, &model, &enc).await?;
    Ok(Json(answer(&resumes, &list, &model, row.created_at, false)))
}

fn shown_title(r: &db::Resume) -> String {
    if r.title.trim().is_empty() {
        r.file_name.clone()
    } else {
        r.title.clone()
    }
}

/// What the scores were made from: the description and each resume's file.
/// Any change (a resume added, replaced or removed) means new scores.
fn fingerprint(description: &str, resumes: &[db::Resume]) -> String {
    let mut parts: Vec<String> = resumes
        .iter()
        .map(|r| format!("{}:{}", r.id, r.file_sha256))
        .collect();
    parts.sort();
    let joined = format!("{}\n{}", parts.join(","), description);
    sha256(joined.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn from_json(v: Value) -> Option<Scored> {
    let list = |k: &str| -> Vec<String> {
        v[k].as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| s.as_str().map(str::to_owned))
            .collect()
    };
    Some(Scored {
        id: v["id"].as_str()?.to_owned(),
        score: u8::try_from(v["score"].as_u64()?.min(100)).ok()?,
        verdict: v["verdict"].as_str().unwrap_or("").to_owned(),
        strengths: list("strengths"),
        gaps: list("gaps"),
    })
}

/// Every resume, best score first; one the AI left out has `score: null`.
fn answer(
    resumes: &[db::Resume],
    list: &[Scored],
    model: &str,
    at: time::OffsetDateTime,
    cached: bool,
) -> Value {
    let mut rows: Vec<Value> = resumes
        .iter()
        .map(|r| {
            let s = list.iter().find(|s| s.id == r.id.to_string());
            json!({
                "resumeId": r.id,
                "title": shown_title(r),
                "isDefault": r.is_default,
                "score": s.map(|s| s.score),
                "verdict": s.map_or("", |s| s.verdict.as_str()),
                "strengths": s.map(|s| s.strengths.clone()).unwrap_or_default(),
                "gaps": s.map(|s| s.gaps.clone()).unwrap_or_default(),
            })
        })
        .collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r["score"].as_i64().unwrap_or(-1)));
    json!({
        "scores": rows,
        // "groq:qwen/…" or a Gemini model: which AI, not the key.
        "model": model.split(':').next_back().unwrap_or(model),
        "provider": if model.starts_with("groq:") { "groq" } else { "gemini" },
        "scoredAt": at.format(&Rfc3339).unwrap_or_default(),
        "cached": cached,
    })
}

/// Groq first (a reply that isn't the scores asked for hands over), then
/// Gemini's models, all within the drafts' time budget.
async fn ask(state: &AppState, prompt: &str, ids: &[String]) -> ApiResult<(String, Vec<Scored>)> {
    let settings = &state.config.drafts;
    let started = Instant::now();
    if let Some(groq) = &state.groq {
        let time = if state.gemini.is_some() {
            settings.budget.mul_f32(0.55).min(Duration::from_secs(15))
        } else {
            settings.budget
        };
        match groq
            .chat(&scoring::chat_body(&settings.groq_model, prompt, ids), time)
            .await
        {
            Ok(raw) => match scoring::parse(&raw, ids) {
                Some(list) => return Ok((format!("groq:{}", settings.groq_model), list)),
                None => eprintln!("ai scores: groq: the reply wasn't the scores asked for"),
            },
            Err(e) => eprintln!("ai scores: groq: {e}"),
        }
    }
    let Some(gemini) = &state.gemini else {
        return Err(ApiError::Unavailable(
            "The AI didn't answer this time. Try again in a minute.".into(),
        ));
    };
    let left = settings.budget.saturating_sub(started.elapsed());
    let (model, raw) = gemini
        .generate_first("score", &settings.models, left, |m| {
            scoring::gemini_body(m, prompt, ids)
        })
        .await
        .map_err(|e| match e {
            GeminiError::Busy(_) => {
                ApiError::Unavailable("The AI is busy. Try again in a minute.".into())
            }
            GeminiError::TimedOut => ApiError::Unavailable(
                "The AI took too long this time. Try again in a minute.".into(),
            ),
            other => {
                eprintln!("ai scores: {other}");
                ApiError::Unavailable("AI scores aren't working right now. Try again later.".into())
            }
        })?;
    let list = scoring::parse(&raw, ids).ok_or_else(|| {
        ApiError::Unavailable("The AI's answer didn't come through. Try again in a minute.".into())
    })?;
    Ok((model, list))
}

/// Every kept score, for the data export.
pub async fn export_json(state: &AppState, user_id: Uuid) -> ApiResult<Value> {
    let pool = state.pool()?;
    let rows = match db::ai_scores::list(pool, user_id).await {
        Ok(rows) => rows,
        // Before migration 024 there's nothing to export.
        Err(db::DbError::NotMigrated) => return Ok(json!([])),
        Err(e) => return Err(e.into()),
    };
    let keys = state.keyring()?;
    let mut out = Vec::new();
    for row in rows {
        let scores: Value = keys
            .decrypt(Field::AiScores, &user_id, &row.scores)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or(Value::Null);
        out.push(json!({
            "jobId": row.job_id,
            "model": row.model,
            "scoredAt": row.created_at.format(&Rfc3339).unwrap_or_default(),
            "scores": scores,
        }));
    }
    Ok(Value::Array(out))
}
