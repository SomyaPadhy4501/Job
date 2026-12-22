# context.md — src/api/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The Node public HTTP API (Express 4): read-only job endpoints used by the React board plus token-gated admin routes that trigger collection or ingest scraped rows. It is the "Node fn" in the architecture; all `/api/*` routes belong to the Rust API instead (`crates/`, `api/server.rs`).

## How it fits
- Called by: `src/index.js` (`startApi`), Vercel via root `api/index.js` (`createApp`), the web SPA (`GET /jobs`, `/companies`, `/stats`), GitHub Actions / cron-job.org / scraper (`POST /admin/collect`, `/admin/ingest`); `.github/scripts/ai-tag.sh` (`POST /admin/ai-tag`).
- Calls: `src/db` (`queryJobs`, `queryCompanies`, `queryNewestJobs`, `getJobById`, `statsSummary`), `src/services/collect.js` (`collectAll`), `src/services/ingest.js` (`ingestRows`), `src/config.js`, `src/logger.js`.
- Also serves the built SPA from `web/dist/` as static files (local/raw `npm start`).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `server.js` | Builds the Express app. Routes: `GET /health`, `/stats`, `/jobs`, `/companies`, `/jobs/:id`; `POST /admin/ingest`, `/admin/collect`, `/admin/ai-tag`; static `web/dist`. `parseFilters()` is shared by `/jobs` and `/companies`; `parsePage()` clamps page/limit | `createApp()`, `startApi()` | Filters: search,title,sponsorship,company,role,level,source,restriction,country,abroad (free text cut at 200 chars; max page 1000). `safe()` wraps async handlers (Express 4 does not catch rejections), records the exception on the request span and returns a generic 500. First middleware: `telemetry.flushAfterResponse` (logs `http.server_error` per 5xx, flushes on Vercel). Admin auth via `COLLECT_TOKEN` header `x-collect-token` (constant-time); without it only local non-production requests pass, else 503. Ingest max 10,000 jobs, JSON limit 8 MB. `/admin/ai-tag` takes `Authorization: Bearer $CRON_SECRET` instead (trimmed; unset/<16 chars = 404, wrong = 401, no `GEMINI_API_KEY` = 503, model refused = 502), runs `tagStored` for `AI_TAG_CALL_SECONDS` (45; `vercel.json` gives `api/index.js` 60 s), `no-store`, reply `{tagged, saved, remaining, quota, unavailable, wait: 30, …}`. |
| `cache.js` | 30 s TTL in-memory cache for `/jobs` and `/companies` bodies | `jobsCache` (`get/set/clear`) | TTL = `CONFIG.cacheTtlMs`. Per-process (each serverless instance has its own). |

## Subfolders
none

## Rules & gotchas
- R-F2: `jobsCache.clear()` is manual: every write path must call it (done in `/admin/*` and `scheduler.js`). A new write path that forgets it serves stale rows for 30 s.
- The cache key must include every filter (a past bug: `restriction` missing made `hide` and `all` responses collide, and the Vercel edge pinned the wrong one). Add any new filter to BOTH the key and the response `filters` object, and to `buildWhere()` in BOTH `src/db/sqlite.js` and `src/db/pg.js`.
- `/companies` must stay equivalent to `/jobs` for the same filters (grouped vs flat).
- R-E8 (known gap): `/jobs` and `/companies` are public; the sign-in wall is front-end only. Do not describe them as private. Do not add features unasked (R-C10).
- Error bodies must never leak internals (tests enforce this). Admin routes stay deny-by-default.
- R-E3 (no-store on `/api/*`) applies to the Rust API, not these routes; these send `s-maxage=30, stale-while-revalidate=60`.

## Change safely
- `node --test test/api-security.test.js test/companies-api.test.js` (security test stubs `../src/db` and `../src/services/collect` through `require.cache`; companies test uses a throwaway SQLite file).
- Also check `vercel.json` routing if you add a path (Node owns /jobs,/companies,/stats,/admin/*,/health).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
