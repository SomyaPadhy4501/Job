import { useState } from 'react';
import { usePath } from '../router.jsx';
import { newerVersion, pasteInto, updateCommand, useInstalledExtension, useLatestExtension } from '../extension.js';

// The banner across the top of the board when the extension in this browser
// is older than the one this deploy ships: the command to paste, with a copy
// button. Closing it hides it until the next version. Not on the Autofill
// page, which shows the same notice itself.

const KEY = 'jb-extension-update-closed';

export default function ExtensionUpdate() {
  const have = useInstalledExtension();
  const latest = useLatestExtension()?.version;
  const [closed, setClosed] = useState(() => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  });
  const [copied, setCopied] = useState(false);
  const path = usePath();
  if (path === '/autofill' || !have || !latest || !newerVersion(latest, have) || closed === latest) return null;
  const cmd = updateCommand();
  const close = () => {
    setClosed(latest);
    try {
      localStorage.setItem(KEY, latest);
    } catch {
      // Private mode: hidden for this visit.
    }
  };
  const copy = () =>
    navigator.clipboard?.writeText(cmd).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  return (
    <div className="prompt-banner ext-update" role="status">
      <span className="ext-update-text">
        <strong>Extension {latest} is out</strong> (you have {have}). Paste this into {pasteInto()}:
        <code>{cmd}</code>
      </span>
      <span className="prompt-actions">
        <button type="button" className="btn btn-small" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="notice-close" onClick={close} aria-label="Hide until the next version">
          ×
        </button>
      </span>
    </div>
  );
}
