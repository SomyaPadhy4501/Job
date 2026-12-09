// Settings for the apply agent: %USERPROFILE%\.jobboard-agent\config.json
// (or $JOBBOARD_AGENT_HOME/config.json), then environment variables.
import { readFileSync, readdirSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOME = process.env.JOBBOARD_AGENT_HOME || join(homedir(), '.jobboard-agent');
export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// The extension: extension/ in the repo, or the job-board-extension folder
// unzipped next to the downloaded job-board-agent folder. Windows "Extract
// All" nests it ("job-board-extension (1)\job-board-extension"), so a folder
// named job-board-extension* one level down counts too.
function findExtension() {
  const direct = [join(REPO, 'extension'), join(REPO, 'job-board-extension')];
  let siblings = [];
  try {
    siblings = readdirSync(REPO, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^job-board-extension/i.test(d.name))
      .flatMap((d) => [join(REPO, d.name), join(REPO, d.name, 'job-board-extension')]);
  } catch {}
  return [...direct, ...siblings].find((d) => existsSync(join(d, 'manifest.json'))) || join(REPO, 'extension');
}
const EXTENSION_DIR = findExtension();

export const DEFAULTS = {
  portalUrl: 'https://job-two-xi.vercel.app',
  agentToken: '',
  // dry_run: decide and report "would submit", never press Submit.
  // submit: may press Submit on applications every rule passes.
  mode: 'dry_run',
  // The server's resume score (0-100) a job needs.
  minScore: 75,
  // Systems the agent may submit on ("*": any). Others are only prepared.
  submitAts: ['greenhouse', 'lever', 'ashby', 'workday', 'smartrecruiters', 'workable'],
  // true: the extension may sign in to and create accounts on job sites with
  // the job-site login you saved on the board (Autofill page), so Workday,
  // iCIMS, Oracle and the like need no clicks. Identity providers (Apple ID,
  // Google, Microsoft, LinkedIn) are never signed in to. The background
  // runner reads only this; in a Claude Code chat, Claude asks you first.
  accounts: false,
  // The background runner (npm run watch): how often it looks at the queue,
  // and how long the browser stays open with nothing to do.
  watchIntervalMs: 120_000,
  idleCloseMs: 10 * 60_000,
  // Applications one runner pass works on before looking at the queue again.
  maxPerPass: 10,
  // "honest" or "aggressive": a company without a tailored resume gets one
  // before the fill (the board's /resumes/latex?tailor= page, in the agent's
  // browser; docs/resume-tailoring.md). "ask": stop once per company without
  // one, with a link to tailor it yourself. "off": never use a tailored
  // resume. "": use tailored resumes that exist, never make one.
  tailor: '',
  // Match checks (kind) whose "warn" still counts as fine, e.g. ["years"].
  allowWarnings: [],
  // Most applications one run may submit (the server has its own daily cap).
  maxSubmitsPerRun: 5,
  // Milliseconds between requests to a non-loopback portal (the live site's
  // firewall blocks bursts: keep 30 s).
  minIntervalMs: 30_000,
  // chromium: Playwright's Chromium with extension/ loaded (works out of the
  // box). chrome: installed Google Chrome; load extension/ yourself once in
  // the agent's profile (chrome://extensions, Developer mode, Load unpacked).
  browser: 'chromium',
  chromePath: '',
  // Shown on screen so you can watch and step in; true only for tests.
  headless: false,
  profileDir: join(HOME, 'chrome-profile'),
  extensionDir: EXTENSION_DIR,
};

function fromFile() {
  try {
    // Windows PowerShell 5.1 writes UTF-8 with a byte-order mark.
    return JSON.parse(readFileSync(join(HOME, 'config.json'), 'utf8').replace(/^﻿/, ''));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`Can't read ${join(HOME, 'config.json')}: ${err.message}`);
  }
}

const ENV = {
  portalUrl: 'JOBBOARD_PORTAL',
  agentToken: 'JOBBOARD_AGENT_TOKEN',
  mode: 'JOBBOARD_AGENT_MODE',
  browser: 'JOBBOARD_BROWSER',
  chromePath: 'JOBBOARD_CHROME_PATH',
  profileDir: 'JOBBOARD_PROFILE_DIR',
};

export function loadConfig() {
  const c = { ...DEFAULTS, ...fromFile() };
  for (const [key, name] of Object.entries(ENV)) if (process.env[name]) c[key] = process.env[name];
  c.portalUrl = String(c.portalUrl).replace(/\/+$/, '');
  const u = new URL(c.portalUrl);
  c.loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !c.loopback) throw new Error('portalUrl must be https (or a loopback dev server).');
  if (!['dry_run', 'submit'].includes(c.mode)) c.mode = 'dry_run';
  if (c.loopback) c.minIntervalMs = Math.min(c.minIntervalMs, 0);
  else c.minIntervalMs = Math.max(30_000, Number(c.minIntervalMs) || 30_000);
  return c;
}

export function log(...parts) {
  try {
    mkdirSync(HOME, { recursive: true });
    appendFileSync(join(HOME, 'agent.log'), `${new Date().toISOString()} ${parts.join(' ')}\n`);
  } catch {}
}
