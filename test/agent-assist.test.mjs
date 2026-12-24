import test from 'node:test';
import assert from 'node:assert/strict';
import { FORBIDDEN, TRIES, stepText, stuckPage, usable, worthAsking } from '../agent/lib/assist.js';

const report = {
  fields: [
    { label: 'How Did You Hear About Us?', type: 'select', required: true, group: 'Needs you', reason: 'Not in this list: choose one of its options', options: ['Social Media - LinkedIn', 'Referral'], intended: 'LinkedIn' },
    { label: 'Do you require sponsorship?', type: 'radio', required: true, group: 'Needs you', reason: 'Complete personally', options: ['Yes', 'No'] },
    { label: 'First name', type: 'text', required: true, group: 'Filled', value: 'Ada' },
    { label: 'Nickname', type: 'text', required: false, group: 'Filled', value: '' },
  ],
};

test('the helper is asked only when it can help', () => {
  assert.equal(worthAsking('stuck', []), true);
  assert.equal(worthAsking('needs_you', report.fields.filter((f) => f.group === 'Needs you')), true);
  assert.equal(worthAsking('needs_you', [report.fields[1]]), false);
  assert.equal(TRIES, 3);
});

test('the page sent: open and required fields, errors, buttons, steps tried', () => {
  const page = stuckPage({
    problem: 'stuck',
    url: 'https://acme.wd5.myworkdayjobs.com/x',
    report,
    errors: ['Errors Found'],
    fieldErrors: [{ label: 'First name', error: 'This field is required' }],
    buttons: ['Save and Continue', 'Back', 'Back', ''],
    tried: ['click: Close'],
  });
  assert.equal(page.fields.length, 2);
  assert.ok(page.fields.every((f) => !f.label.includes('sponsorship')));
  assert.equal(page.fields[1].reason, 'This field is required');
  assert.deepEqual(page.buttons, ['Save and Continue', 'Back']);
  assert.ok(page.errors.includes('First name: This field is required'));
});

test("the board's step is checked again", () => {
  const page = stuckPage({ problem: 'needs_you', report, buttons: ['Save and Continue', 'Submit', 'Close'], tried: ['click: Close'] });
  assert.deepEqual(usable({ type: 'click', button: 'save and continue', why: 'x' }, page), { type: 'click', button: 'save and continue', why: 'x' });
  assert.equal(usable({ type: 'click', button: 'Submit' }, page), null);
  assert.equal(usable({ type: 'click', button: 'Close' }, page), null, 'already tried');
  assert.equal(usable({ type: 'click', button: 'Delete' }, page), null, 'not on the page');
  assert.deepEqual(usable({ type: 'choose', field: 'how did you hear about us?', value: 'Social Media - LinkedIn' }, page), {
    type: 'choose',
    field: 'How Did You Hear About Us?',
    value: 'Social Media - LinkedIn',
    why: '',
  });
  assert.equal(usable({ type: 'choose', field: 'Do you require sponsorship?', value: 'No' }, page), null, 'never an answer you did not give');
  assert.equal(usable({ type: 'choose', field: 'How Did You Hear About Us?', value: 'Made up' }, page), null);
  assert.equal(worthAsking('needs_you', [{ label: 'Choose your Veterans Status', intended: 'No' }]), false);
  assert.equal(usable({ type: 'give_up', why: 'x' }, page), null);
  assert.equal(stepText({ type: 'choose', field: 'A', value: 'B' }), 'choose: A: B');
  for (const b of ['Submit application', 'Apply now', 'Withdraw', 'Sign out', 'Cancel']) assert.ok(FORBIDDEN.test(b), b);
  for (const b of ['Save and Continue', 'Next', 'Close', 'OK', 'Dismiss']) assert.ok(!FORBIDDEN.test(b), b);
});

test('boxes the agent types itself: typed boxes that refused a value it had, never lists or choices', async () => {
  const { refusedBoxes } = await import('../agent/lib/assist.js');
  const report = {
    fields: [
      { id: 'm', label: 'What is your desired start date? (month)', type: 'text', datePart: 'month', reason: 'Not in this list: choose one of its options', intended: '01' },
      { id: 'p', label: 'Postal Code', type: 'text', reason: 'Not in this list: choose one of its options', intended: '02115' },
      { id: 's', label: 'State', type: 'combo', reason: 'Not in this list: choose one of its options', intended: 'Massachusetts', options: ['Massachusetts'] },
      { id: 'r', label: 'Relocate?', type: 'radio', reason: 'Not in this list: choose one of its options', intended: 'Yes' },
      { id: 'q', label: 'Why us?', type: 'textarea', reason: 'New question: answer it', intended: '' },
      { id: '', label: 'No id', type: 'text', reason: 'Not in this list: choose one of its options', intended: 'x' },
      // Workday's search picker looks like a text box: typing only searches.
      { id: 'h', label: 'How Did You Hear About Us?', type: 'text', picker: true, reason: 'Not in this list: choose one of its options', intended: 'LinkedIn' },
    ],
  };
  assert.deepEqual(refusedBoxes(report).map((f) => f.id), ['m', 'p']);
});

test('the page it stopped on is saved without your answers', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../agent/lib/chrome.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async savePage()'), src.indexOf('async savePage()') + 2500);
  assert.match(body, /removeAttribute\('value'\)/);
  assert.match(body, /textContent = ''/);
  assert.match(body, /script,style,svg,noscript,iframe/);
  assert.match(body, /join\(HOME, 'pages'\)/);
  assert.match(src, /if \(open\.length\) \{\s*await this\.savePage\(\);/);
  // …and the page a send found unlike your approval.
  assert.match(src, /if \(r && !r\.ok\) await this\.savePage\(\);/);
});

