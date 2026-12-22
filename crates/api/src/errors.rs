//! The owner's error page, with nothing to set up: errors are kept in
//! Postgres (`migrations/027_error_log.sql`), 30 days, and read at
//! `GET /api/admin/errors` (owner only, `roles::Owner`).
//!
//! What is kept, each with where it happened:
//! - every 5xx answer: method, route template, status, `ApiError` code and
//!   trace id, plus the file:line and message of the `tracing::error!` (or
//!   panic) that came with it;
//! - other `tracing::error!` lines logged while answering a request (kind
//!   `log`), with their file:line;
//! - the web app's error reports (`POST /api/telemetry/browser`): page,
//!   script:line:column, and for failed calls the route called and the
//!   server's trace id, which links the report to the server's own row.
//!
//! Capture works without OpenTelemetry: `trace_request` runs each request
//! inside [`capturing`], and [`CaptureLayer`] (installed by
//! `telemetry::init`) copies that request's error events into it.
//!
//! Privacy (R-A8): no user id, IP, cookie, token, query string or body.
//! Messages go through [`scrub`] (URL paths, e-mail addresses and long
//! token-like strings blanked) and are cut to 500 characters.

use std::cell::RefCell;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::Duration;

use axum::Json;
use axum::extract::{Query, State};
use serde::Deserialize;
use serde_json::{Value, json};
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::layer::Context;

use crate::AppState;
use crate::error::ApiResult;
use crate::roles::Owner;

pub use db::errors::NewError;

/// Kept this many days (the daily cleanup deletes older rows) ...
pub const KEEP_DAYS: i32 = 30;
/// ... and never more than this many rows, whatever floods in.
pub const KEEP_ROWS: i64 = 50_000;
/// Error events kept from one request.
const EVENTS_PER_REQUEST: usize = 5;
const MAX_MESSAGE: usize = 500;
/// Writing never holds a response longer than this.
const STORE_WAIT: Duration = Duration::from_secs(1);

// ---------------------------------------------------------------------------
// Capture

/// One `tracing::error!` (or panic) seen while answering a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Captured {
    pub panic: bool,
    pub location: String,
    pub message: String,
}

tokio::task_local! {
    static CAPTURED: RefCell<Vec<Captured>>;
}

/// Runs `fut` (one request) with an error buffer, and returns what it caught.
pub async fn capturing<F: Future>(fut: F) -> (F::Output, Vec<Captured>) {
    CAPTURED
        .scope(RefCell::new(Vec::new()), async {
            let out = fut.await;
            let caught = CAPTURED.with(|c| c.take());
            (out, caught)
        })
        .await
}

/// A `tracing` layer that copies ERROR events of the current request into its
/// buffer. Outside a request (no buffer) it does nothing. Browser reports
/// (target `browser`) are stored by their own handler.
pub struct CaptureLayer;

impl<S: Subscriber> tracing_subscriber::Layer<S> for CaptureLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        let meta = event.metadata();
        if *meta.level() != Level::ERROR
            || meta.target() == "browser"
            || meta.target().starts_with("opentelemetry")
        {
            return;
        }
        let _ = CAPTURED.try_with(|c| {
            let Ok(mut c) = c.try_borrow_mut() else {
                return;
            };
            if c.len() >= EVENTS_PER_REQUEST {
                return;
            }
            let mut v = Fields::default();
            event.record(&mut v);
            let location = match v.panic_location {
                Some(at) => at,
                None => match (meta.file(), meta.line()) {
                    (Some(f), Some(l)) => format!("{f}:{l}"),
                    _ => meta.target().to_owned(),
                },
            };
            c.push(Captured {
                panic: v.message.starts_with("panic: "),
                location: cut(&location, 200).to_owned(),
                message: scrub(&v.message),
            });
        });
    }
}

#[derive(Default)]
struct Fields {
    message: String,
    panic_location: Option<String>,
}

impl Visit for Fields {
    fn record_str(&mut self, field: &Field, value: &str) {
        match field.name() {
            "message" => self.message = value.to_owned(),
            "panic.location" => self.panic_location = Some(value.to_owned()),
            _ => {}
        }
    }

    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        match field.name() {
            "message" => self.message = format!("{value:?}"),
            "panic.location" => self.panic_location = Some(format!("{value:?}")),
            _ => {}
        }
    }
}

