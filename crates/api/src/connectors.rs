//! Connectors: outside accounts a user links to theirs. Gmail today: up to
//! `db::connectors::MAX_GMAIL` Google accounts per user, each read the same
//! way.
//!
//! Connecting (Alerts & Connectors -> Connect Gmail), OAuth 2.0
//! authorization code with PKCE plus OpenID Connect (`accounts::gmail`):
//! - `POST /api/me/connectors/gmail/start` (session + CSRF) makes the PKCE
//!   verifier, `state` and `nonce`, seals them with the user's id in an
//!   AES-GCM cookie (`__Host-jb_gmail`, HttpOnly, SameSite=Lax, 10 minutes)
//!   and returns Google's consent URL. Nothing is written to the database.
//!   `{ "account": id }` reconnects that account (Google is told its
//!   address); without it, a new one is added, refused at the cap.
//! - `GET /api/connectors/gmail/callback` is where Google sends the browser.
//!   The session cookie is SameSite=Strict, so it isn't sent on that
//!   cross-site redirect; the sealed cookie is what ties the callback to the
//!   browser and account that started it. `state` must match it (constant
//!   time), the code is traded with the verifier and the client secret, the
//!   ID token must carry the nonce and this client as audience, and the grant
//!   must include `gmail.readonly`. A Google account already connected (same
//!   `sub`) has its grant replaced; another one is added unless the user has
//!   reached the cap ("limit"). The cookie is cleared whatever happens, and
//!   the browser goes back to Settings with only a result word.
//! - `DELETE /api/me/connectors/gmail/{id}` revokes one account's grant at
//!   Google and deletes it; `DELETE /api/me/connectors/gmail` does that for
//!   all of them.
//!
//! Using it (the extension, bearer token): `POST /api/autofill/gmail/code`
//! and `/verify-link` read only this site's mail from the last 15 minutes in
//! every connected account, and answer the newest fitting code or Workday
//! verify link. The refresh tokens never leave the server; access tokens are
//! cached encrypted until a minute before they expire.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::gmail::{
    self, CodeShape, GmailClient, GmailError, MAX_AGE_MINUTES, Message, Pkce, SCOPE_GMAIL, Site,
};
use accounts::google::GoogleError;
use accounts::token::{ct_eq, new_nonce};

use crate::AppState;
use crate::auth::{Signed, rate_limit};
use crate::autofill::TokenUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{CookieSpec, JsonBody, cookie, parse_id, set_cookie};

pub const FLOW_SECONDS: i64 = 600;
/// Connect attempts per user per day.
pub const STARTS_PER_DAY: i64 = 20;
/// Gmail lookups per user per day (one lookup reads every connected account).
/// The extension asks every 1.5 s for the
/// first 45 s and every 4 s after that, for up to 3 minutes, while a code box
/// is open: at most about 65 per code, usually a handful (mail arrives in
/// seconds), and each lookup stops at the first fitting message.
pub const READS_PER_DAY: i64 = 2000;
/// Domains (and link hosts) one lookup may name for a page.
pub const MAX_DOMAINS: usize = 6;
/// Message ids the extension may say it already used.
pub const MAX_SKIP: usize = 50;
const CONNECTORS_PAGE: &str = "/alerts";

const NOT_CONNECTED: &str = "Connect Gmail in Alerts & Connectors on the job board to fill codes.";
const RECONNECT: &str = "Gmail access was removed. Reconnect it in Alerts & Connectors.";

fn at_cap() -> ApiError {
    ApiError::Conflict(format!(
        "You can connect up to {} Gmail accounts. Disconnect one first.",
        db::connectors::MAX_GMAIL
    ))
}

/// A connect in progress, sealed in the flow cookie.
#[derive(Serialize, Deserialize)]
struct Flow {
    state: String,
    verifier: String,
    nonce: String,
    /// Unix seconds.
    exp: i64,
}

/// The lasting part of a connection (encrypted `grant_data`).
#[derive(Serialize, Deserialize)]
struct Grant {
    sub: String,
    email: String,
    refresh_token: String,
}

