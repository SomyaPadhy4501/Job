import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, formatDate, useAccount } from '../account.js';
import { Link } from '../router.jsx';

// AI resume scores (crates/api/src/ai_scores.rs): every one of your resumes
// scored 0-100 against this job's description by the AI, with a one-line
// verdict, strengths and gaps. Asked once per job; reopening the job shows
// the same scores until your resumes change.

export function useAiScores(jobId, enabled = true) {
  const { data: account } = useAccount();
  return useQuery({
    queryKey: ['ai-scores', jobId],
    queryFn: () => api(`/api/me/jobs/${jobId}/ai-scores`),
    enabled: !!account?.user && !!jobId && enabled,
    staleTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

// resumeId -> score, from a job's AI scores.
export function scoresById(data) {
  return new Map((data?.scores ?? []).filter((s) => s.score != null).map((s) => [s.resumeId, s.score]));
}

function tier(s) {
  if (s >= 80) return 'strong';
  if (s >= 65) return 'good';
  if (s >= 50) return 'fair';
  return 'weak';
}

export default function AiScores({ job }) {
  const { data: account } = useAccount();
  const qc = useQueryClient();
  const q = useAiScores(job.id);
  const [open, setOpen] = useState(null);
  const again = useMutation({
    mutationFn: () => api(`/api/me/jobs/${job.id}/ai-scores`, { method: 'POST', body: {} }),
    onSuccess: (data) => qc.setQueryData(['ai-scores', job.id], data),
  });
  if (!account?.user) return null;
  const head = <h3>AI resume scores</h3>;
  if (q.isLoading)
    return (
      <section className="detail-section">
        {head}
        <p className="muted small">Scoring your resumes against this job…</p>
        <div className="skeleton skeleton-row" />
      </section>
    );
  if (q.error)
    return (
      <section className="detail-section">
        {head}
        <p className="muted small">{q.error.message}</p>
      </section>
    );
  const data = q.data;
  if (data?.noResumes)
    return (
      <section className="detail-section">
        {head}
        <p className="muted small">
          <Link to="/resumes">Upload a resume</Link> and the AI scores each one against this job.
        </p>
      </section>
    );
  return (
    <section className="detail-section">
      {head}
      <ul className="ai-scores">
        {data.scores.map((s) => (
          <li key={s.resumeId}>
            <button
              type="button"
              className="ai-score-row"
              aria-expanded={open === s.resumeId}
              onClick={() => setOpen(open === s.resumeId ? null : s.resumeId)}
            >
              <span className={`ai-score ai-${s.score == null ? 'none' : tier(s.score)}`}>{s.score ?? '—'}</span>
              <span className="ai-score-main">
                <span className="ai-score-title">
                  {s.title}
                  {s.isDefault && <span className="muted"> · default</span>}
                </span>
                <span className="muted small">{s.verdict || (s.score == null ? 'The AI didn’t score this one.' : '')}</span>
              </span>
            </button>
            {open === s.resumeId && (s.strengths.length > 0 || s.gaps.length > 0) && (
              <div className="ai-score-why">
                {s.strengths.length > 0 && (
                  <p className="small">
                    <strong className="ai-plus">Fits:</strong> {s.strengths.join(' · ')}
                  </p>
                )}
                {s.gaps.length > 0 && (
                  <p className="small">
                    <strong className="ai-minus">Missing:</strong> {s.gaps.join(' · ')}
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="muted small">
        Scored by AI ({data.provider === 'groq' ? 'Groq' : 'Gemini'}){data.scoredAt ? `, ${formatDate(data.scoredAt)}` : ''}. Your contact
        details aren’t sent.{' '}
        <button type="button" className="link-button" disabled={again.isPending} onClick={() => again.mutate()}>
          {again.isPending ? 'Scoring…' : 'Score again'}
        </button>
      </p>
      {again.error && <p className="error small">{again.error.message}</p>}
    </section>
  );
}
