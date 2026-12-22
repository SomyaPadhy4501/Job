// Everything connected to the account: the extension in each browser, the
// apply agent (and its own browser), Siri and Alexa. Each holds its own
// key, locked to that app's routes (R-E5), but nobody should have to think
// about keys: the extension connects in one click (board-version.js relays
// the key, it's never shown), and making a new key for an app turns its old
// ones off so they don't pile up.
import { api } from './account.js';

export const KIND_LABEL = {
  autofill: 'Extension',
  agent: 'Apply agent',
  voice: 'Siri',
  // Muse was retired on 2026-12-20 and its keys reach nothing; one made
  // before then still shows in Settings, to disconnect.
  muse: 'Muse (retired)',
  alexa: 'Alexa',
};

export function kindOf(token) {
  return (token.scopes || []).find((s) => KIND_LABEL[s]) || 'autofill';
}

// The extension in the apply agent's own browser: an autofill key the agent's
// settings carry (pages/AutoApply.jsx), told apart from your browsers by name.
export const AGENT_BROWSER = 'Apply agent’s browser';

// Turns off your other keys that `match` picks, keeping `keepId`. Best effort:
// a key left behind still shows in Settings, where you can turn it off.
export async function retireKeys(match, keepId) {
  const { tokens } = await api('/api/me/tokens');
  await Promise.all(
    tokens
      .filter((t) => t.id !== keepId && match(t))
      .map((t) => api(`/api/me/tokens/${t.id}`, { method: 'DELETE' }).catch(() => null))
  );
}

// "Chrome on Mac": how a browser's extension key is named in Settings.
export function browserLabel() {
  const ua = navigator.userAgent;
  const browser = navigator.brave ? 'Brave' : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : 'Chrome';
  const os = /Mac/i.test(ua) ? 'Mac' : /Windows/i.test(ua) ? 'Windows' : /CrOS/i.test(ua) ? 'ChromeOS' : /Linux/i.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

// ---------------------------------------------------------------------------
// One-click connect, through the extension's board-version.js (1.32.0+)

export const CONNECT_VERSION = '1.32.0';
const REPLY = 'job-board:connect-reply';
let rid = 0;

// `token` given: hand it to the extension, which checks it with the board
// before keeping it; replies { ok, replaced } (the start of the key it held
// before, so that one can be turned off). No token: { ok, connected }.
export function askExtension(token, timeoutMs = 25_000) {
  const id = `c${Date.now()}-${++rid}`;
  return new Promise((resolve) => {
    const done = (r) => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve(r);
    };
    const onMessage = (e) => {
      if (e.source !== window || e.origin !== window.location.origin) return;
      if (e.data?.type === REPLY && e.data.rid === id) done(e.data);
    };
    // A copy cut off by an update or reload never answers.
    const timer = setTimeout(() => done({ ok: false, error: 'no_answer' }), timeoutMs);
    window.addEventListener('message', onMessage);
    window.postMessage({ type: 'job-board:connect', rid: id, ...(token ? { token } : {}) }, window.location.origin);
  });
}
