import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import { tailorHref, tailorNote } from '../apply-choice.js';
import { navigate } from '../router.jsx';
import { toast } from './Toasts.jsx';

// Hidden same-origin frames that run /resumes/latex?...&bg=1 in the
// background when the user clicks "Tailor it for this job" in ApplyFlow.jsx.
// Only /resumes/latex carries the CSP that lets the LaTeX compiler run, so
// running it in a hidden frame mounted at the App level keeps the user right
// where they are (no new tab, no focus steal, survives SPA navigation between
// the Board and Queue) until TailorPanel finishes and posts back.

let frames = [];
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn(frames));

export function startBgTailor({ queueId, company, title, url }) {
  if (!queueId || !url) return;
  const id = String(queueId);
  frames = [...frames.filter((f) => f.queueId !== id), { queueId: id, company: company || 'this company', title: title || '', url }];
  notify();
}

/** Queues a job and tailors a resume for it in the background: added with the
 * tailored resume as its pick, kept from both fillers while it runs (stored
 * as needs_you with [tailor: working], shown under In progress), then ready
 * to read under Needs you. `body`: what adds the job; `from`: the resume.
 * Resolves to its queue item's id. */
export async function queueTailoring({ body, from = '', mode, company, title, queueId = null }) {
  const added = await api('/api/me/queue', { method: 'POST', body: { ...body, resumeId: from, resumeTailored: true } });
  const id = queueId || added?.item?.id || added?.id;
  if (!id) throw new Error('Couldn’t add the job to your queue first.');
  const jobId = body.jobId || added?.item?.jobId || '';
  await api(`/api/me/queue/${id}`, {
    method: 'PATCH',
    body: { status: 'needs_you', note: tailorNote('working', '', { jobId, from, mode }) },
  });
  startBgTailor({
    queueId: id,
    company: company || added?.item?.company,
    title: title || added?.item?.title,
    url: tailorHref({ jobId, resumeId: from, mode, bg: true, queueId: id }),
  });
  return id;
}

export function stopBgTailor(queueId) {
  const id = String(queueId || '');
  const next = frames.filter((f) => f.queueId !== id);
  if (next.length !== frames.length) {
    frames = next;
    notify();
  }
}

export default function BgTailorFrames() {
  const qc = useQueryClient();
  const [list, setList] = useState(frames);

  useEffect(() => {
    listeners.add(setList);
    return () => listeners.delete(setList);
  }, []);

  useEffect(() => {
    async function beginFromExtension({ rid = '', jobId, resumeId = '', mode = 'honest', url = '', title = '', company = '' }) {
      const id = Number(jobId);
      if (!Number.isInteger(id) || id <= 0) return;
      const m = mode === 'aggressive' ? 'aggressive' : 'honest';
      try {
        const added = await api('/api/me/queue', {
          method: 'POST',
          body: {
            jobId: id,
            ...(url ? { url } : {}),
            ...(title ? { title } : {}),
            ...(company ? { company } : {}),
            resumeId: resumeId || '',
            resumeTailored: true,
          },
        });
        const queueId = added?.item?.id || added?.id;
        if (!queueId) return;
        await api(`/api/me/queue/${queueId}`, {
          method: 'PATCH',
          body: { status: 'needs_you', note: tailorNote('working', '', { jobId: id, from: resumeId || '', mode: m }) },
        });
        qc.invalidateQueries({ queryKey: ['queue'] });
        const comp = company || added?.item?.company || 'this company';
        const jobTitle = title || added?.item?.title || '';
        startBgTailor({
          queueId,
          company: comp,
          title: jobTitle,
          url: tailorHref({ jobId: id, resumeId: resumeId || '', mode: m, bg: true, queueId }),
        });
        window.postMessage(
          { type: 'job-board:bg-tailor-started', rid: String(rid || ''), jobId: id, queueId: String(queueId), company: comp, title: jobTitle },
          window.location.origin
        );
        toast({
          msg: `Tailoring resume for ${comp} in the background. It’s in In progress on your Queue page.`,
          action: 'Open queue',
          onAction: () => navigate('/queue?tab=working'),
        });
      } catch (err) {
        window.postMessage(
          { type: 'job-board:bg-tailor-done', rid: String(rid || ''), jobId: id, queueId: '', status: 'review', message: err.message || '' },
          window.location.origin
        );
        toast({ msg: err.message || 'Could not start background tailoring.', kind: 'error' });
      }
    }

    // Fallback when the extension opened a background tab with ?bgTailorJob=...
    const params = new URLSearchParams(window.location.search);
    const qJob = params.get('bgTailorJob');
    if (qJob && /^\d{1,10}$/.test(qJob)) {
      const from = params.get('from') || '';
      const mode = params.get('mode') === 'aggressive' ? 'aggressive' : 'honest';
      params.delete('bgTailorJob');
      params.delete('from');
      params.delete('mode');
      const qs = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
      beginFromExtension({ jobId: qJob, resumeId: from, mode });
    }

    function onMessage(e) {
      if (e.origin !== window.location.origin) return;
      const d = e.data;
      if (d?.type === 'job-board:bg-tailor-start' && d.jobId) {
        beginFromExtension(d);
        return;
      }
      if (!d || d.type !== 'job-board:bg-tailor-done' || !d.queueId) return;
      const id = String(d.queueId);
      const entry = frames.find((f) => f.queueId === id);
      if (!entry) return;
      stopBgTailor(id);
      qc.invalidateQueries({ queryKey: ['queue'] });
      qc.invalidateQueries({ queryKey: ['tailored'] });
      if (d.status === 'ready') {
        toast({
          msg: `Tailored resume for ${entry.company} is ready to review.`,
          action: 'Open Needs you',
          onAction: () => navigate('/queue?tab=needs'),
        });
      } else {
        toast({
          msg: `Tailoring for ${entry.company} paused — review it under Needs you.`,
          action: 'Open Needs you',
          onAction: () => navigate('/queue?tab=needs'),
        });
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [qc]);

  if (!list.length) return null;
  return (
    <div aria-hidden="true" style={{ position: 'fixed', width: 1, height: 1, left: -9999, top: -9999, overflow: 'hidden', opacity: 0, pointerEvents: 'none' }}>
      {list.map((f) => (
        <iframe key={f.queueId} src={f.url} title={`Tailoring resume for ${f.company}`} tabIndex={-1} style={{ width: 1, height: 1, border: 0 }} />
      ))}
    </div>
  );
}
