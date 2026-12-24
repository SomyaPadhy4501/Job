// What the apply agent learns per site, and your replies to its form on the
// Queue page (agent/lib/lessons.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.JOBBOARD_AGENT_HOME = mkdtempSync(join(tmpdir(), 'agent-lessons-'));
const { Lessons, parseReply, heldNote, boardTrouble, noLockout } = await import('../agent/lib/lessons.js');

const HPE = 'hpe.wd5.myworkdayjobs.com';

test('the form reply is read from the note', () => {
  assert.equal(parseReply('Filled, but: something'), null);
  assert.deepEqual(parseReply('You answered the form. [form: signin=self]'), { signin: 'self' });
  // An old "submit=yes" no longer means anything: only your approval on
  // the Queue page sends an application.
  assert.deepEqual(parseReply('[form: signin=retry; submit=yes]'), { signin: 'retry' });
  // Anything else in the tag is ignored.
  assert.deepEqual(parseReply('[form: signin=hack; submit=maybe]'), { signin: '' });
});

test('a failed sign-in is held on every job at that site until you answer', () => {
  const home = mkdtempSync(join(tmpdir(), 'lessons-'));
  const l = new Lessons(home);
  assert.equal(l.signInPlan(HPE, null), 'try');
  l.signInFailed(HPE, { why: 'Still on the sign-in step.', pageSays: 'Wrong email address or password.' });
  // Kept on disk: a new run (another HPE job) knows it.
  const again = new Lessons(home);
  assert.equal(again.signInPlan(HPE, null), 'hold');
  assert.equal(again.signInPlan('other.wd1.myworkdayjobs.com', null), 'try');
  assert.equal(again.signInPlan(HPE, { signin: 'retry' }), 'try');
  assert.equal(again.signInPlan(HPE, { signin: 'self' }), 'self');
  assert.match(heldNote(HPE, again.get(HPE)), /^Sign-in needed: .*Wrong email address or password/);
  // Once it works, the hold is gone.
  again.signInWorked(HPE, 'you');
  assert.equal(new Lessons(home).signInPlan(HPE, null), 'try');
  assert.ok(JSON.parse(readFileSync(join(home, 'lessons.json'), 'utf8'))[HPE].signIn.ok);
});

test('a sign-in the board failed (not the site) holds nothing back', () => {
  const MGB = 'massgeneralbrigham.wd1.myworkdayjobs.com';
  const home = mkdtempSync(join(tmpdir(), 'lessons-'));
  const l = new Lessons(home);
  // The extension's words when the board timed out or was unreachable, and
  // the site said nothing: no password was refused.
  for (const why of [
    'The job board took too long to answer. Try again in a moment.',
    'Could not reach the job board. Check your connection, then try again.',
    'The job board turned this connection off. Open the board’s Autofill page and click Connect.',
  ]) {
    assert.equal(boardTrouble({ why, pageSays: '' }), true, why);
    l.signInFailed(MGB, { why, pageSays: '' });
    assert.equal(new Lessons(home).signInPlan(MGB, null), 'try', why);
  }
  // The site said something: that's about the login, and it's held.
  assert.equal(boardTrouble({ why: 'The job board took too long to answer.', pageSays: 'Wrong email address or password.' }), false);
  assert.equal(boardTrouble({ why: 'Still on the sign-in step.', pageSays: '' }), false);
  l.signInFailed(MGB, { why: 'Still on the sign-in step.', pageSays: 'Wrong email address or password.' });
  assert.equal(new Lessons(home).signInPlan(MGB, null), 'hold');
});

test('a hold an older agent kept for a board timeout is let go', () => {
  const MGB = 'massgeneralbrigham.wd1.myworkdayjobs.com';
  const home = mkdtempSync(join(tmpdir(), 'lessons-'));
  // lessons.json as agent 1.6.2 left it after the board timed out mid sign-in.
  writeFileSync(
    join(home, 'lessons.json'),
    JSON.stringify({
      [MGB]: {
        signIn: { ok: false, why: 'The job board took too long to answer. Try again in a moment.', pageSays: '', at: '2026-12-18T23:20:39.727Z' },
        at: '2026-12-18T23:20:39.728Z',
      },
    })
  );
  assert.equal(new Lessons(home).signInPlan(MGB, null), 'try');
});

