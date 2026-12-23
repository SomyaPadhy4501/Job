// The company's tailored resume for an application (web/src/latex/tailor.js).
// Tailored resumes are kept on the job board's server, one per company: the
// agent lists them at /api/agent/tailored and downloads a PDF from
// /api/agent/tailored/<companyKey>/file. The PDF it has read is kept under
// HOME/tailored-cache (one file per company and save), so a retry doesn't
// wait for the paced board again.
//
// One per company: when the company has one, every role there is filled with
// it. Without one, and with "tailor": "honest" or "aggressive" in
// config.json, the agent makes one in its own browser on the board's LaTeX
// editor page (?tailor=<job>&auto=<mode>): the page asks the server's AI,
// runs the truth check, undoes anything it flags, compiles the PDF and saves
// it on the board itself; the agent then reads it back from the list. Several
// roles at the company make it Honest. Nothing is kept that the check refused.
//
// "tailor": "off" never uses a tailored resume: every application gets the
// match's pick as it is. "ask": a company without one stops once, before the
// fill, as Needs you with a link to tailor it on the board; the next try
// uses the tailored resume if you made one, else the pick as it is.
//
// What the user picked on the board's Auto-apply step comes first, whatever
// "tailor" says (the queue item's `resumeId` and `resumeTailored`, see
// boardChoice): one of their resumes as it is (nothing tailored), or the
// tailored resume they approved for the company, which must then be on the
// board and downloadable: without it the job stops as Needs you instead of
// going out with another resume.
//
// The picked tailored resume goes to the fill as its id (`resumeId`, the
// entry's resumeId); the extension in the agent's browser fetches the PDF
// itself.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOME, log } from './config.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_TIMEOUT_MS = 4 * 60_000;
const MODES = ['honest', 'aggressive'];
const ASKED_FILE = join(HOME, 'tailor-asked.json');
const CACHE_DIR = join(HOME, 'tailored-cache');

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

/**
 * What the user picked for this application on the board's Auto-apply step
 * (web/src/components/ApplyFlow.jsx; queue item `resumeTailored`,
 * `resumeId`): { tailored: true } for the company's tailored resume they
 * approved, { tailored: false, resumeId } for one of their resumes as it is,
 * or null when nothing was picked (the match's pick, or the company's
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

const isPdf = (bytes) => bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-';
const writeAtomic = (file, data) => {
  writeFileSync(file + '.part', data);
  renameSync(file + '.part', file);
};

/**
 * The local file of a tailored resume's PDF ({ companyKey, savedAt, resumeId }
 * from the board's list): the cached copy when it is this save, else downloaded
 * from the board and cached. The cache holds one save per company; an older
 * save is removed. Throws when the board has no PDF or the download fails.
 */
export async function pdfFor(portal, t) {
  const key = String(t.companyKey || companyKey(t.company));
  if (!key) throw new Error('the tailored resume has no company');
  const prefix = createHash('sha256').update(key).digest('hex').slice(0, 16);
  const stamp = String(t.savedAt || t.resumeId || 'v').replace(/[^0-9A-Za-z]/g, '').slice(0, 40) || 'v';
  const name = `${prefix}-${stamp}.pdf`;
  const file = join(CACHE_DIR, name);
  if (existsSync(file) && isPdf(readFileSync(file))) return file;
  const bytes = await portal.tailoredFile(key);
  if (!isPdf(bytes)) throw new Error('the board sent no PDF');
  mkdirSync(CACHE_DIR, { recursive: true });
  writeAtomic(file, bytes);
  for (const old of readdirSync(CACHE_DIR)) if (old.startsWith(prefix + '-') && old !== name) rmSync(join(CACHE_DIR, old), { force: true });
  return file;
}

