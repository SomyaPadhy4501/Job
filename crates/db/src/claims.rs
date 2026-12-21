//! Whether the apply agent on the user's computer (`pc`) is working a queued
//! item (migration 021). A claim lasts until `claimed_until`; one that runs
//! out frees the item again. (Muse, a second worker that shared these
//! claims, was retired 2026-12-20; its old `muse` claims simply run out.)
//!
//! The agent never takes an item auto-apply in the extension owns (owner's
//! call, 2026-12-10): one with `auto_apply` set, or one whose https link is
//! on a system auto-apply is ready for (`auto_hosts`,
//! `api::queue::AUTO_APPLY_READY`; the same rule as
//! `api::queue::for_auto_apply`).

use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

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

/// Claims an item for `worker` for `minutes`: a queued one to fill, or one
/// the user approved (or that it's sending) to send. Refused (None) while
/// another worker's claim lasts or when the item is in any other state; a
/// worker's own claim is renewed.
pub async fn claim(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    id: Uuid,
    worker: &str,
    minutes: i64,
    auto_hosts: &[&str],
) -> Result<Option<OffsetDateTime>> {
    Ok(sqlx::query_scalar(&format!(
        "UPDATE apply_queue
            SET claimed_by = $3, claimed_until = now() + make_interval(mins => $4::INT)
          WHERE id = $1 AND user_id = $2 AND status IN ('queued', 'approved', 'submitting')
            AND (claimed_until IS NULL OR claimed_until < now() OR claimed_by = $3)
            AND {}
         RETURNING claimed_until",
        agents_may_take("$5")
    ))
    .bind(id)
    .bind(user_id)
    .bind(worker)
    .bind(minutes as i32)
    .bind(auto_hosts)
    .fetch_optional(db)
    .await?)
}

/// Lets go of an item, whoever holds it.
pub async fn release(db: impl PgExecutor<'_>, user_id: Uuid, id: Uuid) -> Result<bool> {
    let freed = sqlx::query(
        "UPDATE apply_queue SET claimed_by = NULL, claimed_until = NULL
          WHERE id = $1 AND user_id = $2 AND claimed_by IS NOT NULL",
    )
    .bind(id)
    .bind(user_id)
    .execute(db)
    .await?
    .rows_affected();
    Ok(freed > 0)
}
