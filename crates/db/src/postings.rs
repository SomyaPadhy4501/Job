//! The job description kept with a queued link that isn't on the board
//! (`migrations/032_queue_postings.sql`). Encrypted by the caller.

use sqlx::postgres::PgExecutor;
use uuid::Uuid;

use crate::Result;

/// Keeps it with the user's queue item, in place of an earlier one. Nothing
/// happens for an item that isn't theirs.
pub async fn put(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    queue_id: Uuid,
    posting_data: &[u8],
) -> Result<()> {
    sqlx::query(
        "INSERT INTO queue_postings (queue_id, user_id, posting_data)
         SELECT id, user_id, $3 FROM apply_queue WHERE id = $1 AND user_id = $2
         ON CONFLICT (queue_id) DO UPDATE SET posting_data = EXCLUDED.posting_data, updated_at = now()",
    )
    .bind(queue_id)
    .bind(user_id)
    .bind(posting_data)
    .execute(db)
    .await?;
    Ok(())
}

/// One item's, only if it's the user's.
pub async fn get(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    queue_id: Uuid,
) -> Result<Option<Vec<u8>>> {
    Ok(sqlx::query_scalar(
        "SELECT posting_data FROM queue_postings WHERE queue_id = $1 AND user_id = $2",
    )
    .bind(queue_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?)
}

/// Every one of the user's (the account export).
pub async fn all(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Vec<(Uuid, Vec<u8>)>> {
    Ok(
        sqlx::query_as("SELECT queue_id, posting_data FROM queue_postings WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(db)
            .await?,
    )
}
