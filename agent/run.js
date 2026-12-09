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
// It submits only with "mode": "submit" in config.json and every rule in
// lib/rules.js passing; it signs in and creates accounts only with
// "accounts": true. Ctrl+C stops it (and closes its browser).
import { loadConfig, log, HOME } from './lib/config.js';
import { Portal } from './lib/portal.js';
import { Browser, lockHolder } from './lib/chrome.js';
import { applyItem, line } from './lib/pipeline.js';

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
  const todo = (q.items || []).filter((i) => i.status === 'queued').slice(0, config.maxPerPass);
  if (!todo.length) return 0;
  if (lockHolder()) {
    say('Claude Code is using the agent browser; the queue waits.');
    return 0;
  }
  const status = await browser.status();
  if (!status.connected) {
    await warn(
      'connect',
      "The Job Board extension in the apply agent's browser isn't connected, so the queue is waiting. In that browser window open the extension's side panel and paste an autofill token from the board's Settings."
    );
    return 0;
  }
  warned = '';
  let submitted = 0;
  let submitsLeft = q.submitsLeft ?? 0;
  for (const item of todo) {
    const claim = await portal.claim(item.id);
    if (!claim.claimed) {
      say(`  skipped ${item.company}: ${claim.reason}`);
      continue;
    }
    say(`→ ${item.company}: ${item.title}`);
    const r = await applyItem({
      config,
      portal,
      browser,
      item,
      accounts: !!config.accounts,
      allowSubmit: config.mode === 'submit',
      // "Submit it for me" in the Queue page's form: that one job, safety checks still on.
      approvals: true,
      submitsLeft,
      submittedThisRun: submitted,
    });
    if (r.outcome === 'submitted') {
      submitted += 1;
      submitsLeft -= 1;
    }
    say('  ' + line(r));
  }
  return todo.length;
}

say(
  `Apply agent watching your queue (mode ${config.mode}, accounts ${config.accounts ? 'on' : 'off'}, every ${Math.round(config.watchIntervalMs / 1000)} s). Settings: ${HOME}\\config.json. Ctrl+C stops it.`
);
if (!config.agentToken) {
  say('No agentToken in config.json: create one on the board (Auto-apply page), then start this again.');
  process.exit(1);
}
process.on('SIGINT', async () => {
  say('Stopping.');
  await browser.close();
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
