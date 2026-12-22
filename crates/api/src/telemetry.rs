//! OpenTelemetry for the `/api/*` function.
//!
//! - Every request is a trace: one server span named `<METHOD> <route>`, with
//!   the status and, for errors, the `ApiError` code (`error.type`).
//! - Every `tracing` event (`tracing::warn!`, `error!`, ...) is also an OTel log
//!   record tied to that trace, carrying the file and line it came from, so a
//!   failure can be followed from the dashboard to the code.
//! - `http.server.request.duration` (a histogram) feeds the rate, error and
//!   latency panels of the dashboard (`observability/grafana/`).
//! - The web app's own errors arrive at `POST /api/telemetry/browser` and are
//!   logged the same way (target `browser`).
//!
//! Errors are also kept in Postgres for the owner's error page, with nothing
//! to set up (`errors.rs`): `trace_request` captures each request's error
//! events and 5xx, and `browser` stores the web app's reports.
//!
//! Everything goes over OTLP/HTTP to `OTEL_EXPORTER_OTLP_ENDPOINT` with
//! `OTEL_EXPORTER_OTLP_HEADERS` (Grafana Cloud in production, the `lgtm`
//! service of compose.yaml locally). Without an endpoint nothing is exported
//! and events still print to stderr, as `eprintln!` did before.
//!
//! Privacy (R-A8, R-E10): spans carry the route *template*
//! (`/api/me/queue/{id}`), method, status and error code only: no query string,
//! body, user id, IP address, cookie or token. Log messages are the ones that
//! already went to stderr; providers log statuses and counts, never prompts.

use std::any::Any;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::{MatchedPath, Request, State};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use opentelemetry::KeyValue;
use opentelemetry::metrics::{Histogram, MeterProvider};
use opentelemetry::propagation::TextMapPropagator;
use opentelemetry::trace::{Status, TraceContextExt, TraceId, TracerProvider};
use opentelemetry_appender_tracing::layer::OpenTelemetryTracingBridge;
use opentelemetry_http::{HeaderExtractor, HttpClient, HttpError};
use opentelemetry_otlp::{
    LogExporter, MetricExporter, SpanExporter, WithExportConfig, WithHttpConfig,
};
use opentelemetry_sdk::Resource;
use opentelemetry_sdk::logs::SdkLoggerProvider;
use opentelemetry_sdk::metrics::{PeriodicReader, SdkMeterProvider};
use opentelemetry_sdk::propagation::TraceContextPropagator;
use opentelemetry_sdk::trace::SdkTracerProvider;
use serde::Deserialize;
use tracing::Instrument;
use tracing_opentelemetry::OpenTelemetrySpanExt;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::{EnvFilter, Layer};

use crate::AppState;
use crate::error::{ApiError, ApiResult};
use crate::errors::{self, NewError};
use crate::http::JsonBody;

/// What is logged when `RUST_LOG` is unset. Library chatter stays out.
const DEFAULT_FILTER: &str = "info,sqlx=warn,hyper=warn,h2=warn,rustls=warn,tower=warn";
/// Always off, whatever `RUST_LOG` says, so exporting never logs itself.
const QUIET_EXPORTER: [&str; 3] = [
    "opentelemetry=off",
    "opentelemetry_sdk=off",
    "opentelemetry_otlp=off",
];

/// One export may take this long before it is dropped.
const EXPORT_TIMEOUT: Duration = Duration::from_secs(3);
/// On Vercel the function may be frozen as soon as a response is sent, so
/// buffered telemetry is flushed before answering: always after a 5xx, and
/// otherwise at most this often (one request in a while pays ~100 ms).
const FLUSH_EVERY: Duration = Duration::from_secs(10);
/// A flush never holds a response longer than this.
const FLUSH_WAIT: Duration = Duration::from_millis(2500);

/// The response header that gives a request's trace id, so a user (or the web
/// app's error report) can point at the exact trace.
pub const TRACE_HEADER: &str = "x-trace-id";

