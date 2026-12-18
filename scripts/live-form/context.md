# context.md — scripts/live-form/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Manual harness for checking the browser extension's autofill code against real, live job-application forms (Greenhouse, Lever, Ashby, Workable...) without ever submitting anything. It opens a form in a throwaway headless Chrome, injects the extension's own field/adapter code, and reports how every field was collected, classified and filled; a second script runs the real extension end to end against live postings up to "Approval needed". Used as live proof where fixtures are not enough (R-H2).

## How it fits
- **Reads (does not modify):** `../../extension/{application-pages,autofill-fields,autofill-adapters,apply-flows}.js` (injected into the page as globals `JobApplicationPages`, `AutofillFields`, `AutofillAdapters`, `ApplyFlows`).
- **Chrome:** `CHROME` env var, default a Windows install path (`C:/Program Files/Google/Chrome/Application/chrome.exe`); drives it over the DevTools protocol with Node 22+ built-in WebSocket. Throwaway profile in OS tmp, deleted afterwards.
- **`local-autoapply.mjs`** additionally needs the local stack: API (`docker compose up -d api`, port 4100) and web app (`npm --prefix web run dev`, localhost:5173), and loads the unpacked extension through the DevTools pipe (`Extensions.loadUnpacked`).
- **Data out:** a JSON file you name (`<out.json>`), read by `summary.mjs`.
- Last recorded use: 2026-12-06 for Greenhouse/Lever/Ashby (HANDOFF 1.27.13).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `inspect.mjs` | Opens an application URL in headless Chrome, injects extension code, evaluates a probe file, writes results | `node scripts/live-form/inspect.mjs <url> <out.json> [shot.png\|-] [probe file]` | Probe file defaults to `probe.js`; pass `dump.js` as 4th arg for the dump mode. Never attaches files or submits; window closed half-filled. Presses the system's "apply" start button like the extension (`ApplyFlows.startButton`) |
| `probe.js` | Page-injected script (not run by Node): collects every field with `AutofillAdapters`, classifies it, resolves a made-up applicant profile (Testa Probe, example.com data), writes values, checks they stuck, lists controls it missed and validation errors | async IIFE returning the row report | Test answers (2nd option / "Probe answer") exercise widgets when the profile has no answer. Contains no real personal data: keep it that way |
| `dump.js` | Page-injected script: for each collected field, label, kind, options, element markup and nearby text (six wrappers up) to explain why a field was left alone | async IIFE; types/presses nothing | Run via `inspect.mjs <url> <out> - scripts/live-form/dump.js` |
| `summary.mjs` | Prints totals and the problem rows from an inspect result (`all` shows every field) | `node scripts/live-form/summary.mjs <out.json> [all]` | Counts: from profile, test answers, left for you, failed, open menus, not collected, errors read |
| `local-autoapply.mjs` | Real extension in a throwaway Chrome profile + local board + made-up test account, filling live postings in a background window up to "Approval needed" | `node scripts/live-form/local-autoapply.mjs <jobs.txt> <out.json> [noresume\|approve]` | `jobs.txt`: one `<name> <job link>` per line. Blocks every request carrying the made-up applicant or a file (uploads, submits, Next on multi-step), so no test data reaches a company; `approve` approves what reaches Approval needed to exercise the submit step, whose Submit request is still blocked |
| `local-agent.mjs` | The apply agent from this checkout on the local board, headless (`--visible` for a window), watching a test account or `--email=` yours; test data and files blocked (every body for a real account), approvals never sent | `node scripts/live-form/local-agent.mjs [jobs.txt] [--email=…] [--visible] [--once]` | R-A4 |

## Subfolders
none

## Rules & gotchas
- R-A4: never submit a real application in testing; never test submit on a real posting. This harness must keep blocking POSTs that carry the made-up applicant and must never attach files.
- R-A1 spirit: the harness never approves-and-sends; `approve` mode is for the (blocked) submit path only.
- R-G7: don't loop live sites faster than the existing pacing; use few pages per run.
- Windows-flavoured defaults (Chrome path). On macOS/Linux set `CHROME` yourself.
- `probe.js`/`dump.js` rely on the extension's global names; renaming `AutofillFields`, `AutofillAdapters`, `JobApplicationPages` or `ApplyFlows` API in `extension/` breaks them silently (no tests cover this folder; unverified in CI).
- Output JSON may contain page text from real postings; do not commit it.

## Change safely
```bash
node scripts/live-form/inspect.mjs 'https://boards.greenhouse.io/<co>/jobs/<id>' /tmp/out.json -
node scripts/live-form/summary.mjs /tmp/out.json
```
There is no automated test here; after changing extension field code run `node --test` (extension tests) and re-run one live form per ATS touched. Record what was actually verified in a HANDOFF "Done" entry (R-G8).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
