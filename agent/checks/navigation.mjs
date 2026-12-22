// Offline Chromium safety checks. No real job board, credentials or model.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const home = mkdtempSync(join(tmpdir(), 'job-nav-'));
process.env.JOBBOARD_AGENT_HOME = home;
const { Browser } = await import('../lib/chrome.js');
const { DEFAULTS } = await import('../lib/config.js');
const { Lessons } = await import('../lib/lessons.js');
const b = new Browser({ ...DEFAULTS, headless: true }, 'test');
const lessons = new Lessons(home);
const site = 'employer.example';
const url = 'https://' + site + '/role';
const open = '<button type="button" onclick="document.querySelector(' + "'h1'" + ').textContent=123">Open application form</button>';
const load = async (html, assist, sending = false) => {
  b.beginNavigation({ assist, lessons, site, sending });
  await b.current().setContent('<h1>Role</h1>' + html);
};
let calls = 0;
const choose = async (page) => {
  calls++;
  return { step: { type: 'click', button: page.buttons[0] } };
};
try {
  const context = await b.start();
  await context.route('**/*', (r) => r.request().url() === url ? r.fulfill({ contentType: 'text/html', body: '<h1>Role</h1>' }) : r.abort());
  await b.open(url, 'one');
  for (const html of [
    open + open, '<input type=password>' + open, '<p>Verify you are human</p>' + open,
    '<form><button>Open application form</button></form>',
    '<a href="https://linkedin.com">Open application form</a>',
    '<button aria-label="Submit application">Open application form</button>',
  ]) {
    await load(html, choose);
    assert.ok(!(await b.navigate('entry'))?.kind);
    assert.equal(calls, 0);
  }
  await load(open, async () => ({ step: { type: 'click', button: 'Submit' } }));
  assert.equal((await b.navigate('entry')).stop, 'uncertain_navigation');
  await load(open, async (state) => {
    await b.current().locator('button').evaluate((el) => { el.outerHTML = el.outerHTML; });
    return choose(state);
  });
  assert.equal((await b.navigate('entry')).stop, 'uncertain_navigation');
  assert.equal(await b.current().locator('h1').innerText(), 'Role');
  await load('<button type="button">Open application form</button>', choose);
  assert.equal((await b.navigate('entry')).stop, 'uncertain_navigation');
  assert.equal((await b.navigate('entry')).stop, 'uncertain_navigation');
  assert.equal(calls, 2);
  await load('<div role="dialog"><button onclick="this.parentNode.remove()">Dismiss</button></div>', choose);
  assert.equal((await b.navigate('dialog')).kind, 'dismiss');
  await load(open, choose);
  assert.equal((await b.navigate('entry')).kind, 'entry');
  await load(open, choose, true);
  assert.equal((await b.navigate('entry')).kind, 'entry');
  await load(open.replace('Open application form','Begin application form'), choose, true);
  assert.equal((await b.navigate('entry')).stop, 'uncertain_navigation');
  assert.equal(calls, 4, 'no model calls on an approved replay');
  console.log('ok - unsafe and stale controls, challenge, duplicates, loop, dismissal and approval replay');
} finally {
  await b.close();
  rmSync(home, { recursive:true, force:true });
}
