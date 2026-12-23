'use strict';

// Tailored resumes you kept on the job board's server (docs/resume-tailoring.md).
// The worker reads them through autofill-api.js (`autofill:tailored` for the
// list, `autofill:tailoredFile` for one PDF by its company key), with your
// autofill connection, so nothing is stored in this extension. This file only
// cleans what the server sends and checks a PDF before it is attached.
// Ids are "local:<company key>", as the panels and Auto-apply have always named them.
// Pure (no chrome.* at load time), so the Node tests load it too.
(() => {
  const KEY = /^[\p{L}\p{N}]{1,120}$/u;
  const MODES = new Set(['honest', 'aggressive']);
  const MAX_BYTES = 5 * 1024 * 1024;

  const text = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
  // A file name Windows and macOS both accept, always ending in .pdf.
  function fileName(raw) {
    const name = text(raw, 160).replace(/[/\\]/g, ' ');
    return /\.pdf$/i.test(name) ? name : `${name || 'Tailored resume'}.pdf`;
  }
  const idFor = (companyKey) => 'local:' + companyKey;

  // One item of the server's list, cleaned for the panels; null when it has no usable company key.
  function clean(e) {
    const companyKey = e && typeof e === 'object' && typeof e.companyKey === 'string' ? e.companyKey : '';
    if (!KEY.test(companyKey)) return null;
    return {
      id: idFor(companyKey),
      companyKey,
      company: text(e.company, 120),
      title: text(e.title, 120),
      fileName: fileName(e.fileName),
      roles: (Array.isArray(e.roles) ? e.roles : []).map((r) => text(r, 120)).filter(Boolean).slice(0, 20),
      mode: MODES.has(e.mode) ? e.mode : 'honest',
      savedAt: text(e.savedAt, 40),
    };
  }
  // The list body from /api/autofill/tailored: the items that clean. No body (a portal without the route): none.
  const list = (body) => (Array.isArray(body?.tailored) ? body.tailored.map(clean).filter(Boolean) : []);

  // The PDF the server sent: not empty, not over 5 MB, and really a PDF.
  function checkPdf(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (b.length < 5 || b.length > MAX_BYTES) throw new Error('The PDF is empty or over 5 MB.');
    if (String.fromCharCode(...b.subarray(0, 5)) !== '%PDF-') throw new Error('That isn’t a PDF.');
    return b;
  }

  const api = { KEY, MAX_BYTES, idFor, clean, list, checkPdf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.TailoredLocal = api;
})();
