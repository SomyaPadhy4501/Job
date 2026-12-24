# context.md — agent/checks/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Opt-in verification scripts for the apply agent. `e2e.mjs` is the end-to-end harness (real Chromium and extension on fake employer pages, nothing reaches a real site). The `inspect-*` and `watch-signin.mjs` files are diagnosis tools run by hand against a live site, not tests.

## How it fits
- Imports `../lib/config.js`, `../lib/chrome.js` (Browser), and for e2e `../lib/pipeline.js`; loads `../../extension` as the unpacked extension.
- e2e uses a stub portal on 127.0.0.1 for the extension, a fake portal object for the agent, a temp agent home, and aborts every non-fake request.
- Referenced by CODEX.md R-A4, R-H2 and `agent/README.md`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| e2e.mjs | End-to-end check of `lib/pipeline.js` on fake pages: Greenhouse approve/re-fill/submit once, needs_you on unanswerable question, Workday-like sign-in with accounts on/off, new-tab Apply, closed posting, iCIMS email-first login, new Workday company, locked account, overlay over Save and Continue, late-drawn fields; injected faults for the fill loop (22 parser rewrite put back, 23 rewritten every time stops, 24 Next empties a box, 25 a page loop, 26 a Workday search picker's tag with its box emptied is no drift, 27 a saved answer drawn back late is not asked; 26 and 27 copy the live Verizon run) with a scorecard (faults handled, sends = 0) | `node agent/checks/e2e.mjs` | Case list in `agent/README.md`; submits only to fake pages (R-A4); add a case for each general-rule fix |
| stuck.mjs | What stopped real runs on 2026-12-23 and 24, each case on its own so several run at once in separate processes: `typed`, `long`, `answer`, `legal`, `terms`, `owntick`, `blank`, `panel`, `send`, `edited`, `code`, `verify`, and the cover letters `lettertext`, `letterpdf`, `letterown`, `letteryes` (through the extension's own auto-apply), `letterfail` (described at its top) | `node agent/checks/stuck.mjs [case ...]` | No name but 127.0.0.1 resolves in its browser; under 2 minutes with three processes |
| navigation.mjs | Offline Chromium safety checks for visual navigation: unsafe and stale controls, challenge, duplicates, loop, dismissal, approved replay | `node agent/checks/navigation.mjs` | No network or model |
| inspect-signin.mjs | Diagnosis: opens a Workday application sign-in in the agent profile, records buttons, links, messages, overlays, screenshot | `node agent/checks/inspect-signin.mjs <apply url>` | Presses/types nothing (extension may fill email) |
| inspect-workday.mjs | Diagnosis: fills first Workday step, advances, records how School and Field of Study pickers are built | `node agent/checks/inspect-workday.mjs <posting url> [search words]` | Never presses Submit; prints markup outlines, not filled values |
| watch-signin.mjs | Diagnosis: one sign-in the agent's way, logged state by state with screenshots, stops after 2 min or when done | `node agent/checks/watch-signin.mjs <apply url> [--agent]` | Does not fill or submit; prints remembered account state, never a password |

## Subfolders
none

## Rules & gotchas
- R-A4: never submit a real application. The inspect scripts hit live sites with the agent's real profile: run them rarely (R-G7 pacing) and only on pages the user named.
- R-H2: fixtures are not live proof; e2e passing does not verify real Workday or Greenhouse.
- Uses the agent's own Chrome profile (`~/.jobboard-agent/chrome-profile`); stop the runner first, or let it wait a pass (shared `browser.lock`, owner `check`).

## Change safely
- Leave `extension/manifest.json` alone while a check runs: a newer version on disk makes the extension reload itself mid-case (`extension/updates.js`).
- Run `node agent/checks/e2e.mjs` (needs `npm run setup` in `agent/` for Chromium). Not part of `node --test`.
- When extension fill behaviour changes, update the matching fake page and expected result here and the case list in `agent/README.md`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
