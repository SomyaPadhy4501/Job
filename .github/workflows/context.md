# context.md — .github/workflows/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
All GitHub Actions workflows (18): CI, the scheduled data pipeline (collect, workday, workday-wide, scrape, daily, translate, ai-tag), on-demand maintenance (migrate, backfill, reclassify, embed, board-check, alerts, collect-source) and monthly board discovery. GitHub Actions is the only place collectors and Playwright run (R-D3, $0 hosting).

## How it fits
- **Scheduling model (R-F10, R-G5):** collect/workday/workday-wide/scrape are triggered every 30 minutes at deliberately offset minutes (collect `:11,:41`, workday `:17,:47`, workday-wide `:23,:53`, scrape `:26,:56`) by `schedule:` AND by an outside scheduler (cron-job.org) dispatching with `gated=true`. A `due` step runs `.github/scripts/due.sh <workflow> "<step name>" 180 55`, so the first trigger in each 3-hour UTC slot does the work (a failed run is retried after 55 min); other triggers exit in seconds. Manual `workflow_dispatch` without `gated` always runs. The `<step name>` string passed to due.sh must match the real step name in that workflow (and `translate.yml` matches on "Run one-shot collect").
- **Writes DB** through `DATABASE_URL` (Neon) via `npm run collect` / scripts; **calls the live site** through `.github/scripts/*.sh` with `CRON_SECRET` (`SITE_URL` https://job-two-xi.vercel.app).
- **Neighbours:** `.github/scripts/`, root `src/` (collect, scripts), `scraper/`, `migrations/`, `scripts/` (discover, translate.py), Rust `crates/` (rust.yml).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `ci.yml` | On every push/PR to any branch: `npm ci` (root, scraper, web, agent), `vite build`, `node --check` over `src api scraper/src`, `npm test` | triggers: push `**`, pull_request `**`; 10 min | Node 22. Only job that executes the classifier tests |
| `rust.yml` | Rust fmt, clippy `-D warnings`, `cargo test --workspace` against pgvector pg17 with all migrations applied twice | triggers: push/PR when `crates/**`, `api/server.rs`, `Cargo.*`, `migrations/**` or this file change; 20 min | Local test DB creds only (`postgres:postgres`); no repo secrets |
| `collect.yml` | Main 3-hourly collect: `npm run collect`, then send-alerts, embed-jobs (continue-on-error), board-check (6 calls) | cron `11,41 * * * *` + gated dispatch; 75 min; concurrency `collect` | Env: `DATABASE_URL`, `REQUIRE_DATABASE_URL=1`, `FETCH_MINUTES=45`, `FILTER_US/FILTER_SOFTWARE`, `ENTRY_LEVEL_MODE=permissive`, `RETENTION_DAYS=45`, `VISIBLE_DAYS=30`, Adzuna keys, `CRON_SECRET`. No AI env: `ai-tag.yml` tags after it |
| `workday.yml` | Listed Workday employers apart from main collect: `npm run collect -- --cadence workday --rotate` | cron `17,47 * * * *` + gated; 100 min; `FETCH_MINUTES=85` | R-G6: do not fold back into collect (Cloudflare failed 244/256 inside it) |
| `workday-wide.yml` | Discovered Workday employers (~2,000, `src/data/workday-discovered.json`): `npm run collect -- --cadence wide` | cron `23,53 * * * *` + gated; 120 min; `FETCH_MINUTES=100` | |
| `scrape.yml` | Playwright scraper: installs scraper deps + Chromium + root deps, `npm run scrape`, then `fix-builtin-links.js --apply --stored-only` | cron `26,56 * * * *` + gated; `ubuntu-24.04` pinned; 20 min | Writes straight to Neon (`DATABASE_URL`, `HEADLESS=true`); no `COLLECT_TOKEN` |
| `daily.yml` | JSearch (metered, 200 req/month) once a day: `npm run collect -- --source jsearch` | cron `53 14 * * *`; 15 min | No-op until `JSEARCH_API_KEY` set; manual runs spend the same quota, don't loop |
| `ai-tag.yml` | AI role/sponsorship tags after collect / collect-source (gate job: "Run one-shot collect" concluded success/failure/cancelled, as translate), or dispatch (input `calls`, default 40): `ai-tag.sh` -> live `POST /admin/ai-tag` | `workflow_run` + dispatch; off unless repo var `AI_TAGGING == 'true'`; job-level concurrency `ai-tag`; 60 min | Only `CRON_SECRET`; the Gemini key is in Vercel (AGENTS #4). AI_TAGGING.md |
| `translate.yml` | German->English of new postings after collect (Argos model via `scripts/translate.py`, cached `.argos`) | `workflow_run` of collect / collect-source (gate job checks the "Run one-shot collect" step concluded success/failure/cancelled), or dispatch; 40 min | Runs `src/scripts/translate-jobs.js`; needs `DATABASE_URL` |
| `collect-source.yml` | Collect one source on demand (input `source`, e.g. `arbeitnow`) | dispatch; 45 min; concurrency per source | Only that source's rows are closed-checked. `ai-tag.yml` runs after it too |
| `migrate.yml` | Verify or apply `migrations/*.sql` to Neon with psql | dispatch only, input `mode` verify/apply; 10 min | Re-runs every file; never on push (R-F1) |
| `backfill-derived.yml` | One-off backfills: prune-rejected, dedupe-urls, fix-builtin-links, backfill-derived, sponsorship-de, clear-ai-abroad | dispatch, inputs `apply` (default false = dry run) and `step`; 20 min | `fix-builtin-links` and `clear-ai-abroad` are not part of `all`; each step rewrites/deletes production rows |
| `reclassify.yml` | Re-run sponsorship classifier over all rows (`npm run reclassify`) | dispatch, input `apply` default false; 10 min | |
| `embed.yml` | On-demand embedding of jobs via `embed-jobs.sh` (default 60 calls) | dispatch, input `calls`; 90 min | Use after migration 020/021 or model change |
| `board-check.yml` | On-demand AI board check via `board-check.sh` (default 120 calls) | dispatch, input `calls`; 120 min | After migration 022 or check change |
| `alerts.yml` | Send due job alerts on demand via `send-alerts.sh` | dispatch; also verifies `CRON_SECRET` | |
| `discover-freehire.yml` | Monthly: `scripts/discover-freehire.js --write src/data/freehire-discovered.json`, commit + push as github-actions[bot] | cron `41 7 10 * *`; `contents: write`; 40 min | |
| `discover-workday.yml` | Monthly: `scripts/discover-workday.js --all --write src/data/workday-discovered.json --concurrency 3`, commit + push | cron `17 6 3 * *`; `contents: write`; 240 min | |

## Subfolders
none (shell helpers are in `../scripts/`, see its context.md)

## Rules & gotchas
- **Secrets (R-E1, AGENTS #4):** the only repository secrets workflows may use are `DATABASE_URL`, `CRON_SECRET`, and optional source keys (`ADZUNA_APP_ID/KEY`, `JSEARCH_API_KEY`), and the optional OpenTelemetry pair `OTEL_EXPORTER_OTLP_ENDPOINT/OTEL_EXPORTER_OTLP_HEADERS` (write-only Grafana Cloud ingest token, passed to the five `npm run collect` workflows; unset = no export; `observability/README.md`); repo variable `AI_TAGGING` (runs `ai-tag.yml`). **Must NOT be added to GitHub Actions or any workflow:** `DATA_KEYS`/`DATA_KEY_CURRENT` and storage (S3/R2) keys, session/Google/Gmail/Alexa client secrets, Telegram/Groq/Gemini/Cloudflare AI keys, `COLLECT_TOKEN` (the scraper deliberately dropped it), any user data. They live in Vercel Sensitive env only. Never echo secrets; never print `DATABASE_URL`.
- Permissions: default `contents: read`; only the two discover workflows have `contents: write`; due-gated workflows add `actions: read` (due.sh lists runs). Keep least privilege.
- R-G4: Node 22 everywhere. R-D3: Playwright only here, never Vercel.
- R-F10: do not change cron minutes or the `180 55` slot args casually; offsets prevent DB-write collisions. GitHub drops scheduled runs, hence the outside scheduler (R-G5): 401 from the site scripts = expired token or `CRON_SECRET` mismatch (values trimmed on both ends).
- R-G6: Workday stays in its own paced, `--rotate` workflows; 303 = too fast, 429 without Retry-After = pace the platform.
- R-F1: migrate is manual; apply before deploying dependent code. Push `main` first (R-G1). Never force-push (R-G7); the discover workflows push to `main` themselves (rebase in freehire; workday just pushes), so expect bot commits.
- Timeouts were raised deliberately (comments in collect.yml explain 75 min); shortening one risks losing a whole run. `FETCH_MINUTES` must stay below `timeout-minutes` so data is stored.
- `concurrency` groups (`cancel-in-progress: false`) prevent overlapping runs; translate's group is on the job (not workflow) on purpose.

## Change safely
```bash
# no local runner: validate YAML and the shell steps
python3 -c "import yaml,sys; [yaml.safe_load(open(f)) for f in sys.argv[1:]]" .github/workflows/*.yml
bash -n .github/scripts/*.sh
gh workflow run <file> -f gated=false        # only when the owner wants a real run
```
Update alongside: CODEX §4.10 + R-F10/G5/G6 if schedules change, `.github/scripts/due.sh` callers' step names, `.github/scripts/context.md` and this table when adding/removing a workflow.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
