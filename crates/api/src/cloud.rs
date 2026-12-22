//! Option A cloud auto-apply (Apify shared Actor, `agent/apify/`).
//!
//! Each user who enables Cloud auto-apply gets their own scoped `agent` +
//! `autofill` token pair and a random 32-byte `profileKey`, encrypted together
//! under `Field::CloudAgent` (`migrations/029_cloud_apify.sql`). When that
//! user queues a job, approves a summary, or retries, the board triggers an
//! isolated Apify Actor run carrying ONLY that user's credentials (marked
//! `isSecret: true` in `.actor/input_schema.json`). Nothing runs while idle.

use axum::Json;
use axum::extract::State;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::token::{hex, new_api_token, sha256};

use crate::AppState;
use crate::auth::{Signed, rate_limit};
use crate::error::{ApiError, ApiResult};

/// Token labels created for the user's cloud runner so disable/enable cleanly
/// revokes only cloud keys and leaves any PC agent untouched.
pub const CLOUD_AGENT_LABEL: &str = "Cloud agent (Apify)";
pub const CLOUD_BROWSER_LABEL: &str = "Cloud agent’s browser";
const TOKEN_DAYS: i64 = 180;
/// Minimum pause between automatic triggers for the same user (prevents
/// back-to-back runs when a user queues several jobs in a row).
const DEBOUNCE_SECONDS: i64 = 120;

#[derive(Debug, Clone)]
pub struct Settings {
    pub token: Option<String>,
    pub actor_id: Option<String>,
    pub portal_url: String,
    pub window_minutes: i64,
    pub runs_per_day: i64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            token: None,
            actor_id: None,
            portal_url: "https://job-two-xi.vercel.app".to_owned(),
            window_minutes: 15,
            runs_per_day: 30,
        }
    }
}

impl Settings {
    pub fn from_env() -> Self {
        let d = Self::default();
        let clean = |k: &str| {
            std::env::var(k)
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
        };
        let portal_url = clean("APIFY_PORTAL_URL")
            .or_else(|| clean("SITE_URL"))
            .unwrap_or(d.portal_url)
            .trim_end_matches('/')
            .to_owned();
        let window_minutes = std::env::var("APIFY_WINDOW_MINUTES")
            .ok()
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(d.window_minutes)
            .clamp(1, 45);
        let runs_per_day = std::env::var("APIFY_RUNS_PER_DAY")
            .ok()
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(d.runs_per_day)
            .clamp(1, 200);
        Self {
            token: clean("APIFY_TOKEN"),
            actor_id: clean("APIFY_ACTOR_ID"),
            portal_url,
            window_minutes,
            runs_per_day,
        }
    }

