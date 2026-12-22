#!/usr/bin/env node
// Apify Actor wrapper for agent/run.js (Option A: shared Actor, strict per-user
// ephemeral container isolation).
//
// Each run:
// 1. Reads & decrypts Actor input via `apify` SDK (`isSecret: true` fields).
// 2. Creates a private temp home (/tmp/jobboard-run-<rand>, 0700).
// 3. Restores this user's AES-256-GCM encrypted chrome-profile + lessons.json
//    from their isolated named KV store (jobboard-p-<userKey>), if present.
// 4. Writes config.json (0600) with only this user's scoped tokens and runs
//    `node /app/agent/run.js --window <windowMinutes>` scrubbing all secrets.
// 5. Re-encrypts and uploads the profile back, then deletes the temp home.
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Actor } from 'apify';
import { buildAgentConfig, decryptBuffer, encryptBuffer, scrubSecrets } from './crypto.js';

const API = 'https://api.apify.com/v2';
const PROFILE_RECORD = 'profile.tar.gz.enc';

function apifyHeaders(extra = {}) {
  const token = process.env.APIFY_TOKEN || '';
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra };
}

async function readInput() {
  await Actor.init();
  const input = await Actor.getInput();
  if (input && typeof input === 'object') return input;
  const localDir = process.env.APIFY_LOCAL_STORAGE_DIR || './apify_storage';
  const inputKey = process.env.APIFY_INPUT_KEY || 'INPUT';
  const file = join(localDir, 'key_value_stores', 'default', `${inputKey}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  throw new Error('Could not read Apify Actor input.');
}

async function ensureStore(name) {
  if (!name || !process.env.APIFY_TOKEN) return '';
  const res = await fetch(`${API}/key-value-stores?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: apifyHeaders(),
  });
  if (!res.ok) throw new Error(`Could not open user profile store (HTTP ${res.status})`);
  const body = await res.json();
  return body?.data?.id || '';
}

function runProc(cmd, args, opts = {}, secrets = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    const emit = (stream, chunk) => stream.write(scrubSecrets(chunk.toString('utf8'), secrets));
    child.stdout.on('data', (c) => emit(process.stdout, c));
    child.stderr.on('data', (c) => emit(process.stderr, c));
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function restoreProfile(storeId, home, profileKey, userKey) {
  if (!storeId || !profileKey) return;
  const res = await fetch(`${API}/key-value-stores/${encodeURIComponent(storeId)}/records/${PROFILE_RECORD}`, {
    headers: apifyHeaders(),
  });
  if (res.status === 404) return;
  if (!res.ok) {
    console.warn(`Profile restore skipped (HTTP ${res.status}).`);
    return;
  }
  const sealed = Buffer.from(await res.arrayBuffer());
  const tarGz = decryptBuffer(sealed, profileKey, userKey);
  const archive = join(home, 'restore.tar.gz');
  writeFileSync(archive, tarGz, { mode: 0o600 });
  await runProc('tar', ['-xzf', archive, '-C', home]);
  rmSync(archive, { force: true });
}

async function saveProfile(storeId, home, profileKey, userKey) {
  if (!storeId || !profileKey) return;
  const items = [];
  if (existsSync(join(home, 'chrome-profile'))) items.push('chrome-profile');
  if (existsSync(join(home, 'lessons.json'))) items.push('lessons.json');
  if (!items.length) return;
  const archive = join(home, 'save.tar.gz');
  const code = await runProc('tar', [
    '--exclude=chrome-profile/*/Cache*',
    '--exclude=chrome-profile/*/Code Cache*',
    '--exclude=chrome-profile/*/GPUCache*',
    '--exclude=chrome-profile/*/Service Worker/CacheStorage*',
    '--exclude=chrome-profile/Singleton*',
    '--exclude=chrome-profile/*.lock',
    '-czf',
    archive,
    '-C',
    home,
    ...items,
  ]);
  if (code !== 0 || !existsSync(archive)) {
    console.warn('Profile archive skipped.');
    return;
  }
  const sealed = encryptBuffer(readFileSync(archive), profileKey, userKey);
  rmSync(archive, { force: true });
  const res = await fetch(`${API}/key-value-stores/${encodeURIComponent(storeId)}/records/${PROFILE_RECORD}`, {
    method: 'PUT',
    headers: apifyHeaders({ 'Content-Type': 'application/octet-stream' }),
    body: sealed,
  });
  if (!res.ok) console.warn(`Profile save failed (HTTP ${res.status}).`);
}

/** Starts Xvfb on `display` and waits until its X socket exists (a fixed sleep raced it). */
async function startXvfb(display) {
  const xvfb = spawn('Xvfb', [display, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
  let dead = false;
  xvfb.on('error', () => { dead = true; });
  xvfb.on('exit', () => { dead = true; });
  const socket = `/tmp/.X11-unix/X${display.slice(1)}`;
  for (let i = 0; i < 100 && !dead; i += 1) {
    if (existsSync(socket)) return xvfb;
    await new Promise((r) => setTimeout(r, 100));
  }
  try { xvfb.kill('SIGTERM'); } catch {}
  throw new Error(`Virtual display ${display} did not start (Xvfb).`);
}

async function main() {
  const input = await readInput();
  const userKey = String(input.userKey || '').replace(/[^a-f0-9]/gi, '').slice(0, 32);
  if (!userKey) throw new Error('Missing userKey');
  const windowMinutes = Math.max(1, Math.min(45, Number(input.windowMinutes) || 15));
  const secrets = [input.agentToken, input.extensionToken, input.profileKey, process.env.APIFY_TOKEN];
  const home = `/tmp/jobboard-run-${randomBytes(8).toString('hex')}`;
  mkdirSync(home, { recursive: true, mode: 0o700 });

  let storeId = '';
  let xvfb = null;
  try {
    const storeName = String(input.storeName || `jobboard-p-${userKey}`).replace(/[^a-zA-Z0-9-]/g, '').slice(0, 63);
    storeId = await ensureStore(storeName);
    await restoreProfile(storeId, home, input.profileKey, userKey).catch((err) => {
      console.warn('Starting with a fresh browser profile:', scrubSecrets(err.message, secrets));
    });
    const config = buildAgentConfig(input, home);
    writeFileSync(join(home, 'config.json'), JSON.stringify(config), { mode: 0o600 });
    // Headed runs (Actor input headless: false, for debugging) need a virtual X
    // display; the default headless run needs none.
    const display = ':99';
    if (!config.headless) xvfb = await startXvfb(display);
    const mode = config.headless ? 'headless' : `headed on ${display}`;
    console.log(`Running apply agent pass (window=${windowMinutes}m, ${mode}, user=${userKey.slice(0, 8)}…).`);
    const code = await runProc('node', ['/app/agent/run.js', '--window', String(windowMinutes)], {
      env: { ...process.env, JOBBOARD_AGENT_HOME: home, ...(config.headless ? {} : { DISPLAY: display }) },
    }, secrets);
    console.log(`Apply agent pass finished (exit=${code}).`);
  } finally {
    if (xvfb) {
      try { xvfb.kill('SIGTERM'); } catch {}
    }
    await saveProfile(storeId, home, input.profileKey, userKey).catch((err) => {
      console.warn('Profile save skipped:', scrubSecrets(err.message, secrets));
    });
    rmSync(home, { recursive: true, force: true });
    await Actor.exit().catch(() => {});
  }
}

main().catch((err) => {
  console.error('Actor failed:', scrubSecrets(err?.message || err));
  process.exit(1);
});
