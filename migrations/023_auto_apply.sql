-- migrations/023_auto_apply.sql (was 015_auto_apply.sql on feat/autofill)
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/023_auto_apply.sql
--
-- Auto-apply (crates/api/src/queue.rs, docs/agent-apply.md): the extension
-- fills an application in a background window and stores a summary of
-- everything it entered; the user reads it on the Queue page and approves
-- it; only then does the extension submit, and only what was approved.
--
-- Every status of both ways of applying: the apply agent's
-- `submitted_by_agent` (015_agent_submit.sql) and auto-apply's below.
-- migrate.yml re-runs every file in order, so 015_agent_submit.sql sets the
-- same full list: a narrower one there would fail on rows auto-apply wrote.
--
-- Who works which job (owner's call, 2026-12-10): auto-apply in the
-- extension on the systems it's ready for (api::queue::AUTO_APPLY_READY);
-- the apply agent (agent/) and Muse on every other site (db::claims).
--
-- New statuses, in order: queued -> filling ("Pending") -> prepared
-- ("Approval needed") -> approved -> submitting -> submitted, with needs_you
-- whenever something stops it. The user alone moves prepared -> approved, and
-- only for the summary they read (approved_sha).
--
-- APPLY THIS BEFORE DEPLOYING THE AUTO-APPLY ROUTES. Without it they answer
-- 503; the rest of the queue works as before.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- Jobs pasted as a link that aren't on the board get queue items too: their
-- job_id is NULL, and their link keeps them unique per user.
--
-- Stored in the clear: whether an item is auto-applied, the summary's hash,
-- the hash the user approved, when the extension took the item, and which of
-- the user's resumes they picked for it (cleared if that resume is deleted).
-- Encrypted by the application (BYTEA columns marked "encrypted"): the summary
-- itself (every question and answer), and the answers the user typed on the
-- Queue page for questions the fill couldn't answer, bound to the user id.
-- Deleting the user or the queue item deletes them.

BEGIN;

ALTER TABLE apply_queue DROP CONSTRAINT IF EXISTS apply_queue_status_check;
ALTER TABLE apply_queue ADD CONSTRAINT apply_queue_status_check CHECK (status IN (
  'queued', 'filling', 'prepared', 'approved', 'submitting', 'submitted',
  'needs_you', 'submitted_by_you', 'submitted_by_agent', 'skipped'
));

ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS auto_apply   BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS summary      BYTEA;        -- encrypted
ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS summary_sha  TEXT;         -- sha256 of the summary, hex
ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS approved_sha TEXT;         -- the summary the user approved
ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS claimed_at   TIMESTAMPTZ;  -- when the extension took it
ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS answers      BYTEA;        -- encrypted: the user's answers for this job, and AI drafts kept from the last fill
ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS resume_id    UUID REFERENCES resumes(id) ON DELETE SET NULL;  -- picked for auto-apply; NULL = best match

-- A pasted link that isn't on the board: no job id, one item per link.
ALTER TABLE apply_queue ALTER COLUMN job_id DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_apply_queue_user_link
  ON apply_queue (user_id, apply_url) WHERE job_id IS NULL;

-- The extension's next piece of work: one user's auto-apply items by status.
CREATE INDEX IF NOT EXISTS idx_apply_queue_auto
  ON apply_queue (user_id, status, updated_at) WHERE auto_apply;

COMMIT;
