-- migrations/027_agent_pairings.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/027_agent_pairings.sql
--
-- Pairing the apply agent (crates/api/src/pairing.rs): the install command
-- on the Auto-apply page carries no keys. The installer asks for a pairing
-- (POST /api/agent/pair) and gets a short code and a long secret. It opens
-- the board at /auto-apply?pair=<code>, where the signed-in user approves it
-- (POST /api/me/agent-pair), which records the user here. The installer then
-- trades its secret for the agent's two keys once (POST /api/agent/pair/claim),
-- and the row is deleted.
--
-- `agent_pairings`: one row per pending pairing, 15 minutes at most. Only
-- SHA-256 hashes of the code and the secret are stored; `user_id` stays NULL
-- until approval. The keys are made at claim time, never stored here.
--
-- APPLY THIS BEFORE DEPLOYING the API with /api/agent/pair: until then the
-- installer can't pair (it says so) and the Connect button answers an error.
-- Nothing else is affected.
--
-- Additive and idempotent, one transaction. Safe to re-run. Nothing personal
-- is stored: hashes, an id and a time. Deleting the user deletes the rows.

BEGIN;

CREATE TABLE IF NOT EXISTS agent_pairings (
  secret_hash BYTEA       PRIMARY KEY,
  code_hash   BYTEA       NOT NULL UNIQUE,
  user_id     UUID        REFERENCES users (id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_pairings_expires ON agent_pairings (expires_at);

COMMIT;
