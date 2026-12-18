# context.md — crates/accounts/src/matching/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Scores each of a user's resumes against one job posting. Rule-based parts (skills, bullets, role family, focus) work without any AI; when embeddings exist, a semantic part is added. Also produces fit checks (sponsorship/restriction/years) shown beside the ranking and normalises apply URLs. Output: 0-100 score per resume, reasons, and which resume to use with a confidence.

## How it fits
- Parent `accounts` (`pub mod matching;`); `MATCH_VERSION = 1` in `mod.rs`.
- Callers: `crates/api/src/matching.rs` (board/extension/agent match endpoints), `crates/api/src/semantic.rs` (embeddings, review inputs), `crates/api/src/queue.rs`/`voice.rs` indirectly; example `crates/accounts/examples/match_eval.rs`.
- Data: job text and resume text come from `crates/db/src/matching.rs` (`resume_texts`, per-job skills cache, `skill_counts` for rarity). Vocabulary: `crates/accounts/data/skills.txt`.
- Uses `crate::rank::families` (role families). `semantic::resume_text` expects text already redacted by the caller (`crate::drafting::redact`, done in `crates/api/src/semantic.rs`; the redaction call site there is unverified).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `mod.rs` | Module list, docs, shared types | `MATCH_VERSION`, re-exports `JobInput/JobProfile/Section`, `Month/Place/ResumeInput/ResumeProfile`, `score/score_with/Candidate/Corpus/Weights/MatchResult/Pick/Confidence/Label/ResumeScore`; `Families` (role-family weights, "swe" counted at 0.3) | Read this first |
| `skills.rs` | Skill vocabulary (`data/skills.txt`) and finding skills in text | `SkillId`, `Skill`, `Hit`, `Vocabulary`, `vocabulary()` | Whole-word, case-insensitive; ambiguous names (Go, Swift, R) need exact case + nearby skill |
| `job.rs` | A posting read for matching: sections, weighted skills, requirement lines, families | `Section`, `JobInput`, `JobSkill`, `Unit`, `JobProfile` | Descriptions are one line; sections found by heading words |
| `resume.rs` | A resume read for matching: skill evidence, lines, families, years of experience | `Month`, `Place`, `Evidence`, `Line`, `ResumeProfile`, `ResumeInput` | Input is the file's extracted text, not the editable profile |
| `score.rs` | The scorer (largest file, ~770 lines) | `Corpus`, `Weights`, `Candidate`, `Parts`, `Label`, `Matched`, `Missing`, `Pair`, `ResumeScore`, `Confidence`, `Pick`, `MatchResult`, `score`, `score_with` | Skills x section/rarity weights, bullets, role, focus, optional semantic |
| `semantic.rs` | Embedding helpers (1,024 dims): text builders, cosine, pgvector literal, fingerprint | `DEFAULT_MODEL "gemini-embedding-2"`, `DIMS`, `Side`, `job_text`, `resume_text`, `uses_task_type`, `is_workers_ai`, `request_text`, `normalize`, `cosine`, `literal`, `parse_literal`, `fingerprint`, `Stored` | Job = document, resume = search query; default prod model is Cloudflare bge-m3 (see `crates/api/src/semantic.rs`) |
| `similar.rs` | Bag-of-words cosine between two lines (stopwords and skill names removed, crude stemming) | `Bag`, `bag`, `cosine` | Used for the "bullets" part |
| `checks.rs` | Job/person fit checks (sponsorship, restrictions, years) independent of resume | `Status`, `Check`, `JobFacts`, `PersonFacts`, `checks` | Shown beside ranking, never inside the score |
| `urls.rs` | Candidate stored apply URLs for a page address | `apply_url_candidates` | Lets the extension's application page find its board job |

## Subfolders
none

## Rules & gotchas
- R-E4: resume embeddings are stored encrypted, job embeddings plaintext; vectors cross SQL as pgvector text (`literal`/`parse_literal`) — no pgvector client lib.
- R-A8: resume text must be contact-redacted before it leaves the server for embeddings.
- Two AI match numbers coexist on the job pane (rule `AiScores` vs semantic review) — owner decision pending (CODEX §8); do not merge them.
- Changing skill vocabulary, weights or `DIMS` changes cached scores/vectors; bump `MATCH_VERSION` and/or the embedding fingerprint/model so caches refresh. `DIMS` ties to migration 021_embeddings_1024.
- No SQL or HTTP here (layering).

## Change safely
```bash
docker compose run --rm cargo test -p accounts matching
cargo run -p accounts --example match_eval -- eval --verbose    # needs your own eval/ folder
```
Also run `cargo test -p api` for `tests/api.rs` match tests. Update `data/skills.txt` alongside vocabulary changes.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
