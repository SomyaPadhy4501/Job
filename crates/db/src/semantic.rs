//! AI resume match (migrations/020_semantic_match.sql): job vectors in
//! pgvector, resume vectors (encrypted), and cached AI reviews.
//!
//! Vectors cross the SQL boundary in pgvector's text form (`[0.1,…]`, see
//! `accounts::matching::semantic::literal`), bound as text and cast with
//! `::vector`, so no pgvector client library is needed.
//!
//! A job's vector is current when its model is the one asked for and its
//! `text_md5` matches the job's title and description now ([`JOB_TEXT_MD5`]).

use sqlx::{FromRow, PgExecutor};
use uuid::Uuid;

use crate::Result;
use crate::matching::MatchJob;

/// What a job's vector was made from, hashed the same way everywhere.
const JOB_TEXT_MD5: &str = "md5(j.job_title || E'\\n' || COALESCE(j.description, ''))";

/// The job's current vector in text form, if it has one for `model`.
pub async fn job_vector(
    db: impl PgExecutor<'_>,
    job_id: i32,
    model: &str,
) -> Result<Option<String>> {
    Ok(sqlx::query_scalar(&format!(
        "SELECT e.embedding::text FROM job_embeddings e JOIN jobs j ON j.id = e.job_id
         WHERE e.job_id = $1 AND e.model = $2 AND e.text_md5 = {JOB_TEXT_MD5}"
    ))
    .bind(job_id)
    .bind(model)
    .fetch_optional(db)
    .await?)
}

/// Stores a job's vector (`vector` in pgvector's text form).
pub async fn set_job_vector(
    db: impl PgExecutor<'_>,
    job_id: i32,
    model: &str,
    vector: &str,
) -> Result<()> {
    sqlx::query(&format!(
        "INSERT INTO job_embeddings (job_id, text_md5, model, embedding)
         SELECT j.id, {JOB_TEXT_MD5}, $2, $3::vector FROM jobs j WHERE j.id = $1
         ON CONFLICT (job_id) DO UPDATE
           SET text_md5 = EXCLUDED.text_md5, model = EXCLUDED.model,
               embedding = EXCLUDED.embedding, updated_at = now()"
    ))
    .bind(job_id)
    .bind(model)
    .bind(vector)
    .execute(db)
    .await?;
    Ok(())
}

