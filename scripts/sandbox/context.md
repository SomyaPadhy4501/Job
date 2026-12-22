# context.md — scripts/sandbox/
> READ THIS FIRST before reading or editing any file in this folder. Added 2026-12-19.

## Purpose
The apply sandbox: an end-to-end test of the whole Auto-apply process, from "Add to queue" to a submitted application, for several users at once, with nothing reaching a real employer, model or person. It runs the real local board (Rust API, its own database), the real extension and the real apply agent runner (`agent/run.js`), and points every browser at fake employer sites served from this folder. The sandbox plays each test user on the Queue page: it answers the questions a fill couldn't (any answer will do), approves the summary with one edited answer, and retries a send that a site refused. It then checks that each application reached its employer exactly once, with exactly the approved values.

## How it fits
- **Board:** a second dev API container (`job-sandbox-api`, port 4200) on its own database `jobboard_sandbox` in the compose Postgres (`job-pg-1`), migrations applied in name order. AI keys are blank and outbound HTTP goes to a dead proxy, so the board calls no model, Gmail or posting API. Started by `board.mjs` (`docker compose run`), left running between runs.
- **Employers:** `sites.mjs` serves fake Greenhouse, Lever, Ashby and Workday postings and a company careers page on their real-looking https addresses, through the browsers' request interception (`net.mjs`), never DNS. It keeps the ledger of every submission.
- **Fillers:** `ext-browser.mjs` (extension auto-apply in Playwright's Chromium or installed Google Chrome) and `agent/run.js` unchanged, started with `agent-preload.mjs`. Each user gets its own browser profile and agent home in the run folder.
- **Rules it keeps:** R-A1/R-A9 (nothing is sent until the test user approves; the approval is the sandbox acting as that user, never the filler), R-A4 (submits reach only the fake sites), R-A6 (a send a site refused is never resent by the filler; the test user retries it once the ledger shows nothing arrived).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `run.mjs` | Orchestrator: board, sites, users, jobs, fillers; plays each user (answers, approves with an edit, retries a refused send); verifies and writes the report (with minutes from queued to submitted per application) | `node scripts/sandbox/run.mjs [--chrome] [--users=ana,ben,cleo] [--visible] [--keep] [--minutes=30]` | Report and logs in OS tmp `job-apply-sandbox/<run id>/` (`report.md`, `report.json`); exit 1 when any check fails |
| `sites.mjs` | The fake employers and the submission ledger, over HTTP on 127.0.0.1 | `startSites()`, `POSTINGS`; `node scripts/sandbox/sites.mjs` serves alone | Chaos per posting: slow confirmation, first send refused (Lever), late-drawn Workday step |
| `net.mjs` | What a sandbox browser may reach: the board and the fake sites; everything else is refused and logged | `LOCK_ARGS`, `isLocal`, `playwrightRoute`, `forward` | `--host-resolver-rules` maps every other host to nothing, so a request the interception missed still can't leave |
| `board.mjs` | The sandbox board: database, API container, and a signed-in test user (cookie session, profile, resume, keys, queue, approve) | `ensureBoard()`, `class User` | Uses `docker`; dev sign-in only exists on the dev binary |
| `ext-browser.mjs` | One user's browser with the extension: connects it to the sandbox board and keeps auto-apply awake | `node ext-browser.mjs <config.json>`; `browser: chromium \| chrome` | Chrome goes through the DevTools pipe (`Extensions.loadUnpacked`), as `scripts/live-form/local-autoapply.mjs` does |
| `agent-preload.mjs` | Preload for the real `agent/run.js`: its Chromium gets the sandbox network rules | `node --import ./agent-preload.mjs agent/run.js` | Patches `chromium.launchPersistentContext` (args) and `Browser.start` (routes) in that process only |

## Subfolders
none

## Rules & gotchas
- Never point this at the live board or a real posting: `board.mjs` refuses any API that isn't 127.0.0.1, and the fake sites answer only their own hosts.
- Test users are `*@sandbox.test` with 555 phone numbers. A user's data showing up in another user's submission fails the run.
- The agent's 8-minute "PC goes first" rule and Muse are out of scope (owner's call 2026-12-19: Muse and the Claude Code tools are to be retired once auto-apply is proven).
- Fixtures are not live proof (R-H2): passing here says the fill, approval and send loop works on these pages, not on every real site.
- `SANDBOX_DEBUG=1` makes `ext-browser.mjs` log every target, intercepted request and auto-apply's stored state each round. Once (1 of 4 Chrome runs, 2026-12-19) the extension in installed Chrome never asked for work; not reproduced since.
- A user with no browser of their own (cleo) gets auto-apply jobs done by the extension inside the agent's browser. Since agent 1.6.2 / extension 1.32.4 the runner wakes it when the board counts auto-apply jobs (`autoApply.ready` in `GET /api/agent/queue`): ~1 minute, was ~12 on its 5-minute poll. The sandbox board must be rebuilt after a Rust change: `docker rm -f job-sandbox-api`, and the next run recompiles it.
- The sandbox board mounts the main checkout (`/work`): a run from a worktree still uses the main checkout's Rust API.
- The sandbox API container keeps running between runs: `docker rm -f job-sandbox-api` stops it; `--reset` empties its database.

## Change safely
```bash
node scripts/sandbox/run.mjs            # all users, Playwright Chromium (~10-20 min)
node scripts/sandbox/run.mjs --chrome   # ana's extension in installed Google Chrome
```
Needs Docker (`job-pg-1` running: `docker compose up -d pg`), `npm run setup` in `agent/` (Playwright Chromium). After changing a fake page, run the sandbox once and read `report.md`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
