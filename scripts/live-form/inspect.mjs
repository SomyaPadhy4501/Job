// Checks the extension's field code on a live application form.
//
// Opens the page in a separate headless Chrome (a throwaway profile, deleted
// afterwards), loads application-pages.js, autofill-fields.js,
// autofill-adapters.js and apply-flows.js into it, and runs probe.js: every
// field the adapter collects, how it is classified, what a made-up applicant's
// profile resolves to, whether the write took and stayed. A field the profile
// doesn't answer gets a test answer (its second option, or "Probe answer") to
// check the widget itself. Files are never attached and nothing is ever
// submitted: the window is closed with the form half filled.
//
//   node scripts/live-form/inspect.mjs <application url> <out.json> [shot.png|-] [probe file]
//   node scripts/live-form/summary.mjs <out.json> [all]
//
// Chrome: CHROME, else the usual Windows install path. Node 22+ (WebSocket).
// Used on 2026-12-06 for Greenhouse (Figma, Robinhood), Lever (Spotify,
// Palantir) and Ashby (Ramp, Notion); see HANDOFF.md (1.27.13).
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const [url, out, shot, probeFile = path.join(HERE, 'probe.js')] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: node scripts/live-form/inspect.mjs <url> <out.json> [shot.png|-] [probe file]');
  process.exit(1);
}
// Where the extension would open it: the system's application page
// (Lever /apply, Workable /apply/, Pinpoint /applications/new, …).
const Flows = createRequire(import.meta.url)(path.join(REPO, 'extension', 'apply-flows.js'));
const entry = Flows.entryUrl(url) || url;
const port = 9300 + Math.floor(Math.random() * 500);
const dir = mkdtempSync(path.join(tmpdir(), 'live-form-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${dir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,1800',
    '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    'about:blank',
  ],
  { stdio: 'ignore' }
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function done(code) {
  try {
    chrome.kill();
  } catch {}
  await sleep(800);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
  process.exit(code);
}
setTimeout(() => {
  console.error('overall timeout');
  done(2);
}, 280000);

let target;
for (let i = 0; i < 60 && !target; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page');
  } catch {}
  if (!target) await sleep(250);
}
if (!target) {
  console.error('Chrome did not start (set CHROME to its path)');
  await done(1);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
const pending = new Map();
const events = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  } else if (m.method) events.push(m);
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, (m) => (m.error ? reject(new Error(method + ': ' + m.error.message)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
const evaluate = async (expression, timeout = 120000) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.setBypassCSP', { enabled: true });
await send('Page.navigate', { url: entry });
for (let i = 0; i < 80 && !events.some((e) => e.method === 'Page.loadEventFired'); i++) await sleep(250);
// Greenhouse and Lever show the form below the posting; Ashby on its
// /application tab. Give client-drawn forms a moment.
await sleep(5000);
const load = async () => {
  for (const f of ['application-pages.js', 'autofill-fields.js', 'autofill-adapters.js', 'apply-flows.js'])
    await evaluate(readFileSync(path.join(REPO, 'extension', f), 'utf8') + '\n;0');
};
await load();
// A posting with no form yet: its Apply / "I'm interested" button, as the
// extension presses it (ApplyFlows.startButton).
const started = await evaluate(`(() => {
  const ats = JobApplicationPages.ats(location.hostname) || 'generic';
  if (AutofillAdapters.create(document, ats).collect().length >= 3) return '';
  const b = ApplyFlows.startButton(document);
  if (!b) return '';
  const said = (b.innerText || b.textContent || '').trim().slice(0, 40);
  // A link to the application on another page (Coinbase's opens a new tab):
  // followed here, as the extension does.
  const href = b.matches('a[href]') ? b.href : '';
  if (/^https:/i.test(href) && (b.target === '_blank' || new URL(href).origin !== location.origin)) {
    location.assign(href);
    return said || 'start';
  }
  b.click();
  return said || 'start';
})()`);
if (started) {
  await sleep(7000);
  await load();
}
// The form inside another system's frame (Greenhouse in Stripe's page): its
// page, opened as the extension opens it (ApplyFlows.applicationFrame).
const framed = await evaluate(`(() => {
  const ats = JobApplicationPages.ats(location.hostname) || 'generic';
  if (AutofillAdapters.create(document, ats).collect().length >= 3) return '';
  return ApplyFlows.applicationFrame(document);
})()`);
if (framed) {
  await send('Page.navigate', { url: framed });
  await sleep(8000);
  await load();
}

let result;
try {
  result = await evaluate(readFileSync(probeFile, 'utf8'), 240000);
} catch (e) {
  result = { error: String(e.message || e).slice(0, 2000) };
}
if (result && !result.error) Object.assign(result, { entry, started: started || undefined });
writeFileSync(out, JSON.stringify(result, null, 1));
if (shot && shot !== '-') {
  const m = await send('Page.getLayoutMetrics');
  const h = Math.min(Math.ceil(m.cssContentSize.height), 9000);
  const s = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: 1280, height: h, scale: 0.5 },
  });
  writeFileSync(shot, Buffer.from(s.data, 'base64'));
}
console.log('ok', result.error ? 'ERROR ' + result.error.slice(0, 300) : (result.rows?.length ?? 0) + ' fields');
await done(0);
