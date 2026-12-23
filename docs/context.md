# context.md — docs/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Feature-level documentation that sits next to the code: how applications get filled and approved (the normative auto-apply/agent spec), how the owner sets up the Alexa skill, and how resume tailoring works, plus one proposal that is partly built (`always-on-agent.md`). Tracked docs only; owner notes elsewhere (`AI-DRAFTS-FOR-SOMYA.md`, `GO-LIVE-AI-DRAFTS.md`) are not covered here. Repo-wide rules live in `../CODEX.md` and `../AGENTS.md`, not here.

## How it fits
- **Read by:** agents doing apply/queue/extension/agent work (start with `agent-apply.md`), the owner setting up Alexa, anyone touching tailoring.
- **Refers to code in:** `extension/` (autoapply.js, board-version.js, tailored-local.js), `agent/` (runner, `lib/tailor.js`), `crates/api/src/{queue,alexa,alexa_verify,tailor}.rs`, `crates/db`, `web/src/{latex,tailored.js,apply-choice.js,components,pages}`, `migrations/{018,023,025,027,028,029}`.
- **Referenced by:** CODEX.md (§4.6 names `agent-apply.md` normative), AGENTS.md.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `agent-apply.md` | **Normative** spec for applying: the two workers (extension auto-apply, PC apply agent; Muse and the Claude Code tools removed 2026-12-20), who gets which job, the approval rule ("nothing submits an application the user didn't approve, exactly as approved"), queue statuses and interfaces, where human approval sits, auto-apply phases, Telegram flow, troubleshooting a queued application | Sections: The rule, The queue (incl. The resume an application attaches), The interface an agent uses, When the agent looks, How the agent fills a page (its loop), Where the human approval sits, Auto-apply, Telegram | Wins over any other description of apply behaviour (CODEX §4.6, R-A1, R-J1/J2). Routing enforced server-side (`queue::for_auto_apply`, `db::claims`). Update in the same change as any behaviour change |
| `always-on-agent.md` | **Proposal, partly built** (2026-12-21; steps 1–3 and step 5's update check shipped in agent 1.8.0, described normatively in `agent-apply.md`): letting each user run the apply agent in a free cloud account of their own (recommended: one Oracle Cloud Always Free Arm VM per user), so their queue moves with the PC off and they approve from a phone. Compares free clouds (limits, card, catches), lists the owner's decisions (R-J4, R-D1, R-D2, R-J6), then steps 1–9, starting with shared polling slots so Neon's idle compute stays flat however many runners there are. Also compares two outside cloud auto-apply specs with what the repo already has, and an appendix lists every free host and trial checked on 2026-12-21 (hosted browsers, run-your-code platforms, app hosts, clouds and VPS, dev tools and CI) | Sections: The goal, Which free cloud, What the owner decides, Steps 1–9, The fill loop from the specs (built, agent 1.9.0), Other options, Order and size, Where this comes from, Appendix: every free host checked | Its "Order and size" table says which steps are built; `agent-apply.md` stays normative. Update or delete it as steps land |
| `alexa.md` | Owner-only setup of the "Job Board" Alexa skill: apply migration 025, create `ALEXA_CLIENT_SECRET` in Vercel (never in GitHub), create the skill and account linking in the Alexa console, beta-test other people without Amazon review, troubleshooting | Sections 1 The board, 2 The skill, 3 Beta test, If something doesn't work | Ties to `crates/api/src/alexa.rs`, `alexa_verify.rs`, migration 025 (R-J9). Real Alexa end-to-end is still unverified per CODEX |
| `alexa/interaction-model.json` | The skill's Alexa interaction model to paste/import in the Alexa developer console: invocation name `job board`, 24 intents (AMAZON built-ins plus TalkIntent, ShowIntent, QueueIntent, DetailsIntent, ... phrase intents) | JSON `interactionModel.languageModel` | Must match the intents handled in `crates/api/src/alexa.rs`/`voice.rs`; edit the two together. No own context.md (assets) |
| `resume-tailoring.md` | How Honest/Aggressive resume tailoring works: tailored resumes are stored on the server (encrypted like other resumes, in object storage), the engine and truth check, reserved model, keyword score, one resume per company, what is sent where, limits (20 tailor runs and 20 saves/user/day, 50 tailored resumes), and a file map | Sections: Where tailored resumes are kept, The tailor engine, Modes, The truth check, Where to use it (incl. the board's Auto-apply step: Approve / Request changes), What is sent where, Files | Dated 2026-12-09/10, storage section rewritten 2026-12-22; backs R-J5 (truth check) and R-J6 (server storage since 2026-12-22). Its Files table is a code map: keep in sync when those files move |

## Subfolders
- `alexa/` — contains only `interaction-model.json` (listed above); no separate context.md (asset folder, excluded from `scripts/check-context.mjs`)

## Rules & gotchas
- R-A1: nothing submits without the user's approval of the exact summary, by any filler; R-A4 no real submissions in tests. `agent-apply.md` is the source of truth; if code and doc disagree, fix the doc in the same change (or raise it) rather than letting them drift.
- R-E1/AGENTS #4: docs must never contain real secrets (`alexa.md` shows how to generate the Alexa secret straight to the clipboard; keep that pattern, never paste a value).
- R-J6: tailored resumes are stored on the server (2026-12-22, reversing the 2026-12-10 device-only rule). Keep the AI's answer out of storage: only the checked PDF and LaTeX are kept.
- No `context.md`-style docs here describe whole-repo architecture: that is CODEX.md. Keep docs here feature-scoped.
- Version numbers change often; don't hardcode them in these docs. Current values live in [../extension/context.md](../extension/context.md) and [../agent/context.md](../agent/context.md).

## Change safely
```bash
npm run check:context                 # folder context files up to date
node --test test/web-tailored.test.mjs test/tailor-engine.test.mjs   # tests the tailoring doc references
```
Update alongside: CODEX.md/AGENTS.md pointers when a doc is added or renamed, and the Files table of this context.md.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
