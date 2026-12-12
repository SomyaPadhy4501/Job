//! Muse (Meta's personal agent, which has a browser on a cloud computer of
//! its own) as a second apply agent, for when the user's computer is off.
//!
//! - `POST /api/me/muse-tokens` (signed in, recent sign-in): a token with
//!   scope `muse`, shown once, to paste into Muse with the MCP address.
//! - `POST /api/mcp` (that token): an MCP server over plain HTTP (JSON-RPC
//!   2.0, one JSON answer per request, no event stream). Muse writes its own
//!   MCP client, so this keeps to `initialize`, `ping`, `tools/list` and
//!   `tools/call`.
//! - `GET /api/muse/resume?…` (a signed link that lasts 15 minutes): the
//!   resume file for the job Muse is filling.
//!
//! Either agent works the queue, never both on one job: the runner on the
//! user's computer goes first, and Muse takes a queued job only while that
//! computer hasn't checked in for [`PC_FRESH_MINUTES`]. A job Muse takes is
//! claimed for it (migration 021), so a computer that comes back skips it.
//! A user who sends Workday to Muse (Auto-apply page, migration 026) has
//! Muse take their queued Workday jobs even while the computer runs, and
//! the computer's agent leaves them alone.
//!
//! Muse fills, then waits for the user. It reports every field it filled
//! (`report_result` with `fields`), which becomes the application the user
//! reads on the Queue page ("Approval needed"), changes if they like, and
//! approves. Only then does `get_next_job` give it back to Muse to send
//! (`task: "submit"`, with the approved values), and Muse reports with
//! `report_submitted`. It can't send anything else: the server takes
//! `submitted` only for an application the user approved. It never gets the
//! profile or the answer bank: it sends the labels on the page and gets back
//! values for those fields only (`accounts::fields`), with everything the
//! user hasn't answered left empty. The server can't see Muse's browser, so
//! typing exactly what was approved is Muse's part.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{FromRequestParts, Query, State};
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use accounts::answers::Scope;
use accounts::fields::{FieldIn, Saved, answer_all};
use accounts::token::{ct_eq, hex, hmac_sha256, looks_like_api_token, new_api_token, sha256};

use crate::AppState;
use crate::account::TOKEN_DAYS;
use crate::auth::Signed;
use crate::error::{ApiError, ApiResult};
use crate::http::JsonBody;
use crate::queue::{AGENT_SCOPE, Actor, NOTIFIED, QuestionIn, clean_questions};

pub const MUSE_SCOPE: &str = "muse";
/// The worker names in `apply_queue.claimed_by`.
pub const PC: &str = "pc";
pub const MUSE: &str = "muse";
/// The computer's agent counts as running when its token was used this
/// recently. Its token is touched every 5 minutes while it reads the queue
/// every 2, so this is a little over both.
pub const PC_FRESH_MINUTES: i64 = 8;
/// How long Muse holds a job; each call about it renews the hold.
pub const MUSE_CLAIM_MINUTES: i64 = 30;
/// Tool calls one user's Muse may make a day.
pub const CALLS_PER_DAY: i64 = 800;
/// How long a resume link works.
pub const LINK_MINUTES: i64 = 15;
/// The MCP versions this server speaks; the first is offered by default.
pub const PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

/// What Muse is told when it connects, and again with each job.
pub const INSTRUCTIONS: &str = "You fill job applications from the user's Job Board apply \
queue, only while their own computer's apply agent is off.\n\
1. Call get_next_job. If it returns no job, stop.\n\
2. Open applicationUrl in your browser. If it shows the posting, press its Apply button.\n\
3. If the site asks you to sign in or make an account, call get_site_login for the user's \
job-site email and password, and use them on that site only: sign in with them (by email, \
never Google, Apple, Microsoft, LinkedIn, Facebook, Indeed or GitHub). If the site says there \
is no account, or one sign-in fails, create the account with that same email and password, \
ticking only the boxes the sign-up form requires; if creating says the account exists, sign \
in. Try each at most twice on a site, so the account isn't locked. When the site asks for a \
code sent by email, call get_email_code with kind code and type the code; when it asks you to \
open a link from an email, call get_email_code with kind link and open that link in your \
browser. Mail can take a minute: when it returns nothing, wait 20 seconds and call it again, \
up to 6 times, passing the messageIds you already used in skip. Never write the password in \
a note, a field label or anything you report. Never solve a CAPTCHA or a puzzle: report \
needs_you instead.\n\
4. On each page, send every field's label (with its type, its choices, and whether it is \
required) to answer_fields. Type or pick exactly the values it returns. Leave every field it \
returns no value for empty: never guess, never write an answer yourself. Upload the resume \
from the job's resume.downloadUrl (get_resume_link gives a fresh one) where a resume is \
asked for.\n\
5. Press Next or Continue between pages. Do NOT press the final Submit, Send or Apply button \
yet: the user reads and approves the application first.\n\
6. Call report_result: prepared when every required field is filled and you are on the page \
with the final Submit button, with fields listing EVERY field you filled on every page (label, \
type, page counted from 0, and the exact value in the box); needs_you otherwise, with each \
required field you left empty as a question, and a short note on where you stopped.\n\
7. When get_next_job returns a job with task \"submit\", the user approved it (maybe with \
changes): open applicationUrl again, fill every field with exactly the value in its fields \
list (replace anything else in the box), page by page, check each one, then press the final \
Submit and wait for the site to confirm. Call report_submitted with submitted true only when \
the site confirmed; if anything differs, a field is missing, or a CAPTCHA appears, don't \
submit: report submitted false with a note.\n\
8. Go back to step 1.";

