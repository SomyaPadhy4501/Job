# context.md — web/scripts/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Build-time helper for the web app: packs the Chrome extension and the apply agent into downloadable zips that the site serves, so the Autofill and Auto-apply pages always offer the exact code of this deploy.

## How it fits
- Runs before every `npm run dev` / `npm run build` (see `../package.json`) and via `npm run pack-extension`.
- Reads `../../extension/` (whole tree; hidden names skipped) and `../../agent/` (skipping `node_modules` and `checks`), plus `manifest.json` / `package.json` for versions.
- First imports `../../scripts/sync-blocked-sites.mjs` (syncs the blocked-sites list before packing).
- Writes into `../public/downloads/` (git-ignored): `job-board-extension.zip`, `extension.json` `{name, version, bytes, files, autofill, folder, sha256}`, `job-board-agent.zip`, `agent.json` `{version, bytes, files, folder, sha256}`. `sha256` is the zip's: the agent installers check it before unpacking, and the agent's daily update check reads `agent.json`'s `version`.
- Consumers: `src/extension.js` (`useLatestExtension` fetches `/downloads/extension.json`), `src/pages/Autofill.jsx`, `src/pages/AutoApply.jsx`, `src/components/ExtensionUpdate.jsx`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `pack-extension.mjs` | Dependency-free ZIP writer over `node:zlib` (deflate level 9, own CRC-32 fallback when `zlib.crc32` is absent, fixed 2026-01-01 timestamp so identical code gives identical zips); builds both archives and their JSON manifests | script only, no exports. Env `EXTENSION_DIR`, `AGENT_DIR` override sources. Zip folder names: `job-board-extension/`, `job-board-agent/` | Agent zip is unpacked next to the extension folder; the agent finds the extension itself (`agent/lib/config.js`). |

## Subfolders
none

## Rules & gotchas
- R-G3: web build packs both zips; version bumps in `extension/manifest.json` and `agent/package.json` flow from here into `extension.json` / `agent.json`.
- R-K2: no new dependencies for extension-related tooling; keep this script dependency-free.
- Output is generated and git-ignored: never commit `public/downloads/`.
- Entries are sorted and the timestamp is fixed on purpose (reproducible zip); do not add `Date.now()`-based content to the zip bytes. `extension.json` has no timestamp for the same reason (despite older comments mentioning `builtAt`, the code does not write it).
- Excluding files from the agent zip is by directory name only (`node_modules`, `checks`) at any depth.

## Change safely
- Test: `cd web && npm run pack-extension`, then inspect `public/downloads/*.json` and `unzip -l public/downloads/*.zip`. `test/agent-tailor.test.mjs` and the extension tests cover the packed code, not the packer itself.
- If you add a new top-level thing to ship (another zip), also update `src/pages/` that offers it, `public/update-extension.sh|ps1` if it affects the updater, and `.gitignore`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
