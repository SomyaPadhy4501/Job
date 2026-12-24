'use strict';
// Auto-apply (extension/autoapply.js, the auto-apply half of autofill.js):
// the application address, the summary you approve, the one Submit button,
// CAPTCHA and error detection, and the worker's run against stub chrome APIs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const A = require('../extension/autofill-adapters');
const F = require('../extension/autofill-fields');
const AutoApply = require('../extension/autoapply');

function fixture(ats, html) {
  const { document } = parseHTML('<html><body>' + html + '</body></html>');
  return { document, adapter: A.create(document, ats) };
}

test('the application page: a known system’s apply page, any other site as it is, never LinkedIn or plain http', () => {
  const u = AutoApply.applicationUrl;
  assert.equal(u('https://jobs.lever.co/acme/1111-2222'), 'https://jobs.lever.co/acme/1111-2222/apply');
  assert.equal(u('https://jobs.lever.co/acme/1111-2222/apply'), 'https://jobs.lever.co/acme/1111-2222/apply');
  assert.equal(u('https://jobs.eu.lever.co/acme/1111-2222?lever-source=x'), 'https://jobs.eu.lever.co/acme/1111-2222/apply?lever-source=x');
  assert.equal(u('https://jobs.ashbyhq.com/acme/3333-4444'), 'https://jobs.ashbyhq.com/acme/3333-4444/application');
  assert.equal(u('https://jobs.ashbyhq.com/acme/3333-4444/application'), 'https://jobs.ashbyhq.com/acme/3333-4444/application');
  assert.equal(u('https://job-boards.greenhouse.io/acme/jobs/123#app'), 'https://job-boards.greenhouse.io/acme/jobs/123');
  assert.equal(u('https://boards.greenhouse.io/embed/job_app?for=acme&token=1'), 'https://boards.greenhouse.io/embed/job_app?for=acme&token=1');
  assert.equal(u('https://acme.wd5.myworkdayjobs.com/en-US/careers/job/1'), 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/1/apply/applyManually');
  assert.equal(u('https://greenhouse.io.evil.example/acme/jobs/1'), 'https://greenhouse.io.evil.example/acme/jobs/1', 'an unknown site, as it is');
  for (const bad of ['http://jobs.lever.co/acme/1', 'https://www.linkedin.com/jobs/view/1', 'javascript:alert(1)', 'not a url'])
    assert.equal(u(bad), '', bad);
});

test('the summary: every field as filled, AI drafts flagged, required agreements to tick, gaps listed', () => {
  const items = [
    { label: 'Resume/CV', type: 'file', group: 'Filled', required: true, value: 'cv.pdf', kind: 'resume', attachment: 'resume' },
    { label: 'First Name*', type: 'text', group: 'Filled', required: true, value: 'Pat', kind: 'profile' },
    { label: 'Why do you want to join Acme?', type: 'textarea', group: 'AI drafts', required: true, value: 'I build payments.', reason: 'AI draft, read before submitting' },
    { label: 'Notice period', type: 'text', group: 'Needs you', required: true, value: '', kind: 'question' },
    { label: 'Pronouns', type: 'text', group: 'Needs you', required: false, value: '' },
    { label: 'I certify that the information in this application is true.', type: 'checkbox', group: 'Needs you', required: true, value: '', kind: 'protected', single: true },
    { label: 'I agree to receive marketing emails (privacy policy)', type: 'checkbox', group: 'Skipped', required: false, value: '', kind: 'protected', single: true },
    { label: 'Please acknowledge the privacy notice', type: 'select', group: 'Needs you', required: true, value: '', kind: 'protected', options: ['Select...', 'I acknowledge'] },
    // Facts about you, not agreements: never answered for you.
    { label: 'Have you signed a non-compete agreement?', type: 'radio', group: 'Needs you', required: true, value: '', kind: 'protected', options: ['Yes', 'No'] },
    { label: 'Which offices? (by checking you agree to be contacted)', type: 'checkbox', group: 'Needs you', required: true, value: '', kind: 'protected', single: false },
  ];
  const s = F.autoSummary(items, { url: 'https://jobs.lever.co/acme/1/apply', title: ' Engineer ', company: 'Acme', resume: { id: 'r-1', name: 'Backend' }, filledAt: 'now' });
  assert.equal(s.version, 1);
  assert.equal(s.title, 'Engineer');
  assert.deepEqual(s.resume, { id: 'r-1', name: 'Backend' });
  assert.deepEqual(
    s.fields.map((f) => [f.label, f.group, f.value]),
    [
      ['Resume/CV', 'filled', 'cv.pdf'],
      ['First Name*', 'filled', 'Pat'],
      ['Why do you want to join Acme?', 'drafted', 'I build payments.'],
      ['Notice period', 'needs', ''],
      ['Pronouns', 'needs', ''],
      ['Have you signed a non-compete agreement?', 'needs', ''],
      ['Which offices? (by checking you agree to be contacted)', 'needs', ''],
    ]
  );
  assert.equal(s.fields[0].attachment, 'resume');
  assert.equal(s.fields[2].reason, 'AI draft, read before submitting');
  assert.deepEqual(
    s.agreements.map((a) => [a.label, a.required, a.answer]),
    [
      ['I certify that the information in this application is true.', true, 'Checked'],
      ['I agree to receive marketing emails (privacy policy)', false, ''],
      ['Please acknowledge the privacy notice', true, 'I acknowledge'],
    ],
    'optional agreements are listed, never ticked'
  );
  assert.deepEqual(s.missing, ['Notice period', 'Have you signed a non-compete agreement?', 'Which offices? (by checking you agree to be contacted)']);
});

test('summary keys find the same control again, duplicates by their order', () => {
  const page = [
    { label: 'School', type: 'text' },
    { label: 'Degree', type: 'select' },
    { label: 'School ', type: 'text' },
    { label: 'school', type: 'combo' },
  ];
  const keys = F.summaryKeys(page);
  assert.equal(new Set(keys).size, 4);
  const s = F.autoSummary(page.map((p) => ({ ...p, group: 'Filled', value: 'x' })));
  assert.deepEqual(s.fields.map(F.entryKey), keys);
  assert.equal(s.fields[2].n, 1);
});

test('the one Submit button: inside the form, never the posting\'s Apply link or a second Submit', () => {
  const form =
    '<form id="application-form"><div class="field"><label for="f">First Name</label><input id="f" name="first_name"></div>' +
    '<button type="submit">Submit application</button></form>';
  let { adapter, document } = fixture('greenhouse', '<header><button>Apply</button></header><button>Apply</button>' + form);
  const found = adapter.submitButton();
  assert.ok(found.el, found.why);
  assert.equal(found.el.textContent, 'Submit application');
  assert.equal(found.el.closest('form').id, 'application-form');
  void document;

  ({ adapter } = fixture('greenhouse', form.replace('</form>', '<button type="submit">Submit</button></form>')));
  assert.match(adapter.submitButton().why, /more than one/);

  ({ adapter } = fixture('greenhouse', form.replace('Submit application', 'Next')));
  assert.match(adapter.submitButton().why, /Couldn’t find/);

  ({ adapter } = fixture('greenhouse', form.replace('<button type="submit">', '<button type="submit" disabled>')));
  assert.match(adapter.submitButton().why, /Couldn’t find/, 'a disabled button is not pressed');

  ({ adapter } = fixture(
    'lever',
    '<form id="application-form"><li class="application-question"><label><div class="application-label">Full name</div><input name="name"></label></li>' +
      '<div class="h-captcha"><button>Submit</button></div><button id="btn-submit" type="submit">Submit application</button></form>'
  ));
  assert.equal(adapter.submitButton().el?.id, 'btn-submit', 'never a button inside a CAPTCHA');
});

test('a CAPTCHA waiting for a person is seen; the invisible reCAPTCHA badge is not', () => {
  const box = (src, extra = '') => '<form id="application-form"><input name="x"></form><iframe title="reCAPTCHA" src="' + src + '"' + extra + '></iframe>';
  const shown = (doc) => {
    for (const f of doc.querySelectorAll('iframe'))
      f.getBoundingClientRect = () => ({ width: 300, height: 80, top: 100, bottom: 180, left: 0, right: 300 });
  };
  let { adapter, document } = fixture('greenhouse', box('https://www.google.com/recaptcha/api2/anchor?k=1&size=invisible'));
  shown(document);
  assert.equal(adapter.challenge(), false, 'the badge');
  ({ adapter, document } = fixture('greenhouse', box('https://www.google.com/recaptcha/api2/anchor?k=1&size=normal')));
  shown(document);
  assert.equal(adapter.challenge(), true, 'an "I\'m not a robot" box');
  ({ adapter, document } = fixture('greenhouse', box('https://www.google.com/recaptcha/api2/bframe?k=1', ' hidden')));
  shown(document);
  assert.equal(adapter.challenge(), false, 'a challenge frame still hidden');
  ({ adapter, document } = fixture('greenhouse', box('https://www.google.com/recaptcha/api2/bframe?k=1')));
  for (const f of document.querySelectorAll('iframe'))
    f.getBoundingClientRect = () => ({ width: 400, height: 580, top: -10000, bottom: -9420, left: 0, right: 400 });
  assert.equal(adapter.challenge(), false, 'a challenge frame parked off screen');
  ({ adapter, document } = fixture('greenhouse', box('https://www.google.com/recaptcha/api2/bframe?k=1')));
  shown(document);
  assert.equal(adapter.challenge(), true, 'a challenge on screen');
});

test('the site\'s error after Submit is read; an empty or hidden error box is not', () => {
  let { adapter } = fixture(
    'greenhouse',
    '<form id="application-form"><input name="email"><span class="error"></span><p class="helper-text--error" hidden>Old</p>' +
      '<p class="helper-text--error">Email is required</p></form>'
  );
  assert.equal(adapter.formError(), 'Email is required');
  ({ adapter } = fixture('greenhouse', '<form id="application-form"><label for="e">Email</label><input id="e" name="email" aria-invalid="true"></form>'));
  assert.equal(adapter.formError(), 'Check “Email”.');
  ({ adapter } = fixture('greenhouse', '<form id="application-form"><input name="email"></form>'));
  assert.equal(adapter.formError(), '');
});

// ─── The worker, against stub chrome APIs ─────────────────────────────────
const workerSource = fs.readFileSync(path.join(__dirname, '../extension/autoapply.js'), 'utf8');
function area(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) {
      if (typeof keys === 'string') return keys in data ? { [keys]: data[keys] } : {};
      return Object.fromEntries(Object.entries(keys || {}).map(([k, v]) => [k, k in data ? data[k] : v]));
    },
    async set(v) {
      Object.assign(data, structuredClone(v));
    },
    async remove(k) {
      for (const key of [].concat(k)) delete data[key];
    },
  };
}
function worker({ items = [], pageAnswers = () => ({ accepted: true }), autoApply = true, autoApplyForeground = false, statusOf = () => 'filling' } = {}) {
  const calls = { opened: [], closed: [], sent: [], results: [], summaries: [], notes: [], tabs: [], injected: [], updated: [] };
  const listeners = { message: null, removed: null, alarm: null, updated: null };
  let nextWindow = 10;
  const chrome = {
    runtime: {
      id: 'ext',
      onMessage: { addListener: (fn) => (listeners.message = fn) },
      onInstalled: { addListener: (fn) => (listeners.installed = fn) },
      onStartup: { addListener() {} },
    },
    scripting: { executeScript: async ({ target, files }) => calls.injected.push({ tabId: target.tabId, files }) },
    storage: { local: area({ portalUrl: 'https://board.example', autoApply, autoApplyForeground }), session: area() },
    windows: {
      create: async ({ url, focused }) => {
        const id = nextWindow++;
        calls.opened.push({ url, focused, id });
        return { id, tabs: [{ id: id * 10 }] };
      },
      remove: async (id) => calls.closed.push(id),
      update: async (id, props) => (calls.updated.push(JSON.parse(JSON.stringify({ id, props }))), {}),
      // Your own window, the one in front before auto-apply opened its own.
      getLastFocused: async () => ({ id: 1 }),
      onRemoved: { addListener: (fn) => (listeners.removed = fn) },
    },
    tabs: {
      sendMessage: async (tabId, msg, opts) => {
        calls.sent.push(JSON.parse(JSON.stringify({ tabId, msg, opts })));
        return pageAnswers(msg);
      },
      create: async (props) => {
        calls.tabs.push(props);
        return { id: 777 };
      },
      onUpdated: { addListener: (fn) => (listeners.updated = fn) },
      query: async ({ url }) => (url.some((u) => u.startsWith('https://board.example')) ? [{ id: 31 }, { id: 32 }] : []),
    },
    notifications: { create: (id, n) => calls.notes.push(n.title), clear() {}, onClicked: { addListener: (fn) => (listeners.clicked = fn) } },
    alarms: { get: async () => null, create() {}, onAlarm: { addListener: (fn) => (listeners.alarm = fn) } },
  };
  const AutofillAutoApply = {
    next: async () => ({ item: items.shift() || null }),
    summary: async (id, summary) => {
      calls.summaries.push({ id, summary });
      return { status: summary.missing?.length ? 'needs_you' : 'prepared' };
    },
    result: async (id, outcome, reason, problems) => calls.results.push({ id, outcome, reason, ...(problems?.length ? { problems: JSON.parse(JSON.stringify(problems)) } : {}) }),
    item: async (id) => ({
      item: {
        id,
        url: 'https://jobs.ashbyhq.com/Clera/450adff0',
        resumeId: 'r-2',
        status: statusOf(id),
        answers: [{ label: 'Do you have work authorization to work in that country?', value: 'Yes' }],
      },
    }),
  };
  const sandbox = { chrome, AutofillAutoApply, URL, console, structuredClone, ApplyFlows: require('../extension/apply-flows') };
  // Waits are instant here.
  sandbox.setTimeout = (fn) => setImmediate(fn);
  sandbox.globalThis = sandbox;
  vm.runInNewContext(workerSource, sandbox);
  const message = (msg, sender) =>
    new Promise((resolve) => {
      const async = listeners.message(msg, sender, (r) => resolve(r === undefined ? r : JSON.parse(JSON.stringify(r))));
      if (async !== true) setImmediate(() => resolve(undefined));
    });
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { chrome, calls, listeners, message, settle, global: sandbox, run: async () => (await chrome.storage.local.get('autoApplyRun')).autoApplyRun };
}
const BOARD_TAB = { id: 'ext', url: 'https://board.example/queue', tab: { id: 1 } };
const ID = '00000000-0000-4000-8000-000000000001';

