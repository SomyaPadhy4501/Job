# The apply agent

Three workers can fill applications. The server assigns each job to one worker at a time.

- **Auto-apply in the extension** (`extension/autoapply.js`,
  migrations/023_auto_apply.sql) is first. It takes the jobs on the
  application systems it's ready for (`AUTO_APPLY_READY` in
  `crates/api/src/queue.rs`: Greenhouse, Lever, Ashby, Gem, Workable,
  Rippling, Pinpoint, Recruitee, BambooHR) as soon as they're queued: plain
  "Add to queue" is enough (owner's call, 2026-12-10; there is no separate
  Auto-apply button any more). It submits only what the user approved on the
  Queue page.
- **The apply agent** (`agent/`: a background runner, `npm run watch`, no
  Claude required, and an optional MCP server for Claude Code, both
  driving one Chromium window with the Job Board extension; see
  agent/README.md) takes other jobs by default.
- **Muse** can pick up those jobs when enabled and the PC agent has been idle
  for eight minutes. With the Workday option on, only Muse takes new Workday
  jobs, even while the PC agent is active. A job already prepared stays with
  its original worker for submission after approval.

Whoever fills it, the user reads the whole application on the Queue page,
changes any answer, and approves it before anything is sent (see The rule).

The server keeps them apart (`queue::for_auto_apply`, `db::claims`): an item
with `auto_apply` set, or whose https link is on a ready system, is never
listed to the agent, claimed by the agent or Muse, or moved by either (409 /
403). Starting auto-apply on an item clears any agent claim. This note says
what each actor may do, through which interface, and where the human steps
sit.

## Troubleshooting a queued application

A waiting job has no active claim. Check the worker named on Queue under
Auto-apply. Start the PC runner with npm run watch in the agent folder if
that route is selected. For the extension, enable "Open auto-apply windows
in front" to open new runs and retries with focus. The setting defaults off.
Timeout messages describe visibility at startup, while form failures report
visibility when the error occurred.

The extension and PC agent use the same approval check. Phone punctuation
and unambiguous calendar dates can change format. Different digits, new
answers, ambiguous dates and altered choices stop the run. Agreements can
reveal additional fields, so the form is checked again after ticking them.
Muse runs separately and cannot be checked by the extension.

## The rule

**Nothing submits an application the user didn't approve, exactly as they
approved it** (owner's call, 2026-12-10; before, the agent could submit on
its own rules). It holds for every way a form gets filled: auto-apply in the
extension, the apply agent (its runner and its Claude Code tools) and Muse.

1. Whoever fills it goes to the page with the final Submit and stops there.
2. Everything it filled (every field and its value, AI drafts marked, the
   agreements it would tick) goes to the server as a summary, in auto-apply's
   format, stamped with who filled it (`filledBy`: `extension`, `agent`,
   `muse`): the extension's `PUT /api/autofill/autoapply/{id}/summary`, the
   agent's `PUT /api/agent/queue/{id}/summary` (the extension in its browser
   writes it), Muse's `report_result` with `fields`. The item is `prepared`,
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
   - **Muse:** `get_next_job` returns the approved job with `task: "submit"`
     and the approved values; Muse types them, presses Submit, and reports
     with `report_submitted`. The server can't see Muse's browser: typing
     exactly what was approved is Muse's part, and the Queue page says so.

The agent's old auto-submit (`mode: submit`, `minScore`, `submitAts`,
`AGENT_SUBMITS_PER_DAY`, "Submit it for me") is gone; `submitted_by_agent`
stays only on old items. Only the user sets `submitted_by_you` or `skipped`.

Job-site accounts (agent): only when the config's `accounts` is on (or the
user says yes in Claude Code). The extension signs in or creates the account
with the job-site login saved on the board, and fills emailed codes from
Gmail; neither the runner nor Claude ever sees the password. Never Apple,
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
the Queue page. Muse's `answer_fields` uses the same matching. Questions only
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
| `prepared` | Filled: the summary of everything filled waits for the user ("Approval needed"). | the one who filled it (extension from `filling`; agent, Muse), user |
| `approved` | The user approved that summary (with their edits written in); waiting for the one who filled it to send it. | **user only**, through `/approve` |
| `submitting` | Being sent: filled again with the approved summary and checked. The user can't change it meanwhile; a send that stops for 30 minutes turns to `needs_you`. | the one who filled it (from `approved`) |
| `submitted` | Sent, and the page confirmed. | the one who filled it, only with an approval of the summary it holds |
| `needs_you` | Stuck (a question nothing could answer, a CAPTCHA, a changed form, an account to create), or a send that didn't go through. | extension, agent, Muse, user |
| `submitted_by_agent` | The agent submitted it on its own rules, before 2026-12-10. Nothing sets it now. | (old items) |
| `submitted_by_you` | The user submitted it themselves. | **user only** |
| `skipped` | The user decided not to apply. | **user only** |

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
| `GET /api/agent/queue` | The user's open items (`queued`, `prepared`, `needs_you`) and the ones the agent filled that the user approved (`approved`: to send now), at most 50, and `maySet`. Also `autoApply: {ready, moving}`, counts only (never which jobs): `ready` is what `POST /api/autofill/autoapply/next` would hand out now, `moving` the auto-apply jobs under way or waiting on the user for under 30 minutes. With `ready` the runner wakes the extension in its own browser (`agentAutoApplyWake`), which has no board page to nudge it; while either count, or one of its own items waiting on the user for under 30 minutes, is above zero it looks every `busyIntervalMs` (30 s) instead of every 2 minutes. Logged as a `list` event. |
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

