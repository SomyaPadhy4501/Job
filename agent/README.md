# Apply agent

The apply agent works your apply queue on your own computer.

### Visual navigation on unfamiliar sites

With `assist` enabled, the runner can ask the board's Gemini helper to open an application form, dismiss an obstructing dialog or advance to another section when normal navigation has no match. The helper receives a screenshot and visible control names. Screenshots can contain application details. Password and code screens are excluded, and the navigation request uses the site's origin without query parameters.

The browser checks the proposed control again after the reply. It stops at duplicate or changed buttons, forbidden actions and challenges. Only verified navigation labels and a fingerprint of the job, page and controls are saved as routes in the local lessons file. During an approved send, the runner can reuse a verified route but cannot ask the model to pick a new one. Your Queue approval and the existing answer checks are still required.

The agent runs without a window by default (`headless`), so it never takes over your screen. What needs a person comes to Needs you instead: a sign-in only you can do, an Apple ID or Google sign-in, and bot checks. Sites with bot checks (Cloudflare, DataDome) often refuse a browser without a window, and the agent never tries to get past them. Every application starts without a window. When a site shows a security check, the agent opens that one application again in an ordinary window (not on a computer without a screen, and not while auto-apply is working in this browser). If the window shows the check too, it tells you on Telegram and waits 5 minutes while you answer it there, then carries on; otherwise the job comes to you. The window goes away once that application is filled or sent, or when the next one begins. Set `headless` to `false` for a window you can watch and sign in through.

**`npm run watch`** starts the background runner (`run.js`). Every couple of minutes it looks at the queue and works each new `queued` item from start to finish. No Claude and no tokens are involved. (The Claude Code tools, `mcp.js`, were removed in 1.7.0: the runner and the extension's auto-apply are the only fillers.)

For each job it:

1. Gets the server's resume match, and the company's tailored resume from the board if there is one (with `tailor` set, it makes one first and the board keeps it; see [docs/resume-tailoring.md](../docs/resume-tailoring.md)). The resume you picked with the board's Auto-apply button comes first (1.9.2 or later): one of your resumes as it is, or the tailored one you approved, which must be on the board; without it the job stops as Needs you instead of going out with another resume.
2. Opens the application itself, not just the posting, in a Chromium window of its own with the Job Board extension.
3. Gets through any sign-in. With `accounts` on, the extension uses the job-site login saved on the board to sign in or create the account, and fills emailed codes from Gmail.
4. Fills every page with the extension (AI drafts for open questions), up to the page with Submit, which it never presses then.
5. Sends the whole application to the board's Queue page ("Approval needed"), or marks the job `needs_you` with a note and the open questions.
6. Once you've read it there, changed any answer and pressed **Submit**, it opens the application again, has the extension type exactly what you approved and check every field page by page, and only then presses Next, and Submit on the last page.

The server sends each outcome to your linked Telegram chat. For `needs_you` it lists the questions, each with an Answer button. Your answer goes into your answer bank, the item goes back to `queued`, and the runner fills it again.

**The agent's form (Queue page).** Every `needs_you` job has its form open under it (`web/src/components/NeedsForm.jsx`): a box for each open question (a dropdown when the page gave options), and, for a sign-in it couldn't do, a choice between *I'll sign in myself* (the agent opens the job, tells you on Telegram, and waits 15 minutes while you sign in in its window) and *Try my job-site login again* (with an optional new password). **Send to the agent** saves the answers to your answer bank and the password to the Autofill page, and puts the job back in the queue with your choices as a tag in its note (`[form: signin=self]`). Once it's filled, the whole application comes back to the Queue page for your approval.

**What it learns (`lib/lessons.js`, `lessons.json`).** Per job site (e.g. `hpe.wd5.myworkdayjobs.com`, shared by every job at that company):
- A failed sign-in, with what the site said. It isn't tried again the same way, on that job or any other there, until you answer its form. Repeating a wrong password is how accounts get locked. A sign-in that stopped because the board didn't answer (timed out, unreachable, key turned off) while the site said nothing isn't one: no password was refused, so the next job tries again (since agent 1.6.3 and 1.7.1, which also let go of such a hold kept by an older agent). Since 1.9.3 the same goes for the extension's brake (a few sign-ins per company in 10 minutes, refused before the site sees a password) and for a site that only wants the account's email verified: verify it, press Send to the agent, and it goes on. *Try my job-site login again* also starts that site's sign-in count over in the extension, once per reply, as auto-apply's Retry does. On a sign-in stop the Queue card shows no bare *Try again*: its form sends your choice.
- A direct application link that showed no form: next time it starts from the posting.
- A sign-in that worked, and the last problem it saw there.

It sends nothing you haven't approved on the Queue page (owner's call, 2026-12-10).

