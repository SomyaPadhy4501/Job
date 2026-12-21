import test from 'node:test';
import assert from 'node:assert/strict';
import { fromProfile } from '../web/src/latex/fromProfile.js';
import { toJake } from '../web/src/latex/jake.js';
import { apply, units } from '../web/src/latex/tailor.js';
import { changedSpans, highlightChanges, inlineChange, lineDiff, rewriteStages } from '../web/src/latex/diff.js';

const BASE = toJake(
  fromProfile({
    identity: { firstName: 'Pat', lastName: 'Lee' },
    contact: { email: 'pat@example.com' },
    experience: [
      {
        title: 'Backend Engineer',
        company: 'Initech',
        startDate: '2022-01',
        endDate: '2024-01',
        description: 'Built REST APIs in Java and Spring Boot\nMigrated 12 services to PostgreSQL with Hibernate\nWrote JUnit tests for the billing service',
      },
    ],
    skills: ['Java', 'Spring Boot', 'PostgreSQL'],
  })
).latex;

// The text on each side, read back from the rows.
const side = (rows, which) => rows.filter((r) => r.kind === 'same' || r.kind === which).map((r) => r.text).join('\n');

test('lineDiff: both texts read back from the rows, line numbers in order', () => {
  const after = BASE.replace('Built REST APIs in Java', 'Built REST APIs in Java for 3 teams').replace(/\n[^\n]*Hibernate[^\n]*/, '');
  assert.notEqual(after, BASE);
  const rows = lineDiff(BASE, after);
  assert.equal(side(rows, 'del'), BASE);
  assert.equal(side(rows, 'add'), after);
  const nums = (key) => rows.map((r) => r[key]).filter((n) => n != null);
  assert.deepEqual(nums('a'), BASE.split('\n').map((_, i) => i + 1));
  assert.deepEqual(nums('b'), after.split('\n').map((_, i) => i + 1));
  assert.equal(rows.filter((r) => r.kind === 'add').length, 1);
  assert.equal(rows.filter((r) => r.kind === 'del').length, 2);
});

test('lineDiff: a changed line is its removed row then its added row, paired', () => {
  const rows = lineDiff('a\nb\nc', 'a\nB\nc');
  assert.deepEqual(
    rows.map((r) => [r.kind, r.text, r.a, r.b, r.other]),
    [
      ['same', 'a', 1, 1, null],
      ['del', 'b', 2, null, 'B'],
      ['add', 'B', null, 2, 'b'],
      ['same', 'c', 3, 3, null],
    ]
  );
  // Nothing changed: all the same. From nothing: one empty line out, all in.
  assert.ok(lineDiff('x\ny', 'x\ny').every((r) => r.kind === 'same'));
  assert.deepEqual(lineDiff('', 'p\nq').map((r) => r.kind), ['del', 'add', 'add']);
});

test('inlineChange: the changed middle, never half a word', () => {
  assert.deepEqual(inlineChange('Cut latency by 30%', 'Cut lag by 30%'), { pre: 'Cut ', before: 'latency', after: 'lag', post: ' by 30%' });
  assert.deepEqual(inlineChange('same', 'same'), { pre: 'same', before: '', after: '', post: '' });
  const c = inlineChange('Built APIs in Java', 'Built REST APIs in Go');
  assert.equal(c.pre + c.before + c.post, 'Built APIs in Java');
  assert.equal(c.pre + c.after + c.post, 'Built REST APIs in Go');
  assert.equal(c.pre, 'Built ');
});

test('rewriteStages: one step per changed part, in document order, ending exactly at apply', () => {
  const us = units(BASE).filter((u) => u.kind === 'bullet');
  assert.equal(us.length, 3);
  const rewrites = [
    { id: us[2].id, text: 'Wrote JUnit tests that covered the billing service' },
    { id: us[0].id, text: 'Built REST APIs in Java and Spring Boot for the billing team' },
    { id: us[1].id, text: us[1].latex }, // unchanged: no step of its own
  ];
  const order = [us[2].id, us[0].id, us[1].id];
  const stages = rewriteStages(BASE, rewrites, order);
  assert.deepEqual(stages.slice(0, 2).map((s) => s.id), [us[0].id, us[2].id]);
  assert.match(stages[0].src, /for the billing team/);
  assert.doesNotMatch(stages[0].src, /that covered/);
  assert.match(stages[1].src, /that covered/);
  // The new order comes last, on its own.
  assert.equal(stages.length, 3);
  assert.equal(stages[2].id, null);
  assert.equal(stages.at(-1).src, apply(BASE, rewrites, order));
  // Nothing to change: no steps.
  assert.deepEqual(rewriteStages(BASE, [], []), []);
  assert.deepEqual(rewriteStages(BASE, [{ id: 'nope', text: 'x' }], []), []);
});

test('changedSpans: the editor marks new and rewritten lines, and only the changed words', () => {
  const before = 'top\nCut latency by 30%\nkept';
  const after = 'top\nCut lag by 30%\nkept\nnew line';
  const { lines, words } = changedSpans(before, after);
  assert.deepEqual(lines, [2, 4]);
  assert.deepEqual(words.map((w) => after.slice(w.from, w.to)), ['lag']);
  // Nothing changed: nothing marked. A line only removed leaves nothing to mark.
  assert.deepEqual(changedSpans(after, after), { lines: [], words: [] });
  assert.deepEqual(changedSpans('a\nb\nc', 'a\nc'), { lines: [], words: [] });
  // On a real run: the rewritten bullet's line, and its new words.
  const u = units(BASE).find((x) => x.kind === 'bullet');
  const out = apply(BASE, [{ id: u.id, text: u.latex.replace('REST APIs', 'GraphQL APIs') }]);
  const s = changedSpans(BASE, out);
  assert.equal(s.lines.length, 1);
  assert.deepEqual(s.words.map((w) => out.slice(w.from, w.to)), ['GraphQL']);
});

test('highlightChanges: the preview sets changed bullets in green, nothing else', () => {
  const u = units(BASE).find((x) => x.kind === 'bullet');
  const out = apply(BASE, [{ id: u.id, text: u.latex.replace('REST APIs', 'GraphQL APIs') }]);
  const hl = highlightChanges(BASE, out);
  assert.equal((hl.match(/\\color\{tailorchange\}/g) || []).length, 1);
  assert.match(hl, /\{\\color\{tailorchange\}Built GraphQL APIs/);
  assert.match(hl, /\\definecolor\{tailorchange\}\{rgb\}[^\n]*\n\\begin\{document\}/);
  // Without the colour it's the same text; nothing changed, nothing added.
  assert.equal(hl.replace(/\{\\color\{tailorchange\}/, '{').replace(/\\makeatletter[^\n]*\n\\definecolor[^\n]*\n/, '').replace(/\{(Built GraphQL APIs[^}]*)\}/, '$1'), out);
  assert.equal(highlightChanges(BASE, BASE), BASE);
  assert.equal(highlightChanges(null, out), out);
});
