// agent/lib/loop.js: the fill loop's budgets, revisits, drift and repair
// choices. Pure; no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BUDGET, Progress, drifted, keepLabels, pickBox, repairable, sameAnswer, sameMarks, typedOnes, isSubmitRequest, submitPlan, nextSubmitAction } from '../agent/lib/loop.js';

test('the page format of the same answer is not a change', () => {
  assert.ok(sameAnswer('2025550100', '(202) 555-0100'));
  assert.ok(sameAnswer('Pat@Example.invalid', 'pat@example.invalid'));
  assert.ok(sameAnswer('  Pat   Example ', 'Pat Example'));
  assert.ok(!sameAnswer('Example', 'Parsedwrong'));
  assert.ok(!sameAnswer('May 2024', 'May 2025'));
  assert.ok(!sameAnswer('', '---'), 'nothing to compare is not the same answer');
});

test('drifted: filled text boxes the site changed, nothing else', () => {
  const fields = [
    { id: 'ln', type: 'text', label: 'Last Name', value: 'Example' },
    { id: 'ph', type: 'tel', label: 'Phone', value: '2025550100' },
    { id: 'pw', type: 'password', label: 'Password', value: '(set)' },
    { id: 'mm', type: 'text', label: 'Month', value: '05', datePart: 'month' },
    { id: 'src', type: 'select-one', label: 'Source', value: 'Career site' },
    { id: 'empty', type: 'text', label: 'Middle', value: '' },
    { id: 'gone', type: 'text', label: 'Gone', value: 'x' },
    { type: 'text', label: 'No id', value: 'x' },
  ];
  const dom = { ln: 'Parsedwrong', ph: '(202) 555-0100', pw: '', mm: '06', src: 'Other', empty: 'typed by the site' };
  assert.deepEqual(drifted(fields, dom).map((f) => f.id), ['ln']);
  assert.deepEqual(drifted(fields, { ...dom, ln: 'Example' }), []);
  assert.deepEqual(drifted(), []);
});

test('repairable: a marked field the fill had a typed answer for, matched once by label', () => {
  const fields = [
    { id: 'fn', type: 'text', label: 'First Name', value: 'Pat' },
    { id: 'src', type: 'text', label: 'How Did You Hear About Us?', value: '' },
    { id: 'c1', type: 'text', label: 'Company', value: 'A' },
    { id: 'c2', type: 'text', label: 'Company', value: 'B' },
    { id: 'auth', type: 'select-one', label: 'Authorized', value: 'Yes' },
  ];
  const errors = [
    { label: 'first name', error: 'required' },
    { label: 'How Did You Hear About Us?', error: 'required' },
    { label: 'Company', error: 'required' },
    { label: 'Authorized', error: 'required' },
    { label: '', error: 'x' },
  ];
  assert.deepEqual(repairable(errors, fields).map((f) => f.id), ['fn']);
});

test('a search-and-pick box is never read back or typed into again (Verizon, Country Phone Code)', () => {
  // Workday's prompt shows the pick as a tag and empties its box: the
  // report's value is the tag, the box reads "".
  const fields = [
    { id: 'cpc', type: 'text', picker: true, label: 'Country Phone Code', value: 'United States of America (+1)' },
    { id: 'st', type: 'combo', label: 'State', value: 'Massachusetts' },
    { id: 'ln', type: 'text', label: 'Last Name', value: 'Example' },
  ];
  const dom = { cpc: '', st: 'Mass', ln: 'Parsedwrong' };
  assert.deepEqual(drifted(fields, dom).map((f) => f.id), ['ln']);
  assert.ok(pickBox(fields[0]) && pickBox(fields[1]) && !pickBox(fields[2]) && !pickBox(undefined));
  const errors = fields.map((f) => ({ label: f.label, error: 'required' }));
  assert.deepEqual(repairable(errors, fields).map((f) => f.id), ['ln']);
});

