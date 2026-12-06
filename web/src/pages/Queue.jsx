import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatDate, usePrivateQuery } from '../account.js';
import RequireAuth from '../components/RequireAuth.jsx';
import { webHref } from '../safe-url.js';
import { Link } from '../router.jsx';
import {
  AUTO_ACTIVE,
  AUTO_APPLY_VERSION,
  AutoApplyStart,
  AutoSummary,
  MissingAnswers,
  ResumeChoice,
  autoApplySupported,
  isAuto,
  openAndFill,
  useAutoApplyReady,
  useStartAutoApply,
} from '../components/AutoApply.jsx';

// The apply queue: jobs the user means to apply to. Jobs arrive from the
// board's "Add to queue" and "Auto-apply" buttons, the Telegram bot (/apply)
// or a pasted link. You submit an application yourself, or, with
// Auto-apply, your browser fills it, you read all of it here and press
// Submit, and only then does your browser send it, exactly as you read it.

const STATUS = {
  queued: 'To apply',
  filling: 'Pending',
  prepared: 'Ready for you to submit',
  approved: 'Submitting',
  submitting: 'Submitting',
  submitted: 'Submitted',
  needs_you: 'Needs you',
  submitted_by_you: 'You applied',
  skipped: 'Skipped',
};
// The same, for an auto-apply job.
const AUTO_STATUS = { ...STATUS, queued: 'Pending', prepared: 'Approval needed' };
const label = (item) => (isAuto(item) ? AUTO_STATUS : STATUS)[item.status] ?? item.status;
const DONE = ['submitted', 'submitted_by_you', 'skipped'];

export default function Queue() {
  return (
    <RequireAuth reason="Sign in to keep a list of jobs to apply to.">
      <QueuePage />
    </RequireAuth>
  );
}

