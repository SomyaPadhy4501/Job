//! The apply queue and its log (`migrations/007_alerts.sql`, auto-apply in
//! `migrations/023_auto_apply.sql`). Every query takes the user's id. Status
//! rules live in the API (`crates/api/src/queue.rs`); this module only reads
//! and writes.

use serde::Serialize;
use sqlx::postgres::PgExecutor;
use sqlx::{FromRow, Postgres, Transaction};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

#[derive(Debug, Clone, FromRow)]
pub struct QueueRow {
    pub id: Uuid,
    /// The board's job, or none for a link pasted from elsewhere.
    pub job_id: Option<i32>,
    pub company: String,
    pub title: String,
    pub apply_url: String,
    pub status: String,
    pub note: Option<Vec<u8>>,
    /// Encrypted JSON: the questions the agent left for the user.
    pub questions: Option<Vec<u8>>,
    pub added_via: String,
    pub created_at: OffsetDateTime,
    pub updated_at: OffsetDateTime,
    /// The extension fills it in the background (auto-apply).
    pub auto_apply: bool,
    /// The hash of the stored summary, and of the one the user approved.
    pub summary_sha: Option<String>,
    pub approved_sha: Option<String>,
    /// When the extension took it (filling or submitting).
    pub claimed_at: Option<OffsetDateTime>,
    /// The resume the user picked (none: the best match). With
    /// `resume_tailored`, the resume the tailored one was made from.
    pub resume_id: Option<Uuid>,
    /// The user approved the company's tailored resume for this job
    /// (migration 029). The resume itself is stored with their resumes (R-J6).
    pub resume_tailored: bool,
    /// The apply agent (`pc`) while its claim on the item lasts (migration
    /// 021), i.e. while it's filling it.
    pub filling_by: Option<String>,
}

pub(crate) const QUEUE_COLUMNS: &str =
    "id, job_id, company, title, apply_url, status, note, questions, added_via, created_at, updated_at,
     auto_apply, summary_sha, approved_sha, claimed_at, resume_id, resume_tailored,
     CASE WHEN claimed_until > now() THEN claimed_by END AS filling_by";

/// Statuses on the way to an approved submit: an approval outlives only these.
const APPROVED_PATH: &str = "('approved', 'submitting', 'submitted')";

/// The user's queue, most recently changed first. `statuses` narrows it.
pub async fn list_queue(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    statuses: Option<&[String]>,
    limit: i64,
) -> Result<Vec<QueueRow>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {QUEUE_COLUMNS} FROM apply_queue
         WHERE user_id = $1 AND ($2::TEXT[] IS NULL OR status = ANY ($2))
         ORDER BY updated_at DESC LIMIT $3"
    ))
    .bind(user_id)
    .bind(statuses)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

/// Points a queued item at the same job's own listing (`job_id`, its link),
/// unless that one is in the user's queue already or the item moved on.
pub async fn relink(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    job_id: i32,
    apply_url: &str,
) -> Result<Option<QueueRow>> {
    Ok(sqlx::query_as(&format!(
        "UPDATE apply_queue SET job_id = $3, apply_url = $4, updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'queued'
           AND NOT EXISTS (SELECT 1 FROM apply_queue o WHERE o.user_id = $2 AND o.job_id = $3)
         RETURNING {QUEUE_COLUMNS}"
    ))
    .bind(id)
    .bind(user_id)
    .bind(job_id)
    .bind(apply_url)
    .fetch_optional(db)
    .await?)
}

pub async fn count_queue(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<i64> {
    Ok(
        sqlx::query_scalar("SELECT COUNT(*) FROM apply_queue WHERE user_id = $1")
            .bind(user_id)
            .fetch_one(db)
            .await?,
    )
}

/// Adds a board job (`job_id`), or a link pasted from elsewhere (`None`,
/// one item per link), or finds it already there. The bool says it's new.
pub async fn add_to_queue(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    job_id: Option<i32>,
    company: &str,
    title: &str,
    apply_url: &str,
    via: &str,
) -> Result<(QueueRow, bool)> {
    #[derive(FromRow)]
    struct Row {
        #[sqlx(flatten)]
        item: QueueRow,
        inserted: bool,
    }
    let conflict = if job_id.is_some() {
        "(user_id, job_id)"
    } else {
        "(user_id, apply_url) WHERE job_id IS NULL"
    };
    let row: Row = sqlx::query_as(&format!(
        "INSERT INTO apply_queue (user_id, job_id, company, title, apply_url, added_via)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT {conflict} DO UPDATE SET user_id = EXCLUDED.user_id
         RETURNING {QUEUE_COLUMNS}, (xmax = 0) AS inserted"
    ))
    .bind(user_id)
    .bind(job_id)
    .bind(company)
    .bind(title)
    .bind(apply_url)
    .bind(via)
    .fetch_one(db)
    .await?;
    Ok((row.item, row.inserted))
}

/// The item, locked for the rest of the transaction.
pub async fn lock_item(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    id: Uuid,
) -> Result<Option<QueueRow>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {QUEUE_COLUMNS} FROM apply_queue WHERE id = $1 AND user_id = $2 FOR UPDATE"
    ))
    .bind(id)
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await?)
}

