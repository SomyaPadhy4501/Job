# context.md — test/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The root JavaScript test suite (`node:test` + `node:assert/strict`, R-K3). It covers the Node collectors/services/API in `src/`, and also reaches across the repo: the Chrome extension (`extension/`), the apply agent (`agent/lib/`), the scraper targets (`scraper/src/targets/`), the web LaTeX/tailoring helpers (`web/src/`) and `vercel.json`. Everything runs offline with fake `fetch`, stub `chrome`/IndexedDB, linkedom pages or throwaway SQLite files; nothing calls real job sites or Google. Rust tests live in `crates/` and agent e2e in `agent/checks/`, not here.

## How it fits
- Run by `npm test` (`node --test`) and CI (`.github/workflows/ci.yml`, Node 22). Extension tests load extension scripts by `require` (UMD-style modules) or by reading source into a `vm` context with stub chrome APIs.
- Fixtures are trimmed copies of real live responses/pages, dated in comments (R-H2: fixtures are not live proof).
- Neighbouring folders under test: `src/*` (see their context.md), `extension/`, `agent/lib/`, `scraper/src/targets/`, `web/src/latex`, `web/src/*.js`, `scripts/` (discover-workday, refresh-h1b-data), `src/data/*.json`.

## Files
Collectors, HTTP and config (`src/collectors`, `src/config.js`)
| File | What it covers | Notes |
|---|---|---|
| `collectors.test.js` | Field mapping for Getro, Eightfold, SmartRecruiters, Workday, Apple (largest collector test) | fake fetch |
| `ats-collectors.test.js` | Workable, Recruitee, Pinpoint, Gem, BambooHR mapping | real-response fixtures |
| `apple-uber-phenom.test.js` | Apple paging, Uber (Oracle HCM), and scraper Phenom target fixes of 2026-11-24 | also requires `scraper/src/targets/phenom` |
| `bytedance.test.js` | TikTok/ByteDance collector, config entries, registry | |
| `ibm.test.js` | IBM search-API mapping and paging | |
| `jibe.test.js` | Jibe career-site collector, requests made | |
| `jsearch.test.js` | JSearch collector, 429 handling, config cadence | |
| `http-rate-limit.test.js` | `fetchJson` under a platform-wide 429, circuit breaker | |
| `http-node-transport.test.js` | Node http(s) transport for Workday platforms vs local server | |
| `workday-detail-budget.test.js` | Workday description requests skipped for old/already-described postings | |
| `discover-workday.test.js` | `scripts/discover-workday.js` + `discoveredWorkday` in config | |
| `scraper-google-meta.test.js` | Playwright Google/Meta target parsing (`scraper/`) | |
| `builtin-resolve.test.js` | Built In link resolver (`scraper/src/targets/builtin-resolve.js`) and `fix-builtin-links` `plan` | |

