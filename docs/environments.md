# Environments: local, test, production

| | Local | Test | Production |
|---|---|---|---|
| Git branch | any (your checkout) | `dev` | `main` |
| Address | http://localhost:5173 | https://job-git-dev-somyapadhy4501s-projects.vercel.app | https://job-two-xi.vercel.app |
| How it gets there | `docker compose up -d api` + `cd web && npm run dev` | `git push origin dev` (Vercel Preview) | `git push origin main` (R-G1) |
| Banner on the page | blue `LOCAL · dev server`, tab title `[LOCAL]` | amber `TEST SITE · dev branch · real data, read-only`, tab title `[TEST]` | none |
| Database | Docker Postgres on :5433 (`compose.yaml`) | **production's**, read-only | production's |
| Job listings | read from production (`BOARD_API`) | production's, live | live, collected every 3 h |
| Sign-in | Google, or any email (local `dev:` account) | **any email** → a separate `dev:` test account, read-only; no Google | Google only; `dev:` accounts refused |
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

## Signing in on the test site

Google sign-in is deliberately not set up for the test site's address. Instead
the sign-in card offers **any email**: type one and you're in, as a separate
test account (`google_sub` `dev:<email>`, the same email-only sign-in the local
dev server has). It is never the real account with that email, and anyone
typing the same email gets the same test account, so put nothing private in it
(it can't save anything anyway: read-only). Signed in, you see the real board
with real jobs and the account pages empty.

The test site shares production's database, sessions included, so production
refuses every `dev:` account (`auth::session_layer`: a server without
`Config::dev_login` drops their sessions). A cookie from the test site never
works on the real site. `dev_login` is on exactly when `read_only` is, and
`/api/auth/dev-login` answers 404 on any Vercel deploy that isn't read-only.

`dev:` accounts do add rows to production's `users` table (they count toward
`MAX_USERS`); delete them there if they pile up:
`DELETE FROM users WHERE google_sub LIKE 'dev:%';` (cascades to their sessions).

## Day to day

1. Work and test locally as now.
2. When it works, put it on `dev` and push: `git switch dev && git merge <your branch> && git push origin dev`.
   Vercel builds the test site in a few minutes. Share that address with
   anyone who should try it; the amber banner tells them it is the test site.
3. When the test site is right, merge `dev` into `main` and push `main`
   (production). If the change has a migration, apply it to production first
   (R-F1): the test site reads the production database, so it needs the
   migration too.

## Who can open it

Vercel protects Preview addresses with Vercel Authentication by default (only
you). To let other people see the test site, turn that off for Previews in
Project → Settings → Deployment Protection. Each push to `dev` also gets a
one-off address; the fixed branch address above always shows the latest.

## Pointing the extension or the apply agent at the test site

Don't: both save answers and update the queue, which the test site refuses.
Test them against your local dev server.
