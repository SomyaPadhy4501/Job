import { useEffect, useReducer } from 'react';

// Source of truth lives in the URL query string. On mount, we read filters
// from `window.location.search` so a reload preserves whatever the user was
// looking at. On every filter change, we write back with `history.replaceState`
// (not pushState) — we don't want the browser-back stack to grow an entry per
// keystroke. Combined with TanStack Query's cache, a reload then feels like
// "same page, just reconciled with fresh data" instead of a cold boot.

const ALLOWED_LIMITS = [10, 25, 50, 100];
const DEFAULT_LIMIT = 50;

function normalizeLimit(n) {
  const v = Number(n);
  return ALLOWED_LIMITS.includes(v) ? v : DEFAULT_LIMIT;
}

// 'hide' is the default: roles requiring a security clearance or US-person
// status are unreachable for a candidate who needs visa sponsorship.
const DEFAULT_RESTRICTION = 'hide';

// 'YES' is the default: the owner wants to see only employers confirmed to
// sponsor. "Any" needs its own value ('ANY'), not '' — an empty value would
// read back as the default on reload and silently re-apply the YES filter.
const DEFAULT_SPONSORSHIP = 'YES';

// 'hide' is the default: postings the AI check found are outside the US
// (migrations/022) can't be taken from the US.
const DEFAULT_ABROAD = 'hide';
const ABROAD = ['hide', 'all', 'only'];

// The Germany board's visa filter (src/services/sponsorship-de.js reads it
// from the posting). Its own key, 'visa' in the URL: most German postings
// don't say, so it starts at 'ANY', and the US default must not carry over.
const DEFAULT_VISA = 'ANY';

// Grouped by company by default; 'list' is the flat one-row-per-job table.
const DEFAULT_VIEW = 'grouped';

// The signed-in user's own marks (see useTracking). 'open' hides jobs they
// skipped or applied to; 'saved' / 'applied' / 'skipped' list only those.
export const STATUSES = ['open', 'all', 'saved', 'applied', 'skipped'];
const DEFAULT_STATUS = 'open';

// The board's two countries. Not a filter Reset clears: it picks which board
// you're looking at, and the last one picked opens next time.
export const COUNTRIES = ['US', 'DE'];

// The level ladder (components/jobFormat.jsx LEVEL_OPTIONS). The old
// 'early' ("entry or mid, stated") folds into '' (entry and mid), and an
// unknown value reads as the default.
const LEVELS = ['', 'entry', 'mid', 'senior', 'any'];
export function normalizeLevel(v) {
  return LEVELS.includes(v) ? v : '';
}
function savedCountry() {
  try {
    return localStorage.getItem('jb-country') === 'DE' ? 'DE' : 'US';
  } catch {
    return 'US';
  }
}

export const INITIAL = {
  country: 'US',
  search: '',
  title: '',
  sponsorship: DEFAULT_SPONSORSHIP,
  visa: DEFAULT_VISA,
  role: '',
  level: '',
  source: '',
  restriction: DEFAULT_RESTRICTION,
  abroad: DEFAULT_ABROAD,
  status: DEFAULT_STATUS,
  view: DEFAULT_VIEW,
  page: 1,
  limit: DEFAULT_LIMIT,
  job: null,
};

function readFromUrl() {
  if (typeof window === 'undefined') return { ...INITIAL };
  const p = new URLSearchParams(window.location.search);
  const country = (p.get('country') || '').toUpperCase();
  return {
    country: COUNTRIES.includes(country) ? country : savedCountry(),
    search: p.get('q') || '',
    title: p.get('title') || '',
    sponsorship: p.get('sponsorship') || DEFAULT_SPONSORSHIP,
    visa: ['YES', 'NO', 'UNKNOWN'].includes(p.get('visa')) ? p.get('visa') : DEFAULT_VISA,
    role: p.get('role') || '',
    level: normalizeLevel(p.get('level') || ''),
    source: p.get('source') || '',
    restriction: p.get('restriction') || DEFAULT_RESTRICTION,
    abroad: ABROAD.includes(p.get('abroad')) ? p.get('abroad') : DEFAULT_ABROAD,
    status: STATUSES.includes(p.get('status')) ? p.get('status') : DEFAULT_STATUS,
    view: p.get('view') === 'list' ? 'list' : DEFAULT_VIEW,
    page: Math.max(1, Number(p.get('page')) || 1),
    limit: normalizeLimit(p.get('per')),
    job: Number(p.get('job')) || null,
  };
}

