// The company's tailored resume for an application (web/src/latex/tailor.js,
// web/src/tailored-local.js). Tailored resumes are kept on this computer
// only, never on the board's server: in the folder `tailoredFolder` in
// config.json (default Documents/Tailored resumes in your home folder), the
// one you pick on the board's Resumes page. Each is a PDF and a
// ".tailored.json" record beside it (company, roles, mode).
//
// One per company: when the company has one, every role there is filled with
// it. Without one, and with "tailor": "honest" or "aggressive" in
// config.json, the agent makes one in its own browser on the board's LaTeX
// editor page (?tailor=<job>&auto=<mode>): the page asks the server's AI,
// runs the truth check, undoes anything it flags and compiles the PDF; the
// agent takes the PDF from that page and writes it into the folder. Several
// roles at the company make it Honest. Nothing is kept that the check
// refused.
//
// "tailor": "off" never uses a tailored resume: every application gets the
// match's pick as it is. "ask": a company without one stops once, before the
// fill, as Needs you with a link to tailor it on the board; the next try
// uses the tailored resume if you made one (in the same folder), else the
// pick as it is.
//
// Before the fill, the PDF is handed to the extension in the agent's browser
// (agentPutTailored in extension/tailored-local.js), which attaches it as
// "local:<company key>".
//
// What the user picked on the board's Auto-apply step comes first, whatever
// "tailor" says (the queue item's `resumeId` and `resumeTailored`, see
// boardChoice): one of their resumes as it is (nothing tailored, nothing
// from the folder), or the tailored resume they approved for the company,
// which must then be in the folder: without it the job stops as Needs you
// instead of going out with another resume.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HOME, log } from './config.js';

/** The folder tailored resumes are kept in (config.json `tailoredFolder`). */
export function folderOf(config = {}) {
  const f = String(config.tailoredFolder || '').trim();
  if (!f) return join(homedir(), 'Documents', 'Tailored resumes');
  return f.startsWith('~') ? join(homedir(), f.slice(1)) : f;
}
const SIDECAR = '.tailored.json';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_TIMEOUT_MS = 4 * 60_000;
const MODES = ['honest', 'aggressive'];
const ASKED_FILE = join(HOME, 'tailor-asked.json');

// Queue items already asked about ("tailor": "ask"), so the next try goes on.
function readAsked() {
  try {
    const v = JSON.parse(readFileSync(ASKED_FILE, 'utf8'));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}
function markAsked(key) {
  try {
    mkdirSync(HOME, { recursive: true });
    writeFileSync(ASKED_FILE, JSON.stringify([...readAsked().filter((k) => k !== key), key].slice(-500)));
  } catch (err) {
    log('tailor-asked write failed', err.message);
  }
}

/** "Acme, Inc." and "ACME" are one company (same as companyKey() in
 * web/src/latex/tailor.js and company_key() in crates/api/src/tailor.rs). */
const SUFFIXES = new Set('inc incorporated llc ltd limited corp corporation co company gmbh ag plc sa bv pbc lp llp'.split(' '));
export function companyKey(name) {
  const ws = String(name ?? '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  while (ws.length > 1 && SUFFIXES.has(ws[ws.length - 1])) ws.pop();
  return ws.join('');
}

/** A file name Windows and macOS both accept. */
export function safeFileName(name) {
  const s = String(name ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 150);
  if (!s) return 'Tailored resume.pdf';
  return /\.pdf$/i.test(s) ? s : `${s}.pdf`;
}

/**
 * What the user picked for this application on the board's Auto-apply step
 * (web/src/components/ApplyFlow.jsx; queue item `resumeTailored`,
 * `resumeId`): { tailored: true } for the company's tailored resume they
 * approved, { tailored: false, resumeId } for one of their resumes as it is,
 * or null when nothing was picked (the match's pick, or the folder's
 * tailored resume as "tailor" says).
 */
export function boardChoice(item) {
  if (item?.resumeTailored === true) return { tailored: true, resumeId: '' };
  const id = typeof item?.resumeId === 'string' && UUID.test(item.resumeId) ? item.resumeId : '';
  return id ? { tailored: false, resumeId: id } : null;
}

/** The tailored resume for this company in `list` ({ companyKey, ... }), or null. */
export function findFor(list, company) {
  const key = companyKey(company);
  return (key && (list || []).find((t) => (t.companyKey || companyKey(t.company)) === key)) || null;
}

/**
 * The tailored resumes in `dir`: every "<name>.tailored.json" whose PDF is
 * there too, newest first, one per company. Each { company, companyKey,
 * title, fileName, roles, mode, savedAt, file }.
 */
export function readFolder(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith(SIDECAR)) continue;
    try {
      const v = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (v?.kind !== 'tailored-resume' || typeof v.company !== 'string' || typeof v.fileName !== 'string') continue;
      if (!/\.pdf$/i.test(v.fileName) || /[/\\]/.test(v.fileName)) continue;
      const key = companyKey(v.company);
      const file = join(dir, v.fileName);
      if (!key || !existsSync(file)) continue;
      out.push({
        company: v.company,
        companyKey: key,
        title: String(v.title || v.fileName.replace(/\.pdf$/i, '')),
        fileName: v.fileName,
        roles: Array.isArray(v.roles) ? v.roles.map(String) : [],
        mode: MODES.includes(v.mode) ? v.mode : 'honest',
        savedAt: String(v.savedAt || ''),
        file,
      });
    } catch {
      // A half-written or hand-edited record: left alone.
    }
  }
  out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  const seen = new Set();
  return out.filter((t) => !seen.has(t.companyKey) && seen.add(t.companyKey));
}

