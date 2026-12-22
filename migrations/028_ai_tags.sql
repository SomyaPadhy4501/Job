-- migrations/028_ai_tags.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/028_ai_tags.sql
--
-- AI role and sponsorship tags (AI_TAGGING.md). After each collect, the Node API's
-- POST /admin/ai-tag has Gemini read postings it hasn't read yet and writes its
-- verdict into the usual role_type / sponsorship / restriction columns. These
-- columns record what it read:
--   ai_tag_key    '<version>:' || md5(job_title || '|' || description) of the text
--                 the model read. src/db/pg.js upsertJob keeps the AI verdict while
--                 a re-fetched posting still matches it and clears the key (so the
--                 posting is read again) when the text changes. NULL = not read.
--   ai_tag_model  the model that answered.
--   ai_tag_quote  the posting's own sentence the sponsorship verdict rests on
--                 (empty when the posting says nothing about sponsorship).
--
-- APPLY THIS BEFORE DEPLOYING THE CODE THAT READS IT: the collect's upsert reads
-- and writes ai_tag_key, so without this column every collect fails to save.
--
-- Additive and idempotent, one transaction. Safe to re-run.

BEGIN;

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_tag_key   TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_tag_model TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_tag_quote TEXT;

-- The endpoint asks for unread US postings, newest first.
CREATE INDEX IF NOT EXISTS idx_jobs_ai_tag_unread
  ON jobs (first_seen_at DESC)
  WHERE ai_tag_key IS NULL AND country = 'US';

COMMIT;
