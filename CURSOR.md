# CURSOR.md: the work plan and the rules

This file tells an AI coding assistant (Cursor or any other) **exactly** what
to do in this repo, in what order, how to check each step, and when to stop
and ask. It assumes the assistant knows nothing about the project.

- Project background: `HANDOFF.md` (long; read section "Current state" first).
- This file wins over your own ideas. If something here looks wrong, **stop
  and ask the owner**; don't improvise.

---

## 0. How to work (read this first, every session)

1. **One task at a time.** Pick the next unchecked task in §5, in order. Do
   not start a second task until the first is committed and verified.
2. **Read before you write.** Open every file the task names, top to bottom,
   before changing anything. Match the code around you.
3. **Smallest change that does the job.** No refactors, renames, reformatting
   of untouched lines, new libraries or "while I'm here" fixes.
4. **Run the checks** in §3 before you start (they must be green) and after
   every step that says **CHECK**. If a check that was green turns red, undo
   your last change and try again. Never commit with a red check.
5. **Stop and ask the owner** (write the question in chat, do nothing else)
   when:
   - a step needs a login, a password, a credit card, or a click in Google
     Cloud / Vercel / GitHub settings (the owner does those),
   - the code you find doesn't match what this file describes,
   - a test fails and you don't understand why after one honest attempt,
   - you'd need to delete, rename or move a file not named in the task,
   - the change would send user data anywhere new.
6. **Say what you did, truthfully.** At the end of a task, list: files
   changed, checks run with their results, and anything you couldn't verify.
   Never write "tested" for something you didn't run.

### Never do these (no exceptions, even if asked mid-task)