/// Sets the status, and the note and questions when they are `Some`
/// (`Some(None)` clears one).
pub async fn update_item(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    id: Uuid,
    status: &str,
    note: Option<Option<&[u8]>>,
    questions: Option<Option<&[u8]>>,
) -> Result<QueueRow> {
    let (set_note, value) = (note.is_some(), note.flatten());
    let (set_questions, asked) = (questions.is_some(), questions.flatten());
    // Leaving the approved path drops the approval, so an old one is never reused.
    Ok(sqlx::query_as(&format!(
        "UPDATE apply_queue SET status = $3, note = CASE WHEN $4 THEN $5 ELSE note END,
             questions = CASE WHEN $6 THEN $7 ELSE questions END,
             approved_sha = CASE WHEN $3 IN {APPROVED_PATH} THEN approved_sha ELSE NULL END,
             claimed_at = CASE WHEN $3 = 'submitting' THEN now() ELSE NULL END, updated_at = now()
         WHERE id = $1 AND user_id = $2 RETURNING {QUEUE_COLUMNS}"
    ))
    .bind(id)
    .bind(user_id)
    .bind(status)
    .bind(set_note)
    .bind(value)
    .bind(set_questions)
    .bind(asked)
    .fetch_one(&mut **tx)
    .await?)
}

/// One item of the user's queue.
pub async fn get_item(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
) -> Result<Option<QueueRow>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {QUEUE_COLUMNS} FROM apply_queue WHERE id = $1 AND user_id = $2"
    ))
    .bind(id)
    .bind(user_id)
    .fetch_optional(db)
    .await?)
}

