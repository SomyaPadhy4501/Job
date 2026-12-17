import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatDate, usePrivateQuery } from '../account.js';
import NeedsForm, { noteText } from '../components/NeedsForm.jsx';
import RequireAuth from '../components/RequireAuth.jsx';
import { webHref } from '../safe-url.js';
import { Link } from '../router.jsx';
import {
  AUTO_ACTIVE,
  AUTO_APPLY_VERSION,
  AutoSummary,
  MissingAnswers,
  ResumeChoice,
  autoApplySupported,
  isAuto,
  openAndFill,
  useAutoApplyReady,
  useExtensionReachable,
  useStartAutoApply,
  wakeExtension,
} from '../components/AutoApply.jsx';

// The apply queue: jobs the user means to apply to. Jobs arrive from the
// board's "Add to queue" and "Auto-apply" buttons, the Telegram bot (/apply)
// or a pasted link. You submit an application yourself, or, with
// Auto-apply, your browser fills it, you read all of it here and press
// Submit, and only then does your browser send it, exactly as you read it.
//
// Auto-apply takes the jobs on the systems it's ready for (Greenhouse, Lever,
// Ashby…). Every other job is the apply agent's (agent/, on your computer;
// Muse while it's off). Whoever fills it, the whole application waits here
// for your approval ("Approval needed"): you change any answer and press
// Submit, and only then is it sent. When the agent is stuck ("Needs you") its form is open
// under the job: every question it couldn't answer and what it needs to get
// past a sign-in, then "Send to the agent" (components/NeedsForm.jsx).
// Telegram's Answer buttons still work too.
//
// The page is grouped by what each job needs from you, one card per job.

const STATUS = {
  queued: 'To apply',
  filling: 'Filling',
  prepared: 'Ready for you to submit',
  approved: 'Submitting',
  submitting: 'Submitting',
  submitted: 'Submitted',
  needs_you: 'Needs you',
  submitted_by_you: 'You applied',
  submitted_by_agent: 'Agent applied',
  skipped: 'Skipped',
};
// The same, for an auto-apply job.
const AUTO_STATUS = { ...STATUS, queued: 'Pending', prepared: 'Approval needed' };
// A job with a filled application to approve (whoever filled it) is shown
// the auto-apply way too.
const reviewed = (item) => isAuto(item) || !!item.hasSummary;
// The apply agent ("pc") or Muse filling a queued job (their claim on it).
const FILLER = { pc: 'The apply agent on your computer', muse: 'Muse' };
const filling = (item) => item.status === 'queued' && !isAuto(item) && !!FILLER[item.fillingBy];
const label = (item) => (filling(item) ? 'Filling' : ((reviewed(item) ? AUTO_STATUS : STATUS)[item.status] ?? item.status));
const DONE = ['submitted', 'submitted_by_you', 'submitted_by_agent', 'skipped'];

// Which group a job is in: what it needs from you now.
function stateOf(item) {
  if (DONE.includes(item.status)) return 'done';
  if (reviewed(item) && item.status === 'prepared') return 'approval';
  if (item.status === 'needs_you') return 'needs';
  if (isAuto(item) && AUTO_ACTIVE.includes(item.status)) return 'working';
  if (['approved', 'submitting'].includes(item.status) || filling(item)) return 'working';
  return 'todo';
}
const GROUPS = [
  { key: 'approval', title: 'Waiting for your approval', tab: 'To approve', hint: 'Filled for you (by your browser, the apply agent or Muse). Read each one, change any answer, then press Submit to send it.' },
  { key: 'needs', title: 'Needs you', tab: 'Needs you', hint: 'Auto-apply or the apply agent stopped on these. Answer what it asks, or apply yourself.' },
  { key: 'working', title: 'In progress', tab: 'In progress', hint: 'Being filled, or being sent after your approval.' },
  { key: 'todo', title: 'To apply', tab: 'To apply', hint: 'Apply yourself, let Auto-apply fill it for your approval, or leave it to the apply agent.' },
];
const DONE_GROUP = { key: 'done', title: 'Done', tab: 'Done', hint: 'Applied, sent or skipped.' };
const TABS = [{ key: 'all', tab: 'All' }, ...GROUPS, DONE_GROUP];
// The tab in the address (`/queue?tab=needs`), so a reload keeps it.
const tabFromUrl = () => {
  const t = new URLSearchParams(window.location.search).get('tab');
  return TABS.some((x) => x.key === t) ? t : 'all';
};

