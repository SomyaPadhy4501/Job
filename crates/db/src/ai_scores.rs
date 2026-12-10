//! AI resume scores (`migrations/024_ai_resume_scores.sql`): one row per user
//! and job, the scores encrypted by the API. Every query takes the user's id.

use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

#[derive(Debug, Clone, FromRow)]
pub struct AiScoresRow {
    pub job_id: i32,
    /// A hash of the resumes and the job description they were scored with.
    pub fingerprint: String,
    pub model: String,
    /// Encrypted JSON.
    pub scores: Vec<u8>,
    pub created_at: OffsetDateTime,
}

const COLUMNS: &str = "job_id, fingerprint, model, scores, created_at";

pub async fn get(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    job_id: i32,
) -> Result<Option<AiScoresRow>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM resume_ai_scores WHERE user_id = $1 AND job_id = $2"
    ))
    .bind(user_id)
    .bind(job_id)
    .fetch_optional(db)
    .await?)
}

pub async fn put(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    job_id: i32,
    fingerprint: &str,
    model: &str,
    scores: &[u8],
) -> Result<AiScoresRow> {
    Ok(sqlx::query_as(&format!(
        "INSERT INTO resume_ai_scores (user_id, job_id, fingerprint, model, scores)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, job_id) DO UPDATE
           SET fingerprint = EXCLUDED.fingerprint, model = EXCLUDED.model,
               scores = EXCLUDED.scores, created_at = now()
         RETURNING {COLUMNS}"
    ))
    .bind(user_id)
    .bind(job_id)
    .bind(fingerprint)
    .bind(model)
    .bind(scores)
    .fetch_one(db)
    .await?)
}

/// All of a user's, newest first (the data export).
pub async fn list(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Vec<AiScoresRow>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM resume_ai_scores WHERE user_id = $1 ORDER BY created_at DESC LIMIT 500"
    ))
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

/// Rows older than `days` (the daily cleanup).
pub async fn drop_old(db: impl PgExecutor<'_>, days: i32) -> Result<u64> {
    Ok(sqlx::query(
        "DELETE FROM resume_ai_scores WHERE created_at < now() - make_interval(days => $1)",
    )
    .bind(days)
    .execute(db)
    .await?
    .rows_affected())
}
