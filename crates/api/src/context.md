# context.md — crates/api/src/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The `/api/*` HTTP layer (Axum). `lib.rs` defines `Config` (all env-driven settings and daily caps), `AppState` (pool, keyring, storage, Google/Gmail verifiers, Gemini/Groq/embedder clients) and `router()`. Every other file is a handler module for one feature. Handlers authenticate, enforce quotas and status rules, call `db` for SQL and `accounts` for crypto/AI logic, and return JSON.

## How it fits
- Shared by `/api/server.rs` (Vercel) and `bin/dev.rs`. Callers: web (cookie), extension (`autofill` token), apply agent (`agent`), Siri (`voice`), Alexa (`alexa`/Amazon signature), Telegram, cron.
- Calls `db::*` (all SQL) and `accounts::*` (crypto, parsing, matching, AI bodies). Outbound HTTP via `reqwest` (Gemini/Groq/Cloudflare/Telegram/GitHub/Greenhouse/Lever/Ashby/Gmail/Google).
- Logging: use `tracing::{info,warn,error}!`, not `eprintln!` (only `telemetry.rs` uses `eprintln!`, before a subscriber exists). An `error!` inside a request marks its trace failed.
- Router layers (`lib.rs`): **cookie_routes** = `http::csrf` then `auth::session_layer`; **token_routes** = handlers with their own extractors (`autofill::TokenUser`, `queue::AgentUser`, `voice::VoiceUser`, cron secrets, Telegram secret header, Amazon signature); public: `/api/health`, `/api/health/db`, `/api/cron/cleanup`. Global: `telemetry::trace_request` (outermost, `from_fn_with_state`: it writes errors to `error_log`) and `CatchPanicLayer`, 256 KB JSON body limit (`MAX_JSON_BODY`; uploads/latex `MAX_UPLOAD_BODY`, assist `assist::MAX_BODY`), `Cache-Control: private, no-store`, `nosniff`.

