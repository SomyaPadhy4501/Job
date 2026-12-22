# Going live with AI drafts

What's left to do so AI-drafted answers work on the live site
(https://job-two-xi.vercel.app). It covers the `feat/ai-answer-drafts` work
(extension 1.25.0): AI drafts for open questions, the company lookup, "Your
story", the in-office and text-message profile choices, and Rippling fixes.

**Auto-apply is not part of this.** It's still on its own branch,
`feat/auto-apply`. See "Not included" at the end.

## Where things stand (2026-12-06)

| | |
|---|---|
| Merged into `main` and pushed | **Done.** GitHub `main` = `e27c832`: the old `main` (`21038d5`) plus the 2 AI-drafts commits. |
| Deployed to the live site | **Done.** Vercel's production deployment succeeded, and the live site serves extension `1.25.0`. |
| Checks on that commit | GitHub CI passed, and Vercel's build passed (including the new `functions` / `maxDuration: 30` setting in `vercel.json`). |
| `GROQ_API_KEY` on Vercel | **Not set yet.** `/api/health` says `"draftAnswers": false, "draftProviders": []`. **Step 2 below.** |
| Database migration 014 | **Not applied yet.** **Step 3 below.** |

## The steps, in order

Steps 1 and 4 are done (the push happened on 2026-12-06). What's left: 2, 3,
5, 6, 7 and 8.

### 1. Tell Somya (if you haven't)

Somya owns the repository, the Vercel project and the database. Pushing
`main` changes the live site for everyone. Also mention that the extension now
drafts answers with AI: open questions, plus Yes/No questions the profile
settles.

### 2. Add the keys on Vercel

Vercel → the project behind `job-two-xi.vercel.app` → **Settings → Environment
Variables**. Add them for **Production** (and **Preview** if you want preview
deploys to draft too).

| Name | Needed? | What it is |
|---|---|---|
| `GROQ_API_KEY` | **Yes** (or the Gemini key below) | Free key from https://console.groq.com → API Keys. Tried first. |
| `GEMINI_API_KEY` | Optional, recommended | Fallback when Groq is busy or slow, and the only one that can do the web lookup for "why us" questions. Key from https://aistudio.google.com/apikey. On the free tier Google may use what's sent to improve its products (the Privacy page says so). Turning on billing for the key's project avoids that. |
| `GROQ_MODEL` | Optional | Default `qwen/qwen3.8-27b`. |
| `GEMINI_MODELS` | Optional | Comma-separated, best first. Default: `gemini-3.1-pro-preview, gemini-3.8-flash, gemini-3-flash-preview, gemini-3.5-flash-lite`. |
| `DRAFTS_PER_USER_PER_DAY` | Optional | Draft requests per person per day. Default 40 (owners aren't counted). |
| `DRAFTS_PER_DAY` | Optional | Draft requests for everyone together per day. Default 200. Keep it under your Groq/Gemini free-tier daily limits. |
| `DRAFTS_WEB_RESEARCH` | Optional | `false` turns off the company lookup. Default on. The Google Search part only works with a billed Gemini key; without one it uses the company's careers board. |

Without `GROQ_API_KEY` and `GEMINI_API_KEY`, the site still works. The
extension just says AI drafts aren't available.

**Then redeploy**, because a new variable only reaches new deployments:
Vercel → **Deployments** → the newest Production deployment → **⋯ →
Redeploy**.

Never paste a key into chat, a commit or a file in the repository. Only into
Vercel (live) or your local `.env` (local).

### 3. Apply database migration 014

It creates the `user_stories` table for "Your story" on the Profile page.
It's additive and safe to run on the current live code.

GitHub → the repository → **Actions → migrate → Run workflow**:
1. Run it with **mode = verify** first. Nothing changes; it prints the schema.
2. Then run it with **mode = apply**. It runs every file in `migrations/` in order.
   They're all written to be safe to re-run, so already-applied ones do nothing.
3. Check the log ends without errors (`=== applying migrations/014_user_stories.sql ===`).

The workflow uses the repository's `DATABASE_URL` secret (Somya's Neon
database). Run it on the `main` branch (the default).

> Until 014 is applied, the live code still works: AI drafts run without a
> story, and the "Your story" box says it's unavailable.

### 4. Push `main` (done)

Pushed on 2026-12-06 (`21038d5..e27c832`), and Vercel's production deployment
succeeded.

### 5. Check the live site

1. Open https://job-two-xi.vercel.app/api/health. You should see
   `"draftAnswers": true` and `"draftProviders": ["groq"]`
   (or `["groq","gemini"]` if you added both keys).
2. Open https://job-two-xi.vercel.app/downloads/extension.json. It should
   show `"version": "1.25.0"`.
3. On the live **Profile** page, the "Your story" box should load without an
   error. If it says it's unavailable, migration 014 isn't applied yet.
4. The **Privacy** page mentions AI drafts (Groq, then Gemini).

### 6. Your own extension

Your Chrome loads the extension straight from the repository folder
(`Desktop\Job\extension`). That's the `feat/auto-apply` checkout, version
1.26.x, pointed at your **local** site for testing. To use it with the live
site:

1. Open the extension → **Settings** (gear) → set the portal address back to
   `https://job-two-xi.vercel.app`.
2. On the live site's **Autofill** page, create a token, paste it into the
   extension, and click **Connect**.
3. In the extension's Settings, keep **Draft open questions with AI** ticked.
4. Optional: untick **Run auto-apply in this browser**. The live site has no
   auto-apply yet, so it would only ask the live site for jobs it doesn't have.
   That's harmless, just pointless.

To test locally again later, set the portal address back to
`http://localhost:5173` and connect a local token.

The live site's update command (`irm https://job-two-xi.vercel.app/update-extension.ps1 | iex`)
**skips** a copy loaded from a git checkout on purpose, so it won't touch your
repository folder.

### 7. Your live account data

Your local profile, resumes and answers are only on your computer. The live
site has its own account. On the live **Profile** page, fill in the new parts:
- **Your story** (optional, but it makes AI drafts sound like you)
- "Willing to work in the office full-time?"
- Text-message consent

Make sure your resumes are uploaded there too.

### 8. Try it on a real application

Open a Greenhouse, Lever or Ashby job you actually want, open the extension
tab, pick a resume, and click **Fill this page**. Open questions should appear
under **AI drafts**, with a **Redraft** button. The extension never submits
anything: read every draft and submit yourself.

### 9. Everyone else using the live site

They get extension 1.25.0 through the update notice on the site (Autofill
page → the one-line update command), or by re-downloading it from the
Autofill page.

## If something goes wrong

- **Undo the deploy:** Vercel → Deployments → the previous Production
  deployment → **Promote to Production**. That's instant, and the database
  doesn't need undoing: 014 only adds a table.
- **Drafts say "busy" or "took too long":** a free-tier limit was hit. Add the
  other provider's key, lower `DRAFTS_PER_DAY`, or turn on billing for the
  Gemini key.
- **Drafts say "not available":** no `GROQ_API_KEY` or `GEMINI_API_KEY` on
  Production, or the deployment predates adding them. Redeploy after adding.

## Not included: auto-apply

`feat/auto-apply` (extension 1.26.x) is separate and not merged. Before it
can go live it needs:
- its own merge into `main` and a review (it changes the rule from "the
  extension never submits" to "it submits only what you approved", so
  Somya should agree)
- **migration 015** (`015_auto_apply.sql`) applied **before** deploying it
- optionally `AUTOAPPLY_PER_DAY` on Vercel (default 20)
