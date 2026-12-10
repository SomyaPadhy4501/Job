-- migrations/024_ai_resume_scores.sql (was 016_ai_resume_scores.sql on feat/autofill)
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/024_ai_resume_scores.sql
--
-- AI resume scores (crates/api/src/ai_scores.rs): when a signed-in user opens
-- a job on the board, every one of their resumes is scored against the job's
-- description by the AI (one request for all of them), and the result is kept
-- here so reopening the job shows the same scores without asking again. A
-- row is replaced when the user's resumes or the job's description change
-- (its `fingerprint`), and deleted 30 days after it was made (daily cleanup).
--
-- APPLY THIS BEFORE DEPLOYING THE AI-SCORES ROUTE. Without it the route
-- answers 503; nothing else is affected.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- Stored in the clear: which user and job, the fingerprint (a hash of the
-- resume ids, file hashes and the description), which model answered, when.
-- Encrypted by the application (BYTEA column marked "encrypted"): the scores,
-- verdicts, strengths and gaps, bound to the user id. Deleting the user
-- deletes them.

BEGIN;

CREATE TABLE IF NOT EXISTS resume_ai_scores (
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id      INTEGER     NOT NULL,
  fingerprint TEXT        NOT NULL,
  model       TEXT        NOT NULL,
  scores      BYTEA       NOT NULL,  -- encrypted
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, job_id)
);

-- The daily cleanup's sweep.
CREATE INDEX IF NOT EXISTS idx_resume_ai_scores_created ON resume_ai_scores (created_at);

COMMIT;
