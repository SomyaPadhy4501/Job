import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, useAccount, usePrivateQuery } from '../account.js';
import { autoApplySupported, wakeExtension } from '../components/AutoApply.jsx';

// Saved / applied / skipped, per job, for the signed-in user. Stored in the
// apply queue (/api/me/queue), so it follows the account to every device and
// the Queue page shows the same list:
//   saved   = in the queue, still to apply (queued, prepared, needs_you)
//   applied = submitted_by_you, submitted (auto-apply), or submitted_by_agent (the apply agent)
//   skipped = skipped
//   new     = not in the queue

export const STATUS_LABEL = { new: 'New', saved: 'Saved', applied: 'Applied', skipped: 'Skipped' };
const TO_QUEUE = { saved: 'queued', applied: 'submitted_by_you', skipped: 'skipped' };
const APPLIED = new Set(['submitted_by_you', 'submitted', 'submitted_by_agent']);

export function statusOf(item) {
  if (!item) return 'new';
  if (APPLIED.has(item.status)) return 'applied';
  if (item.status === 'skipped') return 'skipped';
  return 'saved';
}

export function useTracking() {
  const { data: account } = useAccount();
  const signedIn = !!account?.user;
  const qc = useQueryClient();
  // Current when you come back to the tab (the Queue page itself also
  // refreshes on a timer while it's open).
  const queue = usePrivateQuery(['queue'], '/api/me/queue', { enabled: signedIn, refetchOnWindowFocus: true });
  const items = queue.data?.items;

  const byJob = useMemo(() => {
    const m = new Map();
    for (const it of items ?? []) if (it.jobId != null) m.set(it.jobId, it);
    return m;
  }, [items]);

  const counts = useMemo(() => {
    const c = { saved: 0, applied: 0, skipped: 0 };
    for (const it of byJob.values()) c[statusOf(it)] += 1;
    return c;
  }, [byJob]);

  // Optimistic: the cache changes first, the server follows, and a failure
  // takes the server's list back.
  const patchCache = (fn) =>
    qc.setQueryData(['queue'], (old) => (old ? { ...old, items: fn(old.items ?? []) } : old));

  // Reads the queue from the cache at call time, not from this render, so an
  // Undo pressed seconds later acts on what is there now.
  async function setStatus(job, target) {
    const item = (qc.getQueryData(['queue'])?.items ?? []).find((i) => i.jobId === job.id);
    const from = statusOf(item);
    if (from === target) return from;
    await qc.cancelQueries({ queryKey: ['queue'] });
    if (item) {
      patchCache((list) =>
        target === 'new' ? list.filter((i) => i.id !== item.id) : list.map((i) => (i.id === item.id ? { ...i, status: TO_QUEUE[target] } : i)),
      );
    } else {
      patchCache((list) => [
        { id: `pending-${job.id}`, jobId: job.id, title: job.job_title, company: job.company_name, applyUrl: job.apply_url, status: TO_QUEUE[target], addedVia: 'you' },
        ...list,
      ]);
    }
    try {
      let id = item && !String(item.id).startsWith('pending-') ? item.id : null;
      let status = item?.status;
      if (!id) {
        // Adding is idempotent: an item already there comes back as it is.
        const added = await api('/api/me/queue', { method: 'POST', body: { jobId: job.id } });
        id = added.item.id;
        status = added.item.status;
      }
      if (target === 'new') await api(`/api/me/queue/${id}`, { method: 'DELETE' });
      else if (status !== TO_QUEUE[target]) await api(`/api/me/queue/${id}`, { method: 'PATCH', body: { status: TO_QUEUE[target] } });
      // Queued on a system auto-apply is ready for: the extension takes it now.
      if (target === 'saved' && autoApplySupported(job.apply_url)) wakeExtension();
    } finally {
      qc.invalidateQueries({ queryKey: ['queue'] });
    }
    return from;
  }

  return {
    signedIn,
    ready: !signedIn || queue.isSuccess,
    statusFor: (job) => statusOf(byJob.get(job.id)),
    itemFor: (job) => byJob.get(job.id),
    items: items ?? [],
    counts,
    setStatus,
  };
}
