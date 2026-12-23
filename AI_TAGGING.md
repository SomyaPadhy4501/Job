# AI job tags (role + visa sponsorship)

Google's Gemini (free tier, Flash-Lite models) reads each posting's JD once and
decides its role family and the employer's visa-sponsorship policy. The verdict
is written into the same `role_type`, `sponsorship` and `restriction` columns the
regex rules fill, so the board, its filters and the API work exactly as before.

Until 2026-12-22 this ran inside the collect on MINA (qwen3:8b on a home PC
reached through a Tailscale tunnel). The PC was off for every collect checked
(2026-12-20 to 12-22: 0 postings tagged, 230-350 a run left on rules), so MINA
was removed. The Gemini key stays in Vercel's env (AGENTS #4: no AI keys in
GitHub Actions), so the tagging moved to the site.

## How it works

1. The collect (GitHub Actions) saves postings with rule tags, as always.
2. `ai-tag.yml` runs after each collect that stored postings (and after
   `collect-source`) and calls the live site's **`POST /admin/ai-tag`**
   (`src/api/server.js`, Node function, `CRON_SECRET` bearer) every 30+ s
   (`.github/scripts/ai-tag.sh`, up to 40 calls).
3. Each call (`src/services/ai-tagger.js` `tagStored`, 45 s budget) reads US
   postings the model hasn't read yet: entry and mid-level first, then newest,
   first seen within the board's 7 days, hidden ones left out (a refusal or
   clearance the rules read stands whatever the model says). Postings go
   **six to a request** (`AI_TAG_BATCH`, see "Batching"), four requests at a
   time over the paced pool.
4. For each posting, the model (`src/services/ai-tags.js`) returns role,
   specialty, sponsorship reason and the verbatim JD sentence as evidence.
   `validate()` checks each answer against that posting's own JD: it rejects
   answers whose evidence isn't really in the JD or doesn't support the
   verdict, and gives the model one correction for that posting alone.
5. The verdict is saved with `ai_tag_key` = `<version>:md5(title|description)`
   of the text it read (migration 028), the model's name and the quote.

**Sponsorship mapping**: JD offers → `YES`; JD refuses → `NO` (and the board's
no-sponsorship restriction); JD silent / case-by-case / transfers only → the
employer's USCIS H-1B record decides (≥3 approvals → `YES`, else `UNKNOWN`), the
same fallback the rules use; conflicting → `UNKNOWN`.
**Role**: the model's family. If it says `OTHER`, the rule family is kept.

**Keeping verdicts.** Every later collect re-derives rule tags, but
`upsertJob` (`src/db/pg.js`, `src/db/sqlite.js`) keeps the AI verdict while the
posting's stored text still matches `ai_tag_key`, and clears the key when the
text changes, so an edited posting is read again. `backfill-derived` and
`reclassify` keep it the same way, per row. Workday, the scraper and
`/admin/ingest` rows are covered too: all of them go through `upsertJob`.

**When the model can't answer**: an answer rejected twice keeps the rule tags
and is marked `<version>-no:…`, so it isn't asked again until its text changes.
Postings a call didn't reach (time budget, Gemini overloaded, every model's
daily quota spent) stay unread and are read by a later call.

## Batching

Gemini's free tier counts requests a day, not postings: one request per
posting spent both models' daily quota after about 470 postings
(2026-12-22: the 08:17 UTC run tagged 354 and hit the quota at call 24 of 40,
the 16:13 run tagged 12), so the 9,419-posting backlog would take about 20
days. One request now carries several postings:

- `classifyBatch` sends postings as a JSON array with ids `1`..`N` under a
  batched system prompt (the same rules as the one-posting prompt, which is
  unchanged and still used for corrections). The strict schema asks for
  exactly `N` results and limits each `id` to the ids sent.
- Each answer is matched to its posting by id and validated against **that
  posting's** excerpt, so a quote copied from another posting in the batch is
  rejected. A rejected answer gets its one correction alone (the one-posting
  prompt with that answer and the check it failed). A posting the reply left
  out, or answered twice, is asked alone from the start.
- A batch stops growing at 6 postings or about 40,000 characters of JD text
  (each JD is cut to 9,000 first). The stall limit grows 2 s per extra posting.
