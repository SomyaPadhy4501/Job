# context.md — crates/api/src/bin/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
The local development server for the `/api` router. It is not deployed; production uses `/api/server.rs` (Vercel function).

## How it fits
- Declared in `crates/api/Cargo.toml` as `[[bin]] name = "dev"`. Run with `cargo run -p api --bin dev` or `docker compose up -d api` (port 4100, `API_ADDR` overrides).
- Calls `api::telemetry::init("jobboard-api")` first (stderr logging; OTLP export when `OTEL_EXPORTER_OTLP_ENDPOINT` is set), then builds `api::Config::from_env()`, then sets `dev_login = true` unless `VERCEL` is set or `DEV_LOGIN=0`, and `signups_open = true` unless `SIGNUPS_OPEN` is set, then serves `api::router(AppState::from_env_with(config))` with `axum::serve`.
- The Vite dev server (`web/vite.config.js`, `cd web && npm run dev`, :5173) proxies `/api` here.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `dev.rs` | Local server entry; enables `POST /api/auth/dev-login` (email-only dev login) | `#[tokio::main] async fn main` | Refuses dev login whenever `VERCEL` is set (R-E1 spirit: no weak auth in prod) |

## Subfolders
none

## Rules & gotchas
- Never copy `dev_login = true` logic into the Vercel entry (`/api/server.rs`).
- Needs `DATABASE_URL` and `DATA_KEYS` (compose supplies a local test key; never use it in prod, R-E2).

## Change safely
`docker compose up -d api` then hit `http://127.0.0.1:4100/api/health`. Any new `Config` field with a local-friendly default is set in `Config::from_env`, not here, unless it is dev-only.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
