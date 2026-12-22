-- migrations/029_queue_resume_tailored.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/029_queue_resume_tailored.sql
-- (Number set at merge time: 028 went to 028_ai_tags on main, so this is 029.)
--
-- The resume a queued application attaches, when the user chose it on the
-- board's Auto-apply step (web/src/components/ApplyFlow.jsx): one of their
-- resumes as it is (`resume_id`, migration 023), or the tailored resume they
-- approved for this company. A tailored resume lives only on the user's
-- device (R-J6): the extension's copy (`local:<company key>`) and the apply
-- agent's folder. So the server keeps only this flag, never the resume, and
-- `resume_id` stays the resume it was tailored from.
--
-- APPLY THIS BEFORE DEPLOYING the API that reads it: until then every queue
-- read fails (the column is in its select list).
--
-- Additive and idempotent, one transaction. Safe to re-run.

BEGIN;

ALTER TABLE apply_queue ADD COLUMN IF NOT EXISTS resume_tailored BOOLEAN NOT NULL DEFAULT false;

COMMIT;
