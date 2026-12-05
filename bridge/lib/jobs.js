// Starting, watching and cancelling background runs. Used by host.js (Chrome)
// and mcp.js (Claude Code). The run itself is run.js, started detached so it
// outlives the short-lived host process Chrome spawns for each message.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  BRIDGE_DIR, LOCK_FILE, CURRENT_FILE, STATE_DIR, REQUESTS_DIR,
  requestDir, ensureDir, readJson, writeJson, log,
} from './paths.js';
import { loadApplication } from './apps.js';

export const MAX_JD = 100 * 1024;
export const TAILOR_STEPS = ['queued', 'starting', 'intake', 'parse', 'resume', 'build', 'cover', 'chances', 'report', 'done'];

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

const str = (v, max = 2000) => (v == null ? null : String(v).replace(/\u0000/g, '').slice(0, max).trim() || null);

// Only the fields the bridge uses, each length-capped. The description is the
// page text, kept verbatim apart from NUL bytes and the size cap.
export function cleanJob(job) {
  if (!job || typeof job !== 'object') throw new Error('job is missing');
  let url = str(job.url, 2048);
  if (url && !/^https?:\/\//i.test(url)) url = null;
  const description = job.description == null ? null : String(job.description).replace(/\u0000/g, '').slice(0, MAX_JD);
  return {
    url,
    title: str(job.title, 300),
    company: str(job.company, 200),
    location: str(job.location, 300),
    reqId: str(job.reqId, 80),
    posted: str(job.posted, 80),
    deadline: str(job.deadline, 80),
    salary: str(job.salary, 200),
    source: str(job.source, 80),
    description,
  };
}

export function newId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

export function readLock() {
  const lock = readJson(LOCK_FILE, null);
  if (!lock) return null;
  return pidAlive(lock.pid) ? lock : null;
}

export function readStatus(id) {
  const dir = requestDir(id);
  const st = readJson(path.join(dir, 'status.json'), null);
  if (!st) return null;
  // A runner that died without writing a final state (killed, reboot).
  if (['queued', 'running'].includes(st.state) && st.runnerPid && !pidAlive(st.runnerPid) && Date.now() - Date.parse(st.updatedAt || 0) > 5000) {
    st.state = 'error';
    st.error = st.error || 'the runner stopped without finishing';
  }
  if (st.state === 'queued' && !st.runnerPid && Date.now() - Date.parse(st.createdAt || 0) > 30_000) {
    st.state = 'error';
    st.error = 'the runner never started';
  }
  if (st.folder) st.application = loadApplication(st.folder);
  return st;
}

function spawnRunner(id) {
  ensureDir(STATE_DIR);
  const out = fs.openSync(path.join(requestDir(id), 'runner.log'), 'a', 0o600);
  const child = spawn(process.execPath, [path.join(BRIDGE_DIR, 'run.js'), id], {
    detached: true,
    stdio: ['ignore', out, out],
    cwd: STATE_DIR,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: process.env.HOME,
      USER: process.env.USER || process.env.LOGNAME,
      LOGNAME: process.env.LOGNAME || process.env.USER,
      TMPDIR: process.env.TMPDIR || '/tmp',
      // JOBBOARD_RESUMES_DIR, JOBBOARD_STATE_DIR, JOBBOARD_CLAUDE_BIN, JOBBOARD_RESTRICTED, JOBBOARD_TIMEOUT_MS
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('JOBBOARD_'))),
    },
  });
  child.unref();
  fs.closeSync(out);
  return child.pid;
}

function start(kind, payload) {
  const active = readLock();
  if (active) {
    return { ok: false, error: 'busy', message: 'Another run is still going. Wait for it or cancel it.', active: readStatus(active.id) };
  }
  const id = newId();
  const dir = ensureDir(requestDir(id));
  const now = new Date().toISOString();
  writeJson(path.join(dir, 'request.json'), { id, kind, createdAt: now, ...payload });
  writeJson(path.join(dir, 'status.json'), { id, kind, state: 'queued', step: 'queued', steps: kind === 'tailor' ? TAILOR_STEPS : ['queued', 'starting', 'drafting', 'done'], createdAt: now, updatedAt: now });
  const pid = spawnRunner(id);
  log('started', kind, id, 'runner', pid);
  return { ok: true, id, status: readStatus(id) };
}

export function startTailor(job, opts = {}) {
  const j = cleanJob(job);
  if (!j.description || j.description.length < 200) {
    return { ok: false, error: 'no_description', message: 'The job description text is missing or too short to tailor from.' };
  }
  return start('tailor', { job: j, note: str(opts.note, 2000), force: !!opts.force });
}

// Form questions to draft answers for. Sponsorship, EEO and other questions
// only the user can answer are never drafted (run.js enforces it again).
export function startAnswers({ app, questions, job } = {}) {
  const folder = app ? loadApplication(app) : null;
  if (!folder) return { ok: false, error: 'no_application', message: 'Pick a tailored application first.' };
  if (!Array.isArray(questions) || !questions.length) return { ok: false, error: 'no_questions', message: 'No questions were sent.' };
  const qs = questions.slice(0, 60).map((q, i) => ({
    id: str(q?.id, 200) || `q${i + 1}`,
    label: str(q?.label, 1000) || '',
    type: str(q?.type, 40) || 'text',
    options: Array.isArray(q?.options) ? q.options.slice(0, 50).map((o) => str(o, 300)).filter(Boolean) : [],
    required: !!q?.required,
    maxLength: Number.isInteger(q?.maxLength) && q.maxLength > 0 ? q.maxLength : null,
  })).filter((q) => q.label);
  if (!qs.length) return { ok: false, error: 'no_questions', message: 'None of the questions had a label.' };
  return start('answers', { app: folder.id, questions: qs, job: job ? cleanJob(job) : null });
}

export function cancel(id) {
  const st = readStatus(id);
  if (!st) return { ok: false, error: 'not_found' };
  if (!['queued', 'running'].includes(st.state)) return { ok: true, status: st };
  fs.writeFileSync(path.join(requestDir(id), 'cancel'), new Date().toISOString());
  let signalled = false;
  if (st.runnerPid && pidAlive(st.runnerPid)) {
    try { process.kill(st.runnerPid, 'SIGTERM'); signalled = true; } catch { /* gone */ }
  }
  if (!signalled && st.claudePid && pidAlive(st.claudePid)) {
    try { process.kill(-st.claudePid, 'SIGTERM'); signalled = true; } catch { /* gone */ }
  }
  log('cancel', id, signalled ? 'signalled' : 'flag only');
  return { ok: true, status: readStatus(id) };
}

export function active() {
  const lock = readLock();
  return lock ? readStatus(lock.id) : null;
}

export function recentRequests(limit = 10) {
  let ids = [];
  try { ids = fs.readdirSync(REQUESTS_DIR); } catch { return []; }
  return ids.sort().reverse().slice(0, limit).map((id) => {
    try { return readStatus(id); } catch { return null; }
  }).filter(Boolean);
}

export function setCurrentJob(job, tab = {}) {
  const j = cleanJob(job);
  writeJson(CURRENT_FILE, { seenAt: new Date().toISOString(), tab: { url: str(tab.url, 2048), title: str(tab.title, 300) }, job: j });
  return { ok: true };
}

export function currentJob() {
  return readJson(CURRENT_FILE, null);
}