It runs on Windows, macOS and Linux with Node 20+. It's separate from `bridge/`, the macOS-only tailoring bridge.

## Set up (once)

Most people should follow the board's **Auto-apply** page (`/auto-apply`). It has the download, and a copy-paste settings command with your keys filled in.

1. **Connect the agent:** one button on the Auto-apply page makes its two keys: `agentToken` (reaches only `/api/agent/*`: your queue, matches, statuses, Telegram notices and your tailored resumes; it can't read your profile, answers or uploaded resumes) and `extensionToken` (an autofill key for the extension in the agent's own browser, which the agent connects by itself, 1.6.0+). Pressing it again makes new keys and turns the old ones off. Tailored resumes are kept on the board: the agent downloads the one for a company when it needs it, and keeps a copy in `~/.jobboard-agent/tailored-cache`.
2. **Config:** `%USERPROFILE%\.jobboard-agent\config.json` (on macOS or Linux, `~/.jobboard-agent/config.json`). See `config.example.json`.
3. **Install:** `npm install`, then `npm run setup` to download the agent's Chromium.
4. **Start:** `npm run watch`. It works in the background with no window (`headless`).
   - Its extension connects with `extensionToken`; nothing to paste. (Without one, set `headless` to `false` and press **Connect to the job board** in its side panel.)
   - The browser keeps its own profile in `%USERPROFILE%\.jobboard-agent\chrome-profile`.
5. **Optional:**
   - `npm run startup:on` starts the runner when you sign in. `startup:off` undoes it. On Windows this is a `.cmd` in your Startup folder; on a Mac, a LaunchAgent; on Linux, a systemd user service (`~/.config/systemd/user/jobboard-agent.service`), started at once and restarted a minute after a crash (`systemctl --user status jobboard-agent`, `journalctl --user -u jobboard-agent`). On a server or VM, `sudo loginctl enable-linger <you>` keeps it running with nobody logged in; startup:on prints that line when it's needed.

**Linux, a server or a cloud VM.** The install command works there too (Ubuntu or Debian, x64 or Arm, Node 20+). With no browser on the machine it prints the Connect address for your phone. The agent's Chromium needs some system libraries once: run as root, the installer installs them (Playwright's `install-deps`); otherwise it prints the one `sudo` command to run first.

**When it looks (1.8.0).** With nothing to do, the runner asks for your queue at the board's shared times (hourly by default), so one wake of the board's free database serves every user's runner; a job you queue starts at the next one (the Queue page shows when). While something is on the move it looks every 30 s: auto-apply jobs in its browser, or an application waiting for your approval or answer for under 10 minutes, so an approval made then is sent at once. `--window <minutes>` is for a platform that starts it on a schedule: it works the queue, watches what it filled for your approval, and exits when nothing moves or the time is up. See docs/agent-apply.md, "When the agent looks".

**Continuing after a question (1.5.8).** Leave the application tab open. Answer on Queue and choose **Send to the agent**, or reply through Telegram. When the job returns to the PC agent, it refreshes your answers and checks the paused page again. It keeps the earlier steps for review. A closed, replaced or expired tab, a changed step or an agent restart may require starting again. The agent keeps at most 12 job tabs. Final submission still checks every step against the application you approved.

**Updating to agent 1.5.8.** Download extension 1.31.8 or later alongside this agent. Replace the unpacked extension used by the agent, then restart the runner. The extension checks each page against your approved answers, including fields that appear after ticking agreements. It accepts phone formatting changes and unambiguous date formats. If a new answer appears, review the application again on Queue.

The extension is found in `../extension` (the repo) or `../job-board-extension` (the downloads), including the nested folder that Windows "Extract All" makes. Set `extensionDir` to use another folder.

