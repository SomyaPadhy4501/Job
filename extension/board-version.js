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
})();
