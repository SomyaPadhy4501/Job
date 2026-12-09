# Apply agent

The apply agent works your apply queue on your own computer.

- **`npm run watch`**: the background runner (`run.js`). Every couple of minutes it looks at the queue and works each new `queued` item from start to finish. No Claude and no tokens are involved.
- **Claude Code tools** (`mcp.js`, optional): the same work from a chat, for when you'd rather answer its questions there.

For each job it:

1. Gets the server's resume match, and the company's tailored resume if there is one (with `tailor` set, it makes one first; see [docs/resume-tailoring.md](../docs/resume-tailoring.md)).
2. Opens the application itself, not just the posting, in a Chromium window of its own with the Job Board extension.
3. Gets through any sign-in. With `accounts` on, the extension uses the job-site login saved on the board to sign in or create the account, and fills emailed codes from Gmail.
4. Fills every page with the extension, up to the page with Submit.
5. Checks the auto-submit rules, then either submits or marks the queue `prepared` or `needs_you`, with a note and the open questions.

The server sends each outcome to your linked Telegram chat. For `needs_you` it lists the questions, each with an Answer button. Your answer goes into your answer bank, the item goes back to `queued`, and the runner fills it again.

**The agent's form (Queue page).** Every `needs_you` job has its form open under it (`web/src/components/NeedsForm.jsx`): a box for each open question (a dropdown when the page gave options), and, for a sign-in it couldn't do, a choice between *I'll sign in myself* (the agent opens the job, tells you on Telegram, and waits 15 minutes while you sign in in its window) and *Try my job-site login again* (with an optional new password). **Send to the agent** saves the answers to your answer bank and the password to the Autofill page, and puts the job back in the queue with your choices as a tag in its note (`[form: signin=self; submit=yes]`). With **Submit it for me** ticked, the background runner may submit that one job even in `dry_run`, and its score, fit warnings and "only you decide" answers don't hold it back. Every safety check still does.

**What it learns (`lib/lessons.js`, `lessons.json`).** Per job site (e.g. `hpe.wd5.myworkdayjobs.com`, shared by every job at that company):
- A failed sign-in, with what the site said. It isn't tried again the same way, on that job or any other there, until you answer its form. Repeating a wrong password is how accounts get locked.
- A direct application link that showed no form: next time it starts from the posting.
- A sign-in that worked, and the last problem it saw there.

It submits only when **every rule passes** (below) and `mode` is `submit`. In Claude Code it also needs your yes in the chat. Every other application is left filled in its own tab.

It runs on Windows, macOS and Linux with Node 20+. It's separate from `bridge/`, the macOS-only tailoring bridge.

