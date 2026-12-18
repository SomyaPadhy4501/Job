import { useQuery, useQueries, keepPreviousData } from '@tanstack/react-query';
import { fetchJobs, fetchCompanies, fetchJob } from '../api';

// `filters` is the full query shape — paging + filter selects. TanStack Query
// uses it as the cache key, so switching filters navigates between independent
// cached result sets. `placeholderData: keepPreviousData` keeps the old rows
// on screen while the new page is fetching, so pagination/filter changes
// don't flash "Loading…".
//
// `refetchInterval: 60_000` is the auto-refresh tick. Combined with the
// server-side 30s cache, the effective staleness of what the user sees is
// bounded by ~60s + 30s = 90s — well under the 2h collect cadence.
export function useJobs(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['jobs', filters],
    queryFn: () => fetchJobs(filters),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
    enabled,
  });
}

// Grouped view's top level. Same caching behaviour as useJobs.
export function useCompanies(filters, { enabled = true } = {}) {
  return useQuery({
    queryKey: ['companies', filters],
    queryFn: () => fetchCompanies(filters),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
    enabled,
  });
}

// The roles of every expanded company, fetched only while it is open. The
// server's company filter is a substring match, so each list keeps only the
// company's own rows.
export function useCompanyRoles(filters, companies) {
  return useQueries({
    queries: companies.map((company) => {
      const companyFilters = { ...filters, company, page: 1, limit: 200 };
      return {
        queryKey: ['jobs', companyFilters],
        queryFn: () => fetchJobs(companyFilters),
        refetchInterval: 60_000, // an open group picks up new roles on its own
        select: (d) => d.data.filter((r) => r.company_name === company),
      };
    }),
  });
}

// Single jobs by id: a deep link, or the user's saved jobs.
export function useJobsById(ids) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: ['job', id],
      queryFn: () => fetchJob(id),
      staleTime: 5 * 60_000,
      retry: 1,
    })),
  });
}
