# Each user's own free cloud runner (proposal)

> **Partly built** (2026-12-21, branch `feat/always-on-agent`, agent 1.8.0).
> Third draft: every board user should be able to run the apply agent in a
> free cloud account of their own, in the background, with their PC off.
> Built, hosting-agnostic: steps 1, 2 and 3, step 5's update check and zip
> checksums, and a `--window` mode for platforms that start the runner on a
> schedule (what's built is described normatively in `agent-apply.md`, "When
> the agent looks"). Open: which host (left for later by the user), steps 4
> and 6–9. Items marked **Owner** need Somya's call (R-C10, R-D1, R-D2, R-J4).

## The goal

Today both fillers run on the user's own computer: auto-apply in the extension
in their Chrome, and the apply agent (`agent/run.js`) on their PC. When the PC
is off, the queue stops. The goal: each user can put the agent in a free cloud
account of their own, where it runs around the clock, fills their queued jobs
and sends the ones they approved on their phone. One account and one VM per
user, set up by the user; no shared server and no cost to the board. R-A1
doesn't change: the user approves every summary.

The agent's own browser carries the extension and wakes its auto-apply when the
board counts jobs for it (`agentAutoApplyWake`), so a cloud runner covers both
fillers.

## Which free cloud (checked 2026-12-21)

A filler is a real Chromium with the extension loaded. It needs 1–2 GB of
memory, a disk that keeps the browser profile (job-site sign-ins), and a
process that stays up or starts on a schedule.

| Provider | Free | Fits a browser? | Card at signup | Catch | Verdict |
|---|---|---|---|---|---|
| **Oracle Cloud Always Free** | Arm (A1) VMs up to 2 OCPUs and 12 GB in total, plus 200 GB of disk, for good (halved in mid-2026) | Yes: one VM with 1 OCPU and 6 GB | Yes, an identity check; Always Free isn't charged | Idle VMs reclaimed; A1 often out of capacity in busy regions; datacenter IP | **Recommended** |
| Modal | $30 of credit every month; 5 scheduled functions; volumes | Yes: our own container, run as passes | Sources conflict | A small Python wrapper around the Node agent; the profile on a volume | Best if no card is needed: try a signup |
| Apify | $5 of credit every month (about 25 GB-hours); schedules; Actors run our code | Yes, as short runs | No | Hourly checks would use up the credit, so the board starts it only when there's work (step 1); the profile goes in a key-value store | No-card option for light use |
| Vercel Sandbox, on the user's own Hobby account | 5 active CPU-hours and 420 GB-hours of memory a month; 45-minute sessions; snapshots | Probably (the community runs headless Chrome in it) | No | Needs something to start it. AGENTS.md rule 3 keeps Playwright off the board's Vercel; the user's own account is an **Owner** question | Worth a spike |
| Google Cloud | An e2-micro VM (1 GB) in three US regions; Cloud Run jobs (240,000 vCPU-seconds and 450,000 GiB-seconds a month) with 3 scheduler jobs | e2-micro barely; Cloud Run yes, as passes | Yes | Cloud Run keeps no disk, so the profile is saved to Cloud Storage between passes | Later |
| Northflank Sandbox | Up to about $20 of resources a month; always on; volumes; 2 cron jobs | Memory cap unverified | Yes | Check the memory cap | Worth a check |
| Azure for Students | $100 of credit and B-series hours (1 GiB sizes) | Barely, with swap | No | Students only; time-limited | Students with no card |

Every other option checked, trials included (hosted browsers such as
Browserbase, other clouds, app hosts, dev tools and CI), is in the appendix,
with why it doesn't fit. The big one-time trials (Steel's $30, about 300
browser-hours; Google's $300 for 90 days; Daytona's $200) suit a pilot, not
everyday use.

Recommendation: **Oracle**, one A1 VM per user (1 OCPU, 6 GB, Ubuntu 24.04
Arm). It's the only free tier that is a real always-on Linux machine with room
for Chromium, so the agent runs as it does on a PC once Linux start-up exists
(step 3). Half the free allowance leaves room if Oracle cuts it again. For
users who won't give a card: **Modal** if its free credit needs none (sources
disagree), otherwise **Apify**, both started by the board when there's work
(step 1).

What a user should know about Oracle:

- **The card.** Oracle checks identity with a card at signup and doesn't charge
  for Always Free resources. It's still a card (R-D1): **Owner**.
