import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The agent's HOME is read at import.
const home = mkdtempSync(join(tmpdir(), 'agent-tailor-'));
process.env.JOBBOARD_AGENT_HOME = home;
const { boardChoice, companyKey, findFor, pageOptions, pdfFor, tailoredFor, withTailored } = await import('../agent/lib/tailor.js');
const web = await import('../web/src/latex/tailor.js');

test.after(() => rmSync(home, { recursive: true, force: true }));

const CACHE = join(home, 'tailored-cache');
const PDF = Buffer.from('%PDF-1.5 tailored');
const freshCache = () => rmSync(CACHE, { recursive: true, force: true });

// A tailored resume as the board lists it (GET /api/agent/tailored).
function entry(company, { title = `${company} - SWE`, resumeId = '3f2c1a9e-7b4d-4c2e-9a1f-0d5e6b7c8a90', savedAt = '2026-12-09T14:30:00.000Z', mode = 'honest', roles = ['SWE'] } = {}) {
  return { companyKey: companyKey(company), company, title, fileName: `${title}.pdf`, roles, mode, jobIds: [5], baseResumeId: null, savedAt, size: PDF.length, resumeId };
}

// The board, as the agent's portal client sees it. `list` is read live, so a
// page that saves a resume can add to it.
function fakePortal({ list = [], files = {}, listError = null, fileError = null } = {}) {
  const calls = [];
  return {
    calls,
    list,
    async tailoredList(opts = {}) {
      calls.push(['list', opts]);
      if (listError) throw listError;
      return { tailored: list.map((t) => ({ ...t })) };
    },
    async tailoredFile(key) {
      calls.push(['file', key]);
      if (fileError) throw fileError;
      if (!files[key]) {
        const e = new Error('404: no tailored resume');
        e.status = 404;
        throw e;
      }
      return files[key];
    },
  };
}

