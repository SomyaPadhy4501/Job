-- migrations/025_alexa.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/025_alexa.sql
--
-- Alexa (crates/api/src/alexa.rs): the "Job Board" skill talks to the board
-- the way the Siri shortcut does, and is linked to a board account with
-- Alexa's standard account linking (OAuth 2.0, authorization code grant).
--
-- `alexa_codes`: short-lived, single-use codes, stored only as SHA-256.
--   kind 'grant': the authorization code handed to Amazon after the user
--     allowed the link (5 minutes), bound to the redirect URI it was asked for.
--   kind 'link': a code the user reads off the board's Alexa page and types
--     on the linking page, for an Alexa app browser that isn't signed in to
--     the board (Google sign-in doesn't work in every in-app browser)
--     (10 minutes).
-- `alexa_links`: one row per linked Alexa account. The access token Alexa
--   sends is an `api_tokens` row with scope 'alexa' (`token_id`, shown in
--   Settings as "Alexa"); the refresh token that renews it is stored only as
--   SHA-256, with the one before it, so a refresh Amazon retries after a lost
--   answer still works. Revoking the token in Settings, or unlinking on the
--   Alexa page, ends the link.
--
-- APPLY THIS BEFORE DEPLOYING the API with /api/alexa: until then linking
-- answers 500 and the skill says the board had a problem. Nothing else is
-- affected.
--
-- Additive and idempotent, one transaction. Safe to re-run. Nothing personal
-- is stored: ids, hashes and times. Deleting the user deletes the rows.

BEGIN;

CREATE TABLE IF NOT EXISTS alexa_codes (
  code_hash    BYTEA       PRIMARY KEY,
  kind         TEXT        NOT NULL CHECK (kind IN ('grant', 'link')),
  user_id      UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri TEXT        NOT NULL DEFAULT '',
  expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alexa_codes_expires ON alexa_codes (expires_at);

CREATE TABLE IF NOT EXISTS alexa_links (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_id          UUID        REFERENCES api_tokens (id) ON DELETE SET NULL,
  refresh_hash      BYTEA       NOT NULL UNIQUE,
  prev_refresh_hash BYTEA       UNIQUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  refreshed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_alexa_links_user ON alexa_links (user_id);

COMMIT;
