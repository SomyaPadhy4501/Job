//! Alexa account linking (`migrations/025_alexa.sql`): single-use codes and
//! the linked Alexa accounts. Only hashes of codes and refresh tokens are
//! stored; the access token is an `api_tokens` row with scope 'alexa'.

use serde::Serialize;
use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{Result, Tx};

/// What a code is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodeKind {
    /// The authorization code Amazon trades for tokens.
    Grant,
    /// A code typed on the linking page instead of signing in there.
    Link,
}

impl CodeKind {
    fn as_str(self) -> &'static str {
        match self {
            CodeKind::Grant => "grant",
            CodeKind::Link => "link",
        }
    }
}

/// A code taken (used up): whose it was and the redirect it was made for.
#[derive(Debug, Clone, FromRow)]
pub struct TakenCode {
    pub user_id: Uuid,
    pub redirect_uri: String,
}

pub async fn create_code(
    db: impl PgExecutor<'_>,
    hash: &[u8; 32],
    kind: CodeKind,
    user_id: Uuid,
    redirect_uri: &str,
    expires_at: OffsetDateTime,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO alexa_codes (code_hash, kind, user_id, redirect_uri, expires_at)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(&hash[..])
    .bind(kind.as_str())
    .bind(user_id)
    .bind(redirect_uri)
    .bind(expires_at)
    .execute(db)
    .await?;
    Ok(())
}

/// Uses up a code: it's deleted whether or not it's still fresh, so a code
/// works once at most. `None` when it's unknown, of another kind, expired or
/// its user is disabled.
pub async fn take_code(
    db: impl PgExecutor<'_>,
    hash: &[u8; 32],
    kind: CodeKind,
) -> Result<Option<TakenCode>> {
    Ok(sqlx::query_as(
        "WITH gone AS (
           DELETE FROM alexa_codes WHERE code_hash = $1 AND kind = $2
           RETURNING user_id, redirect_uri, expires_at
         )
         SELECT gone.user_id, gone.redirect_uri FROM gone
         JOIN users u ON u.id = gone.user_id
         WHERE gone.expires_at > now() AND u.disabled_at IS NULL",
    )
    .bind(&hash[..])
    .bind(kind.as_str())
    .fetch_optional(db)
    .await?)
}

/// Link codes a user made that are still waiting, so a new one replaces them.
pub async fn drop_link_codes(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<()> {
    sqlx::query("DELETE FROM alexa_codes WHERE user_id = $1 AND kind = 'link'")
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

/// One linked Alexa account, as the Alexa page lists it.
#[derive(Debug, Clone, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    pub last_used_at: Option<OffsetDateTime>,
}

/// The user's links whose access token wasn't revoked.
pub async fn list_links(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Vec<Link>> {
    Ok(sqlx::query_as(
        "SELECT l.id, l.created_at, t.last_used_at FROM alexa_links l
         JOIN api_tokens t ON t.id = l.token_id
         WHERE l.user_id = $1 AND t.revoked_at IS NULL
         ORDER BY l.created_at DESC",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

pub async fn create_link(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    token_id: Uuid,
    refresh_hash: &[u8; 32],
) -> Result<Uuid> {
    Ok(sqlx::query_scalar(
        "INSERT INTO alexa_links (user_id, token_id, refresh_hash) VALUES ($1, $2, $3)
         RETURNING id",
    )
    .bind(user_id)
    .bind(token_id)
    .bind(&refresh_hash[..])
    .fetch_one(db)
    .await?)
}

/// A link found by a refresh token (the current one or the one before).
#[derive(Debug, Clone, FromRow)]
pub struct Refreshing {
    pub id: Uuid,
    pub user_id: Uuid,
    pub token_id: Option<Uuid>,
    /// The refresh token's hash to keep as the one before the new one.
    pub keep_as_prev: Vec<u8>,
}

/// The link a refresh token belongs to, locked for the refresh; `None` when
/// it's unknown, its access token was revoked (unlinked in Settings) or its
/// user is disabled. Such a dead link is deleted.
pub async fn refreshing(tx: &mut Tx<'_>, refresh_hash: &[u8; 32]) -> Result<Option<Refreshing>> {
    #[derive(FromRow)]
    struct Row {
        id: Uuid,
        user_id: Uuid,
        token_id: Option<Uuid>,
        refresh_hash: Vec<u8>,
        prev_refresh_hash: Option<Vec<u8>>,
        alive: bool,
    }
    let row: Option<Row> = sqlx::query_as(
        "SELECT l.id, l.user_id, l.token_id, l.refresh_hash, l.prev_refresh_hash,
                (t.id IS NOT NULL AND t.revoked_at IS NULL AND u.disabled_at IS NULL) AS alive
         FROM alexa_links l
         JOIN users u ON u.id = l.user_id
         LEFT JOIN api_tokens t ON t.id = l.token_id
         WHERE l.refresh_hash = $1 OR l.prev_refresh_hash = $1
         FOR UPDATE OF l",
    )
    .bind(&refresh_hash[..])
    .fetch_optional(&mut **tx)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    if !row.alive {
        sqlx::query("DELETE FROM alexa_links WHERE id = $1")
            .bind(row.id)
            .execute(&mut **tx)
            .await?;
        return Ok(None);
    }
    // A retried refresh (with the one before) keeps the one before as it was.
    let keep_as_prev = if row.refresh_hash == refresh_hash[..] {
        row.refresh_hash
    } else {
        row.prev_refresh_hash.unwrap_or_default()
    };
    Ok(Some(Refreshing {
        id: row.id,
        user_id: row.user_id,
        token_id: row.token_id,
        keep_as_prev,
    }))
}

/// Puts a renewed access token and refresh token on a link.
pub async fn renew_link(
    tx: &mut Tx<'_>,
    id: Uuid,
    token_id: Uuid,
    refresh_hash: &[u8; 32],
    prev_refresh_hash: &[u8],
) -> Result<()> {
    sqlx::query(
        "UPDATE alexa_links SET token_id = $2, refresh_hash = $3, prev_refresh_hash = $4,
           refreshed_at = now()
         WHERE id = $1",
    )
    .bind(id)
    .bind(token_id)
    .bind(&refresh_hash[..])
    .bind((!prev_refresh_hash.is_empty()).then_some(prev_refresh_hash))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Ends a link: its access token is revoked and the row deleted. `false`
/// when the user has no such link.
pub async fn unlink(db: &sqlx::PgPool, user_id: Uuid, id: Uuid) -> Result<bool> {
    let mut tx = db.begin().await?;
    let token: Option<Option<Uuid>> = sqlx::query_scalar(
        "DELETE FROM alexa_links WHERE id = $1 AND user_id = $2 RETURNING token_id",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(token) = token else {
        return Ok(false);
    };
    if let Some(token) = token {
        sqlx::query(
            "UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL",
        )
        .bind(token)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(true)
}

/// Expired codes, for the daily cleanup.
pub async fn delete_expired(db: impl PgExecutor<'_>) -> Result<u64> {
    Ok(
        sqlx::query("DELETE FROM alexa_codes WHERE expires_at < now()")
            .execute(db)
            .await?
            .rows_affected(),
    )
}
