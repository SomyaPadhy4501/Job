import test from 'node:test';
import assert from 'node:assert/strict';
import { fromProfile } from '../web/src/latex/fromProfile.js';
import { isJake, toJake } from '../web/src/latex/jake.js';
import { dropUnit, fitLevel, fitToPage, nextDrop, pageCount, tighten } from '../web/src/latex/fit.js';
import { apply, changes, check, fitBlock, mismatches, restore, stripFit, units } from '../web/src/latex/tailor.js';

const PROFILE = fromProfile({
  identity: { firstName: 'Pat', lastName: 'Lee' },
  contact: { email: 'pat@example.com', phone: '(555) 555-0100' },
  links: { github: 'github.com/pat' },
  education: [{ school: 'Northeastern University', degree: 'MS', field: 'Computer Science', startDate: '2024-09', endDate: '2026-05' }],
  experience: [
    {
      title: 'Backend Engineer',
      company: 'Initech',
      startDate: '2022-01',
      endDate: '2024-01',
      description: 'Built REST APIs in Java and Spring Boot\nMigrated 12 services to PostgreSQL with Hibernate\nWrote JUnit tests for the billing service',
    },
    { title: 'Intern', company: 'Globex', startDate: '2021-06', endDate: '2021-08', description: 'Wrote Python scripts for reports' },
  ],
  skills: ['Java', 'Spring Boot', 'PostgreSQL', 'Python'],
});

test("Jake's template: a profile resume moves over word for word", () => {
  assert.equal(isJake(PROFILE), false);
  const j = toJake(PROFILE);
  assert.ok(j, 'converted');
  assert.equal(j.converted, true);
  assert.ok(isJake(j.latex));
  assert.match(j.latex, /\\resumeSubheading\s*\{Backend Engineer\}\{Jan 2022 -- Jan 2024\}\s*\{Initech\}/);
  assert.match(j.latex, /\\textbf\{\\Huge \\scshape Pat Lee\}/);
  assert.match(j.latex, /\\href\{mailto:pat@example\.com\}/);
  const bullets = (src) => units(src).filter((u) => u.kind === 'bullet').map((u) => u.text);
  assert.deepEqual(bullets(j.latex), bullets(PROFILE));
  assert.match(units(j.latex).find((u) => u.kind === 'skills').text, /Java, Spring Boot, PostgreSQL, Python/);
});

test("Jake's template: already Jake's stays as it is; what can't be read for sure isn't converted", () => {
  const j = toJake(PROFILE).latex;
  assert.deepEqual(toJake(j), { latex: j, converted: false });
  // An unknown command (moderncv's \cventry) is never guessed at.
  const other = PROFILE.replace('\\section{Experience}', '\\section{Experience}\n\\cventry{2020}{Dev}{Acme}{}{}{Did things}');
  assert.equal(toJake(other), null);
  assert.equal(toJake('no document here'), null);
});

test('fit: tightening is one marked block the truth check allows, and it comes off cleanly', () => {
  const base = toJake(PROFILE).latex;
  for (let level = 1; level <= 3; level++) {
    const t = tighten(base, level);
    assert.equal(fitLevel(t), level);
    assert.ok(fitBlock(t));
    assert.equal(stripFit(t), base, `level ${level} strips back to the source`);
    assert.equal(check({ base, tailored: t }).ok, true, `level ${level} passes the check`);
  }
  // Level 3: the class font is a point smaller, and put back when stripped.
  const t3 = tighten(base, 3);
  assert.match(t3, /\\documentclass\[letterpaper,10pt\]/);
  assert.match(stripFit(t3), /\\documentclass\[letterpaper,11pt\]/);
  // A level replaces the one before.
  assert.equal(tighten(tighten(base, 1), 2), tighten(base, 2));
  // geometry resumes get smaller geometry margins.
  const g = tighten(PROFILE, 2);
  assert.match(g, /\\geometry\{top=0\.35in,bottom=0\.35in,left=0\.5in,right=0\.5in\}/);
  // Anything else outside the bullets is still refused.
  assert.equal(check({ base, tailored: tighten(base, 1).replace('Initech', 'Initrode') }).ok, false);
});

test('fit: the least relevant bullet of the longest list goes, a job keeps two', () => {
  const base = toJake(PROFILE).latex;
  const d = nextDrop(base);
  assert.equal(d.text, 'Wrote JUnit tests for the billing service');
  const one = dropUnit(base, d.id);
  assert.equal(check({ base, tailored: one }).ok, true, 'a dropped bullet passes the check');
  assert.equal(nextDrop(one), null, 'two left in the job, one in the internship: nothing more to drop');
  const c = changes(base, one);
  assert.equal(c.length, 1);
  assert.equal(c[0].dropped, 1);
  // Dropping the first of a list keeps the list's layout.
  const first = units(base)[0];
  assert.equal(check({ base, tailored: dropUnit(base, first.id) }).ok, true);
});

