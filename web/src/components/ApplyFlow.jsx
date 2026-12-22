import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, useAccount, usePrivateQuery } from '../account.js';
import { navigate, Link } from '../router.jsx';
import { companyKey } from '../latex/tailor.js';
import { extensionInstalled, extensionPut, listAll, locate, storeFor } from '../tailored-local.js';
import { choosable, resumeOptions, tailorBlocked, tailorHref, tailorNote } from '../apply-choice.js';
import { autoApplySupported, useQueueWithResume } from './AutoApply.jsx';
import ModePicker, { TAILOR_OPTIONS, useTailorMode } from './ModePicker.jsx';
import ResumeOptions from './ResumeOptions.jsx';
import { LocalResumePreview, ResumePreview } from './ResumePreview.jsx';
import { startBgTailor } from './BgTailorFrames.jsx';
import { toast } from './Toasts.jsx';

// The board's Auto-apply step (JobDetail's Auto-apply button). Before
// anything is filled you pick the resume the application attaches, with a
// preview of it: send it as it is, or tailor it for this job first. Tailoring
// happens on the LaTeX page (only its CSP lets the compiler run), which ends
// with the tailored resume, its changes in green, and Approve or Request
// changes (TailorPanel.jsx). Only once you choose is the job queued: for
// auto-apply in this browser on a system it's ready for, else for the apply
// agent (R-J1), carrying the resume (apply-choice.js). The filled
// application still waits for your approval on the Queue page before
// anything is sent (R-A1). A tailored resume never leaves this computer
// (R-J6).

const KINDS = { latex: 'LaTeX', pdf: 'PDF', other: 'Word', tailored: 'Tailored' };

// The tailored resumes on this computer, as the Resumes page reads them (the
// same query, so saving or deleting one there shows here).
function useLocalTailored() {
  return useQuery({
    queryKey: ['tailored-local'],
    queryFn: async () => {
      const place = await locate();
      return { place, items: await listAll(place.stores) };
    },
    staleTime: 60_000,
  });
}

