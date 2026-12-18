#!/usr/bin/env node
// The background runner: `npm run watch` (or `node run.js --once`).
//
// Looks at your apply queue every couple of minutes. Each new `queued` item
// (added on the board, from Telegram's Queue button or by Claude) is worked
// from start to finish by lib/pipeline.js: no Claude, no tokens. What comes
// out (submitted, filled and waiting for your Submit, or the questions that
// need you) is sent to your Telegram chat by the server, and shown on the
// board's Queue page. Answer the questions in Telegram and the item comes
// back as `queued`; the runner fills it again with your answers.
//
// It submits only an application you approved on the Queue page; it signs
// in and creates accounts only with "accounts": true. Ctrl+C (or a plain
// kill) stops it and closes its browser. Only one runner works the queue:
// a second one started meanwhile says so and stops, since two would claim
// the same application and get in each other's way.
import { readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, log, HOME } from './lib/config.js';
import { Portal } from './lib/portal.js';
import { Browser, lockHolder } from './lib/chrome.js';
import { applyItem, line } from './lib/pipeline.js';

// One runner at a time (runner.lock: its process id while it runs).
const RUNNER_LOCK = join(HOME, 'runner.lock');
function otherRunner() {
  try {
    const { pid } = JSON.parse(readFileSync(RUNNER_LOCK, 'utf8'));
    if (!pid || pid === process.pid) return 0;
    process.kill(pid, 0); // throws when no such process
    return pid;
  } catch (err) {
    return err?.code === 'EPERM' ? 1 : 0;
  }
}
{
  const pid = otherRunner();
  if (pid) {
    console.log(`Another apply agent runner is already working your queue (process ${pid}). Stop that one first (Ctrl+C in its window), or leave it running: one is enough.`);
    process.exit(1);
  }
  mkdirSync(HOME, { recursive: true });
  writeFileSync(RUNNER_LOCK, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  process.on('exit', () => {
    try {
      if (JSON.parse(readFileSync(RUNNER_LOCK, 'utf8')).pid === process.pid) rmSync(RUNNER_LOCK, { force: true });
    } catch {}
  });
}

const config = loadConfig();
const portal = new Portal(config);
const browser = new Browser(config, 'watch');
const once = process.argv.includes('--once');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function say(...parts) {
  const t = parts.join(' ');
  console.log(`[${new Date().toLocaleTimeString()}] ${t}`);
  log('watch', t);
}

// A setup problem is said once (here and in Telegram), not every pass.
let warned = '';
async function warn(key, text) {
  if (warned === key) return;
  warned = key;
  say('!', text);
  await portal.notify(text).catch((err) => log('notify failed', err.message));
}

async function pass() {
  const q = await portal.queue();
  // Applications you approved go first (sent now), then queued ones (filled
  // for your approval).
  const items = q.items || [];
  const todo = [...items.filter((i) => i.status === 'approved'), ...items.filter((i) => i.status === 'queued')].slice(0, config.maxPerPass);
  if (!todo.length) return 0;
  if (lockHolder()) {
    say('Claude Code is using the agent browser; the queue waits.');
    return 0;
  }
  let status = await browser.status();
  // Connected by itself from config.json (no window needed), else told once.
  if (!status.connected && config.autofillToken) {
    await browser.connect(config.autofillToken).catch((err) => log('connect failed', err.message));
    status = await browser.status();
  }
  if (!status.connected) {
    await warn(
      'connect',
      config.autofillToken
        ? "The Job Board extension in the apply agent's browser couldn't connect with the autofillToken in config.json, so the queue is waiting. Make a new autofill token on the board's Settings page and put it there."
        : "The Job Board extension in the apply agent's browser isn't connected, so the queue is waiting. Put an autofill token from the board's Settings page in config.json as \"autofillToken\" and the agent connects it by itself."
    );
    return 0;
  }
  warned = '';
  for (const item of todo) {
    const claim = await portal.claim(item.id);
    if (!claim.claimed) {
      say(`  skipped ${item.company}: ${claim.reason}`);
      continue;
    }
    say(`${item.status === 'approved' ? '↗ sending' : '→'} ${item.company}: ${item.title}`);
    const r = await applyItem({ config, portal, browser, item, accounts: !!config.accounts });
    say('  ' + line(r));
  }
  return todo.length;
}

say(
  `Apply agent watching your queue (${config.headless ? 'no window' : 'visible window'}, accounts ${config.accounts ? 'on' : 'off'}, AI drafts ${config.drafts !== false ? 'on' : 'off'}, every ${Math.round(config.watchIntervalMs / 1000)} s). Settings: ${HOME}\\config.json. Ctrl+C stops it.`
);
if (!config.agentToken) {
  say('No agentToken in config.json: create one on the board (Auto-apply page), then start this again.');
  process.exit(1);
}
// Ctrl+C, and a plain kill too: the browser's own handler would otherwise
// close only the browser and leave this runner going.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, async () => {
    say('Stopping.');
    await browser.close().catch(() => {});
    process.exit(0);
  });

for (;;) {
  try {
    await pass();
  } catch (err) {
    log('pass failed', err?.stack || err);
    await warn('error:' + err?.message, `The apply agent couldn't work the queue: ${String(err?.message || err).slice(0, 300)}`);
  }
  if (once) break;
  // Close an idle browser, unless a filled form is waiting in one of its tabs.
  if (browser.context && browser.liveTabs() === 0 && Date.now() - browser.lastUsed > config.idleCloseMs) {
    await browser.close();
    say('Browser closed (nothing to do).');
  }
  await sleep(config.watchIntervalMs);
}
await browser.close();
process.exit(0);
