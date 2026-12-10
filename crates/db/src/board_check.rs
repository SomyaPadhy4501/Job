//! The board's AI check (`migrations/022_board_ai_check.sql`,
//! `crates/api/src/board_check.rs`): which US-board postings to read, and
//! where the verdict is kept.
//!
//! A posting is read again when what was read changes: `ai_key` is the md5
//! of its title, location and description and the check's version
//! ([`READ_MD5`]).

use sqlx::{FromRow, PgExecutor};

use crate::Result;

/// What the check read, hashed the same way everywhere. `$1` is the version.
const READ_MD5: &str = "md5(job_title || E'\\n' || COALESCE(location, '') || E'\\n' || COALESCE(description, '') || E'\\n' || $1::text)";

/// Rule restrictions that already hide a posting (src/services/clearance.js
/// DISQUALIFYING): nothing for the AI to add.
const HIDDEN: &str = "'CLEARANCE','EXPORT_CONTROL','CITIZENSHIP','GOVERNMENT','DEFENSE_EMPLOYER','NO_SPONSORSHIP','EXCLUDED_EMPLOYER'";

/// Words that make a description worth reading: visas, citizenship, work
/// authorization anywhere; places only when the location is a bare remote.
/// Postgres regular expressions (`~*`). Coarse on purpose: the API picks the
/// sentences (`accounts::board_check::excerpts`) and sends none when there
/// are none.
const VISA_WORDS: &str = r"sponsor|visa|h-?1-?b|citizen|green ?card|permanent (resid|work)|clearance|u\.?s\.? person|itar|authori[sz]ed to work|work authori[sz]ation|eligible to work|right to work|work permit";
const PLACE_WORDS: &str = r"based (in|out of)|located in|reside|relocat|time ?zone|countr|remote (with)?in|remote from|anywhere";
const BARE_REMOTE: &str = r"^[^a-z]*((fully|100%|remote|virtual|anywhere|work from home|wfh|home|distributed|telecommute|first|only|location)[^a-z]*)*$";

/// One posting to read.
#[derive(Debug, Clone, FromRow)]
pub struct CheckJob {
    pub id: i32,
    pub job_title: String,
    pub company_name: String,
    pub location: Option<String>,
    pub description: Option<String>,
}

fn candidates() -> String {
    format!(
        "country = 'US'
           AND restriction NOT IN ({HIDDEN})
           AND COALESCE(description, '') <> ''
           AND COALESCE(date_posted, first_seen_at) >= $2
           AND (ai_key IS NULL OR ai_key <> {READ_MD5})
           AND (description ~* $3 OR (COALESCE(location, '') ~* $5 AND description ~* $4))"
    )
}

/// Postings still to read, newest first. `since` is the board's window
/// (an ISO-8601 time, compared as text like the board does).
pub async fn to_check(
    db: impl PgExecutor<'_>,
    version: u32,
    since: &str,
    limit: i64,
) -> Result<Vec<CheckJob>> {
    Ok(sqlx::query_as(&format!(
        "SELECT id, job_title, company_name, location, description FROM jobs
         WHERE {} ORDER BY id DESC LIMIT $6",
        candidates()
    ))
    .bind(version.to_string())
    .bind(since)
    .bind(VISA_WORDS)
    .bind(PLACE_WORDS)
    .bind(BARE_REMOTE)
    .bind(limit)
    .fetch_all(db)
    .await?)
}

/// How many postings are still to read.
pub async fn remaining(db: impl PgExecutor<'_>, version: u32, since: &str) -> Result<i64> {
    Ok(
        sqlx::query_scalar(&format!("SELECT count(*) FROM jobs WHERE {}", candidates()))
            .bind(version.to_string())
            .bind(since)
            .bind(VISA_WORDS)
            .bind(PLACE_WORDS)
            .bind(BARE_REMOTE)
            .fetch_one(db)
            .await?,
    )
}

/// The check's verdict on one posting.
#[derive(Debug, Clone, Default)]
pub struct Saved<'a> {
    pub us: Option<bool>,
    pub country: Option<&'a str>,
    pub restriction: &'a str,
    pub note: Option<&'a str>,
    /// `None` when nothing was sent (no sentence worth reading).
    pub model: Option<&'a str>,
}

/// Stores a verdict and marks the posting read as it is now.
pub async fn save(db: impl PgExecutor<'_>, version: u32, id: i32, v: &Saved<'_>) -> Result<()> {
    sqlx::query(&format!(
        "UPDATE jobs SET ai_key = {READ_MD5}, ai_us = $3, ai_country = $4,
                ai_restriction = $5, ai_note = $6, ai_model = $7
         WHERE id = $2"
    ))
    .bind(version.to_string())
    .bind(id)
    .bind(v.us.map(i16::from))
    .bind(v.country)
    .bind(v.restriction)
    .bind(v.note)
    .bind(v.model)
    .execute(db)
    .await?;
    Ok(())
}

/// How many board postings the check hides, for the cron's answer.
pub async fn hidden(db: impl PgExecutor<'_>) -> Result<(i64, i64)> {
    Ok(sqlx::query_as(
        "SELECT count(*) FILTER (WHERE ai_us = 0), count(*) FILTER (WHERE ai_restriction <> '')
         FROM jobs WHERE country = 'US'",
    )
    .fetch_one(db)
    .await?)
}
