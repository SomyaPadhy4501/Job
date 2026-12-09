//! Which apply agent is working a queued item (migration 021): the runner on
//! the user's computer (`pc`) or Muse in the cloud (`muse`). A claim lasts
//! until `claimed_until`; one that runs out frees the item again.

use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

/// Who holds an item, while the claim lasts.
#[derive(Debug, Clone, PartialEq, Eq, FromRow)]
pub struct Claim {
    pub claimed_by: String,
    pub claimed_until: OffsetDateTime,
}

/// Claims a queued item for `worker` for `minutes`. Refused (None) while
/// the other worker's claim lasts, or when the item isn't queued; a
/// worker's own claim is renewed.
pub async fn claim(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    worker: &str,
    minutes: i64,
) -> Result<Option<OffsetDateTime>> {
    Ok(sqlx::query_scalar(
        "UPDATE apply_queue
            SET claimed_by = $3, claimed_until = now() + make_interval(mins => $4::INT)
          WHERE id = $1 AND user_id = $2 AND status = 'queued'
            AND (claimed_until IS NULL OR claimed_until < now() OR claimed_by = $3)
         RETURNING claimed_until",
    )
    .bind(id)
    .bind(user_id)
    .bind(worker)
    .bind(minutes as i32)
    .fetch_optional(db)
    .await?)
}

/// The oldest queued item nobody holds that has waited at least
/// `waited_minutes`, claimed for `worker` in the same statement (so two
/// calls never get the same item).
pub async fn claim_next(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    worker: &str,
    minutes: i64,
    waited_minutes: i64,
) -> Result<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        "UPDATE apply_queue
            SET claimed_by = $2, claimed_until = now() + make_interval(mins => $3::INT)
          WHERE id = (
            SELECT id FROM apply_queue
             WHERE user_id = $1 AND status = 'queued'
               AND (claimed_until IS NULL OR claimed_until < now())
               AND updated_at <= now() - make_interval(mins => $4::INT)
             ORDER BY updated_at, id
             LIMIT 1
             FOR UPDATE SKIP LOCKED
          )
         RETURNING id",
    )
    .bind(user_id)
    .bind(worker)
    .bind(minutes as i32)
    .bind(waited_minutes as i32)
    .fetch_optional(db)
    .await?)
}

/// The item's claim, while it lasts.
pub async fn holder(db: impl PgExecutor<'_>, user_id: Uuid, id: Uuid) -> Result<Option<Claim>> {
    Ok(sqlx::query_as(
        "SELECT claimed_by, claimed_until FROM apply_queue
          WHERE id = $1 AND user_id = $2 AND claimed_by IS NOT NULL
            AND claimed_until > now()",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(db)
    .await?)
}

/// Lets go of an item (`worker`'s claim only; None: whoever holds it).
pub async fn release(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    worker: Option<&str>,
) -> Result<bool> {
    let freed = sqlx::query(
        "UPDATE apply_queue SET claimed_by = NULL, claimed_until = NULL
          WHERE id = $1 AND user_id = $2 AND claimed_by IS NOT NULL
            AND ($3::TEXT IS NULL OR claimed_by = $3)",
    )
    .bind(id)
    .bind(user_id)
    .bind(worker)
    .execute(db)
    .await?
    .rows_affected();
    Ok(freed > 0)
}

/// The last time a token of `scope` was used (agent tokens are touched every
/// few minutes while the agent runs).
pub async fn last_seen(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    scope: &str,
) -> Result<Option<OffsetDateTime>> {
    Ok(sqlx::query_scalar(
        "SELECT MAX(last_used_at) FROM api_tokens
          WHERE user_id = $1 AND $2 = ANY (scopes) AND revoked_at IS NULL",
    )
    .bind(user_id)
    .bind(scope)
    .fetch_one(db)
    .await?)
}
