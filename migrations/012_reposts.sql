-- migrations/012_reposts.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/012_reposts.sql
--
-- Repost tracking (src/db/reposts.js): the board tags a job "Reposted" when
-- the employer takes a role down and puts it back, or re-dates a role the
-- board has known for over a week as if it were new. Both are signs of a
-- listing that stays up whether or not anyone is hired from it.
--
-- APPLY THIS BEFORE DEPLOYING THE CODE THAT WRITES THESE COLUMNS: the collect
-- writes them on every row and /jobs selects them.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- - job_history: one row per role (the jobs dedupe_key), kept for 120 days
--   after the role was last seen, so a role deleted as closed or aged out is
--   still known when it comes back. Public job data only.
-- - jobs.repost_count: how many times that has happened.
-- - jobs.listed_since: when the board first saw the role, across reposts.

BEGIN;

CREATE TABLE IF NOT EXISTS job_history (
  role_key       TEXT    PRIMARY KEY,
  first_seen_at  TEXT    NOT NULL,
  last_seen_at   TEXT    NOT NULL,
  last_posted    TEXT,
  repost_count   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_job_history_last_seen ON job_history (last_seen_at);

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS repost_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS listed_since TEXT;

COMMIT;
