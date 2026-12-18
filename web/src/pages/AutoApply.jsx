import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatBytes, usePrivateQuery } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import ModePicker from '../components/ModePicker.jsx';
import { MODES } from '../latex/tailor.js';
import { Link } from '../router.jsx';
import { AGENT_BROWSER, kindOf, retireKeys } from '../connections.js';

// Setting up the apply agent (agent/): a runner on your own computer that
// works your apply queue by itself and reports on Telegram, plus optional
// tools for Claude Code. What it does, the steps, the rules it follows before
// it submits anything, and how to stop it. The zip is built from agent/ on
// every deploy (web/scripts/pack-extension.mjs), like the extension's.

const ZIP = '/downloads/job-board-agent.zip';

export default function AutoApply() {
  return (
    <RequireAuth reason="Sign in to set up the apply agent: it works through your apply queue for you.">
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

function Command({ value }) {
  return (
    <div className="copy-row">
      <code>{value}</code>
      <Copy value={value} />
    </div>
  );
}

function useAgentBuild() {
  const [info, setInfo] = useState(undefined);
  useEffect(() => {
    fetch('/downloads/agent.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);
  return info;
}

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// "tailor" in the agent's config (agent/lib/tailor.js).
const TAILOR_CHOICES = [
  {
    key: 'off',
    label: 'No tailoring',
    tip: 'Every application gets your best-matching resume exactly as it is. Nothing is rewritten.',
  },
  {
    key: 'ask',
    label: 'Ask me',
    tip: 'For a company without a tailored resume, the agent stops before filling and asks you (Queue page and Telegram), with a link to tailor one in Honest or Aggressive. Press Try again after; without one, it applies with your resume as it is.',
  },
  ...['honest', 'aggressive'].map((key) => ({
    key,
    label: MODES[key].label,
    tip: `${MODES[key].tip} The agent tailors it by itself before filling, once per company, and saves only what passes the truth check.`,
  })),
];

function configJson(origin, keys, accounts, tailor) {
  return JSON.stringify(
    {
      portalUrl: origin,
      agentToken: keys?.agent || 'PRESS-CONNECT-THE-AGENT-FIRST',
      extensionToken: keys?.extension || 'PRESS-CONNECT-THE-AGENT-FIRST',
      accounts,
      drafts: true,
      tailor,
    },
    null,
    2
  );
}

// The one command that writes config.json, for the user's system.
function saveCommand(mac, json) {
  if (mac) return `mkdir -p ~/.jobboard-agent && cat > ~/.jobboard-agent/config.json <<'EOF'\n${json}\nEOF`;
  const oneLine = JSON.stringify(JSON.parse(json));
  return `New-Item -ItemType Directory -Force "$env:USERPROFILE\\.jobboard-agent" | Out-Null; Set-Content -Encoding utf8 "$env:USERPROFILE\\.jobboard-agent\\config.json" '${oneLine}'`;
}

// One click makes both keys the agent needs: its own (queue and statuses
// only, scope `agent`) and one for the extension in its browser (an autofill
// key named AGENT_BROWSER), which the agent connects by itself. They go
// straight into the settings command in step 3, never shown on their own.
// The agent's older keys are turned off, so setting it up again never piles
// them up.
function ConnectAgent({ onKeys, made }) {
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: async () => {
      const agent = await api('/api/me/agent-tokens', { method: 'POST', body: { label: 'Apply agent' } });
      const extension = await api('/api/me/tokens', { method: 'POST', body: { label: AGENT_BROWSER } });
      await retireKeys((t) => kindOf(t) === 'agent', agent.info.id);
      await retireKeys((t) => kindOf(t) === 'autofill' && t.label === AGENT_BROWSER, extension.info.id);
      return { agent: agent.token, extension: extension.token };
    },
    onSuccess: onKeys,
    onSettled: () => qc.invalidateQueries({ queryKey: ['tokens'] }),
  });
  return (
    <>
      {made ? (
        <p>
          <strong>✓ Keys made.</strong> They’re filled into the command in step 3; run it, then start the agent.
          (Pressing again makes new ones and turns these off.)
        </p>
      ) : null}
      <button className={made ? 'btn btn-small btn-ghost' : 'btn'} disabled={create.isPending} onClick={() => create.mutate()}>
        {create.isPending ? 'Connecting…' : made ? 'Make new keys' : 'Connect the agent'}
      </button>
      <ReauthNotice error={create.error} onDone={() => create.mutate()} />
      {create.error && create.error.code !== 'reauth' && <p className="error">{create.error.message}</p>}
    </>
  );
}

// Muse (Meta's agent, which has a browser on a cloud computer of its own)
// works the queue while this computer is off, through the board's MCP server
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
// (/api/me/workday-muse, migration 026): it takes them even while the
// computer is on, and the computer's agent leaves them alone.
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
      <label className="field check">
        <input
          type="checkbox"
          checked={on}
          disabled={setting.isLoading || change.isPending}
          onChange={(e) => change.mutate(e.target.checked)}
        />
        <span>
          <strong>Workday jobs go to Muse</strong>, even while your computer is on. The agent on your computer leaves
          them alone and does every other job. An application it already filled and you approved is still sent by it.
        </span>
      </label>
      {on && setting.data && !setting.data.museSeen && (
        <p className="muted small">Muse hasn't connected yet: create a token and send Muse the message below.</p>
      )}
      {on && setting.data?.museSeen && (
        <p className="muted small">Muse last checked the queue {new Date(setting.data.museSeen).toLocaleString()}.</p>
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
  const url = made?.mcpUrl || `${window.location.origin}/api/mcp`;
  const prompt = musePrompt(url, made?.token);
  return (
    <section className="card section">
      <h3>When your computer is off: Muse</h3>
      <p>
        Muse, Meta's AI agent, has a browser on a cloud computer of its own, so it keeps going when your computer is
        off or asleep. Connect it to this board and it takes over the queue whenever the agent on your computer hasn't
        checked in for a few minutes, and your Workday jobs at any time if you choose so below. Never both on one job:
        the job is held for whichever one started it.
      </p>
      <ul className="substeps">
        <li>
          <strong>Nothing is sent before you approve it.</strong> Muse fills each application, and the whole of it comes
          to the <Link to="/queue">Queue</Link> page (<em>Approval needed</em>), or <em>Needs you</em> with its
          questions. You read it, change any answer and approve; only then does Muse send exactly that.
        </li>
        <li>
          <strong>It never gets your profile.</strong> It sends the labels on the page and gets back values for those
          fields only, from your profile and saved answers. What you haven't answered on the board stays empty.
        </li>
        <li>
          <strong>It signs in by itself.</strong> When a job site asks, it uses the job-site email and password you
          saved on the <Link to="/autofill">Autofill</Link> page to sign in, or to create the account, and gets the
          emailed code or verification link from your connected Gmail. Never Google or LinkedIn sign-in, never a
          CAPTCHA.
        </li>
      </ul>
      <WorkdayToMuse />
      <ol className="substeps">
        <li>
          {made ? (
            <div className="token-once">
              <p>
                <strong>Your Muse token.</strong> It's shown only once, and it's already in the message below.
              </p>
              <code>{made.token}</code>
              <Copy value={made.token} />
            </div>
          ) : (
            <button className="btn" disabled={create.isPending} onClick={() => create.mutate()}>
              {create.isPending ? 'Creating…' : 'Create a Muse token'}
            </button>
          )}
          <ReauthNotice error={create.error} onDone={() => create.reset()} />
          {create.error && create.error.code !== 'reauth' && <p className="error">{create.error.message}</p>}
        </li>
        <li>
          Send Muse this message (in the Muse app or at muse.ai):
          <pre className="code-block">{prompt}</pre>
          <Copy value={prompt} label="Copy message" />
        </li>
        <li>
          Queue a job while your computer is off and ask Muse to check the queue. It should say it took the job, and
          the job's note on the <Link to="/queue">Queue</Link> page starts with "Muse:" when it's done.
        </li>
      </ol>
      <p className="muted small">
        What Muse gets goes to Meta's servers, under Meta's terms: each queued job, the values for the fields it asks
        about, and your resume file for that job (through a link that works for 15 minutes). Job sites see a cloud
        computer, so expect more CAPTCHAs than on your own. To cut Muse off, disconnect it in{' '}
        <Link to="/settings">Settings</Link>.
      </p>
    </section>
  );
}

function AutoApplyPage() {
  const info = useAgentBuild();
  const resumes = usePrivateQuery(['resumes'], '/api/me/resumes');
  const profile = usePrivateQuery(['profile'], '/api/me/profile');
  const [keys, setKeys] = useState(null);
  const [mac, setMac] = useState(isMac);
  const [accounts, setAccounts] = useState(true);
  const [tailor, setTailor] = useState('off');
  const origin = window.location.origin;
  const hasResume = resumes.data?.resumes?.length > 0;
  const hasProfile = (profile.data?.version ?? 0) > 0;
  const json = configJson(origin, keys, accounts, tailor);
  const folder = info?.folder || 'job-board-agent';
  const register = `claude mcp add --scope user jobboard-agent -- node "$PWD${mac ? '/' : '\\'}mcp.js"`;
  const configPath = mac ? '~/.jobboard-agent/config.json' : '%USERPROFILE%\\.jobboard-agent\\config.json';
  const shell = mac ? 'Terminal' : 'PowerShell';

  return (
    <>
      <div className="page-head">
        <h2>Auto-apply</h2>
        <p className="muted">
          Put jobs in your <Link to="/queue">apply queue</Link>, here or with the <strong>Queue</strong> button in
          Telegram. The apply agent on your computer picks them up by itself, fills each application with the autofill
          extension in a browser window of its own, and waits for you to review it and press Submit on the Queue page.
          It tells you on Telegram what it submitted, what's waiting for your Submit, and which questions need
          you. Answer them right there and it carries on.
        </p>
      </div>

      <section className="card section">
        <h3>What it does with each job</h3>
        <ol className="substeps">
          <li>
            <strong>Picks it up.</strong> Every couple of minutes it looks at your queue. Anything new gets started, with
            no Claude and no chat needed.
          </li>
          <li>
            <strong>Gets to the form.</strong> It opens the application, not just the posting: Workday's Apply Manually,
            a careers page's Apply button, a form that opens in a new tab. When the site asks you to sign in, the
            extension signs in or creates the account with your job-site login (if you allow it). Emailed codes and
            verify links come from Gmail.
          </li>
          <li>
            <strong>Fills every page.</strong> The extension fills each page from your profile and saved answers (the AI
            drafts answers to open questions), and the agent moves on with Next or Save and Continue, up to the page with
            Submit. It never presses Submit there.
          </li>
          <li>
            <strong>Waits for you.</strong> The whole application goes to the <Link to="/queue">Queue page</Link> as{' '}
            <em>Approval needed</em>: every answer, the AI's marked. Change any answer, then press <strong>Submit</strong>.
            The agent fills it again with exactly that, checks every field page by page, and only then sends it.
          </li>
          <li>
            <strong>Tells you on Telegram.</strong> One message per job. For <em>Needs you</em> it lists the questions,
            each with an <strong>Answer</strong> button: your reply is saved to your answers, and the job goes back in the
            queue to be filled again.
          </li>
        </ol>
      </section>

      <section className="card section">
        <h3>Before you start</h3>
        <ul className="checklist">
          <li className={hasResume ? 'done' : ''}>
            {hasResume ? '✓' : '○'} <Link to="/resumes">Upload a resume</Link>
            {hasResume ? ` (${resumes.data.resumes.length})` : ''}
          </li>
          <li className={hasProfile ? 'done' : ''}>
            {hasProfile ? '✓' : '○'} <Link to="/profile">Fill in your profile</Link>, including work authorization and
            sponsorship. The agent never guesses those.
          </li>
          <li>
            ○ <Link to="/alerts">Link Telegram</Link> (Alerts page) for the agent's messages, and connect Gmail there for
            emailed codes.
          </li>
          <li>
            ○ On the <Link to="/autofill">Autofill page</Link>, save your job-site email and password (Workday accounts).
            Use one password just for job sites. The agent signs in and creates accounts with it.
          </li>
          <li>
            ○ <Link to="/autofill">Download the autofill extension</Link> and keep its <code>job-board-extension</code>{' '}
            folder, for example in Documents.
          </li>
          <li>
            ○ Install{' '}
            <a href="https://nodejs.org" target="_blank" rel="noopener noreferrer">
              Node.js
            </a>{' '}
            20 or newer. Claude Code is optional.
          </li>
        </ul>
        <div className="seg" role="group" aria-label="Your computer">
          <button type="button" className={`btn btn-small ${mac ? 'btn-ghost' : ''}`} onClick={() => setMac(false)}>
            Windows
          </button>
          <button type="button" className={`btn btn-small ${mac ? '' : 'btn-ghost'}`} onClick={() => setMac(true)}>
            Mac
          </button>
        </div>
      </section>

      <ol className="steps">
        <li className="card">
          <h3>Connect the agent</h3>
          <p>
            One click connects the agent and its browser. The agent itself can only read your queue and match scores and
            mark jobs; the extension in its browser fills forms from your profile, as in yours. See or disconnect them in{' '}
            <Link to="/settings">Settings</Link>.
          </p>
          <ConnectAgent onKeys={setKeys} made={!!keys} />
        </li>

        <li className="card">
          <h3>Download the agent and install it</h3>
          {info === undefined ? (
            <div className="skeleton skeleton-row" />
          ) : info ? (
            <>
              <a className="btn" href={ZIP} download>
                Download agent (.zip)
              </a>
              <p className="muted small">
                Version {info.version} · {formatBytes(info.bytes)}
              </p>
            </>
          ) : (
            <p className="notice">The download isn't available on this server build yet.</p>
          )}
          <ol className="substeps">
            <li>
              Unzip it <strong>into the same folder as</strong> <code>job-board-extension</code>, so both folders sit
              side by side. The agent finds the extension there, also when the extension's folder sits one level deeper.
            </li>
            <li>
              Open {shell} in the <code>{folder}</code> folder and run these two commands. The second one downloads the
              agent's own browser, about 150 MB.
              <Command value="npm install" />
              <Command value="npm run setup" />
            </li>
          </ol>
        </li>

        <li className="card">
          <h3>Save its settings</h3>
          <label className="check-row">
            <input type="checkbox" checked={accounts} onChange={(e) => setAccounts(e.target.checked)} /> Let it sign in
            and create accounts on job sites with my job-site login
          </label>
          <p className="muted small">
            Workday, iCIMS, Oracle and many company sites need an account before the form. With this on, the extension
            signs in, or creates the account when there's none (ticking only the box the site requires), and fills the
            emailed code. It never uses Apple ID, Google, Microsoft or LinkedIn sign-in, never solves a CAPTCHA, and stops
            after a failed sign-in. Off: those jobs come back to you as Needs you.
          </p>
          <div className="tailor-setting">
            <span>Tailor my resume for each company:</span>
            <ModePicker label="Tailoring" options={TAILOR_CHOICES} value={tailor} onChange={setTailor} />
          </div>
          <p className="muted small">
            {TAILOR_CHOICES.find((c) => c.key === tailor)?.tip} One tailored resume per company: every role there gets the
            same one. Your work never changes in either mode.
          </p>
          <p className="muted small">
            Tailored resumes stay on your computer, never on this site’s server. The agent reads and writes them in
            Documents/Tailored resumes (or the folder named by <code>tailoredFolder</code> in config.json); pick the same
            folder on the Resumes page so the ones you make there are used too.
          </p>
          <p>
            Run this in {shell}. It writes <code>{configPath}</code>
            {keys ? ' with both keys filled in.' : '. Press Connect the agent in step 1 first: it fills in the keys.'}
          </p>
          <pre className="code-block">{json}</pre>
          <div className="copy-row">
            <Copy value={saveCommand(mac, json)} label={`Copy ${shell} command`} />
            <Copy value={json} label="Copy JSON only" />
          </div>
          <p className="muted small">
            <code>drafts</code>: the AI answers open questions, marked for you to read and change before anything is sent
            (<code>false</code> leaves them for you). Nothing is ever sent before you approve it on the Queue page.
          </p>
        </li>

        <li className="card">
          <h3>Start it</h3>
          <ol className="substeps">
            <li>
              In the <code>{folder}</code> folder run:
              <Command value="npm run watch" />
              It keeps running and checks your queue every 2 minutes. When there's work, a browser window opens with the
              extension loaded. That's the agent's window, apart from your normal browser.
            </li>
            <li>
              Its browser connects by itself with the key from step 3: nothing to paste there. (An agent older than 1.6.0
              asks you to: update it from the download above.)
            </li>
            <li>
              To start it whenever you sign in to your computer, run <code>npm run startup:on</code> once (
              <code>npm run startup:off</code> undoes it).
            </li>
          </ol>
        </li>

        <li className="card">
          <h3>Optional: talk to it in Claude Code</h3>
          <p>
            You don't need Claude for the queue. If you'd rather answer its questions in a chat, add it to Claude Code
            from the <code>{folder}</code> folder:
          </p>
          <Command value={register} />
          <p className="muted small">
            Then say "work my apply queue". Claude gets one line per job back, not pages of text. Stop{' '}
            <code>npm run watch</code> first: one of them drives the agent's browser at a time. Claude can't approve for
            you: applications still wait for your Submit on the Queue page.
          </p>
        </li>
      </ol>

      <MuseSetup />

      <section className="card section">
        <h3>When it sends an application</h3>
        <p>Only after you approve it on the Queue page, and only exactly what you approved:</p>
        <ul className="substeps">
          <li>It opens the application again and types every answer you approved, your changes included.</li>
          <li>
            The extension checks every field on every page against what you approved. A changed form, a new required
            question or a CAPTCHA stops it: nothing is sent, and the job comes back to you.
          </li>
          <li>Only then does it press Next on each page, and Submit on the last.</li>
        </ul>
        <p className="muted small">
          After pressing Submit it waits for the employer's confirmation, and fills an emailed security code if one is
          asked for. If no confirmation comes, the job moves to Needs you with what it saw.
        </p>
      </section>

      <section className="card section">
        <h3>What you'll see on the Queue page and in Telegram</h3>
        <ul className="substeps">
          <li>
            <strong>Approval needed:</strong> the whole application, filled. Read it, change any answer, press Submit.
          </li>
          <li>
            <strong>Needs you:</strong> a question only you can answer, a CAPTCHA, a sign-in it couldn't do, or a closed
            posting. The note says what. Answer the questions in Telegram, or press <strong>Try again</strong> on the
            Queue page after adding the answers yourself.
          </li>
          <li>
            <strong>Submitted:</strong> it sent the application you approved and the employer confirmed it.
          </li>
        </ul>
      </section>

      <section className="card section">
        <h3>Stopping it, and what it sends</h3>
        <ul className="substeps">
          <li>
            Nothing is sent unless you approve it. To stop it, press Ctrl+C in its window (and{' '}
            <code>npm run startup:off</code>). To cut it off entirely, disconnect it in{' '}
            <Link to="/settings">Settings</Link>.
          </li>
          <li>
            It sends this site each job's outcome, a short note, the labels of the questions it couldn't answer, and
            the filled application for you to approve (stored encrypted with your account). Outcomes also go to your
            Telegram chat. Your passwords never leave the extension.
          </li>
          <li>
            With Claude Code, Claude sees those one-line results and the answers you give it in the chat.
          </li>
          <li>
            Some employers don't want automated applications. You're responsible for what's sent in your name, so read
            each application before you approve it. See <Link to="/privacy">Privacy</Link>.
          </li>
        </ul>
      </section>
    </>
  );
}
