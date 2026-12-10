-- migrations/022_board_ai_check.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/022_board_ai_check.sql
--
-- The board's AI check (crates/api/src/board_check.rs, POST /api/cron/board-check):
-- for US-board postings the rules can't settle, Groq reads the sentences about
-- location, sponsorship and citizenship and says whether a person in the US
-- can take the job and whether it refuses sponsorship. The verdict is kept
-- here, apart from the rule columns (`country`, `sponsorship`, `restriction`),
-- which every collect rewrites.
--
--   ai_key          md5 of what was read (title, location, description) and the
--                   check's version. NULL: not read yet. A changed posting is
--                   read again.
--   ai_us           1 a person in the US can take it, 0 the posting says it's
--                   abroad, NULL unread or unsure. The US board hides 0 unless
--                   asked (?abroad=all).
--   ai_country      ISO 3166 alpha-2 the AI placed the job in, when it said.
--   ai_restriction  '' | NO_SPONSORSHIP | CITIZENSHIP | CLEARANCE: hidden with
--                   the rule restrictions (?restriction=hide, the default).
--   ai_note         the posting's own words the verdict rests on (shown on the card).
--   ai_model        which model read it.
--
-- APPLY THIS BEFORE DEPLOYING the code: /jobs selects and filters on these
-- columns, so without them every board request answers 500.
--
-- Additive and idempotent, one transaction. ADD COLUMN with a constant
-- default is catalog-only in Postgres 11+.

BEGIN;

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_key         TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_us          SMALLINT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_country     TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_restriction TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_note        TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ai_model       TEXT;

-- The few rows the check hides.
CREATE INDEX IF NOT EXISTS idx_jobs_ai_hidden ON jobs (id) WHERE ai_us = 0 OR ai_restriction <> '';

COMMIT;
