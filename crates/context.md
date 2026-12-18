# context.md — crates/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The Rust Cargo workspace (`members = ["crates/*"]` in the root `Cargo.toml`, resolver 3, edition 2024) that implements every `/api/*` route of the job board: Google sign-in, encrypted profile/resumes, AI match/embeddings, drafts, apply queue + auto-apply + agent/Muse arbitration, Gmail, Telegram, voice (Siri/Alexa), cron jobs. The Node code under `src/` (collectors, public `/jobs` API) is separate and untouched by these crates.

## How it fits
Strict layering, one direction only: `accounts` -> `db` -> `api`.
- `accounts/` — pure logic, **no HTTP server, no SQL** (crypto, tokens, Google/Gmail/Groq/Gemini/Cloudflare clients, profile schema, parser, matching, storage). Depends on nothing in the workspace.
- `db/` — every SQL query (sqlx, runtime-checked `query_as`, no `query!` macros), always user-scoped. Does **not** depend on `accounts` (see `db/Cargo.toml`); encrypted columns are opaque `Vec<u8>` here.
- `api/` — Axum router and handlers; depends on `accounts` + `db`. Library crate `api` (`router`, `AppState`, `Config`) plus a `dev` binary.
- Deployment: root package `jobboard-functions` (`/Cargo.toml`, `[[bin]] server = api/server.rs`) depends on `api` and wraps `api::router(api::AppState::from_env())` in `vercel_runtime`. `vercel.json` rewrites `/api/:path*` -> `/api/server` (maxDuration 30). Local dev: `cargo run -p api --bin dev` (port 4100; enables `/api/auth/dev-login`). The Vite dev server proxies `/api` there.
- Schema lives in `/migrations/*.sql` (head 026; two `021_` files), applied before deploy.
- Shared workspace deps are pinned in root `[workspace.dependencies]` (axum 0.8, sqlx 0.8 postgres+rustls, reqwest 0.12 rustls, serde, time, tokio, uuid, tower-http). Release profile: fat LTO, opt-level 3.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| (none directly) | This folder only contains the three crate directories | — | Cargo.toml for the workspace is at the repo root, not here |

## Subfolders
- `accounts/` -> `accounts/context.md` (crate root: Cargo.toml, data/, examples/); sources in `accounts/src/context.md`, with `board_check/`, `matching/`, `parser/`, `testing/` each having their own context.md
- `db/` -> `db/context.md`; sources in `db/src/context.md`
- `api/` -> `api/context.md`; sources in `api/src/context.md`; `api/src/bin/context.md`; `api/tests/context.md`

## Rules & gotchas
- Layering (CODEX §4.4): no HTTP/SQL in `accounts`; all SQL in `db`; handlers + rate limits + status rules in `api`. Do not add an `accounts -> db` or `db -> accounts` dependency.
- R-E4: AES-256-GCM bound to table+column+owner+key-version (`accounts/src/crypto.rs`); every query takes `user_id` in the WHERE clause; another user's id is "not found".
- R-E3: every Rust response carries `Cache-Control: private, no-store` (layer in `api/src/lib.rs`).
- R-E1/E2: never commit secrets; losing `DATA_KEYS` loses all encrypted data; the test key in `accounts/src/testing.rs` is never for prod.
- R-A1/A5/A9: approval + status authority live in `api/src/queue.rs` (see `api/src/context.md`).
- R-D1/D2: $0 hosting, no extra services; embeddings use pgvector inside Neon.
- Queries use runtime `sqlx::query_as`, so a bad column name fails at run time, not compile time: the integration tests in `api/tests/api.rs` are the real check.

## Change safely
```bash
docker compose run --rm cargo test --workspace          # Rust + pgvector Postgres (DB tests skip without DATABASE_URL)
docker compose run --rm --entrypoint sh cargo -c "rustup component add rustfmt clippy && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings"
docker compose up -d api                                # dev API on :4100
```
CI (`.github/workflows/rust.yml`) runs fmt, clippy and tests against two migration sets. New endpoint: handler in `api/src/*.rs` + route in `api/src/lib.rs` + test in `api/tests/api.rs`. New table/column: migration in `/migrations`, query in `db/src`, then handler. New env var: `Config::from_env` and HANDOFF/CODEX §7.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
