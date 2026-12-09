# Resume tailoring (Honest and Aggressive)

A resume tailored to one job, saved in the account's **Tailored resumes** collection and used by the apply agent. It works on Windows, macOS and Linux, unlike the macOS-only `bridge/` (which runs a local Claude Code skill). Routine tailoring costs nothing: it uses the server's free Gemini and Groq keys, the same ones as AI answer drafts. The PDF is compiled in the browser by the LaTeX editor's engine.

## Modes

Both modes change only the **text of bullets and the skills section**. Headings, employers, titles, dates, education and contact details are never sent as editable text, and the check below refuses any change to them.

- **Honest:** the same tech stack, reworded to match the job description's language and priorities. Skills are only reordered.
- **Aggressive:** as targeted as possible while staying true. Each bullet leads with the overlap and mirrors the job's terms for work it already describes, and bullets are reordered by relevance. The skills section may bring forward technologies you really have: from your profile skills, your other resumes and your saved answers.
- Neither mode ever swaps a technology (Java never becomes Python) or adds a tool, number, metric, customer or "led/managed" claim a bullet doesn't already make. A technology from your other materials only goes into the skills section, never into a bullet.

\* The page says this under the modes: your work never changes in either mode (projects, roles, employers, dates, metrics and outcomes).

## The truth check ("nothing mismanaged")

`check()` in `web/src/latex/tailor.js` compares the tailored LaTeX with the source resume. Saving is refused, and the problems are listed, when any of these hold:

| Check | Refused when |
|---|---|
| Skeleton | Anything outside bullet and skills text changed (a heading, employer, title, date, layout). |
| Bullets | A job's bullets mention a technology, number or metric (`40%`, `2M`, "millions"), ownership or seniority claim (`led`, `managed`, `architected`, `senior`), or other proper or code-like name (`Walmart`, `FooStream`) those bullets didn't have. Aliases count as the same technology: `Golang` for `Go`, `Postgres` for `PostgreSQL`. |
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
- One per company: `companyKey()` makes "Acme, Inc." and "ACME" one company. When the company already has a tailored resume, the page offers it instead of making a new one, and the server refuses a second one (unique key `tailored_resumes_one_per_company`). Delete it on the Resumes page to make a new one.
- Several roles at one company (queued or applied on the Queue page): the one resume has to fit all of them, so the mode is **Honest**, whatever was picked. The page, the server (`mode_for`) and the save all enforce it.
- Tailored resumes have their own limit (50) and don't count against the 10 resumes. The server's resume match and the extension's resume ranking leave them out, so a company's resume is never picked for another company's job.

## Where to use it

- **Board:** a job's detail pane has a **Tailor: Honest / Aggressive** dropdown (each mode has an ⓘ; hover it to see what the mode does; the board remembers the last pick) and **Tailor resume**. That opens `/resumes/latex?tailor=<job id>&mode=<mode>&go=1`, which starts tailoring straight away: the panel shows the agent at work ("Tailoring…", its steps) and the LaTeX editor is covered by a scan until the tailored LaTeX is in it, then the page scrolls to it. `go` is dropped from the address so a reload doesn't spend another run. Then read the check → **Save to Tailored resumes**. **Tailor a resume for this job** (under the match) opens the page without starting.
- **Resumes page:** the **Tailored resumes** section lists them with the company, roles and mode.
- **Apply agent:** `agent/lib/tailor.js`.
  - `tailoredFor()` returns the company's tailored resume, keeps a copy in `%USERPROFILE%\.jobboard-agent\Tailored resumes\`, and the fill attaches it.
  - `withTailored()` makes it the match's pick, so the rules see the attached resume.
  - The Auto-apply page's **Tailor my resume for each company** dropdown writes `"tailor"` into `config.json`: **No tailoring** (`"off"`: every application gets the match's pick as it is, even when the company has a tailored resume), **Ask me** (`"ask"`), **Honest** or **Aggressive**. `""` (older configs) uses tailored resumes that exist and makes none.
  - `"ask"`: a company without a tailored resume stops once, before the fill, as **Needs you** with a link to `/resumes/latex?tailor=<job>` (Queue page and Telegram). **Try again** then uses the tailored resume if you saved one, else your resume as it is. Asked queue items are kept in `tailor-asked.json` in the agent's folder.
  - With `"tailor": "honest"` or `"aggressive"` in `config.json`, a company without one gets one first: the agent opens `/resumes/latex?tailor=<job>&auto=<mode>` in its own browser. The board must be signed in there once. The page tailors, undoes anything flagged, compiles and saves, then reports on `<html data-tailor-state>` (`saved`, `reused`, `refused`, `error`).
  - When nothing passes, the agent uses the match's pick and says why in the result's note.

## What is sent where

- **To the AI** (`POST /api/me/tailor`, Groq then Gemini, like drafts): the job's company, title and description; your other role titles at that company; your resume's bullet and skills text; and in Aggressive mode the names of technologies found in your other materials. Your contact details, other resumes' text and saved answers are not sent.
- **Company research** (`drafts::research_company`) is company-level only: the company's own careers board, else a Google-grounded search with the company's name, careers site and job title. Nobody at the company is looked up.
- `GET /api/me/tailor/evidence` returns your own profile skills, other resumes' text and saved answers to your own browser, for the check. It sends nothing anywhere.
- Limits: 20 tailoring runs and 20 tailored saves per user per day (owners unlimited for runs). Runs count against the drafts' server-wide daily AI cap (`DRAFTS_PER_DAY`).

## Files

| File | What it does |
|---|---|
| `web/src/latex/tailor.js` | Units (what may change), `apply`, `check`, `restore`, `keywordScore`, `changes`, `companyKey`, `tailoredName`, `tailorPlan`, `bringable`. Plain module, tested with `node --test`. |
| `web/src/components/TailorPanel.jsx` | The panel on `/resumes/latex?tailor=`, including `&auto=` for the agent. |
| `web/src/pages/LatexEditor.jsx`, `Resumes.jsx`, `components/JobDetail.jsx` | Tailor mode in the editor, the collection, the board's link. |
| `crates/api/src/tailor.rs` | `GET /api/me/tailor/evidence`, `POST /api/me/tailor`, `GET`/`POST /api/me/tailored`, `GET /api/agent/tailored[?company=]`, `GET /api/agent/tailored/{id}/file`. |
| `crates/db/src/tailored.rs`, `migrations/018_tailored_resumes.sql` | The `tailored_resumes` table. Apply the migration before deploying. |
| `agent/lib/tailor.js` | The agent's side (above). Tested in `test/agent-tailor.test.mjs`. |
