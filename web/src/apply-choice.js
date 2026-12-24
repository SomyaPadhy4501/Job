// The board's Auto-apply step (components/ApplyFlow.jsx, and the approval at
// the end of tailoring in components/TailorPanel.jsx): which resume an
// application attaches, picked before anything is filled. One of the user's
// resumes as it is, or the tailored resume they approved for the company,
// which is stored on the server (R-J6): the queue keeps only that choice
// (`resumeTailored`, migrations/029), and the server hands the company's
// copy to each filler.
// Pure: no React, no DOM, no network, so test/web-apply-choice.test.mjs can
// import it.

/** Change requests one tailoring run takes (the newest), and one's length;
 * the server keeps the same limits (crates/api/src/tailor.rs). */
export const MAX_REQUESTS = 5;
export const MAX_REQUEST_CHARS = 500;

/** What a resume is to the LaTeX tools: 'latex' (made in the editor), 'pdf'
 * (can be read here) or 'other' (a Word file: save it as PDF first). Also
 * what resume-latex.js gives (it re-exports this). */
export function resumeKind(resume) {
  if (resume?.hasSource) return 'latex';
  if (resume?.mimeType === 'application/pdf' || /\.pdf$/i.test(resume?.fileName || '')) return 'pdf';
  return 'other';
}

const APPLIED = ['submitted', 'submitted_by_you', 'submitted_by_agent'];

/**
 * Whether the resume of the job's queue item (or none yet) can still be
 * chosen: { ok: true } or { ok: false, why }. Only before anything is
 * filled, or after a stop. `auto`: auto-apply's job (a filled application
 * waiting for approval can be filled again with another resume there).
 */
export function choosable(item, auto) {
  if (!item) return { ok: true };
  const s = item.status;
  if (APPLIED.includes(s)) return { ok: false, why: 'You’ve applied to this job already.' };
  if (['filling', 'approved', 'submitting'].includes(s)) return { ok: false, why: 'It’s being filled or sent right now.' };
  if (s === 'queued' && item.fillingBy) return { ok: false, why: 'The apply agent is filling it right now.' };
  if (s === 'prepared' && !auto) return { ok: false, why: 'It’s filled and waits for your approval on the Queue page.' };
  return { ok: true };
}

/**
 * The requests that queue the job with the picked resume, in order, as
 * [{ method, path, body }]. `auto`: a system auto-apply is ready for (R-J1),
 * else the apply agent's. `resumeId`: the resume as it is, or with
 * `tailored` the one the tailored resume was made from ('' when gone).
 * `link`: the job's { url, title, company }, added as a link when this
 * deploy's database doesn't have the board's job (as useStartAutoApply does).
 */
export function queueRequests({ jobId, link, item, auto, resumeId, tailored }) {
  const pick = { resumeId: resumeId || '', resumeTailored: !!tailored };
  const job = { jobId, ...(link?.url ? { url: link.url, title: link.title || '', company: link.company || '' } : {}) };
  const id = item && !String(item.id).startsWith('pending-') ? item.id : null;
  if (!id) return [{ method: 'POST', path: '/api/me/queue', body: { ...job, ...(auto ? { auto: true } : {}), ...pick } }];
  if (auto) return [{ method: 'POST', path: `/api/me/queue/${id}/auto`, body: pick }];
  // The agent's job: the resume goes with it, then it's back in the queue
  // (from Needs you or Skipped) for the agent to take.
  const out = [{ method: 'POST', path: '/api/me/queue', body: { ...job, ...pick } }];
  if (item.status !== 'queued') out.push({ method: 'PATCH', path: `/api/me/queue/${id}`, body: { status: 'queued' } });
  return out;
}

const MODES = ['honest', 'aggressive'];

/** Where the picked resume is tailored for the job: the LaTeX page (a full
 * page load: only that path's CSP lets the compiler run), which starts at
 * once and ends with Approve / Request changes (`apply=1`). With `bg`, it
 * tailors in the background, saves it and marks the queue item
 * (`queueId`) ready under Needs you. With `review`, it opens an already-saved
 * tailored resume for this company so you can approve, edit or request changes.
 * A link that isn't on the board has no `jobId`: its queue item names it. */
export function tailorHref({ jobId, resumeId, mode, bg = false, queueId = '', go = true, review = false }) {
  const q = new URLSearchParams({ tailor: String(jobId || queueId), from: resumeId || '', mode: MODES.includes(mode) ? mode : 'honest', apply: '1' });
  if (go) q.set('go', '1');
  if (bg) q.set('bg', '1');
  if (review) q.set('review', '1');
  if (queueId) q.set('queue', String(queueId));
  return `/resumes/latex?${q}`;
}

/** What `?tailor=` names: { jobId, queueId }, a job on the board or the queue
 * item of a link that isn't; null for anything else. */
export function tailorRef(raw) {
  const s = String(raw ?? '');
  if (/^[1-9]\d{0,9}$/.test(s)) return { jobId: Number(s), queueId: '' };
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s)) return { jobId: null, queueId: s.toLowerCase() };
  return null;
}

/** Whether a typed address is worth looking up: a whole https link. */
export function lookable(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'https:' && u.hostname.includes('.') && !/\s/.test(String(raw).trim());
  } catch {
    return false;
  }
}

