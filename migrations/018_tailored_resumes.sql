-- migrations/018_tailored_resumes.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/018_tailored_resumes.sql
--
-- "Tailored resumes" (crates/api/src/tailor.rs): a resume tailored to one
-- company's job(s), saved from the LaTeX editor after the truth check
-- passed. One per company per user (the unique key), so every role at a
-- company gets the same resume; deleting the resume deletes the row.
--
-- APPLY THIS BEFORE DEPLOYING THE TAILOR ROUTES. While the table is missing
-- /api/me/tailored answers 503, and resumes, matching and autofill work as
-- before (they read it best effort).
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- Stored in the clear, like the apply queue: the company, the role titles,
-- the board job ids and the mode. The resume itself is the usual encrypted
-- resume row, object and LaTeX source.

BEGIN;

CREATE TABLE IF NOT EXISTS tailored_resumes (
  resume_id      UUID        PRIMARY KEY REFERENCES resumes (id) ON DELETE CASCADE,
  user_id        UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- companyKey() in web/src/latex/tailor.js: "Acme, Inc." and "ACME" are one.
  company_key    TEXT        NOT NULL CHECK (company_key <> ''),
  company        TEXT        NOT NULL,
  roles          TEXT[]      NOT NULL DEFAULT '{}',
  mode           TEXT        NOT NULL CHECK (mode IN ('honest', 'aggressive')),
  job_ids        INTEGER[]   NOT NULL DEFAULT '{}',
  -- The resume it was tailored from (its LaTeX source).
  base_resume_id UUID        REFERENCES resumes (id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT tailored_resumes_one_per_company UNIQUE (user_id, company_key)
);

COMMIT;
