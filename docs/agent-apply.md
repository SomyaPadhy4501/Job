# The apply agent

Status: built (2026-12-09). The agent is `agent/`, an MCP server for Claude
Code (see agent/README.md). This note says what an agent may do, through
which interface, and where the human steps sit.

## The rule

**Changed by the owner on 2026-12-09.** The agent may submit an application
itself only when it's a full match with nothing for a person to look at.
Every rule in `agent/lib/rules.js` must pass: a strong server score and a
strong read from Claude with no concerns, no blocking or warning fit checks,
Greenhouse/Lever/Ashby, one page, one submit button, no CAPTCHA or password
box, every required field filled from the profile, the resume attached, no
AI-written or Claude-typed answers, and under the daily caps. The config's
mode must be `submit` (the default is `dry_run`, which only reports "would
submit"). Before a run that submits, Claude lists the jobs and waits for the
user's yes in chat. Everything else stays a human click: the agent leaves it
filled in its tab as `prepared` or `needs_you`.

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
| `POST /api/agent/queue/{id}` `{"status": "prepared" \| "needs_you" \| "submitted_by_agent", "note": "…"}` | Moves one item and stores a note (encrypted, at most 1,000 characters) for the user to read. `submitted_by_agent` only from `prepared` and within the daily cap (429 over it, 403 when the cap is 0); `submitted_by_agent` → `needs_you` corrects an unconfirmed submit. Any other move answers 403 and is logged as `refused`. |
| `GET /api/agent/jobs/{id}/match` | The resume match for a board job (as on the board) plus the job's description and the picked resume's stored text, for Claude's own read. Logged as a `match` event. |

There's no endpoint for the agent to delete items, read the profile or
answers, or download resume files: the extension in the agent's browser
fills the form with its own (autofill) token.

## Where the human approval sits

```
user queues a job ──▶ agent matches, reviews, fills ──▶ decide_submit
 (web / Telegram /      (server score + Claude's read,     │
  agent queue_add)       extension Fill, no AI drafts)     │
                                                           ├─ every rule passes, mode submit,
                                                           │  user said yes to this run in chat
                                                           │      ──▶ submitted_by_agent
                                                           ├─ passes in dry_run, or only a review
                                                           │  is wanted ──▶ prepared (user submits)
                                                           └─ something missing ──▶ needs_you
```

For `prepared` and `needs_you` the approval is still the user's own click on
the employer's page, then "I applied" on the Queue page.

Answers the agent can't find in the profile go to `needs_you` with the
question in the note; the user answers, never the agent guessing (never
sponsorship, qualifications, EEO or pay). Claude may type an answer the user
gave it (`set_field`), but that application is then never auto-submitted.
