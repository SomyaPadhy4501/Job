-- migrations/026_workday_to_muse.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/026_workday_to_muse.sql
--
-- `users.workday_to_muse`: the user's choice (Auto-apply page) to have Muse,
-- the cloud agent (crates/api/src/muse.rs), fill and send their Workday
-- applications instead of the apply agent on their computer. When it's on,
-- the computer's agent doesn't list or claim a queued Workday job, and Muse
-- takes one even while the computer is running (db::claims). An application
-- the computer's agent already filled, and you approved, is still sent by it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS workday_to_muse BOOLEAN NOT NULL DEFAULT false;
