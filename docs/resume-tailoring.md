# Resume tailoring (Honest and Aggressive)

A resume tailored to one job, kept in **Tailored resumes** on the user's own computer (never on the server; see "Where tailored resumes are kept") and used by Autofill and the apply agent. It works on Windows, macOS and Linux, unlike the macOS-only `bridge/` (which runs a local Claude Code skill). Routine tailoring costs nothing: it uses the server's free Gemini and Groq keys, the same ones as AI answer drafts. The PDF is compiled in the browser by the LaTeX editor's engine.

## Where tailored resumes are kept (2026-12-10: on the device only)

The server never stores a tailored resume. `web/src/tailored-local.js` keeps each one on the computer it was made on:

- **A folder you pick once** (Chrome and Edge, the File System Access API; asked on the first save, or with **Choose a folder** on the Resumes page; the handle is remembered in the board's IndexedDB and Chrome may ask again after a restart: **Allow access**). Each tailored resume is two files: `Company - Role - YYYY-MM-DD HHMM.pdf` and the same name with `.tailored.json` (company, company key, title, roles, mode, job ids, base resume id, template, saved time and the tailored LaTeX). A record without its PDF isn't listed.
- **This browser's storage** (IndexedDB on the board's address) when there's no folder: browsers without folder access (each save is also downloaded there), a folder you declined or stopped using, and the agent's own browser window. Picking a folder later moves these into it.
- **The extension's copy** (`extension/tailored-local.js`, IndexedDB in the extension, this browser profile only), so Autofill can attach the PDF on an employer's site. The page hands it over through `board-version.js` (`job-board:tailored` messages: `put`, `delete`, `list`, answered with `job-board:tailored-reply`); only the board's own top frame may put, delete or list, Autofill's content script may list and read one by id. The Resumes page keeps the extension in step with what's on the computer (adds what it lacks, removes what's gone), but only when every place is readable, so a folder waiting for permission never empties it. Extension 1.30.0 or later.
- **The apply agent** reads the same folder: `tailoredFolder` in its config.json, default `Documents/Tailored resumes` in the home folder (`agent/lib/tailor.js` `folderOf`). Pick that folder on the Resumes page so tailored resumes you make there are used by the agent. The agent hands each PDF to the extension in its own browser (`agentPutTailored`, through the DevTools protocol) and fills with `local:<company key>`.

One per company is checked against what's on the computer (the folder and this browser's storage). Tailored resumes don't follow you to another computer or browser profile.

**Moving the ones saved on the server before:** `GET /api/me/tailored` still lists them (it's the only tailored route left on the server besides the AI's). The Resumes page shows them with **Move to this computer**: each PDF and its LaTeX are copied to the folder (or this browser), handed to the extension, then deleted on the server with `DELETE /api/me/resumes/{id}`, which removes its `tailored_resumes` row. A company that already has one on the computer is left on the server for you to choose. Until moved they stay out of the server's resume match and Autofill's ranking as before. `POST /api/me/tailored`, `GET /api/agent/tailored` and `GET /api/agent/tailored/{id}/file` are gone. Once everyone has moved theirs, a later migration can drop the table.

## The tailor engine (2026-12-09)

There's no window (2026-12-19): tailoring runs in the background, its steps in the panel and its changes in the LaTeX editor beside it.

