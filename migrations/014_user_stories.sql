-- migrations/014_user_stories.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/014_user_stories.sql
--
-- "Your story" (Profile page): the documents a user writes about themselves
-- (USER, SOUL, STORIES, NOTES) so AI drafts can answer "Why this role?" and
-- "Tell us about a time…" with their own plans, voice and true stories
-- (crates/api/src/story.rs). Only the drafting server reads them; the
-- extension never gets them.
--
-- APPLY THIS BEFORE DEPLOYING THE STORY ROUTES. While the table is missing
-- /api/me/story answers 503 and drafts work without a story.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- Stored in the clear: when it was last saved. Encrypted by the application
-- (BYTEA column marked "encrypted"): `{user, soul, stories, notes}` in
-- `story_data`, bound to the user id. Deleting the user deletes the row.

BEGIN;

CREATE TABLE IF NOT EXISTS user_stories (
  user_id     UUID        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  story_data  BYTEA       NOT NULL,                       -- encrypted
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
