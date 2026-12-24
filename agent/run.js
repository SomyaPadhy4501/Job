#!/usr/bin/env node
// The background runner: `npm run watch`, `node run.js --once` (one pass), or
// `node run.js --window <minutes>` (for a platform that starts it on a
// schedule: works the queue, watches for your approvals, and stops once
// nothing is on the move or the window is up).
//
// Looks at your apply queue at the board's shared times while idle (hourly
// by default; lib/poll.js), every 30 s while something is on the move. Each
// new `queued` item
// (added on the board or from Telegram's Queue button) is worked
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
import { readFileSync, writeFileSync, rmSync, mkdirSync, existsSync, openSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig, log, HOME, REPO } from './lib/config.js';
import { Portal } from './lib/portal.js';
import { Browser, lockHolder } from './lib/chrome.js';
import { applyItem, line } from './lib/pipeline.js';
import { isBusy, nextPoll, windowDone } from './lib/poll.js';
import { installerCommand, updateDue, updateMessage, updatePlan } from './lib/updates.js';

const AGENT_DIR = dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(readFileSync(join(AGENT_DIR, 'package.json'), 'utf8')).version;

// Exit code 3: nothing to run (another runner, or no key). The Linux service
// (startup.js) doesn't restart on it.
const NOTHING_TO_RUN = 3;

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
    process.exit(NOTHING_TO_RUN);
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
const portal = new Portal(config, { version: VERSION });
const browser = new Browser(config, 'watch');
const once = process.argv.includes('--once');
// --window <minutes>: stop when nothing is on the move, or after that long.
const windowAt = process.argv.indexOf('--window');
const windowMinutes = windowAt > 0 ? Number(process.argv[windowAt + 1]) : 0;
if (windowAt > 0 && !(windowMinutes > 0)) {
  console.log('--window needs a number of minutes, e.g. --window 15.');
  process.exit(NOTHING_TO_RUN);
}
const deadline = windowMinutes > 0 ? Date.now() + windowMinutes * 60_000 : 0;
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

// The next look comes sooner (busyIntervalMs) while something is on the
// move: auto-apply jobs under way, or applications waiting on you since
// less than approvalWatchMs (your approval or answer may come any moment).
// Idle, it asks at the board's next shared time (`hint`, lib/poll.js).
let busy = false;
let hint = null;

async function pass() {
  // A board that didn't answer gives no shared time: the next look comes
  // after watchIntervalMs, not at once.
  hint = null;
  const q = await portal.queue();
  hint = Number.isFinite(q.pollAfterSec) ? { pollAfterSec: q.pollAfterSec, at: Date.now() } : null;
  // Applications you approved go first (sent now), then queued ones (filled
  // for your approval).
  const items = q.items || [];
  // Auto-apply's jobs (Greenhouse, Lever, Ashby…), as counts only: the
  // extension in this browser does them, and no board page here wakes it.
  const auto = q.autoApply || {};
  busy = isBusy(q, Date.now(), config.approvalWatchMs);
  // Its windows aren't the agent's tabs: the browser stays open for them.
  if (auto.moving > 0 && browser.context) browser.lastUsed = Date.now();
  // Nor may the browser be reopened under them (showWindow, hideWindow).
  browser.autoApplyBusy = auto.moving > 0 || auto.ready > 0;
  const todo = [...items.filter((i) => i.status === 'approved'), ...items.filter((i) => i.status === 'queued')].slice(0, config.maxPerPass);
  if (!todo.length && !(auto.ready > 0)) return 0;
  if (lockHolder()) {
    say('A check script is using the agent browser; the queue waits.');
    return 0;
  }
  const status = await browser.status();
  if (!status.connected) {
    await warn(
      'connect',
      "The queue is waiting: the Job Board extension in the agent's browser isn't connected" +
        (status.connectError === 'refused'
          ? ' (the board turned its key off)'
          : status.connectError
            ? ` (${status.connectError})`
            : '') +
        ". On the board's Auto-apply page press Connect the agent, run the settings command it shows, and start the agent again. (Or in that browser open the extension's side panel and press Connect to the job board.)"
    );
    return 0;
  }
  warned = '';
  // What this pass set going: the next look then comes soon, to watch it.
  let started = 0;
  if (auto.ready > 0) {
    const r = await browser.wakeAutoApply().catch((err) => ({ ok: false, error: err?.message }));
    if (r?.ok) {
      started += 1;
      say(`Auto-apply: ${auto.ready} job${auto.ready === 1 ? '' : 's'} for this browser's extension${r.running ? ' (one in progress)' : ''}.`);
    } else log('auto-apply wake failed', r?.error);
  }
  for (const item of todo) {
    const claim = await portal.claim(item.id);
    if (!claim.claimed) {
      say(`  skipped ${item.company}: ${claim.reason}`);
      continue;
    }
    started += 1;
    say(`${item.status === 'approved' ? '↗ sending' : '→'} ${item.company}: ${item.title}`);
    const r = await applyItem({ config, portal, browser, item, accounts: !!config.accounts });
    say('  ' + line(r));
    // A window a security check needed goes away with its application. Not
    // while it holds something for you: a question, or a page to finish.
    if (['awaiting_approval', 'submitted'].includes(r.outcome)) await browser.hideWindow();
  }
  return started;
}

