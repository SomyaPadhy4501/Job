# context.md — api/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Vercel function entry points at the repo root. Vercel builds each file under `api/` into a serverless function. There are two runtimes here: `server.rs` (Rust, all `/api/*`) and `index.js` (Node Express app for `/health /stats /jobs /companies /admin/*`).

## How it fits
- `server.rs`: root package `jobboard-functions` (`/Cargo.toml`: `[[bin]] name="server" path="api/server.rs"`, `autobins=false`) depends on `crates/api`. It calls `api::telemetry::init("jobboard-api")`, then wraps `api::router(api::AppState::from_env())` in `VercelLayer` via `vercel_runtime::run`. `vercel.json`: `functions."api/server.rs".maxDuration = 30`; rewrite `/api/:path*` -> `/api/server` (the router keeps the original path, so routes are written `/api/...`).
- `index.js`: exports `createApp()` from `src/api/server.js` (Node API). `vercel.json` rewrites `/health`, `/stats`, `/jobs`, `/jobs/:path*`, `/companies`, `/admin/:path*` to `/api/index`. Static frontend (`web/dist/`) is served by the CDN.
- Local dev does not use these: Rust uses `cargo run -p api --bin dev`, Node uses `npm start`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `server.rs` | Vercel Rust function: layers `VercelLayer` over `api::router` | `#[tokio::main] async fn main() -> Result<(), vercel_runtime::Error>` | Only 14 lines; all logic is in `crates/api`. Config/secrets come from Vercel env (R-E1) via `Config::from_env` / `AppState::from_env` |
| `index.js` | Vercel Node function: `src/telemetry.js` `init('jobboard-node-api')` first (before express/pg load), then `module.exports = createApp()` | Express app from `../src/api/server` | Public routes edge-cached 30 s (R-E3 applies only to `/api/*` Rust routes); no `.rs` code here |

## Subfolders
none

## Rules & gotchas
- R-D3: Playwright and collectors never run on Vercel; R-D2: no orchestrator/VM.
- R-E3: nothing under `/api/*` may be cached; the Rust router adds `private, no-store`.
- The Rust function must never enable `dev_login` (only `crates/api/src/bin/dev.rs` does, and not when `VERCEL` is set).
- Root `Cargo.toml` disables target auto-discovery so `src/` (Node) is ignored by Cargo; do not add `lib.rs`/`main.rs` under `/src`.
- Deploy check: both `/api/health` (Rust) and `/health` (Node) must be green.

## Change safely
Rust: `docker compose run --rm cargo test --workspace` (the root package `jobboard-functions` is the workspace root and depends on `crates/api`). Node: `npm test` (Node 22). New rewrite/route group: update `vercel.json`, the router in `crates/api/src/lib.rs`, and CODEX §4.4. Keep `maxDuration` in `vercel.json` in step with handler time budgets (AI chains ~25 s).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
