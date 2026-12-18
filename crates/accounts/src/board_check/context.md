# context.md — crates/accounts/src/board_check/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Data module for the board AI check: a generated list of countries and cities abroad, used to recognise "Location: <place abroad>" lines in postings. It is the private child module `mod places;` declared at the bottom of `../board_check.rs` (line ~397).

## How it fits
- Used only by `super::location_line_abroad` / `read_reply` in `crates/accounts/src/board_check.rs`, which hides a US-board posting only when a quoted excerpt supports it (R-C6).
- Generated from the Node rules `/src/services/geo.js` (`COUNTRIES`, `FOREIGN_PLACES`; lowercase, longest first). The two must be kept in step.
- Downstream: `crates/api/src/board_check.rs` (cron) and `crates/db/src/board_check.rs` (storage).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `places.rs` | One big constant array of lowercase place names (542 entries, sorted longest first) | `pub const ABROAD: [&str; 542]` | Array length is part of the type: changing the count means updating `542`. Do not hand-edit without updating `geo.js` |

## Subfolders
none

## Rules & gotchas
- Longest-first order matters (matching prefers the most specific name).
- Mirrors `src/services/geo.js`; a country/city added to one but not the other makes Node rules and the AI check disagree (R-C1 US/DE scope).
- Bump `board_check::VERSION` (parent file) if the effect on verdicts should force a re-read of postings.

## Change safely
`docker compose run --rm cargo test -p accounts board_check` (tests live in `../board_check.rs`). Then fmt/clippy (CODEX §6).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
