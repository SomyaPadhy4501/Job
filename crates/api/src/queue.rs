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
//! - an agent (a token with scope `agent`): read, and move an item to
//!   `prepared` or `needs_you`. Never anything further.
//!
//! Every change, and every agent call, is written to `apply_events`.

use axum::Json;
use axum::extract::{FromRequestParts, Path, State};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use serde::Deserialize;
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::token::{looks_like_api_token, new_api_token, sha256};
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
    "skipped",
];
/// Statuses the user sets by hand. `approved` comes only from approving a
/// summary; `filling`, `submitting` and `submitted` only from the extension.
pub const USER_TARGETS: &[&str] = &[
    "queued",
    "prepared",
    "needs_you",
    "submitted_by_you",
    "skipped",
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
pub const AUTO_APPLY_BLOCKED: &[&str] = &[
    "linkedin.com",
    "indeed.com",
    "glassdoor.com",
    "ziprecruiter.com",
    "monster.com",
];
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
pub const AUTO_APPLY_NOT_YET: &str = "Auto-apply works on Greenhouse, Lever, Ashby, Gem, Workable, Rippling, Pinpoint, Recruitee and BambooHR for now. Apply to this one yourself.";
/// The longest a summary may be, as stored.
pub const MAX_SUMMARY_BYTES: usize = 200 * 1024;
/// A browser that took an item this long ago and never finished has stopped
/// (a multi-step form with a sign-in and an emailed code can take a while).
pub const STALE_MINUTES: i32 = 30;
/// Statuses an agent may set.
pub const AGENT_TARGETS: &[&str] = &["prepared", "needs_you"];
/// Statuses an agent may still work on.
pub const AGENT_OPEN: &[&str] = &["queued", "prepared", "needs_you"];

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
        Actor::Agent if !AGENT_TARGETS.contains(&to) => {
            Err("Only you can mark an application submitted or skipped.")
        }
        Actor::Agent if !AGENT_OPEN.contains(&from) => {
            Err("This job is no longer waiting for the agent.")
        }
        Actor::Agent => Ok(()),
        Actor::Chat(_) | Actor::Extension => Err("Change the status on the queue page."),
    }
}

