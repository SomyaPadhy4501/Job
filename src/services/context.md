# context.md — src/services/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The business-rule layer of the collect pipeline: it orchestrates a collect run, normalizes raw collector rows, applies the product's filters (US/Germany location, software role, level/seniority), derives sponsorship, work-authorization restriction and years-of-experience, dedupes, detects closed postings and optionally tags with an AI model. Pure functions mostly; no HTTP server code. Runs in the same Node process as the collectors (GitHub Actions, local, or Vercel for `/admin/*`).

## How it fits
- `collect.js` is the orchestrator: `collectAll()` -> `collectors/` (fetch, bounded concurrency per `CONFIG.sourceConcurrency`) -> `normalize.js` (normalizeJob per row) -> `dedupe.js` -> optional `ai-tagger.js` (skipped when `process.env.VERCEL`) -> `db.bulkUpsert` -> `closed.js` planning + `db.recordMisses` -> expired-URL delete + `pruneStaleJobs(CONFIG.retentionDays)` -> `finishRun`.
- `ingest.js` is the same normalize/dedupe/upsert for externally supplied rows (`POST /admin/ingest`, the Playwright scraper).
- Rule modules feed `normalize.js`: `geo.js` (location), `classifier.js` + `sponsorship-de.js` (sponsorship), `clearance.js` (restriction), `experience.js` (YOE/level), `category.js` (startup flag). Collectors import `looksSoftware/passesLevel/levelRank/inUS` from `normalize.js`.
- Data: `src/data/h1b-sponsors.json` (read by `classifier.js`). Callers outside the folder: `src/api/server.js`, `src/scheduler.js`, `src/db/*` (imports `clearance.DISQUALIFYING_SQL`), `src/scripts/*`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `collect.js` | Orchestrates a whole collect run, per-company error isolation, closed-job step, AI tagging step, pruning, run stats; the run is one OTel span `collection` with a child `collect <source>` per company (failed fetch = error span with the exception) | `collectAll({companies})` | Defaults to `SCHEDULED_COMPANIES`. Tolerates the missing `missed_runs` column (skips closing). Logs `collection.*`, `collector.*`. |
| `normalize.js` | The big one (~900 lines): HTML/entity stripping, date parsing, URL canonicalizing, role/level/US/DE filters, dedupe key, sponsorship+restriction+yoe derivation; `normalizeJob()` returns the stored shape or `null` (rejected) | `normalizeJob`, `parseDateToIso`, `cleanCompanyName`, `stripTracking`, `canonicalUrl`, `stripHtml`, `buildDedupeKey`, `looksUS`, `inUS`, `looksGermany`, `countryOf`, `postingCountry`, `stripGenderTag`, `titleForRules`, `detectLang`, `US_STATES`, `looksSoftware`, `classifyRole`, `looksIntern`, `looksManagement`, `looksSeniorReject`, `looksExplicitEntry`, `looksMidLevel`, `passesLevel`, `levelRank`, `levelVerdict`, `levelOf`, `levelFlags`, `storedLevelFlags` | Rejects missing company/title/url, non-web URLs, wrong country, non-software (when filtered), interns/managers (R-C2), too-old. Level: `levelOf` is the only reading (R-C3/C4): entry/mid/senior/null with a reason; `levelFlags` turns it into the exclusive stored flags + `yoe_min`; `storedLevelFlags` does it for a stored row (backfill, SQLite boot pass). `levelVerdict` wraps it for prune/tests. |
| `geo.js` | Where a posting is: country names, foreign places, office-level verdicts, remote-abroad detection from descriptions | `COUNTRIES`, `FOREIGN_PLACES`, `officeVerdict`, `prefixVerdict`, `namesUSPlace`, `locationLineAbroad`, `offices`, `remoteAbroad`, `bareRemote`, `hasStateCode` | US city names match as whole words (fixes "sf " in Gurugram). R-F7/R-J8: geo rules live here. |
| `classifier.js` | Rule-based US sponsorship: explicit NO > unparseable doubt (UNKNOWN) > explicit YES > H-1B history (>= `USCIS_THRESHOLD`=3 approvals) > UNKNOWN | `classifySponsorship`, `approvalsFor`, `normSlug`, `EMPLOYER_ALIASES`, `USCIS_THRESHOLD` | Loads `../data/h1b-sponsors.json` once. R-C6. |
| `sponsorship-de.js` | Germany sponsorship from the posting's own words (English/German) | `classifyGermanSponsorship` | Ignores H-1B data. |
| `clearance.js` | Restriction classifier (clearance, ITAR/export control, citizenship; advisory vs blocking) | `classifyRestriction`, `deriveRestriction`, `isDisqualifying`, `isRestrictedEmployer`, `normalizeForMatch`, `DISQUALIFYING`, `DISQUALIFYING_SQL` | `DISQUALIFYING_SQL` is interpolated into SQL by both DB backends. R-C7. |
| `experience.js` | Years-of-experience reading from posting text | `extractExperience`, `experienceProfile` (`{min,max,top,degree,required}`), `askedYears`, `levelFromYears`, `exceedsMaxYoe`, `MAX_YOE`(2), `SENIOR_YEARS`(5) | `required` = the main requirement: mentions in Requirements/Qualifications sections over Preferred ones, inline preferred lines and alternative paths left out (a Master's shorter path; "Bachelor's degree, OR 3+ years", associate's/GED paths), highest of the rest; preferred years only when the required lines state none (SpaceX, Amazon, Google list them there). A clause stops at the next heading; "meet all of the preferred qualifications" in prose is no heading. Reads spelled-out numbers ("four (4) years", "Five or more years") and skips non-experience years (company age, contract length, "30 years later"). Imports `normalizeForMatch` (keepCase) from `clearance.js`. |
| `category.js` | STARTUP flag: source `hn_hiring` or company slug in `STARTUP_SLUGS` | `classifyCategory`, `normSlug`, `STARTUP_SLUGS` | Slug set is auto-extracted from YC/topstartups probe sections of config (see HANDOFF.md). |
| `dedupe.js` | In-batch dedupe: best copy wins (description beats none, direct ATS beats aggregators); separate openings keep a row | `dedupeBatch`, `quality` | `AGGREGATORS` set: ghlistings, mdtable, getro, builtin, adzuna, hn_hiring, extension. Also used by `scripts/dedupe-urls.js`. |
| `closed.js` | Closed-job logic: two consecutive complete misses (`CLOSE_AFTER_MISSES`=2) delete a row; only `fullListing` collectors participate | `CLOSE_AFTER_MISSES`, `closableScopes`, `seenUrlsOf`, `planClosures`, `timeOf` | A URL seen by ANY collector, or a row touched since run start, is never a miss. `suspicious` plans are skipped. |
| `ingest.js` | Normalize + dedupe + `bulkUpsert` for external rows | `ingestRows(source, jobs)` | Used by `/admin/ingest` and the scraper. |
| `ai-tagger.js` | Collect-time AI tagging of new/changed postings (reuse stored tags, request cap + time budget, fall back to rules) | `enabled`, `tagJobs`, `sponsorshipFor`, `applyTag` | Enabled by `AI_TAGGING=true`; limits `AI_TAG_LIMIT` (150), `AI_TAG_MINUTES` (15). |
| `ai-tags.js` | One-posting model classification (role, specialty, sponsorship policy with verbatim quote) and strict validation | `validate`, `classify`, `excerpt`, `requestModel`, `VERSION` (`role-sponsor-v2`), `ROLES` | Model only reads; `validate` decides. Used by `preview-tags.js`. R-A8-style minimal data. |
| `model-options.js` | Builds model endpoint/key from `AI_MODEL_URL`/`AI_MODEL`/`AI_API_KEY` or `MINA_BASE_URL`/`MINA_API_KEY` | `modelOptions` | Requires HTTPS (or loopback http); throws when unconfigured. |

## Subfolders
none

## Rules & gotchas
- R-C1..C9 live here: US/DE only, interns/managers rejected, seniority is a flag (judged from posting text, never title alone, no per-employer exceptions), restriction hides by default, 45-day retention. Any rule change needs tests AND a backfill (`npm run backfill-derived`, R-H4).
- Level: never re-derive the flags outside `levelOf` (backfill, SQLite boot pass and translate-jobs call `levelFlags`/`storedLevelFlags`). Years come from `required`, not `min`: a preferred "1 year" must never make a 4-year role entry. A source's label (`entry_level_override`) loses to stated years and title words.
- R-F7: structured `countries` beats `looksUS()`; geo logic belongs in `geo.js`, not collectors. R-F8: unescape entities before stripping tags (in `stripHtml`).
- R-F3: dedupe by `apply_url` before `dedupe_key` is enforced in the DB backends; `buildDedupeKey`/`canonicalUrl` here define the keys. Changing either changes which rows merge: run `scripts/dedupe-urls.js`.
- Precedence matters: NO-evidence beats YES in `classifier.js`; blocking restrictions beat advisories in `clearance.js`. Do not reorder branches.
- Re-fetch without a description must not erase derived fields (guarded in DB upsert, but normalize output for empty descriptions must stay "unknown", not "no restriction").
- `collect.js` and `ingest.js` both call normalize->dedupe->upsert: keep them aligned. Closed-job deletion is destructive: `planClosures` has a `suspicious` guard, keep it.
- AI tagging sends minimum, redacted text (R-A8); never log keys. `scripts/reclassify-sponsorship.js` refuses `--apply` when `AI_TAGGING=true` (rules would overwrite AI verdicts).

## Change safely
- Tests by area: normalize/geo/level `node --test test/normalize.test.js test/geo.test.js test/level.test.js test/experience.test.js`; sponsorship/restriction `test/sponsorship.test.js test/sponsorship-phrasing.test.js test/clearance.test.js`; dedupe/closed/collect `test/dedupe.test.js test/closed-jobs.test.js test/collect-robustness.test.js test/upsert-description.test.js`; AI `test/ai-tags.test.js`. Full: `npm test` (Node 22).
- Add a regression fixture from a real live row for every rule fix (R-H1). Then dry-run `npm run backfill-derived` before `--apply`.
- New derived field: also add it to both `src/db/*` backends, a migration, and `backfill-derived.js`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
