'use strict';

// Imported by the MV3 worker. Tailored resumes kept on this computer
// (docs/resume-tailoring.md, "Where tailored resumes are kept"): the board
// page saves them to a folder you picked or to its own storage, and hands
// this extension a copy of each PDF so Autofill can attach it on an
// employer's site. Kept here in IndexedDB, in this browser profile only;
// nothing goes to the job board's server.
//
// Who may do what:
// - The board's own pages (board-version.js, top frame, the board's address
//   or localhost): put, delete and list (`tailoredLocal:put|delete|list`).
// - Autofill on an https page: the list of companies and one PDF by its id
//   (`tailoredLocal:forPage|file`), like it reads your resumes from the board.
// - The apply agent (agent-bridge.js style, through the DevTools protocol
//   only): `agentPutTailored`, the copy it took from its folder.
// Ids are "local:<company key>", as web/src/tailored-local.js names them.
(() => {
  const DB = 'job-board-extension-local';
  const STORE = 'tailored';
  const MAX_BYTES = 5 * 1024 * 1024;
  const MAX_ITEMS = 200;
  const KEY = /^[\p{L}\p{N}]{1,120}$/u;
  const MODES = new Set(['honest', 'aggressive']);

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'companyKey' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function run(mode, fn) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        let result;
        if (req) req.onsuccess = () => (result = req.result);
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  }

  const text = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
  function cleanEntry(e) {
    if (!e || typeof e !== 'object') throw new Error('No tailored resume given.');
    const companyKey = String(e.companyKey || '');
    if (!KEY.test(companyKey)) throw new Error('That tailored resume has no company.');
    const fileName = text(e.fileName, 160).replace(/[/\\]/g, ' ');
    return {
      companyKey,
      company: text(e.company, 120),
      title: text(e.title, 120),
      fileName: /\.pdf$/i.test(fileName) ? fileName : `${fileName || 'Tailored resume'}.pdf`,
      roles: (Array.isArray(e.roles) ? e.roles : []).map((r) => text(r, 120)).filter(Boolean).slice(0, 20),
      mode: MODES.has(e.mode) ? e.mode : 'honest',
      savedAt: text(e.savedAt, 40),
    };
  }
  function cleanPdf(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (b.length < 5 || b.length > MAX_BYTES) throw new Error('The PDF is empty or over 5 MB.');
    if (String.fromCharCode(...b.subarray(0, 5)) !== '%PDF-') throw new Error('That isn’t a PDF.');
    return b;
  }
  const fromBase64 = (s) => Uint8Array.from(atob(String(s || '')), (c) => c.charCodeAt(0));
  function toBase64(bytes) {
    let raw = '';
    for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(raw);
  }

  async function put(entry, bytes) {
    const e = cleanEntry(entry);
    const pdf = cleanPdf(bytes);
    const count = await run('readonly', (s) => s.count());
    const had = await run('readonly', (s) => s.get(e.companyKey));
    if (!had && count >= MAX_ITEMS) throw new Error(`The extension keeps at most ${MAX_ITEMS} tailored resumes.`);
    await run('readwrite', (s) => s.put({ ...e, pdf: pdf.slice().buffer }));
    await chrome.storage?.local?.set?.({ tailoredRevision: Date.now() + ':' + e.companyKey }).catch?.(() => {});
    return e;
  }
  const remove = async (key) => {
    await run('readwrite', (s) => s.delete(String(key || '')));
    await chrome.storage?.local?.set?.({ tailoredRevision: String(Date.now()) }).catch?.(() => {});
  };
  async function list() {
    const rows = (await run('readonly', (s) => s.getAll())) || [];
    return rows.map(({ pdf, ...e }) => ({ ...e, id: 'local:' + e.companyKey, size: pdf?.byteLength || 0 }));
  }
  async function file(id) {
    const m = /^local:(.+)$/.exec(String(id || ''));
    if (!m) throw new Error('Unknown tailored resume.');
    const row = await run('readonly', (s) => s.get(m[1]));
    if (!row?.pdf) throw new Error('That tailored resume isn’t in the extension any more. Open the Resumes page on the job board to copy it again.');
    return { name: row.fileName, mime: 'application/pdf', base64: toBase64(new Uint8Array(row.pdf)) };
  }

  // The board's own page (board-version.js runs only there).
  async function fromBoard(sender) {
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0 || !sender.url) return false;
    const { portalUrl = 'https://job-two-xi.vercel.app' } = await chrome.storage.local.get('portalUrl');
    let url, board;
    try {
      url = new URL(sender.url);
      board = new URL(portalUrl).origin;
    } catch {
      return false;
    }
    const local = (url.hostname === 'localhost' || url.hostname === '127.0.0.1') && url.protocol === 'http:';
    return url.origin === board || local;
  }
  // Autofill's content script on an https page, or the extension's own side panel / preview page.
  function fromAutofill(sender) {
    if (sender.id !== chrome.runtime.id || !sender.url) return false;
    const popup = chrome.runtime.getURL?.('popup.html');
    const preview = chrome.runtime.getURL?.('preview.html');
    if (sender.url === popup || (preview && String(sender.url).startsWith(preview))) return true;
    if (!sender.tab) return false;
    try {
      return new URL(sender.url).protocol === 'https:';
    } catch {
      return false;
    }
  }

  async function handle(msg, sender) {
    switch (msg.type) {
      case 'tailoredLocal:put':
        if (!(await fromBoard(sender))) throw new Error('Unsupported sender.');
        return { entry: await put(msg.entry, fromBase64(msg.base64)) };
      case 'tailoredLocal:delete':
        if (!(await fromBoard(sender))) throw new Error('Unsupported sender.');
        await remove(msg.companyKey);
        return {};
      case 'tailoredLocal:list':
        if (!(await fromBoard(sender))) throw new Error('Unsupported sender.');
        return { items: (await list()).map(({ companyKey, savedAt }) => ({ companyKey, savedAt })) };
      case 'tailoredLocal:forPage':
        if (!fromAutofill(sender)) throw new Error('Unsupported sender.');
        return { items: await list() };
      case 'tailoredLocal:file':
        if (!fromAutofill(sender)) throw new Error('Unsupported sender.');
        return await file(msg.id);
      default:
        throw new Error('Unknown request.');
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (typeof msg?.type !== 'string' || !msg.type.startsWith('tailoredLocal:')) return;
    handle(msg, sender).then(
      (data) => reply({ ok: true, ...data }),
      (e) => reply({ ok: false, error: String(e?.message || e).slice(0, 300) })
    );
    return true;
  });

  // The apply agent's copy from its folder (agent/lib/tailor.js), through
  // the DevTools protocol like agent-bridge.js: no page can call it.
  globalThis.agentPutTailored = async ({ entry, base64 } = {}) => {
    try {
      const e = await put(entry, fromBase64(base64));
      return { ok: true, id: 'local:' + e.companyKey };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  };

  // For tests (node --test loads this file with a fake chrome and indexedDB).
  globalThis.__tailoredLocal = { put, remove, list, file, cleanEntry, handle };
})();
