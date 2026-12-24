# context.md — web/src/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Source of the React 18 SPA: entry point, app shell/routing, the two API clients, session/account helpers, the extension bridge, the tailored-resume helpers, theme, and the two global stylesheets. Feature code is split into `pages/` (routes), `components/` (UI), `hooks/` (data/filters) and `latex/` (resume tailoring/compiling).

## How it fits
- `index.html` -> `main.jsx` (QueryClientProvider, `App`, `InstallHint`, `Toasts`, registers `/sw.js` in production). A 401 from any private call clears private caches and shows the sign-in card.
- Errors: `main.jsx` calls `startErrorReporting()`; `api.js` and `account.js` fetch through `telemetry.js` `tracedFetch` (reports failed calls with the server's `x-trace-id`).
- Public job data: `api.js` -> `/jobs`, `/companies`, `/jobs/:id`, `/stats`. Private data: `account.js` `api()` -> Rust `/api/*` (same-origin cookie, `X-Requested-With: fetch` on writes). Session hint cookie `jb_li=1` avoids calling `/api/auth/me` for anonymous visitors.
- Connections: `connections.js` (one-click extension connect via `job-board:connect`, needs extension >= 1.32.0; making a new key for an app retires its old ones).
- Extension: `extension.js` reads `<html data-job-board-extension>` (set by `extension/board-version.js`) and `/downloads/extension.json`.
- Vite proxies `/api` -> :4100 and public routes -> :4000 in dev (`../vite.config.js`).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `main.jsx` | Mounts the app; shared `QueryClient` (staleTime 15 s, no retry on 4xx, refetchOnWindowFocus); resume/profile writes refresh match scores (`onApiWrite` -> `hooks/useMatchReview.js` `matchInputsChanged`); `watchResumesForExtension` keeps the extension and other tabs' resume lists current; redirects `*.vercel.app` previews to `SITE_HOST` in production; registers service worker | none (side effects) | Imports `styles.css` then `account.css`. `onError` handles 401 sign-out. |
| `App.jsx` | Route table and auth wall: `/privacy` public, `/alexa/authorize` solo, signed-out -> `Landing`, `/` -> Board, others via `PAGES` (LatexEditor lazy) | default `App` | Not-found card for unknown paths. |
| `router.jsx` | Tiny History-API router | `navigate(to)`, `usePath()`, `Link` | Board filters use `replaceState` on the query string, independent of path. Modified-click and non-left-click pass through. |
| `api.js` | Client for public board routes | `fetchJobs`, `fetchCompanies`, `fetchJob`, `fetchStats`, `fetchJobCount` | `filterParams` builds the query (`country=DE` only when Germany; `ANY` sponsorship omitted). Validates payload shape. |
| `account.js` | Client for `/api/*` private routes and session hooks | `ApiError`, `api()`, `apiBlob()`, `onApiWrite(fn)` (told after each successful write), `hasSessionHint`, `ME`, `useAccount`, `usePrivateQuery`, `useSignedIn`, `useSignOut`, `formatBytes`, `formatDate` | Sign-out removes `latex-draft:*` localStorage. New accounts go to `/welcome`. 413 message says 4 MB cap. |
| `extension.js` | Installed vs shipped extension version helpers; resume-change nudge to the extension (`job-board:resumes` after any `/api/me/resumes*` or `/api/me/tailored` write or when the `['resumes']` list comes back different) and to other board tabs (`BroadcastChannel('job-board:resumes')` invalidates `['resumes']`) | `useLatestExtension`, `useInstalledExtension`, `newerVersion`, `osName` (mac/windows/linux), `isMac`, `pasteInto`, `updateCommand`, `installCommand(browser)`, `agentInstallCommand({accounts, tailor, headless})` (no keys: the installer pairs), `tellExtensionResumes`, `watchResumesForExtension` | Needs extension >= 1.24.1 for the `<html>` attribute. |
| `connections.js` | Everything connected to the account (extension per browser, apply agent, Siri, Alexa; old Muse keys labelled "Muse (retired)"): kind names, retiring an app's older keys, one-click extension connect over `postMessage` | `KIND_LABEL`, `kindOf`, `AGENT_BROWSER`, `retireKeys`, `browserLabel`, `CONNECT_VERSION` ('1.32.0'), `askExtension(token?)` | Protocol `job-board:connect` -> `job-board:connect-reply` (relayed by `extension/board-version.js`); the reply never carries a key. Keys stay scoped per app (R-E5). |
| `agent-status.js` | The apply agent's status line from the queue read's `agent: {seenAt, nextPollAt, slotMinutes}`: never connected (nothing said), checked a moment ago, on with last and next check, not seen since (a slot and 10 minutes without it) | `agentStatus(agent, now)`, `agentLine(status, {now, clock, day, sameDay})` | Pure; used by `pages/Queue.jsx` and `pages/AutoApply.jsx`; tested by `test/web-agent-status.test.mjs` |
| `apply-choice.js` | The board's Auto-apply step, pure: which resume an application attaches (picked before anything is filled), what kind each resume is, whether the job's item can still take one, the queue requests that carry the pick (`resumeId`, `resumeTailored`), the tailor link (`/resumes/latex?…&apply=1`), change requests | `resumeKind`, `choosable(item, auto)`, `queueRequests`, `tailorHref`, `addRequest`, `MAX_REQUESTS` (5), `MAX_REQUEST_CHARS` (500), `resumeLabel`, `resumeOptions`, `tailorBlocked`, `tailorRef` (a board job or a pasted link's queue item), `lookable`, `addLinkBody` | Used by `components/ApplyFlow.jsx`, `TailorPanel.jsx`, `AutoApply.jsx`; `resume-latex.js` re-exports `resumeKind`. Request limits equal `crates/api/src/tailor.rs` `MAX_FEEDBACK*`. Tested by `test/web-apply-choice.test.mjs` |
| `cover-letter.js` | The cover letter question on the Queue page: which label asks for it, and whether a text is a letter or only "yes" | `isCoverLetter(label)`, `readsAsLetter(text)` | Same rules as `extension/autofill-fields.js`; used by `components/NeedsForm.jsx` and `AutoApply.jsx`; tested by `test/web-cover-letter.test.mjs` |
| `telemetry.js` | Browser error reporting: uncaught errors, unhandled rejections and failed calls to our server (5xx/network, with the server's `x-trace-id`) go to `POST /api/telemetry/browser` | `tracedFetch`, `report`, `startErrorReporting` | Reports also land on the owner's error page (`pages/Errors.jsx`). Page path only (no query/fragment), never bodies or typed values; 20 reports per page load, batched; no OTel SDK or ingest key in the page |
| `safe-url.js` | Validates outside values before use as links or API path parts | `webHref(raw)` (http/https only), `resumeId(raw)` (UUID or '') | Tested by `test/web-safe-url.test.mjs`. React 18 renders `javascript:` hrefs, so always wrap job links. |
| `site.js` | Canonical host (`job-two-xi.vercel.app`) registered with Google sign-in | `SITE_HOST`, `signInWorksHere()` | Changing the host means re-registering the Google client. |
| `theme.js` | Light/dark/system appearance store (`localStorage` `jb-appearance`), sets `data-appearance` | `MODE_LABEL`, `MODE_ICON`, `useAppearance` | Keep in step with `public/theme-boot.js`. Per browser, never the account. |
| `version.js` | Detects a new Vercel deploy in already-open tabs by comparing the running `/assets/index-*.js` entry script against live `index.html` (no `/api/*` calls; 5-min interval, 2-min focus throttle): reloads automatically, or shows a Reload toast while typing, in LaTeX editor, or during background tailoring | `watchForDeploy` | Production only (`import.meta.env.PROD`); called from `main.jsx` |
| `story.js` | "Your story" prompt text and splitter of an assistant's reply into USER/SOUL/STORIES/NOTES | `STORY_PARTS`, `MAX_DOC` (12000), `MAX_TOTAL` (30000), `STORY_PROMPT`, `splitStory`, `length` | Limits mirror `crates/api/src/story.rs`. Tested by `test/web-story.test.mjs`. |
| `resume-latex.js` | Any of the user's resumes as LaTeX, in the browser: its own source when made in the LaTeX editor, else its PDF read here (pdf.js via `components/PdfViewer.jsx` `openPdf`, `latex/fromPdf.js`) into Jake's Resume | `resumeKind(resume)` ('latex'/'pdf'/'other', kept in `apply-choice.js`), `resumeLatex(resume)` -> `{source, from, missing, lines}` | Used by `components/TailorPanel.jsx` and `pages/LatexEditor.jsx` ("A resume I uploaded"). Word files aren't read (save as PDF). Nothing is sent anywhere. |
| `tailored.js` | Pure helpers for tailored resumes, stored on the server (R-J6): the PDF check (magic bytes, max 5 MB), the save's `meta` JSON (with `replaces`, the reviewed draft's resume id, which the server deletes only once the new one is stored) and multipart form, company match, and the resume-route paths for file, source and delete | `checkPdf`, `tailoredMeta`, `tailoredForm`, `findTailored`, `tailoredIds`, `tailoredFilePath`, `tailoredSourcePath`, `tailoredDeletePath` | No network here: callers use `api()`/`apiBlob()` (`account.js`). Routes: `/api/me/tailored` (list, save), `/api/autofill/tailored` and `/api/agent/tailored` (the extension's and the agent's). Tests: `test/web-tailored.test.mjs`. |
| `styles.css` | Design tokens ("Paper" theme, `[data-appearance="dark"]` overrides) and board/base styles | CSS variables `--accent`, `--bg`, `--panel`, `--border`, `--text*`, ... | Every colour is defined here; components use tokens only (R-K4). |
| `account.css` | Styles for account pages, menus, cards, forms, resumes, profile, settings | classes `.menu`, `.card`, ... | Reads tokens from `styles.css`. |

## Subfolders
- `pages/` — route components: `pages/context.md`
- `components/` — shared UI: `components/context.md`
- `hooks/` — jobs, filters, tracking: `hooks/context.md`
- `latex/` — compiler + tailoring logic: `latex/context.md`

## Rules & gotchas
- R-K4: function components/hooks, TanStack Query via `account.js`, CSS tokens, no new hex in components, no Tailwind, no router library.
- R-E7: no inline scripts/eval; external script only; CSP in `vercel.json`.
- R-J6: tailored resumes are stored on the server, one per company (`/api/me/tailored`); the device keeps no copy.
- R-K2 (for extension-facing code): personal data never to `.sync`; the `postMessage` bridge checks `e.source === window` and same origin.
- `__VERCEL_ENV__` is a Vite `define`, only valid in built/dev code via `vite.config.js`.
- Do not call `/api/auth/me` when `jb_li` is absent: anonymous visits must not wake the database.

## Change safely
- Dev: `cd web && npm run dev`; build: `npm run build`. Node tests importing this folder: `test/web-safe-url.test.mjs`, `test/web-story.test.mjs`, `test/web-agent-status.test.mjs`, `test/web-apply-choice.test.mjs`, `test/web-tailored.test.mjs`, `test/tailor-engine.test.mjs`, `test/tailor-live.test.mjs`, `test/tailor-formats.test.mjs`, `test/latex-from-pdf.test.mjs`, `test/resume-tailor.test.mjs`, `test/latex-from-profile.test.mjs`.
- Changing the tailored routes: `crates/api/src/tailor.rs`, `web/src/tailored.js`, and the extension and agent that fetch the same routes.
- Changing story limits: also `crates/api/src/story.rs`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
