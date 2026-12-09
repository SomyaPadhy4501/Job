# Apply agent (MCP server for Claude Code)

`jobboard-agent` lets a Claude Code session:
- search the job board;
- score jobs against your resumes;
- work your apply queue;
- fill applications with the Job Board extension, in a Chrome window of its own.

It submits an application **only when every auto-submit rule passes** (below), only in `submit` mode, and only after you approve the run in chat. Every other application is left filled in its tab and marked `prepared` or `needs_you` on the board's Queue page.

It works on Windows, macOS and Linux with Node 20+. It's separate from `bridge/`, the macOS-only resume tailoring bridge.

## Set up (once)

Most people should follow the **Auto-apply** page on the board (`/auto-apply`). It has a download of this folder, copy-paste commands with your token filled in, and Windows and Mac versions. The steps below are the same, from a checkout of the repo.

1. **Server:** apply `migrations/015_agent_submit.sql` with the migrate workflow, then deploy. Optional: set `AGENT_SUBMITS_PER_DAY` on Vercel. The default is 10, and `0` turns auto-submit off on the server.
2. **Agent token:** on the board, open **Queue → Apply agent → Create agent token**. The token can only reach `/api/agent/*`: your queue and job matches. It can't read your profile or reach the extension's routes.
3. **Config:** copy `config.example.json` to `%USERPROFILE%\.jobboard-agent\config.json` (on macOS or Linux, `~/.jobboard-agent/config.json`) and paste the token in. Keep `"mode": "dry_run"` until you trust its decisions.
4. **Install and register:**
   ```powershell
   cd agent; npm install
   ```
   ```powershell
   claude mcp add --scope user jobboard-agent -- node "C:\Users\aryan\Desktop\Job\agent\mcp.js"
   ```
   The browser is Playwright's Chromium, from the scraper's install. If it's missing, run `cd scraper; npx playwright install chromium`.
5. **First run:** in Claude Code, ask it to run `agent_status` with `start_browser: true`. A Chromium window opens with the extension loaded from `extension/`.
   - In that window, open the extension's side panel and connect it with an autofill token from the board's Settings.
   - Sign in to any job sites you use.
   - The window keeps its own profile in `%USERPROFILE%\.jobboard-agent\chrome-profile`, so you do this once.

To use installed Google Chrome instead, set `"browser": "chrome"`. Recent Chrome ignores `--load-extension`, so you load `extension/` yourself, once, in the agent's profile: `chrome://extensions` → Developer mode → Load unpacked.

## Use

Pick the prompt **`/mcp__jobboard-agent__apply_from_queue`** in Claude Code, or say "work my apply queue". The flow:

1. `queue_list`. Add jobs first with `search_jobs`, `match_job` and `queue_add` if you like.
2. For each job:
   1. `match_job`: the server's score, plus the job and resume text.
   2. `review_job`: Claude's own read, `strong` / `ok` / `weak`, with every concern listed.
3. `open_application` → `fill_application`. The extension fills from your profile, with no AI drafts.
4. `decide_submit` runs the rules.
   - **SUBMIT:** Claude lists these jobs for you and waits for your yes, then runs `submit_application { confirm: true }` for each.
   - **WOULD SUBMIT** (dry run) or **prepared:** marked `prepared` with a note. You review and submit in the tab.
   - **needs_you:** marked with exactly what's missing.

## Auto-submit rules (`lib/rules.js`)

All of these must hold:

- **The match is strong.**
  - The server's best resume scores at least `minScore` (75), the pick isn't weak, and the posting has a description.
  - The fit checks (sponsorship, restrictions, years) have no block. They have no warning either, except kinds you list in `allowWarnings`.
  - Claude's read is `strong` with no concerns.
- **The page is simple.**
  - The system is one of `submitAts` (Greenhouse, Lever, Ashby).
  - It's one page with exactly one submit button.
  - There's no CAPTCHA and no password or account box.
- **The fill is complete.**
  - Every required field was filled from your profile or saved answers, and the resume is attached (the match's pick).
  - Nothing is under "Needs you", and no answer was written by AI or typed by Claude.
  - Nothing of a kind only you decide is filled (acknowledgements, custom questions).
- **The limits allow it.**
  - The queue item is open.
  - The server's daily cap isn't used up (`submitsLeft`), and this run is under `maxSubmitsPerRun`.
  - `submit_application` re-checks the page before it presses anything.

On submit, the server records `submitted_by_agent` first, which uses up the cap. If the page doesn't confirm within 30 seconds (thank-you text or a confirmation page), the item moves to `needs_you` with what was seen.

The agent never solves CAPTCHAs, never types passwords and never creates accounts. Workday sign-in stays with the extension's saved login, and anything else is left to you.

## Pacing

Every request to the live site waits at least 30 seconds after the previous one, because Vercel's firewall blocks bursts from one address. Board reads are cached for 5 minutes. A loopback portal (`http://localhost:4100`) isn't paced. A run is slow on purpose: about a minute or two per job.

## Files

| File | What it does |
|---|---|
| `mcp.js` | The MCP server: its tools, the `apply_from_queue` prompt, and the submit gate. |
| `lib/rules.js` | The auto-submit decision. Pure, tested in `test/agent-rules.test.mjs`. |
| `lib/portal.js` | Board and agent API client, paced and cached. |
| `lib/chrome.js` | The agent browser: opens pages, calls the extension's `agentFill`, reads the page, presses Submit. |
| `lib/config.js` | Config file and environment overrides. |
| `test/e2e.live.mjs` | Opt-in, `node agent/test/e2e.live.mjs`: real Chromium and the extension on a fake Greenhouse page with a stub portal. It submits only to the fake page. |

The extension side is `extension/agent-bridge.js`, the worker functions `agentFill` and `agentStatus`, plus `autofill:agentFill` in `extension/autofill.js`. Only a program that already controls the browser can call them, so no web page can reach them.

## Logs

`%USERPROFILE%\.jobboard-agent\agent.log` gets one line per request (method, path, status), plus browser starts and submits. It never logs tokens or page content.
