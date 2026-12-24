# CODEX.md — Codebase Index, Logic Map & Rules for AI Agents

> Start with the sections for the task. For applications use docs/agent-apply.md.
> Consult CURSOR.md for style and HANDOFF.md for dated context as needed.
> CODEX-RULES.html uses the same IDs.
>
> **If files disagree: code wins, then HANDOFF's newest dated entry / docs/,
> then this file.** Flag disagreements; don't silently pick one.
>
> Re-indexed 2026-12-17 after `git pull` to `main` @ `7450293` (99 commits past
> the previous index: extension 1.27.28 → **1.31.7**, agent added, migrations
> renumbered/extended to **026**, 373 → **470 hand-written files**). At index
> time the working tree was clean except untracked notes (`AI-DRAFTS-FOR-SOMYA.md`,
> `GO-LIVE-AI-DRAFTS.md`) and these three generated files. **Always `git status`
> first; treat any other uncommitted work as the owner's.**

## 1. What this project is (30-second version)

**US + Germany software job board for Somya (the owner)** — new-grad /
early-career focused — plus accounts, resumes (incl. AI tailoring), a
profile/answer bank, voice assistants (Siri/Alexa), and *three* ways an
application gets filled, all gated by the user's approval before anything sends.

- Live: https://job-two-xi.vercel.app (Vercel `job`, GitHub `SomyaPadhy4501/Job`, deploys from `main`, ~10–13 min)
- Moving parts:
  1. **Node collectors + public API** (`src/`) — ~35 sources (Greenhouse, Lever, Ashby, Workday, Oracle HCM…); SQLite locally, Neon in prod.
  2. **Playwright scraper** (`scraper/`) — browser-only employers (Meta, Google, Deloitte…), posts to Node `/admin/ingest`.
  3. **Rust API** (`crates/`, `api/server.rs`) — all of `/api/*`: Google sign-in, encrypted profile/resumes, AI match/embeddings, drafts, apply queue + auto-apply + apply-agent claims, Gmail (≤5 accounts), Telegram, voice (Siri/Alexa), Alexa skill, daily cleanup.
  4. **Web** (`web/`) — React+Vite SPA; board, Queue (approval UI), Profile, Resumes + LaTeX editor + Tailor engine, Auto-apply setup, Siri/Alexa pages.
  5. **Chrome extension** (`extension/` **1.31.8**, MV3) — captures listings, autofills, auto-applies on ready systems (R-J1).
  6. **Apply agent** (`agent/` **1.8.0**, on the *user's* computer, or a Linux server/VM as a systemd user service) — background runner (`npm run watch`), drives its own Chromium+extension; idle runners ask at the board's shared slots (one Neon wake for all). With extension auto-apply, the only fillers: Muse (Meta's cloud agent, `/api/mcp`) and the agent's Claude Code MCP server were removed 2026-12-20 (owner's call, once `scripts/sandbox/` proved auto-apply). Legacy: `bridge/` (Mac-only tailor bridge).

Everything is **$0 hosting** by owner constraint (R-D1). Scale check at index:
470 hand-written files; ~583 JS tests + 368 Rust tests (HANDOFF, Dec 2026).

---

## 2. Rules and reference notes (numbered — same IDs in `CODEX-RULES.html`)

Use A, B, D, E, F and G for safeguards and operating limits, C for product scope and H for verification.
I and K are engineering references. J includes both safeguards and implementation notes.
Keep claim exclusivity, human approval, resume accuracy, private data boundaries and signature verification in force.

### A. Approval, automation & honesty to the user

| ID | Rule |
|---|---|
| R-A1 | **Nothing submits an application the user didn't approve, exactly as approved — by *any* filler.** Owner's call 2026-12-10 (`docs/agent-apply.md`): extension auto-apply and the apply agent's runner (the only fillers since 2026-12-20) fill → stop before final Submit → send a full summary (`filledBy: extension\|agent`; old Muse summaries say `muse` and nothing sends them) → user reads/edits/approves on the Queue page (`POST /api/me/queue/{id}/approve {summarySha, edits}`; edits are written into their fields server-side, that hash is approved) → filler re-fills, checks approved values (only phone punctuation and unambiguous date formatting may vary beyond normal whitespace cleanup), then submits. Server takes `submitted` only when `approved_sha == summary_sha` (else 403 `refused`). The agent's old self-submit (`mode:"submit"`, `minScore`, `AGENT_SUBMITS_PER_DAY`) is **gone**; `submitted_by_agent` survives only on old items. |
| R-A2 | **If two answers are plausible, leave the field blank.** **Never guess** sponsorship/visa, qualifications, EEO (race/gender/veteran/disability), clearance, pay, citizenship, identity answers. Profile/user didn't answer → `needs_you` with the question listed, or ask on Queue page/Telegram. (Exact saved answers and the user's own work-auth facts *are* usable — see R-A8/R-J3.) |
| R-A3 | **Never solve CAPTCHAs** or bypass bot checks. Stop = `needs_you`, window stays open, notify via Telegram. |
| R-A4 | **Never submit a real application in testing.** Live-form/agent harnesses block POSTs with the made-up applicant, attach nothing, submit only to fake pages (`agent/checks/e2e.mjs`, `scripts/live-form/`). Never test submit on a real posting. |
| R-A5 | **Status authority is strict** (`crates/api/src/queue.rs`, statuses §4.6): extension only `EXTENSION_MOVES`; agent: `PUT …/summary` → `prepared`/`needs_you`, `POST …/{id}` → `needs_you`, `submitting` (only from `approved`), `submitted` (only from `submitting` with approved summary), plus claim/notify; **only the user** sets `approved`, `submitted_by_you`, `skipped`. Users can't set extension/agent statuses by hand nor touch a job while `submitting`. |
| R-A6 | **A possibly-sent application is never “Retry”.** Wait 2 min (`CONFIRM_MS`) for confirmation; none → “may have gone through, check window/email, mark it yourself, never Retry unless sure”. A duplicate application is the failure mode. |
| R-A7 | **Honeypot/hidden/disabled/password/CAPTCHA-trap fields are never filled.** Controlled exception `own: true` (Queue answers, approved values/agreements) still refuses those kinds. |
| R-A8 | **AI sends the minimum, redacted; AI never invents the facts that matter.** Drafts/scores/embeddings: contact details removed (`drafting::redact`); field lookups send field *names*, never values; answer-matching (`answer_match.rs`) may *name* which saved Q&A fits — the typed value is always the user's own; the stuck-page helper (R-J3) may pick the choice/button meaning the user's answer. Sponsorship-with-its-own-definition questions are never matched to the plain profile answer. Validate every AI reply (only asked IDs, once, in range, quotes verbatim, texts cut). Caps in §4.4; owners exempt from per-day caps (agent submits cap is *deleted*, see R-A1). Screenshot for assist is never stored. |
| R-A9 | **Human approval is the user's click, never Claude's/chat's.** No filler (extension, agent runner) and no chat can approve for the user (`docs/agent-apply.md`); an answer typed in chat (Telegram) is fine only because it lands in the summary the user then approves. |

### B. Legal / ToS — sources you must not build

| ID | Rule |
|---|---|
| R-B1 | **Never LinkedIn, Indeed, Glassdoor** (legal/ToS/Cloudflare). Also blocked for auto-apply: ZipRecruiter, Monster. Edit blocked-sites.json and run node scripts/sync-blocked-sites.mjs. The web build checks the extension snapshot. |
| R-B2 | **Never** wellfound.com, startup.jobs, iCIMS (robots `Disallow: /`), workatastartup.com, Handshake (SSO; only explicit cookie-paste feature if asked), Dover (robots disallows `/api/`). |
| R-B3 | **Check robots.txt before adding any source** (Intuit via `jsonld` sitemap exists because its search API is disallowed). |
| R-B4 | **No headless-stealth/CAPTCHA-bypass arms race.** Blocked-headless site (Tesla/Akamai) → clean API/sitemap route or skip. |
| R-B5 | **The auto-apply blocked list is a product rule, not a bug** — refused even for user-pasted links. |
| R-B6 | **Identity-provider sign-ins are never used by the extension or agent** (Apple/Google/Microsoft/LinkedIn/Amazon/Indeed/GitHub…): job-site login only, and only when allowed (R-E10/R-J4). |

### C. Product scope — owner's calls, don't re-litigate

| ID | Rule |
|---|---|
| R-C1 | **Countries: US and Germany only, hard.** `countryOf()` → `US`/`DE`/null; null dropped at collect. `jobs.country` (013); APIs default US. Plus the cleaner-US-board geo rules (R-J8). |
| R-C2 | **Interns/co-ops rejected globally; managers/directors/VPs/chiefs rejected.** Owner explicitly rejected internships. |
| R-C3 | **All levels kept; seniority is a flag (2026-12-05).** `levelOf()` (normalize.js) sets at most one of `is_entry_level`/`is_mid_level`/`is_senior` (2026-12-21); board default hides senior, `level=senior\|any` shows, `level=entry\|mid\|early` also require `is_senior=0`; alerts only `country='US' AND is_senior=0`. Older HANDOFF “drop senior titles” text is superseded. |
| R-C4 | **Level from posting text, never title alone, no per-employer exceptions.** One reading, `levelOf` (collect, backfill, SQLite boot pass, translate all call it). Years = the posting's **main requirement** (`experienceProfile().required`: required sections over preferred ones, alternative paths left out — a higher degree's shorter path, a path without a bachelor's (“Bachelor's degree, OR 3+ years”, associate's/GED, “in lieu of / without a degree”, bound only to the years whose path it ends or opens) — highest of the rest; years go with the degree named after them (“3+ years … with MSc/BSc”); preferred lines count only when nothing required states years; a degree that replaces years asks a graduate for **0**; a range asks its low end, spelled out or not), never the lowest number anywhere (2026-12-21: a preferred “1 year” made Microsoft's 4-year Senior SWE entry). >2 yrs ⇒ senior whatever the title or source label. Seniority words (Senior/Sr/Staff/Principal/Lead/III+) ⇒ senior unless main req ≤2 & nothing ≥5, or new-grad wording; then **mid, never entry**, unless the title names the new-grad track. `II` = mid. A source's level label counts only when title and text say nothing. A collector that gets the qualifications as separate fields labels each one (`Basic Qualifications:` / `Preferred Qualifications:`, amazon.js): joined unlabelled, a preferred 3+ read as the bar. |
| R-C5 | **Roles:** SWE/SDE, MLE, AI/Research, DS, DE, DevOps/SRE/Platform, Security, Mobile. `FILTER_SOFTWARE` drops `OTHER`. |
| R-C6 | **Sponsorship:** source `sponsorship_override` wins; US rule classifier (deterministic, NO-evidence beats YES) + H-1B lookup; DE has its own classifier. Optional AI tags after collect (`ai-tag.yml` -> Node `POST /admin/ai-tag`, Gemini Flash-Lite, key in Vercel; verdict kept while `ai_tag_key` matches the text; RULE fallback; AI_TAGGING.md). Board AI-check (R-J8) may hide rows the rules can't settle — only with a quoted excerpt. |
| R-C7 | **Restriction:** `deriveRestriction()` hides visa-ineligible rows by default (`?restriction=all` shows); excluded employers (Netflix, xAI, Capgemini) via `EXCLUDED_EMPLOYER` — add to list, don't delete rows. Rule changes ⇒ run `backfill-derived` (R-H4). |
| R-C8 | **Window: 7 days shown, 7 kept** (owner's call 2026-12-22, Neon space; was 30/45). `VISIBLE_DAYS`/`RETENTION_DAYS` in the collect workflows and Vercel (`RETENTION_DAYS=7`), Rust `alerts::VISIBLE_DAYS`. Undated rows age from the role's first sighting (`listed_since`) and aren't stored again past it. |
| R-C9 | **Newest first:** `ORDER BY COALESCE(date_posted, first_seen_at) DESC, first_seen_at DESC, id DESC`. |
| R-C10 | **Don't add unasked features.** Ask before expanding surface (server-gating `/jobs`, publishing Google consent, CASA — R-E9). |

### D. Money & hosting — $0, hard constraints

| ID | Rule |
|---|---|
| R-D1 | **$0 only, no credit card anywhere, ever.** Hence: Backblaze B2 not R2, Photon not Google Places, Neon free (1 GB/100 compute-hrs shared), pgvector *in* Neon (no new service), Cloudflare Workers AI free neurons (embeddings+reviews share 10k/day; ~500/review) + Groq free per-model quotas, Argos Translate. Paid tier ⇒ ask owner first. |
| R-D2 | **No orchestrator, no 24/7 VM, no second DB/Redis.** Neon+cron suffices. **One exception (owner's call 2026-12-17):** the Pinecone *answer index* (Starter plan: free, no card, embedding included): a search index over saved-answer questions only, kept apart from Neon. It holds no answers and no user id (one-way owner tag); everything falls back to word overlap without it (`accounts/src/pinecone.rs`, `api/src/answer_index.rs`). **Second exception (owner's call 2026-12-18):** Grafana Cloud free tier (no card) receives OpenTelemetry traces/logs/metrics over OTLP from the Rust API, the Node API/collectors and (via `/api/telemetry/browser`) the web app; off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set (`observability/README.md`); the owner chose not to set it up (2026-12-18) and reads errors on the built-in owner page instead (`/settings/errors`, `api/src/errors.rs`, Neon table `error_log`, nothing to set up). Don't add any other store. |
| R-D3 | **Collectors in GitHub Actions only** (Vercel 10–60 s ≪ collect). **Playwright never on Vercel.** |
| R-D4 | **`run-all.sh` + local SQLite are non-negotiable** — local dev is how changes are tested pre-deploy. |

### E. Security, secrets & privacy

| ID | Rule |
|---|---|
| R-E1 | **Never commit secrets** (`.env`, tokens, keys, `*.pem`; Gmail OAuth *client ID* is public). `DATA_KEYS`/storage keys: **Vercel env (Sensitive) only — never GitHub Actions** (it also holds `DATABASE_URL`). Previews get own keys/bucket but **share production's database**, so every non-production Vercel deploy (the `dev` test site included) is read-only: Rust `Config::read_only` / `http::read_only`, Node `api/index.js`; `READ_ONLY=0|1` overrides. Read-only deploys also offer email-only sign-in to `dev:<email>` test accounts, and production refuses `dev:` sessions (`docs/environments.md`). |
| R-E2 | **Losing `DATA_KEYS` loses all encrypted data.** Rotate `1:<old>,2:<new>`; `DATA_KEY_CURRENT` picks write version. Local/public test key (`compose.yaml`, `testing.rs`) never in prod. |
| R-E3 | **Nothing under `/api/*` is ever cached:** `Cache-Control: private, no-store` on every Rust response. Only public Node routes may edge-cache (30 s). |
| R-E4 | **AES-256-GCM bound to table+column+owner+key-version**, deflated JSON (`crates/accounts/src/crypto.rs`). Every query user-scoped; other user's ID = “not found”. Resume embeddings encrypted like resume text; job embeddings are plaintext (public data, re-derived). |
| R-E5 | **Auth:** Google+nonce; `__Host-jb_sid` (30 d rolling/90 d absolute); re-auth for token-create/export/delete; CSRF = `X-Requested-With: fetch` + same-site + Origin. **Token scopes are strict and multiply-scoped now:** browser session ≠ `autofill` (extension) ≠ `agent` (PC runner) ≠ `alexa` ≠ voice/Siri — none reaches another's routes (`muse` keys from before 2026-12-20 reach nothing). Token creation needs a sign-in <10 min old, shown once. |
| R-E6 | **Never `NODE_TLS_REJECT_UNAUTHORIZED=0` globally.** Hostname-scoped bypass only in `src/collectors/http.js` (dormant). |
| R-E7 | **CSP in `vercel.json`;** only `/resumes/latex`+`/siglum/*` relaxed; no inline scripts (`theme-boot.js` is a file for this reason). Fix code/assets, don't loosen CSP. |
| R-E8 | **Known gap: sign-in wall is front-end only.** Node `/jobs`,`/companies` still public; engines see only Landing. Server-gating = open owner decision. |
| R-E9 | **Gmail:** own GCP project, consent **Testing** (≤100 users) until restricted-scope verification + CASA. Read-only only: **never a write scope** (`gmail.modify/send` forbidden — CURSOR §0 stands). Up to **5 accounts/user** (R-J10); addresses stay encrypted (matched by decrypted `sub`). |
| R-E10 | **Job-site passwords:** only in worker/agent IndexedDB territory, handed only to the job site's own form in the run's tab (extension session ledger; agent via `autofill:agentAccounts` approved hosts). The runner never *sees* it beyond the form. Never log it. IdP sign-ins forbidden (R-B6). |

### F. Data & code integrity

| ID | Rule |
|---|---|
| R-F1 | **Migrations additive + idempotent; apply before deploying code that reads them** (missing ⇒ 503/500). `migrate.yml` manual verify-then-apply, re-runs all files in name order. **Renumbering happened on merge:** branch 015_auto_apply→**023**, 016_ai_scores→**024**; there are **two `021_` files** (`021_agent_claims`, `021_embeddings_1024`) — both must apply cleanly in order. Since the 2026-12-22 merge there are also **two `027_` files** (`027_agent_pairings`, `027_error_log`), independent of each other. Main's `028_ai_tags` took 028, so the resume pick is `029_queue_resume_tailored`. Current head: **032_queue_postings**. `tailored_resumes` (018) still exists only for server copies awaiting “Move to this computer” (R-J6). |
| R-F2 | **Clear `jobsCache` after every write** (manual, `src/api/cache.js`). |
| R-F3 | **Dedupe:** `apply_url` before `dedupe_key` in *both* DB backends (keep `sqlite.js`/`pg.js` in sync); distinct openings keep `<key>#<opening>`; aggregators collapse. |
| R-F4 | **First-seen stamp never overwritten** (`COALESCE` on `date_posted`). |
| R-F5 | **Never auto-paste probe output into `src/config.js`** — run `verify-yc-ats.js` first (slug collisions are real); review topstartups too; delete reproducible `.txt`s after merging. |
| R-F6 | **`COMPANIES` entries verified live, not guessed** (Workday tenant/wd/site off the real site + CxS-confirmed). Workday 422 = blocked tenant: stop, don't fight headers. Unknown entries warn+skip. |
| R-F7 | **Structured location beats string heuristics** (`countries` field ⇒ skip `looksUS()`), and geo rules live in `src/services/geo.js` (`prefixVerdict` country-code prefixes, `remoteAbroad`) used by normalize + prune (R-J8). |
| R-F8 | **Unescape HTML entities before stripping tags** (Greenhouse escaped-content bug). |
| R-F9 | **Never delete `scraper/src/debug-urls.js`** — the XHR logger (`★ JOBS`) that found Microsoft PCSX; first tool for any broken target. |
| R-F10 | **Cron offsets/slots are intentional:** local main `:00`/scraper `:30`; prod fixed 3-h UTC slots via `.github/scripts/due.sh` (collect/scrape/workday/workday-wide), triggers offset so DB writes don't collide. |

### G. Git, deploy & packaging

| ID | Rule |
|---|---|
| R-G1 | **Push `main` first, then the branch** (both-at-once ⇒ Vercel builds only a preview). Owner: straight to `main`, no PRs. Deploys ~10–13 min; env changes need redeploy. |
| R-G2 | **`git status`/`git diff` before editing; stage named files only (`git add <file>…`, never `-A`/`.`);** only files the task names change — undo the rest. Atomic commits, conventional style, `Co-Authored-By:` trailer (CURSOR §4). Uncommitted work = owner's. |
| R-G3 | **Bump versions on every change:** `extension/manifest.json` (now 1.31.8) *and* `agent/package.json` (now 1.5.7) when touched; web build packs both zips (`web/scripts/pack-extension.mjs` → extension + `job-board-agent.zip`, `/downloads/extension.json` advertises version). **Never change manifest `"key"`** (fixes stable extension ID; Gmail redirect + installs depend on it). `.pem` lives outside repo. |
| R-G4 | **Node 22 in all workflows** (`engines`). Local Node 26 breaks `better-sqlite3`/fetch — use 22 for collects; extension tests run on either. |
| R-G5 | **Outside scheduler:** cron-job.org dispatches gated collect/scrape every 30 min; `due.sh` slots make extras harmless. 401 ⇒ expired token or mismatched `CRON_SECRET` (both ends trim whitespace; `send-alerts.sh`/`board-check.sh` say which). |
| R-G6 | **Workday runs apart, paced, `--rotate`** (`workday.yml`); inside main collect Cloudflare failed 244/256. 303 = too fast; 429 w/o Retry-After = pace platform. Don't refold it. |
| R-G7 | **Never `git push --force`, rewrite history, or delete branches. Never loop the live site faster than 1 hit/30 s** (Vercel DDoS challenge blocks owner's IP, R-H3). Never install global tools/change system settings (CURSOR §0). |
| R-G8 | **Add a “Done <date>” HANDOFF entry near the top for finished work** (2–5 lines, can ride the same commit — CURSOR §4) and say truthfully what was/wasn't verified. “Tested” only for checks actually run. |

### H. Testing & verification

| ID | Rule |
|---|---|
| R-H1 | Run the existing tests for the affected components and add regression cases for fixes. For application changes run node --test test/extension-*.test.js test/extension-*.test.mjs test/agent-*.test.mjs and node agent/checks/e2e.mjs. |
| R-H2 | **Fixtures ≠ live proof.** Sign-ins, accounts, codes, multi-step walks, Alexa, real tailoring: verify live where possible (`scripts/live-form/`, `scripts/sandbox/`, `agent/checks/e2e.mjs`), submissions blocked (R-A4); state plainly what wasn't verified (e.g. real Alexa still unverified at index). |
| R-H3 | **Pacing is load-bearing:** Workday/Eightfold IP throttles; Vercel challenges bursty IPs (403 `X-Vercel-Mitigated: challenge`, wait 5–30 min). |
| R-H4 | **Rule changes ⇒ backfill** (`backfill-derived.yml`, dry-run default, `step:` subsets) or rows keep old verdicts. |

### I. Engineering reference for the extension (hard-won, 1.27.x–1.31.x)

| ID | Rule |
|---|---|
| R-I1 | **Manifest load order matters:** `application-pages.js` before `autofill-fields/adapters`, `apply-flows`, agent bridge, login/account/codes helpers. Don't reorder casually. |
| R-I2 | **Leave boxes as a person does:** real blur/`focusout` (`leaveField`), never bare `blur` (React listens for `focusout`), **never Enter/Tab keys** (Enter submits). |
| R-I3 | **Isolated world ≠ page world:** web-component internals invisible — press where a click lands (`landing`), `composed` events; harness uses `Page.createIsolatedWorld` (`ISOLATED=1`). |
| R-I4 | **Workday:** press `click_filter` overlay beside `aria-hidden` submit (`pressTarget`); errors from `p[data-automation-id="inputAlert"]`; newer step btn `pageFooterNextButton`; phone split national-only (`/^[\d\s\-().]{3,20}$/`, no `+`). |
| R-I5 | **A hidden window may have empty pickers.** Enable autoApplyForeground for opt-in focus on open; only then does a hidden search box retry once after the worker focuses the run's window (`__jobReveal`), then restore. |
| R-I6 | **Reload mid-run must not strand jobs:** active run in `chrome.storage.local`; worker re-injects `board-version.js` on install/update, `job-board:ping` liveness, 5-min poll. Sign-in helpers act only while `__jobAutoRun`/agent approval set; pages can't read isolated globals. |
| R-I7 | **Answer priority at fill:** Queue answers (`own`) → exact saved answer → profile/saved bank → answer-match to reworded saved Qs (user's own words only, R-A8) → kept AI drafts → fresh draft → field-name lookup → `needs_you`. Ambiguous pick = pick nothing, clear box. |

### J. Agent, voice, tailoring & AI match (new since last index)

| ID | Rule |
|---|---|
| R-J1 | **Routing is reserved territory.** Auto-apply (extension) owns jobs **on `AUTO_APPLY_READY` systems** (Greenhouse, Lever, Ashby, Gem, Workable, Rippling, Pinpoint, Recruitee, BambooHR) *and* any with `auto_apply` set — adopted automatically when queued (`auto_next`), no button needed. The agent is never listed it, can't claim (409) or move it (403); `start_auto` clears its claims/questions. Everything else is agent territory. Over `AUTOAPPLY_PER_DAY` (20), a ready job simply waits for tomorrow. |
| R-J2 | **One claim at a time.** Runner claims 20 min (`POST /api/agent/queue/{id}/claim`, `claimed_by='pc'`; 409 when the job isn't queued any more or is auto-apply's); any agent status move releases; expired claim frees the job. Muse's claims and its Workday routing (migration 026, `users.workday_to_muse` now unused) went with Muse on 2026-12-20. Coordination lives in `crates/db/src/claims.rs` + `queue::for_auto_apply` — change routing in *both* places together. |
| R-J3 | **Agent fill rules:** fill every page to final Submit, never press it pre-approval; summaries in auto-apply format (`filledBy` stamped). Agent config (`~/.jobboard-agent/config.json`): `accounts` off ⇒ no sign-in (Needs-you form offers “I'll sign in myself” 15-min window); `drafts` on (default) but user-only questions (eligibility/sponsorship/EEO/pay/dates) never drafted. **Lessons** (`agent/lib/lessons.js`): a failed sign-in is never retried the same way on that site until the user answers its form. Stuck-page helper (`assist`, on by default): screenshot+fields to Gemini Live (`GEMINI_LIVE_MODEL`, `GEMINI_LIVE=false` skips) else Gemini; ≤3 tries/page, never same step twice, choice, retype of your own answer or button only (never Submit/Apply/Withdraw), board *and* agent re-check, marked “Picked by AI”. |
| R-J4 | **Muse and the agent's Claude Code tools are retired (owner's call, 2026-12-20).** Extension auto-apply and the PC runner are the only fillers, once `scripts/sandbox/` showed them fill, wait for the approval and submit exactly once for several users at once. Gone: `crates/api/src/muse.rs` (`/api/mcp`, `/api/muse/resume`, `/api/me/muse-tokens`, `/api/me/workday-muse`; now 404), the `muse` scope (old keys reach nothing; Settings shows them as "Muse (retired)" to disconnect), `accounts::fields`, Muse's Gmail/login hand-outs, `agent/mcp.js` and its `@modelcontextprotocol/sdk`/`zod` deps. Migrations untouched (R-F1): `claimed_by` still allows `'muse'`, `workday_to_muse` unused. Bringing a cloud or chat filler back needs the owner's call and R-A1 intact. |
| R-J5 | **Tailoring truth rules (never invent):** AI edits bullet+skills text only. Server truth-check (`web/src/latex/tailor.js` `check`, agent re-checks; `crates/api/src/tailor.rs`) refuses changed skeleton (headings/employers/dates/layout), any new tech/number/ownership claim/proper name, skills beyond resume (Honest) or evidence (Aggressive), added bullets, unknown LaTeX. Aggressive may mirror JD terms for work already present + proven skills-section adds; numbers/claims/employers/dates never change in either mode. Several queued roles at one company ⇒ forced Honest. One tailored resume per company; missing keywords listed, never added. Reserved model `groq::TAILOR_MODEL` (`openai/gpt-oss-120b`, `TAILOR_MODEL` overrides) is tailoring-only — drafts/board-check must not use it. |
| R-J6 | **Tailored resumes are stored on the server (2026-12-22; this reverses the device-only rule of 2026-12-10).** `POST /api/me/tailored` saves the checked PDF and its LaTeX as an ordinary encrypted resume row (object storage: S3/B2 in production via `STORAGE_DRIVER=s3`, the usual quotas) plus a `tailored_resumes` row: one per company, `MAX_TAILORED 50`, `SAVES_PER_DAY 20`; a reviewed draft is swapped with `meta.replaces` (the old copy is deleted only after the new one is stored). `GET /api/me/tailored` lists them for the Resumes page; the extension (`/api/autofill/tailored`, `/api/autofill/tailored/{companyKey}/file`) and the apply agent (`/api/agent/tailored`, `/api/agent/tailored/{companyKey}/file`) read the same list and files with their own tokens. Only the checked PDF and LaTeX are kept, never the AI's answer. Tailored resumes are never the server's pick for another job and never truth-check evidence (`tailored_ids`). The queue keeps only that a job uses the company's tailored resume (`resume_tailored`, 029, from the board's Auto-apply step); fillers fetch their copy by company (extension `local:<key>`) or stop as `needs_you`, never another resume. No browser, extension or agent keeps a copy of its own. |
| R-J7 | **Semantic match honesty:** embeddings Cloudflare bge-m3 **1024-dim** (`CF_EMBED_MODEL`; Gemini fallback same dims — migration 021 drops 768), pgvector in Neon (no new service; compose/CI use `pgvector/pgvector:pg17`). Resume text redacted before embedding; vectors encrypted; opt-out `profile.ai.resumeMatch` (unset=on) kills all of it. AI review: model lists requirements + quotes evidence, **gives no number** — `fit` computed in code (70/20/10 must/nice/meaning, years weight-2, caps: knockout 39). A “met” without a verbatim quote is downgraded. Review chain Gemini→Groq→Cloudflare within 25 s; labels say who wrote it. |
| R-J8 | **Cleaner US board (geo + AI check):** `src/services/geo.js` kills non-US rows rules can prove (country names/prefix codes `IN-HYD…`, foreign cities per-office, bare-Remote-abroad text; `IN-Indianapolis`/`CA-San Jose` stay US). AI board-check (cron, `BOARD_CHECKS_PER_DAY=300`) sends **excerpts only** (place/visa sentences ≤1 100 chars, EEO boilerplate dropped); **a hiding verdict must quote its excerpt or nothing is hidden**; UI shows reason+quote (`AiCheckPill`, `?abroad=hide\|all\|only`, filter “No-sponsor & citizens-only”). Migration 022 columns (`ai_us`…) gate `/jobs` — apply before deploy. |
| R-J9 | **Voice & Alexa:** every Alexa request signature-verified (`SignatureCertChainUrl`/`Signature-256`/timestamp; `ALEXA_VERIFY_REQUESTS=0` debug/tests only), optional `ALEXA_SKILL_ID` refuses other skills, redirect hosts allow-listed (`ALEXA_REDIRECT_HOSTS` override). Link Account = OAuth code (5 min, once) → scope-`alexa` token 24 h + hashed refresh (old stays valid till next refresh); unlink/revoke kills it. **Secret never shown on the board, never in repo** (owner setup: `docs/alexa.md`; interaction model `docs/alexa/interaction-model.json` must equal `alexa::interaction_model()` — unit test enforces). Alexa 8 s budget: Quick pace 3 s+4 s, answer cut at 7 s. Board Alexa page is user-only (owner setup lives in docs). Real-Alexa request still unverified. |
| R-J10 | **Gmail multi-account:** ≤5/user; lookup searches all accounts (same senders, last 15 min, newest `internalDate` wins, failed account skipped, revoked deleted), one lookup counts once vs 2 000/day. Reconnect by `{account:id}` (`login_hint`); 6th connect revoked at Google (`?gmail=limit`). Export key `gmailConnections` is a list; account deletion revokes all grants. |

### K. Style reference (CURSOR.md §6 — match exactly)

| ID | Rule |
|---|---|
| R-K1 | Comments explain **why** (1–2 plain lines above the block), never what. User-facing text short/plain with curly apostrophes (`isn’t`); “token/OAuth” only where the user must handle one. |
| R-K2 | JS: `'use strict';` + header (what/where-runs/privacy limits); worker modules are IIFEs setting one `self.X` global; content scripts double-load-guard (`globalThis.__jobX`); errors are user sentences; trust only `e.isTrusted` clicks; secrets/tokens in `chrome.storage.session`, prefs in `.local`, **never `.sync` for personal data**; 2-space/single-quote/semicolons/trailing commas, lines ≲120. **Extension: no new deps, no bundler, no TypeScript.** |
| R-K3 | Tests: `node:test` + `assert/strict`, fake `chrome`/`fetch`, never call real Google/job sites; names state behaviour; **bug fix = failing test first**. Rust endpoints: integration test in `crates/api/tests/api.rs`. |
| R-K4 | Web: function components/hooks, TanStack Query via `account.js`, CSS tokens (`var(--accent)`…) — **no new hex in components**, `card section`+`section-head` pattern. Rust: `cargo fmt`, zero clippy warnings, `ApiError`, small handler shape (parse→load→validate→encrypt→store→JSON). |

---

## 3. Architecture

```
 GitHub Actions (Node 22, Chromium)          cron-job.org (30-min gated triggers)
  collect · workday · workday-wide · scrape ─┤ due.sh: fixed 3-h UTC slots
  translate · embed · board-check · daily    └─ alerts step after collect
        │ upsert (pg, 4 conns)   embed/board-check via CRON_SECRET
        ▼
 Neon Postgres (jobs + accounts + pgvector) ◀── Rust fn /api/* (Axum, api/server.rs)
   ▲ SQLite locally (src/db/sqlite.js)         ▲            ▲ bearer scopes:
   │                                          │            ├ autofill (extension)
 Node fn: /jobs /companies /stats /admin/* ───┘            ├ agent (user's PC runner)
   ▲ 30s cache                                            ├ alexa · voice
   └─ React SPA (web/) ◀─ session cookie ─┐                └ telegram webhook · crons
        ▲ nudges (board-version.js)        │ agent token
 Chrome extension 1.32.8 ──────────────────┘    Apply agent 1.9.4 (agent/, user PC)
   autofill · auto-apply (ready ATS) ·        runner (npm run watch),
   Gmail codes · capture · tailored-local     own Chromium+extension, lessons,
                                              mirror summaries → Queue approval
 Vercel: /jobs,/companies,/stats,/admin/*,/health → Node · /api/:path* → Rust
         SPA routes (/queue,/auto-apply,/siri,/alexa,…) → index.html · cron cleanup 07:23Z
 bridge/ = legacy Mac-only tailor bridge (separate from agent/)
```

Isolation: Node/scraper/Rust/agent are separate failure domains; scraper/agent
crashes never take the board down. Routing (R-J1/R-J2) is enforced server-side,
not by trusting fillers.

---

## 4. Subsystem logic

### 4.1 Collect pipeline (Node, `src/`)
`collectAll()` fans out (`collectors/index.js`, bounded concurrency, pacing R-G6), then per job: trim → unescape+strip HTML (R-F8) → ISO date → reject missing company/title/url → role (`OTHER` dropped if `FILTER_SOFTWARE`) → country via `geo.js`+`countryOf` (US/DE only; structured `countries` beats `looksUS()`) → `levelVerdict` (sets flags, R-C3/C4; collectors title-gate with `passesLevel` before detail fetches) → sponsorship (override > US classifier+H-1B / DE classifier) → restriction (R-C7) → closed/repost tracking → `dedupeBatch` → transactional upsert (SQLite/Neon) → prune (45 d/false-closed) → switchboard: cache clear (R-F2), alerts, then embed + board-check cron calls; `ai-tag.yml` afterwards (AI role/sponsorship, keyed by `ai_tag_key`). Shared HTTP in `collectors/http.js` (timeouts/retries/pacing, Node `https` for Workday). Collector contract: `{source, external_id, company_name, job_title, location, apply_url, description, date_posted, countries?, sponsorship_override?, …}` exporting `{source, fetchCompany}`. Cadences: `daily` (JSearch metered), `workday` (listed tenants, own workflow), `discovered:'freehire'`, `discoveredWorkday`.

### 4.2 Scraper (`scraper/`)
Playwright → `targets/_base.js` intercept+extract → `ingest.js` → Node `/admin/ingest` (normalize+dedupe rerun server-side). Targets: meta/google/deloitte/phenom/wayfair/builtin(+resolve)/microsoft/apple(0 rows, known). Fix path: `debug-urls.js` ★ JOBS (R-F9).

### 4.3 Node public API (`src/api/server.js`)
`GET /health /stats /jobs /companies /jobs/:id`; `POST /admin/collect|ingest` (`COLLECT_TOKEN`). Filters shared via `parseFilters()`+per-backend `buildWhere()` (grouped `/companies` ≡ flat `/jobs`): `search,sponsorship,company,role,level,country,restriction,abroad,page,limit`; job rows carry `ai_us/ai_restriction/…` for pills. 30 s cache, cleared on writes.

### 4.4 Rust API (`crates/` — all `/api/*`)
Layering: `accounts` (no HTTP/SQL: crypto R-E4, Google verify, profile schema/merge, parser, matching+semantic, match_review, answer_match, assist, board_check+places, drafting/redact, Groq/Gemini/Cloudflare/Pinecone clients, Gmail, storage FS/S3, scoring, story, tags/rank) → `db` (all SQL, user-scoped: lib/queue/alerts/chat/connectors/matching/semantic/claims/ai_scores/story/tailored/voice/alexa/board_check/workday; cross-user `errors` for the owner) → `api` (Axum router in `lib.rs`: auth, resumes(+latex/source/history), tailor, profile, answers+answer_index, accounts/tokens/export/delete, autofill, drafts, ai_scores, matching+semantic fit/review, queue+claims+agent+alexa+voice surfaces, alerts/chat/telegram, connectors/Gmail, capture, form-schema, links, story, workday-login, housekeeping, board_check cron, `http.rs` CSRF, `error.rs`).

Route groups (all `private, no-store`):

| Group | Auth | Highlights |
|---|---|---|
| `/api/health` (+`/db`) | none | adds `aiMatch`, `reviewProviders`, `alexa{verifiesRequests,skillIdSet}` |
| `/api/auth/*`, `/api/me/*` | session+CSRF | resumes CRUD/file/reparse/history/latex/source; `POST /me/tailor`, `/me/tailor/evidence`, `GET`/`POST /me/tailored` (R-J6; the autofill and agent tokens read `/api/autofill/tailored*` and `/api/agent/tailored*`); profile(+import); answers; tokens; export/delete; admin usage + **admin errors** (`GET /api/admin/errors`, `roles::Owner`, 404 to everyone else); alerts CRUD+preview; chat; job match + `match/review` + `jobs/fit` + `resumes/{id}/jobs`; `jobs/{id}/ai-scores`; queue CRUD/events/`auto`/summary/`approve`; agent-tokens; voice(+tokens); alexa show/link-code/authorize/unlink; workday-login; story; connectors+…) |
| `/api/autofill/*` | bearer `autofill` | profile/resumes/file, answers, `draft`, `match-answers`, `form-schema`, match/choice, `queue`, `queue/{id}/approved`, autoapply `next|{id}|summary|result`, workday-login, Gmail status/code/verify-link |
| `/api/agent/*` | bearer `agent` | queue list/add, `{id}` moves, `{id}/claim`, `{id}/summary`, notify, jobs match, **assist**; `pair` + `pair/claim` take no key (the installer pairs: short code approved with `POST /api/me/agent-pair`, secret traded once for both keys; `pairing.rs`, migration 027) |
| `/api/voice`, `/api/alexa*` | bearer `voice`/`alexa`·Amazon sig | Siri shortcut conversation; Alexa skill+token+code-authorize (R-J9) |
| `/api/telegram/webhook`, `/api/cron/alerts\|embed\|board-check\|cleanup` | own secrets | bot cmds (queue w/ Answer buttons, `/search`, `/jobs` paging), alert run, embedding cron (answers `wait`/`capped`), board-check cron, daily cleanup (sessions, 30-d summaries/scores/error log, object deletions) |
| `/api/telemetry/browser` | none (60/min/instance) | web app error reports: logged (OTel when set) and kept in `error_log` for the owner's error page |

Defaults (`Config::default`) incl. new: `MAX_USERS 500, MAX_RESUMES 10, MAX_USER_BYTES 12MB, UPLOADS_PER_DAY 5, REPLACES_PER_DAY 50, UPLOADS_PER_MONTH 3000, R2_MAX_BYTES 9GB (main bucket), FALLBACK_MAX_BYTES 9GB (fallback bucket, only with `STORAGE_FALLBACK_DRIVER` + `FALLBACK_S3_*`: another free account; new files go there once the main budget is used, keys under `fallback/` so reads and deletes follow them; `/api/health` `fallbackStorage`, owner usage shows both), SIGNINS_PER_IP_PER_DAY 40, SHARES_PER_USER_PER_DAY 3000 (Workday 20000 apart), AUTOAPPLY_PER_DAY 20 (restarts free), AI_SCORES_PER_DAY 60, DRAFTS_PER_DAY 200/40-per-user, MATCH_REVIEWS_PER_DAY 300 server ÷ 40/user, EMBED_CHARS_PER_DAY 28M (CF) / EMBED_TEXTS_PER_DAY 800 (Gemini), BOARD_CHECKS_PER_DAY 300/model, VOICE_AI_PER_DAY, agent notify 20/day`. Bodies: JSON ≤256 KB, upload ≤cap+64 KB. AI chains: drafts Groq→Gemini (25 s); scores temp 0.1; review Gemini→Groq→Cloudflare; embeddings Cloudflare bge-m3→Gemini; board-check parallel Groq models (`GROQ_CHECK_MODELS`, GPT-OSS `include_reasoning:false`); tailor reserved GPT-OSS-120B→Gemini (R-J5).

### 4.5 Web (`web/src/`, React 18+Vite 5, hand-rolled router, no Tailwind)
Sign-in wall for all but `/privacy` (+`/alexa/authorize` solo page). Pages via `App.jsx`: Board (grouped default, URL filters, profile `board` defaults), Queue (approval + NeedsForm + agent/muse labels), Profile, Resumes (Jobs-that-fit, the tailored resumes list), LatexEditor (`?tailor=&mode=&go=` autostart, `&apply=1` the Auto-apply step's Approve/Request changes with the changes in green; Siglum pinned+SHA-checked, R-E7), **AutoApply** (agent/Muse setup: tokens, downloads, paste-message), **Siri**, **Alexa** (user-only setup), **AlexaAuthorize**, Autofill, Alerts(+connectors), Insights, Settings, **Errors** (`/settings/errors`, owner only: grouped server/browser errors with route, file:line, trace), Welcome, Landing, Privacy. Components: Shell/BoardToolbar/JobList(FitPill)/JobDetail(AiReview, AiCheckPill, AiScores, Auto-apply button → **ApplyFlow**: which resume, with its preview, as it is or tailored first; `src/apply-choice.js`)/ResumeOptions/ResumePreview/AutoApply/ModePicker/NeedsForm/TailorPanel+TailorEngine/GmailConnector/StoryEditor/Viewers/etc. Hooks: useJobs (60 s poll, no flicker), useTracking (queue-backed), useUrlFilters. LaTeX tailor: `src/latex/{tailor,fit,jake,formats,diff,fromPdf}.js` (truth-check R-J5; formats Jake's/Modern/Classic/Compact; no engine window, changes land live in the editor and in green in the preview; any resume, an uploaded PDF read into LaTeX in the browser, `src/resume-latex.js`). Tailored resumes: `src/tailored.js` (server list and save, R-J6). Styling: handwritten `styles.css`+`account.css`, token-driven Paper theme (R-K4).

### 4.6 Apply queue & auto-apply (`docs/agent-apply.md` is normative)
Statuses: `queued · filling · prepared · approved · submitting · submitted · needs_you · submitted_by_agent (legacy) · submitted_by_you · skipped`. Every access/move (incl. refused) → `apply_events`. Flow R-A1. **Routing R-J1:** ready-ATS or `auto_apply` ⇒ extension-only, adopted on queue (board nudges via `board-version.js`); else the agent (R-J2 claims). Extension routes + agent surface in §4.4. Summary ≤200 KB encrypted (`Field::ApplySummary`), questions ≤10×300 chars encrypted, notes ≤1000 (agent notify ≤600). Queue answers ≤30/job encrypted, merged by exact `{label,type,n}`. Telegram: needs_you/prepared/submitted notify w/ Answer buttons → answer bank → requeue (R-J3). **Resume pick (029):** the board's Auto-apply step queues with `resumeId` (as it is) or `resumeTailored` (the company's tailored resume, device-only) for either filler; the extension gets `local:<company key>`, the agent `boardChoice()`; a pick can change only before filling (409 once the agent is filling).

### 4.7 Extension (1.31.8, MV3)
As before (§4.6 manifest order R-I1) plus: `agent-bridge.js` (agentFill/agentStatus/probe, accounts approval), `tailored-local.js` (device tailored resumes, `local:<key>`), answer-match + assist consumption, auto-apply adoption of queued ready jobs. Giants: `autofill-fields.js` (~3060 rules), `autofill.js` (~2730 walk/fill/submit/checkApproved), `autofill-adapters.js` (~2295), `apply-flows.js`, `autoapply.js`, `autofill-account/login/codes/api`. Captures listings (Workday via server now), daily own-boards run (`schedule.js`), held-answers offer-after-submit.

### 4.8 Apply agent (`agent/` 1.9.4, user's PC or a Linux VM)
Runner `run.js` (`npm run watch`, `--once`, `--window <min>` for scheduled platforms; startup via `startup.js`: Windows Startup `.cmd`, macOS LaunchAgent, Linux systemd user service `lib/service.js`): idle it polls at the board's shared slot (`GET /api/agent/queue` `nextPollAt`/`pollAfterSec`, `AGENT_POLL_SLOT_MINUTES` 60, `lib/poll.js`; one Neon wake serves every runner), every 30 s while busy (auto-apply moving, a pass just worked, an item waiting on the user under `approvalWatchMs` 10 min), `quietHours`; once a day idle it reads `/downloads/agent.json` (`lib/updates.js`: notify, or `autoUpdate: "install"` reruns the installer, which checks the zip's `sha256`) → claim (R-J2) → `lib/pipeline.js` end-to-end (match→tailored-local→open app URL (`lib/rules.js applicationUrl`, direct links Workday/Lever/Ashby/Workable/Jobvite/Oracle/Pinpoint/Recruitee/Teamtailor/Breezy, ≤5 hops, closed/already-applied notices)→sign-in if `accounts`→fill via extension (`lib/chrome.js` Playwright Chromium own profile, extension panel is closed shadow ⇒ worker calls)→summary→stop; approved⇒reopen, extension types+checks approved per step, agent presses Next/Submit) → Telegram outcomes. `lib/tailor.js` (modes config, folder R-J6), `lib/lessons.js` (R-J3), `lib/assist.js`, `lib/portal.js`, `lib/config.js` (BOM-tolerant). The user's queue read carries `agent: {seenAt, nextPollAt, slotMinutes}`; Queue/Auto-apply show "on, last checked … next check about …" or "not seen since …" (`web/src/agent-status.js`). No Claude Code tools since 1.7.0 (`mcp.js` removed, R-J4). Checks: `agent/checks/e2e.mjs` (fake pages, real Chromium). Setup served at `/auto-apply` + `/downloads/job-board-agent.zip`. One runner at a time (`runner.lock`); `browser.lock` in agent home keeps the runner and a check script (`agent/checks/inspect-*`) from driving the profile at once.

