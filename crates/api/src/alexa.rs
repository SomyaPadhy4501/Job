//! Alexa: the "Job Board" skill talks to the board the way the Siri
//! shortcut does (`voice::converse`), and is linked to a board account with
//! Alexa's account linking (OAuth 2.0, authorization code grant).
//!
//! **Linking.** In the Alexa app, Link Account opens the board's
//! `/alexa/authorize` page with Amazon's `client_id`, `redirect_uri` and
//! `state`. Signed in, the user taps Allow (`POST /api/me/alexa/authorize`);
//! in an in-app browser that isn't signed in (Google sign-in doesn't work in
//! every one), they type a code from the board's Alexa page instead (`POST
//! /api/alexa/authorize`). Either way the board answers with Amazon's
//! redirect carrying a single-use code (5 minutes), and Amazon trades it at
//! `POST /api/alexa/token` (the skill's client id and secret) for:
//!
//! - an access token: an `api_tokens` row with scope `alexa`, a day long,
//!   listed in Settings as "Alexa" (revoking it there ends the link);
//! - a refresh token, which Amazon uses for a new pair whenever the access
//!   token runs out. The one before stays good until the next refresh, in
//!   case Amazon retries a refresh whose answer it lost.
//!
//! **Talking.** `POST /api/alexa` takes Alexa's requests. Each is checked to
//! be signed by Amazon (`alexa_verify.rs`) and, when `ALEXA_SKILL_ID` is set,
//! to come from that skill. "Open Job Board" is the greeting; what's said
//! next arrives as the skill's intents (`interaction_model`): a catch-all
//! phrase, or a phrase after a fixed start ("show …", "queue …", "does …"),
//! put back together into the sentence the user said. Alexa gives up after
//! 8 seconds, so the AI gets less time than with Siri and the answer is cut
//! off at 7. The speaker's time zone comes from Alexa's settings API, once a
//! session.
//!
//! **Setup** is the board owner's, once, in the Alexa developer console
//! (docs/alexa.md, with the skill's JSON in docs/alexa/interaction-model.json);
//! other people get the skill as beta testers and only enable it and link
//! their own board account (the board's Alexa page). Nothing about the skill's
//! client (its secret above all) is ever shown on the board.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use accounts::token::{ct_eq, looks_like_api_token, new_api_token, random_bytes, sha256};
use db::alexa::CodeKind;

use crate::AppState;
use crate::auth::{Signed, ip_subject, rate_limit};
use crate::error::{ApiError, ApiResult};
use crate::http::JsonBody;
use crate::voice::{self, Said, VoiceIn};
use crate::voice_ai::Pace;

pub const ALEXA_SCOPE: &str = "alexa";
/// How long an access token lasts before Amazon refreshes it.
pub const ACCESS_HOURS: i64 = 24;
/// The authorization code handed to Amazon.
const GRANT_MINUTES: i64 = 5;
/// A code typed on the linking page.
const LINK_CODE_MINUTES: i64 = 10;
/// Characters of a typed code: no 0/O, 1/I/L, so it reads back easily.
const LINK_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LINK_CODE_LEN: usize = 8;
const REFRESH_PREFIX: &str = "jbr_";
/// Typed codes tried per address per day.
const LINK_TRIES_PER_DAY: i64 = 30;
/// Token requests per address per day (Amazon's servers share addresses).
const TOKEN_REQUESTS_PER_DAY: i64 = 2000;
/// The whole answer, AI included: Alexa waits 8 seconds.
const ANSWER_BUDGET: std::time::Duration = std::time::Duration::from_millis(7000);
const TIME_ZONE_BUDGET: std::time::Duration = std::time::Duration::from_millis(1200);
/// Alexa reads at most 8,000 characters.
const MAX_SPEECH_CHARS: usize = 7500;
const REPROMPT: &str = "What would you like? You can say: show me the jobs from the past hour, \
or say help. Say stop when you're done.";
const FALLBACK: &str = "Sorry, I didn't catch that. You can say: show me the jobs from the past \
hour, queue number 2, or what's in my queue. Say help for more.";
const LINK_FIRST: &str = "To use Job Board, link it to your board account. I've put a card in \
your Alexa app: open it and tap Link Account.";

/// The skill's settings: the OAuth client Amazon uses and the skill's id.
#[derive(Debug, Clone)]
pub struct Settings {
    /// The client id typed into the skill's account linking settings.
    pub client_id: String,
    /// `ALEXA_CLIENT_SECRET` (16 characters or more), the same value typed
    /// into the skill's account linking settings. Without it, linking is off.
    pub client_secret: Option<String>,
    /// `ALEXA_SKILL_ID`: when set, requests from any other skill are refused.
    pub skill_id: Option<String>,
    /// Check Amazon's signature on every request. Off only in tests, or
    /// with `ALEXA_VERIFY_REQUESTS=0` to rule it out while debugging.
    pub verify_requests: bool,
    /// Hosts Amazon redirects to after linking (Alexa's regions).
    pub redirect_hosts: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            client_id: "job-board-alexa".into(),
            client_secret: None,
            skill_id: None,
            verify_requests: true,
            redirect_hosts: vec![
                "pitangui.amazon.com".into(),
                "layla.amazon.com".into(),
                "alexa.amazon.co.jp".into(),
            ],
        }
    }
}