## Route-group -> file map
| Route group | Auth | File(s) |
|---|---|---|
| `/api/auth/{config,google,dev-login,me,logout,logout-all}` | public / session | `auth.rs` |
| `/api/me/resumes*` (upload, file, reparse, history, latex, source) | session+CSRF | `resumes.rs` |
| `/api/me/tailor`, `/tailor/evidence`, `GET`/`POST /me/tailored` | session | `tailor.rs`, `stack_scout.rs` |
| `/api/me/profile`, `/profile/import/{id}` | session | `profile.rs` |
| `/api/me/answers*` | session | `answers.rs` |
| `/api/me/tokens*`, `/me/export`, `DELETE /me` | session (+recent sign-in) | `account.rs` |
| `/api/me/jobs/{id}/match`, `/match/choice`, `/jobs/fit`, `/resumes/{id}/jobs`, `/match/review` | session | `matching.rs`, `semantic.rs` |
| `/api/me/jobs/{id}/ai-scores` | session | `ai_scores.rs` |
| `/api/me/queue*`, `/me/agent-tokens` | session | `queue.rs` (+`links.rs`) |
| `/api/me/alerts*`, `/api/me/chat*` | session | `alerts.rs`, `chat.rs` |
| `/api/me/voice`, `/me/voice-tokens`, `/api/voice` | session / bearer `voice` | `voice.rs` (+`speech.rs`, `voice_ai.rs`) |
| `/api/me/alexa*`, `/api/alexa`, `/alexa/token`, `/alexa/authorize` | session / Amazon-signed / OAuth | `alexa.rs`, `alexa_verify.rs` |
| `/api/me/workday-login` | session | `workday_login.rs` |
| `/api/me/story` | session | `story.rs` |
| `/api/me/cover/{id}`, `/api/me/cover/{id}/file` | session | `letters.rs` |
| `/api/me/connectors*`, `/api/connectors/gmail/callback`, `/api/autofill/gmail*` | session / bearer `autofill` | `connectors.rs` |
| `/api/autofill/{profile,resumes,resumes/{id}/file,tailored,tailored/{key}/file,answers,draft,cover,cover/{id}/file,match,match-answers,form-schema,queue,autoapply/*,workday-login}` | bearer `autofill` | `autofill.rs`, `drafts.rs`, `letters.rs`, `matching.rs`, `answer_match.rs`, `form_schema.rs`, `queue.rs`, `workday_login.rs` |
| `/api/capture/jobs` | bearer `autofill` (opt-in sharing) | `capture.rs` |
| `/api/agent/{queue,queue/{id},claim,summary,notify,jobs/{id}/match,assist,tailored,tailored/{key}/file}` | bearer `agent` | `queue.rs`, `matching.rs`, `assist.rs` |
| `/api/agent/pair`, `/api/agent/pair/claim` (no key yet), `/api/me/agent-pair` | per-IP limits / installer secret / session+CSRF+recent | `pairing.rs` |
| `/api/telegram/webhook` | Telegram secret header | `telegram.rs` (+`chat.rs`, `notify.rs`) |
| `/api/cron/{alerts,embed,board-check,cleanup}`, `/api/admin/usage` | cron secret / owner | `alerts.rs`, `semantic.rs`, `board_check.rs`, `housekeeping.rs` (`roles.rs` for `Owner`) |
| `/api/admin/errors` | owner (404 else, 401 signed out) | `errors.rs` |
| `/api/health`, `/api/health/db` | none | `lib.rs` |
| `/api/telemetry/browser` | none (60 reports/min per instance) | `telemetry.rs` (stores via `errors.rs`) |

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `lib.rs` | `Config` (+`from_env`, defaults), `AppState`/`Inner`, `router`, health, `MAX_JSON_BODY` | `Config`, `AppState::{new,from_env,from_env_with,with_gmail,pool,keyring}`, `router` | Add every route here; adding env => `Config::from_env`. `max_storage_bytes` (`R2_MAX_BYTES`) and `max_fallback_bytes` (`FALLBACK_MAX_BYTES`) are the two buckets' budgets; health shows `fallbackStorage`. `agent_poll_slot_minutes` (`AGENT_POLL_SLOT_MINUTES`, default 60, held to 1..1440) sets the apply agents' shared slots |
| `error.rs` | `ApiError` -> JSON `{error, code}` with status; tags the response with `telemetry::ErrorCode` | `ApiError`, `ApiResult` | Messages never carry user data/SQL |
| `telemetry.rs` | OpenTelemetry: `tracing` subscriber (stderr + OTLP logs with file:line), a server span per request (`trace_request` middleware, honours `traceparent`, answers `x-trace-id`), `http.server.request.duration`, one `http.server_error` log per 5xx, panic hook + `CatchPanicLayer` handler, flush-before-answer on Vercel, browser error intake | `init`, `trace_request`, `panic_response`, `browser`, `ErrorCode`, `TRACE_HEADER`, `MAX_BROWSER_BODY` | Exports only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (the owner's error page in `errors.rs` needs nothing); `x-trace-id` is always sent (random id when not exporting); route templates only, never bodies/ids/IPs (R-A8). Sends through workspace reqwest 0.12 (no aws-lc). Dashboard field names: `observability/grafana/context.md` |
| `errors.rs` | The owner's error page with nothing to set up: `CaptureLayer` (tracing layer, installed by `telemetry::init`) copies a request's ERROR events (file:line, panic location) into a task-local buffer (`capturing`, run by `trace_request`); `rows_for_request` turns a 5xx + events into rows; `store` writes them to `error_log` (best effort, 1 s timeout, `Config::error_rows_per_minute` per instance); `scrub` blanks URL paths, e-mails, token-like runs; `route_shape` turns ids into `{id}`; `list` = `GET /api/admin/errors?days&group&trace` | `CaptureLayer`, `capturing`, `rows_for_request`, `store`, `scrub`, `route_shape`, `list`, `KEEP_DAYS 30`, `KEEP_ROWS 50000` | Works with OTel off. Only events inside a request are kept (not spawned tasks). Never store a user id/IP/body (R-A8); the store failure logs at `warn`, never `error` (would capture itself) |
| `http.rs` | Cookies, client IP, `JsonBody`, id parse, quota periods, CSRF layer | `csrf`, `set_cookie`, `cookie`, `client_ip`, `parse_id`, `today`, `this_month`, `attachment` | CSRF = `X-Requested-With: fetch` + same-site Origin (R-E5) |
| `roles.rs` | Roles, deny by default | `Role`, `Owner` extractor (Google `sub` in `OWNER_SUBS`) | Tokens never grant Owner |
| `auth.rs` | Google sign-in, sessions, rate limits | `Signed`, `session_layer`, `rate_limit`, `config`, `google_sign_in`, `dev_login`, `clear_cookies`, `SESSION_DAYS 30`, `ABSOLUTE_DAYS 90`, `REAUTH_MINUTES 10` | Cookie `__Host-jb_sid` when secure |
| `account.rs` | Extension tokens, export, account deletion | `list_tokens`, `create_token`, `revoke_token`, `export`, `delete_account` | Need recent sign-in; export includes each feature's `export_json` |
| `resumes.rs` | Upload/list/review/retag/default/delete/download/reparse, LaTeX source+save, history; which bucket a new file goes to | `upload`, `parse_and_store`, `file_response`, `put_history`, `MAX_SOURCE_BYTES`, `new_object_key` (main bucket while `R2_MAX_BYTES` has room, then the fallback one under `fallback/`, else 503), `bucket_for` (pure) | Quotas under user-row lock; type by bytes. Every upload site (upload, LaTeX save, `tailor::save`) takes its key from `new_object_key` |
| `profile.rs` | Encrypted profile with optimistic versioning (409) | `load`, `show`, `save`, `import`, `import_parsed` | `sources` records user vs resume |
| `answers.rs` | Answer bank | `all`, `upsert` (saves + adds to the answer index), `store` (saves only; batch callers index after), `list`, `save`, `remove` (also leaves the index) | Used by Telegram/queue to save answers |
| `answer_index.rs` | Keeps the Pinecone answer index in step and searches it | `added`, `removed`, `forget_user`, `nearest`, `indexable` | Best-effort only; fingerprint in `usage_counters` (`user:<id>`/`answer_index`/`v1`) triggers a rebuild on drift; global cap `Config::answer_index_ops_per_day` (R-D2 exception) |
| `answer_match.rs` | `POST /api/autofill/match-answers` | `match_answers`, `match_for`, `MATCHES_PER_DAY 300` | Model only names which saved answer fits (R-A8) |
| `assist.rs` | `POST /api/agent/assist` stuck-page helper | `assist`, `ASSISTS_PER_DAY 200`, `MAX_SHOT_BYTES` | Screenshot never stored |
| `autofill.rs` | Extension's read/write routes; `TokenUser` extractor | `SCOPE "autofill"`, `TokenUser`, `profile` (incl. `agent: { connected, seenAt }`), `resumes`, `resume_file`, `save_answers` | Cookies never read here |
| `drafts.rs` | `POST /api/autofill/draft` AI-drafted answers (Groq -> Gemini) | `Settings`, `draft` | Drafts flagged for review; never submitted |
| `letters.rs` | AI cover letters: one per job and resume, text encrypted, PDF in the resume bucket (migration 031) | `write`, `autofill_file`, `show`, `file`, `supersede` ("New AI answers" has another written), `export_json`, `LETTERS_PER_DAY 40`, `MAX_LETTERS 200` | A letter never changes: the one an approved application names is the one sent (R-A1) |
| `ai_scores.rs` | AI resume scores per job, kept 30 d | `show`, `rescore`, `export_json` | Encrypted (`Field::AiScores`) |
| `matching.rs` | Resume match endpoints (board, extension, agent), choice log | `for_board`, `for_agent`, `for_extension`, `choose_on_board`, `choose_in_extension`, `load_resumes`, `cron` | |
| `semantic.rs` | Embeddings (Cloudflare/Gemini), pgvector search, AI review, embed cron | `Settings`, `Embedder`, `similarities`, `review`, `fit_for_list`, `jobs_for_resume`, `review_providers`, `forget_resume`, `cron` | Review chain Gemini -> Groq -> Cloudflare; embed cron answers `wait`/`capped`; review cache key takes resumes by id (old ranking-order keys still accepted) |
| `board_check.rs` | `POST /api/cron/board-check` (CRON_SECRET) | `cron` | Uses `accounts::board_check` + `db::board_check` |
| `queue.rs` | **Apply queue, status authority**, auto-apply, agent surface (~2500 lines) | `STATUSES`, `USER_TARGETS`, `SUBMIT_MOVES`, `EXTENSION_MOVES`, `AUTO_APPLY_READY/BLOCKED/KNOWN`, `AgentUser`, `add`, `list`, `approve`, `auto_next`, `auto_item`, `auto_result`, `agent_list/add/set/claim/summary/notify`, `PC`, `PC_CLAIM_MINUTES 20`, `for_extension`, `add_extension`, `export_summaries`, `MAX_SUMMARY_BYTES`, `next_poll_at`, `Pick` (the resume picked on the board's Auto-apply step: `resumeId`, `resumeTailored`, migration 029), `resume_for_extension` (`local:<company key>` for a tailored pick) | R-A1/A5/J1/J2: see rules below. `agent_list` adds `nextPollAt`/`pollAfterSec`/`pollSlotMinutes` (idle agents ask at shared slots, so one Neon wake serves every runner); the user's `list` adds `agent: {seenAt, nextPollAt, slotMinutes}` (`db::voice::agent_last_seen`) |
| `pairing.rs` | Agent installer pairing: `start` (code + secret, 15 min, 20/IP/day), `approve` (signed-in, recent, 20/user/day), `claim` (202 waiting, 200 once with the agent key + `AGENT_BROWSER` autofill key, 404 gone; turns off older agent keys only once there is room) | `start`, `approve`, `claim`, `PAIR_MINUTES`, `AGENT_BROWSER` | Migration 027; label must match `web/src/connections.js` |
| `voice.rs` | Voice conversation core (Siri + web box) | `VOICE_SCOPE`, `VoiceIn`, `Said`, `VoiceUser`, `siri`, `web`, `converse` | ~1870 lines; also used by Alexa |
| `voice_ai.rs` | Groq intent/answer for voice, pace budgets | `Pace`, `understand`, `read_command`, `spoken_answer`, `models` | Falls back to `speech::parse` |
| `speech.rs` | Rule-based spoken-sentence parser | `Intent`, `Ask`, `Window`, `Target`, `parse`, `ask_of` | STT-mistake tolerant ("cue them") |
| `alexa.rs` | Alexa skill, OAuth account linking, interaction model | `ALEXA_SCOPE`, `Settings`, `skill`, `token`, `authorize`, `authorize_with_code`, `link_code`, `unlink`, `redirect_ok`, `interaction_model` | R-J9; real Alexa unverified |
| `alexa_verify.rs` | Verifies Amazon signature/cert chain/timestamp | `check`, `cert_url_ok`, `timestamp_ok`, `MAX_SKEW_SECONDS 150` | Disable only via `ALEXA_VERIFY_REQUESTS` in tests; fixtures in `tests/fixtures/alexa` |
| `alerts.rs` | Alert CRUD + alert run to Telegram | `Spec`, `Filters`, `list/create/update/remove/preview`, `run`, `MAX_ALERTS 10` | Alerts only `country='US' AND is_senior=0` (R-C3) |
| `chat.rs` | Channel-agnostic chat commands (link, search, queue, answers) | `Channel`, `Incoming`, `Command`, `handle`, button constants | ~1200 lines |
| `telegram.rs` | Telegram adapter: webhook, HTML/markup, agent notifications | `webhook`, `agent_update`, `agent_note`, `agent_message`, `SECRET_HEADER` | Secret-header checked |
| `notify.rs` | Outbound Telegram send | `Settings`, `send_telegram(_html)`, `answer_callback`, `Sent` | No bot token => logs and no-ops |
| `connectors.rs` | Gmail connector (OAuth+PKCE+OIDC), extension code/verify-link reads | `gmail_start`, `gmail_callback`, `gmail_disconnect(_one)`, `ext_status`, `ext_code`, `revoke_row`, `export_json`, `READS_PER_DAY 2000` | Read-only scope; up to 5 accounts (R-E9/J10) |
| `capture.rs` | `POST /api/capture/jobs` shared listings | `share`, `clean_listing`, `MAX_PER_REQUEST 200` | Uses owner's collect token server-side only |
| `form_schema.rs` | `GET /api/autofill/form-schema` from Greenhouse/Ashby public APIs | `form_schema`, `parse_target`, `greenhouse_fields`, `ashby_fields` | Only two fixed public APIs fetched |
| `links.rs` | Pasted job links on Queue: clean, name via Greenhouse/Lever/Ashby | `clean_link`, `posting_api`, `names_for` | Nothing about the user sent out |
| `posting.rs` | Reads a pasted link's posting (company, title, description): the posting API of Greenhouse, Lever, Ashby, Workday and Workable, else the page's `JobPosting` data, else its own words | `read(url, look_up)`, `never_read`, `Posting`, `MAX_DESCRIPTION 30000` | The address is the user's, so only public https hosts are connected to (own DNS resolver, each redirect checked again); never the R-B1/R-B2 sites. Real links by hand: its `live` test with `POSTING_URLS` |
| `story.rs` | `/api/me/story` | `load`, `for_drafts`, `show`, `save`, `remove`, `export_json` | |
| `tailor.rs` | Resume tailoring (Honest/Aggressive) and the stored tailored resumes | `Mode`, `tailor`, `evidence`, `save`, `list`, `autofill_list`, `autofill_file`, `agent_list`, `agent_file`, `SaveMeta`, `mode_for`, `company_key`, `tailored_ids`, `clean_feedback`, caps `TAILORS_PER_DAY 20`, `SAVES_PER_DAY 20`, `MAX_TAILORED 50`, `MAX_FEEDBACK 5`/`MAX_FEEDBACK_CHARS 500` (the user's change requests, `feedback`, sent as `requests`) | Uses `groq::TAILOR_MODEL` then Gemini. `save` stores the checked PDF and LaTeX as a resume row plus a `tailored_resumes` row, one per company (R-J6); the AI's answer is never kept. Tailored ids are excluded from matching and evidence |
| `stack_scout.rs` | Company tech stack from public GitHub for Aggressive mode | `Stack`, `scout`, `same_company`, `ranked` | Time-budgeted; `GITHUB_TOKEN` optional |
| `workday_login.rs` | Workday email+password (encrypted) | `show`, `save`, `remove`, `for_extension`, `check_password`, `export_json` | R-E10: handed only to the site's own form |
| `housekeeping.rs` | Daily cleanup, object deletion, owner usage (each bucket's bytes and budget) | `cleanup`, `delete_objects`, `usage` | Cleans sessions, 30-day summaries/scores/error log, object deletions, expired agent pairings |

## Subfolders
- `bin/` -> `bin/context.md` (`dev.rs` local server)

## Rules & gotchas
- R-E3 no-store; R-E4 every `db::*` call passes `user_id`, "not found" for other users' ids; R-E5 token scopes strict and CSRF only on cookie routes.
- R-A1/R-A5 status authority lives in `queue.rs`: extension only `EXTENSION_MOVES`; agent `PUT summary` -> `prepared`/`needs_you`, `submitting` only from `approved`, `submitted` only from `submitting` with the approved summary; nothing but the user sets `submitted_by_you`/`skipped`; every move incl. refused -> `apply_events`. Never weaken without owner approval (R-A9: human approval is the user's click).
- Claim logic must change together: `queue.rs` (`for_auto_apply`, `AUTO_APPLY_READY`, `agent_claim`), `db/src/claims.rs` (`on_auto_host`), `web/src/pages/Queue.jsx`/extension routing (R-J1/J2). Muse (`muse.rs`, `/api/mcp`) was removed 2026-12-20.
- `AUTO_APPLY_BLOCKED` is `include!("../../../blocked-sites.json")`: edit that file and run `node scripts/sync-blocked-sites.mjs` (R-B1/B5).
- R-A8: AI sends minimum, redacted input and replies are validated (drafts/ai_scores/semantic/answer_match/assist). Daily caps default in `Config::default`; owners exempt from some caps.
- Secrets/encryption: use `accounts::crypto::Field` bound to the right table/column; losing `DATA_KEYS` loses data (R-E2).
- Alexa verification must stay on in prod (`ALEXA_VERIFY_REQUESTS`); health reports `alexa.verifiesRequests`.
- Every `export_json` here feeds `/api/me/export`; add one when adding a new private data type, and delete it in `delete_account` flows.

## Change safely
```bash
docker compose run --rm cargo test --workspace          # integration tests need DATABASE_URL (compose has it)
docker compose run --rm --entrypoint sh cargo -c "rustup component add rustfmt clippy && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings"
docker compose up -d api && curl http://127.0.0.1:4100/api/health
```
New endpoint checklist: handler here; `.route()` in `lib.rs` under the right group (cookie vs token); `Config` field + `from_env` + default if a limit/env; `db` query + migration if storage; test in `crates/api/tests/api.rs`; web `web/src/api.js` caller; CODEX §4.4 route table and `docs/agent-apply.md` for queue changes; extension/agent version bump if their contract changes.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
