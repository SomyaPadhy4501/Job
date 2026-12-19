import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';

// The AI review of the user's best resumes for a board job (Gemini, else
// Groq, else Cloudflare: the server falls back). The server saves each
// review until the job or a reviewed resume changes, so asking again (a
// reload, a second look) costs no AI call and no quota.

// How many jobs after the open one get their review asked for ahead, so
// the score is there when the user moves down the list. Small on purpose:
// each new review counts against the user's daily AI reviews.
export const REVIEW_AHEAD = 3;

export const reviewQuery = (jobId) => ({
  queryKey: ['match-review', jobId],
  queryFn: () => api(`/api/me/jobs/${jobId}/match/review`, { method: 'POST', body: {} }),
  staleTime: Infinity,
  gcTime: 60 * 60_000,
  refetchOnWindowFocus: false,
  retry: false,
});

export function useMatchReview(jobId, enabled = true) {
  return useQuery({ ...reviewQuery(jobId), enabled: enabled && Number.isInteger(jobId) });
}

// Set when a prefetch finds AI match off or the daily cap reached: no more
// background reviews until the page is reloaded or what they're made from
// changes (matchInputsChanged). Other errors (AI busy) end only that run.
let prefetchStopped = false;

// Writes that change what a review is made from: the resumes (upload, edit,
// delete, reparse) and the profile (AI match on/off, sponsorship, contact
// details redacted from the prompt). The server forgets saved reviews when a
// resume changes; the page's copies have to go too.
export const MATCH_INPUTS = /^\/api\/me\/(resumes|profile)(\/|$|\?)/;

export function matchInputsChanged(qc) {
  prefetchStopped = false;
  for (const key of ['match-review', 'match', 'job-fit', 'ai-scores']) qc.invalidateQueries({ queryKey: [key] });
}

// Asks, one at a time, for the reviews of the open job and the next
// REVIEW_AHEAD jobs in `list` that have no saved AI score yet (`fits`:
// the list's scores by job id). Refreshes the list's scores once any new
// review came back.
export function usePrefetchReviews({ list, openId, fits, enabled }) {
  const qc = useQueryClient();
  const at = list.findIndex((j) => j.id === openId);
  const start = at < 0 ? 0 : at;
  const ids = list
    .slice(start, start + REVIEW_AHEAD + 1)
    .map((j) => j.id)
    .filter((id) => Number.isInteger(id) && fits?.[id]?.source !== 'ai');
  const key = ids.join(',');

  useEffect(() => {
    if (!enabled || !key || prefetchStopped) return undefined;
    let cancelled = false;
    (async () => {
      let fresh = false;
      for (const id of key.split(',').map(Number)) {
        if (cancelled || prefetchStopped) break;
        try {
          const r = await qc.fetchQuery(reviewQuery(id));
          if (r?.status === 'off') {
            prefetchStopped = true;
            break;
          }
          if (r?.status === 'ok' && !r.cached) fresh = true;
        } catch (e) {
          if (e?.status === 429) prefetchStopped = true;
          break;
        }
      }
      if (fresh && !cancelled) qc.invalidateQueries({ queryKey: ['job-fit'] });
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, key, qc]);
}