    pub fn available(&self) -> bool {
        self.token.is_some() && self.actor_id.is_some()
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudSecrets {
    agent_token: String,
    extension_token: String,
    profile_key: String,
}

fn is_cloud_key(t: &db::ApiToken) -> bool {
    (t.scopes.iter().any(|s| s == "agent") && t.label == CLOUD_AGENT_LABEL)
        || (t.scopes.iter().any(|s| s == "autofill") && t.label == CLOUD_BROWSER_LABEL)
}

fn user_key(user_id: Uuid) -> String {
    hex(&sha256(format!("jobboard-cloud:{user_id}").as_bytes()))[..16].to_owned()
}

fn random_profile_key() -> String {
    // 32 random bytes from two UUID v4 values' entropy? No — use ring/os random via Uuid v4 bytes x2.
    let mut key = [0u8; 32];
    key[..16].copy_from_slice(Uuid::new_v4().as_bytes());
    key[16..].copy_from_slice(Uuid::new_v4().as_bytes());
    STANDARD.encode(key)
}

fn view(available: bool, row: Option<&db::cloud::CloudAgent>) -> Value {
    let format_ts = |ts: OffsetDateTime| ts.format(&time::format_description::well_known::Rfc3339).ok();
    json!({
        "available": available,
        "enabled": row.is_some_and(|r| r.enabled),
        "lastRunAt": row.and_then(|r| r.last_run_at).and_then(format_ts),
        "lastError": row.and_then(|r| r.last_error.clone()),
    })
}

/// `GET /api/me/cloud-agent`
pub async fn show(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    let row = db::cloud::get(state.pool()?, signed.user.id).await?;
    Ok(Json(view(state.config.apify.available(), row.as_ref())))
}

/// `POST /api/me/cloud-agent` — enables Cloud auto-apply for the signed-in user.
/// Creates a dedicated scoped `agent` + `autofill` key pair (leaving any PC
/// agent untouched) and stores them encrypted with a random `profileKey`.
pub async fn enable(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    if !state.config.apify.available() {
        return Err(ApiError::Unavailable(
            "Cloud auto-apply isn’t configured on this board yet.".into(),
        ));
    }
    let pool = state.pool()?;
    let user_id = signed.user.id;
    let (old, others): (Vec<_>, Vec<_>) = db::list_tokens(pool, user_id)
        .await?
        .into_iter()
        .partition(is_cloud_key);
    if others.len() as i64 + 2 > state.config.max_tokens {
        return Err(ApiError::Forbidden(format!(
            "You have {} keys. Disconnect one in Settings, then turn on cloud auto-apply.",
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
        CLOUD_AGENT_LABEL,
        expires,
    )
    .await?;
    let extension = new_api_token();
    db::create_token(
        pool,
        user_id,
        &extension.hash,
        &extension.prefix,
        CLOUD_BROWSER_LABEL,
        expires,
    )
    .await?;
    // Keep the user's existing profileKey if they re-enable, else mint a fresh one.
    let existing_key = db::cloud::get(pool, user_id)
        .await?
        .and_then(|r| r.secrets_enc)
        .and_then(|enc| {
            state
                .keyring()
                .ok()?
                .decrypt_json::<CloudSecrets>(Field::CloudAgent, &user_id, &enc)
                .ok()
        })
        .map(|s| s.profile_key)
        .filter(|k| !k.is_empty())
        .unwrap_or_else(random_profile_key);

    let secrets = CloudSecrets {
        agent_token: agent.token,
        extension_token: extension.token,
        profile_key: existing_key,
    };
    let enc = state
        .keyring()?
        .encrypt_json(Field::CloudAgent, &user_id, &secrets);
    let row = db::cloud::enable(pool, user_id, &enc).await?;
    db::audit(pool, Some(user_id), "cloud_agent_enable").await?;
    trigger_if_enabled(&state, user_id);
    Ok(Json(view(true, Some(&row))))
}

/// `DELETE /api/me/cloud-agent` — disables Cloud auto-apply and revokes its keys.
pub async fn disable(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    let user_id = signed.user.id;
    let keys = db::list_tokens(pool, user_id).await?;
    for t in keys.into_iter().filter(is_cloud_key) {
        db::revoke_token(pool, user_id, t.id).await?;
    }
    db::cloud::disable(pool, user_id).await?;
    db::audit(pool, Some(user_id), "cloud_agent_disable").await?;
    Ok(Json(view(state.config.apify.available(), None)))
}

/// Best-effort non-blocking trigger when a user queues/approves/retries a job.
/// Never fails the caller's HTTP request.
pub fn trigger_if_enabled(state: &AppState, user_id: Uuid) {
    if !state.config.apify.available() {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        if let Err(e) = trigger_now(&state, user_id).await {
            eprintln!("cloud_agent trigger ({user_id}): {e}");
        }
    });
}

async fn trigger_now(state: &AppState, user_id: Uuid) -> Result<(), String> {
    let cfg = &state.config.apify;
    let (Some(apify_token), Some(actor_id)) = (cfg.token.as_deref(), cfg.actor_id.as_deref()) else {
        return Ok(());
    };
    let pool = state.pool().map_err(|e| format!("{e:?}"))?;
    let Some(row) = db::cloud::get(pool, user_id).await.map_err(|e| e.to_string())? else {
        return Ok(());
    };
    if !row.enabled {
        return Ok(());
    }
    if let Some(last) = row.last_run_at
        && (OffsetDateTime::now_utc() - last).whole_seconds() < DEBOUNCE_SECONDS
    {
        return Ok(());
    }
    let Some(enc) = row.secrets_enc.as_deref() else {
        let _ = db::cloud::record_run(pool, user_id, None, Some("Cloud agent keys missing; turn it off and back on.")).await;
        return Ok(());
    };
    let secrets: CloudSecrets = state
        .keyring()
        .map_err(|e| format!("{e:?}"))?
        .decrypt_json(Field::CloudAgent, &user_id, enc)
        .map_err(|e| e.to_string())?;
    if rate_limit(
        state,
        &format!("user:{user_id}"),
        "cloud_agent_runs",
        cfg.runs_per_day,
        "Cloud auto-apply has run enough times today.",
    )
    .await
    .is_err()
    {
        let _ = db::cloud::record_run(pool, user_id, None, Some("Daily cloud run limit reached; tries again tomorrow.")).await;
        return Ok(());
    }

    let ukey = user_key(user_id);
    let url = format!("https://api.apify.com/v2/acts/{actor_id}/runs");
    let body = json!({
        "portalUrl": cfg.portal_url,
        "userKey": ukey,
        "agentToken": secrets.agent_token,
        "extensionToken": secrets.extension_token,
        "profileKey": secrets.profile_key,
        "storeName": format!("jobboard-p-{ukey}"),
        "windowMinutes": cfg.window_minutes,
        "accounts": true,
        "drafts": true,
    });
    let res = state
        .http
        .post(&url)
        .bearer_auth(apify_token)
        .json(&body)
        .send()
        .await;
    match res {
        Ok(r) if r.status().is_success() => {
            let run_id = r
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v["data"]["id"].as_str().map(str::to_owned));
            let _ = db::cloud::record_run(pool, user_id, run_id.as_deref(), None).await;
        }
        Ok(r) => {
            let status = r.status();
            let msg = format!("Cloud runner couldn’t start (HTTP {status}).");
            let _ = db::cloud::record_run(pool, user_id, None, Some(&msg)).await;
        }
        Err(_) => {
            let _ = db::cloud::record_run(pool, user_id, None, Some("Couldn’t reach Apify to start a run.")).await;
        }
    }
    Ok(())
}
