# context.md — migrations/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Plain-SQL PostgreSQL (Neon, pgvector) schema history for the job board: the `jobs` table and collection log (001-003, 006, 012, 013, 022, 028), the Rust-only account/queue/voice/Alexa tables (004+), and per-feature additions. Head is **030**. SQLite (local dev) is created by `src/db/index.js`, not from these files.

## How it fits
- **Applied by:** `.github/workflows/migrate.yml` (manual, `verify` or `apply`; runs `psql -v ON_ERROR_STOP=1 -f` over `migrations/*.sql` in glob/name order, **every file every time**) and by `.github/workflows/rust.yml` (applies all files twice against `pgvector/pgvector:pg17` to prove re-run safety). Also `docker compose` local Postgres (compose.yaml) uses them.
- **Read by:** Node `src/db/pg.js` (jobs table), Rust `crates/db` (everything else), `crates/api/tests`.
- **Contract:** migration must be applied BEFORE deploying code that reads it; otherwise the feature's routes answer 503/500 (and a missing `jobs` column breaks every `/jobs` request because the select list is explicit). `rust.yml` triggers on any change under `migrations/**`.

## Files
| File | What it adds | Key objects | Notes |
|---|---|---|---|
| `001_init.sql` | Base schema | `jobs` (dedupe_key unique, source, company, title, location, apply_url, description, sponsorship, role_type, is_entry_level, category...), `collection_runs`, indexes | Mirrors SQLite schema |
| `002_add_restriction.sql` | Clearance/ITAR/citizenship flag | `jobs.restriction TEXT NOT NULL DEFAULT ''` | Prereq of `backfill-derived.yml` |
| `003_add_yoe_min.sql` | Years-of-experience minimum | `jobs.yoe_min INTEGER DEFAULT -1` | |
| `004_accounts.sql` | Accounts, resumes, answer bank (Rust only) | `users`, `sessions`, `api_tokens`, `resumes`, `profiles`, `answers`, `usage_counters`, `audit_events`, `object_deletions` + trigger queueing object deletion | Many columns are app-encrypted BYTEA (R-E4) |
| `005_resume_sources.sql` | LaTeX source per resume, cleanup of replaced files | `resume_sources`, trigger `trg_resumes_queue_replaced_object` | |
| `006_missed_runs.sql` | Closed-posting tracking | `jobs.missed_runs` | |
| `007_alerts.sql` | Alerts, linked chats, apply queue | `job_alerts`, `alert_sent_jobs`, `chat_links`, `chat_link_codes`, `apply_queue`, `apply_events` | |
| `008_alerts_telegram_only.sql` | Alerts Telegram-only | default channels `{telegram}`; UPDATE/DELETE of email channel and `alert_email` counters | Data-changing but idempotent |
| `009_gmail_connections.sql` | Read-only Gmail connector grant | `gmail_connections` (encrypted grant/access data) | R-E9 |
| `010_workday_login.sql` | One Workday login per user | `workday_logins` (encrypted) | R-E10 |
| `011_resume_match.sql` | Resume match | `resumes.text` (encrypted), `job_match_cache`, `match_choices`, `apply_queue.resume_id` | |
| `012_reposts.sql` | Repost tracking | `job_history`, `jobs.repost_count`, `jobs.listed_since` | Code writes these on every row |
| `013_levels_countries.sql` | Keep senior roles, Germany support | `jobs.is_senior`, `country` (default 'US'), `lang`, `title_en`, `description_en` | R-C3/C4, R-F7 |
| `014_user_stories.sql` | "Your story" documents for AI drafts | `user_stories` (encrypted) | |
| `015_agent_submit.sql` | Apply-agent status | replaces `apply_queue_status_check` with the FULL status list (incl. 023's) | Legacy `submitted_by_agent`. Renumbered note: see ordering below |
| `016_agent_questions.sql` | Agent questions via Telegram | `apply_queue.questions` (encrypted), `chat_pending` | |
| `017_voice.sql` | Siri/voice conversation state | `voice_sessions` (30-min memory) | Voice tokens are `api_tokens` scope 'voice' |
| `018_tailored_resumes.sql` | Server copies of tailored resumes | `tailored_resumes` (one per company per user) | Written again by `tailor::save` since 2026-12-22 (R-J6); the device-only rule of 2026-12-10 that had left it for "Move to this computer" is reversed. No new migration was needed |
| `019_gmail_accounts.sql` | Up to 5 Gmail accounts/user | `gmail_connections.id` becomes the primary key (replaces user_id PK) | Not purely additive; guarded by DO block. Apply just before deploying the API that reads it |
| `020_semantic_match.sql` | AI resume match | `CREATE EXTENSION vector`, `job_embeddings` (vector(768); its HNSW index no longer created, see 030), `resumes.embedding`, `match_reviews` | Needs pgvector |
| `021_agent_claims.sql` | Who works a queue item | `apply_queue.claimed_by` ('pc'/'muse' CHECK; only 'pc' is written since Muse was retired 2026-12-20), `claimed_until` | Sorts before `021_embeddings_1024` |
| `021_embeddings_1024.sql` | Embedding size 768 -> 1024 | alters `job_embeddings.embedding` to vector(1024) (no longer rebuilds the HNSW index, see 030) | Deletes stored job vectors once (re-embedded by embed workflow); no-op when already 1024. Needs 020 |
| `022_board_ai_check.sql` | Board AI check verdicts | `jobs.ai_key, ai_us, ai_country, ai_restriction, ai_note, ai_model` | Kept apart from rule columns |
| `023_auto_apply.sql` | Extension auto-apply | full status CHECK, `apply_queue.auto_apply, summary, summary_sha, approved_sha, claimed_at, answers, resume_id`, `job_id` nullable | Was 015_auto_apply on the feature branch |
| `024_ai_resume_scores.sql` | Cached AI resume scores | `resume_ai_scores` (encrypted), 30-day cleanup | Was 016_ai_resume_scores on the branch |
| `025_alexa.sql` | Alexa account linking | `alexa_codes` (hashed codes), `alexa_links` | Token = `api_tokens` scope 'alexa' |
| `026_workday_to_muse.sql` | Muse handles Workday | `users.workday_to_muse BOOLEAN DEFAULT false` | Unused since Muse was retired (2026-12-20); kept, R-F1 |
| `027_agent_pairings.sql` | Agent installer pairing (keys never in the install command) | `agent_pairings` (secret_hash PK, code_hash unique, user_id set on approval, expires_at; 15 min) | Hashes only; keys made at claim time |
| `027_error_log.sql` | Owner's error page (no Grafana needed) | `error_log` (source, kind, method, route, status, code, location, message, trace_id, release, fingerprint) + indexes on `occurred_at`, `(fingerprint, occurred_at)` | No user id/IP/body (R-A8); 30-day + 50k-row cleanup. Missing = errors not kept, error page 503 |
| `028_ai_tags.sql` | AI role/sponsorship tags (AI_TAGGING.md) | `jobs.ai_tag_key` (`<version>:md5(title|description)` read; NULL = unread), `ai_tag_model`, `ai_tag_quote`; partial index `idx_jobs_ai_tag_unread` | Apply before the code: `upsertJob` reads/writes `ai_tag_key` |
| `029_queue_resume_tailored.sql` | The resume a queued application attaches, picked on the board's Auto-apply step | `apply_queue.resume_tailored BOOLEAN NOT NULL DEFAULT false` (the user approved the company's tailored resume; `resume_id` is then the one it was made from) | Only the choice: the tailored resume is the stored copy of that company (R-J6). Every queue read selects it, so apply before deploying. Number set at merge time: 028 went to `028_ai_tags` on main, so this is 029 |
| `030_drop_embeddings_hnsw.sql` | Frees Neon space: drops `idx_job_embeddings_hnsw` | `DROP INDEX IF EXISTS idx_job_embeddings_hnsw` | 151 MB of the 0.5 GB free tier with 0 scans (2026-12-22); 020/021 edited to stop creating it, since every file re-runs. Index only, no data |
| `031_cover_letters.sql` | AI cover letters | `cover_letters` (encrypted `letter_data`, `object_key` of the PDF, `job_key`, `resume_id`, `superseded`), `idx_cover_letters_job`, delete trigger into `object_deletions` | Apply before deploying `crates/api/src/letters.rs`; without it `/api/autofill/cover` fails and letters are left to the user |
| `032_queue_postings.sql` | The job description of a queued link that isn't on the board | `queue_postings` (`queue_id` PK, encrypted `posting_data`), `idx_queue_postings_user` | Apply before deploying the code that keeps one (`crates/api/src/queue.rs` `keep_posting`). Current head |