/// Set on error responses by `ApiError::into_response`; read here for the
/// span's `error.type` and the metrics.
#[derive(Clone, Copy, Debug)]
pub struct ErrorCode(pub &'static str);

struct Exporting {
    traces: SdkTracerProvider,
    logs: SdkLoggerProvider,
    metrics: SdkMeterProvider,
    duration: Histogram<f64>,
    /// Flush before answering (serverless), not only on the SDK's timers.
    flush_per_request: bool,
    last_flush_ms: AtomicU64,
}

static EXPORTING: OnceLock<Option<Exporting>> = OnceLock::new();

fn exporting() -> Option<&'static Exporting> {
    EXPORTING.get().and_then(Option::as_ref)
}

/// Starts logging and, when an OTLP endpoint is set, exporting. Call once at
/// start-up from inside the Tokio runtime (the exporter sends through it).
/// Later calls do nothing.
pub fn init(service: &'static str) {
    let mut first = false;
    let exporting = EXPORTING.get_or_init(|| {
        first = true;
        start(service)
    });
    if !first {
        return;
    }
    let filter = || {
        let mut f =
            EnvFilter::try_from_env("RUST_LOG").unwrap_or_else(|_| EnvFilter::new(DEFAULT_FILTER));
        for d in QUIET_EXPORTER {
            f = f.add_directive(d.parse().expect("static directive"));
        }
        f
    };
    let stderr = tracing_subscriber::fmt::layer()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_target(false)
        .with_filter(filter());
    let spans = exporting.as_ref().map(|e| {
        tracing_opentelemetry::layer()
            .with_tracer(e.traces.tracer(service))
            .with_filter(filter())
    });
    let logs = exporting
        .as_ref()
        .map(|e| OpenTelemetryTracingBridge::new(&e.logs).with_filter(filter()));
    // Fails only if a subscriber is already set: keep that one.
    let _ = tracing_subscriber::registry()
        .with(stderr)
        .with(spans)
        .with(logs)
        .with(errors::CaptureLayer)
        .try_init();

    // A panic is logged with where it happened, inside the request's trace
    // (the hook runs on the panicking task, with its span entered).
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let at = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_default();
        tracing::error!(panic.location = %at, "panic: {}", panic_message(info.payload()));
        previous(info);
    }));
    if exporting.is_some() {
        tracing::info!(
            "telemetry: exporting to {}",
            std::env::var("OTEL_EXPORTER_OTLP_ENDPOINT").unwrap_or_default()
        );
    }
}

fn start(service: &'static str) -> Option<Exporting> {
    if !std::env::var("OTEL_EXPORTER_OTLP_ENDPOINT").is_ok_and(|v| !v.trim().is_empty()) {
        return None;
    }
    // No subscriber exists yet, so these two notes go straight to stderr.
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        eprintln!("telemetry: not started inside a Tokio runtime; exporting is off");
        return None;
    };
    let client = Client {
        http: reqwest::Client::builder()
            .timeout(EXPORT_TIMEOUT)
            .build()
            .ok()?,
        runtime,
    };
    let resource = Resource::builder()
        .with_service_name(service)
        .with_attributes([
            KeyValue::new("service.namespace", "jobboard"),
            KeyValue::new("service.version", env!("CARGO_PKG_VERSION")),
            // Each warm function instance keeps its own counters: without an
            // instance id their series would collide in the metrics store.
            KeyValue::new("service.instance.id", uuid::Uuid::new_v4().to_string()),
            KeyValue::new("deployment.environment.name", environment()),
        ])
        .build();

    let built = (|| -> Result<_, Box<dyn std::error::Error>> {
        let spans = SpanExporter::builder()
            .with_http()
            .with_http_client(client.clone())
            .with_timeout(EXPORT_TIMEOUT)
            .build()?;
        let logs = LogExporter::builder()
            .with_http()
            .with_http_client(client.clone())
            .with_timeout(EXPORT_TIMEOUT)
            .build()?;
        let metrics = MetricExporter::builder()
            .with_http()
            .with_http_client(client)
            .with_timeout(EXPORT_TIMEOUT)
            .build()?;
        Ok((spans, logs, metrics))
    })();
    let (spans, logs, metrics) = match built {
        Ok(e) => e,
        Err(e) => {
            eprintln!("telemetry: exporter not built ({e}); exporting is off");
            return None;
        }
    };

    let traces = SdkTracerProvider::builder()
        .with_resource(resource.clone())
        .with_batch_exporter(spans)
        .build();
    let logs = SdkLoggerProvider::builder()
        .with_resource(resource.clone())
        .with_batch_exporter(logs)
        .build();
    let metrics = SdkMeterProvider::builder()
        .with_resource(resource)
        .with_reader(
            PeriodicReader::builder(metrics)
                .with_interval(Duration::from_secs(60))
                .build(),
        )
        .build();
    let duration = metrics
        .meter("jobboard-api")
        .f64_histogram("http.server.request.duration")
        .with_unit("s")
        .with_description("Time to answer an /api request")
        .with_boundaries(vec![
            0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 20.0, 30.0,
        ])
        .build();
    Some(Exporting {
        traces,
        logs,
        metrics,
        duration,
        flush_per_request: std::env::var_os("VERCEL").is_some(),
        last_flush_ms: AtomicU64::new(now_ms()),
    })
}

