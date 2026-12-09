# The apply agent

Status: built (2026-12-09). The agent is `agent/`: a background runner
(`npm run watch`, no Claude, no tokens) and an optional MCP server for
Claude Code, both driving one Chromium window with the Job Board extension
(see agent/README.md). This note says what an agent may do, through which
interface, and where the human steps sit.

## The rule

**Changed by the owner on 2026-12-09.** The agent may submit an application
itself only when it's a full match with nothing for a person to look at.
Every rule in `agent/lib/rules.js` must pass:

- a strong server score with no blocking or warning fit checks (Claude's own
  read of each job was dropped on 2026-12-09: the server match decides fit);
- an application system in the config's `submitAts` (Greenhouse, Lever,
  Ashby, Workday, SmartRecruiters, Workable by default);
- one submit button, no CAPTCHA, and on a multi-page form every page
  walked by the agent itself;
- every required field filled from the profile or saved answers, the
  resume attached, no AI-written or hand-typed answers;
- under the daily caps.

The config's mode must be `submit` (the default is `dry_run`, which only
reports "would submit"). In Claude Code, Claude lists the jobs and waits for
the user's yes in chat before it submits; the runner submits on the
standing `submit` setting. Everything else stays a human click: the agent
leaves it filled in its tab as `prepared` or `needs_you`.

Job-site accounts: only when the config's `accounts` is on (or the user says
yes in Claude Code). The extension then signs in or creates the account with
the job-site login saved on the board, and fills emailed codes from Gmail;
neither the runner nor Claude ever sees the password. Never Apple, Google,
Microsoft, LinkedIn or other identity-provider sign-ins, never a CAPTCHA.

The server enforces its part: an agent may set `submitted_by_agent` only on
an item it already `prepared`, at most `AGENT_SUBMITS_PER_DAY` (default 10,
`0` = off) a day, and still never `submitted_by_you` or `skipped`, which
stay the user's.

## The queue

`apply_queue` (migrations/007_alerts.sql) holds one row per job the user
wants to apply to. Statuses:

| Status | Meaning | Who sets it |
|---|---|---|
| `queued` | The user wants to apply. | the user (web, Telegram `/apply`) |
| `prepared` | The agent did the prep (answers drafted, form filled in a tab, cover letter written). Waiting for the user to review and submit. | agent, user |
| `needs_you` | The agent got stuck (a question it can't answer, a CAPTCHA, an account to create), or its submit wasn't confirmed. | agent, user |
| `submitted_by_agent` | The agent submitted it: every auto-submit rule passed (migration 015). | agent (from `prepared` only, daily cap), user |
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

| Call | What it does |
|---|---|
| `GET /api/agent/queue` | The user's open items (`queued`, `prepared`, `needs_you`), at most 50, `maySet` (`prepared`, `needs_you`, and `submitted_by_agent` while the cap is above 0) and `submitsLeft` today. Logged as a `list` event. |
| `POST /api/agent/queue` `{"jobId": 123}` or `{"url": "…"}` | Adds a board job to the queue (201 new, 200 already there). |
| `POST /api/agent/queue/{id}` `{"status": "prepared" \| "needs_you" \| "submitted_by_agent", "note": "…", "questions": [{"label", "required"}]}` | Moves one item and stores a note (encrypted, at most 1,000 characters) for the user to read. `submitted_by_agent` only from `prepared` and within the daily cap (429 over it, 403 when the cap is 0); `submitted_by_agent` → `needs_you` corrects an unconfirmed submit. With `needs_you`, `questions` (at most 10, encrypted) are the form's open questions; the queue read returns them. Any other move answers 403 and is logged as `refused`. Each move is sent to the user's Telegram chat. |
| `POST /api/agent/notify` `{"text": "…"}` | A message about the agent itself ("the extension isn't connected") to the user's Telegram chat, at most 600 characters and 20 a day. Answers `{sent}`. |
| `GET /api/agent/jobs/{id}/match` | The resume match for a board job (as on the board) plus the job's description and the picked resume's stored text. Logged as a `match` event. |

There's no endpoint for the agent to delete items, read the profile or
answers, or download resume files: the extension in the agent's browser
fills the form with its own (autofill) token.

## Where the human approval sits

```
user queues a job ──▶ runner (or Claude Code) matches, opens the application,
 (web / Telegram        signs in if allowed, fills every page ──▶ decide
  Queue button)                                                   │
                         ├─ every rule passes, mode submit ──▶ submitted_by_agent
                         ├─ passes in dry_run ──▶ prepared (user submits)
                         └─ something missing ──▶ needs_you + questions
```

For `prepared` and `needs_you` the approval is still the user's own click on
the employer's page, then "I applied" on the Queue page or in Telegram.

## Telegram

Notifications go only to the user's linked Telegram chat (the user links it
on the Account page). The bot shows jobs with a Queue button beside each
(`/jobs`, `/search`, and job alerts), so the whole flow works from a phone:

- **queued:** the runner picks it up within a couple of minutes;
- **needs_you:** the message lists the questions with an Answer button each.
  The user's reply is saved to the answer bank (encrypted), and when the
  required questions are answered the item goes back to `queued` and the
  runner fills it again, now from the saved answer;
- **prepared / submitted_by_agent:** the message says so, with a link to the
  application.

Answers the agent can't find in the profile are always the user's, never
the agent's guess (never sponsorship, qualifications, EEO or pay). Claude may
type an answer the user gave it in chat (`answer_field`), but that
application is then never auto-submitted.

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
- **Fill only.** Muse may move a job to `prepared` or `needs_you`
  (`Actor::Muse` in `may_move`), never to a submitted status, and its
  instructions say never to press the final Submit. Its notes start with
  "Muse:"; Telegram gets the same messages as for the runner.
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
  `report_result` (`prepared` | `needs_you`, note, questions), `release_job`,
  `queue_status`. At most 800 calls a day per user.

What Muse gets goes to Meta under Meta's terms (the Privacy page says so).
Sign-ins use the job-site login the user saves in Muse itself; the
extension's copy never leaves the computer. Not verified against the real
Muse: its MCP client is written by Muse itself, so the server keeps to plain
JSON-RPC over POST (`initialize`, `ping`, `tools/list`, `tools/call`; a
notification gets 202; `GET` gets 405).
