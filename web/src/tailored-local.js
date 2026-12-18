// Tailored resumes live on this computer only (docs/resume-tailoring.md,
// "Where tailored resumes are kept"). Nothing here talks to the server.
//
// Two places, both on the device:
// - A folder you pick once (Chrome and Edge: the File System Access API).
//   Each tailored resume is two files: "Acme - Engineer - 2026-12-10 1430.pdf"
//   and the same name with ".tailored.json" (company, roles, mode, the LaTeX
//   source). The apply agent reads the same folder (agent/lib/tailor.js).
// - This browser's own storage (IndexedDB), when there's no folder: browsers
//   without folder access, a folder you declined to pick, and the agent's own
//   browser window (no one there to pick one). The PDF is also downloaded.
// The Job Board extension keeps a third copy of each PDF in its own storage,
// so Autofill can attach it on an employer's site (extension/tailored-local.js;
// the page hands it over through board-version.js).
import { companyKey } from './latex/tailor.js';

export const FORMAT = 1;
export const SIDECAR = '.tailored.json';
const MODES = new Set(['honest', 'aggressive']);
const MAX_PDF_BYTES = 5 * 1024 * 1024;

/** "local:<company key>": how Autofill and the agent name a tailored resume. */
export const localId = (entry) => `local:${entry.companyKey}`;

/** A file name Windows and macOS both accept (as agent/lib/tailor.js). */
export function safeName(name) {
  return (
    String(name ?? '')
      .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '')
      .slice(0, 150) || 'Tailored resume'
  );
}

/** The record kept beside the PDF. `source` is the tailored LaTeX. */
export function makeEntry({ company, title, roles = [], mode, jobIds = [], baseResumeId = '', template = '', source = '', when = new Date() }) {
  const key = companyKey(company);
  if (!key) throw new Error('The job has no company name to file it under.');
  const base = safeName(title);
  return {
    format: FORMAT,
    kind: 'tailored-resume',
    company: String(company).slice(0, 120),
    companyKey: key,
    title: String(title).slice(0, 120),
    fileName: `${base}.pdf`,
    roles: roles.map(String).filter(Boolean).slice(0, 20),
    mode: MODES.has(mode) ? mode : 'honest',
    jobIds: jobIds.map(Number).filter(Number.isFinite).slice(0, 50),
    baseResumeId: String(baseResumeId || ''),
    template: String(template || ''),
    savedAt: when.toISOString(),
    source: String(source || ''),
  };
}

/** An entry read back from a sidecar file, or null when it isn't one of ours. */
export function parseEntry(text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || v.kind !== 'tailored-resume' || typeof v.company !== 'string' || typeof v.fileName !== 'string') return null;
  if (!/\.pdf$/i.test(v.fileName) || /[/\\]/.test(v.fileName)) return null;
  const key = companyKey(v.company);
  if (!key) return null;
  return {
    format: Number(v.format) || FORMAT,
    kind: 'tailored-resume',
    company: v.company.slice(0, 120),
    companyKey: key,
    title: String(v.title || v.fileName.replace(/\.pdf$/i, '')).slice(0, 120),
    fileName: v.fileName,
    roles: Array.isArray(v.roles) ? v.roles.map(String).filter(Boolean).slice(0, 20) : [],
    mode: MODES.has(v.mode) ? v.mode : 'honest',
    jobIds: Array.isArray(v.jobIds) ? v.jobIds.map(Number).filter(Number.isFinite).slice(0, 50) : [],
    baseResumeId: String(v.baseResumeId || ''),
    template: String(v.template || ''),
    savedAt: String(v.savedAt || ''),
    source: typeof v.source === 'string' ? v.source : '',
  };
}

const sidecarName = (entry) => entry.fileName.replace(/\.pdf$/i, SIDECAR);
const newestFirst = (a, b) => String(b.savedAt).localeCompare(String(a.savedAt));

/** One per company: the newest entry for each company key. */
function onePerCompany(entries) {
  const seen = new Map();
  for (const e of [...entries].sort(newestFirst)) if (!seen.has(e.companyKey)) seen.set(e.companyKey, e);
  return [...seen.values()];
}