/// `production` / `preview` on Vercel, otherwise `local`.
fn environment() -> String {
    std::env::var("VERCEL_ENV").unwrap_or_else(|_| "local".to_owned())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Middleware: runs the request inside a server span (route template, status,
/// error code, time taken), continuing a caller's trace when it sends a W3C
/// `traceparent` header, and answers with the trace id in `x-trace-id`
/// (a random one when nothing is exported, so the error page can still link a
/// browser report to the server's row). Keeps the request's errors (`errors`).
pub async fn trace_request(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let started = Instant::now();
    let method = req.method().as_str().to_owned();
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map_or("unmatched", |p| p.as_str())
        .to_owned();
    let span = tracing::info_span!(
        "request",
        otel.name = %format!("{method} {route}"),
        otel.kind = "server",
        http.request.method = %method,
        http.route = %route,
    );
    let parent = TraceContextPropagator::new().extract(&HeaderExtractor(req.headers()));
    if parent.span().span_context().is_valid() {
        let _ = span.set_parent(parent);
    }
    let trace_id = span.context().span().span_context().trace_id();
    let trace_id = if trace_id == TraceId::INVALID {
        uuid::Uuid::new_v4().simple().to_string()
    } else {
        trace_id.to_string()
    };

    let (mut res, caught) = errors::capturing(next.run(req).instrument(span.clone())).await;

    let status = res.status();
    let code = res.extensions().get::<ErrorCode>().map(|c| c.0);
    span.set_attribute("http.response.status_code", i64::from(status.as_u16()));
    if let Some(code) = code {
        span.set_attribute("error.type", code);
    }
    if status.is_server_error() {
        span.set_status(Status::error(code.unwrap_or("server error")));
        // One log line per 5xx, inside the request's trace: the dashboard's
        // failing-route panels count these (exact, where a counter's first
        // increment on a fresh serverless instance is lost).
        span.in_scope(|| {
            tracing::error!(
                event = "http.server_error",
                http_route = %route,
                http_request_method = %method,
                http_response_status_code = status.as_u16(),
                error_code = code.unwrap_or(""),
                "{method} {route} answered {}",
                status.as_u16()
            );
        });
    }
    // The span ends here, so a flush below includes it.
    drop(span);

    let rows = errors::rows_for_request(&method, &route, status.as_u16(), code, &trace_id, caught);
    errors::store(&state, rows).await;
    if let Ok(v) = HeaderValue::from_str(&trace_id) {
        res.headers_mut().insert(TRACE_HEADER, v);
    }
    let Some(e) = exporting() else {
        return res;
    };
    let mut attrs = vec![
        KeyValue::new("http.request.method", method),
        KeyValue::new("http.route", route),
        KeyValue::new("http.response.status_code", i64::from(status.as_u16())),
    ];
    if let Some(code) = code {
        attrs.push(KeyValue::new("error.type", code));
    }
    e.duration.record(started.elapsed().as_secs_f64(), &attrs);
    if e.flush_per_request {
        flush_if_due(e, status.is_server_error()).await;
    }
    res
}

async fn flush_if_due(e: &'static Exporting, urgent: bool) {
    let now = now_ms();
    let last = e.last_flush_ms.load(Ordering::Relaxed);
    if !urgent && now.saturating_sub(last) < FLUSH_EVERY.as_millis() as u64 {
        return;
    }
    e.last_flush_ms.store(now, Ordering::Relaxed);
    // force_flush blocks until the export threads are done, and the exports
    // themselves run on the runtime (see `Client`): never block a worker.
    let _ = tokio::time::timeout(FLUSH_WAIT, tokio::task::spawn_blocking(move || flush(e))).await;
}

fn flush(e: &Exporting) {
    let _ = e.traces.force_flush();
    let _ = e.logs.force_flush();
    let _ = e.metrics.force_flush();
}

/// `CatchPanicLayer` handler: a panicking handler answers like
/// `ApiError::Internal` (the panic hook has already logged where it happened)
/// instead of dropping the connection, so the trace records a 500.
pub fn panic_response(_payload: Box<dyn Any + Send + 'static>) -> Response {
    ApiError::Internal.into_response()
}

fn panic_message(payload: &(dyn Any + Send)) -> &str {
    payload
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("(no message)")
}

/// The OTLP exporter's HTTP client: the workspace's reqwest 0.12. The SDK
/// exports from its own threads, which have no Tokio runtime, so each send is
/// spawned onto the runtime that was current at start-up and awaited there.
#[derive(Clone, Debug)]
struct Client {
    http: reqwest::Client,
    runtime: tokio::runtime::Handle,
}

#[async_trait::async_trait]
impl HttpClient for Client {
    async fn send_bytes(
        &self,
        request: http::Request<Bytes>,
    ) -> Result<http::Response<Bytes>, HttpError> {
        let client = self.http.clone();
        let (parts, body) = request.into_parts();
        let sent = self.runtime.spawn(async move {
            let res = client
                .request(parts.method, parts.uri.to_string())
                .headers(parts.headers)
                .body(body)
                .send()
                .await?;
            let mut out = http::Response::builder().status(res.status());
            if let Some(h) = out.headers_mut() {
                *h = res.headers().clone();
            }
            let bytes = res.bytes().await?;
            Ok::<_, reqwest::Error>(out.body(bytes))
        });
        Ok(sent.await???)
    }
}

// ---------------------------------------------------------------------------
// Browser errors: POST /api/telemetry/browser

/// Reports one instance takes per minute; the rest are dropped (204 all the
/// same). The route is public, so this bounds what a flood can cost.
const BROWSER_REPORTS_PER_MINUTE: u32 = 60;
const MAX_ERRORS_PER_REPORT: usize = 10;
const MAX_MESSAGE: usize = 500;
const MAX_STACK: usize = 4000;
pub const MAX_BROWSER_BODY: usize = 32 * 1024;

static BROWSER_MINUTE: AtomicU64 = AtomicU64::new(0);
static BROWSER_COUNT: AtomicU32 = AtomicU32::new(0);

#[derive(Deserialize)]
pub struct BrowserReport {
    #[serde(default)]
    errors: Vec<BrowserError>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserError {
    /// `error`, `rejection`, `fetch` or `react`.
    #[serde(default)]
    kind: String,
    #[serde(default)]
    message: String,
    stack: Option<String>,
    /// The page path (the web app strips query string and fragment; so does this).
    page: Option<String>,
    /// For script errors: the script and position.
    source: Option<String>,
    line: Option<u32>,
    column: Option<u32>,
    /// For failed `/api` calls: the path called, its status and the
    /// `x-trace-id` the server answered with, which links to that trace.
    route: Option<String>,
    status: Option<u16>,
    trace_id: Option<String>,
    /// The web build's version, when known.
    release: Option<String>,
}

fn take_browser_slot() -> bool {
    let minute = now_ms() / 60_000;
    if BROWSER_MINUTE.swap(minute, Ordering::Relaxed) != minute {
        BROWSER_COUNT.store(0, Ordering::Relaxed);
    }
    BROWSER_COUNT.fetch_add(1, Ordering::Relaxed) < BROWSER_REPORTS_PER_MINUTE
}

fn cut(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Only the path: a page or route URL may carry ids or tokens in its query.
fn path_only(s: &str) -> &str {
    cut(s.split(['?', '#']).next().unwrap_or(""), 300)
}

fn hex_id(s: &str) -> Option<&str> {
    (s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())).then_some(s)
}

/// Logs each error the web app sends as an OTel log record (target `browser`,
/// level error), so browser failures sit next to server ones on the dashboard,
/// and keeps it for the owner's error page (`errors`).
pub async fn browser(
    State(state): State<AppState>,
    JsonBody(report): JsonBody<BrowserReport>,
) -> ApiResult<StatusCode> {
    if report.errors.len() > MAX_ERRORS_PER_REPORT {
        return Err(ApiError::bad("Too many errors in one report."));
    }
    if !take_browser_slot() {
        return Ok(StatusCode::NO_CONTENT);
    }
    for e in &report.errors {
        let kind = match e.kind.as_str() {
            k @ ("error" | "rejection" | "fetch" | "react") => k,
            _ => "error",
        };
        tracing::event!(
            target: "browser",
            tracing::Level::ERROR,
            browser.kind = kind,
            browser.page = path_only(e.page.as_deref().unwrap_or("")),
            browser.source = path_only(e.source.as_deref().unwrap_or("")),
            browser.line = e.line.unwrap_or(0),
            browser.column = e.column.unwrap_or(0),
            browser.route = path_only(e.route.as_deref().unwrap_or("")),
            browser.status = e.status.unwrap_or(0),
            browser.trace_id = e.trace_id.as_deref().and_then(hex_id).unwrap_or(""),
            browser.release = cut(e.release.as_deref().unwrap_or(""), 40),
            browser.stack = cut(e.stack.as_deref().unwrap_or(""), MAX_STACK),
            "browser {kind}: {}",
            cut(&e.message, MAX_MESSAGE)
        );
    }
    let rows = report.errors.iter().map(browser_row).collect();
    errors::store(&state, rows).await;
    Ok(StatusCode::NO_CONTENT)
}

/// Where a browser error happened: a failed call is grouped by the route it
/// called (with the page as its location); anything else by the page, with
/// the script position (or the stack's first frame) as its location.
fn browser_row(e: &BrowserError) -> NewError {
    let kind = match e.kind.as_str() {
        k @ ("error" | "rejection" | "fetch" | "react") => k,
        _ => "error",
    };
    let page = errors::route_shape(path_only(e.page.as_deref().unwrap_or("")));
    let (route, location) = if kind == "fetch" {
        let called = errors::route_shape(path_only(e.route.as_deref().unwrap_or("")));
        (
            called,
            if page.is_empty() {
                page
            } else {
                format!("on {page}")
            },
        )
    } else {
        let source = path_only(e.source.as_deref().unwrap_or(""));
        let location = if source.is_empty() {
            e.stack
                .as_deref()
                .unwrap_or("")
                .lines()
                .map(str::trim)
                .find(|l| l.starts_with("at ") || l.contains('@'))
                .map(|l| path_only(l).to_owned())
                .unwrap_or_default()
        } else {
            format!("{source}:{}:{}", e.line.unwrap_or(0), e.column.unwrap_or(0))
        };
        (page, location)
    };
    NewError {
        source: "browser",
        kind: kind.into(),
        method: String::new(),
        route: cut(&route, 300).to_owned(),
        status: i32::from(e.status.unwrap_or(0)),
        code: String::new(),
        location: errors::scrub(&location),
        message: errors::scrub(&e.message),
        trace_id: e
            .trace_id
            .as_deref()
            .and_then(hex_id)
            .unwrap_or("")
            .to_owned(),
        release: cut(e.release.as_deref().unwrap_or(""), 40).to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_the_path() {
        assert_eq!(path_only("/queue?token=abc#x"), "/queue");
        assert_eq!(path_only("https://x.dev/a/b?q=1"), "https://x.dev/a/b");
        assert_eq!(path_only("/a#frag"), "/a");
    }

    #[test]
    fn cuts_on_a_char_boundary() {
        assert_eq!(cut("héllo", 2), "h");
        assert_eq!(cut("abc", 10), "abc");
    }

    #[test]
    fn trace_ids_are_32_hex_digits() {
        let id = "0123456789abcdef0123456789abcdef";
        assert_eq!(hex_id(id), Some(id));
        assert_eq!(hex_id("not-a-trace"), None);
    }
}
