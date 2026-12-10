// The apply agent's helpers (agent/lib/rules.js) and its portal client's
// pacing (agent/lib/portal.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The agent logs to its home folder: a temporary one, never yours.
process.env.JOBBOARD_AGENT_HOME = mkdtempSync(join(tmpdir(), 'agent-rules-'));
const { applicationUrl, atsOf } = await import('../agent/lib/rules.js');
const { DEFAULTS } = await import('../agent/lib/config.js');
const { Portal } = await import('../agent/lib/portal.js');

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
