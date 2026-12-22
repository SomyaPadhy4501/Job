# context.md — src/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The Node (CommonJS, Node 22) half of the job board: the config of every employer/source, the collect pipeline (collectors -> normalize -> dedupe -> upsert), the public read API (`/jobs`, `/companies`, `/stats`, `/admin/*`) and the local cron scheduler. Collectors run in GitHub Actions in production (R-D3) and locally via `npm start` / `npm run collect`; the Express app also runs as a Vercel function. Everything under `/api/*` is NOT here: that is the Rust API in `crates/`.

## How it fits
- Entry points: `npm start` -> `src/index.js` (DB schema + API + cron). Vercel imports `createApp` from `src/api/server.js` via `/api/index.js` at repo root. `npm run collect` -> `src/scripts/collect-once.js`.
- Flow: `config.js` COMPANIES -> `services/collect.js` -> `collectors/*` (raw rows) -> `services/normalize.js` (+geo/classifier/clearance/experience) -> `services/dedupe.js` -> `db/` (SQLite locally, Postgres/Neon when `DATABASE_URL` is set).
- Other writers into the same DB: Playwright `scraper/` (POST `/admin/ingest` or direct DB) and the Chrome extension (source `extension`).
- Readers: React `web/` (via `/jobs`, `/companies`), Rust API (reads the same Neon DB).
- `migrations/*.sql` (repo root) are the Postgres schema; SQLite self-migrates in `src/db/sqlite.js`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `index.js` | Process entry: `telemetry.init('jobboard-node-api')` first, then `getDb()`, `startApi()`, `startScheduler()`, global unhandledRejection/uncaughtException loggers | none (runs `main()` on require) | Do not require it from tests; it starts a server. |
| `config.js` | `COMPANIES` list (~1,190 literal entries, more appended at load from data/*.json: ashby ~400, greenhouse ~330, workday ~257, lever ~98, gem, getro, oracle_hcm, smartrecruiters, jibe, ... ) and `CONFIG` (port, dbPath, cron, filters, retention/visible days, concurrency, cache TTL) | `COMPANIES`, `SCHEDULED_COMPANIES`, `CONFIG`, `discoveredWorkday`, `discoveredBoards` | 1.6k lines, mostly data. Appends companies from `data/workday-discovered.json` (cadence `wide`) and `data/freehire-discovered.json`; tags listed Workday with cadence `workday`. `SCHEDULED_COMPANIES` = entries with no `cadence`. |
| `logger.js` | Timestamped console logger; every line also goes to `telemetry.emitLog` | `info/warn/error/debug` (debug only if `DEBUG` env) | Tiny; ERROR goes to stderr. Event names/meta keys feed dashboard panels (`collector.fail`, `collector.ok`, `http.server_error`). |
| `telemetry.js` | OpenTelemetry for the Node side: http/express/pg instrumentation, `withSpan`, logger lines as OTel logs (warn/error with file:line), `x-trace-id` on every answer, `http.server_error` per 5xx, flush via `waitUntil` on Vercel, `shutdown` for CLI runs | `init(service)`, `withSpan`, `fail`, `recordException`, `emitLog`, `flush`, `shutdown`, `flushAfterResponse` | No-op (SDK not even loaded) unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set. `init` must run before express/pg are required: first line of `api/index.js`, `index.js`, `scripts/collect-once.js`. |
| `scheduler.js` | node-cron wrapper running `collectAll()` then clearing `jobsCache`; one run at a time | `startScheduler`, `runOnce` | Cron from `CONFIG.collectCron` (`0 */2 * * *`); `RUN_ON_START` != `false` fires a collect at boot. |

## Subfolders
- `api/` -> `src/api/context.md` (Express app, cache)
- `collectors/` -> `src/collectors/context.md` (one module per source + shared http)
- `data/` -> `src/data/context.md` (generated JSON; do not hand-edit)
- `db/` -> `src/db/context.md` (sqlite.js / pg.js twin backends)
- `scripts/` -> `src/scripts/context.md` (one-shot CLIs and backfills)
- `services/` -> `src/services/context.md` (normalize, classifiers, collect orchestration)

## Rules & gotchas
- R-C1..C9: US+Germany only, level/role/sponsorship/restriction rules, 30-day display / 45-day retention (`CONFIG.retentionDays`, `visibleDays`). Changing any rule requires a backfill (R-H4).
- R-F6: every `COMPANIES` entry must be verified live (Workday tenant/wd/site confirmed on the real site). R-F5: never paste probe output into `config.js` without `verify-yc-ats.js`.
- R-D3: collectors run in GitHub Actions only; Playwright never on Vercel. R-G6: Workday runs apart, paced, `--rotate`.
- R-F2: clear `jobsCache` (src/api/cache.js) after every write path (scheduler, /admin/*).
- `config.js` is required by almost everything and by tests; its top-level `require` of the two `data/*.json` files runs on import.
- Missing config/keys must no-op or warn, never crash the public board.
- Unknown `source` in COMPANIES just logs a failure (`Unknown source`), it does not throw.

## Change safely
- `npm test` (= `node --test`, use Node 22 per R-G4). Config shape/discovery: `node --test test/discover-workday.test.js test/jsearch.test.js`. API: `node --test test/api-security.test.js test/companies-api.test.js`.
- New company: verified line in `config.js`; new source: collector + registry entry (`collectors/index.js`) + tests. New rule: code + tests + `backfill-derived` (R-H4).
- Run locally: `./run-all.sh` or `npm start`; one-shot `npm run collect -- --source <name>`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