// The company's tailored resumes as the board lists them (one per company).
async function listOf(portal, { fresh = false } = {}) {
  const r = await portal.tailoredList({ fresh });
  return Array.isArray(r?.tailored) ? r.tailored : [];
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
// verdict on <html data-tailor-state>. "saved" or "reused" means the board
// has it (with its id in data-tailor-resume).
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
            return { state: d.tailorState, resumeId: d.tailorResume || '', message: d.tailorMessage || '' };
          // The board isn't signed in in this browser.
          if (/sign in/i.test(document.body?.innerText || '') && !document.querySelector('.tailor-panel'))
            return { state: 'signed_out', resumeId: '', message: '' };
          return null;
        },
        null,
        { timeout: PAGE_TIMEOUT_MS, polling: 1000 }
      )
      .catch(() => null);
    return handle ? await handle.jsonValue() : { state: 'timeout', resumeId: '', message: '' };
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
 * { resumeId, title, file, made, note } for the company's tailored resume on
 * the board (`resumeId` is its id; `file` the local PDF), or { resumeId: '',
 * note } when there is none (the match's pick is used). `choice`
 * (boardChoice(item) unless given): one of the user's resumes as it is gives
 * { resumeId: '', chosen: <id> }; the tailored one they approved, when it
 * isn't on the board or can't be downloaded, gives { resumeId: '', missing:
 * true, note } (stop and ask, never another resume). Otherwise a problem is a
 * note and the pick.
 */
export async function tailoredFor({ config, portal, browser, item, choice = boardChoice(item) }) {
  if (choice && !choice.tailored) return { resumeId: '', chosen: choice.resumeId, note: '' };
  const approved = !!choice?.tailored;
  const mode = String(config.tailor || '').toLowerCase();
  if (mode === 'off' && !approved) return { resumeId: '', note: '' };
  const company = item.company || 'this company';
  let t;
  try {
    t = findFor(await listOf(portal), item.company);
  } catch (err) {
    log('tailored list failed', item.id, err.message);
    if (approved)
      return { resumeId: '', missing: true, note: `Couldn’t reach your tailored resumes on the job board (${err.message}), and you approved one for ${company}. Nothing was filled: fix that, then press Try again.` };
    return { resumeId: '', note: `Couldn’t reach your tailored resumes on the job board (${err.message}): used your resume as it is.` };
  }
  if (!t && approved) {
    return {
      resumeId: '',
      missing: true,
      note: `You approved a tailored resume for ${company}, but it isn’t on the job board. Save it there, then press Try again; or press Auto-apply on the job again and choose another resume.`,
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
        note: `Tailor your resume for ${company}? Pick Honest or Aggressive here: ${url} and save it on the job board, then press Try again. Try again without one applies with your resume as it is.`,
      };
    }
    return { resumeId: '', note: `No tailored resume for ${company} on the job board: used your resume as it is.` };
  }
  let made = false;
  if (!t && MODES.includes(mode) && item.jobId) {
    const r = await makeOnPage({ config, browser, item, mode }).catch((err) => ({ state: 'error', message: err.message }));
    log('tailor page', item.id, r.state);
    if (r.state !== 'saved' && r.state !== 'reused') return { resumeId: '', note: (NOTES[r.state] || NOTES.error)(r) };
    // The page saved it on the board: read it back (the list isn't cached).
    try {
      const list = await listOf(portal, { fresh: true });
      t = list.find((x) => r.resumeId && x.resumeId === r.resumeId) || findFor(list, item.company);
    } catch (err) {
      log('tailored list failed', item.id, err.message);
      return { resumeId: '', note: `Not tailored: the job board didn’t show the new resume (${err.message}).` };
    }
    if (!t) return { resumeId: '', note: `Not tailored: the job board doesn’t show a tailored resume for ${company} after the page saved it.` };
    made = r.state === 'saved';
  }
  if (!t) return { resumeId: '', note: '' };
  let file;
  try {
    if (!t.resumeId) throw new Error('the board gave it no id');
    file = await pdfFor(portal, t);
  } catch (err) {
    log('tailored file failed', item.id, err.message);
    if (approved)
      return { resumeId: '', missing: true, note: `${t.company}’s tailored resume, which you approved, couldn’t be downloaded from the job board (${err.message}). Nothing was filled: fix that, then press Try again.` };
    return { resumeId: '', note: `${t.company}’s tailored resume couldn’t be downloaded (${err.message}): used your resume as it is.` };
  }
  const how = made ? 'Tailored a resume for' : 'Used the tailored resume for';
  return { resumeId: t.resumeId, title: t.title || t.fileName || '', file, made, note: `${how} ${t.company}: “${t.title || t.fileName || company}”.` };
}

/** The match with the resume that's attached as its pick (the tailored
 * one, or the one the user picked on the board), so the rules see it. */
export function withTailored(match, t) {
  if (t?.chosen) return { ...(match || {}), pick: { ...(match?.pick || {}), resumeId: t.chosen, chosen: true } };
  if (!t?.resumeId) return match;
  return { ...(match || {}), pick: { ...(match?.pick || {}), resumeId: t.resumeId, tailored: true } };
}
