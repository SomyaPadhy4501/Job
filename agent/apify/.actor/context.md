# context.md — agent/apify/.actor/
> READ THIS FIRST before reading or editing any file in this folder.

## Purpose
The Apify Actor definition for the cloud apply agent (Option A, see `../context.md`): the manifest Apify reads on `apify push`, and the input schema each run is started with.

## How it fits
- Read by Apify when `../deploy.mjs` pushes the staged Actor; `actor.json` points at `../Dockerfile` and `./input_schema.json`.
- `input_schema.json` keys are the body `crates/api/src/cloud.rs` (`trigger_now`) posts to `POST /v2/acts/{actor}/runs`, and what `../main.js` reads with `Actor.getInput()`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `actor.json` | Actor manifest | spec v1, name `jobboard-agent`, `dockerfile: ../Dockerfile`, `input: ./input_schema.json`, `NODE_ENV=production` | |
| `input_schema.json` | Run input schema | required `portalUrl`, `userKey`, `agentToken`, `extensionToken`; also `profileKey`, `storeName`, `windowMinutes`, `accounts`, `drafts`, `headless` | Token and key fields are `isSecret: true`; `headless` defaults to true |

## Subfolders
none

## Rules & gotchas
- Keep `input_schema.json` in step with `crates/api/src/cloud.rs` payload keys and `../main.js`; a renamed key silently reaches the run as missing.
- Secret inputs must stay `isSecret: true` so Apify stores them encrypted and hides them in the console.

## Change safely
- `node --test test/agent-apify.test.mjs` (config builder), then `node agent/apify/deploy.mjs` only when the owner wants a real deploy.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change.
