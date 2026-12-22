# Apify Cloud Runner (Option A — Shared Actor)

Runs `agent/run.js --window <N>` inside an ephemeral Apify container for one user at a time. Each user's run gets only **their** scoped tokens (`isSecret: true`), and their `chrome-profile` + `lessons.json` are stored **AES-256-GCM encrypted** in their own isolated Apify Key-Value store (`jobboard-p-<userKey>`). Nothing runs while idle — the board triggers a run only when that user queues a job, approves a summary, or retries.

## One-time owner deploy

From the **repository root**, run the staging deploy script (uploads only `agent/`, `extension/`, `.actor/`, and `Dockerfile` — never `.env`, `.git`, or `node_modules`):

```bash
npx apify-cli login
node agent/apify/deploy.mjs
```

Or deploy via GitHub integration in Apify Console pointing at this repo with Dockerfile path `agent/apify/Dockerfile` and build context `.`.

## Vercel env vars (never commit these!)

| Env var | Value |
|---|---|
| `APIFY_TOKEN` | Your Apify API token |
| `APIFY_ACTOR_ID` | Your Actor ID (e.g. `username~jobboard-agent`) |
| `APIFY_PORTAL_URL` | Board origin (default: `https://job-two-xi.vercel.app`) |
| `APIFY_WINDOW_MINUTES` | Max minutes per pass (default: `15`) |
| `APIFY_RUNS_PER_DAY` | Per-user daily run cap (default: `30`) |

## Headless or headed

Runs are headless by default (no window, no virtual display), the same mode the
agent uses on a PC. For a debug run, set the Actor input `headless` to `false`:
the run then starts Xvfb and Chromium shows on that virtual display. Nobody can
see that window in Apify, so use it only with the run log open.

## Limits on Apify Free ($5/month)

- $5/month = **25 Compute Units** (1 GB RAM × 1 hour).
- Chromium runs cleanly at **2 GB RAM** → **~12.5 browser-hours/month total across all users**.
- When the $5 credit runs out, Apify pauses runs until next month with zero charges.
- Device-only tailored resumes (`R-J6`) aren't available inside Apify (`tailor: "off"`).
