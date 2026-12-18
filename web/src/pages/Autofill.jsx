import { useEffect, useState } from 'react';
import { formatBytes, usePrivateQuery } from '../account.js';
import RequireAuth from '../components/RequireAuth.jsx';
import WorkdayLogin from '../components/WorkdayLogin.jsx';
import { Link } from '../router.jsx';
import { Tokens } from './Settings.jsx';
import { newerVersion, useInstalledExtension } from '../extension.js';

// Getting the autofill extension: download, load it in developer mode,
// connect it with a token. The zip is built from extension/ on every deploy
// (web/scripts/pack-extension.mjs), so it always matches the site.

const ZIP = '/downloads/job-board-extension.zip';

export default function Autofill() {
  return (
    <RequireAuth reason="Sign in to set up the autofill extension: it fills job applications from your profile and resumes.">
      <AutofillPage />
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

function useBuildInfo() {
  const [info, setInfo] = useState(undefined);
  useEffect(() => {
    fetch('/downloads/extension.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);
  return info;
}

// Which version this browser runs, next to the one this site ships.
function UpdateStatus({ latest }) {
  const have = useInstalledExtension();
  useEffect(() => {
    if (window.location.hash === '#updating') document.getElementById('updating')?.scrollIntoView({ block: 'start' });
  }, []);
  if (!latest) return null;
  if (!have)
    return <p className="muted small">The current version is {latest}. (Versions before 1.24.1 don't tell this page which one you have.)</p>;
  if (newerVersion(latest, have))
    return (
      <p>
        <strong>
          You have {have}; {latest} is out.
        </strong>{' '}
        Run the command below.
      </p>
    );
  return <p className="muted small">You're on {have}, the current version.</p>;
}

function browserName() {
  const ua = navigator.userAgent;
  if (navigator.brave) return 'brave';
  if (/Edg\//.test(ua)) return 'edge';
  return 'chrome';
}

function AutofillPage() {
  const info = useBuildInfo();
  const resumes = usePrivateQuery(['resumes'], '/api/me/resumes');
  const profile = usePrivateQuery(['profile'], '/api/me/profile');
  const browser = browserName();
  const extensionsUrl = `${browser}://extensions`;
  const origin = window.location.origin;
  const updateWindows = `irm ${origin}/update-extension.ps1 | iex`;
  const updateMac = `curl -fsSL ${origin}/update-extension.sh | bash`;
  const hasResume = resumes.data?.resumes?.length > 0;
  const hasProfile = (profile.data?.version ?? 0) > 0;

  const welcome = new URLSearchParams(window.location.search).has('welcome');
  const folder = info?.folder || 'job-board-extension';
  return (
    <>
      {welcome && (
        <div className="card welcome">
          <h2>You're set up. One last step</h2>
          <p>
            Install the extension (about 2 minutes) and job forms fill themselves. Or <Link to="/">browse jobs</Link> first.
          </p>
        </div>
      )}
      <div className="page-head">
        <h2>Autofill extension</h2>
        <p className="muted">
          Fills job applications from your profile and resumes. You review and submit; with Auto-apply it submits only what
          you approved on the Queue page.
        </p>
      </div>

      <section className="card section">
        <h3>Before you start</h3>
        <ul className="checklist">
          <li className={hasResume ? 'done' : ''}>
            {hasResume ? '✓' : '○'} <Link to="/resumes">Upload a resume</Link>
            {hasResume ? ` (${resumes.data.resumes.length})` : ''}
          </li>
          <li className={hasProfile ? 'done' : ''}>
            {hasProfile ? '✓' : '○'} <Link to="/profile">Fill in your profile</Link>
          </li>
        </ul>
      </section>

      <ol className="steps">
        <li className="card">
          <h3>Download and unzip</h3>
          {info === undefined ? (
            <div className="skeleton skeleton-row" />
          ) : info ? (
            <>
              <a className="btn" href={ZIP} download>
                Download extension (.zip)
              </a>
              <p className="muted small">
                Version {info.version} · {formatBytes(info.bytes)} · Chrome, Brave, Edge or Arc
              </p>
            </>
          ) : (
            <p className="notice">The download isn't available on this server build yet.</p>
          )}
          <p>
            Unzip it and keep the <code>{folder}</code> folder somewhere permanent, like Documents.
          </p>
        </li>

        <li className="card">
          <h3>Load it in your browser</h3>
          <ol className="substeps">
            <li>
              Open this in the address bar:
              <div className="copy-row">
                <code>{extensionsUrl}</code>
                <Copy value={extensionsUrl} />
              </div>
            </li>
            <li>
              Turn on <strong>Developer mode</strong> (top right).
            </li>
            <li>
              Click <strong>Load unpacked</strong> and pick the <code>{folder}</code> folder.
            </li>
          </ol>
        </li>

        <li className="card">
          <h3>Connect it</h3>
          <ol className="substeps">
            <li>
              Click the extension's icon and paste this site's address:
              <div className="copy-row">
                <code>{origin}</code>
                <Copy value={origin} />
              </div>
            </li>
            <li>
              Create a token below, paste it in, and click <strong>Connect</strong>.
            </li>
          </ol>
        </li>
      </ol>

      <Tokens />

      <WorkdayLogin />

      <section className="card section">
        <h3>How to use it</h3>
        <ol className="substeps">
          <li>Open a job's application form.</li>
          <li>
            Click <strong>Autofill</strong> on the page, pick a resume, then <strong>Fill this page</strong>. (Other
            sites: use the extension's icon.)
          </li>
          <li>
            Read anything under <strong>AI drafts</strong>: open questions ("Why do you want to work here?") drafted by
            Google Gemini from the job and your resume. Edit them, or press Redraft.
          </li>
          <li>
            Answer anything under <strong>Needs you</strong> and submit. Afterwards it offers to save your new answers.
          </li>
        </ol>
        <p className="muted">
          AI drafts never answer work authorization, sponsorship, EEO, pay or date questions, and the extension never
          submits for you. (To have Claude work through your queue and submit full matches, see{' '}
          <Link to="/auto-apply">Auto-apply</Link>.) Turn them off in the extension's settings; see <Link to="/privacy">Privacy</Link> for
          what is sent.
        </p>
      </section>

      <section className="card section" id="updating">
        <h3>Updating</h3>
        <UpdateStatus latest={info?.version} />
        <p>
          When a new version is out, the extension says so (a notification, <strong>NEW</strong> on its icon, and a
          banner on this site). Run one command; your settings stay.
        </p>
        <p className="muted small">Windows (PowerShell):</p>
        <div className="copy-row">
          <code>{updateWindows}</code>
          <Copy value={updateWindows} />
        </div>
        <p className="muted small">Mac (Terminal):</p>
        <div className="copy-row">
          <code>{updateMac}</code>
          <Copy value={updateMac} />
        </div>
        <p className="muted small">
          A copy loaded straight from a git checkout of this project is left alone: run <code>git pull</code> there and
          it reloads itself.
        </p>
      </section>

      <section className="card section">
        <h3>Help grow the board (optional)</h3>
        <p>
          Tick <strong>Share job listings I browse</strong> in the extension to add the public jobs you see to this board.
          Never forms, sign-ins or anything you type.
        </p>
      </section>

    </>
  );
}
