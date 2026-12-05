#!/usr/bin/env node
// Native-messaging host com.jobboard.bridge. Chrome starts it (through the
// bin/host wrapper install.sh writes) and talks to it over stdio:
// each message is a 32-bit little-endian length, then that many bytes of JSON.
// Nothing else may ever reach stdout, so console output goes to the log file.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  VERSION, RESUMES_DIR, APPLICATIONS_DIR, STATE_DIR, SKILL_FILE, RUN_PATH, HOME, findClaude, log,
} from './lib/paths.js';
import {
  startTailor, startAnswers, readStatus, cancel, active, setCurrentJob, currentJob,
} from './lib/jobs.js';
import { loadApplication, findApplications, recentApplications, resolveAppDir, formAnswers } from './lib/apps.js';
import { spawnSync } from 'node:child_process';

export const EXTENSION_ID = 'deleknoaeibijjmfngfobapnpbekhcel';
const MAX_FILE = 700 * 1024;
const MAX_IN = 4 * 1024 * 1024;

for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = (...a) => log(`console.${k}`, ...a.map(String));

// ---------- framing ----------

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  fs.writeSync(1, Buffer.concat([head, body]));
}

// ---------- helpers ----------

const fail = (error, message, extra = {}) => ({ ok: false, error, message, ...extra });

function appFrom(msg) {
  const id = msg.app || msg.application || msg.folder;
  return id ? loadApplication(id) : null;
}

// A file inside Applications/, resolved through symlinks, or null.
function safeFile(app, rel) {
  if (!app || !rel) return null;
  let real;
  try {
    real = fs.realpathSync(path.join(app.path, rel));
  } catch {
    return null;
  }
  const root = fs.realpathSync(APPLICATIONS_DIR);
  const inside = path.relative(root, real);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
  if (!real.startsWith(app.path + path.sep)) return null;
  return real;
}

const MIME = { '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.png': 'image/png' };

function openPath(target) {
  const p = spawn('/usr/bin/open', [target], { detached: true, stdio: 'ignore', env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME } });
  p.unref();
}

function claudeLink(q) {
  return `claude-cli://open?cwd=${encodeURIComponent(RESUMES_DIR)}&q=${encodeURIComponent(String(q || '').slice(0, 2000))}`;
}

// ---------- handlers ----------

