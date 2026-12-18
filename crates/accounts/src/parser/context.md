# context.md — crates/accounts/src/parser/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Reads an uploaded resume: text out of a PDF or .docx (`extract`), then rule-based fields out of that text (`resume`): name, contacts, links, location, education, experience, skills, plus a section-level `ResumeDocument` for matching. Nothing leaves the server; no AI service is involved. Results are best guesses the user reviews before they reach their profile.

## How it fits
- Parent `accounts` (`pub mod parser;`). `PARSER_VERSION = 1` (in `mod.rs`).
- Caller: `crates/api/src/resumes.rs` (`parse_and_store`, `parsed_of`, reparse) runs extraction in a blocking thread with a time limit; `crates/api/src/profile.rs` imports `ParsedResume` into the profile; `matching` consumes text/`ResumeDocument`.
- Input file type comes from `crate::upload::check_file` (`FileKind`). Parsed JSON is stored encrypted (`Field::ResumeParsed`), extracted text as `Field::ResumeText`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `mod.rs` | Module list, re-exports, version | `PARSER_VERSION`, `extract_text`, `ExtractError`, `ParsedResume`, `ResumeDocument`, `parse_document`, `parse_resume` | |
| `extract.rs` | Text from PDF (pdf-extract) or DOCX (zip + XML) | `MAX_PAGES 8`, `MAX_TEXT_BYTES 100 KB`, `ExtractError` (`NoText`, `TooManyPages`, `Encrypted`, `Failed`; `.status()` = stored `parse_status`), `extract_text`, `docx_xml_text`, `tidy` | PDF reader can panic on hostile files, so it runs inside `catch_unwind`; caller must supply thread + timeout |
| `resume.rs` | Rule-based field and section parser (~1650 lines, largest file here) | `ParsedResume`, `parse_resume(text)`, `ResumeDocument`, `parse_document(text)` | Sections split by headings; contact details read above the first heading; entries anchored on dates; unknown => empty, never guessed |

## Subfolders
none

## Rules & gotchas
- Known weakness (CODEX §8): two-column and scanned PDFs parse poorly; scanned -> `ExtractError::NoText`.
- Hostile-file safety: keep page/text/size bounds and `catch_unwind`; zip handling is size-bounded.
- Never invent fields (R-A2 spirit); a field not found stays empty.
- Bump `PARSER_VERSION` when output shape or logic changes so stored parses can be re-run (`POST /api/me/resumes/{id}/reparse`).
- Parsed data is private (R-E4): do not log it.

## Change safely
```bash
docker compose run --rm cargo test -p accounts parser
```
Test fixtures can be built with `accounts::testing::{pdf_resume, docx_resume}`. A new parsed field also needs: `ParsedResume` serde shape, profile import in `crates/api/src/profile.rs`, and an upload/parse assertion in `crates/api/tests/api.rs`.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
