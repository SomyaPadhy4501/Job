import { useState } from 'react';
import { useAccount, usePrivateQuery } from '../account.js';
import RequireAuth from '../components/RequireAuth.jsx';
import { Link } from '../router.jsx';

// The owner's error page: what failed, where (route, file:line or page), how
// often, and the trace id that links a browser report to the server error it
// hit. Read from GET /api/admin/errors, which answers only the owner (anyone
// else gets 404 from the server, whatever this page shows). Nothing to set up:
// the API keeps errors in Postgres for 30 days.
export default function Errors() {
  return (
    <RequireAuth reason="Sign in to see errors.">
      <OwnerOnly />
    </RequireAuth>
  );
}

function OwnerOnly() {
  const { data: me } = useAccount();
  if (!me.owner) {
    return (
      <div className="card">
        <h2>Page not found</h2>
        <p><Link to="/">Back to the jobs</Link></p>
      </div>
    );
  }
  return <ErrorsPage />;
}

const DAYS = [1, 7, 30];

function ErrorsPage() {
  const [days, setDays] = useState(7);
  const [filter, setFilter] = useState(null); // { group } or { trace }
  const params = new URLSearchParams({ days: String(days) });
  if (filter?.group) params.set('group', filter.group);
  if (filter?.trace) params.set('trace', filter.trace);
  const { data, error, isLoading, refetch, isFetching } = usePrivateQuery(
    ['admin-errors', days, filter?.group ?? '', filter?.trace ?? ''],
    `/api/admin/errors?${params}`,
    { staleTime: 0 },
  );

  return (
    <>
      <div className="page-head">
        <h2>Errors</h2>
        <p className="muted">
          Server failures and browser errors, kept 30 days. Owner only.
        </p>
      </div>
      <section className="card section">
        <div className="section-head">
          <h3>Grouped</h3>
          <div>
            <label className="muted">
              Last{' '}
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {DAYS.map((d) => <option key={d} value={d}>{d === 1 ? '24 hours' : `${d} days`}</option>)}
              </select>
            </label>{' '}
            <button type="button" className="btn btn-small btn-ghost" onClick={() => refetch()} disabled={isFetching}>
              {isFetching ? 'Loading…' : 'Refresh'}
            </button>
          </div>
        </div>
        {isLoading && <div className="skeleton skeleton-row" />}
        {error && <p className="error">{error.message}</p>}
        {data && (data.groups.length === 0 ? (
          <p className="muted">No errors in this time.</p>
        ) : (
          <table className="simple-table">
            <thead>
              <tr><th>Last seen</th><th>Count</th><th>Where</th><th>What</th><th /></tr>
            </thead>
            <tbody>
              {data.groups.map((g) => (
                <tr key={g.fingerprint}>
                  <td>{when(g.lastSeen)}</td>
                  <td>{g.count}{g.lastDay ? <span className="muted"> ({g.lastDay} today)</span> : null}</td>
                  <td><Where e={g} /></td>
                  <td className="muted">{g.message}</td>
                  <td>
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => setFilter({ group: g.fingerprint })}>
                      Show
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </section>

      {data && (
        <section className="card section">
          <div className="section-head">
            <h3>{filter?.group ? 'This group' : filter?.trace ? `Trace ${filter.trace}` : 'Latest'}</h3>
            {filter && <button type="button" className="btn btn-small btn-ghost" onClick={() => setFilter(null)}>Show all</button>}
          </div>
          {data.recent.length === 0 ? (
            <p className="muted">Nothing here.</p>
          ) : (
            <table className="simple-table">
              <thead>
                <tr><th>When</th><th>Where</th><th>What</th><th>Trace</th></tr>
              </thead>
              <tbody>
                {data.recent.map((r) => (
                  <tr key={r.id}>
                    <td>{when(r.occurredAt)}</td>
                    <td><Where e={r} /></td>
                    <td className="muted">
                      {r.message}
                      {r.release ? <span> · build {r.release}</span> : null}
                    </td>
                    <td>
                      {r.traceId ? (
                        <button
                          type="button"
                          className="btn btn-small btn-ghost"
                          title="Everything with this trace id: a browser report and the server error it hit"
                          onClick={() => setFilter({ trace: r.traceId })}
                        >
                          {r.traceId.slice(0, 8)}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </>
  );
}

// Source and kind, the route (with method and status), and the file:line or
// page it maps to.
function Where({ e }) {
  const status = e.status ? ` → ${e.status}` : '';
  const code = e.code ? ` ${e.code}` : '';
  return (
    <>
      <div>
        <strong>{e.source === 'browser' ? 'Browser' : 'Server'} · {e.kind}</strong>
      </div>
      <div><code>{[e.method, e.route].filter(Boolean).join(' ') || '—'}</code>{status}{code}</div>
      {e.location ? <div className="muted"><code>{e.location}</code></div> : null}
    </>
  );
}

function when(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
