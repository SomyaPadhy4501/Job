# context.md — extension/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
"Job Board Capture", a Chrome MV3 extension (manifest 1.33.3, loaded unpacked, side panel UI). It (1) captures job listings careers pages load and posts them to the board's `/admin/ingest`, (2) fills job applications, sign-ups and emailed codes from the user's private profile, (3) runs Auto-apply (fill, stop, send summary for approval, submit only after the user approves on the board Queue page), and (4) bridges to the Mac tailor bridge and to the PC apply agent. It never presses final Submit without board approval (R-A1) and never solves CAPTCHAs (R-A3).

## How it fits
- Talks to the portal (`portalUrl`, default `https://job-two-xi.vercel.app`): `/admin/ingest` (background.js), `/api/capture/jobs`, `/api/autofill/*` (profile, match, draft, queue, `autoapply/next`, find-code; via autofill-api.js), `/downloads/extension.json` (updates.js). Server side lives in `crates/api` (see `queue.rs` status authority, R-A5) and `web/`.
- The board's own pages talk to the extension through `board-version.js` (window.postMessage `job-board:ping|pong|auto-apply|auto-apply-open|connect|connect-reply|resumes`).
- `bridge/host.js` is reached by `tailor.js` over Chrome native messaging (host `com.jobboard.bridge`); extension ID must be `deleknoaeibijjmfngfobapnpbekhcel` (fixed by manifest `key`).
- `agent/lib/chrome.js` drives a Chrome profile with this extension loaded and calls `agent-bridge.js` globals inside the worker via `serviceWorker.evaluate` (`agentFill`, `agentSignIn`, `agentSummary`, `agentCheck`, `agentProbe`, `agentAccounts`, `agentStatus`).
- Tests: `test/extension-*.test.js` plus `test/tailored-local.test.mjs`, `test/extension-autofill-live.cjs`.

## Manifest content-script LOAD ORDER (R-I1, do not reorder)
Worker: `background.js` does `importScripts('schedule.js','application-pages.js','gmail.js','autofill-api.js','updates.js','page-state.js','tailor.js','tailored-local.js','agent-bridge.js','apply-flows.js','autoapply.js')`. Permissions: storage, alarms, activeTab, scripting, sidePanel, nativeMessaging, notifications; optional host `https://*/*`.
1. board/vercel/localhost, document_start: `board-version.js`
2. all_urls, MAIN world, document_start: `hook.js`
3. all_urls, document_start, top frame: `application-pages.js`, `extract.js`, `content.js`
4. https, document_idle, all_frames (excl. gmail/docs/drive/calendar/google/youtube/github/linkedin/indeed/glassdoor/vercel): `application-pages.js`, `autofill-fields.js`, `autofill-adapters.js`, `apply-flows.js`, `autofill.js`
5. https, document_idle, all_frames (excl. mail/docs/drive/calendar/google/youtube/github/vercel; LinkedIn/Indeed/Glassdoor allowed): `application-pages.js`, `job-extract.js`, `job-page.js`
6. Workday hosts (myworkdayjobs/myworkdaysite), idle, top frame: `application-pages.js`, `autofill-login.js`
7. https, idle, top frame, same excludes as 4 plus Workday hosts: `application-pages.js`, `autofill-account.js`
8. https, idle, all_frames, same excludes as 4: `application-pages.js`, `autofill-codes.js`
Every list starts with `application-pages.js` (defines `JobApplicationPages`); fields before adapters before apply-flows before autofill.js (they read `AutofillFields`, `AutofillAdapters`, `ApplyFlows` off `root`/`globalThis`). popup.html loads application-pages.js, apply-flows.js, popup.js, popup-tailor.js in that order.