/// Jobs with no current vector for `model`, newest first.
pub async fn jobs_to_embed(
    db: impl PgExecutor<'_>,
    model: &str,
    limit: i64,
) -> Result<Vec<MatchJob>> {
    Ok(sqlx::query_as(&format!(
        "SELECT j.id, j.company_name, j.job_title, j.apply_url, j.description, j.role_type,
                j.sponsorship, j.restriction, j.yoe_min, j.is_entry_level, j.is_mid_level, j.country
         FROM jobs j LEFT JOIN job_embeddings e ON e.job_id = j.id
         WHERE e.job_id IS NULL OR e.model <> $1 OR e.text_md5 <> {JOB_TEXT_MD5}
         ORDER BY j.first_seen_at DESC LIMIT $2"
    ))
    .bind(model)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

/// How many jobs have a vector for `model`, and how many jobs there are.
pub async fn coverage(db: impl PgExecutor<'_>, model: &str) -> Result<(i64, i64)> {
    Ok(sqlx::query_as(
        "SELECT (SELECT count(*) FROM job_embeddings WHERE model = $1),
                (SELECT count(*) FROM jobs)",
    )
    .bind(model)
    .fetch_one(db)
    .await?)
}

/// A job near a resume, best first.
#[derive(Debug, Clone, FromRow)]
pub struct NearJob {
    pub id: i32,
    pub company_name: String,
    pub job_title: String,
    pub location: Option<String>,
    pub sponsorship: String,
    pub country: String,
    pub is_entry_level: i16,
    pub is_mid_level: i16,
    /// Cosine similarity, -1 to 1.
    pub similarity: f64,
}

/// The `limit` jobs whose vectors are closest to `query` (text form), by
/// an exact scan (no vector index since migration 030: ~19k rows), optionally
/// on one country's board.
pub async fn nearest_jobs(
    db: impl PgExecutor<'_>,
    query: &str,
    model: &str,
    country: Option<&str>,
    limit: i64,
) -> Result<Vec<NearJob>> {
    Ok(sqlx::query_as(
        "SELECT j.id, j.company_name, j.job_title, j.location, j.sponsorship, j.country,
                j.is_entry_level, j.is_mid_level,
                (1 - (e.embedding <=> $1::vector))::float8 AS similarity
         FROM job_embeddings e JOIN jobs j ON j.id = e.job_id
         WHERE e.model = $2 AND ($3::text IS NULL OR j.country = $3)
         ORDER BY e.embedding <=> $1::vector
         LIMIT $4",
    )
    .bind(query)
    .bind(model)
    .bind(country)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

/// Each stored resume's encrypted vector, by id.
pub async fn resume_vectors(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
) -> Result<Vec<(Uuid, Option<Vec<u8>>)>> {
    Ok(
        sqlx::query_as(
            "SELECT id, embedding FROM resumes WHERE user_id = $1 AND status = 'stored'",
        )
        .bind(user_id)
        .fetch_all(db)
        .await?,
    )
}

/// Stores (or clears) a resume's encrypted vector.
pub async fn set_resume_vector(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    vector: Option<&[u8]>,
) -> Result<()> {
    sqlx::query("UPDATE resumes SET embedding = $3 WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .bind(vector)
        .execute(db)
        .await?;
    Ok(())
}

/// The cached review of the user's resumes for a job (encrypted).
pub async fn review(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    job_id: i32,
) -> Result<Option<Vec<u8>>> {
    Ok(
        sqlx::query_scalar("SELECT review FROM match_reviews WHERE user_id = $1 AND job_id = $2")
            .bind(user_id)
            .bind(job_id)
            .fetch_optional(db)
            .await?,
    )
}

pub async fn set_review(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    job_id: i32,
    review: &[u8],
) -> Result<()> {
    sqlx::query(
        "INSERT INTO match_reviews (user_id, job_id, review) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, job_id) DO UPDATE SET review = EXCLUDED.review, created_at = now()",
    )
    .bind(user_id)
    .bind(job_id)
    .bind(review)
    .execute(db)
    .await?;
    Ok(())
}

/// Forgets every cached review of the user's (a resume changed).
pub async fn clear_reviews(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<u64> {
    Ok(sqlx::query("DELETE FROM match_reviews WHERE user_id = $1")
        .bind(user_id)
        .execute(db)
        .await?
        .rows_affected())
}

/// The current vectors of these jobs for `model`, in text form.
pub async fn job_vectors(
    db: impl PgExecutor<'_>,
    job_ids: &[i32],
    model: &str,
) -> Result<Vec<(i32, String)>> {
    Ok(sqlx::query_as(&format!(
        "SELECT e.job_id, e.embedding::text FROM job_embeddings e JOIN jobs j ON j.id = e.job_id
         WHERE e.job_id = ANY($1) AND e.model = $2 AND e.text_md5 = {JOB_TEXT_MD5}"
    ))
    .bind(job_ids)
    .bind(model)
    .fetch_all(db)
    .await?)
}

/// The user's cached reviews of these jobs (encrypted), by job id.
pub async fn reviews(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    job_ids: &[i32],
) -> Result<Vec<(i32, Vec<u8>)>> {
    Ok(sqlx::query_as(
        "SELECT job_id, review FROM match_reviews WHERE user_id = $1 AND job_id = ANY($2)",
    )
    .bind(user_id)
    .bind(job_ids)
    .fetch_all(db)
    .await?)
}

/// How similar the board's jobs are to `query` (text form): the cosine at
/// each twentieth of the way through them (21 numbers, lowest first), so a
/// job's cosine can be read as a percentile. `None` with fewer than
/// `min_jobs` embedded.
pub async fn similarity_quantiles(
    db: impl PgExecutor<'_>,
    query: &str,
    model: &str,
    min_jobs: i64,
) -> Result<Option<Vec<f64>>> {
    let row: (i64, Option<Vec<f64>>) = sqlx::query_as(
        "SELECT COUNT(*),
                percentile_cont(ARRAY[0,0.05,0.1,0.15,0.2,0.25,0.3,0.35,0.4,0.45,0.5,
                                      0.55,0.6,0.65,0.7,0.75,0.8,0.85,0.9,0.95,1])
                  WITHIN GROUP (ORDER BY (1 - (embedding <=> $1::vector))::float8)
         FROM job_embeddings WHERE model = $2",
    )
    .bind(query)
    .bind(model)
    .fetch_one(db)
    .await?;
    Ok(match row {
        (n, Some(q)) if n >= min_jobs && q.len() == 21 => Some(q),
        _ => None,
    })
}
