//! Resume match scores (migrations/011_resume_match.sql): the job a score is
//! for, each resume's extracted text, the per-job skills cache behind skill
//! rarity, and the log of which resume a user picked.

use sqlx::{FromRow, PgExecutor};
use uuid::Uuid;

use crate::Result;

/// What the matcher reads of a job (public data, written by the collectors).
#[derive(Debug, Clone, FromRow)]
pub struct MatchJob {
    pub id: i32,
    pub company_name: String,
    pub job_title: String,
    pub apply_url: String,
    pub description: Option<String>,
    pub role_type: String,
    pub sponsorship: String,
    pub restriction: String,
    pub yoe_min: i32,
    pub is_entry_level: i16,
    pub is_mid_level: i16,
    /// 'US' or 'DE' (migrations/013_levels_countries.sql).
    pub country: String,
}

const MATCH_JOB_COLUMNS: &str = "id, company_name, job_title, apply_url, description, role_type,
     sponsorship, restriction, yoe_min, is_entry_level, is_mid_level, country";

/// These jobs, in no particular order (a missing id is left out).
pub async fn jobs(db: impl PgExecutor<'_>, ids: &[i32]) -> Result<Vec<MatchJob>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {MATCH_JOB_COLUMNS} FROM jobs WHERE id = ANY($1)"
    ))
    .bind(ids)
    .fetch_all(db)
    .await?)
}

pub async fn job(db: impl PgExecutor<'_>, id: i32) -> Result<Option<MatchJob>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {MATCH_JOB_COLUMNS} FROM jobs WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(db)
    .await?)
}

/// The newest job whose apply link is one of `urls`.
pub async fn job_by_urls(db: impl PgExecutor<'_>, urls: &[String]) -> Result<Option<MatchJob>> {
    if urls.is_empty() {
        return Ok(None);
    }
    Ok(sqlx::query_as(&format!(
        "SELECT {MATCH_JOB_COLUMNS} FROM jobs WHERE apply_url = ANY($1)
         ORDER BY first_seen_at DESC LIMIT 1"
    ))
    .bind(urls)
    .fetch_optional(db)
    .await?)
}

/// Each resume's encrypted text, by id, for the user's stored resumes.
pub async fn resume_texts(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
) -> Result<Vec<(Uuid, Option<Vec<u8>>)>> {
    Ok(
        sqlx::query_as("SELECT id, text FROM resumes WHERE user_id = $1 AND status = 'stored'")
            .bind(user_id)
            .fetch_all(db)
            .await?,
    )
}

/// One stored resume's encrypted text, only if it belongs to `user_id`.
/// `None` for another user's resume, a missing one, or one with no text yet.
pub async fn resume_text(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
) -> Result<Option<Vec<u8>>> {
    let row: Option<(Option<Vec<u8>>,)> = sqlx::query_as(
        "SELECT text FROM resumes WHERE id = $1 AND user_id = $2 AND status = 'stored'",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(row.and_then(|(t,)| t))
}

/// Stores (or clears) a resume's encrypted text.
pub async fn set_resume_text(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    text: Option<&[u8]>,
) -> Result<()> {
    sqlx::query("UPDATE resumes SET text = $3 WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .bind(text)
        .execute(db)
        .await?;
    Ok(())
}

/// A parsed resume whose text isn't stored yet (parsed before 011).
#[derive(Debug, Clone, FromRow)]
pub struct MissingText {
    pub id: Uuid,
    pub user_id: Uuid,
    pub mime_type: String,
    pub object_key: String,
}

pub async fn resumes_missing_text(db: impl PgExecutor<'_>, limit: i64) -> Result<Vec<MissingText>> {
    Ok(sqlx::query_as(
        "SELECT id, user_id, mime_type, object_key FROM resumes
         WHERE status = 'stored' AND parse_status = 'parsed' AND text IS NULL
         ORDER BY updated_at DESC LIMIT $1",
    )
    .bind(limit)
    .fetch_all(db)
    .await?)
}

/// Jobs whose cached skills are missing or stale (another matcher version,
/// or the description changed), newest first.
pub async fn jobs_to_cache(
    db: impl PgExecutor<'_>,
    version: i16,
    limit: i64,
) -> Result<Vec<MatchJob>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {} FROM jobs j
         LEFT JOIN job_match_cache c ON c.job_id = j.id
         WHERE c.job_id IS NULL OR c.version <> $1
            OR c.desc_md5 <> md5(COALESCE(j.description, ''))
         ORDER BY j.first_seen_at DESC LIMIT $2",
        MATCH_JOB_COLUMNS
            .split(',')
            .map(|c| format!("j.{}", c.trim()))
            .collect::<Vec<_>>()
            .join(", ")
    ))
    .bind(version)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

/// Caches the skills found in a job's description. `description` is hashed
/// in SQL, the same way [`jobs_to_cache`] compares it.
pub async fn cache_job_skills(
    db: impl PgExecutor<'_>,
    job_id: i32,
    version: i16,
    skills: &[String],
) -> Result<()> {
    sqlx::query(
        "INSERT INTO job_match_cache (job_id, desc_md5, version, skills)
         SELECT id, md5(COALESCE(description, '')), $2, $3 FROM jobs WHERE id = $1
         ON CONFLICT (job_id) DO UPDATE
           SET desc_md5 = EXCLUDED.desc_md5, version = EXCLUDED.version,
               skills = EXCLUDED.skills, updated_at = now()",
    )
    .bind(job_id)
    .bind(version)
    .bind(skills)
    .execute(db)
    .await?;
    Ok(())
}

/// How many cached jobs mention each skill, and how many jobs are cached,
/// for this matcher version.
pub async fn skill_counts(
    db: impl PgExecutor<'_> + Copy,
    version: i16,
) -> Result<(i64, Vec<(String, i64)>)> {
    let docs: i64 = sqlx::query_scalar("SELECT count(*) FROM job_match_cache WHERE version = $1")
        .bind(version)
        .fetch_one(db)
        .await?;
    let counts = sqlx::query_as(
        "SELECT s, count(*) FROM job_match_cache, unnest(skills) AS s
         WHERE version = $1 GROUP BY s",
    )
    .bind(version)
    .fetch_all(db)
    .await?;
    Ok((docs, counts))
}

pub struct NewChoice<'a> {
    pub user_id: Uuid,
    pub job_id: Option<i32>,
    pub resume_id: Uuid,
    pub source: &'a str,
    pub changed_from_top: bool,
    pub features: serde_json::Value,
    pub scorer_version: i16,
}

pub async fn record_choice(db: impl PgExecutor<'_>, c: &NewChoice<'_>) -> Result<()> {
    sqlx::query(
        "INSERT INTO match_choices
           (user_id, job_id, resume_id, source, changed_from_top, features, scorer_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(c.user_id)
    .bind(c.job_id)
    .bind(c.resume_id)
    .bind(c.source)
    .bind(c.changed_from_top)
    .bind(&c.features)
    .bind(c.scorer_version)
    .execute(db)
    .await?;
    Ok(())
}

/// Picks over a year old.
pub async fn sweep_choices(db: impl PgExecutor<'_>) -> Result<u64> {
    Ok(
        sqlx::query("DELETE FROM match_choices WHERE created_at < now() - interval '1 year'")
            .execute(db)
            .await?
            .rows_affected(),
    )
}
