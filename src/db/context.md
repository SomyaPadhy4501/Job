# context.md — src/db/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The storage layer for jobs, collection runs and repost history. Two interchangeable backends behind one router: SQLite (`better-sqlite3`, local dev, file at `CONFIG.dbPath`) and Postgres (`pg`, Neon in production). Callers never import a backend directly.

## How it fits
- `index.js` picks the backend at require time: `DATABASE_URL` set -> `pg.js`, else `sqlite.js`.
- Callers: `src/services/collect.js` and `ingest.js` (bulkUpsert, runs, prune, closed-job helpers), `src/api/server.js` (queries; `unreadForTags`/`saveTags` for `POST /admin/ai-tag`), `src/scripts/*`, tests.
- Both backends read `DISQUALIFYING_SQL` from `src/services/clearance.js` (restriction filter) and the history rules from `reposts.js`.
- Postgres schema is `migrations/*.sql` at the repo root (applied by hand / `migrate.yml`, no programmatic migrations here). SQLite creates and alters its schema in `initSchema()`/`migrate()` inside `sqlite.js`. The Rust API shares the same Neon database and tables.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `index.js` | Backend router (`DATABASE_URL` ? pg : sqlite) | re-exports the backend | Header comment lists the API but omits `unreadForTags`/`saveTags`; both backends export them. |
| `sqlite.js` | SQLite backend: schema + inline `migrate()` (ALTER ... ADD COLUMN when missing), upsert, queries, prune, history | `getDb`, `upsertJob`, `bulkUpsert`, `startRun`, `finishRun`, `queryJobs`, `queryCompanies`, `queryNewestJobs`, `getJobById`, `statsSummary`, `pruneStaleJobs`, `deleteByApplyUrls`, `jobsForCompanies`, `recordMisses`, `describedApplyUrls`, `unreadForTags`, `saveTags` | Functions are synchronous (some wrap results in `Promise.resolve`); callers must `await` anyway so both backends work. WAL mode. Tables: `jobs`, `collection_runs`, `job_history`. The boot pass re-derives role and level of every row (`storedLevelFlags`, English for German rows). |
| `pg.js` | Postgres backend (async). Pool max 5, 30 s connect timeout (Neon cold start), chunked parallel upsert (`bulkUpsert` returns `{inserted, updated, failed}`) | same export list as `sqlite.js` | `getDb()` returns the pool. Needs the migrations applied first (R-F1); a missing column surfaces as error code `42703` (collect.js handles missing `missed_runs` softly). |
| `reposts.js` | Repost-tracking rules shared by both backends (job_history kept 120 days; repost = back after a day+ gone, or re-dated within 3 days after a week+) | `windows`, `historyCutoff`, `pastRetention`, `HISTORY_DAYS` | Times are ISO strings compared as text. |

## Subfolders
none

## Rules & gotchas
- Sync pair: `sqlite.js` and `pg.js` MUST stay behaviourally identical (R-F3). Any change to `upsertJob`, `buildWhere`, `queryJobs/Companies/NewestJobs`, `statsSummary`, prune or closed-job helpers must be made in both, plus `migrations/NNN_*.sql` for Postgres.
- R-F3: `upsertJob` looks up by `apply_url` FIRST, then `dedupe_key` (a link names one posting; separate openings are keyed `<key>#<n>`). Do not reorder.
- R-F4: first-seen is never overwritten; keep the earliest `date_posted` (COALESCE). A re-fetch with no description must not erase the stored description or the fields derived from it.
- R-F1: migrations additive + idempotent, applied BEFORE deploying code that reads them (else 500/503). SQLite equivalents go in `migrate()`.
- R-C8: `pruneStaleJobs(days)` deletes by `date_posted` (or, when undated, the role's first sighting: `COALESCE(listed_since, first_seen_at)`) and trims `job_history`. `upsertJob` doesn't store again an undated role whose history first sighting is past `CONFIG.retentionDays` (7 since 2026-12-22), via `reposts.js` `pastRetention`.
- R-F2: after any write, whoever calls it must clear `jobsCache` (not done in this layer).
- AI tags (migration 028): `upsertJob`'s UPDATE keeps `role_type`/`sponsorship`/`restriction` when `ai_tag_key` = `<VERSION>:md5(stored title|text left stored)` (`AI_KEPT`) and clears the key when the text changed (`AI_READ`, also matches the `-no:` marker); SQLite registers `md5()` in `getDb()`. `saveTags` writes only if the row's text md5 still equals the one read. Same SQL in both backends; `src/services/tag-key.js` has the JS formula.
- Level filter (`buildWhere`): `entry`/`mid`/`early` also require `is_senior = 0`. Rows written before 2026-12-21 could carry an entry flag and `is_senior` at once (Microsoft's Senior SWE listed under Entry); `levelOf` makes the flags exclusive, the filter keeps stale rows out until a backfill rewrites them. `test/level-filter.test.js`.
- Known drift: `pg.js` `buildWhere` supports the `abroad` filter, `sqlite.js` `buildWhere` does not (no `abroad` anywhere in sqlite.js), so `?abroad=` is ignored locally. Fix in both if you touch it.
- Pool/SSL: pg uses `rejectUnauthorized: false` except for localhost (Neon dev branches); do not change globally (R-E6 is about NODE_TLS, separate).

## Change safely
- `node --test test/upsert-description.test.js test/companies-api.test.js test/closed-jobs.test.js test/collect-robustness.test.js` (SQLite on throwaway files). pg has no Node unit tests here: run it against a local Postgres/Neon branch with `DATABASE_URL=... npm run collect -- --source <x>`, then dry-run the backfill scripts.
- Deploy order: migration first, code second (R-F1).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
