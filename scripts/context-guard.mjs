#!/usr/bin/env node
'use strict';
// PreToolUse hook (see .claude/settings.json): before an agent reads or edits a
// file, make sure it has read that folder's context.md in this session. The first
// touch of a folder is refused with a pointer to the context.md; once the agent
// Reads it (recorded here), everything in that folder is allowed. Runs locally,
// reads only the hook JSON on stdin, writes only a tiny per-session marker file in
// the OS temp dir, and never touches the network. Fails open on any internal
// error so a bug here can never lock an agent out of the repo.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GUARDED = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const CONTEXT = 'context.md';

function allow() { process.exit(0); }

try {
  const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  if (!GUARDED.has(input.tool_name)) allow();

  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
  const target = input.tool_input?.file_path || input.tool_input?.notebook_path;
  if (!target) allow();
  const abs = path.resolve(root, target);
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) allow(); // outside this repo
  if (rel.split(path.sep).some((p) => ['node_modules', 'target', '.git', 'dist'].includes(p))) allow();

  // Nearest context.md walking up from the file's folder (never above the repo root).
  let dir = path.dirname(abs);
  let nearest = null;
  while (dir.startsWith(root)) {
    const candidate = path.join(dir, CONTEXT);
    if (fs.existsSync(candidate)) { nearest = candidate; break; }
    if (dir === root) break;
    dir = path.dirname(dir);
  }
  if (!nearest) allow();

  const stateDir = path.join(os.tmpdir(), 'job-context-guard');
  fs.mkdirSync(stateDir, { recursive: true });
  const sid = String(input.session_id || 'default').replace(/[^\w-]/g, '_');
  const stateFile = path.join(stateDir, `${sid}.json`);
  let seen = [];
  try { seen = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first touch */ }

  // Reading a context.md is how the rule is satisfied: record it and let it through.
  if (path.basename(abs) === CONTEXT) {
    if (!seen.includes(abs)) fs.writeFileSync(stateFile, JSON.stringify([...seen, abs]));
    allow();
  }
  if (seen.includes(nearest)) allow();

  const nearestRel = path.relative(root, nearest);
  process.stderr.write(
    `CONTEXT RULE: before touching ${rel}, read ${nearestRel} first. `
    + `It explains this folder (what each file does, gotchas, how to test). `
    + `Read it with the Read tool, then retry. (Rule: AGENTS.md "Folder context".)\n`,
  );
  process.exit(2);
} catch {
  allow();
}
