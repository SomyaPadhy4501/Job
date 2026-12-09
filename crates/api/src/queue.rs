//! The apply queue: jobs a user means to apply to, and the groundwork for an
//! agent that prepares applications (see docs/agent-apply.md).
//!
//! Who can do what:
//! - the user (web page, cookie): add, remove, and set any status;
//! - a linked chat: add (`/apply`);
//! - the extension (autofill token): read;
//! - an agent (a token with scope `agent`): read, add, and move an item to
//!   `prepared` or `needs_you`; and `submitted_by_agent`, only from
//!   `prepared` and at most `AGENT_SUBMITS_PER_DAY` times a day (0 turns it
//!   off), when the agent pressed Submit itself under its auto-submit rules
//!   (agent/, docs/agent-apply.md). It may take that back to `needs_you` when
//!   the submit didn't go through. Nothing but the user ever sets
//!   `submitted_by_you` or `skipped`.
//!
//! Every change, and every agent call, is written to `apply_events`.
//!
//! An agent that leaves an item `needs_you` may list the questions it
//! couldn't answer (`questions`, encrypted; cleared once the item moves on).
//! The user answers them in Telegram (chat.rs), which saves each answer to
//! the answer bank and moves the item back to `queued` for the agent.
//! Every agent move to `needs_you`, `prepared` or `submitted_by_agent` is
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

pub const MAX_ITEMS: i64 = 200;
pub const MAX_NOTE_CHARS: usize = 1000;
pub const AGENT_SCOPE: &str = "agent";
pub const STATUSES: &[&str] = &[
    "queued",
    "prepared",
    "needs_you",
    "submitted_by_you",
    "submitted_by_agent",
    "skipped",
];
/// The agent pressed Submit itself.
pub const AGENT_SUBMITTED: &str = "submitted_by_agent";
/// The daily counter of agent submits (`usage_counters`, subject `user:{id}`).
pub const AGENT_SUBMIT_BUCKET: &str = "agent_submit";
/// Statuses an agent may set, besides `submitted_by_agent`.
pub const AGENT_TARGETS: &[&str] = &["prepared", "needs_you"];
/// Statuses an agent may still work on.
pub const AGENT_OPEN: &[&str] = &["queued", "prepared", "needs_you"];
/// Questions an agent may leave on one item, and their length.
pub const MAX_QUESTIONS: usize = 10;
pub const MAX_QUESTION_CHARS: usize = 300;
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
    /// Muse, the user's cloud agent (muse.rs): fills only.
    Muse,
}

impl Actor {
    pub fn as_str(self) -> &'static str {
        match self {
            Actor::You => "you",
            Actor::Chat(c) => c.as_str(),
            Actor::Extension => "extension",
            Actor::Agent => "agent",
            Actor::Muse => "muse",
        }
    }
}

/// Whether `actor` may move an item from `from` to `to`.
pub fn may_move(actor: Actor, from: &str, to: &str) -> Result<(), &'static str> {
    if !STATUSES.contains(&to) {
        return Err("Pick a status from the list.");
    }
    match actor {
        Actor::You => Ok(()),
        Actor::Agent if to == AGENT_SUBMITTED => {
            if from == "prepared" {
                Ok(())
            } else {
                Err("The agent submits only an application it has prepared.")
            }
        }
        // A submit that didn't go through goes back to the user.
        Actor::Agent if from == AGENT_SUBMITTED && to == "needs_you" => Ok(()),
        Actor::Agent if !AGENT_TARGETS.contains(&to) => {
            Err("Only you can mark an application submitted or skipped.")
        }
        Actor::Agent if !AGENT_OPEN.contains(&from) => {
            Err("This job is no longer waiting for the agent.")
        }
        Actor::Agent => Ok(()),
        Actor::Muse if !AGENT_TARGETS.contains(&to) => {
            Err("Muse fills applications; only you submit them.")
        }
        Actor::Muse if !AGENT_OPEN.contains(&from) => {
            Err("This job is no longer waiting for the agent.")
        }
        Actor::Muse => Ok(()),
        // Questions answered in the chat: back to the agent.
        Actor::Chat(_) if from == "needs_you" && to == "queued" => Ok(()),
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
        "questions": questions_of(state, user_id, row)?,
        "addedVia": row.added_via,
        "createdAt": rfc(row.created_at),
        "updatedAt": rfc(row.updated_at),
    }))
}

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
    let (row, added) = db::queue::add_to_queue(pool, user_id, job, actor.as_str()).await?;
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
    // An agent submit: within the daily cap. Counted only once the move is
    // allowed, so a refused move never uses it up.
    if actor == Actor::Agent && to == AGENT_SUBMITTED {
        let cap = state.config.agent_submits_per_day;
        let refused = if cap <= 0 {
            Some(ApiError::Forbidden(
                "Auto-submit is off on the server (AGENT_SUBMITS_PER_DAY=0).".into(),
            ))
        } else {
            let used = db::bump_counter(
                pool,
                &format!("user:{user_id}"),
                AGENT_SUBMIT_BUCKET,
                &crate::http::today(),
                1,
            )
            .await?;
            (used > cap).then(|| {
                ApiError::TooMany(format!(
                    "The agent has submitted {cap} applications today. Try again tomorrow."
                ))
            })
        };
        if let Some(err) = refused {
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
            return Err(err);
        }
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
}

