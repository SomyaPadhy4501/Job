import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, usePrivateQuery } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import ModePicker from '../components/ModePicker.jsx';
import { MODES } from '../latex/tailor.js';
import { Link } from '../router.jsx';
import { kindOf, retireKeys } from '../connections.js';
import { agentInstallCommand, osName, pasteInto, useInstalledExtension } from '../extension.js';

// Auto-apply, kept as short as the Autofill page. Greenhouse-type jobs are the
// extension's, in this browser: nothing to set up. Every other site is the
// apply agent on the user's computer: "Set up the agent" makes its two keys
// and hands out one command (public/install-agent.*) that installs and starts
// it. Muse (computer off) and how it works are folded away.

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
function AgentSetup() {
  const [accounts, setAccounts] = useState(true);
  const [headless, setHeadless] = useState(true);
  const [tailor, setTailor] = useState('off');
  const command = agentInstallCommand({ accounts, tailor, headless });
  return (
    <section className="card section">
      <h3>Every other site</h3>
      <p className="muted small">Workday, Oracle, company sites and more, by the apply agent on your computer.</p>
      <p className="muted small">Paste into {pasteInto()}:</p>
      <div className="copy-row">
        <code>{command}</code>
        <Copy value={command} />
      </div>
      <p className="muted small">
        It opens this page to connect, installs the agent and starts it, now and whenever you sign in. Needs{' '}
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

// Muse (Meta's agent, with a browser on a cloud computer of its own) works
// the queue while this computer is off, through the board's MCP server
// (/api/mcp, crates/api/src/muse.rs). It fills, the user approves on the
// Queue page, then it sends exactly what was approved.
function musePrompt(url, token) {
  return [
    'Connect this MCP server and save it as a skill named "Job Board apply queue":',
    `- Address: ${url}`,
    '- Transport: streamable HTTP (JSON-RPC 2.0 over POST, one JSON answer per request)',
    `- Header: Authorization: Bearer ${token || 'PASTE-YOUR-MUSE-TOKEN-HERE'}`,
    '',
    'Then check my apply queue with it every hour, and whenever I ask. Follow the instructions the server',
    'gives when you connect and with each job. Never press the final Submit until the board gives you',
    'the job back as approved (task "submit"); then send exactly the approved values.',
    'When a job site asks you to sign in or create an account, do it yourself without asking me: get my',
    'job-site email and password with get_site_login, and emailed codes or verification links with',
    'get_email_code. Never sign in with Google, Apple, Microsoft or LinkedIn, and never solve a CAPTCHA:',
    'report the job back to the board instead.',
  ].join('\n');
}

// Workday applications to Muse instead of the agent on this computer
// (/api/me/workday-muse, migration 026).
function WorkdayToMuse() {
  const qc = useQueryClient();
  const setting = usePrivateQuery(['workday-muse'], '/api/me/workday-muse');
  const change = useMutation({
    mutationFn: (on) => api('/api/me/workday-muse', { method: 'PUT', body: { on } }),
    onSuccess: (d) => qc.setQueryData(['workday-muse'], d),
  });
  const on = !!setting.data?.on;
  return (
    <div className="workday-muse">
      <label className="check-row">
        <input type="checkbox" checked={on} disabled={setting.isLoading || change.isPending} onChange={(e) => change.mutate(e.target.checked)} />{' '}
        Send Workday jobs to Muse, even while my computer is on
      </label>
      {on && setting.data?.museSeen && (
        <p className="muted small">Muse last checked {new Date(setting.data.museSeen).toLocaleString()}.</p>
      )}
      {change.error && <p className="error">{change.error.message}</p>}
    </div>
  );
}

function MuseSetup() {
  const qc = useQueryClient();
  const [made, setMade] = useState(null);
  const create = useMutation({
    // One Muse at a time: a new key turns the old one off.
    mutationFn: async () => {
      const d = await api('/api/me/muse-tokens', { method: 'POST', body: { label: 'Muse' } });
      await retireKeys((t) => kindOf(t) === 'muse', d.info.id);
      return d;
    },
    onSuccess: setMade,
    onSettled: () => qc.invalidateQueries({ queryKey: ['tokens'] }),
  });
  const prompt = made && musePrompt(made.mcpUrl || `${window.location.origin}/api/mcp`, made.token);
  return (
    <details className="card section">
      <summary>
        <strong>When your computer is off: Muse</strong>
      </summary>
      <p className="muted small">
        Muse, Meta’s AI agent, works your queue from the cloud. You still approve everything. What it gets goes to
        Meta (<Link to="/privacy">Privacy</Link>).
      </p>
      {prompt ? (
        <>
          <p className="muted small">Send Muse this message:</p>
          <pre className="code-block">{prompt}</pre>
          <Copy value={prompt} label="Copy message" />
        </>
      ) : (
        <button className="btn btn-small" disabled={create.isPending} onClick={() => create.mutate()}>
          {create.isPending ? 'Connecting…' : 'Connect Muse'}
        </button>
      )}
      <ReauthNotice error={create.error} onDone={() => create.reset()} />
      {create.error && create.error.code !== 'reauth' && <p className="error">{create.error.message}</p>}
      <WorkdayToMuse />
    </details>
  );
}

function AutoApplyPage() {
  const resumes = usePrivateQuery(['resumes'], '/api/me/resumes');
  const profile = usePrivateQuery(['profile'], '/api/me/profile');
  const have = useInstalledExtension();
  const [pair] = useState(() => new URLSearchParams(window.location.search).get('pair'));
  const folder = osName() === 'windows' ? '$PWD\\mcp.js' : '$PWD/mcp.js';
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

      <AgentSetup />

      <MuseSetup />

      <details className="card section">
        <summary>
          <strong>How it works</strong>
        </summary>
        <ol className="substeps">
          <li>New jobs in your queue are picked up within a few minutes.</li>
          <li>Every page is filled. Submit is never pressed.</li>
          <li>
            You read it on the <Link to="/queue">Queue</Link> page, change any answer and approve.
          </li>
          <li>It’s filled again with exactly what you approved, checked, then sent.</li>
        </ol>
        <p className="muted small">
          Questions only you can answer wait under Needs you, and in Telegram if it’s linked on{' '}
          <Link to="/alerts">Alerts</Link>. You’re responsible for what’s sent in your name. To stop the agent, disconnect
          it in <Link to="/settings">Settings</Link>. Claude Code, optional: in Downloads/job-board-agent run{' '}
          <code>claude mcp add --scope user jobboard-agent -- node "{folder}"</code>.
        </p>
      </details>
    </>
  );
}
