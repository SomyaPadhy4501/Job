//! Deleting resume files, the daily cleanup (Vercel Cron), and the owner's
//! usage page. (The owner's error page is `errors.rs`.)

use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde_json::{Value, json};

use crate::AppState;
use crate::error::ApiResult;
use crate::roles::Owner;

/// Deletes queued files. Each success clears its queue row; each failure is
/// counted and retried by the cleanup. Returns (deleted, failed).
pub async fn delete_objects(state: &AppState, keys: &[String]) -> (usize, usize) {
    let Ok(pool) = state.pool() else {
        return (0, keys.len());
    };
    let (mut deleted, mut failed) = (0, 0);
    for key in keys {
        match state.storage.delete(key).await {
            Ok(()) => {
                db::deletion_done(pool, key).await.ok();
                deleted += 1;
            }
            Err(e) => {
                db::deletion_failed(pool, key, &e.to_string()).await.ok();
                failed += 1;
            }
        }
    }
    (deleted, failed)
}

/// `GET /api/cron/cleanup`, called daily by Vercel Cron with
/// `Authorization: Bearer $CRON_SECRET`. Without a secret configured it
/// doesn't exist.
pub async fn cleanup(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    crate::alerts::require_cron(&state, &headers)?;
    let pool = state.pool()?;
    let sweep = db::sweep(pool).await?;
    let keys = db::pending_deletions(pool, None, 200).await?;
    let (deleted, failed) = delete_objects(&state, &keys).await;
    // Voice conversations (migration 017): not applied yet mustn't stop it.
    let voice = db::voice::delete_expired(pool).await.unwrap_or_else(|e| {
        tracing::error!("voice cleanup: {e:?}");
        0
    });
    // Resume matching (migration 011): its failure mustn't stop the sweep.
    let matching = crate::matching::cron(&state).await.unwrap_or_else(|e| {
        tracing::error!("match cron: {e:?}");
        json!({ "error": "failed" })
    });
    // Auto-apply summaries (migration 023) of finished applications: kept
    // 30 days, then deleted. Its failure mustn't stop the sweep either.
    let summaries = db::queue::drop_old_summaries(pool, 30)
        .await
        .unwrap_or_else(|e| {
            tracing::error!("summary sweep: {e:?}");
            0
        });
    // Alexa linking codes (migration 025) past their few minutes.
    let alexa_codes = db::alexa::delete_expired(pool).await.unwrap_or_else(|e| {
        tracing::error!("alexa cleanup: {e:?}");
        0
    });
    // AI resume scores (migration 024): kept 30 days.
    let ai_scores = db::ai_scores::drop_old(pool, 30).await.unwrap_or_else(|e| {
        tracing::error!("ai scores sweep: {e:?}");
        0
    });
    // Agent pairings (migration 027) nobody finished.
    let pairings = db::pairing::delete_expired(pool).await.unwrap_or_else(|e| {
        tracing::error!("pairing cleanup: {e:?}");
        0
    });
    // The owner's error log (migration 027): 30 days, at most 50k rows.
    let errors = db::errors::drop_old(pool, crate::errors::KEEP_DAYS, crate::errors::KEEP_ROWS)
        .await
        .unwrap_or_else(|e| {
            tracing::error!("error log sweep: {e:?}");
            0
        });
    Ok(Json(json!({
        "ok": true, "sweep": sweep, "filesDeleted": deleted, "filesFailed": failed,
        "matching": matching, "voiceSessions": voice, "summariesDeleted": summaries, "aiScoresDeleted": ai_scores,
        "alexaCodesDeleted": alexa_codes, "pairingsDeleted": pairings, "errorsDeleted": errors,
    })))
}

/// `GET /api/admin/usage`: counts only, no personal data. Owner only
/// (see `roles`).
pub async fn usage(State(state): State<AppState>, _owner: Owner) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    let usage = db::usage(pool).await?;
    // Each bucket against its own budget: new files go to the fallback one
    // once the main one's is used up.
    let (main_bytes, fallback_bytes) =
        db::resume_bytes_by_store(pool, accounts::storage::FALLBACK_PREFIX).await?;
    let c = &state.config;
    Ok(Json(json!({
        "usage": usage,
        "storage": state.storage.driver(),
        "fallbackStorage": state.storage.fallback_driver(),
        "signupsOpen": c.signups_open,
        "maxUsers": c.max_users,
        "storageBytes": main_bytes,
        "maxStorageBytes": c.max_storage_bytes,
        "fallbackBytes": fallback_bytes,
        "maxFallbackBytes": c.max_fallback_bytes,
    })))
}