pub async fn add_web(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<AddBody>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    add_by(&state, signed.user.id, body, Actor::You).await
}

/// Adds the job named by `body` for `actor`: 201 when new, 200 when it was
/// already in the queue.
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
    let status = if added {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((
        status,
        Json(json!({ "item": item_json(state, user_id, &row)?, "added": added })),
    ))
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
// The extension (autofill token): read only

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
        // Every few minutes, not every hour like other tokens: "is the apply
        // agent running?" (voice.rs) reads this.
        if last_used
            .is_none_or(|t| OffsetDateTime::now_utc() - t > Duration::minutes(AGENT_SEEN_MINUTES))
        {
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
    let cap = state.config.agent_submits_per_day.max(0);
    let used = db::get_counter(
        state.pool()?,
        &format!("user:{user_id}"),
        AGENT_SUBMIT_BUCKET,
        &crate::http::today(),
    )
    .await?;
    let mut may_set: Vec<&str> = AGENT_TARGETS.to_vec();
    if cap > 0 {
        may_set.push(AGENT_SUBMITTED);
    }
    Ok(Json(json!({
        "items": items_json(&state, user_id, &rows)?,
        "maySet": may_set,
        "submitsLeft": (cap - used).max(0),
    })))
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
pub const NOTIFIED: &[&str] = &["needs_you", "prepared", AGENT_SUBMITTED];

/// `POST /api/agent/queue/{id}`: `prepared` (ready for the user to review
/// and submit), `needs_you` (the agent is stuck; `questions` says what it
/// needs), or `submitted_by_agent` (from `prepared` only, within the daily
/// cap). Nothing else.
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
    db::claims::release(state.pool()?, who.user.id, id, None).await?;
    if !body.quiet && NOTIFIED.contains(&row.status.as_str()) {
        crate::telegram::agent_update(&state, who.user.id, &row).await;
    }
    Ok(Json(item_json(&state, who.user.id, &row)?))
}

/// How long the computer's agent holds a job it starts.
pub const PC_CLAIM_MINUTES: i64 = 20;

/// `POST /api/agent/queue/{id}/claim`: the agent on the user's computer
/// takes a queued job before it starts on it (migration 021). 409 while
/// Muse holds it, or when it isn't queued any more.
pub async fn agent_claim(
    State(state): State<AppState>,
    who: AgentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let pool = state.pool()?;
    let user_id = who.user.id;
    let claimed = db::claims::claim(pool, user_id, id, crate::muse::PC, PC_CLAIM_MINUTES).await?;
    if let Some(until) = claimed {
        return Ok(Json(json!({ "claimed": true, "until": rfc(until) })));
    }
    let row = db::queue::get_item(pool, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let holder = db::claims::holder(pool, user_id, id).await?;
    Err(ApiError::Conflict(match holder {
        Some(c) if c.claimed_by == crate::muse::MUSE => {
            "Muse is filling this one while your computer was off.".to_owned()
        }
        _ => format!("This job is {}, not queued.", row.status),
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
    fn the_agent_submits_only_what_it_prepared_and_never_as_you() {
        assert!(may_move(Actor::Agent, "queued", "prepared").is_ok());
        assert!(may_move(Actor::Agent, "prepared", "needs_you").is_ok());
        assert!(may_move(Actor::Agent, "prepared", "submitted_by_agent").is_ok());
        assert!(may_move(Actor::Agent, "queued", "submitted_by_agent").is_err());
        assert!(may_move(Actor::Agent, "needs_you", "submitted_by_agent").is_err());
        assert!(
            may_move(Actor::Agent, "submitted_by_agent", "submitted_by_agent").is_err(),
            "submitted once"
        );
        assert!(
            may_move(Actor::Agent, "submitted_by_agent", "needs_you").is_ok(),
            "a submit that didn't go through goes back to the user"
        );
        assert!(may_move(Actor::Agent, "submitted_by_agent", "prepared").is_err());
        assert!(may_move(Actor::Agent, "submitted_by_you", "submitted_by_agent").is_err());
        assert!(may_move(Actor::Agent, "prepared", "submitted_by_you").is_err());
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
    fn a_chat_hands_answered_questions_back_to_the_agent_only() {
        let chat = Actor::Chat(Channel::Telegram);
        assert!(may_move(chat, "needs_you", "queued").is_ok());
        assert!(may_move(chat, "queued", "prepared").is_err());
        assert!(may_move(chat, "prepared", "queued").is_err());
        assert!(may_move(chat, "needs_you", "submitted_by_you").is_err());
        assert!(may_move(Actor::You, "needs_you", "queued").is_ok());
        assert!(may_move(Actor::Extension, "needs_you", "queued").is_err());
        // Muse fills, never submits.
        assert!(may_move(Actor::Muse, "queued", "prepared").is_ok());
        assert!(may_move(Actor::Muse, "queued", "needs_you").is_ok());
        assert!(may_move(Actor::Muse, "prepared", AGENT_SUBMITTED).is_err());
        assert!(may_move(Actor::Muse, "queued", "submitted_by_you").is_err());
        assert!(may_move(Actor::Muse, "skipped", "prepared").is_err());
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
}
