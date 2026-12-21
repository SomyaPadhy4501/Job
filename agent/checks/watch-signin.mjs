// Opt-in diagnosis, not a test: node agent/checks/watch-signin.mjs <apply url> [--agent]
//
// One sign-in, done the way the apply agent does it (the extension signs in
// with your saved job-site login; nothing is typed from here), watched step
// by step: each state the extension reports, the page's own words and a
// picture at every change. What this browser remembers about the site's
// account (signed in or created, and when) is printed first; no password is
// read. It stops as soon as the sign-in is over, or after 2 minutes, and
// never fills or submits the application.
import { join } from 'node:path';
import { loadConfig, HOME } from '../lib/config.js';
import { Browser } from '../lib/chrome.js';

const url = process.argv[2];
if (!url) throw new Error('Give the apply URL.');
const host = new URL(url).hostname;
const browser = new Browser(loadConfig(), 'check');
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
try {
  const sw = await browser.worker();
  const tenant = host.split('.')[0];
  const remembered = await sw.evaluate(async (t) => {
    const all = await chrome.storage.local.get(null);
    const out = {};
    for (const [k, v] of Object.entries(all)) if (v && typeof v === 'object' && v[t] && !/password|secret|token|cred/i.test(k)) out[k] = v[t];
    return out;
  }, tenant);
  say('remembered for', tenant, JSON.stringify(remembered));
  await browser.allowAccounts([host]);
  await browser.open(url, 'signin-watch');
  const page = browser.current();
  // --agent: the agent's own sign-in (throughAccount), its fallbacks
  // included, instead of only watching the extension's.
  if (process.argv.includes('--agent')) {
    const r = await browser.throughAccount({ accounts: true, hosts: [host], firstUrl: url, timeoutMs: 90_000, maxMs: 180_000, onWait: async (h, said) => say('would ask you to sign in:', said || h) });
    say('agent sign-in:', JSON.stringify(r));
    await page.screenshot({ path: join(HOME, 'signin-watch-agent.png'), fullPage: true }).catch(() => {});
    say('picture:', join(HOME, 'signin-watch-agent.png'));
    process.exit(0);
  }
  let last = '';
  let n = 0;
  for (const until = Date.now() + 120_000; Date.now() < until; ) {
    await page.waitForTimeout(1500);
    const s = await browser.signInState().catch((e) => ({ error: e.message }));
    const seen = await page
      .evaluate(() => {
        const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        const text = (el) => (el?.innerText || '').replace(/\s+/g, ' ').trim();
        const panel = document.querySelector('[data-automation-id="signInContent"]');
        return {
          view: panel ? (panel.querySelector('[data-automation-id="verifyPassword"]') ? 'create-account' : 'sign-in') : 'no sign-in panel',
          heading: text(document.querySelector('[data-automation-id="pageHeaderTitle"],h2')).slice(0, 80),
          says: [...document.querySelectorAll('[data-automation-id="errorMessage"],[data-automation-id="inputAlert"],[role="alert"],[aria-live]')]
            .filter(visible)
            .map((e) => text(e).slice(0, 200))
            .filter(Boolean),
          panelText: text(panel).slice(0, 300),
        };
      })
      .catch((e) => ({ error: e.message }));
    const now = JSON.stringify({ state: s?.state, message: s?.message, verify: s?.verify, code: s?.code, ...seen });
    if (now !== last) {
      last = now;
      say(now);
      await page.screenshot({ path: join(HOME, `signin-watch-${++n}.png`), fullPage: true }).catch(() => {});
    }
    if (seen.view === 'no sign-in panel' && s?.state !== 'working') {
      say('signed in (no sign-in panel any more)');
      break;
    }
    if (['failed', 'your-turn', 'needs-verify', 'needs-account', 'captcha', 'no-login'].includes(s?.state)) {
      say('sign-in over:', s.state);
      break;
    }
  }
  say('pictures:', join(HOME, 'signin-watch-*.png'));
} catch (err) {
  console.error('error:', err.message);
} finally {
  await browser.close();
  process.exit(0);
}
