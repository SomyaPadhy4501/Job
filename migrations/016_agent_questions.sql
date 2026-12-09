-- migrations/016_agent_questions.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/016_agent_questions.sql
--
-- The apply agent leaves an application `needs_you` with the questions it
-- couldn't answer from the profile (`questions`, encrypted JSON: label,
-- required, answered). The user answers them in Telegram: `chat_pending`
-- remembers, per chat, which question the next message answers (or that
-- the next message is a job search). Answers go to the answer bank, never
-- here.
--
-- APPLY THIS BEFORE DEPLOYING the API that reads `apply_queue.questions`:
-- until then every queue read answers 500.
--
-- Idempotent, one transaction. Safe to re-run.

BEGIN;

ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS questions BYTEA;  -- encrypted

CREATE TABLE IF NOT EXISTS chat_pending (
  user_id     UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  channel     TEXT        NOT NULL,
  kind        TEXT        NOT NULL CHECK (kind IN ('answer', 'search')),
  item_id     UUID        REFERENCES apply_queue (id) ON DELETE CASCADE,
  question    INTEGER,
  expires_at  TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, channel)
);

COMMIT;
