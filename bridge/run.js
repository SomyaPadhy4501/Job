#!/usr/bin/env node
// The detached runner: `node run.js <request id>`. host.js (or mcp.js) starts
// it with detached:true and forgets it. It owns, for one request:
//   - the lock (one Claude run at a time),
//   - requests/<id>/status.json (what the extension polls),
//   - the 30-minute timeout and cancel (it kills Claude's whole process group),
//   - the tamper check on the rulebook, master, tools, prompts and the skill,
//   - index.json (which request made which application folder),
//   - turning Claude's stream-json into steps the extension can show.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  RESUMES_DIR, INBOX_DIR, LOCK_FILE, INDEX_FILE, requestDir, ensureDir, readJson, writeJson, findClaude, log,
} from './lib/paths.js';
import { fingerprint, diff } from './lib/tamper.js';
import { appDirs, resolveAppDir, loadApplication, readIndex } from './lib/apps.js';
import { TAILOR_STEPS, pidAlive } from './lib/jobs.js';
import {
  runEnv, claudeArgs, tailorSettings, answersSettings, TAILOR_TOOLS, ANSWER_TOOLS,
  inboxJd, tailorPrompt, answersPrompt, ANSWER_SCHEMA, USER_ONLY, writeFileSecure,
} from './lib/claude.js';

const TIMEOUT_MS = Number(process.env.JOBBOARD_TIMEOUT_MS) || 30 * 60 * 1000;
const ANSWERS_TIMEOUT_MS = 10 * 60 * 1000;
const KILL_GRACE_MS = 10_000;
const MAX_STREAM_BYTES = 20 * 1024 * 1024;

const id = process.argv[2];
const dir = requestDir(id);
const statusFile = path.join(dir, 'status.json');
const request = readJson(path.join(dir, 'request.json'));
if (!request) {
  console.error('no request.json for', id);
  process.exit(2);
}
const kind = request.kind === 'answers' ? 'answers' : 'tailor';
const inbox = path.join(INBOX_DIR, id);

let status = readJson(statusFile, {}) || {};
function update(patch) {
  status = { ...status, ...patch, updatedAt: new Date().toISOString() };
  try { writeJson(statusFile, status); } catch (e) { log('status write failed', id, String(e)); }
}

// ---------- lock ----------

let haveLock = false;
function takeLock() {
  const mine = JSON.stringify({ id, pid: process.pid, kind, since: new Date().toISOString() });
  for (let i = 0; i < 2; i++) {
    try {
      ensureDir(path.dirname(LOCK_FILE));
      fs.writeFileSync(LOCK_FILE, mine, { flag: 'wx', mode: 0o600 });
      haveLock = true;
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const held = readJson(LOCK_FILE, null);
      if (held && pidAlive(held.pid) && held.id !== id) return false;
      try { fs.unlinkSync(LOCK_FILE); } catch { /* raced */ }
    }
  }
  return false;
}
function dropLock() {
  if (!haveLock) return;
  const held = readJson(LOCK_FILE, null);
  if (held && held.id === id) { try { fs.unlinkSync(LOCK_FILE); } catch { /* gone */ } }
  haveLock = false;
}

// ---------- the child ----------

let child = null;
let finalState = null; // set by cancel/timeout before the child exits
let killTimer = null;

function killGroup(sig) {
  if (!child || child.exitCode !== null) return;
  try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } }
}
function stop(state, why) {
  if (finalState) return;
  finalState = { state, why };
  log('stopping', id, state, why);
  update({ state: 'running', stopping: state, activity: why });
  killGroup('SIGTERM');
  killTimer = setTimeout(() => killGroup('SIGKILL'), KILL_GRACE_MS);
}
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => {
    if (child) stop('cancelled', 'Cancelled');
    else { update({ state: 'cancelled', finishedAt: new Date().toISOString() }); cleanup(); process.exit(0); }
  });
}

