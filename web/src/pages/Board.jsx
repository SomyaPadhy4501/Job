import { useEffect, useMemo, useRef, useState } from 'react';
import BoardToolbar from '../components/BoardToolbar.jsx';
import { CompanyGroup, JobCard, ListState } from '../components/JobList.jsx';
import JobDetail from '../components/JobDetail.jsx';
import Pager from '../components/Pager.jsx';
import Icon from '../components/Icon.jsx';
import { useStats } from '../components/Shell.jsx';
import { toast } from '../components/Toasts.jsx';
import { useJobs, useCompanies, useCompanyRoles, useJobsById } from '../hooks/useJobs.js';
import useUrlFilters from '../hooks/useUrlFilters.js';
import { STATUS_LABEL, statusOf, useTracking } from '../hooks/useTracking.js';
import { usePrivateQuery } from '../account.js';
import { usePrefetchReviews } from '../hooks/useMatchReview.js';
import { webHref } from '../safe-url.js';

const PERSONAL = ['saved', 'applied', 'skipped'];
const KEYS = [
  ['j  ↓', 'Next job'],
  ['k  ↑', 'Previous job'],
  ['s', 'Save / unsave'],
  ['x', 'Skip / unskip'],
  ['a', 'Mark applied'],
  ['o  Enter', 'Open the posting'],
  ['Esc', 'Close the job (phone)'],
  ['?', 'Show these keys'],
];

const wide = () => window.matchMedia?.('(min-width: 1100px)').matches;

