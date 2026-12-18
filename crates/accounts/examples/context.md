# context.md — crates/accounts/examples/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Developer-only example programs for the `accounts` crate. Not built into the deployed Vercel function.

## How it fits
Uses the crate's public API (`accounts::matching::{job,resume,score}`, `accounts::parser::extract_text`). Reads a local, git-ignored `eval/` folder holding your real resumes, so nothing here runs in CI or prod.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `match_eval.rs` | Checks the resume scorer against your own ranking labels; reports top-1 agreement, pairwise agreement and NDCG@3 for the default weights and with each of the four score parts switched off | `cargo run -p accounts --example match_eval -- [DIR] [--today YYYY-MM] [--verbose]` | `DIR` defaults to `eval/` (git-ignored): `resumes/NAME.pdf\|.docx\|.txt`, `jobs/JOB.txt` (line 1 title, optional line 2 `role: MLE`), `labels.txt` (`JOB: best > next`) |

## Subfolders
None.

## Rules & gotchas
- Never commit the `eval/` data: it contains real resumes (R-E1, privacy). It is in `.gitignore`.
- Changing `Weights` or scoring in `matching/score.rs`? Re-run this to see the effect before shipping.

## Change safely
Run the command above from the repo root. If the scorer's public types change, update this example so `cargo clippy --workspace --all-targets` stays clean (R-K4).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
