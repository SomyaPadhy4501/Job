//! The apply queue: jobs a user means to apply to, auto-apply, and the
//! groundwork for an agent that prepares applications (docs/agent-apply.md).
//!
//! Who can do what:
//! - the user (web page, cookie): add, remove, set a status by hand, start
//!   auto-apply, and approve an auto-applied summary;
//! - a linked chat: add (`/apply`);
//! - the extension (autofill token): read, and drive auto-apply: take the
//!   next item (`queued` -> `filling`, `approved` -> `submitting`), store a
//!   summary (`filling` -> `prepared` / `needs_you`), report the outcome
//!   (`submitting` -> `submitted` / `needs_you`). It can only submit an item
//!   the user approved, and only the summary they approved (`approved_sha`);
//! - the apply agent (a token with scope `agent`: the runner on the user's
//!   computer, agent/): read, add, move an item to `needs_you`, and
//!   hand in what it filled (`store_summary`: `prepared`, "Approval needed",
//!   stamped `filledBy`). Once the user approved it (`/approve`, with their
//!   edits written into it), the one who filled it sends it: `approved` ->
//!   `submitting` -> `submitted` (only with the approval of the summary it
//!   holds) or `needs_you` (docs/agent-apply.md). Nothing ever submits an
//!   application the user didn't approve (owner's call, 2026-12-10), and
//!   nothing but the user sets `submitted_by_you` or `skipped`.
//!
//! Who works which job (owner's call, 2026-12-10): auto-apply in the
//! extension is first, on the application systems it's ready for
//! ([`AUTO_APPLY_READY`]), as soon as they're queued (`auto_next` adopts
//! them, within the daily limit); the apply agent takes every other site. An
//! item auto-apply owns ([`for_auto_apply`]) is never listed, claimed or
//! moved by the agent.
//!
//! Every change, and every agent call, is written to `apply_events`.
//!
//! An agent that leaves an item `needs_you` may list the questions it
//! couldn't answer (`questions`, encrypted; cleared once the item moves on).
//! The user answers them in Telegram (chat.rs), which saves each answer to
//! the answer bank and moves the item back to `queued` for the agent.
//! Every agent move to `needs_you`, `prepared` or `submitted` is
//! also sent to the user's linked Telegram chat (telegram.rs), unless the
//! call says `quiet` (the `prepared` step right before a submit).

use axum::Json;
use axum::extract::{FromRequestParts, Path, State};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::token::{hex, looks_like_api_token, new_api_token, sha256};
use db::alerts::JobRow;
use db::queue::{Event, QueueRow};

use crate::AppState;
use crate::account::TOKEN_DAYS;
use crate::auth::Signed;
use crate::autofill::TokenUser;
use crate::chat::Channel;
use crate::error::{ApiError, ApiResult};
use crate::http::{JsonBody, parse_id};
use crate::roles::Role;

pub const MAX_ITEMS: i64 = 200;
pub const MAX_NOTE_CHARS: usize = 1000;
pub const AGENT_SCOPE: &str = "agent";
pub const STATUSES: &[&str] = &[
    "queued",
    "filling",
    "prepared",
    "approved",
    "submitting",
    "submitted",
    "needs_you",
    "submitted_by_you",
    "submitted_by_agent",
    "skipped",
];
/// Statuses the user sets by hand. `approved` comes only from approving a
/// summary; `filling` only from the extension; `submitting` and `submitted`
/// only from whoever filled the application (the extension or the apply
/// agent), after that approval. `submitted_by_agent` is the agent's old
/// unapproved submit, kept for history.
pub const USER_TARGETS: &[&str] = &[
    "queued",
    "prepared",
    "needs_you",
    "submitted_by_you",
    "skipped",
];
/// The agent pressed Submit itself, without an approval (before
/// 2026-12-10). Nothing sets it any more; old items keep it.
pub const AGENT_SUBMITTED: &str = "submitted_by_agent";
/// The moves the apply agent makes with an application the user
/// approved on the Queue page (the summary they filled): sending it, sent,
/// or stopped. `submitted` also needs the approval of the summary it holds.
pub const SUBMIT_MOVES: &[(&str, &str)] = &[
    ("approved", "submitting"),
    ("submitting", "submitted"),
    ("submitting", "needs_you"),
];
/// The moves the extension makes while auto-applying, and no others.
pub const EXTENSION_MOVES: &[(&str, &str)] = &[
    ("queued", "filling"),
    ("filling", "prepared"),
    ("filling", "needs_you"),
    ("approved", "submitting"),
    ("submitting", "submitted"),
    ("submitting", "needs_you"),
];
/// Job boards auto-apply never applies through: their own rules forbid
/// automated applying (the extension refuses them too: apply-flows.js).
pub const AUTO_APPLY_BLOCKED: &[&str] = &include!("../../../blocked-sites.json");
pub const AUTO_APPLY_REFUSED: &str = "Auto-apply can't apply through LinkedIn, Indeed, Glassdoor, ZipRecruiter or Monster. Use the employer's own application link.";
/// Application systems the extension knows precisely (apply-flows.js),
/// by host, with the name the Queue page shows. Any other site is auto-
/// applied with careful general rules, and needs you more often.
pub const AUTO_APPLY_KNOWN: &[(&str, &str)] = &[
    ("myworkdayjobs.com", "Workday"),
    ("myworkdaysite.com", "Workday"),
    ("myworkday.com", "Workday"),
    ("oraclecloud.com", "Oracle"),
    ("greenhouse.io", "Greenhouse"),
    ("lever.co", "Lever"),
    ("ashbyhq.com", "Ashby"),
    ("workable.com", "Workable"),
    ("rippling.com", "Rippling"),
    ("rippling-ats.com", "Rippling"),
    ("recruitee.com", "Recruitee"),
    ("pinpointhq.com", "Pinpoint"),
    ("gem.com", "Gem"),
    ("smartrecruiters.com", "SmartRecruiters"),
    ("bamboohr.com", "BambooHR"),
];
/// The application systems auto-apply takes jobs from for now: the ones
/// whose live forms fill completely (scripts/live-form, 2026-12-06/07).
/// Workday, Oracle and every other site come back once they're proven too.
pub const AUTO_APPLY_READY: &[&str] = &[
    "greenhouse.io",
    "lever.co",
    "ashbyhq.com",
    "gem.com",
    "workable.com",
    "rippling.com",
    "rippling-ats.com",
    "pinpointhq.com",
    "recruitee.com",
    "bamboohr.com",
];
pub const AUTO_APPLY_NOT_YET: &str = "Auto-apply works on Greenhouse, Lever, Ashby, Gem, Workable, Rippling, Pinpoint, Recruitee and BambooHR for now. Queue this one for the apply agent instead, or apply yourself.";
/// The longest a summary may be, as stored.
pub const MAX_SUMMARY_BYTES: usize = 200 * 1024;
/// A browser that took an item this long ago and never finished has stopped
/// (a multi-step form with a sign-in and an emailed code can take a while).
pub const STALE_MINUTES: i32 = 30;
/// Statuses an agent may set while filling (sending is [`SUBMIT_MOVES`]).
pub const AGENT_TARGETS: &[&str] = &["prepared", "needs_you"];
/// Statuses an agent may still work on.
pub const AGENT_OPEN: &[&str] = &["queued", "prepared", "needs_you"];
/// Questions an agent may leave on one item, and their length.
pub const MAX_QUESTIONS: usize = 10;
// Up to 500 characters of question plus the agent's choices or suggestions.
pub const MAX_QUESTION_CHARS: usize = 800;
/// Messages an agent may send the user's chat a day (`/api/agent/notify`).
pub const AGENT_NOTES_PER_DAY: i64 = 20;
pub const MAX_AGENT_NOTE_CHARS: usize = 600;
/// How often an agent token's `last_used_at` is refreshed.
pub const AGENT_SEEN_MINUTES: i64 = 5;

/// A question on the application form the agent couldn't answer from the
/// profile or the answer bank.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub label: String,
    #[serde(default)]
    pub required: bool,
    /// Answered in Telegram (saved to the answer bank).
    #[serde(default)]
    pub answered: bool,
}

#[derive(Debug, Deserialize, Default)]
pub struct QuestionIn {
    #[serde(default)]
    label: String,
    #[serde(default)]
    required: bool,
}

/// At most [`MAX_QUESTIONS`], each one line of at most
/// [`MAX_QUESTION_CHARS`]; empty and repeated labels are dropped.
pub fn clean_questions(raw: &[QuestionIn]) -> Vec<Question> {
    let mut out: Vec<Question> = Vec::new();
    for q in raw {
        let line = accounts::clean_line(&q.label);
        let label = accounts::truncate_chars(line.trim(), MAX_QUESTION_CHARS)
            .trim()
            .to_owned();
        if label.is_empty() || out.iter().any(|o| o.label.eq_ignore_ascii_case(&label)) {
            continue;
        }
        out.push(Question {
            label,
            required: q.required,
            answered: false,
        });
        if out.len() == MAX_QUESTIONS {
            break;
        }
    }
    out
}

/// Whether the questions left for the user are done: every required one
/// answered (every one, when none is required).
pub fn questions_done(questions: &[Question]) -> bool {
    if questions.iter().any(|q| q.required) {
        questions.iter().all(|q| !q.required || q.answered)
    } else {
        questions.iter().all(|q| q.answered)
    }
}

/// The next question to ask: an open required one first.
pub fn next_question(questions: &[Question]) -> Option<usize> {
    questions
        .iter()
        .position(|q| q.required && !q.answered)
        .or_else(|| questions.iter().position(|q| !q.answered))
}

pub fn questions_of(state: &AppState, user_id: Uuid, row: &QueueRow) -> ApiResult<Vec<Question>> {
    let Some(enc) = &row.questions else {
        return Ok(Vec::new());
    };
    let keyring = state.keyring()?;
    let questions: Vec<Question> = keyring.decrypt_json(Field::QueueQuestions, &user_id, enc)?;
    Ok(questions)
}

fn sealed_questions(
    state: &AppState,
    user_id: Uuid,
    questions: &[Question],
) -> ApiResult<Option<Vec<u8>>> {
    if questions.is_empty() {
        return Ok(None);
    }
    let keyring = state.keyring()?;
    Ok(Some(keyring.encrypt_json(
        Field::QueueQuestions,
        &user_id,
        &questions,
    )))
}

/// Stores an item's questions as they are now (answered flags).
pub async fn save_questions(
    state: &AppState,
    user_id: Uuid,
    id: Uuid,
    questions: &[Question],
) -> ApiResult<()> {
    let sealed = sealed_questions(state, user_id, questions)?;
    db::queue::set_questions(state.pool()?, user_id, id, sealed.as_deref()).await?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Actor {
    You,
    Chat(Channel),
    Extension,
    Agent,
}

impl Actor {
    pub fn as_str(self) -> &'static str {
        match self {
            Actor::You => "you",
            Actor::Chat(c) => c.as_str(),
            Actor::Extension => "extension",
            Actor::Agent => "agent",
        }
    }
}

/// Whether `actor` may move an item from `from` to `to`.
pub fn may_move(actor: Actor, from: &str, to: &str) -> Result<(), &'static str> {
    if !STATUSES.contains(&to) {
        return Err("Pick a status from the list.");
    }
    match actor {
        Actor::You if !USER_TARGETS.contains(&to) => {
            Err("Use the Submit or Retry buttons on the queue page for that.")
        }
        // Mid-submission the page may already be sent: wait for the result
        // (a stopped browser's job turns to "needs you" by itself).
        Actor::You if from == "submitting" => {
            Err("Your browser is sending this application right now. Wait for it to finish.")
        }
        Actor::You => Ok(()),
        Actor::Extension if EXTENSION_MOVES.contains(&(from, to)) => Ok(()),
        // After your approval: send it (the approval itself is checked by
        // `change`), or stop and hand it back.
        Actor::Agent if SUBMIT_MOVES.contains(&(from, to)) => Ok(()),
        Actor::Agent if !AGENT_TARGETS.contains(&to) => Err(
            "Only an application you approved on the Queue page is submitted, and only you mark one submitted yourself or skipped.",
        ),
        Actor::Agent if !AGENT_OPEN.contains(&from) => {
            Err("This job is no longer waiting for the agent.")
        }
        Actor::Agent => Ok(()),
        // Questions answered in the chat: back to the agent.
        Actor::Chat(_) if from == "needs_you" && to == "queued" => Ok(()),
        Actor::Chat(_) | Actor::Extension => Err("Change the status on the queue page."),
    }
}

fn rfc(t: OffsetDateTime) -> String {
    t.format(&Rfc3339).unwrap_or_default()
}