test('worker: a wake from the board opens the job in a background window and starts the fill', async () => {
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1111', company: 'Acme', title: 'Engineer' }] });
  // A wake from any other site does nothing.
  await w.message({ type: 'autoapply:wake' }, { id: 'ext', url: 'https://evil.example/', tab: { id: 2 } });
  await w.settle();
  assert.equal(w.calls.opened.length, 0);
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.deepEqual(w.calls.opened.map((o) => [o.url, o.focused]), [['https://jobs.lever.co/acme/1111/apply', false]]);
  assert.deepEqual(w.calls.sent[0], {
    tabId: 100,
    msg: { type: 'autoapply:fill', id: ID, entry: 'https://jobs.lever.co/acme/1111/apply', page: 0, company: 'Acme', accounts: true, account: null, answers: [], resumeId: '', sections: [], steps: [] },
    opts: { frameId: 0 },
  });
  assert.equal((await w.run()).stage, 'working');

  // Only that tab's top frame reports for that job.
  const page = { id: 'ext', tab: { id: 100 }, frameId: 0 };
  const summary = { fields: [{ label: 'First name', value: 'Pat' }], missing: [] };
  await w.message({ type: 'autoapply:report', id: ID, stage: 'filled', summary }, { ...page, tab: { id: 999 } });
  await w.message({ type: 'autoapply:report', id: ID, stage: 'filled', summary }, { ...page, frameId: 3 });
  assert.equal(w.calls.summaries.length, 0);
  // It can't press Submit on a fill.
  assert.deepEqual(await w.message({ type: 'autoapply:report', id: ID, stage: 'clicking' }, page), {});

  await w.message({ type: 'autoapply:report', id: ID, stage: 'filled', summary }, page);
  await w.settle();
  assert.deepEqual(w.calls.summaries, [{ id: ID, summary }]);
  assert.deepEqual(w.calls.closed, [10], 'the window closes once the summary is saved');
  assert.deepEqual(w.calls.notes, ['Ready for your approval']);
  assert.equal(await w.run(), undefined);
});

