//! `POST /api/agent/assist` (agent token): the apply agent's stuck-page
//! helper ([`accounts::assist`]). The agent sends a screenshot of the page it
//! is stuck on with the page's fields, errors and buttons; Gemini names one
//! next step (choose the choice meaning the user's own answer, press a
//! button that isn't a final Submit, or give up), checked before it goes
//! back.
//!
//! A Gemini Live model first (`GEMINI_LIVE_MODEL`, default `gemini-4-live`;
//! unlimited requests on the free tier), asked through a function call;
//! then a normal Gemini request with the image (`GEMINI_MODELS`).
//! `GEMINI_LIVE=false` skips Live. The screenshot is never stored.

use std::sync::LazyLock;
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use accounts::assist::{self, Step, Stuck};

use crate::AppState;
use crate::error::{ApiError, ApiResult};
use crate::http::JsonBody;
use crate::queue::{Actor, AgentUser};

/// Helper calls per user per day.
pub const ASSISTS_PER_DAY: i64 = 200;
/// The largest screenshot taken (a JPEG of the window).
pub const MAX_SHOT_BYTES: usize = 900 * 1024;
/// The request body: the screenshot in base64, and the page's JSON.
pub const MAX_BODY: usize = MAX_SHOT_BYTES * 4 / 3 + 128 * 1024;
const LIVE_TIME: Duration = Duration::from_secs(14);

static LIVE_MODEL: LazyLock<Option<String>> = LazyLock::new(|| {
    if std::env::var("GEMINI_LIVE").is_ok_and(|v| v.trim().eq_ignore_ascii_case("false")) {
        return None;
    }
    let model = std::env::var("GEMINI_LIVE_MODEL")
        .ok()
        .map(|m| m.trim().to_owned())
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| "gemini-4-live".to_owned());
    accounts::gemini::valid_model(&model).then_some(model)
});

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistBody {
    item_id: String,
    /// The page as a JPEG, base64.
    screenshot: String,
    #[serde(flatten)]
    page: Stuck,
}

pub async fn assist(
    State(state): State<AppState>,
    who: AgentUser,
    JsonBody(body): JsonBody<AssistBody>,
) -> ApiResult<Json<Value>> {
    let user_id = who.user.id;
    let Some(gemini) = state.gemini.clone() else {
        return Err(ApiError::Unavailable(
            "The stuck-page helper isn't set up on this board.".into(),
        ));
    };
    let id = Uuid::parse_str(body.item_id.trim()).map_err(|_| ApiError::NotFound)?;
    let pool = state.pool()?;
    db::queue::get_item(pool, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let shot = body.screenshot.trim();
    let bytes = STANDARD
        .decode(shot)
        .map_err(|_| ApiError::bad("Send the screenshot as a base64 JPEG."))?;
    if bytes.len() > MAX_SHOT_BYTES || !bytes.starts_with(&[0xFF, 0xD8]) {
        return Err(ApiError::bad("Send a JPEG screenshot under 900 KB."));
    }
    crate::auth::rate_limit(
        &state,
        &format!("user:{user_id}"),
        "assist",
        ASSISTS_PER_DAY,
        "The stuck-page helper has been used enough today. It goes on tomorrow.",
    )
    .await?;
    let page = assist::clean(body.page);
    let prompt = assist::prompt(&page);
    let started = Instant::now();
    let mut answered: Option<(String, Step)> = None;
    if let Some(model) = LIVE_MODEL.as_deref()
        && let Ok(args) = gemini
            .live_function_call(
                model,
                assist::RULES,
                &assist::live_tools(),
                shot,
                &prompt,
                assist::FUNCTION,
                LIVE_TIME,
            )
            .await
    {
        answered = Some((format!("live:{model}"), assist::check(&args, &page)));
    }
    if answered.is_none() {
        let settings = &state.config.drafts;
        let left = settings.budget.saturating_sub(started.elapsed());
        match gemini
            .generate_first("assist", &settings.models, left, |m| {
                assist::gemini_body(m, &prompt, shot)
            })
            .await
        {
            Ok((model, raw)) => {
                if let Some(step) = assist::parse_text(&raw, &page) {
                    answered = Some((model, step));
                }
            }
            Err(e) => tracing::warn!("assist: gemini: {e}"),
        }
    }
    let Some((model, step)) = answered else {
        return Err(ApiError::Unavailable(
            "The AI didn't answer this time. The job goes to you.".into(),
        ));
    };
    crate::queue::log(&state, user_id, id, Actor::Agent, "assist", None, None).await?;
    Ok(Json(json!({ "step": step, "model": model })))
}
