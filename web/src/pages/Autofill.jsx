import { useEffect, useState } from 'react';
import { usePrivateQuery } from '../account.js';
import RequireAuth from '../components/RequireAuth.jsx';
import WorkdayLogin from '../components/WorkdayLogin.jsx';
import { Link } from '../router.jsx';
import ConnectExtension from '../components/ConnectExtension.jsx';
import { installCommand, newerVersion, osName, pasteInto, updateCommand, useInstalledExtension } from '../extension.js';

// Getting the autofill extension: download, load it in developer mode, then
// one click connects it (components/ConnectExtension.jsx; no key to copy).
// Right after it's installed the extension opens this page with ?connect=1
// and it connects by itself. The zip is built from extension/ on every deploy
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

// Only when this browser runs an older version than the site ships. The
// extension's "update" notification links here (#updating).
function UpdateNotice({ latest, have }) {
  const outdated = !!latest && !!have && newerVersion(latest, have);
  useEffect(() => {
    if (outdated && window.location.hash === '#updating') document.getElementById('updating')?.scrollIntoView({ block: 'start' });
  }, [outdated]);
  if (!outdated) return null;
  const cmd = updateCommand();
  return (
    <section className="card section" id="updating">
      <p>
        <strong>Version {latest} is out</strong> (you have {have}). Paste into {pasteInto()}:
      </p>
      <div className="copy-row">
        <code>{cmd}</code>
        <Copy value={cmd} />
      </div>
    </section>
  );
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
  const have = useInstalledExtension();
  const browser = browserName();
  const extensionsUrl = `${browser}://extensions`;
  const os = osName();
  // An old copy here refused this board: show the reinstall, not the update.
  const [refused, setRefused] = useState(false);
  const command = installCommand(browser);
  const missing = [
    resumes.data && !resumes.data.resumes?.length && <Link key="r" to="/resumes">upload a resume</Link>,
    profile.data && !(profile.data.version > 0) && <Link key="p" to="/profile">fill in your profile</Link>,
  ].filter(Boolean);
  // ?connect=1: the extension just opened this page (it connects on any
  // visit now); dropped from the address so it doesn't linger.
  const [auto] = useState(() => new URLSearchParams(window.location.search).has('connect'));
  useEffect(() => {
    if (!auto) return;
    const u = new URL(window.location.href);
    u.searchParams.delete('connect');
    window.history.replaceState(null, '', u.pathname + u.search + u.hash);
  }, [auto]);

  const welcome = new URLSearchParams(window.location.search).has('welcome');
  // The folder picker's "go to a path" shortcut, and its button, by system.
  const pick =
    os === 'mac' ? (
      <>
        press <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>G</kbd>, paste, Enter, then <strong>Select</strong>
      </>
    ) : (
      <>
        press <kbd>Ctrl</kbd> <kbd>L</kbd>, paste, Enter, then <strong>{os === 'windows' ? 'Select Folder' : 'Select'}</strong>
      </>
    );
  const install = (
    <section className="card section">
      <h3>Install</h3>
      <p className="muted small">Paste into {pasteInto()}:</p>
      <div className="copy-row">
        <code>{command}</code>
        <Copy value={command} />
      </div>
      <p className="muted small">Then, on the page it opens ({extensionsUrl}):</p>
      <ol className="substeps">
        <li>
          Turn on <strong>Developer mode</strong> (top right).
        </li>
        <li>
          Click <strong>Load unpacked</strong>.
        </li>
        <li>
          Pick <strong>Downloads › job-board-extension</strong>: {pick}.
        </li>
      </ol>
      <p className="muted small">
        It connects by itself.
        {info && (
          <>
            {' '}
            Version {info.version} ·{' '}
            <a href={ZIP} download>
              .zip instead
            </a>
          </>
        )}
      </p>
    </section>
  );
  return (
    <>
      {welcome && (
        <div className="card welcome">
          <h2>One last step</h2>
          <p>
            Install the extension and job forms fill themselves. Or <Link to="/">browse jobs</Link> first.
          </p>
        </div>
      )}
      <div className="page-head">
        <h2>Autofill extension</h2>
        <p className="muted">Fills job applications from your profile and resumes. You review and submit.</p>
      </div>

      {missing.length > 0 && (
        <p className="notice">
          First, {missing.reduce((acc, el, i) => (i ? [...acc, ' and ', el] : [el]), [])}.
        </p>
      )}

      {!refused && <UpdateNotice latest={info?.version} have={have} />}

      {have && <ConnectExtension onElsewhere={() => setRefused(true)} />}
      {refused && (
        <p className="notice">
          An old copy is set up for another site. In <code>{extensionsUrl}</code>, click <strong>Remove</strong> on every
          Job Board Capture, then install it again:
        </p>
      )}
      {(!have || refused) && install}

      <WorkdayLogin />

      <details className="card section">
        <summary>
          <strong>How to use it</strong>
        </summary>
        <ol className="substeps">
          <li>Open a job's application form.</li>
          <li>
            Click <strong>Autofill</strong> on the page (or the extension's icon), pick a resume, then{' '}
            <strong>Fill this page</strong>.
          </li>
          <li>
            Check <strong>AI drafts</strong> (open questions, drafted by Google Gemini) and answer anything under{' '}
            <strong>Needs you</strong>. Then submit.
          </li>
        </ol>
        <p className="muted small">
          AI never answers work authorization, sponsorship, EEO, pay or date questions, and the extension never submits
          for you (for that, see <Link to="/auto-apply">Auto-apply</Link>). What is sent: <Link to="/privacy">Privacy</Link>.
        </p>
      </details>
    </>
  );
}
