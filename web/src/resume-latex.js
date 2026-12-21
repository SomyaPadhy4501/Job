import { api, apiBlob } from './account.js';
import { layoutFromDocument, pdfToLatex } from './latex/fromPdf.js';

// Any of the user's resumes as LaTeX, in the browser: one made in the LaTeX
// editor is its own source; an uploaded PDF is read here (pdf.js) and written
// as Jake's Resume (latex/fromPdf.js), every line of it. Nothing is sent
// anywhere to do it.

/** What a resume is to the LaTeX tools: 'latex' (made in the editor), 'pdf'
 * (can be read here) or 'other' (a Word file: save it as PDF first). */
export function resumeKind(resume) {
  if (resume?.hasSource) return 'latex';
  if (resume?.mimeType === 'application/pdf' || /\.pdf$/i.test(resume?.fileName || '')) return 'pdf';
  return 'other';
}

/**
 * The resume's LaTeX: { source, from: 'latex'|'pdf', missing: [words], lines }.
 * `missing` lists any word of the PDF the LaTeX lacks (empty when all came
 * across). Throws with a message the page can show.
 */
export async function resumeLatex(resume) {
  const kind = resumeKind(resume);
  if (kind === 'latex') {
    const { source } = await api(`/api/me/resumes/${resume.id}/source`);
    return { source, from: 'latex', missing: [], lines: 0 };
  }
  if (kind !== 'pdf') throw new Error('Only a PDF can be turned into LaTeX here. Save this resume as a PDF and upload it.');
  const bytes = new Uint8Array(await (await apiBlob(`/api/me/resumes/${resume.id}/file`)).arrayBuffer());
  const { openPdf } = await import('./components/PdfViewer.jsx');
  const doc = await openPdf(bytes);
  let pages;
  try {
    pages = await layoutFromDocument(doc);
  } finally {
    doc.destroy();
  }
  const r = pdfToLatex(pages);
  if (!r) throw new Error('This PDF has no text to read (it may be a scan). Upload a PDF made from a document, or write it in the LaTeX editor.');
  return { source: r.latex, from: 'pdf', missing: r.missing, lines: r.lines };
}
