//! The owner's error log (`migrations/027_error_log.sql`): server failures and
//! browser error reports, no user data. Rows that share a fingerprint (same
//! source, kind, route, code, location and message shape) form one group.
//! Cross-user by nature: only the API's error capture, the owner's page and
//! the daily cleanup call these.

use serde::Serialize;
use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;

use crate::Result;

/// One error to keep. Every field is already cut and cleaned by the API.
#[derive(Debug, Clone, Default)]
pub struct NewError {
    pub source: &'static str,
    pub kind: String,
    pub method: String,
    pub route: String,
    pub status: i32,
    pub code: String,
    pub location: String,
    pub message: String,
    pub trace_id: String,
    pub release: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorRow {
    pub id: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub occurred_at: OffsetDateTime,
    pub source: String,
    pub kind: String,
    pub method: String,
    pub route: String,
    pub status: i32,
    pub code: String,
    pub location: String,
    pub message: String,
    pub trace_id: String,
    pub release: String,
    pub fingerprint: String,
}

/// A group of like errors: the newest one's details plus counts.
#[derive(Debug, Clone, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorGroup {
    pub fingerprint: String,
    pub count: i64,
    pub last_day: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub first_seen: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub last_seen: OffsetDateTime,
    pub source: String,
    pub kind: String,
    pub method: String,
    pub route: String,
    pub status: i32,
    pub code: String,
    pub location: String,
    pub message: String,
    pub trace_id: String,
}

const COLUMNS: &str = "id, occurred_at, source, kind, method, route, status, code, location, \
                       message, trace_id, release, fingerprint";

/// Keeps a batch in one round trip. The fingerprint ignores digits in the
/// message, so "took 812 ms" and "took 95 ms" group together.
pub async fn insert(db: impl PgExecutor<'_>, rows: &[NewError]) -> Result<u64> {
    if rows.is_empty() {
        return Ok(0);
    }
    let col = |f: fn(&NewError) -> String| rows.iter().map(f).collect::<Vec<_>>();
    Ok(sqlx::query(
        "INSERT INTO error_log
           (source, kind, method, route, status, code, location, message, trace_id, release, fingerprint)
         SELECT s, k, m, r, st, c, l, msg, t, rel,
                md5(concat_ws('|', s, k, m, r, c, l,
                              left(regexp_replace(msg, '[0-9]+', '#', 'g'), 160)))
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::text[],
                     $7::text[], $8::text[], $9::text[], $10::text[])
              AS x(s, k, m, r, st, c, l, msg, t, rel)",
    )
    .bind(col(|e| e.source.to_owned()))
    .bind(col(|e| e.kind.clone()))
    .bind(col(|e| e.method.clone()))
    .bind(col(|e| e.route.clone()))
    .bind(rows.iter().map(|e| e.status).collect::<Vec<_>>())
    .bind(col(|e| e.code.clone()))
    .bind(col(|e| e.location.clone()))
    .bind(col(|e| e.message.clone()))
    .bind(col(|e| e.trace_id.clone()))
    .bind(col(|e| e.release.clone()))
    .execute(db)
    .await?
    .rows_affected())
}

/// Groups seen in the last `days`, most recently seen first.
pub async fn groups(db: impl PgExecutor<'_>, days: i32, limit: i64) -> Result<Vec<ErrorGroup>> {
    Ok(sqlx::query_as(
        "SELECT * FROM (
           SELECT DISTINCT ON (fingerprint)
                  fingerprint,
                  count(*) OVER w AS count,
                  count(*) FILTER (WHERE occurred_at > now() - interval '1 day') OVER w AS last_day,
                  min(occurred_at) OVER w AS first_seen,
                  occurred_at AS last_seen,
                  source, kind, method, route, status, code, location, message, trace_id
           FROM error_log
           WHERE occurred_at > now() - make_interval(days => $1)
           WINDOW w AS (PARTITION BY fingerprint)
           ORDER BY fingerprint, occurred_at DESC
         ) g
         ORDER BY last_seen DESC
         LIMIT $2",
    )
    .bind(days)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

/// The newest occurrences: of one group when `fingerprint` is given, of one
/// trace (a browser report and the server error it led to) when `trace_id` is.
pub async fn recent(
    db: impl PgExecutor<'_>,
    fingerprint: Option<&str>,
    trace_id: Option<&str>,
    limit: i64,
) -> Result<Vec<ErrorRow>> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM error_log
         WHERE ($1::text IS NULL OR fingerprint = $1)
           AND ($2::text IS NULL OR trace_id = $2)
         ORDER BY occurred_at DESC, id DESC
         LIMIT $3"
    ))
    .bind(fingerprint)
    .bind(trace_id)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

/// The daily cleanup: rows older than `days`, and all but the newest `keep`
/// (so a flood of reports can't fill the database).
pub async fn drop_old(db: impl PgExecutor<'_> + Copy, days: i32, keep: i64) -> Result<u64> {
    let old =
        sqlx::query("DELETE FROM error_log WHERE occurred_at < now() - make_interval(days => $1)")
            .bind(days)
            .execute(db)
            .await?
            .rows_affected();
    let over = sqlx::query(
        "DELETE FROM error_log
         WHERE id < (SELECT id FROM error_log ORDER BY id DESC OFFSET $1 LIMIT 1)",
    )
    .bind(keep)
    .execute(db)
    .await?
    .rows_affected();
    Ok(old + over)
}
