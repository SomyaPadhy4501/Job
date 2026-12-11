//! Which apply agent is working a queued item (migration 021): the runner on
//! the user's computer (`pc`) or Muse in the cloud (`muse`). A claim lasts
//! until `claimed_until`; one that runs out frees the item again.
//!
//! Neither takes an item auto-apply in the extension owns (owner's call,
//! 2026-12-10): one with `auto_apply` set, or one whose https link is on a
//! system auto-apply is ready for (`auto_hosts`, `api::queue::AUTO_APPLY_READY`;
//! the same rule as `api::queue::for_auto_apply`).

/// The condition for an item whose https link is on one of the auto-apply
/// hosts; `hosts` is the bind parameter holding them. Auto-apply in the
/// extension takes these as soon as they're queued (`queue::claim_next`).
pub fn on_auto_host(hosts: &str) -> String {
    format!(
        "EXISTS (
            SELECT 1 FROM unnest({hosts}::TEXT[]) AS d(domain),
                 LATERAL (SELECT substring(lower(apply_url) from '^https://([^/?#]+)') AS host) h
             WHERE position('@' in h.host) = 0 AND position(':' in h.host) = 0
               AND (h.host = d.domain OR h.host LIKE '%.' || d.domain))"
    )
}

/// The condition for an item an agent may take; `hosts` is the bind
/// parameter holding the auto-apply hosts.
fn agents_may_take(hosts: &str) -> String {
    format!("NOT auto_apply AND NOT {}", on_auto_host(hosts))
}

/// Workday's sites (a company's is `acme.wd5.myworkdayjobs.com`).
pub const WORKDAY_HOSTS: &[&str] = &["myworkdayjobs.com", "myworkdaysite.com", "myworkday.com"];

/// Which Workday jobs a worker may take, when the user sends Workday to
/// Muse (`users.workday_to_muse`, migration 026).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Workday {
    /// Any job (the setting is off, or Muse while the computer is off).
    Any,
    /// Not a queued Workday job: the computer's agent with the setting on.
    /// One it already filled, and the user approved, is still its to send.
    NotQueued,
    /// Only Workday jobs: Muse while the computer's agent is running.
    Only,
}

impl Workday {
    /// The condition; `hosts` is the bind parameter holding [`WORKDAY_HOSTS`]
    /// (always used, so Postgres knows its type).
    fn sql(self, hosts: &str) -> String {
        match self {
            Workday::Any => format!("{hosts}::TEXT[] IS NOT NULL"),
            Workday::NotQueued => format!("NOT (status = 'queued' AND {})", on_auto_host(hosts)),
            Workday::Only => on_auto_host(hosts),
        }
    }
}

/// Whether the user sends their Workday applications to Muse.
pub async fn workday_to_muse(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<bool> {
    Ok(
        sqlx::query_scalar("SELECT workday_to_muse FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(db)
            .await?
            .unwrap_or(false),
    )
}

/// Turns sending Workday applications to Muse on or off.
pub async fn set_workday_to_muse(db: impl PgExecutor<'_>, user_id: Uuid, on: bool) -> Result<()> {
    sqlx::query("UPDATE users SET workday_to_muse = $2 WHERE id = $1")
        .bind(user_id)
        .bind(on)
        .execute(db)
        .await?;
    Ok(())
}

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

/// Claims an item for `worker` for `minutes`: a queued one to fill, or one
/// the user approved (or that it's sending) to send. Refused (None) while
/// the other worker's claim lasts, when the item is in any other state, or
/// when it's a Workday job `workday` keeps from this worker; a worker's own
/// claim is renewed.
pub async fn claim(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    worker: &str,
    minutes: i64,
    auto_hosts: &[&str],
    workday: Workday,
) -> Result<Option<OffsetDateTime>> {
    Ok(sqlx::query_scalar(&format!(
        "UPDATE apply_queue
            SET claimed_by = $3, claimed_until = now() + make_interval(mins => $4::INT)
          WHERE id = $1 AND user_id = $2 AND status IN ('queued', 'approved', 'submitting')
            AND (claimed_until IS NULL OR claimed_until < now() OR claimed_by = $3)
            AND {} AND {}
         RETURNING claimed_until",
        agents_may_take("$5"),
        workday.sql("$6")
    ))
    .bind(id)
    .bind(user_id)
    .bind(worker)
    .bind(minutes as i32)
    .bind(auto_hosts)
    .bind(WORKDAY_HOSTS)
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
    auto_hosts: &[&str],
    workday: Workday,
) -> Result<Option<Uuid>> {
    Ok(sqlx::query_scalar(&format!(
        "UPDATE apply_queue
            SET claimed_by = $2, claimed_until = now() + make_interval(mins => $3::INT)
          WHERE id = (
            SELECT id FROM apply_queue
             WHERE user_id = $1 AND status = 'queued'
               AND (claimed_until IS NULL OR claimed_until < now())
               AND updated_at <= now() - make_interval(mins => $4::INT)
               AND {} AND {}
             ORDER BY updated_at, id
             LIMIT 1
             FOR UPDATE SKIP LOCKED
          )
         RETURNING id",
        agents_may_take("$5"),
        workday.sql("$6")
    ))
    .bind(user_id)
    .bind(worker)
    .bind(minutes as i32)
    .bind(waited_minutes as i32)
    .bind(auto_hosts)
    .bind(WORKDAY_HOSTS)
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
