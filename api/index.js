'use strict';

/**
 * Vercel serverless entry point.
 * Exports the Express app as a single handler so all routes (/jobs, /stats,
 * /health, /admin/*) are served by one function — no need to split.
 *
 * Static frontend (web/dist/) is served by Vercel's CDN directly; the
 * express.static() call in server.js is a no-op in this environment.
 *
 * The test site (any Vercel deployment that isn't production) shares
 * production's database, so there it only reads: /admin/ingest and
 * /admin/collect are refused. READ_ONLY=0|1 overrides, as in the Rust API
 * (docs/environments.md).
 */
// First, before express and pg load, so their instrumentation applies.
require('../src/telemetry').init('jobboard-node-api');
const { createApp } = require('../src/api/server');

function readOnly(env = process.env) {
  const flag = (env.READ_ONLY || '').trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(flag)) return true;
  if (['0', 'false', 'no', 'off'].includes(flag)) return false;
  return Boolean(env.VERCEL_ENV) && env.VERCEL_ENV !== 'production';
}

const app = createApp();

module.exports = readOnly()
  ? (req, res) => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return app(req, res);
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: "This is the test site: it can't change the real database." }));
    }
  : app;
module.exports.readOnly = readOnly;
