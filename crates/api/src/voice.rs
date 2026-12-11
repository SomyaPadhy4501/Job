//! Talking to the board: Siri (an Apple Shortcut, `POST /api/voice` with a
//! voice token) and the board's own "Talk to the board" box (`POST
//! /api/me/voice`, the signed-in cookie). Both run [`converse`].
//!
//! A conversation, as the Shortcut runs it:
//!
//! 1. It sends nothing (`text: ""`) and speaks the greeting: how many new
//!    jobs there are today and what's in the queue.
//! 2. It listens, sends what the user said, speaks `speech`, and listens
//!    again while `expectsReply` is true.
//!
//! What people say is read by a Groq model when one is set up
//! (`voice_ai.rs`), which also answers questions about a job from its
//! posting, and otherwise by the keyword rules in `speech.rs`, which also
//! answer the short replies they can't get wrong. Lists are read out five at a
//! time; `voice_sessions` (migration 017) keeps the last list for 30
//! minutes, so "queue number 2", "queue them" and "more" work. "Queue" with
//! a time window or filters ("queue the jobs from the past hour") queues
//! every match; a batch over [`CONFIRM_ABOVE`] jobs waits for a "yes".
//! Queued jobs go to the apply agent on the user's computer (agent/run.js),
//! which fills each one for the user's approval on the Queue page and sends
//! only what they approved; the server tells the user's Telegram how each
//! one went.
//!
//! The agent's questions ("needs you") can be answered by voice too: the
//! answer goes to the answer bank, and an item whose questions are all
//! answered goes back to the agent, the same as in Telegram.
//!
//! A voice token (scope `voice`) reaches `/api/voice` only: it can read the
//! board and the user's queue, add to the queue, answer the agent's
//! questions and pause alerts. It can't read the profile, resumes or answers.

use axum::Json;
use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime, Time, UtcOffset};
use uuid::Uuid;

use accounts::answers::{AnswerEntry, Scope};
use accounts::token::{looks_like_api_token, new_api_token, sha256};
use db::alerts::{JobQuery, JobRow};
use db::chat::Pending;
use db::voice::VoiceSession;

use crate::AppState;
use crate::account::TOKEN_DAYS;
use crate::alerts::{self, Filters, VISIBLE_DAYS, iso, safe_url};
use crate::auth::{Signed, rate_limit};
use crate::chat::{self, Channel};
use crate::error::{ApiError, ApiResult};
use crate::http::JsonBody;
use crate::queue::{self, Actor};
use crate::speech::{self, Ask, Intent, Target, Window};
use crate::voice_ai;

pub const VOICE_SCOPE: &str = "voice";
/// How long "number 2" keeps pointing at the last list.
pub const SESSION_MINUTES: i64 = 30;
/// How long a question read out waits for its spoken answer.
pub const ANSWER_MINUTES: i64 = 10;
/// Jobs read out in one answer.
pub const SPOKEN: usize = 5;
/// Jobs one list keeps (and one "queue" queues at most).
pub const LIST_MAX: usize = 50;
/// A batch bigger than this is queued only after a "yes".
pub const CONFIRM_ABOVE: usize = 10;
/// Sentences one user may send a day.
pub const COMMANDS_PER_DAY: i64 = 400;
pub const MAX_TEXT_CHARS: usize = 600;
/// An agent that called within this long is running.
const AGENT_FRESH_MINUTES: i64 = 15;
const CHANNEL: Channel = Channel::Voice;

const NO_LIST: &str =
    "Ask me for jobs first. For example, say: show me the jobs from the past hour.";
const HELP: &str = "You can say things like: show me the jobs from the past hour. \
Show new grad machine learning jobs in Seattle. Tell me about number 2. \
Queue number 2, or queue them all. Queue every job from the last 3 hours. \
Ask about a job, like: does number 2 sponsor visas? What's in my queue? \
Answer the agent's questions. Pause my alerts. Say stop when you're done.";
const UNCLEAR: &str = "Sorry, I can only help with your job search. You can say: show me the \
jobs from the past hour, tell me about number 2, or queue them. Say stop when you're done.";
/// An empty sentence this soon after an answer: the Shortcut sends no words.
const NO_WORDS_SECONDS: i64 = 120;
const WHICH_JOB: &str = "Which one? Say its number, like: does number 2 sponsor visas?";

// ---------------------------------------------------------------------------
// The request and the answer

#[derive(Debug, Default)]
pub struct VoiceIn {
    /// What the user said. Empty starts the conversation.
    pub text: String,
    /// The speaker's clock with its offset, ISO 8601 (the Shortcut's
    /// "Current Date"), so "today" means their today.
    pub now: Option<String>,
    /// The same, as minutes east of UTC (the web page).
    pub utc_offset_minutes: Option<i32>,
    /// The names of the fields the request sent, to tell a Shortcut that
    /// sends no words what it sends instead.
    pub fields: Vec<String>,
    /// How long the AI may take (Alexa can't wait as long as Siri).
    pub pace: voice_ai::Pace,
    /// The empty sentence opens a conversation on purpose (Alexa's "open
    /// Job Board"), so it's never read as a Shortcut that sends no words.
    pub opening: bool,
}

/// Field names a Shortcut's words may come under, squashed (lower case,
/// letters and digits only): its fields are set up by hand or by an AI,
/// so "Text", "Said" or "Provided Input" mean `text` too.
const TEXT_KEYS: &[&str] = &[
    "text",
    "said",
    "input",
    "providedinput",
    "dictatedtext",
    "query",
    "message",
    "prompt",
    "words",
    "request",
    "question",
    "command",
    "utterance",
    "transcript",
    "q",
];
/// Fields that are never the words.
const NOT_TEXT_KEYS: &[&str] = &[
    "now",
    "date",
    "currentdate",
    "time",
    "utcoffsetminutes",
    "timezone",
    "token",
    "authorization",
];

fn squash(key: &str) -> String {
    key.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// A field's value as words: text, a number, or a list of texts.
fn words_in(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Array(items) => Some(
            items
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" "),
        ),
        _ => None,
    }
}

/// `application/x-www-form-urlencoded` text as a JSON object.
fn form_fields(body: &str) -> Value {
    fn decode(s: &str) -> String {
        let bytes = s.as_bytes();
        let mut out = Vec::with_capacity(bytes.len());
        let mut i = 0;
        let hex = |b: u8| (b as char).to_digit(16);
        while i < bytes.len() {
            match bytes[i] {
                b'+' => out.push(b' '),
                b'%' if i + 2 < bytes.len() => match (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                    (Some(hi), Some(lo)) => {
                        out.push((hi * 16 + lo) as u8);
                        i += 2;
                    }
                    _ => out.push(b'%'),
                },
                b => out.push(b),
            }
            i += 1;
        }
        String::from_utf8_lossy(&out).into_owned()
    }
    let mut map = serde_json::Map::new();
    for pair in body.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        map.insert(decode(k), Value::String(decode(v)));
    }
    Value::Object(map)
}

