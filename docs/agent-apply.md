# An apply agent: how it would plug in

Status: there is no separate agent. The extension's **auto-apply** (phase 1,
extension 1.26.0, migrations/015_auto_apply.sql) is the one thing that fills
and submits for the user, under the rule below. This note says what each
actor may do, through which interface, and where the human step sits.

## The rule

**Nothing submits an application the user didn't approve, exactly as they
approved it.** The extension's auto-apply submits only a job whose filled
summary the user read on the Queue page and approved with its hash
(`approved_sha == summary_sha`); the server refuses `submitted` for anything
else and logs the attempt as `refused`. An agent token can still move a job
to `prepared` or `needs_you` and nothing else. Only the user, signed in on
the web page, approves (`POST /api/me/queue/{id}/approve`), and only the user
can set `submitted_by_you` (or `skipped`).

Before this (until 1.25.0) the rule was "nothing ever submits". The change
is the owner's call: check it with the repository owner before merging.

## The queue

`apply_queue` (migrations/007_alerts.sql) holds one row per job the user
wants to apply to: a board job, or (migration 015) a link pasted from
anywhere, with no job id. Statuses:

| Status | Meaning | Who sets it |
|---|---|---|
| `queued` | The user wants to apply (with `auto_apply`: waiting for the extension, shown "Pending"). | the user (web, Telegram `/apply`) |
| `filling` | Auto-apply: the extension is filling it in a background window ("Pending"). | **extension only** (from `queued`) |
| `prepared` | Prep done. Auto-apply: the summary of what was filled waits for the user ("Approval needed"). | extension (from `filling`), agent, user |
| `approved` | The user approved that summary; waiting for the extension to submit it. | **user only**, through `/approve` |
| `submitting` | The extension is submitting the approved summary. The user can't change it meanwhile. | **extension only** (from `approved`) |
| `submitted` | The extension submitted it, and the page confirmed. | **extension only**, with an approval of the summary it holds |
| `needs_you` | Stuck (a question nothing could answer, a CAPTCHA, a changed form, an account to create). | extension, agent, user |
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
| `GET /api/agent/queue` | The user's open items (`queued`, `prepared`, `needs_you`), at most 50, and `maySet: ["prepared", "needs_you"]`. Logged as a `list` event. |
| `POST /api/agent/queue/{id}` `{"status": "prepared" \| "needs_you", "note": "…"}` | Moves one item and stores a note (encrypted, at most 1,000 characters) for the user to read. Any other status, or an item already `submitted_by_you`/`skipped`, answers 403 and is logged as `refused`. |

That's all. There's deliberately no endpoint for the agent to submit,
delete, or read the user's profile or resumes through this token.

## Where the human approval sits

```
user queues a job ──▶ agent prepares ──▶ status: prepared ──▶ USER reviews and
 (web / Telegram)     (drafts, fills)     (note says what      clicks Submit on the
                                           it did)              employer's site
                                                                     │
                                                    user marks "I applied" ──▶ submitted_by_you
```

The approval step is the user's own click on the employer's page, then
"I applied" on the Queue page. An agent that fills a form in a browser tab
must stop before the submit button and set `prepared`. (Auto-apply, above,
is the one path where the extension presses Submit, after the user's
approval on the Queue page.)

## Auto-apply (phase 1, extended in phase 2)

Any https job link except LinkedIn, Indeed, Glassdoor, ZipRecruiter and
Monster. Precise rules for Workday, Oracle, Greenhouse, Lever, Ashby,
Workable, Rippling, Recruitee, Pinpoint, Gem and SmartRecruiters
(`extension/apply-flows.js`); careful general rules elsewhere. Phase 2 signs
in or creates the account with the user's job-site login (when they allow
it), reads emailed codes from Gmail, and walks multi-step forms up to the
last step, which is never pressed before the approval. Started
from "Auto-apply" on the board or the Queue page (`POST /api/me/queue`
`{jobId, auto: true}`, or `POST /api/me/queue/{id}/auto`), at most
`AUTOAPPLY_PER_DAY` (default 20) starts a day per user.

```
user: Auto-apply ──▶ queued ──▶ extension: next ──▶ filling ──▶ PUT summary ──▶ prepared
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
| `POST /api/autofill/autoapply/next` | Claims the user's next job: an `approved` one to submit first (with its summary and hash), else a `queued` auto-apply one to fill. A job stuck in `filling`/`submitting` for 15 minutes turns to `needs_you` first. |
| `PUT /api/autofill/autoapply/{id}/summary` | What was filled (encrypted, at most 200 KB): `prepared`, or `needs_you` when `missing` lists required questions. Only from `filling`. |
| `POST /api/autofill/autoapply/{id}/result` `{outcome, reason}` | `submitted` (only from `submitting`, only with the approval of the summary it holds) or `needs_you`. |
| `GET /api/autofill/autoapply/{id}` | One job's application address and the answers the user typed for it, for "Open and fill" (nothing changes). |

Answers the user types on the Queue page for questions a fill couldn't answer
(`POST /api/me/queue/{id}/auto {answers}`) are kept with that job, encrypted,
and sent with its next fill.

In the extension (`extension/autoapply.js`, the auto-apply half of
`extension/autofill.js`): one job at a time; the worker asks the board right
after the board's own page nudges it (`job-board:auto-apply` through
`board-version.js`) and otherwise every 30 minutes. A submit run fills the
form again without AI, types the approved answers into boxes the fill left
empty, then stops unless every field holds what was approved and no new
required question appeared; it ticks only the required agreements listed in
the summary and presses the form's one Submit button. It never solves a
CAPTCHA, signs in or creates an account. Summaries are deleted 30 days after
the job is finished (daily cleanup).

## What an agent would still need (not built)

- Something to run it: the extension (a "Prepare" button per queued job that
  opens the job and fills it with the existing autofill, then calls
  `POST /api/agent/queue/{id}`), or a separate program holding an agent token.
- Answers it can't find in the profile go to `needs_you` with the question in
  the note; the user answers on the site, never the agent guessing
  (CURSOR.md §6: never guess sponsorship, qualifications or EEO answers).
- Rate limits per agent token, if an agent ever runs unattended.