impl Settings {
    pub fn from_env() -> Self {
        let d = Settings::default();
        let var = |name: &str| {
            std::env::var(name)
                .ok()
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
        };
        let hosts = crate::env_list("ALEXA_REDIRECT_HOSTS");
        Settings {
            client_id: var("ALEXA_CLIENT_ID").unwrap_or(d.client_id),
            client_secret: var("ALEXA_CLIENT_SECRET").filter(|s| s.len() >= 16),
            skill_id: var("ALEXA_SKILL_ID"),
            verify_requests: !matches!(
                var("ALEXA_VERIFY_REQUESTS").as_deref(),
                Some("0" | "false" | "no" | "off")
            ),
            redirect_hosts: if hosts.is_empty() {
                d.redirect_hosts
            } else {
                hosts
            },
        }
    }
}

/// The client secret Amazon must send with token requests.
fn client_secret(state: &AppState) -> Option<&str> {
    state.config.alexa.client_secret.as_deref()
}

// ---------------------------------------------------------------------------
// The Alexa page

/// `GET /api/me/alexa`: the user's linked Alexa accounts, and whether
/// linking is set up on the board. Nothing about the skill's client: its
/// setup is the owner's, in docs/alexa.md.
pub async fn show(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    let links = db::alexa::list_links(pool, signed.user.id).await?;
    Ok(Json(json!({
        "links": links,
        "invocationName": INVOCATION,
        "ready": client_secret(&state).is_some(),
    })))
}

/// `POST /api/me/alexa/link-code`: a code to type on the linking page when
/// the Alexa app's browser isn't signed in to the board.
pub async fn link_code(
    State(state): State<AppState>,
    signed: Signed,
) -> ApiResult<(StatusCode, Json<Value>)> {
    signed.require_recent()?;
    let pool = state.pool()?;
    rate_limit(
        &state,
        &format!("user:{}", signed.user.id),
        "alexa_link_code",
        20,
        "That's a lot of codes for one day. Try again tomorrow.",
    )
    .await?;
    let code = new_link_code();
    db::alexa::drop_link_codes(pool, signed.user.id).await?;
    db::alexa::create_code(
        pool,
        &sha256(squash_code(&code).as_bytes()),
        CodeKind::Link,
        signed.user.id,
        "",
        OffsetDateTime::now_utc() + Duration::minutes(LINK_CODE_MINUTES),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "code": code, "minutes": LINK_CODE_MINUTES })),
    ))
}

/// `DELETE /api/me/alexa/links/{id}`: unlinks an Alexa account.
pub async fn unlink(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let pool = state.pool()?;
    if !db::alexa::unlink(pool, signed.user.id, id).await? {
        return Err(ApiError::NotFound);
    }
    db::audit(pool, Some(signed.user.id), "alexa_unlink").await?;
    Ok(StatusCode::NO_CONTENT)
}

/// "ABCD-EFGH": 8 characters, about 40 bits, good for 10 minutes and one try
/// per code (`LINK_TRIES_PER_DAY` per address).
fn new_link_code() -> String {
    let bytes = random_bytes::<LINK_CODE_LEN>();
    let chars: String = bytes
        .iter()
        .map(|b| LINK_ALPHABET[usize::from(*b) % LINK_ALPHABET.len()] as char)
        .collect();
    format!("{}-{}", &chars[..4], &chars[4..])
}

/// A typed code as it's stored: upper case, letters and digits only.
fn squash_code(typed: &str) -> String {
    typed
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

// ---------------------------------------------------------------------------
// Linking (OAuth 2.0 authorization code grant)

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AuthorizeBody {
    client_id: String,
    redirect_uri: String,
    state: String,
    response_type: String,
    /// Only on the signed-out page: the code from the board's Alexa page.
    link_code: String,
}

/// Amazon's redirect, if it's one of Alexa's: `https://<region host>/api/skill/link/<vendor id>`.
pub fn redirect_ok(hosts: &[String], raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    let host = url.host_str()?;
    let ok = url.scheme() == "https"
        && hosts.iter().any(|h| h.eq_ignore_ascii_case(host))
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.path().starts_with("/api/skill/link/")
        && url.path().len() > "/api/skill/link/".len();
    ok.then(|| url.to_string())
}

/// The checks both ways of allowing share; the redirect to send on success.
fn check_request(state: &AppState, body: &AuthorizeBody) -> ApiResult<String> {
    let s = &state.config.alexa;
    if body.client_id != s.client_id {
        return Err(ApiError::bad(
            "This link request isn't from the Job Board skill. Check the Client ID in the \
             skill's account linking settings.",
        ));
    }
    let Some(redirect) = redirect_ok(&s.redirect_hosts, &body.redirect_uri) else {
        return Err(ApiError::bad(
            "This link request doesn't go back to Alexa, so it was refused.",
        ));
    };
    if body.response_type != "code" {
        return Err(ApiError::bad(
            "Set the skill's Authorization Grant Type to Auth Code Grant.",
        ));
    }
    if body.state.len() > 2048 {
        return Err(ApiError::bad("The link request is too long."));
    }
    Ok(redirect)
}

/// Hands Amazon a fresh authorization code for `user_id`.
async fn grant(
    state: &AppState,
    user_id: Uuid,
    redirect: &str,
    body: &AuthorizeBody,
) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    if db::list_tokens(pool, user_id).await?.len() as i64 >= state.config.max_tokens {
        return Err(ApiError::Forbidden(format!(
            "You can have {} tokens. Revoke one in Settings first.",
            state.config.max_tokens
        )));
    }
    let code = URL_SAFE_NO_PAD.encode(random_bytes::<32>());
    db::alexa::create_code(
        pool,
        &sha256(code.as_bytes()),
        CodeKind::Grant,
        user_id,
        redirect,
        OffsetDateTime::now_utc() + Duration::minutes(GRANT_MINUTES),
    )
    .await?;
    db::audit(pool, Some(user_id), "alexa_link_allow").await?;
    let mut url = reqwest::Url::parse(redirect).map_err(|_| ApiError::Internal)?;
    url.query_pairs_mut()
        .append_pair("state", &body.state)
        .append_pair("code", &code);
    Ok(Json(json!({ "redirect": url.to_string() })))
}

