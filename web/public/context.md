# context.md — web/public/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Static files Vite copies verbatim to the site root: PWA assets (manifest, service worker, icons), the theme bootstrap script, and the one-line extension updater scripts. Several subfolders also appear here at build time but are generated and not tracked.

## How it fits
- `index.html` loads `/theme-boot.js` and `/manifest.webmanifest`; `src/main.jsx` registers `/sw.js` (production only).
- `src/extension.js` `updateCommand()` hands users `curl -fsSL <origin>/update-extension.sh | bash` (macOS) or `irm <origin>/update-extension.ps1 | iex` (Windows); those scripts download `/downloads/job-board-extension.zip`.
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
| `update-extension.sh` | macOS updater: finds the browser profile's "Load unpacked" folder (Chrome/Edge/Brave), downloads the latest zip and copies over it; offers a browser restart for extension < 1.16 (`JOB_BOARD_RESTART=1/0`) | bash, `set -euo pipefail` | Site URL via `$SITE`. Must stay in step with the `.ps1`. |
| `update-extension.ps1` | Windows PowerShell equivalent | script | Keep behaviour identical to `.sh`. |

## Subfolders
none tracked (generated `downloads/`, `pdfjs/`, `siglum/` exist locally only; see above)

## Rules & gotchas
- R-E7: no inline scripts; CSP is in `../../vercel.json`. `/siglum/*` has its own relaxed CSP there, so the worker path `siglum/worker-<ver>.js` is fixed and versioned.
- Do not commit generated folders (see root `.gitignore`: `/web/public/downloads/`, `/web/public/pdfjs/`, `/web/public/siglum/`).
- Changing `sw.js` behaviour can leave users on stale shells: keep HTML navigations network-first.
- Updater scripts execute on users' machines via curl-pipe: keep them auditable, no new network hosts besides the site.

## Change safely
- Run `npm run build && npm run preview` in `web/` and check the Application tab (manifest, service worker). `test/web-headers.test.js` covers the headers, not these files.
- If you change `update-extension.*`, also check `src/extension.js` `updateCommand` and the Autofill page copy (`src/pages/Autofill.jsx`).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