- **Reclaiming.** Oracle may reclaim an Always Free VM whose 95th-percentile
  CPU, network and memory all stay under 20% for 7 days. An agent that waits
  most of the day can look like that. Users report that upgrading the account
  to Pay As You Go stops it. Oracle's page doesn't say so, but it says Always
  Free resources stay free after an upgrade. With an upgrade, set a budget
  alert at $1. No CPU-burning scripts.
- **Capacity.** A1 is often "out of host capacity" in busy regions. The home
  region is chosen at signup and can't change; retrying at another time often
  works.
- **Bot checks.** A datacenter IP gets more of them. They stop at Needs you
  (R-B4).

## What the owner decides

| # | Question | Recommendation |
|---|---|---|
| D1 | A filler in each user's own cloud (R-J4), on users' own VMs (R-D2) | Yes: the same agent with R-A1 intact. The board runs no server for it, and each VM belongs to its user. |
| D2 | A card for Oracle's identity check (R-D1) | Allow it for users who choose Oracle, since nothing is charged. Azure for Students stays the no-card route. |
| D3 | Tailored resumes on the user's VM (R-J6) | Settled 2026-12-22: tailored resumes are stored on the server, so a VM needs no copy of its own. Its agent lists and downloads them like the PC agent does. |
| D4 | Approval | Unchanged (R-A1): each summary on the Queue page, from the phone. Never in Telegram (R-A9). |
| D5 | Sign-ins with nobody watching | `accounts` on (saved job-site login, Gmail codes). The rest stops at Needs you, saying why; a remote window only if needed (step 6). |

## Step 1: Neon with every user's runner on (blocker)

Neon Free gives the project 100 CU-hours a month and suspends compute after 5
idle minutes. Past the allowance, compute stays suspended until the month
resets, and the board is down for every user. Each runner request reaches Neon
(key lookup, `reap_stopped`, the list) and keeps it up for at least 5 minutes.
Today's runner asks every 2 minutes (`watchIntervalMs`) while the PC is on. A
runner that never sleeps keeps Neon up for good, and one per user makes that
certain. At the 0.25 CU minimum, before collectors and users:

| Runners | Neon awake | CU-hours a month |
|---|---|---|
| One, every 2 min, never sleeping | always | ~180 |
| A dozen or more, each hourly at its own minute | nearly always | up to ~180 |
| Any number, all at the same hourly slots | 5 min an hour | ~15 |
| Any number, all at the same slots every 30 min | 10 min an hour | ~30 |

Fix: **shared slots.** `GET /api/agent/queue` returns `nextPollAt`, the next
slot boundary (hourly by default, set on the server). An idle runner sleeps
until then, plus a few seconds of jitter. One Neon wake serves every runner, so
the idle cost stays flat however many users there are.

- Work costs extra. A runner that finds work keeps going, and after posting a
  summary it watches for the approval for up to 10 minutes (the Telegram ping
  brings the user), then goes back to slots. That's about 10 minutes of Neon
  per job, or about 4 CU-hours per 100 jobs.
- `quietHours` per user (e.g. 00:00–07:00 local) skip slots.
- The extension in the runner's browser polls only while the runner has woken
  it; the browser closes when idle (`idleCloseMs`).
- Runners that don't know `nextPollAt` (older PC agents) keep today's timing.
- The pure choice goes in a `nextPoll()` helper in `agent/lib/`, tested in
  `test/agent-*.test.mjs`; the server side in `crates/api/src/queue.rs`, with
  an integration test in `crates/api/tests/api.rs`.
- Latency: a job queued from the phone starts at the next slot (up to an hour),
  and an approval made after the watch window goes out at the next slot.
- Platforms that start on demand (Modal, Apify, Vercel Sandbox, Cloud Run)
  needn't poll at all: the board starts the user's runner when a job is queued
  or approved. Then neither the platform's free credit nor Neon pays for idle
  checks, and nothing waits for a slot. The board would hold each user's start
  key, encrypted like the Gmail grant: **Owner**.
- Done when: in the pilot, the runners' idle share stays under ~15 CU-hours a
  month on Neon's usage page, plus the work.

## Step 2: the board says when the agent last checked

Settings shows a key's last-used date, but nothing on Queue or Auto-apply says
whether the runner is up. From a phone, a job waiting for a stopped runner
looks like a job in progress. The server already refreshes the agent key's
`last_used_at` every 5 minutes (`AGENT_SEEN_MINUTES`) and reads it
(`db::voice::agent_last_seen`), and with step 1 it knows the slots.

