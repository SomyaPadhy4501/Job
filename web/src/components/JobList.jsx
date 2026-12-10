import { webHref } from '../safe-url.js';
import Icon from './Icon.jsx';
import { AiCheckPill, Age, LevelPill, RepostTag, RestrictionPill, ROLE_LABEL, shownTitle, SponsorTag } from './jobFormat.jsx';
import { STATUS_LABEL } from '../hooks/useTracking.js';

// The board's left column: job cards, either one per job (newest first) or
// one group per company with its newest role on top.

// A job's match score on its card: the AI fit (colored by band) where the
// user has a saved review, else the rule estimate, muted with a "~".
function FitPill({ fit }) {
  if (!fit) return null;
  if (fit.source === 'ai') {
    return (
      <span className={`fit-pill fit-${fit.band}`} title={`AI match ${fit.score} of 100${fit.eligible ? '' : ' · not eligible'}`}>
        {fit.score} <span className="fit-pill-src">AI</span>
      </span>
    );
  }
  return (
    <span className="fit-pill fit-rules" title="Estimated from skills, keywords and meaning. Open the job for the AI score.">
      ~{fit.score}
    </span>
  );
}

export function JobCard({ job, selected, onSelect, status, onStatus, hideCompany = false, tracking = true, fit }) {
  const href = webHref(job.apply_url);
  const marked = status && status !== 'new';
  return (
    <div
      className={`job-card${selected ? ' is-selected' : ''}${status === 'skipped' ? ' is-skipped' : ''}`}
      data-job={job.id}
    >
      <button type="button" className="job-card-main" onClick={() => onSelect(job)} aria-current={selected ? 'true' : undefined}>
        <span className="job-card-top">
          <span className="job-title" lang={job.lang && !job.title_en ? job.lang : undefined}>{shownTitle(job)}</span>
          {marked && <span className={`status-tag status-${status}`}>{STATUS_LABEL[status]}</span>}
          <FitPill fit={fit} />
        </span>
        {!hideCompany && <span className="job-company">{job.company_name}</span>}
        <span className="job-meta">
          <span className="job-loc">{job.location || 'Location not listed'}</span>
          <span className="sep" aria-hidden="true">·</span>
          <span>{ROLE_LABEL[job.role_type] || job.role_type || '—'}</span>
          <span className="sep" aria-hidden="true">·</span>
          <Age job={job} />
        </span>
        <span className="job-tags">
          <SponsorTag job={job} />
          <LevelPill job={job} />
          <RestrictionPill job={job} />
          <AiCheckPill job={job} />
          <RepostTag job={job} />
        </span>
      </button>
      <div className="job-actions">
        {tracking && (
          <>
            <button
              type="button"
              className={`act act-save${status === 'saved' ? ' is-on' : ''}`}
              title={status === 'saved' ? 'Take out of your queue (s)' : 'Add to your queue (s)'}
              aria-label={status === 'saved' ? 'Take out of your queue' : 'Add to your queue'}
              aria-pressed={status === 'saved'}
              onClick={() => onStatus(job, status === 'saved' ? 'new' : 'saved')}
            >
              <Icon name="heart" size={14} />
            </button>
            <button
              type="button"
              className={`act act-skip${status === 'skipped' ? ' is-on' : ''}`}
              title={status === 'skipped' ? 'Unskip (x)' : 'Skip (x)'}
              aria-label={status === 'skipped' ? 'Unskip' : 'Skip'}
              aria-pressed={status === 'skipped'}
              onClick={() => onStatus(job, status === 'skipped' ? 'new' : 'skipped')}
            >
              <Icon name="skip" size={13} />
            </button>
          </>
        )}
        {href && (
          <a className="act act-open" href={href} target="_blank" rel="noopener noreferrer" title="Open the posting (o)" aria-label="Open the posting">
            <Icon name="external" size={13} />
          </a>
        )}
      </div>
    </div>
  );
}

export function CompanyGroup({ group, open, onToggle, roles, rolesLoading, cardProps }) {
  const newest = group.newest || group.job;
  if (!newest) return null;
  const more = group.roles - 1;
  if (more < 1) return <JobCard job={newest} {...cardProps(newest)} />;
  const others = (roles ?? []).filter((r) => r.id !== newest.id);
  return (
    <div className={`company-group${open ? ' is-open' : ''}`}>
      <button type="button" className="company-head" onClick={onToggle} aria-expanded={open}>
        <span className="company-name">{group.company_name}</span>
        <span className="company-count">
          {group.roles} roles
        </span>
        <span className="company-chevron" aria-hidden="true" />
      </button>
      <JobCard job={newest} hideCompany {...cardProps(newest)} />
      {open && (
        <div className="company-more">
          {rolesLoading && !roles ? (
            <div className="skeleton skeleton-card" />
          ) : others.length ? (
            others.map((r) => <JobCard key={r.id} job={r} hideCompany {...cardProps(r)} />)
          ) : (
            <p className="muted small company-empty">No other roles match right now.</p>
          )}
        </div>
      )}
      {!open && (
        <button type="button" className="company-more-btn" onClick={onToggle}>
          + {more} more {more === 1 ? 'role' : 'roles'}
        </button>
      )}
    </div>
  );
}

export function ListState({ error, isLoading, empty, emptyText, onReset }) {
  if (error) {
    return (
      <div className="list-state">
        <strong>Couldn't load jobs.</strong>
        <span className="muted">{error.message}</span>
        <span className="muted small">It keeps retrying in the background.</span>
      </div>
    );
  }
  if (isLoading) {
    return (
      <div className="list-skeleton">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="skeleton skeleton-card" />
        ))}
      </div>
    );
  }
  if (empty) {
    return (
      <div className="list-state">
        <span>{emptyText}</span>
        {onReset && (
          <button type="button" className="text-btn" onClick={onReset}>
            Reset filters
          </button>
        )}
      </div>
    );
  }
  return null;
}
