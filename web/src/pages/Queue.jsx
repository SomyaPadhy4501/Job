import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, formatDate, usePrivateQuery } from '../account.js';
import { parseTailorTag, tailorHref } from '../apply-choice.js';
import { companyKey } from '../latex/tailor.js';
import { extensionInstalled, extensionPut, listAll, locate, storeFor } from '../tailored-local.js';
import { LocalResumePreview } from '../components/ResumePreview.jsx';
import NeedsForm, { formFor, noteText } from '../components/NeedsForm.jsx';
import RequireAuth from '../components/RequireAuth.jsx';
import { webHref } from '../safe-url.js';
import { Link } from '../router.jsx';
import { agentLine, agentStatus } from '../agent-status.js';
import { useLatestAgent } from '../extension.js';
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
  useQueueWithResume,
  useStartAutoApply,
  wakeExtension,
} from '../components/AutoApply.jsx';

// The apply queue: jobs the user means to apply to. Jobs arrive from the
// board's "Auto-apply" button, the Telegram bot (/apply) or a pasted link. You submit an application yourself, or, with
// Auto-apply, your browser fills it, you read all of it here and press
// Submit, and only then does your browser send it, exactly as you read it.
//
// Auto-apply takes the jobs on the systems it's ready for (Greenhouse, Lever,
// Ashby…). Every other job is the apply agent's (agent/, on your computer).
// Whoever fills it, the whole application waits here for your approval
// ("Approval needed"): you change any answer and press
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
// The apply agent ("pc") filling a queued job (its claim on it).
const FILLER = { pc: 'The apply agent on your computer' };
const filling = (item) => item.status === 'queued' && !isAuto(item) && !!FILLER[item.fillingBy];
const label = (item) => (filling(item) ? 'Filling' : ((reviewed(item) ? AUTO_STATUS : STATUS)[item.status] ?? item.status));
const DONE = ['submitted', 'submitted_by_you', 'submitted_by_agent', 'skipped'];

// A job tailoring a resume in the background (stored as needs_you so neither
// filler touches it before you approve, shown under In progress while running).
const tailorWorking = (item) => !DONE.includes(item.status) && parseTailorTag(item.note)?.state === 'working';

// Which group a job is in: what it needs from you now.
function stateOf(item) {
  if (DONE.includes(item.status)) return 'done';
  if (reviewed(item) && item.status === 'prepared') return 'approval';
  if (tailorWorking(item)) return 'working';
  if (item.status === 'needs_you') return 'needs';
  if (isAuto(item) && AUTO_ACTIVE.includes(item.status)) return 'working';
  if (['approved', 'submitting'].includes(item.status) || filling(item)) return 'working';
  return 'todo';
}
const GROUPS = [
  { key: 'approval', title: 'Waiting for your approval', tab: 'To approve', hint: 'Filled for you (by your browser or the apply agent). Read each one, change any answer, then press Submit to send it.' },
  { key: 'needs', title: 'Needs you', tab: 'Needs you', hint: 'Auto-apply, tailoring or the apply agent stopped on these. Review the resume, answer what it asks, or apply yourself.' },
  { key: 'working', title: 'In progress', tab: 'In progress', hint: 'Tailoring a resume, being filled, or being sent after your approval.' },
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
    // for the apply agent or your browser to pick it up (it may start,
    // stop for you, or come back for approval at any moment); else every
    // minute. Only while the tab is open in front, and at once when you
    // come back to it.
    refetchInterval: (q) => {
      const items = q.state.data?.items || [];
      if (items.some((i) => stateOf(i) === 'working' || parseTailorTag(i.note)?.state === 'working')) return 4000;
      if (items.some((i) => ['queued', 'approved'].includes(i.status))) return 15000;
      return 60000;
    },
    refetchOnWindowFocus: true,
  });
  const items = data?.items ?? [];
  const byState = Object.fromEntries([...GROUPS.map((g) => [g.key, []]), ['done', []]]);
  for (const item of items) byState[stateOf(item)].push(item);
  const open = items.length - byState.done.length;
  const autoWaiting = byState.working.some((i) => !filling(i) && !tailorWorking(i));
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
    working: 'Nothing is tailoring, filling or sending a job right now.',
    todo: 'Nothing to apply to. Press “Auto-apply” on any job on the board, or add a link above.',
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
      <AgentCard agent={data?.agent} />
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
          <p className="muted small">Nothing queued. Press “Auto-apply” on any job on the board, or add one from the Telegram bot or a link above.</p>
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

