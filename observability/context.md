# context.md — observability/
> READ THIS FIRST before reading or editing any file in this folder. Added 2026-12-18.

## Purpose
Everything about watching the running app: the setup guide for OpenTelemetry
(Grafana Cloud in production, the `lgtm` container locally) and the Grafana
dashboard. The instrumentation itself lives with the code it watches:
`crates/api/src/telemetry.rs` (Rust API), `src/telemetry.js` (Node API +
collectors), `web/src/telemetry.js` (browser errors).

## How it fits
- **Nothing here is required.** The owner's built-in error page (`/settings/errors`, `crates/api/src/errors.rs`, table `error_log`) works with no setup; OTLP/Grafana is optional extra.
- Data flows over OTLP/HTTP to `OTEL_EXPORTER_OTLP_ENDPOINT` (+ `OTEL_EXPORTER_OTLP_HEADERS`): Vercel env for both APIs, optional GitHub secrets for the collectors. Unset = nothing exported.
- `compose.yaml` service `lgtm` mounts `grafana/jobboard.json` and `grafana/provisioning.yaml` so local Grafana opens on the dashboard.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `README.md` | What each part sends, Grafana Cloud setup (env, secrets, dashboard import), local stack, how to use the dashboard to find a fault, what is never sent | n/a | Keep the service names and env names in step with the three telemetry modules |

## Subfolders
- `grafana/` -> `grafana/context.md` (dashboard JSON + local provisioning)

## Rules & gotchas
- R-D2: Grafana Cloud is an owner-approved exception (2026-12-18), free tier, no card. Don't add another telemetry vendor or a self-hosted collector/VM.
- R-A8/R-E10: telemetry never carries bodies, query strings, user ids, IPs, tokens or form values; route templates only. Any new attribute must meet that.
- The ingest token is a secret: Vercel env (Sensitive) and optionally Actions secrets; never in the web bundle or git.

## Change safely
`docker compose up -d lgtm` then run either API with `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` (README "Locally"); open Grafana and check every panel has data.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
