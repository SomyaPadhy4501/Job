// The company's tailored resume for an application (crates/api/src/tailor.rs,
// web/src/latex/tailor.js). One per company: when the company has one, every
// role there is filled with it. Without one, and with "tailor": "honest" or
// "aggressive" in config.json, the agent makes one in its own browser on the
// board's LaTeX editor page (?tailor=<job>&auto=<mode>): the page asks the
// server's AI, runs the truth check, undoes anything it flags, compiles the
// PDF and saves it to "Tailored resumes". Several roles at the company make
// it Honest. Nothing is saved that the check refused.
//
// "tailor": "off" never uses a tailored resume: every application gets the
// match's pick as it is. "ask": a company without one stops once, before the
// fill, as Needs you with a link to tailor it on the board; the next try
// uses the tailored resume if you made one, else the pick as it is.
//
// A copy of each tailored PDF is kept in the local "Tailored resumes" folder
// (HOME), named like "Acme - Software Engineer - 2026-12-09 1430.pdf".
//
// Requests go through the portal's pacing (one every 30 s to the live site);
// the list is read once per five minutes. Making one opens one board page in
// the agent's browser (the page's own requests, like opening it yourself),
// once per company.
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { HOME, log } from './config.js';

export const FOLDER = join(HOME, 'Tailored resumes');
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
  return s ? (/\.pdf$/i.test(s) ? s : `${s}.pdf`) : 'Tailored resume.pdf';
}

/** The tailored resume for this company in `list` ({ companyKey, ... }), or null. */
export function findFor(list, company) {
  const key = companyKey(company);
  return (key && (list || []).find((t) => (t.companyKey || companyKey(t.company)) === key)) || null;
}

async function list(portal) {
  const r = await portal.request('/api/agent/tailored', { auth: true, cache: true });
  return r?.tailored || [];
}

// The PDF in the local folder (downloaded once).
async function keepLocal(portal, config, t) {
  const file = join(FOLDER, safeFileName(t.fileName || t.title || `${t.company} - tailored`));
  if (existsSync(file)) return file;
  const bytes = await portal.turn(async () => {
    const res = await fetch(`${config.portalUrl}/api/agent/tailored/${encodeURIComponent(t.resumeId)}/file`, {
      headers: { Authorization: 'Bearer ' + config.agentToken },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    log('GET', '/api/agent/tailored/<id>/file', res.status);
    if (!res.ok) throw new Error(`The tailored resume couldn't be downloaded (${res.status}).`);
    return Buffer.from(await res.arrayBuffer());
  });
  mkdirSync(FOLDER, { recursive: true });
  writeFileSync(file + '.part', bytes);
  renameSync(file + '.part', file);
  return file;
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
 * { resumeId, title, file, made, note } for the company's tailored resume, or
 * { resumeId: '', note } when there is none (the match's pick is used).
 * Never throws: any problem is a note and the pick.
 */
export async function tailoredFor({ config, portal, browser, item }) {
  const mode = String(config.tailor || '').toLowerCase();
  if (mode === 'off') return { resumeId: '', note: '' };
  let all;
  try {
    all = await list(portal);
  } catch (err) {
    // 503: the server has no tailoring yet (migration 018).
    log('tailored list failed', err.message);
    return { resumeId: '', note: '' };
  }
  let t = findFor(all, item.company);
  let made = false;
  if (!t && mode === 'ask' && item.jobId) {
    const key = String(item.id || item.jobId);
    if (!readAsked().includes(key)) {
      markAsked(key);
      const url = `${config.portalUrl}/resumes/latex?tailor=${encodeURIComponent(item.jobId)}`;
      return {
        resumeId: '',
        ask: true,
        note: `Tailor your resume for ${item.company || 'this company'}? Pick Honest or Aggressive here: ${url} and save it, then press Try again. Try again without one applies with your resume as it is.`,
      };
    }
    return { resumeId: '', note: `No tailored resume for ${item.company || 'this company'}: used your resume as it is.` };
  }
  if (!t && MODES.includes(mode) && item.jobId) {
    const r = await makeOnPage({ config, browser, item, mode }).catch((err) => ({ state: 'error', message: err.message }));
    log('tailor page', item.id, r.state);
    if (r.state !== 'saved' && r.state !== 'reused') return { resumeId: '', note: (NOTES[r.state] || NOTES.error)(r) };
    portal.cache?.clear?.();
    all = await list(portal).catch(() => []);
    t = findFor(all, item.company) || (r.resumeId ? { resumeId: r.resumeId, title: r.message, company: item.company } : null);
    made = r.state === 'saved';
  }
  if (!t) return { resumeId: '', note: '' };
  let file = '';
  try {
    file = await keepLocal(portal, config, t);
  } catch (err) {
    log('tailored download failed', err.message);
  }
  const how = made ? 'Tailored a resume for' : 'Used the tailored resume for';
  return { resumeId: t.resumeId, title: t.title || '', file, made, note: `${how} ${t.company}: “${t.title || t.resumeId}”.` };
}

/** The match with the tailored resume as its pick, so the rules see the
 * resume that's attached. */
export function withTailored(match, t) {
  if (!t?.resumeId) return match;
  return { ...(match || {}), pick: { ...(match?.pick || {}), resumeId: t.resumeId, tailored: true } };
}
