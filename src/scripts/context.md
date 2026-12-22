# context.md — src/scripts/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Command-line entry points for the Node side: the one-shot collect run used by GitHub Actions, and one-shot data repair/backfill jobs that re-apply today's rules to stored rows. All backfill/cleanup scripts are dry-run by default and write only with `--apply`. (Repo-root `scripts/` is a different folder: probes, discovery, live-form tools.)

## How it fits
- Reuse `src/services/*` rules, `src/collectors/*` and `src/db`/direct `pg`. Most handle both backends: `DATABASE_URL` set -> Neon (Postgres), else local SQLite (`USE_PG`). `reclassify-sponsorship.js` and `clear-ai-abroad.js` need `DATABASE_URL` and exit without it.
- Invoked from `package.json` scripts and workflows: `.github/workflows/collect.yml` (`npm run collect`), `workday.yml`, `workday-wide.yml`, `daily.yml`, `collect-source.yml` (`npm run collect -- --source|--cadence`), `translate.yml`, `scrape.yml` (`fix-builtin-links --apply --stored-only`), `backfill-derived.yml` (prune/dedupe/fix-builtin/backfill/clear-ai-abroad steps), `reclassify.yml`.
- Several export a pure helper for tests (below) behind `require.main === module`, so requiring them in a test has no side effects.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `collect-once.js` | One-shot `collectAll` (telemetry `init('jobboard-collector')` first, `shutdown()` before exit so spans/logs are sent); `--source <name>` (includes `cadence: daily` entries), `--cadence <name>`, `--rotate` (alternate half of list per 3-h slot), `FETCH_MINUTES` deadline via `setDeadline` | CLI (`npm run collect`) | `REQUIRE_DATABASE_URL=1` (set in Actions) aborts when no `DATABASE_URL`, so a run can't silently write to a throwaway SQLite. R-G6. |
| `init-db.js` | Creates/opens SQLite and prints tables | CLI (`npm run init-db`) | SQLite only (uses `.prepare`). |
| `backfill-derived.js` | Recomputes sponsorship, restriction and the level (`yoe_min` + entry/mid/senior flags via `storedLevelFlags`, the collect's own reading) from stored text; prints level transitions with sample rows (the requirement sentence) and rows per level before/after; `--apply`, `--country DE` | CLI (`npm run backfill-derived`) | Both backends. Idempotent (pure function of stored text). Postgres writes 500 rows per statement in one transaction. Run after ANY rule change (R-H4); preview dry-run first. |
| `reclassify-sponsorship.js` | Re-runs only the sponsorship classifier on all Neon rows | CLI (`npm run reclassify`) | Postgres only. Skips rows whose `ai_tag_key` matches their text (AI verdict). Older/narrower than backfill-derived. |
| `prune-rejected.js` | Deletes stored rows today's collect filters would reject (role, intern/management, country) | `reason`, `storedCountries`; CLI | Prints up to 100 rows per reason. |
| `dedupe-urls.js` | Removes duplicate rows sharing a canonical link; survivor = best `quality()`, oldest first-seen | `plan`; CLI | Survivor keeps the original first-seen date (R-F4). |
| `fix-builtin-links.js` | Replaces Built In sign-in links with the employer's own (stored rows first, then employer board unless `--stored-only`); deletes a row when another already holds the target link | `plan`; CLI | Pairs with `scraper/src/targets/builtin-resolve.js`. Leaves `dedupe_key` alone (UNIQUE). |
| `clear-ai-abroad.js` | Un-hides US-board rows the AI board check wrongly marked abroad | `wronglyAbroad`; CLI | Postgres only; not part of backfill `all`. Pairs with `crates/accounts/src/board_check.rs`. |
| `preview-tags.js` | Checks the configured AI model (Gemini pool by default) against labeled examples (`test/tag-examples.json`) with `--model` or `--fixture`, `AI_TAG_BATCH` postings a request like the tagger (`AI_TAG_BATCH=1`: the one-posting prompt) | CLI (`npm run tags:check`) | No DB. Needs `GEMINI_API_KEY` (or `AI_MODEL_URL`) in `.env`. Exits non-zero on any disagreement. |
| `translate-jobs.js` | Fills `title_en`/`description_en` for German postings by feeding rows through `scripts/translate.py` (Argos, offline), then re-derives level (`levelFlags`) and sponsorship from the English | CLI | Needs `TRANSLATE_MODEL` path; `TRANSLATE_LIMIT` (600), `TRANSLATE_MINUTES` (25), `PYTHON`. Both backends. |

## Subfolders
none

## Rules & gotchas
- Dry run by default; never run `--apply` against Neon without reading the dry-run output first (R-H4). Never run against production for tests (R-A4 spirit; R-H2).
- R-F1: Postgres scripts assume migrations are applied (e.g. `lang`, `title_en`, `missed_runs`, AI columns).
- R-G4: use Node 22. R-G6: `collect-once.js` `--rotate` and `--cadence workday` exist because Workday needs its own paced run.
- Scripts that build their own `pg.Pool` copy the localhost-SSL rule from `src/db/pg.js`; keep them aligned.
- Rule changes in `src/services/` should be mirrored here only through imports; do not fork rule logic into scripts.

## Change safely
- Tests touching these: `node --test test/prune-rejected.test.js test/builtin-resolve.test.js test/level.test.js` (they import `reason`, `plan`). `npm test` for all.
- Smoke: `npm run backfill-derived` (dry run, local SQLite) and `node src/scripts/prune-rejected.js`.
- New script: add `if (require.main === module)` guard, `--apply` gate, both-backend handling or an explicit `DATABASE_URL` check, and a workflow step only if it must run in CI.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
