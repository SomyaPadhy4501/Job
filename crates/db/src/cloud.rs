//! Per-user cloud auto-apply state (`migrations/029_cloud_apify.sql`).
//! Secrets (`agentToken`, `extensionToken`, `profileKey`) arrive and leave as
//! already-encrypted bytes bound to `Field::CloudAgent`.

use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

#[derive(Debug, Clone, FromRow)]
pub struct CloudAgent {
    pub user_id: Uuid,
    pub enabled: bool,
    pub secrets_enc: Option<Vec<u8>>,
    pub last_run_at: Option<OffsetDateTime>,
    pub last_run_id: Option<String>,
    pub last_error: Option<String>,
    pub updated_at: OffsetDateTime,
}

pub async fn get<'e>(db: impl PgExecutor<'e>, user_id: Uuid) -> Result<Option<CloudAgent>> {
    sqlx::query_as::<_, CloudAgent>(
        "SELECT user_id, enabled, secrets_enc, last_run_at, last_run_id, last_error, updated_at
           FROM cloud_agents WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await
    .map_err(Into::into)
}

pub async fn enable<'e>(
    db: impl PgExecutor<'e>,
    user_id: Uuid,
    secrets_enc: &[u8],
) -> Result<CloudAgent> {
    sqlx::query_as::<_, CloudAgent>(
        "INSERT INTO cloud_agents (user_id, enabled, secrets_enc, last_error, updated_at)
         VALUES ($1, true, $2, NULL, now())
         ON CONFLICT (user_id) DO UPDATE SET
           enabled = true,
           secrets_enc = EXCLUDED.secrets_enc,
           last_error = NULL,
           updated_at = now()
         RETURNING user_id, enabled, secrets_enc, last_run_at, last_run_id, last_error, updated_at",
    )
    .bind(user_id)
    .bind(secrets_enc)
    .fetch_one(db)
    .await
    .map_err(Into::into)
}

pub async fn disable<'e>(db: impl PgExecutor<'e>, user_id: Uuid) -> Result<()> {
    sqlx::query(
        "UPDATE cloud_agents
            SET enabled = false, secrets_enc = NULL, last_error = NULL, updated_at = now()
          WHERE user_id = $1",
    )
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn record_run<'e>(
    db: impl PgExecutor<'e>,
    user_id: Uuid,
    run_id: Option<&str>,
    error: Option<&str>,
) -> Result<()> {
    sqlx::query(
        "UPDATE cloud_agents
            SET last_run_at = CASE WHEN $2::text IS NOT NULL THEN now() ELSE last_run_at END,
                last_run_id = COALESCE($2, last_run_id),
                last_error = $3,
                updated_at = now()
          WHERE user_id = $1",
    )
    .bind(user_id)
    .bind(run_id)
    .bind(error)
    .execute(db)
    .await?;
    Ok(())
}
