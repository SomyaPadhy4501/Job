-- migrations/021_embeddings_1024.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/021_embeddings_1024.sql
--
-- AI resume match vectors go from 768 to 1,024 numbers
-- (crates/accounts/src/matching/semantic.rs, DIMS): Cloudflare Workers AI's
-- bge-m3 makes 1,024, and Gemini is asked for as many when it's used
-- instead. Needs migration 020.
--
-- The stored job vectors are the old size and can't be converted, so they're
-- deleted with the change; the embed workflow (or the next collect, or a
-- match being opened) makes them again. Resume vectors live encrypted in
-- resumes.embedding and are remade on their own when the model changes.
--
-- Idempotent, one transaction: does nothing once the column is 1,024.

BEGIN;

DO $$
BEGIN
  IF (SELECT atttypmod FROM pg_attribute
      WHERE attrelid = 'job_embeddings'::regclass
        AND attname = 'embedding' AND NOT attisdropped) <> 1024 THEN
    DROP INDEX IF EXISTS idx_job_embeddings_hnsw;
    DELETE FROM job_embeddings;
    ALTER TABLE job_embeddings ALTER COLUMN embedding TYPE vector(1024);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_job_embeddings_hnsw
  ON job_embeddings USING hnsw (embedding vector_cosine_ops);

COMMIT;