**Which resume (2026-12-21).** The panel lists every resume: those made in the LaTeX editor, and uploaded PDFs, which are read into LaTeX in the browser (`web/src/resume-latex.js`, `web/src/latex/fromPdf.js`: the PDF's own lines, bold and italic, right-aligned dates, bullets with or without a bullet character, links; headers and footers dropped; every line kept, and any word that didn't come across is listed). Word files are listed but can't be read (save as PDF). The job's best match is loaded into the editor on arrival; pressing **Tailor** (or arriving from the board's button, `&go=1`) asks which resume, and picking one loads it into the editor before anything is tailored. The agent's run (`&auto=`) picks by itself: one made in the LaTeX editor first, else the best PDF, only when every word of it came across. The LaTeX editor's own "Start from" offers **A resume I uploaded (PDF)** the same way; "My profile" keeps only the sections the profile has (contact, education, experience, skills), so projects and the rest are lost there.

The panel holds the choices, kept for next time in `localStorage` (`tailor-template`, `tailor-fit`):

- **Format:** **Jake's Resume** (default; Jake Gutierrez's MIT template, `web/src/latex/jake.js`), **Modern** (sans serif, name on the left, blue section titles), **Classic** (serif at 11pt, centred headings in capitals, dashes for bullets), **Compact** (10pt, one line per job heading, tight lists), or **My own LaTeX**. Modern, Classic and Compact are this site's own (`web/src/latex/formats.js`), built on Jake's commands, so the body is the same in all of them and only the preamble and the header differ: units, the truth check and the page fit treat them alike. Each uses Latin Modern only, the one font family the in-browser TeX has for sure. The converter moves the content over (this site's profile resumes, `\entry`, `\textbf{A} \hfill B` headings, itemize bullets, skills lines, and Jake-style bodies: `\resumeSubheading`, `\resumeProjectHeading`, `\resumeItem` lists, so any format converts to any other) and checks every bullet and skills word came across unchanged. Anything it can't read for sure (moderncv's `\cventry`, nested lists) uses the resume's own LaTeX instead, and the step says so. A format names itself in its preamble (`% tailor-format: modern`).
- **Fit to one page** (default on). Off: nothing is cut and the PDF may run over.
- The board's button (`&go=1`) asks which resume, then tailors with the last choices; change them in the panel and **Tailor again**. The agent passes `&template=` and `&fit=` (config.json `tailorTemplate`: `"jake"`/`"own"` only so far, `tailorFit`: `true`/`false`); the page also takes `modern`, `classic` and `compact`.

While it runs:

- **The panel** shows the steps as a row (sub-agents dashed), what the current one is doing and for how long (seconds tick, so a long writer answer or compile never looks frozen), the stack map and a score ring (before → after), and a summary when it's done. The row sits at the bottom of the panel, right above the editor, and is scrolled into view as the run starts.
- **The LaTeX editor** gets every change as it's made, read-only until the run ends: the template first, then the writer's rewrites one part at a time (its answer arrives whole; `web/src/latex/diff.js` `rewriteStages` plays it in at about 0.4–0.9 s a part (time for the preview to compile each), at most ~6 s; not paused for the agent's `?auto=` run or with reduced motion), what the truth check put back, and each page-fit version it keeps. Only the part that changed is replaced, so the scroll stays put; the newest change flashes and is scrolled to inside the editor (never the page). Every line changed since the template is tinted and its changed words marked (`changedSpans`), and the marks stay after the run. A label over the editor says what is happening (with the seconds). Ctrl+Z steps back through the changes.
- **The PDF preview** follows: while the writer works the template is compiled; as each change lands the preview compiles it with the changed bullets and skills in green (`highlightChanges`, display only: the source and the saved PDF never have it; one compile at a time, the newest text next); each page-fit version is shown as it's compiled (the fit's compiles skip Siglum's document cache, `compileSource(text, { fresh: true })`, because a cache hit has no log to count the pages from; before this, a second run or a run that changed nothing could end in "Couldn't compile here to count the pages"). The editor's own compile waits while the changes land, then compiles the result if the fit didn't.

Steps (`TailorPanel.jsx` `startEngine`):
1. Template (above).
2. Job + keywords, then for Aggressive two **sub-agents** on the server (`crates/api/src/stack_scout.rs`), at once, 6 s: the **org scout** (the company's GitHub organization, `/orgs/{key}` else GitHub's org search, its 40 most recently pushed public repos' languages and topics) and the **engineers scout** (its public members, up to 8, and their own 10 latest public repos). Only counts per technology are kept and sent; cached a day per company (an hour when nothing was found). `GITHUB_TOKEN` raises GitHub's limit; `TAILOR_STACK_SCOUT=false` turns it off.
3. **Writer:** the reserved model (below). Every bullet in Google's **XYZ** or **CAR** shape; the job's keywords (`keywords`, must-haves first) worked in to raise the score. Aggressive first fills a `stackMap` (from → to, why), like for like, whole ecosystems together.
4. Truth check; flagged lists go back to the original text automatically (all modes now, not only the agent).
5. **Fit to one page** (`web/src/latex/fit.js`), each step compiled in the browser (`engine.js` `compileSource`, one compile at a time) and stopped at one page: three layout levels (a marked block before `\begin{document}`: margins, line spread, then a 1pt smaller class font), then the AI shortens bullets (`POST /api/me/tailor` with `task: "shorten"`, `cut`; 40 a day per user), then the least relevant bullets are dropped (the last of the longest list; a job keeps two, other lists one; skills never).
6. Keyword score before → after.

### The reserved model

`groq::TAILOR_MODEL` = `openai/gpt-oss-120b` on Groq (the strongest model this server has on a free tier), `TAILOR_MODEL` replaces it. No other job may use it: `GROQ_MODEL` set to it falls back to the default for drafts and the match review, and the board check drops it (`board_check.rs` `MORE_MODELS` is now only GPT-OSS 20B). It gets `include_reasoning: false`, `reasoning_effort: low`, 4,096 output tokens and a 7,000-character job description, because Groq's free tier counts prompt + output limit against 8K tokens a minute. Gemini (`GEMINI_MODELS`) answers when it can't.

## Modes

Both modes change only the **text of bullets and the skills section**. Headings, employers, titles, dates, education and contact details are never sent as editable text, and the check below refuses any change to them.

- **Honest:** the same tech stack, reworded to match the job description's language and priorities. Skills are only reordered.
- **Aggressive** (changed 2026-12-09, the user's decision): rewrites the work in the **company's tech stack**: the job's keywords, the scouted GitHub stack and the writer's `stackMap`. Java work may become Go or TypeScript work. Due diligence: like for like, and a whole ecosystem moves together (Java + Spring Boot + Hibernate + JUnit + Maven → TypeScript + NestJS + Prisma + Jest + npm), so a tool never sits next to a language it can't be used with. Skills may also bring forward what your other materials show. The page says to be ready to talk about the moved technologies in interviews.
- Neither mode adds a number, metric, customer or "led/managed" claim, or changes employers, titles or dates. Honest never changes a technology.

\* The page says this under the modes: your work never changes in either mode (projects, roles, employers, dates, metrics and outcomes).

## The truth check ("nothing mismanaged")

`check()` in `web/src/latex/tailor.js` compares the tailored LaTeX with the source resume. Saving is refused, and the problems are listed, when any of these hold:

| Check | Refused when |
|---|---|
| Skeleton | Anything outside bullet and skills text changed (a heading, employer, title, date, layout). |
| Aggressive stack | A technology in a bullet that's neither in that job's bullets nor in `stack` (the job's keywords, the scouted technologies, the stack map's targets), or a tool next to the one language a bullet names that it can't be used with (`mismatches()`, `ECOSYSTEM` in `tailor.js`: "a Java service with Prisma"). UI frameworks (React, Vue) aren't checked; a bullet naming two languages isn't either. |
| One-page fit | Allowed: the fit block (`FIT_START` … `FIT_END`) and dropped bullets. `check()` compares without the block. |
| Bullets | A job's bullets mention a technology (Honest), number or metric (`40%`, `2M`, "millions"), ownership or seniority claim (`led`, `managed`, `architected`, `senior`), or other proper or code-like name (`Walmart`, `FooStream`) those bullets didn't have. Aliases count as the same technology: `Golang` for `Go`, `Postgres` for `PostgreSQL`. |
| Skills | A technology that isn't anywhere in the resume (Honest), or isn't in the resume, profile skills, other resumes or saved answers (Aggressive). |
| Bullets added | A list has more bullets than the source. |
| LaTeX | A command the source's bullets don't use (`\input`, `\write18`, …), or unmatched braces. |

**Keep the original text there** puts back the source's text in every list the check flagged. The apply agent does that automatically, then saves only if the check passes. The check runs on whatever is in the editor, including your own edits. A tailored resume can't be edited in the LaTeX editor afterwards: tailor again instead.

What it can't judge: ordinary words ("scalable", "high-throughput"). Read the result before you send it.

Tests: `test/resume-tailor.test.mjs` (Java→Python, PyTorch/JUnit/Terraform added, metrics changed, "led" added, employer and date edits, bullets added, Aggressive skills from evidence only, `\input`), and the server's `crates/api/tests/tailor.rs`.

## Keyword score and what changed

- **Job keywords on this resume:** the page scores the source resume and the tailored one on the job's keywords. They come from the server's resume match (`job.keywords` on `GET /api/me/jobs/{id}/match`): its skills, heaviest first, `mustHave` when the title, requirements or duties ask for them, else nice-to-have. Must-haves count double (`keywordScore()`). The score moves only with what the resume really says: a missing keyword is listed ("Not on this resume, so never added"), never added. If you have one, add it to your profile skills; Aggressive can then put it in your skills section.
- **What changed:** a before-and-after view of every list (one job's bullets, or the skills) the tailoring changed (`changes()`), with the check's flagged lists marked and **Keep the original here** for each one.

## How it compares with similar products

Researched 2026-12-09, from product docs and reviews:
- **Tsenta** (YC, auto-apply) has the same Off / Honest / Aggressive settings. Its docs say Aggressive "may stretch claims" and ask you to review every claim. Review means editing the whole resume or chatting with it, then "Approve & submit" or "Use original resume". There's no truth check, no keyword score, and no per-company reuse (each application gets its own tailoring).
- **Jobscan, Teal, Huntr** show a match rate (Jobscan suggests 75%+, Teal 80%+) and suggest missing keywords to add with one click. Huntr labels must-haves and nice-to-haves.

What this borrows, within the rules above:
- The Honest/Aggressive names, review before saving, and "use the original" (Keep the original, and the agent's fallback to the match's pick).
- A match score with must-have and nice-to-have labels, but missing keywords are only listed: adding them would be a claim the resume doesn't support.
- A before-and-after view of each change.

What it doesn't borrow: Aggressive stretching claims, and one-click keyword adding.

## The PDF

Compiled in the browser by the board's own LaTeX engine (`web/src/latex/engine.js`: Siglum, pinned and hash-checked), the same engine as the LaTeX editor. No TeX install or outside compile service is used. A base resume must have LaTeX source: one made in the editor, which can start from your profile (`fromProfile.js`).

## One resume per company

- Every tailored resume is saved as `Company - Role - YYYY-MM-DD HHMM` (title, and `.pdf` for the file name), at most 80 characters.
- One per company: `companyKey()` makes "Acme, Inc." and "ACME" one company. When the computer already has a tailored resume for the company, the page offers it (**Open it**) instead of making a new one, and the save refuses a second one. Delete it on the Resumes page to make a new one. A company whose resume is still on the server (from before the move) is offered as "move it on the Resumes page".
- Several roles at one company (queued or applied on the Queue page): the one resume has to fit all of them, so the mode is **Honest**, whatever was picked. The page and the server (`mode_for`) enforce it.
- Tailored resumes aren't resumes in your account, so they don't count against the 10 resumes, and the server's resume match never sees them. Autofill lists them as "Tailored for Company · on this computer" and picks the one for the page's company.

## Where to use it

- **Board:** a job's detail pane has a **Tailor: Honest / Aggressive** dropdown (each mode has an ⓘ; hover it to see what the mode does; the board remembers the last pick) and **Tailor resume**. That opens `/resumes/latex?tailor=<job id>&mode=<mode>&go=1`, which starts tailoring straight away: the panel shows the agent at work ("Tailoring…", its steps) and the LaTeX editor is covered by a scan until the tailored LaTeX is in it, then the page scrolls to it. `go` is dropped from the address so a reload doesn't spend another run. Then read the check → **Save to Tailored resumes** (on this computer). **Tailor a resume for this job** (under the match) opens the page without starting.
- **Board, Auto-apply (2026-12-21):** a job's **Auto-apply** button opens a step in the job pane (`components/ApplyFlow.jsx`) that asks which resume the application attaches, with a preview of the picked one (`components/ResumePreview.jsx`, the Resumes page's previews). The list (`components/ResumeOptions.jsx`, the tailor panel's own list) has the company's tailored resume first when this computer has one, then every resume with its match, the best first. **Auto-apply with "…"** queues the job with that resume as it is (or the tailored one). **Tailor it for this job** (with the Honest/Aggressive dropdown) opens `/resumes/latex?tailor=<job>&from=<resume>&mode=<mode>&go=1&apply=1`, which tailors that resume at once (a PDF that didn't come across whole asks first, as above). When it's done the preview shows every changed bullet and skills line **in green** (`diff.js` `highlightChanges`, a compile of its own; **As it will be sent** shows the clean PDF that's saved), and the panel asks **Is this the resume to send?**:
  - **Approve and auto-apply**: only once the check passed and the PDF is compiled. It's saved on this computer as **Save** does (folder, else this browser, plus the extension's copy), then the job is queued with it (`components/AutoApply.jsx` `useQueueWithResume`, `apply-choice.js`): for auto-apply on a system it's ready for, else for the apply agent. The server keeps only that the job uses the company's tailored resume (`resumeTailored`, migration 028), never the resume (R-J6). The filled application still comes back to the Queue page for approval before anything is sent (R-A1).
  - **Request changes**: a box for what should change. It's tailored again from the same resume with every request so far (`feedback`, the newest 5 of up to 500 characters each, in `POST /api/me/tailor`); the truth check runs on what comes back as on any run, so a request can't add what your resume doesn't support (R-J5). Repeat until you approve.
  - **Cancel** goes back to the job: nothing is saved or queued.
  - One per company still holds: when the company already has a tailored resume, the step offers it instead of tailoring a new one.
- **Resumes page:** the **Tailored resumes** section lists the ones on this computer with the company, roles, mode and where they are (your folder or this browser): Preview, Open, Download, Delete. It also has the folder controls and **Move to this computer** for ones still on the server.
- **Apply agent:** `agent/lib/tailor.js`.
  - `tailoredFor()` finds the company's tailored resume in the folder (`readFolder()`), hands it to the extension in the agent's browser and returns `local:<company key>`, which the fill attaches. An extension older than 1.30.0 can't take it: the match's pick is used and the note says why.
  - `withTailored()` makes it the match's pick, so the rules see the attached resume.
  - The Auto-apply page's **Tailor my resume for each company** dropdown writes `"tailor"` into `config.json`: **No tailoring** (`"off"`: every application gets the match's pick as it is, even when the company has a tailored resume), **Ask me** (`"ask"`), **Honest** or **Aggressive**. `""` (older configs) uses tailored resumes that exist and makes none.
  - `"ask"`: a company without a tailored resume stops once, before the fill, as **Needs you** with a link to `/resumes/latex?tailor=<job>` (Queue page and Telegram) and the folder to save it into. **Try again** then uses the tailored resume if you saved one there, else your resume as it is. Asked queue items are kept in `tailor-asked.json` in the agent's folder.
  - With `"tailor": "honest"` or `"aggressive"` in `config.json`, a company without one gets one first: the agent opens `/resumes/latex?tailor=<job>&auto=<mode>` in its own browser. The board must be signed in there once. The page tailors, undoes anything flagged, compiles and saves (in that browser's storage: no one is there to pick a folder), leaves the PDF on `window.__jobTailored` (`{ entry, pdf }`, base64) and reports on `<html data-tailor-state>` (`saved`, `reused`, `refused`, `error`). The agent takes the PDF and writes it and its record into the folder (`writeToFolder()`).
  - When nothing passes, the agent uses the match's pick and says why in the result's note.
  - What you picked on the board's Auto-apply step comes first, whatever `"tailor"` says (`boardChoice()`, from the queue item's `resumeId` and `resumeTailored`): a resume as it is is attached as it is (no folder lookup, nothing made); the tailored resume you approved must be in the folder, and when it isn't (or the extension won't take it) the job stops as **Needs you** saying so, instead of going out with another resume.

## What is sent where

- **Nothing tailored is stored on the server.** The tailored resume stays on the computer (above). The server only passes the text below to the AI and keeps nothing of the answer.
- **To the AI** (`POST /api/me/tailor`, Groq then Gemini, like drafts): the job's company, title and description; your other role titles at that company; your resume's bullet and skills text; in Aggressive mode the names of technologies found in your other materials; and the changes you asked for in words on the Auto-apply step (`requests` in the prompt; the rules say they never override the truth rules). Your contact details, other resumes' text and saved answers are not sent.
- **Company research** (`drafts::research_company`) is company-level: the company's own careers board, else a Google-grounded search with the company's name, careers site and job title. Aggressive also runs the GitHub scouts above (public org repos and public members' own repos; counts per technology only).
- `GET /api/me/tailor/evidence` returns your own profile skills, other resumes' text and saved answers to your own browser, for the check. It sends nothing anywhere.
- Limits: 20 tailoring runs per user per day (owners unlimited). Runs count against the drafts' server-wide daily AI cap (`DRAFTS_PER_DAY`). Saves are on the computer, so they have no server limit.

## Files

| File | What it does |
|---|---|
| `web/src/latex/tailor.js` | Units (what may change), `apply`, `check`, `restore`, `keywordScore`, `changes`, `companyKey`, `tailoredName`, `tailorPlan`, `bringable`, `mismatches`, the fit block (`stripFit`, `withFitBlock`). Plain module, tested with `node --test`. |
| `web/src/latex/jake.js`, `web/src/latex/fit.js` | Jake's Resume, the reader and writer every format shares (`readResume`, `writeResume`, `convert`) and `toJake()`; the one-page fit. Tested in `test/tailor-engine.test.mjs`. |
| `web/src/latex/formats.js` | The formats offered (Jake's, Modern, Classic, Compact), `formatOf`, `toFormat`. Tested in `test/tailor-formats.test.mjs`. |
| `web/src/latex/fromPdf.js`, `web/src/resume-latex.js` | A resume PDF read into LaTeX in the browser; any resume as LaTeX. Tested in `test/latex-from-pdf.test.mjs`. |
| `web/src/components/TailorEngine.jsx` | The run's progress inside the panel (steps, what's happening and for how long, score), and the kept choices (`savedChoice`, `saveChoice`). |
| `web/src/latex/diff.js` | The line diff and changed words the editor marks (`changedSpans`), and the writer's answer split into one step per part. Tested in `test/tailor-live.test.mjs`. |
| `crates/api/src/stack_scout.rs` | The GitHub sub-agents. |
| `web/src/components/TailorPanel.jsx` | The panel on `/resumes/latex?tailor=`, including `&auto=` for the agent and `&apply=1` (Approve / Request changes) for the board's Auto-apply step. |
| `web/src/components/ApplyFlow.jsx`, `ResumeOptions.jsx`, `ResumePreview.jsx`, `web/src/apply-choice.js` | The board's Auto-apply step: which resume, with its preview; the shared resume list and previews; the pure rules (what can be picked, the queue requests, the tailor link, change requests). Tested in `test/web-apply-choice.test.mjs`. |
| `web/src/tailored-local.js` | Where tailored resumes are kept: the folder, this browser's storage, the extension's copy. Tested in `test/tailored-local.test.mjs`. |
| `extension/tailored-local.js`, `extension/board-version.js` | The extension's copy for Autofill, and the board page's way to it. Tested in `test/extension-tailored-local.test.mjs`. |
| `web/src/pages/LatexEditor.jsx`, `Resumes.jsx`, `components/JobDetail.jsx` | Tailor mode in the editor (live changes, their marks, read-only while it runs), the collection, the board's link. |
| `crates/api/src/tailor.rs` | `GET /api/me/tailor/evidence`, `POST /api/me/tailor`, and `GET /api/me/tailored` (the ones still on the server, to move). |
| `crates/db/src/tailored.rs`, `migrations/018_tailored_resumes.sql` | The `tailored_resumes` table: only what was saved before the move. |
| `agent/lib/tailor.js` | The agent's side (above). Tested in `test/agent-tailor.test.mjs`. |
