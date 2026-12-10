import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import {
  ABROAD_OPTIONS,
  COUNTRY_OPTIONS,
  LEVEL_OPTIONS,
  RESTRICTION_OPTIONS,
  ROLE_OPTIONS,
  SPONSORSHIP_OPTIONS,
  VISA_OPTIONS_DE,
  sourceLabel,
} from './jobFormat.jsx';
import { FILTER_DEFAULTS } from '../hooks/useUrlFilters.js';

// Local buffer + debounce so typing doesn't fire a network request per
// keystroke.
function useDebouncedProp(value, ms, onDebounced) {
  const [buf, setBuf] = useState(value);
  useEffect(() => {
    setBuf(value);
  }, [value]);
  useEffect(() => {
    if (buf === value) return;
    const t = setTimeout(() => onDebounced(buf), ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buf]);
  return [buf, setBuf];
}

function SearchPill({ value, onChange, placeholder, label }) {
  const [buf, setBuf] = useDebouncedProp(value, 250, onChange);
  return (
    <label className={`search-pill${buf ? ' is-on' : ''}`}>
      <Icon name="search" size={14} />
      <input type="search" value={buf} onChange={(e) => setBuf(e.target.value)} placeholder={placeholder} aria-label={label} autoComplete="off" />
    </label>
  );
}

// One filter: a pill that opens a small menu. A narrowing choice paints the
// pill green and gives it an ✕ that puts the filter back to its default.
function Drop({ name, label, value, options, onChange, defaultValue, counts, open, setOpen, clearTo }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === 'Escape' && setOpen(null);
    const onDown = (e) => ref.current && !ref.current.contains(e.target) && setOpen(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);
  const current = options.find(([v]) => v === value) || options[0];
  // "On" means it narrows the list: not the empty / "any" choice.
  const on = value !== '' && value !== 'ANY' && value !== 'all';
  const resetTo = clearTo ?? (defaultValue !== value ? defaultValue : '');
  return (
    <div className="drop" ref={ref}>
      <button
        type="button"
        className={`pill-btn${on ? ' is-on' : ''}${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(open ? null : name)}
      >
        <span className="pill-btn-label">{label}</span>
        {on && <span className="pill-btn-value">· {current[1]}</span>}
        {on && resetTo !== undefined && resetTo !== value ? (
          <span
            className="pill-btn-x"
            role="button"
            aria-label={`Clear ${label}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange(resetTo);
              setOpen(null);
            }}
          >
            ×
          </span>
        ) : (
          <span className="pill-btn-caret" aria-hidden="true">▾</span>
        )}
      </button>
      {open && (
        <div className="menu drop-menu" role="menu">
          {options.map(([v, text]) => (
            <button
              key={v || 'any'}
              type="button"
              role="menuitemradio"
              aria-checked={v === value}
              className={`menu-option${v === value ? ' is-on' : ''}`}
              onClick={() => {
                onChange(v);
                setOpen(null);
              }}
            >
              <span className="menu-radio" aria-hidden="true" />
              <span className="menu-option-text">{text}</span>
              {counts?.[v] != null && <span className="menu-count">{counts[v].toLocaleString()}</span>}
            </button>
          ))}
          {counts && name !== 'status' && <p className="menu-note">Counts are for the whole board.</p>}
        </div>
      )}
    </div>
  );
}

const VIEW_OPTIONS = [
  ['grouped', 'By company'],
  ['list', 'Newest first'],
];