/// `POST /api/me/alexa/authorize`: the signed-in user allows the link.
pub async fn authorize(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<AuthorizeBody>,
) -> ApiResult<Json<Value>> {
    let redirect = check_request(&state, &body)?;
    grant(&state, signed.user.id, &redirect, &body).await
}

/// `POST /api/alexa/authorize`: the same without a session, with a code
/// from the board's Alexa page.
pub async fn authorize_with_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    JsonBody(body): JsonBody<AuthorizeBody>,
) -> ApiResult<Json<Value>> {
    let redirect = check_request(&state, &body)?;
    rate_limit(
        &state,
        &ip_subject(&state, &headers),
        "alexa_link_try",
        LINK_TRIES_PER_DAY,
        "Too many tries from here today. Try again tomorrow.",
    )
    .await?;
    let typed = squash_code(&body.link_code);
    if typed.len() != LINK_CODE_LEN {
        return Err(ApiError::bad(
            "Type the 8-character code from the board's Alexa page.",
        ));
    }
    let pool = state.pool()?;
    let Some(code) = db::alexa::take_code(pool, &sha256(typed.as_bytes()), CodeKind::Link).await?
    else {
        return Err(ApiError::bad(
            "That code didn't work. Codes last 10 minutes and work once: make a new one on the \
             board's Alexa page.",
        ));
    };
    grant(&state, code.user_id, &redirect, &body).await
}

/// An OAuth error answer (RFC 6749 §5.2).
fn oauth_error(status: StatusCode, error: &str, description: &str) -> Response {
    (
        status,
        Json(json!({ "error": error, "error_description": description })),
    )
        .into_response()
}

/// The form fields of a token request.
fn form(body: &[u8]) -> Map<String, Value> {
    let mut out = Map::new();
    for (k, v) in reqwest::Url::parse(&format!(
        "http://x/?{}",
        String::from_utf8_lossy(body).trim()
    ))
    .map(|u| u.query_pairs().into_owned().collect::<Vec<_>>())
    .unwrap_or_default()
    {
        out.entry(k).or_insert(Value::String(v));
    }
    out
}

/// The client id and secret: HTTP Basic (Amazon's default) or form fields.
fn client_credentials(headers: &HeaderMap, f: &Map<String, Value>) -> (String, String) {
    let field = |k: &str| f.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
    let basic = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().strip_prefix("Basic "))
        .and_then(|b| STANDARD.decode(b.trim()).ok())
        .and_then(|raw| String::from_utf8(raw).ok());
    if let Some(pair) = basic
        && let Some((id, secret)) = pair.split_once(':')
    {
        // RFC 6749 §2.3.1: each part is form-encoded before base64.
        let decode = |s: &str| {
            form(format!("v={s}").as_bytes())
                .get("v")
                .and_then(Value::as_str)
                .unwrap_or(s)
                .to_owned()
        };
        return (decode(id), decode(secret));
    }
    (field("client_id"), field("client_secret"))
}

fn token_answer(access: &str, refresh: &str) -> Response {
    (
        StatusCode::OK,
        [(header::PRAGMA, "no-cache")],
        Json(json!({
            "access_token": access,
            "token_type": "Bearer",
            "expires_in": ACCESS_HOURS * 3600,
            "refresh_token": refresh,
            "scope": ALEXA_SCOPE,
        })),
    )
        .into_response()
}

/// A new access token (an `api_tokens` row) for a link.
async fn new_access(tx: &mut db::Tx<'_>, user_id: Uuid) -> Result<(String, Uuid), ApiError> {
    let new = new_api_token();
    let info = db::create_scoped_token(
        &mut **tx,
        user_id,
        &new.hash,
        &new.prefix,
        "Alexa",
        ALEXA_SCOPE,
        Some(OffsetDateTime::now_utc() + Duration::hours(ACCESS_HOURS)),
    )
    .await?;
    Ok((new.token, info.id))
}

fn new_refresh() -> String {
    format!(
        "{REFRESH_PREFIX}{}",
        URL_SAFE_NO_PAD.encode(random_bytes::<32>())
    )
}

/// `POST /api/alexa/token`: Amazon trades a code, or a refresh token, for
/// tokens.
pub async fn token(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    match token_inner(&state, &headers, &body).await {
        Ok(res) => res,
        Err(ApiError::TooMany(_)) => oauth_error(
            StatusCode::TOO_MANY_REQUESTS,
            "slow_down",
            "Too many token requests today.",
        ),
        Err(e) => {
            tracing::error!("alexa token: {e:?}");
            oauth_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "server_error",
                "The board had a problem.",
            )
        }
    }
}

