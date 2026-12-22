import test from 'node:test';
import assert from 'node:assert/strict';
import { actionFor, routeKey } from '../agent/lib/navigation.js';
import { Browser } from '../agent/lib/chrome.js';
import { DEFAULTS } from '../agent/lib/config.js';

const origin = 'https://careers.example.org';
const kind = (text, phase = 'entry', extra = {}) => actionFor({ text, ...extra }, phase, origin);

test('unfamiliar employer controls only advance the intended phase', () => {
  for (const text of ['Open application form', 'Continue as guest', 'Resume my application', 'Access the job application'])
    assert.equal(kind(text), 'entry');
  for (const text of ['Next: Education', 'Continue to review', 'Go to step 2', 'Review your application', 'Proceed to contact information'])
    assert.equal(kind(text, 'step'), 'step');
  assert.equal(kind('Close', 'dialog', { dialog: true }), 'dismiss');
  assert.equal(kind('Close', 'dialog'), '');
  assert.equal(kind('Continue to review'), '');
  assert.equal(kind('Open application form', 'step'), '');
});

test('neither a misleading destination nor a model suggestion can authorize a final or sensitive action', () => {
  for (const text of ['Submit', 'Apply now', 'Send CV', 'Finish', 'Delete', 'Agree', 'Sign in with Google', 'Next and submit', 'Confirm', 'Verify email', 'Buy', 'Upload resume', 'Continue with LinkedIn']) {
    for (const phase of ['entry','step','dialog']) assert.equal(kind(text, phase, { dialog: true }), '');
  }
  for (const href of ['javascript:alert(1)', 'https://other.example.org/', origin + '/%73ubmit', origin + '/oauth', origin + '/?action=withdraw']) {
    assert.equal(kind('Open application form', 'entry', { href }), '');
  }
  for (const flag of ['submit','download','disabled','unsafe','inForm','hasFields'])
    assert.equal(kind('Open application form', 'entry', { [flag]: true }), '');
  assert.equal(kind('Review your application', 'step', { submit: true }), '');
});

test('route replay cannot cross jobs, phases, destinations or form signatures', () => {
  const a = { text:'Open application form', kind:'entry', href:origin+'/start' };
  const key = routeKey('1','entry','posting',[a]);
  for (const args of [['2','entry','posting',[a]],['1','step','posting',[a]],['1','entry','other',[a]],
    ['1','entry','posting',[{ ...a, href: origin+'/other' }]], ['1','entry','posting',[a,a]]])
    assert.notEqual(routeKey(...args), key);
  assert.match(key, /^[0-9a-f]{64}$/);
});

test('visual navigation respects blocked job boards and identity providers', () => {
  const b = new Browser(DEFAULTS, 'test');
  assert.equal(b.allowedSite(origin), true);
  for (const host of ['login.linkedin.com','accounts.google.com','indeed.com','glassdoor.com','jobs.monster.com','ziprecruiter.com','wellfound.com','jobs.icims.com','login.microsoftonline.com'])
    assert.equal(b.allowedSite('https://' + host + '/jobs'), false);
});

test('short resume controls must belong to an existing draft dialog', () => {
  for (const label of ['Resume', 'Continue', 'Return to draft']) {
    assert.equal(kind(label, 'entry', { dialog: true, draft: true }), 'entry');
    for (const other of [{}, { dialog: true }, { draft: true }, { dialog: true, draft: true, submit: true }])
      assert.equal(kind(label, 'entry', other), '');
  }
});

test('Workday security interstitials are identified without treating job descriptions as challenges', async () => {
  const { securityCheck } = await import('../agent/lib/rules.js');
  assert.ok(securityCheck('Security Check\n\nSupport ID: example'));
  assert.ok(securityCheck('Security Check'));
  assert.equal(securityCheck('Research Engineer\nSecurity check required for employment'), false);
});

test('an Apply is recognized by its visible text and a label that only adds the job title', async () => {
  const { applyControl } = await import('../agent/lib/rules.js');
  for (const [text, label] of [['Apply', ''], ['APPLY', 'Apply to job'], ['Apply', 'Apply to Staff Data Scientist, Rider Experience'],
    ['Apply now', 'Apply now'], ['', 'Apply now'], ["I'm interested", '']])
    assert.ok(applyControl(text, label), `${text} / ${label}`);
  for (const [text, label] of [['SAVE', 'Apply to job'], ['Share', 'Apply to job'], ['Apply', 'Submit application'],
    ['Apply', 'Apply with LinkedIn'], ['Apply', 'Apply to job and sign in'], ['Submit application', ''], ['', 'Apply with Indeed'], ['Apply', 'Save job']])
    assert.equal(applyControl(text, label), false, `${text} / ${label}`);
});

test('job boards that list other employers never count as the application, and outside accounts are named', async () => {
  const { aggregator, identityProvider } = await import('../agent/lib/rules.js');
  assert.ok(aggregator('https://builtin.com/job/lead-ai-platform-engineer/11776423'));
  assert.ok(aggregator('https://www.builtin.com/job/x/1'));
  for (const u of ['https://notbuiltin.com/job/1', 'https://massmutual.wd1.myworkdayjobs.com/x', 'not a url']) assert.equal(aggregator(u), false);
  assert.equal(identityProvider('https://jobs.apple.com/en-us/details/1'), 'Apple ID');
  assert.equal(identityProvider('https://www.google.com/about/careers/applications/jobs/results/1'), 'Google account');
  assert.equal(identityProvider('https://login.microsoftonline.com/x'), 'Microsoft account');
  for (const u of ['https://careers.oracle.com/x', 'https://amazon.jobs/en/jobs/1', 'https://notgoogle.com/x']) assert.equal(identityProvider(u), '');
});

test('a bot check page is told apart from a real form with an invisible widget', async () => {
  const { botWall } = await import('../agent/lib/rules.js');
  assert.ok(botWall({ title: 'Just a moment...', text: 'One more step Please complete a security check to continue', frames: [] }));
  assert.ok(botWall({ title: 'x', text: '', frames: ['https://jobs.example.com/a', 'https://geo.captcha-delivery.com/captcha/?initialCid=1'] }));
  assert.ok(botWall({ title: 'Careers', text: 'Verify you are human', frames: [] }));
  assert.ok(botWall({ title: 'Careers', text: 'Loading', frames: ['https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/f/1'] }));
  const form = 'First name Last name Email Phone Resume '.repeat(30);
  assert.equal(botWall({ title: 'Apply', text: form, frames: ['https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/f/1', 'https://www.google.com/recaptcha/api2/bframe'] }), false);
  assert.equal(botWall({ title: 'Software Engineer', text: 'Security clearance required. Verify identity on day one.', frames: [] }), false);
});