const writeAtomic = (file, data) => {
  writeFileSync(file + '.part', data);
  renameSync(file + '.part', file);
};

/** Writes the page's tailored resume ({ entry, pdf: base64 }) into `dir`, as
 * the board page does: the PDF, then its record. Returns the folder entry. */
export function writeToFolder(dir, made) {
  const e = made?.entry || {};
  const bytes = Buffer.from(String(made?.pdf || ''), 'base64');
  if (bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('the page gave no PDF');
  const key = companyKey(e.company);
  if (!key) throw new Error('the tailored resume has no company');
  const fileName = safeFileName(e.fileName || e.title || `${e.company} - tailored`);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, fileName), bytes);
  const record = { format: 1, kind: 'tailored-resume', ...e, company: e.company, companyKey: key, fileName, savedAt: e.savedAt || new Date().toISOString() };
  writeAtomic(join(dir, fileName.replace(/\.pdf$/i, SIDECAR)), JSON.stringify(record, null, 2));
  return readFolder(dir).find((t) => t.companyKey === key) || null;
}

/** The page's template and fit options from config.json: "tailorTemplate":
 * "jake" (default, Jake's Resume) or "own" (the resume's own LaTeX), and
 * "tailorFit": true (default, fit to one page) or false. */
export function pageOptions(config = {}) {
  const template = config.tailorTemplate === 'own' ? 'own' : 'jake';
  const fit = config.tailorFit === false ? '0' : '1';
  return `&template=${template}&fit=${fit}`;
}