- Add `agent: {seenAt, nextPollAt}` to the user's queue read
  (`crates/api/src/queue.rs`) and one line to `web/src/pages/Queue.jsx` and
  `components/AutoApply.jsx`: "Apply agent: last checked 12:00, next check
  about 13:00", or "Apply agent: not seen since 09:00; its jobs wait". Waiting
  never reads as progress.
- Integration test; web build. No migration.

## Step 3: the agent on a Linux VM

- `agent/startup.js` handles Windows (Startup folder) and macOS (LaunchAgent)
  only. Add Linux: a systemd user unit
  (`~/.config/systemd/user/jobboard-agent.service`, `Restart=on-failure`) and
  `loginctl enable-linger` so it starts without a sign-in.
- `web/public/install-agent.sh` on Ubuntu 24.04 Arm and x64. Chromium needs
  system libraries once (Playwright's `install-deps`): an interactive install
  prints the sudo command, and the cloud setup script (step 4), which runs as
  root, runs it.
- Check the bundled Chromium starts headless with the extension on
  linux-arm64, that `node agent/checks/e2e.mjs` passes there, and that the
  runner stays under ~2 GB on the 6 GB VM.

## Step 4: setup per user, without a terminal (Oracle)

- Auto-apply page: "Run it in your own Oracle Cloud", with the notes above
  (card, home region, capacity, reclaiming) and the steps.
- A setup script (cloud-init) the page shows with a copy button. It creates a
  user for the agent, installs Node and the agent from the board's
  `/downloads/job-board-agent.zip` (checked against a published checksum),
  installs Chromium and its libraries, adds the systemd unit (step 3) and
  pairs. The user pastes it into the instance form's initialization script box
  (Ubuntu 24.04 Arm, `VM.Standard.A1.Flex`, 1 OCPU, 6 GB).
- Pairing: a one-time code in the script (15 minutes, single use), exchanged
  for the agent's keys on first boot, so no long-lived key sits in the VM's
  metadata. Pairing already turns earlier keys off (027). If the code needs
  stored state, add a migration numbered at merge time.
- A "Deploy to Oracle Cloud" button runs the same script: a Terraform stack (a
  network with no inbound rules, the VM, the script) that Oracle's Resource
  Manager opens from a zip URL. The zip has to be on public GitHub or GitLab or
  in Oracle Object Storage, so if this repo is private, a small public repo
  holds only the stack. Nothing secret goes in it; the pairing code is typed
  into the stack form.
- Done when: a new user goes from Oracle signup to "Apply agent: last checked
  …" on the board without opening a terminal.

## Step 5: updates and safety on the VM

- Unattended security upgrades on. The agent checks the board's version daily,
  downloads the new zip, verifies the checksum and restarts between jobs.
- No inbound ports. Reach the VM over Tailscale (free personal plan) or
  Oracle's console connection.
- The agent home is readable by its user only (`chrome-profile` holds
  job-site sessions and logins, R-E10).
- A lost or exposed VM: Settings → Connected apps → Disconnect turns both keys
  off; then terminate the VM with its boot volume.

## Step 6: a remote window for sign-ins (only if Needs you shows it's needed)

Headless runs already stop cleanly: `no_window`, `needs_account` and
`bot_check` become Needs you, saying why. Count them for two weeks first.

If they're frequent: for that one job, run the browser headed on a virtual
display (Xvfb) and show it through noVNC bound to localhost, reachable only on
the user's own Tailscale network (never Funnel, never a public port). The
Telegram message carries that link, and the existing 15-minute "I'll sign in
myself" wait does the rest. The person solves any check themselves (R-A3);
identity-provider sign-ins stay forbidden (R-B6). Test on iOS Safari and
Android Chrome; "apply yourself" stays the fallback.

## Step 7: approving from the phone

- The Queue approval card at 375 px: the whole summary readable, edits usable,
  Submit reachable, nothing wider than the screen.
- Telegram's `prepared` message already links to the Queue page: check it opens
  the item, signed in, on a phone.
- Time the round trip: queued on the phone, summary ready, approved, sent.

## Step 8: two runners at once (only if wanted)

Pairing a machine turns the previous agent keys off, so normally one runner
works a user's queue. Two run at once only if `config.json` is copied to a
second machine (say, the VM and the PC). Then both claim as `pc`,
`db::claims::claim` renews a claim whose `claimed_by` matches, and both fill
the same job: two drafts on the employer's site, the later summary overwriting
the earlier. Sending stays safe: `submitting` is only allowed from `approved`,
and the second runner's move is refused (403), which stops it. `runner.lock`
only covers one machine.

Fix: a random runner id made once per machine (kept in the agent home, not in
`config.json`), sent as `X-Agent-Runner`. A migration adds
`apply_queue.claimed_runner`; number it at merge time, because 027 is already
used twice (`027_agent_pairings` here, `027_error_log` on `somya`). `claim`
renews only for the same runner; summary and status moves on an item another
runner holds answer 409. `claimed_by` stays `pc`, so 021's check is untouched,
and calls without the header behave as today. Tests:
`two_runners_never_hold_one_item`, `an_agent_without_a_runner_id_claims_as_before`.
Apply the migration before deploying (R-F1).

## Step 9: prove it

New `scripts/sandbox/` cases (fake employers only, R-A4):

| Case | Expected |
|---|---|
| Runner in an arm64 Linux container, headless, own home; the user queues and approves through the API only | Filled, approved, sent once with the approved values and the user's edit |
| Three users' runners, all idle | All ask at the same slot; nothing between slots |
| A summary posted | The runner watches up to 10 minutes; an approval inside that is sent at once, a later one at the next slot |
| The runner restarts (systemd) | Expired claims free the job; work resumes |
| Runner killed during `submitting` | `needs_you` with "may have gone through"; never resent (R-A6) |
| Sign-in needed, `accounts` off | Needs you, saying why; nothing sent |
| An auto-apply job queued | The runner's extension takes it (`agentAutoApplyWake`) |
| (step 8) A second runner with a copied config | Never holds the same item; 409 logged |

Plus `node --test test/agent-*.test.mjs test/extension-*.test.js test/extension-*.test.mjs`,
`node agent/checks/e2e.mjs` and the Rust tests (R-H1).

Then a pilot: two or three users on their own Oracle VMs for two weeks, jobs
queued and approved from phones, each confirmation checked by email, Neon usage
checked daily, plus the VM's memory, any idle notice from Oracle and how often
bot checks stop a job.

## The fill loop from the specs (built 2026-12-21, agent 1.9.0; fixed from a live run in 1.9.1)

The cloud spec's "five feedback loops" and harness, taken where they add to
what the agent already did (three ways of pressing Next, retyping refused date
boxes, the 3-try stuck-page helper, `agentCheck` before every send):

| Spec idea | Now | Where |
|---|---|---|
| Did the value persist? Re-observe, try once more | Built: boxes read back 2 s after the fill; an answer the site changed is typed again once, a second change stops before Next naming the box (`drift`); a page's format of the same answer isn't a change. Search-and-pick boxes are read as the extension reads them, by their tag, never by their search box (1.9.1, after Verizon's Country Phone Code stopped every 1.9.0 run) | `lib/loop.js` `drifted`, `pickBox`, chrome.js `holdValues`, `values`; e2e 26 |
| Re-observe before asking | Built (1.9.1): a question the fill left open is looked at again once after 2 s, before the AI helper or the user is asked (Workday draws a signed-in return's saved answers late); every refill keeps the first fill's labels | chrome.js `fillPages`, `keepLabels`; e2e 27 |
| Résumé parser rewrites a date | Covered by the read-back above | e2e 22, 23 |
| Next stays on the same step: read the error, repair one issue | Built: marked fields are refilled and their answers retyped once before the AI helper | `repairable`, e2e 24 |
| Budgets per page and in total; pause on no progress | Built: 12 tries a page, 15 minutes a fill, a page seen a third time = `no_progress` | `Progress`, e2e 25 |
| Fixture manifest with injected faults, permitted submit count 0, scorecard | Built for six faults (22–27; 26 and 27 copy the live Verizon run); prints "faults handled n/n, sends 0" | `agent/checks/e2e.mjs` |
| Persisted counters and checkpoints across restarts | Not taken: a stopped fill restarts from your profile and saved answers (the spec's "rebuild from confirmed data"), and a send re-checks every approved step | — |
| Offline improvement from redacted traces | Partly: the stopped page's layout is saved (`pages/<site>.html`, values removed) and the `loop` line in agent.log counts tries and repairs; turning them into fixtures stays by hand | — |
| A model proposes mappings, the harness validates | Already there: the stuck-page helper's steps pass `usable()`; model output never becomes a selector, URL or Submit | `lib/assist.js`, `lib/navigation.js` |

## Other options (earlier drafts)

- **A machine of the user's that stays on** (an old laptop, a mini PC, a
  Raspberry Pi): no owner call and a home IP, but most users have no such
  machine or don't want one running.
- **The PC sleeps and wakes itself** for short passes (S3 sleep, Task Scheduler
  wake timers): no owner call, but it's still the user's PC, and Modern
  Standby laptops often ignore wake timers.
- **An Android phone fills the page** (Firefox for Android with a
  Mozilla-signed build of the extension): the user has to be on the page, and
  iPhone has no route.

Steps 1, 2, 3 and 7 serve these as well.

## Order and size

| Step | Touches | Size | Needed for | Status |
|---|---|---|---|---|
| 1 Shared slots | `crates/api` queue read, agent | S–M | any runner that stays on (blocker) | **Built**: `queue::next_poll_at`, `AGENT_POLL_SLOT_MINUTES`, `agent/lib/poll.js` (+ `approvalWatchMs`, `quietHours`, `--window`). The board-starts-the-runner variant is open (**Owner**) |
| 2 Agent status | `crates/api`, `web` | S | using it from a phone | **Built**: `agent` in `GET /api/me/queue`, `web/src/agent-status.js` on Queue and Auto-apply |
| 3 Linux VM | `agent/startup.js`, `install-agent.sh`, README | S | the cloud runner | **Built**: systemd user service (`agent/lib/service.js`), installer prints or installs Chromium's libraries, says where to open Connect on a headless box. Checked on linux-x64 in Docker; arm64 not run |
| 4 Per-user setup | `web` Auto-apply page, setup script, pairing code, stack | M | users setting it up themselves | Open (pairing code already exists: `pairing.rs`, 027) |
| 5 Updates, safety | agent, setup script, README | S | before other users rely on it | **Built**: daily check and `autoUpdate` (`agent/lib/updates.js`), `sha256` in `agent.json`/`extension.json`, checked by both installers. VM hardening is for step 4 |
| 6 Remote window | agent, VM setup | M | only if Needs you demands it | Open |
| 7 Phone approval | `web` (likely CSS only) | S | using it from a phone | Open |
| 8 Runner id | migration, `crates/db`, `crates/api`, agent | M | two runners only | Open |
| 9 Sandbox proof, pilot | `scripts/sandbox`, docs | M | before calling it done | Unit and API tests in; sandbox cases and pilot open |

Steps 1, 2, 3 and 7 help any runner and need no owner call. Steps 4–6 wait for
D1–D3. As each step lands: `agent-apply.md`, `agent/README.md`, folder
contexts, CODEX §4.8, a HANDOFF Done entry and version bumps (R-G3, R-G8).

## Where this comes from

Two outside specs (Single-Host-Auto-Apply.md and Cloud-Auto-Apply.md, December
2026) proposed a cloud auto-apply worker. Neither was written against this
repository (the single-host one says it was unavailable). Their safety
engineering is sound, and most of it is already built here under other names:

| Spec idea | Here already | Take it? |
|---|---|---|
| Durable Postgres queue, one row per user and opening, append-only events | `apply_queue` (007, 015), `apply_events` | Built |
| Leases that expire, a reaper | claims (021, `db::claims`, 20 min), `reap_stopped`, stuck `filling`/`submitting` turn to `needs_you` | Built |
| Reserve before the click | `approved → submitting` is a compare-and-set; `db::queue::claim_next` does it under `FOR UPDATE SKIP LOCKED`; `submitted` only when the approved hash is the stored summary's | Built |
| Uncertain result, never retried | R-A6 (2-minute confirmation wait, "may have gone through") | Built |
| Ask once for a missing answer, free the slot | `needs_you` + questions, NeedsForm, Telegram Answer buttons, answer bank, requeue | Built |
| Adapters, Workday first | `extension/apply-flows.js`, `autofill-adapters.js`, `autofill-fields.js` (~3,000 rules), R-I4 | Built, well past the specs |
| "Connect this employer" | `accounts` + saved job-site login + Gmail codes (R-E10, R-J10), `lessons.js` | Built |
| Optional model for unknown labels | answer matching, the Pinecone answer index, the stuck-page helper | Built |
| Synthetic employers, several users, race tests | `scripts/sandbox/` (62/62), `agent/checks/e2e.mjs` | Built |
| Budget the database's idle compute | Runners that never sleep break it | **Step 1** |
| An Oracle Always Free VM | One per user, set up by the user | **This plan**; **Owner**: the card (R-D1), a cloud filler (R-J4) |
| noVNC for sign-ins | Over the user's own Tailscale only | Step 6, only if needed |
| Python worker, new tables, new adapters | | No: a rewrite of the extension's fill engine and a second queue |
| Submit without approving the summary | Removed 2026-12-10 (`mode: submit`, `minScore`) | No (R-A1). Approval moves to the phone instead |
| One cloud browser for every user | | No: one box holding every user's job-site sessions (R-E10). Each user runs their own |

The single-host spec's Oracle figures are right: in mid-2026 (InfoQ dates it
15 June) Oracle halved the A1 allowance to 1,500 OCPU-hours and 9,000 GB-hours
a month (2 OCPUs, 12 GB). An earlier draft of this plan said otherwise.
Oracle's signup asks for a credit card for identity verification.

## Appendix: every free host checked (2026-12-21)

Read from each provider's own pages on 2026-12-21; "?" means it couldn't be
confirmed. "For this agent" asks whether it can run Chromium with the
extension, keep the browser profile, and work in the background for free, with
each user on their own account.

**Hosted browsers.** The agent drives a remote Chrome, so its own code still
needs somewhere to run (Kernel can host it as an app).

| Service | Free / trial | Card | For this agent |
|---|---|---|---|
| Browserbase | 1 browser-hour a month; $20 a month buys 100 h | ? | Extensions and saved contexts, but an hour is about 4–12 jobs |
| Steel | $30 once (about 300 browser-hours) | No | A big trial; 15-minute sessions; extensions and profiles ? |
| Hyperbrowser | 5,000 credits (about 50 h); whether monthly ? | ? | Extensions and saved profiles; one session at a time |
| Kernel | $5 of credit a month | ? | One extension on free, saved profiles, runs our code as an app; limits ? |
| Browserless | 1,000 units a month (about 8 h) | No | No: 2-minute sessions on free |
| Anchor Browser | "5 credits" a month | ? | The credit unit is unclear |
| Browser Use Cloud | $1 once (about 16 h) | ? | A tiny trial |
| Airtop | 1,000 credits, plus 10,000 once; a 7-day trial | ? | Their agent API |
| Notte | $10 once | No | 15-minute sessions |
| Bright Data Browser API | 5,000 credits a month (about 1 GB of traffic) | For verification | Built for unblocking scrapers |
| ZenRows Scraping Browser | 14-day trial (reported) | ? | Trial |
| Scrapeless | Sign-up trial | ? | Trial |
| Lightpanda Cloud | Free plan | ? | No: not Chromium, so no extension |
| Cloudflare Browser Run | 10 browser-minutes a day | No | No: 1–2 jobs a day |
| AWS AgentCore Browser | Nothing beyond AWS credits | Yes | Paid |
| Skyvern Cloud | 14-day trial | ? | Runs their agent, not ours |
| BrowserStack, LambdaTest, Sauce Labs | About 60–100 minutes (reported) | ? | No: test clouds with clean sessions |

**Platforms that run our code.**

| Service | Free / trial | Card | For this agent |
|---|---|---|---|
| Modal | $30 a month; 5 scheduled functions; volumes | Sources conflict | Yes, as passes; the best monthly credit found |
| Apify | $5 a month (about 25 GB-hours); schedules | No | Yes, for light use; blocked, not billed, when spent |
| Vercel Sandbox (Hobby) | 5 active CPU-hours and 420 GB-hours a month; 45-minute sessions | No | Probably; needs a trigger |
| Google Cloud Run jobs | 240,000 vCPU-seconds and 450,000 GiB-seconds a month; 3 scheduler jobs | Yes | Yes, as passes; the profile in Cloud Storage |
| Azure Container Apps | 180,000 vCPU-seconds and 360,000 GiB-seconds a month | Yes | As passes; no easy disk |
| IBM Code Engine | 100,000 vCPU-seconds and 200,000 GB-seconds a month | ? | As passes; no disk |
| AWS Lambda | 400,000 GB-seconds a month | Yes | 15-minute cap; a container image |
| E2B | $100 once | No (some were asked for $5) | Trial; 1-hour sessions |
| Daytona | $200 once | No | Trial |
| Blaxel | Up to $200 once; cron included | ? | Trial |
| CodeSandbox SDK | Build-plan hours (sources conflict) | ? | ? |
| Morph Cloud | Free tier (300 MCU) | ? | ? |
| Runloop, Beam | Trial credits (amounts conflict) | ? | ? |
| Cloudflare Containers | Needs Workers Paid ($5 a month) | Yes | Not free |
| RunPod | None | | Not free |
| Deno Deploy, Vercel Functions | 768 MB; 300 seconds | No | No Chromium, or too short (and rule 3) |

**App hosts.**

| Service | Free / trial | Card | For this agent |
|---|---|---|---|
| Northflank Sandbox | About $20 of resources a month; always on; volumes; 2 cron jobs | Yes | Maybe; memory cap ? |
| Railway | $5 once for 30 days (up to 1 GB); then 0.5 GB | No | Trial only |
| Zeabur | Free plan; sleeps | No | Memory ? |
| Sevalla | $20 for a month | Yes | Trial |
| Clever Cloud | Trial credits | No | Trial |
| Back4app Containers | A free tier, details unclear | ? | ? |
| Render | 512 MB; sleeps after 15 minutes; no disk | No | No |
| Fly.io | About $1 free; more needs a card | Yes | Not free |
| Koyeb | Free plan withdrawn for new users (Feb 2026) | | No |
| Heroku | No free plan (students: $13 a month for 24 months) | Yes | No: 512 MB, no disk |
| Hugging Face Spaces | Docker Spaces now need PRO | | No |
| Replit | Free plan closed to new users (Nov 2026) | | No |
| Lightning AI | A free CPU Studio that restarts every 4 hours | Phone | No: restarts; a dev tool |
| PythonAnywhere | Free plans reach allow-listed sites only | | No |
| Alwaysdata | 256 MB | Yes | No |
| Qovery, Coolify | Bring your own servers | | Not hosting |

**Clouds and VPS.**

| Provider | Always free | Trial | Card | For this agent |
|---|---|---|---|---|
| Oracle Cloud | A1 Arm: 2 OCPUs, 12 GB, 200 GB of disk; 2 AMD micro VMs (1 GB) | ? | Yes (identity) | **Yes** |
| Google Cloud | e2-micro (1 GB) in three US regions | $300 for 90 days | Yes | The micro is too small; the trial lasts 90 days |
| AWS | A few services | $100, plus up to $100 more; the free plan ends at 6 months | May ask | 6 months |
| Azure | B-series hours for 12 months (1 GiB sizes) | $200 for 30 days | Yes | 1 GiB, 12 months |
| Azure for Students | | $100 | No | Students only |
| IBM Cloud | Lite; Code Engine quota | $200 for 30 days | ? | 30 days |
| Alibaba Cloud | | ECS 1 vCPU / 1 GB for a year (new accounts) | ? | 1 GB |
| Tencent Cloud | | Lighthouse for 3 months (2 vCPU / 2 GB ?) | ? | Trial |
| Huawei Cloud | | ECS 1 vCPU / 2 GiB for a year; the offer ends 2026-12-31 | ? | Ends in days |
| DigitalOcean | | $5 (docs); $200 for 60 days on promo pages | Yes | Trial |
| Akamai (Linode) | | $100 for 60 days | Yes | Trial |
| Vultr | | Varies (reported $300 for 30 days) | Yes | Trial |
| OVHcloud | | €200 (1 month or 90 days; sources conflict) | Yes | Trial |
| Civo | | $250 for 1 month | Yes | Trial |
| Kamatera | | Up to $100 for 30 days | Yes | Trial |
| Scaleway | | €100, businesses only | Yes | Trial |
| UpCloud | | €10 for 7 days | ? | Trial |
| Exoscale | | €20 | Yes | Trial |
| Hetzner | | None; 2 vCPU / 4 GB is €5.99 a month | Yes | Cheapest paid |
| Contabo | | None; 3 vCPU / 8 GB is about €5 a month | | Cheap paid |

Student packs: the GitHub Student Developer Pack lists Azure credit and
Heroku's $13 a month; AWS and Google give credits through schools.

**Dev boxes, CI and notebooks.** None fit: their terms or session limits rule
out a background bot.

| Service | Free | Why not |
|---|---|---|
| GitHub Codespaces | 120 hours a month | Terms forbid use unrelated to developing the project |
| GitHub Actions | 2,000 minutes a month | The same terms; secrets never go in Actions (rule 4) |
| Google Cloud Shell | 50 hours a week | Interactive use only |
| AWS CloudShell, Azure Cloud Shell | Free with an account | End without keyboard input; Azure's is "not a general purpose computing platform" |
| GitLab CI/CD | 400 minutes a month | CI only; a card for shared runners |
| CircleCI | 30,000 credits a month (about 6,000 minutes) | Meant for building software (terms not checked); no saved profile |
| Azure Pipelines, Semaphore, Buildkite, Bitbucket, Travis | 1,800 minutes; $15 of credit; 2,000 vCPU-minutes; 50 minutes; none | As for CircleCI |
| Google Colab | Free runtimes | Bars remote control and bypassing the notebook UI |
| Kaggle | ? | Not confirmed |
| SageMaker Studio Lab | Closed to new users (2026-07-30) | |
| Paperspace Gradient, Deepnote, Saturn Cloud | Free notebook hours | Auto-stop; notebooks |
| Databricks Free Edition | Serverless | Outbound internet is limited |
| Gitpod (Ona) | Free plan removed | |

## Sources (checked 2026-12-21)

- Neon Free plan: https://neon.com/docs/introduction/free-plan and
  https://neon.com/faqs/free-plan-limits-and-quotas
- Oracle Always Free resources (A1 allowance, idle reclamation): https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm
- Oracle's June 2026 A1 cut: https://www.infoq.com/news/2026/07/oracle-cloud-free-tier-limits/
- Oracle Free Tier signup (card for identity verification): https://docs.oracle.com/iaas/Content/FreeTier/freetier.htm
- Deploy to Oracle Cloud button: https://docs.oracle.com/iaas/Content/ResourceManager/Tasks/deploybutton.htm
- Google Cloud free features (e2-micro): https://docs.cloud.google.com/free
- Cloud Run pricing (jobs free tier): https://cloud.google.com/run/pricing
- Cloud Scheduler pricing: https://cloud.google.com/scheduler/pricing
- Azure for Students: https://azure.microsoft.com/en-us/pricing/offers/ms-azr-0170p/
- AWS Free Tier FAQs: https://aws.amazon.com/free/faqs/
- Hugging Face Spaces (CPU Basic, sleep, storage): https://huggingface.co/docs/hub/en/spaces-overview and
  https://huggingface.co/docs/hub/spaces-storage
- Hugging Face CPU Basic reports from new accounts: https://discuss.huggingface.co/t/free-cpu-basic-quota-is-0-on-new-account/180764
- A browser-automation Space flagged as abusive: https://discuss.huggingface.co/t/space-bitguy07-browser-automation-studio-incorrectly-flagged-as-abusive-request-review/177390
- GitHub terms for Actions: https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features
- Cloudflare Browser Run limits: https://developers.cloudflare.com/browser-run/limits/
- Browserbase plans: https://docs.browserbase.com/account/billing/plans
- Firefox for Android, self-distributed extensions: https://extensionworkshop.com/documentation/publish/install-self-distributed/
- Appendix, hosted browsers: https://www.browserbase.com/pricing, https://steel.dev/pricing,
  https://www.hyperbrowser.ai/pricing, https://www.kernel.sh/docs/info/pricing,
  https://www.browserless.io/pricing
- Appendix, platforms: https://modal.com/pricing, https://apify.com/pricing,
  https://vercel.com/docs/sandbox/pricing, https://northflank.com/pricing,
  https://e2b.dev/pricing, https://www.daytona.io/pricing
- Appendix, app hosts: https://render.com/docs/free,
  https://docs.railway.com/reference/pricing/free-trial, https://docs.fly.io/about/pricing,
  https://www.koyeb.com/pricing, https://docs.replit.com/billing/deployment-pricing
- Appendix, clouds: https://azure.microsoft.com/en-us/free/, https://www.ibm.com/cloud/free,
  https://activity.huaweicloud.com/intl/en-us/free_packages/,
  https://docs.digitalocean.com/platform/billing/signup-credit/,
  https://www.akamai.com/lp/free-credit-100, https://www.civo.com/docs/faq,
  https://www.hetzner.com/cloud/cost-optimized
- Appendix, dev tools: https://docs.cloud.google.com/shell/docs/limitations,
  https://research.google.com/colaboratory/faq.html, https://circleci.com/pricing,
  https://learn.microsoft.com/en-us/azure/cloud-shell/faq-troubleshooting
