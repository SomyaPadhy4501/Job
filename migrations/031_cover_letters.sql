-- migrations/031_cover_letters.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/031_cover_letters.sql
--
-- AI cover letters (crates/api/src/letters.rs): one written for a job from
-- one of the user's resumes, typed into the form's text box or attached as
-- the PDF made from it.
--
-- APPLY THIS BEFORE DEPLOYING THE LETTER ROUTES. While the table is missing
-- /api/autofill/cover answers 503 and cover letters are left to the user, as
-- before; nothing else reads it.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- The letter itself is encrypted (accounts::crypto Field::CoverLetter,
-- cover_letters.letter_data); its PDF is an object in the resume bucket. In
-- the clear, like the apply queue: the company, the role and the file name.

BEGIN;

CREATE TABLE IF NOT EXISTS cover_letters (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Company and role, letters and digits only: the same job on another page.
  job_key      TEXT        NOT NULL CHECK (job_key <> ''),
  company      TEXT        NOT NULL,
  title        TEXT        NOT NULL,
  -- The resume it was written from.
  resume_id    UUID        REFERENCES resumes (id) ON DELETE SET NULL,
  letter_data  BYTEA       NOT NULL,
  file_name    TEXT        NOT NULL,
  object_key   TEXT        NOT NULL,
  size_bytes   INTEGER     NOT NULL,
  -- You asked for a new one ("New AI answers"): kept, never offered again.
  superseded   BOOLEAN     NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cover_letters_job ON cover_letters (user_id, job_key, created_at DESC);

-- No way of deleting a letter (the account's deletion included) forgets its
-- PDF: the same queue as the resumes' files (004).
DROP TRIGGER IF EXISTS trg_cover_letters_queue_object_deletion ON cover_letters;
CREATE TRIGGER trg_cover_letters_queue_object_deletion
  AFTER DELETE ON cover_letters
  FOR EACH ROW EXECUTE FUNCTION queue_resume_object_deletion();

COMMIT;
