// The apply agent's auto-submit rules (agent/lib/rules.js) and its portal
// client's pacing (agent/lib/portal.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The agent logs to its home folder: a temporary one, never yours.
process.env.JOBBOARD_AGENT_HOME = mkdtempSync(join(tmpdir(), 'agent-rules-'));
const { decide, applicationUrl, atsOf } = await import('../agent/lib/rules.js');
const { DEFAULTS } = await import('../agent/lib/config.js');
const { Portal } = await import('../agent/lib/portal.js');

const config = { ...DEFAULTS, mode: 'submit' };
const field = (over) => ({ label: 'First name', kind: 'profile', type: 'text', required: true, group: 'Filled', reason: '', value: 'Pat', blank: false, ...over });
function clean(over = {}) {
  return {
    config,
    item: { id: 'i1', status: 'prepared', jobId: 7 },
    match: {
      job: { id: 7, titleOnly: false },
      checks: [{ kind: 'sponsorship', status: 'ok', text: 'Sponsors.' }],
      resumes: [{ id: 'r1', readable: true, score: 88 }],
      pick: { resumeId: 'r1', weak: false },
    },
    fill: {
      ok: true,
      ats: 'greenhouse',
      resumeId: 'r1',
      fields: [
        field(),
        field({ label: 'Email', value: 'pat@example.invalid' }),
        field({ label: 'Resume', kind: 'resume', type: 'file', value: 'resume.pdf' }),
        field({ label: 'Gender', kind: 'eeo', required: false, group: 'Skipped', reason: 'Not in your profile', value: '', blank: true }),
      ],
    },
    page: { ats: 'greenhouse', captcha: false, passwordFields: 0, steps: 1, submitButtons: 1 },
    submitsLeft: 3,
    submittedThisRun: 0,
    ...over,
  };
}

test('a full match with a complete form is submitted', () => {
  const d = decide(clean());
  assert.deepEqual(d.reasons, []);
  assert.equal(d.submit, true);
  assert.equal(d.next, 'submit');
});

test('dry run makes the same decision but never submits', () => {
  const d = decide(clean({ config: { ...config, mode: 'dry_run' } }));
  assert.equal(d.wouldSubmit, true);
  assert.equal(d.submit, false);
  assert.equal(d.next, 'prepared');
});

test('every rule can stop it', () => {
  const cases = {
    'low score': { match: { ...clean().match, resumes: [{ id: 'r1', readable: true, score: 60 }] } },
    'weak pick': { match: { ...clean().match, pick: { resumeId: 'r1', weak: true } } },
    'title only': { match: { ...clean().match, job: { id: 7, titleOnly: true } } },
    'blocking check': { match: { ...clean().match, checks: [{ kind: 'restriction', status: 'block', text: 'Citizens only.' }] } },
    'warning': { match: { ...clean().match, checks: [{ kind: 'sponsorship', status: 'warn', text: 'Unknown.' }] } },
    'match for another job': { match: { ...clean().match, job: { id: 8 } } },
    'not a submit system': { page: { ...clean().page, ats: 'generic' }, fill: { ...clean().fill, ats: 'generic' } },
    'two buttons': { page: { ...clean().page, submitButtons: 2 } },
    'multi-step not finished by the agent': { page: { ...clean().page, steps: 2 } },
    'already submitted': { item: { id: 'i1', status: 'submitted_by_you', jobId: 7 } },
    'cap reached': { submitsLeft: 0 },
    'run cap': { submittedThisRun: 5 },
    'other resume': { fill: { ...clean().fill, resumeId: 'r2' } },
    'AI draft': { fill: { ...clean().fill, fields: [...clean().fill.fields, field({ label: 'Why us?', kind: 'question', group: 'AI drafts', drafted: true })] } },
    'optional needs you': { fill: { ...clean().fill, fields: [...clean().fill.fields, field({ label: 'Website', required: false, group: 'Needs you', blank: true, value: '' })] } },
    'personal kind filled': { fill: { ...clean().fill, fields: [...clean().fill.fields, field({ label: 'Acknowledge', kind: 'protected' })] } },
    'no resume upload': { fill: { ...clean().fill, fields: [field()] } },
  };
  for (const [name, over] of Object.entries(cases)) {
    const d = decide(clean(over));
    assert.equal(d.submit, false, name);
    assert.equal(d.wouldSubmit, false, name);
    assert.ok(d.reasons.length > 0, name);
  }
});

test('what the user must supply sends it to needs_you, not just a review', () => {
  for (const over of [
    { page: { ...clean().page, captcha: true } },
    { page: { ...clean().page, passwordFields: 1 } },
    { fill: { ok: false, error: 'not_connected', message: 'Connect' } },
    { fill: { ...clean().fill, fields: [...clean().fill.fields, field({ label: 'Sponsorship?', group: 'Needs you', blank: true, value: '' })] } },
    { fill: { ...clean().fill, fields: clean().fill.fields.map((f) => (f.kind === 'resume' ? { ...f, blank: true } : f)) } },
  ]) {
    const d = decide(clean(over));
    assert.equal(d.submit, false);
    assert.equal(d.next, 'needs_you');
  }
});