// ---------------------------------------------------------------------------
// Who is calling

/// The user behind a valid Muse token.
pub struct MuseUser {
    pub user: db::User,
}

impl FromRequestParts<AppState> for MuseUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .map(|v| v.strip_prefix("Bearer ").unwrap_or(v).trim())
            .filter(|t| looks_like_api_token(t))
            .ok_or(ApiError::Unauthorized)?;
        let pool = state.pool()?;
        let (token_id, last_used, user) =
            db::token_user(pool, &sha256(token.as_bytes()), MUSE_SCOPE)
                .await?
                .ok_or(ApiError::Unauthorized)?;
        if last_used.is_none_or(|t| OffsetDateTime::now_utc() - t > Duration::minutes(5)) {
            db::touch_token(pool, token_id).await.ok();
        }
        Ok(MuseUser { user })
    }
}

#[derive(Deserialize, Default)]
pub struct TokenBody {
    #[serde(default)]
    label: String,
}

/// `POST /api/me/muse-tokens`: a token for Muse, shown once, with the MCP
/// address to give it.
pub async fn create_token(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<TokenBody>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    signed.require_recent()?;
    let pool = state.pool()?;
    let user_id = signed.user.id;
    if db::list_tokens(pool, user_id).await?.len() as i64 >= state.config.max_tokens {
        return Err(ApiError::Forbidden(format!(
            "You can have {} tokens. Revoke one in Settings first.",
            state.config.max_tokens
        )));
    }
    let label = accounts::clean_line(&body.label);
    let label = if label.is_empty() {
        "Muse".to_owned()
    } else {
        accounts::truncate_chars(&label, 60).to_owned()
    };
    let new = new_api_token();
    let expires = OffsetDateTime::now_utc() + Duration::days(TOKEN_DAYS);
    let info = db::create_scoped_token(
        pool,
        user_id,
        &new.hash,
        &new.prefix,
        &label,
        MUSE_SCOPE,
        Some(expires),
    )
    .await?;
    db::audit(pool, Some(user_id), "muse_token_create").await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "token": new.token,
            "info": info,
            "mcpUrl": format!("{}/api/mcp", site(&state)),
        })),
    ))
}

#[derive(Deserialize)]
pub struct WorkdayBody {
    on: bool,
}

/// `GET /api/me/workday-muse`: whether the user's Workday applications go
/// to Muse (migration 026), and when Muse last checked in.
pub async fn workday_setting(
    State(state): State<AppState>,
    signed: Signed,
) -> ApiResult<Json<Value>> {
    workday_json(&state, signed.user.id).await
}

/// `PUT /api/me/workday-muse` `{on}`: send Workday applications to Muse, or
/// back to the apply agent on the computer.
pub async fn set_workday_setting(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<WorkdayBody>,
) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    db::claims::set_workday_to_muse(pool, signed.user.id, body.on).await?;
    db::audit(
        pool,
        Some(signed.user.id),
        if body.on {
            "workday_to_muse_on"
        } else {
            "workday_to_muse_off"
        },
    )
    .await?;
    workday_json(&state, signed.user.id).await
}

async fn workday_json(state: &AppState, user_id: Uuid) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    let on = db::claims::workday_to_muse(pool, user_id).await?;
    let seen = db::claims::last_seen(pool, user_id, MUSE_SCOPE).await?;
    Ok(Json(json!({ "on": on, "museSeen": seen.map(rfc) })))
}

fn site(state: &AppState) -> &str {
    state.config.notify.site_url.trim_end_matches('/')
}

fn rfc(t: OffsetDateTime) -> String {
    t.format(&Rfc3339).unwrap_or_default()
}

// ---------------------------------------------------------------------------
// MCP over HTTP

/// `GET /api/mcp`: no event stream here; every answer comes back on its
/// POST.
pub async fn mcp_get() -> Response {
    let mut res = (
        StatusCode::METHOD_NOT_ALLOWED,
        "This MCP server answers POST requests only.",
    )
        .into_response();
    res.headers_mut()
        .insert(header::ALLOW, HeaderValue::from_static("POST"));
    res
}

/// `POST /api/mcp`: one JSON-RPC request (or notification) per call.
pub async fn mcp(State(state): State<AppState>, who: MuseUser, body: Bytes) -> Response {
    let Ok(request) = serde_json::from_slice::<Value>(&body) else {
        return Json(rpc_error(Value::Null, -32700, "That isn't JSON.")).into_response();
    };
    if request.is_array() {
        return Json(rpc_error(
            Value::Null,
            -32600,
            "Send one request at a time.",
        ))
        .into_response();
    }
    let method = request["method"].as_str().unwrap_or_default();
    let Some(id) = request.get("id").cloned() else {
        // A notification ("notifications/initialized"): nothing to answer.
        return StatusCode::ACCEPTED.into_response();
    };
    if request["jsonrpc"] != "2.0" || method.is_empty() {
        return Json(rpc_error(id, -32600, "Not a JSON-RPC 2.0 request.")).into_response();
    }
    let params = request.get("params").cloned().unwrap_or(Value::Null);
    let answer = match method {
        "initialize" => Ok(initialize(&params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools() })),
        "tools/call" => Ok(call(&state, who.user.id, &params).await),
        _ => Err((-32601, format!("There is no method {method}."))),
    };
    match answer {
        Ok(result) => Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })),
        Err((code, message)) => Json(rpc_error(id, code, &message)),
    }
    .into_response()
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// The version the client asked for when this server speaks it, else ours.
pub fn protocol_version(asked: Option<&str>) -> &'static str {
    asked
        .and_then(|a| PROTOCOL_VERSIONS.iter().find(|v| **v == a))
        .copied()
        .unwrap_or(PROTOCOL_VERSIONS[0])
}

