-- migrations/020_semantic_match.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/020_semantic_match.sql
--
-- AI resume match (crates/accounts/src/matching/semantic.rs,
-- crates/accounts/src/match_review.rs, crates/api/src/semantic.rs):
-- Gemini embeddings searched with pgvector, and Gemini's review of a match.
--
-- Until this is applied the match works as before (rules only): the AI
-- parts are skipped and the new routes answer 503.
--
-- Needs the pgvector extension. Neon has it on every plan (free included);
-- local and CI Postgres use the pgvector/pgvector image.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- - job_embeddings: each job's vector (public job data, plaintext), with an
--   HNSW index for "which jobs fit this resume". Deleted with the job;
--   made again when its title or description changes (text_md5) or the
--   model changes.
-- - resumes.embedding: the resume's vector, encrypted by the application
--   like resumes.text (a vector says a lot about the text). Cleared whenever
--   the text is rewritten; deleted with the resume.
-- - match_reviews: Gemini's review of how a user's resumes fit one job,
--   encrypted (it quotes the resumes). A cache: deleted with the user or the
--   job, cleared when a resume's text changes.

BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS job_embeddings (
  job_id      INTEGER     PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
  text_md5    TEXT        NOT NULL,
  model       TEXT        NOT NULL,
  embedding   vector(768) NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- No HNSW index: migration 030 dropped it (never used, 151 MB of Neon's 0.5 GB);
-- the nearest-job search scans the vectors directly.

ALTER TABLE resumes ADD COLUMN IF NOT EXISTS embedding BYTEA;  -- encrypted

CREATE TABLE IF NOT EXISTS match_reviews (
  user_id     UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  job_id      INTEGER     NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  review      BYTEA       NOT NULL,  -- encrypted
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, job_id)
);

COMMIT;
