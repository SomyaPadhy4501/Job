//! `POST /api/cron/board-check` (CRON_SECRET): the board's AI check
//! (`accounts::board_check`, `migrations/022_board_ai_check.sql`).
//!
//! Each call takes the newest US-board postings not yet read as they are now,
//! marks those with no sentence about a place or a visa as read (no AI), and
//! sends the rest to Groq, up to [`board_check::BATCH`] a request and one
//! request to each of the check's models at once. The verdicts are stored on
//! the job; the board (src/db/pg.js) hides a posting the check placed abroad
//! (`?abroad=hide`, the default) or found refusing sponsorship or needing
//! citizenship (`?restriction=hide`, the default). Never on a page view: only
//! this cron, after each collect (`.github/scripts/board-check.sh`) and from
//! `board-check.yml`.
//!
//! Groq's free tier counts tokens a minute and a day for each model on its
//! own, so spreading the batches over several models multiplies what a day
//! reads. Each model gets one request a call, and the caller waits `wait`
//! seconds between calls (about 5,000 tokens a minute a model, under the
//! 8,000 the free tier allows). At most `BOARD_CHECKS_PER_DAY` requests a
//! model a day (default 300), counted in `usage_counters`, so drafts and AI
//! reviews keep their share of the drafts' model.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde_json::{Value, json};
use time::OffsetDateTime;

use accounts::board_check::{self, BATCH, Posting, VERSION};
use accounts::groq;

use crate::AppState;
use crate::error::{ApiError, ApiResult};

/// The Groq requests' share of a call (Vercel stops the function at 30 s).
const CALL_TIME: Duration = Duration::from_secs(22);
/// Postings looked at per call for each model: most have nothing worth sending.
const LOOK_AT: i64 = 40;
/// Seconds the caller waits between calls.
const WAIT: u64 = 40;
const DEFAULT_PER_DAY: i64 = 300;
/// The board's window (src/config.js `visibleDays`).
const DEFAULT_VISIBLE_DAYS: i64 = 30;
/// Models besides the first, when `GROQ_CHECK_MODELS` isn't set: they take
/// strict JSON schemas on Groq, and each has its own free quota. GPT-OSS 120B
/// is reserved for resume tailoring (`groq::TAILOR_MODEL`), so it's never here.
const MORE_MODELS: [&str; 1] = ["openai/gpt-oss-20b"];
/// The most models one call sends to.
const MAX_MODELS: usize = 4;

fn env_number(name: &str, default: i64) -> i64 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|n| *n > 0)
        .unwrap_or(default)
}

/// The models the check spreads its batches over: `GROQ_CHECK_MODELS`
/// (comma-separated ids) when it names a valid one; else `GROQ_CHECK_MODEL`
/// (or the drafts' model) followed by [`MORE_MODELS`].
fn models(state: &AppState) -> Vec<String> {
    let mut list: Vec<String> = std::env::var("GROQ_CHECK_MODELS")
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|m| groq::valid_model(m))
        .map(str::to_owned)
        .collect();
    if list.is_empty() {
        list.push(match std::env::var("GROQ_CHECK_MODEL") {
            Ok(m) if groq::valid_model(m.trim()) => m.trim().to_owned(),
            _ => state.config.drafts.groq_model.clone(),
        });
        list.extend(MORE_MODELS.iter().map(|m| (*m).to_owned()));
    }
    let mut seen = HashSet::new();
    // The tailoring model is reserved, even when named here.
    let reserved = &state.config.drafts.tailor_model;
    list.retain(|m| m != reserved && seen.insert(m.clone()));
    if list.is_empty() {
        list.push(groq::DEFAULT_MODEL.to_owned());
    }
    list.truncate(MAX_MODELS);
    list
}

/// The start of the board's window, as the ISO-8601 text the jobs table stores.
fn since() -> String {
    let days = env_number("VISIBLE_DAYS", DEFAULT_VISIBLE_DAYS);
    let t = OffsetDateTime::now_utc() - time::Duration::days(days);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    )
}

