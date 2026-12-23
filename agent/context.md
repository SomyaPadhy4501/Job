# context.md — agent/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The apply agent that runs on the user's own PC (Windows/macOS/Linux, Node >=20, package `jobboard-agent` 1.9.4; on Linux also a server or VM, as a systemd user service). It works the board's apply queue: opens each queued application in a Chromium profile of its own with the Job Board extension loaded, gets through sign-in, has the extension fill every page up to (not including) Submit, sends the full summary to the board's Queue page for approval, and later re-fills, checks and presses Submit only for what the user approved. The work is plain code (`lib/pipeline.js`), not Claude; its one front end is the background runner (`run.js`). The Claude Code MCP server (`mcp.js`) was removed in 1.7.0 (owner's call, 2026-12-20): extension auto-apply and this runner are the only fillers.

## How it fits
- Calls the board's `/api/agent/*` (bearer `agentToken`, scope `agent`): queue list/add, claim (`POST /api/agent/queue/{id}/claim`), status moves, `PUT .../summary`, `assist` (stuck-page helper), `notify` (Telegram), jobs search/match. Client: `lib/portal.js` (paced 1 request / 30 s, R-G7).
- Drives the extension (`../extension/agent-bridge.js`: `agentFill`, `agentSignIn`, `agentSummary`, `agentCheck`, `agentProbe`, `agentAccounts`, `agentStatus`) through Playwright `serviceWorker.evaluate` in `lib/chrome.js`. Extension dir found at `../extension` or `../job-board-extension`.
- Normative flow: `docs/agent-apply.md`; rules R-A1..A9, R-J1..J3, CODEX.md §4.8. State lives in `~/.jobboard-agent` (config.json, results.json, lessons.json, runner.lock, agent.log, chrome-profile).
- Separate from `../bridge/` (legacy Mac tailor bridge).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| run.js | Background runner: polls the queue (idle: at the board's shared slot, `pollAfterSec`, `lib/poll.js`; `busyIntervalMs` 30 s while auto-apply jobs move, a pass just worked, or an item waits on the user under `approvalWatchMs`; `quietHours` skip idle looks), wakes its browser's auto-apply when the board counts jobs for it (`autoApply.ready`), claims, runs `applyItem`, closes idle browser; when idle, at most every 15 min (`CHECK_EVERY_MS`), checks `/downloads/agent.json` and by default (`autoUpdate: "install"`) reruns the board's installer with its own keys to update itself (`"notify"` only tells, `"off"` never looks; `lib/updates.js`). The extension's terminal updater also updates it (`web/public/update-agent.*`) | `npm run watch` (also `npm start`), `node run.js --once`, `node run.js --window <min>` (scheduled platforms: stops when nothing moves) | `runner.lock` in HOME enforces one runner; waits a pass while a check script holds `browser.lock`; exit code 3 = nothing to run (another runner, no key, bad `--window`), which the Linux service doesn't restart |
| startup.js | Installs/removes run-at-login: Windows `.cmd` in Startup folder, macOS LaunchAgent `com.jobboard.agent`, Linux systemd user service `jobboard-agent` (`lib/service.js`; `enable --now`, or only `enable` while a hand-started runner holds `runner.lock`; prints `loginctl enable-linger` when linger is off; no systemd: prints the `nohup` line) | `npm run startup:on` / `startup:off` | Touches nothing else |
| config.example.json | Template for `~/.jobboard-agent/config.json` | keys portalUrl, agentToken, extensionToken, accounts, drafts, tailor, watchIntervalMs, quietHours, autoUpdate, browser | Full defaults in `lib/config.js` DEFAULTS; no secrets here |
| package.json | Package manifest, version, scripts | version 1.10.1; one dep, `playwright-core` | Bump on every agent change (R-G3); scripts: setup, start/watch, watch:once, startup:on/off; name `jobboard-agent` is what `web/public/install-agent.*` look for |
| package-lock.json | npm lockfile | n/a | Regenerate with npm, do not hand-edit |
| README.md | User docs: setup, tools, lessons, e2e cases, logs | n/a | Verify against code before trusting version notes |

## Subfolders
- lib/ — the pipeline, browser driver, portal client, rules; see lib/context.md
- checks/ — e2e harness and opt-in diagnosis scripts; see checks/context.md

## Rules & gotchas
- R-A1/R-A9: nothing is sent without the user's approval on the Queue page; agent never approves for the user. R-A3 never solve CAPTCHAs. R-A4 never submit a real application in testing.
- R-A5: status authority is enforced server-side (`crates/api/src/queue.rs`): agent may set prepared/needs_you/submitting/submitted only from allowed states.
- R-J1 routing: ready-ATS jobs go to extension auto-apply, not the agent. R-J2 one claim at a time (runner claims 20 min; 409 when the job isn't queued any more or is auto-apply's). R-J3 `accounts` config off means no sign-in; identity providers (Google, Apple, LinkedIn) never signed in.
- R-G7 pacing: portal requests max one per 30 s; do not loop the live site.
- R-J6 tailored resumes come from the board's server copy (`/api/agent/tailored`), downloaded and kept under `~/.jobboard-agent/tailored-cache`; never a folder on this computer.
- Version coupling: the agent needs a matching extension version (README: ext 1.31.8+ with agent 1.5.8+); `agent-bridge.js` contract changes require both bumps.
- Config fields in the old auto-submit era (`mode`, `minScore`, ...) are gone; do not reintroduce.

## Change safely
- Unit tests: `node --test test/agent-*.test.mjs` (agent-assist, agent-lessons, agent-loop, agent-navigation, agent-poll, agent-rules, agent-service, agent-tailor, agent-updates). E2E on fake pages: `node agent/checks/e2e.mjs` (needs Chromium via `npm run setup`).
- Bump `agent/package.json` (and `extension/manifest.json` if extension changed) per R-G3; the web build packs `job-board-agent.zip`.
- Update `agent/README.md` and `docs/agent-apply.md` for behaviour changes; add HANDOFF Done entry (R-G8).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
