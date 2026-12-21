// What a sandbox browser may reach. The board (http://127.0.0.1:<port>) and
// the extension's own pages go through untouched; every https request is
// handed to the fake employers (sites.mjs), which answer their own hosts and
// refuse the rest. A refused request is aborted and logged, never sent.
//
// LOCK_ARGS is the second wall: Chromium resolves no host name at all except
// localhost, so a request the interception somehow missed (a service
// worker's, a prefetch) fails to resolve instead of leaving this computer.

export const LOCK_ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'];

export function isLocal(url) {
  if (/^(?:chrome-extension|chrome|devtools|data|blob|about):/.test(url)) return true;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

// Asks the fake employers for one request: { status, type, body: Buffer,
// refused }.
export async function forward(sitesUrl, { method, url, headers, body }) {
  const res = await fetch(sitesUrl + '/__route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, url, headers, body: body ? Buffer.from(body).toString('base64') : '' }),
  });
  const out = await res.json();
  return { ...out, body: Buffer.from(out.body || '', 'base64') };
}

// A Playwright route handler for context.route('**/*', …). `log(line)` gets
// each refused request.
export function playwrightRoute(sitesUrl, log = () => {}) {
  return async (route) => {
    const req = route.request();
    const url = req.url();
    if (isLocal(url)) return route.continue().catch(() => {});
    try {
      const out = await forward(sitesUrl, { method: req.method(), url, headers: await req.allHeaders(), body: req.postDataBuffer() });
      if (out.refused || !out.status) {
        log(`refused ${req.method()} ${url.slice(0, 160)}`);
        return route.abort('blockedbyclient').catch(() => {});
      }
      return route.fulfill({ status: out.status, contentType: out.type || 'text/plain', body: out.body }).catch(() => {});
    } catch (err) {
      log(`route error ${url.slice(0, 120)}: ${err?.message || err}`);
      return route.abort('failed').catch(() => {});
    }
  };
}
