-- migrations/019_gmail_accounts.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/019_gmail_accounts.sql
--
-- Connectors: more than one Gmail account per user (at most 5, enforced by
-- the API, `db::connectors::MAX_GMAIL`). Each row is one Google account's
-- read-only grant, read the same way as before (crates/api/src/connectors.rs):
-- only job-site mail from the last 15 minutes, only the code or link used,
-- nothing stored. A code lookup searches every row and takes the newest
-- fitting message.
--
-- Each row gets its own id, which becomes the primary key in place of
-- user_id. An existing connection keeps working as the user's first
-- account: its grant is still encrypted with the user's id, so nothing is
-- re-encrypted. Which Google account a row is stays encrypted too (the
-- API compares the decrypted account id on reconnect), so no new column
-- holds an address in the clear.
--
-- APPLY THIS JUST BEFORE DEPLOYING THE API THAT READS IT. Between the two,
-- the old API still reads and fills codes, but a new connect fails
-- ("unavailable"), since its upsert relied on the user_id key; the new API
-- needs the id column.
--
-- Idempotent, one transaction. Safe to re-run.

BEGIN;

ALTER TABLE gmail_connections
  ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid();

-- Move the primary key from user_id to id, once.
DO $$
DECLARE
  old_key TEXT;
BEGIN
  SELECT c.conname INTO old_key
  FROM pg_constraint c
  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
  WHERE c.conrelid = 'gmail_connections'::regclass
    AND c.contype = 'p'
    AND a.attname = 'user_id';
  IF old_key IS NOT NULL THEN
    EXECUTE format('ALTER TABLE gmail_connections DROP CONSTRAINT %I', old_key);
    ALTER TABLE gmail_connections ADD CONSTRAINT gmail_connections_pkey PRIMARY KEY (id);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS gmail_connections_user ON gmail_connections (user_id, created_at);

COMMIT;
