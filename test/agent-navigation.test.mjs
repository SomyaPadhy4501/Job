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