/// The cached access token (encrypted `access_data`).
#[derive(Serialize, Deserialize)]
struct Access {
    token: String,
    /// Unix seconds.
    exp: i64,
}

fn flow_cookie_name(state: &AppState) -> &'static str {
    if state.config.secure_cookies {
        "__Host-jb_gmail"
    } else {
        "jb_gmail"
    }
}

fn flow_cookie(state: &AppState, value: &str, max_age: i64) -> String {
    set_cookie(CookieSpec {
        name: flow_cookie_name(state),
        value,
        max_age,
        http_only: true,
        secure: state.config.secure_cookies,
        // Lax: sent on Google's top-level redirect back, never on a
        // cross-site subrequest or form post.
        strict: false,
    })
}

fn client(state: &AppState) -> ApiResult<&GmailClient> {
    state
        .gmail
        .as_ref()
        .ok_or_else(|| ApiError::Unavailable("Gmail isn't set up on this server yet.".into()))
}

fn now() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

fn gmail_error(e: GmailError) -> ApiError {
    match e {
        GmailError::Revoked | GmailError::Unauthorized => ApiError::Conflict(RECONNECT.into()),
        GmailError::Unavailable(why) => {
            tracing::warn!("gmail: unavailable: {why}");
            ApiError::Unavailable("Couldn't reach Gmail. Try again shortly.".into())
        }
        GmailError::Refused(why) => {
            tracing::warn!("gmail: refused: {why}");
            ApiError::Unavailable(
                "Gmail refused the request. Reconnect it in Alerts & Connectors.".into(),
            )
        }
        GmailError::BadResponse => {
            tracing::warn!("gmail: bad response");
            ApiError::Unavailable("Gmail gave an unexpected answer. Try again shortly.".into())
        }
    }
}

// ---------------------------------------------------------------------------
// Alerts & Connectors (session)

/// Which Google account a stored connection is.
fn grant_of(
    state: &AppState,
    user_id: Uuid,
    row: &db::connectors::GmailConnection,
) -> ApiResult<Grant> {
    Ok(state
        .keyring()?
        .decrypt_json(Field::GmailGrant, &user_id, &row.grant_data)?)
}

/// `GET /api/me/connectors`: every connected Gmail account, oldest first.
pub async fn list(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    let available = state.gmail.is_some();
    let rows = match state.db.as_ref() {
        Some(pool) if available => db::connectors::gmail_connections(pool, signed.user.id).await?,
        _ => Vec::new(),
    };
    let mut accounts = Vec::with_capacity(rows.len());
    for row in &rows {
        let grant = grant_of(&state, signed.user.id, row)?;
        accounts.push(json!({
            "id": row.id,
            "email": grant.email,
            "scopes": row.scopes.split_whitespace().collect::<Vec<_>>(),
            "connectedAt": rfc3339(row.created_at),
            "lastUsedAt": row.last_used_at.map(rfc3339),
        }));
    }
    Ok(Json(json!({
        "gmail": {
            "available": available,
            "connected": !accounts.is_empty(),
            "max": db::connectors::MAX_GMAIL,
            "accounts": accounts,
        }
    })))
}

