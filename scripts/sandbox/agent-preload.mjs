// Preload for the real apply agent runner in the sandbox:
//   node --import ./scripts/sandbox/agent-preload.mjs agent/run.js
// with JOBBOARD_AGENT_HOME (its config.json names the sandbox board) and
// SANDBOX_SITES / SANDBOX_LOG set by run.mjs. run.js and agent/lib run
// unchanged; only this process's Chromium gets the sandbox network rules
// (net.mjs): the host-resolver lock on its command line and the request
// routing to the fake employers, before any page opens. An IPC "stop" from
// run.mjs ends the runner the way Ctrl+C does (its browser closes first).
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOCK_ARGS, playwrightRoute } from './net.mjs';
import { REPO } from './board.mjs';

const SITES = process.env.SANDBOX_SITES;
const LOG = process.env.SANDBOX_LOG;
if (!SITES || !LOG || !process.env.JOBBOARD_AGENT_HOME) throw new Error('agent-preload.mjs is started by scripts/sandbox/run.mjs.');
const log = (line) => appendFileSync(LOG, `${new Date().toISOString().slice(11, 19)} [agent net] ${line}\n`);

// The same module instance agent/lib/chrome.js imports ('playwright-core'
// from agent/node_modules).
const { chromium } = await import(pathToFileURL(join(REPO, 'agent', 'node_modules', 'playwright-core', 'index.mjs')).href);
const launch = chromium.launchPersistentContext.bind(chromium);
chromium.launchPersistentContext = async (dir, options = {}) => {
  const ctx = await launch(dir, { ...options, args: [...(options.args || []), ...LOCK_ARGS] });
  await ctx.route('**/*', playwrightRoute(SITES, log));
  log('agent browser started with the sandbox network rules');
  return ctx;
};

process.on('message', (m) => {
  if (m === 'stop') process.emit('SIGTERM', 'SIGTERM');
});
