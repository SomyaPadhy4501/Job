# context.md — crates/db/src/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
All SQL of the backend, one module per table family. Functions are `async fn name(db: impl PgExecutor<'_>, user_id: Uuid, ...) -> Result<T>` (or take a `Tx` when a transaction/lock is needed). Row structs derive `FromRow`. Content that is user-private arrives and leaves as already-encrypted bytes.

## How it fits
- Callers: `crates/api/src/*` handlers (same-named modules: `queue.rs`->`db::queue`, `alerts.rs`->`db::alerts`, `semantic.rs`->`db::semantic`, ...). Crate root `lib.rs` re-declares the sub-modules and holds users/sessions/tokens/resumes/profile/answers/counters/audit/deletions.
- Calls: Postgres (Neon in prod, pgvector in compose/CI). No `accounts` dependency.
- Public data: the `jobs` table is read here (alerts, matching, voice, board_check, semantic) but written by the Node collectors.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `lib.rs` | Core: error/Result/`Tx`, users, sessions, API tokens, resumes (+source, parse state, default, replace), profile, answers, counters (rate limits), audit log, pending object deletions, sweep, usage | `DbError`, `User`, `user_by_sub/id`, `upsert_user`, `lock_user`, `delete_user`, `Session`, `create_session`, `session_user`, `ApiToken`, `create_scoped_token`, `token_user`, `revoke_token`, `Resume`, `list/lock/delete_resume`, `get/put_source`, `get/save_profile`, `list/upsert/delete_answer`, `get_counter`/`bump_counter`, `audit`, `reserve_object`/`pending_deletions`/`deletion_*`, `sweep`, `usage`, `total_resume_bytes`, `resume_bytes_by_store` (main vs fallback bucket by key prefix) | ~1080 lines; `delete_user` returns object keys to delete from storage |
| `queue.rs` | Apply queue and its `apply_events` log (migrations 007, 023, 029) | `QueueRow` (`resume_tailored`: a tailored pick, migration 029), `list_queue`, `add_to_queue`, `relink` (a queued item to the same job's own listing), `lock_item`, `update_item`, `get_item`, `set_questions`, `Event`/`log_event`, `list_events`, `create_agent_token`, `start_auto`, `reap_stale`, `claim_next`, `auto_apply_counts`, `summary_of`, `save_summary`, `approve`, `update_summary`, `set_resume` (resume and tailored flag), `answers_of`/`set_answers`, `drop_old_summaries` | Reads/writes only; status authority is in `api/src/queue.rs` (R-A5) |
| `claims.rs` | Whether the apply agent (`pc`) holds a queued item (migration 021; Muse's `muse` claims and the Workday setting of 026 retired 2026-12-20) | `claim`, `release`, `on_auto_host` | Skips items extension auto-apply owns (`auto_apply` or ready-ATS hosts) — must match `api::queue::AUTO_APPLY_READY` / `for_auto_apply` (R-J1/J2) |
| `alerts.rs` | Saved alerts and the `jobs` table they match | `AlertRow`, `list/get/insert/update/delete_alert`, `set_all_paused`, `due_alerts`, `claim_alert`/`unclaim_alert`, `mark_sent`, `prune_sent`, `JobRow`, `JobFilter`, `DISQUALIFYING`, `JobQuery`, `matching_jobs`, `job_by_id`, `job_by_url` | `due_alerts`/`claim_alert`/`mark_sent` span users: only the cron route calls them |
| `chat.rs` | Linked chats (Telegram) and one-time link codes; pending answers | `put/take_link_code`, `link_chat`, `chat_user`, `chat_link`, `ChatLink`, `unlink_chat`, `Pending`, `put_pending`, `take_pending` | Chat looked up by keyed hash; id stored encrypted for sending |
| `connectors.rs` | Gmail connections (migrations 009, 019) | `MAX_GMAIL 5`, `GmailConnection`, `gmail_connections`, `add/replace_gmail_connection`, `set_gmail_access`, `touch_gmail`, `delete_gmail_connection(s)` | Grant + access token are encrypted blobs (R-E9) |
| `matching.rs` | Resume match data (migration 011): job rows, resume text, per-job skills cache, choice log | `MatchJob`, `jobs`, `job`, `job_by_urls`, `resume_texts`/`resume_text`/`set_resume_text`, `resumes_missing_text`, `jobs_to_cache`, `cache_job_skills`, `skill_counts`, `record_choice`, `sweep_choices` | |
| `semantic.rs` | pgvector job vectors, encrypted resume vectors, cached AI reviews (migrations 020, 021; no vector index since 030) | `job_vector`, `set_job_vector`, `jobs_to_embed`, `coverage`, `NearJob`, `nearest_jobs`, `resume_vectors`, `set_resume_vector`, `review`/`set_review`/`clear_reviews`, `job_vectors`, `reviews`, `similarity_quantiles` | Vectors bound as text and cast `::vector`; job vector current when model + `text_md5` match |
| `ai_scores.rs` | Cached AI resume scores per user+job (migration 024) | `AiScoresRow`, `get`, `put`, `list`, `drop_old` | Scores encrypted by API; `drop_old` used by 30-day cleanup |
| `board_check.rs` | Which postings the board AI check reads and where verdicts are saved (migration 022) | `CheckJob`, `to_check`, `remaining`, `Saved`, `save`, `hidden` | `ai_key` = md5(title, location, description, check version) |
| `story.rs` | "Your story" docs (migration 014) | `UserStory`, `story`, `put_story`, `delete_story` | Encrypted blob + saved date |
| `tailored.rs` | Stored tailored resumes (migration 018): list, per company, one by resume id, ids for the matching exclusion, insert | `Tailored`, `list`, `for_company`, `get`, `ids`, `NewTailored`, `insert` | Written again by `tailor::save` since 2026-12-22 (R-J6); one per company (unique key); `list` shows stored rows only |
| `letters.rs` | AI cover letters (migration 031) | `Letter`, `NewLetter`, `insert`, `latest` (by job and resume), `get`, `supersede`, `all`, `prune` | Encrypted text; a deleted row's PDF is queued for deletion by a trigger |
| `postings.rs` | The job description kept with a queued link that isn't on the board (migration 032) | `put`, `get`, `all` | Encrypted by the caller; goes with its queue item |
| `voice.rs` | Voice session memory (migration 017) plus read helpers for voice | `VoiceSession`, `session`, `save_session`, `answered_within`, `end_session`, `delete_expired`, `jobs_by_ids`, `job_postings`, `agent_last_seen`, `agent_connected`, `queue_counts`, `recent_changes` | Shared by Siri, web voice and Alexa |
| `pairing.rs` | Agent installer pairing (migration 027): pending pairings by hashed code and secret | `create`, `approve`, `Claim` (`Gone`/`Waiting`/`Approved(user)`), `claim` (deletes on approval or expiry), `delete_expired` | No keys stored; approval sets `user_id`; claim is once |
| `alexa.rs` | Alexa account linking (migration 025): codes and linked accounts | `CodeKind`, `create_code`, `take_code`, `drop_link_codes`, `Link`, `list_links`, `create_link`, `refreshing`, `renew_link`, `unlink`, `delete_expired` | Only hashes of codes/refresh tokens stored; access token is an `api_tokens` row scope `alexa` |
| `errors.rs` | The owner's error log (migration 027): server failures and browser reports, grouped by `fingerprint` (md5 of source/kind/method/route/code/location + message with digits as `#`, made in SQL) | `NewError`, `ErrorRow`, `ErrorGroup`, `insert` (one UNNEST round trip), `groups(days, limit)`, `recent(fingerprint?, trace_id?, limit)`, `drop_old(days, keep)` | Cross-user, no user data: only `api::errors` capture, the owner route and the cleanup call it |
| `workday.rs` | Workday login blob (migration 010) | `WorkdayLogin`, `workday_login`, `put_workday_login`, `delete_workday_login` | Encrypted; only date in clear (R-E10) |

## Subfolders
none

## Rules & gotchas
- R-E4: `user_id` in every user-data WHERE clause; no function may fetch by row id alone for user data.
- Cross-user functions (`due_alerts`, `claim_alert`, `to_check`, `jobs_to_embed`, `resumes_missing_text`, `sweep*`, `delete_expired`, `errors::*`) are for cron/housekeeping/owner only.
- Claim logic here and the auto-apply routing in `crates/api/src/queue.rs` must change together (R-J1/J2).
- Encrypted columns are opaque; do not decrypt here. Resume embeddings encrypted, job embeddings plaintext.
- Prefer transactions (`Tx`, `lock_user`, `lock_item`) for quota-then-insert flows (resume uploads, queue moves).

## Change safely
```bash
docker compose run --rm cargo test --workspace
docker compose run --rm --entrypoint sh cargo -c "cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings"
```
New table/column: add additive idempotent migration in `/migrations` (applied before deploy), update row struct and query here, handler in `crates/api/src`, and cover it in `crates/api/tests/api.rs`. Unit tests inside this crate are minimal (only `alerts.rs` has one); the API integration tests are the real coverage.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
