//! Pairing the apply agent with the board, so its install command carries no
//! keys (migration 027). The installer asks for a pairing and gets a short
//! code (for the user's eyes) and a long secret (its own). The signed-in user
//! approves the code on the Auto-apply page; the installer then trades its
//! secret, once, for the agent's two keys: its own (scope `agent`) and one for
//! the extension in its browser (an autofill key named `AGENT_BROWSER`, as the
//! page names it). The agent's older keys are turned off, as when the page
//! made keys itself. Only hashes of the code and the secret are stored, and no
//! key is stored at all: they're made at claim time.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use serde_json::{Value, json};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use accounts::token::{new_api_token, random_bytes, sha256};
use db::pairing::Claim;

use crate::AppState;
use crate::account::TOKEN_DAYS;
use crate::auth::{Signed, ip_subject, rate_limit};
use crate::error::{ApiError, ApiResult};
use crate::http::JsonBody;

/// How long a pairing waits. The installer pairs first, installs (a minute
/// or two), then collects the keys, so the user can approve meanwhile.
pub const PAIR_MINUTES: i64 = 15;
/// The extension key's label: `web/src/connections.js` `AGENT_BROWSER`.
pub const AGENT_BROWSER: &str = "Apply agent\u{2019}s browser";
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LEN: usize = 8;
/// A secret is 32 random bytes, base64url without padding.
const SECRET_LEN: usize = 43;
/// Pairings one address may start a day.
const PAIRS_PER_DAY: i64 = 20;
/// Claims one address may make a day: polling every 3 s for 15 minutes is
/// 300 per pairing.
const CLAIMS_PER_DAY: i64 = 1500;
/// Codes one user may try to approve a day.
const APPROVALS_PER_DAY: i64 = 20;

/// "ABCD-EFGH": 8 characters, about 40 bits, good for 15 minutes; guessing
/// one needs a signed-in account and gets 20 tries a day.
fn new_code() -> String {
    let bytes = random_bytes::<CODE_LEN>();
    let chars: String = bytes
        .iter()
        .map(|b| CODE_ALPHABET[usize::from(*b) % CODE_ALPHABET.len()] as char)
        .collect();
    format!("{}-{}", &chars[..4], &chars[4..])
}

/// A code as it's stored: upper case, letters and digits only.
fn squash(typed: &str) -> String {
    typed
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// `POST /api/agent/pair`: the installer asks (no sign-in, no key).
pub async fn start(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<(StatusCode, Json<Value>)> {
    rate_limit(
        &state,
        &ip_subject(&state, &headers),
        "agent_pair",
        PAIRS_PER_DAY,
        "Too many pairings from this network today. Try again tomorrow.",
    )
    .await?;
    let code = new_code();
    let secret = URL_SAFE_NO_PAD.encode(random_bytes::<32>());
    db::pairing::create(
        state.pool()?,
        &sha256(secret.as_bytes()),
        &sha256(squash(&code).as_bytes()),
        OffsetDateTime::now_utc() + Duration::minutes(PAIR_MINUTES),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "code": code, "secret": secret, "minutes": PAIR_MINUTES })),
    ))
}

#[derive(Deserialize, Default)]
pub struct ApproveBody {
    #[serde(default)]
    code: String,
}

/// `POST /api/me/agent-pair`: the signed-in user approves the code the
/// installer opened the Auto-apply page with (`?pair=`). Like making keys,
/// it needs a recent sign-in.
pub async fn approve(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<ApproveBody>,
) -> ApiResult<Json<Value>> {
    signed.require_recent()?;
    let user_id = signed.user.id;
    rate_limit(
        &state,
        &format!("user:{user_id}"),
        "agent_pair_approve",
        APPROVALS_PER_DAY,
        "That's a lot of codes for one day. Try again tomorrow.",
    )
    .await?;
    let code = squash(&body.code);
    let pool = state.pool()?;
    if code.len() != CODE_LEN
        || !db::pairing::approve(pool, &sha256(code.as_bytes()), user_id).await?
    {
        return Err(ApiError::bad(
            "That code has expired or was already used. Run the install command again.",
        ));
    }
    db::audit(pool, Some(user_id), "agent_pair_approve").await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize, Default)]
pub struct ClaimBody {
    #[serde(default)]
    secret: String,
}

/// `POST /api/agent/pair/claim`: the installer, with its secret. 202 while
/// the user hasn't approved; 200, once, with both keys; 404 when unknown or
/// expired.
pub async fn claim(
    State(state): State<AppState>,
    headers: HeaderMap,
    JsonBody(body): JsonBody<ClaimBody>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    rate_limit(
        &state,
        &ip_subject(&state, &headers),
        "agent_pair_claim",
        CLAIMS_PER_DAY,
        "Too many tries from this network today. Try again tomorrow.",
    )
    .await?;
    if body.secret.len() != SECRET_LEN {
        return Err(ApiError::NotFound);
    }
    match db::pairing::claim(state.pool()?, &sha256(body.secret.as_bytes())).await? {
        Claim::Gone => Err(ApiError::NotFound),
        Claim::Waiting => Ok((StatusCode::ACCEPTED, Json(json!({ "waiting": true })))),
        Claim::Approved(user_id) => Ok((StatusCode::OK, Json(agent_keys(&state, user_id).await?))),
    }
}

fn agent_key(t: &db::ApiToken) -> bool {
    t.scopes.iter().any(|s| s == "agent")
        || (t.scopes.iter().any(|s| s == "autofill") && t.label == AGENT_BROWSER)
}

/// The agent's two keys for `user_id`. Its older ones are turned off, so
/// pairing again never piles them up, but only once there's room for the new
/// pair: a refused pairing leaves the agent that runs now as it is.
async fn agent_keys(state: &AppState, user_id: Uuid) -> ApiResult<Value> {
    let pool = state.pool()?;
    let (old, others): (Vec<_>, Vec<_>) = db::list_tokens(pool, user_id)
        .await?
        .into_iter()
        .partition(agent_key);
    if others.len() as i64 + 2 > state.config.max_tokens {
        return Err(ApiError::Forbidden(format!(
            "You have {} keys. Disconnect one in Settings, then run the install command again.",
            state.config.max_tokens
        )));
    }
    for t in old {
        db::revoke_token(pool, user_id, t.id).await?;
    }
    let expires = Some(OffsetDateTime::now_utc() + Duration::days(TOKEN_DAYS));
    let agent = new_api_token();
    db::queue::create_agent_token(
        pool,
        user_id,
        &agent.hash,
        &agent.prefix,
        "Apply agent",
        expires,
    )
    .await?;
    let extension = new_api_token();
    db::create_token(
        pool,
        user_id,
        &extension.hash,
        &extension.prefix,
        AGENT_BROWSER,
        expires,
    )
    .await?;
    db::audit(pool, Some(user_id), "agent_pair").await?;
    Ok(json!({ "agent": agent.token, "extension": extension.token }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_read_easily_and_store_squashed() {
        let code = new_code();
        assert_eq!(code.len(), CODE_LEN + 1);
        assert_eq!(&code[4..5], "-");
        assert!(squash(&code).bytes().all(|b| CODE_ALPHABET.contains(&b)));
        assert_eq!(squash(" abcd-efgh "), "ABCDEFGH");
        assert_eq!(
            URL_SAFE_NO_PAD.encode(random_bytes::<32>()).len(),
            SECRET_LEN
        );
    }
}
