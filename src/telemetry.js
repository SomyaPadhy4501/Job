'use strict';

// OpenTelemetry for the Node side: the Express API on Vercel (/jobs,
// /companies, /admin/*) and the collectors in GitHub Actions.
//
// - Incoming requests (http + express instrumentation) and Postgres queries
//   (pg instrumentation) become spans; `withSpan` adds our own, such as one per
//   collector fetch, so a failing source shows up with its error.
// - Every logger.js line also becomes an OTel log record tied to the active
//   trace; warnings and errors carry the file and line that logged them.
// - Exported over OTLP/HTTP to OTEL_EXPORTER_OTLP_ENDPOINT with
//   OTEL_EXPORTER_OTLP_HEADERS (Grafana Cloud in production; the `lgtm`
//   service of compose.yaml locally). The Rust API does the same
//   (crates/api/src/telemetry.rs); the dashboard is observability/grafana/.
//
// Without an endpoint none of the SDK is even loaded: tests, local runs and
// cold starts are unchanged and every helper here is a no-op.
//
// init() must run before express and pg are first required (instrumentation
// patches them as they load): it is the first line of api/index.js,
// src/index.js and src/scripts/collect-once.js.

const api = require('@opentelemetry/api');

let state = null; // { traces, logs, metrics, logger, service } once started

function enabled() {
  return state !== null;
}

function init(service) {
  if (state) return true;
  const endpoint = String(process.env.OTEL_EXPORTER_OTLP_ENDPOINT || '').trim();
  if (!endpoint) return false;
  try {
    state = start(service);
    return true;
  } catch (err) {
    console.error(`telemetry: not started (${err.message}); exporting is off`);
    state = null;
    return false;
  }
}

function start(service) {
  // Stable HTTP semantic conventions: the metric is http.server.request.duration
  // in seconds with http.route, the same as the Rust API's, so one dashboard
  // panel covers both.
  if (!process.env.OTEL_SEMCONV_STABILITY_OPT_IN) process.env.OTEL_SEMCONV_STABILITY_OPT_IN = 'http';

  const crypto = require('crypto');
  const { AsyncLocalStorageContextManager } = require('@opentelemetry/context-async-hooks');
  const { W3CTraceContextPropagator } = require('@opentelemetry/core');
  const { resourceFromAttributes } = require('@opentelemetry/resources');
  const { TracerProvider, BatchSpanProcessor } = require('@opentelemetry/sdk-trace');
  const { LoggerProvider, BatchLogRecordProcessor } = require('@opentelemetry/sdk-logs');
  const { MeterProvider, PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto');
  const { OTLPLogExporter } = require('@opentelemetry/exporter-logs-otlp-proto');
  const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-proto');
  const { registerInstrumentations } = require('@opentelemetry/instrumentation');
  const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
  const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');
  const { PgInstrumentation } = require('@opentelemetry/instrumentation-pg');

  const resource = resourceFromAttributes({
    'service.name': service,
    'service.namespace': 'jobboard',
    'service.version': require('../package.json').version,
    // Each warm Vercel instance or Actions run keeps its own counters: without
    // an instance id their series would collide in the metrics store.
    'service.instance.id': crypto.randomUUID(),
    'deployment.environment.name': environment(),
    ...(process.env.GITHUB_WORKFLOW ? { 'cicd.pipeline.name': process.env.GITHUB_WORKFLOW } : {}),
    ...(process.env.GITHUB_RUN_ID ? { 'cicd.pipeline.run.id': process.env.GITHUB_RUN_ID } : {}),
  });
  const timeoutMillis = 5000;

  api.context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  api.propagation.setGlobalPropagator(new W3CTraceContextPropagator());

  const traces = new TracerProvider({
    resource,
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ timeoutMillis }) })],
  });
  api.trace.setGlobalTracerProvider(traces);

  const logs = new LoggerProvider({
    resource,
    processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ timeoutMillis }) })],
  });
  api.logs.setGlobalLoggerProvider(logs);

  const metrics = new MeterProvider({
    resource,
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ timeoutMillis }),
        exportIntervalMillis: 60_000,
      }),
    ],
  });
  api.metrics.setGlobalMeterProvider(metrics);

  registerInstrumentations({
    tracerProvider: traces,
    meterProvider: metrics,
    instrumentations: [
      new HttpInstrumentation({
        // Health checks would be most of the traces and say nothing.
        ignoreIncomingRequestHook: (req) => req.url === '/health',
      }),
      new ExpressInstrumentation(),
      // Statement text only (with $1 placeholders), never the values.
      new PgInstrumentation({ enhancedDatabaseReporting: false }),
    ],
  });

  return { traces, logs, metrics, logger: api.logs.getLogger(service), service };
}

// `production` / `preview` on Vercel, `actions` in GitHub Actions, else `local`.
function environment() {
  if (process.env.VERCEL_ENV) return process.env.VERCEL_ENV;
  if (process.env.GITHUB_ACTIONS) return 'actions';
  return 'local';
}

function tracer() {
  return api.trace.getTracer('jobboard');
}

// Runs fn(span) inside a new span. A throw marks the span as failed with the
// exception (stack included) and is re-thrown. Without telemetry, fn gets a
// do-nothing span.
async function withSpan(name, attributes, fn) {
  if (!state) return fn(api.trace.wrapSpanContext(api.INVALID_SPAN_CONTEXT));
  return tracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      fail(span, err);
      throw err;
    } finally {
      span.end();
    }
  });
}

