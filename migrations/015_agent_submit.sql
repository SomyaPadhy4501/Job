-- migrations/015_agent_submit.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/015_agent_submit.sql
--
-- The apply agent (agent/, docs/agent-apply.md) may now submit an
-- application itself when every auto-submit rule holds. Its submissions get
-- their own status, 'submitted_by_agent', so the queue and its history always
-- say who pressed Submit: 'submitted_by_you' stays the user's alone.
--
-- APPLY THIS BEFORE DEPLOYING THE AGENT SUBMIT ROUTE. Until it is applied, an
-- agent's move to 'submitted_by_agent' fails the CHECK and answers 500.
--
-- Replaces apply_queue's status CHECK (Postgres named the inline one
-- apply_queue_status_check). Idempotent, one transaction. Safe to re-run.

BEGIN;

ALTER TABLE apply_queue DROP CONSTRAINT IF EXISTS apply_queue_status_check;
-- The full list, auto-apply's statuses (023_auto_apply.sql) included:
-- migrate.yml re-runs every file, and a narrower list here would fail on
-- the rows auto-apply wrote.
ALTER TABLE apply_queue ADD CONSTRAINT apply_queue_status_check CHECK (status IN (
  'queued', 'filling', 'prepared', 'approved', 'submitting', 'submitted',
  'needs_you', 'submitted_by_you', 'submitted_by_agent', 'skipped'
));

COMMIT;
