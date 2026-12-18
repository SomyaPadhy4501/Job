# context.md — web/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The browser app for the job board: a React 18 + Vite 5 single-page app (hand-rolled router, TanStack Query, CodeMirror, pdf.js, in-browser LaTeX via Siglum). `vite build` writes static files to `web/dist`, which Vercel serves (`vercel.json` `outputDirectory: web/dist`). This folder root holds only build config, the HTML entry and the dependency manifest; all app code is in `src/`.

## How it fits
- Talks to the Rust API through same-origin `/api/*` (cookie session + `X-Requested-With: fetch`, see `src/account.js`) and to the public read routes `/jobs`, `/companies`, `/stats` (see `src/api.js`).
- Dev: `vite` on :5173 proxies `/api` to `API_TARGET` (default `http://localhost:4100`, the Rust dev server, `changeOrigin:false` because the server checks Origin vs Host) and `/jobs /stats /companies /health` to `BOARD_API` (default `http://localhost:4000`; can point at the live site); `/admin` always goes to :4000. `vite preview` (:4173) proxies `/api` the same way.
- `vite preview` also replays the headers from `../vercel.json` (plugin `vercelHeaders`) so CSP problems show locally.
- Build packs other top-level folders into downloads: `scripts/pack-extension.mjs` zips `../extension` and `../agent` into `public/downloads/` (git-ignored), and first imports `../../scripts/sync-blocked-sites.mjs`.
- Sibling consumers: `../extension/board-version.js` writes `data-job-board-extension` on `<html>` and bridges tailored-resume messages from this app; `../agent` drives `/resumes/latex?tailor=…&auto=…`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `package.json` | npm manifest, `type: module`, deps pinned (`@siglum/engine 0.2.2`, `pdfjs-dist 4.10.38`, `docx-preview`, `codemirror 6.0.1`, `react ^18.3`, `@tanstack/react-query ^5`) | scripts `dev`, `build`, `preview`, `pack-extension` | `dev` and `build` run `node scripts/pack-extension.mjs` first. Siglum version must equal `ENGINE_VERSION` in `src/latex/engine.js`. |
| `package-lock.json` | npm lockfile | n/a | Generated; do not hand-edit. |
| `vite.config.js` | Vite config: plugins `react`, `pdfjsAssets` (copies pdf.js `cmaps`+`standard_fonts` into `public/pdfjs/`), `siglumWorker` (copies Siglum `worker.js` to `public/siglum/worker-<version>.js`), `vercelHeaders`, `dropFolderNotes` (removes `public/context.md` from `dist/` so the notes aren't deployed) | dev server :5173 + proxies; `define __VERCEL_ENV__`; alias `blake3-wasm/browser.js` -> `src/latex/blake3-disabled.js`; `build.target esnext` | `esnext` needed for pdf.js top-level await. Env: `BOARD_API`, `API_TARGET`, `VERCEL_ENV`. |
| `index.html` | SPA entry: loads `/theme-boot.js` (external, no inline scripts), manifest, apple-touch icons, Google Fonts (Newsreader, Public Sans, JetBrains Mono), mounts `/src/main.jsx` into `#root` | n/a | Title "US SWE Jobs". Any new script must be a file (R-E7). |

## Subfolders
- `src/` — all app code: `src/context.md` (children: `src/pages/`, `src/components/`, `src/hooks/`, `src/latex/`)
- `scripts/` — `scripts/context.md` (extension/agent zip packer)
- `public/` — `public/context.md` (static assets copied verbatim into the build)

## Rules & gotchas
- R-E7: CSP lives in `../vercel.json`; only `/resumes/latex` and `/siglum/*` are relaxed (the compiler runs the hash-checked engine from a blob: URL). No inline scripts anywhere; fix code, don't loosen CSP. `test/web-headers.test.js` guards the headers.
- R-K4: function components + hooks, TanStack Query via `src/account.js`, CSS tokens only.
- Generated and git-ignored, never hand-edit or commit: `public/downloads/`, `public/pdfjs/`, `public/siglum/`, `dist/`.
- R-G3: `pack-extension.mjs` embeds the extension and agent versions in `extension.json` / `agent.json`; bump `extension/manifest.json` and `agent/package.json` when you change them, or the update banner will not fire.
- The LaTeX editor page needs a full page load (not client-side navigation) so it gets its own CSP.
- `vite build` fails if `../extension/manifest.json` or `../agent/package.json` is missing.

## Change safely
- Run: `cd web && npm install && npm run dev` (needs the Rust API on :4100 for account pages; `BOARD_API=https://job-two-xi.vercel.app npm run dev` for jobs without a local DB). Production check: `npm run build && npm run preview`.
- Tests are plain node tests from the repo root (`npm test` = `node --test`): `test/web-headers.test.js`, `test/web-safe-url.test.mjs`, `test/web-story.test.mjs`, `test/tailored-local.test.mjs`, `test/tailor-engine.test.mjs`, `test/resume-tailor.test.mjs`, `test/latex-from-profile.test.mjs`. There are no React component tests; verify UI in the browser.
- Changing a dependency version: update `package.json` + lockfile; for Siglum also `src/latex/engine.js` (`RELEASE`, hashes, `ENGINE_VERSION`) and `vercel.json` worker path.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