## Config

| Key | Default | Meaning |
|---|---|---|
| `headless` | `true` | No window: every application starts off the screen; only one that meets a security check gets a window. `false`: a window you can watch, and sign in through yourself. |
| `accounts` | `false` | Lets the extension sign in and create accounts on job sites with your saved job-site login. Off: those jobs come back as `needs_you`. |
| `assist` | `true` | When a page won't go on, or a list doesn't word your answer the way you did, a screenshot of it goes to the board's Gemini, which names one step: the choice meaning your own answer, typing your answer again in a box the site didn't notice, or a button to press (never Submit), or giving up. At most 3 tries a page; anything it picks is marked "Picked by AI" in the application you approve. `false`: those pages come to you. |
| `drafts` | `true` | The AI writes answers to open questions; they're marked "Written by AI" in the application you approve, and you can change each one there. Questions only you can answer (sponsorship, EEO, pay…) are never drafted. `false`: open questions come to you empty. |
| `followBoardSlots` | `true` | With nothing to do, look at the queue at the board's shared times (`pollAfterSec`, hourly by default). `false`: every `watchIntervalMs`. |
| `watchIntervalMs` | 120000 | How often the runner looks when `followBoardSlots` is off, or the board sends no shared time. |
| `busyIntervalMs` | 30000 | How often it looks while something is on the move: auto-apply jobs (Greenhouse, Lever, Ashby…) the extension in its own browser is doing, a pass that just started work, or applications that started waiting for your approval or answer less than `approvalWatchMs` ago. When the board says auto-apply jobs are waiting, the runner wakes that extension at once (it has no board page to wake it), and keeps the browser open while they run. |
| `approvalWatchMs` | 600000 | How long after an application starts waiting for you the runner keeps looking every 30 s. Approve within it and it's sent at once; later, at the next shared time. |
| `quietHours` | `""` | `"00:00-07:00"`: no idle looks in those hours (work under way carries on). |
| `timeZone` | `""` | The zone for `quietHours`, an IANA name like `America/New_York`. `""`: this computer's. |
| `autoUpdate` | `"install"` | Whenever it has nothing to do (at most every 15 minutes) it checks the board for a newer agent, so a new version is installed soon after it's deployed. The extension's update command updates the agent too. `"install"` (default): runs the board's installer again with your keys and settings, which checks each download's checksum, updates the agent and its extension copy, and restarts it (never over a git checkout); what it printed is in `~/.jobboard-agent/update.out` (and `update.err` on Windows). `"notify"`: says so once, here and in Telegram. `"off"`: never checks. |
| `idleCloseMs` | 600000 | When it closes an idle browser. It never closes one that has a filled form waiting in a tab, or auto-apply jobs under way. |
| `maxPerPass` | 10 | The most items in one pass. |
| `tailor` | `""` | `honest` or `aggressive`: a company with no tailored resume gets one before the fill. The agent opens the board's tailoring page in its window (sign in to the board there once); the page saves only what passes the truth check. `""`: use tailored resumes that exist, never make one. |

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
  - Since 2026-12-10 the extension signs in for the agent exactly as it does in an auto-apply window (it used to have an older one-try path that reported nothing). It signs in; with no account there, it creates one with your job-site login, ticking only the boxes the sign-up form requires; when the site asks to verify the email, it waits for the link Gmail opens, then signs in. A locked account, or an account whose password doesn't work there, is never retried: it says what the site said, or hands the sign-in to you.
  - The agent brings its window to the front and follows what the extension is doing (`agentSignIn`): it waits while an account is being made or a verification email is on its way (up to 12 minutes in all), stops at once when the extension stops, with the extension's and the site's own words in the note, and when the sign-in is yours it tells you on Telegram and waits for you in its window (8 minutes).
  - It makes at most 5 attempts per company every 10 minutes (sign in, make the account, sign in once it's verified), and no retry after a failure until the password changes.
  - It never touches Apple ID, Google, Microsoft, LinkedIn, Amazon, Indeed or GitHub sign-in, or a CAPTCHA.
  - Gmail fills the code, and the agent presses the one Verify or Continue button, also when the site asks part-way through the application.
  - A verify link that doesn't come within 40 seconds: the site's own Resend is pressed once, since an account's first email is too old to use on a later try.
- **Pages:** it fills, then presses Next, Continue or Save and Continue when nothing required is left open.
  - It stops at a Submit button, at open required fields (they become the questions), at validation errors, or after 10 pages.
  - After Next it waits until the new step stops changing (Workday draws a step's fields a few at a time), and a fill the extension stopped because the page changed under it ("Page changed") is run again once the page is still.
  - Next / Save and Continue is pressed three ways if the page doesn't move: a normal click, a mouse press where the button is (Workday lays a transparent `click_filter` over some buttons, and only that takes a press), then the button's own click. Which one worked goes to agent.log; when none moves it, a picture of the page is saved as `stuck-<item>.png` in the agent's home (on your computer only). When it stops on a page (questions for you, a page that won’t go on, or a send that found the form unlike what you approved), the page's layout is saved as `pages/<site>.html` in the agent's home, one per site, on your computer only, with every box's value, typed text and script taken out: what a fix for that site's form is made from.
  - A page that won't move on usually says why under a field (Workday's `inputAlert`: "Enter a valid format for Phone Number", "… is required and must have a value"), not in a banner. The agent reads those (`fieldErrors`): each marked field becomes a question on the Queue page, and the note quotes the page.
  - Pages with nothing to fill, like Workday's Review, are just stepped through.
- **It corrects itself, within limits (`lib/loop.js`):**
  - After a page is filled, its boxes are read back two seconds later. An answer the site changed (a resume parser rewriting your name or a date) is typed again from what the fill put there, once. If the site changes it again, it stops before Next and names the box. A page's own format of the same answer ("(202) 555-0100") isn't a change. Search-and-pick boxes (Workday's prompts such as Country Phone Code, comboboxes) are not read back: their answer is the tag beside the box, the box holds only search words, and typing into it only searches (1.9.1; in 1.9.0 Verizon's Country Phone Code stopped every run).
  - A question the fill left open is looked at again once, two seconds later, before the AI helper or you are asked: on a signed-in return Workday draws your saved answers back after the page shows, so a box that was empty a moment ago may hold its answer now (1.9.1; Verizon's Phone Device Type, "Mobile").
  - When Next doesn't move and the page marked fields, the page is filled again and the answers it had for those fields typed again, once, before the AI helper is asked.
  - A page filled again keeps what the first fill said about each answer (an AI draft stays marked for your review, not "Already answered").
  - Each page gets 12 tries (fills, presses, repairs), the whole fill 15 minutes, and a page seen a third time after moving past it means the application goes in circles: it stops, nothing is sent, and the note says why. agent.log gets one `loop` line per application (pages, tries, repairs, time).
- **It notices:**
  - "already applied" and closed postings;
  - a minimized window, which it restores, because the sign-in helpers act only on a page you could see;
  - Greenhouse's emailed security code after Submit, which the extension fills before Submit is pressed again.

## Sending what you approved (`lib/pipeline.js`)

Nothing is sent before you approve it on the Queue page. Then:

- The application is opened again (and signed in to, as for the fill).
- On each page, the extension (with its own token) reads the application you approved, types every answer in it, your changes included, and checks every field against it (the same check auto-apply uses). A changed form, a new required question, a field it can't set, or a CAPTCHA stops it: nothing is sent, and the job is `needs_you` with what differed.
- Only then does the agent press Next, and Submit on the last page. If the page doesn't confirm within 30 s (thank-you text or a confirmation page), the job moves to `needs_you`.

## One browser driver at a time

The runner and the check scripts (`checks/inspect-*.mjs`, `checks/watch-signin.mjs`) share the agent's profile. `browser.lock` (in the agent's home) says which one has it. The other one says so instead of opening a second window; the runner waits for its next pass. Each queue item gets its own tab. Tabs that are filled and waiting stay open, up to 12.

## Pacing

Every request to the live site waits at least 30 s after the previous one, because Vercel's firewall blocks bursts. Board reads are cached for 5 minutes. A loopback portal isn't paced. Each job needs about two site calls, which the browser work covers anyway.

## Files

| File | What it does |
|---|---|
| `run.js` | The background runner (`npm run watch`; `--once` makes one pass; `--window <minutes>` works until nothing moves or the time is up). Exit code 3: nothing to run (another runner, or no key). |
| `lib/poll.js` | When the runner looks next: shared times, busy looks, quiet hours, the `--window` stop. Pure, tested in `test/agent-poll.test.mjs`. |
| `lib/updates.js` | Is a newer agent on the board, and the installer command that updates it. Pure, tested in `test/agent-updates.test.mjs`. |
| `lib/service.js` | The Linux systemd user service file. Pure, tested in `test/agent-service.test.mjs`. |
| `lib/pipeline.js` | One item end to end. It keeps `results.json`. |
| `lib/chrome.js` | The agent browser: tabs, the lock, the path to the form, sign-in waits, the page loop, Submit. |
| `lib/loop.js` | The page loop's budgets, revisits and read-back checks. Pure, tested in `test/agent-loop.test.mjs`. |
| `lib/rules.js` | Direct application links and the CAPTCHA words. Pure, tested in `test/agent-rules.test.mjs`. |
| `lib/portal.js` | The board and agent API client, paced and cached. |
| `lib/lessons.js` | What it learned per site (`lessons.json`), and your form answers read from the item's note. Tested in `test/agent-lessons.test.mjs`. |
| `lib/tailor.js` | The company's tailored resume: list it on the board and download it once (kept in `tailored-cache`), or have the board make one; the resume picked on the board's Auto-apply step first (`boardChoice`). Tested in `test/agent-tailor.test.mjs`. |
| `lib/config.js` | Config file and environment overrides. |
| `startup.js` | `startup:on` / `startup:off` (Windows Startup folder, macOS LaunchAgent, Linux systemd user service). |
| `checks/e2e.mjs` | Opt-in, `node agent/checks/e2e.mjs`. Real Chromium and the extension, on fake pages, with a temporary home. |

`checks/stuck.mjs` holds the stops of 2026-12-23 (a box the site didn't notice, a new answer, our panel over the button, codes and verify links from Gmail) and the cover letter cases (typed, attached, your own, none written); its cases can run at the same time in separate processes.

The `checks/e2e.mjs` cases are:

1. Greenhouse: filled for approval, nothing pressed; approved with a changed answer, filled again with it, checked, submitted once with the change.
2. A required question, needs_you with the question.
2b. The form changed after the approval: not sent, needs_you.
3. Workday-like: signed in by the extension, 3 pages filled for approval; approved, every page checked, submitted once.
4. Accounts off: needs_you.
5. A careers page whose Apply opens a new tab.
6. A closed posting.
7. An iCIMS-style email-first login.
8. A new Workday company, where the account is created.
9. A locked Workday account: stopped in seconds with Workday's own words.
10. A Workday page that won't move on because of a field it didn't mark required: that field is asked, with Workday's message.
11. Workday's transparent overlay over Save and Continue: pressed through it, every page reached.
12. A step that draws its fields a few seconds after it appears: waited for, then filled.

Injected faults for the fill loop, scored at the end (faults handled, and sends, which must be 0):

22. The site rewrites Last Name after the fill, once: typed again, filled for approval with your name.
23. It rewrites it every time: stopped before Next, naming the box; nothing sent.
24. Save and Continue empties First Name: filled again and moved on, without the AI helper.
25. Step 2 goes back to step 1 every time: stopped as a circle; nothing sent.
26. A Workday search picker (Verizon's Country Phone Code) shows the pick as a tag and empties its box: not taken for a changed answer, nothing typed into the search box, filled for approval with the pick.
27. A saved answer the page draws back a moment late (Verizon's Phone Device Type after a fresh sign-in): looked at again, not asked, filled for approval.

The extension side is `extension/agent-bridge.js`: the worker functions `agentFill`, `agentSummary`, `agentCheck`, `agentSignIn`, `agentProbe`, `agentAccounts` and `agentStatus`. Only a program that already controls the browser can call them. Content scripts can only ask "is this page approved?" (`autofill:agentAccounts`).

## Logs

`%USERPROFILE%\.jobboard-agent\agent.log` gets one line per request (method, path, status), plus browser starts, item outcomes and submits. It never logs tokens, passwords or page content.