export function checkPdf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 5 || b.length > MAX_PDF_BYTES) throw new Error('The PDF is empty or over 5 MB.');
  if (String.fromCharCode(...b.subarray(0, 5)) !== '%PDF-') throw new Error('That isn’t a PDF.');
  return b;
}

// ---------------------------------------------------------------------------
// The folder (a FileSystemDirectoryHandle, or anything shaped like one)

export const folderStore = (dir) => ({
  where: 'folder',
  name: dir.name,
  async list() {
    const out = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind !== 'file' || !name.endsWith(SIDECAR)) continue;
      try {
        const entry = parseEntry(await (await handle.getFile()).text());
        if (!entry) continue;
        // The PDF has to be there too.
        await dir.getFileHandle(entry.fileName);
        out.push({ ...entry, where: 'folder' });
      } catch {
        // A half-written or hand-edited pair: left alone.
      }
    }
    return onePerCompany(out);
  },
  async read(entry) {
    const file = await (await dir.getFileHandle(entry.fileName)).getFile();
    return new Blob([await file.arrayBuffer()], { type: 'application/pdf' });
  },
  async write(entry, bytes) {
    const pdf = checkPdf(bytes);
    // The PDF first, then the record: a pair without its record isn't listed.
    await writeFile(dir, entry.fileName, new Blob([pdf], { type: 'application/pdf' }));
    const { where: _where, ...record } = entry;
    await writeFile(dir, sidecarName(entry), new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
    return { ...entry, where: 'folder' };
  },
  async remove(entry) {
    for (const name of [sidecarName(entry), entry.fileName]) {
      try {
        await dir.removeEntry(name);
      } catch (err) {
        if (err?.name !== 'NotFoundError') throw err;
      }
    }
  },
});

async function writeFile(dir, name, blob) {
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  try {
    await w.write(blob);
  } finally {
    await w.close();
  }
}

// ---------------------------------------------------------------------------
// This browser's storage (IndexedDB on the board's own address)

const DB = 'job-board-local';
const DB_VERSION = 1;

function openDb(idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!idb) return reject(new Error('This browser has no local storage for files.'));
    const req = idb.open(DB, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('tailored')) db.createObjectStore('tailored', { keyPath: 'companyKey' });
      if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(storeName, mode, fn, idb) {
  const db = await openDb(idb);
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(storeName, mode);
      const store = t.objectStore(storeName);
      let result;
      Promise.resolve(fn(store)).then((r) => (result = r), reject);
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

const req = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

export const browserStore = (idb) => ({
  where: 'browser',
  name: 'this browser',
  async list() {
    const rows = await tx('tailored', 'readonly', (s) => req(s.getAll()), idb);
    return onePerCompany(rows.map(({ pdf: _pdf, ...e }) => ({ ...e, where: 'browser' })));
  },
  async read(entry) {
    const row = await tx('tailored', 'readonly', (s) => req(s.get(entry.companyKey)), idb);
    if (!row?.pdf) throw new Error('That tailored resume isn’t in this browser any more.');
    return new Blob([row.pdf], { type: 'application/pdf' });
  },
  async write(entry, bytes) {
    const pdf = checkPdf(bytes);
    const { where: _where, ...record } = entry;
    await tx('tailored', 'readwrite', (s) => req(s.put({ ...record, pdf: pdf.slice().buffer })), idb);
    return { ...entry, where: 'browser' };
  },
  async remove(entry) {
    await tx('tailored', 'readwrite', (s) => req(s.delete(entry.companyKey)), idb);
  },
});

// ---------------------------------------------------------------------------
// The folder you picked, remembered in this browser

export const folderSupported = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

// A folder picked before is used wherever this browser can still open it,
// even where it can't show the picker.
export async function savedFolder() {
  try {
    return (await tx('handles', 'readonly', (s) => req(s.get('tailored')))) || null;
  } catch {
    return null;
  }
}

/** Asks you to pick the folder (needs a click). Null when you cancel. */
export async function chooseFolder() {
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'tailored-resumes', mode: 'readwrite', startIn: 'documents' });
  } catch (err) {
    if (err?.name === 'AbortError') return null;
    throw err;
  }
  await tx('handles', 'readwrite', (s) => req(s.put(dir, 'tailored')));
  return dir;
}