export default function BoardToolbar({ filters, onChange, onReset, stats, tracking }) {
  const [open, setOpen] = useState(null);
  const set = (key) => (v) => onChange(key, v);
  const byRole = Object.fromEntries((stats?.byRole ?? []).map((r) => [r.role_type, r.c]));
  const bySponsor = Object.fromEntries((stats?.bySponsor ?? []).map((r) => [r.sponsorship, r.c]));
  if (stats) {
    byRole[''] = stats.total;
    bySponsor.ANY = stats.total;
  }
  const sources = [['', 'Any source'], ...(stats?.bySource ?? []).map((r) => [r.source, sourceLabel(r.source)])];
  const bySource = Object.fromEntries((stats?.bySource ?? []).map((r) => [r.source, r.c]));
  const statusOptions = [
    ['open', 'New & saved'],
    ['all', 'Everything'],
    ['saved', 'Saved'],
    ['applied', 'Applied'],
    ['skipped', 'Skipped'],
  ];
  const statusCounts = tracking.signedIn ? { saved: tracking.counts.saved, applied: tracking.counts.applied, skipped: tracking.counts.skipped } : null;
  const changed = Object.entries(FILTER_DEFAULTS).some(([k, v]) => filters[k] !== v);
  const common = { setOpen };

  return (
    <div className="toolbar">
      <CountrySwitch value={filters.country} onChange={set('country')} />
      <div className="toolbar-search">
        <SearchPill value={filters.title} onChange={set('title')} placeholder="Search titles…" label="Search job titles" />
        <SearchPill value={filters.search} onChange={set('search')} placeholder="Company…" label="Search companies" />
      </div>
      <div className="toolbar-pills">
        <Drop {...common} name="role" label="Role" value={filters.role} options={ROLE_OPTIONS} onChange={set('role')} defaultValue="" counts={stats ? byRole : null} open={open === 'role'} />
        <Drop {...common} name="level" label="Level" value={filters.level} options={LEVEL_OPTIONS} onChange={set('level')} defaultValue="" open={open === 'level'} />
        {filters.country === 'DE' && (
          <Drop {...common} name="visa" label="Visa" value={filters.visa} options={VISA_OPTIONS_DE} onChange={set('visa')} defaultValue="ANY" clearTo="ANY" open={open === 'visa'} />
        )}
        {filters.country !== 'DE' && (
          <>
            <Drop {...common} name="sponsorship" label="Visa" value={filters.sponsorship} options={SPONSORSHIP_OPTIONS} onChange={set('sponsorship')} defaultValue="YES" clearTo="ANY" counts={stats ? bySponsor : null} open={open === 'sponsorship'} />
            <Drop {...common} name="restriction" label="No-sponsor & citizens-only" value={filters.restriction} options={RESTRICTION_OPTIONS} onChange={set('restriction')} defaultValue="hide" clearTo="all" open={open === 'restriction'} />
            <Drop {...common} name="abroad" label="Outside the US" value={filters.abroad} options={ABROAD_OPTIONS} onChange={set('abroad')} defaultValue="hide" clearTo="all" open={open === 'abroad'} />
          </>
        )}
        <Drop {...common} name="source" label="Source" value={filters.source} options={sources} onChange={set('source')} defaultValue="" counts={stats ? bySource : null} open={open === 'source'} />
        {tracking.signedIn && (
          <Drop {...common} name="status" label="Status" value={filters.status} options={statusOptions} onChange={set('status')} defaultValue="open" clearTo={filters.status === 'open' ? 'all' : 'open'} counts={statusCounts} open={open === 'status'} />
        )}
        {changed && (
          <button type="button" className="text-btn" onClick={onReset}>
            Reset filters
          </button>
        )}
      </div>
      <div className="toolbar-end">
        {filters.status === 'open' || filters.status === 'all' ? (
          <ViewSwitch value={filters.view} onChange={set('view')} />
        ) : null}
      </div>
    </div>
  );
}

// Which board: United States or Germany. Visa and clearance filters are US
// only, so the Germany board doesn't show them.
function CountrySwitch({ value, onChange }) {
  return (
    <div className="view-switch country-switch" role="radiogroup" aria-label="Country">
      <span className="view-switch-label">Jobs in</span>
      {COUNTRY_OPTIONS.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} className={v === value ? 'is-on' : ''} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function ViewSwitch({ value, onChange }) {
  return (
    <div className="view-switch" role="radiogroup" aria-label="View">
      <span className="view-switch-label">View</span>
      {VIEW_OPTIONS.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} className={v === value ? 'is-on' : ''} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}