## Message / storage conventions
- Messages are `chrome.runtime.sendMessage({type:'<ns>:<verb>', ...})`; namespaces: `autofill:*` (autofill-api.js, agent bridge), `autoapply:*` (autoapply.js; `open|wake|fill|prefill|check|submit|report`), `tailor:*` and `tailor.*` (tailor.js), `page:*` (page-state.js; `state|get|job|selection|forTab|changed`), plus bare `jobs`, `openBoards`. Handlers return `{ok, data|error}`.
- Content scripts never get the bearer/autofill token; only the worker holds it and calls the API. Senders are checked (page URL not `privatePage`, extension-own pages, top frame for board messages).
- Pure modules use the UMD tail `if (module.exports) module.exports = api; else root.X = api;` so Node tests `require` them (`AutofillFields`, `AutofillAdapters`, `ApplyFlows`, `JobApplicationPages`, `AutoApply`, `Schedule`).
- Storage: `chrome.storage.local` = settings (`portalUrl, token, boards, enabled, autoOpen, autoEveryHours, autoClose, allowSensitive, shareListings, aiDrafts, autoApplyAccounts, autofillDefault, boardsWindowId, log`), `chrome.storage.session` = per-run/per-tab state (`autoApplyRun`, `page:<tabId>`, `tailorRun`, `autofillProfile` cache TTL 10 min, its resume list rechecked against `/api/autofill/resumes` when older than 30 s, sent ledgers). `resumesRevision` (local) = fingerprint of the board's resume list: popup.js, popup-tailor.js and autofill.js watch it with `storage.onChanged` and redraw their resume lists (1.32.3). R-I6: active run state must survive worker/extension reload.
- Page globals set by autofill.js: `__jobAutofill`, `__jobAutoRun`, `__jobSignIn`, `__jobReveal`, `__jobAutofillOpen`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| manifest.json | MV3 manifest, permissions, content-script order, side panel | version 1.33.3; `key` | Never change `key` (R-G3); bump version on any change |
| background.js | Service worker: dedupe + batch post of captured rows to `/admin/ingest`, capture log, daily/N-hour board opening, badge, side panel behaviour; on first install adopts the board named in `board.json` (left by `web/public/install-extension.*`; https or localhost only) and opens `<portal>/autofill?connect=1` (not when `navigator.webdriver`) | `chrome.runtime.onMessage` for `jobs`, `openBoards`; constants BATCH 500, BATCH_BYTES 2.5 MB, MAX_BOARDS 25 | `STARTER_BOARDS` list; imports all worker modules |
| schedule.js | Pure run-schedule decisions | `Schedule.isDue`, `isDueEvery` (every N hours) | Tested in Node (extension-schedule) |
| application-pages.js | Shared URL/host classifier for all contexts | `JobApplicationPages`: `ats, applySystem, privatePage, publicResponse, jobPage, aggregator, mailDomains, linkHosts, hostWithin, greenhouseBoard, signInHint, leaveField, pressTarget` | Loaded first everywhere; frozen API; `leaveField`/`pressTarget` encode R-I2/R-I4 |
| hook.js | MAIN-world fetch/XHR observer; posts JSON bodies to content.js | `window.postMessage({__jobCapture})` | Observe only; on ATS apply hosts only known public board endpoints |
| extract.js | Generic job-list shape extractor over JSON + JSON-LD | `JobExtract`-style global used by content.js (unverified exact name) | No per-company code |
| content.js | Isolated-world capture consumer: gates on job-like pages/board list, reads JSON-LD/`__NEXT_DATA__`, sends `{type:'jobs'}` | none | Never makes its own request |
| board-version.js | Runs on the board/localhost: publishes installed version, answers `job-board:*` posts, wakes auto-apply, one-click connect (`job-board:connect` -> `autofill:boardStatus|boardConnect`), the board's resume-change nudge (`job-board:resumes` -> `autofill:resumesChanged`, carries nothing), and background-tailor start/status (`job-board:bg-tailor-start|started|done` -> `autofill:bgTailorStarted|bgTailorDone`) | message bridge | Top frame only; board origin from `portalUrl`; the worker re-checks the sender is the board's top frame |
| autofill-fields.js | Pure field decisions: normalise labels, classify fields, choose values/options, refusal kinds | `AutofillFields` (module.exports/root) | 3.2k lines; shared with Node fixtures; R-A2/R-A7 live here |
| autofill-adapters.js | Per-ATS adapters (Greenhouse, Lever, Ashby, Workday, generic), shadow-DOM aware `shownText` | `AutofillAdapters` | 2.4k lines; R-I3/R-I4 traps |
| apply-flows.js | Knowledge of application systems: entry URL, Next/Submit/start buttons, confirmation, code boxes | `ApplyFlows`: `system, entryUrl, known, steps, account, nextButton, submitButton, pendingSubmit, isFinal, stepTitle, confirmed, startButton, codeBox, codeButton, blocked, ready, BLOCKED/READY/NEXT/SUBMIT/NEVER` | Pure over a document; loaded by worker, page and popup; unknown site stops ("Needs you"); `READY` matches server `AUTO_APPLY_READY` |
| autofill.js | Page-side filler: fills a step, shows the in-page panel, runs auto-apply/agent steps, applies answer priority (R-I7), ticks approved agreements; `syncResumes` redraws the panel's portal resumes when `resumesRevision` changes or a Fill/auto-apply step reads a different list (a deleted pick falls to the best match) | `globalThis.__jobAutofill {show, openFromPanel, isActive}` | 2.8k lines; once-per-frame guard; never presses final Submit pre-approval; each field in the agent's report carries `picker` (Workday search picker: its answer is the tag, its box only search words; the agent never reads it back or retypes it, 1.32.5) |
| autofill-api.js | Worker: all portal calls for autofill, token holder, profile cache, one-click connect from the board page (`boardStatus`/`boardConnect`: key checked with `/api/autofill/resumes` before it's kept; a copy with no key yet also accepts the main board or a localhost/127.0.0.1 board and moves `portalUrl` there once the key works (1.32.2), a connected copy only its own board; replies the replaced key's first 10 chars; broadcasts `connection:changed`); resume-list sync (1.32.3): `resumesKey` fingerprint, `resumesChanged` (connected board's top frame only, 2 s throttle) drops the cache if the board's list differs, `getProfile` rechecks a >30 s cache and takes `fresh`, both write `resumesRevision` | handlers for `autofill:boardStatus, boardConnect, resumesChanged, getProfile, getResume, tailored, tailoredFile, match, matchAnswers, matchChoice, draft, formSchema, saveAnswers, takeAnswers, holdAnswers, findCode, openVerifyLink, sitePassword, loginResult, rankResumes, previewResume, configure, agentAccounts, queueJob, bgTailorStart, bgTailorStarted, bgTailorDone` (`bgTailors` in local storage only feeds the "Tailored resume ready" notification) | Token never reaches content scripts; `queueJob`/`bgTailorStart` are popup-only; `bgTailorStarted`/`bgTailorDone` are board top-frame only |
| autofill-login.js | Workday sign-in / create-account helper | content script, top frame | Presses Sign In only after user interaction or approved run (R-I6) |
| autofill-account.js | Sign-in/create-account on non-Workday ATS and company sites | content script, top frame | Never ticks consent, never CAPTCHA; asks first on unknown sites |
| autofill-codes.js | Fills emailed codes, triggers verify-link open via worker; `__jobVerifyAgain(force)`: the sign-in helpers and the application ask with `force`, so the link is searched even when the page's own words don't say "verify" (1.33.2) | content script, all frames | Polls Gmail 1.5 s for 45 s then 4 s up to 3 min; never presses submit; Greenhouse: codes only |
| gmail.js | Worker: asks portal for newest fitting code/verify link (saved Workday login pins the mailbox); remembers message ids | `self.AutofillGmail {findCode, openVerifyLink}` | No Google token in extension (server-held grant) |
| autoapply.js | Auto-apply orchestrator: queue polling, background window, fill, summary report, submit after approval, confirm wait | `AutoApply {applicationUrl, supported}`; messages `autoapply:*`; worker global `agentAutoApplyWake()` (DevTools only: the agent's runner wakes it); `CONFIRM_MS` 120 s, `WORK_MINUTES` 20 | R-A1, R-A5, R-A6; run state in session storage; alarm `autoApply` |
| agent-bridge.js | Worker functions the PC agent calls via DevTools (`agentAccounts({hosts, minutes, fresh})`: `fresh` = your "Try my job-site login again" reply, so autofill-api.js starts each site's sign-in count over once, `agentFreshSites`) | `globalThis.agentFill, agentSignIn, agentSummary, agentCheck, agentProbe, agentAccounts, agentStatus` (+`keyStart`), `agentConnect({token, portalUrl})` | Not message-reachable; never submits; `agentConnect` keeps the agent config's `extensionToken` once the board accepts it |
| job-extract.js | One posting from the open page (title, company, location, description; ATS public API fallback) | `JobExtract`-style global (unverified name) | Sends nothing itself |
| job-page.js | Per-frame page-state reporter (job / form / both / neither) | sends `page:state`, answers `page:get`/`page:job`/`page:selection` | Avoids needing `tabs` permission |
| page-state.js | Worker: per-tab page state in session storage | `page:state, page:forTab, page:changed` | Max 6 frames per tab; serialised per tab |
| tailor.js | Worker: native-messaging client for the Mac tailor bridge | `tailor:*` handlers, host `com.jobboard.bridge` | Panel may start/cancel; job pages only look up their own page's files |
| tailored-local.js | Pure: cleans the job board's tailored-resume list (`local:<company key>` ids) and checks a PDF before it is attached; keeps nothing itself | `TailoredLocal {KEY, idFor, clean, list, checkPdf}` (UMD) | Read through `autofill:tailored` and `autofill:tailoredFile` in autofill-api.js (the worker holds the token); Node tests load it |
| updates.js | Worker: checks `/downloads/extension.json` every 6 h, NEW badge, notification, git-checkout reload | `self.ExtensionUpdates {check, watch, newer, running}` | Git-loaded copy updates by `git pull` |
| popup.html | Side-panel markup and CSS (Paper theme) | loads application-pages.js, apply-flows.js, popup.js, popup-tailor.js | Side panel (`side_panel.default_path`) |
| popup.js | Side-panel settings, boards list, capture log, autofill panel controls; OS detection (`globalThis.jobBoardOsName`); shared resume picker (`jobBoardFillResumeSelect`, portal + local tailored) and new-window Tailor launcher (`jobBoardOpenTailor`); shows the apply-agent line when `agent.connected`; Resume card has Preview (new window) and Tailor beside the picker; redraws on `resumesRevision` | defaults object (portalUrl etc.) | Fires `page-shown` and `connection-shown` events popup-tailor follows |
| popup-tailor.js | Job card (uncluttered, no Mac bridge UI): compact match score, Auto-apply box (styled resume picker incl. local tailored, new-window Preview, Tailor & auto-apply background trigger, Auto-apply button). Once either button sends the job, its note is only an **Open Queue** link (`/queue`, or `?tab=working` for tailoring); no In progress card (1.33.1) | IIFE | Loaded after popup.js |
| preview.html | Page for resume preview | loads preview.js | |
| preview.js | Resume preview via worker (`autofill:previewResume` for portal resumes, `autofill:tailoredFile` for `local:` tailored PDFs), PDF viewer | IIFE | Token never reaches the page |
| README.md | Human docs for install, updates, autofill, auto-apply, tailoring | n/a | 671 lines; verify against code |
| icons/ | PNG icons 16/32/48/128 | assets only | |

## Subfolders
- icons/ — assets only, no context.md.

## Rules & gotchas
- R-I1 load order above. R-I2 leave boxes with `focusout` via `leaveField`, never Enter/Tab. R-I3 isolated world cannot see web-component internals. R-I4 Workday quirks (click_filter overlay, `inputAlert`, phone national-only). R-I5 hidden windows may have empty pickers; `__jobReveal` brings the window forward only with "Open auto-apply windows in front" ticked, else the box comes back as a question. R-I6 reload mid-run must not strand jobs. R-I7 answer priority at fill.
- R-A1/A9 no unapproved submit; R-A2 never guess sponsorship/EEO/etc.; R-A3 no CAPTCHA; R-A5 status authority in `crates/api/src/queue.rs`; R-A6 never "Retry" a possibly-sent application; R-A7 never fill honeypot/hidden/password fields; R-A8 AI sends minimum redacted data.
- R-J1 routing: ready-ATS jobs belong to extension auto-apply; R-J6 tailored resumes live on the job board's server; the extension reads a copy for Autofill and Auto-apply and never keeps one.
- Same code runs in 4 contexts (worker, page, MAIN world, Node tests): keep pure modules free of `chrome.*` at load time.
- Only one copy of the extension should be loaded (two both fill the page).

## Change safely
- Tests: `node --test test/extension-*.test.js test/extension-*.test.mjs` (from repo root); live-form harness: `test/extension-autofill-live.cjs` and `agent/checks/e2e.mjs` (submits blocked, R-A4).
- Bump `manifest.json` version (R-G3); if `agent-bridge.js` contract changes, bump `agent/package.json` too and keep `agent/lib/chrome.js` in sync. Add a HANDOFF Done entry (R-G8).
- If you add a content script, edit manifest order carefully and update the LOAD ORDER section here; new pure module needs the UMD tail and a test.
- Update `extension/README.md` and `docs/agent-apply.md` for behaviour changes.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