**While your computer is off**, Muse (Meta's cloud agent) can take over the queue through the board's MCP server. It only fills, and never takes a job this runner holds: the runner claims each job before it starts (`POST /api/agent/queue/{id}/claim`) and skips one Muse is filling. Set it up on the Auto-apply page; see `docs/agent-apply.md`.

## Set up (once)

Most people should follow the board's **Auto-apply** page (`/auto-apply`). It has the download, and copy-paste commands with your token filled in.

1. **Agent token:** create one on the Auto-apply page. It can only reach `/api/agent/*`, which covers your queue, matches, statuses, Telegram notices and your **Tailored resumes** (their list and PDFs, kept in `%USERPROFILE%\.jobboard-agent\Tailored resumes\`). It can't read your profile, answers or other resume files.
2. **Config:** `%USERPROFILE%\.jobboard-agent\config.json` (on macOS or Linux, `~/.jobboard-agent/config.json`). See `config.example.json`. Keep `"mode": "dry_run"` until you trust its decisions.
3. **Install:** `npm install`, then `npm run setup` to download the agent's Chromium.
4. **Start:** `npm run watch`. When there's work, the agent's window opens.
   - The first time, connect the extension in that window: open its side panel and paste an autofill token from the board's Autofill page.
   - The window keeps its own profile in `%USERPROFILE%\.jobboard-agent\chrome-profile`.
5. **Optional:**
   - `npm run startup:on` starts the runner when you sign in. `startup:off` undoes it. On Windows this is a `.cmd` in your Startup folder; on a Mac, a LaunchAgent.
   - In Claude Code: `claude mcp add --scope user jobboard-agent -- node "<this folder>\mcp.js"`.

The extension is found in `../extension` (the repo) or `../job-board-extension` (the downloads), including the nested folder that Windows "Extract All" makes. Set `extensionDir` to use another folder.

## Config

| Key | Default | Meaning |
|---|---|---|
| `mode` | `dry_run` | `submit` lets it press Submit when every rule passes. |
| `accounts` | `false` | Lets the extension sign in and create accounts on job sites with your saved job-site login. Off: those jobs come back as `needs_you`. |
| `minScore` | 75 | The server's resume score a job needs. |
| `submitAts` | greenhouse, lever, ashby, workday, smartrecruiters, workable | The systems it may submit on. `"*"` means any. |
| `allowWarnings` | `[]` | Match-check kinds whose warning still counts as fine, e.g. `["years"]`. |
| `maxSubmitsPerRun` | 5 | The most submissions in one pass. The server also caps the day (`AGENT_SUBMITS_PER_DAY`, 10). |
| `watchIntervalMs` | 120000 | How often the runner looks at the queue. |
| `idleCloseMs` | 600000 | When it closes an idle browser. It never closes one that has a filled form waiting in a tab. |
| `maxPerPass` | 10 | The most items in one pass. |
| `tailor` | `""` | `honest` or `aggressive`: a company with no tailored resume gets one before the fill. The agent opens the board's tailoring page in its window (sign in to the board there once); the page saves only what passes the truth check. `""`: use tailored resumes that exist, never make one. |

## Claude Code tools

These are lean on purpose: each returns one line per job, and the last results are kept in `results.json`, so looking at the queue again costs nothing.

| Tool | What it does |
|---|---|
| `agent_status` | Shows the mode, accounts, queue counts, whether the runner is running, and whether the extension is connected. |
| `search_jobs`, `queue_add` | Find board jobs and queue them. |
| `queue_list` | Lists open items with the agent's last result for each. |
| `run_queue` | Works queued items end to end and returns one line each. `accounts: true` only after you said yes in chat. It never submits. |
| `answer_field` → `continue_item` | Types an answer you gave into the open tab, then carries on to the Submit page. A job with typed answers is never auto-submitted. |
| `submit_ready` | Submits items `run_queue` returned as `ready_to_submit`, after your yes (`confirm: true`). |
| `inspect_page` | Shows a tab's fields, for when something is stuck. |

The prompt `apply_from_queue` walks through all of this.

## How it reaches the form (`lib/chrome.js`, `lib/rules.js`)

- **Direct links:**
  - Workday: `…/apply/applyManually`.
  - Lever: `/apply`.
  - Ashby: `/application`.
  - Workable: `/apply/`.
  - Jobvite: `/apply`.
  - Oracle Recruiting: `/apply/email`.
  - Pinpoint and Teamtailor: `/applications/new`.
  - Recruitee: `/c/new`.
  - Breezy: `/apply`.

  If a direct link shows no form, it goes back to the posting.
- **Everything else** (company careers sites, Getro, Amazon, IBM, Phenom and Jibe sites, GitHub listings):
  - it declines non-essential cookies;
  - it presses the posting's Apply control (Workday: Apply, then Apply Manually), follows a form that opens in a new tab, and repeats up to 5 hops.
- **Sign-in steps:**
  - Workday's panel, password boxes, email-first logins (iCIMS and others) and emailed-code boxes all count as sign-in steps.
  - With `accounts` on, the run approves the application's host, plus any application system or same-site host it moves to (`agent-bridge.js` `agentAccounts`). The extension then acts on its own: `autofill-login.js` for Workday, `autofill-account.js` elsewhere.
  - It signs in once. When that fails, it creates the account once, ticking only the boxes the sign-up form requires. When creating fails, it signs in once more.
  - It makes at most 3 attempts per company every 10 minutes, and no retry after a failure until the password changes.
  - It never touches Apple ID, Google, Microsoft, LinkedIn, Amazon, Indeed or GitHub sign-in, or a CAPTCHA.
  - Gmail fills the code, and the agent presses the one Verify or Continue button.
- **Pages:** it fills, then presses Next, Continue or Save and Continue when nothing required is left open.
  - It stops at a Submit button, at open required fields (they become the questions), at validation errors, or after 10 pages.
  - Pages with nothing to fill, like Workday's Review, are just stepped through.
- **It notices:**
  - "already applied" and closed postings;
  - a minimized window, which it restores, because the sign-in helpers act only on a page you could see;
  - Greenhouse's emailed security code after Submit, which the extension fills before Submit is pressed again.

## Auto-submit rules (`lib/rules.js`)

All of these must hold:

- **The match:**
  - The server's best resume scores at least `minScore`, the pick isn't weak, and the posting has a description.
  - The fit checks (sponsorship, restrictions, years) have no block, and no warning except kinds in `allowWarnings`.
  - Claude's own read of each job was dropped at the owner's request (2026-12-09). The server match decides fit.
- **The page:**
  - The system is in `submitAts`.
  - A multi-page application counts only when the agent went through every page itself to the Submit page.
  - There's exactly one submit button and no CAPTCHA.
- **The fill:**
  - Every required field was filled from your profile or saved answers, and the picked resume is attached.
  - Nothing is under "Needs you", and no answer was written by AI or typed by hand.
  - Nothing of a kind only you decide is filled (acknowledgements, custom questions).
- **The limits:**
  - The item is open.
  - The server's daily cap isn't used up, and this pass is under `maxSubmitsPerRun`.

On submit, the server records `submitted_by_agent` first, which uses up the cap. If the page doesn't confirm within 30 s (thank-you text or a confirmation page), the item moves to `needs_you`.

## One browser driver at a time

The runner and the MCP server share the agent's profile. `browser.lock` (in the agent's home) says which one has it. The other one says so instead of opening a second window. Each queue item gets its own tab. Tabs that are filled and waiting stay open, up to 12.

## Pacing

Every request to the live site waits at least 30 s after the previous one, because Vercel's firewall blocks bursts. Board reads are cached for 5 minutes. A loopback portal isn't paced. Each job needs about two site calls, which the browser work covers anyway.

## Files

| File | What it does |
|---|---|
| `run.js` | The background runner (`npm run watch`; `--once` makes one pass). |
| `mcp.js` | The Claude Code tools and the `apply_from_queue` prompt. |
| `lib/pipeline.js` | One item end to end. It keeps `results.json`. |
| `lib/chrome.js` | The agent browser: tabs, the lock, the path to the form, sign-in waits, the page loop, Submit. |
| `lib/rules.js` | The auto-submit decision and direct application links. Pure, tested in `test/agent-rules.test.mjs`. |
| `lib/portal.js` | The board and agent API client, paced and cached. |
| `lib/lessons.js` | What it learned per site (`lessons.json`), and your form answers read from the item's note. Tested in `test/agent-lessons.test.mjs`. |
| `lib/tailor.js` | The company's tailored resume: find it, keep a local copy, or have the board make one. Tested in `test/agent-tailor.test.mjs`. |
| `lib/config.js` | Config file and environment overrides. |
| `startup.js` | `startup:on` / `startup:off`. |
| `checks/e2e.mjs` | Opt-in, `node agent/checks/e2e.mjs`. Real Chromium and the extension, on fake pages, with a temporary home. |

The `checks/e2e.mjs` cases are:

1. Greenhouse, submitted.
2. A required question, needs_you with the question.
3. Workday-like: signed in by the extension, 3 pages, submitted.
4. Accounts off: needs_you.
5. A careers page whose Apply opens a new tab.
6. A closed posting.
7. An iCIMS-style email-first login.
8. A new Workday company, where the account is created.

The extension side is `extension/agent-bridge.js`: the worker functions `agentFill`, `agentProbe`, `agentAccounts` and `agentStatus`. Only a program that already controls the browser can call them. Content scripts can only ask "is this page approved?" (`autofill:agentAccounts`).

## Logs

`%USERPROFILE%\.jobboard-agent\agent.log` gets one line per request (method, path, status), plus browser starts, item outcomes and submits. It never logs tokens, passwords or page content.