const cadence = config.followBoardSlots === false ? `every ${Math.round(config.watchIntervalMs / 1000)} s` : "idle checks at the board's shared times";
say(
  `Apply agent watching your queue (${config.headless ? 'no window' : 'visible window'}, accounts ${config.accounts ? 'on' : 'off'}, AI drafts ${config.drafts !== false ? 'on' : 'off'}, ${deadline ? `for at most ${windowMinutes} min` : cadence}${config.quietHours && !deadline ? `, quiet ${config.quietHours}` : ''}). Settings: ${join(HOME, 'config.json')}. Ctrl+C stops it.`
);
if (!config.agentToken) {
  say('No agentToken in config.json: create one on the board (Auto-apply page), then start this again.');
  process.exit(NOTHING_TO_RUN);
}

// With nothing to do, every 15 minutes at most: is a newer agent on the
// board? By default it installs it at once (lib/updates.js; update.json in
// HOME remembers when it looked and which version it told you about).
const UPDATE_STATE = join(HOME, 'update.json');
async function lookForUpdate() {
  const mode = config.autoUpdate || 'install';
  if (mode === 'off') return;
  let state = {};
  try {
    state = JSON.parse(readFileSync(UPDATE_STATE, 'utf8'));
  } catch {}
  if (!updateDue(state, Date.now())) return;
  const latest = await portal
    .request('/downloads/agent.json')
    .then((j) => j?.version)
    .catch((err) => log('update check failed', err.message));
  state.checkedAt = new Date().toISOString();
  const checkout = existsSync(join(REPO, '.git'));
  const plan = latest
    ? updatePlan({ mode, current: VERSION, latest, told: state.told, checkout, keys: !!(config.agentToken && config.extensionToken) })
    : 'none';
  if (plan === 'notify') {
    state.told = latest;
    const text = updateMessage({ current: VERSION, latest, checkout });
    say(text);
    await portal.notify(text).catch((err) => log('notify failed', err.message));
  }
  writeFileSync(UPDATE_STATE, JSON.stringify(state));
  if (plan !== 'install') return;
  const logFile = join(HOME, 'update.out');
  const cmd = installerCommand({ platform: process.platform, site: config.portalUrl, dir: AGENT_DIR, config, underSystemd: !!process.env.INVOCATION_ID, out: logFile });
  if (!cmd) return log('update: no safe installer command for', config.portalUrl);
  say(`Updating to ${latest}: the board's installer stops this runner and starts the new one (output in ${(cmd.logs ?? [logFile]).join(' and ')}).`);
  const env = { ...process.env, ...cmd.env };
  // On Windows the command writes its own logs and must not be detached
  // (updates.js says why); elsewhere it is detached and logs to update.out.
  const out = cmd.detached ? openSync(logFile, 'a') : 'ignore';
  const child = spawn(cmd.command, cmd.args, { detached: cmd.detached, stdio: ['ignore', out, out], env, windowsHide: true });
  child.on('error', (err) => log('update failed to start', err.message));
  child.unref();
}

// Said when the runner settles into waiting, not every hour.
let lastWhy = '';
function tellIdle(next) {
  const when = new Date(Date.now() + next.delayMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const text =
    next.why === 'quiet'
      ? `Quiet hours: next look about ${when}.`
      : next.why === 'slot'
        ? `Nothing to do: next look about ${when}, the board's shared time.`
        : '';
  if (text && next.why !== lastWhy) say(text);
  else if (text) log('watch', text);
  lastWhy = next.why;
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
  let worked = 0;
  try {
    worked = await pass();
  } catch (err) {
    log('pass failed', err?.stack || err);
    await warn('error:' + err?.message, `The apply agent couldn't work the queue: ${String(err?.message || err).slice(0, 300)}`);
  }
  if (once) break;
  if (deadline && windowDone({ now: Date.now(), deadline, busy, worked })) break;
  if (!deadline && !busy && !worked) await lookForUpdate().catch((err) => log('update check failed', err?.message));
  // Close an idle browser, unless a filled form is waiting in one of its tabs.
  if (browser.context && browser.liveTabs() === 0 && Date.now() - browser.lastUsed > config.idleCloseMs) {
    await browser.close();
    say('Browser closed (nothing to do).');
  }
  // A pass that worked left applications waiting for you: watch for them.
  // A scheduled run (--window) leaves quiet hours to its schedule.
  const next = nextPoll({
    now: Date.now(),
    busy: busy || worked > 0,
    hint,
    config: deadline ? { ...config, quietHours: '' } : config,
  });
  if (deadline && Date.now() + next.delayMs >= deadline) break;
  tellIdle(next);
  await sleep(next.delayMs);
}
if (deadline) say('Done for this run.');
await browser.close();
process.exit(0);
