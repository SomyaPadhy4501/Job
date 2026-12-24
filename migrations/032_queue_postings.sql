-- migrations/032_queue_postings.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/032_queue_postings.sql
--
-- The job description of a queued link that isn't on the board, read from the
-- link (crates/api/src/posting.rs) or pasted by the user, so a resume can be
-- tailored to it and scored against it like a board job's.
--
-- APPLY THIS BEFORE DEPLOYING THE CODE THAT READS IT. While the table is
-- missing, adding a link with a description answers 500; nothing else does.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- Encrypted by the application (accounts::crypto Field::QueuePosting,
-- queue_postings.posting_data), bound to the user id: a pasted description can
-- hold anything. Removing the queue item, or the user, removes it.

BEGIN;

CREATE TABLE IF NOT EXISTS queue_postings (
  queue_id      UUID        PRIMARY KEY REFERENCES apply_queue (id) ON DELETE CASCADE,
  user_id       UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  posting_data  BYTEA       NOT NULL,                       -- encrypted
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_queue_postings_user ON queue_postings (user_id);

COMMIT;
