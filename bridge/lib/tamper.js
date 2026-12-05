// Fingerprints of everything a tailoring run must not change. run.js takes one
// before Claude starts and one after; any difference marks the run "tampered"
// and its application is never served to a job board.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { RESUMES_DIR, SKILL_FILE } from './paths.js';

const PROTECTED = ['CLAUDE.md', 'master', 'tools', 'prompts', '.claude'];
// Python rewrites tools/__pycache__ whenever build_app.py imports check.py.
const SKIP = new Set(['__pycache__', '.DS_Store']);

function walk(abs, rel, out) {
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) {
    out[rel] = `link:${fs.readlinkSync(abs)}`;
  } else if (st.isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) {
      if (SKIP.has(name)) continue;
      walk(path.join(abs, name), `${rel}/${name}`, out);
    }
  } else if (st.isFile()) {
    out[rel] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex') + `:${(st.mode & 0o777).toString(8)}`;
  }
}

export function fingerprint(root = RESUMES_DIR) {
  const out = {};
  for (const p of PROTECTED) walk(path.join(root, p), p, out);
  walk(SKILL_FILE, '~/.claude/skills/tailor-resume/SKILL.md', out);
  return out;
}

// Paths added, removed or changed between two fingerprints.
export function diff(before, after) {
  const changed = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[k] !== after[k]) changed.push(k);
  }
  return changed.sort();
}