/// Replaces an item's questions (encrypted), without touching its status.
pub async fn set_questions(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    questions: Option<&[u8]>,
) -> Result<bool> {
    Ok(
        sqlx::query("UPDATE apply_queue SET questions = $3 WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(user_id)
            .bind(questions)
            .execute(db)
            .await?
            .rows_affected()
            == 1,
    )
}

pub async fn delete_item(db: impl PgExecutor<'_>, user_id: Uuid, id: Uuid) -> Result<bool> {
    Ok(
        sqlx::query("DELETE FROM apply_queue WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(user_id)
            .execute(db)
            .await?
            .rows_affected()
            == 1,
    )
}

pub struct Event<'a> {
    pub user_id: Uuid,
    pub item_id: Uuid,
    pub actor: &'a str,
    pub action: &'a str,
    pub from_status: Option<&'a str>,
    pub to_status: Option<&'a str>,
}

pub async fn log_event(db: impl PgExecutor<'_>, e: &Event<'_>) -> Result<()> {
    sqlx::query(
        "INSERT INTO apply_events (user_id, item_id, actor, action, from_status, to_status)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(e.user_id)
    .bind(e.item_id)
    .bind(e.actor)
    .bind(e.action)
    .bind(e.from_status)
    .bind(e.to_status)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Debug, Clone, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventRow {
    pub actor: String,
    pub action: String,
    pub from_status: Option<String>,
    pub to_status: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

/// The log of one item, newest first.
pub async fn list_events(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    item_id: Uuid,
) -> Result<Vec<EventRow>> {
    Ok(sqlx::query_as(
        "SELECT actor, action, from_status, to_status, created_at FROM apply_events
         WHERE user_id = $1 AND item_id = $2 ORDER BY created_at DESC, id DESC LIMIT 100",
    )
    .bind(user_id)
    .bind(item_id)
    .fetch_all(db)
    .await?)
}

/// A token for the apply agent: like the extension's, with scope `agent`.
pub async fn create_agent_token(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    hash: &[u8; 32],
    prefix: &str,
    label: &str,
    expires_at: Option<OffsetDateTime>,
) -> Result<crate::ApiToken> {
    Ok(sqlx::query_as(
        "INSERT INTO api_tokens (user_id, token_hash, token_prefix, label, scopes, expires_at)
         VALUES ($1, $2, $3, $4, '{agent}', $5)
         RETURNING id, token_prefix, label, scopes, created_at, last_used_at, expires_at",
    )
    .bind(user_id)
    .bind(&hash[..])
    .bind(prefix)
    .bind(label)
    .bind(expires_at)
    .fetch_one(db)
    .await?)
}

// ---------------------------------------------------------------------------
// Auto-apply

/// Starts (or restarts) auto-apply: queued again, with no summary or
/// approval, an agent's questions, or an agent's claim (auto-apply owns it now).
pub async fn start_auto(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    id: Uuid,
) -> Result<QueueRow> {
    Ok(sqlx::query_as(&format!(
        "UPDATE apply_queue SET auto_apply = true, status = 'queued', summary = NULL,
             summary_sha = NULL, approved_sha = NULL, claimed_at = NULL, note = NULL,
             questions = NULL, claimed_by = NULL, claimed_until = NULL, updated_at = now()
         WHERE id = $1 AND user_id = $2 RETURNING {QUEUE_COLUMNS}"
    ))
    .bind(id)
    .bind(user_id)
    .fetch_one(&mut **tx)
    .await?)
}

/// Items the extension took more than `minutes` ago and never finished:
/// moved to `needs_you`. Returns their ids and the status they were in.
pub async fn reap_stale(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    minutes: i32,
) -> Result<Vec<(Uuid, String)>> {
    Ok(sqlx::query_as(
        "WITH stale AS (
             SELECT id, status FROM apply_queue
             WHERE user_id = $1 AND status IN ('filling', 'submitting')
               AND claimed_at < now() - make_interval(mins => $2)
             FOR UPDATE
         )
         UPDATE apply_queue q SET status = 'needs_you', claimed_at = NULL,
             approved_sha = NULL, updated_at = now()
         FROM stale WHERE q.id = stale.id
         RETURNING q.id, stale.status",
    )
    .bind(user_id)
    .bind(minutes)
    .fetch_all(db)
    .await?)
}

/// Takes the user's next auto-apply work: an approved item to submit first,
/// else a queued auto-apply one to fill, else (with `adopt`) a queued item
/// whose link is on an auto-apply host (`auto_hosts`): "Add to queue" is
/// enough there, and the item becomes an auto-apply one now. Moves it to
/// `submitting` / `filling`. The bool says whether it was adopted (which
/// counts against the day's auto-apply limit).
pub async fn claim_next(
    db: impl PgExecutor<'_> + Copy,
    user_id: Uuid,
    auto_hosts: &[&str],
    adopt: bool,
) -> Result<Option<(QueueRow, bool)>> {
    let on_host = crate::claims::on_auto_host("$4");
    let stages = [
        ("approved", "submitting", "auto_apply".to_owned(), false),
        ("queued", "filling", "auto_apply".to_owned(), false),
        (
            "queued",
            "filling",
            format!("NOT auto_apply AND {on_host}"),
            true,
        ),
    ];
    for (from, to, which, adopted) in stages {
        if adopted && !adopt {
            break;
        }
        let row: Option<QueueRow> = sqlx::query_as(&format!(
            "UPDATE apply_queue SET status = $3, auto_apply = true, claimed_at = now(),
                 claimed_by = NULL, claimed_until = NULL, updated_at = now()
             WHERE id = (
                 SELECT id FROM apply_queue
                 WHERE user_id = $1 AND status = $2 AND {which}
                   AND ($4::TEXT[] IS NOT NULL)
                   AND (NOT $5 OR claimed_until IS NULL OR claimed_until < now())
                 ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED
             )
             RETURNING {QUEUE_COLUMNS}"
        ))
        .bind(user_id)
        .bind(from)
        .bind(to)
        .bind(auto_hosts)
        .bind(adopted)
        .fetch_optional(db)
        .await?;
        if let Some(row) = row {
            return Ok(Some((row, adopted)));
        }
    }
    Ok(None)
}

/// What auto-apply in the extension has to do for a user, as counts only:
/// the apply agent may not see those jobs, but its own browser's extension
/// does them, and the agent wakes it when there are any. `ready`: jobs
/// [`claim_next`] would hand out now (same stages, same `adopt` rule);
/// `moving`: auto-apply jobs being worked on, or waiting on the user since
/// less than half an hour (an answer or an approval may come any moment).
pub async fn auto_apply_counts(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    auto_hosts: &[&str],
    adopt: bool,
) -> Result<(i64, i64)> {
    let on_host = crate::claims::on_auto_host("$2");
    let counts: (i64, i64) = sqlx::query_as(&format!(
        "SELECT
             count(*) FILTER (WHERE (status IN ('approved', 'queued') AND auto_apply)
                 OR ($3 AND status = 'queued' AND NOT auto_apply AND {on_host}
                     AND (claimed_until IS NULL OR claimed_until < now()))),
             count(*) FILTER (WHERE (auto_apply OR {on_host})
                 AND (status IN ('filling', 'approved', 'submitting')
                      OR (status = 'queued' AND (auto_apply OR $3))
                      OR (status IN ('prepared', 'needs_you')
                          AND updated_at > now() - interval '30 minutes')))
         FROM apply_queue
         WHERE user_id = $1 AND $2::TEXT[] IS NOT NULL"
    ))
    .bind(user_id)
    .bind(auto_hosts)
    .bind(adopt)
    .fetch_one(db)
    .await?;
    Ok(counts)
}

/// The encrypted summary and its hash.
pub async fn summary_of(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
) -> Result<Option<(Vec<u8>, String)>> {
    let row: Option<(Option<Vec<u8>>, Option<String>)> = sqlx::query_as(
        "SELECT summary, summary_sha FROM apply_queue WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(row.and_then(|(s, h)| Some((s?, h?))))
}

/// Stores a new summary (and drops any approval) and sets the status.
pub async fn save_summary(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    id: Uuid,
    summary: &[u8],
    sha: &str,
    status: &str,
    note: Option<&[u8]>,
) -> Result<QueueRow> {
    Ok(sqlx::query_as(&format!(
        "UPDATE apply_queue SET summary = $3, summary_sha = $4, approved_sha = NULL, status = $5,
             note = $6, questions = NULL, claimed_at = NULL, updated_at = now()
         WHERE id = $1 AND user_id = $2 RETURNING {QUEUE_COLUMNS}"
    ))
    .bind(id)
    .bind(user_id)
    .bind(summary)
    .bind(sha)
    .bind(status)
    .bind(note)
    .fetch_one(&mut **tx)
    .await?)
}

/// The user's approval of the summary with hash `sha`.
pub async fn approve(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    id: Uuid,
    sha: &str,
) -> Result<QueueRow> {
    Ok(sqlx::query_as(&format!(
        "UPDATE apply_queue SET status = 'approved', approved_sha = $3, note = NULL,
             claimed_at = NULL, updated_at = now()
         WHERE id = $1 AND user_id = $2 RETURNING {QUEUE_COLUMNS}"
    ))
    .bind(id)
    .bind(user_id)
    .bind(sha)
    .fetch_one(&mut **tx)
    .await?)
}

/// Replaces the stored summary (encrypted) and its hash, the status as it is.
pub async fn update_summary(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    summary: &[u8],
    sha: &str,
) -> Result<()> {
    sqlx::query(
        "UPDATE apply_queue SET summary = $3, summary_sha = $4, updated_at = now()
         WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .bind(summary)
    .bind(sha)
    .execute(db)
    .await?;
    Ok(())
}

/// The resume picked for the application (`None`: the best match), and
/// whether it is the company's tailored resume (then
/// `resume_id` is the one it was made from). The caller checks the resume is
/// one of the user's.
pub async fn set_resume(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    resume_id: Option<Uuid>,
    tailored: bool,
) -> Result<QueueRow> {
    Ok(sqlx::query_as(&format!(
        "UPDATE apply_queue SET resume_id = $3, resume_tailored = $4
         WHERE id = $1 AND user_id = $2 RETURNING {QUEUE_COLUMNS}"
    ))
    .bind(id)
    .bind(user_id)
    .bind(resume_id)
    .bind(tailored)
    .fetch_one(db)
    .await?)
}

/// The answers the user typed for this job on the Queue page (encrypted).
pub async fn answers_of(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
) -> Result<Option<Vec<u8>>> {
    let row: Option<(Option<Vec<u8>>,)> =
        sqlx::query_as("SELECT answers FROM apply_queue WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(user_id)
            .fetch_optional(db)
            .await?;
    Ok(row.and_then(|(a,)| a))
}

pub async fn set_answers(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    answers: Option<&[u8]>,
) -> Result<()> {
    sqlx::query("UPDATE apply_queue SET answers = $3 WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .bind(answers)
        .execute(db)
        .await?;
    Ok(())
}

/// Summaries of applications finished more than `days` ago are deleted (the
/// row stays, without the answers).
pub async fn drop_old_summaries(db: impl PgExecutor<'_>, days: i32) -> Result<u64> {
    Ok(sqlx::query(
        "UPDATE apply_queue SET summary = NULL, answers = NULL
         WHERE (summary IS NOT NULL OR answers IS NOT NULL)
           AND status IN ('submitted', 'submitted_by_you', 'skipped')
           AND updated_at < now() - make_interval(days => $1)",
    )
    .bind(days)
    .execute(db)
    .await?
    .rows_affected())
}
