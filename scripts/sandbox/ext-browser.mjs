// One sandbox user's browser with the Job Board extension, doing auto-apply
// on its own: started by run.mjs with a settings file, stopped with an IPC
// "stop". The extension is connected to the sandbox board with the user's
// autofill key (agentConnect, as the agent's browser does), its settings set
// for the sandbox (sign-ins allowed, no AI drafts), and a board tab wakes
// auto-apply every 15 seconds, as the board's own page does after "Add to
// queue". Every request goes through the sandbox network rules (net.mjs).
//
//   browser "chromium": Playwright's Chromium, extension on the command line.
//   browser "chrome":   installed Google Chrome, which ignores that flag: the
//                       extension goes in through the DevTools pipe
//                       (Extensions.loadUnpacked), as live-form does.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOCK_ARGS, isLocal, forward, playwrightRoute } from './net.mjs';
import { REPO } from './board.mjs';

const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const EXT = join(REPO, 'extension');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...parts) => {
  const line = `${new Date().toISOString().slice(11, 19)} [${cfg.user} ${cfg.browser}] ${parts.join(' ')}`;
  appendFileSync(cfg.log, line + '\n');
};
const SETTINGS = { autoApply: true, autoApplyAccounts: true, aiDrafts: false, autoApplyForeground: false, autoApplyAwakeUntil: Date.now() + 6 * 3600_000 };
const extLine = /\[(?:auto-apply|Job autofill|agent)\]/;
// SANDBOX_DEBUG=1: every target and intercepted request, and auto-apply's
// own state each round.
const DEBUG = !!process.env.SANDBOX_DEBUG;
let stop = async () => {};
process.on('message', async (m) => {
  if (m !== 'stop') return;
  await stop().catch(() => {});
  process.exit(0);
});
process.on('disconnect', async () => {
  await stop().catch(() => {});
  process.exit(0);
});
mkdirSync(cfg.profileDir, { recursive: true });

// ─── Playwright's Chromium ────────────────────────────────────────────────
async function withChromium() {
  const { chromium } = await import(pathToFileURL(join(REPO, 'agent', 'node_modules', 'playwright-core', 'index.mjs')).href);
  const ctx = await chromium.launchPersistentContext(cfg.profileDir, {
    headless: !cfg.visible,
    viewport: null,
    executablePath: chromium.executablePath(),
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, ...LOCK_ARGS],
  });
  stop = () => ctx.close();
  await ctx.route('**/*', playwrightRoute(cfg.sites, (l) => log(l)));
  const watch = (p) => {
    p.on('console', (m) => extLine.test(m.text()) && log('page:', m.text().slice(0, 300)));
    p.on('dialog', (d) => d.accept().catch(() => {}));
  };
  ctx.pages().forEach(watch);
  ctx.on('page', (p) => {
    watch(p);
    p.on('framenavigated', (f) => f === p.mainFrame() && !isLocal(f.url()) && log('window:', f.url().slice(0, 140)));
  });
  const ours = (w) => w.url().endsWith('/background.js');
  const sw = ctx.serviceWorkers().find(ours) || (await ctx.waitForEvent('serviceworker', { predicate: ours, timeout: 30_000 }));
  sw.on('console', (m) => extLine.test(m.text()) && log('worker:', m.text().slice(0, 300)));
  const r = await sw.evaluate((a) => globalThis.agentConnect(a), { token: cfg.token, portalUrl: cfg.api });
  if (!r?.ok) throw new Error('The extension did not connect to the sandbox board: ' + JSON.stringify(r));
  await sw.evaluate((s) => chrome.storage.local.set(s), SETTINGS);
  const version = await sw.evaluate(() => chrome.runtime.getManifest().version);
  log(`extension ${version} connected to ${cfg.api}`);
  const board = await ctx.newPage();
  await board.goto(cfg.api + '/api/health');
  for (;;) {
    await board.evaluate(() => window.postMessage({ type: 'job-board:auto-apply' }, location.origin)).catch(() => {});
    await sw.evaluate(() => chrome.storage.local.set({ autoApplyAwakeUntil: Date.now() + 6 * 3600_000 })).catch(() => {});
    await sleep(15_000);
  }
}