impl VoiceIn {
    /// Reads a JSON body leniently: the words under `text` or any name in
    /// [`TEXT_KEYS`], else the one text field that isn't a date or a
    /// token; a body that's only a JSON string is the words.
    pub fn from_json(v: &Value) -> VoiceIn {
        if let Value::String(s) = v {
            return VoiceIn {
                text: s.clone(),
                ..VoiceIn::default()
            };
        }
        let Some(obj) = v.as_object() else {
            return VoiceIn::default();
        };
        let get = |names: &[&str]| {
            obj.iter()
                .find(|(k, _)| names.contains(&squash(k).as_str()))
                .map(|(_, v)| v)
        };
        let text = TEXT_KEYS
            .iter()
            .find_map(|k| get(&[*k]).and_then(words_in))
            .or_else(|| {
                let mut texts = obj
                    .iter()
                    .filter(|(k, v)| v.is_string() && !NOT_TEXT_KEYS.contains(&squash(k).as_str()));
                match (texts.next(), texts.next()) {
                    (Some((_, v)), None) => words_in(v),
                    _ => None,
                }
            })
            .unwrap_or_default();
        VoiceIn {
            text,
            now: get(&["now", "date", "currentdate", "time"])
                .and_then(Value::as_str)
                .map(str::to_owned),
            utc_offset_minutes: get(&["utcoffsetminutes"])
                .and_then(Value::as_i64)
                .and_then(|m| i32::try_from(m).ok()),
            fields: obj
                .keys()
                .map(|k| {
                    let k: String = k
                        .chars()
                        .filter(|c| c.is_alphanumeric() || *c == ' ' || *c == '_')
                        .collect();
                    chat::short(k.trim(), 30)
                })
                .filter(|k| !k.is_empty())
                .take(6)
                .collect(),
            pace: voice_ai::Pace::Normal,
            opening: false,
        }
    }

    /// Reads a Siri request's body: JSON, a form, or plain text.
    pub fn read(content_type: &str, body: &[u8]) -> VoiceIn {
        // A JSON object or string; a bare "2" or "true" is spoken words.
        if let Ok(v) = serde_json::from_slice::<Value>(body)
            && (v.is_object() || v.is_string())
        {
            return VoiceIn::from_json(&v);
        }
        let raw = String::from_utf8_lossy(body);
        let raw = raw.trim();
        if content_type
            .to_ascii_lowercase()
            .starts_with("application/x-www-form-urlencoded")
        {
            return VoiceIn::from_json(&form_fields(raw));
        }
        VoiceIn {
            text: raw.to_owned(),
            ..VoiceIn::default()
        }
    }
}

/// One answer: `speech` to say, `text` to show, the jobs it read out.
#[derive(Debug, Clone, Default)]
pub struct Said {
    pub speech: String,
    pub text: String,
    pub jobs: Vec<Value>,
    /// The conversation goes on: listen for the next sentence.
    pub expects_reply: bool,
    /// A job's page to open, for "tell me about number 2".
    pub open_url: Option<String>,
}

impl Said {
    pub fn json(&self) -> Value {
        json!({
            "speech": self.speech,
            "text": if self.text.is_empty() { &self.speech } else { &self.text },
            "jobs": self.jobs,
            "expectsReply": self.expects_reply,
            // The same, as text for a Shortcut's "If": "listen" or "done".
            "next": if self.expects_reply { "listen" } else { "done" },
            "openUrl": self.open_url,
        })
    }
}

pub(crate) fn say(speech: impl Into<String>) -> Said {
    Said {
        speech: speech.into(),
        expects_reply: true,
        ..Said::default()
    }
}

pub(crate) fn ended(speech: impl Into<String>) -> Said {
    Said {
        speech: speech.into(),
        ..Said::default()
    }
}

// ---------------------------------------------------------------------------
// Who is talking

/// A request with a voice token: `Authorization: Bearer <token>`.
pub struct VoiceUser {
    pub user: db::User,
}

impl FromRequestParts<AppState> for VoiceUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let raw = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .unwrap_or("");
        // A Shortcut's header is typed by hand: "Bearer" may be missing.
        let token = raw.strip_prefix("Bearer ").unwrap_or(raw).trim();
        if !looks_like_api_token(token) {
            return Err(ApiError::Unauthorized);
        }
        let pool = state.pool()?;
        let (token_id, last_used, user) =
            db::token_user(pool, &sha256(token.as_bytes()), VOICE_SCOPE)
                .await?
                .ok_or(ApiError::Unauthorized)?;
        if last_used.is_none_or(|t| OffsetDateTime::now_utc() - t > Duration::hours(1)) {
            db::touch_token(pool, token_id).await.ok();
        }
        Ok(VoiceUser { user })
    }
}

/// `POST /api/voice`: Siri.
pub async fn siri(
    State(state): State<AppState>,
    who: Result<VoiceUser, ApiError>,
    headers: axum::http::HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let body = VoiceIn::read(content_type, &body);
    let who = match who {
        Ok(who) => who,
        Err(ApiError::Unauthorized) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(
                    ended(
                        "This shortcut's voice token doesn't work any more. Make a new one on the \
                         job board's Siri page and paste it into the shortcut.",
                    )
                    .json(),
                ),
            )
                .into_response();
        }
        Err(e) => return e.into_response(),
    };
    respond(&state, who.user.id, &body).await
}

/// `POST /api/me/voice`: the board's "Talk to the board" box.
pub async fn web(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<Value>,
) -> Response {
    respond(&state, signed.user.id, &VoiceIn::from_json(&body)).await
}

async fn respond(state: &AppState, user_id: Uuid, body: &VoiceIn) -> Response {
    match converse(state, user_id, body).await {
        Ok(said) => Json(said.json()).into_response(),
        Err(ApiError::TooMany(why)) => {
            (StatusCode::TOO_MANY_REQUESTS, Json(ended(why).json())).into_response()
        }
        Err(ApiError::BadRequest(why) | ApiError::Forbidden(why)) => {
            Json(say(why).json()).into_response()
        }
        Err(e) => {
            eprintln!("voice: {e:?}");
            let status = match e {
                ApiError::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            (
                status,
                Json(ended("Sorry, the job board had a problem. Try again in a minute.").json()),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize, Default)]
pub struct TokenBody {
    #[serde(default)]
    label: String,
}

/// `POST /api/me/voice-tokens`: a token for the Siri shortcut, shown once.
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
        "Siri".to_owned()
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
        VOICE_SCOPE,
        Some(expires),
    )
    .await?;
    db::audit(pool, Some(user_id), "voice_token_create").await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "token": new.token,
            "info": info,
            "endpoint": format!("{}/api/voice", state.config.notify.site_url),
        })),
    ))
}

// ---------------------------------------------------------------------------
// The speaker's clock

struct Clock {
    now: OffsetDateTime,
    offset: Option<UtcOffset>,
}

/// The offset of an ISO 8601 time: `…T23:15:00-05:00`, `…-0500`, `…Z`.
pub fn offset_of(stamp: &str) -> Option<UtcOffset> {
    let s = stamp.trim();
    let tail = &s[s.find('T')?..];
    if tail.ends_with('Z') || tail.ends_with('z') {
        return Some(UtcOffset::UTC);
    }
    let at = tail.rfind(['+', '-'])?;
    let sign = if tail[at..].starts_with('-') { -1 } else { 1 };
    let digits: String = tail[at + 1..]
        .chars()
        .filter(char::is_ascii_digit)
        .collect();
    if digits.len() != 4 && digits.len() != 2 {
        return None;
    }
    let h: i32 = digits[..2].parse().ok()?;
    let m: i32 = if digits.len() == 4 {
        digits[2..].parse().ok()?
    } else {
        0
    };
    if h > 14 || m > 59 {
        return None;
    }
    UtcOffset::from_whole_seconds(sign * (h * 3600 + m * 60)).ok()
}

impl Clock {
    fn of(body: &VoiceIn) -> Clock {
        let offset = body.now.as_deref().and_then(offset_of).or_else(|| {
            body.utc_offset_minutes
                .filter(|m| m.abs() <= 14 * 60)
                .and_then(|m| UtcOffset::from_whole_seconds(m * 60).ok())
        });
        Clock {
            now: OffsetDateTime::now_utc(),
            offset,
        }
    }