const handlers = {
  ping() {
    return {
      ok: true,
      version: VERSION,
      host: 'com.jobboard.bridge',
      resumesDir: RESUMES_DIR,
      resumesFound: fs.existsSync(path.join(RESUMES_DIR, 'CLAUDE.md')),
      skillFound: fs.existsSync(SKILL_FILE),
      claude: findClaude(),
      stateDir: STATE_DIR,
      active: active(),
    };
  },

  'tailor.start'(msg) {
    if (!msg.force) {
      const existing = findApplications(msg.job || {}, { limit: 3 }).filter((a) => a.match !== 'title');
      if (existing.length) return fail('already_tailored', 'This job already has a tailored application. Send force: true to tailor it again.', { applications: existing });
    }
    return startTailor({ ...(msg.job || {}) }, { note: msg.note, force: !!msg.force });
  },

  'tailor.status'(msg) {
    const st = readStatus(msg.id);
    return st ? { ok: true, status: st } : fail('not_found', 'No such request.');
  },

  'tailor.cancel'(msg) {
    return cancel(msg.id);
  },

  'tailor.active'() {
    return { ok: true, status: active() };
  },

  'applications.find'(msg) {
    const job = msg.job || { url: msg.url, reqId: msg.reqId, company: msg.company, title: msg.title };
    return { ok: true, applications: findApplications(job, { limit: Math.min(10, Number(msg.limit) || 5) }) };
  },

  'applications.recent'(msg) {
    return { ok: true, applications: recentApplications(msg.limit) };
  },

  // The resume or cover letter PDF, base64, for the file input on the form.
  'file.get'(msg) {
    const app = appFrom(msg);
    if (!app) return fail('no_application', 'No such application folder.');
    if (!app.servable) return fail('not_servable', `This application isn't ready to send: ${app.notServable.join('; ')}`, { notServable: app.notServable });
    const name = msg.kind === 'cover' ? app.files.cover : msg.kind === 'resume' || !msg.kind ? app.files.resume : null;
    if (!name) return fail('no_file', `No ${msg.kind || 'resume'} PDF in this folder.`);
    const file = safeFile(app, name);
    if (!file) return fail('bad_path', 'That file is outside the application folder.');
    const st = fs.statSync(file);
    if (st.size > MAX_FILE) return fail('too_big', `The file is ${Math.round(st.size / 1024)} KB; the limit is 700 KB.`);
    return { ok: true, app: app.id, kind: msg.kind || 'resume', name, mime: MIME[path.extname(name).toLowerCase()] || 'application/octet-stream', size: st.size, base64: fs.readFileSync(file).toString('base64') };
  },

  // Text to show or paste: the cover letter as plain text, the form answers,
  // the report, the JD or the interview-chances note.
  'file.text'(msg) {
    const app = appFrom(msg);
    if (!app) return fail('no_application', 'No such application folder.');
    const KINDS = { cover: 'coverText', coverText: 'coverText', formAnswers: 'formAnswers', answers: 'formAnswers', report: 'report', jd: 'jd', chances: 'chances' };
    const key = KINDS[msg.kind];
    if (!key) return fail('bad_kind', 'kind must be cover, formAnswers, report, jd or chances.');
    if ((key === 'coverText' || key === 'formAnswers') && !app.servable) return fail('not_servable', `This application isn't ready to send: ${app.notServable.join('; ')}`, { notServable: app.notServable });
    const name = app.files[key];
    if (!name) return fail('no_file', `No ${msg.kind} file in this folder.`);
    const file = safeFile(app, name);
    if (!file) return fail('bad_path', 'That file is outside the application folder.');
    if (fs.statSync(file).size > MAX_FILE) return fail('too_big', 'The file is over 700 KB.');
    return { ok: true, app: app.id, kind: msg.kind, name, text: fs.readFileSync(file, 'utf8') };
  },

  open(msg) {
    const kind = msg.kind || 'folder';
    if (kind === 'claude') {
      const app = appFrom(msg);
      const job = currentJob()?.job;
      const q = msg.q || (app
        ? `Let's go over my tailored application in "Applications/${app.id}" (report.md, Needs your OK, the flags).`
        : `/tailor-resume Use the jobboard MCP tool current_job for the job I have open${job?.title ? ` (${job.title}${job.company ? ` at ${job.company}` : ''})` : ''}.`);
      openPath(claudeLink(q));
      return { ok: true, opened: 'claude' };
    }
    const app = appFrom(msg);
    if (!app) return fail('no_application', 'No such application folder.');
    const name = { resume: app.files.resume, cover: app.files.cover, report: app.files.report, folder: '.' }[kind];
    if (name === undefined) return fail('bad_kind', 'kind must be resume, cover, folder, report or claude.');
    if (!name) return fail('no_file', `No ${kind} in this folder.`);
    const file = name === '.' ? resolveAppDir(app.id) : safeFile(app, name);
    if (!file) return fail('bad_path', 'That file is outside the application folder.');
    openPath(file);
    return { ok: true, opened: kind };
  },

  'job.seen'(msg) {
    return setCurrentJob(msg.job || {}, msg.tab || {});
  },

  'answers.draft'(msg) {
    return startAnswers({ app: msg.app, questions: msg.questions, job: msg.job });
  },

  // The tailored form answers (form_answers.md), for Autofill to fill matching
  // questions. Only from a servable application.
  'answers.saved'(msg) {
    const app = appFrom(msg);
    if (!app) return fail('no_application', 'No such application folder.');
    if (!app.servable) return fail('not_servable', `This application isn't ready to send: ${app.notServable.join('; ')}`);
    return { ok: true, app: app.id, answers: formAnswers(app) };
  },

  // "I applied": the rulebook's After-applying step. tools/track.py sets the
  // status in app.json and rebuilds tracker.md; only those two paths are
  // committed. Never anything else in the resume repo.
  'applications.applied'(msg) {
    const app = appFrom(msg);
    if (!app) return fail('no_application', 'No such application folder.');
    if (app.blocked) return fail('blocked', 'This application was blocked; nothing was sent.');
    if (app.status && app.status !== 'Tailored') return { ok: true, app: app.id, status: app.status, changed: false };
    const env = { PATH: RUN_PATH, HOME, LANG: 'en_US.UTF-8' };
    const run = (cmd, args) => spawnSync(cmd, args, { cwd: RESUMES_DIR, env, encoding: 'utf8', timeout: 30_000 });
    const track = run('python3', ['tools/track.py', 'set', app.folder, 'status=Applied']);
    if (track.status !== 0) {
      log('track.py failed', track.stderr);
      return fail('track_failed', 'tools/track.py failed: ' + String(track.stderr || track.stdout || '').trim().slice(-300));
    }
    const paths = [path.posix.join('Applications', app.id), 'Applications/tracker.md'];
    const add = run('git', ['add', '--', ...paths]);
    const commit = add.status === 0
      ? run('git', ['commit', '-q', '-m', `${app.company || 'Application'} ${app.role || ''}: applied`.replace(/\s+/g, ' ').trim(), '--', ...paths])
      : add;
    if (commit.status !== 0) log('applied: git commit failed', commit.stderr || commit.stdout);
    return { ok: true, app: app.id, status: 'Applied', changed: true, committed: commit.status === 0 };
  },

  'answers.status'(msg) {
    const st = readStatus(msg.id);
    return st ? { ok: true, status: st } : fail('not_found', 'No such request.');
  },
};

async function handle(msg) {
  const type = msg && msg.type;
  const fn = handlers[type];
  if (!fn) return fail('unknown_type', `Unknown message type: ${type}`);
  try {
    return await fn(msg);
  } catch (e) {
    log('handler error', type, String(e && e.stack || e));
    return fail('internal', String(e && e.message || e));
  }
}

// ---------- main loop ----------

function main() {
  // Chrome passes the calling extension's origin as the first argument.
  const origin = process.argv.slice(2).find((a) => a.startsWith('chrome-extension://'));
  if (!origin || origin.replace(/\/$/, '') !== `chrome-extension://${EXTENSION_ID}`) {
    log('refused origin', origin || '(none)');
    send(fail('forbidden', 'This host only answers the Job Board extension.'));
    process.exit(1);
  }

  let buf = Buffer.alloc(0);
  let busy = Promise.resolve();
  process.stdin.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (len > MAX_IN) {
        send(fail('too_big', 'Message too large.'));
        process.exit(1);
      }
      if (buf.length < 4 + len) break;
      const body = buf.subarray(4, 4 + len).toString('utf8');
      buf = buf.subarray(4 + len);
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        busy = busy.then(() => send(fail('bad_json', 'Message was not JSON.')));
        continue;
      }
      busy = busy.then(async () => {
        const res = await handle(msg);
        if (msg && msg.nonce !== undefined) res.nonce = msg.nonce;
        res.type = res.type || msg.type;
        send(res);
      });
    }
  });
  process.stdin.on('end', () => busy.then(() => process.exit(0)));
}

main();
