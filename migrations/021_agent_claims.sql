-- migrations/021_agent_claims.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/021_agent_claims.sql
--
-- Two kinds of apply agent can work one user's queue: the runner on the
-- user's computer (`pc`, agent/run.js) and Muse, the user's cloud agent
-- (`muse`, through /api/mcp). A queued item is worked by one of them at a
-- time: `claimed_by` says which, until `claimed_until`. A claim that runs
-- out (the agent stopped half way) frees the item again. The PC goes first:
-- Muse only takes items while the PC hasn't checked in for a few minutes
-- (api/src/muse.rs).
--
-- APPLY THIS BEFORE DEPLOYING the API that claims items: until then the
-- runner's claim and every Muse call answer 500.
--
-- Idempotent, one transaction. Safe to re-run.

BEGIN;

ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS claimed_by TEXT;
ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS claimed_until TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'apply_queue_claimed_by_check'
  ) THEN
    ALTER TABLE apply_queue
      ADD CONSTRAINT apply_queue_claimed_by_check
      CHECK (claimed_by IS NULL OR claimed_by IN ('pc', 'muse'));
  END IF;
END $$;

COMMIT;
