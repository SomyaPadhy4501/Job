import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// The agent's HOME is read at import.
const home = mkdtempSync(join(tmpdir(), 'agent-tailor-'));
process.env.JOBBOARD_AGENT_HOME = home;
const { boardChoice, companyKey, findFor, folderOf, pageOptions, readFolder, safeFileName, tailoredFor, withTailored, writeToFolder } = await import('../agent/lib/tailor.js');
const web = await import('../web/src/latex/tailor.js');

test.after(() => rmSync(home, { recursive: true, force: true }));

const PDF = Buffer.from('%PDF-1.5 tailored');
let n = 0;
const freshFolder = () => {
  const dir = join(home, `folder-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

// A tailored resume as the board page writes it (web/src/tailored-local.js).
function keep(dir, { company, title, roles = ['Backend Engineer'], mode = 'honest', savedAt = '2026-12-09T14:30:00.000Z' }) {
  const fileName = `${title}.pdf`;
  writeFileSync(join(dir, fileName), PDF);
  const record = { format: 1, kind: 'tailored-resume', company, companyKey: web.companyKey(company), title, fileName, roles, mode, jobIds: [5], savedAt, source: '\\documentclass{article}' };
  writeFileSync(join(dir, `${title}.tailored.json`), JSON.stringify(record));
  return record;
}

// The agent's browser: the extension takes the PDF, or (older than 1.30.0) doesn't.
function fakeBrowser({ verdict = null, extension = true } = {}) {
  const opened = [],
    put = [];
  return {
    opened,
    put,
    async putTailored(a) {
      put.push(a);
      return extension ? { ok: true, id: `local:${a.entry.companyKey}` } : { ok: false, error: 'the extension is older than 1.30.0' };
    },
    async start() {
      if (!verdict) assert.fail('no page is opened here');
      return {
        async newPage() {
          return {
            async goto(url) {
              opened.push(url);
            },
            async waitForFunction() {
              return { jsonValue: async () => verdict };
            },
            async close() {},
          };
        },
      };
    },
  };
}

test('the agent, the web page and the server key companies the same way', () => {
  for (const name of ['Acme, Inc.', 'ACME', 'Acme Corp', 'Procter & Gamble Co.', 'Nestlé S.A.', 'Inc', 'Acme Robotics'])
    assert.equal(companyKey(name), web.companyKey(name), name);
});

test('file names are safe on Windows and keep the tailored name', () => {
  assert.equal(safeFileName('Acme - SWE - 2026-12-09 1430.pdf'), 'Acme - SWE - 2026-12-09 1430.pdf');
  assert.equal(safeFileName('A/B: "Labs" - SWE - 2026-12-09 1430'), 'A B Labs - SWE - 2026-12-09 1430.pdf');
  assert.equal(safeFileName('..'), 'Tailored resume.pdf');
});

test('the folder: config.json tailoredFolder, else Documents/Tailored resumes', () => {
  assert.equal(folderOf({}), join(homedir(), 'Documents', 'Tailored resumes'));
  assert.equal(folderOf({ tailoredFolder: '/data/tailored' }), '/data/tailored');
  assert.equal(folderOf({ tailoredFolder: '~/Resumes/tailored' }), join(homedir(), 'Resumes/tailored'));
});

test('the folder is read as the board page writes it: a PDF and its record, one per company', () => {
  const dir = freshFolder();
  keep(dir, { company: 'Acme, Inc.', title: 'Acme - Backend Engineer - 2026-12-09 1430' });
  keep(dir, { company: 'ACME', title: 'Acme - SRE - 2026-12-08 0900', savedAt: '2026-12-08T09:00:00.000Z' });
  // A record without its PDF, and a stray file, are left alone.
  writeFileSync(join(dir, 'Globex - SWE.tailored.json'), JSON.stringify({ kind: 'tailored-resume', company: 'Globex', fileName: 'Globex - SWE.pdf' }));
  writeFileSync(join(dir, 'notes.txt'), 'hi');
  const all = readFolder(dir);
  assert.equal(all.length, 1);
  assert.equal(all[0].title, 'Acme - Backend Engineer - 2026-12-09 1430');
  assert.equal(all[0].companyKey, 'acme');
  assert.equal(readFolder(join(dir, 'missing')).length, 0);
});

test('the company’s tailored resume is used for every role there, attached by the extension, nothing from the server', async () => {
  const dir = freshFolder();
  const acme = keep(dir, { company: 'Acme', title: 'Acme - Backend Engineer - 2026-12-09 1430' });
  const browser = fakeBrowser();
  const config = { portalUrl: 'https://board.example', tailor: '', tailoredFolder: dir };
  globalThis.fetch = () => assert.fail('the server is never asked for a tailored resume');
  const t = await tailoredFor({ config, browser, item: { id: 'i1', jobId: 5, company: 'ACME Inc', title: 'Platform Engineer' } });
  assert.equal(t.resumeId, 'local:acme');
  assert.equal(t.made, false);
  assert.match(t.note, /Used the tailored resume for Acme/);
  assert.equal(t.file, join(dir, acme.fileName));
  assert.equal(browser.put.length, 1);
  assert.equal(browser.put[0].entry.companyKey, 'acme');
  assert.equal(Buffer.from(browser.put[0].base64, 'base64').toString(), PDF.toString());
  const again = await tailoredFor({ config, browser, item: { id: 'i2', jobId: 6, company: 'Acme', title: 'Backend Engineer' } });
  assert.equal(again.resumeId, 'local:acme');
});

test('an extension older than 1.30.0 can’t attach it: the pick, and why', async () => {
  const dir = freshFolder();
  keep(dir, { company: 'Acme', title: 'Acme - SWE - 2026-12-09 1430' });
  const t = await tailoredFor({ config: { tailor: '', tailoredFolder: dir }, browser: fakeBrowser({ extension: false }), item: { jobId: 5, company: 'Acme' } });
  assert.equal(t.resumeId, '');
  assert.match(t.note, /couldn’t be attached .*1\.30\.0.*as it is/);
});

test('tailoring off: even a company’s tailored resume isn’t used, and nothing is opened', async () => {
  const dir = freshFolder();
  keep(dir, { company: 'Acme', title: 'Acme - SWE - 2026-12-09 1430' });
  const browser = fakeBrowser();
  const t = await tailoredFor({ config: { tailor: 'off', tailoredFolder: dir }, browser, item: { id: 'i9', jobId: 9, company: 'Acme' } });
  assert.deepEqual(t, { resumeId: '', note: '' });
  assert.equal(browser.put.length, 0);
});

test('tailoring "ask": stops once with a link, then goes on as is', async () => {
  const dir = freshFolder();
  keep(dir, { company: 'Acme', title: 'Acme - SWE - 2026-12-09 1430' });
  const config = { portalUrl: 'https://board.example', tailor: 'ask', tailoredFolder: dir };
  const item = { id: 'q-ask', jobId: 77, company: 'Hooli', title: 'SWE' };
  const first = await tailoredFor({ config, browser: fakeBrowser(), item });
  assert.equal(first.ask, true);
  assert.match(first.note, /Tailor your resume for Hooli\? .*https:\/\/board\.example\/resumes\/latex\?tailor=77 .*folder .*Try again/);
  const second = await tailoredFor({ config, browser: fakeBrowser(), item });
  assert.equal(second.ask, undefined);
  assert.equal(second.resumeId, '');
  assert.match(second.note, /used your resume as it is/);
  // A company that has one is never asked about.
  const acme = await tailoredFor({ config, browser: fakeBrowser(), item: { id: 'q-acme', jobId: 78, company: 'Acme' } });
  assert.equal(acme.resumeId, 'local:acme');
});

test('tailoring on: the board page makes it once, the agent keeps it in the folder, then it is used', async () => {
  const dir = join(freshFolder(), 'not yet made');
  const entry = { format: 1, kind: 'tailored-resume', company: 'Globex', companyKey: 'globex', title: 'Globex - SWE - 2026-12-09 1500', fileName: 'Globex - SWE - 2026-12-09 1500.pdf', roles: ['SWE'], mode: 'aggressive', savedAt: '2026-12-09T15:00:00.000Z', source: 'x' };
  const browser = fakeBrowser({ verdict: { state: 'saved', resumeId: 'local:globex', message: entry.title, made: { entry, pdf: PDF.toString('base64') } } });
  const config = { portalUrl: 'https://board.example', tailor: 'Aggressive', tailoredFolder: dir };
  const t = await tailoredFor({ config, browser, item: { id: 'i3', jobId: 42, company: 'Globex', title: 'SWE' } });
  assert.deepEqual(browser.opened, ['https://board.example/resumes/latex?tailor=42&auto=aggressive&template=jake&fit=1']);
  assert.equal(t.resumeId, 'local:globex');
  assert.equal(t.made, true);
  assert.match(t.note, /^Tailored a resume for Globex/);
  assert.equal(readFileSync(join(dir, entry.fileName)).toString(), PDF.toString());
  const record = JSON.parse(readFileSync(join(dir, 'Globex - SWE - 2026-12-09 1500.tailored.json'), 'utf8'));
  assert.equal(record.mode, 'aggressive');
  // The next role there finds it in the folder without opening the page.
  const again = await tailoredFor({ config, browser: fakeBrowser(), item: { id: 'i4', jobId: 43, company: 'Globex Inc', title: 'SRE' } });
  assert.equal(again.resumeId, 'local:globex');
  assert.equal(again.made, false);
});

test('writeToFolder refuses what isn’t a PDF', () => {
  const dir = freshFolder();
  assert.throws(() => writeToFolder(dir, { entry: { company: 'Acme', title: 'Acme - SWE' }, pdf: Buffer.from('<html>').toString('base64') }), /no PDF/);
  assert.throws(() => writeToFolder(dir, null), /no PDF/);
  assert.equal(existsSync(join(dir, 'Acme - SWE.pdf')), false);
});

test('a refused or signed-out page leaves the pick and says why', async () => {
  for (const [verdict, why] of [
    [{ state: 'refused', message: 'Experience: “Python” isn’t in your resume for this part' }, /truth check refused it .*Python/],
    [{ state: 'signed_out' }, /sign in to the job board once/],
    [{ state: 'timeout' }, /longer than 4 minutes/],
    [{ state: 'saved', message: 'x', made: null }, /couldn’t be kept in .*no PDF/],
  ]) {
    const t = await tailoredFor({ config: { portalUrl: 'https://x', tailor: 'honest', tailoredFolder: freshFolder() }, browser: fakeBrowser({ verdict }), item: { jobId: 1, company: 'Initech' } });
    assert.equal(t.resumeId, '');
    assert.match(t.note, why);
  }
});

test('the rules see the tailored resume as the pick', () => {
  const match = { pick: { resumeId: 'base', weak: false }, resumes: [{ id: 'base', score: 88 }] };
  const m = withTailored(match, { resumeId: 'local:acme' });
  assert.equal(m.pick.resumeId, 'local:acme');
  assert.equal(m.pick.tailored, true);
  assert.equal(m.resumes[0].score, 88);
  assert.equal(withTailored(match, { resumeId: '' }), match);
  assert.equal(findFor([{ companyKey: 'acme', company: 'Acme' }], 'acme inc.').company, 'Acme');
  assert.equal(findFor([{ companyKey: 'acme', company: 'Acme' }], ''), null);
});

// The board's Auto-apply step (web/src/components/ApplyFlow.jsx): the resume
// the user picked rides on the queue item.
const RESUME = '3f2c1a9e-7b4d-4c2e-9a1f-0d5e6b7c8a90';

test('the board’s pick: the tailored resume approved, one resume as it is, or nothing', () => {
  assert.deepEqual(boardChoice({ resumeTailored: true, resumeId: RESUME }), { tailored: true, resumeId: '' });
  assert.deepEqual(boardChoice({ resumeTailored: false, resumeId: RESUME }), { tailored: false, resumeId: RESUME });
  assert.equal(boardChoice({ resumeId: null }), null);
  assert.equal(boardChoice({ resumeId: 'local:acme' }), null, 'only a resume id, never a device id');
  assert.equal(boardChoice({ resumeTailored: 'yes' }), null);
  assert.equal(boardChoice(undefined), null);
});

test('a resume picked as it is: used, nothing tailored or taken from the folder, whatever "tailor" says', async () => {
  const dir = freshFolder();
  keep(dir, { company: 'Acme', title: 'Acme - SWE - 2026-12-09 1430' });
  const browser = fakeBrowser();
  const item = { id: 'p1', jobId: 5, company: 'Acme', resumeId: RESUME, resumeTailored: false };
  const t = await tailoredFor({ config: { portalUrl: 'https://x', tailor: 'aggressive', tailoredFolder: dir }, browser, item });
  assert.deepEqual(t, { resumeId: '', chosen: RESUME, note: '' });
  assert.equal(browser.put.length, 0);
  const m = withTailored({ pick: { resumeId: 'best', weak: false } }, t);
  assert.equal(m.pick.resumeId, RESUME);
  assert.equal(m.pick.chosen, true);
});

test('the tailored resume approved on the board is attached even with tailoring off', async () => {
  const dir = freshFolder();
  keep(dir, { company: 'Acme', title: 'Acme - SWE - 2026-12-09 1430' });
  const browser = fakeBrowser();
  const t = await tailoredFor({ config: { tailor: 'off', tailoredFolder: dir }, browser, item: { id: 'p2', jobId: 5, company: 'Acme Inc', resumeTailored: true } });
  assert.equal(t.resumeId, 'local:acme');
  assert.equal(browser.put.length, 1);
});

test('the approved tailored resume missing or refused: stop and ask, never another resume, never a new one', async () => {
  // Not in the folder: no page is opened to make one (fakeBrowser fails if asked).
  const t = await tailoredFor({
    config: { portalUrl: 'https://x', tailor: 'honest', tailoredFolder: freshFolder() },
    browser: fakeBrowser(),
    item: { id: 'p3', jobId: 5, company: 'Hooli', resumeTailored: true },
  });
  assert.equal(t.missing, true);
  assert.equal(t.resumeId, '');
  assert.match(t.note, /approved a tailored resume for Hooli, but it isn’t in your tailored resumes folder .*Try again/);
  // In the folder, but the extension won't take it.
  const dir = freshFolder();
  keep(dir, { company: 'Hooli', title: 'Hooli - SWE - 2026-12-09 1430' });
  const refused = await tailoredFor({ config: { tailor: '', tailoredFolder: dir }, browser: fakeBrowser({ extension: false }), item: { jobId: 5, company: 'Hooli', resumeTailored: true } });
  assert.equal(refused.missing, true);
  assert.match(refused.note, /which you approved, couldn’t be attached .*Nothing was filled/);
  // Going on from an open tab ignores the pick: the form has its resume.
  const open = await tailoredFor({ config: { tailor: 'off', tailoredFolder: freshFolder() }, browser: fakeBrowser(), item: { company: 'Hooli', resumeTailored: true }, choice: null });
  assert.deepEqual(open, { resumeId: '', note: '' });
});

test('the pipeline stops as Needs you when the approved tailored resume is missing', () => {
  const src = readFileSync(new URL('../agent/lib/pipeline.js', import.meta.url), 'utf8');
  assert.match(src, /if \(tailored\.missing\) return finish\(\{ outcome: 'needs_you'/);
  assert.match(src, /tailored\.resumeId \|\| tailored\.chosen\) match = withTailored/);
});

test("the tailoring page gets the template and fit: Jake's and one page unless config says otherwise", () => {
  assert.equal(pageOptions({}), '&template=jake&fit=1');
  assert.equal(pageOptions({ tailorTemplate: 'own', tailorFit: false }), '&template=own&fit=0');
  assert.equal(pageOptions({ tailorTemplate: '../x' }), '&template=jake&fit=1');
});
