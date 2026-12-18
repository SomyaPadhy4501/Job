# context.md — bridge/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Legacy, Mac-only "Job Board bridge" (package `jobboard-bridge` 1.0.0): connects the extension and Claude Code to the local resume folder `~/Desktop/Resumes for Job` and runs the user's `tailor-resume` skill through `claude -p`. It is a Chrome native-messaging host (`com.jobboard.bridge`), a detached tailor runner, and an MCP server `jobboard`. Tailored resumes are now meant to live on the device (R-J6); this bridge is what produces them on the Mac. Separate from `../agent/` (the cross-platform apply agent).

## How it fits
- `../extension/tailor.js` (worker) talks to `host.js` over native messaging; only extension ID `deleknoaeibijjmfngfobapnpbekhcel` is accepted (also in `install.sh` manifest). Message table is in `README.md`.
- `host.js`/`mcp.js` start `run.js <request id>` detached; run.js spawns `claude -p "/tailor-resume ..."` in the resume folder with locked-down settings, builds the application folder, checks, and tamper-checks.
- State in `~/Library/Application Support/JobBoardBridge` (`requests/<id>/`, `tailor.lock`, `index.json`, `current.json`, `bridge.log`). Resumes in `~/Desktop/Resumes for Job` (`Applications/`, `master/`, `tools/`, `.inbox/`).
- MCP tools (`current_job`, `tailored_applications`, `tailor_request`, prompt `tailor_current_job`) are used by Claude Code sessions; no `/api` calls to the board.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| host.js | Native-messaging host: 32-bit LE length + JSON framing; handlers `ping, tailor.start|status|cancel|active, applications.find|recent|applied, file.get|text, open, job.seen, answers.saved|draft|status` | `EXTENSION_ID`; limits MAX_FILE 700 KB, MAX_IN 4 MB | Nothing but frames may reach stdout (console redirected to log); files served only if realpath is inside `Applications/` and application is servable |
| run.js | Detached per-request runner: lock, `status.json`, 30 min (tailor) / 10 min (answers) timeout, cancel via process-group kill, tamper check, `index.json`, stream-json to steps | `node run.js <id>` | `JOBBOARD_TIMEOUT_MS` override; env built from scratch (no API key) |
| mcp.js | MCP stdio server `jobboard` | tools `current_job, tailored_applications, tailor_request`; prompt `tailor_current_job` | Register: `claude mcp add --scope user jobboard -- <node> <repo>/bridge/mcp.js` |
| install.sh | zsh installer/uninstaller: `bin/host` wrapper with absolute node, native-messaging manifests for Chrome (and Beta/Canary/Chromium/Brave/Edge if present), `npm install --omit=dev`, `claude mcp add` | `zsh bridge/install.sh [--uninstall]` | Idempotent; writes `bin/` (gitignored) |
| package.json | Manifest, version 1.0.0, deps `@modelcontextprotocol/sdk`, `zod` | scripts `install-bridge`, `uninstall-bridge` | `VERSION` in lib/paths.js reads it |
| package-lock.json | npm lockfile | n/a | Do not hand-edit |
| README.md | Message protocol, status/application fields, servable rules, run permissions, env overrides | n/a | Authoritative description of the host protocol |
| .gitignore | Ignores `node_modules/` and `bin/` | n/a | `bin/` holds the machine-specific wrapper |

## Subfolders
- lib/ — shared modules (paths, apps, jobs, claude settings/prompts, tamper); see lib/context.md

## Rules & gotchas
- R-J5 tailoring truth rules: the bridge never accepts changes that break the truth check; run results flagged `tampered` are never served. R-J6 tailored files are kept on device only; this bridge serves them to the local extension only.
- Security posture: run environment contains no `ANTHROPIC_API_KEY`; settings deny web tools, network commands, `rm`, interpreters; denies edits to `master/`, `tools/`, `prompts/`, `.claude/`, `CLAUDE.md`. Do not loosen without updating README and the tamper list.
- `answers.saved` omits sponsorship, authorization, salary, EEO, relocation, start-date answers (R-A2); `answers.draft` marks `needsUser` for those (`USER_ONLY` regex in lib/claude.js).
- Extension ID is tied to the manifest `key` in `extension/manifest.json`; never change that key (R-G3).
- macOS only (paths use Library/, BasicTeX, zsh).

## Change safely
- No dedicated test file in `test/` found for the bridge (unverified); check by running `zsh bridge/install.sh`, reloading the extension and doing a tailor run, or by scratch folders via `JOBBOARD_RESUMES_DIR`/`JOBBOARD_STATE_DIR`.
- If you change a message type or reply shape, update `README.md` and `extension/tailor.js` together (and bump `extension/manifest.json`, R-G3).
- If you add a protected path, update `lib/tamper.js` PROTECTED and README "Tamper check".

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
