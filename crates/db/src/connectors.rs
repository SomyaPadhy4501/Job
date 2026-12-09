//! Connected accounts (`migrations/009_gmail_connections.sql`,
//! `019_gmail_accounts.sql`): a user's read-only Gmail grants, one row per
//! Google account, at most [`MAX_GMAIL`]. Each grant and its cached access
//! token are stored encrypted; only the scopes and dates are in the clear.

use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

/// Gmail accounts one user may connect.
pub const MAX_GMAIL: i64 = 5;

#[derive(Debug, Clone, FromRow)]
pub struct GmailConnection {
    pub id: Uuid,
    pub user_id: Uuid,
    /// Encrypted: the Google account and refresh token.
    pub grant_data: Vec<u8>,
    /// Encrypted: the cached access token and its expiry.
    pub access_data: Option<Vec<u8>>,
    pub scopes: String,
    pub created_at: OffsetDateTime,
    pub last_used_at: Option<OffsetDateTime>,
}

const COLUMNS: &str = "id, user_id, grant_data, access_data, scopes, created_at, last_used_at";

/// The user's connections, oldest first.
pub async fn gmail_connections(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
) -> Result<Vec<GmailConnection>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM gmail_connections WHERE user_id = $1 ORDER BY created_at, id"
    ))
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

/// Saves a grant for a Google account the user hasn't connected yet, unless
/// they already have `max`. The new row's id, or `None` at the cap.
pub async fn add_gmail_connection(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    grant_data: &[u8],
    access_data: &[u8],
    scopes: &str,
    max: i64,
) -> Result<Option<Uuid>> {
    Ok(sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO gmail_connections (user_id, grant_data, access_data, scopes)
         SELECT $1::uuid, $2::bytea, $3::bytea, $4::text
         WHERE (SELECT COUNT(*) FROM gmail_connections WHERE user_id = $1::uuid) < $5::bigint
         RETURNING id",
    )
    .bind(user_id)
    .bind(grant_data)
    .bind(access_data)
    .bind(scopes)
    .bind(max)
    .fetch_optional(db)
    .await?)
}

/// Replaces one connection's grant (a reconnect of the same Google account)
/// and its cached token.
pub async fn replace_gmail_connection(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    grant_data: &[u8],
    access_data: &[u8],
    scopes: &str,
) -> Result<()> {
    sqlx::query(
        "UPDATE gmail_connections SET grant_data = $3, access_data = $4, scopes = $5,
           created_at = now(), last_used_at = NULL
         WHERE user_id = $1 AND id = $2",
    )
    .bind(user_id)
    .bind(id)
    .bind(grant_data)
    .bind(access_data)
    .bind(scopes)
    .execute(db)
    .await?;
    Ok(())
}

/// Caches a fresh access token; `grant_data` too when Google rotated the
/// refresh token. Marks the connection used.
pub async fn set_gmail_access(
    db: impl PgExecutor<'_>,
    id: Uuid,
    access_data: &[u8],
    grant_data: Option<&[u8]>,
) -> Result<()> {
    sqlx::query(
        "UPDATE gmail_connections SET access_data = $2, grant_data = COALESCE($3, grant_data),
           last_used_at = now() WHERE id = $1",
    )
    .bind(id)
    .bind(access_data)
    .bind(grant_data)
    .execute(db)
    .await?;
    Ok(())
}

/// Marks the connection used, at most once a minute.
pub async fn touch_gmail(db: impl PgExecutor<'_>, id: Uuid) -> Result<()> {
    sqlx::query(
        "UPDATE gmail_connections SET last_used_at = now()
         WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')",
    )
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

/// Removes one of the user's connections and returns it, so its grant can be
/// revoked.
pub async fn delete_gmail_connection(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
) -> Result<Option<GmailConnection>> {
    Ok(sqlx::query_as(&format!(
        "DELETE FROM gmail_connections WHERE user_id = $1 AND id = $2 RETURNING {COLUMNS}"
    ))
    .bind(user_id)
    .bind(id)
    .fetch_optional(db)
    .await?)
}

/// Removes all of the user's connections and returns them.
pub async fn delete_gmail_connections(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
) -> Result<Vec<GmailConnection>> {
    Ok(sqlx::query_as(&format!(
        "DELETE FROM gmail_connections WHERE user_id = $1 RETURNING {COLUMNS}"
    ))
    .bind(user_id)
    .fetch_all(db)
    .await?)
}
