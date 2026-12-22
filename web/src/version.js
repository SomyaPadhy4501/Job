// Detects when a new Vercel deploy lands on the live site by comparing the
// running page's hashed entry script (/assets/index-*.js) with the live
// index.html (Cache-Control: max-age=0, must-revalidate). Production only,
// zero /api/* calls (never wakes Neon), throttled to at most once every 2 min
// on tab focus and every 5 min while open.

import { toast } from './components/Toasts.jsx';

const CHECK_MS = 5 * 60_000;
const MIN_GAP_MS = 2 * 60_000;
const ENTRY_RE = /<script[^>]+type="module"[^>]+src="(\/assets\/[^"]+\.js)"/i;

function currentEntry() {
  const el = document.querySelector('script[type="module"][src^="/assets/"]');
  return el ? new URL(el.src, location.origin).pathname : '';
}

function busyTyping() {
  const el = document.activeElement;
  return !!(
    el?.matches?.('input, textarea, select, [contenteditable="true"]') ||
    location.pathname.startsWith('/resumes/latex') ||
    document.querySelector('iframe[title^="Tailoring resume"]')
  );
}

export function watchForDeploy() {
  if (!import.meta.env.PROD) return;
  const mine = currentEntry();
  if (!mine) return;
  let last = Date.now();
  let notified = false;

  async function check(force = false) {
    if (notified) return;
    const now = Date.now();
    if (!force && now - last < MIN_GAP_MS) return;
    last = now;
    try {
      const res = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) return;
      const match = ENTRY_RE.exec(await res.text());
      if (!match || match[1] === mine) return;
      if (busyTyping()) {
        notified = true;
        toast({
          msg: 'A new version of this site is ready.',
          action: 'Reload',
          onAction: () => location.reload(),
        });
      } else {
        location.reload();
      }
    } catch {
      // Offline or transient network error: try again on the next check.
    }
  }

  const timer = setInterval(() => {
    if (document.visibilityState === 'visible') check(true);
  }, CHECK_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check(false);
  });
  return () => clearInterval(timer);
}
