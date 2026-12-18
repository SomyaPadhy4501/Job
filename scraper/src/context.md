# context.md — scraper/src/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Runtime of the Playwright scraper: config from env, a shared Chromium launcher, the per-target run loop with ingest, a node-cron scheduler, and CLIs for a one-shot run, a single-target run and an XHR debugging tool. The site-specific scraping lives in `targets/`.

## How it fits
- **Entry points:** `index.js` (long-running cron service, used by `../../run-all.sh`), `run-once.js` (`npm run scrape`, used by `.github/workflows/scrape.yml`), `run-one.js` (`npm run scrape:one -- <slug>`), `debug-urls.js` (manual).
- **Flow:** `run.js runAll` goes through `CONFIG.targets` sequentially (never parallel: Chromium is heavy) -> `targets/index.js getTarget(slug)` -> `target.run(context)` returns rows -> `ingest.js ingest(target.source, rows)`.
- **Ingest paths:** `DATABASE_URL` set -> `require('../../src/services/ingest').ingestRows(source, rows)` (direct DB, GitHub workflow); else `POST CONFIG.ingestUrl` with `x-collect-token`, 120 s timeout, one retry after 10 s on network error or 5xx.
- **Neighbours:** root `src/services/ingest.js`, `src/services/normalize.js` (authoritative role/level/geo filtering happens there, so targets only pre-filter to keep payloads small), root `test/` (tests for targets).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `config.js` | All tunables from env: ingest URL/token, cron, headless, timeouts, max pages, target list | `CONFIG` | Default targets `meta,google,deloitte,phenom,builtin` (override `SCRAPER_TARGETS`). `microsoft`, `apple`, `wayfair` are registered but intentionally NOT default (Microsoft/Apple have root collectors; Wayfair got a bot challenge, 2026-11-24). Cron default `30 */6 * * *`; `RUN_ON_START` default true; `TARGET_TIMEOUT_MS` 120000 |
| `browser.js` | Lazy singleton Chromium (`--no-sandbox`, `AutomationControlled` off) and a fresh context per target (1440x900, en-US, America/Los_Angeles, desktop Chrome UA) | `getBrowser`, `newContext`, `closeBrowser` | No stealth plugin or proxy by design |
| `logger.js` | One-line console logger with ISO timestamp and `scraper` tag | `info`, `warn`, `error`, `debug` (only when `DEBUG` set) | Errors go to stderr |
| `ingest.js` | Sends a batch of raw rows to the DB or `/admin/ingest` | `ingest(source, jobs)` returns `{ok, received, inserted, updated, rejected}` | Empty batch short-circuits; throws on non-2xx |
| `run.js` | Runs one target or all of them; a failing target never throws, it returns `{slug, ok:false, error}` | `runAll`, `runOneTarget` | Registers SIGINT/SIGTERM handlers that close the browser on import |
| `run-once.js` | CLI: `runAll`, prints JSON results | `node src/run-once.js` | Exit code 1 only when **every** target failed (so GitHub goes red); forces `process.exit` after 500 ms |
| `run-one.js` | CLI: single target by slug | `node src/run-one.js <slug>` | Exit 2 if the target failed. Usage text lists only google/meta/apple/microsoft (stale) |
| `scheduler.js` | node-cron wrapper; skips a tick if one is still running, closes the browser between runs | `start()` | Throws on invalid `SCRAPER_CRON`; runs immediately at boot unless `RUN_ON_START=false` |
| `index.js` | Service entry: `start()` plus unhandledRejection/uncaughtException loggers | `npm start` | |
| `debug-urls.js` | Opens a URL in Playwright and prints every non-static response URL, flagging job-like JSON with `★ JOBS` | `node src/debug-urls.js <url>` | **Never delete (R-F9).** First tool when a target breaks |

## Subfolders
- `targets/` — per-site scrapers and registry: see `targets/context.md`

## Rules & gotchas
- R-F9: keep `debug-urls.js`. R-D3: Playwright never on Vercel.
- `CI` (`ci.yml`) runs `node --check` on every `scraper/src/**/*.js`, so syntax errors fail CI even though scraper code isn't otherwise executed there.
- One browser, targets run sequentially, each in a fresh context closed in `finally`. Do not parallelize.
- `run-once.js` success means "at least one target ok", so a single target silently returning 0 rows is not a failure: check logs (`target.scraped rows=`).
- `ingest.js` relies on root deps (`pg` etc. via `../../src/services/ingest`), hence the workflow's extra root `npm ci`.

## Change safely
```bash
cd scraper && npm ci
HEADLESS=false DEBUG=1 npm run scrape:one -- google
npm run scrape            # needs DATABASE_URL or a running API at INGEST_URL
cd .. && node --test test/scraper-google-meta.test.js test/builtin-resolve.test.js test/apple-uber-phenom.test.js
```
Update alongside: `../README.md` env table when adding a CONFIG var; `.github/workflows/scrape.yml` if env or timeout changes.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