test('worker: Retry pressed on the board marks that job’s next run fresh, once', async () => {
  const OTHER = '00000000-0000-4000-8000-000000000002';
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1111' }, { id: OTHER, task: 'fill', url: 'https://jobs.lever.co/acme/2222' }] });
  // Only the board's own page can say so.
  await w.message({ type: 'autoapply:wake', fresh: OTHER }, { id: 'ext', url: 'https://evil.example/', tab: { id: 2 } });
  await w.message({ type: 'autoapply:wake', fresh: ID }, BOARD_TAB);
  await w.settle();
  assert.equal((await w.run()).fresh, true);
  // The next job: not one you retried.
  await w.listeners.removed(10);
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.equal((await w.run()).id, OTHER);
  assert.equal((await w.run()).fresh, false);
  assert.deepEqual((await w.chrome.storage.session.get('autoApplyFresh')).autoApplyFresh, {}, 'used up');
});

test('worker: when you sign in yourself, the window flashes and the notification brings it forward', async () => {
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/1', company: 'Acme' }] });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  const page = { id: 'ext', tab: { id: 100 }, frameId: 0 };
  assert.deepEqual(await w.message({ type: 'autoapply:report', id: ID, stage: 'your-turn' }, page), { ok: true });
  assert.deepEqual(w.calls.updated, [{ id: 10, props: { drawAttention: true } }]);
  assert.deepEqual(w.calls.notes, ['Sign in to go on']);
  assert.equal((await w.run()).id, ID, 'the run goes on, waiting');
  await w.listeners.clicked('autoapply:' + ID);
  assert.deepEqual(w.calls.updated.at(-1), { id: 10, props: { focused: true } });
  assert.equal(w.calls.tabs.length, 0, 'not the Queue page');
});

