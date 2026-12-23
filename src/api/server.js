'use strict';

const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { CONFIG } = require('../config');
const db = require('../db');

const { queryJobs, queryCompanies, queryNewestJobs, getJobById, statsSummary } = db;
const { jobsCache } = require('./cache');
const { collectAll } = require('../services/collect');
const { ingestRows } = require('../services/ingest');
const { tagStored } = require('../services/ai-tagger');
const { modelOptions, configured: aiConfigured } = require('../services/model-options');
const log = require('../logger');
const telemetry = require('../telemetry');

// Free-text filters longer than this are cut: nothing real is this long, and
// an unbounded value makes the LIKE scan and the cache key arbitrarily large.
const MAX_FILTER_CHARS = 200;
// Deepest page served. Past this the OFFSET is only a way to load the database.
const MAX_PAGE = 1000;

const text = (v) => String(v ?? '').trim().slice(0, MAX_FILTER_CHARS);

// Express 4 doesn't catch a rejected promise: the request hangs and Node
// exits on the unhandled rejection. Answer 500 with no details instead.
const safe = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch((err) => {
    telemetry.recordException(err);
    log.error('http.error', { path: req.path, error: err.message });
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong.' });
  });

// The /admin routes. Deny by default: with COLLECT_TOKEN set, only a request
// carrying it (compared in constant time); without one, only a local
// development server answering a request from this machine.
function adminAllowed(req) {
  const expected = process.env.COLLECT_TOKEN;
  if (expected) {
    const given = String(req.get('x-collect-token') || '');
    const digest = (s) => crypto.createHash('sha256').update(s).digest();
    return crypto.timingSafeEqual(digest(given), digest(expected)) ? 'ok' : 'denied';
  }
  const production = process.env.VERCEL || process.env.NODE_ENV === 'production';
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  return !production && local ? 'ok' : 'unconfigured';
}

function requireAdmin(req, res, next) {
  const verdict = adminAllowed(req);
  if (verdict === 'ok') return next();
  if (verdict === 'unconfigured') return res.status(503).json({ error: 'Admin routes are off: COLLECT_TOKEN is not set.' });
  return res.status(401).json({ error: 'Unauthorized' });
}

// POST /admin/ai-tag answers the workflows' CRON_SECRET (Bearer), like the Rust
// cron routes: a GitHub workflow may hold neither COLLECT_TOKEN nor an AI key
// (AGENTS #4), so the key stays here in Vercel's env. Trimmed on both ends
// (pasted secrets carry newlines); under 16 characters counts as unset.
function cronAllowed(req) {
  const expected = String(process.env.CRON_SECRET || '').trim();
  if (expected.length < 16) return 'unconfigured';
  const given = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const digest = (v) => crypto.createHash('sha256').update(v).digest();
  return crypto.timingSafeEqual(digest(given), digest(expected)) ? 'ok' : 'denied';
}

// One call's time budget, inside the function's maxDuration (vercel.json, 60 s).
const AI_TAG_SECONDS = Math.min(50, Math.max(5, Number(process.env.AI_TAG_CALL_SECONDS) || 45));
// Postings read from the DB per call: more than one call can answer (batched
// requests, AI_TAG_BATCH, read several postings each).
const AI_TAG_ROWS = 200;
// Seconds the caller waits before the next call (R-G7: >= 30 s).
const AI_TAG_WAIT = 30;

