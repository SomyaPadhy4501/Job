import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_REQUEST_CHARS,
  MAX_REQUESTS,
  addRequest,
  choosable,
  parseTailorTag,
  queueRequests,
  resumeKind,
  resumeLabel,
  resumeOptions,
  stripTailorTag,
  tailorBlocked,
  tailorHref,
  tailorNote,
  tailorRef,
  addLinkBody,
  lookable,
} from '../web/src/apply-choice.js';

// The board's Auto-apply step (web/src/components/ApplyFlow.jsx, TailorPanel's
// Approve): the resume an application attaches, picked before anything is
// filled, and carried to whoever fills it.

const R = (id, extra = {}) => ({ id, title: `Resume ${id}`, mimeType: 'application/pdf', fileName: `${id}.pdf`, ...extra });

test('what each resume can be: made in the LaTeX editor, a PDF read here, or a Word file', () => {
  assert.equal(resumeKind({ hasSource: true, mimeType: 'application/pdf' }), 'latex');
  assert.equal(resumeKind({ mimeType: 'application/pdf' }), 'pdf');
  assert.equal(resumeKind({ fileName: 'cv.PDF' }), 'pdf');
  assert.equal(resumeKind({ fileName: 'cv.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'other');
  assert.equal(resumeKind(null), 'other');
});

test('the resume can be picked only before anything is filled, or after a stop', () => {
  assert.deepEqual(choosable(null), { ok: true });
  assert.equal(choosable({ status: 'queued' }).ok, true);
  assert.equal(choosable({ status: 'needs_you' }).ok, true);
  assert.equal(choosable({ status: 'skipped' }).ok, true);
  assert.match(choosable({ status: 'queued', fillingBy: 'pc' }).why, /apply agent is filling it/);
  for (const s of ['filling', 'approved', 'submitting']) assert.match(choosable({ status: s }, true).why, /being filled or sent/);
  for (const s of ['submitted', 'submitted_by_you', 'submitted_by_agent']) assert.match(choosable({ status: s }).why, /applied/);
  // A filled application waiting for approval: auto-apply fills it again with
  // the new resume; the agent's keeps the one it was filled with.
  assert.equal(choosable({ status: 'prepared' }, true).ok, true);
  assert.match(choosable({ status: 'prepared' }, false).why, /waits for your approval/);
});

test('a new job is queued once, with the pick: auto-apply on a ready system, else the apply agent', () => {
  assert.deepEqual(queueRequests({ jobId: 7, item: null, auto: true, resumeId: 'r1', tailored: false }), [
    { method: 'POST', path: '/api/me/queue', body: { jobId: 7, auto: true, resumeId: 'r1', resumeTailored: false } },
  ]);
  assert.deepEqual(queueRequests({ jobId: 7, item: null, auto: false, resumeId: 'r1', tailored: true }), [
    { method: 'POST', path: '/api/me/queue', body: { jobId: 7, resumeId: 'r1', resumeTailored: true } },
  ]);
  // A board job this deploy's database doesn't have goes in as its link.
  const link = { url: 'https://boards.greenhouse.io/acme/jobs/1', title: 'SWE', company: 'Acme' };
  assert.deepEqual(queueRequests({ jobId: 7, link, item: null, auto: true, resumeId: 'r1' })[0].body, {
    jobId: 7,
    url: link.url,
    title: 'SWE',
    company: 'Acme',
    auto: true,
    resumeId: 'r1',
    resumeTailored: false,
  });
  assert.deepEqual(Object.keys(queueRequests({ jobId: 7, link: { url: '' }, item: null, auto: false })[0].body), ['jobId', 'resumeId', 'resumeTailored']);
  // The board's optimistic row isn't a real item yet.
  assert.equal(queueRequests({ jobId: 7, item: { id: 'pending-7', status: 'queued' }, auto: false, resumeId: '' })[0].path, '/api/me/queue');
});

test('a job already queued: auto-apply starts again with the pick; the agent’s job takes it and goes back in the queue', () => {
  assert.deepEqual(queueRequests({ jobId: 7, item: { id: 'q1', status: 'needs_you' }, auto: true, resumeId: '', tailored: true }), [
    { method: 'POST', path: '/api/me/queue/q1/auto', body: { resumeId: '', resumeTailored: true } },
  ]);
  assert.deepEqual(queueRequests({ jobId: 7, item: { id: 'q2', status: 'queued' }, auto: false, resumeId: 'r1' }), [
    { method: 'POST', path: '/api/me/queue', body: { jobId: 7, resumeId: 'r1', resumeTailored: false } },
  ]);
  assert.deepEqual(queueRequests({ jobId: 7, item: { id: 'q3', status: 'skipped' }, auto: false, resumeId: 'r1' }), [
    { method: 'POST', path: '/api/me/queue', body: { jobId: 7, resumeId: 'r1', resumeTailored: false } },
    { method: 'PATCH', path: '/api/me/queue/q3', body: { status: 'queued' } },
  ]);
});

test('tailoring for the step opens the LaTeX page by a full load, on the picked resume, ending in Approve', () => {
  const href = tailorHref({ jobId: 42, resumeId: '3f2c1a9e-7b4d-4c2e-9a1f-0d5e6b7c8a90', mode: 'aggressive' });
  const u = new URL(href, 'https://board.example');
  assert.equal(u.pathname, '/resumes/latex');
  assert.equal(u.searchParams.get('tailor'), '42');
  assert.equal(u.searchParams.get('from'), '3f2c1a9e-7b4d-4c2e-9a1f-0d5e6b7c8a90');
  assert.equal(u.searchParams.get('mode'), 'aggressive');
  assert.equal(u.searchParams.get('go'), '1');
  assert.equal(u.searchParams.get('apply'), '1');
  assert.equal(new URL(tailorHref({ jobId: 1, resumeId: 'x', mode: 'bold' }), 'https://b').searchParams.get('mode'), 'honest');
});

test('change requests: one line each, cut, the newest kept, an empty one changes nothing', () => {
  const one = addRequest([], '  Keep my Java\n\n bullets  ');
  assert.deepEqual(one, ['Keep my Java bullets']);
  assert.equal(addRequest(one, '   '), one);
  assert.equal(addRequest(one, 'x'.repeat(MAX_REQUEST_CHARS + 50))[1].length, MAX_REQUEST_CHARS);
  let list = [];
  for (let i = 1; i <= MAX_REQUESTS + 2; i++) list = addRequest(list, `request ${i}`);
  assert.equal(list.length, MAX_REQUESTS);
  assert.equal(list[0], 'request 3');
  assert.equal(list.at(-1), `request ${MAX_REQUESTS + 2}`);
});

test('the request limits match the server’s', () => {
  const rust = readFileSync(new URL('../crates/api/src/tailor.rs', import.meta.url), 'utf8');
  assert.match(rust, new RegExp(`pub const MAX_FEEDBACK: usize = ${MAX_REQUESTS};`));
  assert.match(rust, new RegExp(`pub const MAX_FEEDBACK_CHARS: usize = ${MAX_REQUEST_CHARS};`));
});

test('the Queue page names the resume: the tailored one, a resume, a deleted one, or the best match', () => {
  const resumes = [R('r1', { title: 'Backend' })];
  assert.match(resumeLabel({ resumeTailored: true, resumeId: 'r1', company: 'Acme' }, resumes), /tailored one for Acme$/);
  assert.equal(resumeLabel({ resumeId: 'r1' }, resumes), 'Backend');
  assert.equal(resumeLabel({ resumeId: 'gone' }, resumes), 'a resume you deleted');
  assert.equal(resumeLabel({ resumeId: null }, resumes), 'best match for the job');
});

test('the list: the company’s tailored resume first, then every resume, the best match first', () => {
  const resumes = [R('a', { title: 'Old' }), R('b', { title: 'ML', hasSource: true }), R('c', { title: 'Word', mimeType: 'application/msword', fileName: 'c.doc' })];
  const match = { resumes: [{ id: 'b', score: 81 }, { id: 'a', score: 40 }] };
  const plain = resumeOptions({ resumes, match, tailored: null });
  assert.deepEqual(plain.map((o) => [o.id, o.kind, o.score, o.rank]), [
    ['b', 'latex', 81, 0],
    ['a', 'pdf', 40, 1],
    ['c', 'other', null, 1e6],
  ]);
  const tailored = { companyKey: 'acme', resumeId: 't1', title: 'Acme - SWE - 2026-12-21 1400' };
  const withTailored = resumeOptions({ resumes, match, tailored });
  assert.equal(withTailored[0].id, 'tailored');
  assert.equal(withTailored[0].kind, 'tailored');
  assert.equal(withTailored[0].entry, tailored);
  assert.equal(withTailored.length, 4);
});

test('what can be tailored: not a Word file, and not when the company already has one (one per company)', () => {
  assert.equal(tailorBlocked({ kind: 'pdf' }, {}), '');
  assert.equal(tailorBlocked({ kind: 'latex' }, { hasTailored: false }), '');
  assert.match(tailorBlocked({ kind: 'other' }, {}), /Word file .*PDF/);
  assert.match(tailorBlocked({ kind: 'pdf' }, { hasTailored: true, company: 'Acme' }), /Acme already has a tailored resume .*one per company/);
  assert.equal(tailorBlocked({ kind: 'tailored' }, { hasTailored: true }), '');
  assert.match(tailorBlocked(null), /Pick a resume/);
});

test('background tailor note tag round-trips working/ready/review and strips cleanly for display', () => {
  const working = tailorNote('working', '', { jobId: 42, from: 'r1', mode: 'aggressive' });
  assert.deepEqual(parseTailorTag(working), { state: 'working', jobId: 42, from: 'r1', mode: 'aggressive' });
  assert.ok(!stripTailorTag(working).includes('[tailor:'));
  assert.match(stripTailorTag(working), /Tailoring your resume in the background/);

  const ready = tailorNote('ready', '', { jobId: 42, from: 'r1', mode: 'honest' });
  assert.deepEqual(parseTailorTag(ready), { state: 'ready', jobId: 42, from: 'r1', mode: 'honest' });

  const review = tailorNote('review', 'Truth check [flagged] claim', { jobId: 9, from: 'r2', mode: 'bold' });
  assert.deepEqual(parseTailorTag(review), { state: 'review', jobId: 9, from: 'r2', mode: 'honest' });
  assert.match(stripTailorTag(review), /Truth check flagged claim/);
  assert.equal(parseTailorTag('plain note'), null);

  const u = new URL(tailorHref({ jobId: 42, resumeId: 'r1', mode: 'honest', bg: true, queueId: 'q1' }), 'https://board.example');
  assert.equal(u.searchParams.get('bg'), '1');
  assert.equal(u.searchParams.get('queue'), 'q1');
  assert.equal(u.searchParams.get('go'), '1');
  assert.equal(u.searchParams.get('apply'), '1');
});

test('a pasted link: looked up once whole, tailored by its queue item, added with what was read', () => {
  for (const ok of ['https://jobs.lever.co/acme/1', ' https://careers.acme.example/x?gh_jid=1 ']) assert.equal(lookable(ok), true, ok);
  for (const no of ['', 'acme', 'http://acme.example/1', 'https://acme', 'https://', 'javascript:alert(1)', 'https://a.example/b c']) assert.equal(lookable(no), false, no);

  const item = '3f2c1a9e-7b4d-4c2e-9a1f-0d5e6b7c8a90';
  assert.deepEqual(tailorRef('42'), { jobId: 42, queueId: '' });
  assert.deepEqual(tailorRef(item.toUpperCase()), { jobId: null, queueId: item });
  for (const no of [null, '', '0', '-1', '12345678901', 'q1', item + '0', '../42']) assert.equal(tailorRef(no), null, String(no));
  const q = new URL(tailorHref({ jobId: null, queueId: item, resumeId: 'r1', mode: 'honest', bg: true }), 'https://b').searchParams;
  assert.equal(q.get('tailor'), item);
  assert.equal(q.get('queue'), item);
  // Its note names no board job, and the page still knows the item.
  assert.equal(parseTailorTag(tailorNote('ready', '', { jobId: '', from: 'r1', mode: 'honest' })).jobId, null);

  const url = 'https://jobs.lever.co/acme/1';
  // Added before the look-up is in: the server names it.
  assert.deepEqual(addLinkBody({ url, found: null, resumeId: 'r1' }), { url, resumeId: 'r1', resumeTailored: false });
  assert.deepEqual(addLinkBody({ url, found: { jobId: null }, company: 'Acme', title: 'SWE', description: 'Go.', resumeId: '', tailored: true }), {
    url, company: 'Acme', title: 'SWE', description: 'Go.', resumeId: '', resumeTailored: true,
  });
  assert.equal('description' in addLinkBody({ url, found: { jobId: null }, company: 'Acme', title: 'SWE', description: '  ' }), false);
  // The board's own job goes by its id, with the board's link.
  assert.deepEqual(addLinkBody({ url, found: { jobId: 7, url: 'https://b.example/7' }, company: 'x', title: 'y', description: 'z', resumeId: 'r1' }), {
    jobId: 7, url: 'https://b.example/7', resumeId: 'r1', resumeTailored: false,
  });
});
