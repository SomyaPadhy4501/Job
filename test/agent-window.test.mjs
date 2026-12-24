// Every application starts in a browser without a window; one that meets a
// security check gets an ordinary window, for that application only. The
// agent never touches the check (R-A3, R-B4): when the window shows it too,
// it waits while you answer it. Fake browser and board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.JOBBOARD_AGENT_HOME = mkdtempSync(join(tmpdir(), 'agent-window-'));
const { Browser } = await import('../agent/lib/chrome.js');
const { applyItem } = await import('../agent/lib/pipeline.js');
const { Lessons } = await import('../agent/lib/lessons.js');

const HOST = 'acme.wd5.myworkdayjobs.com';
const item = { id: 'w1', jobId: null, status: 'queued', company: 'Acme', title: 'Engineer', applyUrl: `https://${HOST}/en-US/Jobs/job/X/Engineer_R1/apply` };

// `windowCheck`: the window shows the check too. `answered`: you answer it there.
function fake({ canShow = true, windowCheck = false, answered = false } = {}) {
  const calls = [];
  let shown = false;
  let check = true;
  return {
    calls,
    get headless() {
      return !shown;
    },
    takeQuestions: async () => null,
    beginNavigation() {},
    allowAccounts: async () => {},
    open: async () => calls.push(shown ? 'open in window' : 'open hidden'),
    showWindow: async () => {
      if (shown || !canShow) return false;
      shown = true;
      check = windowCheck;
      return true;
    },
    hideWindow: async () => {
      if (!shown) return false;
      shown = false;
      check = true;
      return true;
    },
    waitForCheck: async () => {
      calls.push('waits for you');
      if (answered) check = false;
      return answered;
    },
    toForm: async () => ({ ok: false, stop: check ? 'security_check' : 'closed' }),
    current: () => ({ url: () => item.applyUrl }),
    closeTab: async () => {},
  };
}
const told = [];
const portal = {
  setStatus: async (id, status) => ({ id, status }),
  tailoredList: async () => ({ tailored: [] }),
  notify: async (text) => told.push(text),
};
const run = (browser) =>
  applyItem({ config: { tailor: 'off', assist: false }, portal, browser, item, accounts: true, lessons: new Lessons(mkdtempSync(join(tmpdir(), 'lessons-'))) });

test('a check without a window: that application once more in a window; the next one starts hidden again', async () => {
  told.length = 0;
  const browser = fake();
  const r = await run(browser);
  assert.match(r.note, /looks closed/, 'the second look got past the check: ' + r.note);
  assert.deepEqual(browser.calls, ['open hidden', 'open in window']);
  assert.deepEqual(told, [], 'nothing for you to do');
  await run(browser);
  assert.deepEqual(browser.calls.slice(2), ['open hidden', 'open in window'], 'the same browser, the same site: hidden first');
});

test('a check that shows in the window too: you’re told, it waits, and goes on once you answered it', async () => {
  told.length = 0;
  const browser = fake({ windowCheck: true, answered: true });
  const r = await run(browser);
  assert.deepEqual(browser.calls, ['open hidden', 'open in window', 'waits for you']);
  assert.equal(told.length, 1);
  assert.match(told[0], /^Acme: the site shows a security check in the agent's window/);
  assert.match(r.note, /looks closed/, r.note);
});

test('not answered, or no window to open: it comes to you, tried no further', async () => {
  for (const [options, calls] of [
    [{ windowCheck: true }, ['open hidden', 'open in window', 'waits for you']],
    [{ canShow: false }, ['open hidden']],
  ]) {
    const browser = fake(options);
    const r = await run(browser);
    assert.equal(r.outcome, 'needs_you');
    assert.match(r.note, /Security Check/);
    assert.deepEqual(browser.calls, calls);
  }
});

test('showWindow and hideWindow: only where headless is on, never under auto-apply’s job', async () => {
  const b = new Browser({ headless: true }, 'test');
  if (process.platform === 'linux') process.env.DISPLAY ||= ':0';
  assert.equal(await b.hideWindow(), false, 'nothing to put away');
  b.autoApplyBusy = true;
  assert.equal(await b.showWindow(), false, 'auto-apply is working in this browser');
  b.autoApplyBusy = false;
  assert.equal(await b.showWindow(), true);
  assert.equal(b.headless, false);
  assert.equal(await b.showWindow(), false, 'there is one already');
  b.autoApplyBusy = true;
  assert.equal(await b.hideWindow(), false);
  b.autoApplyBusy = false;
  assert.equal(await b.hideWindow(), true);
  assert.equal(b.headless, true);
  const always = new Browser({ headless: false }, 'test');
  assert.equal(await always.showWindow(), false);
  assert.equal(await always.hideWindow(), false, 'the window you chose stays');
});

test('waitForCheck: over once the check is gone twice in a row, never without a window', async () => {
  const b = new Browser({ headless: false }, 'test');
  const looks = ['security_check', '', 'security_check', '', ''];
  let seen = 0;
  const page = { waitForTimeout: async () => {}, isClosed: () => false };
  Object.assign(b, { ensureVisible: async () => {}, current: () => page, botWall: async () => false, pageState: async () => looks[seen++] ?? '' });
  assert.equal(await b.waitForCheck(5000), true);
  assert.equal(seen, 5, 'a blank moment between two checks isn’t the end of it');
  page.isClosed = () => true;
  assert.equal(await b.waitForCheck(5000), false, 'you closed the tab');
  assert.equal(await new Browser({ headless: true }, 'test').waitForCheck(5000), false);
});

test('a LinkedIn link is never opened, by the job’s own link or by where the employer’s leads', async () => {
  const { DEFAULTS } = await import('../agent/lib/config.js');
  const real = new Browser(DEFAULTS, 'test');
  for (const url of ['https://www.linkedin.com/jobs/view/1', 'https://uk.indeed.com/viewjob?jk=1']) assert.equal(real.blockedLink(url), true, url);
  for (const url of ['https://jobs.ashbyhq.com/Braintrust/1', 'https://linkedin.com.example/jobs', 'not a link']) assert.equal(real.blockedLink(url), false, url);
  const browser = Object.assign(fake(), { blockedLink: (u) => real.blockedLink(u) });
  const r = await applyItem({
    config: { tailor: 'off', assist: false }, portal, browser, accounts: true, lessons: new Lessons(mkdtempSync(join(tmpdir(), 'lessons-'))),
    item: { ...item, company: 'Braintrust', applyUrl: 'https://www.linkedin.com/jobs/view/1' },
  });
  assert.equal(r.outcome, 'needs_you');
  assert.match(r.note, /only has a linkedin\.com link, and the agent never applies there.*Braintrust's own careers page/);
  assert.doesNotMatch(r.note, /[Ss]ign-in/, 'the Queue page would offer to sign in there');
  assert.deepEqual(browser.calls, [], 'nothing was opened');
  // Reached from the employer's link: stopped on arrival, before any sign-in.
  const page = { url: () => 'https://www.linkedin.com/login', waitForLoadState: async () => {}, waitForTimeout: async () => {} };
  Object.assign(real, { current: () => page, gate: () => assert.fail('looked for a sign-in') });
  assert.deepEqual(await real.toForm({ hosts: [], firstUrl: 'https://acme.example/jobs/1' }), { ok: false, stop: 'blocked_site', url: page.url() });
});
