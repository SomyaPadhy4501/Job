import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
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
    function onMessage(e) {
      if (e.origin !== window.location.origin) return;
      const d = e.data;
      if (!d || d.type !== 'job-board:bg-tailor-done' || !d.queueId) return;
      const id = String(d.queueId);
      const entry = frames.find((f) => f.queueId === id);
      if (!entry) return;
      stopBgTailor(id);
      qc.invalidateQueries({ queryKey: ['queue'] });
      qc.invalidateQueries({ queryKey: ['tailored-local'] });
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