fn initialize(params: &Value) -> Value {
    json!({
        "protocolVersion": protocol_version(params["protocolVersion"].as_str()),
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "job-board-apply-queue", "version": env!("CARGO_PKG_VERSION") },
        "instructions": INSTRUCTIONS,
    })
}

fn tools() -> Value {
    let item = json!({
        "type": "object",
        "properties": { "itemId": { "type": "string", "description": "From get_next_job." } },
        "required": ["itemId"],
    });
    json!([
        {
            "name": "get_next_job",
            "description": "Takes the next job from the user's apply queue for you to fill \
                (only while their computer's agent is off), with its application link and the \
                resume to upload. Returns job: null when there's nothing for you.",
            "inputSchema": { "type": "object", "properties": {} },
        },
        {
            "name": "answer_fields",
            "description": "Values for the fields on the application page you are on, from \
                what the user told the board. Fill exactly these; leave fields with no value \
                empty.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "itemId": { "type": "string" },
                    "fields": {
                        "type": "array",
                        "maxItems": accounts::fields::MAX_FIELDS,
                        "items": {
                            "type": "object",
                            "properties": {
                                "label": { "type": "string" },
                                "type": {
                                    "type": "string",
                                    "description": "text, textarea, select, radio, checkbox, \
                                        date, email, tel or file",
                                },
                                "options": { "type": "array", "items": { "type": "string" } },
                                "required": { "type": "boolean" },
                            },
                            "required": ["label"],
                        },
                    },
                },
                "required": ["itemId", "fields"],
            },
        },
        {
            "name": "get_site_login",
            "description": "The user's job-site email and password, for signing in to (or \
                creating an account on) the site of the job you hold. Type them only into that \
                site's own sign-in or sign-up form.",
            "inputSchema": item,
        },
        {
            "name": "get_email_code",
            "description": "From the user's Gmail: the newest code (kind code) or account \
                verification link (kind link) the job's site emailed in the last 15 minutes. \
                Null when none has arrived yet: wait 20 seconds and ask again.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "itemId": { "type": "string" },
                    "kind": { "type": "string", "enum": ["code", "link"] },
                    "length": { "type": "integer", "minimum": 4, "maximum": 10, "description": "The code's length, when the page says." },
                    "digitsOnly": { "type": "boolean" },
                    "skip": { "type": "array", "items": { "type": "string" }, "maxItems": 20, "description": "messageIds you already used." },
                },
                "required": ["itemId", "kind"],
            },
        },
        {
            "name": "get_resume_link",
            "description": "A fresh download link (15 minutes) for the job's resume file.",
            "inputSchema": item,
        },
        {
            "name": "report_submitted",
            "description": "After a submit job (task \"submit\"): submitted true when the site \
                confirmed the application you sent with exactly the approved values; false, with \
                a note, when you stopped instead.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "itemId": { "type": "string" },
                    "submitted": { "type": "boolean" },
                    "note": { "type": "string", "maxLength": 1000 },
                },
                "required": ["itemId", "submitted"],
            },
        },
        {
            "name": "report_result",
            "description": "Says how the job went and hands it back: prepared (every required \
                field filled, stopped before the final Submit, with fields: every field you \
                filled, for the user to approve) or needs_you (with the questions only the user \
                can answer). The user is told on Telegram.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "itemId": { "type": "string" },
                    "status": { "type": "string", "enum": ["prepared", "needs_you"] },
                    "note": { "type": "string", "maxLength": 1000 },
                    "fields": {
                        "type": "array",
                        "maxItems": 400,
                        "description": "With prepared: every field you filled, on every page.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "label": { "type": "string" },
                                "value": { "type": "string" },
                                "type": { "type": "string" },
                                "page": { "type": "integer", "minimum": 0 },
                                "required": { "type": "boolean" },
                            },
                            "required": ["label", "value"],
                        },
                    },
                    "questions": {
                        "type": "array",
                        "maxItems": 10,
                        "items": {
                            "type": "object",
                            "properties": {
                                "label": { "type": "string" },
                                "required": { "type": "boolean" },
                            },
                            "required": ["label"],
                        },
                    },
                },
                "required": ["itemId", "status"],
            },
        },
        {
            "name": "release_job",
            "description": "Gives a job back to the queue untouched (you couldn't start it).",
            "inputSchema": item,
        },
        {
            "name": "queue_status",
            "description": "How many jobs are in each state, and whether you may work now.",
            "inputSchema": { "type": "object", "properties": {} },
        },
    ])
}

/// A tool's result: its JSON as text and as structured content.
fn tool_result(value: Value, is_error: bool) -> Value {
    json!({
        "content": [{ "type": "text", "text": value.to_string() }],
        "structuredContent": value,
        "isError": is_error,
    })
}

