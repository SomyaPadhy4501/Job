import { lazy, Suspense, useEffect, useState } from 'react';
import { apiBlob, usePrivateQuery } from '../account.js';

// A resume shown as it is: one of your resumes (its own file, PDF or Word),
// or a tailored resume kept on this computer (tailored-local.js). Used by the
// Resumes page and the board's Auto-apply step (ApplyFlow.jsx). The viewers
// load only when a preview is shown, so the board stays small.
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

// `read()`: the tailored PDF as a Blob, from wherever it's kept.
export function LocalResumePreview({ entry, read }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');
    read().then(
      (b) => !cancelled && setData(b),
      (err) => !cancelled && setError(err.message || 'It couldn’t be read from this computer.')
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.companyKey, entry.savedAt]);
  return (
    <div className="resume-preview">
      {error && <p className="error">{error}</p>}
      {!data && !error ? (
        <div className="skeleton skeleton-row" />
      ) : (
        data && (
          <Suspense fallback={<div className="skeleton skeleton-row" />}>
            <PdfViewer data={data} label={`Preview of ${entry.title}`} />
          </Suspense>
        )
      )}
    </div>
  );
}
