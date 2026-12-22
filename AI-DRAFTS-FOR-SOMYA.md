# AI drafts are live: two things to finish

Hi Somya. Devarshi merged the AI-drafts work into `main` and pushed it on
2026-12-06 (commit `e27c832`, a fast-forward from `21038d5`). Vercel deployed
it to production successfully. It needs two things only you can do (or anyone
with the Vercel and repository settings):

1. **Add the Groq key on Vercel and redeploy.** Without it, AI drafts stay off.
2. **Run migration 014.** Without it, "Your story" stays off.

Everything else already works. The site is safe as it is: with no key the
extension says drafts aren't available, and with no migration the story box
says it's unavailable.

---

## What went live

- **AI drafts in the extension (1.25.0).** After "Fill this page", open
  questions still empty ("Why do you want to join X?", "Describe a
  project…") get a draft typed in under "AI drafts", with a Redraft button.
  Yes/No and dropdown questions no rule answers can get an AI pick, but only
  when the profile settles it. **The extension still never submits.**
- **Server route `POST /api/autofill/draft`** (`crates/api/src/drafts.rs`,
  logic in `crates/accounts/src/drafting.rs`). It asks Groq first, then
  Gemini models best first, all within 25 s. Vercel gives the Rust function
  30 s (`vercel.json` → `functions` → `api/server.rs` → `maxDuration: 30`;
  the production build accepted it).
- **"Why us" company lookup.** It reads the company's own careers-board
  description (known job-board hosts only), else a Google Search grounded
  Gemini call. Only the company name, careers site and job title are sent.
- **"Your story"** on the Profile page: a user's own background, voice and
  true stories, so drafts sound like them. It's stored encrypted (migration
  014), and only the drafting server reads it.
- **New profile choices:** "Willing to work in the office full-time?" and
  text-message consent. Profiles are JSON, so no migration is needed.
- **Rippling form fixes** (labels, dates, radios, résumé upload) and stricter
  draft checks: drafts with invented numbers or claims are dropped, and
  contact details are never in a draft.
- **Privacy and Autofill pages** describe all of this.

### What's sent to the AI, and what never is

Sent: the job (title, company, description), the questions, the picked
resume's text with name, email, phone, links and address removed, the
profile's education, experience and skills, up to five related saved answers,
and the parts of "Your story" that fit. For Yes/No and dropdown questions,
also work preferences and home city.

Never sent: identity, contact details, work authorization, sponsorship,
self-identification (EEO) answers or pay. Questions about those are never
drafted; the server refuses them even if asked.

The keys live only on the server. The extension never holds one.

---

## 1. Add the keys on Vercel, then redeploy

Vercel → project → **Settings → Environment Variables** → **Production**
(add Preview too if you want preview deploys to draft):

| Name | | |
|---|---|---|
| `GROQ_API_KEY` | **required** (or the Gemini one) | https://console.groq.com → API Keys. Free tier. Tried first. |
| `GEMINI_API_KEY` | recommended | https://aistudio.google.com/apikey. Fallback when Groq is busy, and the only one that can run the web lookup. **Free tier: Google may use what's sent to improve its products** (the Privacy page says so). Turn on Cloud Billing for the key's project to avoid that; that also unlocks Google Search grounding. |
| `DRAFTS_PER_USER_PER_DAY` | optional | Default 40 draft requests per user per day (owners aren't counted). |
| `DRAFTS_PER_DAY` | optional | Default 200 for everyone together. Keep it under the providers' free daily limits. |
| `GROQ_MODEL` | optional | Default `qwen/qwen3.8-27b`. |
| `GEMINI_MODELS` | optional | Comma-separated, best first. Default `gemini-3.1-pro-preview, gemini-3.8-flash, gemini-3-flash-preview, gemini-3.5-flash-lite`. |
| `DRAFTS_WEB_RESEARCH` | optional | `false` turns the company lookup off. Default on. |

Then **redeploy**, because new variables only reach new deployments:
**Deployments** → the latest Production deployment → **⋯ → Redeploy**.

## 2. Run migration 014

GitHub → **Actions → migrate → Run workflow** on `main`:
1. **mode = verify**: nothing changes; it prints the schema.
2. **mode = apply**: runs every file in `migrations/` in order. They're all
   safe to re-run, so already-applied ones do nothing.

014 only adds one table:

```sql
CREATE TABLE IF NOT EXISTS user_stories (
  user_id     UUID        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  story_data  BYTEA       NOT NULL,   -- encrypted by the app, bound to the user id
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

Deleting a user deletes their row. The data export includes it.

## 3. Check

- https://job-two-xi.vercel.app/api/health should show `"draftAnswers": true`
  and `"draftProviders": ["groq"]` (or `["groq","gemini"]`). Right now, before
  the key, it shows `false` and `[]`.
- https://job-two-xi.vercel.app/downloads/extension.json shows `"version": "1.25.0"`.
- The Profile page's "Your story" box loads without "unavailable".
- In the extension, on any Greenhouse, Lever or Ashby application, "Fill this
  page" types drafts under "AI drafts".

Users get extension 1.25.0 through the site's update notice
(Autofill page → the one-line update command).

## If something goes wrong

- **Undo the deploy:** Vercel → Deployments → the previous Production
  deployment (`21038d5`) → **Promote to Production**. The database needs no
  undo: 014 only adds a table.
- **Drafts say "busy" or "took too long":** a free-tier limit was hit. Add the
  other provider, lower `DRAFTS_PER_DAY`, or enable Gemini billing.
- **Drafts say "not available":** neither key is on Production, or the
  deployment predates the keys. Redeploy.
- Server logs show the provider, status and token counts only, never the
  text sent.

---

## Coming next, needs your review first: auto-apply

Branch `feat/auto-apply` (extension 1.26.x) is **not merged**. It lets the
extension fill a Greenhouse, Lever or Ashby application in a background
window. The user reads the full summary on the Queue page and presses Submit,
and only then does the extension submit it, exactly as approved. That
**changes the rule** from "the extension never submits" to "it submits only
what the user approved". The server refuses a submission without that
approval. Before it could go live it needs your OK, **migration 015** applied
before the deploy, and optionally `AUTOAPPLY_PER_DAY` (default 20). Details
are in `docs/agent-apply.md` on that branch.