// Opens the board's tailoring page in the agent's browser and waits for its
// verdict on <html data-tailor-state>.
async function makeOnPage({ config, browser, item, mode }) {
  const ctx = await browser.start();
  const page = await ctx.newPage();
  try {
    const url = `${config.portalUrl}/resumes/latex?tailor=${encodeURIComponent(item.jobId)}&auto=${mode}${pageOptions(config)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const handle = await page
      .waitForFunction(
        () => {
          const d = document.documentElement.dataset;
          if (['saved', 'reused', 'refused', 'error'].includes(d.tailorState))
            return { state: d.tailorState, resumeId: d.tailorResume || '', message: d.tailorMessage || '', made: window.__jobTailored || null };
          // The board isn't signed in in this browser.
          if (/sign in/i.test(document.body?.innerText || '') && !document.querySelector('.tailor-panel'))
            return { state: 'signed_out', resumeId: '', message: '' };
          return null;
        },
        null,
        { timeout: PAGE_TIMEOUT_MS, polling: 1000 }
      )
      .catch(() => null);
    return handle ? await handle.jsonValue() : { state: 'timeout', resumeId: '', message: '', made: null };
  } finally {
    await page.close().catch(() => {});
  }
}

const NOTES = {
  signed_out: () => 'Not tailored: sign in to the job board once in the agent’s browser window.',
  refused: (r) => `Not tailored: the truth check refused it (${r.message}).`,
  error: (r) => `Not tailored: ${r.message || 'the tailoring page stopped'}.`,
  timeout: () => 'Not tailored: the tailoring page took longer than 4 minutes.',
};

/**
 * The resume to attach for `item` ({ jobId, company, title }):
 * { resumeId: "local:<company key>", title, file, made, note } for the
 * company's tailored resume, or { resumeId: '', note } when there is none
 * (the match's pick is used). `choice` (boardChoice(item) unless given):
 * one of the user's resumes as it is gives { resumeId: '', chosen: <id> };
 * the tailored one they approved, when it can't be attached, gives
 * { resumeId: '', missing: true, note } (stop and ask, never another
 * resume). Never throws: any problem is a note and the pick.
 */
export async function tailoredFor({ config, browser, item, choice = boardChoice(item) }) {
  if (choice && !choice.tailored) return { resumeId: '', chosen: choice.resumeId, note: '' };
  const approved = !!choice?.tailored;
  const mode = String(config.tailor || '').toLowerCase();
  if (mode === 'off' && !approved) return { resumeId: '', note: '' };
  const dir = folderOf(config);
  let t = findFor(readFolder(dir), item.company);
  let made = false;
  const company = item.company || 'this company';
  if (!t && approved) {
    return {
      resumeId: '',
      missing: true,
      note: `You approved a tailored resume for ${company}, but it isn’t in your tailored resumes folder (${dir}). On the board, pick that folder on the Resumes page so tailored resumes are saved there (or move the PDF and its .tailored.json there), then press Try again; or press Auto-apply on the job again and choose another resume.`,
    };
  }
  if (!t && mode === 'ask' && item.jobId) {
    const key = String(item.id || item.jobId);
    if (!readAsked().includes(key)) {
      markAsked(key);
      const url = `${config.portalUrl}/resumes/latex?tailor=${encodeURIComponent(item.jobId)}`;
      return {
        resumeId: '',
        ask: true,
        note: `Tailor your resume for ${item.company || 'this company'}? Pick Honest or Aggressive here: ${url} and save it into your tailored resumes folder (${dir}), then press Try again. Try again without one applies with your resume as it is.`,
      };
    }
    return { resumeId: '', note: `No tailored resume for ${item.company || 'this company'} in ${dir}: used your resume as it is.` };
  }
  if (!t && MODES.includes(mode) && item.jobId) {
    const r = await makeOnPage({ config, browser, item, mode }).catch((err) => ({ state: 'error', message: err.message }));
    log('tailor page', item.id, r.state);
    if (r.state !== 'saved' && r.state !== 'reused') return { resumeId: '', note: (NOTES[r.state] || NOTES.error)(r) };
    try {
      t = writeToFolder(dir, r.made);
    } catch (err) {
      return { resumeId: '', note: `Not tailored: it couldn’t be kept in ${dir} (${err.message}).` };
    }
    made = r.state === 'saved';
  }
  if (!t) return { resumeId: '', note: '' };
  // The extension in the agent's browser attaches it.
  try {
    const put = await browser.putTailored({
      entry: { companyKey: t.companyKey, company: t.company, title: t.title, fileName: t.fileName, roles: t.roles, mode: t.mode, savedAt: t.savedAt },
      base64: readFileSync(t.file).toString('base64'),
    });
    if (!put?.ok) throw new Error(put?.error || 'the extension didn’t take it (update it to 1.30.0 or later)');
  } catch (err) {
    log('tailored to extension failed', err.message);
    if (approved)
      return { resumeId: '', missing: true, note: `${t.company}’s tailored resume, which you approved, couldn’t be attached (${err.message}). Nothing was filled: fix that, then press Try again.` };
    return { resumeId: '', note: `${t.company}’s tailored resume couldn’t be attached (${err.message}): used your resume as it is.` };
  }
  const how = made ? 'Tailored a resume for' : 'Used the tailored resume for';
  return { resumeId: `local:${t.companyKey}`, title: t.title, file: t.file, made, note: `${how} ${t.company}: “${t.title}”.` };
}

/** The match with the resume that's attached as its pick (the tailored
 * one, or the one the user picked on the board), so the rules see it. */
export function withTailored(match, t) {
  if (t?.chosen) return { ...(match || {}), pick: { ...(match?.pick || {}), resumeId: t.chosen, chosen: true } };
  if (!t?.resumeId) return match;
  return { ...(match || {}), pick: { ...(match?.pick || {}), resumeId: t.resumeId, tailored: true } };
}