test('the 10-minute brake and a verify-your-email step are not failed logins', () => {
  const NVS = 'novartis.wd3.myworkdayjobs.com';
  const home = mkdtempSync(join(tmpdir(), 'lessons-'));
  const l = new Lessons(home);
  const brake =
    'The agent stopped signing in here after several tries in 10 minutes. Once that’s sorted on the site (if it needs you), send it back to the agent from the Queue page.';
  const verify = {
    why: 'The site says: “An email has been sent to you. Please verify your account.” Your account at novartis.wd3.myworkdayjobs.com needs its email verified',
    pageSays: 'An email has been sent to you. Please verify your account.',
  };
  for (const stop of [{ why: brake, pageSays: '' }, { why: 'Too many sign-in attempts here. Sign in yourself.', pageSays: '' }, verify]) {
    assert.equal(noLockout(stop), true, stop.why);
    l.signInFailed(NVS, stop);
    assert.equal(new Lessons(home).signInPlan(NVS, null), 'try', 'plain Try again goes on: ' + stop.why);
  }
  // A refused password is still held, and the brake that follows it doesn't
  // replace it with something that would let it go.
  l.signInFailed(NVS, { why: 'Still on the sign-in step.', pageSays: 'Wrong email address or password.' });
  l.signInFailed(NVS, { why: brake + ' The site said: “Wrong email address or password.”', pageSays: '' });
  assert.equal(new Lessons(home).signInPlan(NVS, null), 'hold');
  assert.match(new Lessons(home).get(NVS).signIn.pageSays, /Wrong email/);
  assert.equal(noLockout({ why: 'Still on the sign-in step.', pageSays: 'Wrong email address or password.' }), false);
});

test('a brake hold an older agent kept is let go (Novartis, 2026-12-22)', () => {
  const NVS = 'novartis.wd3.myworkdayjobs.com';
  const home = mkdtempSync(join(tmpdir(), 'lessons-'));
  writeFileSync(
    join(home, 'lessons.json'),
    JSON.stringify({
      [NVS]: {
        signIn: {
          ok: false,
          why: 'The agent stopped signing in here after several tries in 10 minutes. Once that’s sorted on the site (if it needs you), send it back to the agent from the Queue page.',
          pageSays: '',
          at: '2026-12-22T03:23:06.264Z',
        },
      },
    })
  );
  assert.equal(new Lessons(home).signInPlan(NVS, null), 'try');
});

test('your retry reaches the extension as a fresh start for the site', () => {
  const pipe = readFileSync(new URL('../agent/lib/pipeline.js', import.meta.url), 'utf8');
  assert.match(pipe, /browser\.freshSignIn = reply\?\.signin === 'retry'/);
  const chrome = readFileSync(new URL('../agent/lib/chrome.js', import.meta.url), 'utf8');
  assert.match(chrome, /agentAccounts\(a\), \{ hosts, minutes, fresh: this\.freshSignIn \|\| '' \}/);
  const bridge = readFileSync(new URL('../extension/agent-bridge.js', import.meta.url), 'utf8');
  assert.match(bridge, /agentAccounts = async \(\{ hosts = \[\], minutes = 30, fresh = '' \}/);
  const api = readFileSync(new URL('../extension/autofill-api.js', import.meta.url), 'utf8');
  assert.match(api, /if \(agentRun\) \{[\s\S]{0,200}agentAccounts\?\.fresh[\s\S]{0,400}grants: \[\], failed: false/);
  // Queue: no bare Try again on a sign-in stop (its form sends the choice).
  const queue = readFileSync(new URL('../web/src/pages/Queue.jsx', import.meta.url), 'utf8');
  assert.match(queue, /state === 'needs' && !autoItem && !tailor && !formFor\(item\)\.signIn &&/);
});

test('a direct link that showed no form is skipped next time', () => {
  const l = new Lessons(mkdtempSync(join(tmpdir(), 'lessons-')));
  assert.equal(l.postingFirst('jobs.lever.co'), false);
  l.update('jobs.lever.co', { postingFirst: true });
  assert.equal(l.postingFirst('jobs.lever.co'), true);
});

test('questions that needed real typing are kept for the site, as labels only', () => {
  const home = mkdtempSync(join(tmpdir(), 'lessons-'));
  const l = new Lessons(home);
  assert.deepEqual(l.typedNeeded('acme.wd5.myworkdayjobs.com'), []);
  l.typedWorked('acme.wd5.myworkdayjobs.com', ['Salary?*', '  Salary?* ', 'Why us?']);
  l.typedWorked('acme.wd5.myworkdayjobs.com', []);
  assert.deepEqual(new Lessons(home).typedNeeded('ACME.wd5.myworkdayjobs.com'), ['Salary?*', 'Why us?']);
  assert.deepEqual(l.typedNeeded('other.wd5.myworkdayjobs.com'), []);
});
