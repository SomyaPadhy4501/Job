import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, usePrivateQuery } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import ModePicker from '../components/ModePicker.jsx';
import { MODES } from '../latex/tailor.js';
import { Link } from '../router.jsx';
import { agentInstallCommand, pasteInto, useInstalledExtension, useLatestAgent } from '../extension.js';
import { agentLine, agentStatus } from '../agent-status.js';

// Auto-apply, kept as short as the Autofill page. Greenhouse-type jobs are the
// extension's, in this browser: nothing to set up. Every other site is the
// apply agent on the user's computer: "Set up the agent" makes its two keys
// and hands out one command (public/install-agent.*) that installs and starts
// it. How it works is folded away.

export default function AutoApply() {
  return (
    <RequireAuth reason="Sign in to set up auto-apply: jobs in your queue get filled for you.">
      <AutoApplyPage />
    </RequireAuth>
  );
}

function Copy({ value, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-small btn-ghost"
      onClick={() =>
        navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      {done ? 'Copied' : label}
    </button>
  );
}

// "tailor" in the agent's config (agent/lib/tailor.js).
const TAILOR_CHOICES = [
  { key: 'off', label: 'No tailoring', tip: 'Your best-matching resume, as it is.' },
  { key: 'ask', label: 'Ask me', tip: 'Stops once per company so you can tailor a resume first.' },
  ...['honest', 'aggressive'].map((key) => ({ key, label: MODES[key].label, tip: MODES[key].tip })),
];

// The install command carries no keys: the installer pairs with the board
// (crates/api/src/pairing.rs) and opens this page with ?pair=<code>, where
// PairApproval's Connect lets it collect the agent's two keys itself.
function AgentSetup({ agent }) {
  const [accounts, setAccounts] = useState(true);
  const [headless, setHeadless] = useState(true);
  const [tailor, setTailor] = useState('off');
  const command = agentInstallCommand({ accounts, tailor, headless });
  const latest = useLatestAgent()?.version || null;
  const status = agentStatus(agent);
  const line = agentLine(status, { latest });
  return (
    <section className="card section">
      <h3>Every other site</h3>
      <p className="muted small">Workday, Oracle, company sites and more, by the apply agent on your computer.</p>
      {line && <p className={status.state === 'off' ? 'notice small' : 'small'}>{line}</p>}
      <p className="muted small">Paste into {pasteInto()}:</p>
      <div className="copy-row">
        <code>{command}</code>
        <Copy value={command} />
      </div>
      <p className="muted small">
        It opens this page to connect, installs the agent and starts it, now and whenever you sign in. It updates itself
        automatically once a day when idle. Needs{' '}
        <a href="https://nodejs.org" target="_blank" rel="noopener noreferrer">
          Node.js
        </a>{' '}
        20 or newer.
      </p>
      <details>
        <summary className="muted small">Options</summary>
        <label className="check-row">
          <input type="checkbox" checked={accounts} onChange={(e) => setAccounts(e.target.checked)} /> Sign in to job sites
          for me, with the login saved on <Link to="/autofill">Autofill</Link>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={headless} onChange={(e) => setHeadless(e.target.checked)} /> No window: run in
          the background
        </label>
        <div className="tailor-setting">
          <span>Tailor my resume:</span>
          <ModePicker label="Tailoring" options={TAILOR_CHOICES} value={tailor} onChange={setTailor} />
        </div>
      </details>
    </section>
  );
}

// The installer opened this page with ?pair=<code>: one click lets it
// collect the agent's keys (POST /api/me/agent-pair). Needs a recent sign-in,
// like making keys. The code leaves the address once it's used.
function PairApproval({ code }) {
  const qc = useQueryClient();
  const approve = useMutation({
    mutationFn: () => api('/api/me/agent-pair', { method: 'POST', body: { code } }),
    onSuccess: () => {
      const u = new URL(window.location.href);
      u.searchParams.delete('pair');
      window.history.replaceState(null, '', u.pathname + u.search + u.hash);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['tokens'] }),
  });
  return (
    <section className="card section">
      <h3>Connect this computer?</h3>
      {approve.isSuccess ? (
        <p>✓ Connected. The installer carries on by itself.</p>
      ) : (
        <>
          <p className="muted small">
            Code <strong>{code}</strong>. Connect only if you just ran the install command on your computer.
          </p>
          <button className="btn" disabled={approve.isPending} onClick={() => approve.mutate()}>
            {approve.isPending ? 'Connecting…' : 'Connect'}
          </button>
        </>
      )}
      <ReauthNotice error={approve.error} onDone={() => approve.mutate()} />
      {approve.error && approve.error.code !== 'reauth' && <p className="error">{approve.error.message}</p>}
    </section>
  );
}

function AutoApplyPage() {
  const resumes = usePrivateQuery(['resumes'], '/api/me/resumes');
  const profile = usePrivateQuery(['profile'], '/api/me/profile');
  // The queue read says when the apply agent last checked.
  const queue = usePrivateQuery(['queue'], '/api/me/queue', { refetchInterval: 60000 });
  const have = useInstalledExtension();
  const [pair] = useState(() => new URLSearchParams(window.location.search).get('pair'));
  const missing = [
    resumes.data && !resumes.data.resumes?.length && <Link key="r" to="/resumes">upload a resume</Link>,
    profile.data && !(profile.data.version > 0) && <Link key="p" to="/profile">fill in your profile</Link>,
  ].filter(Boolean);
  return (
    <>
      <div className="page-head">
        <h2>Auto-apply</h2>
        <p className="muted">
          Jobs in your <Link to="/queue">queue</Link> are filled for you. Nothing is sent until you approve it.
        </p>
      </div>

      {pair && <PairApproval code={pair} />}

      {missing.length > 0 && (
        <p className="notice">First, {missing.reduce((acc, el, i) => (i ? [...acc, ' and ', el] : [el]), [])}.</p>
      )}

      <section className="card section">
        <h3>Greenhouse, Lever, Ashby and similar</h3>
        <p className="muted small">
          {have ? (
            '✓ Filled by the extension in this browser. Nothing to set up.'
          ) : (
            <>
              Filled by the extension in your browser. <Link to="/autofill">Install it</Link>.
            </>
          )}
        </p>
      </section>

      <AgentSetup agent={queue.data?.agent} />

      <details className="card section">
        <summary>
          <strong>How it works</strong>
        </summary>
        <ol className="substeps">
          <li>New jobs in your queue are picked up at the agent’s next check (shown above once it’s connected).</li>
          <li>Every page is filled. Submit is never pressed.</li>
          <li>
            You read it on the <Link to="/queue">Queue</Link> page, change any answer and approve.
          </li>
          <li>It’s filled again with exactly what you approved, checked, then sent.</li>
        </ol>
        <p className="muted small">
          Questions only you can answer wait under Needs you, and in Telegram if it’s linked on{' '}
          <Link to="/alerts">Alerts</Link>. You’re responsible for what’s sent in your name. To stop the agent, disconnect
          it in <Link to="/settings">Settings</Link>.
        </p>
      </details>
    </>
  );
}
