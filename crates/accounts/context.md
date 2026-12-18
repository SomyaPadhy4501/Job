# context.md — crates/accounts/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Crate root of `accounts`: account-related logic with **no HTTP server and no SQL**, so each piece is unit-tested alone. It holds encryption, tokens, Google sign-in, the Gmail connector, the autofill profile schema, resume parsing and matching, AI prompt/reply handling, and resume file storage. The code is in `src/`; this folder adds the manifest, one data file and one example.

## How it fits
- Lowest layer (accounts -> db -> api). Only `crates/api` depends on it (plus its dev-dependency use of the `test-util` feature). `db` does not depend on it.
- Features: `test-util` exposes `accounts::testing` (fake Google signing key, docx/pdf resume builders) to other crates' tests.
- Neighbours: `src/` (code), `/migrations` (schema the encrypted fields map to), `/src/services/geo.js` (Node geo rules mirrored in `src/board_check/places.rs`).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `Cargo.toml` | Crate manifest (workspace version/edition) | feature `test-util`; deps aes-gcm, aho-corasick, jsonwebtoken, pdf-extract, zip, miniz_oxide, regex, rusty-s3, tokio-tungstenite (Gemini Live), hmac/sha2/subtle | No axum, no sqlx here — keep it that way |
| `data/skills.txt` | Skill vocabulary for the resume matcher, 309 lines, one skill per line: `Canonical name | aliases | group | role families`; `#` comments | Loaded by `src/matching/skills.rs` (`vocabulary()`) | Editing it changes match scores; run `cargo run -p accounts --example match_eval` and the matching tests |
| `examples/match_eval.rs` | Offline tool: compares the scorer's ranking to your own labels (top-1 agreement, pairwise, NDCG@3, with each score part switched off) | `cargo run -p accounts --example match_eval -- [DIR] [--today YYYY-MM] [--verbose]` | Reads `DIR` (default `eval/`, git-ignored: real resumes `resumes/`, `jobs/`, `labels.txt`); uses `matching::{job,resume,score}` and `parser::extract_text` |

## Subfolders
- `src/` -> `src/context.md` (every module; sub-modules below)
  - `src/board_check/` -> `src/board_check/context.md`
  - `src/matching/` -> `src/matching/context.md`
  - `src/parser/` -> `src/parser/context.md`
  - `src/testing/` -> `src/testing/context.md`

## Rules & gotchas
- R-E4 crypto and the "no HTTP/SQL" rule (CODEX §4.4) apply to the whole crate. Network clients here (gemini/groq/cloudflare/gmail/storage) only build requests and call reqwest; routing and quotas belong to `crates/api`.
- `data/skills.txt` is compiled in via the matcher; a malformed line is a test failure, not a runtime log.
- `examples/` is not built by the deployed function; it is a developer tool.
- Never log prompts, answers or resume text (providers log statuses and token counts only).

## Change safely
```bash
docker compose run --rm cargo test -p accounts          # or --workspace
docker compose run --rm --entrypoint sh cargo -c "cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings"
```
New module: add `pub mod` in `src/lib.rs`. A change to an encrypted `Field` needs a matching `db` column and (for new variants) a location string in `crypto.rs`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
