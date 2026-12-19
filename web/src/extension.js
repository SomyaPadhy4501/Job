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

// This computer's system, and where its one-line commands are pasted.
export function osName() {
  const p = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  if (/Mac/i.test(p)) return 'mac';
  if (/Win/i.test(p)) return 'windows';
  return 'linux';
}
export const isMac = () => osName() === 'mac';
export const pasteInto = () => (osName() === 'windows' ? 'PowerShell' : 'Terminal');

// A local dev server tells the scripts to download from itself; another
// browser than Chrome is named.
function scriptEnv(origin, browser = 'chrome') {
  const local = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
  const env = { JOB_BOARD_SITE: local ? origin : '', JOB_BOARD_BROWSER: browser === 'chrome' ? '' : browser };
  return Object.entries(env).filter(([, v]) => v);
}
const posix = (env, script) => `curl -fsSL ${script} | ${env.map(([k, v]) => `${k}=${v} `).join('')}bash`;
const powershell = (env, script) => `${env.map(([k, v]) => `$env:${k}='${v}'; `).join('')}irm ${script} | iex`;

// The one-line install (public/install-extension.*): downloads and unzips the
// extension into Downloads/job-board-extension, puts that path on the
// clipboard and opens the browser's extensions page. Mac and Linux share the
// .sh; Windows gets the .ps1.
export function installCommand(browser = 'chrome', origin = window.location.origin) {
  const env = scriptEnv(origin, browser);
  return osName() === 'windows'
    ? powershell(env, `${origin}/install-extension.ps1`)
    : posix(env, `${origin}/install-extension.sh`);
}

// The one-line agent install (public/install-agent.*), with the choices made
// on the Auto-apply page and no keys: the script pairs with the board (the
// page opens with ?pair=<code>, the user presses Connect) and collects the
// keys itself. It installs the agent with the extension beside it and starts
// it, now and at every sign-in.
export function agentInstallCommand({ accounts = true, tailor = 'off', headless = true } = {}, origin = window.location.origin) {
  const env = [
    ...scriptEnv(origin),
    ['JOB_BOARD_ACCOUNTS', accounts ? 'true' : 'false'],
    ['JOB_BOARD_TAILOR', tailor],
    ['JOB_BOARD_HEADLESS', headless ? 'true' : 'false'],
  ];
  return osName() === 'windows'
    ? powershell(env, `${origin}/install-agent.ps1`)
    : posix(env, `${origin}/install-agent.sh`);
}

// The one-line update for this computer. Mac and Windows updaters find the
// folder the browser loads it from; on Linux the installer updates its own
// folder in place.
export function updateCommand(origin = window.location.origin) {
  const env = scriptEnv(origin);
  const os = osName();
  if (os === 'windows') return powershell(env, `${origin}/update-extension.ps1`);
  if (os === 'mac') return posix(env, `${origin}/update-extension.sh`);
  return installCommand('chrome', origin);
}
