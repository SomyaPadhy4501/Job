# The apply agent

Two workers fill applications. The server assigns each job to one of them.

- **Auto-apply in the extension** (`extension/autoapply.js`,
  migrations/023_auto_apply.sql) is first. It takes the jobs on the
  application systems it's ready for (`AUTO_APPLY_READY` in
  `crates/api/src/queue.rs`: Greenhouse, Lever, Ashby, Gem, Workable,
  Rippling, Pinpoint, Recruitee, BambooHR) as soon as they're queued: plain
  "Add to queue" is enough (owner's call, 2026-12-10; there is no separate
  Auto-apply button any more). It submits only what the user approved on the
  Queue page.
- **The apply agent** (`agent/`: a background runner on the user's computer,
  `npm run watch`, no Claude involved, driving one Chromium window with the
  Job Board extension; see agent/README.md) takes every other job. It runs
  on Windows, macOS and Linux (there as a systemd user service, so a machine
  with nobody logged in can run it); see When the agent looks.

Muse (Meta's cloud agent, over an MCP server at `/api/mcp`) and the apply
agent's Claude Code tools (`agent/mcp.js`) were removed on 2026-12-20, once
the apply sandbox (`scripts/sandbox/`) had shown auto-apply and the runner
filling, waiting for the approval and submitting exactly once (owner's call).
Their routes answer 404 and old `muse` keys reach nothing; the
`users.workday_to_muse` column (migration 026) is left unused.

Whoever fills it, the user reads the whole application on the Queue page,
changes any answer, and approves it before anything is sent (see The rule).

The server keeps them apart (`queue::for_auto_apply`, `db::claims`): an item
with `auto_apply` set, or whose https link is on a ready system, is never
listed to the agent, claimed by it, or moved by it (409 / 403). Starting auto-apply on an item clears any agent claim. This note says
what each actor may do, through which interface, and where the human steps
sit.

## Troubleshooting a queued application

A waiting job has no active claim. Check the worker named on Queue under
Auto-apply. The Queue page's apply agent card says when the agent last
checked and when it checks next ("not seen since 09:00" means it's stopped).
Start the PC runner with npm run watch in the agent folder if the job is the
agent's. For the extension, enable "Open auto-apply windows
in front" to open new runs and retries with focus. The setting defaults off.
Timeout messages describe visibility at startup, while form failures report
visibility when the error occurred.

The extension and PC agent use the same approval check. Phone punctuation
and unambiguous calendar dates can change format. Different digits, new
answers, ambiguous dates and altered choices stop the run. Agreements can
reveal additional fields, so the form is checked again after ticking them.

## The rule

**Nothing submits an application the user didn't approve, exactly as they
approved it** (owner's call, 2026-12-10; before, the agent could submit on
its own rules). It holds for every way a form gets filled: auto-apply in the
extension and the apply agent's runner.

1. Whoever fills it goes to the page with the final Submit and stops there.
2. Everything it filled (every field and its value, AI drafts marked, the
   agreements it would tick) goes to the server as a summary, in auto-apply's
   format, stamped with who filled it (`filledBy`: `extension`, `agent`; a
   few old ones say `muse`, and nothing sends those): the extension's
   `PUT /api/autofill/autoapply/{id}/summary`, the agent's
   `PUT /api/agent/queue/{id}/summary` (the extension in its browser writes
   it). The item is `prepared`,
   "Approval needed" on the Queue page (`needs_you` while a required
   question is empty).
3. The user reads all of it, changes any answer there, and presses Submit:
   `POST /api/me/queue/{id}/approve {summarySha, edits}`. The server writes
   each edit into its own field (label, type, which one of that label, step),
   hashes the result, and approves that hash. Only the signed-in user can.
4. The one who filled it sends it: `approved` → `submitting` → `submitted`
   (or `needs_you`). The server takes `submitted` only when the approved hash
   is the stored summary's.
   - **Extension:** fills the form again without AI, types every approved
     answer, checks every field against the approval, ticks the approved
     agreements, presses Submit.
   - **Apply agent:** opens the application again; on each step the
     extension (with its own token, `GET /api/autofill/queue/{id}/approved`)
     types the approved answers and checks every field (`checkApprovedStep`,
     the same code as auto-apply's); only then does the agent press Next, and
     Submit on the last step. A changed form, a new required question or a
     CAPTCHA stops it, nothing sent.

The agent's old auto-submit (`mode: submit`, `minScore`, `submitAts`,
`AGENT_SUBMITS_PER_DAY`, "Submit it for me") is gone; `submitted_by_agent`
stays only on old items. Only the user sets `submitted_by_you` or `skipped`.

Job-site accounts (agent): only when the config's `accounts` is on. The
extension signs in or creates the account with the job-site login saved on
the board, and fills emailed codes from Gmail; the runner never sees the
password. Never Apple,
Google, Microsoft, LinkedIn or other identity-provider sign-ins, never a
CAPTCHA.

AI drafts (agent): with the config's `drafts` on (the default) the extension
asks the board's drafting (Groq, then Gemini) to answer open questions;
questions only the user can answer (eligibility, sponsorship, EEO, pay,
dates) are never drafted. Drafts are marked "Written by AI" in the summary,
for the user to change before approving.

Reused answers (owner's call, 2026-12-12; `crates/accounts/src/answer_match.rs`,
`POST /api/autofill/match-answers`): after a fill, the questions still open
go to the board, which matches each to a question the user already answered
under other wording (Groq, then Gemini, shown the saved questions and
answers; it names which one, never writes an answer), answers "Have you been
employed by X?" from the profile's work history ("Yes", as a current or a
former employee, when X is in it; "No" when it isn't; "currently employed by"
counts only the job held now; "us" / "this company" is the application's),
as the extension's own `workedAt` rule does, and picks
the choice meaning the user's answer when a list words it otherwise. The
extension types the user's own answer, marked "From your answer to …" on
the Queue page. Questions only
the user can answer are matched too, but only ever to the user's own answer
or to the work authorization in their profile (`profile_facts`: authorized
in the US, sponsorship now / later, visa status), which the model sees as
answered questions. A sponsorship question with its own definition (Verizon
counting F-1 OPT as needing sponsorship) isn't matched to the profile's plain
answer. The extension also uses an exactly matching saved answer for work
authorization and sponsorship the profile leaves empty. Each fill logs
`matching: asked N, matched M` in the agent's log.

Stuck-page helper (owner's call, 2026-12-12; `crates/accounts/src/assist.rs`,
`POST /api/agent/assist`, `agent/lib/assist.js`; config `assist`, on by
default): when Next doesn't move a page, or a list didn't take the user's
answer as worded, the agent sends a JPEG screenshot with the page's fields,
errors and buttons. A Gemini Live model (`GEMINI_LIVE_MODEL`, default
`gemini-4-live`, asked through a function call since Live models answer in
audio; `GEMINI_LIVE=false` skips it), else a normal Gemini request with the
image, names one step: the choice meaning the user's own answer, a button
the page shows that isn't Submit/Apply/Withdraw/…, or giving up. The board
and the agent both check it; at most 3 tries a page, never the same step
twice. Choices it picks are marked "Picked by AI" on the Queue page. The
screenshot isn't stored.

## The queue

`apply_queue` (migrations/007_alerts.sql) holds one row per job the user
wants to apply to: a board job, or (migration 015) a link pasted from
anywhere, with no job id. Statuses:

| Status | Meaning | Who sets it |
|---|---|---|
| `queued` | The user wants to apply (with `auto_apply`: waiting for the extension, shown "Pending"). | the user (web, Telegram `/apply`) |
| `filling` | Auto-apply: the extension is filling it in a background window ("Pending"). | **extension only** (from `queued`) |
| `prepared` | Filled: the summary of everything filled waits for the user ("Approval needed"). | the one who filled it (extension from `filling`; agent), user |
| `approved` | The user approved that summary (with their edits written in); waiting for the one who filled it to send it. | **user only**, through `/approve` |
| `submitting` | Being sent: filled again with the approved summary and checked. The user can't change it meanwhile; a send that stops for 30 minutes turns to `needs_you`. | the one who filled it (from `approved`) |
| `submitted` | Sent, and the page confirmed. | the one who filled it, only with an approval of the summary it holds |
| `needs_you` | Stuck (a question nothing could answer, a CAPTCHA, a changed form, an account to create), or a send that didn't go through. | extension, agent, user |
| `submitted_by_agent` | The agent submitted it on its own rules, before 2026-12-10. Nothing sets it now. | (old items) |
| `submitted_by_you` | The user submitted it themselves. | **user only** |
| `skipped` | The user decided not to apply. | **user only** |

### The resume an application attaches (2026-12-21, migration 029)

A job's **Auto-apply** button on the board (`web/src/components/ApplyFlow.jsx`)
asks which resume to attach before anything is filled, with a preview: one of
the user's resumes as it is, or the company's tailored resume. Tailoring
there ends with the tailored resume shown with its changes in green and
**Approve** or **Request changes** (`docs/resume-tailoring.md`); only an
approval queues the job. This step comes before filling and doesn't replace
the approval of the filled application (R-A1 below).

The pick rides on the queue item: `resume_id` (migration 023) is the resume
as it is (null: the best match), and `resume_tailored` (migration 029) says
the user approved the company's tailored resume, stored with their resumes
(R-J6); `resume_id` is then the one it was made from. Set by
`POST /api/me/queue {jobId, auto?, resumeId, resumeTailored}` (for the agent's
jobs too, while nothing is filled: `queued` and not claimed, `needs_you` or
`skipped`; else 409) and `POST /api/me/queue/{id}/auto {resumeId,
resumeTailored}`. A plain add with no `resumeId` keeps it. The user's and the
agent's queue reads show `resumeId` and `resumeTailored`.

- **Extension auto-apply**: `POST /api/autofill/autoapply/next` and
  `GET /api/autofill/autoapply/{id}` hand it `resumeId:
  "local:<company key>"` for a tailored pick (`queue::resume_for_extension`,
  `company_key` as in `web/src/latex/tailor.js`): the extension fetches that
  company's stored copy (`GET /api/autofill/tailored/{key}/file`,
  `extension/tailored-local.js`). Without that copy the fill stops as
  `needs_you` ("The resume you picked is no longer…"), never another resume.
- **Apply agent**: `agent/lib/tailor.js` `boardChoice()` reads the item. A
  resume as it is is attached as it is, whatever `"tailor"` says; a tailored
  pick needs the company's tailored resume on the server (`GET
  /api/agent/tailored`, its PDF downloaded once into `tailored-cache`); without
  it, or when its PDF can't be downloaded, the job stops as `needs_you` saying so.

Every change, and every agent call (including refused ones and plain
reads), is a row in `apply_events`: who (`you`, `telegram`, `extension`,
`agent`), what, the status before and after, and when. The user sees it under
"History" on the Queue page.

## The interface an agent uses

Authentication: a bearer token with scope `agent`, made by the signed-in user
(`POST /api/me/agent-tokens`, needs a sign-in from the last 10 minutes; shown
once; revoked like extension tokens with `DELETE /api/me/tokens/{id}`). An
agent token reaches only `/api/agent/*`, never the extension's routes or the
user's profile, and an extension token can't reach `/api/agent/*`. Each token
belongs to one user; every query is scoped to that user, so another user's
item id is simply not found.

The PC agent gets both of its keys by pairing (2026-12-18, migration 027),
so the install command on the Auto-apply page carries none: the agent key
above and an ordinary autofill key labelled "Apply agent’s browser". The
installer (`web/public/install-agent.*`) asks `POST /api/agent/pair` for a
short code and a secret, opens `/auto-apply?pair=<code>`, where the signed-in
user presses Connect (`POST /api/me/agent-pair`, a recent sign-in), and
trades its secret once for both keys (`POST /api/agent/pair/claim`). Only
hashes of the code and the secret are stored, for 15 minutes; the keys are
made at that claim, never stored. Both go into config.json (`agentToken`,
`extensionToken`); the agent hands the second to its own browser's extension
(`agentConnect` in `extension/agent-bridge.js`, agent 1.6.0 / extension
1.32.0), so nothing is pasted there. The scopes stay apart: the agent's own
requests still use only the agent key. Pairing again turns the previous pair
off, once there is room for the new one.

| Call | What it does |
|---|---|
| `GET /api/agent/queue` | The user's open items (`queued`, `prepared`, `needs_you`) and the ones the agent filled that the user approved (`approved`: to send now), at most 50, and `maySet`. Each item carries the resume the user picked (`resumeId`, `resumeTailored`: see The resume an application attaches). Also `autoApply: {ready, moving}`, counts only (never which jobs): `ready` is what `POST /api/autofill/autoapply/next` would hand out now, `moving` the auto-apply jobs under way or waiting on the user for under 30 minutes. With `ready` the runner wakes the extension in its own browser (`agentAutoApplyWake`), which has no board page to nudge it. `nextPollAt`, `pollAfterSec` and `pollSlotMinutes`: when an idle runner asks next (see When the agent looks). Logged as a `list` event. |
| `POST /api/agent/queue` `{"jobId": 123}` or `{"url": "…"}` | Adds a board job to the queue (201 new, 200 already there). |
| `PUT /api/agent/queue/{id}/summary` `{"summary": {...}}` | Everything the agent filled, in auto-apply's summary format (the extension in its browser writes it): `prepared` ("Approval needed") or `needs_you` when a required question is empty. Only from `queued`, `prepared` or `needs_you`, never for auto-apply's jobs. Sent to Telegram. |
| `POST /api/agent/queue/{id}` `{"status": "needs_you" \| "submitting" \| "submitted", "note": "…", "questions": [{"label", "required"}]}` | Moves one item and stores a note (encrypted, at most 1,000 characters) for the user to read. `submitting` only from `approved`; `submitted` only from `submitting` and only while the stored summary is the approved one; `needs_you` from an open status or `submitting`. With `needs_you`, `questions` (at most 10, encrypted) are the form's open questions; the queue read returns them. Any other move answers 403 and is logged as `refused`. Each move is sent to the user's Telegram chat. |
| `POST /api/agent/notify` `{"text": "…"}` | A message about the agent itself ("the extension isn't connected") to the user's Telegram chat, at most 600 characters and 20 a day. Answers `{sent}`. |
| `GET /api/agent/jobs/{id}/match` | The resume match for a board job (as on the board) plus the job's description and the picked resume's stored text. Logged as a `match` event. |

There's no endpoint for the agent to delete items, read the profile or
answers, download resume files, or read an approved application: the
extension in the agent's browser fills and checks the form with its own
(autofill) token (`GET /api/autofill/queue/{id}/approved` answers only while
the item is `approved` or `submitting`, with the approved summary).

## When the agent looks

Every queue read reaches the board's database (Neon Free: 100 compute-hours
a month for the whole board, asleep after 5 idle minutes, the board down for
everyone once they're used). A runner that never sleeps, asking every 2
minutes, would keep it awake for good; one per user would make that certain.
So (2026-12-21, agent 1.8.0):

- **Idle, at shared slots.** `GET /api/agent/queue` returns `nextPollAt`, the
  next multiple of `AGENT_POLL_SLOT_MINUTES` (server env, default 60, 1–1440;
  the local compose API uses 2) since the Unix epoch, and `pollAfterSec`, the seconds until it. An idle
  runner waits that long from when it read it (so a computer clock that's off
  doesn't move it) plus up to 20 s of spread (`agent/lib/poll.js`). Every
  runner asks at the same moments, and one database wake serves them all:
  idle runners cost about 15 compute-hours a month at hourly slots, however
  many users there are.
- **Busy, every 30 s** (`busyIntervalMs`): auto-apply jobs moving in its
  browser, a pass that just started work, or one of its items waiting on the
  user for under `approvalWatchMs` (10 minutes). Approve within that and it's
  sent at once; later, at the next slot.
- **`quietHours`** ("00:00-07:00" in `timeZone` or the computer's zone): no
  idle looks then; work under way carries on.
- **`followBoardSlots: false`**, or a board without slots: every
  `watchIntervalMs` (2 minutes), as before.
- **`--once`**: one pass. **`--window <minutes>`**: for a platform that starts
  the runner on a schedule; it works the queue, watches what it filled for the
  approval, and exits once nothing is on the move or the window is up.
- The user's queue read (`GET /api/me/queue`) carries `agent: {seenAt,
  nextPollAt, slotMinutes}`: `seenAt` is the agent key's last use, refreshed
  every 5 minutes (`AGENT_SEEN_MINUTES`). The Queue and Auto-apply pages say
  "Apply agent: on, last checked 12:00. Next check about 13:00", or "not
  seen since 09:00. Its jobs wait until it's back" once a slot and 10 minutes
  have gone by (`web/src/agent-status.js`).
- Whenever it is idle, at most every 15 minutes, the runner reads
  `/downloads/agent.json` (a static file, not the database). With a newer
  version, `autoUpdate: "install"` (default) runs the board's installer again
  with the agent's keys, which checks each zip against the `sha256` published
  beside it, updates both the agent and its extension copy, stops the runner
  and starts the new one; a copy in a git checkout or with
  `autoUpdate: "notify"` is only told (`agent/lib/updates.js`). The
  installer's output is in `~/.jobboard-agent/update.out` (on Windows its
  errors are in `update.err` beside it). On Windows the runner can't start it
  detached (a detached powershell.exe runs nothing), so a short PowerShell
  starts it as a hidden process of its own, which outlives the runner it stops.
- On Linux, `npm run startup:on` installs a systemd user service
  (`~/.config/systemd/user/jobboard-agent.service`): started at once and at
  every start, restarted a minute after a crash, not after exit code 3
  (another runner, no key). `loginctl enable-linger` keeps it running with
  nobody logged in. Without systemd it prints the `nohup` line instead.

## How the agent fills a page (its loop)

The agent's page loop (`agent/lib/chrome.js` `fillAll`, budgets and checks in
`agent/lib/loop.js`; agent 1.9.0, pick boxes and the recheck from 1.9.1). It
corrects only what it can prove from its own fill, a limited number of times,
and otherwise stops with `needs_you` and a note ending "Nothing was sent":

- **Read back.** About 2 s after a page is filled, its typed boxes are read
  back. An answer the site changed (a resume parser rewriting a name or a
  date) is typed again once from the fill's report, which came from the
  profile or saved answers. Changed again: stop `drift` before Next, naming
  the boxes. The page's own format of the same answer ("(202) 555-0100") is no
  change. Search-and-pick boxes (Workday's tag pickers) are never compared,
  because their input empties after a pick.
- **Recheck.** Before asking the AI helper or stopping on open questions, the
  page is given a moment and filled again: a site that redraws a saved answer
  late (Workday's Phone Device Type) is then answered, not asked.
- **Next didn't move.** If the page marked fields, it is filled again and the
  answers it had for them typed with real key presses, once, before the
  stuck-page helper (3 tries, `lib/assist.js`). Also when the box already
  shows the answer: text a script put in can be on the screen while the site
  calls the box empty. What typing fixed is kept for that site (`lessons.js`
  `typed`, labels only) and typed at once next time.
- **Your newer answer.** Sent back after such a stop, the marked boxes take the
  answer you gave since; every other filled box stays as it is. The steps that
  already failed there aren't tried again.
- **Sending.** Boxes a page marks that hold what you approved are typed again,
  and the step is checked against your approval once more before Next. An
  answer you changed before approving replaces the one the site's own draft
  brought back; it is typed and checked too, because the site could otherwise
  send the old one. (Auto-apply can't type with real keys: there the check
  stops.)
- **Our own panel** is hidden while the agent presses, types or takes a
  picture: it can cover Save and Continue.
- **Budgets.** 12 tries a page (fills, presses, repairs), 15 minutes a fill,
  and a page seen a third time after moving past it (`no_progress`: the
  application goes in circles). Stops: `drift`, `no_progress`, `step_limit`,
  `time_limit`.
- **Never.** The loop never presses Submit, never answers a question the
  profile and saved answers don't (R-A2), and never re-sends (R-A6). A refill
  keeps the first fill's labels, so AI drafts stay marked for review.
- agent.log gets one `loop` line per application: pages, tries, repairs
  (`drift`, `next`, `recheck`), time. Fault cases: `agent/checks/e2e.mjs`
  22–27, with a scorecard (faults handled, sends = 0), and
  `agent/checks/stuck.mjs`.

**Cover letters.** A form with a place for one gets a letter written for that
job from the resume going with it (`crates/api/src/letters.rs`; extension
1.34.0). A text box is preferred, one the upload opens ("Enter manually")
included; an upload that takes only a file gets the PDF. The Queue page shows
the whole text either way. A typed letter can be edited there; an attached one
is sent as it was read, by its id, and nothing is written after the approval.

**LinkedIn and other blocked links.** Some sources (Getro's boards) list a job
with a LinkedIn link. Queuing it takes the employer's own listing instead, when
the board has one: same company and title, a direct https link, and with several
places the one in the same city (`queue::direct_job`). An item queued earlier is
pointed there when the agent next looks, and may then be auto-apply's. With no
listing of its own it comes to the user with that reason; the agent never opens
a blocked site, even when an employer's link leads there (`blocked_site`).

**Security checks.** Every application starts without a window (`headless`).
One that meets a security or bot check is opened once more in an ordinary
window, that application only. The agent never answers or works around the
check (R-A3, R-B4): when the window shows it too, the user is told and has 5
minutes to answer it there, then the agent carries on or the job comes to them.
The window goes away once the application is filled or sent, else when the next
one begins.

## Where the human approval sits

```
user queues a job ──▶ whoever fills it (extension / agent) fills every page,
 (web / Telegram)      stops before the final Submit ──▶ summary ──▶ prepared ("Approval needed")
                                                                     │
              USER reads all of it on the Queue page, edits any answer, presses Submit
              (POST /approve {summarySha, edits}: edits written in, that hash approved)
                                                                     │
   submitted ◀── confirmed ◀── Submit ◀── every field checked ◀── filled again ◀── submitting ◀── approved
   (or needs_you: form changed, new required question, CAPTCHA, no confirmation)
```

A question nothing could answer stops it before the summary (`needs_you`,
with the questions); the user answers on the Queue page or in Telegram, and
it is filled again.

## Auto-apply (phase 1, extended in phase 2)

Any https job link except LinkedIn, Indeed, Glassdoor, ZipRecruiter and
Monster. Precise rules for Workday, Oracle, Greenhouse, Lever, Ashby,
Workable, Rippling, Recruitee, Pinpoint, Gem and SmartRecruiters
(`extension/apply-flows.js`); careful general rules elsewhere. Phase 2 signs
in or creates the account with the user's job-site login (when they allow
it), reads emailed codes from Gmail, and walks multi-step forms up to the
last step, which is never pressed before the approval. A job on a ready
system starts the moment it's queued, from anywhere (board, Queue page link,
Telegram, voice): `POST /api/autofill/autoapply/next` takes a queued item
whose link is on `AUTO_APPLY_READY` and sets its `auto_apply` (logged as an
`auto` event by the extension). The board nudges the extension right after
"Add to queue". `POST /api/me/queue {auto: true}` and
`POST /api/me/queue/{id}/auto` still work (Retry uses the latter). At most
`AUTOAPPLY_PER_DAY` (default 20) starts a day per user, counted either way;
over it, a ready job waits in the queue for the next day.

```
user: Add to queue ▶ queued ──▶ extension: next ──▶ filling ──▶ PUT summary ──▶ prepared
                                (worker, background window,          (or needs_you, with the
                                 Fill + AI drafts, agreements          questions nothing answered)
                                 left unticked)                              │
                     USER reads the summary on the Queue page, presses Submit (POST /approve {summarySha})
                                                                             │
     submitted ◀── page confirms ◀── Submit pressed ◀── fields checked ◀── submitting ◀── approved
     (or needs_you: form changed, CAPTCHA, site error, no confirmation; the window stays open)
```

Extension routes (bearer token, scope `autofill`):

| Call | What it does |
|---|---|
| `POST /api/autofill/autoapply/next` | Claims the user's next job: an `approved` one to submit first (with its summary and hash), else a `queued` auto-apply one to fill, else (within the daily limit) any `queued` job on a ready system, which becomes auto-apply's. A job stuck in `filling`/`submitting` for 15 minutes turns to `needs_you` first. |
| `PUT /api/autofill/autoapply/{id}/summary` | What was filled (encrypted, at most 200 KB): `prepared`, or `needs_you` when `missing` lists required questions. Only from `filling`. |
| `POST /api/autofill/autoapply/{id}/result` `{outcome, reason}` | `submitted` (only from `submitting`, only with the approval of the summary it holds) or `needs_you`. |
| `GET /api/autofill/autoapply/{id}` | One job's application address and the answers the user typed for it, for "Open and fill" (nothing changes). |

Answers the user types on the Queue page for questions a fill couldn't answer
(`POST /api/me/queue/{id}/auto {answers}`) are kept with that job, encrypted,
and sent with its next fill.

In the extension (`extension/autoapply.js`, the auto-apply half of
`extension/autofill.js`): one job at a time; the worker asks the board right
after the board's own page nudges it (`job-board:auto-apply` through
`board-version.js`) or, in the apply agent's own browser, right after the
runner wakes it (`agentAutoApplyWake`, when the board counts auto-apply jobs
waiting), and otherwise every 5 minutes. A submit run fills the
form again without AI, types the approved answers into boxes the fill left
empty, then stops unless every field holds what was approved and no new
required question appeared; it ticks only the required agreements listed in
the summary and presses the form's one Submit button. It never solves a
CAPTCHA, signs in or creates an account. Summaries are deleted 30 days after
the job is finished (daily cleanup).

## Telegram

Notifications go only to the user's linked Telegram chat (the user links it
on the Account page). The bot shows jobs with a Queue button beside each
(`/jobs`, `/search`, and job alerts), so the whole flow works from a phone:

- **queued:** the runner picks it up within a couple of minutes;
- **needs_you:** the message lists the questions with an Answer button each.
  The user's reply is saved to the answer bank (encrypted), and when the
  required questions are answered the item goes back to `queued` and the
  runner fills it again, now from the saved answer;
- **prepared:** the application waits for the user's approval on the
  Queue page; **submitted:** the approved application was sent. Each with a
  link.

Answers the agent can't find in the profile are always the user's, never
the agent's guess (never sponsorship, qualifications, EEO or pay).