// Marks a span failed: status ERROR plus an exception event with the stack.
function fail(span, err, message) {
  if (!span || !span.isRecording()) return;
  const e = err instanceof Error ? err : new Error(String(err ?? message ?? 'error'));
  span.recordException(e);
  span.setStatus({ code: api.SpanStatusCode.ERROR, message: message || e.message });
}

// Records an error on whatever span is active (an Express request, a collect).
function recordException(err, message) {
  fail(api.trace.getActiveSpan(), err, message);
}

const SEVERITY = {
  DEBUG: api.SeverityNumber.DEBUG,
  INFO: api.SeverityNumber.INFO,
  WARN: api.SeverityNumber.WARN,
  ERROR: api.SeverityNumber.ERROR,
};

// The file:line in our own code that called logger.js, read off a stack and
// made relative (`src/services/collect.js`). Frames in logger.js, this file,
// node_modules or Node itself are skipped; none left = no location (so no
// absolute path, which could name the machine's user, is ever sent).
function callerLocation(stack) {
  for (const line of String(stack || '').split('\n').slice(1)) {
    const m = line.match(/\(?((?:\/|[A-Za-z]:\\|file:)[^()]*?):(\d+):\d+\)?$/);
    if (!m || /node_modules|^node:/.test(m[1])) continue;
    if (/[\\/](logger|telemetry)\.js$/.test(m[1])) continue;
    const rel = m[1].match(/[\\/]((?:src|api|scraper)[\\/].*)$/);
    if (!rel) continue;
    return { file: rel[1].replace(/\\/g, '/'), line: Number(m[2]) };
  }
  return null;
}

// Flat attributes only: nested values become JSON (cut to 1000 chars).
function attributesOf(meta) {
  const out = {};
  if (!meta || typeof meta !== 'object') return out;
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 1000);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else out[k] = JSON.stringify(v).slice(0, 1000);
  }
  return out;
}

// Called by logger.js for every line. `level` is DEBUG/INFO/WARN/ERROR; the
// event name (`collector.fail`) is both the body and the `event` attribute.
// An ERROR also marks the active span failed.
function emitLog(level, msg, meta) {
  if (!state) return;
  const attributes = { event: msg, ...attributesOf(meta) };
  if (level === 'WARN' || level === 'ERROR') {
    const at = callerLocation(new Error().stack);
    if (at) {
      attributes['code.filepath'] = at.file;
      attributes['code.lineno'] = at.line;
    }
  }
  state.logger.emit({
    severityNumber: SEVERITY[level] ?? api.SeverityNumber.INFO,
    severityText: level,
    body: msg,
    attributes,
  });
  if (level === 'ERROR') {
    const span = api.trace.getActiveSpan();
    if (span && span.isRecording()) {
      span.setStatus({ code: api.SpanStatusCode.ERROR, message: String(meta?.error || msg).slice(0, 300) });
    }
  }
}

// Sends what is buffered. Bounded, and never throws.
async function flush(ms = 3000) {
  if (!state) return;
  const all = Promise.allSettled([
    state.traces.forceFlush(),
    state.logs.forceFlush(),
    state.metrics.forceFlush(),
  ]);
  await Promise.race([all, new Promise((r) => setTimeout(r, ms).unref())]);
}

// For the end of a CLI run (collect-once): flush and stop.
async function shutdown(ms = 5000) {
  if (!state) return;
  const s = state;
  const all = Promise.allSettled([s.traces.shutdown(), s.logs.shutdown(), s.metrics.shutdown()]);
  await Promise.race([all, new Promise((r) => setTimeout(r, ms).unref())]);
}

// Express middleware, first in the app:
// - answers with `x-trace-id`;
// - a 5xx answer logs `http.server_error` with the route template and status
//   (the Rust API logs the same), which the dashboard's failing-route panels
//   count: a log line per failure is exact, where a counter's first increment
//   on a fresh serverless instance is lost;
// - on Vercel, once the response is sent, the function is kept alive until
//   buffered telemetry is exported (waitUntil), so a frozen instance doesn't
//   sit on the last requests' spans: after every 5xx, otherwise at most every
//   10 s.
let lastFlush = Date.now();
function flushAfterResponse(req, res, next) {
  if (!state) return next();
  // The request's trace id, for the web app's error reports and for users to
  // quote (the Rust API sends the same header).
  const ctx = api.trace.getActiveSpan()?.spanContext();
  if (ctx && api.isSpanContextValid(ctx)) res.setHeader('x-trace-id', ctx.traceId);
  res.on('finish', () => {
    if (res.statusCode >= 500) {
      const route = req.route?.path ? `${req.baseUrl || ''}${req.route.path}` : 'unmatched';
      require('./logger').error('http.server_error', {
        http_route: route,
        http_request_method: req.method,
        http_response_status_code: res.statusCode,
      });
    }
    if (!process.env.VERCEL) return;
    const now = Date.now();
    if (res.statusCode < 500 && now - lastFlush < 10_000) return;
    lastFlush = now;
    try {
      require('@vercel/functions').waitUntil(flush());
    } catch {
      // Not inside a Vercel request context: the SDK's timers will send it.
    }
  });
  next();
}

module.exports = {
  init,
  enabled,
  tracer,
  withSpan,
  fail,
  recordException,
  emitLog,
  flush,
  shutdown,
  flushAfterResponse,
  // for tests
  callerLocation,
  attributesOf,
};