fn rfc(t: OffsetDateTime) -> String {
    t.format(&Rfc3339).unwrap_or_default()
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
        "addedVia": row.added_via,
        "createdAt": rfc(row.created_at),
        "updatedAt": rfc(row.updated_at),
        "autoApply": row.auto_apply,
        "autoSystem": auto_apply_system(&row.apply_url),
        "resumeId": row.resume_id,
        "hasSummary": row.summary_sha.is_some(),
        "approved": row.approved_sha.is_some(),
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

pub fn items_json(state: &AppState, user_id: Uuid, rows: &[QueueRow]) -> ApiResult<Vec<Value>> {
    rows.iter().map(|r| item_json(state, user_id, r)).collect()
}

async fn log(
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

/// Adds a job (or finds it already there). The bool says it's new.
pub async fn add(
    state: &AppState,
    user_id: Uuid,
    job: &JobRow,
    actor: Actor,
) -> ApiResult<(QueueRow, bool)> {
    let pool = state.pool()?;
    if db::queue::count_queue(pool, user_id).await? >= MAX_ITEMS {
        return Err(ApiError::Forbidden(format!(
            "Your queue holds {MAX_ITEMS} jobs. Remove some first."
        )));
    }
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
async fn change(
    state: &AppState,
    user_id: Uuid,
    id: Uuid,
    actor: Actor,
    status: Option<&str>,
    note: Option<&str>,
) -> ApiResult<QueueRow> {
    let pool = state.pool()?;
    let note = note.map(clean_note).transpose()?;
    let mut tx = pool.begin().await.map_err(db::DbError::from)?;
    let current = db::queue::lock_item(&mut tx, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let to = status.unwrap_or(&current.status).to_owned();
    if let Err(why) = may_move(actor, &current.status, &to) {
        drop(tx);
        log(
            state,
            user_id,
            id,
            actor,
            "refused",
            Some(&current.status),
            Some(&to),
        )
        .await?;
        return Err(ApiError::Forbidden(why.into()));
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
    let row = db::queue::update_item(
        &mut tx,
        user_id,
        id,
        &to,
        enc.as_ref().map(|n| n.as_deref()),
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
    let rows = db::queue::list_queue(state.pool()?, signed.user.id, None, MAX_ITEMS).await?;
    Ok(Json(json!({
        "items": items_json(&state, signed.user.id, &rows)?,
        "statuses": STATUSES,
        "max": MAX_ITEMS,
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
    /// For a link that isn't on the board: its title and company as the
    /// page that sent it shows them (else they're looked up).
    #[serde(default)]
    title: String,
    #[serde(default)]
    company: String,
}

/// A pasted link that isn't on the board: added as it is, once per link.
async fn add_link(state: &AppState, user_id: Uuid, body: &AddBody) -> ApiResult<(QueueRow, bool)> {
    let url = crate::links::clean_link(&body.url)?;
    let pool = state.pool()?;
    if db::queue::count_queue(pool, user_id).await? >= MAX_ITEMS {
        return Err(ApiError::Forbidden(format!(
            "Your queue holds {MAX_ITEMS} jobs. Remove some first."
        )));
    }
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

/// A resume picked for auto-apply: absent (keep), "" (the best match), or
/// one of the user's own resumes.
async fn picked_resume(
    state: &AppState,
    user_id: Uuid,
    raw: Option<&str>,
) -> ApiResult<Option<Option<Uuid>>> {
    let Some(raw) = raw.map(str::trim) else {
        return Ok(None);
    };
    if raw.is_empty() {
        return Ok(Some(None));
    }
    let id = Uuid::parse_str(raw).map_err(|_| ApiError::bad("Pick one of your resumes."))?;
    if db::get_resume(state.pool()?, user_id, id).await?.is_none() {
        return Err(ApiError::bad("Pick one of your resumes."));
    }
    Ok(Some(Some(id)))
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
    let apply_url = job
        .as_ref()
        .map_or(body.url.trim(), |j| j.apply_url.as_str());
    if body.auto && !auto_apply_supported(apply_url) {
        return Err(ApiError::bad(auto_apply_refusal(apply_url)));
    }
    // Over the daily limit, or a resume that isn't theirs: refused before
    // anything is added.
    let resume = picked_resume(&state, signed.user.id, body.resume_id.as_deref()).await?;
    if body.auto {
        check_auto_limit(&state, &signed).await?;
    }
    let (row, added) = match &job {
        Some(job) => add(&state, signed.user.id, job, Actor::You).await?,
        None => add_link(&state, signed.user.id, &body).await?,
    };
    let row = if body.auto {
        start_auto(&state, &signed, row, false, resume).await?
    } else {
        row
    };
    let status = if added {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((
        status,
        Json(json!({ "item": item_json(&state, signed.user.id, &row)?, "added": added })),
    ))
}

fn auto_limit_message(max: i64) -> String {
    format!("You can auto-apply to {max} jobs a day. Try again tomorrow.")
}

/// Refuses when today's auto-apply starts are used up (owners aren't counted).
async fn check_auto_limit(state: &AppState, signed: &Signed) -> ApiResult<()> {
    if Role::of(&state.config, &signed.user) == Role::Owner {
        return Ok(());
    }
    let max = state.config.auto_apply_per_day;
    let used = db::get_counter(
        state.pool()?,
        &format!("user:{}", signed.user.id),
        "autoapply",
        &crate::http::today(),
    )
    .await?;
    if used >= max {
        return Err(ApiError::TooMany(auto_limit_message(max)));
    }
    Ok(())
}

/// Starts auto-apply on an item, unless it's already under way or done.
/// Counts against the daily limit only when it starts.
/// `redraft`: drop the AI drafts kept from earlier fills, so the next fill
/// asks the AI again; otherwise the last fill's drafts are kept for it.
/// `resume`: a resume picked for it (see `picked_resume`).
async fn start_auto(
    state: &AppState,
    signed: &Signed,
    row: QueueRow,
    redraft: bool,
    resume: Option<Option<Uuid>>,
) -> ApiResult<QueueRow> {
    let restartable = matches!(row.status.as_str(), "queued" | "needs_you" | "skipped")
        || (row.auto_apply && row.status == "prepared");
    let waiting = row.auto_apply && row.status == "queued";
    let user_id = signed.user.id;
    let row = match resume {
        Some(resume) if restartable => {
            db::queue::set_resume(state.pool()?, user_id, row.id, resume).await?
        }
        _ => row,
    };
    if !restartable || waiting {
        return Ok(row);
    }
    if Role::of(&state.config, &signed.user) != Role::Owner {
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
        Actor::You,
        "auto",
        Some(&row.status),
        Some("queued"),
    )
    .await?;
    Ok(started)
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
/// your own answer for a question always wins. `redraft` drops them all.
async fn keep_drafts(state: &AppState, user_id: Uuid, id: Uuid, redraft: bool) -> ApiResult<()> {
    let key = |s: &str| accounts::clean_line(s).to_lowercase();
    let kept = answers_json(state, user_id, id).await?;
    let mut answers: Vec<Value> = kept
        .iter()
        .filter(|a| !(redraft && a["ai"] == true))
        .cloned()
        .collect();
    if !redraft && let Some((enc, _)) = db::queue::summary_of(state.pool()?, user_id, id).await? {
        let summary = decrypt_summary(state, user_id, &enc)?;
        let drafted = summary["fields"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|f| f["group"] == "drafted");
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
    let row = db::queue::list_queue(state.pool()?, user_id, None, MAX_ITEMS)
        .await?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or(ApiError::NotFound)?;
    if !auto_apply_supported(&row.apply_url) {
        return Err(ApiError::bad(auto_apply_refusal(&row.apply_url)));
    }
    let resume = picked_resume(&state, user_id, body.resume_id.as_deref()).await?;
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

fn decrypt_summary(state: &AppState, user_id: Uuid, enc: &[u8]) -> ApiResult<Value> {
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
}

/// `POST /api/me/queue/{id}/approve`: the user's go-ahead to submit exactly
/// the summary they read (its hash). The only way to `approved`.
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
    if !current.auto_apply || current.status != "prepared" {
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
    if !missing_of(&decrypt_summary(&state, user_id, &enc)?).is_empty() {
        return Err(ApiError::Conflict(
            "Some required questions are still empty. Press Retry to fill it again, or apply yourself."
                .into(),
        ));
    }
    let row = db::queue::approve(&mut tx, user_id, id, body.summary_sha.trim()).await?;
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
        db::queue::update_item(&mut tx, user_id, id, &row.status, Some(enc.as_deref())).await?;
    }
    tx.commit().await.map_err(db::DbError::from)?;
    Ok(())
}

/// `POST /api/autofill/autoapply/next`: the extension's next piece of work,
/// taken for it: an approved application to submit (with the summary the
/// user approved), else a queued one to fill. `{ "item": null }` when there's
/// none. Items a browser took and never finished go to `needs_you` first.
pub async fn auto_next(State(state): State<AppState>, who: TokenUser) -> ApiResult<Json<Value>> {
    let user_id = who.user.id;
    let pool = state.pool()?;
    for (id, from) in db::queue::reap_stale(pool, user_id, STALE_MINUTES).await? {
        // Stopped while sending: the application may well have gone through
        // (a reloaded extension forgets it was waiting for the confirmation),
        // and Retry would send it again.
        let note = if from == "submitting" {
            "Your browser stopped while it was sending this application, so it may well have gone through. Check your email or the site first, then mark it Submitted. Don't press Retry unless you know it wasn't sent."
        } else {
            "Your browser stopped before it finished. Press Retry to try again."
        };
        note_on(&state, user_id, id, note).await?;
        log(
            &state,
            user_id,
            id,
            Actor::Extension,
            "stale",
            Some(&from),
            Some("needs_you"),
        )
        .await?;
    }
    let Some(row) = db::queue::claim_next(pool, user_id).await? else {
        return Ok(Json(json!({ "item": null })));
    };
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
        item["resumeId"] = json!(row.resume_id);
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
    let bytes = check_summary(&body.summary)?;
    let missing = missing_of(&body.summary);
    let to = if missing.is_empty() {
        "prepared"
    } else {
        "needs_you"
    };
    let sha: String = sha256(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    let keys = state.keyring()?;
    let enc = keys.encrypt(Field::ApplySummary, &user_id, &bytes);
    let note = (!missing.is_empty()).then(|| {
        let text = format!(
            "It couldn't answer these: {}. Answer them below and press Save and fill again, or apply yourself.",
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
    if let Err(why) = may_move(Actor::Extension, &current.status, to).and_then(|()| {
        current
            .auto_apply
            .then_some(())
            .ok_or("This job isn't being auto-applied.")
    }) {
        drop(tx);
        log(
            &state,
            user_id,
            id,
            Actor::Extension,
            "refused",
            Some(&current.status),
            Some(to),
        )
        .await?;
        return Err(ApiError::Conflict(why.into()));
    }
    let row =
        db::queue::save_summary(&mut tx, user_id, id, &enc, &sha, to, note.as_deref()).await?;
    tx.commit().await.map_err(db::DbError::from)?;
    log(
        &state,
        user_id,
        id,
        Actor::Extension,
        "summary",
        Some(&current.status),
        Some(to),
    )
    .await?;
    Ok(Json(item_json(&state, user_id, &row)?))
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
    let row = db::queue::list_queue(state.pool()?, user_id, None, MAX_ITEMS)
        .await?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or(ApiError::NotFound)?;
    if !auto_apply_supported(&row.apply_url) {
        return Err(ApiError::bad(auto_apply_refusal(&row.apply_url)));
    }
    Ok(Json(json!({ "item": {
        "id": row.id,
        "url": row.apply_url,
        "company": row.company,
        "title": row.title,
        "answers": answers_json(&state, user_id, id).await?,
        "resumeId": row.resume_id,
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
    let sha: String = sha256(&bytes).iter().map(|b| format!("{b:02x}")).collect();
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
            log(
                &state,
                user_id,
                id,
                Actor::Extension,
                "refused",
                Some(&current.status),
                Some(to),
            )
            .await?;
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
    let row = change(&state, user_id, id, Actor::Extension, Some(to), note)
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
        if last_used.is_none_or(|t| OffsetDateTime::now_utc() - t > Duration::hours(1)) {
            db::touch_token(pool, token_id).await.ok();
        }
        Ok(AgentUser { user })
    }
}

/// Jobs waiting for the agent: queued, prepared, or needing the user.
pub async fn agent_list(State(state): State<AppState>, who: AgentUser) -> ApiResult<Json<Value>> {
    let user_id = who.user.id;
    let open: Vec<String> = AGENT_OPEN.iter().map(|s| (*s).to_owned()).collect();
    let rows = db::queue::list_queue(state.pool()?, user_id, Some(&open), 50).await?;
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
    Ok(Json(json!({
        "items": items_json(&state, user_id, &rows)?,
        "maySet": AGENT_TARGETS,
    })))
}

#[derive(Deserialize)]
pub struct AgentBody {
    status: String,
    #[serde(default)]
    note: Option<String>,
}

/// `POST /api/agent/queue/{id}`: `prepared` (ready for the user to review
/// and submit) or `needs_you` (the agent is stuck). Nothing else.
pub async fn agent_set(
    State(state): State<AppState>,
    who: AgentUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<AgentBody>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let row = change(
        &state,
        who.user.id,
        id,
        Actor::Agent,
        Some(body.status.trim()),
        body.note.as_deref(),
    )
    .await?;
    Ok(Json(item_json(&state, who.user.id, &row)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_agent_never_submits() {
        assert!(may_move(Actor::Agent, "queued", "prepared").is_ok());
        assert!(may_move(Actor::Agent, "prepared", "needs_you").is_ok());
        assert!(may_move(Actor::Agent, "queued", "submitted_by_you").is_err());
        assert!(may_move(Actor::Agent, "queued", "skipped").is_err());
        assert!(
            may_move(Actor::Agent, "submitted_by_you", "prepared").is_err(),
            "done is done"
        );
        assert!(may_move(Actor::Agent, "skipped", "prepared").is_err());
        assert!(may_move(Actor::You, "prepared", "submitted_by_you").is_ok());
        assert!(may_move(Actor::You, "queued", "nonsense").is_err());
        assert!(may_move(Actor::Extension, "queued", "prepared").is_err());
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