/// The rows one finished request leaves: one for a 5xx (its panic or first
/// error event gives the file:line), one per other error event.
pub fn rows_for_request(
    method: &str,
    route: &str,
    status: u16,
    code: Option<&str>,
    trace_id: &str,
    mut caught: Vec<Captured>,
) -> Vec<NewError> {
    let base = NewError {
        source: "server",
        method: method.to_owned(),
        route: route.to_owned(),
        status: i32::from(status),
        code: code.unwrap_or("").to_owned(),
        trace_id: trace_id.to_owned(),
        ..NewError::default()
    };
    let mut rows = Vec::new();
    if status >= 500 {
        let first = caught
            .iter()
            .position(|c| c.panic)
            .or((!caught.is_empty()).then_some(0))
            .map(|i| caught.remove(i));
        let (kind, location, message) = match first {
            Some(c) => (if c.panic { "panic" } else { "5xx" }, c.location, c.message),
            None => (
                "5xx",
                String::new(),
                format!("{method} {route} answered {status}"),
            ),
        };
        rows.push(NewError {
            kind: kind.into(),
            location,
            message,
            ..base.clone()
        });
    }
    rows.extend(caught.into_iter().map(|c| NewError {
        kind: if c.panic { "panic" } else { "log" }.into(),
        location: c.location,
        message: c.message,
        ..base.clone()
    }));
    rows
}

static MINUTE: AtomicU64 = AtomicU64::new(0);
static WRITTEN: AtomicU32 = AtomicU32::new(0);

fn take_slots(n: usize, per_minute: u32) -> usize {
    let minute = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() / 60);
    if MINUTE.swap(minute, Ordering::Relaxed) != minute {
        WRITTEN.store(0, Ordering::Relaxed);
    }
    let n = u32::try_from(n).unwrap_or(u32::MAX);
    let before = WRITTEN.fetch_add(n, Ordering::Relaxed);
    per_minute.saturating_sub(before).min(n) as usize
}

/// Keeps the rows, best effort: no database, a missing migration or a slow
/// database only means they aren't kept (noted at `warn`, which is never
/// captured itself).
pub async fn store(state: &AppState, mut rows: Vec<NewError>) {
    if rows.is_empty() {
        return;
    }
    let Ok(pool) = state.pool() else {
        return;
    };
    rows.truncate(take_slots(rows.len(), state.config.error_rows_per_minute));
    if rows.is_empty() {
        return;
    }
    match tokio::time::timeout(STORE_WAIT, db::errors::insert(pool, &rows)).await {
        Ok(Ok(_)) => {}
        Ok(Err(e)) => tracing::warn!("error log not kept: {e:?}"),
        Err(_) => tracing::warn!("error log not kept: the database was slow"),
    }
}

// ---------------------------------------------------------------------------
// Cleaning