test('fit: tighten, then shorten, then drop, stopping at one page', async () => {
  const base = toJake(PROFILE).latex;
  // A fake compiler: pages from the number of bullets and the fit level.
  const pagesOf = (src) => {
    const n = units(src).filter((u) => u.kind === 'bullet').reduce((s, u) => s + u.text.length, 0);
    return n - fitLevel(src) * 10 > 100 ? 2 : 1;
  };
  const steps = [];
  const shorten = async (src) => apply(src, units(src).filter((u) => u.kind === 'bullet').map((u) => ({ id: u.id, text: u.latex.slice(0, 30) })));
  const r = await fitToPage(base, { compile: async (src) => ({ ok: true, pages: pagesOf(src) }), shorten, onStep: (s) => steps.push(s.kind) });
  assert.equal(r.fits, true);
  assert.deepEqual(steps, ['measure', 'tighten', 'tighten', 'tighten', 'shorten']);
  assert.equal(r.level, 3);
  assert.equal(r.shortened, true);

  // Without the AI: bullets are dropped instead.
  const steps2 = [];
  const r2 = await fitToPage(base, { compile: async (src) => ({ ok: true, pages: pagesOf(src) }), onStep: (s) => steps2.push(s.kind) });
  assert.deepEqual(steps2, ['measure', 'tighten', 'tighten', 'tighten', 'drop']);
  assert.equal(r2.dropped.length, 1);
  assert.equal(check({ base, tailored: r2.src }).ok, true);

  // Already one page: nothing changes.
  const r3 = await fitToPage(base, { compile: async () => ({ ok: true, pages: 1 }) });
  assert.equal(r3.src, base);
  assert.equal(r3.fits, true);
});

test('page count from the log, or from the PDF', () => {
  assert.equal(pageCount('Output written on document.pdf (2 pages, 41234 bytes).'), 2);
  assert.equal(pageCount('Output written on document.pdf (1 page, 100 bytes).'), 1);
  const pdf = new TextEncoder().encode('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  assert.equal(pageCount('', pdf), 1);
  assert.equal(pageCount('', null), null);
});

test('Aggressive: work may move to the company stack, coherently', () => {
  const base = toJake(PROFILE).latex;
  const ids = Object.fromEntries(units(base).map((u) => [u.text, u.id]));
  const stack = ['TypeScript', 'NestJS', 'Prisma', 'Jest', 'PostgreSQL'];
  const moved = apply(base, [
    { id: ids['Built REST APIs in Java and Spring Boot'], text: 'Built REST APIs in TypeScript and NestJS, giving clients faster responses' },
    { id: ids['Migrated 12 services to PostgreSQL with Hibernate'], text: 'Migrated 12 services to PostgreSQL with Prisma' },
    { id: ids['Wrote JUnit tests for the billing service'], text: 'Wrote Jest tests for the billing service, catching regressions before release' },
  ]);
  assert.deepEqual(check({ base, tailored: moved, mode: 'aggressive', stack }).problems, []);
  // Honest never moves a stack.
  assert.equal(check({ base, tailored: moved, mode: 'honest', stack }).ok, false);
  // Not in the job or the company's stack: still refused.
  const rust = apply(base, [{ id: ids['Wrote Python scripts for reports'], text: 'Wrote Rust scripts for reports' }]);
  assert.deepEqual(check({ base, tailored: rust, mode: 'aggressive', stack }).problems.map((p) => p.term), ['Rust']);
  // A tool next to a language it can't be used with.
  const javaPrisma = apply(base, [{ id: ids['Migrated 12 services to PostgreSQL with Hibernate'], text: 'Migrated 12 Java services to PostgreSQL with Prisma' }]);
  const r = check({ base, tailored: javaPrisma, mode: 'aggressive', stack: [...stack, 'Java'] });
  assert.deepEqual(r.problems.map((p) => [p.kind, p.term]), [['mismatch', 'Prisma']]);
  assert.match(r.problems[0].message, /“Prisma” is a JavaScript\/TypeScript tool, but this bullet’s language is Java/);
  // Numbers and claims are never made up, in any mode.
  const metric = apply(base, [{ id: ids['Wrote Python scripts for reports'], text: 'Led a team writing TypeScript scripts for 40 reports' }]);
  assert.deepEqual(check({ base, tailored: metric, mode: 'aggressive', stack }).problems.map((p) => p.kind).sort(), ['claim', 'number']);
  // Flagged lists are put back, the fit block stays.
  const fitted = tighten(javaPrisma, 1);
  const fixed = restore(base, fitted, r.problems.map((p) => p.list));
  assert.equal(fitLevel(fixed), 1);
  assert.equal(check({ base, tailored: fixed, mode: 'aggressive', stack }).ok, true);
});

test('mismatches: one language and a tool from another ecosystem', () => {
  assert.deepEqual(mismatches('Built a Java service with Prisma').map((m) => m.tool), ['Prisma']);
  assert.deepEqual(mismatches('Built a TypeScript service with Prisma and Jest'), []);
  assert.deepEqual(mismatches('Built a React dashboard over a Java API'), [], 'UI frameworks sit next to any language');
  assert.deepEqual(mismatches('Wrote Go and TypeScript services with Prisma'), [], 'two languages: not told apart');
  assert.deepEqual(mismatches('Wrote pytest suites for a Go service').map((m) => m.tool), ['pytest']);
});