async fn token_inner(state: &AppState, headers: &HeaderMap, body: &[u8]) -> ApiResult<Response> {
    let f = form(body);
    let field = |k: &str| f.get(k).and_then(Value::as_str).unwrap_or("");
    let (id, secret) = client_credentials(headers, &f);
    let expected = client_secret(state).unwrap_or_default();
    if expected.is_empty()
        || !ct_eq(id.as_bytes(), state.config.alexa.client_id.as_bytes())
        || !ct_eq(secret.as_bytes(), expected.as_bytes())
    {
        return Ok(oauth_error(
            StatusCode::UNAUTHORIZED,
            "invalid_client",
            "The Client ID or Client Secret is wrong.",
        ));
    }
    rate_limit(
        state,
        &ip_subject(state, headers),
        "alexa_token",
        TOKEN_REQUESTS_PER_DAY,
        "Too many token requests today.",
    )
    .await?;
    let pool = state.pool()?;
    let invalid = |why: &str| oauth_error(StatusCode::BAD_REQUEST, "invalid_grant", why);
    match field("grant_type") {
        "authorization_code" => {
            let code = field("code");
            if code.is_empty() || code.len() > 100 {
                return Ok(invalid("The code is missing."));
            }
            let Some(taken) =
                db::alexa::take_code(pool, &sha256(code.as_bytes()), CodeKind::Grant).await?
            else {
                return Ok(invalid("The code is unknown, used or expired."));
            };
            // RFC 6749 §4.1.3: the same redirect as when the code was asked for.
            let redirect = field("redirect_uri");
            if !redirect.is_empty()
                && redirect_ok(&state.config.alexa.redirect_hosts, redirect).as_deref()
                    != Some(taken.redirect_uri.as_str())
            {
                return Ok(invalid("The redirect URI doesn't match."));
            }
            let mut tx = pool.begin().await.map_err(db::DbError::from)?;
            let (access, token_id) = new_access(&mut tx, taken.user_id).await?;
            let refresh = new_refresh();
            db::alexa::create_link(
                &mut *tx,
                taken.user_id,
                token_id,
                &sha256(refresh.as_bytes()),
            )
            .await?;
            tx.commit().await.map_err(db::DbError::from)?;
            db::audit(pool, Some(taken.user_id), "alexa_link").await?;
            Ok(token_answer(&access, &refresh))
        }
        "refresh_token" => {
            let refresh = field("refresh_token");
            if !refresh.starts_with(REFRESH_PREFIX) || refresh.len() > 100 {
                return Ok(invalid("The refresh token is missing."));
            }
            let mut tx = pool.begin().await.map_err(db::DbError::from)?;
            let Some(link) = db::alexa::refreshing(&mut tx, &sha256(refresh.as_bytes())).await?
            else {
                // A dead link was deleted: keep that.
                tx.commit().await.map_err(db::DbError::from)?;
                return Ok(invalid("This Alexa link was ended. Link the skill again."));
            };
            let (access, token_id) = new_access(&mut tx, link.user_id).await?;
            if let Some(old) = link.token_id {
                db::revoke_token(&mut *tx, link.user_id, old).await?;
            }
            let fresh = new_refresh();
            db::alexa::renew_link(
                &mut tx,
                link.id,
                token_id,
                &sha256(fresh.as_bytes()),
                &link.keep_as_prev,
            )
            .await?;
            tx.commit().await.map_err(db::DbError::from)?;
            Ok(token_answer(&access, &fresh))
        }
        _ => Ok(oauth_error(
            StatusCode::BAD_REQUEST,
            "unsupported_grant_type",
            "Only authorization_code and refresh_token are supported.",
        )),
    }
}

// ---------------------------------------------------------------------------
// The skill