/// The next moment an idle apply agent asks for its queue: the next
/// multiple of `slot_minutes` since the Unix epoch, strictly after `now`.
/// Every runner asks at the same moments, so one wake of the database serves
/// them all and idle runners cost the same however many users there are
/// (docs/agent-apply.md, "When the agent looks").
pub fn next_poll_at(now: OffsetDateTime, slot_minutes: i64) -> OffsetDateTime {
    let slot = slot_minutes.clamp(1, 24 * 60) * 60;
    let next = (now.unix_timestamp().div_euclid(slot) + 1) * slot;
    OffsetDateTime::from_unix_timestamp(next).unwrap_or(now)
}

/// What the agent and the Queue page are told about the slots: the next
/// slot, the seconds until it (the runner counts from that, so a computer
/// clock that is off doesn't move it off the slot) and the slot length.
fn poll_slots(state: &AppState, now: OffsetDateTime) -> (String, i64, i64) {
    let minutes = state.config.agent_poll_slot_minutes.clamp(1, 24 * 60);
    let next = next_poll_at(now, minutes);
    (rfc(next), (next - now).whole_seconds().max(0), minutes)
}

fn item_json(state: &AppState, user_id: Uuid, row: &QueueRow) -> ApiResult<Value> {
    let note = match &row.note {
        Some(enc) => Some(
            String::from_utf8(state.keyring()?.decrypt(Field::QueueNote, &user_id, enc)?)
                .map_err(|_| ApiError::Internal)?,
        ),
        None => None,
    };
    Ok(json!({
        "id": row.id,
        "jobId": row.job_id,
        "company": row.company,
        "title": row.title,
        "applyUrl": row.apply_url,
        "status": row.status,
        "note": note,
        "questions": questions_of(state, user_id, row)?,
        "addedVia": row.added_via,
        "createdAt": rfc(row.created_at),
        "updatedAt": rfc(row.updated_at),
        "autoApply": row.auto_apply,
        // Auto-apply's (the extension) or the apply agent's.
        "forAutoApply": for_auto_apply(row),
        "autoSystem": auto_apply_system(&row.apply_url),
        "resumeId": row.resume_id,
        // The company's tailored resume, stored with the user's resumes (R-J6):
        // `resumeId` is then the one it was made from.
        "resumeTailored": row.resume_tailored,
        "hasSummary": row.summary_sha.is_some(),
        "approved": row.approved_sha.is_some(),
        // "pc" while the apply agent is filling a queued job; shown under In
        // progress on the Queue page.
        "fillingBy": row.filling_by.as_deref().filter(|_| row.status == "queued"),
    }))
}

fn https_host(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://")?;
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    (!host.is_empty() && host.contains('.') && !host.contains(['@', ':', ' '])).then_some(host)
}
fn on_host(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

/// Whether auto-apply may fill and submit this application: an https link
/// on one of the systems it's ready for ([`AUTO_APPLY_READY`]), never
/// through the job boards that forbid it.
pub fn auto_apply_supported(url: &str) -> bool {
    https_host(url).is_some_and(|host| {
        !AUTO_APPLY_BLOCKED.iter().any(|d| on_host(&host, d))
            && AUTO_APPLY_READY.iter().any(|d| on_host(&host, d))
    })
}

/// Why auto-apply won't take this link.
pub fn auto_apply_refusal(url: &str) -> &'static str {
    match https_host(url) {
        Some(host) if AUTO_APPLY_BLOCKED.iter().any(|d| on_host(&host, d)) => AUTO_APPLY_REFUSED,
        _ => AUTO_APPLY_NOT_YET,
    }
}

/// The application system auto-apply knows precisely for this link, if any.
pub fn auto_apply_system(url: &str) -> Option<&'static str> {
    let host = https_host(url)?;
    AUTO_APPLY_KNOWN
        .iter()
        .find(|(d, _)| on_host(&host, d))
        .map(|(_, name)| *name)
}

/// Whether auto-apply in the extension owns this item: one the user started
/// auto-apply on, or any job on a system it's ready for. The apply agent
/// leaves these alone and takes every other site (owner's call,
/// 2026-12-10). `db::claims` applies the same rule in SQL.
pub fn for_auto_apply(row: &QueueRow) -> bool {
    row.auto_apply || auto_apply_supported(&row.apply_url)
}

pub const FOR_AUTO_APPLY: &str = "Auto-apply in your browser applies to this one (it's on a system auto-apply is ready for), so the agent leaves it alone.";

pub fn items_json(state: &AppState, user_id: Uuid, rows: &[QueueRow]) -> ApiResult<Vec<Value>> {
    rows.iter().map(|r| item_json(state, user_id, r)).collect()
}

pub(crate) async fn log(
    state: &AppState,
    user_id: Uuid,
    item_id: Uuid,
    actor: Actor,
    action: &str,
    from: Option<&str>,
    to: Option<&str>,
) -> ApiResult<()> {
    db::queue::log_event(
        state.pool()?,
        &Event {
            user_id,
            item_id,
            actor: actor.as_str(),
            action,
            from_status: from,
            to_status: to,
        },
    )
    .await?;
    Ok(())
}

/// Logs a move `actor` was refused (the caller returns the refusal).
async fn log_refused(
    state: &AppState,
    user_id: Uuid,
    id: Uuid,
    actor: Actor,
    from: &str,
    to: &str,
) -> ApiResult<()> {
    log(state, user_id, id, actor, "refused", Some(from), Some(to)).await
}

/// A job by its board number (`1234` or `#1234`) or its apply link.
pub async fn find_job(state: &AppState, raw: &str) -> ApiResult<Option<JobRow>> {
    let raw = raw.trim();
    let pool = state.pool()?;
    if let Ok(id) = raw.trim_start_matches('#').parse::<i32>() {
        return Ok(db::alerts::job_by_id(pool, id).await?);
    }
    if raw.starts_with("https://") || raw.starts_with("http://") {
        return Ok(db::alerts::job_by_url(pool, accounts::truncate_chars(raw, 2000)).await?);
    }
    Ok(None)
}

/// Refuses when the queue already holds [`MAX_ITEMS`] jobs.
async fn ensure_room(pool: &sqlx::PgPool, user_id: Uuid) -> ApiResult<()> {
    if db::queue::count_queue(pool, user_id).await? >= MAX_ITEMS {
        return Err(ApiError::Forbidden(format!(
            "Your queue holds {MAX_ITEMS} jobs. Remove some first."
        )));
    }
    Ok(())
}

/// Whether this link goes to a job board nothing here applies through
/// (LinkedIn, Indeed, …; R-B1, R-B5).
pub fn blocked_link(url: &str) -> bool {
    https_host(url).is_some_and(|h| AUTO_APPLY_BLOCKED.iter().any(|d| on_host(&h, d)))
}

/// A company or title as `db::alerts::jobs_named` compares it.
fn name_key(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '#'))
        .collect()
}

/// The employer's own listing among jobs of the same company and title. One:
/// that is it (sources word places differently). Several: the first in the
/// wanted city, else none, since the choice between places is the user's.
fn pick_direct(jobs: Vec<JobRow>, location: Option<&str>) -> Option<JobRow> {
    let mut direct: Vec<JobRow> = jobs
        .into_iter()
        .filter(|j| https_host(&j.apply_url).is_some() && !blocked_link(&j.apply_url))
        .collect();
    if direct.len() <= 1 {
        return direct.pop();
    }
    let city = location?.split(',').next()?.trim().to_lowercase();
    if city.len() < 3
        || matches!(
            city.as_str(),
            "united states" | "usa" | "remote" | "germany"
        )
    {
        return None;
    }
    direct.into_iter().find(|j| {
        j.location
            .as_deref()
            .is_some_and(|l| l.to_lowercase().contains(&city))
    })
}

/// The employer's own listing on the board for a job whose link goes to a
/// blocked job board (some sources, Getro's boards, list LinkedIn links).
async fn direct_job(
    state: &AppState,
    company: &str,
    title: &str,
    location: Option<&str>,
) -> ApiResult<Option<JobRow>> {
    let (company, title) = (name_key(company), name_key(title));
    if company.is_empty() || title.is_empty() {
        return Ok(None);
    }
    let jobs = db::alerts::jobs_named(state.pool()?, &company, &title).await?;
    Ok(pick_direct(jobs, location))
}

/// `job`, or the employer's own listing of it when its link is blocked.
async fn direct_or_same(state: &AppState, job: JobRow) -> ApiResult<JobRow> {
    if !blocked_link(&job.apply_url) {
        return Ok(job);
    }
    let direct = direct_job(
        state,
        &job.company_name,
        &job.job_title,
        job.location.as_deref(),
    )
    .await?;
    Ok(direct.unwrap_or(job))
}

/// A queued item whose link is blocked, pointed at the employer's own listing
/// when the board has it; else as it was.
async fn relink_blocked(state: &AppState, user_id: Uuid, row: QueueRow) -> ApiResult<QueueRow> {
    if row.status != "queued" || !blocked_link(&row.apply_url) {
        return Ok(row);
    }
    let pool = state.pool()?;
    let location = match row.job_id {
        Some(id) => db::alerts::job_by_id(pool, id)
            .await?
            .and_then(|j| j.location),
        None => None,
    };
    let Some(job) = direct_job(state, &row.company, &row.title, location.as_deref()).await? else {
        return Ok(row);
    };
    let Some(new) = db::queue::relink(pool, user_id, row.id, job.id, &job.apply_url).await? else {
        return Ok(row);
    };
    log(state, user_id, new.id, Actor::Agent, "relink", None, None).await?;
    Ok(new)
}

/// Adds a job (or finds it already there). The bool says it's new.
pub async fn add(
    state: &AppState,
    user_id: Uuid,
    job: &JobRow,
    actor: Actor,
) -> ApiResult<(QueueRow, bool)> {
    let job = &direct_or_same(state, job.clone()).await?;
    let pool = state.pool()?;
    ensure_room(pool, user_id).await?;
    let (row, added) = db::queue::add_to_queue(
        pool,
        user_id,
        Some(job.id),
        &job.company_name,
        &job.job_title,
        &job.apply_url,
        actor.as_str(),
    )
    .await?;
    if added {
        log(state, user_id, row.id, actor, "add", None, Some("queued")).await?;
    }
    Ok((row, added))
}

fn clean_note(note: &str) -> ApiResult<Option<String>> {
    let note = note.trim();
    if note.chars().count() > MAX_NOTE_CHARS {
        return Err(ApiError::bad(format!(
            "Keep the note under {MAX_NOTE_CHARS} characters."
        )));
    }
    Ok((!note.is_empty()).then(|| note.to_owned()))
}

