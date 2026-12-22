#!/usr/bin/env node
// Stages only the files the Apify Actor needs (agent/, extension/, .actor/,
// Dockerfile) into a clean temporary directory and runs `apify push` there, so
// secrets (.env, .git, node_modules, target, web) are never uploaded.
//
// Usage (with APIFY_TOKEN in env, or after `npx apify-cli login`):
//   node agent/apify/deploy.mjs
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const stage = mkdtempSync(join(tmpdir(), 'jobboard-apify-'));

try {
  cpSync(join(repo, 'agent'), join(stage, 'agent'), {
    recursive: true,
    filter: (src) => !/[\\/]node_modules([\\/]|$)/.test(src) && !/[\\/]apify_storage([\\/]|$)/.test(src),
  });
  cpSync(join(repo, 'extension'), join(stage, 'extension'), {
    recursive: true,
    filter: (src) => !/[\\/]node_modules([\\/]|$)/.test(src),
  });
  // Optional temporary test host (e.g. Cloudflare quick tunnel) added only to
  // the staged build so production extension/manifest.json stays untouched.
  const extraHost = (process.env.APIFY_EXTRA_HOST || '').trim();
  if (extraHost) {
    const mp = join(stage, 'extension', 'manifest.json');
    const manifest = JSON.parse(readFileSync(mp, 'utf8'));
    manifest.host_permissions = [...new Set([...(manifest.host_permissions || []), extraHost])];
    writeFileSync(mp, JSON.stringify(manifest, null, 2));
    console.log(`Added staged host_permission: ${extraHost}`);
  }
  cpSync(join(here, '.actor'), join(stage, '.actor'), { recursive: true });
  cpSync(join(here, 'Dockerfile'), join(stage, 'Dockerfile'));

  // Stage puts Dockerfile at the build root, beside .actor/.
  const actorPath = join(stage, '.actor', 'actor.json');
  const actor = JSON.parse(readFileSync(actorPath, 'utf8'));
  actor.dockerfile = '../Dockerfile';
  writeFileSync(actorPath, JSON.stringify(actor, null, 2));

  if (!existsSync(join(stage, 'agent', 'run.js')) || !existsSync(join(stage, 'extension', 'manifest.json'))) {
    throw new Error('Staged build is missing agent/run.js or extension/manifest.json.');
  }

  console.log(`Staged clean Apify build at ${stage} (no .env, .git, or node_modules).`);
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const args = ['--yes', 'apify-cli', 'push'];
  const res = spawnSync(npx, args, {
    cwd: stage,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) process.exit(res.status || 1);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