test('AI context helper: unrecognized empty uploads, field context, and validated attach step', async () => {
  const { fieldContext } = await import('../agent/lib/assist.js');
  const uploadReport = {
    fields: [
      {
        label: 'Upload a file (5MB max)*',
        type: 'file',
        required: true,
        group: 'Needs you',
        reason: 'Complete personally',
        step: 'My Experience',
        section: 'Resume/CV/Other Attachments',
        hint: 'You may attach your resume or any other documents.',
      },
      {
        label: 'Upload transcript',
        type: 'file',
        required: true,
        group: 'Needs you',
        value: 'transcript.pdf',
      },
      {
        label: 'How Did You Hear About Us?',
        type: 'select',
        required: true,
        group: 'Needs you',
        value: '',
        intended: 'LinkedIn',
      },
    ],
  };
  assert.equal(worthAsking('needs_you', [uploadReport.fields[0]]), true);
  assert.equal(worthAsking('needs_you', [uploadReport.fields[1]]), false, 'already filled upload');
  const page = stuckPage({ problem: 'needs_you', report: uploadReport, tried: [] });
  assert.equal(page.fields[0].step, 'My Experience');
  assert.equal(page.fields[0].section, 'Resume/CV/Other Attachments');
  assert.equal(page.fields[0].hint, 'You may attach your resume or any other documents.');
  assert.deepEqual(
    usable({ type: 'attach', field: 'Upload a file (5MB max)*', target: 'resume', why: 'Resume section' }, page),
    { type: 'attach', field: 'Upload a file (5MB max)*', target: 'resume', why: 'Resume section' }
  );
  assert.equal(usable({ type: 'attach', field: 'Upload a file (5MB max)*', target: 'transcript' }, page), null);
  assert.equal(usable({ type: 'attach', field: 'Upload transcript', target: 'resume' }, page), null);
  assert.equal(usable({ type: 'attach', field: 'How Did You Hear About Us?', target: 'resume' }, page), null);
  assert.equal(stepText({ type: 'attach', field: 'Upload a file (5MB max)*', target: 'resume' }), 'attach: Upload a file (5MB max)*: resume');
  assert.equal(
    fieldContext({ step: 'My Experience', section: 'Resume/CV/Other Attachments', label: 'Upload a file (5MB max)*' }),
    'My Experience · Resume/CV/Other Attachments'
  );
  assert.equal(
    fieldContext({ step: 'My Experience', section: 'Education', row: 'Education 2', label: 'Field of Study*' }),
    'My Experience · Education · Education 2'
  );
  assert.equal(
    fieldContext({ step: 'My Experience', section: 'Education', row: 'Education 2', label: 'Field of Study*' }, { includeRow: false }),
    'My Experience · Education'
  );
});

test('headless browser options use --headless=new and hide automation signals', async () => {
  const { launchOptions } = await import('../agent/lib/chrome.js');
  const opts = launchOptions(
    { browser: 'chromium', headless: true, extensionDir: '/ext' },
    { exe: process.execPath, major: '156', platform: 'win32' }
  );
  assert.equal(opts.headless, false);
  assert.ok(opts.ignoreDefaultArgs.includes('--enable-automation'));
  assert.ok(opts.args.includes('--headless=new'));
  assert.ok(opts.args.includes('--disable-blink-features=AutomationControlled'));
  assert.ok(opts.args.includes('--window-size=1440,900'));
  assert.ok(opts.args.includes('--screen-info={1440x900}'));
  assert.match(opts.userAgent, /Chrome\/156\.0\.0\.0/);
  assert.ok(!/HeadlessChrome/.test(opts.userAgent));

  const headed = launchOptions(
    { browser: 'chromium', headless: false, extensionDir: '/ext' },
    { exe: process.execPath, major: '156', platform: 'linux' }
  );
  assert.equal(headed.headless, false);
  assert.ok(!headed.args.includes('--headless=new'));
  assert.equal(headed.userAgent, undefined);

  const chrome = launchOptions(
    { browser: 'chrome', headless: true, extensionDir: '/ext' },
    { platform: 'win32' }
  );
  assert.equal(chrome.channel, 'chrome');
  assert.ok(chrome.ignoreDefaultArgs.includes('--enable-automation'));
  assert.ok(chrome.ignoreDefaultArgs.includes('--disable-extensions'));
  assert.ok(chrome.args.includes('--headless=new'));
});

test('a box the page calls empty though it shows an answer can be typed again, its private answer never sent', () => {
  const page = stuckPage({
    problem: 'stuck',
    report: { fields: [
      { label: 'What are your salary expectations?*', type: 'textarea', required: true, group: 'Filled', value: '130000' },
      { label: 'Desired pay', type: 'text', required: true, group: 'Needs you', value: '' },
      { label: 'Why us?', type: 'textarea', required: true, group: 'Filled', value: 'Because' },
    ] },
    fieldErrors: [{ label: 'What are your salary expectations?*', error: 'is required and must have a value', held: true }],
  });
  assert.deepEqual(page.fields.map((f) => f.label), ['What are your salary expectations?*', 'Why us?'], 'a private box with nothing in it stays out');
  assert.equal(page.fields[0].filled, true);
  assert.ok(!JSON.stringify(page).includes('130000'));
  assert.deepEqual(usable({ type: 'retype', field: 'what are your salary expectations?*', why: 'x' }, page), { type: 'retype', field: 'What are your salary expectations?*', why: 'x' });
  assert.equal(usable({ type: 'retype', field: 'Why us?' }, page), null, 'the page didn’t mark it');
  assert.equal(stepText({ type: 'retype', field: 'A' }), 'retype: A');
  assert.equal(usable({ type: 'retype', field: 'What are your salary expectations?*' }, { ...page, tried: ['retype: What are your salary expectations?*'] }), null, 'once');
});
