# context.md — src/data/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Static, generated JSON lookups the Node pipeline reads at runtime: the USCIS H-1B sponsor table and two lists of employer boards found by discovery scripts. There is no code here. They are committed so deployed functions classify and configure identically to local runs.

## How it fits
- `h1b-sponsors.json` -> read once (lazy, cached) by `src/services/classifier.js` (`approvalsFor`, YES when >= `USCIS_THRESHOLD` approvals); also loaded by tests (`test/sponsorship*.test.js`) and mentioned by `src/scripts/reclassify-sponsorship.js`. Built by `scripts/refresh-h1b-data.js` from the USCIS H-1B Employer Data Hub export.
- `workday-discovered.json` -> required by `src/config.js` (`discoveredWorkday`) which appends cadence `wide` Workday tenants (search-only, software roles). Built by `scripts/discover-workday.js` (Common Crawl + USCIS match), run monthly via `.github/workflows/discover-workday.yml`.
- `freehire-discovered.json` -> required by `src/config.js` (`discoveredBoards`) which appends Greenhouse/Lever/Ashby-style boards to the regular collect. Built by `scripts/discover-freehire.js` via `.github/workflows/discover-freehire.yml` (monthly).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `h1b-sponsors.json` | Object keyed by normalized employer slug -> `{approvals_last_2fy, latest_fy}` (FY2025-26 export) | data only | GENERATED and HUGE (~7 MB, ~330k lines). Never hand-edit, never print/cat it; inspect with `jq`/`grep` for one key. Regenerate with `scripts/refresh-h1b-data.js`. |
| `workday-discovered.json` | `{generatedAt, crawls[], companies[{tenant, wd, site, displayName, legalName, softwareHits, ...}]}` | data only | GENERATED (~280 KB, ~12k lines). Committed by the discover workflow; do not hand-edit. |
| `freehire-discovered.json` | `{generatedAt, companies[{source, slug, displayName, usSoftware, postings}]}` | data only | GENERATED (~109 KB, ~6k lines). Refreshed monthly by workflow; do not hand-edit. |

## Subfolders
none

## Rules & gotchas
- R-F5/R-F6: discovered lists are filtered by the config functions (`softwareHits > 0` / `usSoftware > 0`), and a board configured by hand in `config.js` wins over a discovered one. Fix wrong entries in the generator or in `config.js`, not in the JSON.
- `EMPLOYER_ALIASES` in `classifier.js` map board names to keys in `h1b-sponsors.json`; a refresh can rename an employer and silently break an alias (tests in `test/sponsorship.test.js` pin named employers). Re-run those tests after a refresh.
- Changing sponsor data changes sponsorship verdicts: follow with `reclassify`/`backfill-derived` (R-H4).
- File sizes matter on Vercel; do not add new large data files without a reason.

## Change safely
- After regenerating: `node --test test/sponsorship.test.js test/sponsorship-phrasing.test.js test/discover-workday.test.js`.
- Commit only the regenerated file(s), staged by name (R-G2).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
