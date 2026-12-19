//! "Your story" (Profile page): the documents a user writes about themselves
//! (USER, SOUL, STORIES, NOTES), or pastes from ChatGPT or Claude, so AI
//! drafts can use their plans, voice and true stories.
//!
//! - `GET/PUT/DELETE /api/me/story` (session + CSRF).
//! - Read by `POST /api/autofill/draft` on the server; no extension route,
//!   so the extension never holds them.
//!
//! Stored encrypted (`Field::UserStory`), bound to the user id
//! (`migrations/014_user_stories.sql`). While that table is missing these
//! routes answer 503 and drafts go on without a story.

use axum::Json;
use axum::extract::State;
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::story::Story;

use crate::AppState;
use crate::auth::Signed;
use crate::error::{ApiError, ApiResult};
use crate::http::JsonBody;

fn rfc3339(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

/// The saved story and when it was saved, if any.
pub async fn load(state: &AppState, user_id: Uuid) -> ApiResult<Option<(Story, OffsetDateTime)>> {
    let Some(row) = db::story::story(state.pool()?, user_id).await? else {
        return Ok(None);
    };
    let story: Story =
        state
            .keyring()?
            .decrypt_json(Field::UserStory, &user_id, &row.story_data)?;
    Ok(Some((story, row.updated_at)))
}

/// For drafting: the story, or none when there isn't one or it can't be
/// read right now (a missing table never fails a draft).
pub async fn for_drafts(state: &AppState, user_id: Uuid) -> Option<Story> {
    match load(state, user_id).await {
        Ok(Some((story, _))) if !story.is_empty() => Some(story),
        Ok(_) => None,
        Err(e) => {
            tracing::error!("draft: story unavailable: {e:?}");
            None
        }
    }
}

fn view(saved: Option<(Story, OffsetDateTime)>) -> Value {
    match saved {
        Some((s, at)) => json!({
            "user": s.user,
            "soul": s.soul,
            "stories": s.stories,
            "notes": s.notes,
            "updatedAt": rfc3339(at),
        }),
        None => json!({ "user": "", "soul": "", "stories": "", "notes": "", "updatedAt": null }),
    }
}

/// `GET /api/me/story` -> `{ user, soul, stories, notes, updatedAt }`.
pub async fn show(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    Ok(Json(view(load(&state, signed.user.id).await?)))
}

/// `PUT /api/me/story` `{ user, soul, stories, notes }` -> the saved story.
/// Saving four empty documents deletes it.
pub async fn save(
    State(state): State<AppState>,
    signed: Signed,
    JsonBody(body): JsonBody<Story>,
) -> ApiResult<Json<Value>> {
    let user_id = signed.user.id;
    let story = body.cleaned().map_err(ApiError::bad)?;
    let pool = state.pool()?;
    if story.is_empty() {
        db::story::delete_story(pool, user_id).await?;
        return Ok(Json(view(None)));
    }
    let sealed = state
        .keyring()?
        .encrypt_json(Field::UserStory, &user_id, &story);
    let row = db::story::put_story(pool, user_id, &sealed).await?;
    db::audit(pool, Some(user_id), "story_set").await.ok();
    Ok(Json(view(Some((story, row.updated_at)))))
}

/// `DELETE /api/me/story` -> `{ ok: true }`.
pub async fn remove(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    if db::story::delete_story(pool, signed.user.id).await? {
        db::audit(pool, Some(signed.user.id), "story_delete")
            .await
            .ok();
    }
    Ok(Json(json!({ "ok": true })))
}

/// For the account export: the documents themselves (they're the user's own
/// writing).
pub async fn export_json(state: &AppState, user_id: Uuid) -> ApiResult<Value> {
    if state.db.is_none() {
        return Ok(Value::Null);
    }
    Ok(match load(state, user_id).await {
        Ok(Some(saved)) => view(Some(saved)),
        // None saved, or the table isn't there yet.
        Ok(None) | Err(ApiError::Unavailable(_)) => Value::Null,
        Err(e) => return Err(e),
    })
}
