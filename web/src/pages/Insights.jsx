import { useStats, ago } from '../components/Shell.jsx';
import { ROLE_LABEL, sourceLabel, SPONSORSHIP_LABEL } from '../components/jobFormat.jsx';
import { useTracking } from '../hooks/useTracking.js';
import { Link } from '../router.jsx';

// The board in numbers (from /stats) and the user's own pipeline (from the
// apply queue).

function Bars({ rows, total, tone = 'accent', linkFor }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="bars">
      {rows.map((r) => (
        <li key={r.key} className="bar-row">
          <span className="bar-label">{linkFor ? <Link to={linkFor(r.key)}>{r.label}</Link> : r.label}</span>
          <span className="bar-track">
            <span className={`bar-fill bar-${typeof tone === 'function' ? tone(r.key) : tone}`} style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="bar-value mono">
            {r.value.toLocaleString()}
            {total ? <span className="muted"> · {Math.round((r.value / total) * 100)}%</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Tile({ label, value, note }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value ?? '—'}</div>
      {note && <div className="tile-note muted small">{note}</div>}
    </div>
  );
}

function runLine(run) {
  if (!run) return 'Jobs are collected every 2 hours.';
  if (!run.finished_at) return `A collect is running now (started ${ago(run.started_at)})`;
  return `Last collect finished ${ago(run.finished_at)} · ${run.jobs_inserted} new, ${run.jobs_updated} updated`;
}

export default function Insights() {
  const { data, isLoading, error } = useStats();
  const tracking = useTracking();
  const run = data?.lastRun;
  const total = data?.total;
  const yes = data?.bySponsor?.find((r) => r.sponsorship === 'YES')?.c;

  return (
    <>
      <div className="page-head">
        <h2 className="page-title">Stats</h2>
        <p className="page-sub">{runLine(run)}</p>
      </div>
      {error && <p className="error">{error.message}</p>}
      <div className="tiles">
        <Tile label="Roles on the board" value={total?.toLocaleString()} note="Every US and German software role we hold, all levels" />
        <Tile label="Entry-level" value={data?.entryLevel?.toLocaleString()} />
        <Tile label="Mid-level (1-2 YOE)" value={data?.midLevel?.toLocaleString()} />
        <Tile label="Confirmed sponsors" value={yes?.toLocaleString()} note={yes && total ? `${Math.round((yes / total) * 100)}% of roles` : null} />
      </div>

      {tracking.signedIn && (
        <section className="card section">
          <h3>Your pipeline</h3>
          <Bars
            rows={[
              { key: 'saved', label: 'Saved, to apply', value: tracking.counts.saved },
              { key: 'applied', label: 'Applied', value: tracking.counts.applied },
              { key: 'skipped', label: 'Skipped', value: tracking.counts.skipped },
            ]}
            tone={(k) => (k === 'applied' ? 'good' : k === 'skipped' ? 'muted' : 'accent')}
            linkFor={(k) => `/?status=${k}`}
          />
          <p className="muted small">
            Save or skip jobs on the board with ♥ and ✕ (or <kbd>s</kbd> and <kbd>x</kbd>). Saved jobs wait in your <Link to="/queue">queue</Link>.
          </p>
        </section>
      )}

      <div className="stats-grid">
        <section className="card section">
          <h3>By role</h3>
          {isLoading ? <div className="skeleton skeleton-row" /> : (
            <Bars
              rows={(data?.byRole ?? []).map((r) => ({ key: r.role_type, label: ROLE_LABEL[r.role_type] || r.role_type, value: r.c }))}
              total={total}
              linkFor={(k) => `/?role=${encodeURIComponent(k)}&sponsorship=ANY`}
            />
          )}
        </section>
        <section className="card section">
          <h3>By sponsorship</h3>
          {isLoading ? <div className="skeleton skeleton-row" /> : (
            <Bars
              rows={(data?.bySponsor ?? [])
                .slice()
                .sort((a, b) => b.c - a.c)
                .map((r) => ({ key: r.sponsorship, label: SPONSORSHIP_LABEL[r.sponsorship] || r.sponsorship, value: r.c }))}
              total={total}
              tone={(k) => (k === 'YES' ? 'good' : k === 'NO' ? 'bad' : 'warn')}
              linkFor={(k) => `/?sponsorship=${k}`}
            />
          )}
        </section>
        <section className="card section stats-wide">
          <h3>By source</h3>
          {isLoading ? <div className="skeleton skeleton-row" /> : (
            <Bars
              rows={(data?.bySource ?? []).map((r) => ({ key: r.source, label: sourceLabel(r.source), value: r.c }))}
              total={total}
              linkFor={(k) => `/?source=${encodeURIComponent(k)}&sponsorship=ANY`}
            />
          )}
        </section>
      </div>
    </>
  );
}