Services, rules and DB (`src/services`, `src/db`, `src/scripts`)
| File | What it covers | Notes |
|---|---|---|
| `normalize.test.js` | `looksUS`, `normalizeJob`, URL canonicalizing, dedupe, role classification | |
| `geo.test.js` | Location/country logic (`geo.js`), 2026-12-09 no-sponsorship/citizenship phrasings | |
| `level.test.js` | `levelOf`/`levelFlags`/`storedLevelFlags` and `levelVerdict`/`passesLevel` from posting text: main requirement on real JD excerpts (Microsoft, Intuitive, Google, Cisco, Peloton...), spelled-out years, non-experience years, title words, flags never both entry and senior; `prune-rejected` `reason` | R-C3/C4 |
| `experience.test.js` | Years-of-experience extraction and max-YOE | |
| `sponsorship.test.js` | H-1B lookup and `scripts/refresh-h1b-data.js` build; pins named employers | reads `src/data/h1b-sponsors.json` |
| `sponsorship-phrasing.test.js` | Classifier text rules, aliases, threshold | |
| `clearance.test.js` | Restriction classifier incl. "must NOT block" real postings | |
| `dedupe.test.js` | In-batch dedupe, separate openings keep rows | |
| `closed-jobs.test.js` | Closed-job planning (`closed.js`) with stubbed store/collectors via `require.cache` | |
| `collect-robustness.test.js` | `collectAll` failing quietly (awaited run id, etc.) | stubs via `require.cache` |
| `upsert-description.test.js` | SQLite `upsertJob` keeps stored description on empty re-fetch | throwaway SQLite |
| `retention.test.js` | `pastRetention`; SQLite prune past the window (undated rows by the role's first sighting) and a still-listed undated role not stored again | throwaway SQLite |
| `prune-rejected.test.js` | `prune-rejected` judging stored rows with structured countries | |
| `ai-tags.test.js` | AI tag validation/classify and its one correction, `tagStored` (verdicts keyed to text, no-answer marker, outage/quota/budget leave rows unread), `modelOptions` (Gemini default, generic endpoint), the model pool against a fake fetch (per-minute/per-day 429, 404, 503, stall) | uses `tag-examples.json` |
| `ai-tag-store.test.js` | SQLite `upsertJob` keeps an AI verdict on the same text (also an empty re-fetch) and clears `ai_tag_key` on an edit; `saveTags` drops a stale write; `unreadForTags` offers only visible US rows with text, entry/mid first | throwaway SQLite; pg.js has the same SQL |

API and web config
| File | What it covers | Notes |
|---|---|---|
| `api-security.test.js` | `src/api/server.js`: `/admin` token, `/admin/ai-tag` CRON_SECRET bearer (404/401/503/200), query limits, no leaked errors | fake db via `require.cache` |
| `companies-api.test.js` | `/companies` grouped view end to end | real SQLite temp file |
| `level-filter.test.js` | `/jobs?level=` never lists a senior-flagged row under Entry or Mid (stale rows with both flags) | real SQLite temp file |
| `web-headers.test.js` | `vercel.json` security headers/CSP (no inline scripts/eval) | R-E7 |
| `web-safe-url.test.mjs` | `web/src/safe-url.js` (`webHref`, `resumeId`) | |
| `web-story.test.mjs` | `web/src/story.js` (story parts/prompt/split) | |
| `web-cover-letter.test.mjs` | `web/src/cover-letter.js` against the extension's own rule: "yes" is never the letter | pure |
| `web-apply-choice.test.mjs` | `web/src/apply-choice.js`: the board's Auto-apply step (what each resume is, when an item can still take a resume, the queue requests carrying the pick for auto-apply or the agent, the full-load tailor link with `apply=1`, change requests and their limits equal to `crates/api/src/tailor.rs`, the Queue page's resume name, the list order with the company's tailored resume first, what can be tailored, a pasted link looked up, added and tailored by its queue item) | pure |
| `web-agent-status.test.mjs` | `web/src/agent-status.js`: the Queue/Auto-apply apply-agent line (never connected, checked a moment ago, last/next check, not seen since after a slot and a margin) | formatters injected, any time zone |
| `web-tailored.test.mjs` | `web/src/tailored.js`: the PDF check, the save's meta, the list and file mapping for the Resumes page and the Queue (server copies, R-J6) | none |
| `latex-from-profile.test.mjs` | `web/src/latex/fromProfile.js` | |
| `latex-from-pdf.test.mjs` | `web/src/latex/fromPdf.js` on synthetic PDF layouts: a Jake's-style resume (links, two-row entries, bold words, hyphen joins, project, skills) and a word-processor one (wrapped headings, bullets without characters, wrapped skills, footers); nothing dropped | |
| `resume-tailor.test.mjs` | Tailor engine (`web/src/latex/tailor.js`) truth-check, restore, naming | R-J5 |
| `tailor-engine.test.mjs` | Jake template, page fitting (`fit.js`), `tailor.js` apply/changes | |
| `tailor-live.test.mjs` | The live-change helpers (`web/src/latex/diff.js`): line diff, changed middle of a line, the editor's marks (`changedSpans`), rewrite split into steps ending exactly at `apply` | |
| `tailor-formats.test.mjs` | The LaTeX formats (`web/src/latex/formats.js`, `jake.js` reader): every format from a profile resume and from a hand-written Jake's, any to any and back, unreadable/unknown refused, page fit and truth check alike on each | |

Extension (`extension/`)
| File | What it covers | Notes |
|---|---|---|
| `extension-autofill-adapters.test.js` | Per-ATS autofill adapters (largest file, ~2.5k lines) | linkedom; time runs 20x fast (patched `setTimeout`/`Date.now`, `TEST_SPEED=1` for real time) |
| `extension-autofill-fields.test.js` | Field matching/answer rules (`autofill-fields.js`) | |
| `extension-workday-disclosures.test.js` | Workday disclosure menus: waited for, choices kept for the queue, exact saved answers retried, protected-veteran answer alone not military history | |
| `extension-autofill-api.test.js` | Worker `autofill-api.js` against stub chrome/IndexedDB/fetch: portal paths, bearer auth, null handling, resume-list sync (board nudge, 30 s recheck) | vm |
| `extension-autoapply.test.js` | `autoapply.js`: application address, summary, single Submit, CAPTCHA/error detection, worker run, a hidden search box takes no focus unless "in front" is on; the resume list is a radio list, not a <select> (`ensureOption`/`has`, the 1.33.0 fill crash) | R-A1, R-A3, R-I5 |
| `extension-apply-flows.test.js` | `apply-flows.js` site rules vs live-markup fixtures; blocked sites | reads `blocked-sites.json` (R-B1) |
| `extension-account-signin.test.js` | `autofill-account.js` sign-in outcomes on non-Workday sites | vm; its `Date` and timers run 50x fast, timers unref'd |
| `extension-capture-guard.test.js` | `hook.js` never captures on application pages (keeps copy of rules in step with `application-pages.js`) | |
| `extension-extract.test.js` | Generic listing extractor `extract.js` / `job-extract.js` | fixtures from 2026-10-31 captures |
| `extension-gmail.test.js` | `gmail.js` worker asks/trusts/links | |
| `extension-saved-workauth.test.js` | Saved answer fills empty work-authorization fields | |
| `extension-worked-at.test.js` | "Worked at" handling in `autofill-fields.js` | |
| `extension-schedule.test.js` | `schedule.js` once-per-day run rule | |
| `extension-popup-platform.test.js` | `popup-tailor.js`: uncluttered job card (no local Mac bridge UI), Auto-apply resume picker (portal + local tailored), new-window Preview, Tailor button, and visibility for connected apply agent vs ready ATS vs blocked sites | vm |
| `extension-tailored-local.test.mjs` | `extension/tailored-local.js` in a vm with a stub `chrome`: the PDF check, the server list and file the fill reads, the `local:<companyKey>` and resume-UUID picks; no storage | stub `chrome` |
| `extension-verify-link.test.js` | `extension/autofill-codes.js` in a vm (linkedom, stub `chrome`): asked with `force`, the verify link is searched though the page never says "verify"; without it, only on the page's own words; a stale state becomes "looking" at once; Greenhouse opens no links | linkedom |
| `extension-autofill-live.cjs` | Opt-in Playwright smoke test of the unchanged extension on local fake forms | Only runs with `--live` (guard at end of file); fake profile only, remote requests blocked (R-A4). |

Agent (`agent/lib/`)
| File | What it covers | Notes |
|---|---|---|
| `agent-assist.test.mjs` | `agent/lib/assist.js` helpers and chrome.js source checks | |
| `agent-navigation.test.mjs` | `agent/lib/navigation.js` control rules and route keys; `rules.js` Apply labels, job boards, sign-in providers, bot checks, Workday Security Check | |
| `agent-lessons.test.mjs` | Per-site lessons and Queue replies (`lessons.js`) | temp HOME |
| `agent-rules.test.mjs` | `agent/lib/rules.js` helpers, portal client pacing | temp HOME |
| `agent-tailor.test.mjs` | Agent tailored-resume handling, and the resume picked on the board's Auto-apply step (`boardChoice`: as it is wins over `"tailor"`; the approved tailored one is used even with tailoring off, and missing it stops the job) | HOME read at import; temp dir |
| `agent-window.test.mjs` | Every application starts hidden; a security check: that one again in a window (`pipeline.js`, `Browser.showWindow`/`hideWindow`), waiting for you when the window shows it too (`waitForCheck`), then no more tries; never under auto-apply's job | temp HOME, fake browser |
| `agent-loop.test.mjs` | `agent/lib/loop.js`: same answer in a page's format, drifted boxes (typed only, no passwords/date parts/choices), repairable marked fields, page revisits (`no_progress`), per-page and time budgets; chrome.js/pipeline.js source checks | pure, no HOME |
| `agent-poll.test.mjs` | `agent/lib/poll.js`: idle looks at the board's shared slot (counted from the read, spread, cap), busy every 30 s, quiet hours across midnight and zones, `--window` stop; `run.js` source checks (a pass that worked is watched) | pure, no HOME |
| `agent-service.test.mjs` | `agent/lib/service.js` Linux systemd unit: ExecStart/WorkingDirectory/Environment, restart rules (not on exit 3, which `run.js` uses for nothing-to-run), systemd escaping of spaces, quotes, `%`, `$` | pure |
| `agent-updates.test.mjs` | `agent/lib/updates.js`: version order, once a day, told once per version, install only when asked and never over a checkout, installer commands (bash, `systemd-run --scope`, PowerShell) with keys by env, unsafe site addresses refused | pure |

Fixtures / helpers (no tests)
| File | What it is | Notes |
|---|---|---|
| `tag-examples.json` | Labeled postings (company, title, url, location, description, `expected` role/specialty/reason/quote) | used by `ai-tags.test.js` and `npm run tags:check` (`src/scripts/preview-tags.js`) |

## Subfolders
none

## Rules & gotchas
- R-K3: `node:test` + `assert/strict`, fake `chrome`/`fetch`, never real Google/job sites; test names state behaviour. R-H1: every fix gets a regression case; R-H2: fixtures are not live proof; R-A4: never submit a real application.
- `node --test` with no args also picks up every `.js/.cjs/.mjs` inside `test/` (so `extension-autofill-live.cjs` is loaded; it is inert without `--live`). Do not add top-level side effects to helpers.
- Speed: the whole suite should stay well under a minute. A test that waits on real timers (an adapter's search budget, a sign-in wait) speeds the clock up instead of shortening the code's waits; scale every timer alike so their order holds.
- Shared-state traps: `src/collectors/http.js` keeps rate-limit state (call `resetRateLimits()`) and `NODE_HTTP_PLATFORMS` (tests faking `fetch` `.clear()` it); several tests stub modules by writing `require.cache`, so require order matters.
- `agent-*` tests set HOME to a temp dir before import; the agent reads HOME at import time.
- Extension scripts are loaded in manifest order in real life (R-I1); `vm`-based tests must load `application-pages.js` first.
- Tests span several top-level folders: renaming/moving a file in `extension/`, `agent/lib/`, `web/src/` or `scraper/` breaks imports here.

## Change safely
- All: `npm test`. One file: `node --test test/<file>`. Opt-in live smoke: `node test/extension-autofill-live.cjs --live` (needs scraper's Playwright Chromium).
- Use Node 22 (R-G4). Also run Rust/agent suites if you changed those layers (`docker compose run --rm cargo test --workspace`, `node agent/checks/e2e.mjs`).
- Add the test next to the area's file; name new extension tests `extension-*.test.js`, web `web-*`, agent `agent-*`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
