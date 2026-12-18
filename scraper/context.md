# context.md — scraper/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Self-contained Playwright (Chromium) microservice that scrapes the "hostile" career sites with no usable public API (Meta, Google, Deloitte, Phenom tenants such as Cisco, Built In) and pushes the rows into the job board. It is a separate failure domain from the main Node API: if it breaks, nothing else depends on it (CODEX §4.2). This folder holds only packaging and docs; all code is in `src/` (see its context.md).

## How it fits
- **Called by:** `.github/workflows/scrape.yml` (`cd scraper && npm run scrape`, Node 22, `ubuntu-24.04`, Chromium installed via `npx playwright install --with-deps chromium`); locally by `../run-all.sh` (skip with `RUN_SCRAPER=false`) which starts `node src/index.js` (cron).
- **Calls:** with `DATABASE_URL` set (the GitHub workflow) rows go straight into the DB via `../src/services/ingest.js` `ingestRows`; otherwise `POST {INGEST_URL}/admin/ingest` with header `x-collect-token`. Also reuses root collectors (`../src/collectors/*`) and `../src/config.js` inside `targets/builtin-resolve.js`, so the root `npm ci` is needed too.
- **Data:** out = raw job objects `{external_id, company_name, job_title, location, apply_url, description, date_posted, ...}`; normalize + dedupe re-run server-side.
- **Neighbours:** root `src/` (normalize, ingest, collectors), root `test/` (scraper tests live there, not here), `.github/workflows/scrape.yml`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `package.json` | Package manifest `job-aggregator-scraper`, CommonJS, Node >=18.17; deps `playwright ^1.48`, `node-cron ^3.0.3` | scripts: `start` (`node src/index.js`, cron), `scrape` (`src/run-once.js`), `scrape:one` (`src/run-one.js`), `install-browsers` | CI installs from `package-lock.json` via `npm ci`; the lockfile is not described further |
| `README.md` | Human doc: architecture, env vars, per-target status, extend recipe, fragility | n/a | **Partly stale** (dated 2026-04): says default `SCRAPER_TARGETS=apple,meta,google`, Apple blocked, Meta/Google 21-26 rows. Real default is in `src/config.js`. Trust code over README |
| `package-lock.json` | npm lockfile | n/a | Covered by CI cache key (`ci.yml`); regenerate only with `npm install` in this folder |

## Subfolders
- `src/` — runner, config, ingest, browser, scheduler, debug tool: see `src/context.md`
- `src/targets/` — one module per site plus registry: see `src/targets/context.md`

## Rules & gotchas
- R-D3: Playwright never runs on Vercel; scraping runs only in GitHub Actions (or locally).
- R-F9: never delete `src/debug-urls.js` (the XHR logger that finds a site's JSON endpoint).
- R-F10 / R-G5: the scrape workflow runs in fixed 3-hour UTC slots gated by `.github/scripts/due.sh`; the local cron is `30 */6 * * *` (`:30` offset from main collect's `:00`).
- R-G4: Node 22 in workflows. `ubuntu-latest` is pinned to `ubuntu-24.04` in scrape.yml because Playwright 1.59 cannot install Chromium on 26.04.
- Secrets: the workflow gives this service only `DATABASE_URL` (+`HEADLESS`). Never add `DATA_KEYS`/storage keys to GitHub (R-E1). `COLLECT_TOKEN` is only for the HTTP path and was the cause of past failures when GitHub and Vercel values differed.
- `scraper/package.json` is separate from the root one: `npm test` at the repo root does not install it; scraper tests (`test/scraper-google-meta.test.js`, `test/builtin-resolve.test.js`, `test/apple-uber-phenom.test.js`) `require` `scraper/src/targets/*` from the root.

## Change safely
```bash
cd scraper && npm ci && npx playwright install chromium
npm run scrape:one -- meta        # one target (DEBUG=1 for debug logs, HEADLESS=false to watch)
node src/debug-urls.js '<url>'    # find the real XHR endpoint ("★ JOBS")
cd .. && npm test                 # node --test; includes the scraper tests above
```
Update alongside: `.github/workflows/scrape.yml` if install steps/timeouts change (20 min budget, ~12 min run), CODEX.md §4.2 if targets change, and this README if you fix its stale parts.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
