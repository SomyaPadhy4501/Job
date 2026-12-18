# context.md — bridge/lib/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Shared modules for the legacy Mac tailor bridge: path constants, application-folder parsing, run start/status/cancel helpers, the Claude run's flags/settings/prompts, and the tamper fingerprint. Used by `../host.js`, `../run.js` and `../mcp.js`.

## How it fits
- `paths.js` is imported by everything. `jobs.js` starts `../run.js` detached and reads `status.json`. `apps.js` reads `Applications/<Type>/<Folder>/` into Application objects shown by the extension and MCP. `claude.js` builds the `claude -p` argv, env, settings and prompts for `run.js`. `tamper.js` fingerprints protected resume-folder files before and after each run.
- Protocol and field definitions: `../README.md`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| paths.js | Locations and small fs helpers | `HOME, BRIDGE_DIR, VERSION, RESUMES_DIR, STATE_DIR, APPLICATIONS_DIR, INBOX_DIR, REQUESTS_DIR, LOCK_FILE, INDEX_FILE, CURRENT_FILE, LOG_FILE, SKILL_FILE, TEX_BIN, RUN_PATH, requestDir, ensureDir, findClaude, log, readJson, writeJson` | Env overrides `JOBBOARD_RESUMES_DIR`, `JOBBOARD_STATE_DIR`, `JOBBOARD_CLAUDE_BIN`; BasicTeX path hard-coded to 2026basic |
| apps.js | Read-only parsing of application folders: check results, JD header, TeX scan, servable decision, URL/req/title matching | `parseCheck, parseJdHeader, scanTex, readIndex, appDirs, resolveAppDir, loadApplication, normUrl, findApplications, recentApplications, formAnswers` | Never writes to the resume folder; files over 700 KB ignored; servable rules in `../README.md` |
| claude.js | Environment, argv, permission settings, tool lists, prompts, answer schema | `runEnv, claudeArgs, tailorSettings, answersSettings, TAILOR_TOOLS, ANSWER_TOOLS, inboxJd, tailorPrompt, ANSWER_SCHEMA, answersPrompt, USER_ONLY, writeFileSecure` | Env built from scratch (no API key); `USER_ONLY` lists questions the AI must leave to the user (R-A2) |
| jobs.js | Start, watch, cancel runs; current-job record | `MAX_JD, TAILOR_STEPS, pidAlive, cleanJob, newId, readLock, readStatus, startTailor, startAnswers, cancel, active, recentRequests, setCurrentJob, currentJob` | One Claude run at a time via lock file; JD capped at 100 KB |
| tamper.js | Fingerprint and diff of protected paths | `fingerprint, diff` | PROTECTED = CLAUDE.md, master, tools, prompts, .claude plus the skill file; skips `__pycache__`, `.DS_Store`; symlinks recorded as `link:` |

## Subfolders
none

## Rules & gotchas
- R-J5: truth-check outcomes drive `servable`; a tampered run is never served. Keep `apps.js` read-only.
- Do not let anything write to stdout in these modules (host.js uses stdout for native-messaging frames, mcp.js for the protocol); use `log()`.
- Changing the status or application shape breaks `extension/tailor.js` and `popup-tailor.js`; update them together.

## Change safely
- No dedicated bridge tests found in `test/` (unverified). Exercise with scratch dirs: `JOBBOARD_RESUMES_DIR=<tmp> JOBBOARD_STATE_DIR=<tmp>`, then run host/mcp manually.
- Update `../README.md` for any protocol, permission or tamper-list change; bump `extension/manifest.json` if the extension side changes (R-G3).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
