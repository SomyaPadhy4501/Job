# context.md — web/src/pages/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
One React component per route of the app. `App.jsx` maps path -> page; every page except Privacy and AlexaAuthorize sits behind the sign-in wall (`RequireAuth` / `Landing`). Pages hold layout and data wiring; shared UI is in `../components/`, data hooks in `../hooks/`.

## How it fits
- Routing: `../App.jsx` `PAGES` table (`/resumes`, `/resumes/latex` lazy, `/profile`, `/settings`, `/autofill`, `/welcome`, `/alerts`, `/queue`, `/insights`, `/auto-apply`, `/siri`, `/alexa`, `/settings/errors`); `/` = Board in a flush Shell; `/privacy` public; `/alexa/authorize` solo page; signed out = Landing. Nav labels live in `../components/Shell.jsx`.
- Private data: `usePrivateQuery` / `api()` from `../account.js` -> Rust `/api/me/*` (CSRF header on writes). Board reads public `/jobs`, `/companies`, `/stats` via `../hooks/useJobs.js`.
- Extension bridge: pages read `<html data-job-board-extension>` (`../extension.js`).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `Board.jsx` | Job board: URL filters, profile `board` defaults, grouped/flat list, pager, detail pane, status (saved/applied/skipped) | default `Board`; uses `/api/me/profile`, `/api/me/jobs/fit?ids=`; prefetches AI reviews ahead (`hooks/useMatchReview.js`) | Selection/status/view kept out of the query cache key. US vs Germany (`country=DE`) use different visa filters. |
| `Queue.jsx` | Apply queue: add a job by its link with a resume and tailoring (`../components/AddJob.jsx`), per-item status, review summary and Approve, NeedsForm for "needs you", apply-agent labels (`fillingBy` `pc`); the resume picked on the board's Auto-apply step on every job that has one (changeable on auto-apply's); the apply agent card says whether the agent is on, when it last checked and checks next, or since when it's not seen (`../agent-status.js` over the queue read's `agent`) | default `Queue`; `/api/me/queue`, `/api/me/queue/{id}` (+approve/events) | R-A1/R-A5: only the user's click approves; Submit sends exactly what was read. Auto-apply readiness uses `components/AutoApply.jsx`. |
| `Resumes.jsx` | Resume upload/list/preview (`components/ResumePreview.jsx`)/reparse/replace, profile import, "Jobs that fit", a Tailored resumes section (preview, download, delete; stored on the server) | default `Resumes`, `ResumesBody` (also embedded by Welcome) | R-J6: tailored resumes are server copies listed by `GET /api/me/tailored`; the plain resume list leaves them out. |
| `LatexEditor.jsx` | `/resumes/latex[?id=]`: CodeMirror LaTeX editor, in-browser compile, PDF preview, save as resume; "Start from" a resume uploaded as PDF (read into LaTeX here, `../resume-latex.js`), the profile, a blank template or pasted LaTeX; hosts TailorPanel, whose changes land in the editor live (`onLive`): read-only meanwhile, changed lines/words marked (a CodeMirror field over `latex/diff.js` `changedSpans`), the newest flashed and scrolled to; while they land the preview compiles each with the changes in green (`highlightChanges`, phase `live`), then the fit's compiles (phase `fitting`) feed it | default (lazy-loaded); query `?tailor=<job>&from&mode&go&auto&template=<format>\|own&fit&apply` (`apply=1`: the board's Auto-apply step; once tailored the preview shows the changes in green, a compile of its own, or **As it will be sent**) | Full-page-load only (own CSP). Drafts in `localStorage` `latex-draft:*` (cleared on sign-out). `?auto=` is the apply agent: reports on `<html data-tailor-state>`, result on `window.__jobTailored`. Its own compile waits while tailoring's changes land. Text/marks sent before CodeMirror exists are kept in `early` and applied when it's made. |
| `Profile.jsx` | Autofill profile editor (contact, work auth, EEO, languages, certs, address search, board defaults, StoryEditor) | default `Profile`; exports `BOARD_EMPTY`, `BOARD_OPTIONS`, `BOARD_LABELS` | Saves send the version they started from; 409 on conflict. Unset yes/no stays unfilled (R-A2). |
| `Welcome.jsx` | First-run wizard after first sign-in (resume, about you, board prefs, story, extension) | default `Welcome` | Imports `ResumesBody`, board option consts from Profile. Every step skippable. |
| `Settings.jsx` | Connected apps (every key by app: Extension/Apply agent/Siri/Alexa, plus any old "Muse (retired)" key with no setup link, Disconnect), saved answers bank, account actions (export/delete/sign-out all), admin usage (+ link to Errors) | default `Settings` | No key is made here: each app connects from its own page. Sensitive actions may answer `reauth` -> `ReauthNotice`. |
| `Autofill.jsx` | Get/update the extension, kept minimal: missing resume/profile line only when missing, update notice only when outdated (`#updating`), one Install card: this OS's command (`installCommand`, zip as fallback) with the three load clicks under it; once installed in this browser only a status line (`components/ConnectExtension.jsx`, connects with no click); folded How to use it, version status, Workday login | default `Autofill` | `?connect=1` (opened by the extension on install) is dropped from the URL; connecting happens on any visit. Zip/`extension.json` come from `scripts/pack-extension.mjs`. |
| `AutoApply.jsx` | Auto-apply, kept as short as Autofill: missing resume/profile line only when missing; Greenhouse-type jobs = the extension in this browser (status only); the apply agent's status line (`../agent-status.js`, from `/api/me/queue`); one install command with no keys (`agentInstallCommand`, `public/install-agent.*`) and folded Options (sign-ins, no window, tailoring); `?pair=<code>` (opened by the installer) shows Connect this computer (`POST /api/me/agent-pair`), after which the installer collects the keys itself; How it works folded (Muse and the Claude Code command were removed 2026-12-20) | default `AutoApply` | Route `/api/me/agent-pair`. The server turns the agent's older keys off on pairing; Connect needs a recent sign-in (`ReauthNotice`). |
| `Alerts.jsx` | Alerts & Connectors: saved-search alerts to Telegram, Telegram link, Gmail connector | default `Alerts`; `/api/me/alerts`, `/api/me/chat(/telegram)` | Server refuses a new alert until Telegram is linked. |
| `Siri.jsx` | Voice: try-it box, voice key (a new one turns older ones off), Siri Shortcut setup and AI prompts | default `Siri`; exports `Copy`, `Field` (reused by Alexa) | Uses `/api/me/voice`, `/api/me/voice-tokens`; Siri itself uses `/api/voice`. |
| `Alexa.jsx` | User-only Alexa setup: link steps, link code, linked list | default `Alexa`; `/api/me/alexa(/link-code,/links/..)` | Skill creation is the owner's (docs/alexa.md), not shown. |
| `AlexaAuthorize.jsx` | OAuth authorize page for Alexa Link Account (`/alexa/authorize?client_id&redirect_uri&state`), Allow/Cancel or code entry | default `AlexaAuthorize`; `/api/alexa/authorize`, `/api/me/alexa/authorize` | Solo page; Cancel only builds Alexa's own redirects. |
| `Errors.jsx` | Owner's error page at `/settings/errors` (linked from Settings' owner Usage card): grouped errors (last seen, count, source·kind, method+route+status+code, file:line or page, message), occurrences of a group, everything with one trace id | default `Errors`; `GET /api/admin/errors?days&group&trace` | Server enforces owner (404 to others); the page also shows not-found to non-owners. Not under `/admin/*`: Vercel/Vite send that to the Node API |
| `Insights.jsx` | Stats page: board numbers (`/stats`) and the user's own pipeline from the queue | default `Insights` | Uses `useStats` from Shell, `useTracking`. |
| `Landing.jsx` | Signed-out landing with SignIn | default `Landing` | |
| `Privacy.jsx` | Static privacy policy (public route) | default `Privacy` | Must disclose data sent to AI providers (R-J4, CODEX); update when data flows change. |

