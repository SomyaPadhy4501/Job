# Environments: local, test, production

Three places the app runs. Each has its own database, encryption key and file
storage, so nothing done in one can touch another's data.

| | Local | Test | Production |
|---|---|---|---|
| Git branch | any (your checkout) | `dev` | `main` |
| Address | http://localhost:5173 | the `dev` branch address on Vercel (below) | https://job-two-xi.vercel.app |
| How it gets there | `docker compose up -d api` + `cd web && npm run dev` | `git push origin dev` (Vercel builds a Preview) | `git push origin main` (R-G1) |
| Banner on the page | blue `LOCAL · dev server`, tab title `[LOCAL]` | amber `TEST SITE · dev branch`, tab title `[TEST]` | none |
| Database | Docker Postgres on :5433 (`compose.yaml`) | Neon branch `dev`, copied from production, accounts emptied | Neon `main` |
| Job listings | read from production (`BOARD_API`, read-only) | snapshot taken when the Neon branch was made | live, collected every 3 h |
| `DATA_KEYS` | public test key in `compose.yaml` | Vercel **Preview** `DATA_KEYS` (its own) | Vercel **Production** `DATA_KEYS` |
| Resume storage | Docker volume `blobs` | Vercel Preview `S3_*` bucket | Vercel Production storage |
| Sign-in | Google, or the email-only dev sign-in | Google (origin registered, step 4) | Google |
| Collectors, cron, alerts | not run | not run (Vercel runs crons on production only) | GitHub Actions + Vercel cron |
| AI drafts, Gmail, Telegram, Alexa, Pinecone | only if you put keys in `.env` | off (no keys in Preview) | on |

The banner comes from `web/src/components/EnvBanner.jsx`; `web/src/site.js`
decides which environment a build is from what Vercel tells the build
(`VERCEL_ENV`, `VERCEL_GIT_COMMIT_REF`). Production shows nothing.

## Day to day

1. Work and test locally as now.
2. When it works, put it on `dev` and push: `git switch dev && git merge <your branch> && git push origin dev`.
   Vercel builds the test site in about 10 minutes. Share that address with
   anyone who should try it; the amber banner tells them it is the test site.
3. When the test site is right, merge `dev` into `main` and push `main`
   (production). Migrations first, as always (R-F1): run them on dev, then on
   production, before the code that needs them goes out.

Migrations on the test database:

```bash
gh workflow run migrate.yml --ref dev -f target=dev -f mode=apply
```

`target` defaults to `production`, so leaving it out behaves exactly as before.

## One-time setup (owner)

The code side is done on the `dev` branch. These steps are account settings, so
only the owner does them. All are free.

1. **Neon:** in the Neon console, create a branch named `dev` from the
   production branch. Copy its pooled connection string.
2. **GitHub:** add a repository secret `DEV_DATABASE_URL` with that string
   (Settings → Secrets and variables → Actions). It is a database URL like the
   existing `DATABASE_URL`, nothing more (R-E1 still holds). Then empty the real
   users' data out of the copy and bring the schema up to date:
   ```bash
   gh workflow run migrate.yml --ref dev -f target=dev -f mode=scrub-dev
   ```
   ```bash
   gh workflow run migrate.yml --ref dev -f target=dev -f mode=apply
   ```
   `scrub-dev` truncates `users` and everything that hangs off it, plus
   `usage_counters`, `audit_events` and `object_deletions`; jobs stay. Both runs
   refuse to start if `DEV_DATABASE_URL` is missing or equals production's.
3. **Vercel:** add Preview variables for the git branch `dev` only, so they
   override the shared ones there and nowhere else:
   ```bash
   vercel env add DATABASE_URL preview dev
   ```
   ```bash
   vercel env add SITE_URL preview dev
   ```
   `DATABASE_URL` = the Neon `dev` string; `SITE_URL` = the test site address
   (links in messages). Preview already has its own `DATA_KEYS`, `S3_*` and
   `CRON_SECRET`; keep them different from production's (R-E2).
   **Today Preview shares production's `DATABASE_URL`** (one variable for both),
   so until this step every Preview build, `dev` included, reads and writes the
   real database. Redeploy `dev` after adding the variables.
4. **Google sign-in:** in the Google Cloud console, open the OAuth client whose
   ID is `GOOGLE_CLIENT_ID` and add the test site address under Authorized
   JavaScript origins.
5. **Who can open it:** Vercel protects Preview addresses with Vercel
   Authentication by default (only you). To let other people try the test site,
   turn that off for Previews in Project → Settings → Deployment Protection.

The test site address is Vercel's fixed address for the `dev` branch, normally
`job-git-dev-somyapadhy4501s-projects.vercel.app`; the project's Deployments page
shows the exact one after the first push. Each push to `dev` also gets a one-off
address; sign-in works only on the fixed one (it is the one registered in step 4).

## Refreshing the test data

Jobs on the test site are a snapshot. To refresh them, use **Reset from parent**
on the Neon `dev` branch, then run `scrub-dev` and `apply` again (step 2).
Test accounts are lost by a reset; the connection string stays the same.

## Pointing the extension or the apply agent at the test site

Both default to production. The extension's options have a portal address field
(its permissions already cover `*.vercel.app`); the agent reads `portalUrl` from
`~/.jobboard-agent/config.json`. Make the key on the test site, not production:
keys are per environment.
