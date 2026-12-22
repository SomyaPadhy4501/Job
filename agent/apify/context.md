# context.md — agent/apify/
> READ THIS FIRST before reading or editing any file in this folder.

## Purpose
Apify Actor wrapper for running `agent/run.js --window <N>` in the cloud (Option A: shared Actor on the owner's Apify account, triggered per user by `crates/api/src/cloud.rs`). Every run is an ephemeral isolated container holding only one user's scoped tokens and AES-256-GCM encrypted browser profile snapshot.

## How it fits
- Triggered on demand by `crates/api/src/cloud.rs` when a user with Cloud auto-apply enabled queues a job, approves a summary, or retries (no idle polling).
- Runs unchanged `../run.js` with `../../extension/` loaded in Playwright Chromium.
- Per-user state is stored AES-256-GCM encrypted in an isolated named Apify Key-Value store (`jobboard-p-<userKey>`), keyed by a random `profileKey` held encrypted in Postgres (`cloud_agents.secrets_enc`, migration `029`).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `.actor/actor.json` | Apify Actor manifest | spec v1, `jobboard-agent` | Points to `../Dockerfile` and `./input_schema.json` |
| `.actor/input_schema.json` | Actor input schema | `portalUrl`, `userKey`, `agentToken`, `extensionToken`, `profileKey`, `storeName`, `windowMinutes`, `accounts`, `drafts`, `headless` | Secrets marked `isSecret: true`; `headless` defaults to true (debug only: false) |
| `Dockerfile` | Node 22 + Playwright Chromium image | builds from repo root | Copies `agent/` and `extension/` |
| `deploy.mjs` | Clean staging deploy script: copies only `agent/` (no `node_modules`), `extension/`, `.actor/`, `Dockerfile` to a temp dir and runs `apify-cli push` | `node agent/apify/deploy.mjs` | Never uploads `.env`, `.git`, `target/`, or `web/` |
| `crypto.js` | Pure AES-256-GCM snapshot sealing, token scrubbing, isolated config builder | `parseKey`, `encryptBuffer`, `decryptBuffer`, `scrubSecrets`, `buildAgentConfig` | Tested by `test/agent-apify.test.mjs` |
| `main.js` | Actor entry point: decrypts input via `apify` SDK (`Actor.getInput()`), restores profile, writes config, starts Xvfb only for headed runs, runs `run.js --window`, scrubs logs, saves profile, deletes temp dir | CLI entry; `startXvfb` waits for the X socket | `apify` SDK installed only inside the Docker image |
| `README.md` | Owner deploy steps, Vercel env vars, free-tier math | n/a | No secrets |

## Subfolders
- `.actor/` -> `.actor/context.md` (Actor manifest and input schema)

## Rules & gotchas
- Never log `agentToken`, `extensionToken`, `profileKey`, or `APIFY_TOKEN`: always pipe child output through `scrubSecrets()`.
- Never share a `chrome-profile` across users: each run uses a fresh `/tmp/jobboard-run-<rand>` dir deleted in `finally`, and an isolated named store `jobboard-p-<userKey>`.
- `tailor: "off"` always (R-J6: tailored resumes stay on users' devices).
- Headless is the default, the same mode `agent/checks/e2e.mjs` tests with the extension loaded. Headed (`headless: false` input) needs Xvfb; use it only to watch a debug run.
- R-A1 unchanged: cloud runs still stop before final Submit and wait for approval on `/queue`.

## Change safely
- Tests: `node --test test/agent-apify.test.mjs`.
- Keep `.actor/input_schema.json` in sync with `crates/api/src/cloud.rs` payload keys.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change.
