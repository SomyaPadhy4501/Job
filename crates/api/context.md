# context.md — crates/api/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Crate root of `api`: the HTTP layer of the Rust backend (Axum 0.8). It is a library (`api::router`, `api::AppState`, `api::Config`) shared by the Vercel function and a local dev binary, plus integration tests. Handlers live in `src/`; this folder holds the manifest and the `tests/` dir.

## How it fits
- Top layer (accounts -> db -> api). Depends on `accounts`, `db`, axum (multipart), sqlx, reqwest, tower-http (catch-panic), tracing + OpenTelemetry (`opentelemetry*`, `tracing-opentelemetry`, `tracing-subscriber`; see `src/telemetry.rs`), jiff (Alexa time zones), rustls-webpki/pki-types/webpki-roots (Alexa signature verification). Dev-deps: `accounts` with feature `test-util`, tower `util`, url.
- Binaries: `[[bin]] dev` = `src/bin/dev.rs` (local server, port 4100). The deployed entry is **not** here: it is `/api/server.rs` in the repo root package `jobboard-functions`, which calls `api::router(api::AppState::from_env())`; `vercel.json` rewrites `/api/:path*` to it (30 s max).
- Callers of the HTTP surface: `web/` (cookie), `extension/` (token `autofill`), `agent/` (token `agent`), Siri shortcut (`voice`), Alexa, Telegram, Vercel Cron / GitHub Actions (cron secrets).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `Cargo.toml` | Manifest: lib + `dev` bin; deps listed above | `[[bin]] name="dev" path="src/bin/dev.rs"` | `test-util` feature of `accounts` only in dev-dependencies, so test keys never reach the deployed build |

## Subfolders
- `src/` -> `src/context.md` (handlers, `Config`, router, route-group map)
- `src/bin/` -> `src/bin/context.md`
- `tests/` -> `tests/context.md` (`api.rs`, `tailor.rs`, `fixtures/alexa`)

## Rules & gotchas
- R-E3: every response is `Cache-Control: private, no-store` (set in `router`).
- R-E5: cookie routes get CSRF + session layers; token routes read only bearer tokens, never cookies. Scopes are strict (`autofill`, `agent`, `voice`, `alexa`) — a token cannot reach another surface. (`muse` keys made before Muse was retired, 2026-12-20, reach nothing.)
- Deployed runtime is stateless per invocation (Vercel); the DB pool is lazy (`connect_lazy`, max 5) so health checks never wait on Neon.
- `dev-login` is local only (`config.dev_login`, never when `VERCEL` is set).

## Change safely
```bash
docker compose run --rm cargo test --workspace                 # runs crates/api/tests/*.rs against pgvector Postgres
docker compose up -d api                                       # dev API :4100 (cd web && npm run dev proxies /api)
docker compose run --rm --entrypoint sh cargo -c "rustup component add rustfmt clippy && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings"
```
Route/handler/config changes: see `src/context.md` "Change safely". Deploy check: `/api/health` and Node `/health`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
