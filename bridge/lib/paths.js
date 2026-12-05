// Where everything lives. Both roots can be moved with environment variables,
// which is how the bridge is exercised against a scratch copy instead of the
// real resume folder.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const HOME = os.homedir();
export const BRIDGE_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const VERSION = JSON.parse(fs.readFileSync(path.join(BRIDGE_DIR, 'package.json'), 'utf8')).version;

export const RESUMES_DIR = path.resolve(process.env.JOBBOARD_RESUMES_DIR || path.join(HOME, 'Desktop', 'Resumes for Job'));
export const STATE_DIR = path.resolve(process.env.JOBBOARD_STATE_DIR || path.join(HOME, 'Library', 'Application Support', 'JobBoardBridge'));

export const APPLICATIONS_DIR = path.join(RESUMES_DIR, 'Applications');
export const INBOX_DIR = path.join(RESUMES_DIR, '.inbox');

export const REQUESTS_DIR = path.join(STATE_DIR, 'requests');
export const LOCK_FILE = path.join(STATE_DIR, 'tailor.lock');
export const INDEX_FILE = path.join(STATE_DIR, 'index.json');
export const CURRENT_FILE = path.join(STATE_DIR, 'current.json');
export const LOG_FILE = path.join(STATE_DIR, 'bridge.log');

export const SKILL_FILE = path.join(HOME, '.claude', 'skills', 'tailor-resume', 'SKILL.md');
export const TEX_BIN = path.join(HOME, 'Library', 'BasicTeX', '2026basic', 'bin', 'universal-darwin');

// The PATH every Claude run gets. Nothing from the caller's environment leaks in.
export const RUN_PATH = [
  '/opt/homebrew/bin', '/usr/local/bin', path.join(HOME, '.local', 'bin'), TEX_BIN,
  '/usr/bin', '/bin', '/usr/sbin', '/sbin',
].join(':');

export function requestDir(id) {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(String(id || ''))) throw new Error('bad request id');
  return path.join(REQUESTS_DIR, id);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

// The claude binary, looked up on RUN_PATH only (Chrome starts the host with a
// bare PATH, so `which` from the host's own environment would miss it).
export function findClaude() {
  if (process.env.JOBBOARD_CLAUDE_BIN) return process.env.JOBBOARD_CLAUDE_BIN;
  for (const dir of RUN_PATH.split(':')) {
    const p = path.join(dir, 'claude');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch { /* keep looking */ }
  }
  return null;
}

export function log(...parts) {
  try {
    ensureDir(STATE_DIR);
    const line = `${new Date().toISOString()} [${process.pid}] ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
    fs.appendFileSync(LOG_FILE, line);
  } catch { /* logging must never break the bridge */ }
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// Atomic write: readers (the host, the MCP server) never see half a file.
export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
