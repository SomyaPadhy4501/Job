//! `POST /api/cron/board-check` (CRON_SECRET): the board's AI check
//! (`accounts::board_check`, `migrations/022_board_ai_check.sql`).
//!
//! Each call takes the newest US-board postings not yet read as they are now,
//! marks those with no sentence about a place or a visa as read (no AI), and
//! sends up to [`board_check::BATCH`] of the rest to Groq in one request. The
//! verdicts are stored on the job; the board (src/db/pg.js) hides a posting
//! the check placed abroad (`?abroad=hide`, the default) or found refusing
//! sponsorship or needing citizenship (`?restriction=hide`, the default).
//! Never on a page view: only this cron, after each collect
//! (`.github/scripts/board-check.sh`) and from `board-check.yml`.
//!
//! Groq's free tier: one request a call, and the caller waits `wait` seconds
//! between calls (about 4,000 tokens a minute, under the 6,000 most free
//! models allow). At most `BOARD_CHECKS_PER_DAY` requests a day (default
//! 300), counted in `usage_counters`, so drafts and AI reviews keep their
//! share of the day's requests.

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

/// The Groq request's share of a call (Vercel stops the function at 30 s).
const CALL_TIME: Duration = Duration::from_secs(22);
/// Postings looked at per call: most have nothing worth sending.
const LOOK_AT: i64 = 40;
/// Seconds the caller waits between calls.
const WAIT: u64 = 40;
const DEFAULT_PER_DAY: i64 = 300;
/// The board's window (src/config.js `visibleDays`).
const DEFAULT_VISIBLE_DAYS: i64 = 30;

fn env_number(name: &str, default: i64) -> i64 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|n| *n > 0)
        .unwrap_or(default)
}

/// `GROQ_CHECK_MODEL` when set to a valid id, else the drafts' model.
fn model(state: &AppState) -> String {
    match std::env::var("GROQ_CHECK_MODEL") {
        Ok(m) if groq::valid_model(m.trim()) => m.trim().to_owned(),
        _ => state.config.drafts.groq_model.clone(),
    }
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
    let model = model(&state);
    let since = since();
    let started = Instant::now();

    let jobs = db::board_check::to_check(pool, VERSION, &since, LOOK_AT).await?;
    let mut batch = Vec::new();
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
        if batch.len() < BATCH {
            let posting = Posting {
                id: j.id,
                title: j.job_title,
                company: j.company_name,
                location: j.location.unwrap_or_default(),
                description,
            };
            batch.push((posting, lines));
        }
    }

    let mut checked = 0usize;
    let mut hidden = 0usize;
    let mut error: Option<String> = None;
    let mut capped = false;
    if !batch.is_empty() {
        let today = crate::http::today();
        let used = db::bump_counter(pool, "global", "board_check", &today, 0).await?;
        if used >= env_number("BOARD_CHECKS_PER_DAY", DEFAULT_PER_DAY) {
            capped = true;
        } else {
            // Counted before sending: a refused request still spends quota.
            db::bump_counter(pool, "global", "board_check", &today, 1).await?;
            let body = board_check::chat_body(&model, &batch);
            let left = CALL_TIME.saturating_sub(started.elapsed());
            match client.chat(&body, left).await {
                Ok(raw) => match board_check::read_reply(&raw, &batch) {
                    Some(verdicts) => {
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
                    None => error = Some("unexpected answer from the AI".into()),
                },
                Err(e) => error = Some(e.to_string()),
            }
        }
    }

    let remaining = db::board_check::remaining(pool, VERSION, &since).await?;
    let (abroad, restricted) = db::board_check::hidden(pool).await?;
    Ok(Json(json!({
        "checked": checked,
        "skipped": skipped,
        "hidden": hidden,
        "remaining": remaining,
        "abroad": abroad,
        "restricted": restricted,
        "model": model,
        "wait": WAIT,
        "capped": capped,
        "error": error,
        "seconds": (started.elapsed().as_secs_f32() * 10.0).round() / 10.0,
    })))
}
