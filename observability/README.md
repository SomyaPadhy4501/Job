# Observability: OpenTelemetry + the Grafana dashboard

Every part of the job board sends OpenTelemetry (traces, logs, metrics) to one
place, and one dashboard shows what failed, where in the code, and the trace
that leads to it.

| Part | Service name | What it sends | Code |
|---|---|---|---|
| Rust API (`/api/*`, Vercel) | `jobboard-api` | A trace per request (`GET /api/me/queue/{id}`, status, `ApiError` code); every `tracing::warn!/error!` as a log with file and line; panics with their location; `http.server.request.duration` | `crates/api/src/telemetry.rs` |
| Node API (`/jobs`, `/companies`, `/admin/*`, Vercel) | `jobboard-node-api` | Express and Postgres spans; every `logger.js` line as a log (warnings and errors with file and line); `http.server.request.duration` | `src/telemetry.js` |
| Collectors (GitHub Actions) | `jobboard-collector` | One trace per run (`collection`) with a span per company (`collect greenhouse`), failed fetches marked with their error and stack | `src/services/collect.js` |
| Web app (browser) | logged by `jobboard-api` | Uncaught errors, unhandled rejections, and failed server calls (with the server's trace id) | `web/src/telemetry.js` → `POST /api/telemetry/browser` |

Nothing is exported unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set; without it the
code behaves as before (logs to stderr/stdout only).

## You don't have to set any of this up

The owner's error page works with nothing to set up: **Settings → Usage
(owner only) → Errors**, or `/settings/errors`. The Rust API keeps its 5xx
answers, panics and `tracing::error!` lines (with route, status, error code,
file:line and trace id) and the web app's error reports in the Neon table
`error_log` (migration 027), 30 days. It groups like errors, and a trace id
links a browser report to the server error it hit. Only the owner
(`OWNER_SUBS`) can read it; the server answers 404 to anyone else. Code:
`crates/api/src/errors.rs`, `web/src/pages/Errors.jsx`.

Everything below (Grafana Cloud, the dashboard) is optional extra: latency
charts, Node API and collector traces. Leave the variables unset and nothing
is sent anywhere.

## Production: Grafana Cloud (free, no card)

Owner's call 2026-12-18 (R-D2 exception, like Pinecone): Grafana Cloud's free
tier. At the time of writing it includes 50 GB of logs and 50 GB of traces,
10k metric series and 14 days of retention; check grafana.com/pricing.

1. Sign up at grafana.com (free, no card) and create a stack.
2. In the stack: **Connections → Add new connection → OpenTelemetry (OTLP)**.
   Create a token. The page then shows two values:
   - `OTEL_EXPORTER_OTLP_ENDPOINT`, like `https://otlp-gateway-prod-<region>.grafana.net/otlp`
   - `OTEL_EXPORTER_OTLP_HEADERS`, like `Authorization=Basic%20<base64 of instance id:token>`
3. **Vercel** → project `job` → Settings → Environment Variables: add both,
   for Production (and Preview if you want preview traces), marked Sensitive.
   Redeploy (env changes need a deploy, R-G1).
4. **Collectors (optional):** add the same two as GitHub repository secrets
   (Settings → Secrets and variables → Actions). `collect.yml`, `workday.yml`,
   `workday-wide.yml`, `daily.yml` and `collect-source.yml` pass them to the
   run. Without them the collectors simply don't export. The token can only
   write telemetry, not read anything.
5. **Dashboard:** Grafana → Dashboards → New → Import → upload
   `observability/grafana/jobboard.json`. The three data source pickers at the
   top (Metrics, Logs, Traces) default to the stack's own
   `grafanacloud-*-prom`, `-logs` and `-traces`.
6. If a log line's `trace_id` isn't a clickable link: Connections → Data sources
   → the `-logs` (Loki) source → Derived fields → add: name `trace_id`, type
   *Label*, label `trace_id`, internal link to the `-traces` (Tempo) source.

## Locally

```bash
docker compose up -d lgtm                   # Grafana http://localhost:3000 (admin/admin), OTLP :4318
API_OTLP_ENDPOINT=http://lgtm:4318 docker compose up -d api     # Rust API in Docker
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 npm start     # Node API
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 npm run collect -- --source arbeitnow
```

The `lgtm` service (`grafana/otel-lgtm`) is Grafana with Tempo, Loki and
Prometheus behind one OTLP receiver, and opens on the job board dashboard. Port
3000 or 4318 taken? `LGTM_GRAFANA_PORT=3300 docker compose up -d lgtm` (and
`LGTM_OTLP_PORT`). Running the Rust API on the host instead of Docker:
`OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 cargo run -p api --bin dev`. After editing
`observability/grafana/jobboard.json`, `docker compose restart lgtm` (the
container's Grafana doesn't notice file changes on its own; data survives a
restart, not `docker compose down`).

Don't put the Grafana Cloud values in `.env` unless you want local runs in the
production dashboard (`npm start` reads `.env`).

## Using the dashboard to fix something

1. **Overview** says whether anything is wrong: 5xx count, errors logged,
   collector failures, browser errors, request rate and p95 latency.
2. **Failing routes** names the route, status and `ApiError` code.
   **Where errors happen** groups every error and warning log by the file and
   line that logged it (for example `crates/api/src/error.rs:82` is a database
   error, `crates/api/src/lib.rs:697` the DB health check).
3. **Failed traces**: click a trace id to see the request's spans, the error
   status, the log lines inside it and, for Node, the exception stack.
4. **Collectors**: failed fetches per source, and **Failing companies** with
   the slug and error (a Workday 422 is a blocked tenant, R-F6; 429/303 are
   pacing, R-G6). **Collect runs** opens a whole run with a span per company.
5. **Browser errors**: each line has the page path, the script position and,
   for a failed server call, `browser_trace_id`: paste it into Explore →
   Traces to open the server side of the same request. Users can also quote
   the `x-trace-id` header every API response carries.

## What is never sent (R-A8, R-E10)

Spans carry route *templates* (`/api/me/queue/{id}`), method, status and error
code: no query strings, request or response bodies, user ids, IP addresses,
cookies or tokens. Postgres spans carry statement text with `$1` placeholders,
never values. Log messages are the same ones the code already printed (AI
providers log statuses and token counts, never prompts or answers). Browser
reports carry the page path without its query string or fragment, the error
message and stack, never form values or anything typed. The ingest token lives
only in server env (Vercel, and optionally Actions secrets); the browser posts
to our own `/api/telemetry/browser`, which drops reports past 60 a minute per
instance.

## Cost knobs

- `RUST_LOG` (default `info,sqlx=warn,...`) sets what the Rust API logs and exports.
- Health checks (`/health`) are not traced on the Node side.
- On Vercel both APIs flush after every 5xx and otherwise at most every 10 s,
  so most requests pay nothing for exporting.
