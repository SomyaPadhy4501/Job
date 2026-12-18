# context.md — crates/db/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Crate root of `db`: every Postgres query for the accounts tables and the shared `jobs` table (`migrations/004_accounts.sql` onwards). It is the only crate that writes SQL. All code is in `src/`; this folder has only the manifest.

## How it fits
- Middle layer: accounts -> **db** -> api. Only `crates/api` depends on it. It does **not** depend on `accounts`: encrypted columns are opaque `Vec<u8>` / `&[u8]` here; encryption and decryption happen in `crates/api` using `accounts::crypto`.
- Dependencies: sqlx (postgres, runtime-tokio, rustls, migrate in dev-deps), serde, serde_json, thiserror, time, uuid. Queries are runtime-checked (`sqlx::query_as`), so no live DB is needed to compile.
- Schema owner: `/migrations/*.sql` (head 026). Apply migrations before deploying code that reads new columns.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `Cargo.toml` | Manifest; description "Postgres queries for the accounts tables" | deps listed above; dev-deps sqlx `migrate` + tokio | No `accounts` dependency — keep it so |

## Subfolders
- `src/` -> `src/context.md` (all query modules)

## Rules & gotchas
- R-E4: every query that touches a user's data takes `user_id` and puts it in the WHERE clause; another user's id is simply "not found". Cross-user queries exist only for cron paths (alerts run, embed, board-check, cleanup) and are token-gated at the API.
- Status rules, quotas and approval logic belong in `crates/api` (`queue.rs`), not here.
- `DbError::NotMigrated` signals an unapplied migration; `Conflict(constraint)` signals a unique violation.

## Change safely
```bash
docker compose run --rm cargo test --workspace     # DB tests need DATABASE_URL (compose provides pgvector Postgres)
```
Add a column: migration (additive + idempotent) -> row struct + query in `src/` -> API handler -> test in `crates/api/tests/api.rs`. Update `crates/db/src/context.md` Files table when adding a module.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