export default function Queue() {
  return (
    <RequireAuth reason="Sign in to keep a list of jobs to apply to.">
      <QueuePage />
    </RequireAuth>
  );
}

function QueuePage() {
  const { data, isLoading, error } = usePrivateQuery(['queue'], '/api/me/queue', {
    // The page keeps itself current, without a reload: every few seconds
    // while something is being filled or sent; every 15 s while a job waits
    // for the apply agent, Muse or your browser to pick it up (it may start,
    // stop for you, or come back for approval at any moment); else every
    // minute. Only while the tab is open in front, and at once when you
    // come back to it.
    refetchInterval: (q) => {
      const items = q.state.data?.items || [];
      if (items.some((i) => stateOf(i) === 'working')) return 4000;
      if (items.some((i) => ['queued', 'approved'].includes(i.status))) return 15000;
      return 60000;
    },
    refetchOnWindowFocus: true,
  });
  const items = data?.items ?? [];
  const byState = Object.fromEntries([...GROUPS.map((g) => [g.key, []]), ['done', []]]);
  for (const item of items) byState[stateOf(item)].push(item);
  const open = items.length - byState.done.length;
  const autoWaiting = byState.working.some((i) => !filling(i));
  const [tab, setTab] = useState(tabFromUrl);
  const choose = (key) => {
    setTab(key);
    const url = new URL(window.location.href);
    if (key === 'all') url.searchParams.delete('tab');
    else url.searchParams.set('tab', key);
    window.history.replaceState(null, '', url.pathname + url.search);
  };
  const count = (key) => (key === 'all' ? items.length : byState[key].length);
  const group = (g, { fold = false } = {}) => {
    const list = (
      <ul className="qlist">
        {byState[g.key].map((item) => (
          <Item key={item.id} item={item} state={g.key} />
        ))}
      </ul>
    );
    const head = (
      <>
        <h3>
          {g.title} <span className="count">{byState[g.key].length}</span>
        </h3>
        <p className="muted small">{g.hint}</p>
      </>
    );
    return fold ? (
      <details key={g.key} className={`qgroup qgroup-${g.key}`}>
        <summary className="qgroup-head">{head}</summary>
        {list}
      </details>
    ) : (
      <section key={g.key} className={`qgroup qgroup-${g.key}`}>
        <header className="qgroup-head">{head}</header>
        {list}
      </section>
    );
  };
  // What a tab with nothing in it says.
  const EMPTY = {
    approval: 'Nothing waits for your approval. Jobs your browser fills with Auto-apply show up here.',
    needs: 'Nothing needs you right now.',
    working: 'Nothing is filling or sending a job right now.',
    todo: 'Nothing to apply to. Press “Add to queue” on any job on the board, or add a link above.',
    done: 'Nothing applied, sent or skipped yet.',
  };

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
      <AgentCard />
      {items.length > 0 && (
        <div className="qtabs" role="tablist" aria-label="Show jobs by what they need">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`qtab-${t.key}`}
              aria-selected={tab === t.key}
              aria-controls="qpanel"
              className={`qtab qtab-${t.key}${tab === t.key ? ' is-on' : ''}${count(t.key) ? '' : ' is-empty'}`}
              onClick={() => choose(t.key)}
            >
              {t.tab}
              <span className="qtab-count">{count(t.key)}</span>
            </button>
          ))}
        </div>
      )}
      {isLoading ? (
        <div className="skeleton skeleton-row" />
      ) : error ? (
        <p className="error">{error.message}</p>
      ) : items.length === 0 ? (
        <section className="card section">
          <p className="muted small">Nothing queued. Press “Add to queue” or “Auto-apply” on any job on the board, or add one from the Telegram bot or a link above.</p>
        </section>
      ) : (
        <div id="qpanel" role="tabpanel" aria-labelledby={`qtab-${tab}`}>
          {tab === 'all' ? (
            <>
              {open === 0 && <p className="muted small qempty">Nothing left to do: everything is applied, sent or skipped.</p>}
              {GROUPS.filter((g) => byState[g.key].length).map((g) => group(g))}
              {byState.done.length > 0 && group(DONE_GROUP, { fold: true })}
            </>
          ) : byState[tab].length ? (
            group(tab === 'done' ? DONE_GROUP : GROUPS.find((g) => g.key === tab))
          ) : (
            <p className="muted small qempty">{EMPTY[tab]}</p>
          )}
        </div>
      )}
    </>
  );
}

