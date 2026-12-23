//! Voice conversations (`migrations/017_voice.sql`): what the last answer
//! read out, so the next sentence can point at it.

use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

/// One user's conversation, as the last answer left it.
#[derive(Debug, Clone, Default, PartialEq, Eq, FromRow)]
pub struct VoiceSession {
    /// The last list of jobs, in the order read out (numbers are 1-based
    /// positions in it).
    pub jobs: Vec<i32>,
    /// How many of `jobs` were read out so far.
    pub shown: i32,
    /// What the list is, for "more".
    pub label: String,
    /// The job last talked about ("queue it").
    pub focus: Option<i32>,
    /// Jobs waiting for a "yes" before they are queued.
    pub offer: Option<Vec<i32>>,
    /// Queue items whose questions were skipped in this conversation.
    pub skipped: Vec<Uuid>,
}

/// The user's conversation, unless it has expired.
pub async fn session(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Option<VoiceSession>> {
    Ok(sqlx::query_as(
        "SELECT jobs, shown, label, focus, offer, skipped FROM voice_sessions
         WHERE user_id = $1 AND expires_at > now()",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?)
}

/// Keeps the conversation until `expires_at`, replacing what was there.
pub async fn save_session(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    s: &VoiceSession,
    expires_at: OffsetDateTime,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO voice_sessions (user_id, jobs, shown, label, focus, offer, skipped, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (user_id) DO UPDATE SET jobs = EXCLUDED.jobs, shown = EXCLUDED.shown,
           label = EXCLUDED.label, focus = EXCLUDED.focus, offer = EXCLUDED.offer,
           skipped = EXCLUDED.skipped, expires_at = EXCLUDED.expires_at",
    )
    .bind(user_id)
    .bind(&s.jobs)
    .bind(s.shown)
    .bind(&s.label)
    .bind(s.focus)
    .bind(&s.offer)
    .bind(&s.skipped)
    .bind(expires_at)
    .execute(db)
    .await?;
    Ok(())
}

/// Whether the user's conversation was answered less than `seconds` ago:
/// every answer keeps it for `minutes` from then.
pub async fn answered_within(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    minutes: i64,
    seconds: i64,
) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM voice_sessions WHERE user_id = $1
           AND expires_at > now() + make_interval(mins => $2) - make_interval(secs => $3))",
    )
    .bind(user_id)
    .bind(i32::try_from(minutes).unwrap_or(i32::MAX))
    .bind(seconds as f64)
    .fetch_one(db)
    .await?)
}

/// Ends the conversation ("bye").
pub async fn end_session(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<()> {
    sqlx::query("DELETE FROM voice_sessions WHERE user_id = $1")
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Expired conversations, for the daily cleanup.
pub async fn delete_expired(db: impl PgExecutor<'_>) -> Result<u64> {
    Ok(
        sqlx::query("DELETE FROM voice_sessions WHERE expires_at < now()")
            .execute(db)
            .await?
            .rows_affected(),
    )
}

/// The jobs with these ids that are still on the board, in the order given.
pub async fn jobs_by_ids(
    db: impl PgExecutor<'_>,
    ids: &[i32],
) -> Result<Vec<crate::alerts::JobRow>> {
    let rows: Vec<crate::alerts::JobRow> = sqlx::query_as(&format!(
        "SELECT {} FROM jobs WHERE id = ANY ($1)",
        crate::alerts::JOB_COLUMNS
    ))
    .bind(ids)
    .fetch_all(db)
    .await?;
    Ok(ids
        .iter()
        .filter_map(|id| rows.iter().find(|r| r.id == *id).cloned())
        .collect())
}

/// The postings' text, by job id: the English translation when there is
/// one. A job without any text is left out.
pub async fn job_postings(db: impl PgExecutor<'_>, ids: &[i32]) -> Result<Vec<(i32, String)>> {
    Ok(sqlx::query_as(
        "SELECT id, COALESCE(NULLIF(description_en, ''), description) FROM jobs
         WHERE id = ANY ($1) AND COALESCE(NULLIF(description_en, ''), description, '') <> ''",
    )
    .bind(ids)
    .fetch_all(db)
    .await?)
}

/// When the user's apply agent last called the server (its newest token
/// use), if it ever did.
pub async fn agent_last_seen(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
) -> Result<Option<OffsetDateTime>> {
    Ok(sqlx::query_scalar(
        "SELECT MAX(last_used_at) FROM api_tokens
         WHERE user_id = $1 AND 'agent' = ANY (scopes) AND revoked_at IS NULL",
    )
    .bind(user_id)
    .fetch_one(db)
    .await?)
}

/// The version the user's apply agent last reported (`X-Agent-Version`), kept
/// in `usage_counters` so no migration is needed.
pub async fn agent_version(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Option<String>> {
    Ok(sqlx::query_scalar(
        "SELECT period FROM usage_counters
         WHERE subject = $1 AND bucket = 'agent_version'
         ORDER BY count DESC LIMIT 1",
    )
    .bind(format!("user:{user_id}"))
    .fetch_optional(db)
    .await?)
}

/// Records the apply agent's reported version with the current Unix timestamp.
pub async fn record_agent_version(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    version: &str,
    seen_unix: i64,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO usage_counters (subject, bucket, period, count)
         VALUES ($1, 'agent_version', $2, $3)
         ON CONFLICT (subject, bucket, period) DO UPDATE SET count = EXCLUDED.count",
    )
    .bind(format!("user:{user_id}"))
    .bind(version)
    .bind(seen_unix)
    .execute(db)
    .await?;
    Ok(())
}

/// Whether the user has an active apply-agent token (even before its first poll).
pub async fn agent_connected(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (
           SELECT 1 FROM api_tokens
           WHERE user_id = $1 AND 'agent' = ANY (scopes) AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > now())
         )",
    )
    .bind(user_id)
    .fetch_one(db)
    .await?)
}

/// How many of the user's queue items are in each status.
pub async fn queue_counts(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Vec<(String, i64)>> {
    Ok(sqlx::query_as(
        "SELECT status, COUNT(*) FROM apply_queue WHERE user_id = $1 GROUP BY status",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

/// The user's items whose status changed in the last `hours`, newest first.
pub async fn recent_changes(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    hours: i32,
    limit: i64,
) -> Result<Vec<crate::queue::QueueRow>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {} FROM apply_queue
         WHERE user_id = $1 AND updated_at > now() - make_interval(hours => $2)
         ORDER BY updated_at DESC LIMIT $3",
        crate::queue::QUEUE_COLUMNS
    ))
    .bind(user_id)
    .bind(hours)
    .bind(limit)
    .fetch_all(db)
    .await?)
}
