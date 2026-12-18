import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../account.js';
import { newerVersion, updateCommand, useInstalledExtension } from '../extension.js';
import { CONNECT_VERSION, askExtension, browserLabel, kindOf, retireKeys } from '../connections.js';
import { ReauthNotice } from './RequireAuth.jsx';

// Connects the extension in this browser by itself: when it's installed and
// not connected, this page (you're signed in) makes an autofill key and hands
// it to the extension, which checks it with the board and keeps it. The key
// is never shown or pasted. The key the extension held before, if any, is
// turned off.
// `onElsewhere`: the copy in this browser refused this board (an old copy set
// up for another site); the page then shows how to reinstall instead.
export default function ConnectExtension({ onElsewhere }) {
  const installed = useInstalledExtension();
  const qc = useQueryClient();
  const [status, setStatus] = useState('checking'); // checking | connected | idle | working | stale | elsewhere
  const [error, setError] = useState(null);
  const tried = useRef(false);
  const capable = !!installed && !newerVersion(CONNECT_VERSION, installed);

  useEffect(() => {
    if (!capable) return;
    let live = true;
    askExtension(null, 8000).then((r) => {
      if (!live) return;
      if (r.error === 'no_answer') setStatus('stale');
      // It answered but refused this page: it's set up for another board.
      else if (!r.ok) {
        setStatus('elsewhere');
        onElsewhere?.();
      }
      else setStatus(r.connected ? 'connected' : 'idle');
    });
    return () => {
      live = false;
    };
  }, [capable]);

  async function connect() {
    setError(null);
    setStatus('working');
    try {
      const made = await api('/api/me/tokens', { method: 'POST', body: { label: browserLabel() } });
      const r = await askExtension(made.token);
      if (!r.ok) {
        // It never reached the extension: turn it off again.
        await api(`/api/me/tokens/${made.info.id}`, { method: 'DELETE' }).catch(() => null);
        throw new Error(r.error === 'no_answer' ? 'The extension didn’t answer. Reload this page and try again.' : r.error);
      }
      if (r.replaced) await retireKeys((t) => kindOf(t) === 'autofill' && t.prefix === r.replaced, made.info.id);
      setStatus('connected');
    } catch (err) {
      setError(err);
      setStatus('idle');
    } finally {
      qc.invalidateQueries({ queryKey: ['tokens'] });
    }
  }

  // Installed here and not connected yet: connect without a click, once per
  // visit (a failure shows Try again instead of looping).
  useEffect(() => {
    if (status === 'idle' && !tried.current) {
      tried.current = true;
      connect();
    }
  }, [status]);

  if (!installed) return null;

  if (!capable)
    return (
      <>
        <p>
          You have version {installed}. Update it for one-click connect ({CONNECT_VERSION} or later), then reload this page:
        </p>
        <div className="copy-row">
          <code>{updateCommand()}</code>
        </div>
        <PasteKey />
      </>
    );

  if (status === 'stale')
    return (
      <p>
        The extension was reloaded since this page opened.{' '}
        <button type="button" className="btn btn-small" onClick={() => window.location.reload()}>
          Reload this page
        </button>
      </p>
    );

  if (status === 'checking' || status === 'working' || (status === 'idle' && !error))
    return <p className="muted small">Connecting…</p>;

  if (status === 'connected')
    return (
      <p className="success small">
        ✓ Connected. Open any job application and press <strong>Autofill</strong>.
      </p>
    );

  if (status === 'elsewhere') return null;

  return (
    <>
      <ReauthNotice error={error} onDone={connect} />
      {error.code !== 'reauth' && <p className="error">{error.message}</p>}
      <button type="button" className="btn btn-small" onClick={connect}>
        Try again
      </button>
    </>
  );
}

// For a browser this page can't reach (another browser profile, an older
// extension): a key to paste into the extension's side panel, shown once.
function PasteKey() {
  const qc = useQueryClient();
  const [made, setMade] = useState(null);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  async function make() {
    setError(null);
    try {
      const d = await api('/api/me/tokens', { method: 'POST', body: { label: 'Extension (pasted key)' } });
      setMade(d.token);
      setCopied(false);
    } catch (err) {
      setError(err);
    } finally {
      qc.invalidateQueries({ queryKey: ['tokens'] });
    }
  }
  return (
    <details className="paste-key">
      <summary className="muted small">Connecting another browser? Paste a key instead</summary>
      {made ? (
        <div className="token-once">
          <p>
            <strong>Paste this into the extension’s side panel</strong> (Paste a key instead). It won’t be shown again.
          </p>
          <code>{made}</code>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => navigator.clipboard?.writeText(made).then(() => setCopied(true))}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      ) : (
        <button type="button" className="btn btn-small btn-ghost" onClick={make}>
          Make a key
        </button>
      )}
      <ReauthNotice error={error} onDone={make} />
      {error && error.code !== 'reauth' && <p className="error">{error.message}</p>}
    </details>
  );
}