export default function ApplyFlow({ job, item, onClose }) {
  const { data: account } = useAccount();
  const resumesQ = usePrivateQuery(['resumes'], '/api/me/resumes');
  const resumes = resumesQ.data?.resumes ?? [];
  const match = useQuery({
    // The same query as the job pane's Resume match.
    queryKey: ['match', job.id],
    queryFn: () => api(`/api/me/jobs/${job.id}/match`),
    enabled: !!account?.user,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const qc = useQueryClient();
  const localQ = useLocalTailored();
  const queue = useQueueWithResume();
  const [mode, setMode] = useTailorMode();
  const [pickedId, setPickedId] = useState(null);
  const [tailoring, setTailoring] = useState(false);
  const [error, setError] = useState('');
  const auto = autoApplySupported(job.apply_url);
  const company = job.company_name;
  const key = companyKey(company);
  const local = (key && localQ.data?.items.find((e) => e.companyKey === key)) || null;
  const options = resumeOptions({ resumes, match: match.data, local });
  const picked = options.find((o) => o.id === pickedId) || options[0] || null;
  const can = choosable(item, auto);
  const blockedWhy = tailorBlocked(picked, { hasTailored: !!local, company });
  const who = auto ? 'Auto-apply in this browser' : 'The apply agent on your computer';
  const loading = resumesQ.isLoading || localQ.isLoading;

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function send() {
    if (!picked || queue.isPending) return;
    setError('');
    try {
      const tailored = picked.kind === 'tailored';
      if (tailored && extensionInstalled()) {
        // The extension here attaches its own copy (`local:<company>`).
        const store = storeFor(localQ.data.place.stores, picked.entry);
        const bytes = new Uint8Array(await (await store.read(picked.entry)).arrayBuffer());
        const put = await extensionPut(picked.entry, bytes);
        if (!put.ok && auto) throw new Error('The extension didn’t take the tailored resume (update it to 1.30.0 or later), so auto-apply couldn’t attach it.');
      }
      const base = tailored ? (resumes.some((r) => r.id === picked.entry.baseResumeId) ? picked.entry.baseResumeId : '') : picked.id;
      await queue.mutateAsync({
        job: { id: job.id, applyUrl: job.apply_url, title: job.job_title, company: job.company_name },
        item,
        resumeId: base,
        tailored,
      });
      toast({
        msg: `${who} fills it with “${picked.title}”. Approve it on the Queue page before it’s sent.`,
        action: 'Open the queue',
        onAction: () => navigate('/queue'),
      });
      onClose();
    } catch (err) {
      setError(err.message);
    }
  }

  // Starts tailoring silently in a hidden same-origin frame (/resumes/latex,
  // the only path whose CSP allows the LaTeX compiler), closes this panel
  // right away, and keeps the job in "In progress" on the Queue page (stored
  // as needs_you with [tailor: working] so neither filler touches it before
  // you approve). Once finished, it moves to "Needs you" with the PDF preview.
  async function startTailorBackground() {
    if (!picked || blockedWhy || tailoring) return;
    setError('');
    setTailoring(true);
    try {
      const existingId = item && !String(item.id).startsWith('pending-') ? item.id : null;
      let queueId = existingId;
      const added = await api('/api/me/queue', {
        method: 'POST',
        body: {
          jobId: job.id,
          url: job.apply_url,
          title: job.job_title,
          company: job.company_name,
          resumeId: picked.id,
          resumeTailored: true,
        },
      });
      if (!queueId) queueId = added?.item?.id || added?.id;
      if (!queueId) throw new Error('Couldn’t add the job to your queue first.');
      await api(`/api/me/queue/${queueId}`, {
        method: 'PATCH',
        body: { status: 'needs_you', note: tailorNote('working', '', { jobId: job.id, from: picked.id, mode }) },
      });
      qc.invalidateQueries({ queryKey: ['queue'] });
      startBgTailor({
        queueId,
        company,
        title: job.job_title,
        url: tailorHref({ jobId: job.id, resumeId: picked.id, mode, bg: true, queueId }),
      });
      toast({
        msg: `Tailoring “${picked.title}” for ${company} in the background. It’s in In progress on your Queue page.`,
        action: 'Open queue',
        onAction: () => navigate('/queue?tab=working'),
      });
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setTailoring(false);
    }
  }

  return (
    <div
      className="apply-flow-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section className="apply-flow" role="dialog" aria-modal="true" aria-label="Choose a resume for auto-apply">
        <header className="apply-flow-head">
          <div>
            <h3>Choose a resume</h3>
            <p className="muted small">
              {company}
              {job.job_title ? ` · ${job.job_title}` : ''}
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-small" onClick={onClose} aria-label="Close">
            Close
          </button>
        </header>

        {!can.ok ? (
          <div className="apply-flow-empty">
            <p className="notice small">
              {can.why} <Link to="/queue">Open the queue</Link>
            </p>
          </div>
        ) : loading ? (
          <div className="apply-flow-empty">
            <div className="skeleton skeleton-row" />
          </div>
        ) : !options.length ? (
          <div className="apply-flow-empty">
            <p className="small">
              No resume yet. <Link to="/resumes">Upload one</Link> first.
            </p>
          </div>
        ) : (
          <>
            <div className="apply-flow-body">
              <div className="apply-flow-side">
                <ResumeOptions
                  name={`apply-resume-${job.id}`}
                  resumes={options.map((o) => (o.kind === 'tailored' ? { ...o, note: 'on this computer' } : o))}
                  value={picked?.id}
                  onPick={(o) => setPickedId(o.id)}
                  kinds={KINDS}
                />
                {picked?.kind === 'tailored' && auto && !extensionInstalled() && (
                  <p className="warn small">
                    Extension isn’t installed in this browser. <Link to="/autofill">Set up Autofill</Link> first.
                  </p>
                )}
                {picked?.kind === 'tailored' && !auto && picked.entry.where !== 'folder' && (
                  <p className="warn small">
                    Kept in browser only — pick a folder on <Link to="/resumes">Resumes</Link> for the apply agent.
                  </p>
                )}
                {picked?.kind !== 'tailored' && blockedWhy && <p className="muted small">{blockedWhy}</p>}
              </div>
              <div className="apply-flow-preview">
                {picked?.kind === 'tailored' ? (
                  <LocalResumePreview entry={picked.entry} read={() => storeFor(localQ.data.place.stores, picked.entry).read(picked.entry)} />
                ) : (
                  picked && <ResumePreview resume={picked.resume} />
                )}
              </div>
            </div>

            <footer className="apply-flow-foot">
              <div className="apply-flow-foot-left">
                <button type="button" className="btn btn-primary" onClick={send} disabled={!picked || queue.isPending}>
                  {queue.isPending ? 'Queueing…' : `Auto-apply with “${picked?.title || '…'}”`}
                </button>
              </div>
              {picked?.kind === 'tailored' ? (
                <div className="apply-flow-foot-right">
                  <a
                    className="btn"
                    href={tailorHref({
                      jobId: job.id,
                      resumeId: picked.entry.baseResumeId || '',
                      mode: picked.entry.mode || mode,
                      go: false,
                      queueId: item && !String(item.id).startsWith('pending-') ? item.id : '',
                      review: true,
                    })}
                  >
                    Review or edit
                  </a>
                </div>
              ) : (
                <div className="apply-flow-foot-right">
                  <ModePicker options={TAILOR_OPTIONS} value={mode} onChange={setMode} label="Tailor" disabled={!!blockedWhy} />
                  <button type="button" className="btn" disabled={!!blockedWhy || tailoring} onClick={startTailorBackground}>
                    {tailoring ? 'Starting…' : 'Tailor first'}
                  </button>
                </div>
              )}
            </footer>
          </>
        )}
        {(error || queue.error) && <p className="error small apply-flow-error">{error || queue.error.message}</p>}
      </section>
    </div>
  );
}
