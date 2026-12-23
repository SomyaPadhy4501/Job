# context.md — web/public/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Static files Vite copies verbatim to the site root: PWA assets (manifest, service worker, icons), the theme bootstrap script, and the one-line extension install and update scripts. Several subfolders also appear here at build time but are generated and not tracked.

## How it fits
- `index.html` loads `/theme-boot.js` and `/manifest.webmanifest`; `src/main.jsx` registers `/sw.js` (production only).
- Every extension install/update script ends by running `update-agent.*`, so the same terminal command also updates the apply agent when the board has a newer one (it's silent on computers without the agent).
- `src/extension.js` `updateCommand()` hands users `curl -fsSL <origin>/update-extension.sh | bash` (macOS) or `irm <origin>/update-extension.ps1 | iex` (Windows); those scripts download `/downloads/job-board-extension.zip`. `installCommand()` hands out `install-extension.sh`/`.ps1` the same way (adds `JOB_BOARD_SITE=<origin>` on a localhost dev server, `JOB_BOARD_BROWSER` when not Chrome).
- Generated here and NOT tracked (git-ignored; never hand-edit, they are rebuilt by `npm run dev`/`build`): `downloads/` (extension and agent zips + `extension.json`/`agent.json`, from `scripts/pack-extension.mjs`), `pdfjs/` (pdf.js `cmaps` and `standard_fonts` vendored from `node_modules`, by `vite.config.js`), `siglum/` (`worker-<version>.js` copied from `@siglum/engine`). No cMaps are tracked by git.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `apple-touch-icon.png` | iPhone Home Screen icon | referenced by `index.html`, `sw.js` shell | binary |
| `icon-192.png` | PWA icon 192px | `manifest.webmanifest`, `sw.js` shell | binary |
| `icon-512.png` | PWA icon 512px | `manifest.webmanifest` | binary |
| `icon-maskable-512.png` | PWA maskable icon | `manifest.webmanifest` | binary |
| `logo.svg` | Site logo / favicon | `index.html` icon link, `sw.js` shell | |
| `manifest.webmanifest` | Installable-app manifest: name "US SWE Jobs", short "SWE Jobs", `display: standalone`, scope `/` | n/a | Keep `theme-color` in `index.html` consistent with the Paper theme. |
| `sw.js` | Service worker, cache `shell-v1`: precaches `/`, manifest, logo, icons; navigations network-first with cached `/` offline fallback; `/assets/*` cache-first (hashed names) | install/activate/fetch handlers | Never caches `/api`, `/admin`, `/jobs`, `/companies`, `/stats`, `/downloads` (privacy: nothing account-related is stored). Bump `CACHE` if the shell list changes shape. |
| `theme-boot.js` | Sets `<html data-appearance>` from `localStorage['jb-appearance']` or system preference before paint | IIFE | A file, not inline, because the CSP forbids inline scripts (R-E7). Keep in step with `src/theme.js`. |
| `update-extension.sh` | macOS updater (`JOB_BOARD_SITE` for a local board; Linux uses the installer to update): finds the browser profile's "Load unpacked" folder (Chrome/Edge/Brave), downloads the latest zip and copies over it; offers a browser restart for extension < 1.16 (`JOB_BOARD_RESTART=1/0`) | bash, `set -euo pipefail` | Site URL via `$SITE`. Must stay in step with the `.ps1`. |
| `update-extension.ps1` | Windows PowerShell equivalent | script | Keep behaviour identical to `.sh`. |
| `update-agent.sh` | macOS/Linux: updates the apply agent when this computer has one and the board has a newer version: finds it (the running runner's folder from `runner.lock` + `ps`, else `~/Downloads/job-board-agent`), compares `package.json` with `/downloads/agent.json` (with `node`), then pipes the agent's own board's `install-agent.sh` with the keys and `accounts` from `~/.jobboard-agent/config.json` (`JOB_BOARD_AGENT_KEY`/`EXTENSION_KEY`/`DIR`/`SITE`/`ACCOUNTS`, as `agent/lib/updates.js` `installerCommand`). Silent without an agent; says so without keys, for a git checkout, or when up to date | bash, `set -euo pipefail`, ASCII (bash 3.2) | Run at the end of `update-extension.sh` and `install-extension.sh` (`update_agent`), so one update command updates both. Keys are never printed. `JOBBOARD_AGENT_HOME` for tests. Must stay in step with the `.ps1` |
| `update-agent.ps1` | Windows equivalent (runner folder from the `runner.lock` pid's command line), wrapped in `& { }`; sets the installer's environment and puts it back afterwards | script | Run at the end of `update-extension.ps1` and `install-extension.ps1` (`Update-JobBoardAgent`). Tested against a fake board (newer, same version, no keys, no agent) |
| `install-extension.sh` | macOS and Linux install (Linux: `~/.config` profiles, `xdg`-free browser launch, wl-copy/xclip/xsel, python3 unzip and cp fallbacks; no `find`): downloads the zip to a temp folder (always removed), unzips into `~/Downloads/job-board-extension` (`JOB_BOARD_DIR`), writes `board.json` (`{portal: JOB_BOARD_SITE}`; the extension adopts it on first install, 1.32.1+), copies the path to the clipboard, opens `chrome://extensions` (or `JOB_BOARD_BROWSER` brave/edge/arc). If a browser profile already loads that folder it's an update and stops there | bash, `set -euo pipefail` | Refuses a folder holding anything but the extension, or a git checkout. `JOB_BOARD_SITE` only https or localhost. Must stay in step with the `.ps1`. Browsers can't be scripted to load it: Developer mode + Load unpacked stay the user's clicks, listed on the Autofill page (the script only prints `Done: <folder>`). |
| `install-extension.ps1` | Windows PowerShell equivalent (Downloads\job-board-extension, `Set-Clipboard`, `Start-Process`) | script | Keep behaviour identical to `.sh`. Untested here (no pwsh on the Mac). |
| `install-agent.sh` | macOS and Linux apply-agent install, handed out by the Auto-apply page with no keys: needs Node 20+; pairs first (`POST /api/agent/pair`, opens `/auto-apply?pair=<code>` with `open`/`xdg-open`), installs meanwhile, then polls `/api/agent/pair/claim` every 3 s until the user presses Connect (15 min; `JOB_BOARD_AGENT_KEY` + `JOB_BOARD_EXTENSION_KEY` skip pairing); unzips the agent into `~/Downloads/job-board-agent` (keeps `node_modules`) and the extension beside it (+ `board.json`), runs `npm install` and `npm run setup` (npm and Playwright's browser download, as the manual steps), merges `~/.jobboard-agent/config.json` (keys, `extensionDir`, `JOB_BOARD_ACCOUNTS`, `JOB_BOARD_TAILOR`, `JOB_BOARD_HEADLESS`; other settings kept), stops a running runner (`runner.lock`), then `startup.js on` and starts `run.js` in the background (on Linux, when `startup.js` made it a running systemd service, the service runs it instead). Each zip is checked against the `sha256` in `agent.json`/`extension.json` before unpacking (`sha256sum` or `shasum`; skipped for a board that publishes none). With no browser on the machine (no `open`, or `xdg-open` without a display) it says to open the Connect address on a phone. Linux: when `ldd` finds the Chromium's libraries missing, it runs Playwright's `install-deps` as root, or prints the one `sudo` command and stops | bash, `set -euo pipefail` | Same refusals as the extension installer. `JOBBOARD_AGENT_HOME` and `JOB_BOARD_NO_START=1` for tests. Must stay in step with the `.ps1`. Tested under Git Bash, not on macOS. The agent's `autoUpdate: "install"` reruns it with both keys set (`agent/lib/updates.js`). |
| `install-agent.ps1` | Windows PowerShell equivalent (Downloads\job-board-agent, starts `run.js` minimized, same sha256 check with `Get-FileHash`), wrapped in `& { }` so `irm \| iex` leaves no variables or error preference in the user's session | script | Keep behaviour identical to `.sh`. Tested end to end on Windows PowerShell 5.1. |

## Subfolders
none tracked (generated `downloads/`, `pdfjs/`, `siglum/` exist locally only; see above)

## Rules & gotchas
- R-E7: no inline scripts; CSP is in `../../vercel.json`. `/siglum/*` has its own relaxed CSP there, so the worker path `siglum/worker-<ver>.js` is fixed and versioned.
- `context.md` here is not deployed: `vite.config.js` `dropFolderNotes` deletes it from `dist/` (Vite copies `public/` verbatim).
- Do not commit generated folders (see root `.gitignore`: `/web/public/downloads/`, `/web/public/pdfjs/`, `/web/public/siglum/`).
- Changing `sw.js` behaviour can leave users on stale shells: keep HTML navigations network-first.
- Updater scripts execute on users' machines via curl-pipe: keep them auditable, no new network hosts besides the site.
- The `.sh` scripts run under macOS's bash 3.2: ASCII only, and `${VAR}` before any other character (a UTF-8 `…` after `$SITE` made it an unbound variable).

## Change safely
- Run `npm run build && npm run preview` in `web/` and check the Application tab (manifest, service worker). `test/web-headers.test.js` covers the headers, not these files.
- If you change `update-extension.*` or `install-extension.*`, also check `src/extension.js` `updateCommand`/`installCommand` and the Autofill page copy (`src/pages/Autofill.jsx`); for `install-agent.*`, `agentInstallCommand` and `src/pages/AutoApply.jsx`.
- Test the agent installer without touching your agent: set `JOB_BOARD_SITE=http://localhost:5173`, `JOB_BOARD_DIR` and `JOBBOARD_AGENT_HOME` to a scratch folder and `JOB_BOARD_NO_START=1`; press Connect on the page it opens (local sign-in), or pass two keys to skip pairing.
- Test the installer without touching Downloads: `curl -fsSL http://localhost:5173/install-extension.sh | JOB_BOARD_SITE=http://localhost:5173 JOB_BOARD_DIR=/tmp/x/job-board-extension bash` (opens the extensions page and overwrites the clipboard).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
