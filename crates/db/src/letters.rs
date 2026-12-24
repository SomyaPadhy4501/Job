//! AI cover letters (`migrations/031_cover_letters.sql`): one per writing,
//! the newest for a job first. The text is encrypted by the caller; a deleted
//! row's PDF is queued for deletion by a trigger.

use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

#[derive(Debug, Clone, FromRow)]
pub struct Letter {
    pub id: Uuid,
    pub company: String,
    pub title: String,
    pub resume_id: Option<Uuid>,
    pub letter_data: Vec<u8>,
    pub file_name: String,
    pub object_key: String,
    pub superseded: bool,
    pub created_at: OffsetDateTime,
}

const COLUMNS: &str =
    "id, company, title, resume_id, letter_data, file_name, object_key, superseded, created_at";

pub struct NewLetter<'a> {
    pub user_id: Uuid,
    pub job_key: &'a str,
    pub company: &'a str,
    pub title: &'a str,
    pub resume_id: Uuid,
    pub letter_data: &'a [u8],
    pub file_name: &'a str,
    pub object_key: &'a str,
    pub size_bytes: i32,
}

pub async fn insert(db: impl PgExecutor<'_>, l: &NewLetter<'_>) -> Result<Uuid> {
    Ok(sqlx::query_scalar(
        "INSERT INTO cover_letters (user_id, job_key, company, title, resume_id, letter_data,
                                    file_name, object_key, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
    )
    .bind(l.user_id)
    .bind(l.job_key)
    .bind(l.company)
    .bind(l.title)
    .bind(l.resume_id)
    .bind(l.letter_data)
    .bind(l.file_name)
    .bind(l.object_key)
    .bind(l.size_bytes)
    .fetch_one(db)
    .await?)
}

/// The newest letter for this job written from this resume.
pub async fn latest(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    job_key: &str,
    resume_id: Uuid,
) -> Result<Option<Letter>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM cover_letters
         WHERE user_id = $1 AND job_key = $2 AND resume_id = $3
         ORDER BY created_at DESC LIMIT 1"
    ))
    .bind(user_id)
    .bind(job_key)
    .bind(resume_id)
    .fetch_optional(db)
    .await?)
}

/// One letter, only if it's the user's.
pub async fn get(db: impl PgExecutor<'_>, user_id: Uuid, id: Uuid) -> Result<Option<Letter>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM cover_letters WHERE user_id = $1 AND id = $2"
    ))
    .bind(user_id)
    .bind(id)
    .fetch_optional(db)
    .await?)
}

/// A new one was asked for: this letter's job gets another the next time.
/// The letter itself stays (an approved application may name it).
pub async fn supersede(db: impl PgExecutor<'_>, user_id: Uuid, id: Uuid) -> Result<()> {
    sqlx::query(
        "UPDATE cover_letters SET superseded = true WHERE user_id = $1 AND job_key =
             (SELECT job_key FROM cover_letters WHERE user_id = $1 AND id = $2)",
    )
    .bind(user_id)
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

/// Every letter of the user's, newest first (the account export).
pub async fn all(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Vec<Letter>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM cover_letters WHERE user_id = $1 ORDER BY created_at DESC"
    ))
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

/// Keeps the user's newest `keep` letters.
pub async fn prune(db: impl PgExecutor<'_>, user_id: Uuid, keep: i64) -> Result<u64> {
    let done = sqlx::query(
        "DELETE FROM cover_letters WHERE user_id = $1 AND id NOT IN (
             SELECT id FROM cover_letters WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2)",
    )
    .bind(user_id)
    .bind(keep)
    .execute(db)
    .await?;
    Ok(done.rows_affected())
}
