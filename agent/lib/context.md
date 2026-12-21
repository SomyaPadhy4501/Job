# context.md — agent/lib/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Library code for the apply agent: config, the paced board API client, the browser/extension driver, the per-item pipeline, pure rule helpers, per-site lessons, tailored-resume lookup and the stuck-page helper logic. Used by `../run.js` (background runner) and the scripts in `../checks/`.

## How it fits
- `pipeline.js` is the core: `applyItem` uses `portal.js` (server), `chrome.js` (browser), `tailor.js`, `lessons.js`, `rules.js`, `config.js`.
- `chrome.js` calls extension worker functions in `extension/agent-bridge.js` via Playwright `serviceWorker.evaluate`.
- `portal.js` calls `/api/agent/*` (queue, claim, status, summary, assist, notify, jobs, match) and public `/jobs`.
- Tests: `test/agent-assist.test.mjs`, `agent-lessons`, `agent-rules`, `agent-tailor`; browser behaviour by `../checks/e2e.mjs`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| assist.js | Pure logic for the stuck-page helper: when to ask the board's AI, what to send, which suggested steps are usable | `TRIES` (3), `FORBIDDEN` regex, `helpable, worthAsking, refusedBoxes, stuckPage, stepText, usable` | FORBIDDEN buttons (submit, send, apply, finish, delete...) are never pressed for the helper; server refuses them too |
| chrome.js | The agent's Chromium (own profile, visible): tabs, lock, extension worker calls, sign-in waits, page loop, error reading, Submit; `status()` connects its extension with config `extensionToken` (`agentConnect`) when unconnected or holding another key | `lockHolder()`, `class Browser` (`start, open, fill, fillAll, toForm, throughAccount, clickApply, inspect, setField, submit, summarize, checkApproved, allowAccounts, probe, wakeAutoApply, close`...) | 1.4k lines, the largest file; `submit()` only after approval flow in pipeline; `browser.lock` keeps the runner (`watch`) and a check script (`check`) from driving the profile at once |
| config.js | Loads `~/.jobboard-agent/config.json` (or `$JOBBOARD_AGENT_HOME`) plus env (`JOBBOARD_EXTENSION_TOKEN` too); logging; finds extension dir | `HOME, REPO, DEFAULTS, loadConfig, log`; DEFAULTS incl. `watchIntervalMs`, `busyIntervalMs` | Windows "Extract All" nested extension folder handled |
| lessons.js | Per-host memory (`lessons.json`): failed sign-ins, posting-first links, last problem; parses `[form: signin=self]` tags from item notes | `hostOf, parseReply, Lessons, heldNote, boardTrouble` | Prevents repeating wrong passwords (account lockouts); a stop caused by the board (timeout/unreachable/key off, site silent) is not held (`boardTrouble`) |
| navigation.js | Visual navigation: which visible controls may become clicks (entry, step, dismiss), live recheck, route keys | `actionFor, routeKey, controls, clickControl` | Model output never becomes a selector, URL or Submit |
| pipeline.js | One queue item start to finish; stores `results.json` | `loadResults, applyItem, line` | R-A1: submit only a separate approved run; statuses per R-A5 |
| portal.js | Board/agent API client, one request per 30 s, 5 min read cache, 30 s timeout | `class Portal` (`searchJobs, getJob, queue, addToQueue, setStatus, assist, putSummary, claim, notify, match`) | R-G7; bearer token never logged |
| rules.js | Pure helpers, no browser or network | `looksLikeCaptcha, securityCheck, applicationUrl, atsOf, APPLY_TEXT, applyControl, aggregator, identityProvider, botWall` | Tested in agent-rules, agent-navigation |
| tailor.js | Finds the company's tailored resume in `tailoredFolder`, hands it to the extension, optionally has the board make one in the agent browser | `folderOf, companyKey, safeFileName, findFor, readFolder, writeToFolder, pageOptions, tailoredFor, withTailored` | R-J6, R-J5 (truth check refusals are respected); default folder Documents/Tailored resumes |

## Subfolders
none

## Rules & gotchas
- R-A1, R-A3, R-A7: never submit pre-approval, never solve CAPTCHAs (`looksLikeCaptcha` stops the run, `needs_you`), never touch honeypot/hidden fields.
- R-A2: unanswerable required questions go to `needs_you`, not guessed. R-A6: a possibly-sent application is never retried automatically.
- R-G7: do not add calls that bypass Portal's pacing.
- Keep `rules.js`, `assist.js`, `lessons.js` pure (tested without a browser).
- Log with `log()` (agent.log); the runner's console lines are for the person watching it.

## Change safely
- `node --test test/agent-*.test.mjs`, then `node agent/checks/e2e.mjs` for chrome.js/pipeline.js changes (R-A4: fake pages only).
- Bump `agent/package.json` (R-G3); update `agent/README.md` file table and `docs/agent-apply.md` when behaviour changes.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
