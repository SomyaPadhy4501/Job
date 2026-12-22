# context.md — scripts/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Operator tooling that is NOT part of the running app: one-shot discovery/probe scripts that find employer job boards (to feed `src/config.js` `COMPANIES` and the discovered-boards JSON), the quarterly H-1B data refresh, the German->English translator used by a workflow, an AI-drafts setup helper, a build-time sync for the extension's blocked-site list, and the folder-context guard tooling. Almost everything here is run by hand (or by a monthly workflow) and prints to stdout.

## How it fits
- **Reads:** `../src/config.js` (`COMPANIES`), `../src/collectors/*` (http, yc_companies, per-ATS collectors), `../src/services/normalize.js`/classifier, `../src/data/h1b-sponsors.json`.
- **Writes (only when told to):** `../src/data/h1b-sponsors.json` (refresh-h1b-data), `../src/data/freehire-discovered.json` and `../src/data/workday-discovered.json` (`--write`, run by monthly workflows), `.txt/.json` probe outputs you redirect into `scripts/` (R-F5: never auto-paste into `src/config.js`; delete reproducible `.txt`s after merging).
- **Called by:** `.github/workflows/discover-freehire.yml` (`discover-freehire.js --write ...`), `discover-workday.yml` (`discover-workday.js --all --write ... --concurrency 3`), `translate.yml` -> `src/scripts/translate-jobs.js` -> `translate.py`; `web/scripts/pack-extension.mjs` imports `sync-blocked-sites.mjs`; `package.json` script `check:context` runs `check-context.mjs`; `context-guard.mjs` is a PreToolUse hook (wired in `.claude/settings.json`).
- **Neighbour:** `live-form/` (see its context.md).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `ats-slugs.js` | Slug-guessing helpers (strip corporate suffixes, produce slug variants) | `SUFFIXES`, `stripSuffixes`, `slugCandidates` | Shared by probe-ats, probe-smartrecruiters, probe-rippling (`stripSuffixes` only), discover-sponsors |
| `check-context.mjs` | Fails if a folder with tracked code lacks `context.md` or its context.md doesn't name every tracked file directly in the folder | `npm run check:context` | Reads `git ls-files` only. Skips `web/public`, `extension/icons`, `docs/alexa`, `.github` (exact), lockfiles. **Untracked at index time** (added alongside this indexing; verify with `git ls-files`) |
| `context-guard.mjs` | PreToolUse hook: refuses Read/Edit/Write/MultiEdit/NotebookEdit on a file until the nearest `context.md` has been Read in this session (state in OS tmp `job-context-guard/`) | stdin hook JSON; exit 2 = block | Fails open on any internal error; ignores paths outside repo and `node_modules/target/.git/dist`. **Untracked at index time** |
| `discover-freehire.js` | Finds Greenhouse/Lever/Ashby/etc. boards via freehire.me public search (US then Germany), verifies each on the ATS itself, writes the list | `node scripts/discover-freehire.js [--write file] [--days N] [--pages N]` | Uses only `/api/v1/jobs` (robots allows); never `/api/v1/go/`. Keeps old file if list shrinks >20% |
| `discover-sponsors.js` | Walks USCIS sponsor list (most approvals first), probes Workday via robots.txt sitemap + CxS call and careers-page ATS detection | `parseWorkdaySites`, `detectAts`, `candidatesFor`, `buildCovered`, `probeWorkday`, `probeCareersPage`, `display`, `GENERIC`, `WD_SKIP_SITE`; CLI `[minApprovals] [maxApprovals]` | Concurrency 6 (Workday rate-limits by IP); output = config-ready lines |
| `discover-workday.js` | Finds Workday tenants/shards/sites from Common Crawl indexes, matches to sponsor list, optionally verifies with one search each | `parseWorkdayUrl`, `collectTenants`, `sponsorIndex`, `matchTenants`, `inspect`, `nameFrom`, `keepDiscovered`; flags `--crawls --min --verify --fresh --cached --all --write --concurrency` | Cache in OS tmp `job-discover-workday`. Monthly workflow output feeds `workday-wide.yml` |
| `enable-ai-drafts.sh` | Interactive: reads Groq (+Gemini) key hidden, verifies it, saves to Vercel Production env, runs migrate workflow for 014, redeploys, waits for `/api/health draftAnswers:true` | `bash scripts/enable-ai-drafts.sh` | Needs signed-in `gh` + `vercel` CLIs. Key goes via stdin only. Run only with the owner's go-ahead (changes production) |
| `mine-lists.js` | Mines community new-grad lists (SimplifyJobs, vanshb03, speedyapply, Zapply, jobright) for employers not yet in `COMPANIES`, builds verified entries | `PARSE`, `boardOf`, `SCRAPER`, `SKIP`, `SKIP_NAME`; `--fresh` | Caches lists in OS tmp; skip lists reused by other discovery scripts |
| `probe-ats.js` | Slug-guess discovery for Workable, Recruitee, Pinpoint, Gem, BambooHR from sponsors + YC list; requires company name in posting text | CLI `[nSponsors] [platforms]` | Review output before merging (R-F5) |
| `probe-boards.js` | Greenhouse/Lever/Ashby discovery by employer name (`sponsors [min] [max]` or `names <file>`), verifies board ownership and kept-row count | `namesCompany`, `sponsorKeyFor` | Slug collisions are common; weigh Workday lines by kept rows |
| `probe-getro.js` | Resolves Getro VC portfolio boards' numeric network id from `__NEXT_DATA__` and confirms US rows | CLI `[hosts...]` | Emits `{source:'getro'}` config lines |
| `probe-rippling.js` | Rippling ATS slug discovery from sponsor list; also re-probes companies configured on other ATSes (migrations) | CLI `[nSponsors]` | A "(configured on X)" hit is a migration to check, not a duplicate |
| `probe-smartrecruiters.js` | SmartRecruiters company-id discovery from sponsor list | CLI `[nSponsors]` | Case-insensitive ids |
| `probe-topstartups.js` | topstartups.io US-HQ companies -> Greenhouse/Lever/Ashby boards, with built-in verification | writes `scripts/topstartups-ats-discovered.txt`, `-rejected.txt`, and a log | Review before merging (R-F5) |
| `probe-yc-ats.js` | Probes the YC US-hiring list against Greenhouse/Lever/Ashby APIs (~5-10 min) | Config-ready lines per ATS on stdout | **Unverified output**: always run `verify-yc-ats.js` next |
| `verify-yc-ats.js` | Verifies probe-yc-ats output (Greenhouse board name must match; Lever/Ashby slug derivable) | writes `scripts/yc-ats-verified.txt` / `yc-ats-rejected.txt` | Required gate before touching `src/config.js` |
| `refresh-h1b-data.js` | Downloads last 2 fiscal years of USCIS H-1B Employer Data Hub (~100 MB each), normalizes names, sums approvals | `readExport`, `buildSponsors`, `csvReader`; `--fy=` `--out=` | Quarterly, manual; writes `src/data/h1b-sponsors.json`; `git diff --stat` before committing |
| `reprobe-dead.js` | For configured boards that went dead (from a collect log's `collector.fail`/`collector.ok count:0` lines), looks for the new ATS/Workday tenant | `node scripts/reprobe-dead.js fails.jsonl` | Prints suggestions only; edit `src/config.js` by hand |
| `sync-blocked-sites.mjs` | Embeds `../blocked-sites.json` into `extension/apply-flows.js` (`const BLOCKED = ...`) and fails when stale | `node scripts/sync-blocked-sites.mjs [--check]`; imported by `web/scripts/pack-extension.mjs` | Validates hostnames with a regex; edit `blocked-sites.json`, not the generated line |
| `translate.py` | Offline German->English (Argos/CTranslate2 model): JSON lines in/out | `python3 scripts/translate.py --model DIR < in.jsonl` | Used by `src/scripts/translate-jobs.js`; needs `ctranslate2 sentencepiece` |

## Subfolders
- `live-form/` — live application-form inspection harness for the extension: see `live-form/context.md`
- `sandbox/` — end-to-end apply sandbox: several made-up users, the real board, extension and agent runner, fake employers, every submission checked against its approval: see `sandbox/context.md`

## Rules & gotchas
- R-F5: never auto-paste probe output into `src/config.js`; run `verify-yc-ats.js` (and review topstartups/probe-boards output). R-F6: entries must be verified live.
- AGENTS non-negotiable 2 and robots.txt: no LinkedIn/Indeed/Glassdoor sources; discovery scripts only use public, robots-allowed endpoints.
- R-G7: don't hammer live sites; keep the existing concurrency/pacing constants (Workday rate-limits by IP, Cloudflare 422/429 = stop).
- Monthly workflows commit generated JSON on `main` as `github-actions[bot]`; local edits to those data files will conflict.
- `enable-ai-drafts.sh` touches production env: never run it unprompted.

## Change safely
```bash
node scripts/probe-boards.js sponsors 20 > /tmp/boards.txt      # example read-only probe
node scripts/sync-blocked-sites.mjs --check                      # extension blocked list in sync?
npm run check:context                                            # folder context files complete
node --test                                                      # root tests (`test/discover-workday.test.js` and `test/sponsorship.test.js` cover some script helpers; most probes have no tests)
```
Update alongside: `.github/workflows/discover-*.yml` if flags change, `src/config.js` only after verification, CODEX §4.10.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
