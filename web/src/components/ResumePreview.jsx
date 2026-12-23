import { lazy, Suspense } from 'react';
import { apiBlob, usePrivateQuery } from '../account.js';

// A resume shown as it is: one of your resumes (its own file, PDF or Word),
// or a tailored resume (stored on the server, so it's a resume row too: see
// tailored.js). Used by the Resumes page, the Queue and the board's Auto-apply
// step (ApplyFlow.jsx). The viewers load only when a preview is shown, so the
// board stays small.
const PdfViewer = lazy(() => import('./PdfViewer.jsx'));
const DocxViewer = lazy(() => import('./DocxViewer.jsx'));

export function ResumePreview({ resume }) {
  // Keyed by the row's last change, so a replaced file is fetched again.
  const { data, isLoading, error } = usePrivateQuery(['resume-file', resume.id, resume.updatedAt || resume.sizeBytes], `/api/me/resumes/${resume.id}/file`, {
    queryFn: () => apiBlob(`/api/me/resumes/${resume.id}/file`),
    staleTime: 5 * 60_000,
  });
  const isPdf = resume.mimeType === 'application/pdf';
  return (
    <div className="resume-preview">
      {isLoading && <div className="skeleton skeleton-row" />}
      {error && <p className="error">{error.message}</p>}
      {data && (
        <Suspense fallback={<div className="skeleton skeleton-row" />}>
          {isPdf ? <PdfViewer data={data} label={`Preview of ${resume.title}`} /> : <DocxViewer data={data} />}
        </Suspense>
      )}
    </div>
  );
}

// A tailored resume's entry (GET /api/me/tailored) shown as its PDF.
export function TailoredPreview({ entry }) {
  return <ResumePreview resume={{ id: entry.resumeId, title: entry.title, mimeType: 'application/pdf', updatedAt: entry.savedAt, sizeBytes: entry.size }} />;
}
