-- migrations/030_drop_embeddings_hnsw.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/030_drop_embeddings_hnsw.sql
--
-- Drops the HNSW index on job_embeddings (made by 020, rebuilt by 021).
-- Measured 2026-12-22: 151 MB, a third of the database on Neon's 0.5 GB free
-- tier, and 0 index scans while the table's primary key had millions. With
-- ~19k job vectors the planner scans them directly, so the nearest-job search
-- (crates/db/src/semantic.rs nearest_jobs) returns the same rows without it.
-- 020 and 021 no longer create it, so re-running every file keeps it gone.
--
-- Drops an index only, no data. To bring it back:
--   CREATE INDEX idx_job_embeddings_hnsw ON job_embeddings USING hnsw (embedding vector_cosine_ops);
--
-- Idempotent.

DROP INDEX IF EXISTS idx_job_embeddings_hnsw;
