-- migrations/017_voice.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/017_voice.sql
--
-- Talking to the board (Siri through Apple Shortcuts, or the board's own
-- "Talk to the board" box): `voice_sessions` remembers, per user and for
-- 30 minutes, the last list of jobs read out (so "queue number 2", "queue
-- them" and "more" work), the job last talked about, a batch of jobs
-- waiting for the user's "yes" before they are queued, and the queue items
-- whose questions the user skipped in this conversation. Only ids and a
-- short description of the last list ("rust jobs from the last hour") are
-- kept, never the sentences said.
--
-- Answering the apply agent's questions by voice uses `chat_pending`
-- (016) with channel 'voice'.
--
-- Voice tokens are `api_tokens` rows with scope 'voice' (no schema change).
--
-- APPLY THIS BEFORE DEPLOYING the API with /api/voice: until then every
-- voice request answers 500.
--
-- Idempotent, one transaction. Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS voice_sessions (
  user_id     UUID        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  jobs        INTEGER[]   NOT NULL DEFAULT '{}',  -- the last list, in the order read out
  shown       INTEGER     NOT NULL DEFAULT 0,     -- how many of `jobs` were read out
  label       TEXT        NOT NULL DEFAULT '',    -- what the list is ("rust jobs from the last hour")
  focus       INTEGER,                            -- the job last talked about
  offer       INTEGER[],                          -- jobs waiting for a yes to be queued
  skipped     UUID[]      NOT NULL DEFAULT '{}',  -- queue items whose questions were skipped
  expires_at  TIMESTAMPTZ NOT NULL
);

COMMIT;
