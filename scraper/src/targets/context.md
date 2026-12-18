# context.md — scraper/src/targets/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
One module per scraped site, plus a registry. Each target exports `{ run(context), source }`; `run` receives a fresh Playwright `BrowserContext` and returns an array of raw job rows (`external_id, company_name, job_title, location, apply_url, description, date_posted`, optional `countries`, level overrides). Targets only pre-filter; the authoritative role/level/US-DE/sponsorship decisions are made by `../../../src/services/normalize.js` after ingest.

## How it fits
- **Called by:** `../run.js` via `getTarget(slug)` from `index.js REGISTRY` (keyed by each module's `source`). The slug list actually run comes from `CONFIG.targets` in `../config.js`.
- **Calls:** `../config.js`, `../logger.js`; `builtin-resolve.js` additionally imports root `src/collectors/{http,greenhouse,lever,ashby,workday}.js` and `src/config.js` (`COMPANIES`).
- **Tests (in root `test/`):** `scraper-google-meta.test.js` (google + meta helpers), `builtin-resolve.test.js`, `apple-uber-phenom.test.js` (phenom helpers).
- **Related:** `src/scripts/fix-builtin-links.js` (backfill of Built In rows using the same resolution idea; runs in `scrape.yml` with `--apply --stored-only`).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `index.js` | Registry mapping `source` -> target module for microsoft, apple, meta, google, deloitte, phenom, builtin, wayfair | `REGISTRY`, `getTarget(slug)` | Add every new target here AND to `SCRAPER_TARGETS`/`config.js` default or it never runs |
| `_base.js` | Generic scrape loop: open page, capture matching XHR JSON, scroll N times, dedupe, watchdog timeout | `runTarget(context, {name,url,responseMatcher,extract,scrollCount,preNavigate,postNavigate})` | Only `microsoft.js` uses it |
| `microsoft.js` | Intercepts `/api/pcsx/search` while scrolling apply.careers.microsoft.com; maps positions (incl. country codes) | `run`, `source:'microsoft'` | Not in default targets: main app has a PCSX collector (`src/collectors/pcsx.js`); descriptions empty |
| `apple.js` | jobs.apple.com SSR pages: `?page=N` across 6 role queries (software engineer, machine learning, data scientist, data engineer, security engineer, site reliability), DOM card extraction | `run`, `source:'apple'` | Not in default targets; Apple now has a root collector (`src/collectors/apple.js`). CODEX lists "Apple scraper 0 rows" as a known gap |
| `meta.js` | metacareers.com: one GraphQL job-list call plus location->country call read from the page; keeps US software titles; fetches each job page (schema.org JobPosting) one per second within an 8 min budget; 45-day age cut | `run`, `source:'meta'`, `parseGraphqlBody`, `extractAllJobs`, `extractLocationCountries`, `isUsLocation`, `looksRelevantTitle`, `selectSeeds`, `extractJobPosting`, `postingDetails`, `buildRow` | List is not date-ordered, so no early stop by age. ~7 min for ~380 seeds |
| `google.js` | Google Careers results HTML over plain HTTP (browser context's request client): parses `AF_initDataCallback` `ds:1` block per page of 20, US Early+Mid levels newest first, stops when a page is older than 45 days | `run`, `source:'google'`, `googleSearchUrl`, `extractGoogleData`, `extractDetailPaths`, `parseGoogleJob`, `pageIsOlderThan`, `looksRelevantTitle` | Never opens detail pages; depends on Google's embedded data shape |
| `deloitte.js` | apply.deloitte.com SSR search, `jobOffset` pagination (10/page, max 30 pages = 300 rows), DOM cards | `run`, `source:'deloitte'` | No descriptions (would need ~900 detail fetches) |
| `phenom.js` | Phenom People tenants. `TENANTS`: `cisco` (mode `widgets`: in-page `POST /widgets` refineSearch with CSRF token, 100 per page, US filter; rewrites Phenom's Workday apply link to the workday collector's format and uses company name "Cisco Systems" so dedupe merges with the Workday copy) and `cognizant` (mode `dom`) | `run(context,{tenants})`, `source:'phenom'`, `TENANTS`, `isBotChallenge`, `parseRefineSearch`, `refineSearchBody`, `mapWidgetJob`, `workdayApplyUrl` | All tenants share `source:'phenom'`. Partial failures logged `target.phenom.partial`/`fail`; `run` throws only when every tenant failed |
| `builtin.js` | builtin.com `/jobs?city=&state=` SSR cards over 14 US cities (Boston, NYC, SF, LA, Austin, Seattle, Chicago, Denver, Atlanta, San Diego, DC, Pittsburgh, Charlotte, Miami), up to 4 pages/city, then calls `resolveOriginalLinks` | `run`, `source:'builtin'` | Built In category filter is unreliable, so no URL-level role filter. Header comment says "four cities" (stale) |
| `builtin-resolve.js` | Replaces Built In's sign-in-walled Apply link with the employer's own posting: reads the employer's Greenhouse/Lever/Ashby/Workday board (companies in `COMPANIES`) or guesses slugs; match needs exact normalized title (and, for guessed slugs, a shared city or both remote) | `resolveOriginalLinks`, `matchStored`, `titleHeads`, `normalizeTitle`, `normalizeName`, `slugGuesses`, `sharesPlace` | 6-way concurrency, 4 min budget (`BUDGET_MS`) so scrape.yml's 20 min timeout holds; first Workday 429 disables Workday lookups for the run. Unmatched rows keep the Built In link |
| `wayfair.js` | Loads wayfair.com/careers once, calls same-origin `/a/careers/careers/job_search_data`, filters to engineering/data roles, derives entry/mid overrides from years required | `run`, `source:'wayfair'` | Registered but not default: gets a bot challenge and 0 rows since 2026-11-24 (its sitemap/job pages work over plain HTTP via `src/collectors/jsonld.js`). Header comment still says it lives here |

## Subfolders
none

## Rules & gotchas
- R-F9: when a target breaks, run `node ../debug-urls.js <url>` first and look for `★ JOBS`.
- Add new site: new `<site>.js` (`{run, source}`) -> register in `index.js` -> add to `SCRAPER_TARGETS` default in `../config.js` -> add a test in root `test/` -> note in CODEX §4.2. Check the site's robots.txt first (AGENTS non-negotiable 2); never LinkedIn/Indeed/Glassdoor/iCIMS-type sources.
- Dedupe: rows must carry a link in the same format as the equivalent root collector's (see phenom Cisco->Workday, builtin-resolve) or the board shows two copies (R-F3).
- Structured country data beats string heuristics (R-F7): pass `countries` when the site gives it (meta, google, microsoft do).
- Targets must be polite: one request at a time with gaps (meta `DETAIL_GAP_MS` 1000). No stealth/proxy tricks; Cloudflare/bot challenge means stop (like Workday 422, R-F6), not fight.
- Each target must bound its own runtime; `scrape.yml` kills the whole job at 20 min.

## Change safely
```bash
cd scraper && npm run scrape:one -- <slug>      # live run (writes via DATABASE_URL or INGEST_URL!)
cd .. && node --test test/scraper-google-meta.test.js test/builtin-resolve.test.js test/apple-uber-phenom.test.js
```
`scrape:one` ingests for real; unset `DATABASE_URL` and point `INGEST_URL` at a local API (`http://localhost:4000/admin/ingest`) when experimenting. Update alongside: `../config.js` target list, `index.js`, tests, `scraper/README.md`, CODEX §4.2.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
