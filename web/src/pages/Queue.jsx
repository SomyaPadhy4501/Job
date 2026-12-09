import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatDate, usePrivateQuery } from '../account.js';
import RequireAuth from '../components/RequireAuth.jsx';
import { Link } from '../router.jsx';
import { webHref } from '../safe-url.js';

// The apply queue: jobs the user means to apply to. Jobs arrive from the
// board's "Add to queue" button, the Telegram bot (/apply) or a pasted
// link. Nothing here submits an application: the user opens the job and
// submits it, then marks it applied. The apply agent (agent/) may submit one
// itself under its auto-submit rules; it shows as "Agent applied". When the
// agent is stuck ("Needs you") it lists the questions it couldn't answer:
// answer them in Telegram (back to the agent on its own) or in Settings, then
// "Try again" hands the job back to the agent.

const DONE = ['submitted_by_you', 'submitted_by_agent', 'skipped'];

const STATUS = {
  queued: 'To apply',
  prepared: 'Ready for you to submit',
  needs_you: 'Needs you',
  submitted_by_you: 'You applied',
  submitted_by_agent: 'Agent applied',
  skipped: 'Skipped',
};

// Who did it, and what the agents' own steps mean, in the history.
const ACTOR = { you: 'You', agent: 'Apply agent', muse: 'Muse', telegram: 'Telegram', extension: 'Extension' };
const ACTION = {
  claim: 'took it to fill',
  answers: 'asked the board for field values',
  release: 'gave it back',
  match: 'read the resume match',
  list: 'read the queue',
};

// Points to the Auto-apply page, where the agent is set up.
function AgentCard() {
  return (
    <section className="card section">
      <h3>Let Claude apply for you</h3>
      <p className="muted small">
        The apply agent works through this queue in Claude Code: it scores each job, fills the form, and submits only
        full matches with nothing for you to check, after asking you. Everything else is left ready for you.
      </p>
      <Link className="btn btn-small" to="/auto-apply">
        Set up auto-apply
      </Link>
    </section>
  );
}

export default function Queue() {
  return (
    <RequireAuth reason="Sign in to keep a list of jobs to apply to.">
      <QueuePage />
    </RequireAuth>
  );
}

function QueuePage() {
  const { data, isLoading, error } = usePrivateQuery(['queue'], '/api/me/queue');
  const open = data?.items.filter((i) => !DONE.includes(i.status)) ?? [];
  const done = data?.items.filter((i) => DONE.includes(i.status)) ?? [];

  return (
    <>
      <div className="page-head">
        <h2>Apply queue</h2>
        <p className="muted">Jobs you mean to apply to. You submit each application yourself, or the apply agent does when every rule holds.</p>
      </div>
      <AddFromLink />
      <AddForm />
      <AgentCard />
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

function AddForm() {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const add = useMutation({
    mutationFn: () => api('/api/me/queue', { method: 'POST', body: { url: url.trim() } }),
    onSuccess: () => {
      setUrl('');
      qc.invalidateQueries({ queryKey: ['queue'] });
    },
  });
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
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Paste the job’s apply link from the board"
          aria-label="Job link"
        />
        <button className="btn btn-small" disabled={add.isPending}>Add</button>
      </form>
      {add.error && <p className="error">{add.error.message}</p>}
    </section>
  );
}

function Item({ item }) {
  const qc = useQueryClient();
  const [history, setHistory] = useState(false);
  const set = useMutation({
    mutationFn: (status) => api(`/api/me/queue/${item.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['queue'] }),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/me/queue/${item.id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['queue'] }),
  });
  const href = webHref(item.applyUrl);

  return (
    <li>
      <div className="alert-main">
        <strong>{item.title}</strong> <span className="muted">· {item.company}</span>{' '}
        <span className={`pill queue-${item.status}`}>{STATUS[item.status] ?? item.status}</span>
        {item.note && <p className="small">{item.note}</p>}
        {item.status === 'needs_you' && item.questions?.length > 0 && <Questions questions={item.questions} />}
        <p className="muted small">
          Added {formatDate(item.createdAt)}
          {item.addedVia !== 'you' ? ` from ${item.addedVia}` : ''}
        </p>
        {(set.error || remove.error) && <p className="error">{(set.error || remove.error).message}</p>}
        {history && <History id={item.id} />}
      </div>
      <div className="row-actions">
        {href && (
          <a className="btn btn-small" href={href} target="_blank" rel="noopener noreferrer">Open the job</a>
        )}
        {item.status !== 'submitted_by_you' && item.status !== 'submitted_by_agent' && (
          <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('submitted_by_you')}>
            I applied
          </button>
        )}
        {item.status === 'needs_you' && (
          <button
            className="btn btn-small"
            disabled={set.isPending}
            onClick={() => set.mutate('queued')}
            title="Back to the apply agent, once you’ve answered what it asked"
          >
            Try again
          </button>
        )}
        {!DONE.includes(item.status) && (
          <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('skipped')}>
            Skip
          </button>
        )}
        {DONE.includes(item.status) && (
          <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('queued')}>
            Back to the queue
          </button>
        )}
        <button className="btn btn-small btn-ghost" onClick={() => setHistory((h) => !h)}>
          {history ? 'Hide history' : 'History'}
        </button>
        <button className="btn btn-small btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
          Remove
        </button>
      </div>
    </li>
  );
}

// What the apply agent couldn't answer from the profile or saved answers.
function Questions({ questions }) {
  return (
    <div className="small">
      <p>The agent needs these answered:</p>
      <ul>
        {questions.map((q, i) => (
          <li key={i}>
            {q.label}
            {q.required && <span className="muted"> (required)</span>}
            {q.answered && <span className="muted"> · answered</span>}
          </li>
        ))}
      </ul>
      <p className="muted">
        Tap “Answer” in the Telegram bot’s message, or save them under Saved answers in{' '}
        <Link to="/settings">Settings</Link> and press “Try again”.
      </p>
    </div>
  );
}

function History({ id }) {
  const { data, isLoading, error } = usePrivateQuery(['queue', id, 'events'], `/api/me/queue/${id}/events`);
  if (isLoading) return <div className="skeleton skeleton-row" />;
  if (error) return <p className="error">{error.message}</p>;
  return (
    <ul className="match-list">
      {data.events.map((e, i) => (
        <li key={i} className="small">
          {formatDate(e.createdAt)} · {ACTOR[e.actor] ?? e.actor}:{' '}
          {e.action === 'refused'
            ? `tried to set “${STATUS[e.toStatus] ?? e.toStatus}” (not allowed)`
            : e.action === 'add'
              ? 'added it'
              : e.action === 'status'
                ? `${STATUS[e.fromStatus] ?? e.fromStatus} → ${STATUS[e.toStatus] ?? e.toStatus}`
                : (ACTION[e.action] ?? e.action)}
        </li>
      ))}
    </ul>
  );
}