### 4.9 Voice (Siri/Alexa)
Shared conversation core `voice.rs` (~1790) + `voice_ai.rs` (pace budgets) + `speech.rs` (STT/TTS providers): Siri via Shortcut → `POST /api/voice` (voice token), web chat `POST /api/me/voice`; Alexa skill R-J9 (`alexa.rs`/`alexa_verify.rs`, intents TalkIntent+LEADS phrase intents, `VoiceIn.opening`). Sessions in `voice_sessions` (017). Pages `/siri`, `/alexa`.

### 4.10 Scripts, workflows, migrations
Workflows (17): ci, rust (fmt/clippy/tests×2-migrations), collect, workday, workday-wide, scrape, translate, **embed** (≤60 calls/90 min, sleeps on `wait`), **board-check** (backlog reader; collect.yml also runs 6 calls via `board-check.sh`), daily (JSearch), alerts, collect-source, backfill-derived, reclassify, discover-freehire/workday (monthly), migrate. Scripts: probes/discovery (`probe-*`, `mine-lists`, `discover-*`, `refresh-h1b-data`), `live-form/*`, `translate.py`, `enable-ai-drafts.sh`; `src/scripts/` incl. new `clear-ai-abroad.js`.
Migrations: 001 jobs · 002 restriction · 003 yoe · 004 accounts · 005 latex sources · 006 missed_runs · 007 alerts/chat/queue+events · 008 telegram-only · 009 gmail · 010 workday-login · 011 resume text/match cache · 012 reposts · 013 levels/countries/i18n · 014 stories · **015 agent_submit** (status list; submitted_by_agent legacy) · **016 agent_questions** (+chat_pending) · **017 voice** · **018 tailored** (legacy server copies) · **019 gmail multi-account** · **020 semantic** (pgvector, job_embeddings, match_reviews) · **021_agent_claims** + **021_embeddings_1024** · **022 board AI-check cols** · **023 auto_apply cols** · **024 ai_scores** · **025 alexa** · **026 workday_to_muse** (unused since 2026-12-20) · **027 agent_pairings** · **027 error_log** (owner's error page, no user data, 30 d) · **028 ai_tags** (`jobs.ai_tag_key/model/quote`: what the Gemini tagger read) · **029 queue resume_tailored** (the board's Auto-apply step: a tailored pick, the resume itself stays on the device). · **030 drop embeddings HNSW** (unused 151 MB index; Neon free tier space) · **031 cover letters** (AI letters, encrypted; PDFs in the resume bucket) · **032 queue postings** (a pasted link's description, encrypted).

---

## 5. Recipes (safe extension paths)

| Task | Recipe |
|---|---|
| Add company/ATS/Workday tenant/collector/scraper target | As before: verified `COMPANIES` line (R-F6); new ATS = collector + registry + entries; Workday 422 ⇒ stop; scraper = `debug-urls.js` ★ → target + registry + `SCRAPER_TARGETS`. |
| Discover boards | `probe-yc-ats`→`verify-yc-ats` (R-F5) / `probe-topstartups` / `probe-smartrecruiters` (sanity-check counts) / monthly discover workflows commit `src/data/*-discovered.json` (never hand-edit). |
| New Rust endpoint | Handler in `crates/api` (+`accounts`/`db` layers), route in `lib.rs`, integration test (R-K4), env w/ safe default in `Config::from_env`, HANDOFF env note. Missing config ⇒ 503/health-false, never crash public board. |
| New migration | Next free number, idempotent, **apply before deploy** (R-F1); mind the twin-021 ordering. |
| Change apply routing/fillers | Edit `queue.rs` (`AUTO_APPLY_READY`/`for_auto_apply`) **and** `db/claims.rs` together (R-J2); update `docs/agent-apply.md` same commit. |
| Extension/agent fix | Live-form/agent e2e first with submits blocked (R-A4/H2) → fix general rule layer → test (R-K3) → bump version (R-G3) → HANDOFF Done entry (R-G8). |
| Rule change (classifier/geo/level) | Code + tests → `backfill-derived` (R-H4); dry-run sample first. |

## 6. Run & verify locally

```bash
./run-all.sh                                  # Node API :4000+ + scraper + web build if stale (RUN_SCRAPER=false skips)
npm start | npm run collect                   # Node only / one-shot collect
cd scraper && npm run scrape:one -- meta
docker compose run --rm cargo test --workspace          # Rust+pgvector PG (Docker on Windows)
docker compose run --rm --entrypoint sh cargo -c "rustup component add rustfmt clippy && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings"
docker compose up -d api                      # dev API :4100, email-only dev login
cd web && npm run dev                         # Vite :5173 (/api→:4100)
npm test                                      # Node 22 for collector tests (R-G4)
cd agent && npm install && npm run setup && npm run watch   # apply agent (own Chromium)
node agent/checks/e2e.mjs                     # agent e2e on fake pages
```

Environments (local / test = `dev` branch / production = `main`), the amber TEST banner and the test site's one-time setup: `docs/environments.md`.

Deploy check: `/api/health` (Rust: database/encryption/storage/google/gmail/drafts/aiMatch/reviewProviders/alexa) **and** `/health` (Node) both green; extension `/downloads/extension.json` version bumped.

## 7. Configuration (pointer — full tables in HANDOFF)

Node/scraper env unchanged in shape (§HANDOFF). Rust/Vercel-Sensitive adds since last index: `ALEXA_CLIENT_ID/SECRET/SKILL_ID/REDIRECT_HOSTS/VERIFY_REQUESTS`, `CF_ACCOUNT_ID/CF_API_TOKEN/CF_EMBED_MODEL/CF_REVIEW_MODEL`, `GEMINI_EMBED_MODEL, GEMINI_LIVE(_MODEL)`, `GROQ_CHECK_MODEL(S), TAILOR_MODEL, TAILOR_STACK_SCOUT, GITHUB_TOKEN`, `EMBED_*_PER_DAY, BOARD_CHECKS_PER_DAY, MATCH_REVIEWS_PER_DAY, VOICE_AI_PER_DAY, VOICE_MODELS`, `PINECONE_API_KEY/PINECONE_INDEX_HOST` (answer index, optional), `ANSWER_INDEX_OPS_PER_DAY` (default 5000), `AGENT_POLL_SLOT_MINUTES` (default 60: idle apply agents' shared slot), `OTEL_EXPORTER_OTLP_ENDPOINT/OTEL_EXPORTER_OTLP_HEADERS` (OpenTelemetry to Grafana Cloud, optional, both APIs; same names as optional Actions secrets for the collectors), `RUST_LOG` (Rust log filter). Agent config (`~/.jobboard-agent/config.json`, never in repo): token, `mode` legacy-off, `accounts`, `drafts`, `assist`, `tailor` (off/ask/honest/aggressive), `tailorTemplate/tailorFit`, `tailoredFolder`, `watchIntervalMs`, `followBoardSlots`, `approvalWatchMs`, `quietHours`/`timeZone`, `autoUpdate` (notify/install/off). Google consent still Testing (R-E9).

## 8. Not implemented / known gaps (don't re-investigate; HANDOFF has blockers)

LinkedIn/Indeed/Glassdoor · wellfound/startup.jobs/thehub/builtin-collector/iCIMS-direct/workatastartup/Handshake/Dover · closed Workday tenants (422) · Tesla direct · Bayer Eightfold (rejected) · Consider.com (deferred) · **Rust port of Node collectors (dropped, don't propose)**. Gaps: Apple scraper 0 rows · Microsoft descriptions empty · sign-in wall front-end-only (R-E8) · real Alexa unverified (R-J9) · tailored resumes device-only (no sync) · `hn_hiring` deliberately low yield · parser weak on 2-col/scanned PDFs · CURSOR.md §0 stale bits (see head) · two AI match numbers coexist on job pane (rule `AiScores` vs semantic review — owner to choose later, per HANDOFF 2026-12-10).

---

## Appendix A — File index (470 hand-written files)

Generated/vendored (summarised once): `web/dist/**` build output · `web/public/pdfjs/**` pdf.js 4.10 cMaps/fonts (336+ files, Vite-copied) · `web/public/siglum/worker-0.2.2.js` · `src/data/h1b-sponsors.json` (~330k lines, generated) · `freehire/workday-discovered.json` (workflow-generated) · `Sign In.html` stray · extension/agent zips under `web/public/downloads/` · `crates/accounts/src/testing/*.pem` public test keys · `crates/api/tests/fixtures/alexa/` signature fixtures. Sizes≈lines at index.

**Root/infra:** `README.md` · `HANDOFF.md` (~1370, canonical log) · `CURSOR.md` (~500, plan+style) · `CODEX.md`/`AGENTS.md`/`CODEX-RULES.html` (this set) · `AI_TAGGING.md` · `AI-DRAFTS-FOR-SOMYA.md` `GO-LIVE-AI-DRAFTS.md` (owner notes) · `docs/agent-apply.md` (272, normative §4.6) `docs/alexa.md`+`docs/alexa/interaction-model.json` `docs/resume-tailoring.md` · `Cargo.toml` · `package.json` · `vercel.json` (173) · `compose.yaml` (pgvector PG) · `run-all.sh` · `api/{server.rs,index.js}` · `.claude/*.json`
**Node (`src/`):** `index/config(~1607 COMPANIES)/scheduler/logger` · `api/{server,cache}` · `db/{index,sqlite(~770),pg(~590),reposts}` · `services/{collect,normalize(~805),geo(306),classifier,clearance,sponsorship-de,experience,category,dedupe,ingest,closed,ai-tagger,ai-tags,model-options}` · `collectors/*` (registry+http+yc_companies util + ~35 sources: greenhouse/lever/ashby/workday/oracle_hcm/pcsx/smartrecruiters/workable/recruitee/pinpoint/gem/bamboohr/eightfold/netflix/jibe/ibm/amazon/microsoft/apple/uber/bytedance/goldman_sachs/capgemini/wipro/getro/ghlistings/hn_hiring/mdtable/jsonld/arbeitnow/adzuna/jsearch) · `scripts/*` (+`clear-ai-abroad`)
**Scraper:** `src/{index,config,browser,ingest,logger,scheduler,run,run-once,run-one,debug-urls★}` + `targets/{_base,index,meta,google,apple,deloitte,phenom,wayfair,builtin,builtin-resolve,microsoft}`
**Rust accounts:** `crypto,token,google,profile(~900),answers,answer_match(972),assist(421),board_check(712)+board_check/places(548),cloudflare(581),drafting(~2150),fields(686),gemini(880),gmail(1013),groq,match_review(937),scoring,story,tags,rank,upload,storage,testing` + `parser/{extract,resume(~1580)}` + `matching/{mod,score(717),checks,job,resume,skills,semantic(256),similar,urls}` + `examples/match_eval`
**Rust api:** `lib.rs` (710, routes+Config) `queue.rs(~2300)` `alexa.rs(1231) alexa_verify semantic.rs(1195) voice.rs(1786) voice_ai speech.rs(1408) tailor.rs(1002) stack_scout chat.rs(1128) telegram(564) connectors(940) drafts matching(861) board_check alerts auth autofill resumes profile answers account ai_scores answer_match assist capture form_schema links workday_login story housekeeping http error roles notify bin/dev` + `tests/{api.rs(~8975),tailor.rs}`
**Rust db:** `lib(~1000) queue claims(199) alerts chat connectors matching semantic ai_scores story tailored voice alexa board_check workday`
**Web:** `main/App/router/api/account/extension/safe-url/site/theme/story/tailored-local(341)/resume-latex/apply-choice` · pages `{Board,Queue,Profile,Resumes700,LatexEditor,AutoApply522,Siri712,Alexa,AlexaAuthorize,Autofill,Alerts,Insights,Settings,Welcome,Landing,Privacy}` · components `{Shell,BoardToolbar,JobList,JobDetail575,ApplyFlow,ResumeOptions,ResumePreview,AutoApply629,AiScores,ModePicker,NeedsForm,TailorPanel736,TailorEngine313,GmailConnector,StoryEditor,WorkdayLogin,SignIn,PdfViewer,DocxViewer,Pager,Toasts,Icon,InstallHint,ExtensionUpdate,RequireAuth}` · hooks `{useJobs,useTracking,useUrlFilters}` · `latex/{engine,fromProfile,fromPdf,tailor823,fit,jake,formats,diff,blake3-disabled}` · `vite.config, scripts/pack-extension.mjs, public/{sw,theme-boot,manifest,downloads/,siglum/,pdfjs/}`
**Extension (1.31.8):** `manifest` + `background,content,extract,hook,job-extract,job-page,schedule,page-state,updates,gmail,preview,popup*,tailor,tailored-local(162),agent-bridge(156),board-version,application-pages,apply-flows,autoapply,autofill(~2730),autofill-fields(~3060),autofill-adapters(~2295),autofill-api,autofill-login,autofill-account,autofill-codes` + `README` (578)
**Agent (1.9.4):** `run.js(220) startup.js config.example.json` · `lib/{chrome,pipeline,tailor,portal,config,rules,assist,lessons,loop,poll,service,updates}` · `checks/{e2e513,inspect-signin,inspect-workday,watch-signin}` · `README(128)`
**Bridge (legacy Mac):** `host,run,mcp,install.sh,lib/{apps,claude,jobs,paths,tamper},README`
**Scripts/tests/workflows/migrations:** `scripts/{probe-*,discover-*,mine-lists,refresh-h1b,reprobe-dead,ats-slugs,enable-ai-drafts,translate.py,live-form/*}` · `test/*` (60+ files incl. agent-*, geo, tailor*, tailored-local, extension-tailored-local, fake-idb) · `.github/{workflows×17,scripts/{due,send-alerts,embed-jobs,board-check}}` · `migrations/001–029` (§4.10)

*Companions: `HANDOFF.md` · `CURSOR.md` · `docs/agent-apply.md` · `docs/alexa.md` · `docs/resume-tailoring.md` · `extension/README.md` · `agent/README.md` · `bridge/README.md` · `CODEX-RULES.html`.*
