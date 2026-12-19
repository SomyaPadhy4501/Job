//! Pairing the apply agent (`migrations/027_agent_pairings.sql`): a pending
//! pairing is a hashed short code (shown to the user) and a hashed secret
//! (kept by the installer). Approval records the user; the claim deletes the
//! row and says whose it was. No keys are stored here.

use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

pub async fn create(
    db: impl PgExecutor<'_>,
    secret_hash: &[u8; 32],
    code_hash: &[u8; 32],
    expires_at: OffsetDateTime,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO agent_pairings (secret_hash, code_hash, expires_at) VALUES ($1, $2, $3)",
    )
    .bind(&secret_hash[..])
    .bind(&code_hash[..])
    .bind(expires_at)
    .execute(db)
    .await?;
    Ok(())
}

/// Records `user_id` on a fresh, not yet approved pairing. False when the
/// code is unknown, expired or already approved.
pub async fn approve(db: impl PgExecutor<'_>, code_hash: &[u8; 32], user_id: Uuid) -> Result<bool> {
    Ok(sqlx::query(
        "UPDATE agent_pairings SET user_id = $2
         WHERE code_hash = $1 AND user_id IS NULL AND expires_at > now()",
    )
    .bind(&code_hash[..])
    .bind(user_id)
    .execute(db)
    .await?
    .rows_affected()
        == 1)
}

/// Where a pairing stands for the installer holding its secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Claim {
    /// Unknown or expired (an expired one is deleted).
    Gone,
    /// Not approved yet.
    Waiting,
    /// Approved by this user, whose account is active: the row is deleted,
    /// so this answer comes once.
    Approved(Uuid),
}

pub async fn claim(db: impl PgExecutor<'_> + Copy, secret_hash: &[u8; 32]) -> Result<Claim> {
    let taken: Option<(Uuid, bool)> = sqlx::query_as(
        "WITH gone AS (
           DELETE FROM agent_pairings
           WHERE secret_hash = $1 AND (user_id IS NOT NULL OR expires_at <= now())
           RETURNING user_id, expires_at
         )
         SELECT gone.user_id, (gone.expires_at > now() AND u.disabled_at IS NULL)
         FROM gone JOIN users u ON u.id = gone.user_id",
    )
    .bind(&secret_hash[..])
    .fetch_optional(db)
    .await?;
    if let Some((user_id, ok)) = taken {
        return Ok(if ok {
            Claim::Approved(user_id)
        } else {
            Claim::Gone
        });
    }
    let waiting: Option<bool> = sqlx::query_scalar(
        "SELECT true FROM agent_pairings WHERE secret_hash = $1 AND expires_at > now()",
    )
    .bind(&secret_hash[..])
    .fetch_optional(db)
    .await?;
    Ok(if waiting.is_some() {
        Claim::Waiting
    } else {
        Claim::Gone
    })
}

/// Housekeeping: pairings nobody finished.
pub async fn delete_expired(db: impl PgExecutor<'_>) -> Result<u64> {
    Ok(
        sqlx::query("DELETE FROM agent_pairings WHERE expires_at <= now()")
            .execute(db)
            .await?
            .rows_affected(),
    )
}
