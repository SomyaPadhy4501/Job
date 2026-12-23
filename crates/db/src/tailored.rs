//! Tailored resumes (`migrations/018_tailored_resumes.sql`): which of a
//! user's resumes was tailored to which company, for which roles and in
//! which mode. One per company per user.

use serde::Serialize;
use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

#[derive(Debug, Clone, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tailored {
    pub resume_id: Uuid,
    pub company_key: String,
    pub company: String,
    pub roles: Vec<String>,
    /// `honest` or `aggressive`.
    pub mode: String,
    pub job_ids: Vec<i32>,
    pub base_resume_id: Option<Uuid>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

const COLUMNS: &str = "t.resume_id, t.company_key, t.company, t.roles, t.mode, t.job_ids, t.base_resume_id, t.created_at";

/// The user's tailored resumes (stored ones only), newest first.
pub async fn list(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Vec<Tailored>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM tailored_resumes t JOIN resumes r ON r.id = t.resume_id
         WHERE t.user_id = $1 AND r.status = 'stored' ORDER BY t.created_at DESC"
    ))
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

/// The company's tailored resume, if the user has one (even one still
/// uploading, so a second save for the company is refused).
pub async fn for_company(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    company_key: &str,
) -> Result<Option<Tailored>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM tailored_resumes t WHERE t.user_id = $1 AND t.company_key = $2"
    ))
    .bind(user_id)
    .bind(company_key)
    .fetch_optional(db)
    .await?)
}

/// One tailored resume by its resume id, only if it's the user's.
pub async fn get(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    resume_id: Uuid,
) -> Result<Option<Tailored>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM tailored_resumes t WHERE t.user_id = $1 AND t.resume_id = $2"
    ))
    .bind(user_id)
    .bind(resume_id)
    .fetch_optional(db)
    .await?)
}

/// The ids of the user's tailored resumes (any status).
pub async fn ids(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Vec<Uuid>> {
    Ok(
        sqlx::query_scalar("SELECT resume_id FROM tailored_resumes WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(db)
            .await?,
    )
}

/// Removes a tailored resume's row, not the resume itself: a save that
/// replaces it deletes that resume once the new one is stored. False when
/// the user has no such row.
pub async fn delete(db: impl PgExecutor<'_>, user_id: Uuid, resume_id: Uuid) -> Result<bool> {
    let done = sqlx::query("DELETE FROM tailored_resumes WHERE user_id = $1 AND resume_id = $2")
        .bind(user_id)
        .bind(resume_id)
        .execute(db)
        .await?;
    Ok(done.rows_affected() > 0)
}

pub struct NewTailored<'a> {
    pub resume_id: Uuid,
    pub user_id: Uuid,
    pub company_key: &'a str,
    pub company: &'a str,
    pub roles: &'a [String],
    pub mode: &'a str,
    pub job_ids: &'a [i32],
    pub base_resume_id: Option<Uuid>,
}

/// Records a tailored resume. A second one for the same company fails with
/// `Conflict`.
pub async fn insert(db: impl PgExecutor<'_>, t: &NewTailored<'_>) -> Result<()> {
    sqlx::query(
        "INSERT INTO tailored_resumes
           (resume_id, user_id, company_key, company, roles, mode, job_ids, base_resume_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(t.resume_id)
    .bind(t.user_id)
    .bind(t.company_key)
    .bind(t.company)
    .bind(t.roles)
    .bind(t.mode)
    .bind(t.job_ids)
    .bind(t.base_resume_id)
    .execute(db)
    .await?;
    Ok(())
}
