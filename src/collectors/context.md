# context.md — src/collectors/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
One module per job source (33 collectors plus `http.js`, `yc_companies.js` and the `index.js` registry). Each turns one `COMPANIES` entry from `src/config.js` into an array of raw job rows by calling a public ATS/careers API. They run in `collectAll()` (GitHub Actions in prod, local cron/CLI in dev). They only fetch and map; filtering, classification and storage happen in `src/services/` and `src/db/`.

## How it fits
- Called by `src/services/collect.js` through `getCollector(company.source)` (registry in `index.js`). Config entries come from `src/config.js` (shape documented per source in each file's header comment).
- Contract: `module.exports = { fetchCompany(companyConfig) -> Promise<RawRow[]>, source: '<name>', fullListing?: true }`. Raw row: `{source, external_id, company_name, job_title, location, apply_url, description, date_posted, ... }` (optional `countries`, `sponsorship_override`). Throwing = that company counts as failed; the run goes on.
- Shared HTTP: `http.js` (`fetchJson`, `runWithConcurrency`, pacing, circuit breaker). Level/role pre-gates (`looksSoftware`, `passesLevel`, `levelRank`, `inUS`) are imported from `src/services/normalize.js` to avoid detail fetches for hopeless titles.
- `fullListing: true` lets `src/services/closed.js` delete rows a source stops listing; set it only when one answer names EVERY open posting.

## Files
Core / shared
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `index.js` | Registry: source name -> module; explains `fullListing` | `getCollector`, `REGISTRY` | New source = add `require` AND a REGISTRY line. |
| `http.js` | Timeout/retry fetch, per-platform 429 handling (shared cooldown, pacing gap, circuit breaker after `GIVE_UP_AFTER`=25, run deadline), Node `https` transport for Workday, hostname-scoped insecure-TLS for Microsoft's gcsservices host | `fetchJson`, `runWithConcurrency`, `resetRateLimits`, `setDeadline`, `GIVE_UP_AFTER`, `send`, `nodeFetch`, `NODE_HTTP_PLATFORMS` | Module-level state: tests must call `resetRateLimits()`; tests faking `global.fetch` clear `NODE_HTTP_PLATFORMS` (R-E6, R-H3). |
| `yc_companies.js` | Loads the YC company feed (US + hiring) and a name lookup | `loadUsHiringCompanies`, `slugName`, `resetCache`, `FEED_URL` | Used by `hn_hiring.js` and `scripts/probe-yc-ats.js`. Not itself a source. |

ATS vendors (config entry = slug/tenant per employer; most `fullListing: true`)
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `greenhouse.js` | boards-api.greenhouse.io `?content=true` | `fetchCompany` | R-F8: content arrives HTML-escaped; normalize unescapes first. |
| `lever.js` | api.lever.co postings `mode=json` | `fetchCompany` | |
| `ashby.js` | api.ashbyhq.com posting-api | `fetchCompany` | |
| `gem.js` | api.gem.com job_board v0 | `fetchCompany`, `mapPosting` | |
| `workable.js` | apply.workable.com widget API, details=true | `fetchCompany`, `mapPosting`, `buildLocation` | |
| `recruitee.js` | `{slug}.recruitee.com/api/offers/` | `fetchCompany`, `mapPosting` | Find slugs with `scripts/probe-ats.js`. |
| `pinpoint.js` | `{slug}.pinpointhq.com/postings.json` | `fetchCompany`, `mapPosting` | No posting date: relies on the first-seen stamp. |
| `bamboohr.js` | BambooHR careers list + per-job detail | `fetchCompany`, `mapPosting`, `buildLocation` | Title-gates before the detail call. |
| `rippling.js` | Rippling ATS board list + detail | `fetchCompany`, `mapJob`, `buildDescription`, `buildLocation` | List has no date/description; detail needed. |
| `smartrecruiters.js` | api.smartrecruiters.com postings (date, location, level on the list) | `fetchCompany`, `mapPosting`, `buildLocation`, `buildDescription` | Paged; marks `partial` when cut short so closed-job logic ignores it. |
| `jibe.js` | iCIMS Jibe career sites `/api/jobs`, full text in list | `fetchCompany`, `mapJob`, `searchUrl`, `FULL_LIST_MAX` | Sites like careers.amd.com. R-B2 bans iCIMS portals proper; this is the public Jibe JSON. |
| `workday.js` | Workday CxS JSON (list POST + detail GET), tenant/wd/site config | `fetchCompany`, `baseUrl`, `applyUrl`, `resolveLocation`, `detailUrl`, `pickCandidates`, `postedAgeDays`, `parsePostedOn` | Per-IP rate limited, goes through Node `https` (http.js); description fetched only for candidates, capped per run; no `fullListing`. R-G6/H3. |
| `oracle_hcm.js` | Oracle Recruiting Cloud `recruitingCEJobRequisitions` | `fetchCompany` | List already has a short description. |
| `eightfold.js` | Generic Eightfold `/api/apply/v2/jobs` tenants | `fetchCompany`, `fetchEightfold`, `mapPosition` | Concurrency 1 in config (IP-limited). |
| `pcsx.js` | Generic Phenom "PCSX" search API (e.g. Qualcomm) | `fetchCompany`, `addDescriptions`, `pickForDetail`, `detailBase`, `locationOf` | Shared by `microsoft.js`. |

Aggregators / list-style / relay sources (never `fullListing`)
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `getro.js` | VC portfolio boards on Getro (many startups per network) | `fetchCompany`, `mapJob`, `employerFromApplyUrl`, `countriesOf` | IP-limited, concurrency 2; `employerFromApplyUrl` also used by `services/ai-tagger.js`. |
| `jsonld.js` | Sitemap.xml + schema.org JobPosting JSON-LD pages | `fetchCompany`, `extractSitemapEntries`, `extractSitemapUrls`, `isFresh` | Conservative by design (R-B3: check robots first). |
| `ghlistings.js` | Community GitHub JSON lists (SimplifyJobs, vanshb03) | `fetchCompany` | Pre-labeled `sponsorship` takes precedence over the classifier. |
| `mdtable.js` | Markdown-table job lists (speedyapply README) | `fetchCompany`, `parseTable`, `ageToIso` | |
| `hn_hiring.js` | HN "Who is hiring?" comments filtered to YC companies | `fetchCompany` | Uses `yc_companies.js`. |
| `adzuna.js` | Adzuna licensed search API (discovery only, empty description) | `fetchCompany`, `isScheduledRun` | Needs `ADZUNA_APP_ID/KEY`, otherwise no-ops. |
| `jsearch.js` | JSearch (RapidAPI) over Google for Jobs; keeps only the employer's own posting | `fetchCompany`, `mapJob`, `jobsFrom`, `buildUrl`, `MAX_QUERIES` | Metered; config cadence `daily` (workflow `daily.yml`). |
| `arbeitnow.js` | Arbeitnow API, Germany board; keeps only German places | `fetchCompany` | Few pages per run per the API's terms. |

Custom single-employer collectors
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `amazon.js` | amazon.jobs JSON search, role-bucket queries | `fetchCompany`, `mapJob`, `buildDescription` | Labels the `basic_qualifications` / `preferred_qualifications` fields in the description: the level reader needs them apart (R-C4). |
| `apple.js` | jobs.apple.com server-rendered hydration data; walks all US postings newest-first | `fetchCompany`, `mapPosting`, `buildDescription`, `locationText`, `extractHydration`, `jobsDataFrom`, `searchUrl`, `isLastPage`, `cutoffMs` | Replaced the dead Playwright target in `scraper/`. |
| `microsoft.js` | apply.careers.microsoft.com PCSX search | `fetchCompany` | Reuses `pcsx.js`; the insecure-TLS host exception lives in `http.js` (R-E6). |
| `bytedance.js` | TikTok + ByteDance careers API (two sites) | `fetchCompany`, `mapPosting`, `postedAt`, `usCityCodes`, `locationText`, `isGraduateProgram` | |
| `uber.js` | Uber's Oracle Recruiting Cloud tenant (`UberCareers`) | `fetchCompany`, `mapRequisition`, `buildDescription`, `listPageOf`, `locationsOf`, `listUrl`, `detailUrl` | Keeps the old external ids. |
| `netflix.js` | Thin wrapper over `eightfold.js` (vanity host, L-level hook) | `fetchCompany` | Own source name kept for row provenance. |
| `ibm.js` | ibm.com careers Elasticsearch search API | `fetchCompany`, `mapHit`, `locationOf`, `listBody`, `bodyLookup` | `_source` is whitelisted; one unknown field = HTTP 400. |
| `goldman_sachs.js` | higher.gs.com GraphQL `GetRoles`, client-side country filter | `fetchCompany` | |
| `capgemini.js` | Capgemini jobstream API, paginated, US filtering downstream | `fetchCompany` | Server-side country filter is unreliable. |
| `wipro.js` | Wipro SuccessFactors gateway, POST, 10 rows/page, `location: United States` | `fetchCompany` | |

## Subfolders
none

## Rules & gotchas
- R-B1/B2/B3: never add LinkedIn/Indeed/Glassdoor/wellfound/iCIMS portals etc.; check robots.txt before adding a source. R-B4: no stealth/CAPTCHA arms race.
- R-F6: config entries verified live. R-F7: if you have a structured `countries` field, pass it (skips `looksUS()` heuristics). R-F8: unescape-then-strip HTML.
- R-G6 / R-H3: pacing is load-bearing (Workday, Eightfold, Getro throttle by IP). Do not raise `CONFIG.sourceConcurrency` casually.
- Title-gate with `passesLevel`/`looksSoftware` BEFORE per-job detail requests to save quota.
- `fullListing` mistakes delete real rows: never set it for capped, searched, date-filtered or relayed sources, nor for names the scraper/extension also ingest under (apple, microsoft...).
- Cross-file dependencies: `microsoft.js` -> `pcsx.js`; `netflix.js` -> `eightfold.js`; `hn_hiring.js` -> `yc_companies.js`.
- A collector must not throw on a missing API key (adzuna/jsearch no-op).

## Change safely
- Tests: `node --test test/collectors.test.js test/ats-collectors.test.js test/apple-uber-phenom.test.js test/bytedance.test.js test/ibm.test.js test/jibe.test.js test/jsearch.test.js test/http-rate-limit.test.js test/http-node-transport.test.js test/workday-detail-budget.test.js` (all fake fetch; no live calls, R-K3). Full: `npm test`.
- Add a collector: new file + `index.js` registry + a `COMPANIES` line + fixture test (trimmed real response). Live-check one source: `npm run collect -- --source <name>`.
- Row-shape or `fullListing` changes also affect `src/services/closed.js` and `normalize.js`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
