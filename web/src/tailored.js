// Tailored resumes: the checked copies the tailor page saved to the server
// (POST /api/me/tailored, one per company). Stored like every other resume:
// the PDF in the server's storage, the LaTeX source encrypted (migration 018
// and crates/api/src/tailor.rs). A tailored resume is also a resume row, so
// its file, source and delete are the resume routes (/api/me/resumes/{id}/...).
// Callers do the requests with `api()` / `apiBlob()` from account.js; this
// module is pure (no network, no React), so test/web-tailored.test.mjs can
// import it.
import { companyKey } from './latex/tailor.js';
import { resumeId } from './safe-url.js';

/** The server's limit for one PDF (crates/api/src/tailor.rs via upload checks). */
export const MAX_PDF_BYTES = 5 * 1024 * 1024;

/** The PDF bytes, checked: a PDF of at most 5 MB. Returns a Uint8Array. */
export function checkPdf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 5 || b.length > MAX_PDF_BYTES) throw new Error('The PDF is empty or over 5 MB.');
  if (String.fromCharCode(...b.subarray(0, 5)) !== '%PDF-') throw new Error('That isn’t a PDF.');
  return b;
}

/** The `meta` JSON the save reads: the company (keyed by companyKey on the
 * server), the title, the roles, the mode, the job ids and the resume it was
 * tailored from. `replaces`: the resume id of the company's stored one this
 * save takes the place of (the Auto-apply step's draft, tailored again); the
 * server deletes it only once the new one is stored. Throws when the job has
 * no company name to file it under. */
export function tailoredMeta({ company, title, roles = [], mode, jobIds = [], baseResumeId = '', replaces = '' } = {}) {
  if (!companyKey(company)) throw new Error('The job has no company name to file it under.');
  const replacing = resumeId(replaces);
  return JSON.stringify({
    company: String(company).slice(0, 120),
    title: String(title || '').slice(0, 120),
    roles: roles.map(String).filter(Boolean).slice(0, 10),
    mode: mode === 'aggressive' ? 'aggressive' : 'honest',
    jobIds: jobIds.map(Number).filter(Number.isInteger).slice(0, 20),
    baseResumeId: String(baseResumeId || ''),
    ...(replacing ? { replaces: replacing } : {}),
  });
}

/** The multipart form POST /api/me/tailored takes: `file` (the PDF),
 * `source` (its LaTeX) and `meta` (tailoredMeta's JSON). */
export function tailoredForm({ pdf, source, meta }) {
  const bytes = checkPdf(pdf);
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), 'tailored.pdf');
  form.append('source', String(source ?? ''));
  form.append('meta', String(meta ?? ''));
  return form;
}

/** The entry for `company` in a tailored list (GET /api/me/tailored's
 * `tailored`), matched by companyKey: "Acme, Inc." and "ACME" are one. */
export function findTailored(list, company) {
  const key = companyKey(company);
  if (!key) return null;
  return (list || []).find((t) => t.companyKey === key) || null;
}

/** The resume ids of a tailored list: they're kept out of the plain resume
 * lists and the picks for other jobs (the server does the same). */
export function tailoredIds(list) {
  return new Set((list || []).map((t) => t.resumeId));
}

/** The resume route that serves an entry's PDF (preview, download). Throws
 * on an id that isn't a UUID. */
export function tailoredFilePath(entry) {
  const id = resumeId(entry?.resumeId);
  if (!id) throw new Error('That tailored resume has no id.');
  return `/api/me/resumes/${id}/file`;
}

/** The resume route that serves an entry's LaTeX source ({ source }). */
export function tailoredSourcePath(entry) {
  const id = resumeId(entry?.resumeId);
  if (!id) throw new Error('That tailored resume has no id.');
  return `/api/me/resumes/${id}/source`;
}

/** The resume route that deletes an entry (its tailored row goes with it). */
export function tailoredDeletePath(entry) {
  const id = resumeId(entry?.resumeId);
  if (!id) throw new Error('That tailored resume has no id.');
  return `/api/me/resumes/${id}`;
}

