-- Option A cloud auto-apply (Apify, agent/apify/): one row per user who turns
-- on cloud auto-apply. The user's scoped agentToken, extensionToken and random
-- AES-256-GCM browser-profile key are encrypted together with DATA_KEYS
-- (Field::CloudAgent), never stored in plaintext. Additive + idempotent.
CREATE TABLE IF NOT EXISTS cloud_agents (
  user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled      BOOLEAN NOT NULL DEFAULT false,
  secrets_enc  BYTEA,
  last_run_at  TIMESTAMPTZ,
  last_run_id  TEXT,
  last_error   TEXT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