/// Moves an item, checking who may, and logs it (refusals too).
/// `questions` (an agent's, for `needs_you`) replace the item's; they are
/// cleared whenever the item moves to any other status.
pub(crate) async fn change(
    state: &AppState,
    user_id: Uuid,
    id: Uuid,
    actor: Actor,
    status: Option<&str>,
    note: Option<&str>,
    questions: Option<Vec<Question>>,
) -> ApiResult<QueueRow> {
    let pool = state.pool()?;
    let note = note.map(clean_note).transpose()?;
    let mut tx = pool.begin().await.map_err(db::DbError::from)?;
    let current = db::queue::lock_item(&mut tx, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let to = status.unwrap_or(&current.status).to_owned();
    let refused = if actor == Actor::Agent && for_auto_apply(&current) {
        Err(FOR_AUTO_APPLY)
    } else {
        may_move(actor, &current.status, &to)
    };
    if let Err(why) = refused {
        drop(tx);
        log_refused(state, user_id, id, actor, &current.status, &to).await?;
        return Err(ApiError::Forbidden(why.into()));
    }
    // Sent: only the application the user approved, exactly as approved.
    if actor == Actor::Agent
        && to == "submitted"
        && (current.approved_sha.is_none() || current.approved_sha != current.summary_sha)
    {
        drop(tx);
        log_refused(state, user_id, id, actor, &current.status, &to).await?;
        return Err(ApiError::Forbidden(
            "Only the application you approved can be submitted.".into(),
        ));
    }
    // None: keep the note. Some(None): clear it. Some(Some(..)): replace it.
    let enc: Option<Option<Vec<u8>>> = match note {
        None => None,
        Some(None) => Some(None),
        Some(Some(n)) => Some(Some(state.keyring()?.encrypt(
            Field::QueueNote,
            &user_id,
            n.as_bytes(),
        ))),
    };
    // None: keep the questions. Some(None): clear them.
    let asked: Option<Option<Vec<u8>>> = if to != "needs_you" {
        current.questions.is_some().then_some(None)
    } else {
        match &questions {
            Some(list) => Some(sealed_questions(state, user_id, list)?),
            None => None,
        }
    };
    let row = db::queue::update_item(
        &mut tx,
        user_id,
        id,
        &to,
        enc.as_ref().map(|n| n.as_deref()),
        asked.as_ref().map(|q| q.as_deref()),
    )
    .await?;
    tx.commit().await.map_err(db::DbError::from)?;
    let action = if to == current.status {
        "note"
    } else {
        "status"
    };
    log(
        state,
        user_id,
        id,
        actor,
        action,
        Some(&current.status),
        Some(&to),
    )
    .await?;
    Ok(row)
}

// ---------------------------------------------------------------------------
// The user (cookie routes)

pub async fn list(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    let rows = db::queue::list_queue(pool, signed.user.id, None, MAX_ITEMS).await?;
    // When the apply agent last asked for this queue (its key's last use,
    // refreshed every AGENT_SEEN_MINUTES), and when an idle one asks next:
    // the Queue page says so, so a job waiting for a stopped agent never
    // reads as one in progress.
    let seen = db::voice::agent_last_seen(pool, signed.user.id).await?;
    let version = db::voice::agent_version(pool, signed.user.id).await?;
    let (next, _, slot) = poll_slots(&state, OffsetDateTime::now_utc());
    Ok(Json(json!({
        "items": items_json(&state, signed.user.id, &rows)?,
        "statuses": STATUSES,
        "max": MAX_ITEMS,
        "agent": {
            "seenAt": seen.map(rfc),
            "nextPollAt": next,
            "slotMinutes": slot,
            "version": version,
        },
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddBody {
    #[serde(default)]
    job_id: Option<i32>,
    #[serde(default)]
    url: String,
    /// Auto-apply: the extension fills it in the background for approval.
    #[serde(default)]
    auto: bool,
    /// The resume to attach ("" for the best match; absent: as it was).
    #[serde(default)]
    resume_id: Option<String>,
    /// The company's tailored resume on the user's device instead, approved
    /// on the board's Auto-apply step (`resumeId`: the one it was made from).
    #[serde(default)]
    resume_tailored: bool,
    /// For a link that isn't on the board: its title and company as the
    /// page that sent it shows them (else they're looked up).
    #[serde(default)]
    title: String,
    #[serde(default)]
    company: String,
    /// The same link's job description, as `look` read it or the user pasted
    /// it: kept with the item, for scoring and tailoring.
    #[serde(default)]
    description: String,
}

#[derive(Deserialize)]
pub struct LookBody {
    #[serde(default)]
    url: String,
}

/// Links looked up per user per day (owners aren't counted).
pub const LOOKS_PER_DAY: i64 = 150;

/// `POST /api/me/queue/look` `{url}`: what a pasted link is, before it's
/// added: `{ jobId, url, company, title, description, read, blocked, match }`.
/// The board's own job when it has it; else read from the link
/// (`crate::posting`), `read` saying from where ("" when only the names could
/// be guessed: the user may paste the description). Nothing is kept.
pub async fn look(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<LookBody>,
) -> ApiResult<Json<Value>> {
    let user_id = signed.user.id;
    let url = crate::links::clean_link(&body.url)?;
    if let Some(job) = find_job(&state, &url).await? {
        let job = direct_or_same(&state, job).await?;
        let (_, scored) =
            crate::matching::board_scored(&state, user_id, &job.id.to_string()).await?;
        return Ok(Json(json!({
            "jobId": job.id,
            "url": job.apply_url,
            "company": job.company_name,
            "title": job.job_title,
            "description": "",
            "read": "board",
            "blocked": blocked_link(&job.apply_url),
            "match": scored.body(),
        })));
    }
    if Role::of(&state.config, &signed.user) != Role::Owner {
        crate::auth::rate_limit(
            &state,
            &format!("user:{user_id}"),
            "look",
            LOOKS_PER_DAY,
            "You've looked up enough links today. Add it without: it's named from the link.",
        )
        .await?;
    }
    let p = crate::posting::read(&url, state.config.look_up_links).await;
    let scored =
        crate::matching::link_match(&state, user_id, &p.company, &p.title, &p.description).await?;
    Ok(Json(json!({
        "jobId": null,
        "url": url,
        "company": p.company,
        "title": p.title,
        "description": p.description,
        "read": p.read,
        "blocked": blocked_link(&url),
        "match": scored,
    })))
}

/// Keeps a link's description with its queue item.
async fn keep_posting(
    state: &AppState,
    user_id: Uuid,
    id: Uuid,
    description: &str,
) -> ApiResult<()> {
    let text = accounts::truncate_chars(
        &crate::matching::plain_text(description),
        crate::posting::MAX_DESCRIPTION,
    )
    .to_owned();
    if text.is_empty() {
        return Ok(());
    }
    let enc = state
        .keyring()?
        .encrypt(Field::QueuePosting, &user_id, text.as_bytes());
    db::postings::put(state.pool()?, user_id, id, &enc).await?;
    Ok(())
}

/// A queued link as a job to tailor to or score: its kept description, else
/// read from the link now (one added before descriptions were kept).
/// Someone else's item is a 404, and so is one on the board (it has its own).
pub(crate) async fn link_job(
    state: &AppState,
    user_id: Uuid,
    id: &str,
) -> ApiResult<db::matching::MatchJob> {
    let id = parse_id(id)?;
    let pool = state.pool()?;
    let row = db::queue::list_queue(pool, user_id, None, MAX_ITEMS)
        .await?
        .into_iter()
        .find(|r| r.id == id && r.job_id.is_none())
        .ok_or(ApiError::NotFound)?;
    let kept = match db::postings::get(pool, user_id, id).await? {
        Some(enc) => {
            let bytes = state
                .keyring()?
                .decrypt(Field::QueuePosting, &user_id, &enc)?;
            Some(String::from_utf8(bytes).map_err(|_| ApiError::Internal)?)
        }
        None => None,
    };
    let description = match kept {
        Some(text) => text,
        None => {
            let p = crate::posting::read(&row.apply_url, state.config.look_up_links).await;
            keep_posting(state, user_id, id, &p.description).await?;
            p.description
        }
    };
    Ok(db::matching::MatchJob {
        id: 0,
        company_name: row.company,
        job_title: row.title,
        apply_url: row.apply_url,
        description: Some(description),
        role_type: String::new(),
        sponsorship: String::new(),
        restriction: String::new(),
        yoe_min: 0,
        is_entry_level: 0,
        is_mid_level: 0,
        country: String::new(),
    })
}

/// `GET /api/me/queue/{id}/match`: a queued link scored like a board job, for
/// the tailoring page.
pub async fn match_link(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let job = link_job(&state, signed.user.id, &id).await?;
    Ok(Json(
        crate::matching::link_match(
            &state,
            signed.user.id,
            &job.company_name,
            &job.job_title,
            job.description.as_deref().unwrap_or(""),
        )
        .await?,
    ))
}

/// The kept descriptions, for the data export.
pub async fn export_postings(state: &AppState, user_id: Uuid) -> ApiResult<Vec<Value>> {
    // None yet, or the table isn't there yet: an empty list.
    let rows = db::postings::all(state.pool()?, user_id)
        .await
        .unwrap_or_default();
    rows.iter()
        .map(|(id, enc)| {
            let bytes = state
                .keyring()?
                .decrypt(Field::QueuePosting, &user_id, enc)?;
            Ok(json!({ "queueId": id, "description": String::from_utf8_lossy(&bytes) }))
        })
        .collect()
}

/// A pasted link that isn't on the board: added as it is, once per link.
async fn add_link(state: &AppState, user_id: Uuid, body: &AddBody) -> ApiResult<(QueueRow, bool)> {
    let url = crate::links::clean_link(&body.url)?;
    let pool = state.pool()?;
    ensure_room(pool, user_id).await?;
    let hint = |s: &str| accounts::truncate_chars(&accounts::clean_line(s), 200).to_owned();
    let (company, title) = if body.title.trim().is_empty() || body.company.trim().is_empty() {
        let (company, title) = crate::links::names_for(&url, state.config.look_up_links).await;
        (
            Some(hint(&body.company))
                .filter(|s| !s.is_empty())
                .unwrap_or(company),
            Some(hint(&body.title))
                .filter(|s| !s.is_empty())
                .unwrap_or(title),
        )
    } else {
        (hint(&body.company), hint(&body.title))
    };
    let (row, added) = db::queue::add_to_queue(
        pool,
        user_id,
        None,
        &company,
        &title,
        &url,
        Actor::You.as_str(),
    )
    .await?;
    if added {
        log(
            state,
            user_id,
            row.id,
            Actor::You,
            "add",
            None,
            Some("queued"),
        )
        .await?;
    }
    Ok((row, added))
}

/// The resume an application attaches, as the user picked it: one of their
/// resumes as it is (`resume`; none: the best match for the job), or the
/// company's tailored resume, which is stored with their resumes (R-J6), so
/// only that choice is kept here (`resume`: the one it was made from).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pick {
    pub resume: Option<Uuid>,
    pub tailored: bool,
}

/// A resume picked for an application: absent (keep), "" (the best match),
/// one of the user's own resumes, or with `tailored` the company's tailored
/// resume (made from that one, if it's still there).
async fn picked_resume(
    state: &AppState,
    user_id: Uuid,
    raw: Option<&str>,
    tailored: bool,
) -> ApiResult<Option<Pick>> {
    let raw = match raw.map(str::trim) {
        Some(raw) => raw,
        None if tailored => "",
        None => return Ok(None),
    };
    if raw.is_empty() {
        return Ok(Some(Pick {
            resume: None,
            tailored,
        }));
    }
    let id = Uuid::parse_str(raw).map_err(|_| ApiError::bad("Pick one of your resumes."))?;
    if db::get_resume(state.pool()?, user_id, id).await?.is_none() {
        return Err(ApiError::bad("Pick one of your resumes."));
    }
    Ok(Some(Pick {
        resume: Some(id),
        tailored,
    }))
}

/// The tailored resume is found by its company (one per company, R-J5), so
/// a job with no company name can't have one.
fn check_pick(row: &QueueRow, pick: Option<Pick>) -> ApiResult<()> {
    if pick.is_some_and(|p| p.tailored) && crate::tailor::company_key(&row.company).is_empty() {
        return Err(ApiError::bad(
            "This job has no company name, so it can’t use a tailored resume.",
        ));
    }
    Ok(())
}

/// The resume the extension attaches, as it names them: one of the user's
/// resumes (null: the best match), or the company's tailored resume as
/// `local:<company key>`: the extension fetches it from
/// `/api/autofill/tailored/{key}/file` (extension/tailored-local.js). Without
/// it there the fill stops and asks.
pub fn resume_for_extension(row: &QueueRow) -> Value {
    let key = crate::tailor::company_key(&row.company);
    if row.resume_tailored && !key.is_empty() {
        return json!(format!("local:{key}"));
    }
    json!(row.resume_id)
}

/// A resume picked for a job the apply agent fills: kept with it while
/// nothing is filled (queued and not being filled, or back from Needs you
/// or Skipped). A filled application keeps the resume it was filled with.
async fn pick_for_agent(
    state: &AppState,
    user_id: Uuid,
    row: QueueRow,
    pick: Option<Pick>,
) -> ApiResult<QueueRow> {
    let Some(pick) = pick else { return Ok(row) };
    check_pick(&row, Some(pick))?;
    let open = matches!(row.status.as_str(), "queued" | "needs_you" | "skipped");
    if !open || (row.status == "queued" && row.filling_by.is_some()) {
        return Err(ApiError::Conflict(
            "This application is already being filled or waits for your approval: its resume can’t change now."
                .into(),
        ));
    }
    Ok(db::queue::set_resume(state.pool()?, user_id, row.id, pick.resume, pick.tailored).await?)
}

pub async fn add_web(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<AddBody>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    // The board's job (by id, or by its link); else a link from anywhere.
    let job = match body.job_id {
        Some(id) => find_job(&state, &id.to_string()).await?,
        None => None,
    };
    let job = match job {
        Some(job) => Some(job),
        None if !body.url.trim().is_empty() => find_job(&state, &body.url).await?,
        None => return Err(ApiError::bad("That job isn’t on the board.")),
    };
    // A link to a blocked job board: the employer's own listing instead, when
    // the board has it (a pasted link needs the names that came with it).
    let job = match job {
        Some(job) => Some(direct_or_same(&state, job).await?),
        None if blocked_link(body.url.trim()) => {
            direct_job(&state, &body.company, &body.title, None).await?
        }
        None => None,
    };
    let apply_url = job
        .as_ref()
        .map_or(body.url.trim(), |j| j.apply_url.as_str());
    if body.auto && !auto_apply_supported(apply_url) {
        return Err(ApiError::bad(auto_apply_refusal(apply_url)));
    }
    // Over the daily limit, or a resume that isn't theirs: refused before
    // anything is added.
    let resume = picked_resume(
        &state,
        signed.user.id,
        body.resume_id.as_deref(),
        body.resume_tailored,
    )
    .await?;
    if body.auto {
        check_auto_limit(&state, &signed).await?;
    }
    let (row, added) = match &job {
        Some(job) => add(&state, signed.user.id, job, Actor::You).await?,
        None => {
            let (row, added) = add_link(&state, signed.user.id, &body).await?;
            keep_posting(&state, signed.user.id, row.id, &body.description).await?;
            (row, added)
        }
    };
    // The resume goes with the job, whoever fills it: auto-apply, or the
    // apply agent (the board's Auto-apply step, web/src/components/ApplyFlow.jsx).
    let row = if body.auto {
        check_pick(&row, resume)?;
        start_auto(&state, &signed, row, false, resume).await?
    } else {
        pick_for_agent(&state, signed.user.id, row, resume).await?
    };
    added_json(&state, signed.user.id, &row, added)
}

/// 201 with the item when it's new, 200 when it was already in the queue.
fn added_json(
    state: &AppState,
    user_id: Uuid,
    row: &QueueRow,
    added: bool,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let status = if added {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((
        status,
        Json(json!({ "item": item_json(state, user_id, row)?, "added": added })),
    ))
}

/// Adds the board job named by `body` for an agent: 201 when new, 200 when
/// it was already in the queue. Only board jobs (an agent can't paste a link
/// from elsewhere), and never auto-apply (that's the user's to start).
async fn add_by(
    state: &AppState,
    user_id: Uuid,
    body: AddBody,
    actor: Actor,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let wanted = match body.job_id {
        Some(id) => id.to_string(),
        None => body.url,
    };
    let job = find_job(state, &wanted).await?.ok_or_else(|| {
        ApiError::bad("That job isn’t on the board. Paste its link from the board.")
    })?;
    let (row, added) = add(state, user_id, &job, actor).await?;
    added_json(state, user_id, &row, added)
}

fn auto_limit_message(max: i64) -> String {
    format!("You can auto-apply to {max} jobs a day. Try again tomorrow.")
}

/// Refuses when today's auto-apply starts are used up (owners aren't counted).
async fn check_auto_limit_user(state: &AppState, user: &db::User) -> ApiResult<()> {
    if Role::of(&state.config, user) == Role::Owner {
        return Ok(());
    }
    let max = state.config.auto_apply_per_day;
    let used = db::get_counter(
        state.pool()?,
        &format!("user:{}", user.id),
        "autoapply",
        &crate::http::today(),
    )
    .await?;
    if used >= max {
        return Err(ApiError::TooMany(auto_limit_message(max)));
    }
    Ok(())
}

async fn check_auto_limit(state: &AppState, signed: &Signed) -> ApiResult<()> {
    check_auto_limit_user(state, &signed.user).await
}

/// Starts auto-apply on an item, unless it's already under way or done.
/// Counts against the daily limit only when it starts.
/// `redraft`: drop the AI drafts kept from earlier fills, so the next fill
/// asks the AI again; otherwise the last fill's drafts are kept for it.
/// `resume`: a resume picked for it (see `picked_resume`).
async fn start_auto_user(
    state: &AppState,
    user: &db::User,
    row: QueueRow,
    redraft: bool,
    resume: Option<Pick>,
    actor: Actor,
) -> ApiResult<QueueRow> {
    let restartable = matches!(row.status.as_str(), "queued" | "needs_you" | "skipped")
        || (row.auto_apply && row.status == "prepared");
    let waiting = row.auto_apply && row.status == "queued";
    let user_id = user.id;
    let row = match resume {
        Some(pick) if restartable => {
            db::queue::set_resume(state.pool()?, user_id, row.id, pick.resume, pick.tailored)
                .await?
        }
        _ => row,
    };
    if !restartable || waiting {
        return Ok(row);
    }
    if Role::of(&state.config, user) != Role::Owner {
        let max = state.config.auto_apply_per_day;
        crate::auth::rate_limit(
            state,
            &format!("user:{user_id}"),
            "autoapply",
            max,
            &auto_limit_message(max),
        )
        .await?;
    }
    keep_drafts(state, user_id, row.id, redraft).await?;
    let pool = state.pool()?;
    let mut tx = pool.begin().await.map_err(db::DbError::from)?;
    let started = db::queue::start_auto(&mut tx, user_id, row.id).await?;
    tx.commit().await.map_err(db::DbError::from)?;
    log(
        state,
        user_id,
        row.id,
        actor,
        "auto",
        Some(&row.status),
        Some("queued"),
    )
    .await?;
    Ok(started)
}

async fn start_auto(
    state: &AppState,
    signed: &Signed,
    row: QueueRow,
    redraft: bool,
    resume: Option<Pick>,
) -> ApiResult<QueueRow> {
    start_auto_user(state, &signed.user, row, redraft, resume, Actor::You).await
}

pub const MAX_ANSWERS: usize = 30;
pub const MAX_ANSWER_CHARS: usize = 4000;

#[derive(Deserialize, Default)]
pub struct AnswerIn {
    #[serde(default)]
    label: String,
    #[serde(default)]
    value: String,
    /// Which control exactly, as the summary names it: its type, and which
    /// of the controls with the same label and type (the second "Company
    /// name" in a work history is 1). Without a type: any with that label.
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    n: u32,
    /// The step of a multi-step form, counted from 0.
    #[serde(default)]
    page: u32,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AutoBody {
    /// Answers for questions the fill couldn't answer, typed on the Queue
    /// page: kept with this job and typed in by the next fill.
    #[serde(default)]
    answers: Vec<AnswerIn>,
    /// Ask the AI again instead of reusing the last fill's drafts.
    #[serde(default)]
    redraft: bool,
    /// The resume to attach ("" for the best match; absent: as it was).
    #[serde(default)]
    resume_id: Option<String>,
    /// The company's tailored resume instead (`resumeId`: the one it was
    /// made from).
    #[serde(default)]
    resume_tailored: bool,
}

async fn save_answers(
    state: &AppState,
    user_id: Uuid,
    id: Uuid,
    answers: &[Value],
) -> ApiResult<()> {
    let enc = if answers.is_empty() {
        None
    } else {
        let bytes = serde_json::to_vec(answers).map_err(|_| ApiError::Internal)?;
        Some(
            state
                .keyring()?
                .encrypt(Field::ApplyAnswers, &user_id, &bytes),
        )
    };
    db::queue::set_answers(state.pool()?, user_id, id, enc.as_deref()).await?;
    Ok(())
}

/// The last fill's AI drafts, kept with the job (`"ai": true`) so the next
/// fill types them again instead of asking the AI for the same questions;
/// your own answer for a question always wins. `redraft` drops them all, and
/// has the AI cover letter written again.
async fn keep_drafts(state: &AppState, user_id: Uuid, id: Uuid, redraft: bool) -> ApiResult<()> {
    let key = |s: &str| accounts::clean_line(s).to_lowercase();
    let kept = answers_json(state, user_id, id).await?;
    let mut answers: Vec<Value> = kept
        .iter()
        .filter(|a| !(redraft && a["ai"] == true))
        .cloned()
        .collect();
    if let Some((enc, _)) = db::queue::summary_of(state.pool()?, user_id, id).await? {
        let summary = decrypt_summary(state, user_id, &enc)?;
        if redraft {
            crate::letters::supersede(state, user_id, &summary).await?;
        }
        let drafted = summary["fields"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|f| !redraft && f["group"] == "drafted");
        for f in drafted {
            let label = accounts::clean_line(accounts::truncate_chars(
                f["label"].as_str().unwrap_or(""),
                400,
            ));
            let value = accounts::truncate_chars(
                f["value"].as_str().unwrap_or("").trim(),
                MAX_ANSWER_CHARS,
            )
            .to_owned();
            if label.is_empty() || value.is_empty() {
                continue;
            }
            let same = |a: &Value| key(a["label"].as_str().unwrap_or("")) == key(&label);
            if answers.iter().any(|a| same(a) && a["ai"] != true) {
                continue;
            }
            answers.retain(|a| !same(a));
            if answers.len() < MAX_ANSWERS {
                answers.push(json!({ "label": label, "value": value, "ai": true }));
            }
        }
    }
    if answers != kept {
        save_answers(state, user_id, id, &answers).await?;
    }
    Ok(())
}

/// The user's answers for one job: `[{label, value}]`.
pub async fn answers_json(state: &AppState, user_id: Uuid, id: Uuid) -> ApiResult<Vec<Value>> {
    let Some(enc) = db::queue::answers_of(state.pool()?, user_id, id).await? else {
        return Ok(Vec::new());
    };
    let bytes = state
        .keyring()?
        .decrypt(Field::ApplyAnswers, &user_id, &enc)?;
    let list: Value = serde_json::from_slice(&bytes).map_err(|_| ApiError::Internal)?;
    Ok(list.as_array().cloned().unwrap_or_default())
}

/// New answers over the ones kept (same question: the new one; an empty
/// value takes it away), at most `MAX_ANSWERS`.
pub fn merge_answers(kept: Vec<Value>, new: &[AnswerIn]) -> ApiResult<Vec<Value>> {
    let key = |s: &str| accounts::clean_line(s).to_lowercase();
    let mut out: Vec<Value> = kept;
    for a in new {
        let label = accounts::clean_line(accounts::truncate_chars(&a.label, 400));
        if label.is_empty() {
            return Err(ApiError::bad("Each answer needs its question."));
        }
        let kind: String = a
            .kind
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(20)
            .collect();
        let value = accounts::truncate_chars(a.value.trim(), MAX_ANSWER_CHARS).to_owned();
        // The same control: same label, and the same place when both say.
        out.retain(|x| {
            let same_place = x["type"]
                .as_str()
                .is_none_or(|t| kind.is_empty() || t == kind)
                && (kind.is_empty()
                    || x["type"].is_null()
                    || (x["n"].as_u64() == Some(u64::from(a.n))
                        && x["page"].as_u64().unwrap_or(0) == u64::from(a.page)));
            !(key(x["label"].as_str().unwrap_or("")) == key(&label) && same_place)
        });
        if !value.is_empty() {
            out.push(if kind.is_empty() {
                json!({ "label": label, "value": value })
            } else if a.page > 0 {
                json!({ "label": label, "value": value, "type": kind, "n": a.n, "page": a.page })
            } else {
                json!({ "label": label, "value": value, "type": kind, "n": a.n })
            });
        }
    }
    if out.len() > MAX_ANSWERS {
        return Err(ApiError::bad(
            "That's too many answers for one application.",
        ));
    }
    Ok(out)
}

/// One of the user's queued jobs, if auto-apply may take its link.
async fn auto_row(state: &AppState, user_id: Uuid, id: Uuid) -> ApiResult<QueueRow> {
    let row = db::queue::list_queue(state.pool()?, user_id, None, MAX_ITEMS)
        .await?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or(ApiError::NotFound)?;
    if !auto_apply_supported(&row.apply_url) {
        return Err(ApiError::bad(auto_apply_refusal(&row.apply_url)));
    }
    Ok(row)
}

/// `POST /api/me/queue/{id}/auto` `{answers?}`: (re)start auto-apply on a
/// job, with any answers typed for it on the Queue page.
pub async fn auto_web(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<AutoBody>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let user_id = signed.user.id;
    let row = auto_row(&state, user_id, id).await?;
    let resume = picked_resume(
        &state,
        user_id,
        body.resume_id.as_deref(),
        body.resume_tailored,
    )
    .await?;
    check_pick(&row, resume)?;
    if !body.answers.is_empty() {
        let answers = merge_answers(answers_json(&state, user_id, id).await?, &body.answers)?;
        save_answers(&state, user_id, id, &answers).await?;
    }
    let row = start_auto(&state, &signed, row, body.redraft, resume).await?;
    Ok(Json(item_json(&state, user_id, &row)?))
}

/// Each auto-applied item's summary, for the data export.
pub async fn export_summaries(
    state: &AppState,
    user_id: Uuid,
    rows: &[QueueRow],
) -> ApiResult<Vec<Value>> {
    let mut out = Vec::new();
    for row in rows.iter().filter(|r| r.auto_apply) {
        let summary = match db::queue::summary_of(state.pool()?, user_id, row.id).await? {
            Some((enc, _)) => decrypt_summary(state, user_id, &enc)?,
            None => Value::Null,
        };
        let answers = answers_json(state, user_id, row.id).await?;
        if !summary.is_null() || !answers.is_empty() {
            out.push(json!({ "itemId": row.id, "summary": summary, "answers": answers }));
        }
    }
    Ok(out)
}

pub(crate) fn decrypt_summary(state: &AppState, user_id: Uuid, enc: &[u8]) -> ApiResult<Value> {
    let bytes = state
        .keyring()?
        .decrypt(Field::ApplySummary, &user_id, enc)?;
    serde_json::from_slice(&bytes).map_err(|_| ApiError::Internal)
}

/// `GET /api/me/queue/{id}/summary`: everything the extension filled in.
pub async fn summary(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let user_id = signed.user.id;
    let (enc, sha) = db::queue::summary_of(state.pool()?, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    Ok(Json(json!({
        "summary": decrypt_summary(&state, user_id, &enc)?,
        "summarySha": sha,
        "answers": answers_json(&state, user_id, id).await?,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApproveBody {
    summary_sha: String,
    /// Answers the user changed while reading it: each replaces the value
    /// of its own field (label, type, which one of that label, step). The
    /// application is then sent with them.
    #[serde(default)]
    edits: Vec<AnswerIn>,
}

/// The summary with the user's edits in place: each edit's value in its
/// own field (marked `edited`), and an edited question no longer listed as
/// missing. An edit whose field isn't on the summary is refused.
pub fn apply_edits(mut summary: Value, edits: &[AnswerIn]) -> ApiResult<Value> {
    let same =
        |a: &str, b: &str| accounts::clean_line(a).eq_ignore_ascii_case(&accounts::clean_line(b));
    let mut filled: Vec<String> = Vec::new();
    {
        let Some(fields) = summary.get_mut("fields").and_then(Value::as_array_mut) else {
            return Err(ApiError::bad("This application has nothing to edit."));
        };
        for e in edits {
            let value = accounts::truncate_chars(e.value.trim(), MAX_ANSWER_CHARS).to_owned();
            let field = fields.iter_mut().find(|f| {
                same(f["label"].as_str().unwrap_or(""), &e.label)
                    && f["type"].as_str().unwrap_or("") == e.kind
                    && f["n"].as_u64().unwrap_or(0) == u64::from(e.n)
                    && f["page"].as_u64().unwrap_or(0) == u64::from(e.page)
            });
            let Some(field) = field else {
                return Err(ApiError::bad(format!(
                    "“{}” isn't on this application any more. Read it again.",
                    accounts::truncate_chars(&e.label, 80)
                )));
            };
            if !value.is_empty() {
                filled.push(e.label.clone());
            }
            field["value"] = json!(value);
            field["edited"] = json!(true);
        }
    }
    if let Some(missing) = summary.get_mut("missing").and_then(Value::as_array_mut) {
        missing.retain(|m| !filled.iter().any(|l| same(m.as_str().unwrap_or(""), l)));
    }
    Ok(summary)
}

/// `POST /api/me/queue/{id}/approve` `{summarySha, edits?}`: the user's
/// go-ahead to submit exactly the application they read (its hash), with
/// any answers they changed there. Whoever filled it (the extension or the
/// apply agent) fills it again with exactly that, checks it, and sends it.
/// The only way to `approved`.
pub async fn approve(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<ApproveBody>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let user_id = signed.user.id;
    let pool = state.pool()?;
    let mut tx = pool.begin().await.map_err(db::DbError::from)?;
    let current = db::queue::lock_item(&mut tx, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    if current.status != "prepared" {
        return Err(ApiError::Conflict(
            "This application isn't waiting for your approval.".into(),
        ));
    }
    if current.summary_sha.as_deref() != Some(body.summary_sha.trim()) {
        return Err(ApiError::Conflict(
            "The summary changed since you opened it. Read it again before submitting.".into(),
        ));
    }
    // A summary with required questions still empty (one moved back to
    // "prepared" by hand) is never sent.
    let Some((enc, _)) = db::queue::summary_of(&mut *tx, user_id, id).await? else {
        return Err(ApiError::Conflict(
            "This application isn't waiting for your approval.".into(),
        ));
    };
    if body.edits.len() > MAX_ANSWERS * 4 {
        return Err(ApiError::bad("Too many changes at once."));
    }
    let read = decrypt_summary(&state, user_id, &enc)?;
    let edited = !body.edits.is_empty();
    let summary = if edited {
        apply_edits(read, &body.edits)?
    } else {
        read
    };
    if !missing_of(&summary).is_empty() {
        return Err(ApiError::Conflict(
            "Some required questions are still empty. Answer them before you submit, or apply yourself."
                .into(),
        ));
    }
    // With changes, the application approved is the one with them in.
    let sha = if edited {
        let bytes = check_summary(&summary)?;
        let sha = hex(&sha256(&bytes));
        let enc = state
            .keyring()?
            .encrypt(Field::ApplySummary, &user_id, &bytes);
        db::queue::update_summary(&mut *tx, user_id, id, &enc, &sha).await?;
        sha
    } else {
        body.summary_sha.trim().to_owned()
    };
    let row = db::queue::approve(&mut tx, user_id, id, &sha).await?;
    tx.commit().await.map_err(db::DbError::from)?;
    log(
        &state,
        user_id,
        id,
        Actor::You,
        "approve",
        Some("prepared"),
        Some("approved"),
    )
    .await?;
    Ok(Json(item_json(&state, user_id, &row)?))
}

#[derive(Deserialize)]
pub struct ChangeBody {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    note: Option<String>,
}

pub async fn update(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<ChangeBody>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let row = change(
        &state,
        signed.user.id,
        id,
        Actor::You,
        body.status.as_deref(),
        body.note.as_deref(),
        None,
    )
    .await?;
    Ok(Json(item_json(&state, signed.user.id, &row)?))
}

pub async fn remove(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let id = parse_id(&id)?;
    let user_id = signed.user.id;
    if !db::queue::delete_item(state.pool()?, user_id, id).await? {
        return Err(ApiError::NotFound);
    }
    log(&state, user_id, id, Actor::You, "remove", None, None).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn events(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let events = db::queue::list_events(state.pool()?, signed.user.id, id).await?;
    Ok(Json(json!({ "events": events })))
}

#[derive(Deserialize, Default)]
pub struct AgentTokenBody {
    #[serde(default)]
    label: String,
}

/// A token for an apply agent. Shown once, like an extension token, and
/// revoked the same way (`DELETE /api/me/tokens/{id}`).
pub async fn create_agent_token(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<AgentTokenBody>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    signed.require_recent()?;
    let pool = state.pool()?;
    let user_id = signed.user.id;
    if db::list_tokens(pool, user_id).await?.len() as i64 >= state.config.max_tokens {
        return Err(ApiError::Forbidden(format!(
            "You can have {} tokens. Revoke one first.",
            state.config.max_tokens
        )));
    }
    let label = accounts::clean_line(&body.label);
    let label = if label.is_empty() {
        "Apply agent".to_owned()
    } else {
        accounts::truncate_chars(&label, 60).to_owned()
    };
    let new = new_api_token();
    let expires = OffsetDateTime::now_utc() + Duration::days(TOKEN_DAYS);
    let info =
        db::queue::create_agent_token(pool, user_id, &new.hash, &new.prefix, &label, Some(expires))
            .await?;
    db::audit(pool, Some(user_id), "agent_token_create").await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "token": new.token, "info": info })),
    ))
}

// ---------------------------------------------------------------------------
// The extension (autofill token)

/// Sets a note on an item the extension or a stale sweep moved (encrypted).
async fn note_on(state: &AppState, user_id: Uuid, id: Uuid, note: &str) -> ApiResult<()> {
    let pool = state.pool()?;
    let note = clean_note(accounts::truncate_chars(note, MAX_NOTE_CHARS))?;
    let enc = match &note {
        Some(n) => Some(
            state
                .keyring()?
                .encrypt(Field::QueueNote, &user_id, n.as_bytes()),
        ),
        None => None,
    };
    let mut tx = pool.begin().await.map_err(db::DbError::from)?;
    if let Some(row) = db::queue::lock_item(&mut tx, user_id, id).await? {
        db::queue::update_item(
            &mut tx,
            user_id,
            id,
            &row.status,
            Some(enc.as_deref()),
            None,
        )
        .await?;
    }
    tx.commit().await.map_err(db::DbError::from)?;
    Ok(())
}

/// Items a browser took (to fill, or to send after the approval) more than
/// [`STALE_MINUTES`] ago and never finished: moved to `needs_you` with a
/// note. Whoever asks for work next (the extension, the agent) does it.
pub(crate) async fn reap_stopped(state: &AppState, user_id: Uuid, by: Actor) -> ApiResult<()> {
    for (id, from) in db::queue::reap_stale(state.pool()?, user_id, STALE_MINUTES).await? {
        // Stopped while sending: the application may well have gone through
        // (a reloaded extension forgets it was waiting for the confirmation),
        // and Retry would send it again.
        let note = if from == "submitting" {
            "It stopped while it was sending this application, so it may well have gone through. Check your email or the site first, then mark it Submitted. Don't send it again unless you know it wasn't sent."
        } else {
            "Your browser stopped before it finished. Press Retry to try again."
        };
        note_on(state, user_id, id, note).await?;
        log(
            state,
            user_id,
            id,
            by,
            "stale",
            Some(&from),
            Some("needs_you"),
        )
        .await?;
    }
    Ok(())
}

/// `POST /api/autofill/autoapply/next`: the extension's next piece of work,
/// taken for it: an approved application to submit (with the summary the
/// user approved), else a queued one to fill. `{ "item": null }` when there's
/// none. Items a browser took and never finished go to `needs_you` first.
pub async fn auto_next(State(state): State<AppState>, who: TokenUser) -> ApiResult<Json<Value>> {
    let user_id = who.user.id;
    let pool = state.pool()?;
    reap_stopped(&state, user_id, Actor::Extension).await?;
    // A job on a system auto-apply is ready for is taken as soon as it's
    // queued ("Add to queue" is enough), while today's auto-apply limit
    // lasts (owners aren't counted).
    let owner = Role::of(&state.config, &who.user) == Role::Owner;
    let subject = format!("user:{user_id}");
    let max = state.config.auto_apply_per_day;
    let adopt =
        owner || db::get_counter(pool, &subject, "autoapply", &crate::http::today()).await? < max;
    let Some((row, adopted)) =
        db::queue::claim_next(pool, user_id, AUTO_APPLY_READY, adopt).await?
    else {
        return Ok(Json(json!({ "item": null })));
    };
    if adopted {
        if !owner {
            db::bump_counter(pool, &subject, "autoapply", &crate::http::today(), 1).await?;
        }
        log(
            &state,
            user_id,
            row.id,
            Actor::Extension,
            "auto",
            Some("queued"),
            Some("queued"),
        )
        .await?;
    }
    let (task, from) = if row.status == "submitting" {
        ("submit", "approved")
    } else {
        ("fill", "queued")
    };
    log(
        &state,
        user_id,
        row.id,
        Actor::Extension,
        "claim",
        Some(from),
        Some(&row.status),
    )
    .await?;
    let mut item = json!({
        "id": row.id,
        "task": task,
        "url": row.apply_url,
        "company": row.company,
        "title": row.title,
    });
    if task == "fill" {
        item["answers"] = json!(answers_json(&state, user_id, row.id).await?);
        item["resumeId"] = resume_for_extension(&row);
    }
    if task == "submit" {
        // Only the summary the user approved is ever submitted.
        let approved = db::queue::summary_of(pool, user_id, row.id).await?;
        match approved {
            Some((enc, sha)) if row.approved_sha.as_deref() == Some(sha.as_str()) => {
                item["summary"] = decrypt_summary(&state, user_id, &enc)?;
                item["summarySha"] = json!(sha);
            }
            _ => {
                let row = change(
                    &state,
                    user_id,
                    row.id,
                    Actor::Extension,
                    Some("needs_you"),
                    Some("The approved summary is gone. Press Retry to fill it again."),
                    None,
                )
                .await?;
                return Ok(Json(json!({ "item": null, "stopped": row.id })));
            }
        }
    }
    Ok(Json(json!({ "item": item })))
}

/// Questions the summary says still need the user, as one short note.
fn missing_of(summary: &Value) -> Vec<String> {
    summary
        .get("missing")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(|s| accounts::clean_line(accounts::truncate_chars(s, 200)))
                .filter(|s| !s.is_empty())
                .take(50)
                .collect()
        })
        .unwrap_or_default()
}

/// A summary as the extension sends it: an object with a list of fields.
fn check_summary(summary: &Value) -> ApiResult<Vec<u8>> {
    let fields = summary.get("fields").and_then(Value::as_array);
    if !summary.is_object() || fields.is_none_or(|f| f.len() > 400) {
        return Err(ApiError::bad("Send the summary as { fields: [...] }."));
    }
    let bytes = serde_json::to_vec(summary).map_err(|_| ApiError::Internal)?;
    if bytes.len() > MAX_SUMMARY_BYTES {
        return Err(ApiError::TooLarge("That summary is too long.".into()));
    }
    Ok(bytes)
}

#[derive(Deserialize)]
pub struct SummaryBody {
    summary: Value,
}

/// Who filled an application, as the server stamped its summary
/// (`filledBy`): "extension" or "agent" ("muse" on a few from before Muse
/// was retired). Older summaries are the extension's.
pub fn filled_by(summary: &Value) -> &str {
    summary
        .get("filledBy")
        .and_then(Value::as_str)
        .unwrap_or("extension")
}

/// Who filled this item's application, from its stored summary.
pub(crate) async fn filled_by_of(
    state: &AppState,
    user_id: Uuid,
    row: &QueueRow,
) -> ApiResult<String> {
    let Some((enc, _)) = db::queue::summary_of(state.pool()?, user_id, row.id).await? else {
        return Ok(String::new());
    };
    Ok(filled_by(&decrypt_summary(state, user_id, &enc)?).to_owned())
}

/// Stores what `actor` filled in (stamped with who it was) and moves the
/// item on: `prepared` ("Approval needed") or `needs_you` when a required
/// question is still empty. The extension only for auto-apply's items, the
/// apply agent only for the others, from a status it works on.
pub(crate) async fn store_summary(
    state: &AppState,
    user_id: Uuid,
    id: Uuid,
    actor: Actor,
    mut summary: Value,
) -> ApiResult<QueueRow> {
    if let Some(obj) = summary.as_object_mut() {
        obj.insert("filledBy".into(), json!(actor.as_str()));
    }
    let bytes = check_summary(&summary)?;
    let missing = missing_of(&summary);
    let to = if missing.is_empty() {
        "prepared"
    } else {
        "needs_you"
    };
    let sha = hex(&sha256(&bytes));
    let keys = state.keyring()?;
    let enc = keys.encrypt(Field::ApplySummary, &user_id, &bytes);
    let note = (!missing.is_empty()).then(|| {
        let text = format!(
            "It couldn't answer these: {}. Answer them below, or apply yourself.",
            missing.join("; ")
        );
        keys.encrypt(
            Field::QueueNote,
            &user_id,
            accounts::truncate_chars(&text, MAX_NOTE_CHARS).as_bytes(),
        )
    });
    let pool = state.pool()?;
    let mut tx = pool.begin().await.map_err(db::DbError::from)?;
    let current = db::queue::lock_item(&mut tx, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let allowed = match actor {
        Actor::Extension => may_move(actor, &current.status, to).and_then(|()| {
            current
                .auto_apply
                .then_some(())
                .ok_or("This job isn't being auto-applied.")
        }),
        Actor::Agent if for_auto_apply(&current) => Err(FOR_AUTO_APPLY),
        Actor::Agent => may_move(actor, &current.status, to),
        _ => Err("Only the extension or the apply agent fills applications."),
    };
    if let Err(why) = allowed {
        drop(tx);
        log_refused(state, user_id, id, actor, &current.status, to).await?;
        return Err(ApiError::Conflict(why.into()));
    }
    let row =
        db::queue::save_summary(&mut tx, user_id, id, &enc, &sha, to, note.as_deref()).await?;
    tx.commit().await.map_err(db::DbError::from)?;
    log(
        state,
        user_id,
        id,
        actor,
        "summary",
        Some(&current.status),
        Some(to),
    )
    .await?;
    Ok(row)
}

/// `PUT /api/autofill/autoapply/{id}/summary`: what the extension filled in.
/// The item waits for approval (`prepared`), or for the user (`needs_you`)
/// when a required question is still empty.
pub async fn auto_summary(
    State(state): State<AppState>,
    who: TokenUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<SummaryBody>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let user_id = who.user.id;
    let row = store_summary(&state, user_id, id, Actor::Extension, body.summary).await?;
    Ok(Json(item_json(&state, user_id, &row)?))
}

/// `PUT /api/agent/queue/{id}/summary` `{summary}`: everything the apply
/// agent filled in, in auto-apply's format (the extension in its browser
/// writes it). The job waits on the Queue page for the user's approval
/// ("Approval needed"), or for their answers.
pub async fn agent_summary(
    State(state): State<AppState>,
    who: AgentUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<SummaryBody>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let user_id = who.user.id;
    let row = store_summary(&state, user_id, id, Actor::Agent, body.summary).await?;
    db::claims::release(state.pool()?, user_id, id).await?;
    crate::telegram::agent_update(&state, user_id, &row).await;
    Ok(Json(item_json(&state, user_id, &row)?))
}

/// `GET /api/autofill/queue/{id}/approved`: the application the user
/// approved for a job the apply agent filled, for the extension in the
/// agent's browser, which types it in and checks every field before the
/// agent presses Submit. Only while it's approved or being sent, and only
/// the summary the user approved.
pub async fn approved_for_extension(
    State(state): State<AppState>,
    who: TokenUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let user_id = who.user.id;
    let row = db::queue::get_item(state.pool()?, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let waiting = matches!(row.status.as_str(), "approved" | "submitting");
    let not_approved = || ApiError::Conflict("This application isn't approved.".into());
    let (enc, sha) = db::queue::summary_of(state.pool()?, user_id, id)
        .await?
        .ok_or_else(not_approved)?;
    if row.auto_apply || !waiting || row.approved_sha.as_deref() != Some(sha.as_str()) {
        return Err(not_approved());
    }
    Ok(Json(json!({
        "summary": decrypt_summary(&state, user_id, &enc)?,
        "summarySha": sha,
    })))
}

/// `GET /api/autofill/autoapply/{id}`: one of the user's queued jobs, for
/// "Open and fill" on the Queue page: where its application is, and the
/// answers typed for it. Nothing changes.
pub async fn auto_item(
    State(state): State<AppState>,
    who: TokenUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let user_id = who.user.id;
    let row = auto_row(&state, user_id, id).await?;
    Ok(Json(json!({ "item": {
        "id": row.id,
        "url": row.apply_url,
        "company": row.company,
        "title": row.title,
        "answers": answers_json(&state, user_id, id).await?,
        "resumeId": resume_for_extension(&row),
        "status": row.status,
    }})))
}

#[derive(Deserialize)]
pub struct ResultBody {
    /// "submitted" or "needs_you".
    outcome: String,
    #[serde(default)]
    reason: String,
    /// With "needs_you": the fields to ask the user about (the site turned
    /// them down, or they weren't what was approved).
    #[serde(default)]
    problems: Vec<ProblemIn>,
}

#[derive(Deserialize)]
pub struct ProblemIn {
    #[serde(default)]
    label: String,
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    n: u32,
    #[serde(default)]
    error: String,
    #[serde(default)]
    value: String,
    /// The step of a multi-step form, counted from 0.
    #[serde(default)]
    page: u32,
}

pub const MAX_PROBLEMS: usize = 30;

/// The fields a failed submit reported, kept in the job's summary as
/// `problems`, so the Queue page asks the user about each one.
async fn attach_problems(
    state: &AppState,
    user_id: Uuid,
    id: Uuid,
    problems: &[ProblemIn],
) -> ApiResult<()> {
    let list: Vec<Value> = problems
        .iter()
        .take(MAX_PROBLEMS)
        .filter_map(|p| {
            let label = accounts::clean_line(accounts::truncate_chars(&p.label, 400));
            (!label.is_empty()).then(|| {
                let kind: String = p
                    .kind
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric())
                    .take(20)
                    .collect();
                let mut problem = json!({
                    "label": label,
                    "type": kind,
                    "n": p.n,
                    "error": accounts::clean_line(accounts::truncate_chars(&p.error, 300)),
                    "value": accounts::truncate_chars(p.value.trim(), MAX_ANSWER_CHARS),
                });
                if p.page > 0 {
                    problem["page"] = json!(p.page);
                }
                problem
            })
        })
        .collect();
    if list.is_empty() {
        return Ok(());
    }
    let pool = state.pool()?;
    let Some((enc, _)) = db::queue::summary_of(pool, user_id, id).await? else {
        return Ok(());
    };
    let mut summary = decrypt_summary(state, user_id, &enc)?;
    summary["problems"] = Value::Array(list);
    let bytes = check_summary(&summary)?;
    let sha = hex(&sha256(&bytes));
    let enc = state
        .keyring()?
        .encrypt(Field::ApplySummary, &user_id, &bytes);
    db::queue::update_summary(pool, user_id, id, &enc, &sha).await?;
    Ok(())
}

/// `POST /api/autofill/autoapply/{id}/result`: how it went. `submitted`
/// only for an item being submitted with the user's approval of the summary
/// it holds; `needs_you` (with the reason) from filling or submitting.
pub async fn auto_result(
    State(state): State<AppState>,
    who: TokenUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<ResultBody>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let user_id = who.user.id;
    let to = match body.outcome.trim() {
        "submitted" => "submitted",
        "needs_you" => "needs_you",
        _ => return Err(ApiError::bad("The outcome is submitted or needs_you.")),
    };
    if to == "submitted" {
        let pool = state.pool()?;
        let mut tx = pool.begin().await.map_err(db::DbError::from)?;
        let current = db::queue::lock_item(&mut tx, user_id, id)
            .await?
            .ok_or(ApiError::NotFound)?;
        let approved =
            current.approved_sha.is_some() && current.approved_sha == current.summary_sha;
        drop(tx);
        if !approved || !current.auto_apply {
            log_refused(&state, user_id, id, Actor::Extension, &current.status, to).await?;
            return Err(ApiError::Forbidden(
                "Only an application you approved can be submitted.".into(),
            ));
        }
    }
    let reason = accounts::clean_line(accounts::truncate_chars(&body.reason, MAX_NOTE_CHARS));
    let note = if to == "needs_you" && !reason.is_empty() {
        Some(reason.as_str())
    } else {
        None
    };
    let row = change(&state, user_id, id, Actor::Extension, Some(to), note, None)
        .await
        .map_err(|e| match e {
            ApiError::Forbidden(m) => ApiError::Conflict(m),
            other => other,
        })?;
    if to == "needs_you" && !body.problems.is_empty() {
        attach_problems(&state, user_id, id, &body.problems).await?;
    }
    Ok(Json(item_json(&state, user_id, &row)?))
}

pub async fn for_extension(
    State(state): State<AppState>,
    who: TokenUser,
) -> ApiResult<Json<Value>> {
    let open: Vec<String> = AGENT_OPEN.iter().map(|s| (*s).to_owned()).collect();
    let rows = db::queue::list_queue(state.pool()?, who.user.id, Some(&open), 50).await?;
    Ok(Json(
        json!({ "items": items_json(&state, who.user.id, &rows)? }),
    ))
}

/// `POST /api/autofill/queue`: queue the job open in the extension side panel
/// for auto-apply (never submits: always fills and waits for approval on the
/// Queue page). Ready ATS hosts start extension auto-apply; every other
/// non-blocked site requires a connected apply agent.
pub async fn add_extension(
    State(state): State<AppState>,
    who: TokenUser,
    JsonBody(body): JsonBody<AddBody>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let url = crate::links::clean_link(&body.url)?;
    if let Some(host) = https_host(&url)
        && AUTO_APPLY_BLOCKED.iter().any(|d| on_host(&host, d))
    {
        return Err(ApiError::bad(AUTO_APPLY_REFUSED));
    }
    let job = find_job(&state, &url).await?;
    let apply_url = job.as_ref().map_or(url.as_str(), |j| j.apply_url.as_str());
    let mode = if auto_apply_supported(apply_url) {
        "extension"
    } else if db::voice::agent_connected(state.pool()?, who.user.id).await? {
        "agent"
    } else {
        return Err(ApiError::bad(AUTO_APPLY_NOT_YET));
    };
    let resume = picked_resume(
        &state,
        who.user.id,
        body.resume_id.as_deref(),
        body.resume_tailored,
    )
    .await?;
    if mode == "extension" {
        check_auto_limit_user(&state, &who.user).await?;
    }
    let (row, added) = match &job {
        Some(job) => add(&state, who.user.id, job, Actor::Extension).await?,
        None => add_link(&state, who.user.id, &body).await?,
    };
    let row = if mode == "extension" {
        check_pick(&row, resume)?;
        start_auto_user(&state, &who.user, row, false, resume, Actor::Extension).await?
    } else {
        pick_for_agent(&state, who.user.id, row, resume).await?
    };
    let status = if added {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((
        status,
        Json(json!({
            "item": item_json(&state, who.user.id, &row)?,
            "added": added,
            "mode": mode,
        })),
    ))
}

// ---------------------------------------------------------------------------
// An agent (token with scope `agent`)

/// The user behind a valid agent token. Extension tokens don't qualify, and
/// agent tokens can't reach the extension's routes.
pub struct AgentUser {
    pub user: db::User,
}

impl FromRequestParts<AppState> for AgentUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(str::trim)
            .filter(|t| looks_like_api_token(t))
            .ok_or(ApiError::Unauthorized)?;
        let pool = state.pool()?;
        let (token_id, last_used, user) =
            db::token_user(pool, &sha256(token.as_bytes()), AGENT_SCOPE)
                .await?
                .ok_or(ApiError::Unauthorized)?;
        // Every few minutes, not every hour like other tokens: "is the apply
        // agent running?" (voice.rs) reads this.
        if last_used
            .is_none_or(|t| OffsetDateTime::now_utc() - t > Duration::minutes(AGENT_SEEN_MINUTES))
        {
            db::touch_token(pool, token_id).await.ok();
        }
        // Record X-Agent-Version when present and different (zero migration).
        if let Some(ver) = parts
            .headers
            .get("x-agent-version")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|v| is_semver(v))
        {
            let stored = db::voice::agent_version(pool, user.id).await.ok().flatten();
            if stored.as_deref() != Some(ver) {
                let now_unix = OffsetDateTime::now_utc().unix_timestamp();
                db::voice::record_agent_version(pool, user.id, ver, now_unix)
                    .await
                    .ok();
            }
        }
        Ok(AgentUser { user })
    }
}

fn is_semver(v: &str) -> bool {
    let mut parts = v.split('.');
    matches!(
        (parts.next(), parts.next(), parts.next(), parts.next()),
        (Some(a), Some(b), Some(c), None)
            if [a, b, c].iter().all(|p| !p.is_empty() && p.len() <= 4 && p.bytes().all(|x| x.is_ascii_digit()))
    )
}

/// Jobs waiting for the agent: queued, prepared, or needing the user, and
/// the ones it filled that the user approved (`approved`: to send now).
pub async fn agent_list(State(state): State<AppState>, who: AgentUser) -> ApiResult<Json<Value>> {
    let user_id = who.user.id;
    reap_stopped(&state, user_id, Actor::Agent).await?;
    let mut open: Vec<String> = AGENT_OPEN.iter().map(|s| (*s).to_owned()).collect();
    open.push("approved".to_owned());
    let rows = db::queue::list_queue(state.pool()?, user_id, Some(&open), 50).await?;
    let mut mine = Vec::new();
    for r in rows {
        // Queued with a link to a blocked job board before the employer's own
        // listing was looked for: pointed at that listing now. It may turn out
        // to be auto-apply's (below).
        let r = relink_blocked(&state, user_id, r).await?;
        if for_auto_apply(&r) {
            continue;
        }
        if r.status == "approved"
            && filled_by_of(&state, user_id, &r).await? != Actor::Agent.as_str()
        {
            continue;
        }
        mine.push(r);
    }
    log(
        &state,
        user_id,
        Uuid::nil(),
        Actor::Agent,
        "list",
        None,
        None,
    )
    .await?;
    let may_set: Vec<&str> = AGENT_TARGETS
        .iter()
        .copied()
        .chain(["submitting", "submitted"])
        .collect();
    let (ready, moving) = auto_apply_counts(&state, &who.user).await?;
    let (next, after, slot) = poll_slots(&state, OffsetDateTime::now_utc());
    Ok(Json(json!({
        "items": items_json(&state, user_id, &mine)?,
        "maySet": may_set,
        // Auto-apply's jobs, as counts only: the agent wakes the extension in
        // its own browser for them, since no board page there does.
        "autoApply": { "ready": ready, "moving": moving },
        // With nothing to do, ask again at the next shared slot.
        "nextPollAt": next,
        "pollAfterSec": after,
        "pollSlotMinutes": slot,
    })))
}

/// `(ready, moving)` for [`db::queue::auto_apply_counts`], with the same
/// daily-limit rule as [`auto_next`] (owners aren't counted).
async fn auto_apply_counts(state: &AppState, user: &db::User) -> ApiResult<(i64, i64)> {
    let pool = state.pool()?;
    let adopt = Role::of(&state.config, user) == Role::Owner
        || db::get_counter(
            pool,
            &format!("user:{}", user.id),
            "autoapply",
            &crate::http::today(),
        )
        .await?
            < state.config.auto_apply_per_day;
    Ok(db::queue::auto_apply_counts(pool, user.id, AUTO_APPLY_READY, adopt).await?)
}

/// `POST /api/agent/queue` `{jobId}` or `{url}`: the agent queues a job it
/// found on the board.
pub async fn agent_add(
    State(state): State<AppState>,
    who: AgentUser,
    JsonBody(body): JsonBody<AddBody>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    add_by(&state, who.user.id, body, Actor::Agent).await
}

#[derive(Deserialize)]
pub struct AgentBody {
    status: String,
    #[serde(default)]
    note: Option<String>,
    /// For `needs_you`: what the user has to answer.
    #[serde(default)]
    questions: Vec<QuestionIn>,
    /// No Telegram message for this move (the `prepared` step just before
    /// a submit, which gets its own).
    #[serde(default)]
    quiet: bool,
}

/// Agent moves the user hears about in Telegram.
pub const NOTIFIED: &[&str] = &["needs_you", "prepared", "submitted"];

/// `POST /api/agent/queue/{id}`: `prepared` or `needs_you` (the agent is
/// stuck; `questions` says what it needs), and, with an application the
/// user approved: `submitting`, then `submitted` or `needs_you`. Nothing
/// else. Its filled application goes to `PUT …/summary`.
pub async fn agent_set(
    State(state): State<AppState>,
    who: AgentUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<AgentBody>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let status = body.status.trim();
    let note = body.note.as_deref().map(plain_agent_note);
    let questions = if status == "needs_you" {
        Some(clean_questions(&body.questions))
    } else {
        None
    };
    let row = change(
        &state,
        who.user.id,
        id,
        Actor::Agent,
        Some(status),
        note.as_deref(),
        questions,
    )
    .await?;
    // Done with it (or handing it to you): it's free again.
    db::claims::release(state.pool()?, who.user.id, id).await?;
    if !body.quiet && NOTIFIED.contains(&row.status.as_str()) {
        crate::telegram::agent_update(&state, who.user.id, &row).await;
    }
    Ok(Json(item_json(&state, who.user.id, &row)?))
}

/// How long the computer's agent holds a job it starts.
pub const PC_CLAIM_MINUTES: i64 = 20;
/// The agent's name in `apply_queue.claimed_by` (shown as `fillingBy`).
pub const PC: &str = "pc";

/// `POST /api/agent/queue/{id}/claim`: the agent on the user's computer
/// takes a queued job before it starts on it (migration 021). 409 when it
/// isn't queued any more, or when it's auto-apply's.
pub async fn agent_claim(
    State(state): State<AppState>,
    who: AgentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let pool = state.pool()?;
    let user_id = who.user.id;
    let claimed =
        db::claims::claim(pool, user_id, id, PC, PC_CLAIM_MINUTES, AUTO_APPLY_READY).await?;
    if let Some(until) = claimed {
        return Ok(Json(json!({ "claimed": true, "until": rfc(until) })));
    }
    let row = db::queue::get_item(pool, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    if for_auto_apply(&row) {
        return Err(ApiError::Conflict(FOR_AUTO_APPLY.to_owned()));
    }
    // Still queued: an older claim holds it (one Muse made before it was
    // retired runs out within 30 minutes).
    Err(ApiError::Conflict(if row.status == "queued" {
        "Another worker holds this job for now. It's tried again on a later pass.".to_owned()
    } else {
        format!("This job is {}, not queued.", row.status)
    }))
}

/// What went wrong, for the agent's error notes, in the order they're
/// checked: a closed window is often reported by a wait, so it comes before
/// the timeout.
const AGENT_ERRORS: &[(&[&str], &str)] = &[
    (
        &[
            "has been closed",
            "target closed",
            "browser has disconnected",
            "browser closed",
            "context closed",
        ],
        "The agent’s browser window closed before it finished this one. \
         Send it back to the agent to try again.",
    ),
    (
        &[
            "is not a function",
            "worker.evaluate",
            "service worker",
            "no extension at",
            "agentprobe",
            "agentfill",
        ],
        "The agent’s browser extension wasn’t ready (an older copy was still \
         loaded), so it couldn’t fill this one. Restart the agent, then send it \
         back to try again.",
    ),
    (
        &[
            "net::err",
            "enotfound",
            "econnreset",
            "econnrefused",
            "fetch failed",
            "getaddrinfo",
        ],
        "The application page couldn’t be reached (a network problem). Send it \
         back to the agent to try again.",
    ),
    (
        &["timeout", "timed out"],
        "A page took too long to load, so the agent stopped. Send it back to \
         the agent to try again.",
    ),
];
const AGENT_ERROR_OTHER: &str = "Something went wrong in the agent while it was filling this one. \
     The details are in agent.log on your computer. Send it back to the agent \
     to try again, or open the application and finish it yourself.";

/// An agent's error note ("The agent hit an error: TypeError: … at eval …")
/// in plain words: it's read in Telegram, by voice and on the queue page.
/// The agent's own log keeps the details. Any other note is kept.
pub fn plain_agent_note(note: &str) -> std::borrow::Cow<'_, str> {
    let lower = note.to_lowercase();
    let raw = lower.trim_start().starts_with("the agent hit an error")
        || [
            "typeerror:",
            "referenceerror:",
            "<anonymous>",
            "utilityscript",
            " at async ",
            "eval at ",
        ]
        .iter()
        .any(|code| lower.contains(code));
    if !raw {
        return note.into();
    }
    AGENT_ERRORS
        .iter()
        .find(|(needles, _)| needles.iter().any(|n| lower.contains(n)))
        .map_or(AGENT_ERROR_OTHER, |(_, plain)| plain)
        .into()
}

#[derive(Deserialize, Default)]
pub struct AgentNoteBody {
    #[serde(default)]
    text: String,
}

/// `POST /api/agent/notify` `{text}`: a message to the user's linked
/// Telegram chat about the agent itself (not one application): "the
/// extension isn't connected", "the agent stopped". `{sent: false}` when no
/// chat is linked or the server has no bot.
pub async fn agent_notify(
    State(state): State<AppState>,
    who: AgentUser,
    JsonBody(body): JsonBody<AgentNoteBody>,
) -> ApiResult<Json<Value>> {
    let text = body.text.trim();
    if text.is_empty() {
        return Err(ApiError::bad("Say what happened."));
    }
    let text = accounts::truncate_chars(text, MAX_AGENT_NOTE_CHARS);
    crate::auth::rate_limit(
        &state,
        &format!("user:{}", who.user.id),
        "agent_notify",
        AGENT_NOTES_PER_DAY,
        "The agent has sent enough messages for today.",
    )
    .await?;
    let sent = crate::telegram::agent_note(&state, who.user.id, text).await;
    Ok(Json(json!({ "sent": sent })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(id: i32, location: &str, apply_url: &str) -> JobRow {
        JobRow {
            id,
            company_name: "Braintrust".into(),
            job_title: "Software Engineer, Managed Agents".into(),
            location: Some(location.into()),
            apply_url: apply_url.into(),
            date_posted: None,
            sponsorship: "UNKNOWN".into(),
            role_type: "SWE".into(),
            first_seen_at: String::new(),
        }
    }

    #[test]
    fn a_blocked_link_gives_way_to_the_employers_own_listing() {
        const LI: &str = "https://www.linkedin.com/jobs/view/1";
        const ASHBY: &str = "https://jobs.ashbyhq.com/Braintrust/0dd5a2cc";
        assert!(blocked_link(LI));
        assert!(!blocked_link(ASHBY));
        assert!(!blocked_link("https://linkedin.com.example/jobs/1"));
        assert_eq!(name_key("Scale AI"), name_key("scaleai"));
        assert_ne!(name_key("C++ Engineer"), name_key("C# Engineer"));
        let pick = |jobs: Vec<JobRow>, place: Option<&str>| pick_direct(jobs, place).map(|j| j.id);
        // One listing of its own: that's the job, wherever each source puts it.
        assert_eq!(
            pick(
                vec![
                    listed(1, "Seattle, WA, USA", LI),
                    listed(2, "San Francisco", ASHBY)
                ],
                Some("New York, NY, USA")
            ),
            Some(2)
        );
        // Only blocked ones, or an address that isn't https: none.
        assert_eq!(pick(vec![listed(1, "Remote", LI)], None), None);
        assert_eq!(
            pick(vec![listed(1, "Remote", "http://acme.example/1")], None),
            None
        );
        // Several places: the wanted one, else the choice is the user's.
        let two = || {
            vec![
                listed(3, "San Francisco, CA", ASHBY),
                listed(4, "New York, NY", "https://jobs.ashbyhq.com/Braintrust/b"),
            ]
        };
        assert_eq!(pick(two(), Some("New York, NY, USA")), Some(4));
        assert_eq!(pick(two(), Some("Seattle, WA, USA")), None);
        assert_eq!(pick(two(), Some("United States")), None);
        assert_eq!(pick(two(), None), None);
    }

    #[test]
    fn idle_agents_ask_at_shared_slots() {
        let at = |s: &str| OffsetDateTime::parse(s, &Rfc3339).unwrap();
        // Hourly: the next full hour, whatever the minute.
        assert_eq!(
            next_poll_at(at("2026-12-21T13:07:42Z"), 60),
            at("2026-12-21T14:00:00Z")
        );
        assert_eq!(
            next_poll_at(at("2026-12-21T13:59:59Z"), 60),
            at("2026-12-21T14:00:00Z")
        );
        // Exactly on a slot: the next one, never now (a runner that asked
        // on the slot doesn't ask again at once).
        assert_eq!(
            next_poll_at(at("2026-12-21T14:00:00Z"), 60),
            at("2026-12-21T15:00:00Z")
        );
        // Two runners at different moments land on the same slot.
        assert_eq!(
            next_poll_at(at("2026-12-21T14:01:00Z"), 30),
            next_poll_at(at("2026-12-21T14:29:00Z"), 30)
        );
        assert_eq!(
            next_poll_at(at("2026-12-21T14:31:00Z"), 30),
            at("2026-12-21T15:00:00Z")
        );
        // Out-of-range settings are held to 1 minute .. 1 day.
        assert_eq!(
            next_poll_at(at("2026-12-21T14:00:30Z"), 0),
            at("2026-12-21T14:01:00Z")
        );
        assert_eq!(
            next_poll_at(at("2026-12-21T14:00:00Z"), 100_000),
            at("2026-12-22T00:00:00Z")
        );
    }

    #[test]
    fn agent_errors_are_said_in_plain_words() {
        let stack = "The agent hit an error: worker.evaluate: TypeError: globalThis.agentAccounts is not a function at eval (eval at evaluate (:370:30), <anonymous>:1:19)";
        let plain = plain_agent_note(stack);
        assert!(plain.contains("extension wasn’t ready"), "{plain}");
        assert!(!plain.contains("TypeError") && !plain.contains("anonymous"));
        let closed = plain_agent_note(
            "The agent hit an error: page.waitForTimeout: Target page, context or browser has been closed",
        );
        assert!(
            closed.contains("browser window closed"),
            "a closed window, not a timeout: {closed}"
        );
        assert!(
            plain_agent_note("The agent hit an error: net::ERR_NAME_NOT_RESOLVED")
                .contains("network")
        );
        assert!(
            plain_agent_note("The agent hit an error: Timeout 30000ms exceeded")
                .contains("too long")
        );
        assert!(plain_agent_note("The agent hit an error: something odd").contains("agent.log"));
        let kept = "The sign-in step didn't finish on hpe.wd5.myworkdayjobs.com.";
        assert!(matches!(plain_agent_note(kept), std::borrow::Cow::Borrowed(k) if k == kept));
    }

    #[test]
    fn the_agent_sends_only_what_you_approved_and_never_as_you() {
        let actor = Actor::Agent;
        assert!(may_move(actor, "queued", "prepared").is_ok());
        assert!(may_move(actor, "prepared", "needs_you").is_ok());
        // No submit without your approval, ever.
        for from in ["queued", "prepared", "needs_you"] {
            assert!(may_move(actor, from, "submitted_by_agent").is_err());
            assert!(may_move(actor, from, "submitted").is_err());
            assert!(may_move(actor, from, "submitting").is_err());
            assert!(
                may_move(actor, from, "approved").is_err(),
                "only you approve"
            );
        }
        // After it: sending, sent, or back to you.
        assert!(may_move(actor, "approved", "submitting").is_ok());
        assert!(may_move(actor, "submitting", "submitted").is_ok());
        assert!(may_move(actor, "submitting", "needs_you").is_ok());
        assert!(
            may_move(actor, "approved", "submitted").is_err(),
            "sending comes first"
        );
        assert!(
            may_move(actor, "submitted", "prepared").is_err(),
            "done is done"
        );
        assert!(may_move(actor, "prepared", "submitted_by_you").is_err());
        assert!(may_move(actor, "queued", "skipped").is_err());
        assert!(may_move(actor, "skipped", "prepared").is_err());
        assert!(may_move(Actor::You, "prepared", "submitted_by_you").is_ok());
        assert!(
            may_move(Actor::You, "prepared", "approved").is_err(),
            "approve with /approve"
        );
        assert!(may_move(Actor::You, "queued", "nonsense").is_err());
        assert!(may_move(Actor::Extension, "queued", "prepared").is_err());
    }

    #[test]
    fn your_edits_go_into_their_own_fields() {
        let summary = json!({
            "fields": [
                { "label": "Why us?", "type": "textarea", "n": 0, "page": 0, "value": "AI text", "group": "drafted" },
                { "label": "Phone", "type": "tel", "n": 0, "page": 1, "value": "", "group": "needs", "required": true },
                { "label": "Phone", "type": "tel", "n": 1, "page": 1, "value": "555", "group": "filled" },
            ],
            "missing": ["Phone"],
        });
        let edit = |label: &str, kind: &str, n: u32, page: u32, value: &str| AnswerIn {
            label: label.into(),
            value: value.into(),
            kind: kind.into(),
            n,
            page,
        };
        let got = apply_edits(
            summary.clone(),
            &[
                edit("why US?", "textarea", 0, 0, " My words "),
                edit("Phone", "tel", 0, 1, "617"),
            ],
        )
        .unwrap();
        assert_eq!(got["fields"][0]["value"], "My words");
        assert_eq!(got["fields"][0]["edited"], true);
        assert_eq!(got["fields"][1]["value"], "617");
        assert_eq!(
            got["fields"][2]["value"], "555",
            "the other Phone is untouched"
        );
        assert!(missing_of(&got).is_empty());
        // A field that isn't on it: refused.
        assert!(apply_edits(summary.clone(), &[edit("Why us?", "text", 0, 0, "x")]).is_err());
        assert!(apply_edits(summary, &[edit("Why us?", "textarea", 0, 1, "x")]).is_err());
    }

    #[test]
    fn a_chat_hands_answered_questions_back_to_the_agent_only() {
        let chat = Actor::Chat(Channel::Telegram);
        assert!(may_move(chat, "needs_you", "queued").is_ok());
        assert!(may_move(chat, "queued", "prepared").is_err());
        assert!(may_move(chat, "prepared", "queued").is_err());
        assert!(may_move(chat, "needs_you", "submitted_by_you").is_err());
        assert!(may_move(Actor::You, "needs_you", "queued").is_ok());
        assert!(may_move(Actor::Extension, "needs_you", "queued").is_err());
    }

    fn ask(label: &str, required: bool) -> QuestionIn {
        QuestionIn {
            label: label.to_owned(),
            required,
        }
    }

    fn q(required: bool, answered: bool) -> Question {
        Question {
            label: "q".into(),
            required,
            answered,
        }
    }

    #[test]
    fn questions_are_short_single_lines_and_at_most_ten() {
        let mut raw: Vec<QuestionIn> = (0..14)
            .map(|i| ask(&format!("  Question\n{i}?  "), i % 2 == 0))
            .collect();
        raw.insert(0, ask("   ", true));
        let got = clean_questions(&raw);
        assert_eq!(got.len(), MAX_QUESTIONS);
        assert_eq!(got[0].label, "Question 0?");
        assert!(got[0].required && !got[1].required && !got[0].answered);
        let long = clean_questions(&[ask(&"y".repeat(900), false)]);
        assert_eq!(long[0].label.chars().count(), MAX_QUESTION_CHARS);
        let dup = clean_questions(&[ask("Salary?", true), ask("salary?", false)]);
        assert_eq!(dup.len(), 1);
    }

    #[test]
    fn done_means_every_required_question_answered() {
        assert!(!questions_done(&[q(true, false), q(false, false)]));
        assert!(questions_done(&[q(true, true), q(false, false)]));
        assert!(!questions_done(&[q(false, false), q(false, true)]));
        assert!(questions_done(&[q(false, true)]));
        assert_eq!(next_question(&[q(false, false), q(true, false)]), Some(1));
        assert_eq!(next_question(&[q(false, false), q(true, true)]), Some(0));
        assert_eq!(next_question(&[q(true, true)]), None);
    }

    #[test]
    fn the_extension_submits_only_after_an_approval_and_the_user_alone_approves() {
        // The extension's moves, in order, and nothing else.
        for (from, to) in EXTENSION_MOVES {
            assert!(
                may_move(Actor::Extension, from, to).is_ok(),
                "{from} -> {to}"
            );
        }
        assert!(may_move(Actor::Extension, "queued", "submitting").is_err());
        assert!(may_move(Actor::Extension, "prepared", "approved").is_err());
        assert!(may_move(Actor::Extension, "prepared", "submitting").is_err());
        assert!(may_move(Actor::Extension, "filling", "submitted").is_err());
        assert!(may_move(Actor::Extension, "queued", "submitted_by_you").is_err());
        // The user can't jump to the extension's statuses by hand.
        for to in ["approved", "filling", "submitting", "submitted"] {
            assert!(may_move(Actor::You, "prepared", to).is_err(), "{to}");
        }
        assert!(may_move(Actor::You, "needs_you", "queued").is_ok());
        // Nor change a job while it's being sent; before that, it can stop it.
        assert!(may_move(Actor::You, "submitting", "skipped").is_err());
        assert!(may_move(Actor::You, "approved", "prepared").is_ok());
        // Nor can an agent.
        assert!(may_move(Actor::Agent, "prepared", "approved").is_err());
        assert!(may_move(Actor::Agent, "approved", "submitted").is_err());
    }

    #[test]
    fn auto_apply_runs_on_the_ready_systems_only() {
        for ok in [
            "https://job-boards.greenhouse.io/anthropic/jobs/123",
            "https://jobs.lever.co/acme/abc-123",
            "https://jobs.ashbyhq.com/ramp/f564dcf9/application",
            "https://jobs.gem.com/retool/am9icG9zdDox",
            "https://apply.workable.com/mindex/j/ABC123/",
            "https://ats.rippling.com/opendoor/jobs/123",
            "https://confluence.pinpointhq.com/en/postings/1",
            "https://addepto.recruitee.com/o/data-engineer",
            "https://billigence.bamboohr.com/careers/123",
        ] {
            assert!(auto_apply_supported(ok), "{ok}");
        }
        // Not yet: SmartRecruiters (until a real run goes through), Workday,
        // Oracle, company sites and every other system.
        for later in [
            "https://jobs.smartrecruiters.com/AbbVie/744000",
            "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/X_R1",
            "https://acme.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/1/job/1",
            "https://stripe.com/jobs/listing/123?gh_jid=1",
            "https://careers.example.com/jobs/42",
        ] {
            assert!(!auto_apply_supported(later), "{later}");
            assert_eq!(auto_apply_refusal(later), AUTO_APPLY_NOT_YET);
        }
        assert_eq!(
            auto_apply_refusal("https://www.linkedin.com/jobs/view/1"),
            AUTO_APPLY_REFUSED
        );
        for no in [
            "http://jobs.lever.co/acme/abc",
            "https://www.linkedin.com/jobs/view/1",
            "https://www.indeed.com/viewjob?jk=1",
            "https://user@jobs.lever.co/x",
            "https://localhost/x",
            "javascript:alert(1)",
        ] {
            assert!(!auto_apply_supported(no), "{no}");
        }
        assert_eq!(
            auto_apply_system("https://acme.wd5.myworkdayjobs.com/x"),
            Some("Workday")
        );
        assert_eq!(
            auto_apply_system("https://x.fa.ocs.oraclecloud.com/hcmUI/x"),
            Some("Oracle")
        );
        assert_eq!(
            auto_apply_system("https://jobs.ashbyhq.com/a/b"),
            Some("Ashby")
        );
        assert_eq!(
            auto_apply_system("https://greenhouse.io.evil.example/x"),
            None
        );
        assert_eq!(
            auto_apply_system("https://careers.example.com/jobs/42"),
            None
        );
    }
}
