-- migrations/013_levels_countries.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/013_levels_countries.sql
--
-- APPLY THIS BEFORE DEPLOYING THE CODE THAT WRITES THESE COLUMNS: the collect
-- writes them on every row and /jobs selects them.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- - jobs.is_senior: 1 when the posting asks for more than the board's 0-2
--   years, or has a senior title nothing in it brings into range. Such roles
--   used to be dropped at collect time; now they are kept and the board's
--   Level filter hides them by default.
-- - jobs.country: 'US' or 'DE'. Every row before this migration is US: the
--   collect kept nothing else.
-- - jobs.lang: the posting's language when it isn't English ('de'), else NULL.
-- - jobs.title_en / description_en: the English translation of a German
--   posting (src/scripts/translate-jobs.js). NULL until translated, and reset
--   when the posting's text changes.

BEGIN;

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS is_senior      INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS country        TEXT    NOT NULL DEFAULT 'US';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS lang           TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS title_en       TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS description_en TEXT;

CREATE INDEX IF NOT EXISTS idx_jobs_country ON jobs (country);
-- The translator's queue: German postings not yet in English.
CREATE INDEX IF NOT EXISTS idx_jobs_untranslated ON jobs (id) WHERE lang IS NOT NULL AND description_en IS NULL;

COMMIT;