async fn call(state: &AppState, user_id: Uuid, params: &Value) -> Value {
    let name = params["name"].as_str().unwrap_or_default();
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let limited = crate::auth::rate_limit(
        state,
        &format!("user:{user_id}"),
        "muse_call",
        CALLS_PER_DAY,
        "Muse has used today's calls to the board. It can go on tomorrow.",
    )
    .await;
    let outcome = match limited {
        Err(e) => Err(e),
        Ok(()) => match name {
            "get_next_job" => next_job(state, user_id).await,
            "answer_fields" => answer_fields(state, user_id, args).await,
            "get_resume_link" => resume_link_tool(state, user_id, args).await,
            "get_site_login" => site_login(state, user_id, args).await,
            "get_email_code" => email_code(state, user_id, args).await,
            "report_result" => report(state, user_id, args).await,
            "report_submitted" => report_submitted(state, user_id, args).await,
            "release_job" => release(state, user_id, args).await,
            "queue_status" => queue_status(state, user_id).await,
            _ => Err(ApiError::bad(format!("There is no tool {name}."))),
        },
    };
    match outcome {
        Ok(value) => tool_result(value, false),
        Err(e) => tool_result(json!({ "error": error_text(&e) }), true),
    }
}

fn error_text(e: &ApiError) -> String {
    match e {
        ApiError::BadRequest(m)
        | ApiError::Forbidden(m)
        | ApiError::Conflict(m)
        | ApiError::TooMany(m)
        | ApiError::Unavailable(m) => m.clone(),
        ApiError::NotFound => "That job isn't in the user's queue.".to_owned(),
        _ => "Something went wrong on the board. Try again in a minute.".to_owned(),
    }
}

// ---------------------------------------------------------------------------
// The tools

/// Whether the user's computer agent checked in recently.
pub async fn pc_running(state: &AppState, user_id: Uuid) -> ApiResult<bool> {
    let seen = db::claims::last_seen(state.pool()?, user_id, AGENT_SCOPE).await?;
    Ok(seen.is_some_and(|t| OffsetDateTime::now_utc() - t < Duration::minutes(PC_FRESH_MINUTES)))
}

/// No job for Muse: auto-apply in the user's browser takes the jobs on the
/// systems it's ready for (owner's call, 2026-12-10).
const NOTHING_FOR_MUSE: &str = "No job is waiting in the queue for Muse. Jobs on Greenhouse, \
     Lever, Ashby and the other systems auto-apply is ready for are applied to in the user's browser.";

async fn next_job(state: &AppState, user_id: Uuid) -> ApiResult<Value> {
    let pool = state.pool()?;
    crate::queue::reap_stopped(state, user_id, Actor::Muse).await?;
    // An application Muse filled that the user approved: send it first.
    if let Some(job) = approved_job(state, user_id).await? {
        return Ok(job);
    }
    // While the computer's agent runs it has the queue, except Workday jobs
    // when the user sends those to Muse (migration 026).
    let workday = if !pc_running(state, user_id).await? {
        db::claims::Workday::Any
    } else if db::claims::workday_to_muse(pool, user_id).await? {
        db::claims::Workday::Only
    } else {
        return Ok(json!({
            "job": null,
            "reason": "The apply agent on the user's computer is running, so it has the queue.",
        }));
    };
    let Some(id) = db::claims::claim_next(
        pool,
        user_id,
        MUSE,
        MUSE_CLAIM_MINUTES,
        0,
        crate::queue::AUTO_APPLY_READY,
        workday,
    )
    .await?
    else {
        return Ok(json!({
            "job": null,
            "reason": if workday == db::claims::Workday::Only {
                "No Workday job is waiting for Muse. The apply agent on the user's computer is running and has the other jobs."
            } else {
                NOTHING_FOR_MUSE
            },
        }));
    };
    let Some(row) = db::queue::get_item(pool, user_id, id).await? else {
        return Ok(json!({ "job": null, "reason": "No job is waiting in the queue." }));
    };
    crate::queue::log(state, user_id, id, Actor::Muse, "claim", None, None).await?;
    let pick = pick_for_item(state, user_id, &row).await.ok().flatten();
    let resume = match &pick {
        Some((resume_id, title, _)) => json!({
            "title": title,
            "downloadUrl": resume_link(state, user_id, *resume_id)?,
            "expiresInMinutes": LINK_MINUTES,
        }),
        None => Value::Null,
    };
    let until = db::claims::holder(pool, user_id, id)
        .await?
        .map(|c| rfc(c.claimed_until));
    Ok(json!({
        "job": {
            "itemId": row.id,
            "company": row.company,
            "title": row.title,
            "postingUrl": row.apply_url,
            "applicationUrl": application_url(&row.apply_url),
            "matchScore": pick.as_ref().and_then(|p| p.2),
            "resume": resume,
            "heldUntil": until,
        },
        "steps": INSTRUCTIONS,
    }))
}