/// `POST /api/alexa`: a request from the Alexa skill.
pub async fn skill(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let Ok(req) = serde_json::from_slice::<Value>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let s = &state.config.alexa;
    if s.verify_requests {
        let stamp = req["request"]["timestamp"].as_str().unwrap_or("");
        if let Err(why) = crate::alexa_verify::check(&state.http, &headers, &body, stamp).await {
            tracing::warn!("alexa: refused a request: {why}");
            return StatusCode::BAD_REQUEST.into_response();
        }
    }
    let system = &req["context"]["System"];
    if let Some(skill_id) = &s.skill_id {
        let from = system["application"]["applicationId"]
            .as_str()
            .or_else(|| req["session"]["application"]["applicationId"].as_str())
            .unwrap_or("");
        if from != skill_id {
            tracing::warn!("alexa: refused a request from another skill");
            return StatusCode::BAD_REQUEST.into_response();
        }
    }
    let kind = req["request"]["type"].as_str().unwrap_or("");
    if kind == "SessionEndedRequest" {
        // Alexa takes no answer to this one.
        return Json(json!({ "version": "1.0", "response": {} })).into_response();
    }
    let mut attributes = req["session"]["attributes"]
        .as_object()
        .cloned()
        .unwrap_or_default();

    let token = system["user"]["accessToken"]
        .as_str()
        .or_else(|| req["session"]["user"]["accessToken"].as_str())
        .unwrap_or("");
    let user = match who(&state, token).await {
        Ok(Some(user)) => user,
        Ok(None) => return link_first(),
        Err(e) => {
            tracing::error!("alexa: {e:?}");
            return answer(
                &voice::ended("Sorry, the job board had a problem. Try again in a minute."),
                &attributes,
            );
        }
    };

    let heard = match heard(&req["request"]) {
        Heard::Said(text) => text,
        Heard::Opening => String::new(),
        Heard::Unclear => return answer(&voice::say(FALLBACK), &attributes),
    };

    // The speaker's time zone, once a session.
    let offset = match attributes
        .get("utcOffsetMinutes")
        .and_then(Value::as_i64)
        .and_then(|m| i32::try_from(m).ok())
    {
        Some(m) => Some(m),
        None => {
            let found = utc_offset(&state, system).await;
            if let Some(m) = found {
                attributes.insert("utcOffsetMinutes".into(), json!(m));
            }
            found
        }
    };

    let body = VoiceIn {
        text: heard,
        utc_offset_minutes: offset,
        pace: Pace::Quick,
        opening: kind == "LaunchRequest",
        ..VoiceIn::default()
    };
    let said =
        match tokio::time::timeout(ANSWER_BUDGET, voice::converse(&state, user.id, &body)).await {
            Ok(Ok(said)) => said,
            Ok(Err(ApiError::TooMany(why))) => voice::ended(why),
            Ok(Err(ApiError::BadRequest(why) | ApiError::Forbidden(why))) => voice::say(why),
            Ok(Err(e)) => {
                tracing::error!("alexa: {e:?}");
                voice::ended("Sorry, the job board had a problem. Try again in a minute.")
            }
            Err(_) => voice::say(
                "Sorry, that took too long. Try again, or ask it a shorter way, like: show me the \
             jobs from today.",
            ),
        };
    answer(&said, &attributes)
}

/// The board user behind an Alexa access token; `None` when there's none or
/// it no longer works (expired, revoked, unlinked).
async fn who(state: &AppState, token: &str) -> ApiResult<Option<db::User>> {
    if !looks_like_api_token(token) {
        return Ok(None);
    }
    let pool = state.pool()?;
    let Some((token_id, last_used, user)) =
        db::token_user(pool, &sha256(token.as_bytes()), ALEXA_SCOPE).await?
    else {
        return Ok(None);
    };
    if last_used.is_none_or(|t| OffsetDateTime::now_utc() - t > Duration::hours(1)) {
        db::touch_token(pool, token_id).await.ok();
    }
    Ok(Some(user))
}

/// What a request says.
#[derive(Debug, PartialEq, Eq)]
enum Heard {
    /// "Open Job Board": the greeting.
    Opening,
    Said(String),
    /// Alexa couldn't match the words to anything.
    Unclear,
}

fn heard(request: &Value) -> Heard {
    match request["type"].as_str().unwrap_or("") {
        "LaunchRequest" => return Heard::Opening,
        "IntentRequest" => {}
        _ => return Heard::Unclear,
    }
    let intent = &request["intent"];
    let name = intent["name"].as_str().unwrap_or("");
    let slot = |slot: &str| {
        intent["slots"][slot]["value"]
            .as_str()
            .map(str::trim)
            .unwrap_or("")
            .to_owned()
    };
    let fixed = match name {
        "AMAZON.YesIntent" => Some("yes"),
        "AMAZON.NoIntent" => Some("no"),
        "AMAZON.StopIntent" | "AMAZON.CancelIntent" | "AMAZON.NavigateHomeIntent" => Some("stop"),
        "AMAZON.HelpIntent" => Some("help"),
        "AMAZON.NextIntent" => Some("more"),
        _ => None,
    };
    if let Some(text) = fixed {
        return Heard::Said(text.to_owned());
    }
    if name == TALK_INTENT {
        let said = slot("said");
        return if said.is_empty() {
            Heard::Unclear
        } else {
            Heard::Said(said)
        };
    }
    match LEADS.iter().find(|l| l.intent == name) {
        Some(lead) => {
            let rest = slot("query");
            if rest.is_empty() && !lead.alone {
                Heard::Unclear
            } else {
                Heard::Said(format!("{} {rest}", lead.reads).trim().to_owned())
            }
        }
        None => Heard::Unclear,
    }
}

/// The offset from UTC where the Alexa device is, from Alexa's settings API.
async fn utc_offset(state: &AppState, system: &Value) -> Option<i32> {
    let endpoint = system["apiEndpoint"].as_str()?;
    let api_token = system["apiAccessToken"].as_str()?;
    let device = system["device"]["deviceId"].as_str()?;
    let mut url = reqwest::Url::parse(endpoint).ok()?;
    // Only Alexa's own API hosts (one per region).
    if url.scheme() != "https"
        || !matches!(
            url.host_str(),
            Some("api.amazonalexa.com" | "api.eu.amazonalexa.com" | "api.fe.amazonalexa.com")
        )
    {
        return None;
    }
    url.path_segments_mut().ok()?.clear().extend([
        "v2",
        "devices",
        device,
        "settings",
        "System.timeZone",
    ]);
    let res = state
        .http
        .get(url)
        .bearer_auth(api_token)
        .timeout(TIME_ZONE_BUDGET)
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let name: String = res.json().await.ok()?;
    offset_minutes(&name, jiff::Timestamp::now())
}

