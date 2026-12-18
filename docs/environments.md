# Environments: local, test, production

| | Local | Test | Production |
|---|---|---|---|
| Git branch | any (your checkout) | `dev` | `main` |
| Address | http://localhost:5173 | https://job-git-dev-somyapadhy4501s-projects.vercel.app | https://job-two-xi.vercel.app |
| How it gets there | `docker compose up -d api` + `cd web && npm run dev` | `git push origin dev` (Vercel Preview) | `git push origin main` (R-G1) |
| Banner on the page | blue `LOCAL · dev server`, tab title `[LOCAL]` | amber `TEST SITE · dev branch · real data, read-only`, tab title `[TEST]` | none |
| Database | Docker Postgres on :5433 (`compose.yaml`) | **production's**, read-only | production's |
| Job listings | read from production (`BOARD_API`) | production's, live | live, collected every 3 h |
| Accounts | your local test accounts, everything works | sign in and look; **no changes** | everything works |
| Collectors, cron, alerts | not run | not run (Vercel runs crons on production only) | GitHub Actions + Vercel cron |

The banner comes from `web/src/components/EnvBanner.jsx`; `web/src/site.js`
decides which environment a build is from what Vercel tells the build
(`VERCEL_ENV`, `VERCEL_GIT_COMMIT_REF`). Production shows nothing.

## Why the test site is read-only

The test site uses the real database, so it shows the real jobs with no setup.
But Vercel gives Preview deployments their own encryption key (`DATA_KEYS`) and
their own file bucket. Anything the test site saved for an account (profile,
answers, resumes) would be encrypted with the wrong key or stored in the wrong
bucket, and production could no longer read it. And code on `dev` is not
finished code.

So every Vercel deployment that isn't production refuses changes:

- **Rust API** (`/api/*`, `crates/api/src/http.rs` `read_only`): only GET, HEAD
  and OPTIONS get through, plus signing in and out. Every `/api/cron/*` route is
  refused, whatever its method. A refused request gets 403 with a message saying
  this is the test site. `/api/health` and `/api/auth/config` report
  `readOnly: true`.
- **Node API** (`/jobs`, `/admin/*`, `api/index.js`): only GET, HEAD and
  OPTIONS, so `/admin/ingest` and `/admin/collect` are refused.
- Local dev and production are unaffected (`VERCEL_ENV` is unset locally and
  `production` on the real site).

`READ_ONLY=0` or `READ_ONLY=1` in the environment overrides this in both. Don't
set `READ_ONLY=0` on a preview while it shares production's database and has
its own keys.

What you can try on the test site: the board, filters, job pages, any page
that only shows things, and sign-in. Pages that show your encrypted data (profile,
answers, resumes) may fail there: the test site's key can't open production's
data. Anything that saves: test it locally.

## Day to day

1. Work and test locally as now.
2. When it works, put it on `dev` and push: `git switch dev && git merge <your branch> && git push origin dev`.
   Vercel builds the test site in a few minutes. Share that address with
   anyone who should try it; the amber banner tells them it is the test site.
3. When the test site is right, merge `dev` into `main` and push `main`
   (production). If the change has a migration, apply it to production first
   (R-F1): the test site reads the production database, so it needs the
   migration too.

## One-time setup (owner, optional)

None is needed for the board. Two settings make it nicer:

1. **Google sign-in on the test site:** in the Google Cloud console, open the
   OAuth client whose ID is `GOOGLE_CLIENT_ID` and add
   `https://job-git-dev-somyapadhy4501s-projects.vercel.app` under Authorized
   JavaScript origins. Without it, the test site shows the landing page only.
2. **Who can open it:** Vercel protects Preview addresses with Vercel
   Authentication by default (only you). To let other people try the test site,
   turn that off for Previews in Project → Settings → Deployment Protection.

Each push to `dev` also gets a one-off address; sign-in works only on the fixed
branch address above (the one registered with Google).

## Pointing the extension or the apply agent at the test site

Don't: both save answers and update the queue, which the test site refuses.
Test them against your local dev server.
