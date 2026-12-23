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

export function useLatestAgent() {
  return useQuery({
    queryKey: ['agent-build'],
    queryFn: () =>
      fetch('/downloads/agent.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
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

// Your resumes changed on this board (uploaded, renamed, made default,
// replaced, deleted) or were just loaded: the extension (board-version.js,
// 1.32.3 and later) reads its list again and updates its side panel and any
// open Autofill panel at once. The nudge carries nothing; older copies
// ignore it.
export function tellExtensionResumes() {
  window.postMessage({ type: 'job-board:resumes' }, window.location.origin);
}

// A tailored save or delete changes the extension's list too (/api/me/tailored).
const RESUME_WRITE = /^\/api\/me\/(resumes|tailored)(\/|$|\?)/;
const resumesSig = (list) =>
  (Array.isArray(list) ? list : [])
    .map((r) => [r.id, r.title, r.isDefault ? 1 : 0, r.fileSha256, r.updatedAt].join('|'))
    .join('\n');

// Wired once in main.jsx: every resume write, and every time the resume list
// this page holds comes back different (a change made on another device
// shows as soon as the board loads it).
// Other tabs of the board (a Queue page's resume picker, the Autofill page)
// hear of it too and load the list again, so a new resume or a new title
// shows everywhere at once.
export function watchResumesForExtension(queryClient, onApiWrite) {
  const tabs = typeof BroadcastChannel === 'function' ? new BroadcastChannel('job-board:resumes') : null;
  if (tabs) tabs.onmessage = () => queryClient.invalidateQueries({ queryKey: ['resumes'] });
  onApiWrite((path) => {
    if (!RESUME_WRITE.test(path)) return;
    tellExtensionResumes();
    tabs?.postMessage('changed');
  });
  let last = null;
  return queryClient.getQueryCache().subscribe((event) => {
    if (event?.type !== 'updated' || event.action?.type !== 'success' || event.query.queryKey.length !== 1 || event.query.queryKey[0] !== 'resumes') return;
    const sig = resumesSig(event.query.state.data?.resumes);
    if (sig === last) return;
    last = sig;
    tellExtensionResumes();
  });
}