## Subfolders
none (siblings: `../components/context.md`, `../hooks/context.md`, `../latex/context.md`)

## Rules & gotchas
- R-K4: function components, TanStack Query through `account.js`, CSS tokens (`var(--accent)`), `card` + `section-head` pattern; no new hex colours.
- R-K1: user-facing text short, plain, curly apostrophes.
- R-A1/R-A5/R-A9: approval UI must stay the user's click; never add a path that approves or marks submitted on the user's behalf.
- R-E7: no inline scripts; LaTeX editor is the only page with a relaxed CSP and must be reached by a full page load (`<a href>`, not `Link`).
- R-J6: tailored resumes are stored on the server, one per company; the device keeps no copy.
- Hardcoded constant `AUTO_APPLY_VERSION` ('1.27.28') in `../components/AutoApply.jsx` is the minimum extension version Queue demands; it is not the current extension version (1.31.8).

## Change safely
- Run `cd web && npm run dev` (Rust API on :4100) and click through the page; `npm run build` must pass (catches import errors). No component tests exist; logic helpers are tested via `test/web-*.test.*` and `test/tailor*.test.mjs`.
- New page: add to `App.jsx` `PAGES`, a nav entry in `components/Shell.jsx`, wrap in `RequireAuth`, add a row here. New route use: check the Rust route exists in `crates/api/src/lib.rs`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