test('worker: a search box hidden in the background never takes your window, unless auto-apply is set to open in front', async () => {
  for (const autoApplyForeground of [false, true]) {
    const w = worker({ autoApplyForeground, items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1111', company: 'Acme' }] });
    await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
    await w.settle();
    const page = { id: 'ext', tab: { id: 100 }, frameId: 0 };
    const r = await w.message({ type: 'autoapply:report', id: ID, stage: 'reveal', ms: 8000 }, page);
    await w.settle();
    if (autoApplyForeground) {
      assert.deepEqual(r, { shown: true });
      assert.deepEqual(w.calls.updated.map((u) => u.id), [10, 1], 'brought forward, then yours back on top');
    } else {
      assert.deepEqual(r, { shown: false });
      assert.deepEqual(w.calls.updated, [], 'no window was brought forward');
    }
    assert.equal((await w.run()).id, ID, 'the fill goes on either way');
  }
});

test('worker: an approved job is submitted only after the page says it is pressing Submit, then confirmed', async () => {
  let checks = 0;
  const w = worker({
    items: [{ id: ID, task: 'submit', url: 'https://job-boards.greenhouse.io/acme/jobs/1', summary: { url: 'https://job-boards.greenhouse.io/acme/jobs/1', fields: [] }, summarySha: 'abc' }],
    pageAnswers: (msg) => (msg.type === 'autoapply:check' ? (++checks < 3 ? null : { confirmed: true }) : { accepted: true }),
  });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.equal(w.calls.sent[0].msg.type, 'autoapply:submit');
  assert.deepEqual(w.calls.sent[0].msg.summary.fields, []);
  const go = await w.message({ type: 'autoapply:report', id: ID, stage: 'clicking' }, { id: 'ext', tab: { id: 100 }, frameId: 0 });
  assert.deepEqual(go, { go: true });
  await w.settle();
  await w.settle();
  assert.deepEqual(w.calls.results, [{ id: ID, outcome: 'submitted', reason: '' }]);
  assert.deepEqual(w.calls.closed, [10]);
  assert.ok(w.calls.notes.includes('Application submitted'));
});

test('worker: a CAPTCHA after Submit leaves the window open for you; a stop on the page closes it', async () => {
  const w = worker({
    items: [
      { id: ID, task: 'submit', url: 'https://jobs.ashbyhq.com/acme/1', summary: { fields: [] } },
      { id: ID.replace(/1$/, '2'), task: 'fill', url: 'https://jobs.ashbyhq.com/acme/2' },
    ],
    pageAnswers: (msg) => (msg.type === 'autoapply:check' ? { challenge: true } : { accepted: true }),
  });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  await w.message({ type: 'autoapply:report', id: ID, stage: 'clicking' }, { id: 'ext', tab: { id: 100 }, frameId: 0 });
  await w.settle();
  await w.settle();
  assert.equal(w.calls.results[0].outcome, 'needs_you');
  assert.match(w.calls.results[0].reason, /person/);
  assert.deepEqual(w.calls.closed, [], 'kept open for you');
  assert.ok(w.calls.notes.includes('Finish this application yourself'));

  // The next job starts; its page stops (a required question, a CAPTCHA before anything).
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.equal(w.calls.opened[1].url, 'https://jobs.ashbyhq.com/acme/2/application');
  await w.message(
    { type: 'autoapply:report', id: ID.replace(/1$/, '2'), stage: 'failed', reason: 'This application has an “I’m not a robot” check' },
    { id: 'ext', tab: { id: 110 }, frameId: 0 }
  );
  await w.settle();
  assert.equal(w.calls.results[1].outcome, 'needs_you');
  assert.deepEqual(w.calls.closed, [11]);
});

test('worker: the apply agent wakes its own browser\'s auto-apply at once, not at the next 5-minute look', async () => {
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1111', company: 'Acme' }] });
  // Just polled, nothing awake: on its own it wouldn't ask the board now.
  await w.chrome.storage.local.set({ autoApplyLastPoll: Date.now(), autoApplyAwakeUntil: 0 });
  await w.listeners.alarm({ name: 'autoApply' });
  await w.settle();
  assert.equal(w.calls.opened.length, 0);
  assert.deepEqual({ ...(await w.global.agentAutoApplyWake()) }, { ok: true, running: false });
  await w.settle();
  assert.deepEqual(w.calls.opened.map((o) => [o.url, o.focused]), [['https://jobs.lever.co/acme/1111/apply', false]]);
  assert.equal((await w.global.agentAutoApplyWake()).running, true, 'the job in progress is reported, and no second one starts');
  await w.settle();
  assert.equal(w.calls.opened.length, 1);
  // Turned off in the extension, the agent's wake asks the board for nothing.
  const off = worker({ items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1' }], autoApply: false });
  await off.global.agentAutoApplyWake();
  await off.settle();
  assert.equal(off.calls.opened.length, 0);
});

test('worker: closing the window ends the job; turned off, it asks the board for nothing', async () => {
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1' }] });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  await w.listeners.removed(10);
  await w.settle();
  assert.equal(w.calls.results[0].outcome, 'needs_you');
  assert.match(w.calls.results[0].reason, /closed/);
  assert.equal(await w.run(), undefined);

  const off = worker({ items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1' }], autoApply: false });
  await off.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await off.settle();
  assert.equal(off.calls.opened.length, 0);
});

test('the summary keeps an empty choice question\'s options, so it can be answered on the job board', () => {
  const s = F.autoSummary([
    { label: 'Do you have work authorization to work in that country?', type: 'yesno', group: 'Needs you', required: true, value: '', kind: 'manual', options: ['Yes', 'No'] },
    { label: 'Pick a team', type: 'select', group: 'Filled', required: false, value: 'Video', options: ['Select...', 'Video', 'Infra'] },
  ]);
  assert.deepEqual(s.fields[0].options, ['Yes', 'No']);
  assert.deepEqual(s.fields[1].options, ['Video', 'Infra'], 'filled ones too, to change it');
  assert.deepEqual(s.missing, ['Do you have work authorization to work in that country?']);
});

test('worker: the fill gets the answers typed on the Queue page', async () => {
  const answers = [{ label: 'Notice period', value: 'Two weeks' }, { label: 'Why Acme?', value: 'Payments.', ai: true }];
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1', answers, resumeId: 'r-9' }] });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  const { type, answers: got, resumeId } = w.calls.sent[0].msg;
  assert.deepEqual({ type, answers: got, resumeId }, { type: 'autoapply:fill', answers, resumeId: 'r-9' }, 'with the picked resume');
});

test('worker: "Open and fill" opens the job beside the Queue page and fills it, only from the board', async () => {
  const w = worker();
  const queueTab = { id: 'ext', url: 'https://board.example/queue', tab: { id: 5, windowId: 2, index: 3 } };
  await w.message({ type: 'autoapply:open', id: ID }, { ...queueTab, url: 'https://evil.example/' });
  await w.message({ type: 'autoapply:open', id: 'javascript:alert(1)' }, queueTab);
  await w.settle();
  assert.equal(w.calls.tabs.length, 0);
  await w.message({ type: 'autoapply:open', id: ID }, queueTab);
  await w.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.tabs)), [
    { url: 'https://jobs.ashbyhq.com/Clera/450adff0/application', active: true, windowId: 2, index: 4 },
  ]);
  assert.deepEqual(w.calls.sent[0], {
    tabId: 777,
    msg: { type: 'autoapply:prefill', id: ID, answers: [{ label: 'Do you have work authorization to work in that country?', value: 'Yes' }], resumeId: 'r-2' },
    opts: { frameId: 0 },
  });
  assert.equal(w.calls.opened.length, 0, 'no background run');
  assert.equal(w.calls.results.length, 0, 'nothing reported');
});

test('your own answer goes into a question autofill never answers by itself; traps and CAPTCHAs never', async () => {
  const q = 'Do you have work authorization to work in that country?';
  const page = () => {
    const f = fixture(
      'ashby',
      '<div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title _required_42">' + q + '</label>' +
        '<div class="ashby-application-form-input-yesno"><button aria-pressed="false" data-option="yes">Yes</button><button aria-pressed="false" data-option="no">No</button><input type="checkbox"></div></div>'
    );
    f.document.addEventListener('click', (e) => e.target.setAttribute('aria-pressed', 'true'));
    return f;
  };
  let { adapter } = page();
  let [d] = adapter.collect();
  assert.equal(F.classify(d).kind, 'manual');
  assert.equal(await adapter.write(d, ['Yes']), false, 'never by itself');
  ({ adapter } = page());
  [d] = adapter.collect();
  assert.equal(await adapter.write(d, ['yes'], null, () => true, { own: true }), true, 'your answer from the Queue page');
  assert.equal(adapter.read(d), 'Yes');
  ({ adapter } = page());
  [d] = adapter.collect();
  assert.equal(await adapter.write(d, ['Yes, I am'], null, () => true, { own: true }), false, 'only one of its own options');

  // An agreement you approved is ticked; one inside a CAPTCHA, or a hidden trap, never.
  const form = fixture(
    'greenhouse',
    '<form id="application-form"><div class="field"><input type="checkbox" id="cert" required><label for="cert">I certify that the information above is true.</label></div>' +
      '<div class="g-recaptcha"><input type="checkbox" id="robot"><label for="robot">I agree I am not a robot</label></div></form>'
  );
  // The test DOM doesn't toggle a checkbox on click; a browser does.
  form.document.addEventListener('click', (e) => {
    if (e.target.getAttribute('type') === 'checkbox') e.target.checked = !e.target.checked;
  });
  const boxes = form.adapter.collect().filter((x) => x.type === 'checkbox');
  assert.deepEqual(boxes.map((x) => x.el.id), ['cert'], 'the CAPTCHA box is never collected');
  assert.equal(await form.adapter.write(boxes[0], ['Checked']), false);
  assert.equal(await form.adapter.write(boxes[0], ['Checked'], null, () => true, { own: true }), true);
  assert.equal(boxes[0].el.checked, true);
  const robot = { ...boxes[0], el: form.document.getElementById('robot'), anchor: form.document.getElementById('robot') };
  assert.equal(await form.adapter.write(robot, ['Checked'], null, () => true, { own: true }), false);
});

test('worker: a multi-step fill keeps each step and hands the run, where it is, to the next page', async () => {
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://acme.wd1.myworkdayjobs.com/en-US/C/job/X_R1' }] });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.equal(w.calls.opened[0].url, 'https://acme.wd1.myworkdayjobs.com/en-US/C/job/X_R1/apply/applyManually');
  const page = { id: 'ext', tab: { id: 100 }, frameId: 0 };
  const step0 = [{ label: 'First Name', type: 'text', value: 'Pat', group: 'Filled', page: 0, step: 'My Information' }];
  assert.deepEqual(await w.message({ type: 'autoapply:report', id: ID, stage: 'step', page: 0, title: 'My Information', items: step0 }, page), { ok: true });
  // The same step reported twice (a page reloaded) isn't counted again.
  assert.deepEqual(await w.message({ type: 'autoapply:report', id: ID, stage: 'step', page: 0, title: 'My Information', items: step0 }, page), {});
  const run = await w.run();
  assert.equal(run.page, 1);
  assert.deepEqual(run.steps, ['My Information']);
  assert.equal(run.sections.length, 1);
  // Next loaded a new page: the run goes on there, at step 1.
  w.calls.sent.length = 0;
  await w.listeners.updated(100, { status: 'complete' });
  await w.settle();
  const msg = w.calls.sent.find((s) => s.msg.type === 'autoapply:fill')?.msg;
  assert.equal(msg.page, 1);
  assert.deepEqual(msg.steps, ['My Information']);
  assert.equal(msg.sections[0].value, 'Pat');
  // Another tab loading changes nothing.
  w.calls.sent.length = 0;
  await w.listeners.updated(555, { status: 'complete' });
  await w.settle();
  assert.equal(w.calls.sent.length, 0);
});

test('worker: "Let auto-apply sign in and create accounts" goes with each run', async () => {
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://careers.example.com/jobs/42' }] });
  await w.chrome.storage.local.set({ autoApplyAccounts: false });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.equal(w.calls.opened[0].url, 'https://careers.example.com/jobs/42', 'an unknown site, as it is');
  assert.equal(w.calls.sent[0].msg.accounts, false);
});

// OpenAI's two agreements on Ashby, as the live page builds them
// (2026-12-06): a question title (marked required) over one checkbox.
const OPENAI_AGREEMENTS = "<div data-field-path=\"a90e16d2-baaf-4c31-b3e5-70b53f261040\" data-field-entry-id=\"x_a90e16d2\"><fieldset class=\"_container_1258i_28 _fieldEntry_1jxsh_28 ashby-application-form-input-checkbox-group\"><label class=\"_heading_f7cvd_52 _required_f7cvd_91 _label_1jxsh_42 ashby-application-form-question-title\" for=\"a90e16d2-baaf-4c31-b3e5-70b53f261040\">Applicant Arbitration Agreement Acknowledgement</label><div class=\"_description_1jxsh_48 ashby-application-form-question-description\"><p><a target=\"_blank\" href=\"https://cdn.openai.com/pdf/applicant-arbitration-agreement.pdf\">Applicant Arbitration Agreement</a></p></div><div class=\"_option_1258i_34 ashby-application-form-input-checkbox-group-option\"><span class=\"ashby-application-form-input-checkbox-group-option-checkbox\"><input type=\"checkbox\" id=\"x_a90e16d2-labeled-checkbox-0\" name=\"I acknowledge that I have opened, read, and understood the Arbitration Agreement. I understand that by submitting my application, I am agreeing to be bound by the terms of the Arbitration Agreement.\"></span><label for=\"x_a90e16d2-labeled-checkbox-0\" class=\"_label_1258i_42 ashby-application-form-input-checkbox-group-option-label\">I acknowledge that I have opened, read, and understood the Arbitration Agreement. I understand that by submitting my application, I am agreeing to be bound by the terms of the Arbitration Agreement.</label></div></fieldset></div>\n<div data-field-path=\"7fe82de7-a1d7-4d8a-95a5-e5cc9adc84ea\" data-field-entry-id=\"x_7fe82de7\"><fieldset class=\"_container_1258i_28 _fieldEntry_1jxsh_28 ashby-application-form-input-checkbox-group\"><label class=\"_heading_f7cvd_52 _required_f7cvd_91 _label_1jxsh_42 ashby-application-form-question-title\" for=\"7fe82de7-a1d7-4d8a-95a5-e5cc9adc84ea\">I hereby certify that I have not knowingly withheld any information that might adversely affect my chances for employment and that the answers given by me are true and correct to the best of my knowledge. I further certify that I, the undersigned applicant, have personally completed this application. I understand that, to the extent permitted by applicable law, any omission or misstatement of material fact on this application or on any document used to secure employment shall be grounds for rejection of this application or for immediate discharge if I am employed, regardless of the time elapsed before discovery.&nbsp;</label><div class=\"_description_1jxsh_48 ashby-application-form-question-description\"><p><strong>OpenAI is not seeking, nor should you disclose, any information that may be subject to confidentiality obligations to third parties, including but not limited to, your current employer.</strong></p></div><div class=\"_option_1258i_34 ashby-application-form-input-checkbox-group-option\"><span class=\"ashby-application-form-input-checkbox-group-option-checkbox\"><input type=\"checkbox\" id=\"x_7fe82de7-labeled-checkbox-0\" name=\"I confirm I have read the above.\"></span><label for=\"x_7fe82de7-labeled-checkbox-0\" class=\"_label_1258i_42 ashby-application-form-input-checkbox-group-option-label\">I confirm I have read the above.</label></div></fieldset></div>";

test('an agreement asked with one checkbox is required when its question is, and keeps its question', () => {
  const { adapter } = fixture('ashby', OPENAI_AGREEMENTS);
  const fields = adapter.collect();
  assert.equal(fields.length, 2);
  const items = fields.map((d) => ({
    label: d.label,
    question: d.question,
    type: d.type,
    kind: F.classify(d).kind,
    required: d.required,
    single: (d.members?.length || 1) === 1,
    options: d.options || [],
    value: '',
    group: 'Needs you',
  }));
  const s = F.autoSummary(items);
  assert.deepEqual(
    s.agreements.map((a) => [a.required, a.answer, a.question.slice(0, 32), a.label.slice(0, 32)]),
    [
      [true, 'Checked', 'Applicant Arbitration Agreement ', 'I acknowledge that I have opened'],
      [true, 'Checked', 'I hereby certify that I have not', 'I confirm I have read the above.'],
    ],
    'ticked when you press Submit, shown with the question they answer'
  );
  assert.deepEqual(s.missing, []);

  // A group of several boxes ("Select all that apply") isn't one required
  // agreement per box: it's one question, required as its title says, that
  // is yours to answer (never ticked as an agreement).
  const many = fixture(
    'ashby',
    '<div data-field-path="x"><fieldset class="ashby-application-form-input-checkbox-group"><label class="_required_1 ashby-application-form-question-title">I agree to be contacted by</label>' +
      '<div><input type="checkbox" id="a" name="Email"><label for="a">Email</label></div><div><input type="checkbox" id="b" name="Phone"><label for="b">Phone</label></div></fieldset></div>'
  );
  const group = many.adapter.collect();
  assert.deepEqual(group.map((d) => [d.label, d.required, d.options]), [['I agree to be contacted by', true, ['Email', 'Phone']]]);
  const asked = F.autoSummary(
    group.map((d) => ({ label: d.label, type: d.type, kind: F.classify(d).kind, required: d.required, single: false, options: d.options, value: '', group: 'Needs you' }))
  );
  assert.deepEqual(asked.agreements, []);
  assert.equal(asked.fields[0].multiple, true);
});

test('after Submit, each field the site turned down is read with its own message', () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form">' +
      '<div class="field-wrapper"><label for="email">Email</label><input id="email" aria-invalid="true" aria-describedby="email-error"><p id="email-error" class="helper-text--error">Enter a valid email address</p></div>' +
      '<div class="field-wrapper"><label for="city">City</label><input id="city" aria-invalid="true"></div>' +
      '<div class="field-wrapper"><label for="name">Name</label><input id="name" aria-describedby="name-help"><p id="name-help">As on your ID</p></div>' +
      '</form>'
  );
  void document;
  assert.deepEqual(
    adapter.fieldErrors().map(({ d, error }) => [d.label, error]),
    [
      ['Email', 'Enter a valid email address'],
      ['City', 'The site marked this answer as wrong.'],
    ]
  );
});

test('worker: a submit that stopped before sending is tried once more, then the problems go to the board', async () => {
  const problems = [{ label: 'Location', type: 'text', n: 0, error: 'The form now holds “Boston”', value: 'Boston' }];
  const w = worker({
    items: [{ id: ID, task: 'submit', url: 'https://jobs.lever.co/acme/1', summary: { fields: [] } }],
  });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  await w.message({ type: 'autoapply:report', id: ID, stage: 'failed', reason: 'The form isn’t what you approved any more.', problems, retry: true }, { id: 'ext', tab: { id: 100 }, frameId: 0 });
  await w.settle();
  assert.deepEqual(w.calls.closed, [10], 'the first window closes');
  assert.equal(w.calls.opened.length, 2, 'a fresh window for one more try');
  assert.equal(w.calls.results.length, 0, 'nothing reported yet');
  assert.equal(w.calls.sent.filter((s) => s.msg.type === 'autoapply:submit').length, 2);
  await w.message({ type: 'autoapply:report', id: ID, stage: 'failed', reason: 'The form isn’t what you approved any more.', problems, retry: true }, { id: 'ext', tab: { id: 110 }, frameId: 0 });
  await w.settle();
  assert.equal(w.calls.opened.length, 2, 'no third try');
  assert.equal(w.calls.results[0].outcome, 'needs_you');
  assert.match(w.calls.results[0].reason, /tried twice/);
  assert.deepEqual(w.calls.results[0].problems, problems, 'the board asks you about them');
});

test('worker: no retry for a stop a new window wouldn\'t fix, nor after Submit was pressed', async () => {
  const w = worker({ items: [{ id: ID, task: 'submit', url: 'https://jobs.lever.co/acme/1', summary: { fields: [] } }] });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  await w.message({ type: 'autoapply:report', id: ID, stage: 'failed', reason: 'This application has an “I’m not a robot” check' }, { id: 'ext', tab: { id: 100 }, frameId: 0 });
  await w.settle();
  assert.equal(w.calls.opened.length, 1);
  assert.equal(w.calls.results[0].outcome, 'needs_you');

  // The site turned the application down after Submit: its errors, per field.
  const site = [{ label: 'Email', type: 'email', n: 0, error: 'Enter a valid email address', value: 'x' }];
  const after = worker({
    items: [{ id: ID, task: 'submit', url: 'https://jobs.lever.co/acme/1', summary: { fields: [] } }],
    pageAnswers: (msg) => (msg.type === 'autoapply:check' ? { error: 'Enter a valid email address', problems: site } : { accepted: true }),
  });
  await after.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await after.settle();
  await after.message({ type: 'autoapply:report', id: ID, stage: 'clicking' }, { id: 'ext', tab: { id: 100 }, frameId: 0 });
  await after.settle();
  await after.settle();
  assert.equal(after.calls.opened.length, 1, 'never sent twice');
  assert.match(after.calls.results[0].reason, /didn’t take the application/);
  assert.deepEqual(after.calls.results[0].problems, site);
});

test('worker: an account made for a job is kept for its next pages and its summary', async () => {
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://acme.wd1.myworkdayjobs.com/en-US/C/job/X_R1' }] });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  const page = { id: 'ext', tab: { id: 100 }, frameId: 0 };
  assert.deepEqual(
    await w.message({ type: 'autoapply:report', id: ID, stage: 'account', site: 'acme.wd1.myworkdayjobs.com', terms: ['I Agree'] }, page),
    { ok: true }
  );
  assert.deepEqual((await w.run()).account, { site: 'acme.wd1.myworkdayjobs.com', created: true, terms: ['I Agree'] });
  // The page after the verification email: the run still knows.
  w.calls.sent.length = 0;
  await w.listeners.updated(100, { status: 'complete' });
  await w.settle();
  const msg = w.calls.sent.find((s) => s.msg.type === 'autoapply:fill')?.msg;
  assert.deepEqual(msg.account, { site: 'acme.wd1.myworkdayjobs.com', created: true, terms: ['I Agree'] });
  // Only the run's own tab can say so.
  assert.deepEqual(await w.message({ type: 'autoapply:report', id: ID, stage: 'account', site: 'evil.example' }, { ...page, tab: { id: 5 } }), {});
});

test('worker: after an update it reconnects the job board\'s open tabs and looks for work at once', async () => {
  const w = worker({ items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1' }] });
  // A fresh install or update: no wake from any page needed.
  await w.listeners.installed();
  await w.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.injected)), [
    { tabId: 31, files: ['board-version.js'] },
    { tabId: 32, files: ['board-version.js'] },
  ]);
  assert.equal(w.calls.opened.length, 1, 'the pending job is picked up');
});