test('keepLabels: a page filled again keeps what the first fill said about each answer', () => {
  const first = {
    items: [
      { label: 'Why us?', type: 'textarea', value: 'Drafted words', group: 'AI drafts', reason: 'Written by AI: read it' },
      { label: 'Phone Device Type', type: 'select', value: 'Mobile', group: 'Filled', reason: 'Your phone, as a mobile number' },
      { label: 'Address Line 2', type: 'text', value: '', group: 'Skipped', reason: 'Not in your profile' },
      { label: 'Last Name', type: 'text', value: 'Example', group: 'Filled', reason: '' },
    ],
  };
  const again = {
    items: [
      { label: 'Why us?', type: 'textarea', value: 'Drafted words', group: 'Skipped', reason: 'Already answered' },
      { label: 'Phone Device Type', type: 'select', value: 'Mobile', group: 'Skipped', reason: 'Already answered' },
      { label: 'Address Line 2', type: 'text', value: '', group: 'Skipped', reason: 'Not in your profile' },
      { label: 'Last Name', type: 'text', value: 'Changed', group: 'Skipped', reason: 'Already answered' },
    ],
  };
  const kept = keepLabels(first, again).items;
  assert.deepEqual(kept.map((f) => f.group), ['AI drafts', 'Filled', 'Skipped', 'Skipped']);
  assert.equal(kept[0].reason, 'Written by AI: read it', 'an AI draft stays marked for your review');
  assert.equal(kept[3].reason, 'Already answered', 'a value that changed is what the page shows now');
  assert.equal(keepLabels(undefined, again), again);
  assert.deepEqual(keepLabels(first, { ok: false, budget: 'step_limit' }), { ok: false, budget: 'step_limit' });
});

test('Progress: a page seen again once is fine, a third time is a circle', () => {
  const p = new Progress();
  assert.equal(p.enter('a'), '');
  assert.equal(p.enter('b'), '');
  assert.equal(p.enter('a'), '', 'back once to fix something');
  assert.equal(p.enter('b'), '');
  assert.equal(p.enter('a'), 'no_progress');
  assert.equal(new Progress({ budget: { revisits: 0 } }).enter('x'), '');
});

test('Progress: actions per page reset on a new page; the time limit stops it', () => {
  let t = 0;
  const p = new Progress({ now: () => t, budget: { actionsPerPage: 2 } });
  p.enter('a');
  assert.equal(p.act(), '');
  assert.equal(p.act(), '');
  assert.equal(p.act(), 'step_limit');
  p.enter('b');
  assert.equal(p.act(), '', 'a new page starts its own count');
  t = BUDGET.activeMs;
  assert.equal(p.act(), 'time_limit');
  assert.equal(p.enter('c'), 'time_limit');
  p.repaired('drift', ['Last Name']);
  assert.deepEqual(p.stats(), { pages: 3, actions: 5, repairs: ['drift'], ms: BUDGET.activeMs });
});

test('the browser loop uses the budget, the read-back and the repair', () => {
  const src = readFileSync(new URL('../agent/lib/chrome.js', import.meta.url), 'utf8');
  assert.match(src, /progress\.enter\(where\.key\)/);
  assert.match(src, /await this\.holdValues\(report, progress\)/);
  assert.match(src, /repairable\(moved\.fields, report\.fields\)/);
  const pipe = readFileSync(new URL('../agent/lib/pipeline.js', import.meta.url), 'utf8');
  for (const stop of ['drift', 'no_progress', 'step_limit', 'time_limit']) assert.match(pipe, new RegExp(`\\b${stop}: \\(`), stop + ' has words');
});

