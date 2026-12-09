import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatBytes, usePrivateQuery } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import ModePicker from '../components/ModePicker.jsx';
import { MODES } from '../latex/tailor.js';
import { Link } from '../router.jsx';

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

function configJson(origin, token, accounts, tailor) {
  return JSON.stringify(
    {
      portalUrl: origin,
      agentToken: token || 'PASTE-YOUR-AGENT-TOKEN-HERE',
      mode: 'dry_run',
      accounts,
      tailor,
      minScore: 75,
      maxSubmitsPerRun: 5,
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

function AgentToken({ onToken }) {
  const qc = useQueryClient();
  const [fresh, setFresh] = useState(null);
  const create = useMutation({
    mutationFn: () => api('/api/me/agent-tokens', { method: 'POST', body: { label: 'Apply agent' } }),
    onSuccess: (d) => {
      setFresh(d.token);
      onToken(d.token);
      qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  return (
    <>
      {fresh ? (
        <div className="token-once">
          <p>
            <strong>Your agent token.</strong> It's shown only once, and it's already filled into the command in step 3.
          </p>
          <code>{fresh}</code>
          <Copy value={fresh} />
        </div>
      ) : (
        <button className="btn" disabled={create.isPending} onClick={() => create.mutate()}>
          {create.isPending ? 'Creating…' : 'Create agent token'}
        </button>
      )}
      <ReauthNotice error={create.error} onDone={() => create.reset()} />
      {create.error && create.error.code !== 'reauth' && <p className="error">{create.error.message}</p>}
    </>
  );
}

// Muse (Meta's agent, which has a browser on a cloud computer of its own)
// works the queue while this computer is off, through the board's MCP server
// (/api/mcp, crates/api/src/muse.rs). It fills only; the user submits.
function musePrompt(url, token) {
  return [
    'Connect this MCP server and save it as a skill named "Job Board apply queue":',
    `- Address: ${url}`,
    '- Transport: streamable HTTP (JSON-RPC 2.0 over POST, one JSON answer per request)',
    `- Header: Authorization: Bearer ${token || 'PASTE-YOUR-MUSE-TOKEN-HERE'}`,
    '',
    'Then check my apply queue with it every hour, and whenever I ask. Follow the instructions the server',
    'gives when you connect and with each job. Fill applications only: never press the final Submit.',
    'For job-site sign-ins use the job-site email and password I saved with you. Never sign in with',
    'Google, Apple, Microsoft or LinkedIn, and never solve a CAPTCHA: report the job back to the board instead.',
  ].join('\n');
}

function MuseSetup() {
  const qc = useQueryClient();
  const [made, setMade] = useState(null);
  const create = useMutation({
    mutationFn: () => api('/api/me/muse-tokens', { method: 'POST', body: { label: 'Muse' } }),
    onSuccess: (d) => {
      setMade(d);
      qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  const url = made?.mcpUrl || `${window.location.origin}/api/mcp`;
  const prompt = musePrompt(url, made?.token);
  return (
    <section className="card section">
      <h3>When your computer is off: Muse</h3>
      <p>
        Muse, Meta's AI agent, has a browser on a cloud computer of its own, so it keeps going when your computer is
        off or asleep. Connect it to this board and it takes over the queue whenever the agent on your computer hasn't
        checked in for a few minutes. Never both on one job: the job is held for whichever one started it.
      </p>
      <ul className="substeps">
        <li>
          <strong>It only fills.</strong> Muse leaves each application at its final page as <em>Ready for you to
          submit</em>, or as <em>Needs you</em> with its questions, and you hear about it on Telegram. It can't mark
          anything submitted.
        </li>
        <li>
          <strong>It never gets your profile.</strong> It sends the labels on the page and gets back values for those
          fields only, from your profile and saved answers. What you haven't answered on the board stays empty.
        </li>
        <li>
          <strong>Save your job-site email and password in Muse</strong> (it keeps logins in its own secure storage),
          so it can sign in to job sites. The extension's copy stays on your computer.
        </li>
      </ul>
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
        computer, so expect more CAPTCHAs than on your own. To cut Muse off, revoke the "Muse" token in{' '}
        <Link to="/settings">Settings</Link>.
      </p>
    </section>
  );
}

function AutoApplyPage() {
  const info = useAgentBuild();
  const resumes = usePrivateQuery(['resumes'], '/api/me/resumes');
  const profile = usePrivateQuery(['profile'], '/api/me/profile');
  const [token, setToken] = useState('');
  const [mac, setMac] = useState(isMac);
  const [accounts, setAccounts] = useState(true);
  const [tailor, setTailor] = useState('off');
  const origin = window.location.origin;
  const hasResume = resumes.data?.resumes?.length > 0;
  const hasProfile = (profile.data?.version ?? 0) > 0;
  const json = configJson(origin, token, accounts, tailor);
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
          extension in a browser window of its own, and submits the ones that are a full match with nothing for you to
          check. It tells you on Telegram what it submitted, what's waiting for your Submit, and which questions need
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
            <strong>Fills every page.</strong> The extension fills each page from your profile and saved answers, and the
            agent moves on with Next or Save and Continue, up to the page with Submit.
          </li>
          <li>
            <strong>Decides.</strong> When every rule below holds, it submits (once you've switched dry run off).
            Otherwise the job is marked <em>Ready for you to submit</em> or <em>Needs you</em>, with a note saying why.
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
          <h3>Create an agent token</h3>
          <p>
            The token lets the agent read your queue and match scores, and mark jobs. It can't read your profile, answers
            or resume files. It expires on its own, and you can revoke it in <Link to="/settings">Settings</Link>.
          </p>
          <AgentToken onToken={setToken} />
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
          <p>
            Run this in {shell}. It writes <code>{configPath}</code>
            {token ? ' with your token filled in.' : '. Create the token in step 1 first, or replace the placeholder by hand.'}
          </p>
          <pre className="code-block">{json}</pre>
          <div className="copy-row">
            <Copy value={saveCommand(mac, json)} label={`Copy ${shell} command`} />
            <Copy value={json} label="Copy JSON only" />
          </div>
          <p className="muted small">
            <code>mode</code> stays <code>dry_run</code> until you change it (step 6). <code>minScore</code> is the resume
            score a job needs, out of 100. <code>maxSubmitsPerRun</code> caps one pass. This site also allows at most 10
            agent submissions a day.
          </p>
        </li>

        <li className="card">
          <h3>Start it, and connect its browser once</h3>
          <ol className="substeps">
            <li>
              In the <code>{folder}</code> folder run:
              <Command value="npm run watch" />
              It keeps running and checks your queue every 2 minutes. When there's work, a browser window opens with the
              extension loaded. That's the agent's window, apart from your normal browser.
            </li>
            <li>
              The first time, it tells you (here in the terminal and on Telegram) that the extension isn't connected. In
              that window, open the extension's side panel and paste an autofill token from the{' '}
              <Link to="/autofill">Autofill page</Link>. The window remembers it.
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
            <code>npm run watch</code> first: one of them drives the agent's browser at a time.
          </p>
        </li>

        <li className="card">
          <h3>Let it submit</h3>
          <p>
            After a few dry runs whose decisions you agree with, change <code>"mode": "dry_run"</code> to{' '}
            <code>"mode": "submit"</code> in <code>{configPath}</code> and start <code>npm run watch</code> again. From
            then on, jobs that pass every rule are submitted without asking. (In Claude Code, Claude still asks you
            first.)
          </p>
        </li>
      </ol>

      <MuseSetup />

      <section className="card section">
        <h3>When it submits by itself</h3>
        <p>Only when all of these hold. Any one missing, and the job is left for you:</p>
        <ul className="substeps">
          <li>Your best resume scores at least the minimum (75) in this site's resume match.</li>
          <li>Nothing about sponsorship, citizenship, clearance or years of experience is flagged for the job.</li>
          <li>
            It's a Greenhouse, Lever, Ashby, Workday, SmartRecruiters or Workable application, and the agent went through
            every page itself, up to one Submit button.
          </li>
          <li>Every required field was filled from your profile or saved answers, and your resume is attached.</li>
          <li>No answer was written by AI or typed by hand, and nothing needs your own judgement (acknowledgements, custom questions).</li>
          <li>There's no CAPTCHA. It never solves one.</li>
          <li>It's under the daily limit, and <code>mode</code> is <code>submit</code>.</li>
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
            <strong>Ready for you to submit:</strong> filled in the agent's window and left open there. Check it, then
            submit it yourself. In dry run, the note says when it would have submitted.
          </li>
          <li>
            <strong>Needs you:</strong> a question only you can answer, a CAPTCHA, a sign-in it couldn't do, or a closed
            posting. The note says what. Answer the questions in Telegram, or press <strong>Try again</strong> on the
            Queue page after adding the answers yourself.
          </li>
          <li>
            <strong>Agent applied:</strong> it submitted the application and the employer confirmed it.
          </li>
        </ul>
      </section>

      <section className="card section">
        <h3>Stopping it, and what it sends</h3>
        <ul className="substeps">
          <li>
            To stop submitting, set <code>"mode": "dry_run"</code>. To stop it, press Ctrl+C in its window (and{' '}
            <code>npm run startup:off</code>). To cut it off entirely, revoke the "Apply agent" token in{' '}
            <Link to="/settings">Settings</Link>.
          </li>
          <li>
            It sends this site each job's outcome, a short note and the labels of the questions it couldn't answer.
            Those also go to your Telegram chat. Your answers and form contents stay in the browser window and your
            account. Your passwords never leave the extension.
          </li>
          <li>
            With Claude Code, Claude sees those one-line results and the answers you give it in the chat.
          </li>
          <li>
            Some employers don't want automated applications. You're responsible for what's sent in your name, so read
            the dry-run results first. See <Link to="/privacy">Privacy</Link>.
          </li>
        </ul>
      </section>
    </>
  );
}