export async function forgetFolder() {
  await tx('handles', 'readwrite', (s) => req(s.delete('tailored'))).catch(() => {});
}

/** 'granted', 'prompt' (a click can grant it) or 'denied'. `ask` needs a click. */
export async function folderAccess(dir, ask = false) {
  if (!dir?.queryPermission) return 'denied';
  const opts = { mode: 'readwrite' };
  let state = await dir.queryPermission(opts);
  if (state === 'prompt' && ask) state = await dir.requestPermission(opts);
  return state;
}

/**
 * Where tailored resumes are, as this browser can reach them now:
 * { folder: { name, access } | null, stores: [usable stores], supported }.
 * `ask`: ask for the folder's permission (only from a click).
 */
export async function locate({ ask = false } = {}) {
  const supported = folderSupported();
  const dir = await savedFolder();
  const stores = [];
  let folder = null;
  if (dir) {
    const access = await folderAccess(dir, ask).catch(() => 'denied');
    folder = { name: dir.name, access };
    if (access === 'granted') stores.push(folderStore(dir));
  }
  stores.push(browserStore());
  return { supported, folder, stores };
}

/** Every tailored resume this browser can reach: one per company, the folder's first. */
export async function listAll(stores) {
  const all = [];
  for (const s of stores) {
    try {
      all.push(...(await s.list()));
    } catch {
      // A folder that went away, or no IndexedDB (private windows).
    }
  }
  const seen = new Set();
  return all.filter((e) => !seen.has(e.companyKey) && seen.add(e.companyKey));
}

export const storeFor = (stores, entry) => stores.find((s) => s.where === entry.where) || null;

/** Starts a download of `bytes` as `name` (the copy you keep without a folder). */
export function download(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------------------------------------------------------------------------
// The extension's copy, for Autofill (board-version.js relays these)

const REPLY = 'job-board:tailored-reply';
export const extensionInstalled = () => typeof document !== 'undefined' && !!document.documentElement.dataset.jobBoardExtension;

let rid = 0;
function askExtension(op, payload = {}, timeoutMs = 5000) {
  if (!extensionInstalled()) return Promise.resolve({ ok: false, error: 'not_installed' });
  const id = `t${Date.now()}-${++rid}`;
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
    // An extension older than 1.30.0 doesn't answer.
    const timer = setTimeout(() => done({ ok: false, error: 'no_answer' }), timeoutMs);
    window.addEventListener('message', onMessage);
    window.postMessage({ type: 'job-board:tailored', rid: id, op, ...payload }, window.location.origin);
  });
}

const forExtension = (entry) => ({
  companyKey: entry.companyKey,
  company: entry.company,
  title: entry.title,
  fileName: entry.fileName,
  roles: entry.roles,
  mode: entry.mode,
  savedAt: entry.savedAt,
});

/** Hands the PDF to the extension. { ok } or { ok: false, error }. */
export async function extensionPut(entry, bytes) {
  const pdf = checkPdf(bytes).slice().buffer;
  return askExtension('put', { entry: forExtension(entry), pdf }, 15000);
}

export const extensionRemove = (key) => askExtension('delete', { companyKey: key });

/** Makes the extension's copies match `entries`: adds what it lacks (or
 * holds an older copy of) and removes what's gone. */
export async function syncExtension(entries, readPdf) {
  const r = await askExtension('list');
  if (!r.ok) return r;
  const have = new Map((r.items || []).map((i) => [i.companyKey, i.savedAt]));
  let added = 0,
    removed = 0;
  for (const e of entries) {
    if (have.get(e.companyKey) === e.savedAt) continue;
    try {
      const bytes = new Uint8Array(await (await readPdf(e)).arrayBuffer());
      if ((await extensionPut(e, bytes)).ok) added++;
    } catch {
      // One unreadable file doesn't stop the rest.
    }
  }
  const keep = new Set(entries.map((e) => e.companyKey));
  for (const key of have.keys()) if (!keep.has(key) && (await extensionRemove(key)).ok) removed++;
  return { ok: true, added, removed };
}
