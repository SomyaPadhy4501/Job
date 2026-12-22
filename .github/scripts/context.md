# context.md — .github/scripts/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Bash helpers called by the workflows in `../workflows/`: the slot gate that gives collects a strict 3-hour cadence on top of GitHub's unreliable cron, and four loops that drive the live site's cron endpoints (alerts, job embeddings, board AI check, AI job tags) in small, paced batches.

## How it fits
- **Called by:** `due.sh` from collect/workday/workday-wide/scrape workflows; `send-alerts.sh`, `embed-jobs.sh`, `board-check.sh` from collect.yml (after the collect) and from the on-demand alerts/embed/board-check workflows; `ai-tag.sh` from `ai-tag.yml`.
- **Calls:** `due.sh` uses `gh run list` / `gh api` (needs `GH_TOKEN`, `GITHUB_REPOSITORY`, `actions: read`). The other three `curl` the Vercel site: `POST $SITE_URL/api/cron/{alerts,embed,board-check}` with `Authorization: Bearer $CRON_SECRET` (Rust handlers in `crates/api/src/{alerts,semantic,board_check}.rs`); they need `jq`.
- **Data in/out:** replies are JSON like `{remaining, wait, capped, error}`; scripts log only status and body, never the secret.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `due.sh` | Decides if this trigger should do the work: time is cut into `<slot minutes>` slots from midnight UTC; due when no real run of `<step name>` has started this slot, or the slot's run failed at least `<retry>` minutes ago | `due.sh <workflow file> <step name> <slot min> <retry min>`; writes `due=true\|false` to `$GITHUB_OUTPUT` | Callers pass `180 55`. A run counts only if the named step concluded success/failure (a trigger that skipped itself is ignored). Step name must match the workflow's step text exactly |
| `send-alerts.sh` | Runs due job alerts: up to 20 calls of `POST /api/cron/alerts`, 30 s apart, until `remaining` is 0 | env `CRON_SECRET`, `SITE_URL` | No `CRON_SECRET` -> exits 0 ("no alerts sent"). Retries 3x on timeout/5xx; 401 = secret mismatch with Vercel, 404 = secret unset or under 16 chars (both fail the step with `::error::`) |
| `embed-jobs.sh` | Embeds new/changed jobs for the AI resume match: `POST /api/cron/embed` repeatedly up to `MAX_CALLS` (default 4), sleeping the reply's `wait` (min 30 s; 65 for Gemini) | env `CRON_SECRET`, `SITE_URL`, `MAX_CALLS` | Never fails the step (`set -uo pipefail`, always exits 0 on provider limits/cap/503). 503 = no AI key or migration 020/021 missing |
| `ai-tag.sh` | AI role/sponsorship tags: `POST $SITE_URL/admin/ai-tag` (Node API, not `/api/cron`) up to `MAX_CALLS` (default 40), sleeping the reply's `wait` (min 30 s) | env `CRON_SECRET`, `SITE_URL`, `MAX_CALLS` | Never fails the step. Stops when nothing is left, `quota` (every model's daily quota), model unreachable with nothing tagged, 3 failures in a row; 404 = no/short `CRON_SECRET` on Vercel, 401 = mismatch (warning), 503 = no `GEMINI_API_KEY`, 502 = model refused the key |
| `board-check.sh` | Board AI check: `POST /api/cron/board-check` up to `MAX_CALLS` (default 10; collect uses 6, the workflow default is 120), waits >=30 s (default 40) | env `CRON_SECRET`, `SITE_URL`, `MAX_CALLS` | Never fails the step. Stops on 429/413/refused, 3 failures in a row, daily cap (`BOARD_CHECKS_PER_DAY`) or nothing left. 503 = no `GROQ_API_KEY` or migration 022 missing |

## Subfolders
none

## Rules & gotchas
- R-F10 / R-G5: the slot arithmetic in `due.sh` is the cadence contract for collect/workday/workday-wide/scrape; changing `180`/`55` changes every pipeline's rhythm. The outside scheduler (cron-job.org) relies on it making extra triggers harmless.
- R-G7: calls to the live site must stay >= 30 s apart (Vercel's firewall/DDoS challenge blocks the owner's IP and the extension otherwise). Do not shorten `sleep`/`wait` floors.
- `CRON_SECRET` is whitespace-trimmed (`tr -d '[:space:]'`) in each script because pasted secrets often carry a newline; keep that. Same value must be set in the Vercel project and the repository secrets, and it is the only secret these scripts use (R-E1: no `DATA_KEYS` etc. in GitHub).
- `embed-jobs.sh` and `board-check.sh` deliberately never fail the workflow; `send-alerts.sh` fails once `CRON_SECRET` is set. Preserve those semantics (collect.yml marks embed/check `continue-on-error`).
- `/tmp/*-body` scratch files are written by the scripts (runner only).

## Change safely
```bash
bash -n .github/scripts/*.sh && shellcheck .github/scripts/*.sh   # shellcheck if available
# dry check of the gate (needs gh auth and a repo): 
GITHUB_REPOSITORY=<owner/repo> GITHUB_OUTPUT=/dev/stdout bash .github/scripts/due.sh collect.yml "Run one-shot collect" 180 55
```
Do not run the three site scripts against production casually (they spend AI quotas and send Telegram alerts). Update alongside: the calling workflow(s), the Rust cron handlers' response shape (`remaining`, `wait`, `capped`, `error`), CODEX R-F10/R-G5.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
