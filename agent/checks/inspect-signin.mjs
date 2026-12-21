// Opt-in diagnosis, not a test: node agent/checks/inspect-signin.mjs <apply url>
//
// Opens a Workday application's sign-in in the agent's own browser profile
// and records what the page shows: the sign-in panel's buttons, links and
// messages, any overlay on its buttons, and a picture of it. Presses
// nothing and types nothing (the extension may fill the email box, as it
// does on any visit; it signs in only when the agent asks it to).
import { join } from 'node:path';
import { loadConfig, HOME } from '../lib/config.js';
import { Browser } from '../lib/chrome.js';

const url = process.argv[2];
if (!url) throw new Error('Give the apply URL.');
const browser = new Browser(loadConfig(), 'check');
const say = (...a) => console.log(...a);
try {
  await browser.open(url, 'signin-check');
  const page = browser.current();
  await page.waitForTimeout(12000);
  say('url now:', page.url());
  const seen = await page.evaluate(() => {
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const ids = [...document.querySelectorAll('[data-automation-id]')].filter(visible).map((e) => e.getAttribute('data-automation-id'));
    const panel = document.querySelector('[data-automation-id="signInContent"],[data-automation-id="signInFormo"],[data-automation-id="createAccountContent"]');
    const text = (el) => (el?.innerText || '').replace(/\s+/g, ' ').trim();
    return {
      title: document.title,
      heading: text(document.querySelector('h1,h2,h3')),
      automationIds: [...new Set(ids)].slice(0, 80),
      panel: panel ? panel.getAttribute('data-automation-id') : null,
      panelText: text(panel).slice(0, 800),
      buttons: [...document.querySelectorAll('button,[role="button"],a')]
        .filter(visible)
        .map((b) => `${b.getAttribute('data-automation-id') || ''}|${text(b).slice(0, 50)}`)
        .filter((s) => s !== '|')
        .slice(0, 40),
      overlays: [...document.querySelectorAll('[data-automation-id="click_filter"]')].filter(visible).length,
      emailFilled: !!document.querySelector('[data-automation-id="email"]')?.value,
      errors: [...document.querySelectorAll('[data-automation-id="errorMessage"],[role="alert"],[data-automation-id*="rror"]')]
        .filter(visible)
        .map((e) => text(e).slice(0, 200)),
      bodyStart: text(document.body).slice(0, 600),
    };
  });
  say(JSON.stringify(seen, null, 1));
  const shot = join(HOME, 'signin-check.png');
  await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
  say('picture:', shot);
} catch (err) {
  console.error('error:', err.message);
} finally {
  await browser.close();
  process.exit(0);
}