// Points to the Auto-apply page, where the apply agent is set up, and says
// whether the agent is on: a job waiting for a stopped agent never reads as
// one in progress (src/agent-status.js).
function AgentCard({ agent }) {
  const latest = useLatestAgent()?.version || null;
  const status = agentStatus(agent);
  const line = agentLine(status, { latest });
  return (
    <section className="card section">
      <h3>The apply agent, for every other site</h3>
      {line && <p className={status.state === 'off' ? 'notice small' : 'small'}>{line}</p>}
      <p className="muted small">
        Auto-apply in this browser takes the jobs on Greenhouse, Lever, Ashby and the other systems it&rsquo;s ready for. Every
        other job waits for the apply agent. You review the filled application and press Submit
        here before either of them can send it.
      </p>
      <Link className="btn btn-small" to="/auto-apply">
        {status.state === 'never' ? 'Set up the apply agent' : 'Apply agent settings'}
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

function WaitingForAgent() {
  return (
    <p className="qcard-note">
      Waiting for the apply agent. It hasn&rsquo;t picked up this job yet. <Link to="/auto-apply">Check agent setup</Link>
    </p>
  );
}

// What a job in progress is doing right now.
function workingText(item) {
  if (tailorWorking(item)) return 'Tailoring your resume in the background. It’ll move to Needs you once it’s ready to review.';
  if (filling(item)) return `${FILLER[item.fillingBy]} is filling it. It stops before the final Submit.`;
  if (item.status === 'queued') return 'Waiting for your browser to open it.';
  if (item.status === 'filling') return 'Your browser is filling it in a separate window. Nothing is sent until you approve it here.';
  if (isAuto(item)) return 'Your browser is sending the application you approved.';
  if (item.status === 'approved') return 'Approved. Waiting for the apply agent to send your reviewed answers.';
  return 'Being sent: filled again with exactly what you approved, checked, then submitted.';
}

// One job: a card whose edge colour says what it needs from you, the
// company and title as its heading, and its main action first.
function Item({ item, state }) {
  const qc = useQueryClient();
  const [showSummary, setShowSummary] = useState(false);
  const [showTailor, setShowTailor] = useState(false);
  const auto = useStartAutoApply();
  const { ready } = useAutoApplyReady();
  const autoItem = isAuto(item);
  const tailor = item.status === 'needs_you' || tailorWorking(item) ? parseTailorTag(item.note) : null;
  const isAutoHost = autoApplySupported(item.applyUrl);
  const queueWith = useQueueWithResume();
  const useNormal = useMutation({
    mutationFn: async () => {
      await queueWith.mutateAsync({
        job: { id: tailor?.jobId || item.jobId, applyUrl: item.applyUrl, title: item.title, company: item.company },
        item,
        resumeId: tailor?.from || item.resumeId || '',
        tailored: false,
      });
      if (!isAutoHost) {
        await api(`/api/me/queue/${item.id}`, { method: 'PATCH', body: { status: 'queued', note: '' } }).catch(() => {});
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['queue'] }),
  });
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
  const error = set.error || remove.error || auto.error || stop.error || useNormal.error;

  const openClass = `btn btn-small${state === 'todo' ? ' btn-primary' : ' btn-ghost'}`;
  const openButton = fillable ? (
    <button
      className={openClass}
      title="Opens the application in a new tab, filled from your profile and the answers you gave here. You check it and submit it yourself."
      onClick={() => openAndFill(item.id)}
    >
      Open and fill
    </button>
  ) : (
    href && (
      <a className={openClass} href={href} target="_blank" rel="noopener noreferrer">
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
          <h4 className="qcard-title">
            {tailor && tailor.state !== 'working' && (tailor.jobId || item.jobId) ? (
              <a
                href={tailorHref({ jobId: tailor.jobId || item.jobId, resumeId: tailor.from || item.resumeId || '', mode: tailor.mode, go: false, queueId: item.id, review: true })}
                className="link-button"
                style={{ font: 'inherit', color: 'inherit', textAlign: 'left', padding: 0, textDecoration: 'none' }}
              >
                {item.title}
              </a>
            ) : tailor ? (
              <button
                type="button"
                className="link-button"
                onClick={() => setShowTailor((v) => !v)}
                aria-expanded={showTailor}
                style={{ font: 'inherit', color: 'inherit', textAlign: 'left', padding: 0 }}
              >
                {item.title}
              </button>
            ) : (
              item.title
            )}
          </h4>
        </div>
        <span className={`pill queue-${tailor?.state === 'working' ? 'filling' : item.status}${autoItem ? ' queue-auto' : ''}`}>
          {tailor ? (tailor.state === 'working' ? 'Tailoring…' : tailor.state === 'ready' ? 'Review resume' : 'Tailoring paused') : label(item)}
        </span>
      </div>

      <div className="qcard-meta">
        {autoItem && !tailor && <span className="qcard-tag">Auto-apply</span>}
        {!autoItem && !item.forAutoApply && !tailor && !done && (
          <span className="qcard-tag" title="Auto-apply isn’t ready for this site, so the apply agent takes it.">
            Apply agent
          </span>
        )}
        <span>
          Added {formatDate(item.createdAt)}
          {via}
        </span>
        {/* The resume picked on the board's Auto-apply step; auto-apply's can be changed here. */}
        {(autoItem || item.resumeId || item.resumeTailored) && !done && <ResumeChoice item={item} editable={autoItem && !working} />}
      </div>

      {item.status === 'queued' && !autoItem && !item.forAutoApply && !filling(item) && <WaitingForAgent />}
      {working && (
        <p className="qcard-status">
          <span className="qcard-dot" aria-hidden="true" />
          {workingText(item)}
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
      {item.note && !tailorWorking(item) && (
        <p className={`qcard-note${state === 'needs' && tailor?.state !== 'working' ? ' qcard-note-warn' : ''}`}>{autoItem ? noteText(item.note) : noteText(item.note)}</p>
      )}
      {tailor && showTailor && <TailoredApproval item={item} tailor={tailor} onDone={() => setShowTailor(false)} />}
      {state === 'needs' && !autoItem && !tailor && <NeedsForm item={item} />}
      {error && <p className="error">{error.message}</p>}
      {state === 'needs' && autoItem && item.hasSummary && <MissingAnswers item={item} />}
      {showSummary && item.hasSummary && (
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
          {tailor && tailor.state === 'review' && (
            <button
              type="button"
              className="btn btn-small btn-primary"
              disabled={useNormal.isPending}
              onClick={() => useNormal.mutate()}
            >
              {useNormal.isPending ? 'Queueing…' : isAutoHost ? 'Auto-apply with normal resume' : 'Apply with normal resume'}
            </button>
          )}
          {tailor && tailor.state !== 'working' && (tailor.jobId || item.jobId) ? (
            <a
              className={`btn btn-small${tailor.state === 'ready' ? ' btn-primary' : ''}`}
              href={tailorHref({ jobId: tailor.jobId || item.jobId, resumeId: tailor.from || item.resumeId || '', mode: tailor.mode, go: false, queueId: item.id, review: true })}
            >
              {tailor.state === 'ready' ? 'Review tailored resume' : 'Try tailoring again'}
            </a>
          ) : (
            tailor && (
              <button
                className="btn btn-small"
                onClick={() => setShowTailor((v) => !v)}
                aria-expanded={showTailor}
              >
                {showTailor ? 'Hide tailoring status' : 'Tailoring status'}
              </button>
            )
          )}
          {tailor && tailor.state === 'ready' && (
            <button
              type="button"
              className="btn btn-small"
              disabled={useNormal.isPending}
              onClick={() => useNormal.mutate()}
            >
              {useNormal.isPending ? 'Queueing…' : isAutoHost ? 'Auto-apply with normal resume' : 'Apply with normal resume'}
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
          {autoItem && !tailor && ['queued', 'filling'].includes(item.status) && (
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
          {/* A sign-in stop goes back through its form, which sends your choice
              (sign in yourself, or try the saved login again); a bare Try again
              would only meet the agent's hold on that site again. */}
          {state === 'needs' && !autoItem && !tailor && !formFor(item).signIn && (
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

// Shown when a job parked under "Needs you" is waiting for you to preview
// and approve its background-tailored resume (kept on this computer only,
// R-J6). Opening the job expands this right inside the card.
function TailoredApproval({ item, tailor, onDone }) {
  const qc = useQueryClient();
  const queueWith = useQueueWithResume();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const localQ = useQuery({
    queryKey: ['tailored-local'],
    queryFn: async () => {
      const place = await locate();
      return { place, items: await listAll(place.stores) };
    },
    staleTime: 10_000,
    refetchInterval: tailor.state === 'working' ? 4000 : false,
  });
  const key = companyKey(item.company);
  const entry = (key && localQ.data?.items.find((e) => e.companyKey === key)) || null;
  const isAutoHost = autoApplySupported(item.applyUrl);
  const jobId = tailor.jobId || item.jobId;
  const editHref = jobId
    ? tailorHref({ jobId, resumeId: tailor.from || item.resumeId || '', mode: tailor.mode, go: false, queueId: item.id, review: true })
    : '';

  async function continueApply({ tailored }) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      if (tailored && entry && extensionInstalled()) {
        const store = storeFor(localQ.data.place.stores, entry);
        const bytes = new Uint8Array(await (await store.read(entry)).arrayBuffer());
        const put = await extensionPut(entry, bytes);
        if (!put.ok && isAutoHost)
          throw new Error('The extension didn’t take the tailored resume (update it to 1.30.0 or later), so auto-apply couldn’t attach it.');
      }
      await queueWith.mutateAsync({
        job: { id: jobId, applyUrl: item.applyUrl, title: item.title, company: item.company },
        item,
        resumeId: tailored ? (item.resumeId || entry?.baseResumeId || '') : (tailor.from || item.resumeId || ''),
        tailored,
      });
      // Clear the [tailor: ...] note once queued so the card reads cleanly.
      if (!isAutoHost) {
        await api(`/api/me/queue/${item.id}`, { method: 'PATCH', body: { status: 'queued', note: '' } }).catch(() => {});
      }
      qc.invalidateQueries({ queryKey: ['queue'] });
      onDone?.();
    } catch (err) {
      setError(err.message || 'Couldn’t continue with this job.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="qcard-detail">
      {tailor?.state === 'working' && (
        <p className="qcard-status">
          <span className="qcard-dot" aria-hidden="true" />
          Tailoring your resume in the background. Once it’s checked and compiled, this job moves to Needs you with its preview.
        </p>
      )}
      {entry ? (
        <div className="apply-flow-preview">
          <p className="small muted">
            <strong>{entry.title}</strong> · kept on this computer ({entry.where === 'folder' ? 'folder' : 'this browser'})
          </p>
          <LocalResumePreview entry={entry} read={() => storeFor(localQ.data.place.stores, entry).read(entry)} />
        </div>
      ) : tailor.state === 'ready' && !localQ.isLoading ? (
        <p className="warn small">
          The tailored PDF isn’t saved in this browser or folder. Open it in the LaTeX editor to save it again, or apply with your original resume.
        </p>
      ) : null}
      {error && <p className="error small">{error}</p>}
      <div className="row-actions" style={{ marginTop: 10 }}>
        {entry && tailor.state === 'ready' && (
          <button
            type="button"
            className="btn btn-small btn-primary"
            disabled={busy}
            onClick={() => continueApply({ tailored: true })}
          >
            {busy ? 'Queueing…' : isAutoHost ? 'Continue to auto-apply' : 'Continue to apply agent'}
          </button>
        )}
        {editHref && (
          <a className="btn btn-small" href={editHref}>
            {tailor.state === 'working' ? 'Open tailor tab' : 'Edit or request changes'}
          </a>
        )}
        <button
          type="button"
          className="btn btn-small btn-ghost"
          disabled={busy}
          onClick={() => continueApply({ tailored: false })}
        >
          Use original resume instead
        </button>
      </div>
    </div>
  );
}
