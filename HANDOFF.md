# Handoff — Job Aggregator

Use the newest relevant entry for history. See CODEX.md for the current implementation.

### Done 2026-12-24 (web and server: a pasted job gets a resume and tailoring choice) — migration 032, apply before the deploy
- Why: the user's ask. A link pasted on the Queue page went in with the best-match resume and no way to tailor: tailoring needed a job on the board, for its description.
- **Queue page** (`web/src/components/AddJob.jsx`, in place of `AddForm`): the link is looked up as it's pasted; next to **Add to queue** are the resume (scored for that job; the company's tailored one leads when there is one) and Tailoring (not needed, Honest, Aggressive). Tailored: runs in the background like the board's, then waits under Needs you. A description that can't be read is pasted there; the company and role can be corrected.
- **Server**: `posting.rs` reads the link: the posting API of Greenhouse, Lever, Ashby, Workday and Workable, else the page's `JobPosting` data, else its own words. The address is the user's, so it only connects to public https hosts (own DNS resolver, every redirect checked again, 5 MB, 9 s) and never to the R-B1/R-B2 sites. `POST /api/me/queue/look`, `GET /api/me/queue/{id}/match`; `POST /api/me/queue` takes `description`, kept encrypted (`queue_postings`, migration 032); `POST /api/me/tailor` takes `queueId` for a link that isn't on the board. In the export; goes with the item.
- `?tailor=` takes a board job's id or a queue item's (`tailorRef`); `queueTailoring` is the one way both the board and this form start a background run.
- Real links read once each (2026-12-24): 13 of 16 gave a description (Greenhouse, Lever, Ashby, Workday, Workable, Paylocity, Deloitte, Avature, Databricks, Microsoft, Jobvite, Recruitee, Rippling). Not Apple, Oracle or CareerPuck, whose pages are drawn by scripts: pasted there.
- Verified: Rust in Docker: reader and link unit tests, the queue, tailoring, export and LinkedIn API tests (new: `a_pasted_link_is_looked_up_scored_and_tailored_to_like_a_board_job`), clippy clean; the match tests on a fresh database (`the_ai_match_embeds…` fails only on the old local one); web, extension and agent unit tests 478/478; in Chromium with a stand-in API: pick a resume and add, a page that can't be read, and a whole background run (real compile, saved, ready to review). Not verified: a real tailoring run by the real model on a pasted link, and the look-up from the live server (some sites may refuse a data center).

### Done 2026-12-24 (extension 1.34.1: "yes" is not a cover letter) — no migration
- Why: the first Tailscale fill with 1.34.0 came back with the cover letter "yes". The job had been stuck on that question before; "yes" was typed on the Queue page, stayed with the job, and 1.34.0 took any such text as the user's own letter, so none was written.
- `F.readsAsLetter` (15 words or more, or a greeting with something after it): anything shorter kept for a cover letter, with the job (`splitAnswers`) or in the saved answers (`savedAnswer`), is ignored and the AI writes it. What you approve is still sent as it is, whatever its length.
- Queue page (`web/src/cover-letter.js`, both "Needs you" forms): the cover letter can be left empty, and says AI then writes it; an old "yes" is no longer shown as the answer.
- The gap in the checks: every letter case went through the agent, which reads the saved answers; a job's own answers only come in through the extension's auto-apply. New `stuck.mjs letteryes` goes that way: it fails on 1.34.0 with the exact value and reason seen live, and passes now.
- Verified: unit tests 439/439, `stuck.mjs` 17/17, `e2e.mjs` in three parts, web build, the Queue page's form rendered. Not verified: a letter by the real model.

### Done 2026-12-24 (extension 1.34.0, agent 1.10.7 and server: AI cover letters) — migration 031, apply before the deploy
- Why: Tailscale's Greenhouse form has a required cover letter and the fill stopped on it. The user's call: written by AI for the job from the resume going with it; typed when the form has a text box, else saved in S3 and attached as a PDF; the text box preferred when a form offers both.
- **Server** (`crates/api/src/letters.rs`, `accounts::cover`, `drafting::Kind::Letter`, `db::letters`, migration 031): `POST /api/autofill/cover` writes one per job and resume and answers the same one after that. The model gets what drafts get and writes the body only; the greeting, name and contact line are added here (R-A8). Text encrypted, PDF in the resume bucket. A letter never changes; "New AI answers" supersedes it and the next fill gets another. 40 a day per user (owners not counted), newest 200 kept, in the export.
- **Extension**: `adapter.openTypedBox` presses an upload's "Enter manually"; the box then is the field, named and required as the upload says. `askLetter`, `typeLetter`, `attachLetter` in `autofill.js`. A send types the approved text or attaches the approved letter by its id, and never asks for a new one. An upload whose wrapper is marked required now counts as required (Greenhouse).
- **Found on the way:** the summary flattened long answers to one paragraph, so an approved letter would have been sent that way: text areas keep their line breaks from fill to approval to send, and your own saved long answers too. The "Needs you" form saved answers for any company unless told otherwise, so one employer's letter could have gone to the next: a cover letter is kept for its company, and one saved for any company is neither offered nor used.
- **Queue page**: a typed letter is under "Written by AI" and editable; an attached one shows its whole text and a PDF link. Not done: editing an attached letter (New AI answers writes another, auto-apply jobs only). Privacy page updated.
- Verified: extension, agent and web unit tests, `stuck.mjs` 16/16 (new: lettertext, letterpdf, letterown, letterfail, each filled, approved and sent on a fake form where it applies), `e2e.mjs` 27/27 in three parts; Rust in Docker: accounts letter/drafting/crypto 42, cover, draft, story, auto-apply and queue API tests 24/24, clippy clean; the Queue page rendered with both kinds; on Tailscale's real form (nothing but GET allowed) the box opened and took a dummy text. Not verified: a letter written by the real model, the real bucket, and a real application sent with one.

### Done 2026-12-24 (extension 1.33.6: routine tick boxes, salary and degree questions are recognised, not asked) — no migration
- Why: Adobe's "Check this box to confirm the statement above." came back after every "yes". Only one site's exact wording was known as such a box, its statement wasn't read, and a saved answer never counts for a tick box. The user asked that the kind of question be worked out, not asked.
- **Tick boxes** (`F.pointerBox`, `plainStatement`, adapter `statementBeside`): a required box that only points at a statement is read with it, ticked for the employer's terms or "this is true and accurate", and listed with the statement for approval; a changed statement stops the send. More wordings count as agreements ("I have reviewed", "I am aware"). Still asked: facts and rights only the user can state (`YOUR_STATEMENT`: convictions, work authorization, non-competes, relatives, arbitration). Asked once: a saved yes now ticks the box; one that only points at a statement needs a yes kept for that company.
- **Salary** (`knownSalary`): the profile's figure, else the one number all general answers agree on, for any wording of a yearly expectation. Not hourly, total, current, another currency or a yes-or-no about a range (R-A2: the user's own figure, never a guess).
- **Diploma or degree** (`educationFact`): "Yes" when a finished degree in the profile proves it; never "No", never for a named subject.
- **"The form changed" after approval** (WEX, "Hispanic or Latino?"): it hadn't. Sending refilled the page from everything known, not only from the approval, and asked the AI matcher again; that question had no match at the fill (06:01) and one on a later run (06:13), so a box approved blank was filled and then refused. `opts.sending`: a send types the approved answers and nothing else. The note says "isn't what you approved", and when a box was approved blank, what it shows. Still possible: the site filling a box itself, or loading its saved draft late (Humana 12-23).
- Verified: extension tests 318/318, agent 88/88, `stuck.mjs` terms and owntick (new) blank (new: failed with the sending fix taken out), and legal, answer, edited, send; `e2e.mjs` every case; Adobe's saved page and the user's real profile read as intended. Not seen live yet.

### Done 2026-12-24 (agent 1.10.6 and server: a LinkedIn link gives way to the employer's own listing) — no migration
- Why: Braintrust was queued from a Getro row whose link is LinkedIn's. The agent opened it and waited at LinkedIn's sign-in (R-B1, R-B5), though the board already had the same job from Braintrust's Ashby board. On 2026-12-24, 11 of the newest 200 Getro rows had LinkedIn links: Braintrust's six had such a twin; Airbase's three and Scale AI's five had none.
- `crates/api/src/queue.rs`: `direct_job` (company and title compared by letters and digits, `+` and `#` kept; one direct listing, or the one in the same city) used by every way of queuing, and by `agent_list` for items queued before (`db::queue::relink`, event `relink`; never onto a job already in the queue).
- `agent/lib`: `blockedLink` before anything is opened, and again where a link leads; stop `blocked_site`, worded so the Queue page doesn't offer a sign-in.
- Not done: looking an employer's board up when ours doesn't have the job, and hiding the LinkedIn rows that have a direct twin.
- Verified: agent tests 88/88; Rust in Docker: queue unit tests 14, the queue, agent, auto-apply and LinkedIn API tests 22/22 (new: `linkedin_links_give_way_to_the_employers_own_listing`), clippy clean; `stuck.mjs` typed and `e2e.mjs` 9, 14, 15. Not seen on the live board yet: it needs the deploy.

### Done 2026-12-24 (extension 1.33.5: a question you already answered is never asked again) — no migration
- Why: Axos Bank's "Have you ever been convicted of…?" came back after every answer, though "No" was saved. `F.otherRole` (12-17, 7177e42) looked for "other", "considered" and "job" anywhere in the label; this one has 3,024 characters, and the legal notice holds all three. A question about another role takes only the exact saved question, and yours was saved under the 500 characters you were asked, which could never equal the whole. No answer could have worked. Ace's 300-character question (7 times on 12-17) was the same kind of miss.
- `extension/autofill-fields.js`: `asking()` reads a long label's question sentences only; the exact match accepts a question cut where it was asked (`askedAs`, 295 characters or more).
- `extension/autofill.js` `answered()`: before any field is left to you, your own saved answer to that very question fills it, whichever rule left it. Not agreements to tick, uploads or search boxes. When the site's list doesn't take it as worded, the note says so.
- Verified: extension tests 313/313, agent 87/87, `agent/checks/e2e.mjs` every case (three parts at once), `stuck.mjs` answer, legal (new: Axos's question, failed before the fix), edited, send; and the user's real saved answers against Axos's real page text: found.

### Done 2026-12-23 (agent 1.10.5: every application starts headless, a window only for the one that meets a security check) — no migration
- Why: the user's call. 1.10.4 kept a window for a site that had shown a check, and for everything after it until the browser closed.
- `agent/lib/pipeline.js`: each application starts with `hideWindow()`; a security or bot check reopens that one in a window (`showWindow`); when the window shows it too, Telegram says so and `waitForCheck` gives the user 5 minutes to answer it there. `run.js` puts the window away once the application is filled or sent. The per-site `window` lesson is gone.
- Asked for and not done: making sites "trust" the headless browser. More disguise is ruled out by R-A3/R-B4; the profile (cookies, saved logins) is the same with and without a window, so a check the user answers counts for later visits as far as the site allows.
- Live on the user's PC with 1.10.4 the same evening: Georgetown signed in, filled 6 pages, was approved by the user and sent (confirmation page).
- Verified: agent tests 87/87, `stuck.mjs` typed and panel, a real hidden → window → hidden switch on one profile. Installed on the user's PC (not deployed) with `headless: true`: Humana, blocked without a window on 12-22, opened hidden with no check and was filled to page 3. Why it wasn't checked this time isn't known (1.10.3's launch settings, or the profile's saved session). Not seen yet: a real security check under this version.
- Open: on Humana's page 3 a different dropdown came back blank on several returns (sponsorship, commute, government employment), though it held an answer before. A blank one with no saved answer on the board is asked; cause not found.

### Done 2026-12-23 (extension 1.33.4, agent 1.10.4: the agent gets past boxes a site didn't notice, its own panel, and unverified accounts) — no migration
- Why: Humana stopped 7 times on a salary box that showed "130000" while Workday called it empty. The Next repair retyped a marked box only when its text *differed* from the answer, and a Retry skipped it as "Already answered", so a new answer never went in either. Separately, our own panel covered Save and Continue in a narrow window (every Next since 12-18 went through the third fallback; Verizon's two unconfirmed Submits were mouse presses with a bare `<div>`, very likely the panel, over the button), and Georgetown's verify email was never found.
- **Boxes:** marked boxes are typed with real keys even when they show the answer, in the fill and in a send (then checked against the approval again); what worked is kept per site. A new answer replaces the marked box's old one (`adapter.replaceOwn`). An answer changed at approval replaces the one Workday's draft brings back, only for the agent, which types and re-checks it: without that, `checks/stuck.mjs edited` showed the *old* answer being sent. A page that answered with errors is no longer pressed two more ways (35 s to about 5).
- **AI helper:** new step `retype` (`accounts::assist`, agent `assist.js`): only for a box the page marked that holds an answer; a private one is named without its value. What failed on a page isn't tried again after a Retry.
- **Headless:** a security or bot check without a window opens the site once more in an ordinary window (`Browser.showWindow`), and in a window from then on. Nothing was added to disguise the browser; 1.10.3's user agent and automation flags are unchanged and still at odds with R-B4 (owner's call).
- **Gmail:** Workday links from any `myworkday.com`/`workday.com` sender (the link must be this company's own; a code's mail must link there); a passing failure no longer ends the search; Resend after 40 s; the sign-in waits for the link's page to load, puts back an emptied login, and tries twice; a code or sign-in asked for part-way is gone through.
- Verified: `node --test` agent 85/85, extension + web 338/338; `agent/checks/stuck.mjs` 8/8; `agent/checks/e2e.mjs` every case (1–13 and 16–19 in one run, 9, 14, 15 and 22–27 in two more on the same code: case 14 had been failing since agent 1.9.4 because the harness kept the `[where: …]` tag the Queue page strips, now fixed there); `agent/checks/navigation.mjs`; a real switch from no window to a window and back; Rust in Docker: accounts 221, the `gmail` and `assist` API tests 4/4, clippy clean.
- Not verified: any live site, a real Workday verification email, and why Workday missed the text the first time. The server half (Workday senders, `retype`) needs a deploy.

### Done 2026-12-23 (apply agent 1.10.3: headless uses `--headless=new` without automation flags; self-update works on Windows) — no migration
- Why (headless): Playwright's `headless: true` launched `chrome-headless-shell` with `HeadlessChrome/...` in `User-Agent`, `navigator.webdriver = true`, and a 780x580 window, triggering job-site security/bot checks. `agent/lib/chrome.js` `launchOptions` now launches full Chromium/Chrome with `--headless=new`, `--disable-blink-features=AutomationControlled`, `ignoreDefaultArgs` including `--enable-automation`, `--window-size=1440,900`, `--screen-info={1440x900}`, and a matching desktop `Chrome/<major>.0.0.0` User-Agent (from `playwright-core/browsers.json`). Tested in `test/agent-assist.test.mjs` and verified with `Browser.start()`.
- Why (Windows self-update): on Windows the agent's `autoUpdate: "install"` never installed anything. At 1.10.2's deploy the runner logged "Updating to 1.10.2" and nothing happened: `update.out` stayed empty and the old runner kept polling. Node's `detached: true` starts powershell.exe without a console and it runs nothing at all (no output, no side effect; reproduced). Earlier Windows updates only happened when the installer was run by hand. A plain attached child is no answer either: Node keeps it in a job that dies with the runner, and the installer stops the runner.
- `agent/lib/updates.js` `installerCommand` on win32: an attached PowerShell (`-EncodedCommand`, `detached: false`) that `Start-Process`es `powershell -Command "irm <site>/install-agent.ps1 | iex"` hidden, with stdout to `update.out` and stderr to `update.err` (plain `-Command` text: an encoded command writes its messages to stderr as CLIXML). The hidden process is outside the runner's job, inherits the keys by env, and outlives the runner. Paths are quoted for PowerShell; keys never go in the command. Linux/macOS unchanged (`detached: true`). `agent/run.js` spawns as `cmd.detached` says.
- `test/agent-updates.test.mjs`: the command's shape, and on Windows the real thing: a stand-in runner starts it against a fake installer on a local board and exits; the installer still runs, with the key from env, and logs plain text.
- A Windows agent at 1.10.2 or older can't update itself to this one: run the extension's update command (or the Auto-apply install line) once.

### Done 2026-12-23 (extension 1.33.2, agent 1.10.2: every agent fill crashed; the Gmail verify link is looked for when asked) — no migration
- Why: since extension 1.33.0 reached the agent's browser (10:46 PM, 2026-12-22), every job the agent took stopped at once with "The fill didn't run: Something on this page got in the way" (Humana twice, 213 and 423 ms). `agent/checks/e2e.mjs` reproduced it on its first fake page; the real error was `TypeError: picker.options is not iterable`: 1.33.0's `ensureOption` (and the Auto-apply tailored pick's `picker.querySelector`) treated the panel's resume list, a radio list, as a `<select>`. Fixed with a `has(id)` on the list. Separately the user saw runs stop with "please verify ... then press Retry" though Gmail is connected.
- `extension/autofill.js`: `picker.has(id)` in `ensureOption` and the tailored pick. `test/extension-autoapply.test.js` runs the real list and `ensureOption` from the file (and asserts no `<select>` calls on it).
- `extension/autofill-codes.js`: `__jobVerifyAgain(force)`. The sign-in helpers (`autofill-login.js`, `autofill-account.js` `awaitVerification`) and the application's "check your email" step (`autofill.js`) ask with `force`, so Gmail is searched for the verify link even when the page's words don't say "verify" (Workday's sign-in panel right after Create Account often doesn't). Before, the search only started on those words, so the run waited out its 4–7 minutes for a search that never began. New `test/extension-verify-link.test.js`.
- `agent/lib/chrome.js`: the extension's own page errors (`[Job autofill] ...`) are copied into agent.log as `extension error`. `agent/checks/e2e.mjs`'s fake portal has `tailoredList`/`tailoredFile` (agent 1.10.0).
- Verified: node extension + agent suites 377/377, and `agent/checks/e2e.mjs` on fake pages (result in the commit message). Not seen live: a real Workday account verification end to end. Still possible: a Workday email older than 15 minutes, or from a sender other than `<tenant>@myworkday.com`, isn't found (`connectors.rs`); the helper then presses Resend once.

### Done 2026-12-22 (apply agent 1.10.1: updates soon after a deploy; the extension's update command updates the agent too) — no migration
- Why: the user's PC kept running agent 1.9.9 after 1.10.0 was deployed (it looked for updates once a day, the last look just before the deploy), so a queued job got the old folder message ("isn't in your tailored resumes folder").
- `agent/lib/updates.js`: `CHECK_EVERY_MS` 15 min replaces the daily wait (`updateDue`); `autoUpdate: "install"` stays the default, so an idle runner installs a deployed version at its next idle look (about hourly at the shared slots). `/downloads/agent.json` is a static file: no database wake.
- New `web/public/update-agent.ps1` / `.sh`: find the installed agent (the running runner's folder, else Downloads/job-board-agent), compare with `/downloads/agent.json`, and when older run the agent's own board's `install-agent.*` with the keys already in `config.json` (no pairing). `update-extension.*` and `install-extension.*` run it at their end, so the extension's terminal update also updates the agent.
- Verified: `node --test test/agent-*.test.mjs`; both update scripts against a fake local board (newer: runs the installer with the right folder, site, keys and accounts, and restores the session's environment; same version; no keys; no agent: silent); PowerShell parser 0 errors; `bash -n` on the four `.sh`. Not run on macOS or Linux, and not against the live board (that needs this deployed).
- An agent older than 1.10.1 still waits for its daily look, or for the extension's update command once this is deployed.

### Done 2026-12-22 (extension 1.33.1: no In progress card in the side panel) — no migration
- Why: the user didn't want the side panel's "In progress" card after pressing Auto-apply or Tailor & auto-apply.
- `extension/popup-tailor.js`: once either button sends the job, its note is only an **Open Queue** link (`/queue`, or `/queue?tab=working` for a tailoring run), kept while the panel shows the same job; errors still show as text. The card, its styles (`popup.html`) and the worker's `autofill:bgTailorDismiss` are gone. The worker still records `bgTailors` for the "Tailored resume ready" notification.
- Tests: `test/extension-popup-platform.test.js` checks there's no card, that the note is only the link, and where it opens.

### Done 2026-12-22 (a fallback bucket on another account for when the main one is full) — no migration
- Why: the user plans a second S3-compatible bucket on a different account, so uploads keep working once the first one's free allowance is used up.
- **How it works:** `accounts::storage::Storage::Split { main, fallback }`. New files go to the main bucket while its budget lasts (`R2_MAX_BYTES`, 9 GB default), then to the fallback one while its own lasts (`FALLBACK_MAX_BYTES`, 9 GB default), then uploads pause (503) as before. A fallback file's object key starts with `fallback/` (`resumes::new_object_key`, used by resume upload, the LaTeX editor's save and `tailor::save`), and the key is stored with the resume, so reads, downloads, deletes and account deletion reach the right bucket with no lookup. `db::resume_bytes_by_store` sums each bucket. Health shows `fallbackStorage`; owner usage shows `storageBytes`/`fallbackBytes` against each budget.
- **To turn it on (Vercel env, then redeploy):** in the new account make a private bucket and an application key limited to it, then set `STORAGE_FALLBACK_DRIVER=s3`, `FALLBACK_S3_ENDPOINT` (`https://s3.<region>.backblazeb2.com`), `FALLBACK_S3_REGION`, `FALLBACK_S3_BUCKET`, `FALLBACK_S3_ACCESS_KEY_ID`, `FALLBACK_S3_SECRET_ACCESS_KEY` (never in GitHub). Optional `FALLBACK_MAX_BYTES`. Check `/api/health` says `"fallbackStorage": "s3"`: a missing setting leaves the fallback out (`null`) and only the main bucket is used. Keep the fallback settings for as long as any file is in it; nothing moves files between buckets.
- Verified 2026-12-22 in Docker: storage unit tests 7/7 (routing by key, a broken fallback left out), `bucket_for` cases, `a_full_main_bucket_sends_new_files_to_the_fallback_one` (main while room, fallback key and folder once full, read back, delete there, 503 when both full or no fallback), `tailor.rs` 2/2; `api.rs` 88/90: the 2 failures are the local database's (`error_log` table missing there, migration 027; the Cloudflare AI-match test that only passes on a fresh database), not this change. fmt and clippy (`-p accounts -p api -p db`) clean. Not tried against a real second B2 account.

### Done 2026-12-22 (tailored resumes stored on the server again: S3/B2; extension 1.33.0, apply agent 1.10.0) — no migration (018's table is reused)
- Why: the user asked to keep tailored resumes in the server's bucket instead of on the device (no folder to pick, one copy the board, the extension and the agent all read). This reverses the device-only R-J6 of 2026-12-10; CODEX R-J6 is rewritten.
- **Server (`crates/api/src/tailor.rs`):** `POST /api/me/tailored` is back (adapted from `d6ae55f^`): the checked PDF and its LaTeX become an ordinary resume row (object in storage, LaTeX encrypted, text parsed for the fill) plus a `tailored_resumes` row. One per company (409, the page reuses it), 50 per user, 20 saves a day, the usual storage limits. `meta.replaces` names the company's stored draft a reviewed re-tailoring replaces: its row is swapped in the save's transaction, the old resume is deleted only after the new file is stored, and the row is put back if the upload fails (`db::tailored::delete` is new). Lists: `GET /api/me/tailored`, `GET /api/autofill/tailored` (autofill token), `GET /api/agent/tailored` (agent token), all the same entry shape; files: `/api/autofill/tailored/{companyKey}/file`, `/api/agent/tailored/{companyKey}/file` (stored ones only, the caller's own). Queue unchanged: `resumeTailored` still names the company's copy, and the extension's `local:<key>` is now fetched from the server.
- **Web:** `web/src/tailored.js` replaces `tailored-local.js` (pure helpers; no folder, IndexedDB, download or extension hand-off). TailorPanel saves by POST; the Resumes page lists them (preview, download, delete) and hides them from the plain list; ApplyFlow/Queue read `['tailored']`; a tailored save also nudges the extension (`extension.js` `RESUME_WRITE`). Privacy page updated.
- **Extension 1.33.0:** `autofill:tailored` and `autofill:tailoredFile` read the server; the IndexedDB copy, the board's put/delete/list relay and the native-host save are gone. The fill accepts `local:<companyKey>` and a plain resume UUID (the agent's pick).
- **Agent 1.10.0:** `lib/tailor.js` lists `/api/agent/tailored` (5-min cache, fresh after its own page saves) and downloads the company's PDF once into `HOME/tailored-cache`; `tailoredFolder`, the native-messaging host (`nm-host.js`, `lib/nm.js`, never committed) and the installer's host registration are gone. An approved tailored resume that's missing still stops the job as Needs you.
- Verified 2026-12-22: Rust in Docker (pgvector Postgres): `crates/api/tests/tailor.rs` 2/2 (save, one per company, replace, agent list and file, autofill-token refusal, another user's 404, delete), `tailor` unit tests 9/9, `cargo fmt --check` and `clippy -p api -p db --all-targets -D warnings` clean; `node --test` web, tailoring, latex, extension and agent suites 445/445 (Apify test left out); web build; `check:context` passes once the three deletions are staged.
- Not verified: nothing run in Chrome or against the live portal (save, Resumes page, Autofill attach, agent download). Older extensions (before 1.33.0) and agents (before 1.10.0) no longer find tailored resumes: they looked on the device. Tailored resumes saved only on a device before this stay there; there is no upload of them.

### Done 2026-12-22 (merged `main` into `feat/always-on-agent`) — migrations **027_agent_pairings**, **027_error_log**, **028_ai_tags** and **029** applied before landing
- main's 18 commits (owner error page + OpenTelemetry, AI scores first and prefetched, level fixes, extension 1.32.3's resume-list nudge, extension suites on a fast clock, Gemini AI tags replacing MINA) merged with this branch's apply-agent work (agent 1.9.4, pairing installer, resume pick).
- **Migrations:** both `027_` files are kept, like the two `021_` ones: `027_agent_pairings` and `027_error_log` are independent and idempotent and run in name order. The branch's `028_queue_resume_tailored` became **`029_queue_resume_tailored`** because main's `028_ai_tags` took 028 (its header asked for that; renaming is harmless since every file re-runs). Head is 029; the next new file is 030. Applied with `migrate.yml` (verify, then apply) on 2026-12-22: once before main's `028_ai_tags` came in (`agent_pairings` and `apply_queue.resume_tailored` were new, `error_log` already existed), and again with it before landing.
- **Extension 1.32.8:** main's 1.32.3 and this branch's 1.32.4–1.32.7 both changed it, so the merged build is bumped past both. The branch's 1.32.4–1.32.7 never had main's resume-list nudge; 1.32.8 has both.
- **Conflicts:** `crates/api/src/housekeeping.rs` cleans up expired pairings and the error log (`pairingsDeleted`, `errorsDeleted`; the pairing cleanup now logs through `tracing` like the rest of main). `crates/api/src/lib.rs` `Config` has both `agent_poll_slot_minutes` and `error_rows_per_minute`. `crates/api/tests/api.rs` keeps both sides' new tests. Docs merged.

### Done 2026-12-22 (Auto-apply step: pick the resume, tailor it, approve it before anything is filled) — **migration 028** (apply before deploying)
- Why: the user asked that pressing Auto-apply lets them choose the resume, with a preview, optionally tailor it, and check and approve (or ask for changes to) the tailored version before the fill starts.
- **Web:** a job's **Auto-apply** button (`components/JobDetail.jsx`) opens `components/ApplyFlow.jsx`: the resumes as one list (`ResumeOptions.jsx`, now also the tailor panel's list), the company's tailored resume first when this computer has one, a preview of the picked one (`ResumePreview.jsx`, moved out of `pages/Resumes.jsx`). **Auto-apply with it** queues the job with that pick (`AutoApply.jsx` `useQueueWithResume`, rules in `src/apply-choice.js`); **Tailor it for this job** opens `/resumes/latex?…&from=<resume>&apply=1`, which tailors at once, shows the changes in green in the preview (`highlightChanges`, own compile; **As it will be sent** shows the clean PDF), then **Approve and auto-apply** (saved on this computer as Save does, then queued), **Request changes** (a box; the words go to the next run) or Cancel. The Queue page names the picked resume on every job.
- **Server:** migration `028_queue_resume_tailored.sql` (`apply_queue.resume_tailored`; number set at merge time). `POST /api/me/queue` and `/{id}/auto` take `resumeTailored` beside `resumeId`, now for the apply agent's jobs too (only before filling; 409 while the agent is filling). Queue reads show `resumeTailored`; the extension's `autoapply/next` and `autoapply/{id}` get `resumeId: "local:<company key>"` for a tailored pick. `POST /api/me/tailor` takes `feedback` (the newest 5, 500 characters each), sent as `requests`; the rules say they never override the truth rules, and the page's check runs on every result (R-J5). Only the choice is stored, never the tailored resume (R-J6). Privacy page says both.
- **Agent 1.9.2 or later** (the working tree is at 1.9.3 from the sign-in fix entry below; bump once more if this is committed apart from it): `lib/tailor.js` `boardChoice()`: a resume picked as it is wins over `"tailor"`; the approved tailored one must be in `tailoredFolder`, else (or if its extension won't take it) the job stops as Needs you, never another resume. Extension unchanged: its auto-apply already attaches `local:` ids and stops when the copy is missing.
- Verified 2026-12-22: `node --test` web, tailor, latex, agent and extension-tailored-local suites 148/148 (web-apply-choice 10 new, agent-tailor 6 new); web build; Rust in Docker: fmt and clippy clean, unit tests 100, `api.rs` 84/85 on the local database (the one failure, `the_ai_match_embeds_with_cloudflare_when_set`, passes on a fresh database: the known pile-up), the new queue test, `tests/tailor.rs` 2/2, `db`; migration 028 applied twice to the local database. In a browser against a copy of the new API (port 4102): the step lists both resumes with their match and previews the picked one; the LaTeX page with `&apply=1` and a stubbed AI answer shows the approval box and the green preview, and Request changes re-runs with the request. **Not verified:** Approve itself in a browser (it would save and queue on the real local account; the queue side is covered by the Rust test), a real AI tailoring run, the user's own API (job-api-1) restarted onto this code; the extension's message when its tailored copy is missing still reads "The resume you picked is no longer on your Resumes page"; auto-apply jobs run in the agent's own browser have the tailored copy only if the agent put it there itself.

### Done 2026-12-22 (apply agent 1.9.3, extension 1.32.6: a verified sign-in no longer loops on the agent's own holds) — no migration
- Why: a live Novartis Workday run on the local board (03:16–03:26 UTC). A new account needed its email verified. The user verified it and sent the job back, but the extension refused the password: at most 5 sign-ins per company per 10 minutes, already used by the first run. The agent saved that refusal in `lessons.json` as a failed login. Two later "Try again" presses carried no sign-in choice and met the hold at once.
- `agent/lib/lessons.js`: `noLockout()` covers board trouble, the extension's brake ("stopped signing in here after several tries in 10 minutes", "Too many sign-in attempts here") and a verify-your-email step. `signInFailed` doesn't keep these (a real refused password kept earlier stays). `signInPlan` lets go of such holds left by older agents.
- "Try my job-site login again" now starts that site's count over once: `pipeline.js` sets `browser.freshSignIn` (`<item id>:<updatedAt>`), `chrome.js` `allowAccounts` passes `fresh`, `agent-bridge.js` `agentAccounts` stores it, and `autofill-api.js` resets `grants` and `failed` once per site per reply (`agentFreshSites`), as auto-apply's Retry does.
- `web/src/pages/Queue.jsx`: no bare "Try again" on a sign-in stop. The NeedsForm under it sends the choice.
- Tests: `test/agent-lessons.test.mjs` +3 (agent unit tests 71/71, extension 294/294). `node agent/checks/e2e.mjs` 27/27 and scorecard 6/6 on a rerun (a first run caught another session's files mid-edit; that case passes now). Web build passes. Not yet seen on a live sign-in.

### Done 2026-12-21 (apply agent 1.9.1, extension 1.32.5: two fill-loop bugs from the live Verizon run fixed) — no migration
- Why: the first live run of 1.9.0 (local board, a pasted Verizon Workday link) stopped every time on page 1, though 1.8.0 had got past that page at 8:21 PM.
  - `drift` on Country Phone Code (8:43, 8:45). It is a Workday search picker: the pick shows as a tag and the `<input>` empties. `values()` read the empty box while the extension's report gave the tag (the extension's own `read()` says the search box's text is no answer), so `drifted` flagged it, `typeInto` typed the country into the search box, Workday emptied it on Tab, and the loop stopped.
  - A false question on Phone Device Type (8:34), after the restart forced a fresh sign-in. Workday drew the saved "Mobile" back a moment after the extension's write failed. The record stayed "Not in this list" (matchSaved logged "already holds Mobile"), and the helper, with no options to choose from, gave up. The new loop's repairs never ran: they come after a page has no open questions.
- **Extension 1.32.5:** each field in the agent's report carries `picker` (`d.picker`, Workday's `data-uxi-widget-type="selectinput"`).
- **EEO wordings (extension 1.32.5, same release):** on the same Verizon run, "Please provide your Gender" and "Please provide your veteran status" were asked on the Queue page ("Complete personally") though the profile had both. `autofill-fields.js` `classify` matched neither: the EEO intents allow only listed words and "provide" wasn't one, so `eeoText` made them `manual`. `PICK` now also allows provide, specify, share, enter, give, tell us and my ("I identify my gender as"); the Hispanic intent allows latino/latina/latinx/spanish ("Are you of Hispanic, Latino, or Spanish origin?"). Questions the profile can't answer stay yours: military service ("a protected status answer cannot establish absence of all veteran service"), a military spouse, relatives at the company, a non-compete. Your answer to those is saved and reused when you tick it for any company. Tests: `extension-autofill-fields` (Verizon's wordings and the other verbs; a scratch copy with the old word list classifies both Verizon questions `manual`), `extension-workday-disclosures` (Verizon's two dropdowns filled with "Female" and "I am NOT a Protected Veteran" from the profile).
- **Agent 1.9.1:**
  - `lib/loop.js`: `pickBox` (report `picker`, or type `combo`); `drifted` and `repairable` skip pick boxes. `keepLabels` (moved here, pure): a refilled page keeps the first fill's group and reason, so an AI draft stays marked for review instead of reading "Already answered".
  - `chrome.js`: `values()` leaves out search-and-pick boxes (Workday's prompt and `searchBox`, `role=combobox`, `aria-autocomplete`, react-select), matching the extension's `read()`. `fillPages`: open questions are looked at again once, 2 s later, before the helper or the user is asked (repair `recheck` in the `loop` line). Every refill (recheck, helper step, Next repair) keeps the labels. The Next repair retypes only an answer that really differs (`sameAnswer`, not `!==`).
  - `assist.js` `refusedBoxes` never names a picker: typing into a search box only searches.
  - `pipeline.js`: no `GET /api/agent/jobs/null/match` for a pasted link (a 404 that also used up one of the paced 30 s request slots on the live site).
  - Tests: `agent-loop` (pick boxes, `keepLabels`, source checks for the read-back, the recheck and the match), `agent-assist` (a picker is no refused box). e2e cases 26 (Workday picker: tag shown, box emptied, words dropped on blur) and 27 (a saved answer drawn back 1.5 s late), both modelled on the live run.
- **Verified 2026-12-21 (Windows, Node 26):**
  - e2e on the unfixed 1.9.0 code with the new cases: 1–25 ok, `not ok 26` (the run stops at the first scored failure). With the fix: all 27 ok, "faults handled 6/6, sends 0". In the kept log, 26 ends with `"repairs":[]` (no recheck, no drift), so the read-back was what failed it; 27 ends with `"repairs":["recheck"]`.
  - Node: agent, extension and web suites all pass after the last change.
  - Live, local board, the same Verizon Workday item, agent restarted on 1.9.1 and the item sent back (the Queue page's Try again call): signed in, page 1 passed with no drift (Country Phone Code), Next twice, page 3; the recheck took the open questions from 6 to 4, all personal ones the agent must not answer (a non-compete, family on Verizon's board, military service, a military spouse): needs_you. Nothing sent.
- **Not done:** e2e fixtures are not live proof of every Workday picker (R-H2); only Verizon's form was run live. The "1 question need you" wording is left as it is (a web regex, `NeedsForm.jsx` `OLD_RESUME`, matches it).

### Done 2026-12-21 (apply agent 1.9.0: the fill loop checks and corrects itself within budgets; scored fault cases) — no migration
- Why: the two outside specs' "feedback loops" and harness (`docs/always-on-agent.md`, "The fill loop from the specs"). The agent already pressed Next three ways, retyped refused date boxes and had the 3-try stuck-page helper; it didn't notice a site rewriting a filled answer, didn't retry a field a page emptied, and had no page or time budget beyond 10 pages.
- `agent/lib/loop.js` (pure, `test/agent-loop.test.mjs`): `BUDGET` (12 tries a page, a page seen a third time = `no_progress`, 15 min a fill, 1 drift repair), `sameAnswer`, `drifted`, `repairable`, `Progress`.
- `chrome.js`: `fillAll` wraps `fillPages` with a `Progress` and returns `loop` stats (one `loop` line in agent.log). `holdValues` reads typed boxes back after 2 s and types changed answers again once from the fill's report; a second change stops with `drift` before Next. A Next that didn't move with marked fields refills the page and retypes their answers once before the helper. `typeInto`, `values`, `pageKey` added; `typeRefused` uses `typeInto`.
- `pipeline.js` STOPS: `drift`, `no_progress`, `step_limit`, `time_limit` (all "Nothing was sent").
- `agent/checks/e2e.mjs`: Workday fixture faults `/drift/`, `/drift-always/`, `/nextfix/`, `/loop/` (cases 22–25) and a scorecard: 4/4 handled, 0 sends. All 25 cases pass; `node --test test/agent-*.test.mjs` 60/60.
- Not taken from the specs: persisted checkpoints across restarts (a stopped fill rebuilds from the profile and saved answers; a send re-checks every approved step), automatic fixtures from traces. Unchanged: R-A1, nothing submits without the approved summary.

### Done 2026-12-21 (apply agent 1.8.0: idle runners ask at shared slots, the Queue page says when the agent last checked, a Linux service, an update check) — no migration
- Why: `docs/always-on-agent.md` (branch `feat/always-on-agent`). The user wants the agent ready to run in each user's own cloud, with the host to be picked later. A runner that never sleeps, polling every 2 min, would keep Neon Free awake for good (about 180 CU-hours a month for one; past 100 the board is down for everyone). What's built is hosting-agnostic: steps 1–3 and the update part of step 5.
- **Rust:** `queue::next_poll_at` (next multiple of the slot since the Unix epoch, strictly after now; new `Config::agent_poll_slot_minutes`, `AGENT_POLL_SLOT_MINUTES`, default 60, held to 1..1440). `GET /api/agent/queue` adds `nextPollAt`, `pollAfterSec`, `pollSlotMinutes`. `GET /api/me/queue` adds `agent: {seenAt, nextPollAt, slotMinutes}` (`db::voice::agent_last_seen`). Unit test `idle_agents_ask_at_shared_slots`; integration test `idle_agents_ask_at_shared_slots_and_the_queue_says_when_the_agent_last_checked`. `compose.yaml`'s dev API sets `AGENT_POLL_SLOT_MINUTES` to 2, so a job queued locally is picked up while you watch.
- **Agent 1.8.0:**
  - `lib/poll.js`: idle looks happen at the slot from `pollAfterSec`, counted from the read, plus up to 20 s of spread, capped at 3 h. Busy looks are every 30 s: auto-apply moving, a pass that just started work, or an item waiting on the user for under the new `approvalWatchMs` (10 min; was 30). `quietHours`/`timeZone` skip idle looks. With no slot, `followBoardSlots: false`, or a board that didn't answer, it looks every `watchIntervalMs` as before.
  - `run.js --window <min>`, for scheduled platforms: stops once nothing moves, or when the time is up.
  - `pass()` counts what it set going, so an auto-apply wake is watched instead of waiting for the slot. Exit 3 means nothing to run.
  - `startup.js` on Linux: a systemd user service (`lib/service.js`: `Restart=on-failure`, `RestartSec=60`, `RestartPreventExitStatus=3`, `UMask=0077`), started with `enable --now`, or only `enable` while a hand-started runner holds `runner.lock`. It prints `loginctl enable-linger` when linger is off, and without systemd it prints the `nohup` line.
  - `lib/updates.js`: once a day, idle, it reads `/downloads/agent.json`. `autoUpdate` is `notify` (default; once per version, console and Telegram), `install` (reruns the board's installer with both keys and `accounts`, under `systemd-run --user --scope` when it runs as the service; never over a git checkout), or `off`.
- **Installers and packer:**
  - `web/scripts/pack-extension.mjs` adds the zip's `sha256` to `agent.json` and `extension.json`, and `install-agent.sh`/`.ps1` check each zip against it before unpacking.
  - `install-agent.sh` on Linux: when `ldd` finds Chromium's libraries missing, it runs Playwright `install-deps` as root, or prints the one `sudo` command and stops. On a machine with no browser it says to open Connect on a phone. When `startup.js` made a running service, it starts no second `nohup` runner.
- **Web:** `web/src/agent-status.js` drives one line on Queue's apply agent card and on Auto-apply: "Apply agent: on, last checked 12:00. Next check about 13:00", "on, checked a moment ago", or "not seen since 09:00. Its jobs wait until it's back" (a notice, shown after a slot plus 10 min). The card's button reads "Apply agent settings" once an agent has connected.
- **Docs:** `docs/agent-apply.md` new section "When the agent looks" (plus the queue-read row and troubleshooting); agent README (config keys, Linux, 1.8.0 timing); CODEX §1, §4.8, env and index lines; the status column of `docs/always-on-agent.md`; folder contexts.
- **Verified 2026-12-21:**
  - Rust, in Docker: `cargo fmt --all --check` and `cargo clippy -p api --all-targets -- -D warnings` are clean. `cargo test -p api`: unit 99/99 (1 ignored), integration 83/84. The failing one, `the_ai_match_embeds_with_cloudflare_when_set` (the jobs-that-fit search, api.rs:6486), fails the same way on a rerun against the local compose database, and passes with this change on a fresh database (`jobboard_fresh`, migrations applied, dropped after). So the cause is the volume's accumulated jobs, not this change.
  - Node: agent, extension and web suites 351/351 (new: agent-poll 10, agent-service 3, agent-updates 5, web-agent-status 5). `npm run build` in web.
  - The real `agent/run.js` against the local dev API (`docker compose up api`, a throwaway dev user): `--window 2` stopped at once with nothing to do. Watch mode said "Nothing to do: next look about 07:00 PM, the board's shared time", and the queue read then carried `seenAt`.
  - Wired locally the way a tester uses it: `docker compose up -d api`, Vite (`.claude/launch.json` `web-local`), and this checkout's `agent/run.js` with the existing local test home (`JOBBOARD_AGENT_HOME=~/.jobboard-agent-local`, `portalUrl` `http://localhost:5173`, keys of a local dev account). It looked at 7:59:24 PM and at the 8:00 slot (8:00:18, the spread), the queue read said `slotMinutes: 2`, and that account's Queue page said "Apply agent: on, checked a moment ago." `seenAt` moves at most every 5 min (`AGENT_SEEN_MINUTES`), so with 2-minute slots "last checked" can trail by a few minutes; with hourly slots every look shows.
  - The Queue page in a 375 px browser, with a prepared application: the status line shows, nothing is wider than the screen (the tab strip scrolls), and the whole summary, the "I read all of it" box and Submit are reachable. The Auto-apply page shows the line too.
  - Linux: `node agent/checks/e2e.mjs` in a `node:22-bookworm` container (linux-x64, `playwright-core install --with-deps chromium`, headless with the extension): all 21 cases ok. `startup.js on` there (no systemd) printed the `nohup` line.
  - `npm run check:context` fails only on `.codex/` (from 03e4362, before this change); the new files pass when checked against a scratch index.
- **Not done or not verified:**
  - Not built: the hosting choice (the user's: later), step 4's per-cloud setup, step 6 (remote window), step 8 (runner id), the sandbox cases of step 9, and the board-starts-the-runner variant (**Owner**).
  - Not verified: arm64; the systemd service on a real Linux machine (containers have no systemd: only the no-systemd path ran); `autoUpdate: "install"` end to end (only its commands are tested); the live board (needs a deploy).
  - Deploy note: agents older than 1.8.0 don't read `pollAfterSec` and keep 2-minute polling. 1.8.0 runners on PCs now start new jobs at the next hourly slot instead of within 2 minutes; set `AGENT_POLL_SLOT_MINUTES` lower if that's too slow (Neon cost: about 15 CU-hours a month at 60, about 30 at 30).

### Done 2026-12-21 (a board timeout no longer blocks an employer's sign-in; agent 1.6.3, then 1.7.1 merged with the Muse removal) — no migration
- Found running this checkout's agent against the local board: Mass General Brigham's Workday stayed at sign-in. On 2026-12-18 the extension's request to the (then failing) local board timed out mid sign-in ("The job board took too long to answer"); `lessons.js` kept that as a failed sign-in for the whole site, so every later run stopped with "I didn't try the same login again", though Workday never refused a password.
- `lessons.js` `boardTrouble({why, pageSays})`: the extension's own board-failure words (timeout, unreachable, key turned off; `extension/autofill-api.js` `request`) with nothing from the site. `signInFailed` doesn't keep those, and `signInPlan` lets go of such a hold an older agent kept. A site that said anything (wrong password, locked) is still held until the user answers the form, as before.
- Verified: `test/agent-lessons.test.mjs` 2 new tests (fail on the old code, pass now); agent + extension suites 321/321. Not done: the item that already went to "needs you" stays there until the user answers its form or re-queues it; a sign-in on the real MGB Workday wasn't run by me (R-A4).

### Done 2026-12-21 (tailoring from a PDF resume; asks which resume; changes in green in the preview)
- **PDF to LaTeX, whole:** `web/src/latex/fromPdf.js` reads a resume PDF in the browser (pdf.js: lines, sizes, bold/italic from font names, right-aligned dates, bullets with or without a bullet character, links; running headers/footers dropped) and writes Jake's Resume through `jake.js` `writeResume`. No line is dropped; `missing` lists any word that didn't come across. Before this, the only route was "My profile", whose parser keeps contact/education/experience/skills only, so projects and other sections were lost and long titles cut. `web/src/resume-latex.js` gives any resume as LaTeX; `PdfViewer.jsx` exports `openPdf`.
- **The tailor panel lists every resume** (LaTeX ones, PDFs read into LaTeX, Word files shown but disabled) with its match; the best match is loaded into the editor; **pressing Tailor, or the board's `&go=1`, asks which one** and loads the pick before tailoring. `&auto=` picks by itself (LaTeX first, else the best PDF if every word came across). The editor's "Start from" has **A resume I uploaded (PDF)**.
- **Preview:** while the writer's changes land, the preview compiles each with the changed bullets/skills in green (`diff.js` `highlightChanges`; display only, never saved; phase `live`), then the fit's versions (new phase `fitting`), then the clean result. Stages now 0.4–0.9 s apart. `PdfViewer` keeps the old pages until the new ones are drawn (no blank flash).
- Verified: 65 tailoring tests pass (new `test/latex-from-pdf.test.mjs`, `highlightChanges` in `tailor-live`); web build passes. Four real resume PDFs of the user's (on their machine only; not committed) convert with no missing words, and their LaTeX reads as units, converts to every format and passes the check. A temporary local page (deleted) with the real editor/panel, a fake API and the real compiler: the chooser, switching resumes, a PDF read in the browser (50 lines, every word) and compiled on one page, green changes in the preview growing with each change, the editor's "A resume I uploaded". Not done: a signed-in run against the real API and model.

### Done 2026-12-20 (auto-apply jobs in the agent's own browser start at once; extension 1.32.4, agent 1.6.2) — no migration
- Found by the apply sandbox: for a user whose own browser isn't running, auto-apply jobs (Greenhouse, Lever, Ashby…) were done by the extension inside the agent's browser only on its 5-minute idle poll, once to fill and again to send (~12 min). `GET /api/agent/queue` now also answers `autoApply: {ready, moving}`, counts only, never which jobs (`db::queue::auto_apply_counts`: `ready` = what `autoapply/next` would hand out now, same stages and daily-limit rule; `moving` = under way, or waiting on the user for under 30 min, excluding jobs held over the day's limit). With `ready` the runner calls the extension's new worker global `agentAutoApplyWake()` (DevTools only, like `agent*`; returns `{ok, running}`); while `moving` or one of its own items waits on the user for under 30 min it looks every `busyIntervalMs` (30 s, new setting) instead of 2 min, and keeps its browser open while auto-apply jobs run. Old extension without the wake: logged, nothing else changes.
- Verified: new integration test `the_agent_hears_how_many_auto_apply_jobs_wait_but_never_which` (+ neighbours) pass, `cargo fmt --check`, clippy `-p api -p db` clean; new extension worker test; `node --test test/agent-*.test.mjs test/extension-*` 319/319; `node agent/checks/e2e.mjs` 21 cases ok; sandbox rerun 62/62 with cleo's Ashby 12.2 → 1.2 min (whole run 12.5 → 5.5 min). Not verified: the live board (needs deploy; an agent 1.6.2 against an older board just sees no counts), CODEX.md not updated (it has the owner's uncommitted edits).
- During the run Docker restarted itself once (every container exit 255, Postgres crash recovery) while two cargo builds and a second session's Postgres ran; `job-pg-1`/`job-api-1` came back with no data lost.

### Done 2026-12-20 (Muse and the agent's Claude Code tools removed: auto-apply and the PC runner are the only fillers; agent 1.7.0)
- Owner's call once the apply sandbox (`scripts/sandbox/`, 2026-12-19) proved extension auto-apply and `agent/run.js` fill, wait for the approval and submit exactly once. R-A1 is unchanged for both: nothing submits without the user's approval of the exact summary.
- **Rust:** `crates/api/src/muse.rs` deleted with its routes (`/api/mcp`, `/api/muse/resume`, `/api/me/muse-tokens`, `/api/me/workday-muse`: 404 now; test `muse_is_retired`), `Actor::Muse`, the Workday-to-Muse filter in `agent_list`/`agent_claim`, and Muse-only helpers (`accounts::fields`, `connectors::mail_for_application`, `workday_login::login_of`, `matching::pick_for`). `db::claims` keeps only the PC agent's claim (`claim` without the Workday rule, `release`, `on_auto_host`); `queue::PC` names it. Old `muse` keys reach nothing; their stale claims (≤30 min) just run out. **No migration** (R-F1): `claimed_by` still allows `'muse'`, `users.workday_to_muse` stays, unused.
- **Agent 1.7.0:** `agent/mcp.js` and its `@modelcontextprotocol/sdk` and `zod` deps gone; `npm start` now runs the runner. `browser.lock` stays between the runner (`watch`) and the check scripts (owner `check`, was `mcp`); `runner.lock` unchanged. README, contexts updated.
- **Web:** Auto-apply page loses the Muse card, Workday-to-Muse switch and the `claude mcp add` line; Queue page labels say "the apply agent" only; Privacy drops the Meta/Muse and Claude Code paragraphs; Settings lists an old Muse key as "Muse (retired)" (no setup link) so it can be disconnected; an approval card for a summary Muse filled says nothing will send it.
- **Docs:** `docs/agent-apply.md` (two workers, Muse section removed), CODEX R-A1/A5/A9/B6/E5/E10/H2/J1–J4 (R-J4 is now the retirement note), §1, §4.4, §4.6, §4.8, indexes; CODEX-RULES.html; AGENTS.md non-negotiable 1; CURSOR.md; folder contexts.
- Verified 2026-12-20: `cargo fmt --check`, `cargo clippy --workspace --all-targets -D warnings`, `cargo test --workspace` against pgvector Postgres (accounts 215, api unit 98, api integration 82 incl. `muse_is_retired`, tailor 2, db 1); `node --test test/agent-*.test.mjs test/extension-*.test.js test/extension-*.test.mjs` 318/318; `node agent/checks/e2e.mjs` all cases ok; `npm run check:context`; the web bundle builds (esbuild, no warnings; `vite build` not run). The apply sandbox, run against this change's own API (a separate container on :4201 and its own Postgres): **62/62 checks**, ana by the extension, ben and cleo's Workday and company-site jobs by the agent runner (claimed, filled, approved, submitted once). Not verified: a real browser view of the changed pages.
- Not changed: CODEX §4.5 (the web pages line still says "agent/muse labels" and "agent/Muse setup") and the per-file Web index line, because the owner had uncommitted edits on exactly those lines; fix them when those land.

### Done 2026-12-19 (apply sandbox: queue → fill → approve → submit, several users, fake employers)
- New `scripts/sandbox/` (`node scripts/sandbox/run.mjs [--chrome]`): the real Rust API as a second dev container (`job-sandbox-api`, :4200) on its own database `jobboard_sandbox`, AI keys blank and outbound HTTP sent to a dead proxy; the real extension (Playwright Chromium, or installed Chrome through the DevTools pipe) and the real `agent/run.js` (unchanged, network rules added by a preload); fake Greenhouse, Lever, Ashby, Workday and a careers site on their real-looking https addresses through request interception, with `--host-resolver-rules` so nothing else resolves. The script plays each made-up user (answers open questions, approves with one edited answer, retries a refused send only after the employer's ledger shows nothing arrived) and checks every submission against its approval. No product code changed.
- Verified 2026-12-20: three users at once (extension in Chrome 159; extension in Chromium plus the agent; the agent alone), nine applications, two postings shared between users: **62/62 checks** (each submitted, reached its employer exactly once, exactly the approved values and the user's edit, required file and agreement present, no other user's details, one user's key can't read another's application). Lever refuses each applicant's first send: the extension stopped (`submitting → needs_you`, after its 2-minute confirmation wait) and never resent; the retry arrived once. Also passed alone: ana in Chromium and in Chrome (21/21 each), cleo (20/20).
- Found: an auto-apply job of a user whose own browser isn't running is picked up by the extension inside the agent's browser only on its 5-minute idle poll, once to fill and again to send (cleo's Ashby: ~13 min, everything else under 3 min). A send the site visibly refused is still reported only after the 2-minute wait, as "may well have gone through". In one of four Chrome runs the extension never asked for work (not reproduced since; `SANDBOX_DEBUG=1` logs targets and auto-apply state). The extension's first start opens the live board and checks its update file before it's connected (blocked here).
- Not verified: real employer sites, AI drafts/answer matching/assist (off in the sandbox), Muse and the Claude Code tools (out of scope: owner wants them retired once auto-apply is proven), sign-in with account creation or emailed codes.

### Done 2026-12-19 (tailoring: no window, changes live in the LaTeX editor; more formats)
- The tailor engine window is gone. The panel holds the choices (Mode, **Format**, Fit to one page; kept in `localStorage`, no more "remember"/"Change") and, at its bottom right above the editor, the run's steps as a row with what the current one is doing and a seconds counter. Every change lands in the LaTeX editor as it's made (read-only meanwhile): the template, the writer's rewrites one part at a time (`latex/diff.js` `rewriteStages`, ≤ ~4.5 s, not paused for `?auto=`), the truth check's restores, each page-fit version. Changed lines and words stay marked (`changedSpans`, a CodeMirror field in `pages/LatexEditor.jsx`); the newest flashes and is scrolled to inside the editor. The preview shows each page-fit version as it's compiled. `?go=1` now starts at once with the last choices.
- New formats beside Jake's and the resume's own LaTeX: **Modern**, **Classic**, **Compact** (`web/src/latex/formats.js`), this site's own layouts on Jake's commands, Latin Modern only. `jake.js` now reads Jake-style bodies (`\resumeSubheading`, `\resumeProjectHeading`, `\resumeItem` lists), so any format converts to any other, and shares `readResume`/`writeResume`/`convert`. The page takes `&template=modern|classic|compact`; the agent's config still sends only `jake`/`own`.
- Fixed: the one-page fit read "pages unknown" whenever Siglum served a compile from its document cache (a hit has no log; pdfTeX compresses the page tree), so a second run, or one that changed nothing, could end in "Couldn't compile here to count the pages". The fit's compiles now skip that cache (`compileSource(text, { fresh: true })`). Also: the editor's text is dark in dark mode too (it's white in both themes; plain text was pale grey).
- `web/package.json` now declares `@codemirror/state` and `@codemirror/view` (already installed through `codemirror`, same versions).
- Verified: 61 tailoring tests pass (new `test/tailor-formats.test.mjs`, `changedSpans` in `test/tailor-live.test.mjs`); web build passes. A temporary local page (deleted) ran the real editor and panel with fake API answers and the **real in-browser compiler**: all four formats compile, as written and at fit level 3; Modern, Classic and Compact runs end on one page (Classic went through tighter layout, shorter bullets and one dropped bullet, each shown in the editor and the preview); a second run in a row now fits instead of failing; light and dark checked. A real run (sign-in, Rust API, the reserved model) was not done.

### Done 2026-12-19 (agent pairing: no keys in the install command)
- The Auto-apply page's command carries no keys. `install-agent.*` asks `POST /api/agent/pair` for a short code and a secret, opens `/auto-apply?pair=<code>`, installs meanwhile, and polls `POST /api/agent/pair/claim`; the page's "Connect this computer?" (`POST /api/me/agent-pair`, recent sign-in) approves it, and the claim returns both keys once. Only hashes of code and secret are stored (migration **027** `agent_pairings`, 15 min); keys are made at claim time. Older agent keys are turned off only once there is room for the new pair. Keys passed as `JOB_BOARD_AGENT_KEY`/`JOB_BOARD_EXTENSION_KEY` still skip pairing. Daily cleanup deletes expired pairings.
- **Apply migration 027 before deploying** (migrate.yml verify, then apply).
- Verified locally: migration applied twice, `cargo fmt`, new integration test `agent_installer_pairs_and_collects_its_keys_once`, curl smoke test, and a live run (keyless installer, Connect on the page, keys collected, each key limited to its own routes). Docker had hung for 18 hours; restarted (stale `docker-secrets-engine\engine.sock` moved aside).

### Done 2026-12-18 (Auto-apply page: one command, like Autofill)
- `/auto-apply` cut from 558 to ~260 lines: a missing resume/profile line only when missing, a status card for Greenhouse-type jobs (the extension in this browser), and "Set up the agent", which makes both agent keys and shows one install command (`agentInstallCommand` in `web/src/extension.js`) with folded Options (sign-ins, no window, tailoring). Muse and How it works are folded.
- New `web/public/install-agent.ps1` / `.sh`: Node 20+ check, agent into Downloads/job-board-agent with the extension beside it, `npm install` + `npm run setup`, merges `config.json` (keys, choices; other settings kept), stops a running runner, starts it now and at sign-in. The `.ps1` runs in its own scope so `irm | iex` leaves nothing in the session.
- Verified on Windows PowerShell 5.1: fresh install, update (packages kept, settings kept), both refusals, and the page's flow end to end (keys made on the local board, installed, the agent connected its own extension headless and worked a queued job). The `.sh` ran under Git Bash, not on macOS. Web build and 7 web tests pass.

### Done 2026-12-18 (extension 1.32.3)
- Merged onto `dev` (1.32.2): Workday disclosure menus are waited for, their choices kept for the queue, and exact saved answers retried locally (`savedAnswer(…, exactOnly)`). A protected-veteran answer alone doesn't establish military history. Tyson's gender and race/ethnicity wording is recognized and matched to explicit profile choices; the US country suffix is ignored, non-Hispanic qualifiers need an explicit No, and ambiguous options stop. EEO options keep up to 240 characters in the summary.
- Auto-apply never takes over your window: `reveal` (a hidden search box listing nothing) brings the run window forward only with "Open auto-apply windows in front" ticked; otherwise it answers `{ shown: false }` and that box comes back as a question. Windows still open unfocused. New worker test; R-I5 updated in CODEX.md and CODEX-RULES.html.

### Done 2026-12-18 (agent 1.6.1, local only)
- Visual navigation on unfamiliar employer pages (scoped entry, section and dismissal controls, rechecked and verified; approved replay reuses only a verified route). Job boards that list other employers (Built In) are never the application. Labelled Apply buttons ("Apply to <title>") are pressed. Bot checks, Apple ID/Google sign-ins and Workday's Security Check stop with that reason. Headless by default; headless never waits on a window. Connects with `dev`'s `extensionToken`. `scripts/live-form/local-agent.mjs` runs it on the local board with test data and files blocked and approvals never sent.

### Done 2026-12-22 (MINA removed; AI tags by Gemini on the site, after the collect)
- Owner: "remove this MINA API thing… use some other model… do the job properly". MINA (qwen3:8b on devarshi-pc via Tailscale) was unreachable on every collect 2026-12-20..22: `tags.review` showed `tagged: 0, unavailable: true`, 230-350 new postings a run left on rules. The board has been rules-only since at least then.
- Model choice (checked online + on the project's keys, 2026-12-22): Groq's free plan is now 100 requests/day/model and its 4 free chat models are already used by board check/tailoring (limits per org); Cerebras is a $5 trial; Mistral's free tier has no API; OpenRouter free is 50/day without credits. Gemini's free tier on the existing Vercel key: `gemini-3.1-flash-lite` 7/7 labeled postings (~1 s), its `-preview` 6/7; Gemma 4 and full Flash models 503/429; `gemini-2.5-*` closed to new users. 15 requests/min per model (from the 429), no published daily cap.
- AGENTS #4 forbids AI keys in GitHub Actions, so (owner's choice) tagging moved to Vercel: migration **028** (`jobs.ai_tag_key/ai_tag_model/ai_tag_quote`), `POST /admin/ai-tag` (Node, `CRON_SECRET` bearer, 45 s a call, `api/index.js` maxDuration 60), `ai-tag.yml` + `ai-tag.sh` after collect/collect-source (gate as translate; up to 40 calls, 30 s apart). Pool paces each model, moves past 503/12-s stalls, sets aside spent/missing models; 4 requests in flight (first live run, one at a time, did 2-9 postings a 45-s call; now ~17). `upsertJob` (both backends) keeps the AI verdict while `ai_tag_key` matches the stored text and clears it on edits; backfill-derived and reclassify keep AI verdicts per row (no more global `AI_TAGGING` switch, which had frozen sponsorship on every US row during backfills). Collect no longer tags; `storedTags` and the Amazon-label reuse are gone (the key covers them). `npm run tags:mina` -> `tags:check`.
- Dry run on 40 real recent postings from Neon (nothing written): 37 tagged, 3 rejected by validation, 11 role changes (spot-checked against the JDs: Meta robotics-AI infra SWE -> MLE, Google Control Plane for ML workloads -> MLE, Amgen cybersecurity data scientist -> SECURITY), 0 sponsorship changes.
- Live (main b34be69): migration 028 applied with `migrate.yml` before the code; a rolled-back transaction on Neon proved the real pg.js upsert/save/read (Postgres md5 = JS key; kept on same text and empty re-fetch, cleared on edit). Dispatched `ai-tag.yml` runs: 110 postings tagged, 3 marked no-answer, ~16 a call; all 7 sponsorship verdicts so far quote the JD (e.g. Caterpillar "Visa sponsorship is available with this position."). Backlog 9,779 unread visible US postings, read entry/mid first by the post-collect runs; the free tier's daily cap (unpublished) will show as `quota: true`. Fixed on the way: one request at a time did 2-9 a call (now 4 in flight), and a resting model's slot past the deadline was reported as an outage. Repo variables `MINA_BASE_URL`, `MINA_MODEL` and secret `MINA_API_KEY` deleted.
- Tests: `test/ai-tags.test.js` rewritten, new `test/ai-tag-store.test.js`, `/admin/ai-tag` cases in `test/api-security.test.js`. Locally (no better-sqlite3 binding / OpenTelemetry) run through scratch shims onto `node:sqlite`: 653/654 pass (the one fail is the shim's null-prototype rows in an unrelated deepStrictEqual).

### Done 2026-12-22 (extension 1.32.3: new or renamed resumes reach the extension at once)
- Owner's report: deleting a resume and uploading a new one didn't reach the extension; a new resume (or its title) should show at once with no update/reconnect. Causes: the worker cached the profile (resume list included) for 10 min; the side panel and an open Autofill panel drew their list once; a Fill whose picked resume was deleted attached nothing ("Choose or attach a resume"); an auto-apply step picking a just-uploaded resume could fail "no longer on your Resumes page" from the stale list.
- Worker (`autofill-api.js`): `resumesKey` fingerprint of the list (id, title, tags, default, file name/sha, updatedAt, parseStatus; any order). `getProfile` rechecks a cache older than 30 s with `GET /api/autofill/resumes` and refetches if it differs; takes `fresh`. New `autofill:resumesChanged` (from `board-version.js` on `job-board:resumes`, connected board's top frame only, 2 s throttle) drops the cache when the board's list differs. Both write `resumesRevision` to local storage; popup.js / popup-tailor.js / autofill.js watch it with `storage.onChanged`.
- Panel (`autofill.js` `syncResumes`): redraws the portal resume rows (tailored ones stay), keeps your pick while it exists, else picks the best match (also when there were none before). Runs on `resumesRevision` change (deferred during a Fill), at the start of every Fill, and once in `ready()` before an auto-apply step says its resume is gone. The approved-summary path still refuses a deleted approved resume (R-A1: the approved summary names it). Side panel forgets a deleted `autofillDefault`.
- Board (`web/src/extension.js` `watchResumesForExtension`, wired in `main.jsx`): posts `job-board:resumes` after any `/api/me/resumes*` write and whenever the `['resumes']` list comes back different (covers changes from another device when the board loads); a `BroadcastChannel` makes other board tabs reload `['resumes']`, so a new title shows on the Queue/Autofill pages too. Server unchanged (queue `resume_id` already `ON DELETE SET NULL`).
- Copies older than 1.32.3 need this one update (updates.js notice); after it nothing else does.
- Verified: `node --test test/extension-*.test.js test/tailored-local.test.mjs` (4 new worker tests), web build, `check:context`; a throwaway Playwright run with the unpacked extension and a stub board: delete+upload, rename (board nudge) and a silent replace (no nudge, Fill) all reached the panel and side panel, and Fill attached the new file. Not verified: on the deployed board signed in (the board's nudge was posted by the test, not by the real Resumes page).

### Done 2026-12-22 (levels live: DB applied; ranges, payback, "preferably", misspelled headings)
- Deployed e1920c4 to main, ran the overdue 03:00 UTC slot's `collect.yml` by hand (AI tagging on): it relabelled Amazon's qualifications (Robotics #23238 now mid, 2 yrs) and re-derived every row it fetched. Then `backfill-derived --apply`: 2,790 rows; entry 2,228 -> 1,842, mid 1,511 -> 1,493, none 2,921 -> 2,760, senior 11,357 -> 12,914, senior+entry/mid 992 -> 0.
- The live check found written-out ranges read by their top ("Two to three years" -> 3 sent US Bank's "Software Engineer 1" to senior). A range now asks its low end: spelled out, "between N and M years", "N or M years". That exposed older gaps that had landed on senior by accident, now fixed: a product's "payback in one to three years" read as experience (Carbon Robotics; every "not experience" lead-in now covers a range's second number too); "N years of …, preferably in healthcare" taken for a preferred line (Banner Health; "preferably" before a field leaves the years required); a misspelled "Preferred Qualificaitons" heading not seen (Microsoft #42992).
- Second apply (main @ 50c5ba0): 73 rows committed, as the dry run on somya @ 06f86a0 proposed; level changes senior -> mid 16 (US Bank, Clera, Raydar ranges), senior -> entry 3 (Raydar "One to eight years"), entry -> senior 1 (IBM TS/SCI, asks 10+ years).
- Amazon rows outside the collector's window (newest 400 per search) keep unlabelled text until they age out; those asking 3+ in their basic list read senior either way.
- Left as is: Truist "Data Scientist I" asks 4 years only under Preferred ("if candidate lacks graduate degree"), so it reads senior under the preferred-years rule; Carbon's "Worked as … for 5+ years" isn't read (a "for N years" lead-in looks like company history), senior from its title.
- Verified: live board after the second apply: Entry + SWE 606 jobs (915 before), pages 1-2 have no senior-flagged rows (only "Member of Technical Staff" titles, asking 1 year or labelled by a new-grad list); the reported Microsoft #53391 (4 yrs), Intuitive #53737 (8) and #53395 (6) are senior. DB levels now: entry 1,844, mid 1,509, none 2,760, senior 12,896, both 0; 41 real postings re-read against their full text; each new rule fails a test when removed; `npm test` locally 628 pass, 16 fail only for the missing `@opentelemetry/api` / better-sqlite3 binding; `check:context`.

### Done 2026-12-21 (levels: senior roles out of Entry, one reading per posting)
- Owner's report: with Level "Entry / new grad", the board listed Microsoft "Senior Software Engineer" (entry · 1+ yrs) and Intuitive "Staff Software Engineer" (entry · 8+ yrs). Causes: the entry/mid/early filters never checked `is_senior`; `is_entry_level` came from the lowest number anywhere in the text (a preferred "1 year"); source labels beat the text; flags were set independently (1,684 rows were both senior and entry/mid); the backfill never recomputed `is_senior`; the logic lived in four places.
- Now one reading, `levelOf` / `levelFlags` / `storedLevelFlags` in `normalize.js` (collect, backfill, SQLite boot pass, translate), with exclusive flags. Years = the posting's main requirement (`experienceProfile().required`, R-C4): required sections over preferred, alternative degree paths left out, preferred years only when nothing required states years, a degree offered instead of years = 0. Filters: entry/mid/early add `is_senior = 0` (pg + sqlite); the level pill checks `is_senior` first.
- `amazon.js` labels `Basic Qualifications:` / `Preferred Qualifications:`: joined unlabelled, Amazon's stock preferred "3+ years of full software development life cycle" read as the bar. `ai-tagger.js` treats a stored text that differs only by those labels as unchanged (no model re-ask per Amazon row). Embeddings, the match-skill cache and the board check re-read relabelled Amazon rows once (their text hash changes).
- `collect-source.yml` had no `AI_TAGGING`, so an on-demand run saved rule tags over the stored AI ones (then reused as if current). Fixed 2026-12-22: same AI env as `collect.yml`, timeout 30 -> 45 min (15 fetch + up to 15 tagging + save). `workday`/`workday-wide` still don't tag (Workday rows keep rule tags).
- Backfill dry run 3 (somya @ 06d63c8, 18,998 rows, 4,533 changes): entry 2,569 -> 1,850, mid 1,606 -> 1,490, none 2,997 -> 2,776, senior 10,144 -> 12,882, senior+entry/mid 1,682 -> 0. Plus 2 German rows '' -> GOVERNMENT from an earlier restriction rule (hidden by default).
- Known edges, left as is: a posting offering several levels ("Level 2 or Level 3") reads as the highest; a title naming the new-grad track stays entry even when the text asks 4-5 years (Fifth Third, one row); a seniority word with ≤2 years asked is mid, never entry (owner's 2026-11-23 rule).
- Verified: CI (Node 22, full `npm test` + web build) green on b50d3c0, 1c7f7d7 and 06d63c8; locally 623 pass, 16 fail only for missing `@opentelemetry/api` / better-sqlite3 binding; `check:context`; each new reading rule fails a test when removed; 26 real postings re-read by hand against their full text; three dry runs reviewed (30 samples per transition). Apply + live check: see the next entry.

### Done 2026-12-18 (owner error page, no Grafana needed)
- Owner asked whether OpenTelemetry/Grafana must be set up: no. OTLP export in the Rust API (`telemetry.rs`), Node API and collectors (`src/telemetry.js`) is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is non-empty; the five collect workflows pass the secrets, which are empty when unset, so they don't export either. Nothing breaks without them.
- Instead, a zero-setup error page: migration **027** `error_log` (apply before deploy; without it errors just aren't kept and the page answers 503). `api/src/errors.rs`: a tracing layer copies each request's ERROR events (file:line; a panic's own location) into a task-local buffer run by `trace_request`, which stores one row per 5xx (with its panic/first error) and one per other error event; `POST /api/telemetry/browser` stores browser reports (fetch failures grouped by the called route with ids as `{id}`, others by page + script:line). Messages scrubbed (URL paths, e-mails, token-like runs) and cut to 500; no user id/IP/body. Best effort: 1 s timeout, 120 rows/min per instance (`Config::error_rows_per_minute`), cleanup keeps 30 days and at most 50k rows.
- `x-trace-id` is now on every `/api` answer (random id when OTel is off), so the page links a browser report to the server row by trace.
- `GET /api/admin/errors?days&group&trace` (`roles::Owner`: 404 to others, 401 signed out, tokens never) -> groups (count, today, first/last seen, route, code, file:line, message) + newest occurrences. Web: `/settings/errors` (`pages/Errors.jsx`), linked from Settings' owner Usage card. Not `/admin/errors`: Vercel and Vite send `/admin/*` to the Node API.
- Verified: `cargo check`, `clippy -D warnings`, `fmt`, `npm test`, `check:context`, web build; new integration test `error_page_is_owner_only_and_maps_errors_to_where_they_happen` + 5 unit tests in `errors.rs`; full `cargo test --workspace` against the local compose Postgres (027 applied twice) passes except `the_ai_match_embeds_with_cloudflare_when_set`, which fails identically on clean HEAD (leftover jobs in the long-lived local DB, see 2026-12-17). Not verified: on Vercel/Neon (027 not applied there yet; run `migrate.yml` verify then apply before deploying).

### Done 2026-12-18 (AI match score first, saved, fetched ahead)
- Job pane: with AI match on, the ring shows no number (a turning empty ring) until the AI score arrives; the rule score leads only when there's no AI score to wait for (AI off, no readable resume, AI failed) and otherwise stays as the "Rule check" line. The review is asked for alongside `/match`, not after it; one shared query (`web/src/hooks/useMatchReview.js`, never stale in a session).
- Board prefetches the review of the open job and the next 3 (`REVIEW_AHEAD`), one at a time, skipping jobs whose list score is already AI. Kept small because each new review costs one of the user's 40 a day. Stops for the page load on `off` or a 429 (daily cap); any other error (AI busy) ends only that run, so the next selection tries again.
- Since the query never goes stale, `account.js` `onApiWrite` + `main.jsx` drop `match-review`/`match`/`job-fit`/`ai-scores` after any `/api/me/resumes*` or `/api/me/profile*` write (upload, edit, delete, reparse, AI match on/off) and let prefetch run again; otherwise the old score or "off" would stick until reload. The card waits on `isFetching && !data`, so a failed review asked again on reopening doesn't flash the rule score and the old error (an errored query refetching isn't `isLoading` in TanStack v5).
- `semantic::review` cache key now takes the picked resumes by id, not rule-ranking order (skill weights move hourly, so a reshuffle missed the cache with 2+ resumes); keys saved the old way are still accepted.
- Verified: web build, `cargo check`/`clippy -D warnings`/`fmt` for `api`, `npm test`, `check:context`. Not verified signed in (no local API/DB). `AiScores` (the separate "AI resume scores" box) unchanged and not prefetched.

### Done 2026-12-18 (JS test suite 71 s -> 8 s, no test removed)
- `npm test` spent 67 s in `extension-autofill-adapters.test.js` and 15 s in `extension-account-signin.test.js`: the adapters wait by the clock for search results (5-9 s a search, 30 s in a Workday picker) and the sign-in helper's timers ran in real time. Both files now run time faster (20x / 50x), every timer and the clock scaled alike; `TEST_SPEED=1` runs the adapters file in real time. No extension code changed. Added the test-case-reducer skill (`.claude/skills/test-case-reducer`, for shrinking a failing test).
- Verified: `npm test` 629/629 in 8 s wall (Node 25 locally); 24 parallel runs of the adapters file and 12 of the sign-in file under load, no failures; timing mutations in `autofill-adapters.js` caught the same at 20x and real time (4/4 failing, same misses). Not changed: Rust tests (CI test step 48 s, no sleeps, mostly compile; not run here, Docker down).

### Done 2026-12-18 (one-command extension install)
- `web/public/install-extension.sh` / `.ps1`: download the zip to a temp folder (always removed, so no zip is left), unzip into Downloads/job-board-extension (owner: never Documents), write `board.json` naming the board, copy the path to the clipboard, open the browser's extensions page. A run where a browser profile already loads that folder is an update and stops there; refuses a folder holding something else or a git checkout. `extension.js` `installCommand(browser)`; Autofill step 1 is now that command (zip link kept as fallback), step 2 the three clicks (Developer mode, Load unpacked, Cmd+Shift+G + paste).
- macOS runs `curl | bash` with bash 3.2, which reads a UTF-8 byte after `$VAR` as part of the name (`SITE…` -> unbound variable): keep the scripts ASCII and write `${VAR}`. The page shows only the visitor's command (Terminal on a Mac, PowerShell elsewhere) for install and update, in short text.
- Extension 1.32.1: on first install `background.js` `installerBoard()` adopts `board.json`'s board (https or localhost), so a copy from a local or preview board opens and connects there. Before this a local install opened the live site, which has no one-click connect until deploy, so nothing connected.
- Owner wanted the Autofill page minimal: missing-resume/profile line only when missing, update notice only when outdated, one OS-specific command (Mac/Linux share `install-extension.sh`, which now runs on Linux too; tested in an amazonlinux container without unzip/rsync/find/git), Workday sign-in and How to use it folded, Help grow the board removed. `update-extension.sh` honours `JOB_BOARD_SITE`.
- Connect needs no click: the Autofill page connects whenever the installed extension answers for this board and isn't connected (once per visit). An extension set up for another board gets one line saying to set its Job board address. Paste-a-key is only offered to extensions older than 1.32.0.
- Extension 1.32.2: a copy with no key yet accepts the main board or a localhost board page and moves its board address there once the key works (connected copies stay put; tests in `test/extension-autofill-api.test.js`). The Autofill page has no Connect step: installed = one status line (Connecting… / ✓ Connected / another site / Try again); the top update banner is hidden there since the page shows its own.
- Production check: the page builds every command from its own address (dev-only `JOB_BOARD_SITE=` part only on localhost); scripts, extension and `board.json` all default to the live site; the zip has no `board.json`; the built site has no dev addresses (only the LaTeX library's unused default proxy). `web/public/context.md` would have been deployed as `/context.md`: `dropFolderNotes` removes it from `dist/`.
- The scripts print only `Downloading …` and `Done: <folder>`; the load clicks are on the Autofill page under the command (one Install card).
- An old copy that refuses this board (e.g. 1.32.0 set to the live site, or a copy whose folder was deleted but Chrome still runs) makes the Autofill page say: remove every Job Board Capture in chrome://extensions, then the Install card (update notice hidden then).
- Why not fully automatic: branded Chrome removed `--load-extension` in 137 and blocks off-store `.crx` on Windows/macOS; the Chrome Web Store needs a $5 card fee (owner declined, R-D1).
- Verified on macOS via `curl … | bash` against the local dev server: fresh install (33 files, no zip or temp left, path on clipboard, Chrome opened `chrome://extensions`), re-run updates, foreign folder and non-https site refused; web build. Not verified: the `.ps1` (no PowerShell here), the three clicks with a real Load unpacked.
- Merged in the connect-and-filters worktree's 1.32.0/1.6.0 work below, on top of the simplifier commits: its one-click Connect replaces the token step after these install steps.

### Done 2026-12-17 (answer index on Pinecone + junk answers refused)
- Owner's call: saved-answer *questions* get a semantic index in Pinecone (Starter: free, no card, integrated embedding with 5M tokens/month), apart from Neon (R-D2 exception). Upstash was dropped: its docs never say its only hosted model (OpenAI) is free. `accounts/src/pinecone.rs` (client, integrated embedding, one-way owner tag, rebuilds upsert under a new `gen` mark then delete other marks because filtered deletes are async), `api/src/answer_index.rs` (add on save, remove on delete, forget on account delete, fingerprint in `usage_counters` rebuilds on drift, global cap `ANSWER_INDEX_OPS_PER_DAY` 5000). `answer_match::candidates` puts index hits first; the model still only names which saved answer fits (R-A8). Off without `PINECONE_API_KEY`/`PINECONE_INDEX_HOST`; `/api/health` shows `answerIndex`.
- Set up 2026-12-18: Pinecone Starter org (free, no card), index `answers` (AWS us-east-1, integrated embedding `llama-text-embed-v2`, 1024 dims, cosine, field `question`); `PINECONE_API_KEY` + `PINECONE_INDEX_HOST` in Vercel Production (Sensitive). Live until this code deploys. Local copy in git-ignored `.env.pinecone` for `cargo test -p accounts pinecone_live -- --ignored`.
- `MIN_SCORE` 0.25 measured on the live index: rewordings 0.27–0.42, best unrelated hit ≤0.23.
- `AnswerEntry::validate` now refuses bare choices and context-free follow-ups ("No"→"No", "If yes, please explain") as `NotAQuestion`; the extension's batch save lists them under `skipped`. Old rows like that stay listed but are never offered to matching.
- Verified: cargo fmt/clippy, `cargo test -p accounts` (223), `docker compose run --rm cargo test -p api` (81 integration + 2 tailor + 101 unit) on a fresh database. The local Docker volume lacked migrations 018–026 (applied); repeated runs on one DB make `the_ai_match_embeds_with_cloudflare_when_set` fail from leftover identical jobs, which is test pollution, not a bug. Live test against the real index passed (upsert, reworded search, other owner sees nothing, owner delete). Not verified: the deployed server talking to Pinecone (code not deployed yet), end-to-end match quality in a real form fill.

### Done 2026-12-17 (extension 1.31.13, agent 1.5.12, code-simplifier pass + 6 small fixes)
- Behaviour-preserving cleanup across src, agent, bridge, scraper, scripts, extension, web, test and crates (branch `simplify/code-pass`, one commit per folder).
- Fixes: the fill's list fallback looks up saved answers for the job's company like every other lookup (was the address's, e.g. SmartRecruiters/Workday slugs); probe-topstartups.js sends an honest user agent and stops if robots.txt disallows the listing; `resetRateLimits()` also clears the 303 notes; run.js prints the settings path with the platform's separator; run-one.js lists every target; mcp.js/chrome.js headers describe the real submit path (send_approved after Queue approval).
- Verified: node --test (624, all pass), web build, cargo fmt/clippy/test. Not run: Rust integration tests against a database (no DATABASE_URL/Docker here), agent e2e (Playwright not installed), live autofill check, probe-topstartups against the real site.

### Done 2026-12-17 (extension 1.32.0, agent 1.6.0, one-click connect + plainer filters)
- One-click extension connect: the board's Autofill page makes an autofill key and hands it over through `board-version.js` (`job-board:connect`); the worker accepts it only from the board's top frame and checks it with `/api/autofill/resumes` first. The extension opens `/autofill?connect=1` on first install (not under `navigator.webdriver`). The side panel's primary button opens that page; pasting a key is a fallback.
- One connections list: Settings → Connected apps names every key by app (Extension/Apply agent/Siri/Muse/Alexa) with Disconnect. A new key for an app turns its old ones off (extension by replaced prefix, agent pair, Siri, Muse). Scopes are unchanged (R-E5); no Rust or migration change.
- Auto-apply "Connect the agent" makes the agent key and an "Apply agent’s browser" autofill key into config (`extensionToken`); the agent connects its own browser (`agentConnect`), so nothing is pasted there.
- Board filters: Level is Entry & mid / Entry / Mid / Senior / All (old `early` folds into the default); the two US "Hidden" pills became one "Include" pill. Server still accepts the old values.
- Passed 300 extension/agent tests (3 new board-connect cases) and the web build. Not run: `agent/checks/e2e.mjs` (agent deps not installed here), Rust tests (Rust untouched), a real browser click-through of the new connect flow.

### Done 2026-12-17 (test environment: `dev` branch, read-only)
- `dev` is the test site (`job-git-dev-somyapadhy4501s-projects.vercel.app`): a Vercel Preview on production's database. Non-production builds show an amber `TEST SITE` (or blue `LOCAL`) tab and a `[TEST]`/`[LOCAL]` title; Google sign-in is deliberately not registered for the `dev` address (owner's call); instead it offers email-only sign-in to separate `dev:<email>` test accounts (`dev_login` = `read_only`), and every server without `dev_login` (production) refuses `dev:` sessions, since the two share the sessions table.
- Every non-production Vercel deploy is read-only (Preview has its own `DATA_KEYS` and bucket, so its writes would be unreadable to production): Rust `Config::read_only` + `http::read_only` (reads and sign-in/out only, no `/api/cron/*`), Node `api/index.js` (no `/admin/*` writes). `READ_ONLY=0|1` overrides. See `docs/environments.md`.
- Verified: see the commit (Rust fmt/clippy/tests, web build, Node guard by hand). Not verified: the deployed test site itself (Vercel-protected preview).

### Done 2026-12-17 (extension 1.31.12, agent 1.5.11)
- Restore direct employment answers from the original 300-character prompt, preserve longer questions and choices, and keep queue edits keyed to their question across refreshes.
- Retry transient AI failures, require evidence for experience, and match city/state when a US menu omits the country. All 292 extension and agent tests and the web build passed. Verified both prompt lengths on an isolated Workday radio group without submitting.

### Done 2026-12-17 (extension 1.31.11, agent 1.5.10)
- Verify replaced upload controls, keep files out of text questions, match factual prompts and choices, and remember eligible human answers.
- Numbered work and education rows retain their parent prompts in review and on retry. All 289 extension and agent tests passed. A mock Chromium application confirmed three separate rows through approval review without submitting.
- Web build passed. Local Rust compilation lacked Windows SDK libraries.

### Done 2026-12-17 (agent 1.5.8, extension 1.31.9, Workday drafts)
- Follow the exact Continue Application action outside forms. A reopened server draft without earlier step reports goes back through the Workday footer to collect the full review.
- The required single continuation box with the Candidate Privacy Notice acknowledgement is ticked and shown for approval. A changed statement stops replay.
- Verified with a simulated saved draft and a separate isolated run using the saved GSK notice and checkbox markup. No live submission.

### Done 2026-12-17 (Windows agent 1.5.8, resume question stops)
- The PC agent keeps completed steps in memory with the live tab and refreshes saved answers on return. Changed documents, expired sessions and closed tabs use the normal fill. Approved submission still checks the full application.
- Passed 25 agent tests and the Chromium fixture suite. A separate Workday check passed repeated pauses on page two and a reload fallback. No real submission tested.

### Done 2026-12-17 (extension 1.31.8, agent 1.5.7, shared PC approval check)
- Replay blocks new populated fields and rechecks after agreements. Phone formatting and unambiguous date formats are accepted. Workday split checkboxes are compared as a group.
- Optional foreground windows, step and visibility diagnostics, unclaimed Queue guidance and a shared blocked-sites.json. Run node scripts/sync-blocked-sites.mjs after policy edits.
- Passed 286 extension/agent tests, 16 agent browser scenarios on fake pages, live autofill smoke checks, web build, 101 API unit tests (one ignored) and 19 routing/approval integration tests. No real submission or real Muse run.

### Done 2026-12-13 (Dec 11-13 catch-up through 7450293)
- Migration 026 adds optional Workday routing to Muse. Existing approvals still belong to the worker that prepared them. Muse can use authorized job-site credentials.
- The PC agent gained typing fallbacks and help for stuck forms. Workday fixes cover date entry, redrawn controls, self-identification, checkbox groups, disabled controls and required marks.
- Saved answers and work history can answer reworded questions. These entries summarize commit history, not a live Muse verification.

---

### Done 2026-12-10 (tailored resumes kept on the user's device only; extension 1.30.0, agent 1.4.0) — no migration; branch `feat/tailor-device-only`
- **Owner's call:** tailored resumes are stored on the user's device only, never on the server. Full notes: `docs/resume-tailoring.md` "Where tailored resumes are kept".
- **Web** (`web/src/tailored-local.js`): a folder the user picks once (File System Access API, Chrome/Edge; handle in the board's IndexedDB `job-board-local`), each resume a PDF + `.tailored.json` record; else the browser's own IndexedDB (plus a download in browsers without folder access). `TailorPanel.jsx` saves there (asks for the folder on the first save), checks one-per-company there, and in `&auto=` mode leaves `window.__jobTailored` (`{ entry, pdf }`) for the agent. The Resumes page lists them (Preview/Open/Download/Delete), has Choose a folder / Allow access / Stop using it, keeps the extension's copies in step, and **Move to this computer** for ones saved on the server before (copies each, then `DELETE /api/me/resumes/{id}`).
- **Extension 1.30.0** (`extension/tailored-local.js`, IndexedDB): the board page hands it each PDF through `board-version.js` (`job-board:tailored` put/delete/list; only the board's top frame); Autofill lists "Tailored for Company · on this computer", picks the page's company and attaches it (`local:<company key>` ids in `autofill.js` `localFor`/`localFile`, also accepted by `agentFill` and the approved-send `ready()`). `agentPutTailored` for the agent.
- **Agent 1.4.0** (`agent/lib/tailor.js`): reads `tailoredFolder` (config.json; default `Documents/Tailored resumes`), writes the page's PDF there after an auto run, hands it to the extension (`browser.putTailored`), fills with `local:<key>`. The agent token no longer reads tailored resumes.
- **Server:** `POST /api/me/tailored`, `GET /api/agent/tailored` and `GET /api/agent/tailored/{id}/file` removed; `GET /api/me/tailored` stays only to list old server copies for moving. `tailored_ids` exclusions stay while old rows exist. A later migration can drop `tailored_resumes` once they're moved.
- **Tests:** `test/tailored-local.test.mjs` (7), `test/extension-tailored-local.test.mjs` (5), `test/agent-tailor.test.mjs` rewritten (13), `crates/api/tests/tailor.rs` second test rewritten; all 583 JS tests and the whole Rust workspace (368, against a throwaway Postgres) pass. Web build passes.
- **Verified in the browser** (local dev API + throwaway Postgres, AI reply faked, real in-browser compiler): tailor → save to browser storage + download with nothing stored on the server; Move to this computer (server row and file deleted); Choose a folder moved both into it (the browser's private file system stood in for a picked folder: the preview pane has no picker); reuse after reload; the agent hand-off (`reused`, `local:globex`, PDF on `window.__jobTailored`); Delete removed both files. **Not verified:** the real folder picker in Chrome, the extension in a real browser (unit-tested only), a real agent run.
- **Gaps:** tailored resumes don't follow the user to another computer or browser profile; Muse can't use them. The agent only sees resumes made on the board if the user picks the agent's folder there.
- **Owner steps:** ship extension 1.30.0 and agent 1.4.0 with this deploy; tell users with tailored resumes on the server to press Move to this computer on the Resumes page.

### Done 2026-12-10 (Alexa: the Job Board skill, linked with Link Account) — needs migration 025, branch feat/alexa
- **What:** "Alexa, open Job Board" (an Echo or the Alexa app) runs the same conversation as Siri (`voice::converse`). Code: `crates/api/src/alexa.rs` (linking, the skill, its interaction model), `alexa_verify.rs` (Amazon's signature), `crates/db/src/alexa.rs`; web `pages/Alexa.jsx` (setup + linked accounts), `pages/AlexaAuthorize.jsx` (Link Account page). Nav: **Alexa** under Apply.
- **Linking (owner's call: Alexa's standard Link Account, not a pairing code):** OAuth 2.0 auth code grant. Alexa opens `/alexa/authorize?client_id&redirect_uri&state&response_type=code`; signed in → Allow (`POST /api/me/alexa/authorize`); not signed in (Google sign-in doesn't work in every in-app browser) → a code from the Alexa page (`POST /api/me/alexa/link-code`, 8 chars, 10 min, once; `POST /api/alexa/authorize`, 30 tries/IP/day). The redirect must be `https://{pitangui.amazon.com|layla.amazon.com|alexa.amazon.co.jp}/api/skill/link/…` (`ALEXA_REDIRECT_HOSTS` overrides). Amazon trades the code (5 min, once, same redirect) at `POST /api/alexa/token` (HTTP Basic or form credentials) for an access token = `api_tokens` row, scope `alexa`, label "Alexa", 24 h, and a refresh token `jbr_…` (hash only; the previous one stays good until the next refresh, for Amazon's retries). Refresh revokes the old access token. Unlink on the Alexa page or revoke the token in Settings → the link is dead (refresh answers `invalid_grant`, the skill sends a LinkAccount card).
- **Client:** id `ALEXA_CLIENT_ID` (default `job-board-alexa`); secret `ALEXA_CLIENT_SECRET` (required: without it token requests answer `invalid_client` and the Alexa page says linking isn't on). Never shown on the board. `ALEXA_SKILL_ID` (optional) refuses requests from other skills.
- **Who sees what (owner's call):** the board's Alexa page is for users only (get a beta invite, enable, Link Account, "Not you?" on the linking page, their links, a linking code). The owner's setup (secret, console values, beta test) is `docs/alexa.md`; the skill's JSON is `docs/alexa/interaction-model.json`, kept equal to `alexa::interaction_model()` by a unit test (rewrite it with `cargo test -p api --lib alexa::tests::write_the_docs_copy -- --ignored`).
- **The skill** (`POST /api/alexa`): every request's `SignatureCertChainUrl`/`Signature-256`/timestamp is checked (`ALEXA_VERIFY_REQUESTS=0` turns it off for debugging only; tests do). Intents: `TalkIntent` (`{said}`, custom slot type `JobPhrase` as a catch-all) and phrase-after-a-start intents with `AMAZON.SearchQuery` (`ShowIntent` "show/find …" → "show me …", `QueueIntent`, `DetailsIntent`, `DoesIntent`, `WhatsIntent`…; table `LEADS`), plus Yes/No/Stop/Cancel/Help/Next/Fallback. The model JSON comes from `alexa::interaction_model()` (the Alexa page's copy button); a unit test checks it has every intent read and no duplicate or invalid samples. `LaunchRequest` → greeting (`VoiceIn.opening`, so it's never the Shortcut "no words" error). Alexa waits 8 s: `voice_ai::Pace::Quick` (3 s to understand, 4 s to answer) and the whole answer is cut at 7 s. Time zone: Alexa's settings API once a session (`jiff` with the bundled tzdb), kept in session attributes.
- **Tests:** unit tests in `alexa.rs` and `alexa_verify.rs` (a real RSA signature check against a test root in `tests/fixtures/alexa`, made with openssl; keys not kept); `tests/api.rs` `alexa_links_with_oauth_talks_and_refreshes`, `alexa_links_with_a_typed_code_and_ends_when_settings_revoke_it`, `alexa_shows_the_owner_the_client_secret_and_refuses_other_skills`. Web pages checked in the preview against the local API (desktop and phone).
- **Not verified:** a real Alexa request (Amazon's real certificate chain against `webpki-roots`, its real intents and slot values) and the real Alexa app's linking browser. If every request is refused, the log says `alexa: refused a request: …`.
- **Owner steps:** migration 025 is applied (2026-12-10). Then `docs/alexa.md`: set `ALEXA_CLIENT_SECRET` in Vercel and redeploy, create the skill in the Alexa developer console, beta-test invites for others.

### Done 2026-12-10 (feat/autofill merged into main: auto-apply first, the apply agent and Muse for every other site) — needs migrations 023 and 024
- **Owner's call:** keep both ways of applying. feat/autofill's auto-apply (the extension fills in a background window, the user approves the summary on the Queue page, then the extension submits exactly that) is primary, on the systems it's ready for (`queue::AUTO_APPLY_READY`: Greenhouse, Lever, Ashby, Gem, Workable, Rippling, Pinpoint, Recruitee, BambooHR). The apply agent (`agent/`, on the computer) and Muse (while it's off) take every other site.
- **Routing** (`crates/api/src/queue.rs` `for_auto_apply`, `crates/db/src/claims.rs` `agents_may_take`): an item with `auto_apply`, or whose https link is on a ready system, is left out of `GET /api/agent/queue`, refused by `POST /api/agent/queue/{id}/claim` (409) and by agent/Muse status moves (403), and never handed out by Muse's `get_next_job`/claims (same rule in SQL). `start_auto` clears an agent's claim and questions. Queue items carry `forAutoApply`; the Queue page tags the agent's jobs "Apply agent", shows the agent's form (`NeedsForm`) and "Try again" on its stuck jobs, and links to the agent setup. Test: `the_agent_and_muse_leave_auto_apply_jobs_alone`.
- **Statuses:** the union of both (`queued, filling, prepared, approved, submitting, submitted, needs_you, submitted_by_you, submitted_by_agent, skipped`). Git had put `submitted_by_agent` in `USER_TARGETS` instead of `STATUSES`; fixed.
- **Migrations renumbered:** the branch's `015_auto_apply.sql` → `023_auto_apply.sql`, `016_ai_resume_scores.sql` → `024_ai_resume_scores.sql` (main already had 015 and 016). migrate.yml re-runs every file in order, so `015_agent_submit.sql` and `023_auto_apply.sql` both set the full status list; a narrower list in 015 would fail once auto-apply rows exist.
- **Extension 1.28.0:** both `agent-bridge.js` and `apply-flows.js` + `autoapply.js` load; in the sign-in helpers (`autofill-login.js`, `autofill-account.js`) auto-apply's run (`auto()`) goes first, then the agent's approval (`agentApproval`), then the manual notice; `runFill` is the branch's (`drafting`), and `agentFill` waits on it. Agent 1.2.1 (`queue_add` says when a job is auto-apply's).
- **Both AI resume features stay:** the branch's AI resume scores (`ai_scores.rs`, every resume 0–100) and main's AI match review (`semantic.rs`) both show on the job pane. Worth choosing one later.
- **Queue history** was dropped on the branch (its card layout has none) and stays dropped; the agent's and Muse's steps are still logged in `apply_events`.
- **Owner steps:** apply migrations 023 and 024 with migrate.yml (verify, then apply) before deploying; update the extension to 1.28.0.

### Done 2026-12-09 (tailor engine: Jake's template, one-page fit, GitHub stack scouts, reserved model) — no migration
- **What:** Tailor opens an engine window (`web/src/components/TailorEngine.jsx`): asks Jake's Resume (default) or own LaTeX, and fit to one page or not (remembered on request), then shows an animated resume preview, the steps with sub-agents, the stack map, a page counter and the keyword score before → after. Full notes: `docs/resume-tailoring.md` "The tailor engine".
- **Reserved model:** `groq::TAILOR_MODEL` (`openai/gpt-oss-120b`, `TAILOR_MODEL` overrides) for tailoring only; drafts (`GROQ_MODEL`) and the board check can't use it (`MORE_MODELS` is now GPT-OSS 20B only; `tests/api.rs` board-check test updated). Gemini is tailoring's fallback.
- **Aggressive changed (user's decision):** bullets may move to the company's stack (job keywords + `crates/api/src/stack_scout.rs` GitHub org/public-member repos + the writer's `stackMap`), coherently (`mismatches()` refuses "Java with Prisma"). Numbers, claims, employers, dates still never change. Every bullet XYZ/CAR.
- **Server:** `POST /api/me/tailor` takes `keywords`, and `task: "shorten"` + `cut` (40/day/user, `tailor_fit`); answers `stackMap` and `stack`. New settings `tailor_model`, `stack_scout` (`TAILOR_STACK_SCOUT`); `GITHUB_TOKEN` optional.
- **Agent:** config.json `tailorTemplate` (`"jake"`/`"own"`) and `tailorFit` (default true) go on the page URL (`pageOptions`).
- **Tests:** `test/tailor-engine.test.mjs` (8), `test/agent-tailor.test.mjs` (+1), all 60 JS tests pass; Rust unit tests in `tailor.rs`/`stack_scout.rs` and `tests/tailor.rs` additions are CI only (Rust can't build on this PC). Web build passes.
- **Verified:** in the preview against a fake API (scratchpad, not committed) with the real in-browser compiler: Aggressive run, 30% → 100%, a long resume fitted from 2 pages to 1 (three layout steps, shorten, drops), Honest with fit off. **Not verified:** a real GPT-OSS 120B answer, a real GitHub scout, Rust compile.

### Done 2026-12-09 (board check over several Groq models at once)
- **Why:** Groq's free tier limits each model on its own (8K tokens a minute, 200K a day on the developer table), and 200K a day is only ~50 batches: one model reads the backlog slowly.
- **What:** `crates/api/src/board_check.rs` sends one batch to each model in the same call, at once: `GROQ_CHECK_MODELS` (comma-separated), else `GROQ_CHECK_MODEL`/the drafts' model + `openai/gpt-oss-120b` + `openai/gpt-oss-20b` (all three take strict JSON schemas). A batch whose model fails goes to a model the call hasn't used; `error` is set only when no model answered (`errors` lists each failure), so one model out of quota doesn't stop `board-check.sh`. Calls take turns at which model goes first (`usage_counters` `board_check_turn`). Cap per model a day: `BOARD_CHECKS_PER_DAY` (300), counter `board_check:<model>`. GPT-OSS gets `include_reasoning: false`, `reasoning_effort: low` (Groq refuses `reasoning_format` for it). Each verdict's `ai_model` says which model wrote it.
- **Follow-up:** `accounts::drafting::reasons` also sends `reasoning_format` to GPT-OSS for drafts (`GROQ_MODEL`), which Groq's docs say it doesn't take; harmless while drafts use Qwen.

### Done 2026-12-09 (a cleaner US board: non-US and no-sponsor postings hidden) — needs migration 022
- **Why:** Indian and other non-US jobs and postings that refuse sponsorship showed on the board.
- **Location rules** (`src/services/geo.js`, used by `normalize.js` `looksUS` / `postingCountry`): every country name, a list of cities abroad (India first: Bangalore, Hyderabad, Pune, Noida, Gurgaon…), each office read on its own (a country or a city abroad and no US state → foreign), US city names matched as whole words (Workday's "1401-G-India: ASF Insignia Campus, …, Gurugram" had passed on "sf "), glued Workday text split ("Fort MillCharlotte", "SunnyvaleCA 94086"). A bare "Remote" posting whose description says it's abroad ("remote within India", "must reside in Canada", pay in LPA/₹) is left off (`remoteAbroad`). `prune-rejected.js` applies the same to stored rows (95 found on 2026-12-09: Bulgaria, Kenya, Cambridge UK, India…).
- **Country-code prefixes** (`geo.js` `prefixVerdict`, 2026-12-10): Workday's "IN-HYD-SAR1", "GB-London", "PL-Warsaw" name the country; "US-CA-Dublin" stays US. A code shared with a US state (IN, CA, DE, GA, PA, IL…) counts only with a city code of that country after it (HYD, BLR, TOR…) or a place abroad, and no US state named, so "IN-Indianapolis" and "CA-San Jose" stay US. Read before the state codes (IN had read as Indiana), and in `endsAbroad` when a feed says US.
- **Phrase rules:** `classifier.js` NO_PATTERNS learn "will not be sponsoring", "not open to visa sponsorship", "cannot support/extend … sponsorship", "requiring sponsorship … not eligible", "OPT/CPT … will not be considered", "no H1B"; `clearance.js` learns "only US citizens and permanent residents will be considered", "USC/GC", "be a US citizen", "requires US citizenship" (not under "bonus points"/"preferred"). With `AI_TAGGING` on, `backfill-derived.js` used to keep every stored sponsorship; a rule NO now wins, as at collect time. Its dry run prints sample rows per newly-hidden reason.
- **AI check (Groq)** for what the rules can't settle: `POST /api/cron/board-check` (CRON_SECRET; `crates/api/src/board_check.rs`, `accounts::board_check`, `db::board_check`). Newest US-board postings with visa/citizenship words, or a bare-remote location with place words, not yet read as they are now (`ai_key` = md5 of title, location, description, version). Excerpts only (sentences about a place or a visa, ≤1,100 chars, EEO boilerplate dropped); none → marked read with no AI. Up to 8 a request, strict JSON schema, temperature 0, the drafts' Groq model (`GROQ_CHECK_MODEL` overrides). A hiding verdict must quote the excerpt, else nothing is hidden. One request a call, 40 s between calls, ≤ `BOARD_CHECKS_PER_DAY` (300) a day (`usage_counters` `board_check`). Runs 6 calls after each collect (`collect.yml` → `.github/scripts/board-check.sh`); `board-check.yml` reads the backlog.
- **Board:** `src/db/pg.js` hides `ai_us = 0` on the US board (new **Outside the US** filter, `?abroad=hide|all|only`) and counts `ai_restriction` with the rule restrictions (the filter is renamed **No-sponsor & citizens-only**). Cards and the job detail show the AI's reason and quote (`AiCheckPill`).
- **Migration 022** (`022_board_ai_check.sql`): `jobs.ai_key, ai_us, ai_country, ai_restriction, ai_note, ai_model`. Apply before deploying: `/jobs` selects and filters on them.

### Done 2026-12-09 (tailoring: mode dropdown, agent-working animation, auto-apply choice)
- **Board:** every job has a **Tailor: Honest / Aggressive** dropdown with an ⓘ per mode (hover or focus shows what it does; last pick kept in `localStorage` `tailor-mode`). **Tailor resume** opens `/resumes/latex?tailor=<job>&mode=<mode>&go=1`, which starts at once (`go` is dropped from the address so a reload doesn't spend a run), shows the agent's steps and a scan over the editor, then puts the tailored LaTeX in the editor and scrolls to it. Shared dropdown: `web/src/components/ModePicker.jsx` (also in `TailorPanel.jsx`).
- **Auto-apply:** "Tailor my resume for each company" writes `"tailor"` into the agent's config: `"off"` (default; never uses a tailored resume), `"ask"` (stops once per queue item as Needs you with a link to tailor it; Try again goes on with the tailored resume if saved, else as is; asked items in `tailor-asked.json`), `"honest"`, `"aggressive"`. `agent/lib/tailor.js`, `pipeline.js`; tests in `test/agent-tailor.test.mjs`.
- **Not verified:** a real AI tailoring run and `"ask"` through the real agent and Telegram (checked in the preview with a faked API, and by unit tests).

### Done 2026-12-09 (Muse: the apply queue while the computer is off; agent 1.2.0) — needs migration 021
- **Owner's call:** Muse (Meta's personal agent, with a browser on its own cloud computer) works the queue when the user's computer is off. Either agent, never both on one job; the computer goes first; Muse fills only.
- **Server** (`crates/api/src/muse.rs`): `POST /api/me/muse-tokens` (scope `muse`), `POST /api/mcp` (MCP over plain JSON-RPC POST: `initialize`, `ping`, `tools/list`, `tools/call`), `GET /api/muse/resume` (signed link, 15 min). Tools: `get_next_job`, `answer_fields`, `get_resume_link`, `report_result` (prepared / needs_you only), `release_job`, `queue_status`. 800 calls a day.
- **Claims** (migration `021_agent_claims.sql`, `crates/db/src/claims.rs`): `apply_queue.claimed_by` (`pc` | `muse`) and `claimed_until`. Muse claims only while no agent token was used for 8 minutes (`PC_FRESH_MINUTES`); 30-minute hold, renewed per call. `POST /api/agent/queue/{id}/claim` for the runner (20 minutes; 409 while Muse holds it). Any agent status move releases the claim.
- **Field answers** (`crates/accounts/src/fields.rs`): labels in, values out, from the profile and the answer bank only; nothing guessed (work auth from the user's answers, EEO from explicit choices, agreements and essays left empty). Unit tests there.
- **Agent 1.2.0:** `portal.claim()` before each job in `run.js` and `run_queue` (a board without the route lets it through). `test/agent-rules.test.mjs` now logs to a temporary agent home (it was writing `/api/agent/queue/i1` lines into the real `agent.log`).
- **Web:** Auto-apply page "When your computer is off: Muse" (token, the message to paste into Muse); Queue history names Muse's steps; Privacy entry.
- **Not verified:** the real Muse. Its MCP client is written by Muse itself; if it wants something else (an event stream, OAuth), `muse.rs` is where to add it.
- **Owner steps:** apply migration 021 before deploying; then create the Muse token on the Auto-apply page and send Muse the message there.

### Done 2026-12-09 (AI review falls back: Gemini, then Groq, then Cloudflare; fuller instructions)
- **Why:** the review used only Gemini, so a busy free tier showed "The AI is busy" on the card.
- **Order** (`api/src/semantic.rs::ask_review`, within the drafts' 25 s budget): Gemini's models in turn (half the time while a fallback waits), then Groq (`GROQ_MODEL`, JSON schema strict; 60% of what's left while Cloudflare waits), then Cloudflare Workers AI (`CF_REVIEW_MODEL`, default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, JSON mode, `CloudflareClient::chat`). A failure, or an answer `read_reply` refuses, passes to the next. The review's `model` says which wrote it (`groq:…`, `cloudflare:…`); the card shows Gemini / Groq / Cloudflare. `/health` lists `reviewProviders`.
- **Instructions v3** (`match_review::RULES`, `VERSION = 3`, cached reviews are remade): how to pick and word requirements (specific, one idea each, alternatives kept together, soft skills and gated items left out, "or equivalent" = nice, at most 5 inferred musts), a status rubric (internships count, standard equivalents met, related tech / coursework / skills-list-only / lower level partial, no guessing from titles, unknown only for unstated things, lower status when torn), five worked examples, verdict rules, and the exact JSON shape spelled out for models without a schema. `read_reply` now also reads an object with prose around it and a quoted weight.
- **Cost:** Cloudflare reviews spend the same 10,000 daily neurons as embeddings (roughly 500 a review); a 429 there rests both for an hour. Groq's free tier may refuse a long prompt (413/429); the review then goes on to Cloudflare.
- **Not verified live** until deployed: a real Groq and Workers AI review (the API test fakes Gemini 429 → Workers AI).

### Done 2026-12-09 (AI match score from per-requirement checks; scores on the job list)
- **Research behind it** (sources in `accounts/src/match_review.rs` docs): LLMs asked for one 0-100 score inflate and compress (arXiv 2507.08019) and agree weakly with recruiters (NAACL Findings 2025.270); per-requirement checks with evidence, aggregated in code, do better. Recruiters/ATSs weigh required over preferred (LinkedIn, Workday, Greenhouse); citizenship/clearance/sponsorship are knockouts; years of experience predicts little (r 0.06).
- **Review v2** (`match_review::VERSION = 2`, old cached reviews are remade): Gemini lists 4-10 requirements (must/nice, weight 1-3; never years, visa, location, pay) and, per resume, quotes evidence then says met/partial/not_met/unknown (temperature 0, three worked examples). A "met" whose quote isn't in the resume becomes partial; a partial with none, unknown. The model gives no number.
- **The number** (`match_review::fit`): `100 × (0.70·must + 0.20·nice + 0.10·meaning)`; credits met 1, partial 0.5, unknown 0.3; years as a weight-2 must-have (1 / 0.8 within 20% / 0.4 above half / 0); meaning = this job's percentile among the board's jobs for that resume (`db::semantic::similarity_quantiles`, cached 6 h, needs 200 embedded jobs). Caps: one must-have not met 69, two+ 59, under half the years 64, knockout 39 ("Not eligible"). Bands: 85 strong / 70 good / 55 partial / 40 limited / poor. The shown pick is the best fit (the model's pick breaks ties). Weights and caps are a reasoned first guess: calibrate against real outcomes (apply/interview) when there are 100+.
- **Job list:** `GET /api/me/jobs/fit?ids=…` (≤60): AI fit where a review is saved (`source: "ai"`), else the card's rule score from stored vectors only, capped at 39 for a knockout (`source: "rules"`, shown "~NN" dashed). No AI calls. `web/src/pages/Board.jsx` (`job-fit` query, refreshed after a new review), `JobList.jsx` (`FitPill`).

### Done 2026-12-09 (AI match embeddings on Cloudflare Workers AI, 1,024 dims) — needs migration 021
- **Why:** Gemini's free embeddings stop at ~100 texts/min and ~1,000/day (each batch item counts): the first board fill got 429 after 100 jobs. Cloudflare Workers AI's free plan (10,000 neurons/day, ~9M bge-m3 tokens, no card) embeds the whole board in about a day.
- **What:** `accounts/src/cloudflare.rs` (`CloudflareClient::embed`, `@cf/baai/bge-m3`, requests of ≤100 texts/≤120k chars, an hour's rest after a 429). `api/src/semantic.rs` `Embedder`: Cloudflare when `CF_ACCOUNT_ID` + `CF_API_TOKEN` are set (Vercel Production has both), else Gemini (`GEMINI_EMBED_MODEL`) at the same 1,024 dims. `CF_EMBED_MODEL` overrides the model. bge-m3 gets plain text (no Gemini task prefixes). AI reviews still need the Gemini key. `/api/health` shows `aiMatch`.
- **Pacing:** the cron does 8×50 jobs a call with Cloudflare (1×100 with Gemini) and answers `wait` (30 s / 65 s), which `embed-jobs.sh` sleeps. Gemini embeds rest 70 s after a 429 (was 10 min). A daily cap leaves quota for live matches: `EMBED_CHARS_PER_DAY` (28M, Cloudflare) / `EMBED_TEXTS_PER_DAY` (800, Gemini), counted in `usage_counters` (`embed_chars`/`embed_texts`, live embeds included); the cron answers `capped`. `embed.yml` default 60 calls, 90 min.
- **Migration 021** (`021_embeddings_1024.sql`): drops the 768-dim job vectors and makes the column `vector(1024)`, only while it's still another size. Resume vectors are remade on their own (`Stored::fits` checks model and size). Privacy page names Cloudflare. Test: `the_ai_match_embeds_with_cloudflare_when_set`.

### Done 2026-12-09 (AI resume match: Gemini embeddings in pgvector, AI review) — needs migration 020
- **What:** every resume match gets a fifth part, *semantic* (Gemini `gemini-embedding-2`, 768 dims; `GEMINI_EMBED_MODEL` overrides), about 30% of the score when present; without it (no key, quota, migration missing, user turned it off) the score is exactly the old rule-based one. The match card also shows an **AI review** (`POST /api/me/jobs/{id}/match/review`): Gemini (the `GEMINI_MODELS` chain) rates the top 3 resumes 0–100 with strengths, gaps and which to send; each quoted "evidence" must appear in that resume's text or it's dropped (`accounts::match_review::read_reply`). Cached encrypted per user+job (`match_reviews`); 40/user/day (owner unlimited), `MATCH_REVIEWS_PER_DAY` (default 300) server-wide. Resumes page: **Jobs that fit** (`GET /api/me/resumes/{id}/jobs`), nearest board jobs by pgvector's HNSW index.
- **Vector store: pgvector on Neon** (free, same database, no new service) instead of FAISS (an in-process C++ index has nowhere to live on Vercel's stateless functions). Job vectors: `job_embeddings` (plaintext, public data, re-made when title/description md5 or model changes). Resume vectors: `resumes.embedding`, **encrypted** like `resumes.text`, sent to Postgres only as a query; cleared (with the user's reviews) whenever the text is rewritten or the resume deleted (`semantic::forget_resume`).
- **Embedding the board:** on first view of a job's match, and after each collect (`.github/scripts/embed-jobs.sh` → `POST /api/cron/embed`, CRON_SECRET, ≤4 calls 30 s apart, 300 jobs a call, stops on quota, never fails the collect). An embed failure rests the model 10 min (`GeminiClient::embed`), so matches stay fast while out of quota.
- **Privacy:** resume text goes to Gemini with contact details removed (`drafting::redact`, as drafts). Profile → AI → "Match my resumes to jobs with AI" (`profile.ai.resumeMatch`, unset = on) turns all of it off. Privacy page updated.
- **To ship:** run migrate.yml (verify, then apply) for `020_semantic_match.sql` (`CREATE EXTENSION vector`; Neon has it) **before** relying on it (until then the AI parts are skipped, the new routes answer 503, nothing breaks). CI and compose Postgres are now `pgvector/pgvector:pg17`. `semantic_low/high` (0.45/0.80) in `Weights` map cosine to 0–1 and are a first guess: check live scores and tune with `examples/match_eval.rs`.
- **Code:** `accounts/src/matching/semantic.rs`, `accounts/src/match_review.rs`, `accounts/src/gemini.rs` (`embed`), `score.rs` (`score_with`), `db/src/semantic.rs`, `api/src/semantic.rs`; web `JobDetail.jsx` (`AiReview`), `Resumes.jsx` (`JobsThatFit`), `Profile.jsx`, `Privacy.jsx`. Tests: `the_ai_match_embeds_reviews_and_searches`, `the_ai_match_is_left_out_without_a_key` (fake Gemini), unit tests in each module.

### Done 2026-12-09 (Gmail connector: several accounts) — needs migration 019
- A user can connect up to 5 Gmail accounts (`db::connectors::MAX_GMAIL`) in Alerts & Connectors, see each by address, and Reconnect or Disconnect each one (`web/src/components/GmailConnector.jsx`). The card and the privacy page say each account is read the same way.
- `migrations/019_gmail_accounts.sql`: `gmail_connections` gets its own `id` primary key (was `user_id`) and an index on `(user_id, created_at)`. Idempotent. An existing connection stays as the user's first account; nothing is re-encrypted (grants are still bound to the user id). The Google account stays encrypted: a reconnect finds its row by decrypting and comparing `sub`, so no address is stored in the clear. Apply it right before deploying: between the two, the old API still reads codes but a new connect fails.
- API (`crates/api/src/connectors.rs`): `GET /api/me/connectors` now answers `{gmail: {available, connected, max, accounts: [{id, email, scopes, connectedAt, lastUsedAt}]}}`. `POST .../gmail/start` takes `{account: id}` to reconnect one (Google gets that address as `login_hint`); without it, it adds one (no hint after the first, so Google asks which account) and answers 409 at the cap. The callback replaces the row with the same `sub`, else adds one; a sixth that gets past the start check is revoked at Google and reported as `?gmail=limit`. New `DELETE /api/me/connectors/gmail/{id}` (404 for another user's id); `DELETE /api/me/connectors/gmail` removes and revokes all. Export key `gmailConnections` is now a list. Account deletion revokes every grant.
- Code lookup: `/api/autofill/gmail/code` and `/verify-link` search each account under the same rules (same senders, last 15 minutes, read-only, nothing stored) and return the newest fitting message by Gmail's `internalDate`. An account that fails is skipped while another can be searched (a revoked one is deleted, as before); the error comes back only when none could be searched. One lookup still counts once against the 2000/day limit. `GET /api/autofill/gmail` adds `emails` (and keeps `email`, the first). The extension needed no protocol change (`gmail.js` comment, README, one test).
- Tests: `crates/api/tests/api.rs` `gmail_several_accounts_each_read_the_same_way` (fake Google now signs in account n with its own tokens and inbox; covers the hints, the same account replacing itself, the newest inbox winning, one revoked account, the cap, per-account and all disconnect), plus updated `gmail_*` expectations; `test/extension-gmail.test.js`. Rust not compiled or run here (CI only); `rustfmt --check` passes.

### Done 2026-12-09 (resume tailoring: Honest and Aggressive, Tailored resumes) — needs migration 018; full notes in `docs/resume-tailoring.md`
- **What:** a resume tailored to one job, from the board (job detail → "Tailor a resume for this job" → `/resumes/latex?tailor=<job>`) or the apply agent. The AI (the server's Groq, then Gemini, as drafts) edits only bullet and skills text. The browser compiles the PDF and saves it to the account's **Tailored resumes** as `Company - Role - YYYY-MM-DD HHMM`.
- **Modes:** Honest rewords with the same stack. Aggressive mirrors the JD's terms for work already there, reorders by relevance and may add technologies from the profile, other resumes or answers to the skills section only. The page's asterisk note says the work never changes in either mode.
- **Truth check** (`web/src/latex/tailor.js` `check`, run before every save, also in the agent's auto mode): refuses a changed skeleton (headings, employers, dates, layout), any technology, number, ownership claim ("led", "managed") or proper name new to that job's bullets, skills not in the resume (Honest) or the evidence (Aggressive), added bullets, and unknown LaTeX commands. The agent puts back flagged lists and saves only a passing result.
- **Keyword score and changes** (borrowed, within the truthful rules, from Tsenta, Jobscan, Teal and Huntr; see the doc's comparison): the page scores the source and tailored resume on the job's keywords (`job.keywords`, new on the board match, `mustHave` from the matcher's sections; must-haves count double). Missing keywords are only listed, never added. A before-and-after view of each changed list has "Keep the original here". The PDF compiles with the board's own engine (`web/src/latex/engine.js`).
- **One per company:** a company's tailored resume is reused; the server refuses a second one (unique `tailored_resumes_one_per_company`). Several roles queued or applied at one company force Honest (page, `tailor::mode_for` and the save). Tailored resumes have their own cap (50), don't count toward the 10, and are left out of the server's resume match and the extension's ranking.
- **Sent to the AI:** the job's company, title and description, the other role titles at that company, the resume's bullet and skills text, and (Aggressive only) technology names from your other materials. Contact details, other resumes' text and answers are never sent. Company research is company-level only (its careers board, or a search with the company name, careers site and job title); no person is looked up. 20 runs and 20 saves per user a day; runs count toward `DRAFTS_PER_DAY`.
- **Agent** (`agent/lib/tailor.js`, used by `pipeline.js` `applyItem` before the fill): the company's tailored resume is attached and becomes the match's pick for the rules; a copy goes to `%USERPROFILE%\.jobboard-agent\Tailored resumes\`. With `"tailor": "honest"` or `"aggressive"` in config.json it makes one first on the board's page in its own window (signed in to the board there once). The agent token now also reads `/api/agent/tailored` and the tailored PDFs.
- **Server:** `crates/api/src/tailor.rs`, `crates/db/src/tailored.rs`, `migrations/018_tailored_resumes.sql`; `resumes.rs` (count), `matching.rs` (exclusion, `job.keywords`) and `autofill.rs` (exclusion); `drafting::tune`/`reasons`, `drafts::research_company`/`parsed_text` and three `resumes.rs` helpers made crate-visible.
- **Wiring:** `pub mod tailor;` (api) and `pub mod tailored;` (db) were added by the voice session; the routes `/api/me/tailor`, `/api/me/tailor/evidence`, `/api/me/tailored` (upload body limit), `/api/agent/tailored` and `/api/agent/tailored/{id}/file` are in `crates/api/src/lib.rs`. Commit the tailoring files together with those `lib.rs` lines.
- **Tests:** `test/resume-tailor.test.mjs` (18: Java→Python, PyTorch/JUnit/Terraform added, metrics, "led", layout, added bullets, Aggressive skills, `\input`, aliases, company key, reuse, several roles → Honest, naming, keyword score, changes), `test/agent-tailor.test.mjs` (7), `crates/api/tests/tailor.rs` (2, CI only). Rust wasn't compiled on this PC (Windows Application Control blocks cargo's build scripts); `rustfmt` is clean. The web build passes.
- **Not verified:** the page in a browser against the real API, and the agent's auto mode end to end.
- **Known gap:** deleting the default resume can make a tailored one the default (`db::delete_resume` picks the newest).
- **Owner steps:** apply migration 018 with migrate.yml before deploying, then try it on one job.

### Done 2026-12-09 (agent 1.1: background runner, job-site accounts, Telegram questions; extension 1.27.0) — needs migration 016
- **Owner's calls (2026-12-09):** Claude's own review of each job is dropped (the server match decides fit); queued jobs are applied to without opening Claude Code; notifications go only through Telegram; job-site accounts are allowed when the user turns `accounts` on.
- **Runner** (`agent/run.js`, `npm run watch`; `npm run startup:on` adds it to sign-in via `agent/startup.js`): every `watchIntervalMs` (2 min) it reads the queue and works each `queued` item end to end with `agent/lib/pipeline.js` (`applyItem`). No Claude, no tokens. It submits only in `mode: "submit"` under the rules. It warns once through `POST /api/agent/notify` when the extension isn't connected. One browser driver at a time: `browser.lock` in the agent's home; the MCP server says "the runner has it" instead of opening a second window.
- **MCP tools, lean** (`agent/mcp.js` 1.1.0): `agent_status`, `search_jobs`, `queue_list` (with the last results from `results.json`), `queue_add`, `run_queue` (never submits), `answer_field` + `continue_item`, `submit_ready` (`confirm: true`, items `ready_to_submit` within 15 min), `inspect_page`. One line per job back.
- **Reaching the form** (`agent/lib/chrome.js`, `rules.js` `applicationUrl`): direct apply links for Workday (`/apply/applyManually`), Lever, Ashby, Workable, Jobvite, Oracle, Pinpoint, Recruitee, Teamtailor, Breezy; otherwise declines cookies, presses Apply (popups become the item's tab), up to 5 hops; notices closed postings and "already applied"; restores a minimized window (the sign-in helpers act only on a visible page). Multi-page: fills, presses Next when nothing required is open, stops at Submit, open required fields (they become `questions`), errors, or 10 pages. Each item has its own tab (12 max).
- **Accounts (extension 1.27.0):** `agentAccounts({hosts, minutes})` in `agent-bridge.js` approves hosts in `chrome.storage.session`; content scripts ask `autofill:agentAccounts` (top frame, https only). `autofill-login.js` (Workday) and `autofill-account.js` (others; new email-first step for iCIMS-style logins, `signUpInstead`) then sign in once, create the account once (required boxes only), and sign in once more. The ledger (3 grants per tenant per 10 min, failed flag) is unchanged. `sitePassword` also answers on an approved unknown host. Identity providers (Apple, Google, Microsoft, LinkedIn, Amazon, Indeed, GitHub…) are never approved; CAPTCHAs are never touched. After Submit, Greenhouse's emailed code is filled by Gmail and Submit pressed once more. `agentProbe` says which frame holds the form.
- **Rules:** no `review`; `submitAts` adds Workday, SmartRecruiters, Workable (`"*"` = any); a multi-page form counts when the agent walked every page itself to the Submit page.
- **Tests:** `test/agent-rules.test.mjs` (9). `node agent/checks/e2e.mjs`: 8 cases on fake pages with real Chromium and the extension (Greenhouse submit; question → needs_you with questions; Workday sign-in + 3 pages + submit; accounts off; careers page opening a new tab; closed posting; iCIMS email-first; new Workday company, account created).
- **Not verified:** real employer sites and the live portal. Start with `mode: "dry_run"`.
- **Owner steps:** apply migration 016 with migrate.yml before deploying; re-download the agent and extension (or Update in the extension panel); link Telegram on the Account page; `npm run watch`.

### Done 2026-12-09: Telegram-first apply queue (server) — needs migration 016
- **Migration 016** (`016_agent_questions.sql`, idempotent): `apply_queue.questions` (encrypted JSON, `Field::QueueQuestions`) and `chat_pending` (one row per user and channel: what the chat's next plain message is for, `answer` or `search`, 30 minutes). Apply it before deploying: the API reads `questions` in every queue query.
- **Agent API:** `POST /api/agent/queue/{id}` takes `{status, note?, questions?: [{label, required}], quiet?}`. At most 10 questions, each one line of at most 300 characters, repeats dropped. They're kept only for `needs_you` and cleared on any other move. Queue items (agent and web) carry `questions: [{label, required, answered}]`. `POST /api/agent/notify` `{text}` (agent token) sends ≤ 600 characters, HTML-escaped, to the linked chat with a "📋 My queue" button. It's limited to 20 a day and answers `{sent: true|false}`; it never errors without a chat or a bot. An empty text is a 400.
- **Telegram:** every agent move to `needs_you`, `prepared` or `submitted_by_agent` (unless `quiet`) messages the chat. The message shows company — title, what happened, the note and the open questions, with "✍️ Answer: …" buttons per question, "📋 My queue" and "🔗 Open application" (https only). A failed send is logged and never fails the agent's call. An `ans:<item>:<n>` tap checks the item is the tapper's and still `needs_you`, then asks the question. The next plain message goes to the answer bank (global scope, so the extension finds it by the question's text). Then comes the next question; once every required one is answered, the item goes back to `queued` (actor `telegram`, note "Answered in Telegram"). "⏭ Skip" leaves the question open.
- **Bot commands:** alert messages are HTML job cards with "➕ Queue #id" buttons. `/jobs` pages 8 at a time with "More ▶". `/search <words>` and `/jobs <words>` search the whole board (default view; title or company has every word), with "More ▶". `/search` alone asks for the words. `/queue` lists open items with Answer buttons. The menu is New jobs · Search · My queue · My alerts · Pause · Resume. The `/apply` reply says the agent picks it up when it runs, otherwise apply from the Queue page.
- **Queue page:** a `needs_you` item lists its questions and has "Try again" (back to `queued`).
- **Tests:** unit tests in `chat.rs`, `queue.rs`, `telegram.rs` and `alerts.rs`. The integration tests in `crates/api/tests/api.rs` (questions → Telegram → answers → queued; notify; paging and search) run in CI only (Postgres).
- **Not verified locally:** Windows Application Control blocks cargo's build scripts and rustfmt on this machine, so formatting, clippy and every test are checked only by the rust.yml CI run on the next push.

### Done 2026-12-09 (apply agent: MCP server, auto-submit for full matches) — needs migration 015
- **Owner's call:** the agent may submit an application itself, but only one that's a full match with nothing for a person to look at. This replaces "an agent never submits" (docs/agent-apply.md and CURSOR.md are updated). Everything else is left filled in its tab, marked `prepared` or `needs_you`.
- **`agent/`** is an MCP server for Claude Code (`jobboard-agent`, Node 20+, cross-platform). Setup is in `agent/README.md`.
  - Tools: `agent_status`, `search_jobs`, `get_job`, `match_job`, `queue_list`/`queue_add`/`queue_update`, `review_job` (Claude's own read), `open_application`, `fill_application`, `inspect_page`, `set_field`, `decide_submit`, `submit_application` (needs `confirm: true`). Prompt: `apply_from_queue`.
  - Config is `%USERPROFILE%\.jobboard-agent\config.json`. Its default `mode` is `dry_run`.
  - Every request to the live site is spaced 30 s apart.
- **The rules** (`agent/lib/rules.js`, `test/agent-rules.test.mjs`):
  - Server score ≥ `minScore` (75), the pick isn't weak, and the job has a description. No block or warning checks, except `allowWarnings`.
  - Claude's verdict is `strong` with no concerns.
  - Greenhouse, Lever or Ashby; one page with one submit button; no CAPTCHA and no password box.
  - Every required field is filled, the resume (the match's pick) is attached, and nothing is left under Needs you.
  - No AI drafts, no Claude-typed answers, and no filled personal-only kinds.
  - Under the server cap and `maxSubmitsPerRun`.
- **Browser** (`agent/lib/chrome.js`):
  - Playwright's Chromium with `extension/` loaded, on its own profile (`~/.jobboard-agent/chrome-profile`), shown on screen.
  - Installed Chrome 137+ ignores `--load-extension`, so `browser: "chrome"` needs a one-time Load unpacked.
  - The extension's panel is a closed shadow root, so the controller calls the worker instead: `agentFill`/`agentStatus` in `extension/agent-bridge.js`.
  - `agentFill` sends `autofill:agentFill` to the frame holding the form. `runFill()` in autofill.js is the old `fill.onclick` body, now shared by the button. The report lists every field with its group, reason, value and kind.
  - The extension has no `tabs` permission, so the bridge falls back to the active tab. The controller checks that the report's URL is its own page.
  - Submit presses the one button, then waits 30 s for thank-you text or a confirmation page. Otherwise the item goes to `needs_you`.
- **Server** (migration `015_agent_submit.sql`, `crates/api/src/{queue,matching,lib}.rs`):
  - New status `submitted_by_agent`, which the agent may set only from `prepared`. It may also move `submitted_by_agent` → `needs_you`. It still never sets `submitted_by_you` or `skipped`.
  - `AGENT_SUBMITS_PER_DAY` (default 10; 0 = off; owners are counted too): 403 when off, 429 over the cap.
  - New routes: `POST /api/agent/queue` (add) and `GET /api/agent/jobs/{id}/match` (the match plus the job description and the picked resume's text).
  - `GET /api/agent/queue` now returns `submitsLeft`.
  - Queue page: an "Apply agent" card that creates the token, and the label "Agent applied".
- Extension 1.26.0.
- **Web guide:** `/auto-apply` (`web/src/pages/AutoApply.jsx`, sidebar "Auto-apply") walks a user through setup.
  - Steps: create the agent token, download `/downloads/job-board-agent.zip` (packed by `web/scripts/pack-extension.mjs` next to the extension zip), `npm install` and `npm run setup` (the agent's Chromium).
  - A copy-paste command writes config.json with the token filled in; the page has Windows and Mac versions. Then `claude mcp add`, a one-time connect of the agent's browser window, and running the queue.
  - It also lists the rules, the statuses and how to stop it. The Queue page links to it, and the Privacy page has an "Apply agent" entry.
  - Unzipped next to `job-board-extension`, the agent finds the extension by itself. config.json may carry a UTF-8 byte-order mark, which PowerShell 5.1 writes.
- **Tests:**
  - Rust: new integration tests in `crates/api/tests/api.rs`. fmt, clippy and the full suite pass against Postgres, in Docker.
  - Node: `test/agent-rules.test.mjs` (8).
  - `node agent/checks/e2e.mjs` passes. It runs real Chromium and the extension on a fake Greenhouse page: it fills, decides, submits once to the fake page and confirms. A required unknown question goes to needs_you, not submitted.
  - `test/extension-autofill-live.cjs --live` still passes.
- **Not verified:** a real run against the live portal with a real agent token, and any real employer form. Start in `dry_run`.
- **Owner steps:**
  1. Apply migration 015 with migrate.yml before deploying. Until then an agent submit answers 500.
  2. Deploy.
  3. Create the token on the Queue page, then follow the config and `claude mcp add` steps in `agent/README.md`.
### Done 2026-12-06 (AI resume scores) — branch `feat/ai-resume-scores`, needs migration 024 (`024_ai_resume_scores.sql`, was 016 on the branch)
- **Job pane, "AI resume scores"** (`web/src/components/AiScores.jsx`): opening a board job scores **every** resume of the user against its description, 0–100 with a one-line verdict and up to 3 strengths ("Fits") and gaps ("Missing"), best first; "Score again" asks anew. Shown under the rule-based Resume match (which stays; the two numbers measure different things).
- **Server** (`crates/api/src/ai_scores.rs`, `accounts::scoring`): `GET /api/me/jobs/{id}/ai-scores` (kept scores, or new ones) and `POST` (score again). One request for up to 12 resumes: Groq first, then the Gemini chain (purpose `score`), the drafts' keys, models and 25 s budget; temperature 0.1 for steady scores; the reply is checked (only asked ids, once, 0–100, texts cut). Sent: the job's title, company and description, and each resume's text with contact details removed (`drafting::redact`, the same as drafts); nothing else from the profile. Kept encrypted in `resume_ai_scores` (`Field::AiScores`), one row per user and job with a fingerprint of the description and each resume's id and file hash: unchanged → no AI call. Caps: `AI_SCORES_PER_DAY` (default 60 jobs per user per day; owners exempt) and the drafts' server-wide daily counter. A job without a description (under 200 characters) answers 400. In the export (`aiResumeScores`); the daily cleanup deletes rows after 30 days. Without migration 024 the route answers 503.
- **Auto-apply's resume picker** shows "· AI score N" per resume for board jobs and preselects the top one until the user picks.
- `web/vite.config.js`: `API_TARGET` points the dev server's `/api` at another API (default `http://localhost:4100`).
- Verified live 2026-12-06 with the local Groq key on two made-up resumes (Affirm "Software Engineer I, Backend": backend resume 88, ML resume 35, verdicts and strengths/gaps shown; the picker preselected the 88). Tests: `scoring.rs` unit tests, `ai_scores_score_every_resume_once_per_job_and_again_when_resumes_change` (fake Groq).
- Owner steps: apply `migrations/024_ai_resume_scores.sql` before deploying; optionally set `AI_SCORES_PER_DAY`.

### Done 2026-12-06 (auto-apply, phase 2: any site, sign-in, accounts, codes, steps) — extension 1.27.0 (1.27.1 with the merged fixes), branch `feat/auto-apply`
- **Any https job link** can be auto-applied, except LinkedIn, Indeed, Glassdoor, ZipRecruiter and Monster (`AUTO_APPLY_BLOCKED` in queue.rs, `BLOCKED` in apply-flows.js and AutoApply.jsx). Items carry `autoSystem` (queue.rs `auto_apply_system`): the Queue page shows "auto-apply · Workday" or "auto-apply · unknown site". Somya agreed to the rule change (2026-12-06).
- **`extension/apply-flows.js`** (worker and page): per system the entry page, the step button, the final button, the confirmation; markup read from live postings on 2026-12-06 in the browser pane (no sign-in, nothing typed). Precise: Workday (sign-in panel, progress bar "step N of M", `bottom-navigation-next-button` "Save and Continue", the Review step's "Submit"), Oracle (`/apply/email`, email + privacy box, `.apply-flow-pagination__button` Next/Submit, emailed PIN), Greenhouse, Lever, Ashby, Workable (`[data-ui="apply-button"]`), Rippling (`/apply?step=application`), Recruitee (`/c/new`), Pinpoint (`/applications/new`), Gem ("Apply without saving"), SmartRecruiters (two steps, `spl-button` in shadow DOM). Anywhere else: a step button only when exactly one says Next/Continue/Save and continue (never anything with submit/apply/send/finish, Indeed/LinkedIn, save for later, withdraw…); the last page = a lone submit-type button and no step button; unsure = Needs you.
- **The walk** (`autofill.js` `walk`, `fillStep`, `submitStep`): sign-in/sign-up forms are left to `autofill-login.js` (Workday) and `autofill-account.js` (others), which act on their own only while `globalThis.__jobAutoRun` is set (by autofill.js on the worker's task; pages can't reach isolated-world globals) and report in `__jobSignIn` (`working`, `signed-in`, `created`, `failed`, `captcha`, `no-login`, `needs-account`). An emailed code is filled by `autofill-codes.js` and its Verify/Continue pressed; a "verify your email" page waits 45 s for the Gmail link, then reopens the entry page. Each step: fill (AI drafts, kept drafts, your answers), required agreements a step won't continue without are ticked (`continued: true` in the summary; nothing sent), Next; the last step is never pressed. Workday reopening a saved draft at a later step: Back to the first step first. Summary fields carry `page` (step index) and `step` (title), plus `summary.steps`, `summary.pages` and `summary.account` (an account created, and the terms it agreed to). Submit: the same steps (found by title when Workday reopens elsewhere), each checked against its approved step, then the last step's Submit.
- **Worker** (`autoapply.js`): the run keeps `page`, `sections`, `steps`, `entry`; `chrome.tabs.onUpdated` hands the run to each new page in its window; `step`/`advance` reports move it on; 20 minutes per run; server `STALE_MINUTES` 30.
- **Password**: `autofill:sitePassword` with `autoRun: true` is given only to the current run's tab (session `autoApplyRun.tabId`), top frame, https; the 3-per-10-minutes ledger still applies. A failed sign-in no longer blocks creating the account right after, and a created account clears the failure.
- **Setting**: popup "Let auto-apply sign in and create accounts with my job-site login" (`autoApplyAccounts`, default on; off = Needs you when a site needs an account).
- Tests: `test/extension-apply-flows.test.js` (live markup), worker multi-step and settings, the password only for the run's tab; queue.rs any-site rules; API tests updated (LinkedIn refused, 40-minute stale).
- **Verify before signing in** (1.27.2, from a live Workday run: after Create Account, Workday answers sign-in with "Verify your account before you sign in or request a verification email." and the run burned its attempts): the sign-in helpers read the site's own error (`siteError`: Workday's `errorMessage`, `role=alert`, error boxes) and show it in every message; an unverified account isn't a wrong password (`loginResult` `verify`, not `failed`); just after creating an account, or on that error, they wait for `autofill-codes.js` to open the link from Gmail (`__jobVerify`: looking/opened/unavailable/none), press the page's "Resend verification" once if nothing came, then sign in once; with Gmail not connected they stop at once (`needs-verify`) with the site's words. The run remembers the created account across pages (`account` report, `run.account`). An emailed code stops early when Gmail isn't connected (`__jobCodeState`). Auto-apply windows get 5 sign-in tries per company per 10 minutes (others 3), and the limit's message quotes what the site said last.
- **Existing accounts** (1.27.3): `JobApplicationPages.signInHint` reads a site's sign-in/sign-up message as `unverified`, `exists`, `none`, `locked` or `wrong`; the worker remembers sites where you have an account (`jobSiteAccounts` in local storage: the site's tenant and when it signed you in or made the account; `loginResult` `ok`/`created`) and `sitePassword` returns `known`. Both helpers: on a sign-up form where you have an account, the sign-in form instead; "no account" -> sign up; "already exists" on sign-up -> sign in once; a known account (or one that exists) that the job-site password doesn't open, or a locked one -> stop with the site's words (never a password reset). `application-pages.js` now also loads before `autofill-login.js`.
- **Stuck "Pending" and Stop** (1.27.4, seen locally: two Workday jobs never claimed): reloading or updating the extension cuts off the job board tabs' `board-version.js`, so the Queue page's "there's work" nudge went nowhere and the worker only looked every 30 minutes. Now the worker re-injects `board-version.js` into open job-board tabs on install/update (`chrome.scripting.executeScript`, the manifest's host permissions) and looks for work at once, looks every 5 minutes otherwise, and `board-version.js` answers a `job-board:ping` so the Queue page can say "reload this page" when cut off (`useExtensionReachable`). A pending job shows "Taking a while? Check now" after 3 minutes. **Stop** (queued/filling) moves the job to needs_you with a note; `GET /api/autofill/autoapply/{id}` returns `status`, and the worker closes a stopped job's window on the next wake (`stoppedOnBoard`). Submitting can't be stopped.
- **Locked accounts** (1.27.5): a sign-in the site answers with "locked" or "try again later" (`signInHint` 'locked') no longer stops: like 'none', auto-apply goes to the site's sign-up form once, without asking (the popup's account switch, on by default, is the only off switch), also where this browser knows an account. The site's locked message is kept (`__jobSignIn.locked`); if the new account is refused too (usually "already exists" for the same email), it stops with both of the site's messages and doesn't sign in again. `triedCreate`/`triedSignIn`/`locked` are kept for the run in the site's `sessionStorage` (`jobAutoSignIn:<id>`, restored in `walk`), so a sign-in and sign-up on two pages can't bounce. `test/extension-account-signin.test.js` runs `autofill-account.js` on fake pages (linkedom); it found `set()` crashing on a sign-up form with no last-name box (fixed).
- **Retry starts the sign-in limit over** (1.27.6, seen locally: "Auto-apply stopped signing in here after several tries in 10 minutes. The site said: “Verify your account…”", and Retry kept saying it after the account was verified by hand): the limit (`workdayLogins`, 5 fills per site per 10 minutes in a run) didn't know a Retry from a loop. Now Retry, Fill again, edited answers and Approve post `job-board:auto-apply` with `fresh: <item id>` (`wakeExtension(id)`); `board-version.js` passes it on (never held back by its 1.5 s gap), the worker keeps it for an hour (`autoApplyFresh`) and the job's next run gets `fresh: true`, and `sitePassword` then clears that site's count, `failed` and `lastError` once per site in that run (`autoApplyFreshSites`). The limit's message now says Retry starts the count over. (Reloading the extension also clears it: session storage.)
- **Your turn to sign in** (1.27.8, seen locally: "You seem to have an account at stevens.wd5.myworkdayjobs.com already, and your job-site password didn’t sign in" with no site message, though the same password worked by hand): a sign-in with nothing on the page after 8 s (10 s elsewhere) was taken as a wrong password. Now it waits up to 25 s while the site says nothing, then reports `loginResult` 'unclear' (the password isn't marked failed) and says the site said nothing. Where auto-apply can't sign in but you can (an account it can't open, nothing said, failed here before, no create link), the run no longer stops: the helper reports `your-turn` (`yourTurn` in both helpers; `step()` leaves the form alone meanwhile), `walk` waits up to 8 minutes and tells the worker, which flashes the window (`drawAttention`) and notifies (a click focuses the run's window). Once the password boxes are gone the helper sends `loginResult` 'you' (the site is remembered as yours; the saved password's mark is left as it was) and the run goes on. Timed out: the old message, and Retry.
- **Questions worded their own way** (1.27.7, seen locally on a Vanguard Workday form: “How Did You Hear About Us?”, “State” and “Phone Device Type” left for you though the profile has them): (1) Workday's search pickers (`selectinput`: the source question) were refused for anything but schools and majors; now searched for the answer, picking only the one result that is it. (2) The how-you-heard answer matches an option that names it, when exactly one does (`loose`: “LinkedIn” → “Job Board - LinkedIn”). (3) A state in any dropdown, Workday's too (`combo`, no option list until open), tries its full name (“MA” → “Massachusetts”). (4) “Phone Device Type” / “Phone Type” is your phone as Mobile (Cell, Personal Cell…), said so. (5) A dropdown whose rule had your answer but no option spelled that way now goes to the AI (`retry`), and the AI may answer how-you-heard when the profile has it (the portal checks, `heard_question`). (6) **Field lookups** (`kind: 'field'`): a one-line box no rule recognized (“Which state do you reside in?”, “Mobile #”) goes with the draft request; the portal sends the model only the names of the profile fields you've filled (`PROFILE_FIELDS`, never values) and the model names one; the extension fills its value (`F.lookupValues`), shown as “matched to this question by AI: check it”. Someone else's details, a second value, EEO, sponsorship and pay are never looked up.
- **Dropdowns on the Queue page** (1.27.9, seen locally: “How Did You Hear About Us?*” asked as a text box, and a typed answer that wasn't one of the form's options failed): Workday dropdowns show their options only once open, so the summary had none and the Queue page fell back to a text box. Now, before a summary goes to the job board, every dropdown still to answer (`combo`, and Workday search pickers, now marked `d.picker`) is opened, read and closed with nothing chosen (`peekChoices`, `peekOptions`), and the summary keeps up to 250 options (`realOptions(…, 250)`; the AI still gets 30), so the Queue page lists them (`MissingAnswers` already showed a select when a field has options; an earlier answer that isn't one of them is cleared). Pickers are written by `pickerWrite`: searched for first, else found in the list category by category; a category (“Job Board”) isn't an answer: its choices come back as “Job Board > LinkedIn”… (`values.choices`) for you to pick, and “A > B” picks B under A. Your Queue-page answers also match the one option that names them (`F.loosely`). Workday's real prompt markup is still unseen: categories vs leaves are told apart by what a press does (a new list, or a picked item), not by markup.
- **Workday as it is on a live form** (1.27.10, inspected on Vanguard's application in the browser pane: "Couldn’t find how to go on from “My Information”", and LinkedIn never picked in "How Did You Hear About Us?"). Newer Workday tenants have no `bottom-navigation-*` buttons: the step button is `pageFooterNextButton` (in `pageFooter`; "Submit" on Review) and Back `pageFooterBackButton`; `apply-flows.js` takes either (`workdayBack` for `toFirstStep`). The search picker (`selectinput`): a list row is `menuItem[role=option]` and only its inner `promptLeafNode` takes a press (a press on the row does nothing: `press` goes to it); a category has `data-uxi-multiselectlistitem-hassidecharm="true"` and no `radioBtn`, opens its own choices under a `backButton`; the list (`activeListContainer`) draws ~14 rows and is scrolled for the rest; a chosen row (`data-automation-checked="Checked"`) is un-chosen by a press, so it's never pressed; Escape doesn't close the list, a press on the page does (`closePrompt`), so a list left open no longer reads as the next picker's; search results can name one choice twice ("LinkedIn" under Job Board and Social Media), which `F.pick` called ambiguous (`onePick`). A plain answer is searched for, else found in the list or in each category; the Queue page gets every choice as "Category > Choice" (`pickerOptions`, ~30 s at most). A "County" box (`regionSubdivision1`) read as the state: now left for you. `test/extension-autofill-adapters.test.js` `liveWorkdayPicker` models the live list. Later steps (My Experience onward) weren't inspected: that needs Save and Continue pressed.
- **"Select all that apply" on Workday** (1.27.11, Vanguard's Application Questions, inspected live: "Have you ever taken a FINRA … exam? (Select all that apply)" SIE/S6/…/No, and "Do you currently hold … certifications?" CFA/CFP/None). Its boxes have no `name`, so each was read as its own field carrying the whole question, counted as standing alone (`single`), and could not be answered on the Queue page; worded like an agreement ("I certify…"), every box would have been ticked on Submit. Now the boxes in one question's Workday box are one field (`members`, `options`); `read` gives the ticked options "; " between them, `write` ticks only your own answer (`own`: never for you), `holds` compares exactly. The summary marks it `multiple` with its options (never an agreement: `single` is false), and the Queue page answers it with boxes (`ChoiceBoxes`, both in "Answer this here" and Edit answers). Also seen there: 12 Vanguard-only Yes/No facts (worked here, political contributions, relatives, government officials) are `question`s, so AI drafts you read before Submit; the step's "Errors Found" box is too long to quote, and each field's `inputAlert` / `aria-describedby` says which. Voluntary Disclosures and Review weren't reached: those questions are yours to answer first.
- **A search's one result** (1.27.12): Workday takes it by itself on Enter (seen on Vanguard's Skills), so `search` now counts an answer the box holds while it waits, instead of waiting for a result to press and reporting a miss (School, Field of Study).
- **Greenhouse, Lever and Ashby, checked on live forms** (1.27.13, 2026-12-06): `scripts/live-form/inspect.mjs` opens a posting's application in a separate headless Chrome (throwaway profile), loads the extension's field code into it and fills it with a made-up applicant (`probe.js`); a field the profile doesn't answer gets a test answer to check the widget; nothing is attached or submitted (`summary.mjs` prints the result). Run on Figma and Robinhood (Greenhouse), Spotify and Palantir (Lever), Ramp and Notion (Ashby): after these fixes, 0 failed fields on all six. Found and fixed: **Lever's location box** searches on a key press and empties itself on blur without a pick (`retrieveLocations.js`), so "Current location" (required on every Lever form) never kept a city: `search()` now sends a keydown there and picks from its `.dropdown-location` rows. **select2** (Spotify's university list): the hidden `<select>` is the field, the drawn box its anchor. **Ashby "select all that apply"** (`ashby-application-form-input-checkbox-group`, each box named after its option) is one question titled by the group, required from the title; a group asking what the profile answers (worked here before: Spotify's No / Yes - Intern / Yes - Full Time; how you heard: Notion) is classified by its question, any other group stays yours. **Wordings**: sponsorship "now (or in the future)" (Robinhood), "require Notion to sponsor an immigration case in order to employ you", "require work authorization to accept employment where this role is based" (Spotify, options "Yes, I will require work authorization…"); "Are you a US citizen or lawful permanent resident?" from the visa status (`usPerson`); "Have you ever been previously employed by"; worked-here options that say it ("I have never worked at Robinhood", and the note after the question no longer joins the company's name); "Which university are you currently attending or did you last attend? Please select…"; "What is your location?" over a country list picks your country. **Errors read after Submit**: a react-select placeholder ("Select...") or a hint ("Please share 3-4 sentences…") is no longer reported as the site's error. Left as before on purpose: "authorized to work in the country for which you are applying" (Palantir's posting was in Singapore), military status, LGBTQ+, consents.
- **Gem, SmartRecruiters, Workable, Rippling, Pinpoint, Recruitee and BambooHR, checked on live forms** (1.27.14, 2026-12-07; `scripts/live-form/inspect.mjs` now opens each system's application page as the extension does (`ApplyFlows.entryUrl`) and presses its Apply / "I'm interested" button when the posting shows no form). Retool and OneSignal (Gem), AbbVie and Intuitive (SmartRecruiters), Mindex and Flexcompute (Workable), Opendoor (Rippling), Confluence and SafetyWing (Pinpoint), Addepto (Recruitee), Billigence (BambooHR), and again the six Greenhouse/Lever/Ashby forms: no field failed on any of the 17, and every resume box is found. Fixed: **Gem** filled nothing (its form is plain `<div>`s, no `<form>`/`<main>`: `genericRoot` now falls back to the smallest element holding every field when it reads like an application); its unnamed Yes/No radios and how-you-heard boxes are one question each, titled by the text above them (`unnamedChoices`); its react-dropzone box (`role=presentation`) is the resume; links asked in text areas ("Github URL", "Website") are links. **Upload boxes named only by their button** ("Choose file" on Workable, `aria-label="file-input"` on BambooHR, "Choose a file or drop it here"): named by the question (`UPLOAD_ONLY`, the aria-labelledby part that isn't the button, else `uploadQuestion`); without this no resume was ever attached there. **SmartRecruiters**: its resume box is `spl-dropzone[data-test=resume-upload]`; its "Easy Apply" box (fills the form from a resume) is left alone; the City search's list sits in an outer shadow root (`menuFor` looks through the host chain) as `<spl-select-option>` rows (`menuOptions`), and a city is searched as the city but picked as the whole place (`values.place`: "Boston, MA, US", not "Boston, NY, US"). **Workable**: its drawn radios take the answer from the hidden input inside, pressed when the drawn one didn't take. **Pinpoint**: an older react-select (`react-select__` classes) opens from the keyboard and names its options only by class; its label sits five wrappers up (combos look 6 deep), past the value it shows and a hidden small-screen `<select>` (`nearbyLabel` skips what a dropdown shows and invisible non-choice controls). **Recruitee**: a list a button opens that draws only a few rows is scrolled through from the top; its calling-code picker ("Select country calling code: Poland") and Rippling's ("Search") are "Phone country code". **BambooHR**: "dd/mm/yyyy" is a whole date's format, not a day box, and the start date is typed that way (`dateAsShown`). Still yours on purpose: a country the page chose itself (Recruitee's Poland calling code, BambooHR's Czech Republic) is pointed out, not overwritten.
- **Languages, licenses, clearance, driver's license, travel and notice period in the profile** (1.27.15, 2026-12-07): new profile fields `languages` (`[{ name, level }]`, level native/fluent/professional/conversational/basic), `certifications` (`null`: not filled in; `[]`: none; else every one held), `workAuth.clearance` (none/confidential/secret/top_secret/ts_sci), `preferences.travel` (at most 0/10/25/50/75/100 %), `preferences.noticeWeeks` (0/1/2/3/4/6/8/12) and `misc.driversLicense`, on the Profile page ("Languages and licenses", Work authorization, Preferences, Other). Age 18+ already existed (`misc.over18`). The extension answers a question about one of them alone (`qualificationQuestion` in autofill-fields.js, before agreements, since "certification" reads as one): "Do you speak Spanish?" / "Are you fluent in English?" by name and level, a level dropdown, "What languages do you speak?"; a license the question names is Yes, one sharing no word with any of yours is No, `[]` is No, anything between goes to the AI; an active clearance at the level asked, and "able to obtain one?" is No on a visa (needs U.S. citizenship), never AI; a driver's license alone; travel by the percent asked; notice period typed or picked. Mixed questions (sponsorship, relocation, an interview trip, "and reliable transportation") stay yours. `ask: true` on those kinds lets the AI choice step try them when the profile didn't settle it (autofill.js `choiceRecords`). The AI materials (drafting.rs) now carry languages, certifications, travelUpToPercent, noticePeriodWeeks and driversLicense, and field lookups may name languages, certifications, notice period and travel.
- **Workday sign-in as Stevens's live page is** (1.27.16, 2026-12-07; checked on stevens.wd5.myworkdayjobs.com with empty boxes only, never a password): Workday's `signInSubmitButton` is `aria-hidden` and ignores presses; only the transparent `click_filter` beside it answers (an empty press shows "Please enter a valid email"; the same press on the button shows nothing). `press()` used whatever was at the button's centre and fell back to the button itself when that was nothing, which it is whenever the button is off-screen (a small or background auto-apply window): no sign-in and no error, reported as "the site said nothing about why". Now it presses the overlay found beside the button (`JobApplicationPages.pressTarget`), after scrolling it into view. Workday's errors are `<p data-automation-id="inputAlert">` ("Error: Please enter your password"), which `siteError` didn't read; it now does, in the panel and then the application page. And auto-apply's 25 s wait for the form counted from the start of the run, so after you signed in yourself (minutes) the form had ~2 s to show: "Couldn't find the application form on this page". It now counts from the last sign-in, start button or verification.
- **Workday's phone number as its own page checks it** (1.27.17, 2026-12-07; Stevens's run stopped at My Information: "Check 'Phone Number*'"). Workday's apply flow checks the number with `/^[\d\s\-().]{3,20}$/` ("Enter a valid format for Phone Number.", read from candidate-experience-apply-flow.min.js): never a "+", and the code goes in its own Country Phone Code box. Workday phone fields are now always `phoneSplit` (the national number) with that rule as their `pattern`; a number already in the box that the rule refuses (Workday fills it in from your account, e.g. "+1 (617) 555-0123") counts as blank and is replaced (`blank`, `fitsPattern`). And `formError` now reads Workday's `inputAlert` under the field it marked, so a stop says what Workday said ("Phone Number*: Enter a valid format for Phone Number."), not just "Check". Not seen on the live step itself (it needs your sign-in); the rule is Workday's own code.
- **A typed box is left as a person leaves it, on every site** (1.27.18, 2026-12-07): after typing, the extension sent a plain `blur` event, which React forms never hear: their onBlur listens for `focusout`. Live on Ashby (Ramp) all eight fields have onBlur; the old event reached none, `focusout` reaches all. So a site's own check-and-keep on leaving a box (Workday's "Enter a valid format for Phone Number.", formatting, saving the value) never ran anywhere. Now `JobApplicationPages.leaveField` moves focus off the box for real when it has it, else sends blur + focusout; used by every write (`changed` in autofill-adapters.js) and both sign-in helpers. Never Enter or Tab keys: Enter sends a form.
- **Eightfold, Phenom's apply form, Greenhouse inside company pages, Built In and Oracle, checked on live forms** (1.27.19, 2026-12-09; PayPal on Eightfold, HPE's Phenom form, Stripe and CoreWeave's embedded Greenhouse, Built In's own form, Oracle and American Express on Oracle Recruiting; and again the 17 earlier forms: 20 of 22 with no field failing, two jobs had closed). Fixed, all general: **an application in another system's frame** (Greenhouse's embed on Stripe) is opened as its own page (`ApplyFlows.applicationFrame`; Greenhouse by board and job number, since its embed is signed for the page around it), and `?gh_jid=…&board=…` links go there straight away; **upload boxes named by a format hint or a lone "or"** are named by the question; a sentence that says to upload your resume is the resume (`RESUME_SENTENCE`); **a label that is a title, a line break, then help text** ("Veteran Status<br>If you believe…by selecting the box") is judged by its first line when the whole reads as an agreement (`labelLead`); **race as a group of boxes** is known by its choices; "…work in the United States **for PayPal**?" and "…sponsorship **by PayPal**?" drop the employer's name; decline wordings "I do not wish to self-identify" and "Not declared"; "I have a preferred name" is Yes/No; **a dropdown the page drew again** is found again by its id (`refresh`), and **what the page cleared after a fill** is filled once more (a postal code resetting State); **Oracle Recruiting on its branded addresses** (careers.oracle.com, careers.americanexpress.com) is known by its paths, its first step (your email and its terms, `oracleEmailStep`, terms only with accounts allowed) is filled and Next pressed, and a `<footer>` inside a `<form>` is the form's (Oracle's Next sits in one); Oracle's `honey-pot` trap is never filled. Also two backspace characters a shell heredoc had left in committed regexes where `\b` was meant: the emailed-code box never recognised "PIN", and the company-form score. **Not checked**: Oracle past its email step (that sends your email), and sign-in systems (IBM's IBMid, AMD's iCIMS, Google). `scripts/live-form/dump.js` lists a page's fields, their labels' markup and its frames, for reading why.
- **Auto-apply run for real on the local board** (1.27.20, 2026-12-09): `scripts/live-form/local-autoapply.mjs` loads the extension into a throwaway headless Chrome (through the DevTools pipe: `Extensions.loadUnpacked`, since Chrome 137+ ignores `--load-extension`), signs in a made-up test account on localhost:5173, gives it a profile and a PDF resume, connects the extension with a token, queues live jobs for auto-apply and reads each run's summary. Every request a job site sends with the made-up applicant or a file in it is blocked (a plain "block every POST" broke Ashby and Gem, which load their pages with POSTs); page alerts are closed. Run on 20 live jobs across 15 systems, it found what the harness couldn't: **a posting counted as the last step** when it had no form (BambooHR, HPE: an empty application reported as ready for approval; on the first page no form is never final now, so Apply is pressed); **a form drawn in stages** filled before its fields were all there (Workable: filled once their number holds); **Pinpoint's Yes/No questions** named by their section ("3.Questions"): the question is the text each choice's label points at, minus the choice; **Rippling's drawn dropdowns** named "Select" (their own shown text, and a placeholder word, are never a label; the question is a <p> seven wrappers up, and a control's own parts no longer count as another field); "Do you currently require VISA Sponsorship, **or might you in the future**?"; **language boxes** ("Language Skill(s) (Check all that apply)") ticked from your languages; "If located in the US, in what city and state do you reside?"; "Do you live in the United States?" from your address; a notice period asked in a text area; a profile answer the page didn't take the first time is tried again with the second pass (HPE's Phone Device Type); **a step that comes back the same after Next** three times stops with the site's words instead of going round until "more steps than auto-apply goes through"; Oracle's email step is tried once. Left as it is: SmartRecruiters (Intuitive) and BambooHR (Billigence) show an "I'm not a robot" check, so those stop for you. Not checked: anything after Oracle's email step, real uploads and submitting (blocked on purpose).
- **A sent application that came back as "Needs you"** (1.27.21, 2026-12-09): a Greenhouse submit (Flagship Pioneering, approved by the owner) came back as Needs you. (Corrected 1.27.22: its card says the application wasn't sent; the form no longer matched what was approved, because the resume's file was missing on the local board.) A submit can still be slower than 45 s to confirm (Greenhouse's route is `/<board>/jobs/<id>/confirmation`), and Needs you after a pressed Submit invites a Retry that would apply twice. Now it waits 2 minutes (`CONFIRM_MS`), knows more confirmation wordings ("Thanks for applying", "Your application has been sent", "Application complete"), and when none shows it says the application may well have gone through: check the window or your email and mark it, never Retry unless you know it wasn't sent.
- **Ten real jobs in the owner's queue, one per system** (1.27.22, 2026-12-09; filled by the owner's own extension, nothing approved): every resume failed with "Portal request failed (HTTP 404)": the resume's file was gone from local storage, which compose.yaml kept in the build-cache volume (`STORAGE_FS_ROOT: /target/blobs`). Uploads now have their own volume (`blobs:/blobs`), and a missing file says so: "Your resume's file is missing on the job board. Upload it again on the Resumes page". Without a resume the AI drafts nothing ("Upload a resume first"), which is why several easy questions stopped too. Also: **years of experience** ("Years of experience", "…of related experience", "…hands on experience with Python") from the dates of your jobs, overlaps once, a skill counting only jobs that name it, a range list's option that holds it (`experienceQuestion`); "What college/university did you attend?", "The year you last graduated from highest degree"; "sponsorships"; "US citizen or Green Card holder"; "How did you hear about, or where did you find, this job posting?". **Coinbase's "Apply now"** is a link opening Greenhouse in a new tab: the run pressed it again and again in the old one and never finished; a start link to another page is now followed in the same tab, and Apply is pressed at most twice a page. **A closed posting** (NetApp: "The job you are looking for may have closed.") says it closed, not "Couldn't find the application form".
- **The retried queue** (1.27.23, 2026-12-09): years of experience for a skill on your skills list that no job names count all your work history, said so; years asked as choice buttons or a dropdown pick the range holding your completed years (`pickYears`, through `F.pick`: radios, selects and combos alike); **a sponsorship question with no time given is Yes when you need it now or later** (the owner's call: an F-1 OPT applicant answers Yes), No only when neither; "Single sentence description of your last project…" is an AI draft, not a field lookup (`OPEN_QUESTION`); a single box's own words win over its section's legend (Pinpoint's consent read "4. Submit Application"); a search waits for its suggestions by the clock, 9 s (5 s per query when it has several), not 60 short pauses (SmartRecruiters' City failed twice in the owner's run, never in the harness).
- **Submitting a filled Greenhouse form, Rippling's held-back Apply, Pinpoint's data consent** (1.27.24, 2026-12-09). Reproduced with `local-autoapply.mjs ... approve` (fill, approve, submit step; Submit's request blocked): Flagship Pioneering's submit check said "Phone country code", "Location (City)" and the month boxes were "gone from the form". A react-select's search box turns `opacity: 0` once it holds a value and focus leaves it (and since 1.27.18 focus leaves for real), and `honeypot()` took a see-through text box for a bot trap: the filled dropdowns dropped out. A combobox's box (role=combobox, aria-autocomplete=list, aria-haspopup=listbox) is never a trap now. **Rippling**: "Apply" is `aria-disabled` until its form is complete, so a step was judged not final before the fill and nothing went on after it ("Couldn't find how to go on"): the last step is judged again after the fill, and a held-back final button counts (`ApplyFlows.pendingSubmit`). **Pinpoint**: "(Required) Allow us to process your personal information." is an agreement (ticked when you approve, like the rest), and a box answered "yes" / "I agree" on the Queue page is ticked. A search box inside a web component gets focus events first (SmartRecruiters' City failed in the owner's background window; never React's, which opens on focus and closes on the press after). `local-autoapply.mjs` takes `approve` and gives the made-up applicant an education and a job.
- **A submit the extension forgot** (1.27.25, 2026-12-09): Obin AI (Gem) was approved and sent (the owner got the confirmation email), but the job sat in "Submitting": the worker kept the run in progress in `chrome.storage.session`, which an extension reload empties (the owner reloaded to pick up a fix mid-submit), so nothing waited for Gem's confirmation any more. The run is kept in `chrome.storage.local` now. And the board's 30-minute sweep (`auto_next`, `reap_stale`) said "Press Retry to try again" for every job a browser stopped on, which for one stopped while sending would apply twice: for `submitting` it now says the application may well have gone through, check your email or the site first, mark it Submitted, and don't Retry unless you know it wasn't sent.
- **A search box that lists nothing in a hidden window** (1.27.26, 2026-12-09): Bosch's SmartRecruiters City failed in the owner's runs, both for the profile and for "Boston, MA, US" picked on the Queue page, never in the headless harness (where SmartRecruiters now shows a CAPTCHA, so it can't be watched). The auto-apply window opens unfocused, usually behind the owner's, and Chrome treats an occluded window as hidden: a list drawn only on screen never shows. Now `search()` (autofill-adapters.js) tries once more when it found nothing and `document.visibilityState` is hidden: `globalThis.__jobReveal` (set by autofill.js for auto-apply runs) asks the worker (`onReport`, stage `reveal`) to focus the run's window for a few seconds and then put the last focused window back. Once per box. Unconfirmed on the live site: it rests on that explanation.
- **Rippling at submit, one-choice agreement dropdowns, "0 - Other"** (1.27.27, 2026-12-09): 1.27.24 judged Rippling's last step again after the fill, but the submit step still judged it before (Apply held back), so an approved job came back "its steps changed": the submit step now counts a held-back final button on the last page too. Coinbase (Greenhouse) asked two agreements as dropdowns with one choice each ("Yes, I confirm"), and `peekChoices` kept a list only with two or more: an agreement's single choice is kept now, so it's the answer ticked when you approve; "Please confirm receipt of…" / "confirm that you have read…" are agreements ("Please confirm your phone number" isn't). A school list's catch-all spelled "0 - Other", "Other (School Not Listed)" or "Other - not listed" is its Other (`OTHER_OPTION`).
- **SmartRecruiters end to end, web components from the extension's own copy of the page** (1.27.28, 2026-12-09): Bosch's City kept failing in real runs but not in the harness, because the harness ran in the page's own JavaScript world and the extension runs in its isolated one. SmartRecruiters' `<spl-select-option>` defines its own `click()`, which the isolated world never sees, so a press on the outer element chose nothing ("Boston" stayed typed, then was cleared). A web component's option is now pressed where a person's click lands: the innermost element drawn at its middle through its open shadow roots, else its first `[role=option]`/button however deep (a dialog over the page covers the middle) (`landing`, used by `press` and the dropdown pick); press events are `composed`. The harness copy with `ISOLATED=1` reproduces the isolated world (`Page.createIsolatedWorld`). Then the rest of SmartRecruiters, never reached before: its Next sits in `<footer class="form-section">` in `<main>` with no `<form>`, and a `<footer>`/`<header>` inside `form,main,article,section,aside` is now the form's (as ARIA reads it); step buttons are pressed on a web component's own inner `<button>` (`ApplyFlows.press`). Its screening step: label text comes in through `<slot>`s (text is read as drawn), aria-labelledby ids are looked up in the control's own shadow root (`byId`), Yes/No choices drawn as `role="radio"` with no input are collected as one radio question per `role="radiogroup"`, and its `<spl-autocomplete>` dropdowns (Gender, Race) open on focus and a composed ArrowDown. Wordings: "authorized to work in the job's location", sponsorship "for work authorization in the U.S.", a trailing "(definitions)" link, "Prefer not to answer" as a decline, and a Yes/No veteran question (Yes for a protected veteran; No only when it asks about a protected one). A resume counts as attached when its name shows in the upload component's shadow root. The run message carries the board's company (the page said "Oneclick Ui" from `/oneclick-ui/company/BoschGroup/`, and the AI draft named it), unless it's only the hiring system's name; both page readers take the name after `/company/`. Coinbase: a one-choice agreement dropdown was checked at approval with no options (they show only once open), so it read as "changed"; it's opened and read first now, its options go in the summary, and the Queue page asks a problem with it as a dropdown. `local-autoapply.mjs`: a normal user agent, frames on the timeline, `EXT_DIR`, and `FAKE_UPLOADS=1` (uploads answered locally). Verified with the real extension: Bosch fills both steps (City, resume, Next, screening, three agreements), six other systems fill as before or better, the 22-form check and Next/Submit detection are unchanged (SmartRecruiters Intuitive showed its robot check).
- **Branch `feat/autofill`: auto-apply on the proven systems only** (2026-12-09; 1.27.28 merged in the same day). This branch is `feat/auto-apply` plus a switch: auto-apply (and Open and fill on the Queue page) takes links only on Greenhouse, Lever, Ashby, Gem, Workable, Rippling, Pinpoint, Recruitee and BambooHR, the systems whose live forms fill completely (`AUTO_APPLY_READY` in crates/api/src/queue.rs, `READY` in web/src/components/AutoApply.jsx; anything else gets `AUTO_APPLY_NOT_YET`). SmartRecruiters came off the list with 1.27.28: it fills end to end in the local test runner (Bosch), but not yet in the owner's own runs; add `smartrecruiters.com` back to both lists once one goes through. Workday, Oracle, Eightfold, Phenom, Built In, company sites (`?gh_jid=` embeds, Coinbase) and every other system wait until they're proven: add their domains to both lists then. Their code is here too (it's shared), only switched off. Not merged into main.
- **Not verified live**: signing in, creating accounts, emailed codes and walking real multi-step forms (nobody's account was used here). Expect Needs you on unknown sites; each one shows what to teach next. iCIMS often puts its form in an iframe (only the top frame is walked).

### Done 2026-12-05 (auto-apply, phase 1) — branch `feat/auto-apply`, needs migration 023 (`023_auto_apply.sql`, was 015 on the branch)
- **Rule change** (docs/agent-apply.md): until 1.25.0 nothing ever submitted an application. Now the extension submits only a job whose filled summary the user approved on the Queue page, exactly as approved. **Check this with the repository owner before merging.**
- **Flow:** "Auto-apply" (board job pane, or a queued Greenhouse/Lever/Ashby item on the Queue page) → `queued` + `auto_apply` ("Pending") → the extension claims it (`filling`), opens the application in an unfocused window, fills it (Fill + AI drafts; agreements left unticked), and `PUT`s a summary → `prepared` ("Approval needed", summary shown on the Queue page) or `needs_you` (required questions nothing answered, listed in the note). The user ticks "I read all of it" and presses **Submit application** → `POST /api/me/queue/{id}/approve {summarySha}` → `approved` → the extension claims it (`submitting`), fills again without AI, types the approved answers into boxes left empty, stops unless every field holds the approved value and no new required question appeared, ticks the required agreements from the summary, presses the one Submit button, and reports `submitted` only once the page confirms (Greenhouse `/confirmation`, Lever `/thanks`, a confirmation text with the form gone). CAPTCHA, site error or no confirmation → `needs_you` and the window stays open (notification). A job stuck 15 min in `filling`/`submitting` turns to `needs_you` on the next claim.
- **Server:** `migrations/023_auto_apply.sql` (statuses `filling`, `approved`, `submitting`, `submitted`; columns `auto_apply`, `summary` (encrypted, `Field::ApplySummary`), `summary_sha`, `approved_sha`, `claimed_at`). `crates/api/src/queue.rs`: `EXTENSION_MOVES` (the only moves the extension makes), the user can't set the extension's statuses by hand nor change a job while `submitting`, `approve` needs `prepared` + the current summary's sha + no `missing`, `result: submitted` needs `approved_sha == summary_sha` (else 403, logged `refused`). Routes: `POST /api/me/queue/{id}/auto`, `GET /api/me/queue/{id}/summary`, `POST /api/me/queue/{id}/approve`; extension (bearer): `POST /api/autofill/autoapply/next`, `PUT /api/autofill/autoapply/{id}/summary`, `POST /api/autofill/autoapply/{id}/result`. `AUTOAPPLY_PER_DAY` (default 20; owners exempt). Summaries in the export; the daily cleanup deletes those of finished jobs after 30 days.
- **Extension 1.26.0:** `extension/autoapply.js` (worker: one job at a time in `chrome.storage.session`, 1-minute alarm that asks the board only when woken by its Queue/board page through `board-version.js` (`job-board:auto-apply`) or every 30 min; `chrome.windows.onRemoved` ends a job whose window you closed). `autofill.js`: the Fill button's body is now `runFill(opts)` (returns the records and the AI-draft promise); auto-apply handlers accept `autoapply:fill|submit|check` only from the worker (`sender.tab` empty). `autofill-fields.js`: `autoSummary`, `agreementAnswer` (single checkbox or one affirmative option, on a question asking to agree; never "Have you…", non-compete, criminal…), `summaryKeys`/`entryKey`. `autofill-adapters.js`: `submitButton()`, `challenge()` (visible reCAPTCHA/hCaptcha/Turnstile; the invisible badge isn't one), `formError()`. `autofill-api.js`: `AutofillAutoApply`. Popup: "Run auto-apply in this browser" (`autoApply`, default on).
- **Web:** `web/src/components/AutoApply.jsx` (button, `AutoSummary`, wake), Queue page states and polling (4 s while a job is active), `useTracking` counts `submitted` as applied.
- Tests: queue.rs unit tests, `api.rs` `auto_apply_fills_waits_for_approval_and_submits_only_what_was_approved`, `auto_apply_stops_for_missing_answers_a_stopped_browser_and_the_daily_limit`, `auto_apply_is_private_to_its_owner`, auto-apply routes in `every_per_user_route_refuses_another_users_data`; `test/extension-autoapply.test.js` (application URLs, summary, Submit button, CAPTCHA, errors, the worker against stub chrome APIs), `AutofillAutoApply` in `extension-autofill-api.test.js`.
- **Not verified yet:** a live run on a real Greenhouse/Lever/Ashby form (filling is the tested Fill; the Submit press and the confirmation checks are not seen live). Never test the submit half on a real posting.
- Owner steps: apply `migrations/023_auto_apply.sql` before deploying (without it the queue's new columns are missing and the queue routes fail); optionally set `AUTOAPPLY_PER_DAY`.
- **Answers on the Queue page** (same migration, column `answers`, `Field::ApplyAnswers`): a "Needs you" job's required questions the fill couldn't answer get a form on the Queue page (`MissingAnswers`; a Yes/No or menu shows its options, which the summary now carries for empty choice questions). **Save and fill again** sends `POST /api/me/queue/{id}/auto {answers:[{label,value}]}` (kept with that job only, encrypted, merged by question, an empty value removes one, at most 30); the next fill gets them in `next` and types each into the same question whatever its kind (the user's own answer, never a guess), over an AI draft if one is there. "Fill again" from "Approval needed" now restarts too.
- **Your own answers go into any question** (extension 1.26.1, `AUTO_APPLY_VERSION` on the web): `adapter.write(..., { own: true })` skips the "never protected/manual" rule for a Queue-page answer, the submit run's approved values and the approved agreements (found live on Clera's Ashby form: "work authorization to work in that country" is `manual`, and the answer looped). Hidden, disabled, CAPTCHA, password and trap fields stay refused. Without it the submit run could never tick an agreement.
- **AI drafts are kept between fills**: Retry, Save and fill again and Fill again keep the last summary's `drafted` answers with the job (`answers` entries with `"ai": true`, `keep_drafts` in queue.rs; your own answer for a question wins); the next fill types them (still listed as AI drafts) and asks the AI only about questions without one (`runFill({ keepDrafts })`). **New AI answers** (`POST /auto {redraft: true}`) drops them.
- **Resume per job**: `apply_queue.resume_id` (migration 023, `ON DELETE SET NULL`; NULL = the matcher's best match). Picked when starting Auto-apply (board and Queue page) and changeable on the Queue page ("Resume: … · Change", which fills it again); `resumeId` in `POST /api/me/queue`, `POST /auto`, `next` and `GET /api/autofill/autoapply/{id}`; only the user's own stored resumes are accepted (400 otherwise). The extension attaches it, or stops with "The resume you picked is no longer on your Resumes page".
- **Any job link joins the queue** (migration 023 makes `apply_queue.job_id` nullable, unique per user by link when NULL): `POST /api/me/queue {url}` for a link not on the board adds it as is (https only, `links::clean_link`); Greenhouse/Lever/Ashby links can be auto-applied. Names come from the posting's public API (`crates/api/src/links.rs`: boards-api.greenhouse.io, api.lever.co, api.ashbyhq.com; 5 s, no redirects; `Config.look_up_links`, off in tests), else from the link ("acme-labs" → "Acme Labs", "Job application"). The board's Auto-apply button also sends the job's link, title and company, so a board job this deploy's database lacks (local dev) still works. Queue page: "Paste any job's link", with an Auto-apply button for supported links.
- **Edit answers** (Queue page, approval and "Needs you" summaries; extension 1.26.3): every answer but the resume (changed with "Change") and checkboxes becomes a box, or a menu of the form's own options (the summary now carries every choice field's options). "Save N changes and fill again" sends them as answers with their exact place (`{label, type, n}`; `merge_answers` keeps "Company name" in row 0 and row 1 apart), and the refill types each into its own field first (`runFill({ answers })`, `answerFinder`), before anything from the profile. The Queue page's History button is gone (the events route stays). The submit run does the same with the approved summary's values (extension 1.26.4): without it, an answer edited over a profile value got the profile's value back and the submit check stopped every time.
- **Greenhouse employment rows** (found on a live job-boards.greenhouse.io form, 2026-12-05): rows are `.employment-form` inside `.employment--container` (the selector only knew `.employment--form`), labels "Start date month/year", "End date month/year", "Current role". Without the row, "Start date year" was read as the earliest start date and the AI picked end months; now `START_LABEL`/`END_LABEL` know those labels, `datePart` reads "month" in a label, `preferences.earliestStart` refuses "start/end (date) month/year/day", and `CHOICE_BLOCKED` keeps dates from AI picks. Test: `Greenhouse employment (newer boards)…` with the live markup.
- **Agreements asked with one checkbox** (extension 1.26.5; found on OpenAI's Ashby form, 2026-12-06): Ashby builds "Applicant Arbitration Agreement Acknowledgement" and "I hereby certify…" as a MultiValueSelect with one option, a `fieldset.ashby-application-form-input-checkbox-group` whose title label carries `_required_` while the box doesn't. They were read as optional agreements, so the summary said "left unticked" and Submit never ticked them. `autofill-adapters.js` now takes required from a lone box's group title (legend or Ashby title; groups of several boxes are left alone) and keeps that title as `d.question`; the summary shows it with the box's text, and `agreementAnswer` reads both. Open and fill ticks the agreements a form requires too.
- **A failed submit** (1.26.5): stopped before Submit was pressed for something a fresh window may fix (a field the page didn't keep, an agreement that didn't take) → the worker tries once more in a new window, then "Needs you" ("(It tried twice.)"). The site turning it down after Submit → no retry (never sent twice). Either way the page reports `problems` per field (`adapter.fieldErrors()`: `aria-invalid`, the field's `aria-errormessage`/`aria-describedby` text or error box; and the fields that weren't what was approved), `POST …/result {problems}` keeps them in the summary (`attach_problems`, re-encrypted, new hash), and the Queue page's form shows "What went wrong" with the site's message under each field and a box to fix it (answers go to that exact field).
- **Open and fill** (Queue page, with extension 1.26.0): `job-board:auto-apply-open {id}` through `board-version.js` → the worker reads the job from `GET /api/autofill/autoapply/{id}` (owner only, supported hosts only, changes nothing), opens its application in a new tab beside the Queue page and sends `autoapply:prefill`: filled like a background fill plus the Queue-page answers, panel open; agreements, Submit and "I applied" stay with the user.
- Phase 2 (not built): sign-ins and account creation (Workday etc.), using the Gmail connector for codes.

### Done 2026-12-05 (Groq Qwen drafts + "Your story") — needs migration 014 (`014_user_stories.sql`) and `GROQ_API_KEY`
- **Groq first, Gemini second.** `crates/accounts/src/groq.rs` (OpenAI-compatible chat API, bearer key, no redirects, `<think>` stripped, errors mapped to `GeminiError` kinds). `drafts.rs::generate` asks Groq (`GROQ_MODEL`, default `qwen/qwen3.8-27b`) with up to 55% of the 25 s budget (15 s max) when Gemini is also set, then the Gemini chain with what's left. A Groq error, or a reply that isn't the drafts JSON (`drafting::readable`), hands over. `drafting::chat_body` sends the same RULES and materials with strict `json_schema` output and `reasoning_format: hidden` for reasoning models. `/api/health` adds `draftProviders` (`["groq","gemini"]`).
- **"Your story"** (Profile page and Welcome step 3, `web/src/components/StoryEditor.jsx`, `web/src/story.js`): four documents (USER = background and career plan, SOUL = voice, STORIES = true stories per `##` heading, NOTES). A **Copy prompt** button gives a ready prompt for ChatGPT/Claude that writes all four from what the assistant knows about the user; pasting its whole answer fills the boxes (`splitStory`, by `=== USER.md ===` headers). Stored encrypted (`Field::UserStory`, `migrations/014_user_stories.sql`, `user_stories`), `GET/PUT/DELETE /api/me/story` (session + CSRF; four empty documents delete it; 12k chars each, 30k total), in the export, deleted with the account. **No extension route:** only the drafting server reads it. `accounts::story::Story::for_questions` sends USER and SOUL (capped), the stories sharing the most words with the questions, then notes, within `drafting::STORY_BUDGET` (9k chars) — a free model's per-minute token limit is small. Story text is redacted like the resume; its numbers and claims ("quickly learned…") count as the candidate's own.
- **Unknown numbers no longer drop a draft:** it's kept with `note: "Check the number 87: it isn't in your resume or story"`, shown as "AI draft: …" in the panel. Invented claims are still refused.
- **Extension:** a box the page re-rendered since the fill is found again by label before typing (`freshField` in autofill.js; the likely cause of "Couldn't type the draft here"); the status line no longer names Google.
- Tests: `story.rs`, `groq.rs`, drafting unit tests; `api.rs` `the_story_is_saved_encrypted_and_only_its_owner_sees_it`, `groq_drafts_first_with_the_story_and_gemini_takes_over_when_it_fails`, `groq_alone_is_enough_and_its_failure_is_a_503`, story in `every_per_user_route_refuses_another_users_data`; `test/web-story.test.mjs`.
- Owner steps: apply `migrations/014_user_stories.sql` (migrate.yml; it runs every migration in order, 013 from main included) before deploying; set `GROQ_API_KEY` (free at console.groq.com) on Vercel. Without 014 the story routes answer 503 and drafts go on without a story.

### Done 2026-12-05 (AI drafts for open questions, Gemini) — needs `GEMINI_API_KEY` on Vercel
- Extension 1.25.0: after a Fill (no tailored application picked), open questions still empty ("Why do you want to work here?", "Describe a project…") are drafted in **one** request and typed in under a new **AI drafts** group ("AI draft, read before submitting", **Redraft** button). `draftCandidates` / `draftable` in `extension/autofill-fields.js` pick them (text areas, or one-line boxes asking something open; never sponsorship, work auth, EEO, pay, dates, relocation, how-heard, years/degree yes-no, yes/no about you, contact details, cover letters; upstream's `reworded()` intents are reused). `autofill.js`: the request starts after the fill loop and is applied after `busy` clears, guarded by `generation`, `step()` and a new `draftRun` counter (bumped by every Fill and by closing), only into boxes still blank and unfocused. `adapter.replace()` swaps a draft only while the box still holds it exactly. Drafted answers are held with `drafted: true`, so the after-submit save card pre-ticks "Use only for <company>". Popup Settings: **Draft open questions with AI** (`aiDrafts`, default on). The worker (`autofill:draft` in `autofill-api.js`) sends only `sender.url`, refuses the popup, LinkedIn/Indeed/Glassdoor and the toggle off, waits 28 s (`request()` has a `timeout` argument now), and keeps only the ids it sent.
- Server: `POST /api/autofill/draft` (`crates/api/src/drafts.rs`, bearer token). Pure logic in `crates/accounts/src/drafting.rs` (the server's own never-draft rules, which always apply; materials sent as one JSON object; contact details redacted from resume text; output checks that drop unknown/duplicate ids, `needsUser`, placeholders, contact details/links and **any number not in the resume or the job**; UTF-16-aware cut to `maxlength`). `crates/accounts/src/gemini.rs` calls `v1beta/models/{model}:generateContent` with the key in `x-goog-api-key`, JSON `responseSchema`, thinking off/low per model family (2.5: `thinkingBudget`, 3.x: `thinkingLevel`), no redirects; logs status and token counts only. **Model chain** (`GeminiClient::generate_first`): `GEMINI_MODELS` best first (default `gemini-3.1-pro-preview, gemini-3.8-flash, gemini-3-flash-preview, gemini-3.5-flash-lite`) within one 25 s budget; a non-last attempt gets at most half the budget and leaves a fifth for the last; a 429/503/504, timeout, 5xx or 404 hands over to the next model; a model that failed rests (429: 10 min, busy/timeout: 2 min, 404: 1 h) and is skipped, except the last, which is always asked. The reply names the model (`model`). A timeout is its own error (503 "took too long"), and the extension retries a busy/slow batch once by itself. **Claim check**: besides numbers, a draft is dropped when it says something about the candidate that's typical embellishment ("had not previously used", "from scratch", "quickly mastered", "taught myself", "for the first time"…; `CLAIMS` in `drafting.rs`) and the candidate's own materials don't say it. The rules also tell the model to answer motivation questions from the JD and to tell "a time you…" stories only from real examples. The job comes from the board when the page's URL matches (`matching::board_job`), else from the page text the extension read (`JobPosting.extract` with `api:true`). The resume is the picked one (another user's is a 404) or the default; text from `resumes.text` (`db::matching::resume_text`), else its parsed fields. Caps: `user:{id}`/`draft` per day (429; owners exempt) and `global`/`draft` per day (503 "paused"). Audit kind `answers_draft`. No migration.
- Rippling forms (found testing 2026-12-05): custom questions are a `<p>` above a box with no label, aria-label or placeholder, and standard fields carry a generic `aria-label` ("textbox", "Search", "Select...") beside their real `aria-labelledby`. `autofill-adapters.js`: `nearbyLabel` now also takes the closest plain text just before the control (generic forms only), and `genericAria` aria-labels give way to the next label source. This also makes Rippling's race question read as EEO instead of a "new question". Test: `Rippling: questions are read from the text above them…`.
- **Company lookup for "why us" questions** (`drafts.rs` `research_company`, cached a day per company and careers site): first the employer's own careers board (`drafting::board_page` allowlists known job-board hosts, https only, same-host redirects, 5 s, 3 MB; `board_description` reads meta/JSON-LD/`__NEXT_DATA__`, e.g. Rippling's `jobBoard.subtitle`, Greenhouse's board API `content`), else a Google Search grounded call (`research_body`, purpose `search`, its own resting map so a search 429 doesn't sideline a model for drafting). Verified 2026-12-05 on NeoSigma (Rippling): the board's description was used and the draft referenced it. **Google Search grounding answered 429 on every model for the free-tier key**: it needs billing. The notes go to the model as `job.companyResearch` and their numbers may be used. `DRAFTS_WEB_RESEARCH=false` turns the lookup off.
- Also from that test: Rippling's joining date is three boxes (`aria-label` month/day/year); the adapter now gives each `datePart` and the question above, `datePart()` fills day too, and "joining date" maps to `preferences.earliestStart`. Redraft restores the previous draft if the new one can't be typed; drafts emptied by the page within 1.5 s are typed again once (`recheckDrafts`).
- More from the Rippling test: (1) the off-page honeypot rule measured from the screen, so boxes scrolled past (after the EEO dropdowns at the bottom) were refused as traps; it now adds the page's scroll. (2) The résumé input is hidden inside a `<label aria-labelledby="file-input-N field-N-label">`; a file input now takes that label's `aria-labelledby` (minus "Total 0 file selected"), and an upload prompt listing file types ("Drop or select (.doc / .docx / .pdf)") still counts as a prompt. (3) Radios are `<div role="radio">` over `aria-hidden` inputs: the drawn choice is the anchor, its text the option, it is what gets clicked, and the question is the radiogroup's label or the text above it (a bold word inside that sentence no longer wins).
- **Text-message consent** (new profile choice `preferences.textMessages`, Yes / No / not set, on the Profile page under preferences): `classify` gives kind `textConsent` to a radio, select, dropdown or checkbox about texts alone (`TEXTS`, and none of `NOT_JUST_TEXTS`: calls, email, marketing, terms, privacy, a signature…), answered only from that choice (never a saved answer); an opt-in checkbox is ticked for Yes and left unticked for No. Not set leaves it to you.
- **In-office questions** (2026-12-05): profile `preferences.inOffice` ("Willing to work in the office full-time (on-site every day)?", Profile page Preferences, next to the on-site/hybrid Yes/No over `workMode`). `autofill-fields.js` `officeQuestion` / `officeAnswer`: yes/no questions about the office alone (radio, select, combo, yes/no buttons, or a plain text box); "5 days", "every day", "fully on-site" use `inOffice`, "hybrid", "3 days a week" use `workMode` (remote = No), plain ones use `inOffice` else remote-only = No, and anything the profile doesn't settle stays for the user. Mixed with relocation, travel, pay or eligibility: left for the user. Panel reason "From your work-location answers in your profile, check it".
- Local test database: `crates/api/tests/api.rs` turns `max_users` off and compose's dev API sets `MAX_USERS=0`; test runs had filled the default 500-user cap in the persistent volume ("Sign-ups are full for now").
- `vercel.json` now has `"functions": {"api/server.rs": {"maxDuration": 30}}`. **Check it on a preview deploy before it reaches main**: Vercel fails the build when a `functions` pattern matches nothing.
- Privacy page and Autofill page updated (Gemini's free tier lets Google use what is sent; turn on billing for the key to avoid that).
- Tests: `drafting.rs`/`gemini.rs` unit tests; `crates/api/tests/api.rs` `drafts_answer_503_when_not_configured`, `the_extension_drafts_open_questions`, `drafts_are_capped_and_a_busy_gemini_is_a_503`, `the_server_wide_draft_cap_pauses_drafting` (fake Gemini), and a draft case in `every_per_user_route_refuses_another_users_data`; JS tests in `extension-autofill-{fields,adapters,api}.test.js`.
- Verified live on 2026-12-05 against the local dev API with a free-tier key: drafts in 2-13 s, Redraft, sponsorship/salary never sent. Free-tier behaviour seen that day: Pro models answer 429 at once (no quota), `gemini-3.8-flash` took 6.5 s, then 35 s, then timed out, and `gemini-3.5-flash-lite` answered in 1-2 s; hence the chain. **A Google AI Pro (Gemini app) subscription doesn't raise API limits**; Cloud Billing on the key's project does (Tier 1), and the subscription's monthly Cloud credits apply to API calls made with a paid key. Not verified yet: a live Fill through the extension on a real Greenhouse/Ashby form (needs Playwright's Chromium, or a manual run in Chrome).

### Done 2026-12-05 (questions the profile settles; AI picks for other choices; in-office preference)
- **Profile rules** (`autofill-fields.js` `settledByProfile`, tested on Flatiron Health's Greenhouse form): sponsorship worded "now, or will you in the future," (`intentWords`); the sponsorship follow-up "willing to answer questions to help evaluate sponsorship" -> Yes once the profile states sponsorship (`sponsorFollowUp`); relocation phrasings ("…to the preferred primary location of the position", not "at your own expense"); "Have you ever worked for X / do you now or have you ever worked for Roche or a Roche subsidiary / former employee of X" against the experience list (`workedAt`, empty history = left to the user); "Does your current employer…/Do you currently work for a … company" -> No when no job is current, "Are you currently employed?" either way (`currentEmployer`). Panel says "From your work history, check it". "Acknowledge" notices and terms stay with the user (protected).
- **In-office preference**: `preferences.inOffice` (Profile -> Preferences, "Willing to work in the office full-time (on-site every day)?"); in-office yes/no questions are answered from it and `workMode` (`officeQuestion`/`officeAnswer`: full-time vs hybrid "3 days" vs plain).
- **AI picks for other choice questions** (Yes/No, dropdowns no rule settles): `choiceCandidates`/`choosable` (never sponsorship, work auth, EEO, pay, terms/acknowledgements, how-heard, years of experience; mirrored server-side in `drafting::choosable`), options read with `adapter.peekOptions` (opens a closed menu, reads, closes, picks nothing), sent with kind `choice` in the same request (MAX_QUESTIONS 16). The model must answer with one of the options exactly (`check` for `Kind::Choice`, and again in the worker); work preferences and home city (`Materials::with_preferences`) go only with choice questions. Shown as "AI answer from your profile, check it", no Redraft.
- **Requests carry today's date** (`"today"`): without it both Gemini and Groq read "B.S., May 2026" as unfinished and picked "highest completed education: High school". With choice questions the request goes to Gemini first, Groq only as fallback: Groq's qwen model still contradicted itself on choices (verified live 2026-12-05; Gemini picked all correctly).
- Local only: `compose.yaml` sets `DRAFTS_PER_DAY` to 10000 because the test suites share the dev database and count against the same daily cap (production default stays 200). The integration tests set `max_users = None` for the same reason (502 accumulated test users had filled the 500 cap).
- **Person questions** (2026-12-05): "the country you are applying to" reads as the US for right-to-work and sponsorship (`APPLYING_COUNTRY`); "Are you a U.S. citizen or national, U.S. lawful permanent resident, refugee … or asylee?" -> Yes for citizen/green card, No on a visa (`usPerson`); "If no, … country of citizenship … If yes, select 'N/A'" -> N/A for a U.S. person, else the new profile field `workAuth.citizenship` ("Country of citizenship", Profile -> Work authorization; `WorkAuth::citizenship` in `profile.rs`, no migration: profiles are JSON). "Preferred First Name" falls back to the first name (panel says so); "Preferred/Legal/Last name (if different)" is left empty (Skipped). Salary questions stay with the user.
- **Workday rows** (checked against a saved NVIDIA Workday "My Experience" page, 2026-12-05): a row is `div[data-fkit-id="education-44--null"]` inside `[role="group"][aria-labelledby="Education-1-panel"]`, but every field box in it also has `data-fkit-id="education-44--schoolName"`; only the `--null` one is a row (the earlier selector made every box its own row, so values came from the wrong entries: the cause of "Check the existing row" and School/GPA "did not keep"). Rows are also found from control ids (`rowIdPrefix`). The page root is `applyFlowMyExpPage` (`roots.workday` takes `[data-automation-id^="applyFlow"]`). Dropdown buttons carry `aria-label="Degree Bachelors Required"` (`ownAria` drops the shown value and "Required") and a hidden `<input class="css-77hcv">` with no id/name beside them, now skipped (it was the "Degree" box the AI tried to type into). Field of Study and Skills are multiselects (`data-uxi-widget-type="selectinput"`): `read()` is the picked items (`pickedItems`), never the search text; Field of Study is typed, searched on Enter and the matching result picked; the picked-items list (`selectedItemList`, also a listbox) is never taken as the menu. Skills get kind `skills` ("Pick your skills from the site’s list"; filled from Workday’s own resume parse, not by us). Rows Workday filled from the resume are matched to the profile entry they hold (`F.matchRows`: same company/school, or one name starting with the other, "Initech Pune" = "Initech"; else most fields alike; blank rows take the rest) and their blanks are filled from it; a filled value the entry disagrees with is flagged ("The page filled “Bachelors”; your profile says M.S."). `holds()` accepts the same number written another way and option-picked names. Tests: `Workday My Experience (real markup)…`, `Workday Field of Study…` (made-up values in the page’s markup). Not verified in a live browser: the Field of Study result list’s markup (assumed `[role=option]` in a new listbox) and the Degree menu.
- **Workday, second live Fill (2026-12-05):** (1) an empty Work Experience section got no rows: `sectionFor` climbed from the heading to the whole page (no fields in an empty section) and found three Add buttons. Workday sections are now `[role=group][aria-labelledby="Work-Experience-section"|"Education-section"]`, and the heading climb stops at the first box with one Add button (none if two). (2) "did not keep" on School/GPA and "check the value" on a Degree that showed Masters: Workday redraws a row after each change, so the old element was checked. `adapter.again(d)` finds the box now on the page by its id (used by `holds`, the dropdown pick check, and `freshField` in autofill.js, which matched by label — every education row has the same labels). (3) Month/year boxes are `input[role=spinbutton]`; what Workday took is `aria-valuenow` (absent while showing MM/YYYY), so `read` uses it and `spinTo` types the value, then presses the digits as keys if Workday ignored it; a date Workday never took is reported, not claimed. (4) Field of Study without the profile’s field in Workday’s list: `F.searchQueries` (the name, its first two words, its longest words; at most five) and `F.closestOption` (most of its words, stems alike, at least half) pick the closest result; the panel says "The closest option to your “…”, check it" (`values.note`, `values.picked`). The same applies to a Field of Study dropdown. Tests: `Workday: an empty Work Experience section…`, `Workday redraws a row…`, `Workday month and year boxes…`, `Field of Study missing from the list…`. Still not seen live: Workday’s Field of Study result list and whether its spin boxes take typed values or only keys.
- **Workday, third live Fill (2026-12-05):** (1) Degree kept failing because in Chrome a `<button>`’s `.value` is its value attribute, and Workday’s is an internal id ("0c40f6bd…"): `read()` now takes a button’s shown text, never its value. (2) Date boxes never reached the panel: Workday’s spin inputs are see-through (opacity 0) under the "MM"/"YYYY" they show, and `honeypot()` refused see-through text boxes; a `role=spinbutton` with `aria-valuemax` is never a trap now. (3) "I currently work here" on a past job said "Not in your profile"; it is Skipped, "Left unticked: not your current job in your profile". (4) Field of Study search: the box is pressed first (opens Workday’s prompt), Enter is sent as keydown/keypress/keyup with `keyCode`/`which` 13, results are also looked for as `[data-automation-id="promptOption"]` (label in `data-automation-label`) outside any listbox, and results are pressed (pointer/mouse down and up, then click). Workday’s real result-list markup is still unseen.
- **Lists without your answer, on every site** (2026-12-05, after the user asked that it work for every application, not just Workday’s Field of Study): one rule, `F.listPick(labels, values)`, used by native selects, radio groups, dropdown menus (`combo`) and type-to-search lists (`search`) alike. Order: your own answer (`pick`); for a field of study (`values.near.kind = "field"`, set by `fieldValues`) tier 1 an option with at least half of its words and a telling one (stems; "Science", "Engineering", "Technology"… alone never count), tier 2 a related field by its usual name (`FIELD_FAMILIES`: computing → Computer Science, Computer Engineering, Software Engineering, Data Science…; also electrical, mechanical, business, math/physics), tier 3 a telling word in common (clear winner only) or any field of the family in other words, tier 4 a broader field ("Engineering"); for a degree (`degreeValues`) the same level in other words ("Graduate", "Undergraduate", "Masters / Graduate"; `levelOption`); for a school only "Other"; last "Other"/"Not listed"/"None of the above" (`OTHER_OPTION`). The panel says "The closest option to your “…”, check it" or "Your “…” isn’t in the list: chose “Other”, check it" (`F.nearNote`, `values.note`/`values.picked`). Search lists try your names, then (fields) the first two words and the family’s two usual names (`F.searchQueries`), take tier ≤ 2 at once, keep a weaker result until every search was tried (then search it again and take it), and search "Other" only when nothing came close; results left over from the previous search are ignored. The user confirmed Computer Science or Computer Engineering is fine when Data Analytics isn’t listed. Tests: `any list without your answer…`, `the closest option works in a plain <select>, a radio group and a dropdown menu alike`, `a search list without your field searches related fields…`.

### Done 2026-11-24 (Workday back on the server; extension no longer collects it)
- The 429s were Workday's Cloudflare refusing Node's `fetch` (undici), from GitHub's runners and a home connection alike; the same request through Node's `https` module with the same user agent gets JSON. `src/collectors/http.js` sends `myworkdayjobs.com` through `nodeFetch` (`NODE_HTTP_PLATFORMS`); tests that fake `fetch` clear that set.
- `scripts/discover-workday.js` finds every Workday tenant in Common Crawl, checks each live (one software search, one posting for the employer's legal name) and writes `src/data/workday-discovered.json` (1,244 employers on 2026-11-24, after the usual exclusions). `src/config.js` loads them as `cadence: 'wide'`, search-only entries; `workday-wide.yml` collects them twice a day, `discover-workday.yml` refreshes the list monthly.
- Extension: Workday collection removed (`workday-collect.js`, popup controls, `AutofillShareReady`, `workday-tenants.json`); an update clears its stored settings and alarm.

### Done 2026-11-24 (Workday login on the server) — needs migration 010 before deploy
- One Workday email + password per user, set on the Autofill page ("Workday accounts" card, `web/src/components/WorkdayLogin.jsx`: generate, save, remove; the password is never shown again). Stored as encrypted `{email, password}` JSON (`Field::WorkdayLogin`, bound to the user id) in `workday_logins` (`migrations/010_workday_login.sql`). Routes in `crates/api/src/workday_login.rs`:
  - `GET /api/me/workday-login` → `{ email, set, updatedAt }` (no password); `PUT` `{ email, password? }` (password 12–128 chars with upper, lower, digit and symbol; left out = keep the saved one, required when none is saved); `DELETE` → `{ ok: true }`. Session + CSRF like every `/api/me/*` route.
  - `GET /api/autofill/workday-login` (bearer) → `{ email, password, updatedAt }`, all null when none is saved.
- While the table is missing these answer 503. Export lists the email and date only. Privacy page updated (the password is no longer extension-only). Tests: `workday_login_is_set_on_the_web_and_read_only_by_the_extension`, plus the routes in `every_per_user_route_refuses_another_users_data`.

### Done 2026-11-24 (extension needs no collect token)
- Workday collection and the boards' captures go through the connected account (`/api/capture/jobs`); the server forwards with COLLECT_TOKEN, which no browser holds any more. The popup's Collect token box is gone (an older install's saved token still works).
- Rows from a Workday page must link to Workday, are stored as source `workday`, and count against `WORKDAY_SHARES_PER_USER_PER_DAY` (default 20,000), apart from the 3,000 general share cap. `OWNER_SUBS` accounts aren't counted.
- Share uploads split at 200 rows or ~200 KB (the API takes 256 KB).
- The scrape workflow writes to Neon directly (DATABASE_URL, through src/services/ingest.js, shared with /admin/ingest), like collect. GitHub's COLLECT_TOKEN secret (rotated 2026-11-24) is no longer used by any workflow, so it needn't match Vercel's; only Vercel's own value matters (Node /admin and the Rust share route read the same variable).

### Done 2026-11-24 (Built In links, Workday token message)
- Built In links: a builtin.com link no longer overwrites an employer's link on upsert (pg + SQLite). Titles Built In cut short ("Full-stack Engineer 4" for "…, Enterprise Data Tech") match when one same-city posting fits.
- `fix-builtin-links.js` matches rows we already store from the employer first (the Workday rows from the extension, Greenhouse, …); `--stored-only` runs after every scrape (scrape.yml). Rows stored before this: run backfill-derived, step fix-builtin-links (dry run, then apply).
- Extension 1.18.1: "Run Workday now" says when the collect token is missing. Workday collection sends nothing until the owner pastes COLLECT_TOKEN (Vercel env) into the popup and saves.

### Done 2026-11-24 (job alerts, Telegram, apply queue) — not live until the owner steps below
- **Alerts** (`/alerts`, `crates/api/src/alerts.rs`): saved searches with the board's filters (role, level, sponsorship, restriction) plus companies, title keywords and locations; instant (after each collect), daily or weekly; sent to the user's linked Telegram chat (email alerts were removed 2026-11-24; making an alert needs a linked chat). Name and filters are encrypted (`Field::AlertSpec`). `collect.yml` step "Send job alerts" runs `.github/scripts/send-alerts.sh` after a successful collect: `POST /api/cron/alerts` with `CRON_SECRET`, 10 alerts per call, 30 s apart while `remaining > 0`. Each alert sends jobs first seen since it was made that it hasn't sent (`alert_sent_jobs`), at most 10 per message plus a link to the board. No linked chat or no bot token: nothing is sent and the matches wait for the next run.
- **Chat** (`crates/api/src/chat.rs` = channel-agnostic commands, `telegram.rs` = adapter): link with a one-time code from the Alerts page (`/start CODE` via the t.me deep link, or `/link CODE`); `/jobs`, `/alerts`, `/pause`, `/resume`, `/apply <number|link>`, `/unlink`. The webhook checks `X-Telegram-Bot-Api-Secret-Token`, answers private chats only, and replies inside the webhook response. Chat ids are encrypted and found by an HMAC (`chat-address/v1`). WhatsApp later = a `whatsapp.rs` adapter + `Channel::WhatsApp`; its replies within 24 h of the user's message are free, but alerts outside that window are paid template messages, so it'd be reply-only.
- **Apply queue** (`/queue`, `crates/api/src/queue.rs`): `queued`/`prepared`/`needs_you`/`submitted_by_you`/`skipped`, every change logged in `apply_events`. Extension 1.17.3 shows the next 5 in the popup (read only, `GET /api/autofill/queue`). Agent groundwork: tokens with scope `agent` (`POST /api/me/agent-tokens`) reach only `/api/agent/queue*` and can set only `prepared`/`needs_you`; the user alone sets `submitted_by_you`. Design: `docs/agent-apply.md`.
- Migrations `migrations/007_alerts.sql` and `008_alerts_telegram_only.sql` (Telegram-only default, strips `email` from old alerts; run migrate.yml → apply, before deploying). Tests: `crates/api/tests/api.rs` (`alerts_belong_to_their_owner_only`, `the_queue_is_private_and_an_agent_stops_at_prepared`, `the_alert_run_sends_new_jobs_once` against a fake Telegram, `telegram_links_one_account_per_chat_and_answers_commands`; new routes added to `every_per_user_route_refuses_another_users_data`).
- Rotating `DATA_KEYS` changes the derived keys: linked chats must link again.
- Follow-up: an "Add to queue" button on board rows (`JobsTable.jsx`/`CompanyGroups.jsx`); today jobs reach the queue from Telegram (`/apply`, the Queue buttons) or a pasted link.

**Owner steps for alerts (not done; nothing is sent until they are):**
1. Run the `migrate` workflow with `apply` (adds the 007 tables).
2. (Removed: email through Resend.)
3. Vercel → project `job` → Settings → Environment Variables: `CRON_SECRET` (if not already set; 16+ random characters).
4. GitHub → repo → Settings → Secrets and variables → Actions: `CRON_SECRET` (same value as Vercel). Until it's there the alert step does nothing.
5. Telegram: in Telegram open **@BotFather** → `/newbot` → name + username → copy the token. In Vercel set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` (without @) and `TELEGRAM_WEBHOOK_SECRET` (16+ of A–Z a–z 0–9 _ -). Redeploy, then register the webhook once from your own terminal: `curl "https://api.telegram.org/bot<TOKEN>/setWebhook" -d url=https://job-two-xi.vercel.app/api/telegram/webhook -d secret_token=<SECRET> -d 'allowed_updates=["message","callback_query"]'` (`callback_query` carries taps on the "Queue" buttons).
   **Done 2026-11-24:** bot `@us_swe_jobalerts_bot` ("US SWE Job Alerts"), webhook registered with both update types, Vercel variables set, `CRON_SECRET` in GitHub matches Vercel. Set once through the Bot API (not in code; re-run if the bot is recreated): `setMyCommands` (jobs, alerts, apply, pause, resume, help, unlink), `setMyShortDescription`, `setMyDescription`, and `setMyProfilePhoto` with `web/public/icon-maskable-512.png`.

### Done 2026-11-24 (security audit)
- Roles live in `crates/api/src/roles.rs`: `Role::of` (User, or Owner when the Google sub is in `OWNER_SUBS`) and an `Owner` extractor; owner-only handlers take `Owner`, so others get 404. `/api/auth/me` also returns `role`.
- Session and sign-in nonce cookies are `SameSite=Strict` (sign-in uses GIS popup mode, so nothing cross-site needs them). New test `every_per_user_route_refuses_another_users_data` calls every `/api/me/*` and `/api/autofill/*` route as another user: all 404, nothing changes. **New per-user routes must be added to it.**
- Node `/admin/*`: deny by default. With `COLLECT_TOKEN` it's compared in constant time; without one, only a non-production server answering a loopback request works (Vercel answers 503). Public routes cap page (1000) and filter length (200); async errors are a bare 500 (they used to crash the process).
- Links: normalize drops non-http(s) `apply_url`; the web app renders job links through `webHref` (`web/src/safe-url.js`). `vercel.json` adds HSTS and `X-Frame-Options: DENY`. Dependencies: `npm audit fix` in both packages, plus a `qs` override.

### Done 2026-11-24 (Greenhouse codes per company, Workday create account)
- Greenhouse codes come only from mail naming the company being applied to: the extension sends the board slug (`JobApplicationPages.greenhouseBoard`: path, or `for` on embedded forms) and the page title's company; `gmail::greenhouse_company_matches` checks the subject and the start of the text (letters and digits only). Gmail is searched with `after:<now-15 min>`, up to 10 messages.
- Workday create account is automated at the owner's request (extension 1.20.3): fills email + both passwords, ticks `createAccountCheckbox`, presses `createAccountSubmitButton` once, under the same conditions as Sign In (user interacted, tab visible, no earlier failure). With a CAPTCHA on the form it fills only. Failure (form still there after 10 s) is recorded like a failed sign-in.
- `test/extension-autofill-live.cjs --live` covers sign-in, create account, the CAPTCHA case and a Greenhouse code fill through the fake portal (all pass). Not yet run against a real Workday tenant or a real Greenhouse email.

### Done 2026-11-24 (Gmail connector)
- Settings → **Connectors** → Connect Gmail (`web/src/pages/Settings.jsx`). Replaces the extension's own implicit-flow Gmail sign-in (`response_type=token`, no PKCE, no refresh token), which never shipped because `gmailClientId` was empty.
- Server side, OAuth 2.0 authorization code + **PKCE (S256)** + **OIDC**: `crates/accounts/src/gmail.rs` (client, PKCE, Gmail reading, code/link picking) and `crates/api/src/connectors.rs` (routes). `POST /api/me/connectors/gmail/start` seals `{state, verifier, nonce, exp}` with AES-GCM bound to the user id into `__Host-jb_gmail` (HttpOnly, SameSite=Lax, 10 min; the session cookie is Strict so it isn't sent on Google's redirect). `GET /api/connectors/gmail/callback` checks the cookie, `state` (constant time), trades code + verifier + client secret, verifies the ID token (Google keys, `aud` = Gmail client, nonce), requires `gmail.readonly` in the granted scopes (else revokes), and redirects to `/alerts?gmail=<word>#connectors` with `Referrer-Policy: no-referrer`. A reconnect revokes the replaced grant.
- `gmail_connections` (migration 009): refresh token and Gmail account encrypted (`Field::GmailGrant`), access token cached encrypted (`Field::GmailAccess`) until a minute before expiry. `invalid_grant` on refresh deletes the row (Settings shows Not connected). Disconnect and account deletion revoke at Google. Export lists the connected address only.
- Extension 1.20.0: `gmail.js` asks `POST /api/autofill/gmail/code` / `/verify-link` with the autofill token (skip list of used message ids stays in `chrome.storage.session`), re-checks the code shape and the link (https, this tenant, verify path). `identity` permission, Google host permissions and `config.js` removed. Popup card links to Connectors.
- Limits: 20 connect starts and 600 Gmail lookups per user per day. Tests: `cargo test -p accounts gmail`, `crates/api/tests/api.rs` `gmail_*` (fake Google: PKCE, state, nonce, scope, cross-browser, revocation), `test/extension-gmail.test.js`.
- Not verified: a real Google consent round trip (needs the owner's client, step 2 under "Not verified / open").

### Done 2026-11-24 (closed-job detection)
- Closed postings now leave the board within ~6 hours instead of lingering until retention. `src/services/closed.js`, run from `collectAll` after the upsert.
- Rule: when a company's fetch succeeds with a complete, non-empty listing, each stored row of that source and company that nothing listed this run gets `missed_runs + 1`. At 2 the row is deleted. A row counts as listed if its link is in *any* collector's answer this run, or anything updated it since the run started (another source's copy, a scraper or extension ingest). So a job another source still lists is never deleted, whichever source inserted it. Any sighting resets the count. Failed, empty or `partial` answers never count. Neither does a company where more than half its rows (and more than 2) would go missing at once: that's logged as `closed.suspicious` and left alone. Two boards with one name: if either fails, neither is judged.
- Opt-in per collector with `fullListing: true`: greenhouse, lever, ashby, workable, recruitee, pinpoint, gem (one request returns the whole board); bamboohr, rippling (one list request has the whole board, details only add text); smartrecruiters (paged, but now marks a cut-short listing `partial`). Left out: workday, pcsx, microsoft, amazon, uber, oracle_hcm, capgemini, wipro, goldman_sachs, jibe, eightfold, netflix, bytedance (search, caps, or a failed page that keeps going), jsonld (lastmod filter, `maxDetail`), getro and the aggregators. Also apple and microsoft, which the scraper ingests under the same source name. A test checks that no opted-in source shares a name with a scraper target or `extension`.
- Needs `migrations/006_missed_runs.sql` on Neon. Until it's applied, the step logs `closed.skipped` and the run carries on. SQLite adds the column at boot.
- Known gap: if the only other source still listing a job fails two runs in a row while the employer's board drops it, the row goes. It comes back on that source's next good run.
- First live run (collect run 45373176374, 2026-11-24): closed 0, counted 190 misses, held back 107 companies as suspicious. The cause: the step ran before the retention sweep, which deleted 14,771 rows past 14 days in that same run (backlog from before pruning worked). Those rows made most companies look half-closed. Closing now runs after the sweep. Check the next scheduled run's `collection.closed` / `closed.suspicious` lines.

### Done 2026-11-24 (CURSOR.md T2–T5, collector hardening)
- T2: failed silent Gmail re-auth says "Reconnect Gmail in the extension popup to fill codes." once and stops; code-note colors updated (extension 1.17.2). T1 still waits for the owner's Gmail OAuth client ID.
- T3: updater restarts browsers holding a pre-1.16 copy (`--restore-last-session`); fixed a one-process `Count` bug found in a Playwright sandbox test. macOS script not yet run on a Mac.
- T4: resume-title words (+5) break ties between resumes of one family. T5: Profile Save off until an edit; Welcome uses `ResumesBody`.
- Collector: `collectAll` now awaits the Postgres store (prune and run log never completed before); upserts in 250-row transactions with per-row fallback; runs exit 1 when nothing was fetched or `DATABASE_URL` is missing; first-page failures fail the company. Wayfair is collected via `jsonld` (sitemap + JSON-LD). Collect and scrape are triggered every 30 min and run when 170+ min have passed (`.github/scripts/due.sh`), i.e. every 3 hours.

## Current state and next work (updated 2026-11-24) — START HERE

**Live:** https://job-two-xi.vercel.app (Vercel project `job`, GitHub
`SomyaPadhy4501/Job`). `main` = `fix/panw-staff-and-edge-cases` (kept in
step); the owner asked to push straight to `main` with no PRs. Push to
`main` first, then the branch: pushing both at once makes Vercel build only
a preview first.

**What exists now** (details in "Rust backend" below):
- Rust `/api/*` function (`crates/`, `api/server.rs`): Google sign-in,
  sessions, resumes, encrypted profile + answer bank, extension tokens,
  export/delete, `/api/autofill/*` (bearer), `/api/capture/jobs` (users share
  listings → forwarded to Node `/admin/ingest`), daily cleanup cron. Node
  still serves `/jobs`, `/companies`, `/stats`, `/admin/*`.
- Web (`web/src`): sign-in is required for everything except `/privacy`
  (`App.jsx` → `pages/Landing.jsx`). New accounts go to `/welcome`
  (`pages/Welcome.jsx`: resume → about you → job-board defaults → extension).
  Profile has `board` defaults (role/level/sponsorship/restriction/view,
  validated in `crates/accounts/src/profile.rs`); `pages/Board.jsx` applies
  them when the URL has no filters. Production builds redirect one-off
  `*.vercel.app` deploy URLs to the main host (`web/src/site.js`,
  `main.jsx`): Google sign-in only works on registered origins.
- Extension (`extension/`, v1.14.0, served as a zip from `/autofill`, built
  by `web/scripts/pack-extension.mjs`): autofill on Greenhouse/Lever/Ashby/
  Workday automatically, any other site via popup "Autofill this page"
  (per-site optional permission); resume picker; Ashby Yes/No clicked via
  `safeButton` (no `guardedClick` exists, despite older notes);
  "this country"/"country where the job is located" = US; after the user
  submits, unsaved custom answers are held per tab (`autofill:holdAnswers`/
  `takeAnswers` in `autofill-api.js`, `chrome.storage.session`, 30 min) and
  offered in a small card (`offerHeld` in `autofill.js`). Light UI in the
  panel and popup.

**Production config (done):** Vercel env has `GOOGLE_CLIENT_ID`, `DATA_KEYS`,
`CRON_SECRET`, `STORAGE_DRIVER=s3` + `S3_ENDPOINT/REGION/BUCKET/ACCESS_KEY_ID/
SECRET_ACCESS_KEY` (Backblaze B2, bucket `jobboard-resumes-7k3q9x`,
`us-east-005`; R2 was rejected: the owner won't add a credit card anywhere),
`SIGNUPS_OPEN=true`, `INGEST_URL`. Migration 004 applied to Neon. Google
Cloud project "Job Board" (`job-board-515704`), client "Job board web",
origins `https://job-two-xi.vercel.app` + `http://localhost:5173`; consent
screen is still in **Testing** (only the owner's Gmail can sign in).

**Done 2026-11-24 (second session):**
- Deploy of `bb125ae` confirmed: `/downloads/extension.json` said 1.10.0 and
  `/api/health` was all true.
- Merged the TikTok/ByteDance collector (`src/collectors/bytedance.js`); its
  title gate now passes "Senior" titles so `levelVerdict` reads the posting,
  like every other collector.
- Added Caterpillar (`cat`/wd5), Verizon (`verizon`/wd12) and WEX
  (`wexinc`/wd5) on Workday. TD Bank was already wired.
- Extension 1.11.0: location search boxes (Ashby "Where are you currently
  located?", Greenhouse "Location (City)") type the city and pick the one
  suggestion matching city + state + country (`pickPlace` in
  `autofill-fields.js`; ambiguous = nothing picked, box cleared). Date
  pickers (Ashby "When can you start?") get the earliest start date as
  MM/DD/YYYY. Verified live on OpenAI's Ashby and Figma's Greenhouse forms.
- Save-your-answers: no longer needs the panel opened. Answers are held on
  every step ("Next", "Save and continue") and on submit, merged per tab,
  and offered once the page confirms (new confirmation text, or the form
  gone) or on the next page. Nothing is held unless the extension is
  connected. `test/extension-autofill-live.cjs` has a two-step fixture for
  it (and no longer clicks the popup's removed portal "Save" button).
- `GET /api/autofill/form-schema?url=` (`crates/api/src/form_schema.rs`):
  Greenhouse board API + Ashby `ApiJobPosting` -> `{fields:[{name,label,
  required}]}`, cached an hour per instance. The extension passes it to the
  adapter when the panel opens.
- `web/dist` is no longer tracked; merged worktrees removed.

**Done 2026-11-24 (third session; plan in the session's plan file):**
- **Resume preview** (`web/src/components/PdfViewer.jsx`, `DocxViewer.jsx`):
  Preview beside Download. pdf.js 4.10 on canvases (same-origin worker, no
  eval; cMaps/standard fonts copied to `/pdfjs/` by a Vite plugin), Word via
  docx-preview in a shadow root. Both lazy-loaded. `vite preview` now sends
  `vercel.json`'s headers (plugin `vercelHeaders`) and proxies `/api`.
- **LaTeX editor** `/resumes/latex[?id=]` (`web/src/pages/LatexEditor.jsx`,
  `web/src/latex/`): CodeMirror + Siglum (`@siglum/engine` 0.2.2, TeX Live
  2026, pdfLaTeX) in the browser. Engine code (busytex.js/.wasm, xzwasm.js)
  is pinned to release `tl2026-0cc2592f50103429` and SHA-256-checked before
  it runs (`engine.js`; to upgrade, change RELEASE + hashes from that
  release's runtime.json and ENGINE_VERSION). Only `/resumes/latex` and
  `/siglum/*` get the relaxed CSP (`vercel.json`); the editor is reached by
  full page loads. SwiftLaTeX was rejected (server dead, TL2020).
  Template uses lmodern (T1 without cm-super).
- **LaTeX API** (`migrations/005_resume_sources.sql`, `crates/api/src/resumes.rs`):
  `PUT /api/me/resumes/{id}/latex` (multipart PDF + source, If-Match = file
  sha, own quota `REPLACES_PER_DAY`=50, new key reserved in
  `object_deletions`, old object queued by trigger), `GET/PUT …/source`,
  optional `source` part on upload; resumes carry `fileSha256`, `hasSource`,
  `sourceStale`. **005 must be applied to Neon before this code deploys**
  (every resume query reads `resume_sources`).
- **Extension 1.12–1.14:**
  - Education/experience from the profile (`autofill-fields.js` education
    block: standalone questions, degree levels with tiered option matching,
    school/major exact-name match, per-control date formats; profile dates may
    carry a day). Workday section ids fixed. Honeypot fields never filled.
    Verified live on Discord's Greenhouse form (school typed search, M.S. →
    Master's Degree, discipline).
  - **Manifest `key`: stable extension ID `deleknoaeibijjmfngfobapnpbekhcel`.**
    Updating from ≤1.11 = remove + reload + reconnect once (the Autofill page
    says so). Private key at `C:\Users\aryan\job-board-extension-key.pem`
    (outside the repo; only needed to pack a .crx).
  - Workday sign-in (`autofill-login.js`, own manifest entry, top frame):
    one job site password set in the popup, kept only in the worker's
    IndexedDB; ledger in `chrome.storage.session` (≤3 fills/company/10 min, no
    auto attempt after a failure until the password changes).
  - Gmail (`gmail.js`, `autofill-codes.js`): codes and Workday verify links,
    asked from the portal's Gmail connector (Alerts & Connectors tab); **off
    until `GMAIL_CLIENT_ID`/`GMAIL_CLIENT_SECRET` are set on Vercel**.

**Done 2026-11-24 (fourth session):**
- The 403s were Vercel's automatic DDoS mitigation challenging the owner's
  own IP (Firewall -> Persistent Actions); it expired on its own. IP bypass
  rules need Pro. Bursts of requests from one IP (test runs) can retrigger it.
- Extension 1.17.0: Ashby radio groups (`fieldset.ashby-application-form-input-radio-group`)
  are question boxes, and their option text comes from sibling `label[for]`,
  so Veteran/Gender/Race radios fill (checked live on OpenAI's form). Wider
  wordings for gender, race, Hispanic/Latino, disability, veteran, visa,
  work authorization and "how/where did you hear about ___". The panel no
  longer has "Save my response" checkboxes: new answers are offered only by
  the after-submit card (`offerHeld`).
- Per-resume history: `PUT /api/me/resumes/{id}/history` stores a resume's
  own education/experience in its parsed blob (a reparse replaces it);
  `/api/autofill/profile` returns `history[resumeId]`, and the extension
  fills with the attached resume's history (profile lists as fallback).
- Profile page: card sections, Yes/No buttons, on-site as a Yes/No over
  `workMode` (No = remote), address search via Photon (photon.komoot.io,
  allowed in the main CSP's connect-src; Google Places needs billing), and
  an "Education & experience" card with a tab per resume.
- Not shipped: `web/public/update-extension.ps1` browser-restart change
  (restarts the browser for copies < 1.16); written, never tested end to end.

**Not verified / open:**
1. Production smoke tests still not run (they need the owner signed in in
   the in-app browser; Google's popup only opens from the owner's own click):
   resume upload/download/delete on Backblaze, the cleanup cron (run it once
   from Vercel -> Settings -> Cron Jobs), and listing sharing end to end.
2. Gmail setup (owner) — the connector is built (Alerts & Connectors tab, see
   "Done 2026-11-24 (Gmail connector)"); it stays off until:
   a. A **separate** Google Cloud project (so the sign-in consent screen can
      still be published without restricted-scope review): enable the Gmail
      API; consent screen in **Testing** with scopes `openid`, `email`,
      `gmail.readonly` and the owner as test user; OAuth client type **Web
      application** with redirect URIs
      `https://job-two-xi.vercel.app/api/connectors/gmail/callback` and
      `http://localhost:5173/api/connectors/gmail/callback`.
   b. Vercel env (Sensitive): `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`
      (optional `GMAIL_REDIRECT_URI`; default `$SITE_URL/api/connectors/gmail/callback`).
   c. Apply `migrations/009_gmail_connections.sql` (migrate.yml), deploy, and
      reload the extension (1.20.0).
   Then confirm live: the real From addresses (Workday
   `<tenant>@myworkday.com`, Greenhouse `*@*greenhouse*.io`) and Workday's
   verify-link path (`/verif|activat|confirm/`). Before letting anyone but
   test users connect, Google requires restricted-scope verification **and a
   CASA security assessment** for `gmail.readonly` held server-side; until
   then the consent screen stays in Testing (100 test users max).
3. Workday sign-in on a real tenant is only fixture-tested: whether Workday
   accepts the scripted press on `click_filter`, and its failure/verify
   messages, need the owner's own account. If scripted presses are ignored,
   the panel already falls back to "Click Sign In".
4. Workday My Experience (school prompt, month/year boxes) is fixture-tested
   only (needs a signed-in account to reach).
3. Owner to do: publish the Google consent screen when opening sign-ups;
   move `C:\Users\aryan\job-board-secrets-BACKUP.txt` into a password
   manager; enable Vercel 2FA; decide on server-side gating of `/jobs` and on
   `SHARING_OPEN` / `OWNER_SUBS` / `MAX_USERS` (see doubts below).
4. Plan Part C (port the Node backend and collectors to Rust) is dropped
   (owner's call, 2026-11-24): Node keeps the job API and the collectors.
   Don't propose it again.
5. `.claude/worktrees/priceless-leakey-117b83` still holds an uncommitted,
   abandoned `extension-autofill/` draft; delete it once the owner agrees.

**How to test locally (Windows, no MSVC):** `docker compose run --rm cargo
test --workspace` (Rust + Postgres); `docker compose up -d api` (dev API on
:4100, email-only dev sign-in, `.env` holds the Google client id); `cd web &&
BOARD_API=https://job-two-xi.vercel.app npx vite` (board data from the live
site). Node tests on Node 26 need the node:sqlite shim
(`NODE_OPTIONS=--require <shim>`; better-sqlite3 has no Node 26 build);
`npm ci --ignore-scripts` if better-sqlite3 fails to compile. Live extension
checks: load `extension/` into Playwright Chromium from
`scraper/node_modules/playwright` with `--load-extension`, connect with a
token from the local API, fill real public forms with all network aborted
after load and submits blocked. Never submit a real application.

**Owner preferences:** never auto-submit applications or guess
sponsorship/qualification answers; no credit cards on any service; prefers
the agent to drive the browser for setup; communicates in English/Hinglish.

### Doubts, risks and known gaps (honest list, most important first)

**Not verified live**
- Listing sharing end to end in production (extension → Rust
  `/api/capture/jobs` → Node `/admin/ingest` over the public URL with
  `COLLECT_TOKEN`): only tested locally with a fake ingest server.
- Resume upload to Backblaze from production: health says `storage: s3`,
  but no real upload/download/delete was done on prod. Do one, and check
  the file disappears from the bucket after deleting it.
- Daily cleanup cron (`/api/cron/cleanup`) has never run on Vercel.
- Google sign-in works for the owner (confirmed by them); nobody else can
  until the consent screen is published.

**Autofill doubts**
- Save-after-submit detection is a heuristic (`onSubmitLike` in
  `extension/autofill.js`): a `submit` event, or a click on a button whose
  text starts with submit/send/apply/finish/complete. A final button with
  other wording ("Next" on the last step) is only held, and offered on the
  next page load. A failed submit followed by leaving for another job in the
  same tab can offer that unsubmitted form's answers.
- Held answers are keyed by tab id; a confirmation page in a new tab, or
  after 30 min, loses them.
- "This country" / "the country where the job is located" is read as the
  US because the board is US-only. On non-US jobs (via "Autofill this page"
  on other sites) that would be wrong. It is marked "check it" in the panel.
- `guardedClick` blocks form submission while clicking Ashby Yes/No. It
  worked on OpenAI's live form; if Ashby changes markup it may need updating.
- Saved answers match only on the normalized exact question wording
  (`savedAnswer` in `autofill-fields.js`); reworded questions won't match.
- Company scope uses a URL slug (Ashby/Lever path, Greenhouse `for=`, the
  Workday subdomain), so the same company on two ATSs gets two names.
- Still left for the user: Greenhouse phone (the form doesn't keep the
  value), school/degree dropdowns, EEO unless set.
- Generic (company-built) forms are only tested on a fixture page; Tesla
  blocks headless browsers and Amazon needs a login, so both are untested.

**Product / security doubts**
- The sign-in wall is front-end only. The Node API (`/jobs`, `/companies`)
  is still public, so anyone can fetch job data directly, and search engines
  now see only the landing page. Gate on the server if that matters.
- Every signed-in board visit now calls `/api/auth/me` and
  `/api/me/profile`, which wakes Neon. Watch Neon Free's 100 compute-hours
  a month (shared with the collector).
- Backblaze B2 free tier: 10 GB, plus daily free caps on API calls.
  Without a card, going over blocks requests instead of billing. Each
  autofill downloads the resume (one download call). Fine for a few users;
  check B2 "Caps & Alerts" before opening sign-ups.
- Listing sharing is open to every signed-in user (`SHARING_OPEN` default
  true, 3000 listings/user/day). Links must be on the page's own site or a
  known ATS, but a user could still push junk listings from their own
  site. Consider turning it off, or allowlisting sharers.
- `SIGNUP_ALLOWLIST`, `OWNER_SUBS` and `MAX_USERS` are not set (MAX_USERS
  defaults to 500). The owner usage panel needs `OWNER_SUBS`.
- Secrets exposure: `DATA_KEYS` and the B2 application key each appeared
  once on screen during setup; those screenshots are in the setup chat's
  history on the owner's PC. Low risk, but you can rotate:
  `DATA_KEYS=1:<old>,2:<new>` (old values re-encrypt on next write), and
  make a new B2 key and delete the old one.
- The Vercel Rust runtime is in beta; cold-start time and binary size were
  never measured.
- The resume parser is rule-based (`crates/accounts/src/parser/`):
  two-column PDFs and unusual layouts parse poorly; scanned PDFs give
  "no text".
- Extension distribution is load-unpacked (developer mode warning, manual
  updates). The Chrome Web Store ($5 once) would fix both.

**Code / repo hygiene**
- Profile page: for an account saved before the `board` field existed, the
  Save button can show as enabled before any edit (the draft adds empty
  board defaults). Harmless; clears after one save.
- The Welcome step 1 embeds the full Resumes page, so its heading repeats.
- The level rework (`6e70b61`: seniority read from posting text, 12 boards
  moved to cloud collectors) is now live on `main`; watch the next collect
  runs for count changes.
- The live extension test scripts used during setup weren't saved in the
  repo (only `test/extension-autofill-live.cjs`, which uses a stub API).
  Recreate them from the "How to test locally" notes above.

---

## What this is

Personal job aggregator for **Somya** (the owner). Pulls US-based,
entry-level and 1-2 YOE mid-level software/ML/AI/DS/DevOps roles from
~12 free public sources + an opt-in Playwright scraper. Surfaces them in a
lightweight web UI with role / level / sponsorship / search filters.

Last verified live state (2026-04-24, post-retention + enterprise-pass):
**~2,900 jobs across 16 sources** (700 companies OK, 0 failures, runId 30).
Count is lower than the pre-retention 5,505 snapshot because the DB now
only holds rows posted (or last-seen) within the retention window — see
"Retention" below.

`COMPANIES` in `src/config.js` now holds **682 entries** after the YC ATS +
topstartups.io merges (up from ~47). Re-run `npm run collect` to pick up
the new coverage — the stats above were captured before the merge. First
collect after the merge also triggers a one-shot dedupe migration that
removes existing `apply_url` duplicates (kept oldest row, ran cleanly on
2026-04-24 removing 25 dupes).

**Current state (2026-11-23):** `COMPANIES` holds **1,183 boards**: 1,057
after merging the two branches below, 7 security boards, 96 employers mined
from the new-grad lists, speedyapply's AI list, 9 Jibe career sites, one
Pinpoint board (Confluence Technologies) and 12 boards moved off the browser
extension. The live board showed 904 visible rows with
every filter off (783 in the default view), from 16,480 stored.

**Changed 2026-11-23 (branch `fix/panw-staff-and-edge-cases`):**
- Merged `feat/expand-ats-coverage` (179 more boards, including Cisco on Workday, Okta, Zscaler, SentinelOne, Tenable, Wiz, Snyk, Tanium and 1Password; 5 repointed and 22 dead ones dropped) and `claude/dreamy-leakey-8f1afb` (USCIS sponsor data refreshed to FY2025–26). Both were finished on 2026-11-02 but never merged into `main`. `fix/ci-and-strict-yoe` is an older branch that `main` superseded (d720b24 ported what it kept), so it was not merged.
- **Level comes from what the posting says, not the title alone** (owner's call; replaced a first, Palo-Alto-only exception the same day). Titles mean different things at different employers: Palo Alto Networks hires new grads as "Staff Software Engineer", Walmart's "Software Engineer III" asks for 2 years, and startups call a 2-year role "Senior". The generic `staff` rule had dropped every such posting before its description was read; the board held 0 Palo Alto Networks rows that day. (The rest of that gap was the date and dedupe issues below: its 20 plain "Software Engineer" postings had collapsed into one undated row that cycled in and out of the 7-day window.) Now, in `normalize.js`:
  - `MANAGEMENT_REJECT` (manager, director, head of, VP, chief, supervisor, distinguished) and internships are rejected whatever the posting says.
  - `SENIORITY_WORDS` (senior, sr, staff, principal, lead, architect, III+) are kept only if `levelVerdict` finds the posting puts the role in range: a new-grad track in the title (`NEW_GRAD_TRACK`) or text (`NEW_GRAD_TEXT`: "new grad", "recent graduates", "graduating in 2027", "class of 2027"…, not boilerplate like "early career programs"), or a main requirement of at most 2 years with nothing of 5+ years anywhere. The main requirement is the one tied to a bachelor's or master's degree when given, else the highest stated: Palantir's "3+ years of professional development; 1+ years of networking" is 3, not 1.
  - Plain titles keep the lowest stated minimum, as before.
  - `passesLevel(title, mode)` is the title-only gate collectors use before per-job description requests. It now passes seniority words so their descriptions get read, and `levelRank` puts them last in each collector's capped detail budget. `prune-rejected.js` judges stored rows with the same verdict against their stored description.
  - Replayed on 13,083 live postings from 39 boards (retention off): 443 kept before, 447 after. Added: Pinterest "Sr. MLE", Rivian "Sr. Power Electronics" and Cloudflare "Senior SWE", whose postings ask for 2+ years; Databricks "Staff MLE", whose posting says "2-8 years"; Linear "Product Engineer", a plain title the old reader misread. Dropped: Perplexity's "Member of Technical Staff", which asks for 3+ years.
- **The years reader** (`experience.js`) had three bugs, which hit plain titles too. "What we're looking for: 8+ years of … experience" and "more than 5 years of experience" were read as company history ("for 8 years, Scale has been…"), so the requirement was dropped. A lead-in followed by experience now counts (`EXPERIENCE_AFTER`). A range's upper end was also counted as a second minimum ("2-4 years" read 2 and 4); it now asks for 2. `experienceProfile` returns `{ min, max, top, degree }`, and `extractExperience` still returns `{ min, max }`.
- **Escaped HTML.** Greenhouse's `content=true` sends the markup escaped (`&lt;p&gt;8+&amp;nbsp;years`), and `stripHtml` stripped tags before unescaping. Stored Greenhouse descriptions kept literal `<p>` tags, and "8+&nbsp;years" never read as a number. Escaped markup is now unescaped first, and numeric entities are decoded.
- **Boards moved off the browser extension**, so they run in GitHub Actions with the computer off. The Phenom career sites are front ends over Workday: their public `/widgets` search names each job's Workday apply link. That moved Fiserv, Truist, Southwest, Asurion (2 sites), Blue Yonder, Warner Bros. Discovery, Blizzard and Bose to Workday boards. AmEx (5 kept rows, all sponsorship YES, 1,321 approvals), Nokia and Navy Federal moved to `oracle_hcm`, whose API sits on an oraclecloud.com host behind the vanity domain. Aliases `fiserv`, `bose` and `warner-bros-discovery` were added to `EMPLOYER_ALIASES` so those boards resolve under their brand names. On 2026-12-04 Wayfair, Yelp and Corning moved to `jsonld` (sitemap + the job pages' JSON-LD; `jsonld.js` now follows a sitemap index, which Corning uses) and AutoZone to `oracle_hcm` with a new per-board `keywords` option (one search per word, merged by requisition id), since its tech roles sit past the 500 newest postings. The extension's `STARTER_BOARDS` is now only Tesla, which refuses automated clients; 1.23.1 drops the moved boards from existing installs (`RETIRED_BOARDS` in `background.js`).
- **Workday dates.** `parsePostedOn` read only "Posted N Days Ago", so "Posted Today", "Posted Yesterday" and "Posted 30+ Days Ago" arrived undated and were dated by the first run that saw them. A posting open for months showed as new, was deleted when that date left the 14-day window, then showed as new again on the next run. "30+" is now dated 30 days back, so retention drops it. On 2026-11-23, 48 of the 139 visible Workday rows were undated.
- **Separate openings get separate rows** (owner's call). The company|title|location key also merged *different* openings that share a title and location, so Palo Alto Networks' 20 headquarters "Software Engineer" reqs showed as one. When one direct source lists several openings under a key, `dedupeBatch` (`src/services/dedupe.js`) now keeps each, keyed `<key>#<opening>`. Two rows are one opening if they share the source's posting id or the link, so a req posted on two of an employer's Workday sites stays one row. Aggregators (`AGGREGATORS`) keep collapsing, because Getro tags one job with a different id in each VC network. An aggregator's copy joins the opening it links to, and an unmatched copy is dropped. `upsertJob` (both backends) now matches `apply_url` before `dedupe_key`. Matching the key first let an opening whose group had shrunk back to the plain key overwrite another opening's row. `/admin/ingest` now runs `dedupeBatch` too.
- 7 security / networking boards found by `probe-boards.js names`: Gen Digital, Extreme Networks, Cribl, Coalition, Ping Identity, KnowBe4 and BeyondTrust (end of `COMPANIES`). Probed and not added: Teleport, Keeper Security, Dragos and Cato Networks (0-1 H-1B approvals). Workday tenants weren't probed because Workday was rate-limiting the machine (HTTP 429). F5, Fortinet and Akamai came in with the coverage audit below. Dell, HPE, Proofpoint, Synopsys, DocuSign, Seagate, CyberArk, Rapid7, Trellix, Nutanix and American Express (Oracle HCM) are still to check. AMD posts on a Jibe site no collector reads.
- **Coverage audit** (owner's ask: don't miss employers with jobs). Against the FY2025–26 USCIS data, 341 of the 449 sponsors with 200+ approvals had no board. That count is inflated by scraper-covered employers (Google, Meta), name mismatches (JPMorgan, USAA), universities, hospitals and staffing firms. The new-grad lists are the better yardstick. `scripts/mine-lists.js` reads SimplifyJobs, vanshb03, speedyapply SWE + AI, three Zapply 2027 lists and jobright-ai's SWE list: 3,285 US software postings from 1,014 employers, 802 with no board. Of the 197 with 3+ H-1B approvals, it built boards from their apply links and verified each non-Workday one through its collector. It added 96, at the end of `COMPANIES`: Walmart, Bank of America, Snap, Chewy, Fidelity, F5, Thermo Fisher and LexisNexis Risk on Workday (38 boards, taken from live posting links and unprobed); Texas Instruments, Fortinet, Akamai, Emerson and Honeywell Aerospace on Oracle HCM; Twitch, Veeva, Brillio, Lila Sciences, Addepar and others on Greenhouse / Ashby / Lever / SmartRecruiters / Workable. speedyapply's AI list is now an `mdtable` source too (69 kept rows from 48 employers). Afterwards the uncovered 100+ approval sponsors on the lists dropped from 56 to 37. Still open:
  - **TikTok and ByteDance**: 508 US software postings on the lists and 0 rows on the board. The list copies are too old by the time they're collected, and their career sites (lifeattiktok.com, jobs.bytedance.com) have no collector. Biggest single gap. A separate session is building collectors for both on its own branch (cut from `main`).
  - **Workday tenants known only by name** (site unknown): Caterpillar (`cat`), Verizon (`verizon`), TD Bank (`td`), Wex (`wexinc`). Run `probe-boards.js names` once Workday isn't rate-limiting.
  - **No server-side collector**: Atlassian and Bank OZK (iCIMS); Two Sigma (Avature); Citadel, Citadel Securities, D. E. Shaw, Balyasny, C3 AI, Otter.ai, Carvana, Synopsys and Indeed (own sites); StubHub (EU Greenhouse). Candidates for the browser extension's "My boards". AMD, ICE, Rivian, DocuSign, First Citizens, Susquehanna, Viasat, Medpace and Keysight now come through the Jibe collector (next bullet). Costco is on Jibe too but lists no US software roles.
  - Not added on purpose: universities and hospitals, government, law firms, clearance-bound contractors (Leidos, Booz Allen, GDIT), xAI (excluded), PNC (refuses sponsorship). Dead on the day: `ashby:whatnot` (404), Boston Scientific's Eightfold (403).
  - briansjobsearch.com ("Brian's list") was rechecked. It is a `site:` search builder, not a list of employers, and its platform list already gave us the Workable / Recruitee / Pinpoint / Gem / BambooHR collectors (2026-10-31). Its remaining platforms (UKG / UltiPro, Paycom, ADP, Personio, Comeet, Freshteam, SuccessFactors, Taleo…) host only small sponsors in the new-grad lists, apart from SuccessFactors and Taleo. Those two serve large employers (SAP and others) as plain HTML and would need a scraping collector.
- **Jibe collector** (`src/collectors/jibe.js`). iCIMS Jibe career sites serve a public JSON search at `{baseUrl}/api/jobs`, with the full description in the list, so one collector reads them all with no per-job requests. Catalogues over 1,500 postings are searched by keyword. 9 employers are wired at the end of `COMPANIES`: AMD, Rivian, DocuSign, First Citizens, ICE, Keysight, Susquehanna, Viasat and Medpace. Dry run on the day: 26 kept rows, 14 of them sponsorship YES (Medpace 9). AMD's postings say "This role is not eligible for visa sponsorship", so its 11 rows read NO, which is correct.
- Gigs moved from Greenhouse to Ashby (`ashby:gigs`). Still failing every run: `ashby:fleetline` and `ashby:cedar` (404 on all three startup ATSes) and `workday:nxp-careers` (HTTP 422). All workflows run Node 22, matching `engines` and Vercel; they were on Node 20, which reached end-of-life in April 2026.

**Recently added (2026-04-24):**
- Source `hn_hiring` — HN "Who is hiring?" threads filtered by a maintained YC US-hiring allowlist. Only source with clean per-comment `date_posted`.
- Source `oracle_hcm` — generic Oracle Recruiting Cloud / Candidate Experience collector. Verified live against Oracle (`careers.oracle.com`) and JPMorgan Chase (`jpmc.fa.oraclecloud.com`) on 2026-04-24.
- Enterprise-coverage pass (2026-04-24): added verified entries for DoorDash + HubSpot (Greenhouse), Cohere + Snowflake (Ashby), Accenture + Boeing + Capital One + Mastercard + Red Hat + Samsung + Morgan Stanley + GE HealthCare (Workday), Oracle + JPMorgan Chase (Oracle HCM), Qualcomm (PCSX), Capgemini (standalone). HubSpot is wired but currently normalizes to 0 rows — only `Principal Software Engineer` postings are open, rejected by the senior filter. All others yield 100–1,284 raw rows per run.
- Source `pcsx` — generic Phenom Cloud "PCSX" collector (`src/collectors/pcsx.js`). Same API shape as Microsoft's `/api/pcsx/search` but configurable via `{ apiBase, domain, applyUrlBase }` so the collector is reusable. Currently wired to Qualcomm (884 raw rows). Microsoft remains on its dedicated collector for legacy URL conventions.
- Source `capgemini` — standalone Azure-hosted API at `cg-jobstream-api.azurewebsites.net/api/job-search`. Paginates to Capgemini's full 6.5k-row global catalog; filter-to-`country_code === 'en-us'` pre-slice keeps ingestion to ~500 US rows. Note: Capgemini uses locale codes in `country_code`, **not** ISO 3166 — don't "fix" the `en-us` literal.
- Source `wipro` — Wipro's SAP-SuccessFactors-backed in-house API at `careers.wipro.com/services/recruiting/v1/jobs` (POST). Uses `location: "United States"` request param to narrow the 11k global catalog to ~663 US rows.
- Source `goldman_sachs` — Goldman Sachs's `api-higher.gs.com/gateway/api/v1/graphql` endpoint. Anonymous GraphQL; pulls all ~1.4k global roles and filters to US client-side (no reliable server-side location filter schema).
- Scraper target `deloitte` (`scraper/src/targets/deloitte.js`) — SSR DOM scrape of `apply.deloitte.com/en_US/careers/SearchJobs/?locationTextInput=United+States`. Paginates `?jobOffset=N` in 10-row steps, capped at 30 pages (~300 rows/run). No JSON API exists for Deloitte, so this is the only option. Lives in the scraper microservice because DOM selectors break on layout change — keeping it out of the main collector process insulates the rest.
- Scraper target `phenom` (`scraper/src/targets/phenom.js`) — generic Phenom People DOM scraper, shared across Cisco + Cognizant. Uses anchor-pattern selectors (`/global/en/job/{id}` for Cisco, `/global-en/jobs/{id}` for Cognizant) and falls back on visible DOM location text. Coverage is bounded: Phenom's infinite-scroll usually stalls around 10 visible results unless we click a specific "Show more" button that each tenant styles differently. Ships with the accepted limit; revisit if first-page coverage is insufficient.
- Retention (updated 2026-10-31): the board **shows** jobs posted or first seen within `CONFIG.visibleDays` (default 7, `VISIBLE_DAYS`) and **deletes** them after `CONFIG.retentionDays` (default 14, `RETENTION_DAYS`) — owner's call. The gap stops a still-open undated posting being deleted and re-inserted as "new" every week. Duplicate links are collapsed at collect time (`canonicalUrl` + `dedupeBatch`) and cleaned from the DB by `src/scripts/dedupe-urls.js` (run in the backfill-derived workflow). Was: the DB only holds jobs whose `date_posted` (or, if null, `last_seen_at`) is within `CONFIG.retentionDays` (default 30). Enforced at normalize time (old dated rows rejected) and again at the end of each collect run via `pruneStaleJobs()` in [src/db/index.js](src/db/index.js). Tunable via the `RETENTION_DAYS` env var.
- First-seen date stamp: when a row arrives without a `date_posted` (Microsoft PCSX, Goldman GraphQL, Wipro, most Workday tenants, …), `upsertJob` stamps the current timestamp on first insert. Subsequent refetches hit the UPDATE branch where `date_posted = COALESCE(@date_posted, date_posted)` — so the stamped date is never overwritten. Combined with the retention sweep, this gives every row a meaningful "age" and null-dated retention fallback becomes a safety net rather than the common path. A one-shot backfill in `migrate()` copies `first_seen_at` into `date_posted` for any pre-existing null rows on next boot.
- `scripts/probe-yc-ats.js` — discovers YC companies that publish on Greenhouse/Lever/Ashby. Writes config-ready blocks to stdout; redirect into a file for the verifier.
- `scripts/verify-yc-ats.js` — verifies probe output before merge (Greenhouse exact-name match via `/boards/{slug}` metadata; Lever/Ashby via slug-variant provenance). 12 collisions caught on the first run (e.g. `greenhouse:beam` → "Bridge to Enter Advanced Mathematics" nonprofit, not YC Beam). 357 entries verified and merged into `src/config.js` on 2026-04-24.
- `scripts/probe-topstartups.js` — discovers non-YC curated startups (Anduril, ClickHouse, Chainguard, Harvey, Abridge, Semgrep, …) from topstartups.io. Scrapes the infinite-scroll page, filters US-HQ, reuses the same ATS probe + name-match verification as the YC flow. 277 entries merged.

**Investigated and rejected (2026-04-24):**
- `startup.jobs` — Cloudflare 403 challenge on every endpoint (including RSS). Same bucket as LinkedIn/Indeed/Glassdoor.
- `thehub.io` — Nordic/Danish focus; near-zero US yield after `FILTER_US=true`.
- `theantijobboard.com` — not a listings site, landing page for a newsletter. No scrapeable jobs.
- `wellfound.com` — robots.txt explicitly disallows `/_jobs/`, `*?jobId=*`, `*?jobSlug=*`, `/job_listings/*`. ToS/legal red line; same bucket as LinkedIn.
- `builtin.com` — robots permissive but content Cloudflare-gated and US-tech startup coverage heavily overlaps with what we already get from Greenhouse/Lever/Ashby via the YC + topstartups probes. Not worth the effort given the duplicate-yield.

---

## How to run everything

```bash
cd /Users/somya/Desktop/Job
./run-all.sh
```

That one command:
1. Picks a free port starting at 4000
2. Installs main + scraper deps if first run (Chromium is ~250 MB)
3. Starts the main API + scheduler (every 2 h collect)
4. Starts the Playwright scraper microservice (every 6 h)
5. Opens the browser to `http://localhost:<port>`
6. Streams interleaved logs with `[main]` and `[scr ]` prefixes
7. **Ctrl+C** stops both cleanly (verified)

Env overrides: `PORT`, `RUN_SCRAPER=false` (main only), `COLLECT_CRON`,
`SCRAPER_CRON`, `ENTRY_LEVEL_MODE`, `FILTER_US`, `FILTER_SOFTWARE`,
`COLLECT_TOKEN`.

Other ways to run individual pieces:
- `RUN_SCRAPER=false ./run-all.sh` — main service only (no Playwright)
- `npm run collect` — one-shot collect and exit (no API, no scheduler)
- `cd scraper && npm run scrape` — one-shot scrape and exit
- `cd scraper && npm run scrape:one -- meta` — scrape a single target (debug)

---

## User's priorities (ranked; don't re-litigate)

1. **US-based, full-time** (interns and co-ops are rejected globally in `normalize.js`; don't suggest re-enabling them)
2. **Entry-level OR mid-level (0-2 YOE), judged from the posting itself** (owner's call, 2026-11-23). Manager / director / VP / chief titles and internships are rejected outright. Senior / staff / lead / principal / architect / III+ titles stay only when the posting puts the role in range (a stated main requirement of at most 2 years, or a new-grad track). Everything else stays unless the posting asks for more than 2 years. `II` is mid-level. See `levelVerdict` in `normalize.js`.
3. **Role types:** SWE/SDE, MLE, AI/Research, Data Scientist, Data Engineer, DevOps/SRE/Platform, Security, Mobile
4. **Visa sponsorship tracking.** Classifier is rule-based (`src/services/classifier.js`). **With `AI_TAGGING=true`, `ai-tag.yml` has Gemini Flash-Lite read each new or changed JD after the collect (through the site's `POST /admin/ai-tag`) and overwrite role and sponsorship (same columns; kept while the text is unchanged; rule tags are the fallback). See `AI_TAGGING.md`.** Some sources pre-label sponsorship — their labels win over the classifier via `sponsorship_override`. **Roles a visa holder can't take are hidden by default** (owner's call, 2026-10-31): `deriveRestriction()` in `src/services/clearance.js` adds title rules (Cleared / TS/SCI / Federal / US Government…), explicit no-sponsorship (`NO_SPONSORSHIP`), and a defense/ITAR employer list applied only when a row has no description (`DEFENSE_EMPLOYER`). All stay in the DB; `?restriction=all` shows them. After changing these rules, run the `backfill-derived` workflow so existing Neon rows are reclassified.
5. **Newest first.** Date sort with ISO normalization (`normalize.js::parseDateToIso`).
6. **Cadence:** main every 2 h, scraper every 6 h.

---

## Architecture

Two processes, isolated:

```
┌───────────────────────┐                    ┌───────────────────────┐
│  main service (Node)  │                    │  scraper/  (Node)     │
│  SQLite, Express, UI  │ ◀──── HTTP ──────  │  Playwright + cron    │
│  Always on            │  POST /admin/ingest│  Opt-in, fragile      │
└───────────────────────┘                    └───────────────────────┘
       ▲
       │ reads
       │
  data/jobs.db
```

If the scraper crashes, the main service doesn't notice. `run-all.sh` ties
them together at the process level only.

---

## File map (only the load-bearing ones)

### Main service (`/`)

| File | What it does |
|---|---|
| `src/index.js` | Entry: starts API + cron scheduler |
| `src/config.js` | Runtime config + the master list of companies |
| `src/db/index.js` | SQLite init, schema, migrations, queries |
| `src/api/server.js` | Express routes: `/jobs`, `/stats`, `/jobs/:id`, `/admin/collect`, `/admin/ingest`, static UI |
| `src/scheduler.js` | node-cron wrapper (single-flight guard) |
| `src/services/collect.js` | Orchestrator: fan out to collectors, normalize, upsert transactionally |
| `src/services/normalize.js` | Date parsing, US-location filter, role classifier, level filter, sponsorship override |
| `src/services/classifier.js` | Sponsorship rule classifier (NO precedence beats YES) |
| `src/services/dedupe.js` | In-batch dedupe helper (merges copies of one job; keeps separate openings apart) |
| `src/collectors/http.js` | Shared fetch wrapper with timeout, retries, hostname-scoped TLS bypass, `runWithConcurrency` helper |
| `src/collectors/*.js` | One file per source (see next section) |
| `src/collectors/yc_companies.js` | **Shared utility** (not a collector). Fetches `akshaybhalotia/yc_company_scraper` feed, filters to `regions` contains "United States of America" + `isHiring: true`, exposes `loadUsHiringCompanies()` and `slugName()`. In-process cache — fetched once per `collectAll()` run. Used by `hn_hiring` and `scripts/probe-yc-ats.js`. |
| `web/src/*` | **React UI (Vite + TanStack Query).** Single-page SPA built to `web/dist/` which Express serves statically. See §UI notes. |
| `web/dist/` | Built output — ~190 KB JS + 7 KB CSS, gzipped ~60 KB + 2 KB. Regenerated on demand by `run-all.sh` when `web/src/` is newer. |

### Scraper service (`/scraper/`)

| File | What it does |
|---|---|
| `src/index.js` | Entry: starts scraper cron |
| `src/config.js` | INGEST_URL, cron, target list, Playwright knobs |
| `src/browser.js` | Shared Chromium launch/context |
| `src/ingest.js` | HTTP POST client → main `/admin/ingest` |
| `src/targets/_base.js` | Generic "navigate + intercept + extract" loop |
| `src/targets/{microsoft,apple,meta,google}.js` | Per-site target (responseMatcher + extract) |
| `src/debug-urls.js` | Diagnostic: lists every XHR URL seen during a page load, marks job-shaped JSON responses with `★ JOBS`. **This is how you fix a broken target.** |
| `src/scheduler.js` | node-cron (6 h default) + single-flight |
| `src/run-once.js`, `src/run-one.js` | Manual triggers (`npm run scrape`, `npm run scrape:one`) |

### Top level

| File | What it does |
|---|---|
| `run-all.sh` | **Unified launcher — what the user runs** |
| `README.md` | Project-level documentation (slightly stale re: cadence; defer to HANDOFF.md) |
| `HANDOFF.md` | This file |
| `scripts/probe-yc-ats.js` | One-shot: discovers YC US-hiring companies on Greenhouse/Lever/Ashby and prints copy-paste-ready config entries to stdout. See §Tools & Scripts. |
| `scripts/verify-yc-ats.js` | Verifier: for each entry in a probe-output file, confirms the ATS board belongs to the claimed YC company. Greenhouse: exact-name match on `/boards/{slug}` metadata. Lever/Ashby: provenance (slug must be derivable from YC name or website). Writes `scripts/yc-ats-verified.txt` (config-ready) and `scripts/yc-ats-rejected.txt` (with reason). |
| `scripts/probe-topstartups.js` | topstartups.io-sourced company discovery with built-in verification. Paginates the infinite-scroll homepage, filters US-HQ, probes Greenhouse/Lever/Ashby. Writes `scripts/topstartups-ats-discovered.txt` and `scripts/topstartups-ats-rejected.txt`. |
| `scripts/probe-getro.js` | Resolves VC job-board hostnames → Getro `networkId` (from the board's `__NEXT_DATA__`), then verifies the search API returns US rows before emitting config lines. Takes hostnames as argv, otherwise walks a built-in candidate list. Boards on Consider rather than Getro are skipped automatically (no `__NEXT_DATA__`). |
| `scripts/probe-ats.js` | Same idea as the SmartRecruiters probe, for Workable / Recruitee / Pinpoint / Gem / BambooHR, with the YC US-hiring list added as a second candidate source. `node scripts/probe-ats.js [topN] [platform,...]`. Slug helpers are shared via `scripts/ats-slugs.js`. |
| `scripts/probe-smartrecruiters.js` | Walks `src/data/h1b-sponsors.json` in descending USCIS-approval order and probes slug variants against the SmartRecruiters postings API, keeping only boards with US postings. `node scripts/probe-smartrecruiters.js [topN]` (default 400). Ordering by real approval counts is the point — it surfaces employers that both sponsor heavily *and* are reachable. Note it stops at the first slug variant that hits, which can be a vestigial board (it found `robertbosch`, 1 posting, before `BoschGroup`, 288) — sanity-check counts before merging. |

---

## Sources — per-source implementation status

All collectors return jobs in this common shape:
```
{ source, external_id, company_name, job_title, location,
  apply_url, description, date_posted, countries?,
  sponsorship_override?, entry_level_override?, mid_level_override? }
```

`countries` is for sources whose API reports each location's country on its
own (PCSX/Microsoft's trailing ISO code, Getro's geocoded `location_details`).
When present, `normalizeJob` keeps the row iff it contains `'US'` and skips the
string heuristic `looksUS()` — which can't tell India's "IN" from Indiana once
locations are joined into one string. Prefer it over adding markers to
`looksUS()` whenever the source has structured location data. `inUS()` in
normalize.js applies the same rule for collectors that gate detail requests.

| Source | Type | Where | How |
|---|---|---|---|
| `greenhouse` | ATS API | `src/collectors/greenhouse.js` | Pull 25 companies from `boards-api.greenhouse.io` |
| `lever` | ATS API | `src/collectors/lever.js` | Pull 2 companies from `api.lever.co` |
| `ashby` | ATS API | `src/collectors/ashby.js` | Pull 8 companies from `api.ashbyhq.com` |
| `workday` | ATS API | `src/collectors/workday.js` | Pull a growing set of tenants (now includes Nvidia, Adobe, PayPal, Salesforce, Intel, Walmart, Accenture, Boeing, Capital One, Mastercard, Red Hat, Samsung). Quirk: `total` only on page 1; we cap at 500/company. Description enrichment via per-job detail call, capped to 80/run. |
| `oracle_hcm` | ATS API | `src/collectors/oracle_hcm.js` | Oracle Recruiting Cloud / Candidate Experience list API (`.../recruitingCEJobRequisitions`). Currently wired to Oracle + JPMorgan Chase. Public job detail URLs are deterministic from `uiBaseUrl + /job/{id}` so no browser needed. To add a new tenant, open the public careers page in DevTools, find the XHR to `{apiHost}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?...siteNumber={siteNumber}...`, then add `{ source: 'oracle_hcm', slug, displayName, apiHost, siteNumber, uiBaseUrl }` to `COMPANIES`. |
| `pcsx` | ATS API | `src/collectors/pcsx.js` | Generic Phenom Cloud PCSX collector — same shape as Microsoft's `/api/pcsx/search` but accepts `{ apiBase, domain, applyUrlBase }` per tenant. Currently wired to Qualcomm. To add a tenant, confirm the host exposes `/api/pcsx/search?domain={domain}&query=&start=0&num=10` (most Phenom-Cloud tenants do) and add `{ source: 'pcsx', slug, displayName, apiBase, domain, applyUrlBase }` to `COMPANIES`. |
| `capgemini` | Single-tenant | `src/collectors/capgemini.js` | Capgemini's in-house Azure-hosted search API. Paginates all 6,550 global rows then filters to `country_code === 'en-us'` client-side (the server's country filter is ignored). |
| `wipro` | Single-tenant | `src/collectors/wipro.js` | SAP SuccessFactors-backed in-house endpoint at `careers.wipro.com/services/recruiting/v1/jobs` (POST). `location: "United States"` param narrows the catalog server-side. |
| `goldman_sachs` | Single-tenant | `src/collectors/goldman_sachs.js` | Anonymous GraphQL at `api-higher.gs.com/gateway/api/v1/graphql`. Pulls all ~1.4k global roles (server-side location filter schema is undocumented) and filters to US client-side via `locations[].country`. |
| *(scraper)* `deloitte` | Playwright | `scraper/src/targets/deloitte.js` | SSR DOM scrape of `apply.deloitte.com/en_US/careers/SearchJobs`. 10 rows/page via `?jobOffset=N`, capped at 30 pages. |
| *(scraper)* `phenom` | Playwright | `scraper/src/targets/phenom.js` | Phenom People sites (Cisco + Cognizant). Loads the search page once, then pages the page's own `/widgets` refineSearch endpoint, US only, 100 at a time (~486 Cisco rows). Cognizant serves a Cloudflare challenge and is reported as a failure. |
| `amazon` | Single-tenant | `src/collectors/amazon.js` | `amazon.jobs/en/search.json`, 9 role queries, deduped by id |
| `uber` | Single-tenant | `src/collectors/uber.js` | Uber's public Oracle HCM job API (site `UberCareers`), US only, descriptions for software titles; apply links go to `jobs.uber.com`. The old `uber.com/api/loadSearchJobsResults` returns 404 since 2026-11. No level field, so level comes from title and description. |
| `microsoft` | Single-tenant | `src/collectors/microsoft.js` | `apply.careers.microsoft.com/api/pcsx/search`. 887 jobs. **Found via scraper's debug-urls.js** — replace endpoint if PCSX disappears |
| `netflix` | Single-tenant (Eightfold) | `src/collectors/netflix.js` | `explore.jobs.netflix.net/api/apply/v2/jobs`. L-level detection: L3=entry, L4=mid, L6+=reject |
| `ghlistings` | Curated GitHub JSON | `src/collectors/ghlistings.js` | Generic — URL per config entry. Currently wired to `vanshb03/New-Grad-2027` + `SimplifyJobs/New-Grad-Positions`. Pre-labeled sponsorship via `SPONSOR_MAP` |
| `hn_hiring` | HN Firebase + YC allowlist | `src/collectors/hn_hiring.js` | Walks last 2 "Who is hiring?" threads via `hacker-news.firebaseio.com`, parses `Company \| Role \| Location \| URL` headers, filters by the YC US-hiring allowlist fetched from `akshaybhalotia/yc_company_scraper` (see `src/collectors/yc_companies.js`). Only source with per-comment `time` → clean `date_posted`. Run `scripts/probe-yc-ats.js` to discover YC companies on Greenhouse/Lever/Ashby. |
| *(scraper)* `meta` | Playwright | `scraper/src/targets/meta.js` | DOM scraper on `metacareers.com/jobsearch` + detail pages under `/profile/job_details/*`. Last validated live run captured **26 raw rows** after query/team fan-out plus description-based seniority pruning. Not full pagination — breadth comes from multiple search views, then detail-page extraction. |
| *(scraper)* `apple` | Playwright | `scraper/src/targets/apple.js` | Matches `jobs.apple.com/api/*`. Currently captures 0 rows — API fires no job-list XHRs during our session (SPA is cookie-gated) |
| *(scraper)* `google` | Playwright | `scraper/src/targets/google.js` | DOM scraper on Google Careers search pages + job detail pages. Last validated live run captured **21 raw rows** after query fan-out, detail extraction, and description-based seniority pruning. No RPC decoding needed anymore. |

| `getro` | VC portfolio boards | `src/collectors/getro.js` | **Reports stale employer names.** Portfolio records keep a startup's pre-acquisition name while the posting has moved to the acquirer's ATS — 46 Adobe roles arrive as "Frame.io", 32 IBM roles as "Instana", 16 Salesforce roles as "Airkit", plus Yammer→Microsoft, OPOWER→Oracle, Tessian→Proofpoint, Neon→Databricks. The USCIS lookup misses every one, so they landed `UNKNOWN` despite employers with thousands of approvals. Fixed by `employerFromApplyUrl()`, which derives a second lookup key from the apply_url host (generic rule, no acquisition map) and passes it as `sponsor_company_fallbacks` — see `classifySponsorship`'s third parameter. `company_name` as displayed is deliberately left alone. Net effect on one run: sponsorship `YES` went from 24% to 40% of rows. |
| `getro` (transport) | — | `src/collectors/getro.js` | `POST api.getro.com/api/v2/collections/{networkId}/search/jobs`, unauthenticated. 16 VC networks configured (~63k US postings). Results are **newest-first by default** (no sort param is honoured) so the collector pages until `created_at` crosses `RETENTION_DAYS` — volume scales with posting rate, not board size. `hitsPerPage` is capped at 20 server-side. Rows carry a direct ATS apply URL, a real posting date, and a `seniority` label. Descriptions come from the board's SSR job page (`__NEXT_DATA__ … currentJob.description`); there is no public per-job API. Run `scripts/probe-getro.js` to resolve a board hostname → `networkId`. |
| `eightfold` | Eightfold AI | `src/collectors/eightfold.js` | Generic multi-tenant implementation of the `/api/apply/v2/jobs` endpoint; `netflix.js` is now a thin wrapper over it that adds Netflix's vanity host and L-level hook. **`num` is hard-capped at 10** — the old Netflix collector requested 100 and stepped `start` by 100, silently skipping 90% of the catalogue (19 rows out of 490 postings). Descriptions require the per-job endpoint. Eightfold **rate-limits by IP across all tenants at once**; keep the tenant list short and the request budget low. |
| `smartrecruiters` | SmartRecruiters | `src/collectors/smartrecruiters.js` | Documented public API, no key: `api.smartrecruiters.com/v1/companies/{slug}/postings`. Richest of the ATS sources — the list response already carries `releasedDate`, a structured location and an `experienceLevel`, so rows are fully classified without a detail fetch (detail is used only for description text). `country=us` filters server-side (Bosch 4,812 → 288); `function=engineering` is accepted but silently ignored. Slugs are case-insensitive but exact, with no search endpoint — use `scripts/probe-smartrecruiters.js`, which walks `src/data/h1b-sponsors.json` in descending USCIS-approval order. |
| `workable` / `recruitee` / `pinpoint` / `gem` / `bamboohr` | Per-company ATS feeds | `src/collectors/{workable,recruitee,pinpoint,gem,bamboohr}.js` | Added 2026-10-31 from briansjobsearch.com's platform list. All unauthenticated, one request per employer except BambooHR (list has no description → title pre-filter, then a capped detail call). Endpoints: `apply.workable.com/api/v1/widget/accounts/{slug}?details=true`, `{slug}.recruitee.com/api/offers/`, `{slug}.pinpointhq.com/postings.json` (no posting date → first-seen stamp), `api.gem.com/job_board/v0/{slug}/job_posts/`, `{slug}.bamboohr.com/careers/list` + `/careers/{id}/detail` (unknown tenant = 302). No company search on any of them — discover with `scripts/probe-ats.js` (H-1B sponsors + YC US-hiring list), and review name collisions before merging. **Dover was checked and skipped:** `app.dover.com/robots.txt` disallows `/api/`, and its job pages are a client-rendered shell over that API (no JSON-LD). |
| `jibe` | iCIMS Jibe career sites | `src/collectors/jibe.js` | Public JSON search on each employer's careers host: `{baseUrl}/api/jobs?page=N&limit=100&sortBy=posted_date&descending=true&internal=false[&keywords=…]`. List rows carry the full description, `country_code`, `posted_date` and `meta_data.canonical_url` (the public job page), so there are no per-job requests. Catalogues over 1,500 postings are searched by keyword (Costco lists ~19k, nearly all retail). Many iCIMS employers sit behind a Jibe front end: to check a careers host, request `/api/jobs?page=1&limit=1`. Added 2026-11-23. |

### Sources that are *intentionally* not implemented

| Company | Why not |
|---|---|
| LinkedIn | Paid API + ToS-gray. Won't ship. |
| Indeed | Cloudflare challenge on every request; actively litigates scrapers (Indeed v. Jobs with Us, 2021). Won't ship. |
| Glassdoor | Returns 403 immediately, same parent as Indeed. Won't ship. |
| Handshake | SSO-gated, per-user auth. Could be added as a "paste your session cookie" feature if asked explicitly. |
| workatastartup.com (official YC board) | No public JSON API. Key endpoints 404/redirect to login; data is gated behind a YC candidate session cookie. We get YC jobs via `hn_hiring` (HN "Who is hiring?" + YC allowlist) and via `scripts/probe-yc-ats.js` (YC companies on Greenhouse/Lever/Ashby). |
| TCS / Infosys | Custom closed ATSes (`ibegin.tcs.com` DNS unresolvable, Infosys uses Oracle Taleo). No public JSON search. |
| Cognizant | Workday tenant rejects anonymous CxS calls (HTTP 422 on every facet/site combination). |
| Cisco | Same as Cognizant — `cisco.wd1.myworkdayjobs.com` returns 422 anonymously. |
| Visa | All known Visa careers entry URLs are 404 or DNS-dark (`corporate.visa.com/en/jobs*`, `usa.visa.com/careers*`, `careers.visa.com`, `jobs.visa.com`). No confirmed endpoint. |
| ~~Cisco~~ / ~~Cognizant~~ | Cisco: every US opening via the `phenom` scraper target (and Workday). Cognizant: blocked by a Cloudflare challenge; no source. |
| Goldman Sachs | Workday CxS returns 422 anonymously under `goldmansachs.wd1`/`wd5` for `External`, `GS_External_Careers`, `Professional`, `Campus`, and the `goldman`/`gs` tenant aliases (2026-04-24). |
| ~~Deloitte~~ | Implemented as the `deloitte` Playwright target (SSR DOM scrape) — see Sources table above. |
| General Electric / Vernova / Aerospace | `ge.wd1/wd5` returns 422; `jobs.gevernova.com` and `jobs.geaerospace.com` are both DNS-unresolvable. Unknown backends. (GE HealthCare is implemented — see `gehealthcare` Workday entry.) |
| ~~Wipro~~ | Implemented via the `wipro` collector (SAP SuccessFactors endpoint at `careers.wipro.com/services/recruiting/v1/jobs`) — see Sources table above. |
| HCL America | `careers.hcltech.com` loads but exposes no public job-search JSON — just an OneTrust cookie banner + internal telemetry beacon. No job links on the homepage. `www.hcltech.com/careers` returns HTTP/2 protocol error; `careers.hcltech.com`, `jobs.hcltech.com`, `apply.hcltech.com` are all DNS-dark (2026-04-24). |
| Shopify | Career site is an in-house Shopify Next.js SPA (`shopify.com/careers/search`) — no public JSON API. Greenhouse/Lever/Ashby all 404; `shopify.wd1.myworkdayjobs.com/shopify_careers` returns 422 (2026-04-24). |
| Atlassian | Lever board `atlassian` exists but returns 0 postings (migrated off). Greenhouse 404 under every tried slug; Ashby 404; SmartRecruiters `atlassian`/`Atlassian` returns 0. Current destination ATS appears non-public (2026-04-24). |
| Tesla direct | `tesla.com/cua-api/apps/careers/state` returns 403. Re-checked 2026-10-31 with real headless Chromium: the careers page itself is Akamai "Access Denied" too, so a scraper target won't work either. Remaining routes: ghlistings (only 2 rows live on 2026-10-31) and the `adzuna` entry, which is inert until `ADZUNA_APP_ID`/`ADZUNA_APP_KEY` secrets exist (free key from developer.adzuna.com). |
| Wayfair (2026-10-31) | The `wayfair` scraper target now gets 0 rows: `wayfair.com/careers` serves a PerimeterX bot challenge (HTTP 429 "Access to this page has been denied") even to headless Chromium. Their ATS is Avature (`wayfair.avature.net`, from stored apply URLs), but `/careers/SearchJobs` 404s to non-browser clients and `/careers/sitemap.xml` is empty. Workday/Greenhouse slugs 401/403/422; SmartRecruiters `Wayfair` is a vestigial board. No clean route today. Resolved 2026-11-24: the `wayfair.com/careers/sitemapfile1.xml` sitemap and the job pages answer plain requests, collected via `jsonld`. |
| LinkedIn (as employer or as a board) | LinkedIn the company posts its jobs only on linkedin.com/jobs (careers.linkedin.com just links there), so it falls under the LinkedIn row above. |
| briansjobsearch.com | Not a job source. It has no listings or API — it builds `"<title>" site:greenhouse.io` style queries and opens Google/Bing in a new tab. Scraping search-engine results is out (Google ToS + bot protection). What *is* useful is its ATS platform list: the ones we don't cover yet that publish per-company JSON are Workable, Recruitee, Pinpoint, Gem, BambooHR and Dover. Company discovery for those would follow `scripts/probe-smartrecruiters.js` (walk `h1b-sponsors.json`, probe slugs). |
| startup.jobs | Cloudflare "Just a moment..." challenge on every endpoint (homepage, `/feed` RSS, `/api/v1/*`). Same bucket as LinkedIn/Indeed. Won't ship. |
| wellfound.com (AngelList) | robots.txt explicitly disallows `/_jobs/`, `*?jobId=*`, `*?jobSlug=*`, `/job_listings/*`, `/job_profiles/embed`, `/jobs/applications`. Legal/ToS red line. Won't ship. |
| thehub.io | Nordic/Danish focus; effectively zero US rows after `FILTER_US=true`. Not worth implementation effort. |
| theantijobboard.com | Not actually a jobs site — landing page for an email newsletter. No scrapeable listings. |
| builtin.com | robots permissive, sitemap published, but content Cloudflare-gated and US-tech startup coverage overlaps heavily with Greenhouse/Lever/Ashby via the YC + topstartups probes. Duplicate yield not worth the effort. |
| topstartups.io (as a job collector) | Not a job board — company directory whose "View Jobs" links jump to per-company Notion/career pages. Instead used as a **company-discovery source** via `scripts/probe-topstartups.js`. |
| iCIMS | **robots.txt `Disallow: /`.** Checked 2026-08-13 on `careers-charter.icims.com`, the one tenant of 22 probed that resolved at all — blanket disallow for every user-agent. Same red line as wellfound.com. Separately, tenant hostnames are unguessable (1 hit in 22) and pages carry no JSON-LD, so even if robots allowed it there'd be no clean route. Won't ship. |
| Phenom (as a *generic* multi-tenant collector) | The `pcsx` collector already covers the one tenant whose `/api/pcsx/search` endpoint is actually public (Qualcomm). Probed 12 more large-sponsor career hosts on 2026-08-13 — `careers.cisco.com` returns HTML rather than JSON, the rest 404. Host patterns are not derivable from the company name, so a generic collector would have exactly one user. Cisco/Cognizant stay on the bounded `phenom` Playwright target. |
| Consider.com VC boards (a16z, Sequoia, Greylock, BVP, Founders Fund, First Round, CRV, Battery, Felicis) | Not Getro — a separate platform with no `__NEXT_DATA__` blob, so `scripts/probe-getro.js` correctly skips them. A Consider collector would be a second implementation for the same *kind* of source; worth doing only after the 16 Getro networks are proven insufficient. |
| Bayer (Eightfold) | Reachable and a real sponsor (147 approvals), but 626 postings contained **one** software title. ~63 requests per run for ~1 row, against a shared IP rate limit that also protects Netflix. Probed and rejected — don't re-add. |
| Visa (SmartRecruiters) | Supersedes the "no confirmed endpoint" note above: Visa *does* have a SmartRecruiters board, but it holds 1–2 US postings, so it isn't where they actually hire. Their real ATS remains unidentified. |

If the user asks for any of these again, check this list before re-investigating.

---

## Data model (SQLite)

```sql
CREATE TABLE jobs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key     TEXT    NOT NULL UNIQUE,   -- lower(company)|lower(title)|lower(location) slugified
  source         TEXT    NOT NULL,
  external_id    TEXT,
  company_name   TEXT    NOT NULL,
  job_title      TEXT    NOT NULL,
  location       TEXT,
  apply_url      TEXT    NOT NULL,
  description    TEXT,                     -- HTML-stripped, truncated to 20k
  date_posted    TEXT,                     -- ISO 8601; parseDateToIso normalizes all formats
  sponsorship    TEXT    NOT NULL DEFAULT 'UNKNOWN',   -- YES | NO | UNKNOWN
  role_type      TEXT    NOT NULL DEFAULT 'OTHER',     -- SWE | MLE | AI | DS | DATA_ENG | SRE | SECURITY | MOBILE | OTHER
  is_entry_level INTEGER NOT NULL DEFAULT 0,
  is_mid_level   INTEGER NOT NULL DEFAULT 0,
  first_seen_at  TEXT    NOT NULL,
  last_seen_at   TEXT    NOT NULL
);

CREATE TABLE collection_runs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT,
  companies_ok    INTEGER NOT NULL DEFAULT 0,
  companies_fail  INTEGER NOT NULL DEFAULT 0,
  jobs_inserted   INTEGER NOT NULL DEFAULT 0,
  jobs_updated    INTEGER NOT NULL DEFAULT 0,
  errors          TEXT
);
```

Migrations in `src/db/index.js::migrate()` are additive-only (ALTER TABLE ADD COLUMN). Don't do destructive migrations; keep adding.

Sort order on `GET /jobs`:
```
ORDER BY COALESCE(date_posted, first_seen_at) DESC,
         first_seen_at DESC,
         id DESC
```
i.e. newest first, with an undated row (Tesla, most extension captures) placed
by when the board first saw it, the date the page shows as "Seen …". Until
2026-11-24 undated rows sank below every dated one, so 139 Tesla jobs found
that morning sat at the end of the list.

---

## UI notes (`web/`)

**Defaults (owner's call, 2026-10-31):** sponsorship = YES ("Sponsors visas
(confirmed)"; `ANY` in the URL turns it off), restriction = hide, view =
grouped by company. The grouped view reads `GET /companies` (one row per
company with role count and newest date; a single-role company carries its
`job` inline) and expands a company with `GET /jobs?company=<name>`. Both
routes share `parseFilters()` in server.js and `buildWhere()` in each DB
backend, so the two views can't disagree about which rows a filter admits.
`?view=list` gives the old flat table.

**Excluded employers:** Netflix, xAI and Capgemini are hidden from every
source via `EXCLUDED_EMPLOYERS` in `src/services/clearance.js`
(`restriction = EXCLUDED_EMPLOYER`). Their collector entries were removed from
`COMPANIES`. Add to that list rather than deleting rows.

**Browser extension daily run:** `extension/` opens the saved boards once a
day (default 10:00 local; if the machine was off, on the first Chrome start
after that), in an unfocused window that closes itself ~45 s after the last
board loads. Logic in `extension/schedule.js` (tested). It only opens the
user's own list — max 25 boards, one visit each — and never clicks or pages.

React + Vite SPA. TanStack Query owns all server state (rows, pagination
total, filter-scoped results); local component state owns the filter
form. The whole thing builds to static files at `web/dist/` served by
Express — no separate dev process needed in production. In dev,
`npm run dev` inside `web/` runs Vite at :5173 with `/jobs`, `/stats`,
`/health`, `/admin` proxied to the Express port.

What to know:

- **Auto-refresh doesn't flicker.** `useJobs()` sets `refetchInterval: 60_000`
  with `placeholderData: keepPreviousData`. The query silently polls; the
  UI keeps rendering the previous rows until the new ones arrive. No
  "Loading…" flash on filter change or pagination.
- **"N new jobs · click to add" toast.** Background refetches compare the
  new `pagination.total` against `lastSeenTotal` (captured at last explicit
  user interaction). If the total grew, the toast appears. Clicking it
  sets `lastSeenTotal := total` and invalidates the query so the table
  repopulates. Preserves scroll + reading position.
- **Window-focus refetch.** `refetchOnWindowFocus: true` in the default
  `QueryClient` config — returning to the tab triggers an immediate
  revalidation.
- **Retries.** Default 2 retries with capped exponential backoff (~1s,
  2s, 4s). Covers the 503 window when the server clears its cache during
  a collect run.
- **Pagination clamp.** `App.jsx` watches `totalPages` and dispatches
  `clamp` if a filter change drops the current page below the new max —
  so narrowing filters never strands you on an empty page.
- **Single QueryClient.** Defined in `main.jsx`. `staleTime: 15_000`
  keeps us in sync with the server-side 30s cache; any longer would risk
  showing post-cron-tick-stale data.

### Styling
`web/src/styles.css` is a handwritten CSS file — no Tailwind, no CSS-in-JS.
All color/spacing/radius tokens at the top as custom properties; swap
them to re-theme. Layout and "Paper" palette follow JobNavigator's frontend
(MIT; ideas and look only, no code copied): dark left rail
(`components/Shell.jsx`, collapses to icons, a drawer on phones), warm
off-white ground, green accent, Newsreader / Public Sans / JetBrains Mono.
`:root[data-appearance='dark']` holds the dark set; `src/theme.js` and
`public/theme-boot.js` (a file, because the CSP blocks inline scripts) pick it.
The board is a split view: filter pills (`BoardToolbar.jsx`), job cards or
company groups (`JobList.jsx`), and the open job (`JobDetail.jsx`, `?job=<id>`;
a full-screen sheet below 1100px). Saved / Applied / Skipped are stored in the
apply queue (`hooks/useTracking.js`), so they follow the account. Keys: j/k,
s, x, a, o, ?. `/insights` is the Stats page (reads `/stats`).

### Running the dev server separately
```bash
# Terminal A — backend
PORT=4000 npm start

# Terminal B — Vite HMR with proxy to :4000
cd web && npm run dev
# open http://localhost:5173
```
For normal use, just `./run-all.sh` — it runs `npm run build` in `web/`
when `web/src/*` is newer than `web/dist/index.html`, and Express serves
the built bundle on the same port as the API.

### Migration note: Vercel
The React code is framework-agnostic: it would drop into a Next.js app as-is
(TanStack Query runs identically there) if that is ever wanted.

## Normalize pipeline (`src/services/normalize.js`)

For each raw job, in order:
1. Trim title/company/location/url
2. Strip HTML from description
3. Parse `date_posted` → ISO 8601 (handles "April 22, 2026", Unix seconds, Unix ms, existing ISO)
4. **Reject** if missing `company_name` / `job_title` / `apply_url`
5. Classify role (`classifyRole`) → **Reject** if `OTHER` and `FILTER_SOFTWARE=true`
6. Location — **Reject** if not US (and `FILTER_US=true`)
7. Level filter (`passesLevel`):
   - Always reject interns (`intern`, `internship`, `co-op`, `Summer 20XX`)
   - Reject `senior / sr / staff / principal / lead / director / manager / head of / VP / architect / III / IV / V / VI`
   - Note: **`II` is allowed through** (mid-level)
8. Classify sponsorship — but `raw.sponsorship_override` wins if present (`YES`/`NO`/`UNKNOWN`)
9. Flag `is_entry_level` (from override if present, else title regex)
10. Flag `is_mid_level` (from override, else regex on `II`, `Mid-level`, `1-2 years`, etc.) — never double-stamped with entry
11. Compute `dedupe_key = lower(company)|lower(title)|lower(location)` (slugified). `dedupeBatch` later appends `#<opening>` when one direct source lists several openings under it.

---

## Extension recipes

### Add a new Greenhouse/Lever/Ashby company
One line in `src/config.js`:
```js
{ source: 'greenhouse', slug: 'newco', displayName: 'New Co' }
```

### Add a new ATS entirely
1. `src/collectors/<name>.js` exporting `{ source, fetchCompany(company) }`
2. Register in `src/collectors/index.js`
3. Add entries with `source: '<name>'` to `src/config.js::COMPANIES`

### Add a new Workday tenant
```js
{ source: 'workday', slug: 'newco', tenant: 'newco', wd: '1', site: 'External_Career_Site', displayName: 'New Co' }
```
If you get HTTP 422, their tenant blocks anonymous access — give up, don't spend hours on headers.

### Add a new Playwright target
1. Use `scraper/src/debug-urls.js <url>` to discover the API endpoint
2. Look for `★ JOBS` lines — those are job-carrying responses
3. Create `scraper/src/targets/<slug>.js` with `responseMatcher` + `extract`
4. Register in `scraper/src/targets/index.js`
5. Add to `SCRAPER_TARGETS` env var (or default list in `scraper/src/config.js`)

### Fix a broken target
```bash
cd scraper
node src/debug-urls.js 'https://site.com/search?q=software+engineer'
```
Update the target's `responseMatcher` + `extract` to match the new endpoint.
That's how Microsoft went from "needs Playwright" to "direct API" — the
debug tool is the single most important diagnostic in this codebase.

### Add a new curated GitHub listings repo
One line in `src/config.js`:
```js
{ source: 'ghlistings', slug: 'some-slug', displayName: '...', url: 'https://raw.githubusercontent.com/.../listings.json' }
```
Only works if the repo uses the same JSON schema as `vanshb03/New-Grad-2027` (see `src/collectors/ghlistings.js` — it accepts `active`/`is_visible`/`sponsorship` fields).

### Discover more YC companies on Greenhouse/Lever/Ashby
Run the probe, then the verifier, then review the verified output before
pasting into `src/config.js::COMPANIES`:
```bash
node scripts/probe-yc-ats.js > scripts/yc-ats-discovered.txt   # ~3 min
node scripts/verify-yc-ats.js                                  # reads the .txt, writes verified.txt + rejected.txt
# Review scripts/yc-ats-verified.txt, copy desired rows into src/config.js
# When done, the .txt artifacts can be deleted — they're reproducible.
```
The probe loads the YC US-hiring company list and probes each against the
three ATS public APIs with slug variants (YC slug, name-dashed, name-flat,
website domain stem). The **verifier** then filters out slug collisions by
(a) exact-matching the Greenhouse board name against the company name via
`/boards/{slug}` and (b) requiring Lever/Ashby slugs to be derivable from
the YC name or website (provenance check). Real collisions it has caught:
`greenhouse:beam` → "Bridge to Enter Advanced Mathematics" nonprofit,
`greenhouse:14` → a veterinary hospital, `greenhouse:apollo` → "Apollo
Education Systems". **Duplicates** from the upstream YC feed are deduped on
`(source, slug)`.

### Discover more non-YC curated startups on Greenhouse/Lever/Ashby
Run the topstartups probe:
```bash
node scripts/probe-topstartups.js                 # full run, ~5 min
node scripts/probe-topstartups.js --max-pages=10  # quick sample
```
Paginates topstartups.io, extracts US-HQ companies, probes the three ATSes,
and verifies with the same rules as the YC flow (Greenhouse name-match +
Lever/Ashby provenance). Writes `scripts/topstartups-ats-discovered.txt`
and `scripts/topstartups-ats-rejected.txt`. Review the discovered file
before pasting into `src/config.js::COMPANIES`; delete the artifacts once
merged.

---

## Configuration (env vars and secrets)

Moved here from HOSTING.md (deleted 2026-11-24).

| Name             | Where                              | Value                                             |
|------------------|------------------------------------|---------------------------------------------------|
| `DATABASE_URL`   | Vercel env + GitHub Actions secret | Neon connection string (use the pooled one)       |
| `COLLECT_TOKEN`  | Vercel env + GitHub Actions secret | Random 32-byte hex, gates `/admin/*` routes       |
| `INGEST_URL`     | GitHub Actions secret (scraper)    | `https://<vercel-domain>/admin/ingest`            |
| `FILTER_US`      | Vercel env + Actions env           | `true`                                            |
| `FILTER_SOFTWARE`| Vercel env + Actions env           | `true`                                            |
| `ENTRY_LEVEL_MODE`| Vercel env + Actions env          | `permissive` (see `src/config.js`)                |
| `RETENTION_DAYS` | Vercel env + Actions env           | default `14` (drops rows older than N days at collect end)|
| `VISIBLE_DAYS`   | Vercel env + Actions env           | default `7` (how far back the board shows postings)|

**Do not** commit any of these. Vercel has an env-var UI; GitHub Actions has
repo Settings → Secrets and variables → Actions.

### Accounts and autofill (the Rust `/api` function)

All **Vercel only**, marked Sensitive. Never put `DATA_KEYS` or the R2 keys in
GitHub Actions: Actions also holds `DATABASE_URL`, and the two together would
decrypt everything. Give preview deployments their own values (a Neon branch,
their own `DATA_KEYS` and bucket).

| Name                 | Value |
|----------------------|-------|
| `GOOGLE_CLIENT_ID`   | OAuth client id (Google Cloud → Credentials → Web client). Authorized JavaScript origins: the Vercel URL and `http://localhost:5173`. |
| `DATA_KEYS`          | `1:<base64 of 32 random bytes>` (`openssl rand -base64 32`). To rotate, add `2:<new key>`; old values stay readable and are re-encrypted on their next write. Losing every key loses every profile and answer. |
| `DATA_KEY_CURRENT`   | Optional: the key version new writes use (default: the highest). |
| `STORAGE_DRIVER`     | `r2` (Cloudflare R2) or `s3` (Backblaze B2 or another S3-compatible service) |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | With `STORAGE_DRIVER=r2`: a **private** R2 bucket and an API token scoped to that bucket only (Object Read & Write). R2 needs a card on file, even on the free tier. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | With `STORAGE_DRIVER=s3`: any S3-compatible **private** bucket. Backblaze B2 (10 GB free, no card): endpoint `https://s3.<region>.backblazeb2.com`, region like `us-west-004` (both shown on the bucket page), and an application key limited to that bucket with Read and Write. |
| `SIGNUPS_OPEN`       | `false` at launch. `true` lets anyone create an account (publish the privacy page first). |
| `SIGNUP_ALLOWLIST`   | Comma-separated Google `sub` ids that may sign up while sign-ups are closed (your own). Find yours in the `users` table after one dev sign-in, or decode your Google ID token. |
| `OWNER_SUBS`         | Comma-separated Google `sub` ids that see the usage panel in Settings. |
| `MAX_USERS`          | Default `500`. |
| `CRON_SECRET`        | At least 16 random characters. Vercel Cron sends it to `/api/cron/cleanup` daily (see `vercel.json`). |
| `INGEST_URL`, `COLLECT_TOKEN` | Also on the Rust function, for "Share job listings I browse": `INGEST_URL=https://<site>/admin/ingest` and the same `COLLECT_TOKEN` the Node backend checks. Users never see the token; their extension token is checked, listings are filtered and capped, then forwarded server to server. Without both, sharing answers 503. |
| `SHARING_OPEN`       | Default on. `false` turns listing sharing off for everyone. |
| `SHARES_PER_USER_PER_DAY` | Default `3000` listings per user per day. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` | The bot from @BotFather, its @name (no @), and 16+ characters of A–Z a–z 0–9 _ - given to `setWebhook` as `secret_token`. Without the secret the webhook answers 404; without the token no alerts are sent. `CRON_SECRET` must also be in GitHub Actions secrets: the collect workflow uses it to call `/api/cron/alerts`. |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` | The Gmail connector's OAuth **Web application** client, in its own Google Cloud project (see "Gmail setup" above). Without both, Connectors shows Gmail as not set up. Optional `GMAIL_REDIRECT_URI` (default `$SITE_URL/api/connectors/gmail/callback`, must be registered on the client). |
| `SITE_URL`           | Default `https://job-two-xi.vercel.app`: the address links in chat messages point to. |
| `GEMINI_API_KEY`     | Google AI Studio API key for AI drafts (`POST /api/autofill/draft`). Without it the route answers 503 and `/api/health` says `draftAnswers: false`. Optional `GEMINI_MODELS` (comma-separated model ids, best first; default `gemini-3.1-pro-preview,gemini-3.8-flash,gemini-3-flash-preview,gemini-3.5-flash-lite`; `GEMINI_MODEL` alone means one model with no fallback), `DRAFTS_WEB_RESEARCH` (default on: company lookup for "why us" questions), `DRAFTS_PER_USER_PER_DAY` (40, owners not counted) and `DRAFTS_PER_DAY` (200, all users: keep it under the key's own daily request limit shown in AI Studio). |
| `GROQ_API_KEY`       | Groq API key (free at console.groq.com): drafts ask Groq first, Gemini only when Groq fails. Optional `GROQ_MODEL` (default `qwen/qwen3.8-27b`; must support JSON schema output). Either this or `GEMINI_API_KEY` turns drafts on. |
| Optional limits      | `MAX_RESUMES` (10), `MAX_USER_BYTES` (12 MB), `UPLOADS_PER_DAY` (5), `UPLOADS_PER_MONTH` (3000, all users), `R2_MAX_BYTES` (9 GB, all users), `MAX_TOKENS` (25 active tokens per user, all kinds), `SIGNINS_PER_IP_PER_DAY` (40). |

Without `DATA_KEYS`, R2 or `GOOGLE_CLIENT_ID`, the matching account routes
answer 503 and the public board keeps working. `GET /api/health` reports which
pieces are configured.

Neon's free plan is 1 GB (not 0.5 GB as written above) and 100 compute-hours a
month shared with the collector. Anonymous visitors never touch the accounts
tables: the web app calls `/api/auth/me` only when the `jb_li` cookie is set.

### Outside scheduler (collect, scrape, workday, workday-wide every 3 hours)

GitHub's cron is unreliable for this repo: runs came 3.5–9 hours apart, and on
2026-11-24 nothing fired for 14 hours, with GitHub reporting no incident. On
2026-12-08/09 it fired each of these four only about twice a day (4–5 runs in
48 hours, out of 96 triggers each). A free outside cron triggers the workflows
instead; GitHub's schedule stays as a backup, and the due check makes extra
triggers harmless.

1. GitHub → Settings → Developer settings → Fine-grained tokens → new token:
   repository access *Only this repository*, permission *Actions: Read and
   write*, nothing else, longest expiry.
2. cron-job.org (free) → four cron jobs, every 30 minutes, at the minutes of
   each workflow's own schedule (collect :11/:41, workday :17/:47,
   workday-wide :23/:53, scrape :26/:56):
   - URL `https://api.github.com/repos/SomyaPadhy4501/Job/actions/workflows/collect.yml/dispatches`
     (and `workday.yml`, `workday-wide.yml`, `scrape.yml`), method POST
   - headers `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`
   - body `{"ref":"main","inputs":{"gated":"true"}}`
   - success is HTTP 204.

`gated` makes the run check `.github/scripts/due.sh` first, like a scheduled
run: it does the work only when the last real run is 170+ minutes old (or
failed 55+ minutes ago). A run without it (the Actions button) always works.

### Workflow failures fixed 2026-12-05

- **collect failed every run since 2026-11-25** at "Send job alerts": Vercel
  answered 401 to `CRON_SECRET`, so the GitHub secret and Vercel's never
  matched. Both ends now trim spaces and line breaks around the secret
  (`require_cron` in `crates/api/src/alerts.rs`, `send-alerts.sh`), which
  fixes a pasted trailing newline. If the 401 persists after a deploy, the
  values differ: set both to one new value. The script now says which case it
  is, and retries timeouts and 5xx twice.
- **collect and workday-wide hit their timeouts** after Workday's Cloudflare
  began throttling the runners (2026-12-02): runs went from ~10 to 30-90
  minutes. A 429 without Retry-After now spaces that platform's requests
  (`pace` in `src/collectors/http.js`) instead of bursting into the limit
  again (in a simulation: 918 s and 753 429s before, 173 s and 131 after).
  `FETCH_MINUTES` gives up on a still-throttled platform before the job's
  timeout, so a slow run stores what it fetched instead of losing it all.
  Timeouts are now 60 (collect) and 120 (workday-wide) minutes.
- **discover-workday** stopped at the first 429 and threw away the run; it
  now pauses (1, 2, 4, 8, 15, 15 minutes) and asks again.
- Dead boards: Apollo.io moved to Ashby (`apollo`), MarqVision to Lever,
  Secureframe to Ashby; Cursor, Graphite and Zuma have no public board and
  were removed. Walmart and NXP Workday sites answer 422 (site renamed);
  their new names need a browser to find.
- Checked 2026-12-05 after the deploy: the alert step still gets 401, and
  with whitespace now ignored that means the two values differ. Set one new
  value in both the repository secret and Vercel's `CRON_SECRET`, then
  redeploy.
- Still open: GitHub's own cron fires collect only 1-3 times a day, and the
  cron-job.org triggers (above) last reached GitHub on 2026-11-24. Check the
  cron-job.org job history: a 401 there means the GitHub token expired.
  Still true on 2026-12-09: no `workflow_dispatch` run of collect or scrape in
  the 48 hours before. workday and workday-wide take `gated` since then too,
  so they need their own two cron-job.org jobs (above).

### Boards discovered through freehire.me (2026-12-05)

`scripts/discover-freehire.js` (monthly, `discover-freehire.yml`) asks
freehire.me's public job search (open source, `strelov1/freehire`; robots.txt
allows `/api/v1/jobs`) which companies post US tech roles on Greenhouse, Lever,
Ashby, SmartRecruiters, Workable, Recruitee, Pinpoint, Gem, BambooHR and
Rippling, and checks each board on the ATS's own API: it must have a US
software posting and list one of the titles freehire saw (so a slug that names
another company's board is left out). Staffing firms, job boards and the
`mine-lists.js` skip lists are left out. Results go to
`src/data/freehire-discovered.json`, which `src/config.js` adds to the regular
collect (`discovered: 'freehire'`); a board configured by hand wins.
freehire's own posting links are never used: anonymous clients get only its
`/api/v1/go/` redirect, which robots.txt disallows, and the employer's link is
what the board shows. First run: 641 boards, 284 kept postings from 119
companies, 17 seconds to collect. Reviewed `ai-job-search` (the agent that
uses freehire): its scraping is an AI agent driving per-site CLIs, nothing to
port without tokens.

### Hosting red lines (don't)

- Don't introduce Airflow, Prefect, Dagster, or any orchestrator. Cron is
  sufficient at this scale and for this DAG shape.
- Don't put the API on a 24/7 VM just to preserve `src/scheduler.js`. The
  scheduler was a convenient local-dev pattern, not a deployment target.
- Don't migrate to a paid tier without asking. Somya's constraint is $0.
- Don't add a second database (e.g. Redis for cache). Neon is enough.
- Don't rewrite the collectors to run "inside" Vercel functions. Functions
  have a 10–60 s timeout depending on plan; a full collect run can exceed
  that. Collectors belong in GitHub Actions.
- Don't host the Playwright scraper on Vercel. Chromium + serverless = pain.
  GitHub Actions runners have Chromium preinstalled; use them.
- Don't delete `run-all.sh` or the local SQLite path. Keeping local dev
  working is non-negotiable — it's how changes get tested before deploy.

---

## Tools & Scripts

| File | What it does |
|---|---|
| `scripts/probe-yc-ats.js` | YC-company ATS discovery tool (see recipe above). Output shape: `{ source, slug, displayName }` blocks grouped by ATS. |
| `scripts/mine-lists.js` | Coverage audit from the community new-grad lists (Simplify, vanshb03, speedyapply, Zapply, jobright-ai). Ranks employers no board covers by H-1B approvals, prints config entries built from their apply links (non-Workday ones verified through the collector), Workday tenants known only by name, and employers on platforms with no collector. Re-run monthly: `node scripts/mine-lists.js --fresh`. |
| `scraper/src/debug-urls.js` | Playwright-driven XHR logger. Loads a careers page and prints every non-static response with size/status/content-type; marks job-shaped JSON with `★ JOBS`. **This is the single most important diagnostic in this codebase — it's how you fix a broken Playwright target or discover a new direct-API endpoint (Microsoft PCSX was found this way).** Usage: `cd scraper && node src/debug-urls.js 'https://site.com/search?q=engineer'` |
| `scraper/src/run-once.js`, `run-one.js` | Manual scrape triggers. `npm run scrape` (all targets), `npm run scrape:one -- <slug>` (single target for debug). |

---

## Env vars (complete reference)

Every env var the code actually reads, grouped by process.

**Main service (`src/`):**
- `PORT` — HTTP listen port (default: `3000`; `run-all.sh` picks next free from 4000)
- `DB_PATH` — SQLite file (default: `./data/jobs.db`)
- `COLLECT_CRON` — scheduler cron (default: `0 */2 * * *`, every 2 h at :00)
- `RUN_ON_START` — fire a collect run on process start (default: `true`)
- `FILTER_US` — drop non-US rows in `normalize.js` (default: `true`)
- `FILTER_SOFTWARE` — drop `role_type === 'OTHER'` (default: `true`)
- `ENTRY_LEVEL_MODE` — `off` | `permissive` | `strict` (default: `permissive`)
- `RETENTION_DAYS` — delete jobs older than N days (default: `14`)
- `VISIBLE_DAYS` — only show jobs from the last N days (default: `7`)
- `COLLECT_TOKEN` — bearer for `/admin/collect` and `/admin/ingest` (default: none = open)
- `DEBUG` — verbose logger (default: quiet)

**Scraper service (`scraper/src/`):**
- `INGEST_URL` — POST target (default: `http://localhost:4000/admin/ingest`)
- `COLLECT_TOKEN` — same token as main, for ingest auth
- `SCRAPER_CRON` — cron (default: `30 */6 * * *`, every 6 h at :30 — **intentionally offset from main's :00 to avoid overlapping DB writes; don't re-sync**)
- `RUN_ON_START` — fire a scrape on start (default: `true`)
- `HEADLESS` — Chromium headless mode (default: `true`)
- `NAV_TIMEOUT_MS` — per-page timeout (default: `45000`)
- `TARGET_TIMEOUT_MS` — per-target overall timeout (default: `120000`)
- `MAX_PAGES`, `SCROLL_DELAY_MS` — pagination/scroll knobs
- `SCRAPER_TARGETS` — comma-separated slugs (default: `apple,meta,google`)

**run-all.sh:**
- `RUN_SCRAPER=false` — skip the scraper microservice (main only)
- All of the above (passed through)

---

## npm scripts

**Main (`package.json`):**
- `npm start` — starts API + cron scheduler (does NOT start the scraper)
- `npm run collect` — one-shot collect and exit (no API, no cron)
- `npm run init-db` — create/migrate the SQLite schema

**Scraper (`scraper/package.json`):**
- `npm start` — starts scraper with its own cron
- `npm run scrape` — one-shot scrape-all and exit
- `npm run scrape:one -- <slug>` — debug a single target (e.g. `meta`)
- `npm run install-browsers` — fetch the Chromium binary for Playwright

**Normal operation is `./run-all.sh`**, not any of these directly.

---

## API contract

| Endpoint | Purpose |
|---|---|
| `GET /health` | Liveness |
| `GET /stats` | Totals, by-source, by-role, by-sponsor, by-level, last run |
| `GET /jobs` | Paginated list. Query: `search`, `sponsorship`, `company`, `role`, `level`, `page`, `limit`. Legacy `entry=true` alias for `level=entry`. |
| `GET /jobs/:id` | Full row including description |
| `POST /admin/collect` | Trigger a collect run (optionally token-protected via `COLLECT_TOKEN` → `x-collect-token` header) |
| `POST /admin/ingest` | **Used by scraper.** Body: `{ source, jobs: [rawJob, ...] }`. Runs each through normalize + upsert. Same token protection. |

Response body for `GET /jobs`:
```json
{
  "data": [ {row...}, ... ],
  "pagination": { "page", "limit", "total", "totalPages" },
  "filters":    { "search", "sponsorship", "company", "role", "level" }
}
```
30s TTL cache (`src/api/cache.js`) on `/jobs`; cache is cleared after every collection run + every `/admin/ingest`.

---

## Intentional decisions (don't second-guess without asking)

- **SQLite, not Postgres.** Single-user tool, zero-ops.
- **Rule-based sponsorship classifier, not an LLM.** Deterministic, free, good enough. Override from curated sources wins.
- **Playwright scraper opt-in, not default.** Fragile by nature. `run-all.sh` starts it by default; set `RUN_SCRAPER=false` to skip.
- **No LinkedIn / Indeed / Glassdoor.** Legal / ToS hostility.
- **No headless Chromium stealth plugins.** Not worth the arms race for a personal tool.
- **Hostname-scoped TLS bypass** in `src/collectors/http.js` (currently dormant but available for future use). Do NOT set `NODE_TLS_REJECT_UNAUTHORIZED=0` globally.
- **Dedupe by company|title|location, not by external_id — with `apply_url` as the other key.** Same role from multiple sources (e.g. Nvidia appears in both Workday and ghlistings) merges into one row. The canonical key collapses cosmetic drift (strips `Inc/LLC/Corp`, parenthetical title modifiers like `(Remote)`, and trailing country codes from location). When two sources publish the same apply URL under slightly different metadata, `upsertJob` matches on `apply_url` (checked before the key since 2026-11-23) and merges them. **Exception (owner's call, 2026-11-23):** separate openings that one direct source lists under the same key keep separate rows (`<key>#<opening>`; see `dedupe.js`).
- **`II` is mid-level, not senior.** At most companies it means 1-3 YOE. Matches Somya's target range.
- **YC coverage is dual-path, not single-source.** `hn_hiring` gets the dated-but-narrow feed (HN "Who is hiring?" filtered to US YC companies); the ATS probe tool expands the main collector list to include many more YC companies directly from Greenhouse/Lever/Ashby. workatastartup.com is not usable (no public API). Don't re-investigate.
- **HN "Who is hiring?" comment parsing drops most rows deliberately.** From ~670 top-level comments/month we keep ~15–20 after: (a) YC allowlist filter, (b) "Company | Role | Location | URL" header format requirement, (c) role-keyword requirement (no generic "Engineer" fallback — would false-match sales/BD "Engineers"), (d) foreign-location early reject. Low yield is a feature, not a bug.
- **Cache is manually cleared on writes.** `src/api/cache.js` is not event-driven; any new mutation endpoint must call `jobsCache.clear()` explicitly.

---

## Germany, all levels, 30 days, strict 3-hour runs (2026-12-05)

Owner's calls, 2026-12-05:
- **Countries: the US and Germany only, hard.** `countryOf` (normalize.js)
  gives 'US', 'DE' or null; null (Brazil, Canada, EMEA, *and no location at
  all*) is dropped at collect time. `jobs.country` (migration 013) holds it;
  `/jobs` and `/companies` take `country=DE` and default to US, so old callers
  and alerts see what they always saw. `prune-rejected.js` removes stored rows
  outside both countries (run it through backfill-derived.yml).
- **All levels are kept.** The 0-2 year cap and the senior-title rule no
  longer drop a posting: `levelVerdict` now sets `jobs.is_senior`. The board's
  default Level (`''`) hides senior rows, as before; `level=senior` and
  `level=any` show them. Interns and managers are still dropped. Alerts send
  only `country='US' AND is_senior=0`.
- **30 days shown, 45 kept** (VISIBLE_DAYS / RETENTION_DAYS in the workflows
  and config.js; the Meta and Google scrapers send up to 45 days). Vercel has
  its own RETENTION_DAYS env (ingest from the scraper uses it): keep it at 45.
- **Germany sources:** every configured ATS board's German postings (they
  were dropped as non-US before), `src/collectors/arbeitnow.js` (Arbeitnow's
  free API, German places only), and discover-freehire.js now also searches
  freehire for boards posting tech roles in Germany. German job words in
  titles are read in English for the rules (`titleForRules`), and gender tags
  ("(m/w/d)") are stripped from titles.
- **English for German postings:** the collect marks German text
  (`jobs.lang = 'de'`); translate.yml runs after every collect and fills
  `title_en` / `description_en` with `scripts/translate.py` (Argos Translate's
  open-source German-English model on CTranslate2, CPU, no key or cost), then
  re-reads the level from the English (`src/scripts/translate-jobs.js`). The
  board shows the English title, and the detail panel the English posting
  with a toggle to the original. ~6 s a posting on a runner; 25 min a run.
- **Every 3 hours, strictly:** due.sh now works in fixed 3-hour slots from
  midnight UTC (00, 03, 06 …): the first 30-minute trigger in a slot with no
  run yet does the work. collect, scrape and workday-wide (was twice a day)
  use it. daily.yml stays daily: JSearch's free plan is 200 requests a month.
- **Germany visa filter:** a Germany row's `sponsorship` is what the posting
  says (`src/services/sponsorship-de.js`, English and German): YES = offers
  visa sponsorship or relocation help, NO = won't sponsor or asks for an
  existing EU/German permit (also sets NO_SPONSORSHIP), UNKNOWN = doesn't say
  (~94% of postings). The US H-1B lookup isn't used for them. Re-read after
  translation; `backfill-derived --country DE` (workflow step
  `sponsorship-de`) redoes stored Germany rows. The board's Germany Visa
  filter is its own `visa` URL key, default Any.
- **Germany restrictions** read as German rules (clearance = Sicherheits-
  überprüfung, a warning rather than a block), on the board and match card.
- **Runs that finish:** collect saves on 4 connections (pg.js UPSERT_WORKERS,
  timeout 75); translate follows the collect step, not the run's result, and
  its concurrency is on the job so skipped triggers can't cancel it.
  `collect-source.yml` collects one source on demand; `alerts.yml` sends due
  alerts on demand.
- **Workday's listed employers run apart:** the 256 Workday entries in
  config.js get `cadence: 'workday'` and run in their own workflow,
  workday.yml (85-minute budget, every 3 hours, `--rotate` alternates the
  starting half so each employer is fetched at least every other run).
  First run apart: 135 of 256 succeeded in 50 minutes (12 before), the rest
  out of time.
  Inside the main collect 244 of 256 failed (Cloudflare 303s, then the
  25-in-a-row breaker); workday-wide, paced and alone, loses none. A 303 from
  Workday is now treated as "too fast" (paced and retried, location logged).

## Known issues (not blockers, just context)

- **Same-title openings are indistinguishable in the list.** Separate openings now get separate rows, but they share company, title and location, so the list view shows them as identical lines until opened. The grouped view (the default) counts them under one company.
- **Collectors on Node 26 locally.** This machine runs Node 26, outside `engines` (22.x). `better-sqlite3` has no binary for it (the six SQLite tests fail locally; CI is unaffected), and Node 26's `fetch` can crash a run with an unhandled HTTP/2 `ECONNRESET`. Use Node 22 for local collects.

- **Canadian cities like "Vancouver, BC, CA"** sometimes pass the US filter because `ca` matches California's state code. Low impact (handful of Workday rows); fix is to tighten `looksUS()` to look at position.
- **Microsoft descriptions are empty.** The list endpoint (`/api/pcsx/search`) doesn't include them — we'd need a per-job `/api/pcsx/position_details` call which would be 10× traffic. Sponsorship for MS rows will always be UNKNOWN unless fixed.
- **Netflix L5/L6 titles without the word "senior"** aren't rejected by the general senior-reject regex. The Netflix target has its own level filter (`L6+ reject`), but older collected rows may linger. Re-collect if needed.
- **Apple Playwright target still returns 0 rows.**
- **Google scraper is now DOM-based** and returned 21 raw rows in the last live validation.
- **Meta scraper is now DOM-based** and returned 26 raw rows in the last live validation. It still does not walk true pagination; coverage comes from multiple search views.
- **`hn_hiring` yield is intentionally low** (~12 rows net after the first live run). Most HN comments don't match the YC allowlist; among those that do, many use non-standard headers or post foreign-remote roles. This is the accepted tradeoff for getting real `date_posted` from HN vs nothing from workatastartup.com.
- **YC allowlist depends on a third-party feed** (`akshaybhalotia/yc_company_scraper`). It's actively maintained (monthly cadence, last commit 2026-04-13 as of this writing), but if it ever stops updating, `hn_hiring` and `scripts/probe-yc-ats.js` both silently lose coverage. There's no fallback; you'd switch to `yc-oss/api` or roll your own from YC's public Algolia index.
- **Probe-tool output is a snapshot, not a feed.** The discovered/verified txt files reflect the state at the moment they were run. Re-run the probe monthly or whenever the YC feed refreshes.

---

## Running tests / verifying state

`npm test` runs the suite in `test/` (Node's built-in runner, 164 tests on
2026-11-23), and CI runs it on every push. Live verification still matters for
collector changes. To verify one:

```bash
# Wipe + full collect
rm -rf data/ && npm run init-db && npm run collect

# Check DB counts
node -e "const db=require('better-sqlite3')('./data/jobs.db'); console.log('total:', db.prepare('SELECT COUNT(*) c FROM jobs').get().c)"

# Check API response
curl -s 'http://localhost:4000/jobs?role=MLE&level=mid&limit=5' | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>console.log(JSON.parse(d).pagination))'

# Scrape a single target (debug)
cd scraper && node src/run-one.js meta
```

---

## Rust backend: accounts, resumes and autofill (`crates/`, `api/server.rs`)

Everything under `/api/*` is one Rust function (axum on Vercel's Rust
runtime); `/jobs`, `/companies`, `/stats` and `/admin/*` are still the Node
function. Plan and design review: `~/.claude/plans/quiet-baking-duckling.md`.

- `crates/accounts`: no HTTP or SQL. Field encryption (AES-256-GCM bound to
  table, column, owner and key version; JSON deflated first), tokens, Google
  ID-token checks, the profile schema and its merge-by-source rules, tags,
  upload checks, the rule-based resume parser, resume ranking, R2/folder storage.
- `crates/db`: every query for the `migrations/004_accounts.sql` tables, each
  scoped to the owning user.
- `crates/api`: the Router. `auth` (Google sign-in with a nonce, `__Host-jb_sid`
  sessions: 30 days rolling, 90 days absolute, re-auth for tokens/export/delete),
  `resumes`, `profile` (versioned, 409 on a stale write), `answers`, `account`
  (tokens, export, delete), `autofill` (bearer token, for the extension),
  `housekeeping` (daily cleanup, owner usage). CSRF: writes need
  `X-Requested-With: fetch`, a same-site `Sec-Fetch-Site` and a matching `Origin`.
  Every response is `private, no-store`.
- Web pages: `web/src/pages/{Resumes,Profile,Settings,Privacy}.jsx`, a small
  router in `web/src/router.jsx`, the client in `web/src/account.js`.
- Extension autofill (JS) talks only to `/api/autofill/*`; see `extension/README.md`.

Run it locally (needs Docker Desktop; no Visual Studio tools on Windows):

```bash
docker compose run --rm cargo test --workspace   # all Rust tests, against the pg container
docker compose up api                            # dev API on :4100 (email-only dev sign-in)
cd web && npm run dev                            # http://localhost:5173, proxies /api to :4100
```

Production rollout: apply migration 004 (`migrate.yml`, verify then apply),
set the Vercel env in "Configuration (env vars and secrets)" → "Accounts and autofill" below, deploy a preview
first and check `GET /api/health` (Rust) and `/jobs` (Node) both answer, then
sign in, upload, edit the profile, create a token, export, and delete a test
account. Launch with `SIGNUPS_OPEN=false` and your own `sub` in `SIGNUP_ALLOWLIST`.

The Rust function now runs in production, and `form-schema` exists. Part C
(porting the Node backend to Rust) is dropped (owner's call, 2026-11-24).

---

## Where to pick up next (ranked by value)

### Immediately actionable (tonight)

1. **Re-collect to pick up the merges.** `COMPANIES` jumped from ~47 to 682 on 2026-04-24; current DB stats still reflect the pre-merge state. Run `rm -rf data/ && npm run init-db && npm run collect` (or just `npm run collect` on the existing DB) to bring it current.
2. **Monitor the first few `hn_hiring` cron runs.** It's a new source and HN comment conventions drift. If yield drops to 0 one month, inspect with `node src/collectors/hn_hiring.js` in a REPL and compare first-line formats to the regex in `parseComment()`.

### Scraper coverage

3. **Add true Meta pagination.** The DOM scraper now gets substantially more rows, but still only from the first result page of several search views. If you can drive the pager safely, this is the biggest remaining scraper win.
4. **Add true Google pagination depth or narrower query packs.** Current DOM pass fans out across role queries and two pages/query. Tuning that tradeoff could improve freshness vs coverage.
5. **Apple Playwright target.** Currently returns 0 rows. Run `cd scraper && node src/debug-urls.js 'https://jobs.apple.com/en-us/search?search=software%20engineer'` and check for `★ JOBS` lines. If the SPA stays cookie-gated, consider rejecting Apple as intentionally-not-implemented.

### Normalize pipeline

6. **Tighten US location filter.** Strip out `Vancouver, BC, CA` false positives (the bare `ca` token currently matches California's state code).
7. **"Posted in last N days" filter.** User hinted at this earlier. Easy — another URL param + WHERE clause + UI dropdown.
8. **Microsoft description enrichment.** Per-job `/api/pcsx/position_details` call for the top 50–100 filtered positions. Would light up sponsorship for MS rows.

---

## Don't (red lines)

- Don't re-try Indeed / Glassdoor / LinkedIn. Legal + ToS. The user has been told this.
- Don't globally set `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- Don't add features the user didn't ask for. They've been specific.
- Don't add interns. The user explicitly rejected them.
- Don't let senior titles through on the title alone. The level filter is load-bearing. Seniority words need evidence in the posting (`levelVerdict`), and that rule is general: don't add per-employer exceptions (owner's call, 2026-11-23).
- Don't write tests unless the user asks — they haven't.
- Don't delete `scraper/src/debug-urls.js`. It's a shipped diagnostic, not dev scaffolding.
- Don't try workatastartup.com again. No public API, endpoints 404 / gate on YC candidate session. `hn_hiring` + the ATS probe cover YC.
- Don't re-investigate startup.jobs, wellfound.com, builtin.com, thehub.io, or theantijobboard.com — see "intentionally not implemented" table for each site's specific blocker.
- Don't auto-paste raw `scripts/probe-yc-ats.js` output into `src/config.js` without running `verify-yc-ats.js` first. The raw probe uses loose slug variants (including bare domain stems) that false-match unrelated companies.
- Don't auto-paste `probe-topstartups.js` output either. Verification is already built into that probe, but review before merging — collisions the probe can't distinguish (e.g. two unrelated companies with the same name) still slip through.
- Don't re-sync main and scraper cron (`0 */2 *` and `30 */6 *`). The 30-min offset is intentional — prevents overlapping DB writes.