## Subfolders
none

## Rules & gotchas
- **R-F1: additive + idempotent.** Use `IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `OR REPLACE`, guarded `DO $$` blocks, one transaction per file. Never edit an already-applied migration's meaning; add a new file. No destructive drops of user data.
- **Ordering:** files run in name order. There are **two `021_` files** (`021_agent_claims.sql` then `021_embeddings_1024.sql`); both must apply cleanly in that order and again on re-run. Since the 2026-12-22 merge there are also **two `027_` files** (`027_agent_pairings.sql`, `027_error_log.sql`), independent of each other. Next new file is `031_*`.
- **Renumbering history:** branch `015_auto_apply` became **023**, `016_ai_scores` became **024**. Because every file re-runs, `015_agent_submit.sql` must set the same full status list as 023 (a narrower CHECK would fail on rows auto-apply wrote). Change status lists in BOTH files together.
- R-E4: new sensitive columns are BYTEA encrypted by the app and bound to table+column+owner; never plaintext user data.
- Apply before code (R-F1); `migrate.yml` is manual only, never triggered by push (DDL must not be a merge side effect).
- Postgres only: keep `crates/db` queries, `src/db/pg.js` and (for `jobs` columns) `src/db/index.js` SQLite schema in step (R-F3).
- `migrate.yml` post-apply check only verifies `restriction`/`yoe_min` and the 004 tables; it does not prove later migrations.

## Change safely
```bash
# local: docker compose up -d (pgvector Postgres), then
for f in migrations/*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f"; done   # run twice to prove idempotency
cargo test --workspace      # rust.yml equivalent; needs DATABASE_URL
```
Update alongside: Rust `crates/db/**` queries, `src/db/pg.js`/`index.js` if `jobs` changes, CODEX.md R-F1 + §4.10 head number, AGENTS.md "head: 0NN", and this table. Then run the `migrate` workflow (verify, then apply) BEFORE deploying.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
