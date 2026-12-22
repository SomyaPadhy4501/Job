// Pure helpers for the Apify Actor wrapper (no network, no Apify SDK):
// AES-256-GCM sealing of the user's browser profile snapshot, token scrubbing
// for logs, and building the per-run config.json (tested by test/agent-apify.test.mjs).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 1;
const IV_LEN = 12;
const TAG_LEN = 16;

export function parseKey(base64Key) {
  const raw = Buffer.from(String(base64Key || '').trim(), 'base64');
  if (raw.length !== 32) throw new Error('profileKey must decode to 32 bytes');
  return raw;
}

/** Seals `plain` (Buffer) with AES-256-GCM bound to `aad` (userKey). */
export function encryptBuffer(plain, base64Key, aad = '') {
  const key = parseKey(base64Key);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([VERSION]), iv, ct, tag]);
}

/** Opens a buffer sealed by encryptBuffer; rejects wrong key or wrong aad. */
export function decryptBuffer(sealed, base64Key, aad = '') {
  const key = parseKey(base64Key);
  const buf = Buffer.from(sealed);
  if (buf.length < 1 + IV_LEN + TAG_LEN || buf[0] !== VERSION) {
    throw new Error('corrupt or unknown profile snapshot');
  }
  const iv = buf.subarray(1, 1 + IV_LEN);
  const tag = buf.subarray(buf.length - TAG_LEN);
  const ct = buf.subarray(1 + IV_LEN, buf.length - TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  if (aad) decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

/** Scrubs bearer/jobboard tokens and secret values from any log line. */
export function scrubSecrets(text, extra = []) {
  let out = String(text ?? '').replace(/jbt_[A-Za-z0-9_-]{10,}/g, '[redacted]');
  for (const s of extra) {
    const val = String(s || '');
    if (val.length >= 8) out = out.split(val).join('[redacted]');
  }
  return out;
}

/** Builds an isolated config.json for one ephemeral Apify run. */
export function buildAgentConfig(input, agentHome) {
  const portalUrl = String(input?.portalUrl || '').replace(/\/+$/, '');
  if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(portalUrl)) {
    throw new Error('Invalid portalUrl');
  }
  if (!input?.agentToken || !input?.extensionToken) {
    throw new Error('Missing agentToken or extensionToken');
  }
  return {
    portalUrl,
    agentToken: String(input.agentToken),
    extensionToken: String(input.extensionToken),
    accounts: input.accounts !== false,
    drafts: input.drafts !== false,
    tailor: 'off', // device-only tailored resumes (R-J6)
    // Headless by default: the same mode the agent uses on a PC, tested with the
    // extension loaded (agent/checks/e2e.mjs). false (Actor input, debugging
    // only) runs headed on a virtual display (Xvfb) that main.js starts.
    headless: input.headless !== false,
    autoUpdate: 'off', // image updates by redeploying the Actor
    followBoardSlots: true,
    // Board triggers a fresh run on every queue/approve/retry/answer, so
    // never burn free Apify compute sitting idle waiting for the user.
    approvalWatchMs: 0,
    idleCloseMs: 60_000,
    browser: 'chromium',
    profileDir: `${agentHome}/chrome-profile`,
  };
}