/**
 * What adds a pasted link (POST /api/me/queue). `found`: what the look-up
 * said, if it's in: the board's own job goes by its id; any other link with
 * its names and description, as read or as you corrected them. `resumeId`:
 * the resume, '' for the best match; `tailored`: the company's tailored one,
 * made from it.
 */
export function addLinkBody({ url, found, company, title, description, resumeId, tailored }) {
  const pick = { resumeId: resumeId || '', resumeTailored: !!tailored };
  if (found?.jobId) return { jobId: found.jobId, url: found.url || url, ...pick };
  return {
    url,
    ...(found ? { company: company || '', title: title || '', ...(String(description || '').trim() ? { description } : {}) } : {}),
    ...pick,
  };
}

const TAILOR_TAG = /\s*\[tailor:\s*(working|ready|review)(?:\s+([^\]]*))?\]\s*/i;

/** A compact note tag tracking background tailoring on a Needs-you queue item
 * (same pattern as NeedsForm's `[form: ...]`). Never holds resume contents (R-J6). */
export function tailorNote(state, detail = '', { jobId = '', from = '', mode = 'honest' } = {}) {
  const kind = ['working', 'ready', 'review'].includes(state) ? state : 'review';
  const m = MODES.includes(mode) ? mode : 'honest';
  const cleanDetail = String(detail || '').replace(/\s+/g, ' ').replace(/[[\]]/g, '').trim().slice(0, 260);
  const text =
    kind === 'working'
      ? 'Tailoring your resume in the background… It’ll move to Needs you once it’s ready to review and approve.'
      : kind === 'ready'
        ? 'Tailored resume is ready for your approval. Open this job to preview it and continue to apply.'
        : `Tailoring paused — review it before applying.${cleanDetail ? ` ${cleanDetail}` : ''}`;
  const attrs = [jobId ? `job=${jobId}` : '', from ? `from=${from}` : '', `mode=${m}`].filter(Boolean).join(' ');
  return `${text} [tailor: ${kind}${attrs ? ` ${attrs}` : ''}]`;
}

/** Parses `[tailor: working|ready|review job=... from=... mode=...]` from a note. */
export function parseTailorTag(note) {
  const m = TAILOR_TAG.exec(String(note || ''));
  if (!m) return null;
  const attrs = {};
  for (const part of (m[2] || '').split(/\s+/)) {
    const eq = part.indexOf('=');
    if (eq > 0) attrs[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return {
    state: m[1].toLowerCase(),
    jobId: /^\d+$/.test(attrs.job || '') ? Number(attrs.job) : null,
    from: attrs.from || '',
    mode: MODES.includes(attrs.mode) ? attrs.mode : 'honest',
  };
}

/** The queue item's note without its `[tailor: ...]` tag. */
export function stripTailorTag(note) {
  return String(note || '').replace(TAILOR_TAG, ' ').trim();
}

/** The change requests so far with a new one: one line, cut to
 * MAX_REQUEST_CHARS, the newest MAX_REQUESTS kept; an empty one changes
 * nothing. */
export function addRequest(list, text) {
  const line = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_REQUEST_CHARS);
  const all = Array.isArray(list) ? list : [];
  return line ? [...all, line].slice(-MAX_REQUESTS) : all;
}

/** How the Queue page names an item's resume. */
export function resumeLabel(item, resumes) {
  if (item?.resumeTailored) return `the tailored one for ${item.company || 'this company'}`;
  const id = item?.resumeId || '';
  const r = (resumes || []).find((x) => x.id === id);
  return r ? r.title || r.fileName : id ? 'a resume you deleted' : 'best match for the job';
}

/**
 * The step's list: the company's tailored resume first (`tailored`: its
 * entry from GET /api/me/tailored, when the company has one), then every
 * resume, the job's best match first (`match`: the board's /match answer).
 * The caller passes only resumes that aren't tailored ones. Each option
 * { id, title, kind: 'tailored'|'latex'|'pdf'|'other', score, rank, entry?,
 * resume? }; the tailored one's id is 'tailored'.
 */
export function resumeOptions({ resumes, match, tailored }) {
  const rank = new Map((match?.resumes || []).map((r, i) => [r.id, { i, score: r.score ?? null }]));
  const list = (resumes || [])
    .map((r) => ({ id: r.id, title: r.title || r.fileName, kind: resumeKind(r), score: rank.get(r.id)?.score ?? null, rank: rank.get(r.id)?.i ?? 1e6, resume: r }))
    .sort((a, b) => a.rank - b.rank);
  return tailored ? [{ id: 'tailored', title: tailored.title, kind: 'tailored', score: null, rank: -1, entry: tailored }, ...list] : list;
}

/**
 * Why the picked option can't be tailored here, or '' when it can.
 * `hasTailored`: the company already has a tailored resume (one per
 * company, R-J5).
 */
export function tailorBlocked(option, { hasTailored, company } = {}) {
  if (!option) return 'Pick a resume first.';
  if (option.kind === 'tailored') return '';
  if (hasTailored)
    return `${company || 'This company'} already has a tailored resume (one per company): it’s first in the list. To make a new one, delete it on the Resumes page.`;
  if (option.kind === 'other') return 'A Word file can’t be tailored here: save it as a PDF and upload that.';
  return '';
}
