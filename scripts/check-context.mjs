#!/usr/bin/env node
'use strict';
// Keeps the folder context.md files honest: every folder that holds tracked code
// must have a context.md, and that file must name every tracked file sitting
// directly in the folder. Run `npm run check:context` (also run in CI). Reads
// only `git ls-files` and the context.md files; changes nothing.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CODE = /\.(js|mjs|cjs|jsx|ts|tsx|rs|sh|py|sql|yml|yaml|toml|json|html|css)$/i;
// Folders whose contents are assets/generated/vendored, so no context.md is needed.
const SKIP_DIR = /^(web\/public(\/|$)|extension\/icons$|crates\/api\/tests\/fixtures|docs\/alexa$|\.github$|\.claude(\/|$)|\.codex(\/|$))/;
// Files that never need to be named (lockfiles, the context file itself).
const SKIP_FILE = /(^|\/)(context\.md|package-lock\.json|Cargo\.lock)$/;

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter(Boolean);

const byDir = new Map();
for (const f of files) {
  if (SKIP_FILE.test(f)) continue;
  const dir = path.posix.dirname(f);
  if (dir === '.' || SKIP_DIR.test(dir)) continue;
  if (!byDir.has(dir)) byDir.set(dir, []);
  byDir.get(dir).push(f);
}

const problems = [];
for (const [dir, list] of [...byDir].sort()) {
  const hasCode = list.some((f) => CODE.test(f));
  if (!hasCode) continue;
  const ctx = path.join(root, dir, 'context.md');
  if (!fs.existsSync(ctx)) { problems.push(`${dir}/: missing context.md`); continue; }
  const text = fs.readFileSync(ctx, 'utf8');
  for (const f of list) {
    const name = path.posix.basename(f);
    if (!text.includes(name)) problems.push(`${dir}/context.md: does not mention ${name}`);
  }
}

if (problems.length) {
  console.error('Folder context check failed:\n  ' + problems.join('\n  '));
  console.error('\nUpdate the Files table in the named context.md (see AGENTS.md "Folder context").');
  process.exit(1);
}
console.log(`Folder context OK: ${byDir.size} folders checked.`);
