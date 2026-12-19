-- migrations/027_error_log.sql
-- Run with migrate.yml (verify, then apply), or: psql $DATABASE_URL -v ON_ERROR_STOP=1 -f migrations/027_error_log.sql
--
-- The owner's error page (crates/api/src/errors.rs, web page /settings/errors): the
-- API's own failures (5xx answers, panics, `tracing::error!` lines inside a
-- request) and the web app's error reports (POST /api/telemetry/browser) are
-- kept here, so they can be read without Grafana or any other service.
-- Each row says where the error happened: the route template or page, the
-- status and error code, the file:line (or script:line), the trace id.
-- Rows are deleted after 30 days by the daily cleanup.
--
-- APPLY THIS BEFORE DEPLOYING THE CODE THAT WRITES IT. Without it the error
-- page answers 503 and errors are simply not kept; nothing else is affected.
--
-- Additive and idempotent, one transaction. Safe to re-run.
--
-- No personal data (R-A8): no user id, IP, cookie, token, query string or
-- request body. Messages are cut to 500 characters and the API blanks URL
-- paths, e-mail addresses and long token-like strings in them first.

BEGIN;

CREATE TABLE IF NOT EXISTS error_log (
  id          BIGSERIAL   PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source      TEXT        NOT NULL,             -- 'server' or 'browser'
  kind        TEXT        NOT NULL,             -- server: 5xx/panic/log; browser: error/rejection/fetch/react
  method      TEXT        NOT NULL DEFAULT '',
  route       TEXT        NOT NULL DEFAULT '',  -- route template, or the page path for browser errors
  status      INTEGER     NOT NULL DEFAULT 0,
  code        TEXT        NOT NULL DEFAULT '',  -- ApiError code
  location    TEXT        NOT NULL DEFAULT '',  -- file:line (server) or script:line:column (browser)
  message     TEXT        NOT NULL DEFAULT '',
  trace_id    TEXT        NOT NULL DEFAULT '',
  release     TEXT        NOT NULL DEFAULT '',
  -- Same source, kind, route, code, location and message shape = one group.
  fingerprint TEXT        NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_error_log_occurred ON error_log (occurred_at);
CREATE INDEX IF NOT EXISTS idx_error_log_fingerprint ON error_log (fingerprint, occurred_at);

COMMIT;
