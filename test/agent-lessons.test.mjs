// What the apply agent learns per site (agent/lib/lessons.js), and the
// "submit it for me" approval from the Queue page's form (agent/lib/rules.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.JOBBOARD_AGENT_HOME = mkdtempSync(join(tmpdir(), 'agent-lessons-'));
const { Lessons, parseReply, heldNote } = await import('../agent/lib/lessons.js');
const { decide } = await import('../agent/lib/rules.js');
const { DEFAULTS } = await import('../agent/lib/config.js');

const HPE = 'hpe.wd5.myworkdayjobs.com';

test('the form reply is read from the note', () => {
  assert.equal(parseReply('Filled, but: something'), null);
  assert.deepEqual(parseReply('You answered the form. [form: signin=self; submit=yes]'), { signin: 'self', submit: true });
  assert.deepEqual(parseReply('[form: signin=retry; submit=no]'), { signin: 'retry', submit: false });
  // Anything else in the tag is ignored.
  assert.deepEqual(parseReply('[form: signin=hack; submit=maybe]'), { signin: '', submit: false });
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

test('a direct link that showed no form is skipped next time', () => {
  const l = new Lessons(mkdtempSync(join(tmpdir(), 'lessons-')));
  assert.equal(l.postingFirst('jobs.lever.co'), false);
  l.update('jobs.lever.co', { postingFirst: true });
  assert.equal(l.postingFirst('jobs.lever.co'), true);
});

const field = (over) => ({ label: 'First name', kind: 'profile', type: 'text', required: true, group: 'Filled', reason: '', value: 'Pat', blank: false, ...over });
function input(over = {}) {
  return {
    config: { ...DEFAULTS, mode: 'dry_run' },
    item: { id: 'i1', status: 'queued', jobId: 7 },
    match: {
      job: { id: 7, titleOnly: false },
      checks: [{ kind: 'years', status: 'warn', text: 'Asks for 3 years.' }],
      resumes: [{ id: 'r1', readable: true, score: 60 }],
      pick: { resumeId: 'r1', weak: false },
    },
    fill: {
      ok: true,
      ats: 'workday',
      resumeId: 'r1',
      complete: true,
      pages: 3,
      fields: [
        field(),
        field({ label: 'Resume', kind: 'resume', type: 'file', value: 'resume.pdf' }),
        field({ label: 'Why HPE?', kind: 'question', value: 'From your answers' }),
      ],
    },
    page: { ats: 'workday', captcha: false, passwordFields: 0, steps: 2, submitButtons: 1 },
    submitsLeft: 3,
    ...over,
  };
}

test('your approval waives only your own calls, even in dry run', () => {
  const plain = decide(input());
  assert.equal(plain.submit, false);
  assert.equal(plain.reasons.length, 3); // score, years warning, "Why HPE?" is yours
  const ok = decide({ ...input(), approved: true });
  assert.deepEqual(ok.reasons, []);
  assert.equal(ok.submit, true);
  assert.equal(ok.next, 'submit');
});

test('your approval never waives a safety check', () => {
  const cases = {
    captcha: { page: { ...input().page, captcha: true } },
    twoButtons: { page: { ...input().page, submitButtons: 2 } },
    empty: { fill: { ...input().fill, fields: [...input().fill.fields, field({ label: 'Phone', value: '', blank: true })] } },
    ai: { fill: { ...input().fill, fields: [...input().fill.fields, field({ label: 'Cover', group: 'AI drafts', drafted: true })] } },
    cap: { submitsLeft: 0 },
    block: { match: { ...input().match, checks: [{ kind: 'sponsorship', status: 'block', text: 'No sponsorship.' }] } },
  };
  for (const [name, over] of Object.entries(cases)) {
    const d = decide({ ...input(over), approved: true });
    assert.equal(d.submit, false, name);
  }
});