- A batched request that fails as a whole (503s, stall, spent quota, the
  call's budget) fails all its postings the same way: they stay unread.
- Each call reports `requests` (answered requests, corrections included)
  beside `asked`/`tagged`, so postings per request can be read off the log.
- A call reads up to 200 unread postings from the DB (was 60).

**Measured 2026-12-22** (production key, both models):

- The quota: Gemini's 429 names `GenerateRequestsPerDayPerProjectPerModel-FreeTier`
  with `quotaValue` **500**: 500 requests a day per model, 1,000 for the pool,
  reset about 08:00 UTC. Near the cap a few requests still get through.
- `npm run tags:check`: **7/7** batched, 6 a request (2 requests) and all 7 in
  one request (`AI_TAG_BATCH=8`, 1 request); no correction needed. Same
  verdicts as the one-posting prompt.
- 40 real recent US postings that already held a one-posting verdict
  (`role-sponsor-v3`, read from the public `GET /jobs/:id`), batched 6 a
  request: **30 tagged in 5 requests** (6.0 postings a request, no correction,
  none rejected) before the day's quota closed; the other 10 got no request
  through. Against the stored verdicts: **0 sponsorship changes**, 1 different
  quote for the same verdict (Caterpillar: "…available for eligible
  applicants." for "…available with this position."; both in the JD), and 2
  role changes on borderline postings: Mount Thor "Member of Technical Staff,
  Storage" SWE → DATA_ENG (distributed storage systems: the batched answer
  reads worse) and Cisco "Software Engineer" SECURITY → SWE (full-stack work
  on a security module: either fits). No systematic change, so `VERSION` is
  unchanged and stored verdicts stay.
- So: **about 6 postings a request** (37 postings in 7 requests across both
  checks). One posting a request read about 470 postings on a day's quota;
  six a request reads about 6 × 470 ≈ **2,800 postings a day** on the same
  quota (at most 6,000 if every one of the 1,000 requests went to tagging),
  so the 9,419-posting backlog takes 3-4 days instead of about 20. (Since
  the 7-day retention of 2026-12-22 the board holds about 2,650 postings, so
  the whole backlog is about a day.)

## Models and limits

`src/services/model-options.js`: Gemini's OpenAI-compatible endpoint with the
pool `gemini-3.1-flash-lite`, `gemini-3.1-flash-lite-preview` (each its own
free quota, 15 requests a minute and 500 a day, measured on the project's key
2026-12-22).
The pool paces each model, sends a request to whichever model is free, moves on
from a model that answers 503 or stalls for 12 s, and sets aside a model whose
daily quota is spent (Gemini's 429 names the quota) or that no longer exists.
The models the drafts and match review use (`crates/accounts/src/gemini.rs`)
are left out, so tagging never spends their quota.

Measured 2026-12-22: the 7 labeled postings 7/7 (about 1 s each); 40 real
recent postings from the live DB: 37 tagged, 3 rejected by validation (rule
tags kept), 11 role changes (spot-checked: Meta "Software Engineer" for
robotics AI infrastructure → MLE, Amgen "Associate Data Scientist" for
cybersecurity AI → SECURITY), 0 sponsorship changes. Rejected outright: Gemma 4
and every full Flash model (503/429 on most requests on the free tier) and
`gemini-2.5-*` (closed to new users). The daily cap (500 requests per model,
named in the 429) is the limit that matters; when it's reached the call reports
`quota: true` and the rest waits for the next day's runs.

## Settings

| Variable | Where | Meaning |
|---|---|---|
| `AI_TAGGING` | repo **variable** | `true` runs `ai-tag.yml`. Anything else: no AI tagging (stored verdicts stay). |
| `GEMINI_API_KEY` | **Vercel** env | Already there (drafts use it). Without it the endpoint answers 503. |
| `AI_TAG_MODELS` | Vercel env, optional | Comma-separated model ids replacing the pool. |
| `AI_TAG_RPM` | Vercel env, optional | Requests a minute per model (default 15, the free tier). |
| `AI_TAG_CONCURRENCY` | Vercel env, optional | Requests in flight at once (default 4 for Gemini, 1 for `AI_MODEL_URL`). |
| `AI_TAG_BATCH` | Vercel env, optional | Postings per request, 1-10 (default 6 for Gemini, 1 for `AI_MODEL_URL`). `1` goes back to one posting a request. |
| `AI_TAG_CALL_SECONDS` | Vercel env, optional | One call's budget, 5-50 (default 45; the function's `maxDuration` is 60). |
| `AI_MODEL_URL`, `AI_MODEL`, `AI_API_KEY`, `AI_STRUCTURED` | Vercel env, optional | Any other OpenAI-compatible chat endpoint instead of Gemini (wins when set). |
| `CRON_SECRET` | repo secret + Vercel | The only secret the workflow sends. |

Bump `VERSION` in `src/services/tag-key.js` when the prompt, validation or
models change enough that every posting should be read again.

## Local

```sh
npm run tags:check     # the configured model on 7 labeled postings (no DB); needs GEMINI_API_KEY in .env
AI_TAG_BATCH=1 npm run tags:check   # the same, one posting a request
```

The endpoint runs locally too (`npm start`, then `POST /admin/ai-tag` with
`Authorization: Bearer $CRON_SECRET`) against SQLite or `DATABASE_URL`.

Each call logs `tags.call` with `asked`, `tagged`, `failed`, `saved`, `requests`,
`remaining`, `unavailable`, `quota`, `byModel`, `setAside`, `roleChanged`,
`sponsorshipChanged`; the workflow prints each reply.

## Turning it off

Set the repo variable `AI_TAGGING` to anything but `true`. Verdicts already
stored stay until a posting's text changes; to drop them all, clear
`ai_tag_key` and run `backfill-derived` (rules then decide every row).