fn rfc3339(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

#[derive(Deserialize)]
pub struct StartBody {
    /// Reconnect this connection (its id) rather than add another account.
    #[serde(default)]
    account: Option<String>,
}

/// `POST /api/me/connectors/gmail/start` -> `{ url }`, Google's consent page.
pub async fn gmail_start(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<StartBody>,
) -> ApiResult<Response> {
    let gmail = client(&state)?;
    let keys = state.keyring()?;
    let rows = db::connectors::gmail_connections(state.pool()?, signed.user.id).await?;
    // Which address Google should offer first: the account being
    // reconnected; the user's own for the first one; none for another, so
    // Google lets them choose.
    let hint = match body.account.as_deref() {
        Some(raw) => {
            let id = parse_id(raw)?;
            let row = rows.iter().find(|r| r.id == id).ok_or(ApiError::NotFound)?;
            Some(grant_of(&state, signed.user.id, row)?.email)
        }
        None if rows.len() as i64 >= db::connectors::MAX_GMAIL => return Err(at_cap()),
        None if rows.is_empty() => Some(signed.user.email.clone()),
        None => None,
    };
    rate_limit(
        &state,
        &signed.user.id.to_string(),
        "gmail_connect",
        STARTS_PER_DAY,
        "Too many Gmail connect attempts today.",
    )
    .await?;
    let pkce = Pkce::new();
    let flow = Flow {
        state: new_nonce(),
        verifier: pkce.verifier,
        nonce: new_nonce(),
        exp: now() + FLOW_SECONDS,
    };
    let url = gmail.authorize_url(&flow.state, &flow.nonce, &pkce.challenge, hint.as_deref());
    let sealed = keys.encrypt_json(Field::GmailFlow, &signed.user.id, &flow);
    let value = format!("{}.{}", signed.user.id, URL_SAFE_NO_PAD.encode(sealed));
    Ok((
        [(
            header::SET_COOKIE,
            flow_cookie(&state, &value, FLOW_SECONDS),
        )],
        Json(json!({ "url": url })),
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct CallbackQuery {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

/// `GET /api/connectors/gmail/callback`: Google's redirect back. Always ends
/// in a redirect to Settings with `?gmail=<result>`.
pub async fn gmail_callback(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<CallbackQuery>,
) -> Response {
    let result = match finish(&state, &headers, &q).await {
        Ok(()) => "connected",
        Err(word) => word,
    };
    (
        StatusCode::SEE_OTHER,
        [
            (
                header::LOCATION,
                format!("{CONNECTORS_PAGE}?gmail={result}#connectors"),
            ),
            (header::SET_COOKIE, flow_cookie(&state, "", 0)),
            // The callback URL holds the code: never pass it on as a referrer.
            (header::REFERRER_POLICY, "no-referrer".to_owned()),
        ],
    )
        .into_response()
}

/// The callback's checks, in order. The error is the word Settings shows.
async fn finish(
    state: &AppState,
    headers: &HeaderMap,
    q: &CallbackQuery,
) -> Result<(), &'static str> {
    let (Ok(gmail), Ok(keys), Ok(pool)) = (client(state), state.keyring(), state.pool()) else {
        return Err("unavailable");
    };
    // 1. The sealed cookie: this browser started a connect, for this user.
    let raw = cookie(headers, flow_cookie_name(state)).ok_or("expired")?;
    let (user, sealed) = raw.split_once('.').ok_or("expired")?;
    let user_id = Uuid::parse_str(user).map_err(|_| "expired")?;
    let sealed = URL_SAFE_NO_PAD.decode(sealed).map_err(|_| "expired")?;
    // The user id is bound into the seal: a swapped id won't decrypt.
    let flow: Flow = keys
        .decrypt_json(Field::GmailFlow, &user_id, &sealed)
        .map_err(|_| "expired")?;
    if flow.exp < now() {
        return Err("expired");
    }
    // 2. `state` matches: the redirect answers this browser's own request.
    let returned = q.state.as_deref().unwrap_or("");
    if returned.is_empty() || !ct_eq(returned.as_bytes(), flow.state.as_bytes()) {
        return Err("state");
    }
    if let Some(err) = q.error.as_deref() {
        return Err(if err == "access_denied" {
            "denied"
        } else {
            "error"
        });
    }
    let code = q
        .code
        .as_deref()
        .filter(|c| !c.is_empty() && c.len() <= 2048)
        .ok_or("error")?;
    // 3. Trade the code (with the verifier and the secret).
    let grant = gmail.exchange(code, &flow.verifier).await.map_err(|e| {
        tracing::error!("gmail connect: exchange failed: {e}");
        "error"
    })?;
    // 4. The ID token: Google's signature, this client, this flow's nonce.
    let id_token = grant.id_token.as_deref().ok_or("error")?;
    let identity = state
        .gmail_ids
        .verify(id_token, &flow.nonce)
        .await
        .map_err(|e| {
            tracing::warn!(
                "gmail connect: id token: {}",
                match e {
                    GoogleError::NonceMismatch => "nonce mismatch".to_owned(),
                    other => other.to_string(),
                }
            );
            "error"
        })?;
    // 5. Only a grant that can read Gmail is worth keeping.
    let revoke_new = |token: String| {
        let gmail = gmail.clone();
        async move { gmail.revoke(&token).await.ok() }
    };
    if !grant.has_scope(SCOPE_GMAIL) {
        revoke_new(grant.access_token.clone()).await;
        return Err("scope");
    }
    let Some(refresh_token) = grant.refresh_token.clone() else {
        revoke_new(grant.access_token.clone()).await;
        return Err("error");
    };
    // The account must still exist (it may have been deleted meanwhile).
    match db::user_by_id(pool, user_id).await {
        Ok(Some(u)) if u.disabled_at.is_none() => {}
        _ => {
            revoke_new(refresh_token).await;
            return Err("error");
        }
    }
    // The same Google account connected before is replaced, not added again.
    let rows = db::connectors::gmail_connections(pool, user_id)
        .await
        .map_err(|_| "unavailable")?;
    let previous = rows.iter().find_map(|row| {
        let old = keys
            .decrypt_json::<Grant>(Field::GmailGrant, &user_id, &row.grant_data)
            .ok()?;
        (old.sub == identity.sub).then_some((row.id, old))
    });
    let stored = Grant {
        sub: identity.sub,
        email: identity.email,
        refresh_token,
    };
    let access = Access {
        token: grant.access_token.clone(),
        exp: now() + grant.expires_in.clamp(60, 3600) - 60,
    };
    let grant_data = keys.encrypt_json(Field::GmailGrant, &user_id, &stored);
    let access_data = keys.encrypt_json(Field::GmailAccess, &user_id, &access);
    let scopes = grant.scope.split_whitespace().collect::<Vec<_>>().join(" ");
    match previous {
        Some((id, old)) => {
            db::connectors::replace_gmail_connection(
                pool,
                user_id,
                id,
                &grant_data,
                &access_data,
                &scopes,
            )
            .await
            .map_err(|_| "unavailable")?;
            // Revoke the replaced grant unless Google reused it.
            if old.refresh_token != stored.refresh_token {
                gmail.revoke(&old.refresh_token).await.ok();
            }
        }
        None => {
            let added = db::connectors::add_gmail_connection(
                pool,
                user_id,
                &grant_data,
                &access_data,
                &scopes,
                db::connectors::MAX_GMAIL,
            )
            .await
            .map_err(|_| "unavailable")?;
            if added.is_none() {
                revoke_new(stored.refresh_token.clone()).await;
                return Err("limit");
            }
        }
    }
    db::audit(pool, Some(user_id), "gmail_connect").await.ok();
    Ok(())
}

/// `DELETE /api/me/connectors/gmail`: every connected account.
pub async fn gmail_disconnect(
    State(state): State<AppState>,
    signed: Signed,
) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    let user_id = signed.user.id;
    let rows = db::connectors::delete_gmail_connections(pool, user_id).await?;
    for row in &rows {
        revoke_row(&state, user_id, row).await;
    }
    if !rows.is_empty() {
        db::audit(pool, Some(user_id), "gmail_disconnect").await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/me/connectors/gmail/{id}`: one account; the others stay.
pub async fn gmail_disconnect_one(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&id)?;
    let pool = state.pool()?;
    let user_id = signed.user.id;
    let row = db::connectors::delete_gmail_connection(pool, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    revoke_row(&state, user_id, &row).await;
    db::audit(pool, Some(user_id), "gmail_disconnect").await?;
    Ok(Json(json!({ "ok": true })))
}

/// Revokes a deleted connection's grant at Google, best effort (deleting it
/// here already cut off this site's access).
pub async fn revoke_row(state: &AppState, user_id: Uuid, row: &db::connectors::GmailConnection) {
    let (Some(gmail), Ok(keys)) = (state.gmail.as_ref(), state.keyring()) else {
        return;
    };
    if let Ok(grant) = keys.decrypt_json::<Grant>(Field::GmailGrant, &user_id, &row.grant_data)
        && let Err(e) = gmail.revoke(&grant.refresh_token).await
    {
        tracing::warn!("gmail: revoke failed: {e}");
    }
}

/// For the account export: which Gmail accounts are connected, never tokens.
pub async fn export_json(state: &AppState, user_id: Uuid) -> ApiResult<Value> {
    let Some(pool) = state.db.as_ref() else {
        return Ok(json!([]));
    };
    // Not connected, or the table isn't there yet: an empty list.
    let rows = db::connectors::gmail_connections(pool, user_id)
        .await
        .unwrap_or_default();
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let grant = grant_of(state, user_id, row)?;
        out.push(json!({
            "email": grant.email,
            "scopes": row.scopes,
            "connectedAt": rfc3339(row.created_at),
        }));
    }
    Ok(Value::Array(out))
}

// ---------------------------------------------------------------------------
// The extension (bearer token)

/// A usable access token for one connection, refreshed when the cached one is
/// about to expire. A revoked grant is deleted, so Settings no longer lists
/// that account.
async fn access_token(
    state: &AppState,
    user_id: Uuid,
    row: &db::connectors::GmailConnection,
    force: bool,
) -> ApiResult<String> {
    let gmail = client(state)?;
    let keys = state.keyring()?;
    let pool = state.pool()?;
    if !force
        && let Some(data) = &row.access_data
        && let Ok(access) = keys.decrypt_json::<Access>(Field::GmailAccess, &user_id, data)
        && access.exp > now()
    {
        db::connectors::touch_gmail(pool, row.id).await.ok();
        return Ok(access.token);
    }
    let mut grant: Grant = keys.decrypt_json(Field::GmailGrant, &user_id, &row.grant_data)?;
    let fresh = match gmail.refresh(&grant.refresh_token).await {
        Ok(fresh) => fresh,
        Err(GmailError::Revoked) => {
            db::connectors::delete_gmail_connection(pool, user_id, row.id).await?;
            db::audit(pool, Some(user_id), "gmail_revoked").await.ok();
            return Err(ApiError::Conflict(RECONNECT.into()));
        }
        Err(e) => return Err(gmail_error(e)),
    };
    let rotated = fresh
        .refresh_token
        .clone()
        .filter(|t| *t != grant.refresh_token);
    let grant_data = rotated.map(|t| {
        grant.refresh_token = t;
        keys.encrypt_json(Field::GmailGrant, &user_id, &grant)
    });
    let access = Access {
        token: fresh.access_token,
        exp: now() + fresh.expires_in.clamp(60, 3600) - 60,
    };
    db::connectors::set_gmail_access(
        pool,
        row.id,
        &keys.encrypt_json(Field::GmailAccess, &user_id, &access),
        grant_data.as_deref(),
    )
    .await?;
    Ok(access.token)
}

/// This site's unused mail from the last 15 minutes, newest first. Workday
/// mail only from this company (`<tenant>@myworkday.com`).
/// Which company's mail: the Workday tenant, or the Greenhouse board slug
/// and the company name on the page.
/// Other sites: the domains its mail may come from (and the company, when
/// that domain sends for many employers).
struct For<'a> {
    tenant: &'a str,
    company: &'a str,
    domains: &'a [String],
}

/// What `pick` found in the newest fitting message of every connected
/// account: the newest of those, with its message id. Each account is read
/// the same way ([`newest_in`]). An account that fails is skipped while
/// another could be searched; when none could, the first error is returned.
async fn first<T>(
    state: &AppState,
    user_id: Uuid,
    site: Site,
    who: For<'_>,
    skip: &[String],
    pick: impl Fn(&Message) -> Option<T>,
) -> ApiResult<Option<(T, String)>> {
    let rows = db::connectors::gmail_connections(state.pool()?, user_id).await?;
    if rows.is_empty() {
        return Err(ApiError::Conflict(NOT_CONNECTED.into()));
    }
    let mut best: Option<(T, String, i64)> = None;
    let mut error = None;
    let mut searched = false;
    for row in &rows {
        match newest_in(state, user_id, row, site, &who, skip, &pick).await {
            Ok(found) => {
                searched = true;
                if let Some(found) = found
                    && best.as_ref().is_none_or(|b| found.2 > b.2)
                {
                    best = Some(found);
                }
            }
            Err(e) => {
                error.get_or_insert(e);
            }
        }
    }
    match (best, error) {
        (Some((value, id, _)), _) => Ok(Some((value, id))),
        (None, Some(e)) if !searched => Err(e),
        (None, _) => Ok(None),
    }
}

/// The first of this site's unused mail from the last 15 minutes in one
/// account, newest first, that `pick` finds something in, with when it
/// arrived. Stops there: a code is usually in the newest message, so most
/// lookups fetch one.
async fn newest_in<T>(
    state: &AppState,
    user_id: Uuid,
    row: &db::connectors::GmailConnection,
    site: Site,
    who: &For<'_>,
    skip: &[String],
    pick: &impl Fn(&Message) -> Option<T>,
) -> ApiResult<Option<(T, String, i64)>> {
    let gmail = client(state)?;
    let mut access = access_token(state, user_id, row, false).await?;
    let since = now() - MAX_AGE_MINUTES * 60;
    let query = match site {
        Site::Other => gmail::domain_query(who.domains, since),
        _ => site.query(since),
    };
    let ids = match gmail.search(&access, &query).await {
        Err(GmailError::Unauthorized) => {
            access = access_token(state, user_id, row, true).await?;
            gmail.search(&access, &query).await
        }
        other => other,
    }
    .map_err(gmail_error)?;
    let cutoff = (now() - MAX_AGE_MINUTES * 60) * 1000;
    for id in ids.iter().filter(|id| !skip.contains(id)) {
        let m = gmail.message(&access, id).await.map_err(gmail_error)?;
        if m.received_ms < cutoff {
            continue;
        }
        let ours = match site {
            Site::Workday => gmail::workday_sender(&m.from).as_deref() == Some(who.tenant),
            // One sender for every Greenhouse company: the mail must name ours.
            Site::Greenhouse => gmail::greenhouse_company_matches(&m, who.tenant, who.company),
            // Only the page's own domains; a shared system's mail must name the company.
            Site::Other => {
                gmail::from_domains(&m.from, who.domains) && gmail::company_named(&m, who.company)
            }
        };
        if !ours {
            continue;
        }
        if let Some(found) = pick(&m) {
            return Ok(Some((found, m.id, m.received_ms)));
        }
    }
    Ok(None)
}

/// The page's mail domains (or link hosts), checked: plain domains, no free
/// mail, at most `MAX_DOMAINS`.
fn parse_domains(raw: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for d in raw.iter().filter_map(|d| gmail::mail_domain(d)) {
        if !out.contains(&d) {
            out.push(d);
        }
        if out.len() == MAX_DOMAINS {
            break;
        }
    }
    out
}

fn parse_tenant(site: Site, tenant: Option<&str>) -> ApiResult<String> {
    let tenant = tenant.unwrap_or("").trim().to_ascii_lowercase();
    if site == Site::Workday
        && (tenant.is_empty()
            || tenant.len() > 64
            || !tenant
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    {
        return Err(ApiError::bad("Unknown Workday company."));
    }
    // A Greenhouse board slug is optional; anything odd is dropped.
    let plain = tenant.len() <= 64
        && tenant
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    Ok(if plain { tenant } else { String::new() })
}

/// The company name the page shows, as plain short text.
fn parse_company(company: Option<&str>) -> String {
    accounts::truncate_chars(&accounts::clean_line(company.unwrap_or("")), 100).to_owned()
}

fn parse_skip(skip: &[String]) -> Vec<String> {
    skip.iter()
        .filter(|id| gmail::is_message_id(id))
        .take(MAX_SKIP)
        .cloned()
        .collect()
}

async fn count_read(state: &AppState, user_id: Uuid) -> ApiResult<()> {
    rate_limit(
        state,
        &user_id.to_string(),
        "gmail_read",
        READS_PER_DAY,
        "Gmail was checked too often today. Enter the code yourself.",
    )
    .await
}

/// `GET /api/autofill/gmail`: whether codes can be read.
pub async fn ext_status(State(state): State<AppState>, who: TokenUser) -> ApiResult<Json<Value>> {
    if state.gmail.is_none() {
        return Ok(Json(json!({ "available": false, "connected": false })));
    }
    let rows = db::connectors::gmail_connections(state.pool()?, who.user.id).await?;
    let mut emails = Vec::with_capacity(rows.len());
    for row in &rows {
        emails.push(grant_of(&state, who.user.id, row)?.email);
    }
    // `email`: the first account, as before several could be connected.
    Ok(Json(json!({
        "available": true,
        "connected": !emails.is_empty(),
        "email": emails.first(),
        "emails": emails,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeBody {
    site: String,
    /// The Workday tenant, or the Greenhouse board slug.
    #[serde(default)]
    tenant: Option<String>,
    /// The company name on the page (Greenhouse, and other systems that
    /// send for many employers).
    #[serde(default)]
    company: Option<String>,
    /// `site: "other"`: the domains the page's mail may come from.
    #[serde(default)]
    domains: Vec<String>,
    #[serde(default)]
    length: Option<usize>,
    #[serde(default)]
    charset: Option<String>,
    /// Message ids already used on this browser.
    #[serde(default)]
    skip: Vec<String>,
}

/// `POST /api/autofill/gmail/code` -> `{ code, messageId }` (both null when
/// no fitting mail arrived yet).
pub async fn ext_code(
    State(state): State<AppState>,
    who: TokenUser,
    JsonBody(body): JsonBody<CodeBody>,
) -> ApiResult<Json<Value>> {
    let site = Site::parse(&body.site).ok_or_else(|| ApiError::bad("Unknown job site."))?;
    let tenant = parse_tenant(site, body.tenant.as_deref())?;
    let company = parse_company(body.company.as_deref());
    let domains = parse_domains(&body.domains);
    if site == Site::Other && domains.is_empty() {
        return Err(ApiError::bad("Unknown job site."));
    }
    let shape = CodeShape {
        length: body.length.filter(|l| (4..=10).contains(l)),
        digits_only: body.charset.as_deref() == Some("digits"),
    };
    client(&state)?;
    count_read(&state, who.user.id).await?;
    let mail_for = For {
        tenant: &tenant,
        company: &company,
        domains: &domains,
    };
    let found = first(
        &state,
        who.user.id,
        site,
        mail_for,
        &parse_skip(&body.skip),
        |m| gmail::pick_code(&m.text, shape),
    )
    .await?;
    Ok(Json(match found {
        Some((code, id)) => json!({ "code": code, "messageId": id }),
        None => json!({ "code": null, "messageId": null }),
    }))
}

#[derive(Deserialize)]
pub struct LinkBody {
    /// Workday: the company. Absent with `site: "other"`.
    #[serde(default)]
    tenant: String,
    #[serde(default)]
    site: Option<String>,
    /// `site: "other"`: where the mail may come from, where the link may go,
    /// and the company when the sender is a shared system.
    #[serde(default)]
    domains: Vec<String>,
    #[serde(default)]
    hosts: Vec<String>,
    #[serde(default)]
    company: Option<String>,
    #[serde(default)]
    skip: Vec<String>,
}

/// `POST /api/autofill/gmail/verify-link` -> `{ link, messageId }`: this
/// Workday company's own verification link, for the extension's worker to
/// open (the page never sees it).
pub async fn ext_verify_link(
    State(state): State<AppState>,
    who: TokenUser,
    JsonBody(body): JsonBody<LinkBody>,
) -> ApiResult<Json<Value>> {
    let skip = parse_skip(&body.skip);
    let found = if body.site.as_deref() == Some("other") {
        let domains = parse_domains(&body.domains);
        let hosts = parse_domains(&body.hosts);
        if domains.is_empty() || hosts.is_empty() {
            return Err(ApiError::bad("Unknown job site."));
        }
        let company = parse_company(body.company.as_deref());
        client(&state)?;
        count_read(&state, who.user.id).await?;
        let mail_for = For {
            tenant: "",
            company: &company,
            domains: &domains,
        };
        first(&state, who.user.id, Site::Other, mail_for, &skip, |m| {
            gmail::verify_link_on(&m.hrefs, &hosts)
        })
        .await?
    } else {
        let tenant = parse_tenant(Site::Workday, Some(&body.tenant))?;
        client(&state)?;
        count_read(&state, who.user.id).await?;
        let mail_for = For {
            tenant: &tenant,
            company: "",
            domains: &[],
        };
        first(&state, who.user.id, Site::Workday, mail_for, &skip, |m| {
            gmail::verify_link(&m.hrefs, &tenant)
        })
        .await?
    };
    Ok(Json(match found {
        Some((link, id)) => json!({ "link": link, "messageId": id }),
        None => json!({ "link": null, "messageId": null }),
    }))
}

// ---------------------------------------------------------------------------
// Muse (crates/api/src/muse.rs): the same lookups, by the application's address

/// What Muse asks the user's Gmail for.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Wanted {
    /// A one-time code to type.
    Code,
    /// The link that verifies the new account, to open.
    Link,
}

/// The base domain of a host (its last two labels), e.g. `ashbyhq.com` for
/// `jobs.ashbyhq.com`.
fn base_domain(host: &str) -> String {
    let labels: Vec<&str> = host.split('.').filter(|l| !l.is_empty()).collect();
    labels[labels.len().saturating_sub(2)..].join(".")
}

/// The newest unused code (or verification link) from the last 15 minutes
/// in the user's connected Gmail, sent by the site of `url` (a Workday
/// company's own mail, a Greenhouse board's, else the site's own domain,
/// naming `company` when that domain sends for many employers). `skip`:
/// message ids already used. `Ok(None)`: nothing has arrived yet.
pub async fn mail_for_application(
    state: &AppState,
    user_id: Uuid,
    url: &str,
    company: &str,
    wanted: Wanted,
    shape: CodeShape,
    skip: &[String],
) -> ApiResult<Option<(String, String)>> {
    let skip = parse_skip(skip);
    let company = parse_company(Some(company));
    let host = reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .ok_or_else(|| ApiError::bad("That job's address isn't a web address."))?;
    client(state)?;
    count_read(state, user_id).await?;
    if let Some(tenant) = gmail::workday_tenant(url) {
        let mail_for = For {
            tenant: &tenant,
            company: "",
            domains: &[],
        };
        return match wanted {
            Wanted::Code => {
                first(state, user_id, Site::Workday, mail_for, &skip, |m| {
                    gmail::pick_code(&m.text, shape)
                })
                .await
            }
            Wanted::Link => {
                first(state, user_id, Site::Workday, mail_for, &skip, |m| {
                    gmail::verify_link(&m.hrefs, &tenant)
                })
                .await
            }
        };
    }
    if wanted == Wanted::Code && (host == "greenhouse.io" || host.ends_with(".greenhouse.io")) {
        let board = reqwest::Url::parse(url)
            .ok()
            .and_then(|u| u.path_segments()?.next().map(str::to_owned))
            .unwrap_or_default();
        let tenant = parse_tenant(Site::Greenhouse, Some(&board))?;
        let mail_for = For {
            tenant: &tenant,
            company: &company,
            domains: &[],
        };
        return first(state, user_id, Site::Greenhouse, mail_for, &skip, |m| {
            gmail::pick_code(&m.text, shape)
        })
        .await;
    }
    let domains = parse_domains(&[base_domain(&host)]);
    if domains.is_empty() {
        return Err(ApiError::bad("Unknown job site."));
    }
    let mail_for = For {
        tenant: "",
        company: &company,
        domains: &domains,
    };
    match wanted {
        Wanted::Code => {
            first(state, user_id, Site::Other, mail_for, &skip, |m| {
                gmail::pick_code(&m.text, shape)
            })
            .await
        }
        Wanted::Link => {
            first(state, user_id, Site::Other, mail_for, &skip, |m| {
                gmail::verify_link_on(&m.hrefs, &domains)
            })
            .await
        }
    }
}

#[cfg(test)]
mod muse_mail_tests {
    use super::base_domain;

    #[test]
    fn base_domains() {
        assert_eq!(base_domain("jobs.ashbyhq.com"), "ashbyhq.com");
        assert_eq!(base_domain("careers.acme.com"), "acme.com");
        assert_eq!(base_domain("acme.com"), "acme.com");
    }
}
