# context.md — observability/grafana/
> READ THIS FIRST before reading or editing any file in this folder. Added 2026-12-18.

## Purpose
The Grafana dashboard for the job board ("Job board: errors and traces", uid `jobboard-overview`) and the provisioning file that loads it into the local `lgtm` container.

## How it fits
- Imported by hand into Grafana Cloud (`../README.md`); mounted read-only by the `lgtm` service in `/compose.yaml`.
- Queries the three stores the OTLP data lands in, picked by the dashboard variables `prom`, `loki`, `tempo`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `jobboard.json` | The dashboard: Overview stats, Requests (rate, p95, slowest/failing routes), Errors (file:line table, failed traces, error logs), Collectors (failures and jobs per source, failing companies, runs), Browser errors | uid `jobboard-overview` | Edit in Grafana, then export ("Export for sharing externally" off) and replace this file |
| `provisioning.yaml` | Grafana file provider for the local container | path `/otel-lgtm/grafana/conf/provisioning/dashboards/jobboard` | Not used by Grafana Cloud |

## Subfolders
none

## Rules & gotchas
- Names the queries depend on: metric `http_server_request_duration_seconds_*` with `job="jobboard/<service>"`; Loki label `service_name` and structured metadata `severity_text`, `event`, `code_filepath`, `code_lineno`, `http_route`, `http_response_status_code`, `error_code`, `source`, `slug`, `error`, `count`, `browser_*`; Tempo `resource.service.namespace="jobboard"`. Renaming a log event or field in `crates/api/src/telemetry.rs`, `src/telemetry.js`, `src/services/collect.js` or `src/logger.js` callers breaks a panel.
- 5xx panels count `event="http.server_error"` log lines, not the duration histogram: a counter's first increment on a fresh serverless instance is invisible to `increase()`.

## Change safely
Local stack (`../README.md`), generate a few requests, a 5xx and a collector failure, and check every panel shows data.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
