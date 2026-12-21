# context.md — web/src/components/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Reusable UI pieces for the pages: the app frame, the board's toolbar/list/detail, auto-apply and tailoring panels, viewers for resumes, and small shared widgets (toasts, icons, pager). Components here are presentational or hold feature-local logic; route-level screens are in `../pages/`.

## How it fits
- Imported by `../pages/*` and `../main.jsx` (`InstallHint`, `Toasts`). `Shell` wraps every signed-in page (`../App.jsx`).
- API calls (via `../account.js` `api()`): `/api/me/jobs/{id}/match`, `/match/review`, `/ai-scores`; `/api/me/queue`; `/api/me/tailor`, `/tailor/evidence`, `/tailored`; `/api/me/resumes(/{id}/source)`; `/api/me/answers`; `/api/me/workday-login`; `/api/me/story`; `/api/me/connectors(/gmail/...)`; `/api/auth/config|google|dev-login`.
- Pure logic from `../latex/*` (tailoring) and `../tailored-local.js` (device storage, extension postMessage); filter/label constants from `jobFormat.jsx` are used by hooks and pages.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `Shell.jsx` | App frame: dark left rail grouped Find/Apply/You, collapsible (`jb-rail`), phone drawer, one-day update notice (`NOTICE.id`), user menu | default `Shell({children, flush, wide})`, `useStats()` (`/stats`), `ago(iso)` | Nav list defined at top; change `NOTICE.id` and text when shipping a notice. |
| `BoardToolbar.jsx` | Search (debounced), filter pills/menus, country (US/DE) switch, status tabs | default `BoardToolbar({filters,onChange,onReset,stats,tracking})` | Filters are `useUrlFilters` shape. Visa and the "Include" pill (no-sponsor/citizens-only + outside-US, both hidden by default) are US-only. `Drop` `off` = values that read as nothing chosen. |
| `JobList.jsx` | Left column: job cards or per-company groups, fit pill, empty/error states | `JobCard`, `CompanyGroup`, `ListState` | Shows AI fit (banded) else muted "~" rule estimate. |
| `JobDetail.jsx` | Right pane: full job, user status actions, resume match (rule + embeddings + AI review), AI scores, tailor and auto-apply buttons, company's other roles | default `JobDetail`, `roleWords` | Largest component (~600 lines); match routes under `/api/me/jobs/{id}/`. |
| `AiScores.jsx` | AI 0-100 score of each resume vs a job, with verdict/strengths/gaps; asked once per job | default `AiScores`, `useAiScores`, `scoresById` | Server caps (`AI_SCORES_PER_DAY`). |
| `jobFormat.jsx` | Labels, option lists and formatting for job fields (role, level, country, sponsorship, clearance, abroad, German visa text) | `ROLE_LABEL`, `ROLE_OPTIONS`, `LEVEL_OPTIONS` (Entry & mid / Entry / Mid / Senior / All), `COUNTRY_OPTIONS`, `SPONSORSHIP_OPTIONS/LABEL`, `INCLUDE_OPTIONS` + `includeOf`/`includeFilters` (one US pill over `restriction`+`abroad`), `RESTRICTION_LABEL`, `VISA_*_DE`, `shownTitle`, `restrictionLabel`, ... | Values must match what the server filters on; the server still accepts `level=early` and `restriction/abroad=only`. |
| `Pager.jsx` | Page + page-size controls | default `Pager` | |
| `AutoApply.jsx` | Client side of extension auto-apply: which ATS hosts are supported, waking/reaching the extension, start/open-and-fill, resume picker, status helpers | `AUTO_APPLY_VERSION`, `autoApplySupported(url)`, `wakeExtension`, `useExtensionReachable`, `openAndFill`, `useAutoApplyReady`, `AUTO_ACTIVE`, `isAuto`, `useStartAutoApply`, `useResumes`, `ResumeSelect`, `AutoApplyStart`, `ResumeChoice` | `READY` host list must equal `AUTO_APPLY_READY` in `crates/api/src/queue.rs` (R-J1). Imported by `hooks/useTracking.js` (hook -> component dependency). |
| `NeedsForm.jsx` | Queue "Needs you" form: agent's questions, saved-answer prefill, optional job-site password; sends answers to the answer bank and requeues | default `NeedsForm`, `noteText`, `splitQuestion`, `formFor`, `savedForQuestion`, `currentAnswer` | R-A2: never guesses; answers are the user's own. |
| `TailorPanel.jsx` | LaTeX editor's "tailor for a job" panel: every resume listed (LaTeX, or a PDF read into LaTeX via `../resume-latex.js`; Word files shown, disabled), the best match loaded into the editor, and pressing Tailor (or the board's `&go=1`) asks which one; reuse per company, Mode/Format/Fit choices, AI rewrite, truth check, one-page fit, keyword score, save to device. No window: the run's steps show at the panel's bottom and every change goes to the editor through `onLive({ base, text, note, since })` | default `TailorPanel` | R-J5/R-J6. Agent mode `?auto=` reports via `<html data-tailor-*>` and `window.__jobTailored`. The writer's answer is played into the editor a part at a time (`latex/diff.js` `rewriteStages`), paused only when not `?auto=` and motion isn't reduced. Largest file (~800 lines). |
| `TailorEngine.jsx` | The tailoring run's progress inside the panel (no window): steps as a row, what the current one is doing and for how long, score ring, stack map, summary; display only | default `TailorEngine`, `savedChoice`, `saveChoice`, `Elapsed` (a ticking "12 s", also used over the LaTeX editor) | `TailorPanel` runs the work and feeds `engine` `{phase, steps[{key,label,short,status,detail,at}], before, after, …}`. Keeps the format and fit choice in `localStorage` (`tailor-template`, `tailor-fit`). |
| `ModePicker.jsx` | Mode dropdown (Honest/Aggressive) with hover/keyboard ⓘ tips; remembers last mode | default `ModePicker`, `InfoTip`, `TAILOR_OPTIONS`, `useTailorMode` | Options derive from `MODES` in `latex/tailor.js`. |
| `PdfViewer.jsx` | pdf.js canvas renderer (worker same-origin, `isEvalSupported:false`); a new PDF replaces the pages drawn only once it's drawn (no blank flash; the placeholder is for the first load) | default `PdfViewer({data,label})`, `openPdf(bytes)` (an open pdf.js document, for reading a PDF's text: `../resume-latex.js`) | Needs `/pdfjs/cmaps` etc. (generated). R-E7. |
| `DocxViewer.jsx` | Word resume rendered in a shadow root via `docx-preview`; images as data: URLs | default `DocxViewer({data})` | CSP allows data: images, not blob:. |
| `GmailConnector.jsx` | Gmail accounts box (connect via server OAuth, up to `gmail.max`) | `GmailConnector` | Handles `?gmail=<result>` callback; shows only known result words. Server-held grant (CASA needed before public). |
| `WorkdayLogin.jsx` | One Workday email+password for all Workday sites (write-only here) with generator and server-rule checks; folded `<details>` card whose summary shows the saved email or "Not set" | default `WorkdayLogin`, `generatePassword`, `passwordProblem` | Never reads the password back. Rejection-sampled randomness. |
| `StoryEditor.jsx` | Four story docs (USER/SOUL/STORIES/NOTES) editor with assistant prompt; `PUT /api/me/story` | default `StoryEditor` | Uses `../story.js`. Only drafting server reads them. |
| `SignIn.jsx` | Google Identity Services sign-in (nonce cookie+token) or dev email sign-in locally | default `SignIn({title,reason,onDone})` | `/api/auth/config`, `/google`, `/dev-login`. |
| `RequireAuth.jsx` | Gate: shows SignIn when signed out; `ReauthNotice` for fresh-sign-in-required errors | default `RequireAuth`, `ReauthNotice` | |
| `ConnectExtension.jsx` | One status line, no card or button: connects this browser by itself on any visit when the extension is installed and not connected (once per visit; Try again on failure), renders nothing when not installed: makes an autofill key (`POST /api/me/tokens`), hands it to the extension (`connections.askExtension`), turns off the key it replaced. States: connected, stale copy, set up for another site (`elsewhere`: renders nothing and calls `onElsewhere`, so the page shows remove + reinstall), old version (update command + paste-a-key) | default `ConnectExtension({onElsewhere})` | Key never shown in the one-click path. Reauth via `ReauthNotice`. |
| `ExtensionUpdate.jsx` | Banner when installed extension is older than the deployed one; copyable updater command; hidden on `/autofill` (that page shows its own notice) | default `ExtensionUpdate` | Dismissal stored by version (`jb-extension-update-closed`). |
| `EnvBanner.jsx` | Tab pinned to the top of every non-production page (test site on the `dev` branch, preview builds, local dev server) and a `[TEST]`-style tab-title prefix; renders nothing in production | default `EnvBanner` | Reads `APP_ENV`, `TEST_BRANCH` from `../site.js` (docs/environments.md). |
| `InstallHint.jsx` | One-time "Add to Home Screen" hint for iPhone Safari | default `InstallHint` | Hidden when standalone or dismissed. |
| `Toasts.jsx` | Toast stack (success/undo 5 s, errors persist) | default `Toasts`, `toast({msg,kind,action,onAction})`, `dismissToast` | Imperative module-level store. |
| `Icon.jsx` | Small 16px line icons for the rail | default `Icon({name,size,className,title})` | Add new icon names here. |

## Subfolders
none

## Rules & gotchas
- R-K4: function components/hooks, TanStack Query via `account.js`, CSS tokens only (no new hex), `card section` + `section-head` pattern.
- R-J5/R-J6 in TailorPanel/TailorEngine; R-A1/R-A2/R-A8 in NeedsForm and auto-apply bits; R-E7 in viewers (no eval, no inline script).
- `AUTO_APPLY_VERSION` ('1.27.28') is a minimum-extension-version gate, not the current version.
- Keep `READY` hosts in `AutoApply.jsx` identical to the server's `AUTO_APPLY_READY` and extension routing (R-J1).
- Passwords (Workday, job-site) are write-only in the UI; never log or echo them.

## Change safely
- `cd web && npm run dev` and exercise the feature; `npm run build` for import errors. Related node tests: `test/tailor-engine.test.mjs`, `test/tailor-live.test.mjs`, `test/tailor-formats.test.mjs`, `test/tailored-local.test.mjs`, `test/web-safe-url.test.mjs`, `test/web-story.test.mjs`; no component tests.
- New component: add a row here. Changing a filter option list: update `hooks/useUrlFilters.js`, `src/api.js` and the Rust query parsing together.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