// Points to the Auto-apply page, where the apply agent is set up.
function AgentCard() {
  return (
    <section className="card section">
      <h3>The apply agent, for every other site</h3>
      <p className="muted small">
        Auto-apply in this browser takes the jobs on Greenhouse, Lever, Ashby and the other systems it&rsquo;s ready for. Every
        other job waits for the agent on your computer or Muse if enabled. You review the filled application
        and press Submit here before any of them can send it.
      </p>
      <Link className="btn btn-small" to="/auto-apply">
        Set up the apply agent
      </Link>
    </section>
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

// Any job's link: from the board or from anywhere else. Links on a system
// auto-apply is ready for go to auto-apply as soon as they're added.
function AddForm() {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const add = useMutation({
    mutationFn: () => api('/api/me/queue', { method: 'POST', body: { url: url.trim() } }),
    onSuccess: () => {
      if (autoApplySupported(url.trim())) wakeExtension();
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
          placeholder="Paste any job’s link"
          aria-label="Job link"
        />
        <button className="btn btn-small" disabled={add.isPending}>Add</button>
      </form>
      <p className="small muted">
        Links on Greenhouse, Lever, Ashby, Gem, Workable, Rippling, Pinpoint, Recruitee and BambooHR can be auto-applied in this
        browser as soon as you add them (you approve each one here before it's sent); every other link goes to the apply agent. Never through LinkedIn, Indeed or Glassdoor.
      </p>
      {add.error && <p className="error">{add.error.message}</p>}
    </section>
  );
}

// Shown while an auto-apply job waits for a browser that can do it.
function AutoApplyHint() {
  const { installed, ready } = useAutoApplyReady();
  const reachable = useExtensionReachable();
  if (ready && reachable === 'no')
    return (
      <section className="card section qnotice">
        <p className="small">
          The extension was updated or reloaded, so it can’t hear this page any more, and your pending jobs wait.{' '}
          <button type="button" className="link-button" onClick={() => window.location.reload()}>
            Reload this page
          </button>{' '}
          to reconnect it.
        </p>
      </section>
    );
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

function WaitingForAgent({ item }) {
  const workday = item.autoSystem === 'Workday';
  const setting = usePrivateQuery(['workday-muse'], '/api/me/workday-muse', { enabled: workday });
  const museOnly = workday && setting.data?.on;
  return (
    <p className="qcard-note">
      {museOnly
        ? 'Waiting for Muse. Your Workday setting keeps the PC agent from picking up this job.'
        : 'Waiting for the apply agent or Muse. No one has claimed this job yet.'}{' '}
      <Link to="/auto-apply">{museOnly ? 'Check Muse setup' : 'Check agent setup'}</Link>
    </p>
  );
}

// One job: a card whose edge colour says what it needs from you, the
// company and title as its heading, and its main action first.
function Item({ item, state }) {
  const qc = useQueryClient();
  const [showSummary, setShowSummary] = useState(false);
  const auto = useStartAutoApply();
  const { ready } = useAutoApplyReady();
  const autoItem = isAuto(item);
  const working = state === 'working';
  const done = state === 'done';
  const approval = state === 'approval' && item.hasSummary;
  const set = useMutation({
    mutationFn: (status) => api(`/api/me/queue/${item.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['queue'] }),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/me/queue/${item.id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['queue'] }),
  });
  const href = webHref(item.applyUrl);
  // Retry: an auto-apply job that stopped. Others go back to auto-apply by being queued again.
  const canAuto = autoItem && autoApplySupported(item.applyUrl) && ['needs_you', 'skipped'].includes(item.status);
  const fillable = href && ready && autoApplySupported(item.applyUrl) && !working && !done;
  const failed = set.error || remove.error || auto.error;
  const via = item.addedVia !== 'you' && item.addedVia !== 'web' ? ` from ${item.addedVia}` : '';
  // Minutes since it was queued (or last moved), for "Taking a while?".
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!(autoItem && item.status === 'queued')) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [autoItem, item.status]);
  const waited = Math.floor((now - new Date(item.updatedAt).getTime()) / 60_000);
  // Stop: auto-apply leaves this job (its window closes); Retry starts it again.
  const stop = useMutation({
    mutationFn: () =>
      api(`/api/me/queue/${item.id}`, {
        method: 'PATCH',
        body: { status: 'needs_you', note: 'You stopped auto-apply here. Press Retry to start it again, or apply yourself.' },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['queue'] });
      wakeExtension();
    },
  });
  const error = failed || stop.error;

  const openButton = fillable ? (
    <button
      className={`btn btn-small${state === 'todo' ? ' btn-primary' : ' btn-ghost'}`}
      title="Opens the application in a new tab, filled from your profile and the answers you gave here. You check it and submit it yourself."
      onClick={() => openAndFill(item.id)}
    >
      Open and fill
    </button>
  ) : (
    href && (
      <a className={`btn btn-small${state === 'todo' ? ' btn-primary' : ' btn-ghost'}`} href={href} target="_blank" rel="noopener noreferrer">
        {autoItem ? 'Open' : 'Open the job'}
      </a>
    )
  );

  return (
    <li className={`qcard qcard-${state}`}>
      <div className="qcard-head">
        <div className="qcard-titles">
          <div className="qcard-company">
            {item.company}
            {autoItem && (
              <span
                className="qcard-system"
                title={item.autoSystem ? undefined : 'A site auto-apply doesn’t know: it goes carefully, and asks you more often.'}
              >
                {' · '}
                {item.autoSystem || 'unknown site'}
              </span>
            )}
          </div>
          <h4 className="qcard-title">{item.title}</h4>
        </div>
        <span className={`pill queue-${item.status}${autoItem ? ' queue-auto' : ''}`}>{label(item)}</span>
      </div>

      <div className="qcard-meta">
        {autoItem && <span className="qcard-tag">Auto-apply</span>}
        {!autoItem && !item.forAutoApply && !done && (
          <span className="qcard-tag" title="Auto-apply isn’t ready for this site, so the apply agent (or Muse) takes it.">
            Apply agent
          </span>
        )}
        <span>
          Added {formatDate(item.createdAt)}
          {via}
        </span>
        {autoItem && !done && <ResumeChoice item={item} editable={!working} />}
      </div>

      {item.status === 'queued' && !autoItem && !item.forAutoApply && !filling(item) && <WaitingForAgent item={item} />}
      {working && (
        <p className="qcard-status">
          <span className="qcard-dot" aria-hidden="true" />
          {filling(item)
            ? `${FILLER[item.fillingBy]} is filling it. It stops before the final Submit.`
            : item.status === 'queued'
            ? 'Waiting for your browser to open it.'
            : item.status === 'filling'
              ? 'Your browser is filling it in a separate window. Nothing is sent until you approve it here.'
              : autoItem
                ? 'Your browser is sending the application you approved.'
                : item.status === 'approved'
                  ? 'Approved. Waiting for the apply agent or Muse to send your reviewed answers.'
                  : 'Being sent: filled again with exactly what you approved, checked, then submitted.'}
        </p>
      )}
      {item.status === 'queued' && autoItem && waited > 3 && (
        <p className="qcard-note">
          Taking a while ({waited} minutes)? Your browser needs the extension with “Run auto-apply in this browser” on.{' '}
          <button type="button" className="link-button" onClick={() => wakeExtension()}>
            Check now
          </button>
        </p>
      )}
      {item.note && <p className={`qcard-note${state === 'needs' ? ' qcard-note-warn' : ''}`}>{autoItem ? item.note : noteText(item.note)}</p>}
      {state === 'needs' && !autoItem && <NeedsForm item={item} />}
      {error && <p className="error">{error.message}</p>}
      {state === 'needs' && autoItem && item.hasSummary && <MissingAnswers item={item} />}
      {(approval ? showSummary : showSummary && item.hasSummary) && (
        <div className="qcard-detail">
          <AutoSummary item={item} />
        </div>
      )}

      <div className="qcard-actions">
        <div className="qcard-buttons">
          {approval && (
            <button className="btn btn-small btn-primary" onClick={() => setShowSummary((v) => !v)} aria-expanded={showSummary}>
              {showSummary ? 'Hide the application' : 'Review and submit'}
            </button>
          )}
          {state === 'todo' && openButton}
          {canAuto && (
            <button
              className="btn btn-small btn-ghost"
              disabled={auto.isPending}
              onClick={() => auto.mutate({ id: item.id })}
              title="Fills it again, keeping the AI answers from the last fill"
            >
              Retry
            </button>
          )}
          {state !== 'todo' && openButton}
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
          {autoItem && ['queued', 'filling'].includes(item.status) && (
            <button
              className="btn btn-small btn-ghost"
              disabled={stop.isPending}
              onClick={() => stop.mutate()}
              title="Stops auto-apply on this job and closes its window. Nothing has been sent."
            >
              Stop
            </button>
          )}
          {autoItem && item.status === 'submitting' && (
            <span className="muted small" title="The application may already be on its way: wait for the result.">
              Being sent: can’t stop now
            </span>
          )}
          {autoItem && item.status === 'approved' && (
            <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('prepared')} title="Before your browser starts sending it">
              Don’t send
            </button>
          )}
          {!approval && item.hasSummary && !working && (
            <button className="btn btn-small btn-ghost" onClick={() => setShowSummary((v) => !v)} aria-expanded={showSummary}>
              {showSummary ? 'Hide what was filled' : 'What was filled'}
            </button>
          )}
          {state === 'needs' && !autoItem && (
            <button
              className="btn btn-small"
              disabled={set.isPending}
              onClick={() => set.mutate('queued')}
              title="Back to the apply agent, once you’ve answered what it asked"
            >
              Try again
            </button>
          )}
          {!working && !done && (
            <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('submitted_by_you')}>
              I applied
            </button>
          )}
          {!working && !done && (
            <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('skipped')}>
              Skip
            </button>
          )}
          {['skipped', 'submitted_by_you', 'submitted_by_agent'].includes(item.status) && (
            <button className="btn btn-small btn-ghost" disabled={set.isPending} onClick={() => set.mutate('queued')}>
              Back to the queue
            </button>
          )}
        </div>
        {!working && (
          <button className="btn btn-small btn-danger qcard-remove" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Remove
          </button>
        )}
      </div>
    </li>
  );
}
