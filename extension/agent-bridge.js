'use strict';

// Imported by the MV3 worker. The apply agent's controller (agent/chrome.js)
// drives a Chrome profile of its own with this extension loaded, and calls
// these functions inside the worker through the DevTools protocol (Playwright's
// `serviceWorker.evaluate`). Nothing here listens for messages: no web page,
// content script or other extension can call it. Only a program that already
// controls this browser can, and that program could do anything here anyway.
//
// It never presses submit. Its only use of an autofill key is agentConnect:
// keeping the one the agent's settings carry for this, its own browser.
(() => {
  // Which tab shows `url` (the controller's page). Tab addresses are only
  // visible on sites the extension may read, so otherwise it is the active
  // tab (the controller brings its page to the front); the controller then
  // checks the address the content script answers with.
  async function tabFor(url) {
    const tabs = await chrome.tabs.query({});
    const bare = (u) => String(u || '').split('#')[0];
    const known = tabs.find((t) => t.url === url) || tabs.find((t) => t.url && bare(t.url) === bare(url));
    if (known) return known;
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return active || null;
  }

  // Runs the panel's Fill in the frame holding the form (autofill.js,
  // `autofill:agentFill`) and returns its report: every field with its group
  // (Filled, Needs you, Skipped, AI drafts), reason, value and whether it is
  // required. `drafts: true` lets the AI answer open questions and waits for it.
  // `summary`: also return this step's items for the approval summary
  // (`page`: the step, from 0; `title`: its heading).
  // `assist`: the stuck-page helper's choices, [{ label, value }], typed where
  // your own answer wasn't worded as the list words it (marked for you).
  // `redo`: boxes the page marked wrong that you were asked about, [{ id,
  // label }]: your newer answer replaces what they hold.
  globalThis.agentFill = async ({ url, resumeId = '', drafts = false, summary = false, page = 0, title = '', assist = [], attach = [], redo = [] } = {}) => {
    const tab = await tabFor(url);
    if (!tab) return { ok: false, error: 'no_tab', message: 'No tab shows that page.' };
    // An application's first step reads your profile and saved answers
    // afresh: answers you just gave on the Queue page are in it, not a
    // copy kept from before (kept 10 minutes otherwise).
    if (!(Number(page) > 0)) await chrome.storage.session.remove('autofillProfile').catch(() => {});
    try {
      const reply = await chrome.tabs.sendMessage(tab.id, {
        type: 'autofill:agentFill',
        resumeId: String(resumeId || ''),
        drafts: !!drafts,
        summary: !!summary,
        page: Number(page) || 0,
        title: String(title || ''),
        assist: Array.isArray(assist) ? assist.slice(0, 20).map((a) => ({ label: String(a?.label || '').slice(0, 300), value: String(a?.value || '').slice(0, 200) })) : [],
        attach: Array.isArray(attach)
          ? attach
              .filter((a) => a?.target === 'resume')
              .slice(0, 5)
              .map((a) => ({ label: String(a?.label || '').slice(0, 300), id: String(a?.id || '').slice(0, 120), target: 'resume' }))
          : [],
        redo: Array.isArray(redo) ? redo.slice(0, 20).map((a) => ({ label: String(a?.label || '').slice(0, 500), id: String(a?.id || '').slice(0, 300) })) : [],
      });
      return reply || { ok: false, error: 'no_form', message: 'No frame on this page holds an application form.' };
    } catch (err) {
      return { ok: false, error: 'no_script', message: String(err?.message || err) };
    }
  };

  // Sends `msg` to the frame of `url`'s tab that holds the form.
  async function toForm(url, msg, missing) {
    const tab = await tabFor(url);
    if (!tab) return { ok: false, error: 'no_tab', message: 'No tab shows that page.' };
    try {
      return (await chrome.tabs.sendMessage(tab.id, msg)) || { ok: false, error: 'no_form', message: missing };
    } catch (err) {
      return { ok: false, error: 'no_script', message: String(err?.message || err) };
    }
  }

  // What this extension draws on `url`'s page (its panel, its notices) out
  // of the way (`on`) while the agent presses or pictures the page, and back.
  globalThis.agentAside = async ({ url, on } = {}) => {
    const tab = await tabFor(url);
    if (!tab) return { ok: false, error: 'no_tab' };
    try {
      return (await chrome.tabs.sendMessage(tab.id, { type: 'autofill:agentAside', on: !!on })) || { ok: false, error: 'no_answer' };
    } catch (err) {
      return { ok: false, error: 'no_script', message: String(err?.message || err) };
    }
  };

  // What the extension's sign-in helper is doing on `url`'s page: { state:
  // 'working' | 'verifying' | 'created' | 'signed-in' | 'your-turn' |
  // 'failed' | 'needs-verify' | 'needs-account' | 'no-login' | 'captcha' |
  // '', message, until, verify, code, codeMessage }. Never the password.
  globalThis.agentSignIn = async ({ url } = {}) => {
    const tab = await tabFor(url);
    if (!tab) return { ok: false, error: 'no_tab' };
    try {
      return (await chrome.tabs.sendMessage(tab.id, { type: 'autofill:agentSignIn' }, { frameId: 0 })) || { ok: false, error: 'no_answer' };
    } catch (err) {
      return { ok: false, error: 'no_script', message: String(err?.message || err) };
    }
  };

  // The whole application for your approval on the Queue page, from every
  // step's `items` (agentFill with `summary: true`), in auto-apply's format.
  globalThis.agentSummary = async ({ url, items = [], resume = null, steps = [], pages = 1 } = {}) =>
    toForm(url, { type: 'autofill:agentSummary', items, resume, steps, pages }, 'No frame on this page holds the form.');

  // One step of the application you approved: its answers typed in and
  // every field checked, nothing pressed. The approved summary is read here
  // with this extension's token; the agent only learns ok or what differs.
  // `retypes`: the agent types again, with real keys, each box the reply
  // lists in `replaced` (an answer you changed over one the site had kept).
  globalThis.agentCheck = async ({ url, itemId = '', page = 0, final = false, title = '', retypes = false } = {}) => {
    let got;
    try {
      got = await globalThis.AutofillAutoApply.approved(itemId);
    } catch (err) {
      return { ok: false, error: 'no_summary', message: String(err?.message || err) };
    }
    if (got?.signedOut) return { ok: false, error: 'not_connected', message: 'The extension is not connected.' };
    if (!got?.summary) return { ok: false, error: 'no_summary', message: 'This application is not approved, or the approval changed.' };
    return toForm(url, { type: 'autofill:agentCheck', summary: got.summary, page, final, title, retypes: !!retypes }, 'No frame on this page holds the form.');
  };

  // Whether the page holds an application form (in any frame), without
  // filling anything: { ok, url, ats, count, step } from the frame that has it.
  globalThis.agentProbe = async ({ url } = {}) => {
    const tab = await tabFor(url);
    if (!tab) return { ok: false, error: 'no_tab' };
    try {
      return (await chrome.tabs.sendMessage(tab.id, { type: 'autofill:agentProbe' })) || { ok: false, error: 'no_form' };
    } catch (err) {
      return { ok: false, error: 'no_script', message: String(err?.message || err) };
    }
  };

  // You approved, in chat, that this run may sign in to and create accounts
  // on these sites (the applications' hosts) with the job-site login saved on
  // the board. The sign-in helpers (autofill-login.js, autofill-account.js)
  // then press Sign in or Create account themselves, as they do after a click
  // of yours; the password never leaves the extension. Kept in session
  // storage (gone when this browser closes; content scripts can't read it,
  // they can only ask yes or no for their own page: autofill:agentAccounts).
  // No hosts: the approval is withdrawn.
  // `fresh`: you chose "Try my job-site login again" on the Queue page (the
  // agent passes that reply's id): each site's sign-in count starts over once
  // for it (autofill-api.js), as Retry does for auto-apply.
  globalThis.agentAccounts = async ({ hosts = [], minutes = 30, fresh = '' } = {}) => {
    const list = [
      ...new Set((Array.isArray(hosts) ? hosts : []).map((h) => String(h).toLowerCase().trim()).filter((h) => /^[a-z0-9.-]{3,253}$/.test(h))),
    ].slice(0, 20);
    if (!list.length) {
      await chrome.storage.session.remove('agentAccounts');
      return { hosts: [] };
    }
    const until = Date.now() + Math.min(Math.max(Number(minutes) || 30, 1), 120) * 60_000;
    const freshKey = String(fresh || '').slice(0, 120);
    await chrome.storage.session.set({ agentAccounts: { hosts: list, until, ...(freshKey ? { fresh: freshKey } : {}) } });
    return { hosts: list, until, fresh: freshKey };
  };

  // Whether this profile's extension is connected to the portal (never the
  // token itself), and the version, for the controller's checks.
  // The extension's saved connection (autofill-api.js keeps it in the same
  // extension-origin IndexedDB store). `update`: write it instead.
  function connection(update) {
    return new Promise((resolve) => {
      const open = indexedDB.open('job-autofill', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('connection');
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const db = open.result;
        const store = db.transaction('connection', update ? 'readwrite' : 'readonly').objectStore('connection');
        const req = update ? store.put(update, 'account') : store.get('account');
        req.onsuccess = () => {
          db.close();
          resolve(update ? true : req.result || null);
        };
        req.onerror = () => {
          db.close();
          resolve(null);
        };
      };
    });
  }
  const originOf = (u) => {
    try {
      return new URL(u).origin;
    } catch {
      return '';
    }
  };

  globalThis.agentStatus = async () => {
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: 'https://job-two-xi.vercel.app' });
    const account = await connection();
    return {
      version: chrome.runtime.getManifest().version,
      portalUrl,
      connected: !!account?.token && account.origin === originOf(portalUrl),
      // The start of the key it holds (shown on the board's Settings anyway),
      // so the agent can tell an old key from the one its settings carry.
      keyStart: account?.token ? String(account.token).slice(0, 10) : '',
    };
  };

  // Connects this browser (1.32.0): the agent's settings carry an autofill
  // key made on the board's Auto-apply page next to the agent key, so the
  // agent's window needs no paste. `portalUrl`: the board the agent uses.
  // Kept only once the board accepts the key.
  globalThis.agentConnect = async ({ token, portalUrl } = {}) => {
    token = String(token || '').trim();
    if (!/^jbt_[A-Za-z0-9_-]{43}$/.test(token)) return { ok: false, error: 'bad_key' };
    const base = originOf(portalUrl || (await chrome.storage.local.get({ portalUrl: 'https://job-two-xi.vercel.app' })).portalUrl);
    if (!/^https:|^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(base)) return { ok: false, error: 'bad_portal' };
    const res = await fetch(base + '/api/autofill/resumes', {
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    if (!res) return { ok: false, error: 'unreachable' };
    if (!res.ok) return { ok: false, error: 'refused' };
    await chrome.storage.local.set({ portalUrl: base });
    await connection({ origin: base, token, binding: crypto.randomUUID() });
    await chrome.storage.session.remove('autofillProfile');
    return { ok: true };
  };
})();