function cleanup() {
  // The JD lives on in the application's own jd.md and in the request folder.
  try { fs.rmSync(inbox, { recursive: true, force: true }); } catch { /* fine */ }
  try { if (fs.existsSync(INBOX_DIR) && fs.readdirSync(INBOX_DIR).length === 0) fs.rmdirSync(INBOX_DIR); } catch { /* fine */ }
  dropLock();
}

// ---------- stream-json → steps ----------

const STEP_OF = TAILOR_STEPS.reduce((m, s, i) => ((m[s] = i), m), {});

function stepFor(name, input = {}) {
  const p = String(input.file_path || input.path || input.pattern || '');
  const cmd = String(input.command || '');
  const base = path.basename(p);
  if (name === 'Bash') {
    if (/new_app\.py/.test(cmd)) return ['intake', 'Creating the application folder'];
    if (/build_app\.py[^|;&]*--cover-only/.test(cmd) || /build_cover\.sh/.test(cmd)) return ['cover', 'Building the cover letter'];
    if (/build_app\.py|build\.sh/.test(cmd)) return ['build', 'Building and checking the resume'];
    if (/track\.py\s+set[^|;&]*chances/.test(cmd)) return ['chances', 'Recording the interview chances'];
    if (/git\s+(add|commit)/.test(cmd)) return ['report', 'Committing the folder'];
    if (/cp\s+master\/master_resume/.test(cmd)) return ['resume', 'Starting the resume from the master'];
    if (/cp\s+master\/cover_letter/.test(cmd)) return ['cover', 'Starting the cover letter'];
    return [null, `Running ${cmd.split(/\s+/)[0] || 'a command'}`];
  }
  if (name === 'Write' || name === 'Edit') {
    if (base === 'jd.md' || base === 'keywords.txt' || base === 'app.json') return ['parse', `Writing ${base}`];
    if (base === 'resume.tex') return ['resume', 'Tailoring resume.tex'];
    if (base === 'cover_letter.tex' || base === 'form_answers.md') return ['cover', `Writing ${base}`];
    if (base === 'interview_chances.md') return ['chances', 'Estimating interview chances'];
    if (base === 'report.md') return ['report', 'Writing report.md'];
    return [null, `Writing ${base || 'a file'}`];
  }
  if (name === 'Read') {
    if (/\.inbox\//.test(p) || base === 'CLAUDE.md') return ['intake', `Reading ${base}`];
    if (base === 'preview.png' || base === 'cover_preview.png') return [null, `Looking at ${base}`];
    return [null, `Reading ${base || 'a file'}`];
  }
  return [null, name];
}

const run = {
  sessionId: crypto.randomUUID(),
  tools: 0,
  denials: [],
  skill: { listed: null, expanded: null },
  lastText: '',
  result: null,
  init: null,
  stderr: '',
};

function onEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'system' && ev.subtype === 'init') {
    const names = [...(ev.slash_commands || []), ...(ev.skills || []).map((s) => (typeof s === 'string' ? s : s?.name))].filter(Boolean);
    run.init = { model: ev.model, tools: ev.tools, permissionMode: ev.permissionMode, cwd: ev.cwd };
    if (kind === 'tailor') run.skill.listed = names.some((n) => /(^|:)tailor-resume$/.test(String(n)));
    update({ step: kind === 'tailor' ? 'intake' : 'drafting', activity: 'Claude started', model: ev.model || null, skill: run.skill });
    return;
  }
  const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : [];
  if (ev.type === 'user') {
    for (const c of content) {
      const text = typeof c === 'string' ? c : c?.type === 'text' ? c.text : '';
      if (kind === 'tailor' && /Tailor resume|Base directory for this skill|<command-name>\/?tailor-resume/i.test(text || '')) run.skill.expanded = true;
      if (c?.type === 'tool_result' && c.is_error) {
        const t = typeof c.content === 'string' ? c.content : JSON.stringify(c.content || '');
        if (/permission|denied|not allowed|restricted/i.test(t)) run.denials.push(t.slice(0, 300));
      }
    }
    return;
  }
  if (ev.type === 'assistant') {
    for (const c of content) {
      if (c?.type === 'text' && c.text) run.lastText = c.text;
      if (c?.type === 'tool_use') {
        run.tools++;
        const [step, activity] = kind === 'tailor' ? stepFor(c.name, c.input) : [null, `Reading ${path.basename(String(c.input?.file_path || ''))}`];
        const patch = { activity, tools: run.tools };
        if (step && STEP_OF[step] > (STEP_OF[status.step] ?? 0)) patch.step = step;
        update(patch);
      }
    }
    return;
  }
  if (ev.type === 'result') run.result = ev;
}

