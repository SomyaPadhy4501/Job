# context.md — crates/api/tests/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Integration tests of the whole `/api` router. They build an in-process `Router` with `api::router(AppState)` and drive it with `tower::ServiceExt::oneshot` against a **real Postgres** (migrations applied), a filesystem `FsStore` for files, a fake Google signing key (`accounts::testing`), and local fake servers for Gemini/Groq/Telegram/Gmail/ingest.

## How it fits
- Runs under `cargo test -p api` / `--workspace`; **skipped when `DATABASE_URL` is unset** (each test returns early). `docker compose run --rm cargo test --workspace` supplies pgvector Postgres; CI uses a postgres service across two migration sets.
- Uses `accounts` with feature `test-util` (dev-dependency): `TEST_CLIENT_ID`, `TEST_DATA_KEY`, `TEST_KID`, `sign_google_token`, `test_verifier`, `pdf_resume`, `docx_resume`.
- Every test signs in fresh users with random Google ids so tests don't see each other's data. Neighbour: `../src/` (code under test); fixtures also used by `../src/alexa_verify.rs` unit tests.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `api.rs` | Main suite, ~9,400 lines, ~81 `#[tokio::test]`s, sectioned by feature: sign-in/CSRF/uploads/profile/tokens/export-delete (top); alerts+chat+queue (007); Gmail OAuth flow against a fake Google (009/019); resume match (011); AI drafts; story+Groq; voice (017); AI match/embeddings/review (020); board AI check (022); auto-apply (023) and "who works which job" claims, the resume picked on the board's Auto-apply step reaching both fillers (`the_auto_apply_steps_resume_reaches_both_fillers_and_a_tailored_one_stays_on_device`, 029), Muse's routes gone (`muse_is_retired`), idle agents' shared slots and the queue's agent status (`idle_agents_ask_at_shared_slots_and_the_queue_says_when_the_agent_last_checked`); Alexa linking + skill (025); owner routes incl. the error page (`error_page_is_owner_only_and_maps_errors_to_where_they_happen`, migration 027) | helpers `app()`, `app_with(tweak)`, `app_built`, `app_stored(tweak, storage)` (another store, e.g. main + fallback folders; `a_full_main_bucket_sends_new_files_to_the_fallback_one`), `TestApp`, `Browser`, `multipart`, `fake_ingest`, `fake_outbox`, `fake_google`, `fake_gemini`, `fake_groq`, `fake_ai_match`, `fake_board_groq`, `insert_job`; `alexa_app()` sets `verify_requests = false` | The real coverage of the whole backend, including user isolation ("another user's ids are not found") and token-scope checks |
| `tailor.rs` | Resume tailoring end to end against a fake Gemini, and the stored tailored resumes | `fake_gemini`, `app`, `insert_job`, `base_resume`, `save`; 2 tests (sends only units, and the user's change requests as `requests`; one tailored resume per company saved, listed, read by the agent (list and PDF by company key), refused to other users and the autofill token, deleted, R-J6) | The truth check itself runs in the web page (`test/resume-tailor.test.mjs`) |

## Subfolders
- `fixtures/alexa/` — no context.md of its own (static data, listed here): `body.json` (a LaunchRequest body), `body.sig.b64` / `other.sig.b64` (RSA SHA-256 signatures of the body by the signer / other signer), `root.pem` (test root CA), `signer.pem` (cert for `echo-api.amazon.com` issued by the root), `other-signer.pem` (cert for another name), `self-signed.pem` (a self-signed cert). Included with `include_str!` by `crates/api/src/alexa_verify.rs` tests. Throwaway test material only (R-E1: never real keys).

## Rules & gotchas
- R-A4: tests never submit a real application; all queue/auto-apply tests use fake pages/summaries.
- R-E4 user-isolation and R-E5 scope tests are load-bearing: add one whenever you add a route.
- Amazon's signature can't be produced in tests; `alexa_verify.rs` unit tests use these fixtures, `api.rs` turns verification off via `Config`.
- Tests are stateful against one DB: use `unique(...)` names and fresh users; do not rely on global counters (some quotas are global, e.g. server-wide caps - tests set them via `app_with`).
- If a fixture cert expires, regenerate root/signer/other pair and both signature files together.

## Change safely
```bash
docker compose run --rm cargo test -p api                      # full
docker compose run --rm cargo test -p api --test api <name>    # one test (filter)
```
New route: add a test in the matching section of `api.rs` (sign in via `Browser`, check 401/403 without CSRF or the wrong token scope, check another user gets "not found", then happy path). Need a new fake provider: add a `fake_*` axum server and point the matching `Config` base URL at it.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