/// Minutes east of UTC in a named time zone at `at`.
fn offset_minutes(zone: &str, at: jiff::Timestamp) -> Option<i32> {
    let tz = jiff::tz::TimeZone::get(zone.trim()).ok()?;
    Some(tz.to_offset(at).seconds() / 60)
}

/// The board's answer as Alexa's response.
fn answer(said: &Said, attributes: &Map<String, Value>) -> Response {
    let speech = accounts::truncate_chars(said.speech.trim(), MAX_SPEECH_CHARS);
    let card = if said.text.trim().is_empty() {
        speech
    } else {
        accounts::truncate_chars(said.text.trim(), MAX_SPEECH_CHARS)
    };
    let mut response = json!({
        "outputSpeech": { "type": "PlainText", "text": speech },
        "card": { "type": "Simple", "title": "Job Board", "content": card },
        "shouldEndSession": !said.expects_reply,
    });
    if said.expects_reply {
        response["reprompt"] = json!({
            "outputSpeech": { "type": "PlainText", "text": REPROMPT },
        });
    }
    Json(json!({
        "version": "1.0",
        "sessionAttributes": attributes,
        "response": response,
    }))
    .into_response()
}

/// Not linked yet, or the link stopped working: Alexa shows Link Account.
fn link_first() -> Response {
    Json(json!({
        "version": "1.0",
        "response": {
            "outputSpeech": { "type": "PlainText", "text": LINK_FIRST },
            "card": { "type": "LinkAccount" },
            "shouldEndSession": true,
        },
    }))
    .into_response()
}

// ---------------------------------------------------------------------------
// The interaction model (pasted into the Alexa developer console)

/// "Alexa, open Job Board".
pub const INVOCATION: &str = "job board";
/// Any sentence, as a phrase Alexa hears whole.
const TALK_INTENT: &str = "TalkIntent";

/// An intent for a phrase after a fixed start: Alexa leaves the start out of
/// the slot, so the board puts `reads` back before it.
struct Lead {
    intent: &'static str,
    reads: &'static str,
    /// What the user may start with.
    starts: &'static [&'static str],
    /// It means something with nothing after it ("answer").
    alone: bool,
}

const LEADS: &[Lead] = &[
    Lead {
        intent: "ShowIntent",
        reads: "show me",
        starts: &[
            "show",
            "show me",
            "find",
            "find me",
            "search for",
            "look for",
            "list",
            "get me",
            "give me",
            "read me",
            "any",
        ],
        alone: false,
    },
    Lead {
        intent: "QueueIntent",
        reads: "queue",
        starts: &[
            "queue",
            "cue",
            "queue up",
            "apply to",
            "apply for",
            "add",
            "save",
            "no queue",
            "no just queue",
            "only queue",
            "just queue",
        ],
        alone: false,
    },
    Lead {
        intent: "DetailsIntent",
        reads: "tell me about",
        starts: &[
            "tell me about",
            "tell me more about",
            "more about",
            "details on",
            "details for",
            "describe",
        ],
        alone: false,
    },
    Lead {
        intent: "DoesIntent",
        reads: "does",
        starts: &["does"],
        alone: false,
    },
    Lead {
        intent: "DoIntent",
        reads: "do",
        starts: &["do"],
        alone: false,
    },
    Lead {
        intent: "IsIntent",
        reads: "is",
        starts: &["is"],
        alone: false,
    },
    Lead {
        intent: "AreIntent",
        reads: "are",
        starts: &["are"],
        alone: false,
    },
    Lead {
        intent: "WhatIntent",
        reads: "what",
        starts: &["what"],
        alone: false,
    },
    Lead {
        intent: "WhatsIntent",
        reads: "what's",
        starts: &["what's"],
        alone: false,
    },
    Lead {
        intent: "WhichIntent",
        reads: "which",
        starts: &["which"],
        alone: false,
    },
    Lead {
        intent: "HowIntent",
        reads: "how",
        starts: &["how"],
        alone: false,
    },
    Lead {
        intent: "CanIntent",
        reads: "can",
        starts: &["can"],
        alone: false,
    },
    Lead {
        intent: "AnswerIntent",
        reads: "answer",
        starts: &["answer"],
        alone: true,
    },
    Lead {
        intent: "PauseIntent",
        reads: "pause",
        starts: &["pause"],
        alone: false,
    },
    Lead {
        intent: "ResumeIntent",
        reads: "resume",
        starts: &["resume"],
        alone: false,
    },
];

/// Sentences that teach Alexa what a whole request sounds like (the
/// catch-all phrase's examples; others are heard too).
const PHRASES: &[&str] = &[
    "show me the jobs from the past hour",
    "jobs from the past hour",
    "new jobs from today",
    "what's new today",
    "show new grad machine learning jobs in seattle",
    "find rust jobs at stripe",
    "remote software engineer jobs",
    "data engineer jobs in new york",
    "queue the past one hour jobs",
    "queue every job from the last three hours",
    "queue number two",
    "queue number one and number two",
    "queue them",
    "queue them all",
    "queue it",
    "no queue number one number two",
    "tell me about number two",
    "tell me more about the first one",
    "does number two sponsor visas",
    "what skills does number one need",
    "which of these are remote",
    "how much does number three pay",
    "what's in my queue",
    "how's my queue",
    "what did you apply to",
    "answer the questions",
    "what do you need from me",
    "skip this one",
    "pause my alerts",
    "resume my alerts",
    "more",
    "the next five",
    "read the rest",
    "yes queue them",
    "no thanks",
    "that's all",
];