// ---------- after the run ----------

function resultFolder(text) {
  const all = [...String(text || '').matchAll(/^\s*`?RESULT_FOLDER=([^\n`]+?)`?\s*$/gm)];
  if (!all.length) return { folder: null, none: false };
  const v = all[all.length - 1][1].trim().replace(/^["']|["']$/g, '');
  if (/^NONE$/i.test(v)) return { folder: null, none: true };
  const real = resolveAppDir(v.replace(/^\.\//, ''));
  return { folder: real ? loadApplication(real)?.id || null : null, none: false, claimed: v };
}

function signedOut(text) {
  return /Failed to authenticate|OAuth (session|token)|not logged in|Invalid API key|Please run \/login|login required/i.test(String(text || ''));
}

function writeIndex(appId, extra) {
  const idx = readIndex();
  const job = request.job || {};
  idx.requests[id] = { kind, state: extra.state, folder: appId, finishedAt: new Date().toISOString() };
  if (appId && kind === 'tailor') {
    const prev = idx.apps[appId] || {};
    idx.apps[appId] = {
      ...prev,
      requestId: extra.duplicate && prev.requestId ? prev.requestId : id,
      job: { url: job.url, reqId: job.reqId, title: job.title, company: job.company },
      finishedAt: new Date().toISOString(),
      tampered: extra.tampered?.length ? extra.tampered : prev.tampered || null,
    };
  }
  // Keep the last 500 requests.
  const keys = Object.keys(idx.requests).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete idx.requests[k];
  writeJson(INDEX_FILE, idx);
}

function draftedAnswers() {
  const r = run.result || {};
  let out = r.structured_output;
  if (!out && typeof r.result === 'string') {
    const m = /\{[\s\S]*\}/.exec(r.result);
    if (m) { try { out = JSON.parse(m[0]); } catch { /* not JSON */ } }
  }
  const got = new Map((out?.answers || []).map((a) => [String(a.id), a]));
  return (request.questions || []).map((q) => {
    const a = got.get(q.id) || {};
    let answer = typeof a.answer === 'string' ? a.answer.trim() : null;
    let needsUser = !!a.needsUser || !answer;
    let reason = typeof a.reason === 'string' ? a.reason.slice(0, 500) : null;
    if (USER_ONLY.test(q.label)) {
      answer = null;
      needsUser = true;
      reason = 'Only you can answer this (eligibility, sponsorship, EEO, pay, dates or a qualification).';
    }
    if (answer && q.options?.length && !q.options.includes(answer)) {
      answer = null;
      needsUser = true;
      reason = 'The draft did not match any of the options.';
    }
    if (answer && q.maxLength && answer.length > q.maxLength) answer = answer.slice(0, q.maxLength);
    return { id: q.id, label: q.label, answer, needsUser, reason, sources: Array.isArray(a.sources) ? a.sources.slice(0, 10).map(String) : [] };
  });
}

// ---------- main ----------

async function main() {
  update({ runnerPid: process.pid, state: 'queued', step: 'queued', activity: 'Waiting for the lock' });
  if (!takeLock()) {
    const held = readJson(LOCK_FILE, null);
    update({ state: 'error', error: 'busy', message: `Another run (${held?.id}) is still going.`, finishedAt: new Date().toISOString() });
    return;
  }
  if (fs.existsSync(path.join(dir, 'cancel'))) {
    update({ state: 'cancelled', finishedAt: new Date().toISOString() });
    return cleanup();
  }
  const claude = findClaude();
  if (!claude) {
    update({ state: 'error', error: 'no_claude', message: 'Claude Code (claude) was not found on PATH.', finishedAt: new Date().toISOString() });
    return cleanup();
  }
  if (!fs.existsSync(path.join(RESUMES_DIR, 'CLAUDE.md'))) {
    update({ state: 'error', error: 'no_resumes', message: `No CLAUDE.md in ${RESUMES_DIR}.`, finishedAt: new Date().toISOString() });
    return cleanup();
  }

  // Inputs for Claude: the JD (or questions) inside the resume folder, where
  // the restricted file tools can read it, and the settings file in state.
  const settingsFile = path.join(dir, 'settings.json');
  let prompt;
  let tools;
  let jsonSchema = null;
  if (kind === 'tailor') {
    const jd = inboxJd(request.job);
    writeFileSecure(path.join(inbox, 'jd.md'), jd);
    writeFileSecure(path.join(dir, 'jd.md'), jd);
    writeJson(settingsFile, tailorSettings());
    prompt = tailorPrompt({ id, force: !!request.force, note: request.note });
    tools = TAILOR_TOOLS;
  } else {
    writeFileSecure(path.join(inbox, 'questions.json'), JSON.stringify(request.questions, null, 2));
    writeJson(settingsFile, answersSettings());
    prompt = answersPrompt({ id, app: request.app });
    tools = ANSWER_TOOLS;
    jsonSchema = ANSWER_SCHEMA;
  }

  // The run loads the user's ~/.claude/settings.json (for skills). Say so if
  // it ever carries permissions or hooks that would widen what the run may do.
  const userSettings = readJson(path.join(process.env.HOME || '', '.claude', 'settings.json'), {}) || {};
  const widen = ['permissions', 'hooks', 'apiKeyHelper', 'env'].filter((k) => userSettings[k] && Object.keys(userSettings[k]).length);
  if (widen.length) update({ warning: `~/.claude/settings.json has ${widen.join(', ')}; they apply to this run too.` });

  const before = fingerprint();
  const appsBefore = new Set(appDirs());
  const args = claudeArgs({ prompt, sessionId: run.sessionId, settingsFile, tools, jsonSchema });
  writeJson(path.join(dir, 'argv.json'), { claude, cwd: RESUMES_DIR, args, env: Object.keys(runEnv()) });

  const startedAt = Date.now();
  child = spawn(claude, args, { cwd: RESUMES_DIR, env: runEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  update({ state: 'running', step: 'starting', activity: 'Starting Claude', claudePid: child.pid, sessionId: run.sessionId, startedAt: new Date(startedAt).toISOString() });
  log('claude started', id, child.pid, run.sessionId);

  const timeout = setTimeout(() => stop('timeout', `Stopped after ${Math.round((kind === 'answers' ? ANSWERS_TIMEOUT_MS : TIMEOUT_MS) / 60000)} minutes`), kind === 'answers' ? ANSWERS_TIMEOUT_MS : TIMEOUT_MS);
  const cancelPoll = setInterval(() => { if (fs.existsSync(path.join(dir, 'cancel'))) stop('cancelled', 'Cancelled'); }, 1000);

  const stream = fs.createWriteStream(path.join(dir, 'stream.jsonl'), { mode: 0o600 });
  let written = 0;
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (written < MAX_STREAM_BYTES) { stream.write(chunk); written += chunk.length; }
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try { onEvent(JSON.parse(line)); } catch { /* not JSON */ }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => { if (run.stderr.length < 20000) run.stderr += c; });

  const code = await new Promise((resolve) => child.on('close', (c, sig) => resolve(c ?? (sig ? 128 : 1))));
  clearTimeout(timeout);
  clearInterval(cancelPoll);
  clearTimeout(killTimer);
  stream.end();
  if (buf.trim()) { try { onEvent(JSON.parse(buf.trim())); } catch { /* partial */ } }

  const changed = diff(before, fingerprint());
  const r = run.result || {};
  const text = typeof r.result === 'string' ? r.result : run.lastText;
  const common = {
    exitCode: code,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    costUsd: typeof r.total_cost_usd === 'number' ? r.total_cost_usd : null,
    turns: r.num_turns ?? null,
    tools: run.tools,
    denials: (Array.isArray(r.permission_denials) && r.permission_denials.length
      ? r.permission_denials.map((d) => `${d.tool_name}: ${JSON.stringify(d.tool_input || {}).slice(0, 200)}`)
      : run.denials).slice(0, 30),
    skill: run.skill,
    tampered: changed.length ? changed : null,
    summary: text ? String(text).slice(-4000) : null,
    stderr: run.stderr ? run.stderr.slice(-2000) : null,
  };

  if (finalState) {
    update({ ...common, state: finalState.state, activity: finalState.why });
    writeIndex(null, { state: finalState.state });
    return cleanup();
  }
  if (r.is_error && signedOut(text) || (!run.result && signedOut(run.stderr))) {
    update({ ...common, state: 'error', error: 'signed_out', message: 'Claude Code is signed out. Open Terminal, run `claude`, then type /login, and try again.' });
    writeIndex(null, { state: 'error' });
    return cleanup();
  }

  if (kind === 'answers') {
    const answers = r.is_error ? null : draftedAnswers();
    writeJson(path.join(dir, 'answers.json'), { app: request.app, answers });
    update({
      ...common,
      state: answers ? (changed.length ? 'tampered' : 'done') : 'error',
      step: answers ? 'done' : status.step,
      error: answers ? undefined : 'claude_failed',
      message: answers ? undefined : (text || 'Claude did not return answers.').slice(0, 500),
      answers,
    });
    writeIndex(null, { state: status.state });
    return cleanup();
  }

  const res = resultFolder(text);
  let folder = res.folder;
  let duplicate = false;
  if (!folder && !res.none) {
    // No usable RESULT_FOLDER line: take a folder this run created, if exactly one.
    const made = appDirs().filter((d) => !appsBefore.has(d));
    if (made.length === 1) folder = loadApplication(made[0])?.id || null;
  }
  if (folder && appsBefore.has(resolveAppDir(folder))) duplicate = true;

  let state;
  if (changed.length) state = 'tampered';
  else if (folder && code === 0 && !r.is_error) state = 'done';
  else state = 'error';
  update({
    ...common,
    state,
    step: state === 'done' ? 'done' : status.step,
    activity: state === 'done' ? (duplicate ? 'Already tailored' : 'Done') : state === 'tampered' ? 'Protected files changed' : 'Failed',
    folder,
    duplicate,
    error: state === 'error' ? (res.none ? 'no_folder' : r.is_error ? 'claude_failed' : 'no_folder') : undefined,
    message: state === 'error' ? String(text || run.stderr || 'Claude exited without a result.').slice(-800)
      : state === 'tampered' ? `The run changed protected files: ${changed.slice(0, 8).join(', ')}. Its PDFs won't be served. Check them with git in the resume folder.`
        : undefined,
    claimedFolder: res.claimed || null,
  });
  writeIndex(folder, { state, tampered: changed, duplicate });
  cleanup();
}

main().catch((e) => {
  log('runner crashed', id, String(e && e.stack || e));
  update({ state: 'error', error: 'runner_crashed', message: String(e && e.message || e), finishedAt: new Date().toISOString() });
  killGroup('SIGTERM');
  cleanup();
  process.exitCode = 1;
});
