import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, formatBytes, usePrivateQuery } from '../account.js';
import RequireAuth, { ReauthNotice } from '../components/RequireAuth.jsx';
import { Link } from '../router.jsx';

// Setting up the apply agent (agent/, an MCP server for Claude Code): what it
// does, the steps to run it on your own computer, the rules it follows before
// it submits anything, and how to stop it. The zip is built from agent/ on
// every deploy (web/scripts/pack-extension.mjs), like the extension's.

const ZIP = '/downloads/job-board-agent.zip';

export default function AutoApply() {
  return (
    <RequireAuth reason="Sign in to set up the apply agent: Claude works through your apply queue for you.">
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

function configJson(origin, token) {
  return JSON.stringify(
    {
      portalUrl: origin,
      agentToken: token || 'PASTE-YOUR-AGENT-TOKEN-HERE',
      mode: 'dry_run',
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

function AutoApplyPage() {
  const info = useAgentBuild();
  const resumes = usePrivateQuery(['resumes'], '/api/me/resumes');
  const profile = usePrivateQuery(['profile'], '/api/me/profile');
  const [token, setToken] = useState('');
  const [mac, setMac] = useState(isMac);
  const origin = window.location.origin;
  const hasResume = resumes.data?.resumes?.length > 0;
  const hasProfile = (profile.data?.version ?? 0) > 0;
  const json = configJson(origin, token);
  const folder = info?.folder || 'job-board-agent';
  const register = `claude mcp add --scope user jobboard-agent -- node "$PWD${mac ? '/' : '\\'}mcp.js"`;
  const configPath = mac ? '~/.jobboard-agent/config.json' : '%USERPROFILE%\\.jobboard-agent\\config.json';

  return (
    <>
      <div className="page-head">
        <h2>Auto-apply with Claude</h2>
        <p className="muted">
          Claude Code works through your <Link to="/queue">apply queue</Link>. It scores each job against your resumes,
          fills the form with the autofill extension in a browser window of its own, and submits only the applications
          that are a full match with nothing for you to check. Everything else is left filled in its tab for you.
        </p>
      </div>

      <section className="card section">
        <h3>What it does with each job</h3>
        <ol className="substeps">
          <li>
            <strong>Scores it.</strong> It gets this site's resume match, then Claude reads the job description against
            your resume itself.
          </li>
          <li>
            <strong>Fills it.</strong> The autofill extension fills the form from your profile and saved answers, the
            same as pressing Fill. AI drafts are off.
          </li>
          <li>
            <strong>Decides.</strong> When every rule below holds, it's ready to submit. Otherwise it marks the job{' '}
            <em>Ready for you to submit</em> or <em>Needs you</em> on the Queue page, with a note saying why.
          </li>
          <li>
            <strong>Asks you.</strong> Before it submits anything, Claude lists those jobs in the chat and waits for your
            yes. It starts in <strong>dry run</strong>, where it only says "would submit" and never presses Submit.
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
            ○ <Link to="/autofill">Download the autofill extension</Link> and keep its <code>job-board-extension</code>{' '}
            folder, for example in Documents.
          </li>
          <li>
            ○ Install{' '}
            <a href="https://nodejs.org" target="_blank" rel="noopener noreferrer">
              Node.js
            </a>{' '}
            20 or newer, and{' '}
            <a href="https://claude.com/claude-code" target="_blank" rel="noopener noreferrer">
              Claude Code
            </a>{' '}
            (signed in).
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
              side by side. The agent finds the extension there.
            </li>
            <li>
              Open {mac ? 'Terminal' : 'PowerShell'} in the <code>{folder}</code> folder and run these two commands. The
              second one downloads the agent's own browser, about 150 MB.
              <Command value="npm install" />
              <Command value="npm run setup" />
            </li>
          </ol>
        </li>

        <li className="card">
          <h3>Save its settings</h3>
          <p>
            Run this in {mac ? 'Terminal' : 'PowerShell'}. It writes <code>{configPath}</code>
            {token ? ' with your token filled in.' : '. Create the token in step 1 first, or replace the placeholder by hand.'}
          </p>
          <pre className="code-block">{json}</pre>
          <div className="copy-row">
            <Copy value={saveCommand(mac, json)} label={`Copy ${mac ? 'Terminal' : 'PowerShell'} command`} />
            <Copy value={json} label="Copy JSON only" />
          </div>
          <p className="muted small">
            <code>mode</code> stays <code>dry_run</code> until you change it (step 6). <code>minScore</code> is the resume
            score a job needs, out of 100. <code>maxSubmitsPerRun</code> caps one run. This site also allows at most 10
            agent submissions a day.
          </p>
        </li>

        <li className="card">
          <h3>Add it to Claude Code</h3>
          <p>
            Still in the <code>{folder}</code> folder, run:
          </p>
          <Command value={register} />
          <p className="muted small">Then start (or restart) Claude Code.</p>
        </li>

        <li className="card">
          <h3>Set up its browser window, once</h3>
          <ol className="substeps">
            <li>
              In Claude Code, say: <Command value="Run agent_status with start_browser true" />A browser window opens with
              the extension loaded. This is the agent's window, apart from your normal browser.
            </li>
            <li>
              In that window, click the extension's icon. Paste this site's address and an autofill token from the{' '}
              <Link to="/autofill">Autofill page</Link>, then click <strong>Connect</strong>.
            </li>
            <li>Sign in to any job sites you use (Workday, company portals). The window remembers them.</li>
            <li>Ask Claude to run agent_status again. It should say the extension is connected.</li>
          </ol>
        </li>

        <li className="card">
          <h3>Run it</h3>
          <ol className="substeps">
            <li>
              Add jobs to your <Link to="/queue">queue</Link> from the board, or ask Claude to find some ("find new grad
              backend jobs that sponsor and queue the best five").
            </li>
            <li>
              In Claude Code, pick the prompt <code>/mcp__jobboard-agent__apply_from_queue</code>, or just say "work my
              apply queue". Leave the browser window open while it works. Each job takes a minute or two.
            </li>
            <li>At the end it shows a table: company, role, score, its verdict and what happened.</li>
            <li>
              After a few dry runs whose decisions you agree with, change <code>"mode": "dry_run"</code> to{' '}
              <code>"mode": "submit"</code> in <code>{configPath}</code> and restart Claude Code. It still asks you
              before each run that submits.
            </li>
          </ol>
        </li>
      </ol>

      <section className="card section">
        <h3>When it submits by itself</h3>
        <p>Only when all of these hold. Any one missing, and the job is left for you:</p>
        <ul className="substeps">
          <li>Your best resume scores at least the minimum (75), and Claude's own read is "strong", with no concerns.</li>
          <li>Nothing about sponsorship, citizenship, clearance or years of experience is flagged for the job.</li>
          <li>It's a Greenhouse, Lever or Ashby form on a single page, with one Submit button.</li>
          <li>Every required field was filled from your profile or saved answers, and your resume is attached.</li>
          <li>No answer was written by AI or typed by Claude, and nothing needs your own judgement (acknowledgements, custom questions).</li>
          <li>There's no CAPTCHA, password or sign-up box. It never solves CAPTCHAs or creates accounts.</li>
          <li>It's under the daily limit, and you said yes to this run in the chat.</li>
        </ul>
        <p className="muted small">
          After pressing Submit it waits for the employer's confirmation. If none comes, the job moves to Needs you with
          what it saw.
        </p>
      </section>

      <section className="card section">
        <h3>What you'll see on the Queue page</h3>
        <ul className="substeps">
          <li>
            <strong>Ready for you to submit:</strong> filled in the agent's window. Read it, then submit it yourself.
            In dry run, the note says when it would have submitted.
          </li>
          <li>
            <strong>Needs you:</strong> something only you can answer, or a CAPTCHA. The note says what.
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
            To stop submitting, set <code>"mode": "dry_run"</code>. To stop it entirely, revoke the "Apply agent" token
            in <Link to="/settings">Settings</Link>, or run <code>claude mcp remove jobboard-agent</code>.
          </li>
          <li>
            The job description and your matched resume's text go to Claude Code on your computer, and so to Claude as
            part of your conversation. Your form answers stay in the browser window.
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