// Filter parsing shared by /jobs and /companies, so the grouped view and the
// flat list always apply the same filters.
function parseFilters(req) {
  const search = text(req.query.search);
  const title = text(req.query.title);
  const sponsorshipRaw = (req.query.sponsorship || '').toString().toUpperCase();
  const company = text(req.query.company);
  const roleRaw = (req.query.role || '').toString().toUpperCase();
  const levelRaw = (req.query.level || '').toString().toLowerCase();

  // Back-compat: old clients pass ?entry=true; map it to level=entry.
  const entryLegacy =
    String(req.query.entry || '').toLowerCase() === 'true' || req.query.entry === '1';

  const VALID_ROLES = ['SWE', 'MLE', 'AI', 'DS', 'DATA_ENG', 'SRE', 'SECURITY', 'MOBILE'];
  // No level hides senior roles; 'any' shows them too, 'senior' only them.
  const VALID_LEVELS = ['entry', 'mid', 'early', 'senior', 'any'];
  const sponsorship = ['YES', 'NO', 'UNKNOWN'].includes(sponsorshipRaw) ? sponsorshipRaw : '';
  const role = VALID_ROLES.includes(roleRaw) ? roleRaw : '';
  let level = '';
  if (VALID_LEVELS.includes(levelRaw)) level = levelRaw;
  else if (entryLegacy) level = 'entry';
  // Source filter — only let through sources we actually have. Pulled live
  // from the DB rather than hardcoded so new collectors become filterable
  // without a second edit.
  const source = text(req.query.source);

  // Restriction filter — fail CLOSED, unlike the sponsorship whitelist above.
  // An unrecognised `sponsorship` value degrading to "no filter" only widens
  // results, which is harmless. Doing the same here would SHOW clearance and
  // citizens-only roles, which is precisely what this filter exists to
  // prevent — so both the default and the fallback are 'hide'.
  const restrictionRaw = (req.query.restriction || '').toString().toLowerCase();
  const restriction = ['hide', 'all', 'only'].includes(restrictionRaw) ? restrictionRaw : 'hide';

  // 'US' (the default) or 'DE'.
  const country = String(req.query.country || '').toUpperCase() === 'DE' ? 'DE' : 'US';

  // US-board postings the AI check placed abroad: hidden by default, like
  // restriction, and for the same reason the fallback is 'hide'.
  const abroadRaw = (req.query.abroad || '').toString().toLowerCase();
  const abroad = ['hide', 'all', 'only'].includes(abroadRaw) ? abroadRaw : 'hide';

  return { search, title, sponsorship, company, role, level, source, restriction, country, abroad };
}