test('worker: a job stopped on the job board closes its window, and the next one can start', async () => {
  let status = 'filling';
  const w = worker({
    items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1' }],
    statusOf: () => status,
  });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.equal((await w.run()).id, ID);
  // Still filling: a wake leaves it alone.
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.deepEqual(w.calls.closed, []);
  // "Stop" on the Queue page (the job is Needs you now), then its wake.
  status = 'needs_you';
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.deepEqual(w.calls.closed, [10]);
  assert.equal(await w.run(), undefined);
  assert.equal(w.calls.results.length, 0, 'nothing reported for a job you stopped');
});

test('worker: foreground is opt-in and failures show step and observed visibility', async () => {
  const w = worker({ autoApplyForeground: true, items: [{ id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1' }] });
  await w.message({ type: 'autoapply:wake' }, BOARD_TAB);
  await w.settle();
  assert.equal(w.calls.opened[0].focused, true);
  await w.message({ type: 'autoapply:report', id: ID, stage: 'failed', visibility: 'hidden', reason: 'City picker empty' },
    { id: 'ext', tab: { id: 100 }, frameId: 0 });
  assert.equal(w.calls.results[0].reason, 'Step 1 (hidden). City picker empty');
});

test('approval preserves phone digits, prefixes and non-phone answers', () => {
  const phone = { type: 'tel', label: 'Phone number' };
  assert.ok(F.approvedValueMatches(phone, '+1 (555) 123-4567', '+15551234567'));
  assert.ok(F.approvedValueMatches({ ...phone, type: 'text' }, '0555.123.4567', '05551234567'));
  for (const changed of ['15551234567', '+15551234568', '+015551234567', '+15551234567 x12', '5551234567'])
    assert.equal(F.approvedValueMatches(phone, '+15551234567', changed), false);
  for (const d of [{ type: 'text', label: 'Salary' }, { ...phone, type: 'select' }, { ...phone, label: 'Phone extension' }])
    assert.equal(F.approvedValueMatches(d, '555-123-4567', '5551234567'), false);
});

test('approval normalizes only unambiguous calendar dates', () => {
  const d = { type: 'date' };
  for (const formatted of ['12/17/2026', '17.12.2026', '2026/12/17'])
    assert.ok(F.approvedValueMatches(d, '2026-12-17', formatted));
  assert.equal(F.approvedValueMatches(d, '2026-02-03', '02/03/2026'), false);
  assert.equal(F.approvedValueMatches(d, '2026-02-29', '29.02.2026'), false);
  assert.equal(F.approvedValueMatches({ type: 'textarea' }, '2026-12-17', '12/17/2026'), false);
});

// Run only the shared pre-submit check. No browser, network or Submit button.
function replay(controls, fields = [], agreements = [], tickAgreements = async () => {}, options = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../extension/autofill.js'), 'utf8');
  const step = source.slice(source.indexOf('function choiceValue('), source.indexOf('async function submitStep('));
  const check = vm.runInNewContext(step + 'checkApprovedStep', {
    F, status: {}, ready: async () => '', APPROVED_GONE: '', runFill: async () => ({ records: [] }),
    pause: async () => {}, isFile: (d) => d.type === 'file', itemLabel: (d) => d.label, nOf: () => 0,
    keyed: () => F.summaryKeys(controls).map((key, i) => [controls[i], key]), shownValue: (d) => d.value,
    adapter: { collect: () => controls, read: (d) => d.value, blank: (d) => !d.value },
    stopped: (msg, extra) => Object.assign(new Error(msg), extra),
    problemOf: (d, error) => ({ ...d, error }), tickAgreements, ats: 'generic', ...options,
  });
  return check({ fields, agreements }, 0, true, 'Review');
}

test('replay blocks new answers, files and optional agreements but allows empty optional controls', async () => {
  const extra = { label: 'Other', type: 'text', value: 'Yes' };
  for (const d of [extra, { ...extra, required: true }, { ...extra, type: 'file', value: 'extra.pdf' }])
    await assert.rejects(replay([d]), /not approved/);
  await assert.rejects(replay([extra], [], [{ ...extra, required: false, answer: '' }]), /not approved/);
  await assert.rejects(replay([{ ...extra, required: true, value: '' }]), /new required question/);
  assert.equal(await replay([{ ...extra, value: '' }]), true);
  await assert.rejects(replay([], [extra]), /gone from the form/);
});

test('replay rechecks conditional answers after ticking required agreements', async () => {
  const terms = { label: 'Terms', type: 'checkbox', required: true, answer: 'Checked' };
  const controls = [{ ...terms, value: '' }];
  await assert.rejects(replay(controls, [], [terms], async () => {
    controls[0].value = 'Checked';
    controls.push({ label: 'Consent', type: 'radio', value: 'Yes' });
  }), /not approved.*Consent/);
});

test('replay keeps Workday split choices and required marks but detects extra selections', async () => {
  const box = { type: 'checkbox', label: 'Question *', required: true };
  const controls = [{ ...box, options: ['Yes'], value: '' }, { ...box, options: ['No'], value: 'Checked' }];
  const fields = [{ ...box, label: 'Question', value: 'No' }];
  assert.equal(await replay(controls, fields), true);
  controls[0].value = 'Checked';
  await assert.rejects(replay(controls, fields), /answer changed/);
  await assert.rejects(replay(controls, [{ ...box, value: 'Checked' }]), /not approved/);
});

test('replay accepts phone formatting but blocks changed digits and unreadable blanks', async () => {
  const phone = { label: 'Phone', type: 'tel', value: '(555) 123-4567' };
  assert.equal(await replay([{ ...phone, value: '5551234567' }], [phone]), true);
  await assert.rejects(replay([{ ...phone, value: '5551234568' }], [phone]), /answer changed/);
  const unreadable = { label: 'Additional details', type: 'text', get value() { throw new Error('read failed'); } };
  await assert.rejects(replay([unreadable], [{ label: unreadable.label, type: 'text', value: '' }]), /read failed/);
});

test('only a single required continuation box with the privacy acknowledgement is ticked', () => {
  const box = {
    label: 'Please select the tick box to continue.* *', type: 'checkbox', single: true, required: true,
    kind: 'protected', value: '', question: 'Ticking this box indicates your confirmation that you have read the above statement and the Candidate Privacy Notice.',
  };
  assert.equal(F.autoSummary([box]).agreements[0].answer, 'Checked');
  for (const change of [{ required: false }, { single: false }, { type: 'radio' }, { question: '' },
    { question: 'By checking this box I consent to optional marketing.' }])
    assert.equal(F.agreementAnswer({ ...box, ...change }), '');
});

// The panel's resume list is a radio list, not a <select>: 1.33.0 called
// `picker.options` on it, and every agent fill stopped at once with "Something
// on this page got in the way" (TypeError: picker.options is not iterable).
// This runs the real list and ensureOption from autofill.js.
test('the resume list is not a <select>: a resume the agent names is picked (added once), never a crash', () => {
  const src = fs.readFileSync(path.join(__dirname, '../extension/autofill.js'), 'utf8');
  const start = src.indexOf('  const picker = (() => {');
  const end = src.indexOf('})();', start) + '})();'.length;
  const ensure = src.slice(src.indexOf('  function ensureOption('), src.indexOf('  const tailoredFor ='));
  assert.ok(start > 0 && end > start && ensure.includes('ensureOption'), 'found the list and ensureOption');
  const { document } = parseHTML('<html><body></body></html>');
  const element = (tag, value) => {
    const node = document.createElement(tag);
    if (value) node.textContent = value;
    return node;
  };
  function Option(text, value) {
    this.text = text;
    this.value = value;
  }
  const context = vm.createContext({ document, element, Option, tailoredFor: () => null, send: async () => ({}) });
  vm.runInContext(src.slice(start, end) + ensure + '\nglobalThis.picker = picker; globalThis.ensureOption = ensureOption;', context);
  const { picker, ensureOption } = context;
  picker.add(new Option('Backend', 'r-1'));
  assert.equal(picker.has('r-1'), true);
  ensureOption('r-1', 'Tailored resume');
  assert.equal(picker.value, 'r-1', 'a listed resume is picked');
  const uuid = '0b6f0e5e-6a0e-4f6e-9a1e-2f1d3c4b5a69';
  ensureOption(uuid, 'Tailored resume');
  ensureOption(uuid, 'Tailored resume');
  assert.equal(picker.value, uuid, 'the agent’s tailored pick, not listed yet, is added and picked');
  assert.equal(picker.box.querySelectorAll('.resume-row').length, 2, 'added once');
  assert.ok(!/picker\.(?:options|querySelector|selectedIndex)\b/.test(src), 'nothing uses <select> calls on the list');
});

test('Workday restores only the approved follow-up after a late draft redraw', async () => {
  const label = 'Will you now or in the future require immigration sponsorship ' + 'for this job '.repeat(8);
  const parent = { label, type: 'combo', required: true, value: 'Yes' };
  const detail = { label: label + ' · If yes, please explain.', type: 'textarea', required: true, value: 'Approved explanation' };
  const controls = [{ ...parent }, { ...detail }];
  const writes = [];
  let waits = 0;
  const options = {
    ats: 'workday',
    pause: async () => {
      if (++waits === 3) controls[1] = { ...detail, value: '' };
    },
    adapter: {
      collect: () => controls, read: (d) => d.value, blank: (d) => !d.value,
      write: async (d, [value]) => { writes.push(d.type); d.value = value; },
    },
  };
  assert.equal(await replay(controls, [parent, detail], [], undefined, options), true);
  assert.deepEqual(writes, ['textarea']);
  assert.equal(controls[1].value, detail.value);
  controls[0].value = 'No';
  await assert.rejects(replay(controls, [parent, detail], [], undefined, options), /answer changed.*combo/);
  assert.deepEqual(writes, ['textarea']);
  controls[0].value = 'Yes';
  controls[1].value = '';
  options.adapter.write = async () => false;
  await assert.rejects(replay(controls, [parent, detail], [], undefined, options), /empty.*If yes, please explain.*textarea/);
});
