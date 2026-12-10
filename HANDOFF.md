# Handoff — Job Aggregator

Read this first if you're a new agent (Claude, Codex, or human) picking up
this codebase. It exists so you don't have to re-derive context.

---

### Done 2026-12-09 (tailor engine: Jake's template, one-page fit, GitHub stack scouts, reserved model) — no migration
- **What:** Tailor opens an engine window (`web/src/components/TailorEngine.jsx`): asks Jake's Resume (default) or own LaTeX, and fit to one page or not (remembered on request), then shows an animated resume preview, the steps with sub-agents, the stack map, a page counter and the keyword score before → after. Full notes: `docs/resume-tailoring.md` "The tailor engine".
- **Reserved model:** `groq::TAILOR_MODEL` (`openai/gpt-oss-120b`, `TAILOR_MODEL` overrides) for tailoring only; drafts (`GROQ_MODEL`) and the board check can't use it (`MORE_MODELS` is now GPT-OSS 20B only; `tests/api.rs` board-check test updated). Gemini is tailoring's fallback.
- **Aggressive changed (user's decision):** bullets may move to the company's stack (job keywords + `crates/api/src/stack_scout.rs` GitHub org/public-member repos + the writer's `stackMap`), coherently (`mismatches()` refuses "Java with Prisma"). Numbers, claims, employers, dates still never change. Every bullet XYZ/CAR.
- **Server:** `POST /api/me/tailor` takes `keywords`, and `task: "shorten"` + `cut` (40/day/user, `tailor_fit`); answers `stackMap` and `stack`. New settings `tailor_model`, `stack_scout` (`TAILOR_STACK_SCOUT`); `GITHUB_TOKEN` optional.
- **Agent:** config.json `tailorTemplate` (`"jake"`/`"own"`) and `tailorFit` (default true) go on the page URL (`pageOptions`).
- **Tests:** `test/tailor-engine.test.mjs` (8), `test/agent-tailor.test.mjs` (+1), all 60 JS tests pass; Rust unit tests in `tailor.rs`/`stack_scout.rs` and `tests/tailor.rs` additions are CI only (Rust can't build on this PC). Web build passes.
- **Verified:** in the preview against a fake API (scratchpad, not committed) with the real in-browser compiler: Aggressive run, 30% → 100%, a long resume fitted from 2 pages to 1 (three layout steps, shorten, drops), Honest with fit off. **Not verified:** a real GPT-OSS 120B answer, a real GitHub scout, Rust compile.

### Done 2026-12-09 (board check over several Groq models at once)
- **Why:** Groq's free tier limits each model on its own (8K tokens a minute, 200K a day on the developer table), and 200K a day is only ~50 batches: one model reads the backlog slowly.
- **What:** `crates/api/src/board_check.rs` sends one batch to each model in the same call, at once: `GROQ_CHECK_MODELS` (comma-separated), else `GROQ_CHECK_MODEL`/the drafts' model + `openai/gpt-oss-120b` + `openai/gpt-oss-20b` (all three take strict JSON schemas). A batch whose model fails goes to a model the call hasn't used; `error` is set only when no model answered (`errors` lists each failure), so one model out of quota doesn't stop `board-check.sh`. Calls take turns at which model goes first (`usage_counters` `board_check_turn`). Cap per model a day: `BOARD_CHECKS_PER_DAY` (300), counter `board_check:<model>`. GPT-OSS gets `include_reasoning: false`, `reasoning_effort: low` (Groq refuses `reasoning_format` for it). Each verdict's `ai_model` says which model wrote it.
- **Follow-up:** `accounts::drafting::reasons` also sends `reasoning_format` to GPT-OSS for drafts (`GROQ_MODEL`), which Groq's docs say it doesn't take; harmless while drafts use Qwen.

### Done 2026-12-09 (a cleaner US board: non-US and no-sponsor postings hidden) — needs migration 022
- **Why:** Indian and other non-US jobs and postings that refuse sponsorship showed on the board.
- **Location rules** (`src/services/geo.js`, used by `normalize.js` `looksUS` / `postingCountry`): every country name, a list of cities abroad (India first: Bangalore, Hyderabad, Pune, Noida, Gurgaon…), each office read on its own (a country or a city abroad and no US state → foreign), US city names matched as whole words (Workday's "1401-G-India: ASF Insignia Campus, …, Gurugram" had passed on "sf "), glued Workday text split ("Fort MillCharlotte", "SunnyvaleCA 94086"). A bare "Remote" posting whose description says it's abroad ("remote within India", "must reside in Canada", pay in LPA/₹) is left off (`remoteAbroad`). `prune-rejected.js` applies the same to stored rows (95 found on 2026-12-09: Bulgaria, Kenya, Cambridge UK, India…).
- **Country-code prefixes** (`geo.js` `prefixVerdict`, 2026-12-10): Workday's "IN-HYD-SAR1", "GB-London", "PL-Warsaw" name the country; "US-CA-Dublin" stays US. A code shared with a US state (IN, CA, DE, GA, PA, IL…) counts only with a city code of that country after it (HYD, BLR, TOR…) or a place abroad, and no US state named, so "IN-Indianapolis" and "CA-San Jose" stay US. Read before the state codes (IN had read as Indiana), and in `endsAbroad` when a feed says US.
- **Phrase rules:** `classifier.js` NO_PATTERNS learn "will not be sponsoring", "not open to visa sponsorship", "cannot support/extend … sponsorship", "requiring sponsorship … not eligible", "OPT/CPT … will not be considered", "no H1B"; `clearance.js` learns "only US citizens and permanent residents will be considered", "USC/GC", "be a US citizen", "requires US citizenship" (not under "bonus points"/"preferred"). With `AI_TAGGING` on, `backfill-derived.js` used to keep every stored sponsorship; a rule NO now wins, as at collect time. Its dry run prints sample rows per newly-hidden reason.
- **AI check (Groq)** for what the rules can't settle: `POST /api/cron/board-check` (CRON_SECRET; `crates/api/src/board_check.rs`, `accounts::board_check`, `db::board_check`). Newest US-board postings with visa/citizenship words, or a bare-remote location with place words, not yet read as they are now (`ai_key` = md5 of title, location, description, version). Excerpts only (sentences about a place or a visa, ≤1,100 chars, EEO boilerplate dropped); none → marked read with no AI. Up to 8 a request, strict JSON schema, temperature 0, the drafts' Groq model (`GROQ_CHECK_MODEL` overrides). A hiding verdict must quote the excerpt, else nothing is hidden. One request a call, 40 s between calls, ≤ `BOARD_CHECKS_PER_DAY` (300) a day (`usage_counters` `board_check`). Runs 6 calls after each collect (`collect.yml` → `.github/scripts/board-check.sh`); `board-check.yml` reads the backlog.
- **Board:** `src/db/pg.js` hides `ai_us = 0` on the US board (new **Outside the US** filter, `?abroad=hide|all|only`) and counts `ai_restriction` with the rule restrictions (the filter is renamed **No-sponsor & citizens-only**). Cards and the job detail show the AI's reason and quote (`AiCheckPill`).
- **Migration 022** (`022_board_ai_check.sql`): `jobs.ai_key, ai_us, ai_country, ai_restriction, ai_note, ai_model`. Apply before deploying: `/jobs` selects and filters on them.

### Done 2026-12-09 (tailoring: mode dropdown, agent-working animation, auto-apply choice)
- **Board:** every job has a **Tailor: Honest / Aggressive** dropdown with an ⓘ per mode (hover or focus shows what it does; last pick kept in `localStorage` `tailor-mode`). **Tailor resume** opens `/resumes/latex?tailor=<job>&mode=<mode>&go=1`, which starts at once (`go` is dropped from the address so a reload doesn't spend a run), shows the agent's steps and a scan over the editor, then puts the tailored LaTeX in the editor and scrolls to it. Shared dropdown: `web/src/components/ModePicker.jsx` (also in `TailorPanel.jsx`).
- **Auto-apply:** "Tailor my resume for each company" writes `"tailor"` into the agent's config: `"off"` (default; never uses a tailored resume), `"ask"` (stops once per queue item as Needs you with a link to tailor it; Try again goes on with the tailored resume if saved, else as is; asked items in `tailor-asked.json`), `"honest"`, `"aggressive"`. `agent/lib/tailor.js`, `pipeline.js`; tests in `test/agent-tailor.test.mjs`.
- **Not verified:** a real AI tailoring run and `"ask"` through the real agent and Telegram (checked in the preview with a faked API, and by unit tests).

### Done 2026-12-09 (Muse: the apply queue while the computer is off; agent 1.2.0) — needs migration 021
- **Owner's call:** Muse (Meta's personal agent, with a browser on its own cloud computer) works the queue when the user's computer is off. Either agent, never both on one job; the computer goes first; Muse fills only.
- **Server** (`crates/api/src/muse.rs`): `POST /api/me/muse-tokens` (scope `muse`), `POST /api/mcp` (MCP over plain JSON-RPC POST: `initialize`, `ping`, `tools/list`, `tools/call`), `GET /api/muse/resume` (signed link, 15 min). Tools: `get_next_job`, `answer_fields`, `get_resume_link`, `report_result` (prepared / needs_you only), `release_job`, `queue_status`. 800 calls a day.
- **Claims** (migration `021_agent_claims.sql`, `crates/db/src/claims.rs`): `apply_queue.claimed_by` (`pc` | `muse`) and `claimed_until`. Muse claims only while no agent token was used for 8 minutes (`PC_FRESH_MINUTES`); 30-minute hold, renewed per call. `POST /api/agent/queue/{id}/claim` for the runner (20 minutes; 409 while Muse holds it). Any agent status move releases the claim.
- **Field answers** (`crates/accounts/src/fields.rs`): labels in, values out, from the profile and the answer bank only; nothing guessed (work auth from the user's answers, EEO from explicit choices, agreements and essays left empty). Unit tests there.
- **Agent 1.2.0:** `portal.claim()` before each job in `run.js` and `run_queue` (a board without the route lets it through). `test/agent-rules.test.mjs` now logs to a temporary agent home (it was writing `/api/agent/queue/i1` lines into the real `agent.log`).
- **Web:** Auto-apply page "When your computer is off: Muse" (token, the message to paste into Muse); Queue history names Muse's steps; Privacy entry.
- **Not verified:** the real Muse. Its MCP client is written by Muse itself; if it wants something else (an event stream, OAuth), `muse.rs` is where to add it.
- **Owner steps:** apply migration 021 before deploying; then create the Muse token on the Auto-apply page and send Muse the message there.

### Done 2026-12-09 (AI review falls back: Gemini, then Groq, then Cloudflare; fuller instructions)
- **Why:** the review used only Gemini, so a busy free tier showed "The AI is busy" on the card.
- **Order** (`api/src/semantic.rs::ask_review`, within the drafts' 25 s budget): Gemini's models in turn (half the time while a fallback waits), then Groq (`GROQ_MODEL`, JSON schema strict; 60% of what's left while Cloudflare waits), then Cloudflare Workers AI (`CF_REVIEW_MODEL`, default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, JSON mode, `CloudflareClient::chat`). A failure, or an answer `read_reply` refuses, passes to the next. The review's `model` says which wrote it (`groq:…`, `cloudflare:…`); the card shows Gemini / Groq / Cloudflare. `/health` lists `reviewProviders`.
- **Instructions v3** (`match_review::RULES`, `VERSION = 3`, cached reviews are remade): how to pick and word requirements (specific, one idea each, alternatives kept together, soft skills and gated items left out, "or equivalent" = nice, at most 5 inferred musts), a status rubric (internships count, standard equivalents met, related tech / coursework / skills-list-only / lower level partial, no guessing from titles, unknown only for unstated things, lower status when torn), five worked examples, verdict rules, and the exact JSON shape spelled out for models without a schema. `read_reply` now also reads an object with prose around it and a quoted weight.
- **Cost:** Cloudflare reviews spend the same 10,000 daily neurons as embeddings (roughly 500 a review); a 429 there rests both for an hour. Groq's free tier may refuse a long prompt (413/429); the review then goes on to Cloudflare.
- **Not verified live** until deployed: a real Groq and Workers AI review (the API test fakes Gemini 429 → Workers AI).

### Done 2026-12-09 (AI match score from per-requirement checks; scores on the job list)
- **Research behind it** (sources in `accounts/src/match_review.rs` docs): LLMs asked for one 0-100 score inflate and compress (arXiv 2507.08019) and agree weakly with recruiters (NAACL Findings 2025.270); per-requirement checks with evidence, aggregated in code, do better. Recruiters/ATSs weigh required over preferred (LinkedIn, Workday, Greenhouse); citizenship/clearance/sponsorship are knockouts; years of experience predicts little (r 0.06).
- **Review v2** (`match_review::VERSION = 2`, old cached reviews are remade): Gemini lists 4-10 requirements (must/nice, weight 1-3; never years, visa, location, pay) and, per resume, quotes evidence then says met/partial/not_met/unknown (temperature 0, three worked examples). A "met" whose quote isn't in the resume becomes partial; a partial with none, unknown. The model gives no number.
- **The number** (`match_review::fit`): `100 × (0.70·must + 0.20·nice + 0.10·meaning)`; credits met 1, partial 0.5, unknown 0.3; years as a weight-2 must-have (1 / 0.8 within 20% / 0.4 above half / 0); meaning = this job's percentile among the board's jobs for that resume (`db::semantic::similarity_quantiles`, cached 6 h, needs 200 embedded jobs). Caps: one must-have not met 69, two+ 59, under half the years 64, knockout 39 ("Not eligible"). Bands: 85 strong / 70 good / 55 partial / 40 limited / poor. The shown pick is the best fit (the model's pick breaks ties). Weights and caps are a reasoned first guess: calibrate against real outcomes (apply/interview) when there are 100+.
- **Job list:** `GET /api/me/jobs/fit?ids=…` (≤60): AI fit where a review is saved (`source: "ai"`), else the card's rule score from stored vectors only, capped at 39 for a knockout (`source: "rules"`, shown "~NN" dashed). No AI calls. `web/src/pages/Board.jsx` (`job-fit` query, refreshed after a new review), `JobList.jsx` (`FitPill`).

### Done 2026-12-09 (AI match embeddings on Cloudflare Workers AI, 1,024 dims) — needs migration 021
- **Why:** Gemini's free embeddings stop at ~100 texts/min and ~1,000/day (each batch item counts): the first board fill got 429 after 100 jobs. Cloudflare Workers AI's free plan (10,000 neurons/day, ~9M bge-m3 tokens, no card) embeds the whole board in about a day.
- **What:** `accounts/src/cloudflare.rs` (`CloudflareClient::embed`, `@cf/baai/bge-m3`, requests of ≤100 texts/≤120k chars, an hour's rest after a 429). `api/src/semantic.rs` `Embedder`: Cloudflare when `CF_ACCOUNT_ID` + `CF_API_TOKEN` are set (Vercel Production has both), else Gemini (`GEMINI_EMBED_MODEL`) at the same 1,024 dims. `CF_EMBED_MODEL` overrides the model. bge-m3 gets plain text (no Gemini task prefixes). AI reviews still need the Gemini key. `/api/health` shows `aiMatch`.
- **Pacing:** the cron does 8×50 jobs a call with Cloudflare (1×100 with Gemini) and answers `wait` (30 s / 65 s), which `embed-jobs.sh` sleeps. Gemini embeds rest 70 s after a 429 (was 10 min). A daily cap leaves quota for live matches: `EMBED_CHARS_PER_DAY` (28M, Cloudflare) / `EMBED_TEXTS_PER_DAY` (800, Gemini), counted in `usage_counters` (`embed_chars`/`embed_texts`, live embeds included); the cron answers `capped`. `embed.yml` default 60 calls, 90 min.
- **Migration 021** (`021_embeddings_1024.sql`): drops the 768-dim job vectors and makes the column `vector(1024)`, only while it's still another size. Resume vectors are remade on their own (`Stored::fits` checks model and size). Privacy page names Cloudflare. Test: `the_ai_match_embeds_with_cloudflare_when_set`.

### Done 2026-12-09 (AI resume match: Gemini embeddings in pgvector, AI review) — needs migration 020
- **What:** every resume match gets a fifth part, *semantic* (Gemini `gemini-embedding-2`, 768 dims; `GEMINI_EMBED_MODEL` overrides), about 30% of the score when present; without it (no key, quota, migration missing, user turned it off) the score is exactly the old rule-based one. The match card also shows an **AI review** (`POST /api/me/jobs/{id}/match/review`): Gemini (the `GEMINI_MODELS` chain) rates the top 3 resumes 0–100 with strengths, gaps and which to send; each quoted "evidence" must appear in that resume's text or it's dropped (`accounts::match_review::read_reply`). Cached encrypted per user+job (`match_reviews`); 40/user/day (owner unlimited), `MATCH_REVIEWS_PER_DAY` (default 300) server-wide. Resumes page: **Jobs that fit** (`GET /api/me/resumes/{id}/jobs`), nearest board jobs by pgvector's HNSW index.
- **Vector store: pgvector on Neon** (free, same database, no new service) instead of FAISS (an in-process C++ index has nowhere to live on Vercel's stateless functions). Job vectors: `job_embeddings` (plaintext, public data, re-made when title/description md5 or model changes). Resume vectors: `resumes.embedding`, **encrypted** like `resumes.text`, sent to Postgres only as a query; cleared (with the user's reviews) whenever the text is rewritten or the resume deleted (`semantic::forget_resume`).
- **Embedding the board:** on first view of a job's match, and after each collect (`.github/scripts/embed-jobs.sh` → `POST /api/cron/embed`, CRON_SECRET, ≤4 calls 30 s apart, 300 jobs a call, stops on quota, never fails the collect). An embed failure rests the model 10 min (`GeminiClient::embed`), so matches stay fast while out of quota.
- **Privacy:** resume text goes to Gemini with contact details removed (`drafting::redact`, as drafts). Profile → AI → "Match my resumes to jobs with AI" (`profile.ai.resumeMatch`, unset = on) turns all of it off. Privacy page updated.
- **To ship:** run migrate.yml (verify, then apply) for `020_semantic_match.sql` (`CREATE EXTENSION vector`; Neon has it) **before** relying on it (until then the AI parts are skipped, the new routes answer 503, nothing breaks). CI and compose Postgres are now `pgvector/pgvector:pg17`. `semantic_low/high` (0.45/0.80) in `Weights` map cosine to 0–1 and are a first guess: check live scores and tune with `examples/match_eval.rs`.
- **Code:** `accounts/src/matching/semantic.rs`, `accounts/src/match_review.rs`, `accounts/src/gemini.rs` (`embed`), `score.rs` (`score_with`), `db/src/semantic.rs`, `api/src/semantic.rs`; web `JobDetail.jsx` (`AiReview`), `Resumes.jsx` (`JobsThatFit`), `Profile.jsx`, `Privacy.jsx`. Tests: `the_ai_match_embeds_reviews_and_searches`, `the_ai_match_is_left_out_without_a_key` (fake Gemini), unit tests in each module.

### Done 2026-12-09 (Gmail connector: several accounts) — needs migration 019
- A user can connect up to 5 Gmail accounts (`db::connectors::MAX_GMAIL`) in Alerts & Connectors, see each by address, and Reconnect or Disconnect each one (`web/src/components/GmailConnector.jsx`). The card and the privacy page say each account is read the same way.
- `migrations/019_gmail_accounts.sql`: `gmail_connections` gets its own `id` primary key (was `user_id`) and an index on `(user_id, created_at)`. Idempotent. An existing connection stays as the user's first account; nothing is re-encrypted (grants are still bound to the user id). The Google account stays encrypted: a reconnect finds its row by decrypting and comparing `sub`, so no address is stored in the clear. Apply it right before deploying: between the two, the old API still reads codes but a new connect fails.
- API (`crates/api/src/connectors.rs`): `GET /api/me/connectors` now answers `{gmail: {available, connected, max, accounts: [{id, email, scopes, connectedAt, lastUsedAt}]}}`. `POST .../gmail/start` takes `{account: id}` to reconnect one (Google gets that address as `login_hint`); without it, it adds one (no hint after the first, so Google asks which account) and answers 409 at the cap. The callback replaces the row with the same `sub`, else adds one; a sixth that gets past the start check is revoked at Google and reported as `?gmail=limit`. New `DELETE /api/me/connectors/gmail/{id}` (404 for another user's id); `DELETE /api/me/connectors/gmail` removes and revokes all. Export key `gmailConnections` is now a list. Account deletion revokes every grant.
- Code lookup: `/api/autofill/gmail/code` and `/verify-link` search each account under the same rules (same senders, last 15 minutes, read-only, nothing stored) and return the newest fitting message by Gmail's `internalDate`. An account that fails is skipped while another can be searched (a revoked one is deleted, as before); the error comes back only when none could be searched. One lookup still counts once against the 2000/day limit. `GET /api/autofill/gmail` adds `emails` (and keeps `email`, the first). The extension needed no protocol change (`gmail.js` comment, README, one test).
- Tests: `crates/api/tests/api.rs` `gmail_several_accounts_each_read_the_same_way` (fake Google now signs in account n with its own tokens and inbox; covers the hints, the same account replacing itself, the newest inbox winning, one revoked account, the cap, per-account and all disconnect), plus updated `gmail_*` expectations; `test/extension-gmail.test.js`. Rust not compiled or run here (CI only); `rustfmt --check` passes.

### Done 2026-12-09 (resume tailoring: Honest and Aggressive, Tailored resumes) — needs migration 018; full notes in `docs/resume-tailoring.md`
- **What:** a resume tailored to one job, from the board (job detail → "Tailor a resume for this job" → `/resumes/latex?tailor=<job>`) or the apply agent. The AI (the server's Groq, then Gemini, as drafts) edits only bullet and skills text. The browser compiles the PDF and saves it to the account's **Tailored resumes** as `Company - Role - YYYY-MM-DD HHMM`.
- **Modes:** Honest rewords with the same stack. Aggressive mirrors the JD's terms for work already there, reorders by relevance and may add technologies from the profile, other resumes or answers to the skills section only. The page's asterisk note says the work never changes in either mode.
- **Truth check** (`web/src/latex/tailor.js` `check`, run before every save, also in the agent's auto mode): refuses a changed skeleton (headings, employers, dates, layout), any technology, number, ownership claim ("led", "managed") or proper name new to that job's bullets, skills not in the resume (Honest) or the evidence (Aggressive), added bullets, and unknown LaTeX commands. The agent puts back flagged lists and saves only a passing result.
- **Keyword score and changes** (borrowed, within the truthful rules, from Tsenta, Jobscan, Teal and Huntr; see the doc's comparison): the page scores the source and tailored resume on the job's keywords (`job.keywords`, new on the board match, `mustHave` from the matcher's sections; must-haves count double). Missing keywords are only listed, never added. A before-and-after view of each changed list has "Keep the original here". The PDF compiles with the board's own engine (`web/src/latex/engine.js`).
- **One per company:** a company's tailored resume is reused; the server refuses a second one (unique `tailored_resumes_one_per_company`). Several roles queued or applied at one company force Honest (page, `tailor::mode_for` and the save). Tailored resumes have their own cap (50), don't count toward the 10, and are left out of the server's resume match and the extension's ranking.
- **Sent to the AI:** the job's company, title and description, the other role titles at that company, the resume's bullet and skills text, and (Aggressive only) technology names from your other materials. Contact details, other resumes' text and answers are never sent. Company research is company-level only (its careers board, or a search with the company name, careers site and job title); no person is looked up. 20 runs and 20 saves per user a day; runs count toward `DRAFTS_PER_DAY`.
- **Agent** (`agent/lib/tailor.js`, used by `pipeline.js` `applyItem` before the fill): the company's tailored resume is attached and becomes the match's pick for the rules; a copy goes to `%USERPROFILE%\.jobboard-agent\Tailored resumes\`. With `"tailor": "honest"` or `"aggressive"` in config.json it makes one first on the board's page in its own window (signed in to the board there once). The agent token now also reads `/api/agent/tailored` and the tailored PDFs.
- **Server:** `crates/api/src/tailor.rs`, `crates/db/src/tailored.rs`, `migrations/018_tailored_resumes.sql`; `resumes.rs` (count), `matching.rs` (exclusion, `job.keywords`) and `autofill.rs` (exclusion); `drafting::tune`/`reasons`, `drafts::research_company`/`parsed_text` and three `resumes.rs` helpers made crate-visible.
- **Wiring:** `pub mod tailor;` (api) and `pub mod tailored;` (db) were added by the voice session; the routes `/api/me/tailor`, `/api/me/tailor/evidence`, `/api/me/tailored` (upload body limit), `/api/agent/tailored` and `/api/agent/tailored/{id}/file` are in `crates/api/src/lib.rs`. Commit the tailoring files together with those `lib.rs` lines.
- **Tests:** `test/resume-tailor.test.mjs` (18: Java→Python, PyTorch/JUnit/Terraform added, metrics, "led", layout, added bullets, Aggressive skills, `\input`, aliases, company key, reuse, several roles → Honest, naming, keyword score, changes), `test/agent-tailor.test.mjs` (7), `crates/api/tests/tailor.rs` (2, CI only). Rust wasn't compiled on this PC (Windows Application Control blocks cargo's build scripts); `rustfmt` is clean. The web build passes.
- **Not verified:** the page in a browser against the real API, and the agent's auto mode end to end.
- **Known gap:** deleting the default resume can make a tailored one the default (`db::delete_resume` picks the newest).
- **Owner steps:** apply migration 018 with migrate.yml before deploying, then try it on one job.

### Done 2026-12-09 (agent 1.1: background runner, job-site accounts, Telegram questions; extension 1.27.0) — needs migration 016
- **Owner's calls (2026-12-09):** Claude's own review of each job is dropped (the server match decides fit); queued jobs are applied to without opening Claude Code; notifications go only through Telegram; job-site accounts are allowed when the user turns `accounts` on.
- **Runner** (`agent/run.js`, `npm run watch`; `npm run startup:on` adds it to sign-in via `agent/startup.js`): every `watchIntervalMs` (2 min) it reads the queue and works each `queued` item end to end with `agent/lib/pipeline.js` (`applyItem`). No Claude, no tokens. It submits only in `mode: "submit"` under the rules. It warns once through `POST /api/agent/notify` when the extension isn't connected. One browser driver at a time: `browser.lock` in the agent's home; the MCP server says "the runner has it" instead of opening a second window.
- **MCP tools, lean** (`agent/mcp.js` 1.1.0): `agent_status`, `search_jobs`, `queue_list` (with the last results from `results.json`), `queue_add`, `run_queue` (never submits), `answer_field` + `continue_item`, `submit_ready` (`confirm: true`, items `ready_to_submit` within 15 min), `inspect_page`. One line per job back.
- **Reaching the form** (`agent/lib/chrome.js`, `rules.js` `applicationUrl`): direct apply links for Workday (`/apply/applyManually`), Lever, Ashby, Workable, Jobvite, Oracle, Pinpoint, Recruitee, Teamtailor, Breezy; otherwise declines cookies, presses Apply (popups become the item's tab), up to 5 hops; notices closed postings and "already applied"; restores a minimized window (the sign-in helpers act only on a visible page). Multi-page: fills, presses Next when nothing required is open, stops at Submit, open required fields (they become `questions`), errors, or 10 pages. Each item has its own tab (12 max).
- **Accounts (extension 1.27.0):** `agentAccounts({hosts, minutes})` in `agent-bridge.js` approves hosts in `chrome.storage.session`; content scripts ask `autofill:agentAccounts` (top frame, https only). `autofill-login.js` (Workday) and `autofill-account.js` (others; new email-first step for iCIMS-style logins, `signUpInstead`) then sign in once, create the account once (required boxes only), and sign in once more. The ledger (3 grants per tenant per 10 min, failed flag) is unchanged. `sitePassword` also answers on an approved unknown host. Identity providers (Apple, Google, Microsoft, LinkedIn, Amazon, Indeed, GitHub…) are never approved; CAPTCHAs are never touched. After Submit, Greenhouse's emailed code is filled by Gmail and Submit pressed once more. `agentProbe` says which frame holds the form.
- **Rules:** no `review`; `submitAts` adds Workday, SmartRecruiters, Workable (`"*"` = any); a multi-page form counts when the agent walked every page itself to the Submit page.
- **Tests:** `test/agent-rules.test.mjs` (9). `node agent/checks/e2e.mjs`: 8 cases on fake pages with real Chromium and the extension (Greenhouse submit; question → needs_you with questions; Workday sign-in + 3 pages + submit; accounts off; careers page opening a new tab; closed posting; iCIMS email-first; new Workday company, account created).
- **Not verified:** real employer sites and the live portal. Start with `mode: "dry_run"`.
- **Owner steps:** apply migration 016 with migrate.yml before deploying; re-download the agent and extension (or Update in the extension panel); link Telegram on the Account page; `npm run watch`.

### Done 2026-12-09: Telegram-first apply queue (server) — needs migration 016
- **Migration 016** (`016_agent_questions.sql`, idempotent): `apply_queue.questions` (encrypted JSON, `Field::QueueQuestions`) and `chat_pending` (one row per user and channel: what the chat's next plain message is for, `answer` or `search`, 30 minutes). Apply it before deploying: the API reads `questions` in every queue query.
- **Agent API:** `POST /api/agent/queue/{id}` takes `{status, note?, questions?: [{label, required}], quiet?}`. At most 10 questions, each one line of at most 300 characters, repeats dropped. They're kept only for `needs_you` and cleared on any other move. Queue items (agent and web) carry `questions: [{label, required, answered}]`. `POST /api/agent/notify` `{text}` (agent token) sends ≤ 600 characters, HTML-escaped, to the linked chat with a "📋 My queue" button. It's limited to 20 a day and answers `{sent: true|false}`; it never errors without a chat or a bot. An empty text is a 400.
- **Telegram:** every agent move to `needs_you`, `prepared` or `submitted_by_agent` (unless `quiet`) messages the chat. The message shows company — title, what happened, the note and the open questions, with "✍️ Answer: …" buttons per question, "📋 My queue" and "🔗 Open application" (https only). A failed send is logged and never fails the agent's call. An `ans:<item>:<n>` tap checks the item is the tapper's and still `needs_you`, then asks the question. The next plain message goes to the answer bank (global scope, so the extension finds it by the question's text). Then comes the next question; once every required one is answered, the item goes back to `queued` (actor `telegram`, note "Answered in Telegram"). "⏭ Skip" leaves the question open.
- **Bot commands:** alert messages are HTML job cards with "➕ Queue #id" buttons. `/jobs` pages 8 at a time with "More ▶". `/search <words>` and `/jobs <words>` search the whole board (default view; title or company has every word), with "More ▶". `/search` alone asks for the words. `/queue` lists open items with Answer buttons. The menu is New jobs · Search · My queue · My alerts · Pause · Resume. The `/apply` reply says the agent picks it up when it runs, otherwise apply from the Queue page.
- **Queue page:** a `needs_you` item lists its questions and has "Try again" (back to `queued`).
- **Tests:** unit tests in `chat.rs`, `queue.rs`, `telegram.rs` and `alerts.rs`. The integration tests in `crates/api/tests/api.rs` (questions → Telegram → answers → queued; notify; paging and search) run in CI only (Postgres).
- **Not verified locally:** Windows Application Control blocks cargo's build scripts and rustfmt on this machine, so formatting, clippy and every test are checked only by the rust.yml CI run on the next push.

### Done 2026-12-09 (apply agent: MCP server, auto-submit for full matches) — needs migration 015
- **Owner's call:** the agent may submit an application itself, but only one that's a full match with nothing for a person to look at. This replaces "an agent never submits" (docs/agent-apply.md and CURSOR.md are updated). Everything else is left filled in its tab, marked `prepared` or `needs_you`.
- **`agent/`** is an MCP server for Claude Code (`jobboard-agent`, Node 20+, cross-platform). Setup is in `agent/README.md`.
  - Tools: `agent_status`, `search_jobs`, `get_job`, `match_job`, `queue_list`/`queue_add`/`queue_update`, `review_job` (Claude's own read), `open_application`, `fill_application`, `inspect_page`, `set_field`, `decide_submit`, `submit_application` (needs `confirm: true`). Prompt: `apply_from_queue`.
  - Config is `%USERPROFILE%\.jobboard-agent\config.json`. Its default `mode` is `dry_run`.
  - Every request to the live site is spaced 30 s apart.
- **The rules** (`agent/lib/rules.js`, `test/agent-rules.test.mjs`):
  - Server score ≥ `minScore` (75), the pick isn't weak, and the job has a description. No block or warning checks, except `allowWarnings`.
  - Claude's verdict is `strong` with no concerns.
  - Greenhouse, Lever or Ashby; one page with one submit button; no CAPTCHA and no password box.
  - Every required field is filled, the resume (the match's pick) is attached, and nothing is left under Needs you.
  - No AI drafts, no Claude-typed answers, and no filled personal-only kinds.
  - Under the server cap and `maxSubmitsPerRun`.
- **Browser** (`agent/lib/chrome.js`):
  - Playwright's Chromium with `extension/` loaded, on its own profile (`~/.jobboard-agent/chrome-profile`), shown on screen.
  - Installed Chrome 137+ ignores `--load-extension`, so `browser: "chrome"` needs a one-time Load unpacked.
  - The extension's panel is a closed shadow root, so the controller calls the worker instead: `agentFill`/`agentStatus` in `extension/agent-bridge.js`.
  - `agentFill` sends `autofill:agentFill` to the frame holding the form. `runFill()` in autofill.js is the old `fill.onclick` body, now shared by the button. The report lists every field with its group, reason, value and kind.
  - The extension has no `tabs` permission, so the bridge falls back to the active tab. The controller checks that the report's URL is its own page.
  - Submit presses the one button, then waits 30 s for thank-you text or a confirmation page. Otherwise the item goes to `needs_you`.
- **Server** (migration `015_agent_submit.sql`, `crates/api/src/{queue,matching,lib}.rs`):
  - New status `submitted_by_agent`, which the agent may set only from `prepared`. It may also move `submitted_by_agent` → `needs_you`. It still never sets `submitted_by_you` or `skipped`.
  - `AGENT_SUBMITS_PER_DAY` (default 10; 0 = off; owners are counted too): 403 when off, 429 over the cap.
  - New routes: `POST /api/agent/queue` (add) and `GET /api/agent/jobs/{id}/match` (the match plus the job description and the picked resume's text).
  - `GET /api/agent/queue` now returns `submitsLeft`.
  - Queue page: an "Apply agent" card that creates the token, and the label "Agent applied".
- Extension 1.26.0.
- **Web guide:** `/auto-apply` (`web/src/pages/AutoApply.jsx`, sidebar "Auto-apply") walks a user through setup.
  - Steps: create the agent token, download `/downloads/job-board-agent.zip` (packed by `web/scripts/pack-extension.mjs` next to the extension zip), `npm install` and `npm run setup` (the agent's Chromium).
  - A copy-paste command writes config.json with the token filled in; the page has Windows and Mac versions. Then `claude mcp add`, a one-time connect of the agent's browser window, and running the queue.
  - It also lists the rules, the statuses and how to stop it. The Queue page links to it, and the Privacy page has an "Apply agent" entry.
  - Unzipped next to `job-board-extension`, the agent finds the extension by itself. config.json may carry a UTF-8 byte-order mark, which PowerShell 5.1 writes.
- **Tests:**
  - Rust: new integration tests in `crates/api/tests/api.rs`. fmt, clippy and the full suite pass against Postgres, in Docker.
  - Node: `test/agent-rules.test.mjs` (8).
  - `node agent/checks/e2e.mjs` passes. It runs real Chromium and the extension on a fake Greenhouse page: it fills, decides, submits once to the fake page and confirms. A required unknown question goes to needs_you, not submitted.
  - `test/extension-autofill-live.cjs --live` still passes.
- **Not verified:** a real run against the live portal with a real agent token, and any real employer form. Start in `dry_run`.
- **Owner steps:**
  1. Apply migration 015 with migrate.yml before deploying. Until then an agent submit answers 500.
  2. Deploy.
  3. Create the token on the Queue page, then follow the config and `claude mcp add` steps in `agent/README.md`.

### Done 2026-12-05 (Groq Qwen drafts + "Your story") — needs migration 014 (`014_user_stories.sql`) and `GROQ_API_KEY`
- **Groq first, Gemini second.** `crates/accounts/src/groq.rs` (OpenAI-compatible chat API, bearer key, no redirects, `<think>` stripped, errors mapped to `GeminiError` kinds). `drafts.rs::generate` asks Groq (`GROQ_MODEL`, default `qwen/qwen3.8-27b`) with up to 55% of the 25 s budget (15 s max) when Gemini is also set, then the Gemini chain with what's left. A Groq error, or a reply that isn't the drafts JSON (`drafting::readable`), hands over. `drafting::chat_body` sends the same RULES and materials with strict `json_schema` output and `reasoning_format: hidden` for reasoning models. `/api/health` adds `draftProviders` (`["groq","gemini"]`).
- **"Your story"** (Profile page and Welcome step 3, `web/src/components/StoryEditor.jsx`, `web/src/story.js`): four documents (USER = background and career plan, SOUL = voice, STORIES = true stories per `##` heading, NOTES). A **Copy prompt** button gives a ready prompt for ChatGPT/Claude that writes all four from what the assistant knows about the user; pasting its whole answer fills the boxes (`splitStory`, by `=== USER.md ===` headers). Stored encrypted (`Field::UserStory`, `migrations/014_user_stories.sql`, `user_stories`), `GET/PUT/DELETE /api/me/story` (session + CSRF; four empty documents delete it; 12k chars each, 30k total), in the export, deleted with the account. **No extension route:** only the drafting server reads it. `accounts::story::Story::for_questions` sends USER and SOUL (capped), the stories sharing the most words with the questions, then notes, within `drafting::STORY_BUDGET` (9k chars) — a free model's per-minute token limit is small. Story text is redacted like the resume; its numbers and claims ("quickly learned…") count as the candidate's own.
- **Unknown numbers no longer drop a draft:** it's kept with `note: "Check the number 87: it isn't in your resume or story"`, shown as "AI draft: …" in the panel. Invented claims are still refused.
- **Extension:** a box the page re-rendered since the fill is found again by label before typing (`freshField` in autofill.js; the likely cause of "Couldn't type the draft here"); the status line no longer names Google.
- Tests: `story.rs`, `groq.rs`, drafting unit tests; `api.rs` `the_story_is_saved_encrypted_and_only_its_owner_sees_it`, `groq_drafts_first_with_the_story_and_gemini_takes_over_when_it_fails`, `groq_alone_is_enough_and_its_failure_is_a_503`, story in `every_per_user_route_refuses_another_users_data`; `test/web-story.test.mjs`.
- Owner steps: apply `migrations/014_user_stories.sql` (migrate.yml; it runs every migration in order, 013 from main included) before deploying; set `GROQ_API_KEY` (free at console.groq.com) on Vercel. Without 014 the story routes answer 503 and drafts go on without a story.

### Done 2026-12-05 (AI drafts for open questions, Gemini) — needs `GEMINI_API_KEY` on Vercel
- Extension 1.25.0: after a Fill (no tailored application picked), open questions still empty ("Why do you want to work here?", "Describe a project…") are drafted in **one** request and typed in under a new **AI drafts** group ("AI draft, read before submitting", **Redraft** button). `draftCandidates` / `draftable` in `extension/autofill-fields.js` pick them (text areas, or one-line boxes asking something open; never sponsorship, work auth, EEO, pay, dates, relocation, how-heard, years/degree yes-no, yes/no about you, contact details, cover letters; upstream's `reworded()` intents are reused). `autofill.js`: the request starts after the fill loop and is applied after `busy` clears, guarded by `generation`, `step()` and a new `draftRun` counter (bumped by every Fill and by closing), only into boxes still blank and unfocused. `adapter.replace()` swaps a draft only while the box still holds it exactly. Drafted answers are held with `drafted: true`, so the after-submit save card pre-ticks "Use only for <company>". Popup Settings: **Draft open questions with AI** (`aiDrafts`, default on). The worker (`autofill:draft` in `autofill-api.js`) sends only `sender.url`, refuses the popup, LinkedIn/Indeed/Glassdoor and the toggle off, waits 28 s (`request()` has a `timeout` argument now), and keeps only the ids it sent.
- Server: `POST /api/autofill/draft` (`crates/api/src/drafts.rs`, bearer token). Pure logic in `crates/accounts/src/drafting.rs` (the server's own never-draft rules, which always apply; materials sent as one JSON object; contact details redacted from resume text; output checks that drop unknown/duplicate ids, `needsUser`, placeholders, contact details/links and **any number not in the resume or the job**; UTF-16-aware cut to `maxlength`). `crates/accounts/src/gemini.rs` calls `v1beta/models/{model}:generateContent` with the key in `x-goog-api-key`, JSON `responseSchema`, thinking off/low per model family (2.5: `thinkingBudget`, 3.x: `thinkingLevel`), no redirects; logs status and token counts only. **Model chain** (`GeminiClient::generate_first`): `GEMINI_MODELS` best first (default `gemini-3.1-pro-preview, gemini-3.8-flash, gemini-3-flash-preview, gemini-3.5-flash-lite`) within one 25 s budget; a non-last attempt gets at most half the budget and leaves a fifth for the last; a 429/503/504, timeout, 5xx or 404 hands over to the next model; a model that failed rests (429: 10 min, busy/timeout: 2 min, 404: 1 h) and is skipped, except the last, which is always asked. The reply names the model (`model`). A timeout is its own error (503 "took too long"), and the extension retries a busy/slow batch once by itself. **Claim check**: besides numbers, a draft is dropped when it says something about the candidate that's typical embellishment ("had not previously used", "from scratch", "quickly mastered", "taught myself", "for the first time"…; `CLAIMS` in `drafting.rs`) and the candidate's own materials don't say it. The rules also tell the model to answer motivation questions from the JD and to tell "a time you…" stories only from real examples. The job comes from the board when the page's URL matches (`matching::board_job`), else from the page text the extension read (`JobPosting.extract` with `api:true`). The resume is the picked one (another user's is a 404) or the default; text from `resumes.text` (`db::matching::resume_text`), else its parsed fields. Caps: `user:{id}`/`draft` per day (429; owners exempt) and `global`/`draft` per day (503 "paused"). Audit kind `answers_draft`. No migration.
- Rippling forms (found testing 2026-12-05): custom questions are a `<p>` above a box with no label, aria-label or placeholder, and standard fields carry a generic `aria-label` ("textbox", "Search", "Select...") beside their real `aria-labelledby`. `autofill-adapters.js`: `nearbyLabel` now also takes the closest plain text just before the control (generic forms only), and `genericAria` aria-labels give way to the next label source. This also makes Rippling's race question read as EEO instead of a "new question". Test: `Rippling: questions are read from the text above them…`.
- **Company lookup for "why us" questions** (`drafts.rs` `research_company`, cached a day per company and careers site): first the employer's own careers board (`drafting::board_page` allowlists known job-board hosts, https only, same-host redirects, 5 s, 3 MB; `board_description` reads meta/JSON-LD/`__NEXT_DATA__`, e.g. Rippling's `jobBoard.subtitle`, Greenhouse's board API `content`), else a Google Search grounded call (`research_body`, purpose `search`, its own resting map so a search 429 doesn't sideline a model for drafting). Verified 2026-12-05 on NeoSigma (Rippling): the board's description was used and the draft referenced it. **Google Search grounding answered 429 on every model for the free-tier key**: it needs billing. The notes go to the model as `job.companyResearch` and their numbers may be used. `DRAFTS_WEB_RESEARCH=false` turns the lookup off.
- Also from that test: Rippling's joining date is three boxes (`aria-label` month/day/year); the adapter now gives each `datePart` and the question above, `datePart()` fills day too, and "joining date" maps to `preferences.earliestStart`. Redraft restores the previous draft if the new one can't be typed; drafts emptied by the page within 1.5 s are typed again once (`recheckDrafts`).
- More from the Rippling test: (1) the off-page honeypot rule measured from the screen, so boxes scrolled past (after the EEO dropdowns at the bottom) were refused as traps; it now adds the page's scroll. (2) The résumé input is hidden inside a `<label aria-labelledby="file-input-N field-N-label">`; a file input now takes that label's `aria-labelledby` (minus "Total 0 file selected"), and an upload prompt listing file types ("Drop or select (.doc / .docx / .pdf)") still counts as a prompt. (3) Radios are `<div role="radio">` over `aria-hidden` inputs: the drawn choice is the anchor, its text the option, it is what gets clicked, and the question is the radiogroup's label or the text above it (a bold word inside that sentence no longer wins).
- **Text-message consent** (new profile choice `preferences.textMessages`, Yes / No / not set, on the Profile page under preferences): `classify` gives kind `textConsent` to a radio, select, dropdown or checkbox about texts alone (`TEXTS`, and none of `NOT_JUST_TEXTS`: calls, email, marketing, terms, privacy, a signature…), answered only from that choice (never a saved answer); an opt-in checkbox is ticked for Yes and left unticked for No. Not set leaves it to you.
- **In-office questions** (2026-12-05): profile `preferences.inOffice` ("Willing to work in the office full-time (on-site every day)?", Profile page Preferences, next to the on-site/hybrid Yes/No over `workMode`). `autofill-fields.js` `officeQuestion` / `officeAnswer`: yes/no questions about the office alone (radio, select, combo, yes/no buttons, or a plain text box); "5 days", "every day", "fully on-site" use `inOffice`, "hybrid", "3 days a week" use `workMode` (remote = No), plain ones use `inOffice` else remote-only = No, and anything the profile doesn't settle stays for the user. Mixed with relocation, travel, pay or eligibility: left for the user. Panel reason "From your work-location answers in your profile, check it".
- Local test database: `crates/api/tests/api.rs` turns `max_users` off and compose's dev API sets `MAX_USERS=0`; test runs had filled the default 500-user cap in the persistent volume ("Sign-ups are full for now").
- `vercel.json` now has `"functions": {"api/server.rs": {"maxDuration": 30}}`. **Check it on a preview deploy before it reaches main**: Vercel fails the build when a `functions` pattern matches nothing.
- Privacy page and Autofill page updated (Gemini's free tier lets Google use what is sent; turn on billing for the key to avoid that).
- Tests: `drafting.rs`/`gemini.rs` unit tests; `crates/api/tests/api.rs` `drafts_answer_503_when_not_configured`, `the_extension_drafts_open_questions`, `drafts_are_capped_and_a_busy_gemini_is_a_503`, `the_server_wide_draft_cap_pauses_drafting` (fake Gemini), and a draft case in `every_per_user_route_refuses_another_users_data`; JS tests in `extension-autofill-{fields,adapters,api}.test.js`.
- Verified live on 2026-12-05 against the local dev API with a free-tier key: drafts in 2-13 s, Redraft, sponsorship/salary never sent. Free-tier behaviour seen that day: Pro models answer 429 at once (no quota), `gemini-3.8-flash` took 6.5 s, then 35 s, then timed out, and `gemini-3.5-flash-lite` answered in 1-2 s; hence the chain. **A Google AI Pro (Gemini app) subscription doesn't raise API limits**; Cloud Billing on the key's project does (Tier 1), and the subscription's monthly Cloud credits apply to API calls made with a paid key. Not verified yet: a live Fill through the extension on a real Greenhouse/Ashby form (needs Playwright's Chromium, or a manual run in Chrome).

### Done 2026-12-05 (questions the profile settles; AI picks for other choices; in-office preference)
- **Profile rules** (`autofill-fields.js` `settledByProfile`, tested on Flatiron Health's Greenhouse form): sponsorship worded "now, or will you in the future," (`intentWords`); the sponsorship follow-up "willing to answer questions to help evaluate sponsorship" -> Yes once the profile states sponsorship (`sponsorFollowUp`); relocation phrasings ("…to the preferred primary location of the position", not "at your own expense"); "Have you ever worked for X / do you now or have you ever worked for Roche or a Roche subsidiary / former employee of X" against the experience list (`workedAt`, empty history = left to the user); "Does your current employer…/Do you currently work for a … company" -> No when no job is current, "Are you currently employed?" either way (`currentEmployer`). Panel says "From your work history, check it". "Acknowledge" notices and terms stay with the user (protected).
- **In-office preference**: `preferences.inOffice` (Profile -> Preferences, "Willing to work in the office full-time (on-site every day)?"); in-office yes/no questions are answered from it and `workMode` (`officeQuestion`/`officeAnswer`: full-time vs hybrid "3 days" vs plain).
- **AI picks for other choice questions** (Yes/No, dropdowns no rule settles): `choiceCandidates`/`choosable` (never sponsorship, work auth, EEO, pay, terms/acknowledgements, how-heard, years of experience; mirrored server-side in `drafting::choosable`), options read with `adapter.peekOptions` (opens a closed menu, reads, closes, picks nothing), sent with kind `choice` in the same request (MAX_QUESTIONS 16). The model must answer with one of the options exactly (`check` for `Kind::Choice`, and again in the worker); work preferences and home city (`Materials::with_preferences`) go only with choice questions. Shown as "AI answer from your profile, check it", no Redraft.
- **Requests carry today's date** (`"today"`): without it both Gemini and Groq read "B.S., May 2026" as unfinished and picked "highest completed education: High school". With choice questions the request goes to Gemini first, Groq only as fallback: Groq's qwen model still contradicted itself on choices (verified live 2026-12-05; Gemini picked all correctly).
- Local only: `compose.yaml` sets `DRAFTS_PER_DAY` to 10000 because the test suites share the dev database and count against the same daily cap (production default stays 200). The integration tests set `max_users = None` for the same reason (502 accumulated test users had filled the 500 cap).
- **Person questions** (2026-12-05): "the country you are applying to" reads as the US for right-to-work and sponsorship (`APPLYING_COUNTRY`); "Are you a U.S. citizen or national, U.S. lawful permanent resident, refugee … or asylee?" -> Yes for citizen/green card, No on a visa (`usPerson`); "If no, … country of citizenship … If yes, select 'N/A'" -> N/A for a U.S. person, else the new profile field `workAuth.citizenship` ("Country of citizenship", Profile -> Work authorization; `WorkAuth::citizenship` in `profile.rs`, no migration: profiles are JSON). "Preferred First Name" falls back to the first name (panel says so); "Preferred/Legal/Last name (if different)" is left empty (Skipped). Salary questions stay with the user.
- **Workday rows** (checked against a saved NVIDIA Workday "My Experience" page, 2026-12-05): a row is `div[data-fkit-id="education-44--null"]` inside `[role="group"][aria-labelledby="Education-1-panel"]`, but every field box in it also has `data-fkit-id="education-44--schoolName"`; only the `--null` one is a row (the earlier selector made every box its own row, so values came from the wrong entries: the cause of "Check the existing row" and School/GPA "did not keep"). Rows are also found from control ids (`rowIdPrefix`). The page root is `applyFlowMyExpPage` (`roots.workday` takes `[data-automation-id^="applyFlow"]`). Dropdown buttons carry `aria-label="Degree Bachelors Required"` (`ownAria` drops the shown value and "Required") and a hidden `<input class="css-77hcv">` with no id/name beside them, now skipped (it was the "Degree" box the AI tried to type into). Field of Study and Skills are multiselects (`data-uxi-widget-type="selectinput"`): `read()` is the picked items (`pickedItems`), never the search text; Field of Study is typed, searched on Enter and the matching result picked; the picked-items list (`selectedItemList`, also a listbox) is never taken as the menu. Skills get kind `skills` ("Pick your skills from the site’s list"; filled from Workday’s own resume parse, not by us). Rows Workday filled from the resume are matched to the profile entry they hold (`F.matchRows`: same company/school, or one name starting with the other, "Initech Pune" = "Initech"; else most fields alike; blank rows take the rest) and their blanks are filled from it; a filled value the entry disagrees with is flagged ("The page filled “Bachelors”; your profile says M.S."). `holds()` accepts the same number written another way and option-picked names. Tests: `Workday My Experience (real markup)…`, `Workday Field of Study…` (made-up values in the page’s markup). Not verified in a live browser: the Field of Study result list’s markup (assumed `[role=option]` in a new listbox) and the Degree menu.
- **Workday, second live Fill (2026-12-05):** (1) an empty Work Experience section got no rows: `sectionFor` climbed from the heading to the whole page (no fields in an empty section) and found three Add buttons. Workday sections are now `[role=group][aria-labelledby="Work-Experience-section"|"Education-section"]`, and the heading climb stops at the first box with one Add button (none if two). (2) "did not keep" on School/GPA and "check the value" on a Degree that showed Masters: Workday redraws a row after each change, so the old element was checked. `adapter.again(d)` finds the box now on the page by its id (used by `holds`, the dropdown pick check, and `freshField` in autofill.js, which matched by label — every education row has the same labels). (3) Month/year boxes are `input[role=spinbutton]`; what Workday took is `aria-valuenow` (absent while showing MM/YYYY), so `read` uses it and `spinTo` types the value, then presses the digits as keys if Workday ignored it; a date Workday never took is reported, not claimed. (4) Field of Study without the profile’s field in Workday’s list: `F.searchQueries` (the name, its first two words, its longest words; at most five) and `F.closestOption` (most of its words, stems alike, at least half) pick the closest result; the panel says "The closest option to your “…”, check it" (`values.note`, `values.picked`). The same applies to a Field of Study dropdown. Tests: `Workday: an empty Work Experience section…`, `Workday redraws a row…`, `Workday month and year boxes…`, `Field of Study missing from the list…`. Still not seen live: Workday’s Field of Study result list and whether its spin boxes take typed values or only keys.
- **Workday, third live Fill (2026-12-05):** (1) Degree kept failing because in Chrome a `<button>`’s `.value` is its value attribute, and Workday’s is an internal id ("0c40f6bd…"): `read()` now takes a button’s shown text, never its value. (2) Date boxes never reached the panel: Workday’s spin inputs are see-through (opacity 0) under the "MM"/"YYYY" they show, and `honeypot()` refused see-through text boxes; a `role=spinbutton` with `aria-valuemax` is never a trap now. (3) "I currently work here" on a past job said "Not in your profile"; it is Skipped, "Left unticked: not your current job in your profile". (4) Field of Study search: the box is pressed first (opens Workday’s prompt), Enter is sent as keydown/keypress/keyup with `keyCode`/`which` 13, results are also looked for as `[data-automation-id="promptOption"]` (label in `data-automation-label`) outside any listbox, and results are pressed (pointer/mouse down and up, then click). Workday’s real result-list markup is still unseen.
- **Lists without your answer, on every site** (2026-12-05, after the user asked that it work for every application, not just Workday’s Field of Study): one rule, `F.listPick(labels, values)`, used by native selects, radio groups, dropdown menus (`combo`) and type-to-search lists (`search`) alike. Order: your own answer (`pick`); for a field of study (`values.near.kind = "field"`, set by `fieldValues`) tier 1 an option with at least half of its words and a telling one (stems; "Science", "Engineering", "Technology"… alone never count), tier 2 a related field by its usual name (`FIELD_FAMILIES`: computing → Computer Science, Computer Engineering, Software Engineering, Data Science…; also electrical, mechanical, business, math/physics), tier 3 a telling word in common (clear winner only) or any field of the family in other words, tier 4 a broader field ("Engineering"); for a degree (`degreeValues`) the same level in other words ("Graduate", "Undergraduate", "Masters / Graduate"; `levelOption`); for a school only "Other"; last "Other"/"Not listed"/"None of the above" (`OTHER_OPTION`). The panel says "The closest option to your “…”, check it" or "Your “…” isn’t in the list: chose “Other”, check it" (`F.nearNote`, `values.note`/`values.picked`). Search lists try your names, then (fields) the first two words and the family’s two usual names (`F.searchQueries`), take tier ≤ 2 at once, keep a weaker result until every search was tried (then search it again and take it), and search "Other" only when nothing came close; results left over from the previous search are ignored. The user confirmed Computer Science or Computer Engineering is fine when Data Analytics isn’t listed. Tests: `any list without your answer…`, `the closest option works in a plain <select>, a radio group and a dropdown menu alike`, `a search list without your field searches related fields…`.

### Done 2026-11-24 (Workday back on the server; extension no longer collects it)
- The 429s were Workday's Cloudflare refusing Node's `fetch` (undici), from GitHub's runners and a home connection alike; the same request through Node's `https` module with the same user agent gets JSON. `src/collectors/http.js` sends `myworkdayjobs.com` through `nodeFetch` (`NODE_HTTP_PLATFORMS`); tests that fake `fetch` clear that set.
- `scripts/discover-workday.js` finds every Workday tenant in Common Crawl, checks each live (one software search, one posting for the employer's legal name) and writes `src/data/workday-discovered.json` (1,244 employers on 2026-11-24, after the usual exclusions). `src/config.js` loads them as `cadence: 'wide'`, search-only entries; `workday-wide.yml` collects them twice a day, `discover-workday.yml` refreshes the list monthly.
- Extension: Workday collection removed (`workday-collect.js`, popup controls, `AutofillShareReady`, `workday-tenants.json`); an update clears its stored settings and alarm.

### Done 2026-11-24 (Workday login on the server) — needs migration 010 before deploy
- One Workday email + password per user, set on the Autofill page ("Workday accounts" card, `web/src/components/WorkdayLogin.jsx`: generate, save, remove; the password is never shown again). Stored as encrypted `{email, password}` JSON (`Field::WorkdayLogin`, bound to the user id) in `workday_logins` (`migrations/010_workday_login.sql`). Routes in `crates/api/src/workday_login.rs`:
  - `GET /api/me/workday-login` → `{ email, set, updatedAt }` (no password); `PUT` `{ email, password? }` (password 12–128 chars with upper, lower, digit and symbol; left out = keep the saved one, required when none is saved); `DELETE` → `{ ok: true }`. Session + CSRF like every `/api/me/*` route.
  - `GET /api/autofill/workday-login` (bearer) → `{ email, password, updatedAt }`, all null when none is saved.
- While the table is missing these answer 503. Export lists the email and date only. Privacy page updated (the password is no longer extension-only). Tests: `workday_login_is_set_on_the_web_and_read_only_by_the_extension`, plus the routes in `every_per_user_route_refuses_another_users_data`.

### Done 2026-11-24 (extension needs no collect token)
- Workday collection and the boards' captures go through the connected account (`/api/capture/jobs`); the server forwards with COLLECT_TOKEN, which no browser holds any more. The popup's Collect token box is gone (an older install's saved token still works).
- Rows from a Workday page must link to Workday, are stored as source `workday`, and count against `WORKDAY_SHARES_PER_USER_PER_DAY` (default 20,000), apart from the 3,000 general share cap. `OWNER_SUBS` accounts aren't counted.
- Share uploads split at 200 rows or ~200 KB (the API takes 256 KB).
- The scrape workflow writes to Neon directly (DATABASE_URL, through src/services/ingest.js, shared with /admin/ingest), like collect. GitHub's COLLECT_TOKEN secret (rotated 2026-11-24) is no longer used by any workflow, so it needn't match Vercel's; only Vercel's own value matters (Node /admin and the Rust share route read the same variable).

### Done 2026-11-24 (Built In links, Workday token message)
- Built In links: a builtin.com link no longer overwrites an employer's link on upsert (pg + SQLite). Titles Built In cut short ("Full-stack Engineer 4" for "…, Enterprise Data Tech") match when one same-city posting fits.
- `fix-builtin-links.js` matches rows we already store from the employer first (the Workday rows from the extension, Greenhouse, …); `--stored-only` runs after every scrape (scrape.yml). Rows stored before this: run backfill-derived, step fix-builtin-links (dry run, then apply).
- Extension 1.18.1: "Run Workday now" says when the collect token is missing. Workday collection sends nothing until the owner pastes COLLECT_TOKEN (Vercel env) into the popup and saves.

### Done 2026-11-24 (job alerts, Telegram, apply queue) — not live until the owner steps below
- **Alerts** (`/alerts`, `crates/api/src/alerts.rs`): saved searches with the board's filters (role, level, sponsorship, restriction) plus companies, title keywords and locations; instant (after each collect), daily or weekly; sent to the user's linked Telegram chat (email alerts were removed 2026-11-24; making an alert needs a linked chat). Name and filters are encrypted (`Field::AlertSpec`). `collect.yml` step "Send job alerts" runs `.github/scripts/send-alerts.sh` after a successful collect: `POST /api/cron/alerts` with `CRON_SECRET`, 10 alerts per call, 30 s apart while `remaining > 0`. Each alert sends jobs first seen since it was made that it hasn't sent (`alert_sent_jobs`), at most 10 per message plus a link to the board. No linked chat or no bot token: nothing is sent and the matches wait for the next run.
- **Chat** (`crates/api/src/chat.rs` = channel-agnostic commands, `telegram.rs` = adapter): link with a one-time code from the Alerts page (`/start CODE` via the t.me deep link, or `/link CODE`); `/jobs`, `/alerts`, `/pause`, `/resume`, `/apply <number|link>`, `/unlink`. The webhook checks `X-Telegram-Bot-Api-Secret-Token`, answers private chats only, and replies inside the webhook response. Chat ids are encrypted and found by an HMAC (`chat-address/v1`). WhatsApp later = a `whatsapp.rs` adapter + `Channel::WhatsApp`; its replies within 24 h of the user's message are free, but alerts outside that window are paid template messages, so it'd be reply-only.
- **Apply queue** (`/queue`, `crates/api/src/queue.rs`): `queued`/`prepared`/`needs_you`/`submitted_by_you`/`skipped`, every change logged in `apply_events`. Extension 1.17.3 shows the next 5 in the popup (read only, `GET /api/autofill/queue`). Agent groundwork: tokens with scope `agent` (`POST /api/me/agent-tokens`) reach only `/api/agent/queue*` and can set only `prepared`/`needs_you`; the user alone sets `submitted_by_you`. Design: `docs/agent-apply.md`.
- Migrations `migrations/007_alerts.sql` and `008_alerts_telegram_only.sql` (Telegram-only default, strips `email` from old alerts; run migrate.yml → apply, before deploying). Tests: `crates/api/tests/api.rs` (`alerts_belong_to_their_owner_only`, `the_queue_is_private_and_an_agent_stops_at_prepared`, `the_alert_run_sends_new_jobs_once` against a fake Telegram, `telegram_links_one_account_per_chat_and_answers_commands`; new routes added to `every_per_user_route_refuses_another_users_data`).
- Rotating `DATA_KEYS` changes the derived keys: linked chats must link again.
- Follow-up: an "Add to queue" button on board rows (`JobsTable.jsx`/`CompanyGroups.jsx`); today jobs reach the queue from Telegram (`/apply`, the Queue buttons) or a pasted link.

**Owner steps for alerts (not done; nothing is sent until they are):**
1. Run the `migrate` workflow with `apply` (adds the 007 tables).
2. (Removed: email through Resend.)
3. Vercel → project `job` → Settings → Environment Variables: `CRON_SECRET` (if not already set; 16+ random characters).
4. GitHub → repo → Settings → Secrets and variables → Actions: `CRON_SECRET` (same value as Vercel). Until it's there the alert step does nothing.
5. Telegram: in Telegram open **@BotFather** → `/newbot` → name + username → copy the token. In Vercel set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` (without @) and `TELEGRAM_WEBHOOK_SECRET` (16+ of A–Z a–z 0–9 _ -). Redeploy, then register the webhook once from your own terminal: `curl "https://api.telegram.org/bot<TOKEN>/setWebhook" -d url=https://job-two-xi.vercel.app/api/telegram/webhook -d secret_token=<SECRET> -d 'allowed_updates=["message","callback_query"]'` (`callback_query` carries taps on the "Queue" buttons).
   **Done 2026-11-24:** bot `@us_swe_jobalerts_bot` ("US SWE Job Alerts"), webhook registered with both update types, Vercel variables set, `CRON_SECRET` in GitHub matches Vercel. Set once through the Bot API (not in code; re-run if the bot is recreated): `setMyCommands` (jobs, alerts, apply, pause, resume, help, unlink), `setMyShortDescription`, `setMyDescription`, and `setMyProfilePhoto` with `web/public/icon-maskable-512.png`.

### Done 2026-11-24 (security audit)
- Roles live in `crates/api/src/roles.rs`: `Role::of` (User, or Owner when the Google sub is in `OWNER_SUBS`) and an `Owner` extractor; owner-only handlers take `Owner`, so others get 404. `/api/auth/me` also returns `role`.
- Session and sign-in nonce cookies are `SameSite=Strict` (sign-in uses GIS popup mode, so nothing cross-site needs them). New test `every_per_user_route_refuses_another_users_data` calls every `/api/me/*` and `/api/autofill/*` route as another user: all 404, nothing changes. **New per-user routes must be added to it.**
- Node `/admin/*`: deny by default. With `COLLECT_TOKEN` it's compared in constant time; without one, only a non-production server answering a loopback request works (Vercel answers 503). Public routes cap page (1000) and filter length (200); async errors are a bare 500 (they used to crash the process).
- Links: normalize drops non-http(s) `apply_url`; the web app renders job links through `webHref` (`web/src/safe-url.js`). `vercel.json` adds HSTS and `X-Frame-Options: DENY`. Dependencies: `npm audit fix` in both packages, plus a `qs` override.

### Done 2026-11-24 (Greenhouse codes per company, Workday create account)
- Greenhouse codes come only from mail naming the company being applied to: the extension sends the board slug (`JobApplicationPages.greenhouseBoard`: path, or `for` on embedded forms) and the page title's company; `gmail::greenhouse_company_matches` checks the subject and the start of the text (letters and digits only). Gmail is searched with `after:<now-15 min>`, up to 10 messages.
- Workday create account is automated at the owner's request (extension 1.20.3): fills email + both passwords, ticks `createAccountCheckbox`, presses `createAccountSubmitButton` once, under the same conditions as Sign In (user interacted, tab visible, no earlier failure). With a CAPTCHA on the form it fills only. Failure (form still there after 10 s) is recorded like a failed sign-in.
- `test/extension-autofill-live.cjs --live` covers sign-in, create account, the CAPTCHA case and a Greenhouse code fill through the fake portal (all pass). Not yet run against a real Workday tenant or a real Greenhouse email.

### Done 2026-11-24 (Gmail connector)
- Settings → **Connectors** → Connect Gmail (`web/src/pages/Settings.jsx`). Replaces the extension's own implicit-flow Gmail sign-in (`response_type=token`, no PKCE, no refresh token), which never shipped because `gmailClientId` was empty.
- Server side, OAuth 2.0 authorization code + **PKCE (S256)** + **OIDC**: `crates/accounts/src/gmail.rs` (client, PKCE, Gmail reading, code/link picking) and `crates/api/src/connectors.rs` (routes). `POST /api/me/connectors/gmail/start` seals `{state, verifier, nonce, exp}` with AES-GCM bound to the user id into `__Host-jb_gmail` (HttpOnly, SameSite=Lax, 10 min; the session cookie is Strict so it isn't sent on Google's redirect). `GET /api/connectors/gmail/callback` checks the cookie, `state` (constant time), trades code + verifier + client secret, verifies the ID token (Google keys, `aud` = Gmail client, nonce), requires `gmail.readonly` in the granted scopes (else revokes), and redirects to `/alerts?gmail=<word>#connectors` with `Referrer-Policy: no-referrer`. A reconnect revokes the replaced grant.
- `gmail_connections` (migration 009): refresh token and Gmail account encrypted (`Field::GmailGrant`), access token cached encrypted (`Field::GmailAccess`) until a minute before expiry. `invalid_grant` on refresh deletes the row (Settings shows Not connected). Disconnect and account deletion revoke at Google. Export lists the connected address only.
- Extension 1.20.0: `gmail.js` asks `POST /api/autofill/gmail/code` / `/verify-link` with the autofill token (skip list of used message ids stays in `chrome.storage.session`), re-checks the code shape and the link (https, this tenant, verify path). `identity` permission, Google host permissions and `config.js` removed. Popup card links to Connectors.
- Limits: 20 connect starts and 600 Gmail lookups per user per day. Tests: `cargo test -p accounts gmail`, `crates/api/tests/api.rs` `gmail_*` (fake Google: PKCE, state, nonce, scope, cross-browser, revocation), `test/extension-gmail.test.js`.
- Not verified: a real Google consent round trip (needs the owner's client, step 2 under "Not verified / open").

### Done 2026-11-24 (closed-job detection)
- Closed postings now leave the board within ~6 hours instead of lingering until retention. `src/services/closed.js`, run from `collectAll` after the upsert.
- Rule: when a company's fetch succeeds with a complete, non-empty listing, each stored row of that source and company that nothing listed this run gets `missed_runs + 1`. At 2 the row is deleted. A row counts as listed if its link is in *any* collector's answer this run, or anything updated it since the run started (another source's copy, a scraper or extension ingest). So a job another source still lists is never deleted, whichever source inserted it. Any sighting resets the count. Failed, empty or `partial` answers never count. Neither does a company where more than half its rows (and more than 2) would go missing at once: that's logged as `closed.suspicious` and left alone. Two boards with one name: if either fails, neither is judged.
- Opt-in per collector with `fullListing: true`: greenhouse, lever, ashby, workable, recruitee, pinpoint, gem (one request returns the whole board); bamboohr, rippling (one list request has the whole board, details only add text); smartrecruiters (paged, but now marks a cut-short listing `partial`). Left out: workday, pcsx, microsoft, amazon, uber, oracle_hcm, capgemini, wipro, goldman_sachs, jibe, eightfold, netflix, bytedance (search, caps, or a failed page that keeps going), jsonld (lastmod filter, `maxDetail`), getro and the aggregators. Also apple and microsoft, which the scraper ingests under the same source name. A test checks that no opted-in source shares a name with a scraper target or `extension`.
- Needs `migrations/006_missed_runs.sql` on Neon. Until it's applied, the step logs `closed.skipped` and the run carries on. SQLite adds the column at boot.
- Known gap: if the only other source still listing a job fails two runs in a row while the employer's board drops it, the row goes. It comes back on that source's next good run.
- First live run (collect run 45373176374, 2026-11-24): closed 0, counted 190 misses, held back 107 companies as suspicious. The cause: the step ran before the retention sweep, which deleted 14,771 rows past 14 days in that same run (backlog from before pruning worked). Those rows made most companies look half-closed. Closing now runs after the sweep. Check the next scheduled run's `collection.closed` / `closed.suspicious` lines.

### Done 2026-11-24 (CURSOR.md T2–T5, collector hardening)
- T2: failed silent Gmail re-auth says "Reconnect Gmail in the extension popup to fill codes." once and stops; code-note colors updated (extension 1.17.2). T1 still waits for the owner's Gmail OAuth client ID.
- T3: updater restarts browsers holding a pre-1.16 copy (`--restore-last-session`); fixed a one-process `Count` bug found in a Playwright sandbox test. macOS script not yet run on a Mac.
- T4: resume-title words (+5) break ties between resumes of one family. T5: Profile Save off until an edit; Welcome uses `ResumesBody`.
- Collector: `collectAll` now awaits the Postgres store (prune and run log never completed before); upserts in 250-row transactions with per-row fallback; runs exit 1 when nothing was fetched or `DATABASE_URL` is missing; first-page failures fail the company. Wayfair is collected via `jsonld` (sitemap + JSON-LD). Collect and scrape are triggered every 30 min and run when 170+ min have passed (`.github/scripts/due.sh`), i.e. every 3 hours.

## Current state and next work (updated 2026-11-24) — START HERE

**Live:** https://job-two-xi.vercel.app (Vercel project `job`, GitHub
`SomyaPadhy4501/Job`). `main` = `fix/panw-staff-and-edge-cases` (kept in
step); the owner asked to push straight to `main` with no PRs. Push to
`main` first, then the branch: pushing both at once makes Vercel build only
a preview first.

**What exists now** (details in "Rust backend" below):
- Rust `/api/*` function (`crates/`, `api/server.rs`): Google sign-in,
  sessions, resumes, encrypted profile + answer bank, extension tokens,
  export/delete, `/api/autofill/*` (bearer), `/api/capture/jobs` (users share
  listings → forwarded to Node `/admin/ingest`), daily cleanup cron. Node
  still serves `/jobs`, `/companies`, `/stats`, `/admin/*`.
- Web (`web/src`): sign-in is required for everything except `/privacy`
  (`App.jsx` → `pages/Landing.jsx`). New accounts go to `/welcome`
  (`pages/Welcome.jsx`: resume → about you → job-board defaults → extension).
  Profile has `board` defaults (role/level/sponsorship/restriction/view,
  validated in `crates/accounts/src/profile.rs`); `pages/Board.jsx` applies
  them when the URL has no filters. Production builds redirect one-off
  `*.vercel.app` deploy URLs to the main host (`web/src/site.js`,
  `main.jsx`): Google sign-in only works on registered origins.
- Extension (`extension/`, v1.14.0, served as a zip from `/autofill`, built
  by `web/scripts/pack-extension.mjs`): autofill on Greenhouse/Lever/Ashby/
  Workday automatically, any other site via popup "Autofill this page"
  (per-site optional permission); resume picker; Ashby Yes/No clicked via
  `safeButton` (no `guardedClick` exists, despite older notes);
  "this country"/"country where the job is located" = US; after the user
  submits, unsaved custom answers are held per tab (`autofill:holdAnswers`/
  `takeAnswers` in `autofill-api.js`, `chrome.storage.session`, 30 min) and
  offered in a small card (`offerHeld` in `autofill.js`). Light UI in the
  panel and popup.

**Production config (done):** Vercel env has `GOOGLE_CLIENT_ID`, `DATA_KEYS`,
`CRON_SECRET`, `STORAGE_DRIVER=s3` + `S3_ENDPOINT/REGION/BUCKET/ACCESS_KEY_ID/
SECRET_ACCESS_KEY` (Backblaze B2, bucket `jobboard-resumes-7k3q9x`,
`us-east-005`; R2 was rejected: the owner won't add a credit card anywhere),
`SIGNUPS_OPEN=true`, `INGEST_URL`. Migration 004 applied to Neon. Google
Cloud project "Job Board" (`job-board-515704`), client "Job board web",
origins `https://job-two-xi.vercel.app` + `http://localhost:5173`; consent
screen is still in **Testing** (only the owner's Gmail can sign in).

**Done 2026-11-24 (second session):**
- Deploy of `bb125ae` confirmed: `/downloads/extension.json` said 1.10.0 and
  `/api/health` was all true.
- Merged the TikTok/ByteDance collector (`src/collectors/bytedance.js`); its
  title gate now passes "Senior" titles so `levelVerdict` reads the posting,
  like every other collector.
- Added Caterpillar (`cat`/wd5), Verizon (`verizon`/wd12) and WEX
  (`wexinc`/wd5) on Workday. TD Bank was already wired.
- Extension 1.11.0: location search boxes (Ashby "Where are you currently
  located?", Greenhouse "Location (City)") type the city and pick the one
  suggestion matching city + state + country (`pickPlace` in
  `autofill-fields.js`; ambiguous = nothing picked, box cleared). Date
  pickers (Ashby "When can you start?") get the earliest start date as
  MM/DD/YYYY. Verified live on OpenAI's Ashby and Figma's Greenhouse forms.
- Save-your-answers: no longer needs the panel opened. Answers are held on
  every step ("Next", "Save and continue") and on submit, merged per tab,
  and offered once the page confirms (new confirmation text, or the form
  gone) or on the next page. Nothing is held unless the extension is
  connected. `test/extension-autofill-live.cjs` has a two-step fixture for
  it (and no longer clicks the popup's removed portal "Save" button).
- `GET /api/autofill/form-schema?url=` (`crates/api/src/form_schema.rs`):
  Greenhouse board API + Ashby `ApiJobPosting` -> `{fields:[{name,label,
  required}]}`, cached an hour per instance. The extension passes it to the
  adapter when the panel opens.
- `web/dist` is no longer tracked; merged worktrees removed.

**Done 2026-11-24 (third session; plan in the session's plan file):**
- **Resume preview** (`web/src/components/PdfViewer.jsx`, `DocxViewer.jsx`):
  Preview beside Download. pdf.js 4.10 on canvases (same-origin worker, no
  eval; cMaps/standard fonts copied to `/pdfjs/` by a Vite plugin), Word via
  docx-preview in a shadow root. Both lazy-loaded. `vite preview` now sends
  `vercel.json`'s headers (plugin `vercelHeaders`) and proxies `/api`.
- **LaTeX editor** `/resumes/latex[?id=]` (`web/src/pages/LatexEditor.jsx`,
  `web/src/latex/`): CodeMirror + Siglum (`@siglum/engine` 0.2.2, TeX Live
  2026, pdfLaTeX) in the browser. Engine code (busytex.js/.wasm, xzwasm.js)
  is pinned to release `tl2026-0cc2592f50103429` and SHA-256-checked before
  it runs (`engine.js`; to upgrade, change RELEASE + hashes from that
  release's runtime.json and ENGINE_VERSION). Only `/resumes/latex` and
  `/siglum/*` get the relaxed CSP (`vercel.json`); the editor is reached by
  full page loads. SwiftLaTeX was rejected (server dead, TL2020).
  Template uses lmodern (T1 without cm-super).
- **LaTeX API** (`migrations/005_resume_sources.sql`, `crates/api/src/resumes.rs`):
  `PUT /api/me/resumes/{id}/latex` (multipart PDF + source, If-Match = file
  sha, own quota `REPLACES_PER_DAY`=50, new key reserved in
  `object_deletions`, old object queued by trigger), `GET/PUT …/source`,
  optional `source` part on upload; resumes carry `fileSha256`, `hasSource`,
  `sourceStale`. **005 must be applied to Neon before this code deploys**
  (every resume query reads `resume_sources`).
- **Extension 1.12–1.14:**
  - Education/experience from the profile (`autofill-fields.js` education
    block: standalone questions, degree levels with tiered option matching,
    school/major exact-name match, per-control date formats; profile dates may
    carry a day). Workday section ids fixed. Honeypot fields never filled.
    Verified live on Discord's Greenhouse form (school typed search, M.S. →
    Master's Degree, discipline).
  - **Manifest `key`: stable extension ID `deleknoaeibijjmfngfobapnpbekhcel`.**
    Updating from ≤1.11 = remove + reload + reconnect once (the Autofill page
    says so). Private key at `C:\Users\aryan\job-board-extension-key.pem`
    (outside the repo; only needed to pack a .crx).
  - Workday sign-in (`autofill-login.js`, own manifest entry, top frame):
    one job site password set in the popup, kept only in the worker's
    IndexedDB; ledger in `chrome.storage.session` (≤3 fills/company/10 min, no
    auto attempt after a failure until the password changes).
  - Gmail (`gmail.js`, `autofill-codes.js`): codes and Workday verify links,
    asked from the portal's Gmail connector (Alerts & Connectors tab); **off
    until `GMAIL_CLIENT_ID`/`GMAIL_CLIENT_SECRET` are set on Vercel**.

**Done 2026-11-24 (fourth session):**
- The 403s were Vercel's automatic DDoS mitigation challenging the owner's
  own IP (Firewall -> Persistent Actions); it expired on its own. IP bypass
  rules need Pro. Bursts of requests from one IP (test runs) can retrigger it.
- Extension 1.17.0: Ashby radio groups (`fieldset.ashby-application-form-input-radio-group`)
  are question boxes, and their option text comes from sibling `label[for]`,
  so Veteran/Gender/Race radios fill (checked live on OpenAI's form). Wider
  wordings for gender, race, Hispanic/Latino, disability, veteran, visa,
  work authorization and "how/where did you hear about ___". The panel no
  longer has "Save my response" checkboxes: new answers are offered only by
  the after-submit card (`offerHeld`).
- Per-resume history: `PUT /api/me/resumes/{id}/history` stores a resume's
  own education/experience in its parsed blob (a reparse replaces it);
  `/api/autofill/profile` returns `history[resumeId]`, and the extension
  fills with the attached resume's history (profile lists as fallback).
- Profile page: card sections, Yes/No buttons, on-site as a Yes/No over
  `workMode` (No = remote), address search via Photon (photon.komoot.io,
  allowed in the main CSP's connect-src; Google Places needs billing), and
  an "Education & experience" card with a tab per resume.
- Not shipped: `web/public/update-extension.ps1` browser-restart change
  (restarts the browser for copies < 1.16); written, never tested end to end.

**Not verified / open:**
1. Production smoke tests still not run (they need the owner signed in in
   the in-app browser; Google's popup only opens from the owner's own click):
   resume upload/download/delete on Backblaze, the cleanup cron (run it once
   from Vercel -> Settings -> Cron Jobs), and listing sharing end to end.
2. Gmail setup (owner) — the connector is built (Alerts & Connectors tab, see
   "Done 2026-11-24 (Gmail connector)"); it stays off until:
   a. A **separate** Google Cloud project (so the sign-in consent screen can
      still be published without restricted-scope review): enable the Gmail
      API; consent screen in **Testing** with scopes `openid`, `email`,
      `gmail.readonly` and the owner as test user; OAuth client type **Web
      application** with redirect URIs
      `https://job-two-xi.vercel.app/api/connectors/gmail/callback` and
      `http://localhost:5173/api/connectors/gmail/callback`.
   b. Vercel env (Sensitive): `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`
      (optional `GMAIL_REDIRECT_URI`; default `$SITE_URL/api/connectors/gmail/callback`).
   c. Apply `migrations/009_gmail_connections.sql` (migrate.yml), deploy, and
      reload the extension (1.20.0).
   Then confirm live: the real From addresses (Workday
   `<tenant>@myworkday.com`, Greenhouse `*@*greenhouse*.io`) and Workday's
   verify-link path (`/verif|activat|confirm/`). Before letting anyone but
   test users connect, Google requires restricted-scope verification **and a
   CASA security assessment** for `gmail.readonly` held server-side; until
   then the consent screen stays in Testing (100 test users max).
3. Workday sign-in on a real tenant is only fixture-tested: whether Workday
   accepts the scripted press on `click_filter`, and its failure/verify
   messages, need the owner's own account. If scripted presses are ignored,
   the panel already falls back to "Click Sign In".
4. Workday My Experience (school prompt, month/year boxes) is fixture-tested
   only (needs a signed-in account to reach).
3. Owner to do: publish the Google consent screen when opening sign-ups;
   move `C:\Users\aryan\job-board-secrets-BACKUP.txt` into a password
   manager; enable Vercel 2FA; decide on server-side gating of `/jobs` and on
   `SHARING_OPEN` / `OWNER_SUBS` / `MAX_USERS` (see doubts below).
4. Plan Part C (port the Node backend and collectors to Rust) is dropped
   (owner's call, 2026-11-24): Node keeps the job API and the collectors.
   Don't propose it again.
5. `.claude/worktrees/priceless-leakey-117b83` still holds an uncommitted,
   abandoned `extension-autofill/` draft; delete it once the owner agrees.

**How to test locally (Windows, no MSVC):** `docker compose run --rm cargo
test --workspace` (Rust + Postgres); `docker compose up -d api` (dev API on
:4100, email-only dev sign-in, `.env` holds the Google client id); `cd web &&
BOARD_API=https://job-two-xi.vercel.app npx vite` (board data from the live
site). Node tests on Node 26 need the node:sqlite shim
(`NODE_OPTIONS=--require <shim>`; better-sqlite3 has no Node 26 build);
`npm ci --ignore-scripts` if better-sqlite3 fails to compile. Live extension
checks: load `extension/` into Playwright Chromium from
`scraper/node_modules/playwright` with `--load-extension`, connect with a
token from the local API, fill real public forms with all network aborted
after load and submits blocked. Never submit a real application.

**Owner preferences:** never auto-submit applications or guess
sponsorship/qualification answers; no credit cards on any service; prefers
the agent to drive the browser for setup; communicates in English/Hinglish.

### Doubts, risks and known gaps (honest list, most important first)

**Not verified live**
- Listing sharing end to end in production (extension → Rust
  `/api/capture/jobs` → Node `/admin/ingest` over the public URL with
  `COLLECT_TOKEN`): only tested locally with a fake ingest server.
- Resume upload to Backblaze from production: health says `storage: s3`,
  but no real upload/download/delete was done on prod. Do one, and check
  the file disappears from the bucket after deleting it.
- Daily cleanup cron (`/api/cron/cleanup`) has never run on Vercel.
- Google sign-in works for the owner (confirmed by them); nobody else can
  until the consent screen is published.

**Autofill doubts**
- Save-after-submit detection is a heuristic (`onSubmitLike` in
  `extension/autofill.js`): a `submit` event, or a click on a button whose
  text starts with submit/send/apply/finish/complete. A final button with
  other wording ("Next" on the last step) is only held, and offered on the
  next page load. A failed submit followed by leaving for another job in the
  same tab can offer that unsubmitted form's answers.
- Held answers are keyed by tab id; a confirmation page in a new tab, or
  after 30 min, loses them.
- "This country" / "the country where the job is located" is read as the
  US because the board is US-only. On non-US jobs (via "Autofill this page"
  on other sites) that would be wrong. It is marked "check it" in the panel.
- `guardedClick` blocks form submission while clicking Ashby Yes/No. It
  worked on OpenAI's live form; if Ashby changes markup it may need updating.
- Saved answers match only on the normalized exact question wording
  (`savedAnswer` in `autofill-fields.js`); reworded questions won't match.
- Company scope uses a URL slug (Ashby/Lever path, Greenhouse `for=`, the
  Workday subdomain), so the same company on two ATSs gets two names.
- Still left for the user: Greenhouse phone (the form doesn't keep the
  value), school/degree dropdowns, EEO unless set.
- Generic (company-built) forms are only tested on a fixture page; Tesla
  blocks headless browsers and Amazon needs a login, so both are untested.

**Product / security doubts**
- The sign-in wall is front-end only. The Node API (`/jobs`, `/companies`)
  is still public, so anyone can fetch job data directly, and search engines
  now see only the landing page. Gate on the server if that matters.
- Every signed-in board visit now calls `/api/auth/me` and
  `/api/me/profile`, which wakes Neon. Watch Neon Free's 100 compute-hours
  a month (shared with the collector).
- Backblaze B2 free tier: 10 GB, plus daily free caps on API calls.
  Without a card, going over blocks requests instead of billing. Each
  autofill downloads the resume (one download call). Fine for a few users;
  check B2 "Caps & Alerts" before opening sign-ups.
- Listing sharing is open to every signed-in user (`SHARING_OPEN` default
  true, 3000 listings/user/day). Links must be on the page's own site or a
  known ATS, but a user could still push junk listings from their own
  site. Consider turning it off, or allowlisting sharers.
- `SIGNUP_ALLOWLIST`, `OWNER_SUBS` and `MAX_USERS` are not set (MAX_USERS
  defaults to 500). The owner usage panel needs `OWNER_SUBS`.
- Secrets exposure: `DATA_KEYS` and the B2 application key each appeared
  once on screen during setup; those screenshots are in the setup chat's
  history on the owner's PC. Low risk, but you can rotate:
  `DATA_KEYS=1:<old>,2:<new>` (old values re-encrypt on next write), and
  make a new B2 key and delete the old one.
- The Vercel Rust runtime is in beta; cold-start time and binary size were
  never measured.
- The resume parser is rule-based (`crates/accounts/src/parser/`):
  two-column PDFs and unusual layouts parse poorly; scanned PDFs give
  "no text".
- Extension distribution is load-unpacked (developer mode warning, manual
  updates). The Chrome Web Store ($5 once) would fix both.

**Code / repo hygiene**
- Profile page: for an account saved before the `board` field existed, the
  Save button can show as enabled before any edit (the draft adds empty
  board defaults). Harmless; clears after one save.
- The Welcome step 1 embeds the full Resumes page, so its heading repeats.
- The level rework (`6e70b61`: seniority read from posting text, 12 boards
  moved to cloud collectors) is now live on `main`; watch the next collect
  runs for count changes.
- The live extension test scripts used during setup weren't saved in the
  repo (only `test/extension-autofill-live.cjs`, which uses a stub API).
  Recreate them from the "How to test locally" notes above.

---

## What this is

Personal job aggregator for **Somya** (the owner). Pulls US-based,
entry-level and 1-2 YOE mid-level software/ML/AI/DS/DevOps roles from
~12 free public sources + an opt-in Playwright scraper. Surfaces them in a
lightweight web UI with role / level / sponsorship / search filters.

Last verified live state (2026-04-24, post-retention + enterprise-pass):
**~2,900 jobs across 16 sources** (700 companies OK, 0 failures, runId 30).
Count is lower than the pre-retention 5,505 snapshot because the DB now
only holds rows posted (or last-seen) within the retention window — see
"Retention" below.

`COMPANIES` in `src/config.js` now holds **682 entries** after the YC ATS +
topstartups.io merges (up from ~47). Re-run `npm run collect` to pick up
the new coverage — the stats above were captured before the merge. First
collect after the merge also triggers a one-shot dedupe migration that
removes existing `apply_url` duplicates (kept oldest row, ran cleanly on
2026-04-24 removing 25 dupes).

**Current state (2026-11-23):** `COMPANIES` holds **1,183 boards**: 1,057
after merging the two branches below, 7 security boards, 96 employers mined
from the new-grad lists, speedyapply's AI list, 9 Jibe career sites, one
Pinpoint board (Confluence Technologies) and 12 boards moved off the browser
extension. The live board showed 904 visible rows with
every filter off (783 in the default view), from 16,480 stored.

**Changed 2026-11-23 (branch `fix/panw-staff-and-edge-cases`):**
- Merged `feat/expand-ats-coverage` (179 more boards, including Cisco on Workday, Okta, Zscaler, SentinelOne, Tenable, Wiz, Snyk, Tanium and 1Password; 5 repointed and 22 dead ones dropped) and `claude/dreamy-leakey-8f1afb` (USCIS sponsor data refreshed to FY2025–26). Both were finished on 2026-11-02 but never merged into `main`. `fix/ci-and-strict-yoe` is an older branch that `main` superseded (d720b24 ported what it kept), so it was not merged.
- **Level comes from what the posting says, not the title alone** (owner's call; replaced a first, Palo-Alto-only exception the same day). Titles mean different things at different employers: Palo Alto Networks hires new grads as "Staff Software Engineer", Walmart's "Software Engineer III" asks for 2 years, and startups call a 2-year role "Senior". The generic `staff` rule had dropped every such posting before its description was read; the board held 0 Palo Alto Networks rows that day. (The rest of that gap was the date and dedupe issues below: its 20 plain "Software Engineer" postings had collapsed into one undated row that cycled in and out of the 7-day window.) Now, in `normalize.js`:
  - `MANAGEMENT_REJECT` (manager, director, head of, VP, chief, supervisor, distinguished) and internships are rejected whatever the posting says.
  - `SENIORITY_WORDS` (senior, sr, staff, principal, lead, architect, III+) are kept only if `levelVerdict` finds the posting puts the role in range: a new-grad track in the title (`NEW_GRAD_TRACK`) or text (`NEW_GRAD_TEXT`: "new grad", "recent graduates", "graduating in 2027", "class of 2027"…, not boilerplate like "early career programs"), or a main requirement of at most 2 years with nothing of 5+ years anywhere. The main requirement is the one tied to a bachelor's or master's degree when given, else the highest stated: Palantir's "3+ years of professional development; 1+ years of networking" is 3, not 1.
  - Plain titles keep the lowest stated minimum, as before.
  - `passesLevel(title, mode)` is the title-only gate collectors use before per-job description requests. It now passes seniority words so their descriptions get read, and `levelRank` puts them last in each collector's capped detail budget. `prune-rejected.js` judges stored rows with the same verdict against their stored description.
  - Replayed on 13,083 live postings from 39 boards (retention off): 443 kept before, 447 after. Added: Pinterest "Sr. MLE", Rivian "Sr. Power Electronics" and Cloudflare "Senior SWE", whose postings ask for 2+ years; Databricks "Staff MLE", whose posting says "2-8 years"; Linear "Product Engineer", a plain title the old reader misread. Dropped: Perplexity's "Member of Technical Staff", which asks for 3+ years.
- **The years reader** (`experience.js`) had three bugs, which hit plain titles too. "What we're looking for: 8+ years of … experience" and "more than 5 years of experience" were read as company history ("for 8 years, Scale has been…"), so the requirement was dropped. A lead-in followed by experience now counts (`EXPERIENCE_AFTER`). A range's upper end was also counted as a second minimum ("2-4 years" read 2 and 4); it now asks for 2. `experienceProfile` returns `{ min, max, top, degree }`, and `extractExperience` still returns `{ min, max }`.
- **Escaped HTML.** Greenhouse's `content=true` sends the markup escaped (`&lt;p&gt;8+&amp;nbsp;years`), and `stripHtml` stripped tags before unescaping. Stored Greenhouse descriptions kept literal `<p>` tags, and "8+&nbsp;years" never read as a number. Escaped markup is now unescaped first, and numeric entities are decoded.
- **Boards moved off the browser extension**, so they run in GitHub Actions with the computer off. The Phenom career sites are front ends over Workday: their public `/widgets` search names each job's Workday apply link. That moved Fiserv, Truist, Southwest, Asurion (2 sites), Blue Yonder, Warner Bros. Discovery, Blizzard and Bose to Workday boards. AmEx (5 kept rows, all sponsorship YES, 1,321 approvals), Nokia and Navy Federal moved to `oracle_hcm`, whose API sits on an oraclecloud.com host behind the vanity domain. Aliases `fiserv`, `bose` and `warner-bros-discovery` were added to `EMPLOYER_ALIASES` so those boards resolve under their brand names. On 2026-12-04 Wayfair, Yelp and Corning moved to `jsonld` (sitemap + the job pages' JSON-LD; `jsonld.js` now follows a sitemap index, which Corning uses) and AutoZone to `oracle_hcm` with a new per-board `keywords` option (one search per word, merged by requisition id), since its tech roles sit past the 500 newest postings. The extension's `STARTER_BOARDS` is now only Tesla, which refuses automated clients; 1.23.1 drops the moved boards from existing installs (`RETIRED_BOARDS` in `background.js`).
- **Workday dates.** `parsePostedOn` read only "Posted N Days Ago", so "Posted Today", "Posted Yesterday" and "Posted 30+ Days Ago" arrived undated and were dated by the first run that saw them. A posting open for months showed as new, was deleted when that date left the 14-day window, then showed as new again on the next run. "30+" is now dated 30 days back, so retention drops it. On 2026-11-23, 48 of the 139 visible Workday rows were undated.
- **Separate openings get separate rows** (owner's call). The company|title|location key also merged *different* openings that share a title and location, so Palo Alto Networks' 20 headquarters "Software Engineer" reqs showed as one. When one direct source lists several openings under a key, `dedupeBatch` (`src/services/dedupe.js`) now keeps each, keyed `<key>#<opening>`. Two rows are one opening if they share the source's posting id or the link, so a req posted on two of an employer's Workday sites stays one row. Aggregators (`AGGREGATORS`) keep collapsing, because Getro tags one job with a different id in each VC network. An aggregator's copy joins the opening it links to, and an unmatched copy is dropped. `upsertJob` (both backends) now matches `apply_url` before `dedupe_key`. Matching the key first let an opening whose group had shrunk back to the plain key overwrite another opening's row. `/admin/ingest` now runs `dedupeBatch` too.
- 7 security / networking boards found by `probe-boards.js names`: Gen Digital, Extreme Networks, Cribl, Coalition, Ping Identity, KnowBe4 and BeyondTrust (end of `COMPANIES`). Probed and not added: Teleport, Keeper Security, Dragos and Cato Networks (0-1 H-1B approvals). Workday tenants weren't probed because Workday was rate-limiting the machine (HTTP 429). F5, Fortinet and Akamai came in with the coverage audit below. Dell, HPE, Proofpoint, Synopsys, DocuSign, Seagate, CyberArk, Rapid7, Trellix, Nutanix and American Express (Oracle HCM) are still to check. AMD posts on a Jibe site no collector reads.
- **Coverage audit** (owner's ask: don't miss employers with jobs). Against the FY2025–26 USCIS data, 341 of the 449 sponsors with 200+ approvals had no board. That count is inflated by scraper-covered employers (Google, Meta), name mismatches (JPMorgan, USAA), universities, hospitals and staffing firms. The new-grad lists are the better yardstick. `scripts/mine-lists.js` reads SimplifyJobs, vanshb03, speedyapply SWE + AI, three Zapply 2027 lists and jobright-ai's SWE list: 3,285 US software postings from 1,014 employers, 802 with no board. Of the 197 with 3+ H-1B approvals, it built boards from their apply links and verified each non-Workday one through its collector. It added 96, at the end of `COMPANIES`: Walmart, Bank of America, Snap, Chewy, Fidelity, F5, Thermo Fisher and LexisNexis Risk on Workday (38 boards, taken from live posting links and unprobed); Texas Instruments, Fortinet, Akamai, Emerson and Honeywell Aerospace on Oracle HCM; Twitch, Veeva, Brillio, Lila Sciences, Addepar and others on Greenhouse / Ashby / Lever / SmartRecruiters / Workable. speedyapply's AI list is now an `mdtable` source too (69 kept rows from 48 employers). Afterwards the uncovered 100+ approval sponsors on the lists dropped from 56 to 37. Still open:
  - **TikTok and ByteDance**: 508 US software postings on the lists and 0 rows on the board. The list copies are too old by the time they're collected, and their career sites (lifeattiktok.com, jobs.bytedance.com) have no collector. Biggest single gap. A separate session is building collectors for both on its own branch (cut from `main`).
  - **Workday tenants known only by name** (site unknown): Caterpillar (`cat`), Verizon (`verizon`), TD Bank (`td`), Wex (`wexinc`). Run `probe-boards.js names` once Workday isn't rate-limiting.
  - **No server-side collector**: Atlassian and Bank OZK (iCIMS); Two Sigma (Avature); Citadel, Citadel Securities, D. E. Shaw, Balyasny, C3 AI, Otter.ai, Carvana, Synopsys and Indeed (own sites); StubHub (EU Greenhouse). Candidates for the browser extension's "My boards". AMD, ICE, Rivian, DocuSign, First Citizens, Susquehanna, Viasat, Medpace and Keysight now come through the Jibe collector (next bullet). Costco is on Jibe too but lists no US software roles.
  - Not added on purpose: universities and hospitals, government, law firms, clearance-bound contractors (Leidos, Booz Allen, GDIT), xAI (excluded), PNC (refuses sponsorship). Dead on the day: `ashby:whatnot` (404), Boston Scientific's Eightfold (403).
  - briansjobsearch.com ("Brian's list") was rechecked. It is a `site:` search builder, not a list of employers, and its platform list already gave us the Workable / Recruitee / Pinpoint / Gem / BambooHR collectors (2026-10-31). Its remaining platforms (UKG / UltiPro, Paycom, ADP, Personio, Comeet, Freshteam, SuccessFactors, Taleo…) host only small sponsors in the new-grad lists, apart from SuccessFactors and Taleo. Those two serve large employers (SAP and others) as plain HTML and would need a scraping collector.
- **Jibe collector** (`src/collectors/jibe.js`). iCIMS Jibe career sites serve a public JSON search at `{baseUrl}/api/jobs`, with the full description in the list, so one collector reads them all with no per-job requests. Catalogues over 1,500 postings are searched by keyword. 9 employers are wired at the end of `COMPANIES`: AMD, Rivian, DocuSign, First Citizens, ICE, Keysight, Susquehanna, Viasat and Medpace. Dry run on the day: 26 kept rows, 14 of them sponsorship YES (Medpace 9). AMD's postings say "This role is not eligible for visa sponsorship", so its 11 rows read NO, which is correct.
- Gigs moved from Greenhouse to Ashby (`ashby:gigs`). Still failing every run: `ashby:fleetline` and `ashby:cedar` (404 on all three startup ATSes) and `workday:nxp-careers` (HTTP 422). All workflows run Node 22, matching `engines` and Vercel; they were on Node 20, which reached end-of-life in April 2026.

**Recently added (2026-04-24):**
- Source `hn_hiring` — HN "Who is hiring?" threads filtered by a maintained YC US-hiring allowlist. Only source with clean per-comment `date_posted`.
- Source `oracle_hcm` — generic Oracle Recruiting Cloud / Candidate Experience collector. Verified live against Oracle (`careers.oracle.com`) and JPMorgan Chase (`jpmc.fa.oraclecloud.com`) on 2026-04-24.
- Enterprise-coverage pass (2026-04-24): added verified entries for DoorDash + HubSpot (Greenhouse), Cohere + Snowflake (Ashby), Accenture + Boeing + Capital One + Mastercard + Red Hat + Samsung + Morgan Stanley + GE HealthCare (Workday), Oracle + JPMorgan Chase (Oracle HCM), Qualcomm (PCSX), Capgemini (standalone). HubSpot is wired but currently normalizes to 0 rows — only `Principal Software Engineer` postings are open, rejected by the senior filter. All others yield 100–1,284 raw rows per run.
- Source `pcsx` — generic Phenom Cloud "PCSX" collector (`src/collectors/pcsx.js`). Same API shape as Microsoft's `/api/pcsx/search` but configurable via `{ apiBase, domain, applyUrlBase }` so the collector is reusable. Currently wired to Qualcomm (884 raw rows). Microsoft remains on its dedicated collector for legacy URL conventions.
- Source `capgemini` — standalone Azure-hosted API at `cg-jobstream-api.azurewebsites.net/api/job-search`. Paginates to Capgemini's full 6.5k-row global catalog; filter-to-`country_code === 'en-us'` pre-slice keeps ingestion to ~500 US rows. Note: Capgemini uses locale codes in `country_code`, **not** ISO 3166 — don't "fix" the `en-us` literal.
- Source `wipro` — Wipro's SAP-SuccessFactors-backed in-house API at `careers.wipro.com/services/recruiting/v1/jobs` (POST). Uses `location: "United States"` request param to narrow the 11k global catalog to ~663 US rows.
- Source `goldman_sachs` — Goldman Sachs's `api-higher.gs.com/gateway/api/v1/graphql` endpoint. Anonymous GraphQL; pulls all ~1.4k global roles and filters to US client-side (no reliable server-side location filter schema).
- Scraper target `deloitte` (`scraper/src/targets/deloitte.js`) — SSR DOM scrape of `apply.deloitte.com/en_US/careers/SearchJobs/?locationTextInput=United+States`. Paginates `?jobOffset=N` in 10-row steps, capped at 30 pages (~300 rows/run). No JSON API exists for Deloitte, so this is the only option. Lives in the scraper microservice because DOM selectors break on layout change — keeping it out of the main collector process insulates the rest.
- Scraper target `phenom` (`scraper/src/targets/phenom.js`) — generic Phenom People DOM scraper, shared across Cisco + Cognizant. Uses anchor-pattern selectors (`/global/en/job/{id}` for Cisco, `/global-en/jobs/{id}` for Cognizant) and falls back on visible DOM location text. Coverage is bounded: Phenom's infinite-scroll usually stalls around 10 visible results unless we click a specific "Show more" button that each tenant styles differently. Ships with the accepted limit; revisit if first-page coverage is insufficient.
- Retention (updated 2026-10-31): the board **shows** jobs posted or first seen within `CONFIG.visibleDays` (default 7, `VISIBLE_DAYS`) and **deletes** them after `CONFIG.retentionDays` (default 14, `RETENTION_DAYS`) — owner's call. The gap stops a still-open undated posting being deleted and re-inserted as "new" every week. Duplicate links are collapsed at collect time (`canonicalUrl` + `dedupeBatch`) and cleaned from the DB by `src/scripts/dedupe-urls.js` (run in the backfill-derived workflow). Was: the DB only holds jobs whose `date_posted` (or, if null, `last_seen_at`) is within `CONFIG.retentionDays` (default 30). Enforced at normalize time (old dated rows rejected) and again at the end of each collect run via `pruneStaleJobs()` in [src/db/index.js](src/db/index.js). Tunable via the `RETENTION_DAYS` env var.
- First-seen date stamp: when a row arrives without a `date_posted` (Microsoft PCSX, Goldman GraphQL, Wipro, most Workday tenants, …), `upsertJob` stamps the current timestamp on first insert. Subsequent refetches hit the UPDATE branch where `date_posted = COALESCE(@date_posted, date_posted)` — so the stamped date is never overwritten. Combined with the retention sweep, this gives every row a meaningful "age" and null-dated retention fallback becomes a safety net rather than the common path. A one-shot backfill in `migrate()` copies `first_seen_at` into `date_posted` for any pre-existing null rows on next boot.
- `scripts/probe-yc-ats.js` — discovers YC companies that publish on Greenhouse/Lever/Ashby. Writes config-ready blocks to stdout; redirect into a file for the verifier.
- `scripts/verify-yc-ats.js` — verifies probe output before merge (Greenhouse exact-name match via `/boards/{slug}` metadata; Lever/Ashby via slug-variant provenance). 12 collisions caught on the first run (e.g. `greenhouse:beam` → "Bridge to Enter Advanced Mathematics" nonprofit, not YC Beam). 357 entries verified and merged into `src/config.js` on 2026-04-24.
- `scripts/probe-topstartups.js` — discovers non-YC curated startups (Anduril, ClickHouse, Chainguard, Harvey, Abridge, Semgrep, …) from topstartups.io. Scrapes the infinite-scroll page, filters US-HQ, reuses the same ATS probe + name-match verification as the YC flow. 277 entries merged.

**Investigated and rejected (2026-04-24):**
- `startup.jobs` — Cloudflare 403 challenge on every endpoint (including RSS). Same bucket as LinkedIn/Indeed/Glassdoor.
- `thehub.io` — Nordic/Danish focus; near-zero US yield after `FILTER_US=true`.
- `theantijobboard.com` — not a listings site, landing page for a newsletter. No scrapeable jobs.
- `wellfound.com` — robots.txt explicitly disallows `/_jobs/`, `*?jobId=*`, `*?jobSlug=*`, `/job_listings/*`. ToS/legal red line; same bucket as LinkedIn.
- `builtin.com` — robots permissive but content Cloudflare-gated and US-tech startup coverage heavily overlaps with what we already get from Greenhouse/Lever/Ashby via the YC + topstartups probes. Not worth the effort given the duplicate-yield.

---

## How to run everything

```bash
cd /Users/somya/Desktop/Job
./run-all.sh
```

That one command:
1. Picks a free port starting at 4000
2. Installs main + scraper deps if first run (Chromium is ~250 MB)
3. Starts the main API + scheduler (every 2 h collect)
4. Starts the Playwright scraper microservice (every 6 h)
5. Opens the browser to `http://localhost:<port>`
6. Streams interleaved logs with `[main]` and `[scr ]` prefixes
7. **Ctrl+C** stops both cleanly (verified)

Env overrides: `PORT`, `RUN_SCRAPER=false` (main only), `COLLECT_CRON`,
`SCRAPER_CRON`, `ENTRY_LEVEL_MODE`, `FILTER_US`, `FILTER_SOFTWARE`,
`COLLECT_TOKEN`.

Other ways to run individual pieces:
- `RUN_SCRAPER=false ./run-all.sh` — main service only (no Playwright)
- `npm run collect` — one-shot collect and exit (no API, no scheduler)
- `cd scraper && npm run scrape` — one-shot scrape and exit
- `cd scraper && npm run scrape:one -- meta` — scrape a single target (debug)

---

## User's priorities (ranked; don't re-litigate)

1. **US-based, full-time** (interns and co-ops are rejected globally in `normalize.js`; don't suggest re-enabling them)
2. **Entry-level OR mid-level (0-2 YOE), judged from the posting itself** (owner's call, 2026-11-23). Manager / director / VP / chief titles and internships are rejected outright. Senior / staff / lead / principal / architect / III+ titles stay only when the posting puts the role in range (a stated main requirement of at most 2 years, or a new-grad track). Everything else stays unless the posting asks for more than 2 years. `II` is mid-level. See `levelVerdict` in `normalize.js`.
3. **Role types:** SWE/SDE, MLE, AI/Research, Data Scientist, Data Engineer, DevOps/SRE/Platform, Security, Mobile
4. **Visa sponsorship tracking.** Classifier is rule-based (`src/services/classifier.js`). **With `AI_TAGGING=true` the collect cron also has MINA's qwen3:8b read each new or changed JD and overwrite role and sponsorship before saving (same columns; rule tags are the fallback). See `AI_TAGGING.md`.** Some sources pre-label sponsorship — their labels win over the classifier via `sponsorship_override`. **Roles a visa holder can't take are hidden by default** (owner's call, 2026-10-31): `deriveRestriction()` in `src/services/clearance.js` adds title rules (Cleared / TS/SCI / Federal / US Government…), explicit no-sponsorship (`NO_SPONSORSHIP`), and a defense/ITAR employer list applied only when a row has no description (`DEFENSE_EMPLOYER`). All stay in the DB; `?restriction=all` shows them. After changing these rules, run the `backfill-derived` workflow so existing Neon rows are reclassified.
5. **Newest first.** Date sort with ISO normalization (`normalize.js::parseDateToIso`).
6. **Cadence:** main every 2 h, scraper every 6 h.

---

## Architecture

Two processes, isolated:

```
┌───────────────────────┐                    ┌───────────────────────┐
│  main service (Node)  │                    │  scraper/  (Node)     │
│  SQLite, Express, UI  │ ◀──── HTTP ──────  │  Playwright + cron    │
│  Always on            │  POST /admin/ingest│  Opt-in, fragile      │
└───────────────────────┘                    └───────────────────────┘
       ▲
       │ reads
       │
  data/jobs.db
```

If the scraper crashes, the main service doesn't notice. `run-all.sh` ties
them together at the process level only.

---

## File map (only the load-bearing ones)

### Main service (`/`)

| File | What it does |
|---|---|
| `src/index.js` | Entry: starts API + cron scheduler |
| `src/config.js` | Runtime config + the master list of companies |
| `src/db/index.js` | SQLite init, schema, migrations, queries |
| `src/api/server.js` | Express routes: `/jobs`, `/stats`, `/jobs/:id`, `/admin/collect`, `/admin/ingest`, static UI |
| `src/scheduler.js` | node-cron wrapper (single-flight guard) |
| `src/services/collect.js` | Orchestrator: fan out to collectors, normalize, upsert transactionally |
| `src/services/normalize.js` | Date parsing, US-location filter, role classifier, level filter, sponsorship override |
| `src/services/classifier.js` | Sponsorship rule classifier (NO precedence beats YES) |
| `src/services/dedupe.js` | In-batch dedupe helper (merges copies of one job; keeps separate openings apart) |
| `src/collectors/http.js` | Shared fetch wrapper with timeout, retries, hostname-scoped TLS bypass, `runWithConcurrency` helper |
| `src/collectors/*.js` | One file per source (see next section) |
| `src/collectors/yc_companies.js` | **Shared utility** (not a collector). Fetches `akshaybhalotia/yc_company_scraper` feed, filters to `regions` contains "United States of America" + `isHiring: true`, exposes `loadUsHiringCompanies()` and `slugName()`. In-process cache — fetched once per `collectAll()` run. Used by `hn_hiring` and `scripts/probe-yc-ats.js`. |
| `web/src/*` | **React UI (Vite + TanStack Query).** Single-page SPA built to `web/dist/` which Express serves statically. See §UI notes. |
| `web/dist/` | Built output — ~190 KB JS + 7 KB CSS, gzipped ~60 KB + 2 KB. Regenerated on demand by `run-all.sh` when `web/src/` is newer. |

### Scraper service (`/scraper/`)

| File | What it does |
|---|---|
| `src/index.js` | Entry: starts scraper cron |
| `src/config.js` | INGEST_URL, cron, target list, Playwright knobs |
| `src/browser.js` | Shared Chromium launch/context |
| `src/ingest.js` | HTTP POST client → main `/admin/ingest` |
| `src/targets/_base.js` | Generic "navigate + intercept + extract" loop |
| `src/targets/{microsoft,apple,meta,google}.js` | Per-site target (responseMatcher + extract) |
| `src/debug-urls.js` | Diagnostic: lists every XHR URL seen during a page load, marks job-shaped JSON responses with `★ JOBS`. **This is how you fix a broken target.** |
| `src/scheduler.js` | node-cron (6 h default) + single-flight |
| `src/run-once.js`, `src/run-one.js` | Manual triggers (`npm run scrape`, `npm run scrape:one`) |

### Top level

| File | What it does |
|---|---|
| `run-all.sh` | **Unified launcher — what the user runs** |
| `README.md` | Project-level documentation (slightly stale re: cadence; defer to HANDOFF.md) |
| `HANDOFF.md` | This file |
| `scripts/probe-yc-ats.js` | One-shot: discovers YC US-hiring companies on Greenhouse/Lever/Ashby and prints copy-paste-ready config entries to stdout. See §Tools & Scripts. |
| `scripts/verify-yc-ats.js` | Verifier: for each entry in a probe-output file, confirms the ATS board belongs to the claimed YC company. Greenhouse: exact-name match on `/boards/{slug}` metadata. Lever/Ashby: provenance (slug must be derivable from YC name or website). Writes `scripts/yc-ats-verified.txt` (config-ready) and `scripts/yc-ats-rejected.txt` (with reason). |
| `scripts/probe-topstartups.js` | topstartups.io-sourced company discovery with built-in verification. Paginates the infinite-scroll homepage, filters US-HQ, probes Greenhouse/Lever/Ashby. Writes `scripts/topstartups-ats-discovered.txt` and `scripts/topstartups-ats-rejected.txt`. |
| `scripts/probe-getro.js` | Resolves VC job-board hostnames → Getro `networkId` (from the board's `__NEXT_DATA__`), then verifies the search API returns US rows before emitting config lines. Takes hostnames as argv, otherwise walks a built-in candidate list. Boards on Consider rather than Getro are skipped automatically (no `__NEXT_DATA__`). |
| `scripts/probe-ats.js` | Same idea as the SmartRecruiters probe, for Workable / Recruitee / Pinpoint / Gem / BambooHR, with the YC US-hiring list added as a second candidate source. `node scripts/probe-ats.js [topN] [platform,...]`. Slug helpers are shared via `scripts/ats-slugs.js`. |
| `scripts/probe-smartrecruiters.js` | Walks `src/data/h1b-sponsors.json` in descending USCIS-approval order and probes slug variants against the SmartRecruiters postings API, keeping only boards with US postings. `node scripts/probe-smartrecruiters.js [topN]` (default 400). Ordering by real approval counts is the point — it surfaces employers that both sponsor heavily *and* are reachable. Note it stops at the first slug variant that hits, which can be a vestigial board (it found `robertbosch`, 1 posting, before `BoschGroup`, 288) — sanity-check counts before merging. |

---

## Sources — per-source implementation status

All collectors return jobs in this common shape:
```
{ source, external_id, company_name, job_title, location,
  apply_url, description, date_posted, countries?,
  sponsorship_override?, entry_level_override?, mid_level_override? }
```

`countries` is for sources whose API reports each location's country on its
own (PCSX/Microsoft's trailing ISO code, Getro's geocoded `location_details`).
When present, `normalizeJob` keeps the row iff it contains `'US'` and skips the
string heuristic `looksUS()` — which can't tell India's "IN" from Indiana once
locations are joined into one string. Prefer it over adding markers to
`looksUS()` whenever the source has structured location data. `inUS()` in
normalize.js applies the same rule for collectors that gate detail requests.

| Source | Type | Where | How |
|---|---|---|---|
| `greenhouse` | ATS API | `src/collectors/greenhouse.js` | Pull 25 companies from `boards-api.greenhouse.io` |
| `lever` | ATS API | `src/collectors/lever.js` | Pull 2 companies from `api.lever.co` |
| `ashby` | ATS API | `src/collectors/ashby.js` | Pull 8 companies from `api.ashbyhq.com` |
| `workday` | ATS API | `src/collectors/workday.js` | Pull a growing set of tenants (now includes Nvidia, Adobe, PayPal, Salesforce, Intel, Walmart, Accenture, Boeing, Capital One, Mastercard, Red Hat, Samsung). Quirk: `total` only on page 1; we cap at 500/company. Description enrichment via per-job detail call, capped to 80/run. |
| `oracle_hcm` | ATS API | `src/collectors/oracle_hcm.js` | Oracle Recruiting Cloud / Candidate Experience list API (`.../recruitingCEJobRequisitions`). Currently wired to Oracle + JPMorgan Chase. Public job detail URLs are deterministic from `uiBaseUrl + /job/{id}` so no browser needed. To add a new tenant, open the public careers page in DevTools, find the XHR to `{apiHost}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?...siteNumber={siteNumber}...`, then add `{ source: 'oracle_hcm', slug, displayName, apiHost, siteNumber, uiBaseUrl }` to `COMPANIES`. |
| `pcsx` | ATS API | `src/collectors/pcsx.js` | Generic Phenom Cloud PCSX collector — same shape as Microsoft's `/api/pcsx/search` but accepts `{ apiBase, domain, applyUrlBase }` per tenant. Currently wired to Qualcomm. To add a tenant, confirm the host exposes `/api/pcsx/search?domain={domain}&query=&start=0&num=10` (most Phenom-Cloud tenants do) and add `{ source: 'pcsx', slug, displayName, apiBase, domain, applyUrlBase }` to `COMPANIES`. |
| `capgemini` | Single-tenant | `src/collectors/capgemini.js` | Capgemini's in-house Azure-hosted search API. Paginates all 6,550 global rows then filters to `country_code === 'en-us'` client-side (the server's country filter is ignored). |
| `wipro` | Single-tenant | `src/collectors/wipro.js` | SAP SuccessFactors-backed in-house endpoint at `careers.wipro.com/services/recruiting/v1/jobs` (POST). `location: "United States"` param narrows the catalog server-side. |
| `goldman_sachs` | Single-tenant | `src/collectors/goldman_sachs.js` | Anonymous GraphQL at `api-higher.gs.com/gateway/api/v1/graphql`. Pulls all ~1.4k global roles (server-side location filter schema is undocumented) and filters to US client-side via `locations[].country`. |
| *(scraper)* `deloitte` | Playwright | `scraper/src/targets/deloitte.js` | SSR DOM scrape of `apply.deloitte.com/en_US/careers/SearchJobs`. 10 rows/page via `?jobOffset=N`, capped at 30 pages. |
| *(scraper)* `phenom` | Playwright | `scraper/src/targets/phenom.js` | Phenom People sites (Cisco + Cognizant). Loads the search page once, then pages the page's own `/widgets` refineSearch endpoint, US only, 100 at a time (~486 Cisco rows). Cognizant serves a Cloudflare challenge and is reported as a failure. |
| `amazon` | Single-tenant | `src/collectors/amazon.js` | `amazon.jobs/en/search.json`, 9 role queries, deduped by id |
| `uber` | Single-tenant | `src/collectors/uber.js` | Uber's public Oracle HCM job API (site `UberCareers`), US only, descriptions for software titles; apply links go to `jobs.uber.com`. The old `uber.com/api/loadSearchJobsResults` returns 404 since 2026-11. No level field, so level comes from title and description. |
| `microsoft` | Single-tenant | `src/collectors/microsoft.js` | `apply.careers.microsoft.com/api/pcsx/search`. 887 jobs. **Found via scraper's debug-urls.js** — replace endpoint if PCSX disappears |
| `netflix` | Single-tenant (Eightfold) | `src/collectors/netflix.js` | `explore.jobs.netflix.net/api/apply/v2/jobs`. L-level detection: L3=entry, L4=mid, L6+=reject |
| `ghlistings` | Curated GitHub JSON | `src/collectors/ghlistings.js` | Generic — URL per config entry. Currently wired to `vanshb03/New-Grad-2027` + `SimplifyJobs/New-Grad-Positions`. Pre-labeled sponsorship via `SPONSOR_MAP` |
| `hn_hiring` | HN Firebase + YC allowlist | `src/collectors/hn_hiring.js` | Walks last 2 "Who is hiring?" threads via `hacker-news.firebaseio.com`, parses `Company \| Role \| Location \| URL` headers, filters by the YC US-hiring allowlist fetched from `akshaybhalotia/yc_company_scraper` (see `src/collectors/yc_companies.js`). Only source with per-comment `time` → clean `date_posted`. Run `scripts/probe-yc-ats.js` to discover YC companies on Greenhouse/Lever/Ashby. |
| *(scraper)* `meta` | Playwright | `scraper/src/targets/meta.js` | DOM scraper on `metacareers.com/jobsearch` + detail pages under `/profile/job_details/*`. Last validated live run captured **26 raw rows** after query/team fan-out plus description-based seniority pruning. Not full pagination — breadth comes from multiple search views, then detail-page extraction. |
| *(scraper)* `apple` | Playwright | `scraper/src/targets/apple.js` | Matches `jobs.apple.com/api/*`. Currently captures 0 rows — API fires no job-list XHRs during our session (SPA is cookie-gated) |
| *(scraper)* `google` | Playwright | `scraper/src/targets/google.js` | DOM scraper on Google Careers search pages + job detail pages. Last validated live run captured **21 raw rows** after query fan-out, detail extraction, and description-based seniority pruning. No RPC decoding needed anymore. |

| `getro` | VC portfolio boards | `src/collectors/getro.js` | **Reports stale employer names.** Portfolio records keep a startup's pre-acquisition name while the posting has moved to the acquirer's ATS — 46 Adobe roles arrive as "Frame.io", 32 IBM roles as "Instana", 16 Salesforce roles as "Airkit", plus Yammer→Microsoft, OPOWER→Oracle, Tessian→Proofpoint, Neon→Databricks. The USCIS lookup misses every one, so they landed `UNKNOWN` despite employers with thousands of approvals. Fixed by `employerFromApplyUrl()`, which derives a second lookup key from the apply_url host (generic rule, no acquisition map) and passes it as `sponsor_company_fallbacks` — see `classifySponsorship`'s third parameter. `company_name` as displayed is deliberately left alone. Net effect on one run: sponsorship `YES` went from 24% to 40% of rows. |
| `getro` (transport) | — | `src/collectors/getro.js` | `POST api.getro.com/api/v2/collections/{networkId}/search/jobs`, unauthenticated. 16 VC networks configured (~63k US postings). Results are **newest-first by default** (no sort param is honoured) so the collector pages until `created_at` crosses `RETENTION_DAYS` — volume scales with posting rate, not board size. `hitsPerPage` is capped at 20 server-side. Rows carry a direct ATS apply URL, a real posting date, and a `seniority` label. Descriptions come from the board's SSR job page (`__NEXT_DATA__ … currentJob.description`); there is no public per-job API. Run `scripts/probe-getro.js` to resolve a board hostname → `networkId`. |
| `eightfold` | Eightfold AI | `src/collectors/eightfold.js` | Generic multi-tenant implementation of the `/api/apply/v2/jobs` endpoint; `netflix.js` is now a thin wrapper over it that adds Netflix's vanity host and L-level hook. **`num` is hard-capped at 10** — the old Netflix collector requested 100 and stepped `start` by 100, silently skipping 90% of the catalogue (19 rows out of 490 postings). Descriptions require the per-job endpoint. Eightfold **rate-limits by IP across all tenants at once**; keep the tenant list short and the request budget low. |
| `smartrecruiters` | SmartRecruiters | `src/collectors/smartrecruiters.js` | Documented public API, no key: `api.smartrecruiters.com/v1/companies/{slug}/postings`. Richest of the ATS sources — the list response already carries `releasedDate`, a structured location and an `experienceLevel`, so rows are fully classified without a detail fetch (detail is used only for description text). `country=us` filters server-side (Bosch 4,812 → 288); `function=engineering` is accepted but silently ignored. Slugs are case-insensitive but exact, with no search endpoint — use `scripts/probe-smartrecruiters.js`, which walks `src/data/h1b-sponsors.json` in descending USCIS-approval order. |
| `workable` / `recruitee` / `pinpoint` / `gem` / `bamboohr` | Per-company ATS feeds | `src/collectors/{workable,recruitee,pinpoint,gem,bamboohr}.js` | Added 2026-10-31 from briansjobsearch.com's platform list. All unauthenticated, one request per employer except BambooHR (list has no description → title pre-filter, then a capped detail call). Endpoints: `apply.workable.com/api/v1/widget/accounts/{slug}?details=true`, `{slug}.recruitee.com/api/offers/`, `{slug}.pinpointhq.com/postings.json` (no posting date → first-seen stamp), `api.gem.com/job_board/v0/{slug}/job_posts/`, `{slug}.bamboohr.com/careers/list` + `/careers/{id}/detail` (unknown tenant = 302). No company search on any of them — discover with `scripts/probe-ats.js` (H-1B sponsors + YC US-hiring list), and review name collisions before merging. **Dover was checked and skipped:** `app.dover.com/robots.txt` disallows `/api/`, and its job pages are a client-rendered shell over that API (no JSON-LD). |
| `jibe` | iCIMS Jibe career sites | `src/collectors/jibe.js` | Public JSON search on each employer's careers host: `{baseUrl}/api/jobs?page=N&limit=100&sortBy=posted_date&descending=true&internal=false[&keywords=…]`. List rows carry the full description, `country_code`, `posted_date` and `meta_data.canonical_url` (the public job page), so there are no per-job requests. Catalogues over 1,500 postings are searched by keyword (Costco lists ~19k, nearly all retail). Many iCIMS employers sit behind a Jibe front end: to check a careers host, request `/api/jobs?page=1&limit=1`. Added 2026-11-23. |

### Sources that are *intentionally* not implemented

| Company | Why not |
|---|---|
| LinkedIn | Paid API + ToS-gray. Won't ship. |
| Indeed | Cloudflare challenge on every request; actively litigates scrapers (Indeed v. Jobs with Us, 2021). Won't ship. |
| Glassdoor | Returns 403 immediately, same parent as Indeed. Won't ship. |
| Handshake | SSO-gated, per-user auth. Could be added as a "paste your session cookie" feature if asked explicitly. |
| workatastartup.com (official YC board) | No public JSON API. Key endpoints 404/redirect to login; data is gated behind a YC candidate session cookie. We get YC jobs via `hn_hiring` (HN "Who is hiring?" + YC allowlist) and via `scripts/probe-yc-ats.js` (YC companies on Greenhouse/Lever/Ashby). |
| TCS / Infosys | Custom closed ATSes (`ibegin.tcs.com` DNS unresolvable, Infosys uses Oracle Taleo). No public JSON search. |
| Cognizant | Workday tenant rejects anonymous CxS calls (HTTP 422 on every facet/site combination). |
| Cisco | Same as Cognizant — `cisco.wd1.myworkdayjobs.com` returns 422 anonymously. |
| Visa | All known Visa careers entry URLs are 404 or DNS-dark (`corporate.visa.com/en/jobs*`, `usa.visa.com/careers*`, `careers.visa.com`, `jobs.visa.com`). No confirmed endpoint. |
| ~~Cisco~~ / ~~Cognizant~~ | Cisco: every US opening via the `phenom` scraper target (and Workday). Cognizant: blocked by a Cloudflare challenge; no source. |
| Goldman Sachs | Workday CxS returns 422 anonymously under `goldmansachs.wd1`/`wd5` for `External`, `GS_External_Careers`, `Professional`, `Campus`, and the `goldman`/`gs` tenant aliases (2026-04-24). |
| ~~Deloitte~~ | Implemented as the `deloitte` Playwright target (SSR DOM scrape) — see Sources table above. |
| General Electric / Vernova / Aerospace | `ge.wd1/wd5` returns 422; `jobs.gevernova.com` and `jobs.geaerospace.com` are both DNS-unresolvable. Unknown backends. (GE HealthCare is implemented — see `gehealthcare` Workday entry.) |
| ~~Wipro~~ | Implemented via the `wipro` collector (SAP SuccessFactors endpoint at `careers.wipro.com/services/recruiting/v1/jobs`) — see Sources table above. |
| HCL America | `careers.hcltech.com` loads but exposes no public job-search JSON — just an OneTrust cookie banner + internal telemetry beacon. No job links on the homepage. `www.hcltech.com/careers` returns HTTP/2 protocol error; `careers.hcltech.com`, `jobs.hcltech.com`, `apply.hcltech.com` are all DNS-dark (2026-04-24). |
| Shopify | Career site is an in-house Shopify Next.js SPA (`shopify.com/careers/search`) — no public JSON API. Greenhouse/Lever/Ashby all 404; `shopify.wd1.myworkdayjobs.com/shopify_careers` returns 422 (2026-04-24). |
| Atlassian | Lever board `atlassian` exists but returns 0 postings (migrated off). Greenhouse 404 under every tried slug; Ashby 404; SmartRecruiters `atlassian`/`Atlassian` returns 0. Current destination ATS appears non-public (2026-04-24). |
| Tesla direct | `tesla.com/cua-api/apps/careers/state` returns 403. Re-checked 2026-10-31 with real headless Chromium: the careers page itself is Akamai "Access Denied" too, so a scraper target won't work either. Remaining routes: ghlistings (only 2 rows live on 2026-10-31) and the `adzuna` entry, which is inert until `ADZUNA_APP_ID`/`ADZUNA_APP_KEY` secrets exist (free key from developer.adzuna.com). |
| Wayfair (2026-10-31) | The `wayfair` scraper target now gets 0 rows: `wayfair.com/careers` serves a PerimeterX bot challenge (HTTP 429 "Access to this page has been denied") even to headless Chromium. Their ATS is Avature (`wayfair.avature.net`, from stored apply URLs), but `/careers/SearchJobs` 404s to non-browser clients and `/careers/sitemap.xml` is empty. Workday/Greenhouse slugs 401/403/422; SmartRecruiters `Wayfair` is a vestigial board. No clean route today. Resolved 2026-11-24: the `wayfair.com/careers/sitemapfile1.xml` sitemap and the job pages answer plain requests, collected via `jsonld`. |
| LinkedIn (as employer or as a board) | LinkedIn the company posts its jobs only on linkedin.com/jobs (careers.linkedin.com just links there), so it falls under the LinkedIn row above. |
| briansjobsearch.com | Not a job source. It has no listings or API — it builds `"<title>" site:greenhouse.io` style queries and opens Google/Bing in a new tab. Scraping search-engine results is out (Google ToS + bot protection). What *is* useful is its ATS platform list: the ones we don't cover yet that publish per-company JSON are Workable, Recruitee, Pinpoint, Gem, BambooHR and Dover. Company discovery for those would follow `scripts/probe-smartrecruiters.js` (walk `h1b-sponsors.json`, probe slugs). |
| startup.jobs | Cloudflare "Just a moment..." challenge on every endpoint (homepage, `/feed` RSS, `/api/v1/*`). Same bucket as LinkedIn/Indeed. Won't ship. |
| wellfound.com (AngelList) | robots.txt explicitly disallows `/_jobs/`, `*?jobId=*`, `*?jobSlug=*`, `/job_listings/*`, `/job_profiles/embed`, `/jobs/applications`. Legal/ToS red line. Won't ship. |
| thehub.io | Nordic/Danish focus; effectively zero US rows after `FILTER_US=true`. Not worth implementation effort. |
| theantijobboard.com | Not actually a jobs site — landing page for an email newsletter. No scrapeable listings. |
| builtin.com | robots permissive, sitemap published, but content Cloudflare-gated and US-tech startup coverage overlaps heavily with Greenhouse/Lever/Ashby via the YC + topstartups probes. Duplicate yield not worth the effort. |
| topstartups.io (as a job collector) | Not a job board — company directory whose "View Jobs" links jump to per-company Notion/career pages. Instead used as a **company-discovery source** via `scripts/probe-topstartups.js`. |
| iCIMS | **robots.txt `Disallow: /`.** Checked 2026-08-13 on `careers-charter.icims.com`, the one tenant of 22 probed that resolved at all — blanket disallow for every user-agent. Same red line as wellfound.com. Separately, tenant hostnames are unguessable (1 hit in 22) and pages carry no JSON-LD, so even if robots allowed it there'd be no clean route. Won't ship. |
| Phenom (as a *generic* multi-tenant collector) | The `pcsx` collector already covers the one tenant whose `/api/pcsx/search` endpoint is actually public (Qualcomm). Probed 12 more large-sponsor career hosts on 2026-08-13 — `careers.cisco.com` returns HTML rather than JSON, the rest 404. Host patterns are not derivable from the company name, so a generic collector would have exactly one user. Cisco/Cognizant stay on the bounded `phenom` Playwright target. |
| Consider.com VC boards (a16z, Sequoia, Greylock, BVP, Founders Fund, First Round, CRV, Battery, Felicis) | Not Getro — a separate platform with no `__NEXT_DATA__` blob, so `scripts/probe-getro.js` correctly skips them. A Consider collector would be a second implementation for the same *kind* of source; worth doing only after the 16 Getro networks are proven insufficient. |
| Bayer (Eightfold) | Reachable and a real sponsor (147 approvals), but 626 postings contained **one** software title. ~63 requests per run for ~1 row, against a shared IP rate limit that also protects Netflix. Probed and rejected — don't re-add. |
| Visa (SmartRecruiters) | Supersedes the "no confirmed endpoint" note above: Visa *does* have a SmartRecruiters board, but it holds 1–2 US postings, so it isn't where they actually hire. Their real ATS remains unidentified. |

If the user asks for any of these again, check this list before re-investigating.

---

## Data model (SQLite)

```sql
CREATE TABLE jobs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key     TEXT    NOT NULL UNIQUE,   -- lower(company)|lower(title)|lower(location) slugified
  source         TEXT    NOT NULL,
  external_id    TEXT,
  company_name   TEXT    NOT NULL,
  job_title      TEXT    NOT NULL,
  location       TEXT,
  apply_url      TEXT    NOT NULL,
  description    TEXT,                     -- HTML-stripped, truncated to 20k
  date_posted    TEXT,                     -- ISO 8601; parseDateToIso normalizes all formats
  sponsorship    TEXT    NOT NULL DEFAULT 'UNKNOWN',   -- YES | NO | UNKNOWN
  role_type      TEXT    NOT NULL DEFAULT 'OTHER',     -- SWE | MLE | AI | DS | DATA_ENG | SRE | SECURITY | MOBILE | OTHER
  is_entry_level INTEGER NOT NULL DEFAULT 0,
  is_mid_level   INTEGER NOT NULL DEFAULT 0,
  first_seen_at  TEXT    NOT NULL,
  last_seen_at   TEXT    NOT NULL
);

CREATE TABLE collection_runs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at      TEXT NOT NULL,
  finished_at     TEXT,
  companies_ok    INTEGER NOT NULL DEFAULT 0,
  companies_fail  INTEGER NOT NULL DEFAULT 0,
  jobs_inserted   INTEGER NOT NULL DEFAULT 0,
  jobs_updated    INTEGER NOT NULL DEFAULT 0,
  errors          TEXT
);
```

Migrations in `src/db/index.js::migrate()` are additive-only (ALTER TABLE ADD COLUMN). Don't do destructive migrations; keep adding.

Sort order on `GET /jobs`:
```
ORDER BY COALESCE(date_posted, first_seen_at) DESC,
         first_seen_at DESC,
         id DESC
```
i.e. newest first, with an undated row (Tesla, most extension captures) placed
by when the board first saw it, the date the page shows as "Seen …". Until
2026-11-24 undated rows sank below every dated one, so 139 Tesla jobs found
that morning sat at the end of the list.

---

## UI notes (`web/`)

**Defaults (owner's call, 2026-10-31):** sponsorship = YES ("Sponsors visas
(confirmed)"; `ANY` in the URL turns it off), restriction = hide, view =
grouped by company. The grouped view reads `GET /companies` (one row per
company with role count and newest date; a single-role company carries its
`job` inline) and expands a company with `GET /jobs?company=<name>`. Both
routes share `parseFilters()` in server.js and `buildWhere()` in each DB
backend, so the two views can't disagree about which rows a filter admits.
`?view=list` gives the old flat table.

**Excluded employers:** Netflix, xAI and Capgemini are hidden from every
source via `EXCLUDED_EMPLOYERS` in `src/services/clearance.js`
(`restriction = EXCLUDED_EMPLOYER`). Their collector entries were removed from
`COMPANIES`. Add to that list rather than deleting rows.

**Browser extension daily run:** `extension/` opens the saved boards once a
day (default 10:00 local; if the machine was off, on the first Chrome start
after that), in an unfocused window that closes itself ~45 s after the last
board loads. Logic in `extension/schedule.js` (tested). It only opens the
user's own list — max 25 boards, one visit each — and never clicks or pages.

React + Vite SPA. TanStack Query owns all server state (rows, pagination
total, filter-scoped results); local component state owns the filter
form. The whole thing builds to static files at `web/dist/` served by
Express — no separate dev process needed in production. In dev,
`npm run dev` inside `web/` runs Vite at :5173 with `/jobs`, `/stats`,
`/health`, `/admin` proxied to the Express port.

What to know:

- **Auto-refresh doesn't flicker.** `useJobs()` sets `refetchInterval: 60_000`
  with `placeholderData: keepPreviousData`. The query silently polls; the
  UI keeps rendering the previous rows until the new ones arrive. No
  "Loading…" flash on filter change or pagination.
- **"N new jobs · click to add" toast.** Background refetches compare the
  new `pagination.total` against `lastSeenTotal` (captured at last explicit
  user interaction). If the total grew, the toast appears. Clicking it
  sets `lastSeenTotal := total` and invalidates the query so the table
  repopulates. Preserves scroll + reading position.
- **Window-focus refetch.** `refetchOnWindowFocus: true` in the default
  `QueryClient` config — returning to the tab triggers an immediate
  revalidation.
- **Retries.** Default 2 retries with capped exponential backoff (~1s,
  2s, 4s). Covers the 503 window when the server clears its cache during
  a collect run.
- **Pagination clamp.** `App.jsx` watches `totalPages` and dispatches
  `clamp` if a filter change drops the current page below the new max —
  so narrowing filters never strands you on an empty page.
- **Single QueryClient.** Defined in `main.jsx`. `staleTime: 15_000`
  keeps us in sync with the server-side 30s cache; any longer would risk
  showing post-cron-tick-stale data.

### Styling
`web/src/styles.css` is a handwritten CSS file — no Tailwind, no CSS-in-JS.
All color/spacing/radius tokens at the top as custom properties; swap
them to re-theme. Layout and "Paper" palette follow JobNavigator's frontend
(MIT; ideas and look only, no code copied): dark left rail
(`components/Shell.jsx`, collapses to icons, a drawer on phones), warm
off-white ground, green accent, Newsreader / Public Sans / JetBrains Mono.
`:root[data-appearance='dark']` holds the dark set; `src/theme.js` and
`public/theme-boot.js` (a file, because the CSP blocks inline scripts) pick it.
The board is a split view: filter pills (`BoardToolbar.jsx`), job cards or
company groups (`JobList.jsx`), and the open job (`JobDetail.jsx`, `?job=<id>`;
a full-screen sheet below 1100px). Saved / Applied / Skipped are stored in the
apply queue (`hooks/useTracking.js`), so they follow the account. Keys: j/k,
s, x, a, o, ?. `/insights` is the Stats page (reads `/stats`).

### Running the dev server separately
```bash
# Terminal A — backend
PORT=4000 npm start

# Terminal B — Vite HMR with proxy to :4000
cd web && npm run dev
# open http://localhost:5173
```
For normal use, just `./run-all.sh` — it runs `npm run build` in `web/`
when `web/src/*` is newer than `web/dist/index.html`, and Express serves
the built bundle on the same port as the API.

### Migration note: Vercel
The React code is framework-agnostic: it would drop into a Next.js app as-is
(TanStack Query runs identically there) if that is ever wanted.

## Normalize pipeline (`src/services/normalize.js`)

For each raw job, in order:
1. Trim title/company/location/url
2. Strip HTML from description
3. Parse `date_posted` → ISO 8601 (handles "April 22, 2026", Unix seconds, Unix ms, existing ISO)
4. **Reject** if missing `company_name` / `job_title` / `apply_url`
5. Classify role (`classifyRole`) → **Reject** if `OTHER` and `FILTER_SOFTWARE=true`
6. Location — **Reject** if not US (and `FILTER_US=true`)
7. Level filter (`passesLevel`):
   - Always reject interns (`intern`, `internship`, `co-op`, `Summer 20XX`)
   - Reject `senior / sr / staff / principal / lead / director / manager / head of / VP / architect / III / IV / V / VI`
   - Note: **`II` is allowed through** (mid-level)
8. Classify sponsorship — but `raw.sponsorship_override` wins if present (`YES`/`NO`/`UNKNOWN`)
9. Flag `is_entry_level` (from override if present, else title regex)
10. Flag `is_mid_level` (from override, else regex on `II`, `Mid-level`, `1-2 years`, etc.) — never double-stamped with entry
11. Compute `dedupe_key = lower(company)|lower(title)|lower(location)` (slugified). `dedupeBatch` later appends `#<opening>` when one direct source lists several openings under it.

---

## Extension recipes

### Add a new Greenhouse/Lever/Ashby company
One line in `src/config.js`:
```js
{ source: 'greenhouse', slug: 'newco', displayName: 'New Co' }
```

### Add a new ATS entirely
1. `src/collectors/<name>.js` exporting `{ source, fetchCompany(company) }`
2. Register in `src/collectors/index.js`
3. Add entries with `source: '<name>'` to `src/config.js::COMPANIES`

### Add a new Workday tenant
```js
{ source: 'workday', slug: 'newco', tenant: 'newco', wd: '1', site: 'External_Career_Site', displayName: 'New Co' }
```
If you get HTTP 422, their tenant blocks anonymous access — give up, don't spend hours on headers.

### Add a new Playwright target
1. Use `scraper/src/debug-urls.js <url>` to discover the API endpoint
2. Look for `★ JOBS` lines — those are job-carrying responses
3. Create `scraper/src/targets/<slug>.js` with `responseMatcher` + `extract`
4. Register in `scraper/src/targets/index.js`
5. Add to `SCRAPER_TARGETS` env var (or default list in `scraper/src/config.js`)

### Fix a broken target
```bash
cd scraper
node src/debug-urls.js 'https://site.com/search?q=software+engineer'
```
Update the target's `responseMatcher` + `extract` to match the new endpoint.
That's how Microsoft went from "needs Playwright" to "direct API" — the
debug tool is the single most important diagnostic in this codebase.

### Add a new curated GitHub listings repo
One line in `src/config.js`:
```js
{ source: 'ghlistings', slug: 'some-slug', displayName: '...', url: 'https://raw.githubusercontent.com/.../listings.json' }
```
Only works if the repo uses the same JSON schema as `vanshb03/New-Grad-2027` (see `src/collectors/ghlistings.js` — it accepts `active`/`is_visible`/`sponsorship` fields).

### Discover more YC companies on Greenhouse/Lever/Ashby
Run the probe, then the verifier, then review the verified output before
pasting into `src/config.js::COMPANIES`:
```bash
node scripts/probe-yc-ats.js > scripts/yc-ats-discovered.txt   # ~3 min
node scripts/verify-yc-ats.js                                  # reads the .txt, writes verified.txt + rejected.txt
# Review scripts/yc-ats-verified.txt, copy desired rows into src/config.js
# When done, the .txt artifacts can be deleted — they're reproducible.
```
The probe loads the YC US-hiring company list and probes each against the
three ATS public APIs with slug variants (YC slug, name-dashed, name-flat,
website domain stem). The **verifier** then filters out slug collisions by
(a) exact-matching the Greenhouse board name against the company name via
`/boards/{slug}` and (b) requiring Lever/Ashby slugs to be derivable from
the YC name or website (provenance check). Real collisions it has caught:
`greenhouse:beam` → "Bridge to Enter Advanced Mathematics" nonprofit,
`greenhouse:14` → a veterinary hospital, `greenhouse:apollo` → "Apollo
Education Systems". **Duplicates** from the upstream YC feed are deduped on
`(source, slug)`.

### Discover more non-YC curated startups on Greenhouse/Lever/Ashby
Run the topstartups probe:
```bash
node scripts/probe-topstartups.js                 # full run, ~5 min
node scripts/probe-topstartups.js --max-pages=10  # quick sample
```
Paginates topstartups.io, extracts US-HQ companies, probes the three ATSes,
and verifies with the same rules as the YC flow (Greenhouse name-match +
Lever/Ashby provenance). Writes `scripts/topstartups-ats-discovered.txt`
and `scripts/topstartups-ats-rejected.txt`. Review the discovered file
before pasting into `src/config.js::COMPANIES`; delete the artifacts once
merged.

---

## Configuration (env vars and secrets)

Moved here from HOSTING.md (deleted 2026-11-24).

| Name             | Where                              | Value                                             |
|------------------|------------------------------------|---------------------------------------------------|
| `DATABASE_URL`   | Vercel env + GitHub Actions secret | Neon connection string (use the pooled one)       |
| `COLLECT_TOKEN`  | Vercel env + GitHub Actions secret | Random 32-byte hex, gates `/admin/*` routes       |
| `INGEST_URL`     | GitHub Actions secret (scraper)    | `https://<vercel-domain>/admin/ingest`            |
| `FILTER_US`      | Vercel env + Actions env           | `true`                                            |
| `FILTER_SOFTWARE`| Vercel env + Actions env           | `true`                                            |
| `ENTRY_LEVEL_MODE`| Vercel env + Actions env          | `permissive` (see `src/config.js`)                |
| `RETENTION_DAYS` | Vercel env + Actions env           | default `14` (drops rows older than N days at collect end)|
| `VISIBLE_DAYS`   | Vercel env + Actions env           | default `7` (how far back the board shows postings)|

**Do not** commit any of these. Vercel has an env-var UI; GitHub Actions has
repo Settings → Secrets and variables → Actions.

### Accounts and autofill (the Rust `/api` function)

All **Vercel only**, marked Sensitive. Never put `DATA_KEYS` or the R2 keys in
GitHub Actions: Actions also holds `DATABASE_URL`, and the two together would
decrypt everything. Give preview deployments their own values (a Neon branch,
their own `DATA_KEYS` and bucket).

| Name                 | Value |
|----------------------|-------|
| `GOOGLE_CLIENT_ID`   | OAuth client id (Google Cloud → Credentials → Web client). Authorized JavaScript origins: the Vercel URL and `http://localhost:5173`. |
| `DATA_KEYS`          | `1:<base64 of 32 random bytes>` (`openssl rand -base64 32`). To rotate, add `2:<new key>`; old values stay readable and are re-encrypted on their next write. Losing every key loses every profile and answer. |
| `DATA_KEY_CURRENT`   | Optional: the key version new writes use (default: the highest). |
| `STORAGE_DRIVER`     | `r2` (Cloudflare R2) or `s3` (Backblaze B2 or another S3-compatible service) |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | With `STORAGE_DRIVER=r2`: a **private** R2 bucket and an API token scoped to that bucket only (Object Read & Write). R2 needs a card on file, even on the free tier. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | With `STORAGE_DRIVER=s3`: any S3-compatible **private** bucket. Backblaze B2 (10 GB free, no card): endpoint `https://s3.<region>.backblazeb2.com`, region like `us-west-004` (both shown on the bucket page), and an application key limited to that bucket with Read and Write. |
| `SIGNUPS_OPEN`       | `false` at launch. `true` lets anyone create an account (publish the privacy page first). |
| `SIGNUP_ALLOWLIST`   | Comma-separated Google `sub` ids that may sign up while sign-ups are closed (your own). Find yours in the `users` table after one dev sign-in, or decode your Google ID token. |
| `OWNER_SUBS`         | Comma-separated Google `sub` ids that see the usage panel in Settings. |
| `MAX_USERS`          | Default `500`. |
| `CRON_SECRET`        | At least 16 random characters. Vercel Cron sends it to `/api/cron/cleanup` daily (see `vercel.json`). |
| `INGEST_URL`, `COLLECT_TOKEN` | Also on the Rust function, for "Share job listings I browse": `INGEST_URL=https://<site>/admin/ingest` and the same `COLLECT_TOKEN` the Node backend checks. Users never see the token; their extension token is checked, listings are filtered and capped, then forwarded server to server. Without both, sharing answers 503. |
| `SHARING_OPEN`       | Default on. `false` turns listing sharing off for everyone. |
| `SHARES_PER_USER_PER_DAY` | Default `3000` listings per user per day. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` | The bot from @BotFather, its @name (no @), and 16+ characters of A–Z a–z 0–9 _ - given to `setWebhook` as `secret_token`. Without the secret the webhook answers 404; without the token no alerts are sent. `CRON_SECRET` must also be in GitHub Actions secrets: the collect workflow uses it to call `/api/cron/alerts`. |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` | The Gmail connector's OAuth **Web application** client, in its own Google Cloud project (see "Gmail setup" above). Without both, Connectors shows Gmail as not set up. Optional `GMAIL_REDIRECT_URI` (default `$SITE_URL/api/connectors/gmail/callback`, must be registered on the client). |
| `SITE_URL`           | Default `https://job-two-xi.vercel.app`: the address links in chat messages point to. |
| `GEMINI_API_KEY`     | Google AI Studio API key for AI drafts (`POST /api/autofill/draft`). Without it the route answers 503 and `/api/health` says `draftAnswers: false`. Optional `GEMINI_MODELS` (comma-separated model ids, best first; default `gemini-3.1-pro-preview,gemini-3.8-flash,gemini-3-flash-preview,gemini-3.5-flash-lite`; `GEMINI_MODEL` alone means one model with no fallback), `DRAFTS_WEB_RESEARCH` (default on: company lookup for "why us" questions), `DRAFTS_PER_USER_PER_DAY` (40, owners not counted) and `DRAFTS_PER_DAY` (200, all users: keep it under the key's own daily request limit shown in AI Studio). |
| `GROQ_API_KEY`       | Groq API key (free at console.groq.com): drafts ask Groq first, Gemini only when Groq fails. Optional `GROQ_MODEL` (default `qwen/qwen3.8-27b`; must support JSON schema output). Either this or `GEMINI_API_KEY` turns drafts on. |
| Optional limits      | `MAX_RESUMES` (10), `MAX_USER_BYTES` (12 MB), `UPLOADS_PER_DAY` (5), `UPLOADS_PER_MONTH` (3000, all users), `R2_MAX_BYTES` (9 GB, all users), `MAX_TOKENS` (25 active tokens per user, all kinds), `SIGNINS_PER_IP_PER_DAY` (40). |

Without `DATA_KEYS`, R2 or `GOOGLE_CLIENT_ID`, the matching account routes
answer 503 and the public board keeps working. `GET /api/health` reports which
pieces are configured.

Neon's free plan is 1 GB (not 0.5 GB as written above) and 100 compute-hours a
month shared with the collector. Anonymous visitors never touch the accounts
tables: the web app calls `/api/auth/me` only when the `jb_li` cookie is set.

### Outside scheduler (collect, scrape, workday, workday-wide every 3 hours)

GitHub's cron is unreliable for this repo: runs came 3.5–9 hours apart, and on
2026-11-24 nothing fired for 14 hours, with GitHub reporting no incident. On
2026-12-08/09 it fired each of these four only about twice a day (4–5 runs in
48 hours, out of 96 triggers each). A free outside cron triggers the workflows
instead; GitHub's schedule stays as a backup, and the due check makes extra
triggers harmless.

1. GitHub → Settings → Developer settings → Fine-grained tokens → new token:
   repository access *Only this repository*, permission *Actions: Read and
   write*, nothing else, longest expiry.
2. cron-job.org (free) → four cron jobs, every 30 minutes, at the minutes of
   each workflow's own schedule (collect :11/:41, workday :17/:47,
   workday-wide :23/:53, scrape :26/:56):
   - URL `https://api.github.com/repos/SomyaPadhy4501/Job/actions/workflows/collect.yml/dispatches`
     (and `workday.yml`, `workday-wide.yml`, `scrape.yml`), method POST
   - headers `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`
   - body `{"ref":"main","inputs":{"gated":"true"}}`
   - success is HTTP 204.

`gated` makes the run check `.github/scripts/due.sh` first, like a scheduled
run: it does the work only when the last real run is 170+ minutes old (or
failed 55+ minutes ago). A run without it (the Actions button) always works.

### Workflow failures fixed 2026-12-05

- **collect failed every run since 2026-11-25** at "Send job alerts": Vercel
  answered 401 to `CRON_SECRET`, so the GitHub secret and Vercel's never
  matched. Both ends now trim spaces and line breaks around the secret
  (`require_cron` in `crates/api/src/alerts.rs`, `send-alerts.sh`), which
  fixes a pasted trailing newline. If the 401 persists after a deploy, the
  values differ: set both to one new value. The script now says which case it
  is, and retries timeouts and 5xx twice.
- **collect and workday-wide hit their timeouts** after Workday's Cloudflare
  began throttling the runners (2026-12-02): runs went from ~10 to 30-90
  minutes. A 429 without Retry-After now spaces that platform's requests
  (`pace` in `src/collectors/http.js`) instead of bursting into the limit
  again (in a simulation: 918 s and 753 429s before, 173 s and 131 after).
  `FETCH_MINUTES` gives up on a still-throttled platform before the job's
  timeout, so a slow run stores what it fetched instead of losing it all.
  Timeouts are now 60 (collect) and 120 (workday-wide) minutes.
- **discover-workday** stopped at the first 429 and threw away the run; it
  now pauses (1, 2, 4, 8, 15, 15 minutes) and asks again.
- Dead boards: Apollo.io moved to Ashby (`apollo`), MarqVision to Lever,
  Secureframe to Ashby; Cursor, Graphite and Zuma have no public board and
  were removed. Walmart and NXP Workday sites answer 422 (site renamed);
  their new names need a browser to find.
- Checked 2026-12-05 after the deploy: the alert step still gets 401, and
  with whitespace now ignored that means the two values differ. Set one new
  value in both the repository secret and Vercel's `CRON_SECRET`, then
  redeploy.
- Still open: GitHub's own cron fires collect only 1-3 times a day, and the
  cron-job.org triggers (above) last reached GitHub on 2026-11-24. Check the
  cron-job.org job history: a 401 there means the GitHub token expired.
  Still true on 2026-12-09: no `workflow_dispatch` run of collect or scrape in
  the 48 hours before. workday and workday-wide take `gated` since then too,
  so they need their own two cron-job.org jobs (above).

### Boards discovered through freehire.me (2026-12-05)

`scripts/discover-freehire.js` (monthly, `discover-freehire.yml`) asks
freehire.me's public job search (open source, `strelov1/freehire`; robots.txt
allows `/api/v1/jobs`) which companies post US tech roles on Greenhouse, Lever,
Ashby, SmartRecruiters, Workable, Recruitee, Pinpoint, Gem, BambooHR and
Rippling, and checks each board on the ATS's own API: it must have a US
software posting and list one of the titles freehire saw (so a slug that names
another company's board is left out). Staffing firms, job boards and the
`mine-lists.js` skip lists are left out. Results go to
`src/data/freehire-discovered.json`, which `src/config.js` adds to the regular
collect (`discovered: 'freehire'`); a board configured by hand wins.
freehire's own posting links are never used: anonymous clients get only its
`/api/v1/go/` redirect, which robots.txt disallows, and the employer's link is
what the board shows. First run: 641 boards, 284 kept postings from 119
companies, 17 seconds to collect. Reviewed `ai-job-search` (the agent that
uses freehire): its scraping is an AI agent driving per-site CLIs, nothing to
port without tokens.

### Hosting red lines (don't)

- Don't introduce Airflow, Prefect, Dagster, or any orchestrator. Cron is
  sufficient at this scale and for this DAG shape.
- Don't put the API on a 24/7 VM just to preserve `src/scheduler.js`. The
  scheduler was a convenient local-dev pattern, not a deployment target.
- Don't migrate to a paid tier without asking. Somya's constraint is $0.
- Don't add a second database (e.g. Redis for cache). Neon is enough.
- Don't rewrite the collectors to run "inside" Vercel functions. Functions
  have a 10–60 s timeout depending on plan; a full collect run can exceed
  that. Collectors belong in GitHub Actions.
- Don't host the Playwright scraper on Vercel. Chromium + serverless = pain.
  GitHub Actions runners have Chromium preinstalled; use them.
- Don't delete `run-all.sh` or the local SQLite path. Keeping local dev
  working is non-negotiable — it's how changes get tested before deploy.

---

## Tools & Scripts

| File | What it does |
|---|---|
| `scripts/probe-yc-ats.js` | YC-company ATS discovery tool (see recipe above). Output shape: `{ source, slug, displayName }` blocks grouped by ATS. |
| `scripts/mine-lists.js` | Coverage audit from the community new-grad lists (Simplify, vanshb03, speedyapply, Zapply, jobright-ai). Ranks employers no board covers by H-1B approvals, prints config entries built from their apply links (non-Workday ones verified through the collector), Workday tenants known only by name, and employers on platforms with no collector. Re-run monthly: `node scripts/mine-lists.js --fresh`. |
| `scraper/src/debug-urls.js` | Playwright-driven XHR logger. Loads a careers page and prints every non-static response with size/status/content-type; marks job-shaped JSON with `★ JOBS`. **This is the single most important diagnostic in this codebase — it's how you fix a broken Playwright target or discover a new direct-API endpoint (Microsoft PCSX was found this way).** Usage: `cd scraper && node src/debug-urls.js 'https://site.com/search?q=engineer'` |
| `scraper/src/run-once.js`, `run-one.js` | Manual scrape triggers. `npm run scrape` (all targets), `npm run scrape:one -- <slug>` (single target for debug). |

---

## Env vars (complete reference)

Every env var the code actually reads, grouped by process.

**Main service (`src/`):**
- `PORT` — HTTP listen port (default: `3000`; `run-all.sh` picks next free from 4000)
- `DB_PATH` — SQLite file (default: `./data/jobs.db`)
- `COLLECT_CRON` — scheduler cron (default: `0 */2 * * *`, every 2 h at :00)
- `RUN_ON_START` — fire a collect run on process start (default: `true`)
- `FILTER_US` — drop non-US rows in `normalize.js` (default: `true`)
- `FILTER_SOFTWARE` — drop `role_type === 'OTHER'` (default: `true`)
- `ENTRY_LEVEL_MODE` — `off` | `permissive` | `strict` (default: `permissive`)
- `RETENTION_DAYS` — delete jobs older than N days (default: `14`)
- `VISIBLE_DAYS` — only show jobs from the last N days (default: `7`)
- `COLLECT_TOKEN` — bearer for `/admin/collect` and `/admin/ingest` (default: none = open)
- `DEBUG` — verbose logger (default: quiet)

**Scraper service (`scraper/src/`):**
- `INGEST_URL` — POST target (default: `http://localhost:4000/admin/ingest`)
- `COLLECT_TOKEN` — same token as main, for ingest auth
- `SCRAPER_CRON` — cron (default: `30 */6 * * *`, every 6 h at :30 — **intentionally offset from main's :00 to avoid overlapping DB writes; don't re-sync**)
- `RUN_ON_START` — fire a scrape on start (default: `true`)
- `HEADLESS` — Chromium headless mode (default: `true`)
- `NAV_TIMEOUT_MS` — per-page timeout (default: `45000`)
- `TARGET_TIMEOUT_MS` — per-target overall timeout (default: `120000`)
- `MAX_PAGES`, `SCROLL_DELAY_MS` — pagination/scroll knobs
- `SCRAPER_TARGETS` — comma-separated slugs (default: `apple,meta,google`)

**run-all.sh:**
- `RUN_SCRAPER=false` — skip the scraper microservice (main only)
- All of the above (passed through)

---

## npm scripts

**Main (`package.json`):**
- `npm start` — starts API + cron scheduler (does NOT start the scraper)
- `npm run collect` — one-shot collect and exit (no API, no cron)
- `npm run init-db` — create/migrate the SQLite schema

**Scraper (`scraper/package.json`):**
- `npm start` — starts scraper with its own cron
- `npm run scrape` — one-shot scrape-all and exit
- `npm run scrape:one -- <slug>` — debug a single target (e.g. `meta`)
- `npm run install-browsers` — fetch the Chromium binary for Playwright

**Normal operation is `./run-all.sh`**, not any of these directly.

---

## API contract

| Endpoint | Purpose |
|---|---|
| `GET /health` | Liveness |
| `GET /stats` | Totals, by-source, by-role, by-sponsor, by-level, last run |
| `GET /jobs` | Paginated list. Query: `search`, `sponsorship`, `company`, `role`, `level`, `page`, `limit`. Legacy `entry=true` alias for `level=entry`. |
| `GET /jobs/:id` | Full row including description |
| `POST /admin/collect` | Trigger a collect run (optionally token-protected via `COLLECT_TOKEN` → `x-collect-token` header) |
| `POST /admin/ingest` | **Used by scraper.** Body: `{ source, jobs: [rawJob, ...] }`. Runs each through normalize + upsert. Same token protection. |

Response body for `GET /jobs`:
```json
{
  "data": [ {row...}, ... ],
  "pagination": { "page", "limit", "total", "totalPages" },
  "filters":    { "search", "sponsorship", "company", "role", "level" }
}
```
30s TTL cache (`src/api/cache.js`) on `/jobs`; cache is cleared after every collection run + every `/admin/ingest`.

---

## Intentional decisions (don't second-guess without asking)

- **SQLite, not Postgres.** Single-user tool, zero-ops.
- **Rule-based sponsorship classifier, not an LLM.** Deterministic, free, good enough. Override from curated sources wins.
- **Playwright scraper opt-in, not default.** Fragile by nature. `run-all.sh` starts it by default; set `RUN_SCRAPER=false` to skip.
- **No LinkedIn / Indeed / Glassdoor.** Legal / ToS hostility.
- **No headless Chromium stealth plugins.** Not worth the arms race for a personal tool.
- **Hostname-scoped TLS bypass** in `src/collectors/http.js` (currently dormant but available for future use). Do NOT set `NODE_TLS_REJECT_UNAUTHORIZED=0` globally.
- **Dedupe by company|title|location, not by external_id — with `apply_url` as the other key.** Same role from multiple sources (e.g. Nvidia appears in both Workday and ghlistings) merges into one row. The canonical key collapses cosmetic drift (strips `Inc/LLC/Corp`, parenthetical title modifiers like `(Remote)`, and trailing country codes from location). When two sources publish the same apply URL under slightly different metadata, `upsertJob` matches on `apply_url` (checked before the key since 2026-11-23) and merges them. **Exception (owner's call, 2026-11-23):** separate openings that one direct source lists under the same key keep separate rows (`<key>#<opening>`; see `dedupe.js`).
- **`II` is mid-level, not senior.** At most companies it means 1-3 YOE. Matches Somya's target range.
- **YC coverage is dual-path, not single-source.** `hn_hiring` gets the dated-but-narrow feed (HN "Who is hiring?" filtered to US YC companies); the ATS probe tool expands the main collector list to include many more YC companies directly from Greenhouse/Lever/Ashby. workatastartup.com is not usable (no public API). Don't re-investigate.
- **HN "Who is hiring?" comment parsing drops most rows deliberately.** From ~670 top-level comments/month we keep ~15–20 after: (a) YC allowlist filter, (b) "Company | Role | Location | URL" header format requirement, (c) role-keyword requirement (no generic "Engineer" fallback — would false-match sales/BD "Engineers"), (d) foreign-location early reject. Low yield is a feature, not a bug.
- **Cache is manually cleared on writes.** `src/api/cache.js` is not event-driven; any new mutation endpoint must call `jobsCache.clear()` explicitly.

---

## Germany, all levels, 30 days, strict 3-hour runs (2026-12-05)

Owner's calls, 2026-12-05:
- **Countries: the US and Germany only, hard.** `countryOf` (normalize.js)
  gives 'US', 'DE' or null; null (Brazil, Canada, EMEA, *and no location at
  all*) is dropped at collect time. `jobs.country` (migration 013) holds it;
  `/jobs` and `/companies` take `country=DE` and default to US, so old callers
  and alerts see what they always saw. `prune-rejected.js` removes stored rows
  outside both countries (run it through backfill-derived.yml).
- **All levels are kept.** The 0-2 year cap and the senior-title rule no
  longer drop a posting: `levelVerdict` now sets `jobs.is_senior`. The board's
  default Level (`''`) hides senior rows, as before; `level=senior` and
  `level=any` show them. Interns and managers are still dropped. Alerts send
  only `country='US' AND is_senior=0`.
- **30 days shown, 45 kept** (VISIBLE_DAYS / RETENTION_DAYS in the workflows
  and config.js; the Meta and Google scrapers send up to 45 days). Vercel has
  its own RETENTION_DAYS env (ingest from the scraper uses it): keep it at 45.
- **Germany sources:** every configured ATS board's German postings (they
  were dropped as non-US before), `src/collectors/arbeitnow.js` (Arbeitnow's
  free API, German places only), and discover-freehire.js now also searches
  freehire for boards posting tech roles in Germany. German job words in
  titles are read in English for the rules (`titleForRules`), and gender tags
  ("(m/w/d)") are stripped from titles.
- **English for German postings:** the collect marks German text
  (`jobs.lang = 'de'`); translate.yml runs after every collect and fills
  `title_en` / `description_en` with `scripts/translate.py` (Argos Translate's
  open-source German-English model on CTranslate2, CPU, no key or cost), then
  re-reads the level from the English (`src/scripts/translate-jobs.js`). The
  board shows the English title, and the detail panel the English posting
  with a toggle to the original. ~6 s a posting on a runner; 25 min a run.
- **Every 3 hours, strictly:** due.sh now works in fixed 3-hour slots from
  midnight UTC (00, 03, 06 …): the first 30-minute trigger in a slot with no
  run yet does the work. collect, scrape and workday-wide (was twice a day)
  use it. daily.yml stays daily: JSearch's free plan is 200 requests a month.
- **Germany visa filter:** a Germany row's `sponsorship` is what the posting
  says (`src/services/sponsorship-de.js`, English and German): YES = offers
  visa sponsorship or relocation help, NO = won't sponsor or asks for an
  existing EU/German permit (also sets NO_SPONSORSHIP), UNKNOWN = doesn't say
  (~94% of postings). The US H-1B lookup isn't used for them. Re-read after
  translation; `backfill-derived --country DE` (workflow step
  `sponsorship-de`) redoes stored Germany rows. The board's Germany Visa
  filter is its own `visa` URL key, default Any.
- **Germany restrictions** read as German rules (clearance = Sicherheits-
  überprüfung, a warning rather than a block), on the board and match card.
- **Runs that finish:** collect saves on 4 connections (pg.js UPSERT_WORKERS,
  timeout 75); translate follows the collect step, not the run's result, and
  its concurrency is on the job so skipped triggers can't cancel it.
  `collect-source.yml` collects one source on demand; `alerts.yml` sends due
  alerts on demand.
- **Workday's listed employers run apart:** the 256 Workday entries in
  config.js get `cadence: 'workday'` and run in their own workflow,
  workday.yml (85-minute budget, every 3 hours, `--rotate` alternates the
  starting half so each employer is fetched at least every other run).
  First run apart: 135 of 256 succeeded in 50 minutes (12 before), the rest
  out of time.
  Inside the main collect 244 of 256 failed (Cloudflare 303s, then the
  25-in-a-row breaker); workday-wide, paced and alone, loses none. A 303 from
  Workday is now treated as "too fast" (paced and retried, location logged).

## Known issues (not blockers, just context)

- **Same-title openings are indistinguishable in the list.** Separate openings now get separate rows, but they share company, title and location, so the list view shows them as identical lines until opened. The grouped view (the default) counts them under one company.
- **Collectors on Node 26 locally.** This machine runs Node 26, outside `engines` (22.x). `better-sqlite3` has no binary for it (the six SQLite tests fail locally; CI is unaffected), and Node 26's `fetch` can crash a run with an unhandled HTTP/2 `ECONNRESET`. Use Node 22 for local collects.

- **Canadian cities like "Vancouver, BC, CA"** sometimes pass the US filter because `ca` matches California's state code. Low impact (handful of Workday rows); fix is to tighten `looksUS()` to look at position.
- **Microsoft descriptions are empty.** The list endpoint (`/api/pcsx/search`) doesn't include them — we'd need a per-job `/api/pcsx/position_details` call which would be 10× traffic. Sponsorship for MS rows will always be UNKNOWN unless fixed.
- **Netflix L5/L6 titles without the word "senior"** aren't rejected by the general senior-reject regex. The Netflix target has its own level filter (`L6+ reject`), but older collected rows may linger. Re-collect if needed.
- **Apple Playwright target still returns 0 rows.**
- **Google scraper is now DOM-based** and returned 21 raw rows in the last live validation.
- **Meta scraper is now DOM-based** and returned 26 raw rows in the last live validation. It still does not walk true pagination; coverage comes from multiple search views.
- **`hn_hiring` yield is intentionally low** (~12 rows net after the first live run). Most HN comments don't match the YC allowlist; among those that do, many use non-standard headers or post foreign-remote roles. This is the accepted tradeoff for getting real `date_posted` from HN vs nothing from workatastartup.com.
- **YC allowlist depends on a third-party feed** (`akshaybhalotia/yc_company_scraper`). It's actively maintained (monthly cadence, last commit 2026-04-13 as of this writing), but if it ever stops updating, `hn_hiring` and `scripts/probe-yc-ats.js` both silently lose coverage. There's no fallback; you'd switch to `yc-oss/api` or roll your own from YC's public Algolia index.
- **Probe-tool output is a snapshot, not a feed.** The discovered/verified txt files reflect the state at the moment they were run. Re-run the probe monthly or whenever the YC feed refreshes.

---

## Running tests / verifying state

`npm test` runs the suite in `test/` (Node's built-in runner, 164 tests on
2026-11-23), and CI runs it on every push. Live verification still matters for
collector changes. To verify one:

```bash
# Wipe + full collect
rm -rf data/ && npm run init-db && npm run collect

# Check DB counts
node -e "const db=require('better-sqlite3')('./data/jobs.db'); console.log('total:', db.prepare('SELECT COUNT(*) c FROM jobs').get().c)"

# Check API response
curl -s 'http://localhost:4000/jobs?role=MLE&level=mid&limit=5' | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>console.log(JSON.parse(d).pagination))'

# Scrape a single target (debug)
cd scraper && node src/run-one.js meta
```

---

## Rust backend: accounts, resumes and autofill (`crates/`, `api/server.rs`)

Everything under `/api/*` is one Rust function (axum on Vercel's Rust
runtime); `/jobs`, `/companies`, `/stats` and `/admin/*` are still the Node
function. Plan and design review: `~/.claude/plans/quiet-baking-duckling.md`.

- `crates/accounts`: no HTTP or SQL. Field encryption (AES-256-GCM bound to
  table, column, owner and key version; JSON deflated first), tokens, Google
  ID-token checks, the profile schema and its merge-by-source rules, tags,
  upload checks, the rule-based resume parser, resume ranking, R2/folder storage.
- `crates/db`: every query for the `migrations/004_accounts.sql` tables, each
  scoped to the owning user.
- `crates/api`: the Router. `auth` (Google sign-in with a nonce, `__Host-jb_sid`
  sessions: 30 days rolling, 90 days absolute, re-auth for tokens/export/delete),
  `resumes`, `profile` (versioned, 409 on a stale write), `answers`, `account`
  (tokens, export, delete), `autofill` (bearer token, for the extension),
  `housekeeping` (daily cleanup, owner usage). CSRF: writes need
  `X-Requested-With: fetch`, a same-site `Sec-Fetch-Site` and a matching `Origin`.
  Every response is `private, no-store`.
- Web pages: `web/src/pages/{Resumes,Profile,Settings,Privacy}.jsx`, a small
  router in `web/src/router.jsx`, the client in `web/src/account.js`.
- Extension autofill (JS) talks only to `/api/autofill/*`; see `extension/README.md`.

Run it locally (needs Docker Desktop; no Visual Studio tools on Windows):

```bash
docker compose run --rm cargo test --workspace   # all Rust tests, against the pg container
docker compose up api                            # dev API on :4100 (email-only dev sign-in)
cd web && npm run dev                            # http://localhost:5173, proxies /api to :4100
```

Production rollout: apply migration 004 (`migrate.yml`, verify then apply),
set the Vercel env in "Configuration (env vars and secrets)" → "Accounts and autofill" below, deploy a preview
first and check `GET /api/health` (Rust) and `/jobs` (Node) both answer, then
sign in, upload, edit the profile, create a token, export, and delete a test
account. Launch with `SIGNUPS_OPEN=false` and your own `sub` in `SIGNUP_ALLOWLIST`.

The Rust function now runs in production, and `form-schema` exists. Part C
(porting the Node backend to Rust) is dropped (owner's call, 2026-11-24).

---

## Where to pick up next (ranked by value)

### Immediately actionable (tonight)

1. **Re-collect to pick up the merges.** `COMPANIES` jumped from ~47 to 682 on 2026-04-24; current DB stats still reflect the pre-merge state. Run `rm -rf data/ && npm run init-db && npm run collect` (or just `npm run collect` on the existing DB) to bring it current.
2. **Monitor the first few `hn_hiring` cron runs.** It's a new source and HN comment conventions drift. If yield drops to 0 one month, inspect with `node src/collectors/hn_hiring.js` in a REPL and compare first-line formats to the regex in `parseComment()`.

### Scraper coverage

3. **Add true Meta pagination.** The DOM scraper now gets substantially more rows, but still only from the first result page of several search views. If you can drive the pager safely, this is the biggest remaining scraper win.
4. **Add true Google pagination depth or narrower query packs.** Current DOM pass fans out across role queries and two pages/query. Tuning that tradeoff could improve freshness vs coverage.
5. **Apple Playwright target.** Currently returns 0 rows. Run `cd scraper && node src/debug-urls.js 'https://jobs.apple.com/en-us/search?search=software%20engineer'` and check for `★ JOBS` lines. If the SPA stays cookie-gated, consider rejecting Apple as intentionally-not-implemented.

### Normalize pipeline

6. **Tighten US location filter.** Strip out `Vancouver, BC, CA` false positives (the bare `ca` token currently matches California's state code).
7. **"Posted in last N days" filter.** User hinted at this earlier. Easy — another URL param + WHERE clause + UI dropdown.
8. **Microsoft description enrichment.** Per-job `/api/pcsx/position_details` call for the top 50–100 filtered positions. Would light up sponsorship for MS rows.

---

## Don't (red lines)

- Don't re-try Indeed / Glassdoor / LinkedIn. Legal + ToS. The user has been told this.
- Don't globally set `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- Don't add features the user didn't ask for. They've been specific.
- Don't add interns. The user explicitly rejected them.
- Don't let senior titles through on the title alone. The level filter is load-bearing. Seniority words need evidence in the posting (`levelVerdict`), and that rule is general: don't add per-employer exceptions (owner's call, 2026-11-23).
- Don't write tests unless the user asks — they haven't.
- Don't delete `scraper/src/debug-urls.js`. It's a shipped diagnostic, not dev scaffolding.
- Don't try workatastartup.com again. No public API, endpoints 404 / gate on YC candidate session. `hn_hiring` + the ATS probe cover YC.
- Don't re-investigate startup.jobs, wellfound.com, builtin.com, thehub.io, or theantijobboard.com — see "intentionally not implemented" table for each site's specific blocker.
- Don't auto-paste raw `scripts/probe-yc-ats.js` output into `src/config.js` without running `verify-yc-ats.js` first. The raw probe uses loose slug variants (including bare domain stems) that false-match unrelated companies.
- Don't auto-paste `probe-topstartups.js` output either. Verification is already built into that probe, but review before merging — collisions the probe can't distinguish (e.g. two unrelated companies with the same name) still slip through.
- Don't re-sync main and scraper cron (`0 */2 *` and `30 */6 *`). The 30-min offset is intentional — prevents overlapping DB writes.