/// The first application Muse filled that the user approved, taken to
/// send: moved to `submitting`, with exactly the approved values.
async fn approved_job(state: &AppState, user_id: Uuid) -> ApiResult<Option<Value>> {
    let pool = state.pool()?;
    let approved = vec!["approved".to_owned()];
    for row in db::queue::list_queue(pool, user_id, Some(&approved), 20).await? {
        if row.auto_apply || crate::queue::filled_by_of(state, user_id, &row).await? != MUSE {
            continue;
        }
        let Some((enc, sha)) = db::queue::summary_of(pool, user_id, row.id).await? else {
            continue;
        };
        if row.approved_sha.as_deref() != Some(sha.as_str()) {
            continue;
        }
        let claimed = db::claims::claim(
            pool,
            user_id,
            row.id,
            MUSE,
            MUSE_CLAIM_MINUTES,
            crate::queue::AUTO_APPLY_READY,
            db::claims::Workday::Any,
        )
        .await?;
        if claimed.is_none() {
            continue;
        }
        let row = crate::queue::change(
            state,
            user_id,
            row.id,
            Actor::Muse,
            Some("submitting"),
            None,
            None,
        )
        .await?;
        let summary = crate::queue::decrypt_summary(state, user_id, &enc)?;
        let fields: Vec<Value> = summary["fields"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| {
                json!({
                    "label": f["label"],
                    "type": f["type"],
                    "page": f["page"].as_u64().unwrap_or(0),
                    "value": f["value"],
                    "required": f["required"],
                })
            })
            .collect();
        return Ok(Some(json!({
            "job": {
                "itemId": row.id,
                "task": "submit",
                "company": row.company,
                "title": row.title,
                "applicationUrl": application_url(&row.apply_url),
                "fields": fields,
            },
            "steps": INSTRUCTIONS,
        })));
    }
    Ok(None)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubmittedArgs {
    #[serde(default)]
    item_id: String,
    #[serde(default)]
    submitted: bool,
    #[serde(default)]
    note: Option<String>,
}

/// After a submit job: `submitted` (the server checks it's the approved
/// application) or back to the user.
async fn report_submitted(state: &AppState, user_id: Uuid, raw: Value) -> ApiResult<Value> {
    let a: SubmittedArgs = args(raw)?;
    let row = held(state, user_id, &a.item_id).await?;
    if row.status != "submitting" {
        return Err(ApiError::Conflict(
            "This job isn't being sent: call get_next_job.".into(),
        ));
    }
    let (to, fallback) = if a.submitted {
        ("submitted", "Muse sent the application you approved.")
    } else {
        ("needs_you", "Muse didn't send it.")
    };
    let note = a.note.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let note = format!(
        "Muse: {}",
        note.map_or(fallback.into(), crate::queue::plain_agent_note)
    );
    let row = crate::queue::change(
        state,
        user_id,
        row.id,
        Actor::Muse,
        Some(to),
        Some(&note),
        None,
    )
    .await?;
    db::claims::release(state.pool()?, user_id, row.id, None).await?;
    if NOTIFIED.contains(&row.status.as_str()) {
        crate::telegram::agent_update(state, user_id, &row).await;
    }
    Ok(json!({ "itemId": row.id, "status": row.status, "next": "Call get_next_job." }))
}

/// A field Muse filled, as `report_result` lists it.
#[derive(Deserialize)]
struct FilledIn {
    #[serde(default)]
    label: String,
    #[serde(default)]
    value: Value,
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    page: u32,
    #[serde(default)]
    required: bool,
}

/// What Muse filled, as the Queue page shows applications for approval:
/// each field with its value, which of that label and type it is on its
/// page (`n`), and the required ones it left empty as `missing`.
fn summary_from_fields(filled: &[FilledIn], url: &str, resume: Option<&str>) -> Value {
    let mut seen: std::collections::HashMap<(u32, String, String), u32> = Default::default();
    let mut fields = Vec::new();
    let mut missing = Vec::new();
    let mut pages = 1;
    for f in filled.iter().take(400) {
        let label = accounts::truncate_chars(&accounts::clean_line(&f.label), 400).to_owned();
        if label.is_empty() {
            continue;
        }
        let value = match &f.value {
            Value::String(s) => s.trim().to_owned(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        let value = accounts::truncate_chars(&value, crate::queue::MAX_ANSWER_CHARS).to_owned();
        let kind = accounts::truncate_chars(&accounts::clean_line(&f.kind), 30).to_lowercase();
        let n = seen
            .entry((f.page, label.to_lowercase(), kind.clone()))
            .and_modify(|n| *n += 1)
            .or_insert(0);
        pages = pages.max(f.page + 1);
        if f.required && value.is_empty() {
            missing.push(label.clone());
        }
        fields.push(json!({
            "label": label,
            "type": kind,
            "n": *n,
            "page": f.page,
            "value": value,
            "required": f.required,
            "group": if value.is_empty() { "needs" } else { "filled" },
        }));
    }
    json!({
        "version": 1,
        "fields": fields,
        "agreements": [],
        "missing": missing,
        "pages": pages,
        "url": url,
        "resume": resume.map(|name| json!({ "name": name })),
        "filledAt": rfc(OffsetDateTime::now_utc()),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ItemArgs {
    #[serde(default)]
    item_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FieldArgs {
    #[serde(default)]
    item_id: String,
    #[serde(default)]
    fields: Vec<FieldIn>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReportArgs {
    #[serde(default)]
    item_id: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    questions: Vec<QuestionIn>,
    #[serde(default)]
    fields: Vec<FilledIn>,
}

fn args<T: serde::de::DeserializeOwned>(v: Value) -> ApiResult<T> {
    serde_json::from_value(v).map_err(|_| ApiError::bad("Those arguments don't fit this tool."))
}

/// The job Muse holds, its hold renewed. Refused when Muse doesn't hold it
/// (it never called get_next_job for it, or its hold ran out and the
/// computer took it).
async fn held(state: &AppState, user_id: Uuid, item: &str) -> ApiResult<db::queue::QueueRow> {
    let id = Uuid::parse_str(item.trim()).map_err(|_| ApiError::NotFound)?;
    let pool = state.pool()?;
    let row = db::queue::get_item(pool, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    if db::claims::claim(
        pool,
        user_id,
        id,
        MUSE,
        MUSE_CLAIM_MINUTES,
        crate::queue::AUTO_APPLY_READY,
        db::claims::Workday::Any,
    )
    .await?
    .is_none()
    {
        return Err(ApiError::Conflict(
            "You don't hold this job (it isn't queued, or the user's computer took it). \
             Call get_next_job for another."
                .into(),
        ));
    }
    Ok(row)
}

async fn answer_fields(state: &AppState, user_id: Uuid, raw: Value) -> ApiResult<Value> {
    let a: FieldArgs = args(raw)?;
    if a.fields.is_empty() {
        return Err(ApiError::bad("Send the fields on the page."));
    }
    let row = held(state, user_id, &a.item_id).await?;
    let profile = crate::profile::load(state, user_id).await?.profile;
    let saved: Vec<Saved> = crate::answers::all(state, user_id)
        .await?
        .into_iter()
        .map(|v| Saved {
            question: v.question,
            answer: v.answer,
            company: if v.scope == Scope::Company {
                v.company
            } else {
                String::new()
            },
        })
        .collect();
    let mut answers = answer_all(&profile, &saved, &row.company, &a.fields);
    // Required questions worded unlike the user's saved ones, and "Have you
    // worked for X?" from their work history: matched as the extension's
    // fill matches them (crate::answer_match), the user's own answer reused.
    let open: Vec<accounts::answer_match::Question> = answers
        .iter()
        .zip(&a.fields)
        .enumerate()
        .filter(|(_, (x, f))| {
            x.required && x.value.is_none() && x.source != "resume" && f.kind != "file"
        })
        .map(|(i, (_, f))| accounts::answer_match::Question {
            id: i.to_string(),
            label: f.label.clone(),
            options: f.options.clone(),
            intended: String::new(),
        })
        .collect();
    if !open.is_empty() {
        let open = accounts::answer_match::clean_questions(open);
        for m in crate::answer_match::match_for(state, user_id, &row.company, open, true).await? {
            if let Some(x) = m.id.parse::<usize>().ok().and_then(|i| answers.get_mut(i)) {
                x.value = Some(m.value);
                x.source = "matched";
                x.why = m.note;
            }
        }
    }
    let ask: Vec<&str> = answers
        .iter()
        .filter(|x| x.required && x.value.is_none() && x.source != "resume")
        .map(|x| x.label.as_str())
        .collect();
    crate::queue::log(state, user_id, row.id, Actor::Muse, "answers", None, None).await?;
    Ok(json!({
        "answers": answers,
        "leaveEmptyAndAskUser": ask,
    }))
}

/// The resume for a queue item and the match's score: the match's pick for
/// a board job; for a link pasted from elsewhere (no board job, so no match),
/// the user's default resume, with no score.
async fn pick_for_item(
    state: &AppState,
    user_id: Uuid,
    row: &db::queue::QueueRow,
) -> ApiResult<Option<(Uuid, String, Option<u8>)>> {
    if let Some(job_id) = row.job_id {
        let pick = crate::matching::pick_for(state, user_id, job_id).await?;
        return Ok(pick.map(|(id, title, score)| (id, title, Some(score))));
    }
    Ok(db::list_resumes(state.pool()?, user_id)
        .await?
        .into_iter()
        .find(|r| r.status == "stored")
        .map(|r| (r.id, r.title, None)))
}

async fn resume_link_tool(state: &AppState, user_id: Uuid, raw: Value) -> ApiResult<Value> {
    let a: ItemArgs = args(raw)?;
    let row = held(state, user_id, &a.item_id).await?;
    let pick = pick_for_item(state, user_id, &row).await?;
    let Some((resume_id, title, _)) = pick else {
        return Err(ApiError::bad(
            "The user has no readable resume on the board: report needs_you.",
        ));
    };
    Ok(json!({
        "title": title,
        "downloadUrl": resume_link(state, user_id, resume_id)?,
        "expiresInMinutes": LINK_MINUTES,
    }))
}

/// `get_site_login`: the job-site login saved on the board (Autofill page),
/// for the job Muse holds. Logged, so the user sees it in the job's history.
async fn site_login(state: &AppState, user_id: Uuid, raw: Value) -> ApiResult<Value> {
    let a: ItemArgs = args(raw)?;
    let row = held(state, user_id, &a.item_id).await?;
    let Some((email, password)) = crate::workday_login::login_of(state, user_id).await? else {
        return Err(ApiError::bad(
            "The user hasn't saved a job-site login on the board. Report needs_you with the \
             question: Save your job-site email and password on the Autofill page.",
        ));
    };
    crate::queue::log(state, user_id, row.id, Actor::Muse, "login", None, None).await?;
    Ok(json!({
        "email": email,
        "password": password,
        "useOnlyOn": application_url(&row.apply_url),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MailArgs {
    #[serde(default)]
    item_id: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    length: Option<usize>,
    #[serde(default)]
    digits_only: bool,
    #[serde(default)]
    skip: Vec<String>,
}

/// `get_email_code`: a code or verification link the job's site emailed the
/// user, from their connected Gmail (the same lookup the extension uses).
async fn email_code(state: &AppState, user_id: Uuid, raw: Value) -> ApiResult<Value> {
    let a: MailArgs = args(raw)?;
    let wanted = match a.kind.trim() {
        "code" => crate::connectors::Wanted::Code,
        "link" => crate::connectors::Wanted::Link,
        _ => return Err(ApiError::bad("Ask for kind code or kind link.")),
    };
    let row = held(state, user_id, &a.item_id).await?;
    let shape = accounts::gmail::CodeShape {
        length: a.length.filter(|l| (4..=10).contains(l)),
        digits_only: a.digits_only,
    };
    let found = crate::connectors::mail_for_application(
        state,
        user_id,
        &application_url(&row.apply_url),
        &row.company,
        wanted,
        shape,
        &a.skip,
    )
    .await?;
    let key = if wanted == crate::connectors::Wanted::Code {
        "code"
    } else {
        "link"
    };
    Ok(match found {
        Some((value, message_id)) => {
            crate::queue::log(state, user_id, row.id, Actor::Muse, "email", None, None).await?;
            json!({ key: value, "messageId": message_id })
        }
        None => json!({ key: null, "messageId": null, "tryAgainInSeconds": 20 }),
    })
}

async fn report(state: &AppState, user_id: Uuid, raw: Value) -> ApiResult<Value> {
    let a: ReportArgs = args(raw)?;
    let status = a.status.trim();
    if status != "prepared" && status != "needs_you" {
        return Err(ApiError::bad(
            "Report prepared or needs_you. An application is sent only after the user approves it.",
        ));
    }
    let row = held(state, user_id, &a.item_id).await?;
    // Filled: the application goes to the user for approval.
    if status == "prepared" {
        if a.fields.is_empty() {
            return Err(ApiError::bad(
                "With prepared, list every field you filled in fields (label, type, page, value): the user approves them before anything is sent.",
            ));
        }
        let resume = pick_for_item(state, user_id, &row).await.ok().flatten();
        let summary = summary_from_fields(
            &a.fields,
            &application_url(&row.apply_url),
            resume.as_ref().map(|r| r.1.as_str()),
        );
        let row = crate::queue::store_summary(state, user_id, row.id, Actor::Muse, summary).await?;
        db::claims::release(state.pool()?, user_id, row.id, None).await?;
        crate::telegram::agent_update(state, user_id, &row).await;
        return Ok(json!({
            "itemId": row.id,
            "status": row.status,
            "next": "The user reads it on the Queue page. Call get_next_job.",
        }));
    }
    let note = a.note.as_deref().map(crate::queue::plain_agent_note);
    let note = note.map(|n| format!("Muse: {n}"));
    let questions = (status == "needs_you").then(|| clean_questions(&a.questions));
    let row = crate::queue::change(
        state,
        user_id,
        row.id,
        Actor::Muse,
        Some(status),
        note.as_deref(),
        questions,
    )
    .await?;
    db::claims::release(state.pool()?, user_id, row.id, None).await?;
    if NOTIFIED.contains(&row.status.as_str()) {
        crate::telegram::agent_update(state, user_id, &row).await;
    }
    Ok(json!({ "itemId": row.id, "status": row.status, "next": "Call get_next_job." }))
}

async fn release(state: &AppState, user_id: Uuid, raw: Value) -> ApiResult<Value> {
    let a: ItemArgs = args(raw)?;
    let id = Uuid::parse_str(a.item_id.trim()).map_err(|_| ApiError::NotFound)?;
    let freed = db::claims::release(state.pool()?, user_id, id, Some(MUSE)).await?;
    if freed {
        crate::queue::log(state, user_id, id, Actor::Muse, "release", None, None).await?;
    }
    Ok(json!({ "released": freed }))
}

async fn queue_status(state: &AppState, user_id: Uuid) -> ApiResult<Value> {
    let counts: serde_json::Map<String, Value> = db::voice::queue_counts(state.pool()?, user_id)
        .await?
        .into_iter()
        .map(|(status, n)| (status, json!(n)))
        .collect();
    let pc = pc_running(state, user_id).await?;
    Ok(json!({
        "counts": counts,
        "computerAgentRunning": pc,
        "youMayWork": !pc,
    }))
}

// ---------------------------------------------------------------------------
// Links

/// The page that holds the application form, when the posting's address
/// says where it is (Workday, Lever, Ashby); else the posting, whose Apply
/// button leads there.
pub fn application_url(posting: &str) -> String {
    let posting = posting.trim();
    let Ok(mut url) = reqwest::Url::parse(posting) else {
        return posting.to_owned();
    };
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let path = url.path().trim_end_matches('/').to_owned();
    let lower = path.to_ascii_lowercase();
    let parts = lower.split('/').filter(|s| !s.is_empty()).count();
    let workday = host.ends_with(".myworkdayjobs.com") || host.ends_with(".myworkdaysite.com");
    let tail = if workday && lower.contains("/job/") && !lower.contains("/apply") {
        "/apply/applyManually"
    } else if host == "jobs.lever.co" && parts == 2 {
        "/apply"
    } else if host == "jobs.ashbyhq.com" && parts == 2 {
        "/application"
    } else {
        return posting.to_owned();
    };
    url.set_path(&format!("{path}{tail}"));
    url.set_query(None);
    url.set_fragment(None);
    url.to_string()
}

fn link_sig(state: &AppState, user_id: Uuid, resume_id: Uuid, expires: i64) -> ApiResult<String> {
    let key = state.keyring()?.derive("muse-resume-link/v1");
    let signed = format!("{user_id}:{resume_id}:{expires}");
    Ok(hex(&hmac_sha256(&key, signed.as_bytes())))
}

/// A link to the resume file that works for [`LINK_MINUTES`].
pub fn resume_link(state: &AppState, user_id: Uuid, resume_id: Uuid) -> ApiResult<String> {
    let expires = (OffsetDateTime::now_utc() + Duration::minutes(LINK_MINUTES)).unix_timestamp();
    let sig = link_sig(state, user_id, resume_id, expires)?;
    Ok(format!(
        "{}/api/muse/resume?u={user_id}&r={resume_id}&exp={expires}&sig={sig}",
        site(state)
    ))
}

#[derive(Deserialize)]
pub struct LinkQuery {
    #[serde(default)]
    u: String,
    #[serde(default)]
    r: String,
    #[serde(default)]
    exp: i64,
    #[serde(default)]
    sig: String,
}

/// `GET /api/muse/resume?u&r&exp&sig`: the file, while the link lasts and
/// the user still has a Muse token.
pub async fn resume_file(
    State(state): State<AppState>,
    Query(q): Query<LinkQuery>,
) -> ApiResult<Response> {
    let user_id = Uuid::parse_str(&q.u).map_err(|_| ApiError::NotFound)?;
    let resume_id = Uuid::parse_str(&q.r).map_err(|_| ApiError::NotFound)?;
    let want = link_sig(&state, user_id, resume_id, q.exp)?;
    if !ct_eq(want.as_bytes(), q.sig.as_bytes()) {
        return Err(ApiError::NotFound);
    }
    if q.exp < OffsetDateTime::now_utc().unix_timestamp() {
        return Err(ApiError::Forbidden(
            "This link has expired. Ask the board for a new one (get_resume_link).".into(),
        ));
    }
    let pool = state.pool()?;
    if db::claims::last_seen(pool, user_id, MUSE_SCOPE)
        .await?
        .is_none()
    {
        return Err(ApiError::NotFound);
    }
    let resume = db::get_resume(pool, user_id, resume_id)
        .await?
        .ok_or(ApiError::NotFound)?;
    crate::resumes::file_response(&state, &resume).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn application_links_go_straight_to_the_form() {
        assert_eq!(
            application_url("https://hpe.wd5.myworkdayjobs.com/en-US/x/job/Remote/Engineer_R1/"),
            "https://hpe.wd5.myworkdayjobs.com/en-US/x/job/Remote/Engineer_R1/apply/applyManually"
        );
        assert_eq!(
            application_url("https://jobs.lever.co/acme/1234-abcd?lever-source=board"),
            "https://jobs.lever.co/acme/1234-abcd/apply"
        );
        assert_eq!(
            application_url("https://jobs.ashbyhq.com/acme/9f1c"),
            "https://jobs.ashbyhq.com/acme/9f1c/application"
        );
        // Already there, or a site without a known form address.
        let there = "https://acme.wd1.myworkdayjobs.com/site/job/NYC/Dev_R2/apply/applyManually";
        assert_eq!(application_url(there), there);
        let gh = "https://job-boards.greenhouse.io/acme/jobs/1";
        assert_eq!(application_url(gh), gh);
        assert_eq!(application_url("not a link"), "not a link");
    }

    #[test]
    fn the_protocol_version_is_the_clients_when_we_speak_it() {
        assert_eq!(protocol_version(Some("2025-03-26")), "2025-03-26");
        assert_eq!(protocol_version(Some("1999-01-01")), PROTOCOL_VERSIONS[0]);
        assert_eq!(protocol_version(None), PROTOCOL_VERSIONS[0]);
    }

    #[test]
    fn every_tool_has_a_name_a_description_and_an_object_schema() {
        let list = tools();
        let tools = list.as_array().expect("a list");
        assert_eq!(tools.len(), 9);
        for t in tools {
            assert!(t["name"].as_str().is_some_and(|n| !n.is_empty()));
            assert!(t["description"].as_str().is_some_and(|d| d.len() > 20));
            assert_eq!(t["inputSchema"]["type"], "object");
        }
        // Sending is only reported, after the user's approval.
        assert!(list.to_string().contains("report_submitted"));
    }

    #[test]
    fn what_muse_filled_becomes_the_application_to_approve() {
        let filled: Vec<FilledIn> = serde_json::from_value(json!([
            { "label": "First name", "value": "Jane", "type": "text", "required": true },
            { "label": "Phone", "value": "", "type": "tel", "page": 1, "required": true },
            { "label": "Phone", "value": "555", "type": "tel", "page": 1 },
            { "label": "  ", "value": "dropped" },
            { "label": "Years", "value": 4 },
        ]))
        .unwrap();
        let s = summary_from_fields(&filled, "https://jobs.example/apply", Some("Main"));
        let fields = s["fields"].as_array().unwrap();
        assert_eq!(fields.len(), 4);
        assert_eq!(fields[2]["n"], 1, "the second Phone on that page");
        assert_eq!(fields[1]["group"], "needs");
        assert_eq!(fields[3]["value"], "4");
        assert_eq!(s["missing"], json!(["Phone"]));
        assert_eq!(s["pages"], 2);
        assert_eq!(s["resume"]["name"], "Main");
    }
}