    /// Where a window starts. Without the speaker's offset, "today" is the
    /// last 24 hours.
    fn since(&self, w: Window) -> OffsetDateTime {
        match w {
            Window::Minutes(m) => self.now - Duration::minutes(m),
            Window::Today | Window::Yesterday => {
                let back = i64::from(w == Window::Yesterday);
                match self.offset {
                    Some(off) => {
                        self.now.to_offset(off).replace_time(Time::MIDNIGHT) - Duration::days(back)
                    }
                    None => self.now - Duration::hours(24 * (back + 1)),
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Saying jobs

/// A location fit to be read out: the first place, without its state code.
fn spoken_place(job: &JobRow) -> Option<String> {
    let first = job.location.as_deref()?.split([';', '|']).next()?.trim();
    let first = match first.rsplit_once(", ") {
        Some((city, code)) if code.len() == 2 && code.chars().all(|c| c.is_ascii_uppercase()) => {
            city
        }
        _ => first,
    };
    (!first.is_empty()).then(|| first.to_owned())
}

/// "Software Engineer, New Grad at Stripe, in San Francisco"
pub fn spoken_job(job: &JobRow) -> String {
    let place = spoken_place(job)
        .map(|p| format!(", in {p}"))
        .unwrap_or_default();
    format!(
        "{} at {}{place}",
        chat::short(job.job_title.trim(), 90),
        job.company_name.trim()
    )
}

fn job_json(n: usize, job: &JobRow, site: &str) -> Value {
    json!({
        "n": n,
        "id": job.id,
        "company": job.company_name,
        "title": job.job_title,
        "place": job.location,
        "url": safe_url(&job.apply_url, site),
        "firstSeenAt": job.first_seen_at,
    })
}

/// "2 hours", "5 minutes", "3 days"
pub fn span(d: Duration) -> String {
    let m = d.whole_minutes().max(1);
    let (n, unit) = if m < 60 {
        (m, "minute")
    } else if m < 48 * 60 {
        (m / 60, "hour")
    } else {
        (m / (24 * 60), "day")
    };
    format!("{n} {unit}{}", if n == 1 { "" } else { "s" })
}

/// "Stripe, Ramp and Notion"
pub fn and_list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// "rust jobs from the last hour" for one job: "rust job from the last hour".
fn label_for(label: &str, n: usize) -> String {
    if n == 1 {
        label.replacen("jobs", "job", 1)
    } else {
        label.to_owned()
    }
}

// ---------------------------------------------------------------------------
// The conversation

/// Answers one sentence.
pub async fn converse(state: &AppState, user_id: Uuid, body: &VoiceIn) -> ApiResult<Said> {
    let pool = state.pool()?;
    rate_limit(
        state,
        &format!("user:{user_id}"),
        "voice_cmd",
        COMMANDS_PER_DAY,
        "That's a lot for one day. Try again tomorrow, or use the board.",
    )
    .await?;
    let text = accounts::truncate_chars(body.text.trim(), MAX_TEXT_CHARS);
    // An empty sentence starts a conversation. Right after an answer, it
    // means the Shortcut isn't passing on what was said: say so and stop,
    // rather than greeting again and again.
    if text.is_empty()
        && !body.opening
        && db::voice::answered_within(pool, user_id, SESSION_MINUTES, NO_WORDS_SECONDS).await?
    {
        db::voice::end_session(pool, user_id).await?;
        return Ok(no_words(&body.fields));
    }
    let clock = Clock::of(body);
    let intent = speech::parse(text);
    let mut s = db::voice::session(pool, user_id).await?.unwrap_or_default();

    // Right after a question was read out, what's said is its answer.
    if !text.is_empty()
        && !matches!(intent, Intent::Bye | Intent::Skip)
        && let Some(Pending::Answer { item_id, question }) =
            db::chat::take_pending(pool, user_id, CHANNEL.as_str()).await?
    {
        let said = answer(state, user_id, &mut s, item_id, question, text).await?;
        keep(state, user_id, &s).await?;
        return Ok(said);
    }

    // The AI reads what the keyword rules could get wrong.
    let intent = if voice_ai::worth_asking(text, &intent) {
        understand(state, &s, text, body.pace)
            .await?
            .unwrap_or(intent)
    } else {
        intent
    };

    let said = match intent {
        Intent::Hello => hello(state, user_id, &clock).await?,
        Intent::Show(ask) => show(state, user_id, &mut s, &ask, &clock).await?,
        Intent::More => more(state, &mut s).await?,
        Intent::Details(target) => details(state, &mut s, &target, &clock).await?,
        Intent::Queue(Target::Listed | Target::That) if s.offer.is_some() => {
            take_offer(state, user_id, &mut s).await?
        }
        Intent::Queue(target) => queue_jobs(state, user_id, &mut s, target, &clock).await?,
        Intent::Yes if s.offer.is_some() => take_offer(state, user_id, &mut s).await?,
        Intent::Yes => {
            say("Okay. What would you like? Say: show me the jobs, or what's in my queue.")
        }
        Intent::No if s.offer.is_some() => {
            s.offer = None;
            say("Okay, I won't queue them. Anything else?")
        }
        Intent::Status => status(state, user_id).await?,
        Intent::Questions => match ask_next_question(state, user_id, &s).await? {
            Some(q) => q,
            None => no_questions(state, user_id).await?,
        },
        Intent::Skip => skip(state, user_id, &mut s).await?,
        Intent::PauseAlerts => {
            let n = db::alerts::set_all_paused(pool, user_id, true).await? as usize;
            say(format!(
                "I paused {}. Say resume my alerts to turn them back on. Anything else?",
                plural(n, "alert", "alerts")
            ))
        }
        Intent::ResumeAlerts => {
            let n = db::alerts::set_all_paused(pool, user_id, false).await? as usize;
            say(format!(
                "I turned {} back on. Anything else?",
                plural(n, "alert", "alerts")
            ))
        }
        Intent::Help => say(HELP),
        Intent::Ask { target, question } => {
            ask_about(state, &mut s, &target, &question, &clock, body.pace).await?
        }
        Intent::Unclear => say(UNCLEAR),
        Intent::No | Intent::Bye => {
            db::voice::end_session(pool, user_id).await?;
            db::chat::take_pending(pool, user_id, CHANNEL.as_str()).await?;
            return Ok(ended("Okay. Good luck with the applications!"));
        }
    };
    keep(state, user_id, &s).await?;
    Ok(said)
}

/// The AI's reading of a sentence, given the list just read out; `None`
/// when it's off or gave no usable command.
async fn understand(
    state: &AppState,
    s: &VoiceSession,
    text: &str,
    pace: voice_ai::Pace,
) -> ApiResult<Option<Intent>> {
    if state.groq.is_none() {
        return Ok(None);
    }
    let shown = (s.shown.max(0) as usize).min(s.jobs.len());
    let rows = if shown == 0 {
        Vec::new()
    } else {
        db::voice::jobs_by_ids(state.pool()?, &s.jobs[..shown]).await?
    };
    let listed = s.jobs[..shown]
        .iter()
        .enumerate()
        .filter_map(|(i, id)| rows.iter().find(|r| r.id == *id).map(|r| (i + 1, r)))
        .collect();
    let number = |id: i32| s.jobs.iter().position(|j| *j == id).map(|i| i + 1);
    let context = voice_ai::Context {
        label: &s.label,
        listed,
        total: s.jobs.len(),
        focus: s.focus.and_then(number),
        offer: s.offer.as_ref().map(Vec::len),
    };
    Ok(voice_ai::understand(state, &context, text, pace).await)
}

/// What to fix when a Shortcut sends no words, naming what it sends.
fn no_words(fields: &[String]) -> Said {
    let sent = if fields.is_empty() {
        " It sent no fields at all.".to_owned()
    } else {
        format!(" It sent these fields: {}.", and_list(fields))
    };
    ended(format!(
        "I didn't get any words from the shortcut, so I can't tell what you said. Open Job Board          in the Shortcuts app: Get Contents of URL needs a JSON field named text, set to the Said          variable, and Set Variable Said, set to Provided Input, must come right after Ask for          Input. The quickest fix is the Update my shortcut prompt on the board's Siri page.{sent}"
    ))
}

async fn keep(state: &AppState, user_id: Uuid, s: &VoiceSession) -> ApiResult<()> {
    let until = OffsetDateTime::now_utc() + Duration::minutes(SESSION_MINUTES);
    db::voice::save_session(state.pool()?, user_id, s, until).await?;
    Ok(())
}

/// The jobs an [`Ask`] describes, newest first. An open ask (nothing but a
/// time window) follows the user's alerts, or the board's defaults without
/// any, like "/jobs" in Telegram.
async fn find(
    state: &AppState,
    user_id: Uuid,
    ask: &Ask,
    clock: &Clock,
    limit: usize,
) -> ApiResult<Vec<JobRow>> {
    let pool = state.pool()?;
    let after = ask.window.map(|w| iso(clock.since(w)));
    let visible = iso(clock.now - Duration::days(VISIBLE_DAYS));
    let mut filters: Vec<db::alerts::JobFilter> = Vec::new();
    if ask.is_open() {
        for row in db::alerts::list_alerts(pool, user_id).await? {
            filters.push(alerts::spec_of(state, &row)?.filters.to_query());
        }
        if filters.is_empty() {
            filters.push(Filters::board_default().to_query());
        }
    } else {
        let mut f = Filters {
            role: ask.role.unwrap_or_default().to_owned(),
            level: ask.level.unwrap_or_default().to_owned(),
            sponsorship: if ask.any_sponsorship {
                String::new()
            } else {
                "YES".into()
            },
            restriction: "hide".into(),
            locations: ask.places.clone(),
            ..Filters::default()
        }
        .to_query();
        f.words = ask.words.clone();
        filters.push(f);
    }
    let mut jobs: Vec<JobRow> = Vec::new();
    for filter in filters.iter().take(5) {
        let rows = db::alerts::matching_jobs(
            pool,
            &JobQuery {
                filter,
                first_seen_after: after.as_deref(),
                visible_since: &visible,
                not_sent_by: None,
                limit: limit as i64,
                offset: 0,
            },
        )
        .await?;
        for job in rows {
            if !jobs.iter().any(|j| j.id == job.id) {
                jobs.push(job);
            }
        }
    }
    jobs.sort_by(|a, b| b.first_seen_at.cmp(&a.first_seen_at).then(b.id.cmp(&a.id)));
    jobs.truncate(limit);
    Ok(jobs)
}

fn none_hint(ask: &Ask) -> &'static str {
    if ask
        .window
        .is_some_and(|w| matches!(w, Window::Minutes(m) if m < 6 * 60))
    {
        "Try a longer time, like the last day."
    } else if !ask.words.is_empty() || !ask.places.is_empty() {
        "Try fewer or other words."
    } else {
        "Try again later: new jobs come in through the day."
    }
}

async fn hello(state: &AppState, user_id: Uuid, clock: &Clock) -> ApiResult<Said> {
    let today = Ask {
        window: Some(Window::Today),
        ..Ask::default()
    };
    let new = find(state, user_id, &today, clock, LIST_MAX + 1)
        .await?
        .len();
    let counts = db::voice::queue_counts(state.pool()?, user_id).await?;
    let count = |status: &str| {
        counts
            .iter()
            .find(|(s, _)| s == status)
            .map_or(0, |(_, n)| *n as usize)
    };
    let jobs = match new {
        0 => "No new jobs have come in for you today yet".to_owned(),
        n if n > LIST_MAX => format!("More than {LIST_MAX} new jobs came in for you today"),
        1 => "One new job came in for you today".to_owned(),
        n => format!("{n} new jobs came in for you today"),
    };
    let mut queue = Vec::new();
    let waiting = count("queued");
    if waiting > 0 {
        queue.push(format!("{waiting} waiting for the apply agent"));
    }
    let needs = count("needs_you");
    if needs > 0 {
        queue.push(format!("{needs} that need you"));
    }
    let queue = if queue.is_empty() {
        String::new()
    } else {
        format!(", and your queue has {}", and_list(&queue))
    };
    Ok(say(format!(
        "Hi! {jobs}{queue}. What would you like? You can say: show me the jobs from the past hour, \
         or queue them."
    )))
}

async fn show(
    state: &AppState,
    user_id: Uuid,
    s: &mut VoiceSession,
    ask: &Ask,
    clock: &Clock,
) -> ApiResult<Said> {
    let mut jobs = find(state, user_id, ask, clock, LIST_MAX + 1).await?;
    let capped = jobs.len() > LIST_MAX;
    jobs.truncate(LIST_MAX);
    let label = ask.describe();
    *s = VoiceSession {
        jobs: jobs.iter().map(|j| j.id).collect(),
        shown: 0,
        label: label.clone(),
        focus: None,
        offer: None,
        skipped: std::mem::take(&mut s.skipped),
    };
    if jobs.is_empty() {
        return Ok(say(format!(
            "I didn't find any {label}. {}",
            none_hint(ask)
        )));
    }
    let head = if capped && ask.window.is_none() {
        format!("Here are the newest {label}.")
    } else if capped {
        format!("There are more than {LIST_MAX} {label}. Here are the newest.")
    } else {
        format!(
            "I found {}.",
            label_for(&format!("{} {label}", jobs.len()), jobs.len())
        )
    };
    Ok(read_page(state, s, &jobs, head))
}

/// The next jobs of the list, numbered by their place in it.
fn read_page(state: &AppState, s: &mut VoiceSession, rows: &[JobRow], head: String) -> Said {
    let site = &state.config.notify.site_url;
    let start = (s.shown.max(0) as usize).min(s.jobs.len());
    let mut speech = head;
    let mut text = speech.clone();
    let mut listed = Vec::new();
    let mut read = 0;
    for (i, id) in s.jobs.iter().enumerate().skip(start) {
        if read == SPOKEN {
            break;
        }
        read += 1;
        let Some(job) = rows.iter().find(|j| j.id == *id) else {
            continue;
        };
        let n = i + 1;
        speech.push_str(&format!(" Number {n}: {}.", spoken_job(job)));
        text.push_str(&format!("\n{n}. {} — {}", job.company_name, job.job_title));
        if let Some(place) = job.location.as_deref().filter(|l| !l.trim().is_empty()) {
            text.push_str(&format!(" · {}", place.trim()));
        }
        listed.push(job_json(n, job, site));
    }
    s.shown = (start + read) as i32;
    let total = s.jobs.len();
    let left = total.saturating_sub(s.shown as usize);
    let hint = if total == 1 {
        " Say queue it to add it to your queue, or tell me about it.".to_owned()
    } else if left > 0 {
        format!(
            " Say more for the next {}, queue number 2 for one, or queue them for all {total}.",
            left.min(SPOKEN)
        )
    } else {
        format!(" Say queue them to queue all {total}, or a number for one.")
    };
    speech.push_str(&hint);
    text.push_str(&format!("\n\n{}", hint.trim()));
    Said {
        speech,
        text,
        jobs: listed,
        expects_reply: true,
        open_url: None,
    }
}

async fn more(state: &AppState, s: &mut VoiceSession) -> ApiResult<Said> {
    if s.jobs.is_empty() {
        return Ok(say(NO_LIST));
    }
    if s.shown as usize >= s.jobs.len() {
        let at_cap = s.jobs.len() >= LIST_MAX;
        return Ok(say(if at_cap {
            format!(
                "That's the newest {LIST_MAX}. The rest are on the board. Say queue them to queue \
                 all {LIST_MAX}, or ask for something narrower."
            )
        } else {
            "That's all of them. Say queue them to queue them all, or ask for other jobs.".into()
        }));
    }
    let rows = db::voice::jobs_by_ids(state.pool()?, &s.jobs).await?;
    let head = format!("More {}:", s.label);
    Ok(read_page(state, s, &rows, head))
}

/// The job ids these numbers point at in the last list.
fn picked(s: &VoiceSession, numbers: &[i64]) -> Vec<i32> {
    let mut out = Vec::new();
    for &n in numbers {
        let i = if n == -1 {
            s.jobs.len() as i64 - 1
        } else {
            n - 1
        };
        if let Some(id) = usize::try_from(i).ok().and_then(|i| s.jobs.get(i))
            && !out.contains(id)
        {
            out.push(*id);
        }
    }
    out
}

/// The one job "it" or "number 2" is.
fn one_job(s: &VoiceSession, target: &Target) -> Option<i32> {
    match target {
        Target::Numbers(n) => picked(s, n).first().copied(),
        _ => s
            .focus
            .or_else(|| s.jobs.first().copied().filter(|_| s.jobs.len() == 1)),
    }
}

fn out_of_range(s: &VoiceSession) -> Said {
    say(format!(
        "I don't have that one. Say a number from 1 to {}.",
        s.jobs.len()
    ))
}

async fn details(
    state: &AppState,
    s: &mut VoiceSession,
    target: &Target,
    clock: &Clock,
) -> ApiResult<Said> {
    if s.jobs.is_empty() && s.focus.is_none() {
        return Ok(say(NO_LIST));
    }
    let Some(id) = one_job(s, target) else {
        return Ok(if matches!(target, Target::Numbers(_)) {
            out_of_range(s)
        } else {
            say("Which one? Say its number, like: tell me about number 2.")
        });
    };
    let Some(job) = db::voice::jobs_by_ids(state.pool()?, &[id]).await?.pop() else {
        return Ok(say("That job isn't on the board any more. Anything else?"));
    };
    s.focus = Some(id);
    let n = s
        .jobs
        .iter()
        .position(|j| *j == id)
        .map(|i| format!("Number {}: ", i + 1))
        .unwrap_or_default();
    let ago = OffsetDateTime::parse(&job.first_seen_at, &Rfc3339)
        .ok()
        .map(|t| format!(" It came in {} ago.", span(clock.now - t)))
        .unwrap_or_default();
    let sponsor = match job.sponsorship.as_str() {
        "YES" => " The company sponsors visas.",
        "NO" => " The company doesn't sponsor visas.",
        _ => "",
    };
    let site = &state.config.notify.site_url;
    let url = safe_url(&job.apply_url, site).to_owned();
    Ok(Said {
        speech: format!(
            "{n}{}.{ago}{sponsor} Say queue it to add it to your queue.",
            spoken_job(&job)
        ),
        text: format!(
            "{n}{} — {}\n{}\n{url}",
            job.company_name,
            job.job_title,
            job.location.as_deref().unwrap_or("")
        ),
        jobs: vec![job_json(
            s.jobs.iter().position(|j| *j == id).map_or(1, |i| i + 1),
            &job,
            site,
        )],
        expects_reply: true,
        open_url: Some(url),
    })
}

/// A question about jobs in the list ("does number 2 sponsor visas?",
/// "which of these are remote?"), answered by the AI from their postings.
async fn ask_about(
    state: &AppState,
    s: &mut VoiceSession,
    target: &Target,
    question: &str,
    clock: &Clock,
    pace: voice_ai::Pace,
) -> ApiResult<Said> {
    let ids: Vec<i32> = match target {
        Target::Numbers(numbers) => {
            if s.jobs.is_empty() {
                return Ok(say(NO_LIST));
            }
            let ids = picked(s, numbers);
            if ids.is_empty() {
                return Ok(out_of_range(s));
            }
            ids
        }
        Target::Listed => {
            if s.jobs.is_empty() {
                return Ok(say(NO_LIST));
            }
            // The jobs just read out.
            let shown = (s.shown.max(1) as usize).min(s.jobs.len());
            s.jobs[shown.saturating_sub(SPOKEN)..shown].to_vec()
        }
        Target::That | Target::Matching(_) => match one_job(s, &Target::That) {
            Some(id) => vec![id],
            None if s.jobs.is_empty() => return Ok(say(NO_LIST)),
            None => return Ok(say(WHICH_JOB)),
        },
    };
    let ids: Vec<i32> = ids.into_iter().take(voice_ai::ASK_MAX_JOBS).collect();
    let pool = state.pool()?;
    let rows = db::voice::jobs_by_ids(pool, &ids).await?;
    if rows.is_empty() {
        return Ok(say("That job isn't on the board any more. Anything else?"));
    }
    let postings = db::voice::job_postings(pool, &ids).await?;
    let number = |id: i32| s.jobs.iter().position(|j| *j == id).map_or(1, |i| i + 1);
    let facts: Vec<voice_ai::JobFacts> = rows
        .iter()
        .map(|job| voice_ai::JobFacts {
            n: number(job.id),
            title: job.job_title.clone(),
            company: job.company_name.clone(),
            place: job.location.clone().unwrap_or_default(),
            sponsorship: match job.sponsorship.as_str() {
                "YES" => "sponsors visas",
                "NO" => "doesn't sponsor visas",
                _ => "unknown",
            }
            .to_owned(),
            came_in: OffsetDateTime::parse(&job.first_seen_at, &Rfc3339)
                .map(|t| format!("{} ago", span(clock.now - t)))
                .unwrap_or_else(|_| "unknown".to_owned()),
            posting: postings
                .iter()
                .find(|(id, _)| *id == job.id)
                .map(|(_, text)| crate::matching::plain_text(text))
                .unwrap_or_default(),
        })
        .collect();
    let Some(answer) = voice_ai::answer(state, question, &facts, pace).await else {
        return Ok(say(
            "Sorry, I can't answer questions about jobs right now. Say tell me about number 2 \
             for the basics, or queue it.",
        ));
    };
    let site = &state.config.notify.site_url;
    let jobs: Vec<Value> = rows
        .iter()
        .map(|job| job_json(number(job.id), job, site))
        .collect();
    let one = rows.len() == 1;
    if one {
        s.focus = Some(rows[0].id);
    }
    let hint = if one {
        "Say queue it to add it, or ask me something else."
    } else {
        "Anything else?"
    };
    Ok(Said {
        speech: format!("{answer} {hint}"),
        text: String::new(),
        jobs,
        expects_reply: true,
        open_url: None,
    })
}

/// The job ids already in the user's queue.
async fn in_queue(state: &AppState, user_id: Uuid) -> ApiResult<Vec<i32>> {
    Ok(
        db::queue::list_queue(state.pool()?, user_id, None, queue::MAX_ITEMS)
            .await?
            .iter()
            .filter_map(|r| r.job_id)
            .collect(),
    )
}

async fn queue_jobs(
    state: &AppState,
    user_id: Uuid,
    s: &mut VoiceSession,
    target: Target,
    clock: &Clock,
) -> ApiResult<Said> {
    let (ids, label): (Vec<i32>, String) = match target {
        Target::Numbers(numbers) => {
            if s.jobs.is_empty() {
                return Ok(say(NO_LIST));
            }
            let ids = picked(s, &numbers);
            if ids.is_empty() {
                return Ok(out_of_range(s));
            }
            (ids, String::new())
        }
        Target::Listed => {
            if s.jobs.is_empty() {
                return Ok(say(NO_LIST));
            }
            (s.jobs.clone(), s.label.clone())
        }
        Target::That => match one_job(s, &Target::That) {
            Some(id) => (vec![id], String::new()),
            None if s.jobs.is_empty() => return Ok(say(NO_LIST)),
            None => return Ok(say("Which one? Say its number, like: queue number 2.")),
        },
        Target::Matching(ask) => {
            let jobs = find(state, user_id, &ask, clock, LIST_MAX).await?;
            let label = ask.describe();
            *s = VoiceSession {
                jobs: jobs.iter().map(|j| j.id).collect(),
                shown: 0,
                label: label.clone(),
                focus: None,
                offer: None,
                skipped: std::mem::take(&mut s.skipped),
            };
            if jobs.is_empty() {
                return Ok(say(format!(
                    "I didn't find any {label} to queue. {}",
                    none_hint(&ask)
                )));
            }
            (s.jobs.clone(), label)
        }
    };
    let queued = in_queue(state, user_id).await?;
    let fresh: Vec<i32> = ids
        .iter()
        .copied()
        .filter(|id| !queued.contains(id))
        .collect();
    let already = ids.len() - fresh.len();
    if fresh.is_empty() {
        return Ok(say(if ids.len() == 1 {
            "That one is already in your queue. Anything else?"
        } else {
            "They're all in your queue already. Anything else?"
        }));
    }
    if fresh.len() > CONFIRM_ABOVE {
        let what = if label.is_empty() {
            "jobs".to_owned()
        } else {
            label
        };
        let not_yet = if already > 0 {
            " that aren't in your queue yet"
        } else {
            ""
        };
        let n = fresh.len();
        s.offer = Some(fresh);
        return Ok(say(format!(
            "That's {n} {what}{not_yet}. Should I queue all {n}? Say yes or no."
        )));
    }
    queue_now(state, user_id, s, &fresh, already).await
}

async fn take_offer(state: &AppState, user_id: Uuid, s: &mut VoiceSession) -> ApiResult<Said> {
    let ids = s.offer.take().unwrap_or_default();
    queue_now(state, user_id, s, &ids, 0).await
}

async fn queue_now(
    state: &AppState,
    user_id: Uuid,
    s: &mut VoiceSession,
    ids: &[i32],
    already: usize,
) -> ApiResult<Said> {
    let rows = db::voice::jobs_by_ids(state.pool()?, ids).await?;
    let gone = ids.len() - rows.len();
    let mut added: Vec<&JobRow> = Vec::new();
    let mut again = already;
    let mut full = None;
    for job in &rows {
        match queue::add(state, user_id, job, Actor::Chat(CHANNEL)).await {
            Ok((_, true)) => added.push(job),
            Ok((_, false)) => again += 1,
            Err(ApiError::Forbidden(why)) => {
                full = Some(why);
                break;
            }
            Err(e) => return Err(e),
        }
    }
    s.offer = None;
    if let [one] = ids {
        s.focus = Some(*one);
    }
    let mut speech = match added.as_slice() {
        [] => "I didn't queue anything new.".to_owned(),
        [job] => format!("Done. I queued {}.", spoken_job(job)),
        many => {
            let mut names: Vec<String> = Vec::new();
            for job in many {
                if !names.contains(&job.company_name) && names.len() < 3 {
                    names.push(job.company_name.clone());
                }
            }
            format!(
                "Done. I queued {} jobs, including {}.",
                many.len(),
                and_list(&names)
            )
        }
    };
    if again > 0 {
        speech.push_str(&format!(
            " {} already in your queue.",
            if again == 1 {
                "1 was".to_owned()
            } else {
                format!("{again} were")
            }
        ));
    }
    if gone > 0 {
        speech.push_str(&format!(
            " {} no longer on the board.",
            if gone == 1 {
                "1 is".to_owned()
            } else {
                format!("{gone} are")
            }
        ));
    }
    if let Some(why) = full {
        speech.push(' ');
        speech.push_str(&why);
    }
    if !added.is_empty() {
        speech.push(' ');
        speech.push_str(&agent_line(state, user_id).await?);
    }
    speech.push_str(" Anything else?");
    Ok(say(speech))
}

/// What happens to queued jobs next: is the apply agent running?
async fn agent_line(state: &AppState, user_id: Uuid) -> ApiResult<String> {
    let pool = state.pool()?;
    let seen = db::voice::agent_last_seen(pool, user_id).await?;
    let telegram = db::chat::chat_link(pool, user_id, "telegram")
        .await?
        .is_some();
    let now = OffsetDateTime::now_utc();
    Ok(match seen {
        Some(t) if now - t < Duration::minutes(AGENT_FRESH_MINUTES) => format!(
            "Your apply agent is running, so it will start on them within a few minutes.{}",
            if telegram {
                " I'll message you on Telegram as each one is done."
            } else {
                " You'll see how each one went on the Queue page."
            }
        ),
        Some(t) => format!(
            "Your apply agent last checked in {} ago. Start it on your computer and it will pick \
             them up.",
            span(now - t)
        ),
        None => "To have them applied for you, set up the apply agent from the board's Auto-apply \
                 page."
            .to_owned(),
    })
}

async fn status(state: &AppState, user_id: Uuid) -> ApiResult<Said> {
    let pool = state.pool()?;
    let counts = db::voice::queue_counts(pool, user_id).await?;
    let count = |status: &str| {
        counts
            .iter()
            .find(|(s, _)| s == status)
            .map_or(0, |(_, n)| *n as usize)
    };
    let total: usize = counts.iter().map(|(_, n)| *n as usize).sum();
    if total == 0 {
        return Ok(say(
            "Your apply queue is empty. Say: queue the jobs from the past hour.",
        ));
    }
    let mut open = Vec::new();
    let waiting = count("queued");
    if waiting > 0 {
        open.push(format!("{waiting} waiting for the apply agent"));
    }
    // Auto-apply in the browser (023_auto_apply.sql).
    let working = count("filling") + count("submitting");
    if working > 0 {
        open.push(format!("{working} being worked on in your browser"));
    }
    let approved = count("approved");
    if approved > 0 {
        open.push(format!("{approved} approved and about to be sent"));
    }
    let ready = count("prepared");
    if ready > 0 {
        open.push(format!("{ready} filled and waiting for your submit"));
    }
    let needs = count("needs_you");
    if needs > 0 {
        open.push(format!("{needs} that need you"));
    }
    let mut speech = if open.is_empty() {
        "Nothing in your queue is waiting.".to_owned()
    } else {
        format!("In your queue: {}.", and_list(&open))
    };
    let by_agent = count("submitted_by_agent");
    let applied = by_agent + count("submitted_by_you") + count("submitted");
    if applied > 0 {
        speech.push_str(&format!(
            " You've applied to {} so far{}.",
            plural(applied, "job", "jobs"),
            if by_agent > 0 {
                format!(", {by_agent} of them by the agent")
            } else {
                String::new()
            }
        ));
    }
    let recent: Vec<String> = db::voice::recent_changes(pool, user_id, 24, 20)
        .await?
        .iter()
        .filter(|r| r.status == queue::AGENT_SUBMITTED || r.status == "submitted")
        .map(|r| r.company.clone())
        .take(4)
        .collect();
    if !recent.is_empty() {
        speech.push_str(&format!(
            " In the last day your applications went to {}.",
            and_list(&recent)
        ));
    }
    if needs > 0 {
        let open_items = vec!["needs_you".to_owned()];
        let mut asking = 0;
        for row in db::queue::list_queue(pool, user_id, Some(&open_items), 50).await? {
            if queue::next_question(&queue::questions_of(state, user_id, &row)?).is_some() {
                asking += 1;
            }
        }
        if asking > 0 {
            speech.push_str(&format!(
                " {} for you. Say questions to answer them now.",
                if asking == 1 {
                    "One has questions".to_owned()
                } else {
                    format!("{asking} have questions")
                }
            ));
        }
    }
    if waiting > 0 {
        speech.push(' ');
        speech.push_str(&agent_line(state, user_id).await?);
    }
    speech.push_str(" Anything else?");
    Ok(say(speech))
}

fn with_stop(label: &str) -> String {
    let label = label.trim();
    if label.ends_with(['?', '.', '!', ':']) {
        label.to_owned()
    } else {
        format!("{label}?")
    }
}

/// Reads out the next open question of an application that needs the user
/// and waits for its answer; `None` when there is none.
async fn ask_next_question(
    state: &AppState,
    user_id: Uuid,
    s: &VoiceSession,
) -> ApiResult<Option<Said>> {
    let pool = state.pool()?;
    let open = vec!["needs_you".to_owned()];
    for row in db::queue::list_queue(pool, user_id, Some(&open), 50).await? {
        if s.skipped.contains(&row.id) {
            continue;
        }
        let questions = queue::questions_of(state, user_id, &row)?;
        let Some(n) = queue::next_question(&questions) else {
            continue;
        };
        db::chat::put_pending(
            pool,
            user_id,
            CHANNEL.as_str(),
            &Pending::Answer {
                item_id: row.id,
                question: n as i32,
            },
            OffsetDateTime::now_utc() + Duration::minutes(ANSWER_MINUTES),
        )
        .await?;
        return Ok(Some(say(format!(
            "{}, for the {} job, asks: {} Say your answer, or say skip.",
            row.company.trim(),
            chat::short(row.title.trim(), 80),
            with_stop(&questions[n].label)
        ))));
    }
    Ok(None)
}

async fn no_questions(state: &AppState, user_id: Uuid) -> ApiResult<Said> {
    let open = vec!["needs_you".to_owned()];
    let needing = db::queue::list_queue(state.pool()?, user_id, Some(&open), 50)
        .await?
        .len();
    Ok(say(if needing == 0 {
        "Nothing needs you right now. Anything else?".to_owned()
    } else {
        format!(
            "No questions are waiting for an answer. {} on the Queue page: a CAPTCHA, a sign-in or \
             something to check. Anything else?",
            if needing == 1 {
                "One application needs you".to_owned()
            } else {
                format!("{needing} applications need you")
            }
        )
    }))
}

/// The spoken answer to the question read out last: into the answer bank,
/// then the next question.
async fn answer(
    state: &AppState,
    user_id: Uuid,
    s: &mut VoiceSession,
    item_id: Uuid,
    n: i32,
    text: &str,
) -> ApiResult<Said> {
    let pool = state.pool()?;
    let Some(item) = db::queue::get_item(pool, user_id, item_id).await? else {
        return Ok(say(
            "That application isn't in your queue any more, so I didn't save that. Anything else?",
        ));
    };
    if item.status != "needs_you" {
        return Ok(say(
            "That application doesn't need you any more, so I didn't save that. Anything else?",
        ));
    }
    let mut questions = queue::questions_of(state, user_id, &item)?;
    let Some(q) = questions.get_mut(n as usize) else {
        return Ok(say(
            "That question has changed, so I didn't save that. Say questions to hear the new ones.",
        ));
    };
    // Global, like the extension's own saves and Telegram's.
    let entry = AnswerEntry {
        question: q.label.clone(),
        answer: text.to_owned(),
        company: String::new(),
    };
    if let Err(err) = crate::answers::upsert(state, user_id, Scope::Global, entry).await {
        let (ApiError::BadRequest(why) | ApiError::Forbidden(why)) = err else {
            return Err(err);
        };
        db::chat::put_pending(
            pool,
            user_id,
            CHANNEL.as_str(),
            &Pending::Answer {
                item_id,
                question: n,
            },
            OffsetDateTime::now_utc() + Duration::minutes(ANSWER_MINUTES),
        )
        .await?;
        return Ok(say(format!(
            "I couldn't save that: {why} Say your answer again, or say skip."
        )));
    }
    q.answered = true;
    let head = if queue::questions_done(&questions) {
        chat::back_to_agent(state, user_id, CHANNEL, &item, "Saved.").await?;
        format!(
            "Saved. Every question for {} is answered, so it's back with the apply agent.",
            item.company.trim()
        )
    } else {
        queue::save_questions(state, user_id, item_id, &questions).await?;
        "Saved.".to_owned()
    };
    Ok(match ask_next_question(state, user_id, s).await? {
        Some(next) => say(format!("{head} Next: {}", next.speech)),
        None => say(format!("{head} That was the last question. Anything else?")),
    })
}

/// "Skip": the question stays open; an application whose required
/// questions are all answered goes back to the agent anyway.
async fn skip(state: &AppState, user_id: Uuid, s: &mut VoiceSession) -> ApiResult<Said> {
    let pool = state.pool()?;
    let Some(Pending::Answer { item_id, .. }) =
        db::chat::take_pending(pool, user_id, CHANNEL.as_str()).await?
    else {
        return Ok(say("There's no question to skip. Anything else?"));
    };
    let mut head = "Skipped.".to_owned();
    if let Some(item) = db::queue::get_item(pool, user_id, item_id).await?
        && item.status == "needs_you"
    {
        let questions = queue::questions_of(state, user_id, &item)?;
        if !questions.is_empty() && questions.iter().all(|q| !q.required || q.answered) {
            chat::back_to_agent(state, user_id, CHANNEL, &item, "Skipped.").await?;
            head = format!(
                "Skipped. The required questions for {} are answered, so it's back with the \
                 apply agent.",
                item.company.trim()
            );
        }
    }
    if !s.skipped.contains(&item_id) {
        s.skipped.push(item_id);
    }
    Ok(match ask_next_question(state, user_id, s).await? {
        Some(next) => say(format!("{head} Next: {}", next.speech)),
        None => say(format!(
            "{head} That's all the questions for now. Anything else?"
        )),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(title: &str, company: &str, location: Option<&str>) -> JobRow {
        JobRow {
            id: 1,
            company_name: company.into(),
            job_title: title.into(),
            location: location.map(str::to_owned),
            apply_url: "https://jobs.example/1".into(),
            date_posted: None,
            sponsorship: "YES".into(),
            role_type: "SWE".into(),
            first_seen_at: "2026-12-09T10:00:00Z".into(),
        }
    }

    #[test]
    fn jobs_read_well() {
        assert_eq!(
            spoken_job(&job(
                "Software Engineer, New Grad",
                "Stripe",
                Some("San Francisco, CA")
            )),
            "Software Engineer, New Grad at Stripe, in San Francisco"
        );
        assert_eq!(
            spoken_job(&job(
                "Backend Engineer",
                "Ramp",
                Some("New York, NY; Remote")
            )),
            "Backend Engineer at Ramp, in New York"
        );
        assert_eq!(
            spoken_job(&job("SWE", "Acme", Some("Remote - US"))),
            "SWE at Acme, in Remote - US"
        );
        assert_eq!(spoken_job(&job("SWE", "Acme", None)), "SWE at Acme");
        assert_eq!(spoken_job(&job("SWE", "Acme", Some("  "))), "SWE at Acme");
    }

    #[test]
    fn small_words() {
        assert_eq!(and_list(&[]), "");
        assert_eq!(and_list(&["A".into()]), "A");
        assert_eq!(and_list(&["A".into(), "B".into()]), "A and B");
        assert_eq!(
            and_list(&["A".into(), "B".into(), "C".into()]),
            "A, B and C"
        );
        assert_eq!(span(Duration::seconds(10)), "1 minute");
        assert_eq!(span(Duration::minutes(59)), "59 minutes");
        assert_eq!(span(Duration::minutes(60)), "1 hour");
        assert_eq!(span(Duration::hours(47)), "47 hours");
        assert_eq!(span(Duration::days(3)), "3 days");
        assert_eq!(
            label_for("1 rust jobs from today", 1),
            "1 rust job from today"
        );
        assert_eq!(label_for("2 jobs", 2), "2 jobs");
        assert_eq!(
            with_stop("Are you willing to relocate"),
            "Are you willing to relocate?"
        );
        assert_eq!(with_stop("Your LinkedIn URL:"), "Your LinkedIn URL:");
    }

    #[test]
    fn the_speakers_offset() {
        assert_eq!(
            offset_of("2026-12-09T23:15:00-05:00"),
            UtcOffset::from_hms(-5, 0, 0).ok()
        );
        assert_eq!(
            offset_of("2026-12-09T23:15:00+0530"),
            UtcOffset::from_hms(5, 30, 0).ok()
        );
        assert_eq!(offset_of("2026-12-09T23:15:00Z"), Some(UtcOffset::UTC));
        assert_eq!(offset_of("2026-12-09T23:15:00"), None, "no offset given");
        assert_eq!(offset_of("2026-12-09"), None);
        assert_eq!(offset_of("nonsense"), None);
    }

    #[test]
    fn today_is_the_speakers_today() {
        let body = VoiceIn {
            now: Some("2026-12-09T23:15:00-05:00".into()),
            ..VoiceIn::default()
        };
        let mut clock = Clock::of(&body);
        // 04:15 UTC on the 10th is 23:15 on the 9th in New York.
        clock.now = OffsetDateTime::parse("2026-12-10T04:15:00Z", &Rfc3339).unwrap();
        assert_eq!(
            iso(clock.since(Window::Today)),
            "2026-12-09T05:00:00Z",
            "midnight in New York"
        );
        assert_eq!(iso(clock.since(Window::Yesterday)), "2026-12-08T05:00:00Z");
        assert_eq!(
            iso(clock.since(Window::Minutes(60))),
            "2026-12-10T03:15:00Z"
        );
        clock.offset = None;
        assert_eq!(
            iso(clock.since(Window::Today)),
            "2026-12-09T04:15:00Z",
            "the last 24 hours without an offset"
        );
    }

    #[test]
    fn numbers_point_into_the_list() {
        let s = VoiceSession {
            jobs: vec![10, 20, 30],
            ..VoiceSession::default()
        };
        assert_eq!(picked(&s, &[2]), vec![20]);
        assert_eq!(picked(&s, &[1, 3, 3]), vec![10, 30]);
        assert_eq!(picked(&s, &[-1]), vec![30]);
        assert_eq!(picked(&s, &[4]), Vec::<i32>::new());
        assert_eq!(one_job(&s, &Target::That), None, "three jobs: which one?");
        let one = VoiceSession {
            jobs: vec![7],
            ..VoiceSession::default()
        };
        assert_eq!(one_job(&one, &Target::That), Some(7));
        let focused = VoiceSession {
            focus: Some(20),
            ..s
        };
        assert_eq!(one_job(&focused, &Target::That), Some(20));
    }

    #[test]
    fn shortcut_bodies_are_read_leniently() {
        let plain = VoiceIn::from_json(&json!({
            "text": "queue them",
            "now": "2026-12-09T10:00:00-05:00",
            "utcOffsetMinutes": -300,
        }));
        assert_eq!(plain.text, "queue them");
        assert_eq!(plain.now.as_deref(), Some("2026-12-09T10:00:00-05:00"));
        assert_eq!(plain.utc_offset_minutes, Some(-300));
        assert_eq!(VoiceIn::from_json(&json!({ "Text": "more" })).text, "more");
        assert_eq!(
            VoiceIn::from_json(&json!({ "Provided Input": "more" })).text,
            "more"
        );
        assert_eq!(
            VoiceIn::from_json(&json!({ "said": ["queue", "it"] })).text,
            "queue it"
        );
        // A name no one expects: the one text field that isn't a date.
        let odd = VoiceIn::from_json(
            &json!({ "Said Text": "more", "Current Date": "2026-12-09T10:00:00Z" }),
        );
        assert_eq!(odd.text, "more");
        assert_eq!(odd.now.as_deref(), Some("2026-12-09T10:00:00Z"));
        assert!(odd.fields.contains(&"Said Text".to_owned()) && odd.fields.len() == 2);
        assert_eq!(
            VoiceIn::from_json(&json!({ "a": "x", "b": "y" })).text,
            "",
            "two strangers: neither is taken"
        );
        let none = VoiceIn::from_json(&json!({ "now": "2026-12-09T10:00:00Z" }));
        assert_eq!(none.text, "");
        assert_eq!(none.fields, vec!["now".to_owned()]);

        assert_eq!(
            VoiceIn::read("application/json", br#"{"text":"more"}"#).text,
            "more"
        );
        assert_eq!(VoiceIn::read("", br#""more""#).text, "more");
        assert_eq!(
            VoiceIn::read(
                "application/x-www-form-urlencoded; charset=utf-8",
                b"Provided+Input=queue%20number%202&now=x"
            )
            .text,
            "queue number 2"
        );
        assert_eq!(VoiceIn::read("text/plain", b"  more \n").text, "more");
        assert_eq!(
            form_fields("a=%E2%9C%93&b=%zz&c")["a"],
            "\u{2713}",
            "percent-encoded UTF-8"
        );
        assert_eq!(form_fields("b=%zz")["b"], "%zz");
        assert_eq!(form_fields("c")["c"], "");
    }

    #[test]
    fn no_words_names_what_came() {
        let v = no_words(&["now".into(), "Text".into()]).json();
        assert_eq!(v["next"], "done");
        let speech = v["speech"].as_str().unwrap();
        assert!(speech.starts_with("I didn't get any words"), "{speech}");
        assert!(
            speech.ends_with("It sent these fields: now and Text."),
            "{speech}"
        );
        assert!(
            no_words(&[]).speech.ends_with("It sent no fields at all."),
            "nothing sent"
        );
    }

    #[test]
    fn answers_read_as_json() {
        let v = say("Hi").json();
        assert_eq!(v["speech"], "Hi");
        assert_eq!(v["text"], "Hi", "text falls back to the speech");
        assert_eq!(v["expectsReply"], true);
        assert_eq!(v["next"], "listen");
        assert_eq!(ended("Bye").json()["expectsReply"], false);
        assert_eq!(ended("Bye").json()["next"], "done");
    }
}
