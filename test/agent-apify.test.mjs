import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { buildAgentConfig, decryptBuffer, encryptBuffer, scrubSecrets } from '../agent/apify/crypto.js';

const KEY_A = randomBytes(32).toString('base64');
const KEY_B = randomBytes(32).toString('base64');

test('apify profile snapshot round-trips under AES-256-GCM and binds to userKey', () => {
  const plain = Buffer.from('cookies-and-lessons-data');
  const sealed = encryptBuffer(plain, KEY_A, 'useraaa111');
  assert.ok(!sealed.includes(plain));
  assert.deepEqual(decryptBuffer(sealed, KEY_A, 'useraaa111'), plain);
  assert.throws(() => decryptBuffer(sealed, KEY_B, 'useraaa111'), 'wrong key must fail');
  assert.throws(() => decryptBuffer(sealed, KEY_A, 'userbbb222'), 'wrong user aad must fail');
  assert.throws(() => encryptBuffer(plain, 'short', 'u'), /32 bytes/);
});

test('apify log scrubber redacts jobboard keys and explicit secrets', () => {
  const tok = 'jbt_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef';
  const prof = 'super-secret-profile-key-12345';
  const out = scrubSecrets(`auth=${tok} key=${prof} ok=true`, [prof]);
  assert.ok(!out.includes(tok));
  assert.ok(!out.includes(prof));
  assert.match(out, /\[redacted\]/);
  assert.match(out, /ok=true/);
});

test('apify config builder runs headless by default, headed only when the input asks', () => {
  const base = { portalUrl: 'https://job-two-xi.vercel.app/', agentToken: 'a', extensionToken: 'e' };
  assert.equal(buildAgentConfig(base, '/tmp/run-1').headless, true);
  assert.equal(buildAgentConfig({ ...base, headless: true }, '/tmp/run-1').headless, true);
  assert.equal(buildAgentConfig({ ...base, headless: false }, '/tmp/run-1').headless, false);
});

test('apify config builder enforces isolated no-tailor run', () => {
  const cfg = buildAgentConfig(
    { portalUrl: 'https://job-two-xi.vercel.app/', agentToken: 'a', extensionToken: 'e' },
    '/tmp/run-1'
  );
  assert.equal(cfg.portalUrl, 'https://job-two-xi.vercel.app');
  assert.equal(cfg.tailor, 'off');
  assert.equal(cfg.autoUpdate, 'off');
  assert.equal(cfg.approvalWatchMs, 0);
  assert.equal(cfg.profileDir, '/tmp/run-1/chrome-profile');
  assert.throws(() => buildAgentConfig({ portalUrl: 'http://evil.com', agentToken: 'a', extensionToken: 'e' }, '/tmp/r'));
  assert.throws(() => buildAgentConfig({ portalUrl: 'https://job-two-xi.vercel.app', agentToken: '', extensionToken: 'e' }, '/tmp/r'));
});