function parsePage(req) {
  const limit = Math.min(
    CONFIG.maxPageSize,
    Math.max(1, Math.floor(Number(req.query.limit)) || CONFIG.defaultPageSize)
  );
  const page = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(req.query.page)) || 1));
  return { limit, page, offset: (page - 1) * limit };
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // On Vercel, send buffered spans/logs once a response is out (no-op otherwise).
  app.use(telemetry.flushAfterResponse);
  // 8MB ceiling — a full Playwright scrape of 4 big sites rarely exceeds 2-3MB JSON.
  app.use(express.json({ limit: '8mb' }));

  app.use((req, _res, next) => {
    log.debug('http', { method: req.method, url: req.url });
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true, uptime: process.uptime() });
  });

  app.get('/stats', safe(async (_req, res) => {
    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    res.json(await statsSummary());
  }));

  app.get('/jobs', safe(async (req, res) => {
    const filters = parseFilters(req);
    const { limit, page, offset } = parsePage(req);

    // `restriction` MUST be in the cache key — without it a hide= request and
    // an all= request collide and serve each other's bodies for the 30s TTL,
    // and the Vercel edge would pin the wrong one publicly.
    const cacheKey = JSON.stringify({ ...filters, limit, offset });
    const cached = jobsCache.get(cacheKey);
    if (cached) {
      res.setHeader('x-cache', 'HIT');
      return res.json(cached);
    }

    const { total, rows } = await queryJobs({ ...filters, limit, offset });
    const body = {
      data: rows,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      filters,
    };

    jobsCache.set(cacheKey, body);
    res.setHeader('x-cache', 'MISS');
    // Vercel edge cache: serve fresh for 30 s, then stale while revalidating.
    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    res.json(body);
  }));

  // Grouped view: one row per company with its matching role count. The UI
  // expands a company by calling /jobs?company=<name> with the same filters.
  app.get('/companies', safe(async (req, res) => {
    const filters = parseFilters(req);
    const { limit, page, offset } = parsePage(req);
    const cacheKey = JSON.stringify({ route: 'companies', ...filters, limit, offset });
    const cached = jobsCache.get(cacheKey);
    if (cached) {
      res.setHeader('x-cache', 'HIT');
      return res.json(cached);
    }
    const { total, rows } = await queryCompanies({ ...filters, limit, offset });
    // Every company row carries its newest matching job: a single-role
    // company shows it as the row, and a group shows it in its header so the
    // newest posting is visible without expanding. One extra query per page.
    const newest = await queryNewestJobs(filters, rows.map((r) => r.company_name));
    const byCompany = new Map(newest.map(({ rn, ...j }) => [j.company_name, j]));
    for (const r of rows) {
      r.newest = byCompany.get(r.company_name) || null;
      if (r.roles === 1) r.job = r.newest; // kept for older clients
    }
    const body = {
      data: rows,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      filters,
    };
    jobsCache.set(cacheKey, body);
    res.setHeader('x-cache', 'MISS');
    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    res.json(body);
  }));

  app.get('/jobs/:id', safe(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });
    const row = await getJobById(id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.json(row);
  }));

  // Ingest a batch of jobs from an external collector (e.g. the Playwright
  // scraper microservice). Body shape:
  //   { source: "google" | "meta" | ..., jobs: [ <raw-job-shape> ] }
  // Each job runs through the same normalize/dedupe/upsert pipeline as our
  // in-process collectors. Needs COLLECT_TOKEN (see requireAdmin).
  app.post('/admin/ingest', requireAdmin, async (req, res) => {
    const { source, jobs } = req.body || {};
    if (!source || !Array.isArray(jobs)) {
      return res.status(400).json({ error: 'Body must be { source: string, jobs: [...] }' });
    }
    if (jobs.length > 10_000) {
      return res.status(413).json({ error: 'Too many jobs in one ingest (max 10000)' });
    }

    try {
      const result = await ingestRows(source, jobs);
      jobsCache.clear();
      log.info('ingest.ok', { source, received: result.received, inserted: result.inserted, updated: result.updated, rejected: result.rejected });
      res.json(result);
    } catch (err) {
      telemetry.recordException(err);
      log.error('ingest.error', { source, error: err.message });
      res.status(500).json({ ok: false, error: 'Ingest failed. See the server log.' });
    }
  });

  // AI role and sponsorship tags for postings the model hasn't read
  // (src/services/ai-tagger.js), called after each collect by
  // .github/scripts/ai-tag.sh. Reply: counts, `remaining`, `wait`, and
  // `quota` when every model's quota is spent.
  app.post('/admin/ai-tag', safe(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const verdict = cronAllowed(req);
    if (verdict === 'unconfigured') return res.status(404).json({ error: 'Not found' });
    if (verdict !== 'ok') return res.status(401).json({ error: 'Unauthorized' });
    if (!aiConfigured()) return res.status(503).json({ error: 'AI tagging is off: GEMINI_API_KEY is not set.' });
    const since = new Date(Date.now() - CONFIG.visibleDays * 86_400_000).toISOString();
    let stats;
    try {
      stats = await tagStored({
        store: db, options: modelOptions(), budgetMs: AI_TAG_SECONDS * 1000, limit: AI_TAG_ROWS, since,
        onError: (row, err) => log.debug('tags.error', { id: row.id, error: err.message }),
      });
    } catch (err) {
      if (!/AI model rejected/.test(err.message)) throw err;
      log.error('tags.misconfigured', { error: err.message });
      return res.status(502).json({ error: 'The AI model refused the request: check GEMINI_API_KEY and AI_TAG_MODELS.' });
    }
    if (stats.saved) jobsCache.clear();
    log.info('tags.call', stats);
    return res.json({ ...stats, wait: AI_TAG_WAIT });
  }));

  // On-demand trigger. Needs COLLECT_TOKEN (see requireAdmin).
  app.post('/admin/collect', requireAdmin, async (req, res) => {
    try {
      const result = await collectAll();
      jobsCache.clear();
      res.json({ ok: true, result });
    } catch (err) {
      telemetry.recordException(err);
      log.error('collect.error', { error: err.message });
      res.status(500).json({ ok: false, error: 'Collect failed. See the server log.' });
    }
  });

  // Serve the React UI built at web/dist/. run-all.sh builds it when web/src
  // is newer than the bundle; for raw `npm start`, run `cd web && npm run build`
  // first.
  const webDist = path.resolve(__dirname, '..', '..', 'web', 'dist');
  app.use(express.static(webDist));

  return app;
}

function startApi() {
  const app = createApp();
  app.listen(CONFIG.port, () => {
    log.info('api.listening', { port: CONFIG.port, url: `http://localhost:${CONFIG.port}` });
  });
  return app;
}

module.exports = { createApp, startApi };
