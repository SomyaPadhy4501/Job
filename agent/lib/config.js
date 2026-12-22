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
  // The autofill key for the extension in the agent's own browser, made with
  // the agent key on the board's Auto-apply page: the agent connects that
  // browser itself, so nothing is pasted there. '': connect it by hand.
  extensionToken: '',
  // Nothing is ever sent before you approve it: every application the
  // agent fills waits on the Queue page ("Approval needed"), where you read
  // it, change any answer and press Submit; then the agent sends exactly
  // that. (The old "mode", "minScore", "submitAts", "allowWarnings" and
  // "maxSubmitsPerRun" settings are gone with its auto-submit.)
  // true: the extension may sign in to and create accounts on job sites with
  // the job-site login you saved on the board (Autofill page), so Workday,
  // iCIMS, Oracle and the like need no clicks. Identity providers (Apple ID,
  // Google, Microsoft, LinkedIn) are never signed in to. The background
  // runner reads only this; in a Claude Code chat, Claude asks you first.
  accounts: false,
  // The background runner (npm run watch, lib/poll.js). With nothing to do it
  // looks at the queue at the board's shared times (`pollAfterSec`, hourly by
  // default), so one wake of the board's free database serves every user's
  // runner. false: every watchIntervalMs instead (a board without shared
  // times does that anyway).
  followBoardSlots: true,
  watchIntervalMs: 120_000,
  // How long the browser stays open with nothing to do.
  idleCloseMs: 10 * 60_000,
  // How often it looks while something is on the move: auto-apply jobs the
  // extension in its browser is doing, or applications that started waiting
  // for your approval or answer less than approvalWatchMs ago (approve within
  // that and it's sent at once; later, at the next shared time). A live board
  // still gets at most one request per 30 s (minIntervalMs).
  busyIntervalMs: 30_000,
  approvalWatchMs: 10 * 60_000,
  // "00:00-07:00": no idle looks in those hours (local time in timeZone, an
  // IANA name like "America/New_York"; "": this computer's zone). Work under
  // way carries on.
  quietHours: '',
  timeZone: '',
  // A newer agent on the board (lib/updates.js, looked for once a day):
  // "install" (default) runs the board's installer again with these keys and
  // settings (it checks each download's sha256, updates the agent and its
  // extension copy, then restarts; never over a git checkout); "notify" only
  // says so here and in Telegram; "off" never looks.
  autoUpdate: 'install',
  // Applications one runner pass works on before looking at the queue again.
  maxPerPass: 10,
  // "honest" or "aggressive": a company without a tailored resume gets one
  // before the fill (the board's /resumes/latex?tailor= page, in the agent's
  // browser; docs/resume-tailoring.md). "ask": stop once per company without
  // one, with a link to tailor it yourself. "off": never use a tailored
  // resume. "": use tailored resumes that exist, never make one.
  tailor: '',
  // Where tailored resumes are kept on this computer (never on the board's
  // server): pick the same folder on the board's Resumes page. "": the
  // "Tailored resumes" folder in your Documents.
  tailoredFolder: '',
  // true: the AI (the board's drafting, through the extension) writes
  // answers to open questions ("Why do you want to work here?"); they're
  // marked "Written by AI" in the application you approve, and you can
  // change each one there. false: open questions come to you empty.
  drafts: true,
  // true: a page the agent is stuck on (Next doesn't move it, or a list
  // doesn't word your answer the way you did) goes to the board's Gemini
  // with a screenshot, which names one step: the choice meaning your own
  // answer, or a button to press (never Submit), or giving up. At most 3
  // tries a page; anything it picks is marked on the Queue page. false:
  // those pages come to you.
  assist: true,
  // Milliseconds between requests to a non-loopback portal (the live site's
  // firewall blocks bursts: keep 30 s).
  minIntervalMs: 30_000,
  // chromium: Playwright's Chromium with extension/ loaded (works out of the
  // box). chrome: installed Google Chrome; load extension/ yourself once in
  // the agent's profile (chrome://extensions, Developer mode, Load unpacked).
  browser: 'chromium',
  chromePath: '',
  // true: no window, so the agent never takes over the screen while you
  // work. Anything that needs you (a sign-in only you can do, a bot check)
  // comes to the Queue page instead. false: a window you can watch.
  headless: true,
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
  extensionToken: 'JOBBOARD_EXTENSION_TOKEN',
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
