-- migrations/011_resume_match.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/011_resume_match.sql
--
-- Resume match scores (crates/accounts/src/matching, crates/api/src/matching.rs):
-- every resume scored against one job.
--
-- APPLY THIS BEFORE DEPLOYING THE MATCH ROUTES. While it's missing those
-- routes answer 503; uploads and everything else keep working (the resume
-- text is written best-effort).
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- - resumes.text: the text extracted from the file (what an employer reads),
--   encrypted by the application. The matcher reads projects and the summary
--   from it, which the parsed fields leave out. Rewritten on every parse, so a
--   replaced file never keeps the old text. Deleted with the resume.
-- - job_match_cache: the skills found in each job's description (public job
--   data, plaintext), for how rare each skill is across the board. Deleted
--   with the job; rebuilt when the description or the matcher changes.
-- - match_choices: which resume a user picked for a job, with the numbers the
--   scorer gave each resume then (no resume text). Used to tune the scorer's
--   weights. Deleted with the user; swept after a year.
-- - apply_queue.resume_id: the resume a queued application was sent with.

BEGIN;

ALTER TABLE resumes ADD COLUMN IF NOT EXISTS text BYTEA;  -- encrypted

CREATE TABLE IF NOT EXISTS job_match_cache (
  job_id      INTEGER     PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
  desc_md5    TEXT        NOT NULL,
  version     SMALLINT    NOT NULL,
  skills      TEXT[]      NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS match_choices (
  id                BIGSERIAL   PRIMARY KEY,
  user_id           UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  job_id            INTEGER,    -- no foreign key: jobs go after 14 days, the pick stays
  resume_id         UUID        NOT NULL,
  source            TEXT        NOT NULL CHECK (source IN ('board', 'extension', 'queue')),
  changed_from_top  BOOLEAN     NOT NULL,
  features          JSONB       NOT NULL,
  scorer_version    SMALLINT    NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_match_choices_created ON match_choices (created_at);
CREATE INDEX IF NOT EXISTS idx_match_choices_user ON match_choices (user_id);

ALTER TABLE apply_queue
  ADD COLUMN IF NOT EXISTS resume_id UUID REFERENCES resumes (id) ON DELETE SET NULL;

COMMIT;