/// The skill's interaction model, for the developer console's JSON Editor.
pub fn interaction_model() -> Value {
    let mut intents = vec![
        json!({ "name": "AMAZON.CancelIntent", "samples": [] }),
        json!({ "name": "AMAZON.HelpIntent", "samples": ["what can you do", "what can I say"] }),
        json!({ "name": "AMAZON.StopIntent", "samples": ["that's all", "I'm done", "goodbye"] }),
        json!({ "name": "AMAZON.NavigateHomeIntent", "samples": [] }),
        json!({ "name": "AMAZON.FallbackIntent", "samples": [] }),
        json!({ "name": "AMAZON.YesIntent", "samples": ["yes please", "go ahead", "do it"] }),
        json!({ "name": "AMAZON.NoIntent", "samples": ["no thanks", "don't"] }),
        json!({ "name": "AMAZON.NextIntent", "samples": ["more", "next five", "keep going"] }),
        json!({
            "name": TALK_INTENT,
            "slots": [{ "name": "said", "type": "JobPhrase" }],
            "samples": ["{said}"],
        }),
    ];
    for lead in LEADS {
        let mut samples: Vec<String> = lead
            .starts
            .iter()
            .map(|s| format!("{s} {{query}}"))
            .collect();
        if lead.alone {
            samples.extend(lead.starts.iter().map(|s| (*s).to_owned()));
        }
        intents.push(json!({
            "name": lead.intent,
            "slots": [{ "name": "query", "type": "AMAZON.SearchQuery" }],
            "samples": samples,
        }));
    }
    let values: Vec<Value> = PHRASES
        .iter()
        .map(|p| json!({ "name": { "value": p } }))
        .collect();
    json!({
        "interactionModel": {
            "languageModel": {
                "invocationName": INVOCATION,
                "intents": intents,
                "types": [{ "name": "JobPhrase", "values": values }],
            },
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn intent(name: &str, slots: Value) -> Value {
        json!({ "type": "IntentRequest", "intent": { "name": name, "slots": slots } })
    }

    #[test]
    fn requests_become_the_sentence_said() {
        assert_eq!(heard(&json!({ "type": "LaunchRequest" })), Heard::Opening);
        assert_eq!(
            heard(&intent(
                "TalkIntent",
                json!({ "said": { "name": "said", "value": "jobs from the past hour" } })
            )),
            Heard::Said("jobs from the past hour".into())
        );
        assert_eq!(
            heard(&intent(
                "QueueIntent",
                json!({ "query": { "name": "query", "value": "number two" } })
            )),
            Heard::Said("queue number two".into())
        );
        assert_eq!(
            heard(&intent(
                "DoesIntent",
                json!({ "query": { "value": "number two sponsor visas" } })
            )),
            Heard::Said("does number two sponsor visas".into())
        );
        assert_eq!(
            heard(&intent("AnswerIntent", json!({}))),
            Heard::Said("answer".into())
        );
        assert_eq!(
            heard(&intent("AMAZON.StopIntent", json!({}))),
            Heard::Said("stop".into())
        );
        assert_eq!(
            heard(&intent("AMAZON.YesIntent", json!({}))),
            Heard::Said("yes".into())
        );
        assert_eq!(
            heard(&intent("AMAZON.FallbackIntent", json!({}))),
            Heard::Unclear
        );
        assert_eq!(heard(&intent("TalkIntent", json!({}))), Heard::Unclear);
        assert_eq!(heard(&intent("ShowIntent", json!({}))), Heard::Unclear);
        assert_eq!(
            heard(&json!({ "type": "Display.ElementSelected" })),
            Heard::Unclear
        );
    }

    #[test]
    fn what_alexa_hears_parses_like_siri() {
        use crate::speech::{Intent, Target, parse};
        let said = |name: &str, value: &str| match heard(&intent(
            name,
            json!({ "query": { "value": value }, "said": { "value": value } }),
        )) {
            Heard::Said(s) => s,
            other => panic!("{other:?}"),
        };
        assert_eq!(
            parse(&said("QueueIntent", "number one number two")),
            Intent::Queue(Target::Numbers(vec![1, 2]))
        );
        assert_eq!(parse(&said("WhatsIntent", "in my queue")), Intent::Status);
        assert_eq!(
            parse(&said("DetailsIntent", "number two")),
            Intent::Details(Target::Numbers(vec![2]))
        );
        assert!(matches!(
            parse(&said("ShowIntent", "rust jobs")),
            Intent::Show(_)
        ));
    }

    #[test]
    fn the_model_has_every_intent_the_skill_reads() {
        let model = interaction_model();
        let lm = &model["interactionModel"]["languageModel"];
        assert_eq!(lm["invocationName"], INVOCATION);
        let names: Vec<&str> = lm["intents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["name"].as_str().unwrap())
            .collect();
        for required in [
            "AMAZON.CancelIntent",
            "AMAZON.HelpIntent",
            "AMAZON.StopIntent",
            "AMAZON.NavigateHomeIntent",
            "AMAZON.FallbackIntent",
            TALK_INTENT,
        ] {
            assert!(names.contains(&required), "{required}");
        }
        for lead in LEADS {
            assert!(names.contains(&lead.intent), "{}", lead.intent);
        }
        // Alexa refuses a model with a sample twice, a SearchQuery slot
        // alone, or characters it doesn't allow.
        let mut seen = std::collections::HashSet::new();
        for i in lm["intents"].as_array().unwrap() {
            for s in i["samples"].as_array().unwrap() {
                let s = s.as_str().unwrap();
                assert!(seen.insert(s.to_lowercase()), "sample twice: {s}");
                assert!(
                    s.chars()
                        .all(|c| c.is_ascii_alphabetic() || " '{}".contains(c)),
                    "bad character in {s:?}"
                );
                if s.contains("{query}") {
                    assert_ne!(
                        s.trim(),
                        "{query}",
                        "a SearchQuery slot needs a carrier phrase"
                    );
                }
            }
        }
    }

    /// The copy the owner pastes into the developer console.
    const DOCS_MODEL: &str = "../../docs/alexa/interaction-model.json";

    #[test]
    fn the_docs_copy_of_the_model_is_current() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(DOCS_MODEL);
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(
            saved,
            interaction_model(),
            "docs/alexa/interaction-model.json is out of date: run \
             cargo test -p api --lib alexa::tests::write_the_docs_copy -- --ignored"
        );
    }

    #[test]
    #[ignore = "writes docs/alexa/interaction-model.json"]
    fn write_the_docs_copy() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(DOCS_MODEL);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut text = serde_json::to_string_pretty(&interaction_model()).unwrap();
        text.push('\n');
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn only_alexas_redirects_are_allowed() {
        let hosts = Settings::default().redirect_hosts;
        for ok in [
            "https://pitangui.amazon.com/api/skill/link/M2AAAAAAAAAAAA",
            "https://layla.amazon.com/api/skill/link/M2AAAAAAAAAAAA",
            "https://alexa.amazon.co.jp/api/skill/link/M2AAAAAAAAAAAA",
        ] {
            assert_eq!(redirect_ok(&hosts, ok).as_deref(), Some(ok));
        }
        for bad in [
            "http://pitangui.amazon.com/api/skill/link/M2AAAAAAAAAAAA",
            "https://evil.example/api/skill/link/M2AAAAAAAAAAAA",
            "https://pitangui.amazon.com.evil.example/api/skill/link/M2",
            "https://pitangui.amazon.com/other/path",
            "https://pitangui.amazon.com/api/skill/link/",
            "https://pitangui.amazon.com:8443/api/skill/link/M2AAAAAAAAAAAA",
            "https://user@pitangui.amazon.com/api/skill/link/M2AAAAAAAAAAAA",
            "https://pitangui.amazon.com/api/skill/link/M2#x",
            "",
        ] {
            assert_eq!(redirect_ok(&hosts, bad), None, "{bad}");
        }
    }

    #[test]
    fn link_codes_read_back_easily() {
        let code = new_link_code();
        assert_eq!(code.len(), 9);
        assert_eq!(&code[4..5], "-");
        assert_eq!(squash_code(&code).len(), LINK_CODE_LEN);
        assert!(
            squash_code(&code)
                .bytes()
                .all(|b| LINK_ALPHABET.contains(&b))
        );
        assert_eq!(squash_code(" abcd efgh "), "ABCDEFGH");
        assert_eq!(squash_code("abcd-efgh"), "ABCDEFGH");
    }

    #[test]
    fn token_requests_read_basic_auth_and_form_fields() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            format!("Basic {}", STANDARD.encode("job-board-alexa:s%3Acret"))
                .parse()
                .unwrap(),
        );
        let f = form(b"grant_type=authorization_code&code=abc&redirect_uri=https%3A%2F%2Fx");
        assert_eq!(f["grant_type"], "authorization_code");
        assert_eq!(f["redirect_uri"], "https://x");
        assert_eq!(
            client_credentials(&headers, &f),
            ("job-board-alexa".to_owned(), "s:cret".to_owned())
        );
        let f = form(b"client_id=a&client_secret=b%2Bc");
        assert_eq!(
            client_credentials(&HeaderMap::new(), &f),
            ("a".to_owned(), "b+c".to_owned())
        );
    }

    #[test]
    fn time_zones_become_offsets() {
        let winter: jiff::Timestamp = "2026-12-10T12:00:00Z".parse().unwrap();
        let summer: jiff::Timestamp = "2026-07-10T12:00:00Z".parse().unwrap();
        assert_eq!(offset_minutes("America/New_York", winter), Some(-300));
        assert_eq!(offset_minutes("America/New_York", summer), Some(-240));
        assert_eq!(offset_minutes("Asia/Kolkata", winter), Some(330));
        assert_eq!(offset_minutes("Not/AZone", winter), None);
    }

    #[test]
    fn answers_keep_listening_only_when_the_board_does() {
        let attrs = Map::new();
        let res = answer(&voice::say("Hi"), &attrs);
        assert_eq!(res.status(), StatusCode::OK);
        let res = answer(&voice::ended("Bye"), &attrs);
        assert_eq!(res.status(), StatusCode::OK);
    }
}
