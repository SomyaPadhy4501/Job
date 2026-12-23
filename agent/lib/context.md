# context.md — agent/lib/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Library code for the apply agent: config, the paced board API client, the browser/extension driver, the per-item pipeline, pure rule helpers, per-site lessons, tailored-resume lookup and the stuck-page helper logic. Used by `../run.js` (background runner) and the scripts in `../checks/`.

## How it fits
- `pipeline.js` is the core: `applyItem` uses `portal.js` (server), `chrome.js` (browser), `tailor.js`, `lessons.js`, `rules.js`, `config.js`.
- `chrome.js` calls extension worker functions in `extension/agent-bridge.js` via Playwright `serviceWorker.evaluate`.
- `portal.js` calls `/api/agent/*` (queue, claim, status, summary, assist, notify, jobs, match, tailored list and file) and public `/jobs`.
- Tests: `test/agent-assist.test.mjs`, `agent-lessons`, `agent-loop`, `agent-navigation`, `agent-poll`, `agent-rules`, `agent-service`, `agent-tailor`, `agent-updates`; browser behaviour by `../checks/e2e.mjs`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| assist.js | Pure logic for the stuck-page helper: when to ask the board's AI, what to send, which suggested steps are usable | `TRIES` (3), `FORBIDDEN` regex, `helpable, worthAsking, refusedBoxes, stuckPage, stepText, usable` | FORBIDDEN buttons (submit, send, apply, finish, delete...) are never pressed for the helper; server refuses them too; `refusedBoxes` never names a `picker` (typing into a search box only searches) |
| chrome.js | The agent's Chromium (own profile, visible): tabs, lock, extension worker calls, sign-in waits, page loop, error reading, Submit; `status()` connects its extension with config `extensionToken` (`agentConnect`) when unconnected or holding another key | `lockHolder()`, `class Browser` (`start, open, fill, fillAll, toForm, throughAccount, clickApply, inspect, setField, submit, summarize, checkApproved, allowAccounts, probe, wakeAutoApply, close`...) | 1.6k lines, the largest file; `fillAll` wraps `fillPages` with a `Progress` (lib/loop.js) and returns `loop` stats: page revisits/budgets stop it, open questions are looked at again once after `HOLD_MS` before the helper or the user is asked (repair `recheck`: Workday draws saved answers back late), `holdValues` reads boxes back after `HOLD_MS` and types changed answers again once (then `drift`; `values()` leaves out search-and-pick boxes, as the extension's `read()` does), and a Next that didn't move with marked fields refills the page and retypes them once before the AI helper; every refill keeps the first fill's labels (`keepLabels`); `submit()` only after approval flow in pipeline; `browser.lock` keeps the runner (`watch`) and a check script (`check`) from driving the profile at once |
| config.js | Loads `~/.jobboard-agent/config.json` (or `$JOBBOARD_AGENT_HOME`) plus env (`JOBBOARD_EXTENSION_TOKEN` too); logging; finds extension dir | `HOME, REPO, DEFAULTS, loadConfig, log`; DEFAULTS incl. `followBoardSlots`, `watchIntervalMs`, `busyIntervalMs`, `approvalWatchMs`, `quietHours`, `timeZone`, `autoUpdate` | Windows "Extract All" nested extension folder handled |
| poll.js | Pure: when the runner looks next (idle at the board's shared slot from `pollAfterSec` + up to 20 s spread, capped at 3 h; busy every `busyIntervalMs`; `quietHours` in `timeZone`; old interval when no slot or `followBoardSlots: false`), what counts as busy, when `--window` stops | `JITTER_MS, MAX_IDLE_MS, parseQuietHours, minuteOfDay, quietLeft, isBusy, nextPoll, windowDone` | Tested in `test/agent-poll.test.mjs`; the server side is `queue::next_poll_at` |
| service.js | Pure: the Linux systemd user unit for the runner (`Restart=on-failure`, `RestartSec=60`, `RestartPreventExitStatus=3`, `UMask=0077`, `WantedBy=default.target`), systemd-escaped paths | `SERVICE` ('jobboard-agent'), `systemdUnit({node, dir, home})` | Written by `../startup.js` on Linux; tested in `test/agent-service.test.mjs` |
| updates.js | Pure: newer agent on the board? (`/downloads/agent.json`), once a day, told once per version, and the installer command for `autoUpdate: "install"` (bash/curl, `systemd-run --user --scope` under the service so stopping the runner doesn't stop it, PowerShell on Windows; keys and `accounts` passed by env; unsafe site addresses refused) | `DAY_MS, MODES, newer, updateDue, updatePlan, installerCommand, updateMessage` | Never reinstalls a git checkout; tested in `test/agent-updates.test.mjs`; `run.js` does the fetch and spawn (detached) |
| loop.js | Pure: the fill loop's budgets and checks: `actionsPerPage` 12, `revisits` 1 (a page seen a third time = `no_progress`), `activeMs` 15 min, `driftRepairs` 1; `sameAnswer` (a page's format of the same answer), `pickBox` (search-and-pick boxes: report `picker` or type `combo`, never read back or retyped), `drifted` (filled typed boxes the site changed), `repairable` (marked fields the fill had a typed answer for), `keepLabels` (a refilled page keeps the first fill's group/reason); POST-gated Submit loop: `isSubmitRequest` (same-site POST/PUT excluding analytics), `submitPlan` (press order, never through opaque cover), `nextSubmitAction` (never retry once a POST fired, R-A6) | `BUDGET, clean, sameAnswer, pickBox, drifted, repairable, keepLabels, isSubmitRequest, submitPlan, nextSubmitAction, class Progress` (`enter, act, repaired, stats`) | Used by chrome.js `fillAll` and `submit`; tested in `test/agent-loop.test.mjs`; values read back stay in memory, never logged |
| lessons.js | Per-host memory (`lessons.json`): failed sign-ins (not kept when no password was refused: board trouble, the extension's 10-minute brake, a verify-your-email step: `noLockout`), posting-first links, last problem; parses `[form: signin=self]` tags from item notes | `hostOf, parseReply, Lessons, heldNote, boardTrouble` | Prevents repeating wrong passwords (account lockouts); a stop caused by the board (timeout/unreachable/key off, site silent) is not held (`boardTrouble`) |
| navigation.js | Visual navigation: which visible controls may become clicks (entry, step, dismiss), live recheck, route keys | `actionFor, routeKey, controls, clickControl` | Model output never becomes a selector, URL or Submit |
| pipeline.js | One queue item start to finish; stores `results.json` | `loadResults, applyItem, line` | R-A1: submit only a separate approved run; statuses per R-A5 |
| portal.js | Board/agent API client, one request per 30 s, 5 min read cache (`fresh` skips it), 30 s timeout | `class Portal` (`searchJobs, getJob, queue, addToQueue, setStatus, assist, putSummary, claim, notify, match, tailoredList, tailoredFile`) | R-G7; bearer token never logged; `tailoredFile` returns the PDF as bytes, capped at 10 MB |
| rules.js | Pure helpers, no browser or network | `looksLikeCaptcha, securityCheck, applicationUrl, atsOf, APPLY_TEXT, applyControl, aggregator, identityProvider, botWall` | Tested in agent-rules, agent-navigation |
| tailor.js | The company's tailored resume from the board: listed (`portal.tailoredList`), its PDF downloaded once and kept in `HOME/tailored-cache` (`pdfFor`, `portal.tailoredFile`); optionally the board's tailoring page makes one in the agent browser, which saves it on the board, and the agent reads it back; the resume picked on the board's Auto-apply step comes first (`boardChoice`: a resume as it is, or the approved tailored one, which must be on the board and downloadable, else `missing` and the pipeline stops as Needs you) | `companyKey, boardChoice, findFor, pdfFor, pageOptions, tailoredFor, withTailored` | R-J6, R-J5 (truth check refusals are respected); the picked tailored resume goes to the fill as its id (`resumeId`), and the extension fetches the PDF itself |

## Subfolders
none

## Rules & gotchas
- R-A1, R-A3, R-A7: never submit pre-approval, never solve CAPTCHAs (`looksLikeCaptcha` stops the run, `needs_you`), never touch honeypot/hidden fields.
- R-A2: unanswerable required questions go to `needs_you`, not guessed. R-A6: a possibly-sent application is never retried automatically.
- R-G7: do not add calls that bypass Portal's pacing.
- Keep `rules.js`, `assist.js`, `lessons.js`, `loop.js`, `poll.js`, `service.js`, `updates.js` pure (tested without a browser).
- Log with `log()` (agent.log); the runner's console lines are for the person watching it.

## Change safely
- `node --test test/agent-*.test.mjs`, then `node agent/checks/e2e.mjs` for chrome.js/pipeline.js changes (R-A4: fake pages only).
- Bump `agent/package.json` (R-G3); update `agent/README.md` file table and `docs/agent-apply.md` when behaviour changes.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