export default function Board() {
  // Filters live in the URL query string (see useUrlFilters). Reloading the
  // page keeps the user's search, paging and open job.
  const [filters, dispatch] = useUrlFilters();
  // Open with the person's saved defaults (Profile → Job board), unless the
  // URL already says which filters to use.
  const plainUrl = useRef(!window.location.search);
  const profile = usePrivateQuery(['profile'], '/api/me/profile');
  useEffect(() => {
    const board = profile.data?.profile?.board;
    if (!plainUrl.current || !board) return;
    plainUrl.current = false;
    const values = Object.fromEntries(Object.entries(board).filter(([, v]) => v));
    if (Object.keys(values).length) dispatch({ type: 'defaults', values });
  }, [profile.data]);

  const tracking = useTracking();
  const stats = useStats();
  const personal = tracking.signedIn && PERSONAL.includes(filters.status);
  const hideDone = tracking.signedIn && filters.status === 'open';
  const grouped = filters.view === 'grouped' && !personal;

  // What the server filters on. Selection, status and view stay out of the
  // cache key, so picking a job never refetches the list.
  // Each board has its own visa filter: US sponsorship comes from H-1B
  // filings, Germany's from what the posting says. Clearance is a US filter.
  const germany = filters.country === 'DE';
  const query = useMemo(
    () => ({
      country: filters.country,
      search: filters.search,
      title: filters.title,
      sponsorship: germany ? filters.visa : filters.sponsorship,
      role: filters.role,
      level: filters.level,
      source: filters.source,
      restriction: germany ? 'all' : filters.restriction,
      abroad: germany ? 'all' : filters.abroad,
      page: filters.page,
      limit: filters.limit,
    }),
    [filters.country, filters.search, filters.title, filters.sponsorship, filters.visa, filters.role, filters.level, filters.source, filters.restriction, filters.abroad, filters.page, filters.limit],
  );
  const scope = { ...query, page: undefined, limit: undefined };
  // Rows held for this country (stats before migration 013 have no split).
  const byCountry = stats.data?.byCountry;
  const boardTotal = byCountry ? (byCountry.find((r) => r.country === filters.country)?.c ?? 0) : stats.data?.total;
  const scopeKey = JSON.stringify(scope);

  // In grouped mode the job query only supplies the role total, so it asks for
  // a single row; the companies query drives the list.
  const jobsQuery = useJobs(grouped ? { ...query, page: 1, limit: 1 } : query, { enabled: !personal });
  const companiesQuery = useCompanies(query, { enabled: grouped });
  const active = grouped ? companiesQuery : jobsQuery;
  const total = jobsQuery.data?.pagination?.total;
  const isFetching = jobsQuery.isFetching || (grouped && companiesQuery.isFetching);

  // Expanded companies, closed again whenever the filters change.
  const [openCompanies, setOpenCompanies] = useState([]);
  useEffect(() => setOpenCompanies([]), [scopeKey, filters.page, grouped]);
  const roleQueries = useCompanyRoles(scope, openCompanies);
  const rolesOf = (company) => {
    const i = openCompanies.indexOf(company);
    return i < 0 ? undefined : roleQueries[i];
  };
  const toggleCompany = (company) =>
    setOpenCompanies((list) => (list.includes(company) ? list.filter((c) => c !== company) : [...list, company]));

  // The user's own lists (Saved / Applied / Skipped): from the queue, each job
  // read by id so it shows the same details as the board.
  const personalItems = personal ? tracking.items.filter((it) => statusOf(it) === filters.status && it.jobId != null) : [];
  const personalJobs = useJobsById(personalItems.map((it) => it.jobId));
  const personalRows = personalItems.map((it, i) => {
    const q = personalJobs[i];
    return q?.data || { id: it.jobId, job_title: it.title, company_name: it.company, apply_url: it.applyUrl, location: '', first_seen_at: it.createdAt };
  });

  const show = (job) => !hideDone || !['skipped', 'applied'].includes(tracking.statusFor(job));
  const listRows = personal ? personalRows : (jobsQuery.data?.data ?? []).filter(show);
  const groups = companiesQuery.data?.data ?? [];

  // Every job on screen, in the order the keyboard walks them.
  let visible = listRows;
  if (grouped) {
    visible = [];
    for (const g of groups) {
      const newest = g.newest || g.job;
      if (!newest) continue;
      visible.push(newest);
      const roles = rolesOf(g.company_name)?.data;
      if (roles) for (const r of roles) if (r.id !== newest.id && show(r)) visible.push(r);
    }
  }

  // The open job: from the list, else read by id (a deep link).
  const fromList = filters.job ? visible.find((j) => j.id === filters.job) : null;
  const [linked] = useJobsById(filters.job && !fromList ? [filters.job] : []);
  const [lastSelected, setLastSelected] = useState(null);
  const selected = fromList || linked?.data || (lastSelected?.id === filters.job ? lastSelected : null);
  useEffect(() => {
    if (fromList) setLastSelected(fromList);
  }, [fromList]);
  const select = (job) => dispatch({ type: 'select', value: job ? job.id : null });

  // On a wide screen the first job opens by itself, as in a mail app.
  const listReady = !active.isLoading && (!personal || personalJobs.every((q) => !q.isLoading));
  useEffect(() => {
    if (!filters.job && listReady && visible.length && wide()) select(visible[0]);
  }, [filters.job, listReady, visible.length]);

  // Clamp page if filter change narrows totalPages below current page.
  const totalPages = active.data?.pagination?.totalPages ?? 1;
  const prevTotalPages = useRef(totalPages);
  useEffect(() => {
    if (totalPages !== prevTotalPages.current) {
      prevTotalPages.current = totalPages;
      if (filters.page > totalPages) dispatch({ type: 'clamp', max: totalPages });
    }
  }, [totalPages, filters.page]);

  const onStatus = async (job, target) => {
    if (!tracking.signedIn) return;
    const from = tracking.statusFor(job);
    // A job leaving the list hands the selection to the next one.
    if (hideDone && ['skipped', 'applied'].includes(target) && filters.job === job.id && !grouped) {
      const i = visible.findIndex((j) => j.id === job.id);
      const next = visible[i + 1] || visible[i - 1];
      if (next) select(next);
    }
    const verb = target === 'new' ? `Moved back to new` : STATUS_LABEL[target];
    toast({
      msg: `${verb}: ${job.job_title}`,
      kind: 'undo',
      action: 'Undo',
      onAction: () => tracking.setStatus(job, from).catch((e) => toast({ msg: e.message, kind: 'error' })),
    });
    try {
      await tracking.setStatus(job, target);
    } catch (e) {
      toast({ msg: `Couldn't update “${job.job_title}”: ${e.message}`, kind: 'error' });
    }
  };

  // Keyboard: j/k move, s/x/a mark, o opens, ? shows the keys.
  const [help, setHelp] = useState(false);
  const keyState = useRef();
  keyState.current = { visible, selected, onStatus, tracking };
  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      const { visible: list, selected: job, onStatus: mark, tracking: tr } = keyState.current;
      const idx = job ? list.findIndex((j) => j.id === job.id) : -1;
      const move = (to) => {
        const next = list[Math.max(0, Math.min(list.length - 1, to))];
        if (!next) return;
        select(next);
        requestAnimationFrame(() => document.querySelector(`.board-list [data-job="${next.id}"]`)?.scrollIntoView({ block: 'nearest' }));
      };
      let handled = true;
      switch (e.key) {
        case 'j':
        case 'ArrowDown':
          move(idx + 1);
          break;
        case 'k':
        case 'ArrowUp':
          move(idx - 1);
          break;
        case 's':
          if (job && tr.signedIn) mark(job, tr.statusFor(job) === 'saved' ? 'new' : 'saved');
          break;
        case 'x':
          if (job && tr.signedIn) mark(job, tr.statusFor(job) === 'skipped' ? 'new' : 'skipped');
          break;
        case 'a':
          if (job && tr.signedIn) mark(job, tr.statusFor(job) === 'applied' ? 'saved' : 'applied');
          break;
        case 'o':
        case 'Enter': {
          const href = job && webHref(job.apply_url);
          if (href) window.open(href, '_blank', 'noopener,noreferrer');
          else handled = false;
          break;
        }
        case 'Escape':
          if (help) setHelp(false);
          else if (!wide()) select(null);
          else handled = false;
          break;
        case '?':
          setHelp((v) => !v);
          break;
        default:
          handled = false;
      }
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [help]);

  const refresh = () => {
    jobsQuery.refetch();
    if (grouped) companiesQuery.refetch();
  };

  // Match scores for the jobs on screen (signed in): the AI fit where a
  // review is saved, else the rule estimate. Costs no AI quota.
  const fitIds = tracking.signedIn ? visible.map((j) => j.id).filter((id) => Number.isInteger(id)).slice(0, 60) : [];
  const fitKey = fitIds.join(',');
  const fits = usePrivateQuery(['job-fit', fitKey], `/api/me/jobs/fit?ids=${fitKey}`, {
    enabled: fitIds.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  });

  // The AI score of the open job and the next few is asked for in the
  // background, one at a time, so moving down the list finds it ready.
  usePrefetchReviews({
    list: visible,
    openId: filters.job,
    fits: fits.data?.scores,
    enabled: tracking.signedIn && !!fits.data,
  });

  const cardProps = (job) => ({
    fit: fits.data?.scores?.[job.id],
    selected: filters.job === job.id,
    onSelect: select,
    status: tracking.signedIn ? tracking.statusFor(job) : 'new',
    onStatus,
    tracking: tracking.signedIn,
  });

  const subtitle = [
    total != null ? `${total.toLocaleString()} matching roles` : null,
    boardTotal != null ? `${boardTotal.toLocaleString()} on the ${germany ? 'Germany' : 'US'} board` : null,
    tracking.signedIn ? `${tracking.counts.saved} saved` : null,
    tracking.signedIn ? `${tracking.counts.applied} applied` : null,
  ].filter(Boolean);

  let countLine = ' ';
  if (personal) countLine = `${personalRows.length} ${STATUS_LABEL[filters.status].toLowerCase()}`;
  else if (grouped) {
    if (active.data) countLine = `${groups.length} of ${active.data.pagination.total.toLocaleString()} companies · page ${filters.page}`;
  } else if (jobsQuery.data) countLine = `${listRows.length} shown · ${total?.toLocaleString()} matching`;

  const loading = personal ? personalJobs.some((q) => q.isLoading) && !personalRows.length : active.isLoading;
  let empty = !listRows.length;
  if (personal) empty = !personalRows.length;
  else if (grouped) empty = !groups.length;

  return (
    <div className={`board${filters.job ? ' has-selection' : ''}`}>
      <header className="board-head">
        <div>
          <h1 className="page-title">Jobs</h1>
          <p className="page-sub">{subtitle.join(' · ') || ' '}</p>
        </div>
        <button type="button" className="icon-btn" onClick={refresh} title="Check for new jobs" aria-label="Check for new jobs">
          <Icon name="refresh" size={16} className={isFetching ? 'spinning' : ''} />
        </button>
      </header>
      <BoardToolbar
        filters={filters}
        onChange={(key, value) => dispatch({ type: 'set', key, value })}
        onReset={() => dispatch({ type: 'reset' })}
        stats={stats.data}
        tracking={tracking}
      />
      <div className="board-body">
        <section className="board-list" aria-label="Jobs">
          <div className="list-head">
            <span>{countLine}</span>
            {hideDone && <span className="muted">· skipped & applied hidden</span>}
            <button type="button" className="key-btn" onClick={() => setHelp((v) => !v)} title="Keyboard shortcuts" aria-expanded={help}>
              ?
            </button>
            {help && (
              <>
                <div className="menu-backdrop" onClick={() => setHelp(false)} />
                <div className="menu keys-menu" role="dialog" aria-label="Keyboard shortcuts">
                  <div className="menu-eyebrow">Keyboard</div>
                  {KEYS.map(([k, d]) => (
                    <div key={k} className="keys-row">
                      <span className="mono">{k}</span>
                      <span className="muted">{d}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="list-scroll">
            {personal && <p className="list-note muted small">Your {STATUS_LABEL[filters.status].toLowerCase()} jobs, newest first. The board's filters don't apply here.</p>}
            {loading || active.error || empty ? (
              <ListState
                error={personal ? null : active.error}
                isLoading={loading}
                empty
                emptyText={personal ? `Nothing ${STATUS_LABEL[filters.status].toLowerCase()} yet.` : 'No jobs match these filters.'}
                onReset={personal ? null : () => dispatch({ type: 'reset' })}
              />
            ) : grouped ? (
              groups.map((g) => {
                const rq = rolesOf(g.company_name);
                return (
                  <CompanyGroup
                    key={g.company_name}
                    group={g}
                    open={!!rq}
                    onToggle={() => toggleCompany(g.company_name)}
                    roles={rq?.data?.filter(show)}
                    rolesLoading={rq?.isLoading}
                    cardProps={cardProps}
                  />
                );
              })
            ) : (
              listRows.map((job) => <JobCard key={job.id} job={job} {...cardProps(job)} />)
            )}
            {!personal && (
              <Pager
                page={filters.page}
                totalPages={totalPages}
                limit={filters.limit}
                onPage={(p) => {
                  dispatch({ type: 'setPage', value: p });
                  document.querySelector('.list-scroll')?.scrollTo(0, 0);
                }}
                onLimit={(n) => dispatch({ type: 'setLimit', value: n })}
              />
            )}
          </div>
        </section>
        <section className="board-detail" aria-label="Job details">
          <JobDetail
            key={selected?.id ?? 'none'}
            job={selected}
            isLoading={!!filters.job && !selected && linked?.isLoading}
            error={!!filters.job && !selected && linked?.error}
            filters={scope}
            onClose={() => select(null)}
            onSelect={select}
            tracking={{ ...tracking, onStatus }}
          />
        </section>
      </div>
    </div>
  );
}