- Never submit a real job application, in tests or by hand. The one exception
  (owner's call, 2026-12-09) is the apply agent in `agent/`, when every rule in
  `agent/lib/rules.js` passes, its mode is `submit` and the owner approved the
  run in chat, or the owner ticked "Submit it for me" in that job's form on
  the Queue page (owner's call, 2026-12-09; safety checks still apply). Tests submit only to fake pages (`agent/checks/e2e.mjs`).
- Never commit secrets: `.env`, tokens, API keys, OAuth client **secrets**,
  `*.pem`. The Gmail OAuth **client ID** is fine to commit (it's public).
- Never change `"key"` in `extension/manifest.json` (it fixes the extension
  ID, which the Gmail redirect URI and everyone's installed copy depend on).
- Never send email content, codes, Gmail tokens, resume text or profile data
  to the project's API or database. The Gmail feature runs only in the
  browser.
- Never add a Gmail write scope (`gmail.modify`, `gmail.send`, …).
- Never `git push --force`, rewrite history, or delete branches.
- Never commit `web/public/update-extension.ps1` unless you're doing task T3.
- Never run loops or scripts that hit `https://job-two-xi.vercel.app` faster
  than once every 30 seconds (Vercel's firewall will block the owner's IP and
  every extension call will get 403 for a while).
- Never install global tools or change system settings.

---

## 1. Project map (what lives where)

| Path | What it is | Language |
|---|---|---|
| `extension/` | Chrome extension (Manifest V3, no build step). Autofill for job forms, Gmail codes, job capture. | Plain JS |
| `extension/manifest.json` | Version, permissions, content scripts. **Bump `version` on every extension change.** | JSON |
| `web/` | The website (React + Vite). Pages in `web/src/pages/`, styles in `web/src/styles.css` + `web/src/account.css`. | JSX/CSS |
| `crates/` | Rust API (`/api/*`): accounts, resumes, profile, autofill endpoints. | Rust |
| `src/`, `scraper/` | Node job API and job collectors. Don't touch unless a task says so. | Node |
| `test/` | Node tests (`node:test`). Extension tests are `test/extension-*.test.js`. | JS |
| `HANDOFF.md` | Long project notes. Add a "Done" note when you finish a task. | Markdown |

Live site: `https://job-two-xi.vercel.app`. Deploys automatically from
`main` (takes about 10–13 minutes).

---

## 2. The extension in 60 seconds

- `background.js` is the service worker. It loads, via `importScripts`:
  `schedule.js`, `application-pages.js`, `config.js`, `gmail.js`,
  `autofill-api.js`, `updates.js`.
- Worker modules are IIFEs that set one global, for example
  `self.AutofillGmail = { … }`.
- Content scripts (`autofill*.js`, `autofill-codes.js`, `autofill-login.js`)
  run on job sites. They talk to the worker **only** with:
  ```js
  const r = await chrome.runtime.sendMessage({ type: 'autofill:<name>', ...params });
  // r is { ok: true, data } or { ok: false, error: 'message for the user' }
  ```
  and `autofill-api.js` routes each `type`.
- Content-script UI lives in a **closed shadow root** with inline styles.
- Colors: accent `#0a65cc`, dark accent `#0851a3`, text `#18191c`,
  border `#d5d9df`, light accent background `#e7f0fa`.

---

## 3. Checks (run these; they must be green)

Run from the repo root (`C:\Users\aryan\Desktop\Job`). Node is v26.

| Check | Command | Green means |
|---|---|---|
| Extension unit tests | `node --test test/extension-*.test.js` | Last lines show `ℹ fail 0` |
| Extension live check (slow, ~3 min, needs internet) | `node test/extension-autofill-live.cjs --live` | Ends with `Code boxes noticed: ok`, no `Error` |
| Manifest is valid JSON | `node -e "const m=require('./extension/manifest.json');console.log(m.version, !!m.key)"` | Prints the version and `true` |
| Web build | `cd web && npx vite build` | Ends with `✓ built in` |
| Rust tests (only if you touched `crates/`) | `docker compose run --rm cargo test --workspace` | Every `test result: ok.` |
| Rust format + lint (only if you touched `crates/`) | `docker compose run --rm --entrypoint sh cargo -c "rustup component add rustfmt clippy && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings"` | No `Diff in` lines, no `warning:` / `error:` |

Notes:
- Line-ending warnings (`LF will be replaced by CRLF`) are normal on this
  Windows machine. Ignore them.
- CI on GitHub runs `cargo fmt --check`. Unformatted Rust fails the build
  even if the code works, so always run the Rust format check.
- If the live check can't reach a job site (network), say so; don't mark it
  green.

---

## 4. Shipping a finished task (do all of it, in order)

1. All checks in §3 that apply are green.
2. If you changed anything in `extension/`: bump `"version"` in
   `extension/manifest.json` by one patch (`1.17.1` → `1.17.2`).
3. `git status` and `git diff`: only the files the task names are changed.
   If anything else changed, undo it (`git checkout -- <file>`).
4. Stage only those files by name: `git add <file> <file>` (never
   `git add -A` / `git add .`).
5. Commit with a conventional message, a body listing the changes, and this
   last line:
   ```
   Co-Authored-By: <your assistant's name> <noreply@example.com>
   ```
   Types: `feat(extension):`, `fix(extension):`, `feat(web):`,
   `fix(api):`, `test:`, `docs:`, `style(api):`.
6. Push `main` first, then the branch (the owner works without PRs):
   ```bash
   git push origin HEAD:main
   git push origin HEAD
   ```
7. Verify the deploy, **at most once every 30 seconds**:
   - `gh api repos/SomyaPadhy4501/Job/commits/<sha>/status --jq '.statuses[] | "\(.context) \(.state)"'`
     until `Vercel success`.
   - Extension change: `https://job-two-xi.vercel.app/downloads/extension.json`
     shows the new version.
   - `gh run list --limit 4` shows `ci` and (for Rust) `rust` as `success`.
     If one fails, read it with `gh run view <id> --log-failed`, fix, and
     ship the fix the same way.
8. Add 2–5 lines under a new **"Done <date>"** heading near the top of
   `HANDOFF.md` and ship that too (it can go in the same commit).

---

## 5. Task list (do them in this order)

Legend: **[OWNER]** = only the owner can do it (logins, settings, money).
**[AI]** = the assistant does it. **CHECK** = run the named check now.

### T1. Gmail codes: switch the finished feature on  ★ top priority

**Goal:** when Greenhouse or Workday emails a code or a verify link during an
application, the extension reads that one email (read-only), fills the code
or opens the link. The user never opens their inbox.

**Already built and unit-tested (don't rewrite):**

| File | Role |
|---|---|
| `extension/config.js` | `self.JOB_CONFIG.gmailClientId`. Empty string = feature hidden and off. |
| `extension/gmail.js` | Worker: OAuth (`chrome.identity.launchWebAuthFlow`, implicit flow, scope `gmail.readonly`), token in `chrome.storage.session`, silent re-auth (`prompt=none`), `recent(site, tenant)` (job site's own mail, last 15 min), `pickCode()`, `openVerifyLink()`, `disconnect()` (revokes). Global `self.AutofillGmail`. |
| `extension/autofill-codes.js` | Content script on Workday + Greenhouse: notices code boxes and "verify your email" screens, polls the worker every 5 s for 3 min, fills the code, never presses submit. |
| `extension/autofill-api.js` | Routes `autofill:gmailStatus`, `gmailConnect`, `gmailDisconnect` and the code requests. |
| `extension/popup.html` / `popup.js` | "Codes from Gmail" card (`#gmailCard`), hidden while the client ID is empty. |
| `test/extension-gmail.test.js` | Fake `chrome` + fake Gmail API tests. |

#### T1.1 [OWNER] Google Cloud setup (about 10 minutes)

Use a **new, separate Google Cloud project** for Gmail, not the existing
"Job Board" project (`job-board-515704`). `gmail.readonly` is a *restricted*
scope; keeping it in its own project means the site's Google sign-in consent
screen can still be published later without Google's restricted-scope review.

1. console.cloud.google.com → project picker → **New project** → name
   `Job Board Gmail`.
2. **APIs & Services → Library** → search "Gmail API" → **Enable**.
3. **APIs & Services → OAuth consent screen** → User type **External** →
   app name `Job Board Gmail`, support email = owner's email.
   - **Scopes** → Add → `https://www.googleapis.com/auth/gmail.readonly`.
   - **Test users** → add the owner's Gmail (and up to 99 friends).
   - Leave publishing status on **Testing**. Don't publish.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**. (Not "Chrome extension": that
     type doesn't work with `launchWebAuthFlow`.)
   - Name: `Job Board extension`.
   - **Authorized redirect URIs** → add exactly:
     `https://deleknoaeibijjmfngfobapnpbekhcel.chromiumapp.org/`
     (trailing slash included).
   - Create. Copy the **Client ID** (ends with `.apps.googleusercontent.com`).
     Ignore the client secret; it's never used.
5. Give the Client ID to the assistant.

> Limit to know: in Testing mode only listed test users (max 100) can connect.
> Going public with this scope needs Google verification plus a paid security
> assessment (CASA). The owner refuses paid services, so **don't** plan for
> public Gmail access.

#### T1.2 [AI] Put in the client ID

1. Edit `extension/config.js`. Change only the empty string:
   ```js
   self.JOB_CONFIG = Object.freeze({
     gmailClientId: '<CLIENT ID FROM T1.1>',
   });
   ```
   It must end with `.apps.googleusercontent.com`. If it doesn't, **stop and
   ask**.
2. Bump `"version"` in `extension/manifest.json` by one patch.
3. **CHECK**: extension unit tests, manifest check.

#### T1.3 [OWNER + AI] Connect it

1. [AI] Tell the owner to run the updater (or reload the unpacked extension
   on `chrome://extensions`).
2. [OWNER] Open the extension popup → **Codes from Gmail** → **Connect Gmail**
   → pick the account → **Allow**.
3. Expected: the card says `Connected: <email>`.
   - "Gmail isn’t set up in this copy" → the client ID didn't load: the
     extension wasn't reloaded, or `config.js` has a typo.
   - Google error `redirect_uri_mismatch` → the redirect URI in T1.1 step 4
     is wrong (check the trailing slash and the ID).
   - Google error `access_denied` / "app not verified" → the account isn't a
     test user (T1.1 step 3).
   - Fix and retry. Don't change code for these; they're setup problems.

#### T1.4 [OWNER + AI] Check against real emails

These were only tested against fake emails. Check each with a real one:

| Assumption in `gmail.js` | How to check | If it's wrong |
|---|---|---|
| Workday mail is from `<tenant>@myworkday.com`, where tenant is the `xxx` in `xxx.wd5.myworkdayjobs.com` | Owner forwards nothing; just open a real Workday email and read the From line. | Widen the check in `recent()` **for that exact pattern only**, plus a unit test with that sender. |
| Greenhouse mail is from `@greenhouse.io` or `@greenhouse-mail.io` | Same, for a Greenhouse security-code email. | Add the real domain to the `from:` query in `recent()`, plus a test. |
| Workday verify link path/query matches `/verif|activat|confirm/` and is on the same tenant | Look at the link in a real "verify your account" email (hover it). | Adjust the regex in `openVerifyLink()` to match the real one, plus a test. |
| Code = first code-shaped word (4–10 letters/digits, at least one digit) within 80 chars after "code", "passcode", "PIN", "one-time" | Real Greenhouse code email (8 characters). | Add the real email text (replace names and emails with fakes) as a test case in `test/extension-gmail.test.js` **first**, see it fail, then fix `pickCode()`. |

Safe live test: start a real application, stop at the code or verify step,
let the extension fill it. **Don't submit.**

**CHECK** after any code change: extension unit tests, then the live check.

**T1 is done when** (copy into your final message and tick honestly):
- [ ] Popup shows `Connected: <email>`; Disconnect clears it.
- [ ] A real Greenhouse security code was filled into the page (not submitted).
- [ ] A real Workday verify link was opened in the background and the account verified.
- [ ] Every real-email surprise is a unit test, and all tests pass.
- [ ] Shipped per §4; `extension.json` shows the new version; CI green.

---

### T2. [AI] Gmail polish (small, after T1)

Files: `extension/autofill-codes.js`, `extension/gmail.js`,
`test/extension-gmail.test.js`.

1. In `autofill-codes.js`, the status note's inline CSS (in `say()`) uses old
   colors. Change only these values: `#1a1d26` → `#18191c`, `#e6e8ee` →
   `#d5d9df`, `#d4d7e0` → `#aeb5be`.
2. When silent re-auth fails (`token()` → `authorize(false, …)` throws), the
   page keeps polling for 3 minutes. Make the first such error stop the
   polling and show: `Reconnect Gmail in the extension popup to fill codes.`
   Add a unit test that a rejected silent sign-in produces that message once.
3. **CHECK** unit tests, live check. Bump the version. Ship.

---

### T3. [AI] Updater restarts old browsers by itself (finish or drop)

`web/public/update-extension.ps1` has an **uncommitted** change: after
copying new files, for copies older than 1.16 (which can't reload
themselves) it offers to restart the browser, closing only the browser
process for that profile and reopening it with `--restore-last-session`.
`JOB_BOARD_RESTART=1` restarts without asking, `0` never restarts.

1. Read the whole script and `git diff web/public/update-extension.ps1`.
2. Test it **only in a sandbox**, never on the owner's real browser:
   - Copy `extension/` to a temp folder, set its manifest version to
     `1.15.0`.
   - Start Playwright's Chromium
     (`%LOCALAPPDATA%\ms-playwright\chromium-*\chrome-win64\chrome.exe`) with
     `--user-data-dir=<temp>\profile --load-extension=<temp>\ext --no-first-run about:blank`.
   - Wait until `<temp>\profile\Default\Preferences` mentions the extension
     (poll every second, up to 60 s).
   - Run the script with `JOB_BOARD_PROFILES=<temp>\profile` and
     `JOB_BOARD_RESTART=1`.
   - Expect: the copy's manifest is now the site's version, the old process
     is gone, and a new main process runs with the same `--user-data-dir`
     and `--restore-last-session`. Kill it after.
3. If it works: commit it, plus the same behavior in
   `web/public/update-extension.sh` (macOS, `osascript` quit + `open -a … --args --restore-last-session`; ask the owner to test that one, since this machine is Windows).
4. If it doesn't work after one honest fix attempt: `git checkout -- web/public/update-extension.ps1`
   (drop it) and tell the owner.

---

### T4. [AI] Rank resumes by their names (resumes no longer have tags)

The Resumes page no longer offers tags. Users name resumes ("ML Engineer",
"Backend SWE"). `crates/accounts/src/rank.rs` `rank()` scores role families
from title + tags (+10 specific, +3 SWE), +5 per **tag** word found in the
job title, +1 default. Title words get no word bonus, so two resumes in the
same family tie.

1. In `rank()`, apply the same +5 word bonus to each word of the resume
   **title** that's at least 3 letters and not a stopword (`resume`, `cv`,
   `the`, `and`, `for`, `engineer`, `software`, `developer`, `new`, `grad`),
   when it appears in the job title. Keep the tag bonus as is (old resumes
   still have tags).
2. Add unit tests in `rank.rs`'s test module: "Backend SWE" beats "Frontend
   SWE" for "Backend Engineer, Payments"; a default resume still wins a tie.
3. **CHECK** Rust tests, Rust format + lint. Ship.

---

### T5. [AI] Small web fixes

1. **Profile Save button enabled before any edit** (accounts saved before the
   `board` field existed). In `web/src/pages/Profile.jsx`, `dirty` compares
   `draft` (which adds `BOARD_EMPTY` defaults) with `data.profile` (no
   `board`). Compare against `{ ...data.profile, board: { ...BOARD_EMPTY, ...data.profile.board } }`
   instead.
2. **Welcome step 1 repeats the "Resumes" heading** (`web/src/pages/Welcome.jsx`
   embeds the whole Resumes page). Export the `UploadCard` and list from
   `Resumes.jsx` as a `ResumesBody` component without the page heading, and
   use that in Welcome.
3. **CHECK** web build. Open `http://localhost:5173/profile` and `/welcome`
   with `npm --prefix web run dev` (needs the local API:
   `docker compose up -d api`) and look. Ship.

---

### T6. [OWNER] Production smoke tests (the assistant can guide)

Never done on the live site:
- Upload a resume, download it, delete it; check the file is gone from the
  Backblaze bucket `jobboard-resumes-7k3q9x`.
- Vercel → Project `job` → Settings → Cron Jobs → run `/api/cron/cleanup`
  once; it should succeed.
- Share listings end to end: extension option "Share job listings I browse"
  on, open a careers page (for example Tesla's), check the jobs appear on the
  board within a collection cycle.
- Workday on a real tenant: sign-in via the extension's job-site password,
  and the "My Experience" step (school, month/year boxes). If Workday ignores
  the scripted Sign In press, the panel already says "Click Sign In".

Write what passed and failed in `HANDOFF.md`.

---

### T7. [OWNER] Account and security chores

- Move `C:\Users\aryan\job-board-secrets-BACKUP.txt` into a password manager,
  then delete the file.
- Turn on 2FA for Vercel (and GitHub, Google if not already).
- Decide, then set in Vercel env vars: `OWNER_SUBS` (owner's Google sub, for
  the usage panel), `MAX_USERS`, `SHARING_OPEN`, `SIGNUP_ALLOWLIST`.
- When opening sign-ups: publish the **Job Board** (sign-in) consent screen
  (not the Gmail one).
- Before opening sign-ups: check Backblaze **Caps & Alerts** (free tier: 10
  GB and daily call caps) and Neon's compute hours (Free: 100/month).
- Optional: rotate `DATA_KEYS` (`1:<old>,2:<new>`) and the Backblaze key,
  since both were once visible on screen during setup.

---

### T8. [AI, after owner says yes] Repo cleanup

- Delete the abandoned worktree `.claude/worktrees/priceless-leakey-117b83`
  (holds an old `extension-autofill/` draft). Ask first; then
  `git worktree remove --force .claude/worktrees/priceless-leakey-117b83`.
- Don't delete anything else without asking.

---

### Not doing (owner decisions; don't propose these)

- Porting the Node job API/collectors to Rust (dropped 2026-11-24).
- Anything needing a credit card or a paid plan (Chrome Web Store fee,
  Google Places API, Vercel Pro IP bypass, CASA assessment).
- A clearer extension message for Vercel's 403 challenge (owner said leave it).
- Saving drafts or unsaved edits in the database (they stay in the browser).

---

## 6. Code style (match this exactly)

### All code

- Comments explain **why**, in one or two plain lines above the block:
  ```js
  // Workday mail comes from <tenant>@myworkday.com: only this company's.
  ```
  Not: `// loop over messages` (that's what, not why).
- User-facing text: short, plain, tells the user what to do next. Curly
  apostrophes in UI strings (`isn’t`, `can’t`). No small print, no jargon
  ("token", "OAuth" only where the user must handle one).
  - Good: `Connect Gmail in the extension popup to read codes automatically.`
  - Bad: `Error: OAuth2 token acquisition failed (prompt=none).`
- If two answers could fit, fill nothing and leave it for the user. Never
  guess sponsorship, qualifications or EEO answers.
- Keep functions small and named for what they return (`recent`, `pickCode`).

### Extension JS

- `'use strict';` first, then a header comment: what the file does, where it
  runs (worker / content script), and its privacy limits.
- Worker module shape:
  ```js
  'use strict';

  // What this is and why.
  (() => {
    const SOMETHING = 'value';

    async function doThing() {
      // ...
    }

    self.ModuleName = { doThing };
  })();
  ```
- Content script guard against double loading:
  ```js
  if (globalThis.__jobCodes) return;
  globalThis.__jobCodes = true;
  ```
- Errors thrown from the worker are **sentences for the user**; the page shows
  `err.message` as is.
- Only trust real clicks: `if (!e.isTrusted) return;`.
- Storage: secrets and tokens in `chrome.storage.session`; preferences in
  `chrome.storage.local`; never `chrome.storage.sync` for personal data.
- Formatting: 2 spaces, single quotes, semicolons, trailing commas in
  multi-line literals, `const` unless reassigned, lines ≤ ~120 characters.
- No new dependencies, no bundler, no TypeScript.

### Tests

- `node:test` + `node:assert/strict`. Fake `chrome` and `fetch`, as in
  `test/extension-gmail.test.js`. Never call real Google or job sites from
  unit tests.
- Test names say the behavior: `'codes: only this company, recent mail, the requested shape, each email once'`.
- Bug fix = a failing test first, then the fix.

### Web (React)

- Function components, hooks, `@tanstack/react-query` for server data
  (`usePrivateQuery`, `useMutation` + `api()` from `web/src/account.js`).
- Use the CSS tokens (`var(--accent)`, `var(--border)`, …), never new hex
  colors in components.
- One short sentence per note. Cards use `className="card section"` with a
  `section-head` header (see `Section` in `Profile.jsx`).

### Rust

- `cargo fmt` formatting, zero clippy warnings, errors through `ApiError`,
  user data encrypted with the keyring (see `put_history` in
  `crates/api/src/resumes.rs` for a small, complete example: parse id →
  load → validate → encrypt → store → return JSON).
- Every new endpoint gets an integration test in `crates/api/tests/api.rs`
  (see `each_resume_keeps_its_own_history_for_the_extension`).

---

## 7. Known pitfalls (read when something odd happens)

| Symptom | Cause | Fix |
|---|---|---|
| Every extension call fails with 403, header `X-Vercel-Mitigated: challenge` | Vercel's automatic DDoS mitigation challenged this IP after a burst of requests | Wait 5–30 minutes, or switch networks. Hobby plan can't add an IP bypass. Don't loop requests at the site. |
| `rust` GitHub check fails at "Format" | Unformatted Rust | Run the Rust format command in §3 (it formats too), commit as `style(api): cargo fmt …`. |
| `cargo` not found / link errors on Windows | No MSVC on this machine | Use the Docker commands in §3. |
| `rustfmt` / `clippy` "not installed" in Docker | The image lacks them | Use the `--entrypoint sh` command in §3 (it installs them first). |
| Extension change not visible in Chrome | Chrome runs the old copy | Reload on `chrome://extensions`, or run the updater. |
| Live site still old after push | Deploy takes ~10–13 min | Check the Vercel commit status (§4 step 7). |
| Node tests about `better-sqlite3` fail on Node 26 | No prebuilt module | Only the job-collector tests need it; for those see HANDOFF "How to test locally". Extension tests don't. |
| `/logo.svg` (or any file) returns HTML | Old deploy still live (SPA fallback) | Wait for the deploy. |

---

## 8. Final message template (end of every task)

```
Task: T<n> <name>
Changed: <files>
Checks: unit <pass/fail + counts>, live <pass/fail/not run + why>, web build <…>, rust <…>
Shipped: <commit sha> → main and branch; Vercel <state>; CI <state>
Not verified: <anything you couldn't check, and why>
Needs the owner: <questions or [OWNER] steps, if any>
```