pub async fn cron(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    crate::alerts::require_cron(&state, &headers)?;
    let client = state
        .groq
        .as_ref()
        .ok_or_else(|| ApiError::Unavailable("The board check needs GROQ_API_KEY.".into()))?;
    let pool = state.pool()?;
    let started = Instant::now();
    let mut models = models(&state);
    // Calls take turns at which model gets the first batch, so near the end
    // of the backlog (one batch a call) no one model's quota does it all.
    let today = crate::http::today();
    let turn = db::bump_counter(pool, "global", "board_check_turn", &today, 1).await?;
    let turn = usize::try_from(turn.unsigned_abs() % models.len() as u64).unwrap_or(0);
    models.rotate_left(turn);
    let since = since();

    let look_at = LOOK_AT * i64::try_from(models.len()).unwrap_or(1);
    let jobs = db::board_check::to_check(pool, VERSION, &since, look_at).await?;
    let mut ready = Vec::new();
    let mut skipped = 0usize;
    for j in jobs {
        let description = crate::matching::plain_text(j.description.as_deref().unwrap_or(""));
        let lines = board_check::excerpts(&description);
        if lines.is_empty() {
            // Nothing about a place or a visa: read, nothing to change.
            db::board_check::save(pool, VERSION, j.id, &db::board_check::Saved::default()).await?;
            skipped += 1;
            continue;
        }
        if ready.len() < BATCH * models.len() {
            let posting = Posting {
                id: j.id,
                title: j.job_title,
                company: j.company_name,
                location: j.location.unwrap_or_default(),
                description,
            };
            ready.push((posting, lines));
        }
    }

    let mut checked = 0usize;
    let mut hidden = 0usize;
    let mut errors: Vec<String> = Vec::new();
    let mut used_models: Vec<String> = Vec::new();
    let mut capped = false;
    if !ready.is_empty() {
        let per_day = env_number("BOARD_CHECKS_PER_DAY", DEFAULT_PER_DAY);
        let mut open = Vec::new();
        for model in &models {
            let used = db::bump_counter(pool, "global", &counter(model), &today, 0).await?;
            if used < per_day {
                open.push(model.clone());
            }
        }
        capped = open.is_empty();

        let mut batches: Vec<Vec<(Posting, Vec<String>)>> = Vec::new();
        let mut ready = ready.into_iter();
        while batches.len() < open.len() {
            let batch: Vec<_> = ready.by_ref().take(BATCH).collect();
            if batch.is_empty() {
                break;
            }
            batches.push(batch);
        }
        // One request a model, all at once. A batch whose model failed goes
        // to a model this call hasn't sent to yet, so one model out of quota
        // doesn't hold postings back.
        let mut spare = std::collections::VecDeque::from(open);
        while !batches.is_empty() && !spare.is_empty() {
            if CALL_TIME.saturating_sub(started.elapsed()) < Duration::from_secs(4) {
                break;
            }
            let mut sends = Vec::new();
            for batch in std::mem::take(&mut batches) {
                let Some(model) = spare.pop_front() else {
                    batches.push(batch);
                    continue;
                };
                // Counted before sending: a refused request still spends quota.
                db::bump_counter(pool, "global", &counter(&model), &today, 1).await?;
                let body = board_check::chat_body(&model, &batch);
                let left = CALL_TIME.saturating_sub(started.elapsed());
                let client = client.clone();
                let answer = tokio::spawn(async move { client.chat(&body, left).await });
                sends.push((model, batch, answer));
            }
            for (model, batch, answer) in sends {
                let raw = match answer.await {
                    Ok(Ok(raw)) => raw,
                    Ok(Err(e)) => {
                        errors.push(format!("{model}: {e}"));
                        batches.push(batch);
                        continue;
                    }
                    Err(_) => {
                        errors.push(format!("{model}: the request stopped"));
                        batches.push(batch);
                        continue;
                    }
                };
                let Some(verdicts) = board_check::read_reply(&raw, &batch) else {
                    errors.push(format!("{model}: unexpected answer from the AI"));
                    batches.push(batch);
                    continue;
                };
                used_models.push(model.clone());
                for v in verdicts {
                    let saved = db::board_check::Saved {
                        us: v.us,
                        country: v.country.as_deref(),
                        restriction: v.restriction,
                        note: v.note.as_deref(),
                        model: Some(&model),
                    };
                    db::board_check::save(pool, VERSION, v.id, &saved).await?;
                    checked += 1;
                    if v.us == Some(false) || !v.restriction.is_empty() {
                        hidden += 1;
                    }
                }
            }
        }
    }
    // An error only when no model answered: one model's quota or outage
    // doesn't stop the others.
    let error = (used_models.is_empty() && !errors.is_empty()).then(|| errors.join("; "));

    let remaining = db::board_check::remaining(pool, VERSION, &since).await?;
    let (abroad, restricted) = db::board_check::hidden(pool).await?;
    Ok(Json(json!({
        "checked": checked,
        "skipped": skipped,
        "hidden": hidden,
        "remaining": remaining,
        "abroad": abroad,
        "restricted": restricted,
        "models": used_models,
        "errors": errors,
        "wait": WAIT,
        "capped": capped,
        "error": error,
        "seconds": (started.elapsed().as_secs_f32() * 10.0).round() / 10.0,
    })))
}

/// Each model's requests today, in `usage_counters`.
fn counter(model: &str) -> String {
    format!("board_check:{model}")
}