// The agent's browser: the board's tailoring page, with its verdict. `onSaved`
// runs when the page is opened (the board saved the resume).
function fakeBrowser({ verdict = null, onOpen = () => {} } = {}) {
  const opened = [];
  let started = 0;
  return {
    opened,
    get started() {
      return started;
    },
    async start() {
      started++;
      if (!verdict) throw new Error('no page here');
      return {
        async newPage() {
          return {
            async goto(url) {
              opened.push(url);
              onOpen();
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

const CONFIG = { portalUrl: 'https://board.example', tailor: '' };

test('the agent, the web page and the server key companies the same way', () => {
  for (const name of ['Acme, Inc.', 'ACME', 'Acme Corp', 'Procter & Gamble Co.', 'Nestlé S.A.', 'Inc', 'Acme Robotics'])
    assert.equal(companyKey(name), web.companyKey(name), name);
});

test('the company is found in the board’s list by its key, whatever the suffix', () => {
  const list = [entry('Acme, Inc.'), entry('Globex')];
  assert.equal(findFor(list, 'acme inc.').company, 'Acme, Inc.');
  assert.equal(findFor(list, 'GLOBEX Corp').company, 'Globex');
  assert.equal(findFor(list, 'Initech'), null);
  assert.equal(findFor(list, ''), null);
  assert.equal(findFor(undefined, 'Acme'), null);
});

test('the company’s tailored resume is downloaded once, kept, and used for every role there', async () => {
  freshCache();
  const acme = entry('Acme');
  const portal = fakePortal({ list: [acme], files: { acme: PDF } });
  const browser = fakeBrowser();
  const t = await tailoredFor({ config: CONFIG, portal, browser, item: { id: 'i1', jobId: 5, company: 'ACME Inc', title: 'Platform Engineer' } });
  assert.equal(t.resumeId, acme.resumeId);
  assert.equal(t.made, false);
  assert.match(t.note, /^Used the tailored resume for Acme: /);
  assert.equal(readFileSync(t.file).toString(), PDF.toString());
  assert.equal(browser.started, 0, 'no page is opened for a resume that exists');
  const again = await tailoredFor({ config: CONFIG, portal, browser, item: { id: 'i2', jobId: 6, company: 'Acme', title: 'Backend Engineer' } });
  assert.equal(again.resumeId, acme.resumeId);
  assert.equal(portal.calls.filter(([what]) => what === 'file').length, 1, 'the second role reads the kept copy');
  assert.deepEqual(portal.calls.filter(([what]) => what === 'file'), [['file', 'acme']]);
});

test('a newer save of the company is downloaded again, and the older copy is removed', async () => {
  freshCache();
  const old = entry('Acme', { savedAt: '2026-12-01T10:00:00.000Z', resumeId: '11111111-1111-4111-8111-111111111111' });
  const portal = fakePortal({ list: [old], files: { acme: PDF } });
  const first = await pdfFor(portal, old);
  assert.equal(existsSync(first), true);
  const fresh = entry('Acme', { savedAt: '2026-12-09T14:30:00.000Z', resumeId: '22222222-2222-4222-8222-222222222222' });
  const newer = Buffer.from('%PDF-1.7 newer');
  const again = await pdfFor(fakePortal({ files: { acme: newer } }), fresh);
  assert.notEqual(again, first);
  assert.equal(readFileSync(again).toString(), newer.toString());
  assert.equal(existsSync(first), false, 'the older save is removed');
  assert.equal(readdirSync(CACHE).length, 1);
});

test('a resume the board can’t give: the pick, and why; never a PDF that isn’t one', async () => {
  freshCache();
  const notPdf = await tailoredFor({
    config: CONFIG,
    portal: fakePortal({ list: [entry('Acme')], files: { acme: Buffer.from('<html>') } }),
    browser: fakeBrowser(),
    item: { id: 'b1', jobId: 5, company: 'Acme' },
  });
  assert.equal(notPdf.resumeId, '');
  assert.match(notPdf.note, /couldn’t be downloaded .*no PDF.*as it is/);
  assert.equal(existsSync(CACHE) ? readdirSync(CACHE).length : 0, 0, 'nothing is cached for it');
  const down = await tailoredFor({
    config: CONFIG,
    portal: fakePortal({ list: [entry('Acme')], fileError: new Error('503: busy') }),
    browser: fakeBrowser(),
    item: { id: 'b2', jobId: 5, company: 'Acme' },
  });
  assert.equal(down.resumeId, '');
  assert.match(down.note, /couldn’t be downloaded .*503.*as it is/);
});

test('tailoring off: the board isn’t asked, nothing is opened', async () => {
  const portal = fakePortal({ list: [entry('Acme')], files: { acme: PDF } });
  const browser = fakeBrowser();
  const t = await tailoredFor({ config: { ...CONFIG, tailor: 'off' }, portal, browser, item: { id: 'off1', jobId: 9, company: 'Acme' } });
  assert.deepEqual(t, { resumeId: '', note: '' });
  assert.equal(portal.calls.length, 0);
  assert.equal(browser.started, 0);
});

test('tailoring "ask": stops once with a link, then goes on as is', async () => {
  const portal = fakePortal({ list: [entry('Acme')], files: { acme: PDF } });
  const config = { ...CONFIG, tailor: 'ask' };
  const item = { id: 'q-ask', jobId: 77, company: 'Hooli', title: 'SWE' };
  const first = await tailoredFor({ config, portal, browser: fakeBrowser(), item });
  assert.equal(first.ask, true);
  assert.match(first.note, /Tailor your resume for Hooli\? .*https:\/\/board\.example\/resumes\/latex\?tailor=77 .*save it on the job board.*Try again/);
  const second = await tailoredFor({ config, portal, browser: fakeBrowser(), item });
  assert.equal(second.ask, undefined);
  assert.equal(second.resumeId, '');
  assert.match(second.note, /No tailored resume for Hooli .*used your resume as it is/);
  // A company that has one is never asked about.
  const acme = await tailoredFor({ config, portal, browser: fakeBrowser(), item: { id: 'q-acme', jobId: 78, company: 'Acme' } });
  assert.equal(acme.resumeId, entry('Acme').resumeId);
});

test('tailoring on: the board page saves it, the agent reads it back fresh, downloads it, then the next role uses it without the page', async () => {
  freshCache();
  const globex = entry('Globex', { title: 'Globex - SWE - 2026-12-09 1500', resumeId: '33333333-3333-4333-8333-333333333333', savedAt: '2026-12-09T15:00:00.000Z', mode: 'aggressive' });
  const portal = fakePortal({ list: [], files: { globex: PDF } });
  const browser = fakeBrowser({
    verdict: { state: 'saved', resumeId: globex.resumeId, message: globex.title },
    onOpen: () => portal.list.push(globex),
  });
  const config = { ...CONFIG, tailor: 'Aggressive' };
  const t = await tailoredFor({ config, portal, browser, item: { id: 'i3', jobId: 42, company: 'Globex', title: 'SWE' } });
  assert.deepEqual(browser.opened, ['https://board.example/resumes/latex?tailor=42&auto=aggressive&template=jake&fit=1']);
  assert.equal(t.resumeId, globex.resumeId);
  assert.equal(t.made, true);
  assert.match(t.note, /^Tailored a resume for Globex/);
  assert.equal(readFileSync(t.file).toString(), PDF.toString());
  assert.deepEqual(portal.calls[1], ['list', { fresh: true }], 'the list is read again after the save, not from the cache');
  const again = await tailoredFor({ config, portal, browser: fakeBrowser(), item: { id: 'i4', jobId: 43, company: 'Globex Inc', title: 'SRE' } });
  assert.equal(again.resumeId, globex.resumeId);
  assert.equal(again.made, false);
});

test('a refused, signed-out or slow tailoring page leaves the pick and says why', async () => {
  for (const [verdict, why] of [
    [{ state: 'refused', message: 'Experience: “Python” isn’t in your resume for this part' }, /truth check refused it .*Python/],
    [{ state: 'signed_out' }, /sign in to the job board once/],
    [{ state: 'timeout' }, /longer than 4 minutes/],
  ]) {
    const t = await tailoredFor({ config: { ...CONFIG, tailor: 'honest' }, portal: fakePortal(), browser: fakeBrowser({ verdict }), item: { jobId: 1, company: 'Initech' } });
    assert.equal(t.resumeId, '');
    assert.match(t.note, why);
  }
});

test('a page that saved a resume the board doesn’t list: the pick, and why', async () => {
  const t = await tailoredFor({
    config: { ...CONFIG, tailor: 'honest' },
    portal: fakePortal({ list: [] }),
    browser: fakeBrowser({ verdict: { state: 'saved', resumeId: 'x', message: '' } }),
    item: { jobId: 2, company: 'Initech' },
  });
  assert.equal(t.resumeId, '');
  assert.match(t.note, /doesn’t show a tailored resume for Initech after the page saved it/);
});

test('the board can’t be reached: the pick and why; an approved one stops the job', async () => {
  const down = new Error('fetch failed');
  const pick = await tailoredFor({ config: CONFIG, portal: fakePortal({ listError: down }), browser: fakeBrowser(), item: { id: 'l1', jobId: 5, company: 'Acme' } });
  assert.equal(pick.resumeId, '');
  assert.equal(pick.missing, undefined);
  assert.match(pick.note, /Couldn’t reach your tailored resumes .*fetch failed.*as it is/);
  const approved = await tailoredFor({ config: CONFIG, portal: fakePortal({ listError: down }), browser: fakeBrowser(), item: { id: 'l2', jobId: 5, company: 'Acme', resumeTailored: true } });
  assert.equal(approved.missing, true);
  assert.match(approved.note, /Nothing was filled/);
});

test('the rules see the tailored resume as the pick', () => {
  const match = { pick: { resumeId: 'base', weak: false }, resumes: [{ id: 'base', score: 88 }] };
  const m = withTailored(match, { resumeId: '3f2c1a9e-7b4d-4c2e-9a1f-0d5e6b7c8a90' });
  assert.equal(m.pick.resumeId, '3f2c1a9e-7b4d-4c2e-9a1f-0d5e6b7c8a90');
  assert.equal(m.pick.tailored, true);
  assert.equal(m.resumes[0].score, 88);
  assert.equal(withTailored(match, { resumeId: '' }), match);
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

test('a resume picked as it is: used, nothing listed or downloaded, whatever "tailor" says', async () => {
  const portal = fakePortal({ list: [entry('Acme')], files: { acme: PDF } });
  const browser = fakeBrowser();
  const item = { id: 'p1', jobId: 5, company: 'Acme', resumeId: RESUME, resumeTailored: false };
  const t = await tailoredFor({ config: { ...CONFIG, tailor: 'aggressive' }, portal, browser, item });
  assert.deepEqual(t, { resumeId: '', chosen: RESUME, note: '' });
  assert.equal(portal.calls.length, 0);
  assert.equal(browser.started, 0);
  const m = withTailored({ pick: { resumeId: 'best', weak: false } }, t);
  assert.equal(m.pick.resumeId, RESUME);
  assert.equal(m.pick.chosen, true);
});

test('the tailored resume approved on the board is used even with tailoring off', async () => {
  freshCache();
  const acme = entry('Acme');
  const t = await tailoredFor({
    config: { ...CONFIG, tailor: 'off' },
    portal: fakePortal({ list: [acme], files: { acme: PDF } }),
    browser: fakeBrowser(),
    item: { id: 'p2', jobId: 5, company: 'Acme Inc', resumeTailored: true },
  });
  assert.equal(t.resumeId, acme.resumeId);
});

test('the approved tailored resume missing or not downloadable: stop and ask, never another resume, never a new one', async () => {
  freshCache();
  // Not on the board: no page is opened to make one.
  const browser = fakeBrowser();
  const missing = await tailoredFor({ config: { ...CONFIG, tailor: 'honest' }, portal: fakePortal({ list: [] }), browser, item: { id: 'p3', jobId: 5, company: 'Hooli', resumeTailored: true } });
  assert.equal(missing.missing, true);
  assert.equal(missing.resumeId, '');
  assert.match(missing.note, /You approved a tailored resume for Hooli, but it isn’t on the job board\. .*press Try again/);
  assert.equal(browser.started, 0);
  // On the board, but the download fails.
  const broken = await tailoredFor({
    config: CONFIG,
    portal: fakePortal({ list: [entry('Hooli')], fileError: new Error('404: no tailored resume') }),
    browser: fakeBrowser(),
    item: { id: 'p4', jobId: 5, company: 'Hooli', resumeTailored: true },
  });
  assert.equal(broken.missing, true);
  assert.match(broken.note, /which you approved, couldn’t be downloaded .*404.*Nothing was filled/);
  // Going on from an open tab ignores the pick: the form has its resume.
  const open = await tailoredFor({ config: { ...CONFIG, tailor: 'off' }, portal: fakePortal({ list: [entry('Hooli')] }), browser: fakeBrowser(), item: { company: 'Hooli', resumeTailored: true }, choice: null });
  assert.deepEqual(open, { resumeId: '', note: '' });
});

test('the pipeline stops as Needs you when the approved tailored resume is missing', () => {
  const src = readFileSync(new URL('../agent/lib/pipeline.js', import.meta.url), 'utf8');
  assert.match(src, /if \(tailored\.missing\) return finish\(\{ outcome: 'needs_you'/);
  assert.match(src, /tailored\.resumeId \|\| tailored\.chosen\) match = withTailored/);
});

test('the tailoring page gets the template and fit: Jake’s and one page unless config says otherwise', () => {
  assert.equal(pageOptions({}), '&template=jake&fit=1');
  assert.equal(pageOptions({ tailorTemplate: 'own', tailorFit: false }), '&template=own&fit=0');
  assert.equal(pageOptions({ tailorTemplate: '../x' }), '&template=jake&fit=1');
});
