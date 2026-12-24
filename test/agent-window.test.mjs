// A site that shows a security check to a browser without a window: the agent
// opens an ordinary window once and never touches the check (R-A3, R-B4), and
// opens that site in a window from then on. Fake browser and board.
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

function fake({ canShow = true, checksWindow = false } = {}) {
  const calls = [];
  let shown = false;
  return {
    calls,
    get headless() {
      return !shown;
    },
    takeQuestions: async () => null,
    beginNavigation() {},
    allowAccounts: async (hosts) => calls.push('accounts:' + hosts.length),
    open: async () => calls.push('open'),
    showWindow: async () => {
      if (shown || !canShow) return false;
      shown = true;
      calls.push('window');
      return true;
    },
    toForm: async () => (!shown || checksWindow ? { ok: false, stop: 'security_check' } : { ok: false, stop: 'closed' }),
    current: () => ({ url: () => item.applyUrl }),
    closeTab: async () => {},
  };
}
const portal = { setStatus: async (id, status) => ({ id, status }), tailoredList: async () => ({ tailored: [] }) };
const run = (browser, lessons) => applyItem({ config: { tailor: 'off', assist: false }, portal, browser, item, accounts: true, lessons });

test('a check without a window: opened once more in a window, and remembered for the site', async () => {
  const lessons = new Lessons(mkdtempSync(join(tmpdir(), 'lessons-')));
  const browser = fake();
  const r = await run(browser, lessons);
  assert.match(r.note, /looks closed/, 'the second look got past the check: ' + r.note);
  assert.deepEqual(browser.calls.slice(0, 5), ['accounts:1', 'open', 'window', 'accounts:1', 'open'], 'sign-in allowed again in the new browser');
  assert.equal(lessons.get(HOST).window, true);
  // The next job there starts in a window.
  const next = fake();
  await run(next, lessons);
  assert.deepEqual(next.calls.slice(0, 3), ['window', 'accounts:1', 'open']);
});

test('a check that stays in a window, or no window to open: it comes to you, tried no further', async () => {
  for (const options of [{ checksWindow: true }, { canShow: false }]) {
    const lessons = new Lessons(mkdtempSync(join(tmpdir(), 'lessons-')));
    const browser = fake(options);
    const r = await run(browser, lessons);
    assert.equal(r.outcome, 'needs_you');
    assert.match(r.note, /Security Check/);
    assert.equal(browser.calls.filter((c) => c === 'open').length, options.checksWindow ? 2 : 1);
  }
});

test('showWindow: only from a browser without one, never under auto-apply’s job', async () => {
  const b = new Browser({ headless: true }, 'test');
  b.autoApplyBusy = true;
  assert.equal(await b.showWindow(), false, 'auto-apply is working in this browser');
  b.autoApplyBusy = false;
  if (process.platform === 'linux') process.env.DISPLAY ||= ':0';
  assert.equal(await b.showWindow(), true);
  assert.equal(b.headless, false);
  assert.equal(await b.showWindow(), false, 'there is one already');
  await b.close();
  assert.equal(b.headless, true, 'without a window again once closed');
  assert.equal(await new Browser({ headless: false }, 'test').showWindow(), false);
});