pub fn cut(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Blanks what could be personal or secret in an error message: a URL keeps
/// only its scheme and host, an e-mail address becomes `<email>`, and a long
/// run of letters *and* digits (a token, key, UUID or id) becomes `…`. Then
/// cuts it to 500 characters.
pub fn scrub(message: &str) -> String {
    let mut out = String::with_capacity(message.len().min(MAX_MESSAGE + 8));
    for word in message.split_inclusive(char::is_whitespace) {
        let body = word.trim_end();
        let space = &word[body.len()..];
        if let Some(i) = body.find("://") {
            let rest = &body[i + 3..];
            let host_end = rest
                .find(['/', '?', '#', ')', '"', '\'', ']', '>'])
                .unwrap_or(rest.len());
            out.push_str(&body[..i + 3]);
            out.push_str(&rest[..host_end]);
            if host_end < rest.len() {
                out.push_str("/…");
            }
        } else if let Some(at) = body.find('@')
            && at > 0
            && body[at + 1..].contains('.')
        {
            out.push_str("<email>");
        } else {
            blank_tokens(body, &mut out);
        }
        out.push_str(space);
        if out.len() > MAX_MESSAGE {
            break;
        }
    }
    cut(out.trim_end(), MAX_MESSAGE).to_owned()
}

fn blank_tokens(word: &str, out: &mut String) {
    let is_tok = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    let mut rest = word;
    while !rest.is_empty() {
        let start = rest.find(is_tok).unwrap_or(rest.len());
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let end = rest.find(|c: char| !is_tok(c)).unwrap_or(rest.len());
        let run = &rest[..end];
        let secret = run.len() >= 20
            && run.bytes().any(|b| b.is_ascii_digit())
            && run.bytes().any(|b| b.is_ascii_alphabetic());
        out.push_str(if secret { "…" } else { run });
        rest = &rest[end..];
    }
}

/// A browser-reported path with its ids replaced by `{id}`, so the same page
/// or call groups together (`/api/me/queue/42` -> `/api/me/queue/{id}`).
pub fn route_shape(path: &str) -> String {
    path.split('/')
        .map(|seg| {
            let id = !seg.is_empty()
                && (seg.bytes().all(|b| b.is_ascii_digit())
                    || (seg.len() >= 16
                        && seg.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')));
            if id { "{id}" } else { seg }
        })
        .collect::<Vec<_>>()
        .join("/")
}

// ---------------------------------------------------------------------------
// GET /api/admin/errors

#[derive(Deserialize)]
pub struct Filter {
    /// Only this group's occurrences in `recent`.
    group: Option<String>,
    /// Only this trace's rows in `recent` (a browser report and its server row).
    trace: Option<String>,
    /// Groups seen in the last this-many days (1-30, default 7).
    days: Option<i32>,
}

/// `GET /api/admin/errors[?days=7&group=<fingerprint>&trace=<id>]`: error
/// groups (count, last seen, route, code, file:line) and the newest
/// occurrences. Owner only: anyone else gets 404, signed out 401.
pub async fn list(
    State(state): State<AppState>,
    _owner: Owner,
    Query(f): Query<Filter>,
) -> ApiResult<Json<Value>> {
    let pool = state.pool()?;
    let days = f.days.unwrap_or(7).clamp(1, KEEP_DAYS);
    let pick = |s: &Option<String>| {
        s.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| cut(s, 64).to_owned())
    };
    let (group, trace) = (pick(&f.group), pick(&f.trace));
    let groups = db::errors::groups(pool, days, 200).await?;
    let recent = db::errors::recent(pool, group.as_deref(), trace.as_deref(), 100).await?;
    Ok(Json(json!({
        "days": days,
        "keptDays": KEEP_DAYS,
        "group": group,
        "trace": trace,
        "groups": groups,
        "recent": recent,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tracing_subscriber::layer::SubscriberExt;

    #[tokio::test]
    async fn the_layer_keeps_a_requests_error_events_with_their_line() {
        let _guard =
            tracing::subscriber::set_default(tracing_subscriber::registry().with(CaptureLayer));
        tracing::error!("outside any request: not kept anywhere");
        let ((), caught) = capturing(async {
            tracing::warn!("a warning is not kept");
            tracing::error!(target: "browser", "kept by the browser handler instead");
            tracing::error!("db down for jane@example.com after {} ms", 812);
            tracing::error!(panic.location = %"crates/api/src/x.rs:7", "panic: boom");
        })
        .await;
        assert_eq!(caught.len(), 2, "{caught:?}");
        assert!(!caught[0].panic);
        assert!(caught[0].location.contains("errors.rs:"), "{caught:?}");
        assert_eq!(caught[0].message, "db down for <email> after 812 ms");
        assert!(caught[1].panic);
        assert_eq!(caught[1].location, "crates/api/src/x.rs:7");
    }

    #[test]
    fn scrub_blanks_urls_emails_and_tokens() {
        assert_eq!(
            scrub(
                "send failed (https://api.telegram.org/bot123:AAHabcdefghijklmnopqrstuvwxyz0/sendMessage)"
            ),
            "send failed (https://api.telegram.org/…"
        );
        assert_eq!(
            scrub("no user jane.doe@example.com here"),
            "no user <email> here"
        );
        assert_eq!(
            scrub("user 3f2c1a9e-7b4d-4e2a-9c1f-0a1b2c3d4e5f missing"),
            "user … missing"
        );
        assert_eq!(
            scrub("connection_closed_before_message_completed after 812 ms"),
            "connection_closed_before_message_completed after 812 ms"
        );
        assert!(scrub(&"x ".repeat(600)).len() <= MAX_MESSAGE);
    }

    #[test]
    fn route_shape_hides_ids() {
        assert_eq!(route_shape("/api/me/queue/42"), "/api/me/queue/{id}");
        assert_eq!(
            route_shape("/api/me/resumes/3f2c1a9e-7b4d-4e2a-9c1f-0a1b2c3d4e5f/file"),
            "/api/me/resumes/{id}/file"
        );
        assert_eq!(route_shape("/queue"), "/queue");
    }

    #[test]
    fn a_5xx_takes_its_panic_or_first_error() {
        let log = |m: &str| Captured {
            panic: false,
            location: "crates/api/src/x.rs:1".into(),
            message: m.into(),
        };
        let panic = Captured {
            panic: true,
            location: "crates/api/src/y.rs:9".into(),
            message: "panic: boom".into(),
        };
        let rows = rows_for_request(
            "GET",
            "/api/a",
            500,
            Some("internal"),
            "t",
            vec![log("first"), panic.clone()],
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(
            (rows[0].kind.as_str(), rows[0].location.as_str()),
            ("panic", "crates/api/src/y.rs:9")
        );
        assert_eq!(
            (rows[1].kind.as_str(), rows[1].message.as_str()),
            ("log", "first")
        );

        let rows = rows_for_request("GET", "/api/a", 503, None, "", vec![]);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].message, "GET /api/a answered 503");

        let rows = rows_for_request("POST", "/api/b", 200, None, "", vec![log("cron step")]);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].kind.as_str(), rows[0].status), ("log", 200));
        assert!(rows_for_request("GET", "/api/c", 404, None, "", vec![]).is_empty());
    }
}
