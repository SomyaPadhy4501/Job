# AGENTS.md — start here (Codex / Claude / any agent)

Start with the relevant sections of CODEX.md. For application work, check
docs/agent-apply.md. Consult CURSOR.md for style and the newest relevant
HANDOFF.md entries for history when needed.

Non-negotiables in 20 seconds:

1. **Nothing submits without the user's approval of the exact summary — by any
   filler** (extension auto-apply, or the apply agent on their PC: the only
   two since Muse and the Claude Code tools were retired 2026-12-20, R-J4).
   Never guess sponsorship/qualification/EEO/clearance/pay answers, never solve
   CAPTCHAs, never submit in tests. Auto-apply owns Greenhouse/Lever/Ashby/Gem/
   Workable/Rippling/Pinpoint/Recruitee/BambooHR jobs; the agent takes the rest
   (one claim per job).
2. Never LinkedIn/Indeed/Glassdoor (or wellfound/startup.jobs/iCIMS/
   workatastartup); check robots.txt before adding any source.
3. $0 hosting, no credit card anywhere. No orchestrator/VM/second DB (exceptions: the optional
   Pinecone answer index and Grafana Cloud telemetry, R-D2).
   Collectors in GitHub Actions only; Playwright never on Vercel.
4. Secrets only in Vercel env — never in GitHub Actions, never in git. Losing
   `DATA_KEYS` loses all encrypted user data. Tailored resumes live on users'
   devices only, never the server.
5. Migrations additive + idempotent, applied **before** deploying code that
   reads them (head: 031; two `021_` and two `027_` files). Push `main` first, then branch.
   Stage named files only; check `git status` — uncommitted work is the owner's.
6. US + Germany only. Interns/managers dropped; all levels kept, senior = flag.
   Level from posting text, no per-employer exceptions: one level per row
   (`levelOf`), from the posting's main requirement, never its lowest number.

## Folder context (mandatory for every agent)

Every code folder has a `context.md` (purpose, per-file table, gotchas, how to
test). **Before you read or edit any file in a folder, read that folder's
`context.md` first** — the nearest one above the file. Claude Code enforces this
with a hook (`.claude/settings.json` → `scripts/context-guard.mjs`); Codex/Cursor/
others must follow it by hand. When you add, rename or delete a file, update the
Files table of that folder's `context.md` in the same commit, then run
`npm run check:context` (also run in CI). New code folder ⇒ new `context.md`.

Full rules, architecture, per-file index (470 files), recipes, run/test
commands: **`CODEX.md`**. Human-readable version: **`CODEX-RULES.html`**.
