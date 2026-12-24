# context.md — crates/accounts/src/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
All business logic of the Rust backend that needs neither HTTP routing nor SQL: field encryption, tokens, Google/Gmail OAuth, the autofill profile schema, saved answers, parsing and matching resumes, AI request-body builders and reply validators (drafts, scores, match review, board check, answer match, stuck-page assist), provider clients (Groq, Gemini, Cloudflare, Pinecone for the answer index), and resume file storage. Most AI modules are "pure": they build the prompt/body and validate the reply; `crates/api` does the network call and quota.

## How it fits
- Called by `crates/api/src/*` (same-named modules: `drafts.rs`->`drafting`, `ai_scores.rs`->`scoring`, `semantic.rs`->`match_review`+`matching::semantic`, `board_check.rs`->`board_check`, `queue.rs`->`assist`/`answer_match` helpers, `connectors.rs`->`gmail`, `auth.rs`->`google`/`token`, `resumes.rs`->`upload`/`parser`/`storage`).
- Calls nothing in `db`/`api`. Data in: strings/JSON from handlers; out: validated structs and request bodies.
- Crate root `crates/accounts/` has Cargo.toml, `data/skills.txt`, `examples/match_eval.rs`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `lib.rs` | Module list + text helpers | `clean_line`, `clean_text`, `truncate_chars`; `testing` only under `cfg(test)`/feature `test-util` | Use these for every user-typed text field |
| `crypto.rs` | AES-256-GCM field encryption, deflate before encrypt | `Field` enum (ProfileData, ResumeParsed, AnswerEntry, ResumeSource, AlertSpec, ChatAddress, QueueNote, GmailGrant, GmailAccess, GmailFlow, WorkdayLogin, ResumeText, UserStory, QueueQuestions, ResumeEmbedding, MatchReview, ApplySummary, ApplyAnswers, AiScores, CoverLetter, QueuePosting), `CryptoError`, `Keyring` (`from_env` reads `DATA_KEYS`) | AAD = `jobboard|table.column|owner|kN`; stored = ver(1)+IV(12)+ct+tag(16). New `Field` => new location string + db column |
| `token.rs` | Session/API token generation and hashing | `API_TOKEN_PREFIX "jbt_"`, `new_session_token`, `new_nonce`, `new_api_token`, `sha256`, `sha256_parts`, `hmac_sha256`, `ct_eq`, `looks_like_*_token`, `hex` | DB stores only SHA-256 hashes |
| `google.rs` | Verifies Google ID tokens (keys, audience, nonce) | `GoogleIdentity`, `GoogleError`, `GoogleVerifier` | Tests use `testing::test_verifier` |
| `gmail.rs` | Gmail connector: OAuth code flow + PKCE + OIDC, read-only mail search | `Pkce`, `TokenGrant`, `GmailClient` (`from_env`), `Endpoints`, `domain_query`, `verify_link_on`, `parse_message`, `workday_sender/tenant/mail`, `names_tenant`, `greenhouse_company_matches` | Scope is `gmail.readonly` only (R-E9); client secret never leaves server |
| `profile.rs` | Autofill profile schema v1 (all optional) | `Profile`, `Board`, `Identity`, `Contact`, `Address`, `Links`, `WorkAuth`, `VisaStatus`, `Preferences`, `Sources`, caps `MAX_PROFILE_BYTES` 64 KB, `MAX_EDUCATION/EXPERIENCE/SKILLS/...` | Import never overwrites user-typed fields (sources `user` vs `resume:<id>`); unknown keys dropped |
| `answers.rs` | Saved-answer bank model | `MAX_ANSWERS 300`, `Scope`, `AnswerEntry`, `AnswerError`, `normalize_question/company`, `entry_key` (keyed hash), `context_free` | Question+company+answer encrypted together; hash finds rows. `validate` refuses `context_free` entries (a bare choice like "No"→"No", or "If yes, please explain") as `NotAQuestion` |
| `answer_match.rs` | Match a new form question to the user's own saved answer/work history/choice | `Question`, `SavedAnswer`, `Matched`, `clean_questions`, `pick_option`, `real_option`, `worked_there`, `profile_facts`, `work_auth_facts`, `candidates` (answer-index hits `near` first, then word overlap; never `context_free` rows), `prompt`, `chat_body`, `gemini_body`, `parse` | Model only names which saved Q fits; never writes an answer (R-A8). Sponsorship-with-own-definition never matched to plain profile answer |
| `assist.rs` | Stuck-page helper for the apply agent (screenshot -> one next step) | `Stuck`, `FieldSeen`, `Step`, `clean`, `RULES`, `prompt`, `live_tools`, `gemini_body`, `check`, `parse_text` | Step may only choose the user's answer, have it typed again in a marked box that holds it (`filled`), attach the resume, press a non-Submit button, or give up |
| `drafting.rs` | What may be AI-drafted and what the model sees | `draftable`, `lookupable`, `choosable`, `heard_question`, `Kind` (`Letter`: a cover letter's body, own rules and length), `Question`, `Job`, `Saved`, `Materials`, `pick_saved`, `private_bits`, `redact` | Never sends identity/contact/address/links/work-auth/EEO (R-A8); `redact` is shared by scoring/review |
| `cover.rs` | The AI cover letter around its body: greeting, contact line, sign-off, plain text and a PDF made here (no library) | `Sender::of`, `Letter {text, pdf}`, `body` (drops a greeting or sign-off the model wrote), `file_name` | The model writes the body only and never gets the name or contact details (R-A8) |
| `scoring.rs` | AI resume scores for one job: prompt + reply check | `JobIn`, `ResumeIn`, `Scored`, `RULES`, `prompt`, `gemini_body`, `chat_body`, `parse`, `MAX_RESUMES 12` | Contact details redacted before sending |
| `match_review.rs` | AI match review: per-requirement judgments with quotes; **number made in code** | `VERSION 3`, `ReviewJob`, `ReviewResume`, `prompt`, `gemini_body`, `chat_body`, `workers_body`, `read_reply`, `Requirement`, `Review`, `fit`, `Fit`, `Band`, `Cap`, `FitInputs` | Model never gives the score (`fit` does); bump `VERSION` when prompt/shape changes so cached reviews refresh |
| `board_check.rs` | Board AI check: Groq reads location/visa sentences of US-board postings | `VERSION 1`, `BATCH 8`, `Posting`, `Verdict`, `excerpts`, `RULES`, `prompt`, `chat_body`, `names_us_place`, `read_reply`; declares `mod places` | Hides a row only with a quoted excerpt (R-C6); bump `VERSION` to re-read |
| `rank.rs` | Picks resume by title/tags vs job title via role families | `Candidate`, `rank` | |
| `story.rs` | "Your story" documents (USER/SOUL/STORIES/NOTES) | `Story`, `StoryView`, `sections`, `MAX_DOC 12000`, `MAX_TOTAL 30000` | Encrypted as `Field::UserStory`; read by drafting only |
| `tags.rs` | Resume title/tag normalisation | `normalize_tags`, `split_tag_field`, `normalize_title`, `SUGGESTED_TAGS`, `MAX_TAGS 10` | |
| `upload.rs` | Validates an uploaded resume by bytes (PDF/DOCX), not name/MIME | `MAX_FILE_BYTES 4 MB`, `FileKind`, `UploadError`, `check_file`, `sanitize_file_name`, `default_title` | Macros/zip bombs rejected here |
| `storage.rs` | Resume file store, with an optional fallback bucket (another account) | `Storage` enum (fs / r2 / s3, `Split { main, fallback }`), `Storage::split`, `has_fallback`, `fallback_driver`, `FALLBACK_PREFIX` (`fallback/`), `is_fallback_key`, `FsStore`, `R2Store` (`from_env(prefix)`, `from_s3_env(prefix)`), `StorageError`, `check_key` | Chosen by `STORAGE_DRIVER`, the fallback by `STORAGE_FALLBACK_DRIVER` + `FALLBACK_*` settings (left out when incomplete). Keys under `fallback/` live in the fallback bucket, so routing needs no lookup; the API picks the bucket per upload (`api::resumes::new_object_key`). Requests signed and sent server-side, no signed URL to browsers |
| `gemini.rs` | Gemini API client: generateContent, batchEmbedContents, Live API (websocket) | `GeminiClient` (`generate_first` model chain, 25 s `BUDGET`), `GeminiError`, `embed_body`, `parse_embeddings`, `parse_reply`, `live_setup/frame/text/event` | Key in `x-goog-api-key` header; `GeminiError` is the shared error type for all providers |
| `groq.rs` | Groq OpenAI-compatible chat client | `GroqClient`, `DEFAULT_MODEL`, `TAILOR_MODEL` (GPT-OSS-120B, reserved for tailor), `is_gpt_oss`, `parse_reply` | GPT-OSS needs `include_reasoning:false` for board check |
| `cloudflare.rs` | Cloudflare Workers AI: bge-m3 embeddings + review fallback chat | `CloudflareClient`, `DEFAULT_MODEL`, `REVIEW_MODEL`, `valid_account/model`, `parse_chat`, `parse_embeddings`, `MAX_BATCH 100` | Free-neuron budget shared by embeddings + reviews (R-D1) |
| `pinecone.rs` | Pinecone client: the answer index (saved-answer questions only, integrated embedding on field `question`, namespace `answers`) | `PineconeClient` (`from_env`: `PINECONE_API_KEY`/`PINECONE_INDEX_HOST`; `upsert`, `search`, `delete`, `forget`, `forget_except`), `Indexed`, `Hit`, `owner_tag`, `item_sum`, `fingerprint`, `valid_host`, `upsert_body`, `search_body`, `stale_filter`, `parse_hits`, `API_VERSION 2026-10`, `MIN_SCORE 0.25` (cosine, measured on the live index), `TOP_K 5` | R-D2 exception: no answers, no user id (one-way owner tag). Filtered deletes are async: rebuild = upsert under a new `gen`, then delete other gens. Optional; rests after failures |
| `testing.rs` | Test helpers (compiled for tests / `test-util` only) | `TEST_CLIENT_ID`, `TEST_KID`, `TEST_DATA_KEY`, `test_verifier`, `sign_google_token`, `docx_resume`, `pdf_resume` | Uses `testing/*.pem`; never in the deployed function |

## Subfolders
- `board_check/` -> `board_check/context.md`
- `matching/` -> `matching/context.md`
- `parser/` -> `parser/context.md`
- `testing/` -> `testing/context.md`

## Rules & gotchas
- R-E4: all encryption goes through `crypto.rs`; never write a second cipher path. Resume embeddings are encrypted (`Field::ResumeEmbedding`); job embeddings are plaintext.
- R-A8: AI gets minimum, redacted input; validate every reply (only asked IDs, once, in range, quotes verbatim, texts cut). Keep `drafting::redact` in the path for anything containing resume text.
- R-A2/R-A7: `answer_match.rs`, `assist.rs` must stay conservative: ambiguous -> empty/needs_you.
- R-E9: Gmail read-only scope; never add `gmail.modify/send`.
- Providers log only status + token counts, never prompts or answers.
- `board_check.rs` embeds a doc pointer to `places.rs`, which mirrors `src/services/geo.js`; keep in step.
- Version constants (`match_review::VERSION`, `board_check::VERSION`, `matching::MATCH_VERSION`, `parser::PARSER_VERSION`) gate cached results; bump deliberately.

## Change safely
`docker compose run --rm cargo test -p accounts`, then fmt/clippy (CODEX §6). Matching/parser changes: also run `cargo run -p accounts --example match_eval`. A new prompt/validator here usually needs: handler + quota in `crates/api/src/<same name>.rs`, route in `api/src/lib.rs`, and a test in `crates/api/tests/api.rs`. Update CODEX §4.4 if layering/defaults change.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