test('the browser loop reads boxes back as the extension does, and looks at open questions again once', () => {
  const src = readFileSync(new URL('../agent/lib/chrome.js', import.meta.url), 'utf8');
  const values = src.slice(src.indexOf('async values()'), src.indexOf('async values()') + 1400);
  for (const box of ['data-uxi-widget-type="selectinput"', 'data-automation-id="searchBox"', 'role="combobox"'])
    assert.ok(values.includes(box), box + ' is left out of the read-back');
  assert.match(values, /!el\.matches\(pick\)/);
  // Before the helper or you are asked: a moment, the page filled again.
  const fill = src.slice(src.indexOf('async fillPages('), src.indexOf('async holdValues('));
  assert.match(fill, /if \(open\.length\) \{\s*const asked = open\.map/);
  assert.ok(fill.indexOf("progress.repaired('recheck'") < fill.indexOf("worthAsking('needs_you'"), 'looked at again before the helper');
  assert.equal((fill.match(/keepLabels\(report, /g) || []).length, 3, 'every refill keeps the first fill\'s labels');
  // A pasted link (no job on the board) asks for no match.
  const pipe = readFileSync(new URL('../agent/lib/pipeline.js', import.meta.url), 'utf8');
  assert.match(pipe, /item\.jobId != null && item\.jobId !== ''\) match = await portal\.match/);
});

test('POST-gated Submit loop: detects real submit requests, plans press order, never retries after a POST (R-A6)', () => {
  const pageUrl = 'https://verizon.wd12.myworkdayjobs.com/en-US/verizon-careers/job/R-1/apply';
  assert.equal(isSubmitRequest({ method: 'POST', url: 'https://verizon.wd12.myworkdayjobs.com/wday/cxs/verizon/submit', pageUrl }), true);
  assert.equal(isSubmitRequest({ method: 'PUT', url: 'https://api.greenhouse.io/v1/applications', pageUrl: 'https://boards.greenhouse.io/acme/jobs/1' }), true);
  assert.equal(isSubmitRequest({ method: 'GET', url: 'https://verizon.wd12.myworkdayjobs.com/wday/cxs/verizon/submit', pageUrl }), false);
  assert.equal(isSubmitRequest({ method: 'POST', url: 'https://www.google-analytics.com/g/collect', pageUrl }), false);
  assert.equal(isSubmitRequest({ method: 'POST', url: 'https://verizon.wd12.myworkdayjobs.com/api/telemetry/events', pageUrl }), false);
  assert.equal(isSubmitRequest({ method: 'POST', url: 'https://other.example/submit', pageUrl }), false);

  assert.deepEqual(submitPlan({ covered: false }), ['click', 'script', 'mouse']);
  assert.deepEqual(submitPlan({ covered: true, coverTransparent: true, hasClickFilter: true }), ['mouse', 'script']);
  assert.deepEqual(submitPlan({ covered: true, coverTransparent: true, hasClickFilter: false }), ['script', 'mouse']);
  assert.deepEqual(submitPlan({ covered: true, coverTransparent: false }), []);

  assert.equal(nextSubmitAction({ confirmed: true, postsSent: 1, stillHasSubmit: true, attemptsLeft: 1 }), 'confirmed');
  assert.equal(nextSubmitAction({ captcha: true, stillHasSubmit: true, attemptsLeft: 1 }), 'captcha');
  assert.equal(nextSubmitAction({ errors: ['Required'], stillHasSubmit: true, attemptsLeft: 1 }), 'error');
  assert.equal(nextSubmitAction({ postsSent: 1, stillHasSubmit: true, attemptsLeft: 2 }), 'wait_or_unclear', 'never retry once a POST fired');
  assert.equal(nextSubmitAction({ postsSent: 0, stillHasSubmit: true, attemptsLeft: 1 }), 'retry', 'proven not sent: safe to try next method');
  assert.equal(nextSubmitAction({ postsSent: 0, stillHasSubmit: false, attemptsLeft: 1 }), 'unclear', 'button vanished: do not retry');
  assert.equal(nextSubmitAction({ postsSent: 0, stillHasSubmit: true, attemptsLeft: 0 }), 'unclear');
});

test('typedOnes: named boxes that hold an answer and are typed into, by id or label', () => {
  const fields = [
    { id: 'sal', type: 'textarea', label: 'Salary expectations?*', value: '130000' },
    { id: 'src', type: 'text', label: 'Source', value: 'x', picker: true },
    { id: 'auth', type: 'combo', label: 'Authorized?', value: 'Yes' },
    { id: 'mm', type: 'text', label: 'Month', value: '05', datePart: 'month' },
    { id: 'why', type: 'textarea', label: 'Why us?', value: '' },
  ];
  assert.deepEqual(typedOnes(['salary expectations?*', 'Source', 'Authorized?', 'Month', 'Why us?'], fields).map((f) => f.id), ['sal']);
  assert.deepEqual(typedOnes([{ id: 'sal', label: 'worded another way' }], fields).map((f) => f.id), ['sal']);
  assert.deepEqual(typedOnes([], fields), []);
});

test('sameMarks: the same marked fields in any order, never two empty lists', () => {
  assert.ok(sameMarks([{ label: 'A' }, { label: 'B ' }], [{ label: 'b' }, { label: 'a' }]));
  assert.ok(!sameMarks([{ label: 'A' }], [{ label: 'A' }, { label: 'B' }]));
  assert.ok(!sameMarks([], []));
});