## Where the human approval sits

```
user queues a job ──▶ whoever fills it (extension / agent / Muse) fills every page,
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
the agent's guess (never sponsorship, qualifications, EEO or pay). Claude may
type an answer the user gave it in chat (`answer_field`); like every other
answer, it's in the application the user approves before anything is sent.

## Muse: the queue while the computer is off

Added 2026-12-09 at the owner's request. Muse (Meta's personal agent) has a
browser on a cloud computer of its own, so it can work the queue while the
user's computer is off or asleep. It reaches the board through an MCP server
(`POST /api/mcp`, `crates/api/src/muse.rs`) with a token of scope `muse`
(`POST /api/me/muse-tokens`, a recent sign-in, shown once; the Auto-apply page
makes it and the message to paste into Muse).

- **Either, never both.** The computer's agent goes first. Muse gets a job
  (`get_next_job`) only while no agent token has been used for 8 minutes (the
  runner reads the queue every 2 minutes and its token is touched every 5).
  The job it gets is claimed for it (`apply_queue.claimed_by/claimed_until`,
  migration 021) for 30 minutes, renewed by each call about it. The runner
  claims each job too (`POST /api/agent/queue/{id}/claim`, 409 while Muse
  holds it) and skips one Muse holds. A claim that runs out frees the job.
- **Fills, then waits for the user.** Muse reports every field it filled
  (`report_result` `prepared` with `fields`: label, type, page, value), which
  becomes the summary the user approves (`filledBy: "muse"`); it can't report
  `prepared` without them. After the approval, `get_next_job` gives that job
  back first (`task: "submit"`, the approved values, status `submitting`),
  whether or not the computer is on, and Muse reports with
  `report_submitted` (`submitted` only for an approved summary). The server
  can't see Muse's browser, so typing exactly the approved values is Muse's
  part; the Queue page says so. Its notes start with "Muse:"; Telegram gets
  the same messages as for the runner.
- **No profile.** Muse sends the labels on the page (`answer_fields`) and gets
  values for those fields only (`accounts::fields`): contact details, links,
  address, education and current job from the profile; work authorization and
  sponsorship only from the user's own answers; self-identification only from
  explicit choices; a saved answer to the exact question first. Agreements,
  signatures, essays and years of experience are left empty unless the user
  saved that exact answer. Anything empty and required comes back in
  `leaveEmptyAndAskUser`, for Muse to report as questions.
- **The resume** comes through a signed link (`GET /api/muse/resume`, 15
  minutes, HMAC over user, resume and expiry), only while the user has a Muse
  token.
- **Tools:** `get_next_job`, `answer_fields`, `get_resume_link`,
  `report_result` (`prepared` with fields | `needs_you`, note, questions),
  `report_submitted`, `release_job`, `queue_status`. At most 800 calls a day
  per user.

What Muse gets goes to Meta under Meta's terms (the Privacy page says so).
Sign-ins (owner's call, 2026-12-11): `get_site_login` gives Muse the
job-site login saved on the board (`workday_login`, the Autofill page) for
the job it holds, and `get_email_code` the code or verification link that
job's site emailed in the last 15 minutes, from the user's connected Gmail
(`connectors::mail_for_application`, the extension's lookup by the job's
address). Muse signs in, or creates the account with that login, without
asking; each hand-out is a `login` / `email` event in the job's history.
Never identity-provider sign-ins or CAPTCHAs. Not verified against the real
Muse: its MCP client is written by Muse itself, so the server keeps to plain
JSON-RPC over POST (`initialize`, `ping`, `tools/list`, `tools/call`; a
notification gets 202; `GET` gets 405).