function QueuePage() {
  const { data, isLoading, error } = usePrivateQuery(['queue'], '/api/me/queue', {
    // While your browser works on an auto-apply job: every few seconds.
    refetchInterval: (q) => (q.state.data?.items?.some((i) => isAuto(i) && AUTO_ACTIVE.includes(i.status)) ? 4000 : false),
  });
  const open = data?.items.filter((i) => !DONE.includes(i.status)) ?? [];
  const done = data?.items.filter((i) => DONE.includes(i.status)) ?? [];
  const autoWaiting = open.some((i) => isAuto(i) && AUTO_ACTIVE.includes(i.status));

  return (
    <>
      <div className="page-head">
        <h2>Apply queue</h2>
        <p className="muted">
          Jobs you mean to apply to. You submit each one yourself, or with Auto-apply your browser fills it and sends it once you approve it here.
        </p>
      </div>
      {autoWaiting && <AutoApplyHint />}
      <AddFromLink />
      <AddForm />
      <section className="card section">
        <h3>To do</h3>
        {isLoading ? (
          <div className="skeleton skeleton-row" />
        ) : error ? (
          <p className="error">{error.message}</p>
        ) : open.length === 0 ? (
          <p className="muted small">Nothing queued. Press “Add to queue” on any job on the board, or add one from the Telegram bot or a link above.</p>
        ) : (
          <ul className="queue-list">
            {open.map((item) => (
              <Item key={item.id} item={item} />
            ))}
          </ul>
        )}
      </section>
      {done.length > 0 && (
        <section className="card section">
          <h3>Done</h3>
          <ul className="queue-list">
            {done.map((item) => (
              <Item key={item.id} item={item} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

// `/queue?add=1234`: a link that adds one job; asks before adding.
function AddFromLink() {
  const qc = useQueryClient();
  const [jobId] = useState(() => Number(new URLSearchParams(window.location.search).get('add')) || null);
  const [gone, setGone] = useState(false);
  const add = useMutation({
    mutationFn: () => api('/api/me/queue', { method: 'POST', body: { jobId } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['queue'] });
      setGone(true);
    },
  });
  useEffect(() => {
    if (gone) window.history.replaceState(null, '', window.location.pathname);
  }, [gone]);
  if (!jobId || gone) return null;
  return (
    <section className="card section">
      <p>Add job #{jobId} from your alert to the queue?</p>
      {add.error && <p className="error">{add.error.message}</p>}
      <div className="row-actions">
        <button className="btn btn-small" disabled={add.isPending} onClick={() => add.mutate()}>Add to queue</button>
        <button className="btn btn-small btn-ghost" onClick={() => setGone(true)}>No thanks</button>
      </div>
    </section>
  );
}

// Any job's link: from the board or from anywhere else. Greenhouse, Lever
// and Ashby links can go straight to auto-apply.
function AddForm() {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const [picking, setPicking] = useState(false);
  const add = useMutation({
    mutationFn: () => api('/api/me/queue', { method: 'POST', body: { url: url.trim() } }),
    onSuccess: () => {
      setUrl('');
      qc.invalidateQueries({ queryKey: ['queue'] });
    },
  });
  const auto = useStartAutoApply();
  const canAuto = autoApplySupported(url.trim());
  return (
    <section className="card section">
      <h3>Add a job</h3>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <input
          value={url}
          required
          onChange={(e) => {
            setUrl(e.target.value);
            setPicking(false);
          }}
          placeholder="Paste any job’s link"
          aria-label="Job link"
        />
        <button className="btn btn-small" disabled={add.isPending}>Add</button>
        {canAuto && !picking && (
          <button type="button" className="btn btn-small btn-primary" onClick={() => setPicking(true)}>
            Auto-apply
          </button>
        )}
      </form>
      {picking && canAuto && (
        <AutoApplyStart
          pending={auto.isPending}
          onCancel={() => setPicking(false)}
          onStart={(resumeId) =>
            auto.mutate(
              { resumeId, link: { url: url.trim() } },
              {
                onSuccess: () => {
                  setUrl('');
                  setPicking(false);
                },
              }
            )
          }
        />
      )}
      <p className="small muted">Greenhouse, Lever and Ashby links can be auto-applied; any other link is kept for you to apply yourself.</p>
      {(add.error || auto.error) && <p className="error">{(add.error || auto.error).message}</p>}
    </section>
  );
}

// Shown while an auto-apply job waits for a browser that can do it.
function AutoApplyHint() {
  const { installed, ready } = useAutoApplyReady();
  if (ready) return null;
  return (
    <section className="card section">
      <p className="small">
        {installed
          ? `Auto-apply needs extension ${AUTO_APPLY_VERSION} or later in this browser (you have ${installed}). `
          : 'Auto-apply runs in the autofill extension, and it isn’t in this browser. '}
        <Link to="/autofill">Get it on the Autofill page</Link>. Pending jobs wait until a browser with it is open.
      </p>
    </section>
  );
}

function Item({ item }) {
  const qc = useQueryClient();
  const [history, setHistory] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [picking, setPicking] = useState(false);
  const auto = useStartAutoApply();
  const { ready } = useAutoApplyReady();
  const autoItem = isAuto(item);
  const working = autoItem && AUTO_ACTIVE.includes(item.status);
  const approval = autoItem && item.status === 'prepared' && item.hasSummary;
  const set = useMutation({
    mutationFn: (status) => api(`/api/me/queue/${item.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['queue'] }),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/me/queue/${item.id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['queue'] }),
  });
  const href = webHref(item.applyUrl);
  const canAuto = autoApplySupported(item.applyUrl) && ['queued', 'needs_you', 'skipped'].includes(item.status) && !working;
  const error = set.error || remove.error || auto.error;

  return (
    <li className={approval ? 'queue-approval' : undefined}>
      <div className="alert-main">
        <strong>{item.title}</strong> <span className="muted">· {item.company}</span>{' '}
        <span className={`pill queue-${item.status}${autoItem ? ' queue-auto' : ''}`}>{label(item)}</span>
        {autoItem && <span className="muted small"> · auto-apply</span>}
        {working && (
          <p className="small muted">
            {item.status === 'queued'
              ? 'Waiting for your browser to open it.'
              : item.status === 'filling'
                ? 'Your browser is filling it in a background window. Nothing is sent until you approve it here.'
                : 'Your browser is sending the application you approved.'}
          </p>
        )}
        {item.note && <p className="small">{item.note}</p>}
        <p className="muted small">
          Added {formatDate(item.createdAt)}
          {item.addedVia !== 'you' ? ` from ${item.addedVia}` : ''}
        </p>
        {autoItem && !DONE.includes(item.status) && <ResumeChoice item={item} editable={!working} />}
        {picking && (
          <AutoApplyStart
            pending={auto.isPending}
            onCancel={() => setPicking(false)}
            onStart={(resumeId) => auto.mutate({ id: item.id, resumeId }, { onSuccess: () => setPicking(false) })}
          />
        )}
        {error && <p className="error">{error.message}</p>}
        {approval && <AutoSummary item={item} />}
        {autoItem && item.status === 'needs_you' && item.hasSummary && <MissingAnswers item={item} />}
        {!approval && showSummary && item.hasSummary && <AutoSummary item={item} />}
        {history && <History id={item.id} />}
      </div>
      <div className="row-actions">
        {href && ready && autoApplySupported(item.applyUrl) && !working && !DONE.includes(item.status) ? (
          <button
            className="btn btn-small"
            title="Opens the application in a new tab, filled from your profile and the answers you gave here. You check it and submit it yourself."
            onClick={() => openAndFill(item.id)}
          >
            Open and fill
          </button>
        ) : (
          href && (
            <a className="btn btn-small" href={href} target="_blank" rel="noopener noreferrer">
              {autoItem ? 'Open' : 'Open the job'}
            </a>
          )
        )}
        {canAuto && (
          <button
            className="btn btn-small btn-ghost"
            disabled={auto.isPending}
            onClick={() => (autoItem ? auto.mutate({ id: item.id }) : setPicking(true))}
            title={autoItem ? 'Fills it again, keeping the AI answers from the last fill' : undefined}
          >
            {autoItem ? 'Retry' : 'Auto-apply'}
          </button>
        )}
        {approval && (
          <button
            className="btn btn-small btn-ghost"
            disabled={auto.isPending}
            onClick={() => auto.mutate({ id: item.id })}
            title="Fills it again, keeping the AI answers from the last fill"
          >
            Fill again
          </button>
        )}
        {autoItem && item.hasSummary && ['prepared', 'needs_you'].includes(item.status) && (
          <button
            className="btn btn-small btn-ghost"
            disabled={auto.isPending}
            onClick={() => auto.mutate({ id: item.id, redraft: true })}
            title="Fills it again and asks the AI for new answers to its open questions"
          >
            New AI answers
          </button>
        )}
        {autoItem && item.status === 'approved' && (
          <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('prepared')} title="Before your browser starts sending it">
            Don’t send
          </button>
        )}
        {!approval && item.hasSummary && !working && (
          <button className="btn btn-small btn-ghost" onClick={() => setShowSummary((v) => !v)}>
            {showSummary ? 'Hide what was filled' : 'What was filled'}
          </button>
        )}
        {!working && !DONE.includes(item.status) && (
          <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('submitted_by_you')}>
            I applied
          </button>
        )}
        {!working && !DONE.includes(item.status) && (
          <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('skipped')}>
            Skip
          </button>
        )}
        {(item.status === 'skipped' || item.status === 'submitted_by_you') && (
          <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('queued')}>
            Back to the queue
          </button>
        )}
        <button className="btn btn-small btn-ghost" onClick={() => setHistory((h) => !h)}>
          {history ? 'Hide history' : 'History'}
        </button>
        {!working && (
          <button className="btn btn-small btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Remove
          </button>
        )}
      </div>
    </li>
  );
}

const EVENT = {
  auto: 'started auto-apply',
  claim: 'picked it up',
  summary: 'filled it in',
  approve: 'approved it for submitting',
};

function History({ id }) {
  const { data, isLoading, error } = usePrivateQuery(['queue', id, 'events'], `/api/me/queue/${id}/events`);
  if (isLoading) return <div className="skeleton skeleton-row" />;
  if (error) return <p className="error">{error.message}</p>;
  return (
    <ul className="match-list">
      {data.events.map((e, i) => (
        <li key={i} className="small">
          {formatDate(e.createdAt)} · {e.actor === 'you' ? 'You' : e.actor}:{' '}
          {e.action === 'refused'
            ? `tried to set “${STATUS[e.toStatus] ?? e.toStatus}” (not allowed)`
            : e.action === 'add'
              ? 'added it'
              : e.action === 'status'
                ? `${STATUS[e.fromStatus] ?? e.fromStatus} → ${STATUS[e.toStatus] ?? e.toStatus}`
                : (EVENT[e.action] ?? e.action)}
        </li>
      ))}
    </ul>
  );
}
