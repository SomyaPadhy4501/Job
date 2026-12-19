# context.md — web/src/hooks/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Shared React hooks for the job board page: fetching jobs/companies (public routes), keeping filter state in the URL, per-job saved/applied/skipped tracking backed by the apply queue, and the AI match review (shared query + prefetch).

## How it fits
- Used by `pages/Board.jsx` (all of them; `usePrefetchReviews`), `components/JobDetail.jsx` (`useMatchReview`), `pages/Insights.jsx` and `components/BoardToolbar.jsx` / `JobDetail.jsx` (`useTracking`, `useJobsById`).
- `useJobs.js` calls `../api.js` (`/jobs`, `/companies`, `/jobs/:id`); `useTracking.js` calls `/api/me/queue` through `../account.js` and imports `autoApplySupported`/`wakeExtension` from `components/AutoApply.jsx`.
- Neighbours: `src/api.js`, `src/account.js`, `src/components/`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `useJobs.js` | TanStack Query wrappers for the public board | `useJobs(filters)`, `useCompanies(filters)`, `useCompanyRoles(filters, companies)`, `useJobsById(ids)` | `keepPreviousData` so paging/filtering never flashes; `refetchInterval` 60 s (server also caches 30 s). Filters object is the cache key. |
| `useTracking.js` | Saved / applied / skipped / new status per job for the signed-in user, stored in the apply queue so it follows the account | `STATUS_LABEL`, `statusOf(item)`, `useTracking()` | saved = queued/prepared/needs_you; applied = submitted_by_you, submitted, submitted_by_agent (legacy); skipped = skipped. Statuses are the queue statuses of CODEX §4.6; only the user sets `approved`/`submitted_by_you`/`skipped` (R-A5). |
| `useMatchReview.js` | The AI review of a board job (`POST /api/me/jobs/{id}/match/review`) as one shared query, and the board's background prefetch of the open job plus the next `REVIEW_AHEAD` (3), one at a time | `reviewQuery(id)`, `useMatchReview(id, enabled)`, `usePrefetchReviews({list, openId, fits, enabled})`, `REVIEW_AHEAD`, `MATCH_INPUTS`, `matchInputsChanged(qc)` | Server saves reviews, so repeats cost no quota; skips jobs whose list score is already `source: 'ai'`; stops for the page load on `off` or a 429 (daily cap), other errors (AI busy) end only that run. `main.jsx` calls `matchInputsChanged` after any resume/profile write (`MATCH_INPUTS`): drops `match-review`/`match`/`job-fit`/`ai-scores` and lets prefetch run again. |
| `useUrlFilters.js` | Board filters as a reducer whose source of truth is the URL query string (`replaceState`, not push) | default export `useUrlFilters()` -> `[filters, dispatch]`; `STATUSES`, `COUNTRIES`, `INITIAL`, `FILTER_DEFAULTS`, `normalizeLevel` (old `early` -> ''); action `'defaults'` applies profile board defaults | Reload keeps search/paging/open job. `ANY` means "no sponsorship filter" (omitted by `api.js`). Germany board uses `visa`, US uses `sponsorship`/clearance. |

## Subfolders
none

## Rules & gotchas
- R-K4: function hooks, TanStack Query; no ad-hoc fetch in components for the public board.
- Keep selection, status and view out of the query cache key so selecting a job does not refetch (see `Board.jsx` `query` memo).
- Do not push history entries per keystroke (`replaceState` only).
- Tracking is queue-backed: changing a status mapping affects Board, Insights and Queue together.

## Change safely
- Run `cd web && npm run dev`; exercise filters, reload, and saved/applied views. No JS unit tests cover these hooks; `test/web-*.test.*` do not import them.
- If you add a filter key: update `INITIAL`/`FILTER_DEFAULTS` here, `src/api.js` `filterParams`, `components/BoardToolbar.jsx`, `pages/Board.jsx` query memo, and the server route params.

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
