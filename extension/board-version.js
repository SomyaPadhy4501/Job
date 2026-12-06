'use strict';

// Tells the job board's own pages which version of this extension is
// installed, so the board can show the update command when a newer one is
// out. Only on the board this extension is set up for (its board address) and
// on localhost; every other site sees nothing.
(async () => {
  const { portalUrl = 'https://job-two-xi.vercel.app' } = await chrome.storage.local.get('portalUrl');
  let board;
  try {
    board = new URL(portalUrl).origin;
  } catch {
    return;
  }
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (location.origin !== board && !local) return;
  document.documentElement.dataset.jobBoardExtension = chrome.runtime.getManifest().version;
  window.dispatchEvent(new Event('job-board-extension'));
  // Auto-apply (autoapply.js): the board's Queue page says there's work (a
  // job queued, or one you approved). Only a nudge: it carries nothing, and
  // the worker asks the board itself what to do.
  // "Open and fill" carries only a queue item's id: the worker asks the
  // board where that job is.
  let last = 0;
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const type = e.data?.type;
    // "Is the extension there?" A copy left over from before the extension
    // was updated or reloaded is cut off (no runtime id) and stays silent,
    // so the page can ask you to reload it.
    if (type === 'job-board:ping') {
      if (chrome.runtime?.id) window.postMessage({ type: 'job-board:pong', version: chrome.runtime.getManifest().version }, location.origin);
      return;
    }
    if (type !== 'job-board:auto-apply' && type !== 'job-board:auto-apply-open') return;
    const id = String(e.data.id || '');
    if (type === 'job-board:auto-apply-open' && !/^[0-9a-f-]{36}$/i.test(id)) return;
    // You pressed Retry (or Fill again, Approve) on this job: always passed on.
    const fresh = type === 'job-board:auto-apply' && /^[0-9a-f-]{36}$/i.test(String(e.data.fresh || '')) ? String(e.data.fresh) : '';
    if (!fresh && Date.now() - last < 1500) return;
    last = Date.now();
    try {
      chrome.runtime
        .sendMessage(type === 'job-board:auto-apply' ? { type: 'autoapply:wake', ...(fresh ? { fresh } : {}) } : { type: 'autoapply:open', id })
        .catch(() => {});
    } catch {}
  });
})();