// ─── Installed Google Chrome, over the DevTools pipe ──────────────────────
async function withChrome() {
  const exe = cfg.chromePath || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const chrome = spawn(
    exe,
    [...(cfg.visible ? [] : ['--headless=new']), '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--user-data-dir=${cfg.profileDir}`,
      '--no-first-run', '--no-default-browser-check', '--disable-sync', '--window-size=1280,900', ...LOCK_ARGS, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
  );
  stop = async () => chrome.kill();
  const [toChrome, fromChrome] = [chrome.stdio[3], chrome.stdio[4]];
  let nextId = 0;
  const pending = new Map();
  const send = (method, params = {}, sessionId) => {
    const msg = { id: ++nextId, method, params, ...(sessionId ? { sessionId } : {}) };
    toChrome.write(JSON.stringify(msg) + '\0');
    return new Promise((resolve, reject) => pending.set(msg.id, { resolve, reject, method }));
  };
  const handlers = [];
  let buf = '';
  fromChrome.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\0')) >= 0; ) {
      const m = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        m.error ? p.reject(new Error(p.method + ': ' + m.error.message)) : p.resolve(m.result);
      } else for (const h of handlers) h(m);
    }
  });
  const evaluate = async (sessionId, expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  handlers.push(async (m) => {
    if (DEBUG && /^(Target\.(attachedToTarget|targetCreated)|Fetch\.requestPaused)$/.test(m.method))
      log('debug', m.method, m.params.targetInfo?.type || '', (m.params.targetInfo?.url || m.params.request?.url || '').slice(0, 120));
    if (m.method === 'Target.attachedToTarget') {
      const s = m.params.sessionId,
        t = m.params.targetInfo;
      try {
        if (['page', 'iframe'].includes(t.type)) {
          await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, s);
          await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, s);
          if (t.type === 'page') {
            await send('Runtime.enable', {}, s);
            await send('Page.enable', {}, s);
          }
        }
      } catch {}
      send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {});
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const text = (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      if (extLine.test(text)) log('page:', text.slice(0, 300));
    }
    if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }, m.sessionId).catch(() => {});
    if (m.method === 'Target.targetInfoChanged' && m.params.targetInfo.type === 'page' && !isLocal(m.params.targetInfo.url))
      log('window:', m.params.targetInfo.url.slice(0, 140));
    if (m.method === 'Fetch.requestPaused') {
      const { requestId, request } = m.params;
      const s = m.sessionId;
      if (isLocal(request.url)) return void send('Fetch.continueRequest', { requestId }, s).catch(() => {});
      try {
        const body = request.postDataEntries?.length
          ? Buffer.concat(request.postDataEntries.map((e) => Buffer.from(e.bytes || '', 'base64')))
          : request.postData != null
            ? Buffer.from(request.postData, 'utf8')
            : null;
        const out = await forward(cfg.sites, { method: request.method, url: request.url, headers: request.headers, body });
        if (out.refused || !out.status) {
          log(`refused ${request.method} ${request.url.slice(0, 160)}`);
          return void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, s).catch(() => {});
        }
        await send('Fetch.fulfillRequest', { requestId, responseCode: out.status, responseHeaders: [{ name: 'Content-Type', value: out.type || 'text/plain' }], body: out.body.toString('base64') }, s);
      } catch (err) {
        log(`route error ${request.url.slice(0, 120)}: ${err?.message || err}`);
        send('Fetch.failRequest', { requestId, errorReason: 'Failed' }, s).catch(() => {});
      }
    }
  });

  const { id: extId } = await send('Extensions.loadUnpacked', { path: EXT });
  await send('Target.setDiscoverTargets', { discover: true });
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  // The extension's worker: connect it, and set it up for the sandbox.
  let worker = null;
  for (let i = 0; i < 40 && !worker; i++) {
    const { targetInfos } = await send('Target.getTargets');
    worker = targetInfos.find((t) => t.type === 'service_worker' && t.url === `chrome-extension://${extId}/background.js`);
    if (!worker) await sleep(500);
  }
  if (!worker) throw new Error('The extension worker did not start in Chrome.');
  const { sessionId: sw } = await send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
  await send('Runtime.runIfWaitingForDebugger', {}, sw).catch(() => {});
  const r = await evaluate(sw, `globalThis.agentConnect(${JSON.stringify({ token: cfg.token, portalUrl: cfg.api })})`);
  if (!r?.ok) throw new Error('The extension did not connect to the sandbox board: ' + JSON.stringify(r));
  await evaluate(sw, `chrome.storage.local.set(${JSON.stringify(SETTINGS)})`);
  const version = await evaluate(sw, 'chrome.runtime.getManifest().version');
  const product = (await send('Browser.getVersion')).product;
  log(`extension ${version} connected to ${cfg.api} in ${product}`);
  const { targetId } = await send('Target.createTarget', { url: cfg.api + '/api/health' });
  const { sessionId: board } = await send('Target.attachToTarget', { targetId, flatten: true });
  for (;;) {
    await evaluate(board, `window.postMessage({ type: 'job-board:auto-apply' }, location.origin)`).catch((e) => DEBUG && log('debug wake', e.message));
    await evaluate(sw, `chrome.storage.local.set({ autoApplyAwakeUntil: Date.now() + 6 * 3600000 })`).catch((e) => DEBUG && log('debug awake', e.message));
    if (DEBUG)
      log('debug state', JSON.stringify(await evaluate(sw, `chrome.storage.local.get(['autoApply','autoApplyRun','autoApplyAwakeUntil','autoApplyLastPoll','portalUrl'])`).catch((e) => e.message)).slice(0, 300));
    await sleep(15_000);
  }
}

try {
  await (cfg.browser === 'chrome' ? withChrome() : withChromium());
} catch (err) {
  log('stopped:', err?.stack || err);
  process.send?.({ error: String(err?.message || err) });
  await stop().catch(() => {});
  process.exit(1);
}