function writeToUrl(filters) {
  if (typeof window === 'undefined') return;
  const p = new URLSearchParams();
  if (filters.country === 'DE') p.set('country', 'DE');
  if (filters.search) p.set('q', filters.search);
  if (filters.title) p.set('title', filters.title);
  if (filters.sponsorship && filters.sponsorship !== DEFAULT_SPONSORSHIP) {
    p.set('sponsorship', filters.sponsorship);
  }
  if (filters.visa !== DEFAULT_VISA) p.set('visa', filters.visa);
  if (filters.role) p.set('role', filters.role);
  if (filters.level) p.set('level', filters.level);
  if (filters.source) p.set('source', filters.source);
  // Inverted guard: the usual `if (filters.x)` idiom would drop a meaningful
  // non-empty default, silently resetting "Show all" back to "hide" on reload.
  if (filters.restriction && filters.restriction !== DEFAULT_RESTRICTION) {
    p.set('restriction', filters.restriction);
  }
  if (filters.abroad && filters.abroad !== DEFAULT_ABROAD) p.set('abroad', filters.abroad);
  if (filters.status !== DEFAULT_STATUS) p.set('status', filters.status);
  if (filters.view !== DEFAULT_VIEW) p.set('view', filters.view);
  if (filters.page > 1) p.set('page', filters.page);
  if (filters.limit !== DEFAULT_LIMIT) p.set('per', filters.limit);
  if (filters.job) p.set('job', filters.job);
  const qs = p.toString();
  const next = qs
    ? `${window.location.pathname}?${qs}${window.location.hash}`
    : `${window.location.pathname}${window.location.hash}`;
  // No-op if already matches — avoids churning history entries on rerenders.
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) window.history.replaceState(null, '', next);
}

// The filters a person can narrow by, and their "nothing chosen" values.
export const FILTER_DEFAULTS = {
  search: '',
  title: '',
  sponsorship: DEFAULT_SPONSORSHIP,
  visa: DEFAULT_VISA,
  role: '',
  level: '',
  source: '',
  restriction: DEFAULT_RESTRICTION,
  abroad: DEFAULT_ABROAD,
  status: DEFAULT_STATUS,
};

function reducer(state, action) {
  switch (action.type) {
    case 'set':
      // Any filter change resets paging — users expect "new filter, start over".
      return { ...state, [action.key]: action.value, page: 1 };
    case 'reset':
      return { ...state, ...FILTER_DEFAULTS, page: 1 };
    case 'select':
      return { ...state, job: action.value };
    case 'setPage':
      return { ...state, page: action.value };
    case 'setLimit':
      // Changing page size also resets to page 1: the user's old page number
      // may no longer exist at the new density (or worse, point to a
      // misleading window of results).
      return { ...state, limit: normalizeLimit(action.value), page: 1 };
    case 'defaults':
      // A person's saved board defaults, applied when the URL names no filter.
      return {
        ...state,
        ...action.values,
        ...('level' in action.values ? { level: normalizeLevel(action.values.level) } : {}),
        page: 1,
      };
    case 'clamp':
      return { ...state, page: Math.min(Math.max(1, state.page), Math.max(1, action.max)) };
    default:
      return state;
  }
}

export default function useUrlFilters() {
  const [filters, dispatch] = useReducer(reducer, undefined, readFromUrl);
  useEffect(() => {
    writeToUrl(filters);
  }, [filters]);
  useEffect(() => {
    try {
      localStorage.setItem('jb-country', filters.country);
    } catch {
      // Private mode: the URL still holds it.
    }
  }, [filters.country]);
  return [filters, dispatch];
}