test('a multi-page form the agent went through to Submit can be submitted', () => {
  const over = { page: { ...clean().page, ats: 'workday', steps: 2 }, fill: { ...clean().fill, ats: 'workday', pages: 4, complete: true } };
  assert.deepEqual(decide(clean(over)).reasons, []);
  assert.equal(decide(clean({ ...over, fill: { ...over.fill, complete: false } })).submit, false);
  assert.equal(decide(clean({ ...over, config: { ...config, submitAts: ['greenhouse'] } })).submit, false);
  assert.deepEqual(decide(clean({ page: { ...clean().page, ats: 'generic' }, fill: { ...clean().fill, ats: 'generic' }, config: { ...config, submitAts: ['*'] } })).reasons, []);
});

test('allowed warnings are only the kinds the config names', () => {
  const over = { match: { ...clean().match, checks: [{ kind: 'years', status: 'warn', text: 'Asks 3 years.' }] } };
  assert.equal(decide(clean(over)).submit, false);
  assert.equal(decide(clean({ ...over, config: { ...config, allowWarnings: ['years'] } })).submit, true);
});

test('application addresses and systems', () => {
  assert.equal(applicationUrl('https://jobs.lever.co/acme/123'), 'https://jobs.lever.co/acme/123/apply');
  assert.equal(applicationUrl('https://jobs.lever.co/acme/123/apply'), 'https://jobs.lever.co/acme/123/apply');
  assert.equal(applicationUrl('https://jobs.ashbyhq.com/acme/abc'), 'https://jobs.ashbyhq.com/acme/abc/application');
  assert.equal(applicationUrl('https://job-boards.greenhouse.io/acme/jobs/1'), 'https://job-boards.greenhouse.io/acme/jobs/1');
  assert.equal(atsOf('https://job-boards.greenhouse.io/acme/jobs/1'), 'greenhouse');
  assert.equal(atsOf('https://jobs.lever.co/acme/1'), 'lever');
  assert.equal(atsOf('https://acme.wd5.myworkdayjobs.com/x'), 'workday');
  assert.equal(atsOf('https://careers.acme.com/x'), 'generic');
  // Workday: the posting's manual application (sign-in comes first).
  assert.equal(
    applicationUrl('https://hpe.wd5.myworkdayjobs.com/en-US/Jobsathpe/job/Sunnyvale-California/Cloud-Engineer-Graduate_1218395'),
    'https://hpe.wd5.myworkdayjobs.com/en-US/Jobsathpe/job/Sunnyvale-California/Cloud-Engineer-Graduate_1218395/apply/applyManually'
  );
  assert.equal(applicationUrl('https://acme.wd1.myworkdayjobs.com/site/job/X_1/apply'), 'https://acme.wd1.myworkdayjobs.com/site/job/X_1/apply');
  assert.equal(applicationUrl('https://apply.workable.com/acme/j/ABC123/'), 'https://apply.workable.com/acme/j/ABC123/apply/');
  assert.equal(
    applicationUrl('https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/12345'),
    'https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/12345/apply/email'
  );
  assert.equal(applicationUrl('https://acme.recruitee.com/o/backend-dev'), 'https://acme.recruitee.com/o/backend-dev/c/new');
  assert.equal(applicationUrl('https://acme.pinpointhq.com/postings/abc'), 'https://acme.pinpointhq.com/postings/abc/applications/new');
  assert.equal(atsOf('https://wd3.myworkdaysite.com/recruiting/acme/x'), 'workday');
  assert.equal(atsOf('https://jobs.smartrecruiters.com/Acme/1'), 'smartrecruiters');
});

test('the portal client spaces requests to the live site and caches board reads', async () => {
  let clock = 0;
  const slept = [];
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([clock, init.method, url, init.headers.Authorization || '']);
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: [], items: [] }) };
  };
  const portal = new Portal(
    { portalUrl: 'https://board.example', agentToken: 'tok', minIntervalMs: 30_000 },
    { fetchImpl, now: () => clock, sleep: async (ms) => (slept.push(ms), (clock += ms)) }
  );
  await portal.searchJobs({ search: 'rust' });
  await portal.searchJobs({ search: 'rust' }); // cached: no request
  await portal.queue();
  await portal.setStatus('i1', 'prepared', 'done');
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c[0]), [0, 30_000, 60_000]);
  assert.equal(calls[0][3], '', 'the public board gets no token');
  assert.equal(calls[1][3], 'Bearer tok');
  assert.deepEqual(slept, [30_000, 30_000]);
});

test('the portal client refuses agent calls without a token', async () => {
  const portal = new Portal({ portalUrl: 'https://board.example', agentToken: '', minIntervalMs: 0 }, { fetchImpl: async () => assert.fail('no request') });
  await assert.rejects(portal.queue(), /agent token/i);
});

test('the runner claims a job before starting and skips one Muse is filling', async () => {
  const replies = [
    [200, { claimed: true }],
    [409, { error: 'Muse is filling this one while your computer was off.', code: 'conflict' }],
    [404, { error: 'Not found.', code: 'not_found' }],
  ];
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push([init.method, url]);
    const [status, body] = replies.shift();
    return { ok: status < 400, status, statusText: '', text: async () => JSON.stringify(body) };
  };
  const portal = new Portal({ portalUrl: 'https://board.example', agentToken: 'tok', minIntervalMs: 0 }, { fetchImpl });
  assert.deepEqual(await portal.claim('a'), { claimed: true });
  assert.deepEqual(await portal.claim('b'), { claimed: false, reason: 'Muse is filling this one while your computer was off.' });
  assert.deepEqual(await portal.claim('c'), { claimed: true }, 'a board without claims lets it through');
  assert.deepEqual(urls[0], ['POST', 'https://board.example/api/agent/queue/a/claim']);
});
