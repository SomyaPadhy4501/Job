import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

// The autofill extension as the board sees it: the version this deploy ships
// (/downloads/extension.json, written by scripts/pack-extension.mjs) and the
// version installed in this browser, which the extension's board-version.js
// (1.24.1 and later) puts on <html> on the board's own pages.

export function useLatestExtension() {
  return useQuery({
    queryKey: ['extension-build'],
    queryFn: () =>
      fetch('/downloads/extension.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
    staleTime: 60 * 60 * 1000,
    retry: false,
  }).data;
}

const installed = () => document.documentElement.dataset.jobBoardExtension || null;

export function useInstalledExtension() {
  const [version, setVersion] = useState(installed);
  useEffect(() => {
    const update = () => setVersion(installed());
    window.addEventListener('job-board-extension', update);
    update();
    return () => window.removeEventListener('job-board-extension', update);
  }, []);
  return version;
}

export function newerVersion(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const p = x[i] || 0;
    const q = y[i] || 0;
    if (p !== q) return p > q;
  }
  return false;
}

export const isMac = () => /Mac/i.test(navigator.platform || navigator.userAgent);

// The one-line update for this computer: Terminal on a Mac, PowerShell elsewhere.
export function updateCommand(origin = window.location.origin) {
  return isMac() ? `curl -fsSL ${origin}/update-extension.sh | bash` : `irm ${origin}/update-extension.ps1 | iex`;
}
