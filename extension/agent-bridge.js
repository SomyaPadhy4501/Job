'use strict';

// Imported by the MV3 worker. The apply agent's controller (agent/chrome.js)
// drives a Chrome profile of its own with this extension loaded, and calls
// these functions inside the worker through the DevTools protocol (Playwright's
// `serviceWorker.evaluate`). Nothing here listens for messages: no web page,
// content script or other extension can call it. Only a program that already
// controls this browser can, and that program could do anything here anyway.
//
// It never presses submit and never sees the autofill token.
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
  globalThis.agentFill = async ({ url, resumeId = '', drafts = false, summary = false, page = 0, title = '', assist = [] } = {}) => {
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

  // What the extension's sign-in helper is doing on `url`'s page: { state:
  // 'working' | 'verifying' | 'created' | 'signed-in' | 'your-turn' |
  // 'failed' | 'needs-verify' | 'needs-account' | 'no-login' | 'captcha' |
  // '', message, until, verify, code }. Never the password.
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
  globalThis.agentCheck = async ({ url, itemId = '', page = 0, final = false, title = '' } = {}) => {
    let got;
    try {
      got = await globalThis.AutofillAutoApply.approved(itemId);
    } catch (err) {
      return { ok: false, error: 'no_summary', message: String(err?.message || err) };
    }
    if (got?.signedOut) return { ok: false, error: 'not_connected', message: 'The extension is not connected.' };
    if (!got?.summary) return { ok: false, error: 'no_summary', message: 'This application is not approved, or the approval changed.' };
    return toForm(url, { type: 'autofill:agentCheck', summary: got.summary, page, final, title }, 'No frame on this page holds the form.');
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
  globalThis.agentAccounts = async ({ hosts = [], minutes = 30 } = {}) => {
    const list = [
      ...new Set((Array.isArray(hosts) ? hosts : []).map((h) => String(h).toLowerCase().trim()).filter((h) => /^[a-z0-9.-]{3,253}$/.test(h))),
    ].slice(0, 20);
    if (!list.length) {
      await chrome.storage.session.remove('agentAccounts');
      return { hosts: [] };
    }
    const until = Date.now() + Math.min(Math.max(Number(minutes) || 30, 1), 120) * 60_000;
    await chrome.storage.session.set({ agentAccounts: { hosts: list, until } });
    return { hosts: list, until };
  };

  // Whether this profile's extension is connected to the portal (never the
  // token itself), and the version, for the controller's checks.
  globalThis.agentStatus = async () => {
    const { portalUrl } = await chrome.storage.local.get({ portalUrl: 'https://job-two-xi.vercel.app' });
    const account = await new Promise((resolve) => {
      const open = indexedDB.open('job-autofill', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('connection');
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const db = open.result;
        const req = db.transaction('connection', 'readonly').objectStore('connection').get('account');
        req.onsuccess = () => {
          db.close();
          resolve(req.result || null);
        };
        req.onerror = () => {
          db.close();
          resolve(null);
        };
      };
    });
    let portalOrigin = '';
    try {
      portalOrigin = new URL(portalUrl).origin;
    } catch {}
    return {
      version: chrome.runtime.getManifest().version,
      portalUrl,
      connected: !!account?.token && account.origin === portalOrigin,
    };
  };
})();
