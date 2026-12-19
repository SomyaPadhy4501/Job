// Browser side of the app's OpenTelemetry (see crates/api/src/telemetry.rs).
//
// - Both APIs answer every call with `x-trace-id`, the id of the server's
//   trace for it; a failed call is reported with that id, so the dashboard
//   goes straight from the browser error to the server trace.
// - Uncaught errors, unhandled promise rejections and failed server calls
//   (network failure or 5xx) are sent to POST /api/telemetry/browser, which
//   logs them next to the server's own errors on the dashboard.
//
// What is sent: the error message and stack, the page *path* (no query string
// or fragment), and for a failed call its path, status and trace id. Never
// request bodies, form values or anything typed. No OTel SDK runs here: the
// server does the exporting, so no ingest key is ever in the page.

const ENDPOINT = '/api/telemetry/browser';
const MAX_PER_PAGE = 20; // reports one page load may send
const SEND_AFTER_MS = 2000; // batch what happens close together

const queue = [];
const seen = new Set();
let sent = 0;
let timer = null;

const pathOnly = (s) => String(s || '').split(/[?#]/)[0].slice(0, 300);

function flush() {
  timer = null;
  if (!queue.length) return;
  const errors = queue.splice(0, 10);
  // keepalive: the report still goes out if the page is closing.
  fetch(ENDPOINT, {
    method: 'POST',
    keepalive: true,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ errors }),
  }).catch(() => {});
  if (queue.length) timer = setTimeout(flush, SEND_AFTER_MS);
}

export function report(error) {
  if (sent >= MAX_PER_PAGE) return;
  const key = `${error.kind}|${error.message}|${error.route || error.source || ''}`;
  if (seen.has(key)) return; // the same failure once per page load
  seen.add(key);
  sent += 1;
  queue.push({ page: pathOnly(location.pathname), ...error, message: String(error.message || '').slice(0, 500) });
  if (!timer) timer = setTimeout(flush, SEND_AFTER_MS);
}

// fetch() for our own server: reports a network failure, or a 5xx with the
// server's trace id, and otherwise behaves exactly like fetch.
export async function tracedFetch(path, init = {}) {
  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    report({ kind: 'fetch', message: `network error: ${err?.message || err}`, route: pathOnly(path), status: 0 });
    throw err;
  }
  if (res.status >= 500) {
    report({
      kind: 'fetch',
      message: `${init.method || 'GET'} ${pathOnly(path)} answered ${res.status}`,
      route: pathOnly(path),
      status: res.status,
      traceId: res.headers.get('x-trace-id') || undefined,
    });
  }
  return res;
}

function scriptPath(src) {
  try {
    return pathOnly(new URL(src, location.href).pathname);
  } catch {
    return '';
  }
}

// Called once from main.jsx.
export function startErrorReporting() {
  window.addEventListener('error', (e) => {
    // Resource load errors (an <img> 404) have no message; skip them.
    if (!e.message) return;
    report({
      kind: 'error',
      message: e.message,
      stack: e.error?.stack?.slice(0, 4000),
      source: scriptPath(e.filename),
      line: e.lineno || undefined,
      column: e.colno || undefined,
    });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    // Server-call failures are reported by tracedFetch with their trace id.
    if (r?.name === 'ApiError' || r?.status !== undefined) return;
    report({ kind: 'rejection', message: r?.message || String(r), stack: r?.stack?.slice(0, 4000) });
  });
  window.addEventListener('pagehide', flush);
}
