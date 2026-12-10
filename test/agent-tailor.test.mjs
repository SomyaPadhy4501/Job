import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The agent's HOME (and so its "Tailored resumes" folder) is read at import.
const home = mkdtempSync(join(tmpdir(), 'agent-tailor-'));
process.env.JOBBOARD_AGENT_HOME = home;
const { FOLDER, companyKey, findFor, pageOptions, safeFileName, tailoredFor, withTailored } = await import('../agent/lib/tailor.js');
const web = await import('../web/src/latex/tailor.js');

test.after(() => rmSync(home, { recursive: true, force: true }));

const ACME = { resumeId: 'r1', companyKey: 'acme', company: 'Acme', title: 'Acme - Backend Engineer - 2026-12-09 1430', fileName: 'Acme - Backend Engineer - 2026-12-09 1430.pdf' };

function fakePortal(lists) {
  const calls = [];
  return {
    calls,
    cache: new Map(),
    async request(path, opts) {
      calls.push([path, opts]);
      return { tailored: lists.length > 1 ? lists.shift() : lists[0] };
    },
    turn: (fn) => fn(),
  };
}

function fakeFetch(body = 'PDF-BYTES') {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push([url, init.headers.Authorization]);
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer };
  };
  return seen;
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

test('the company’s tailored resume is used for every role there, and kept in the local folder', async () => {
  const portal = fakePortal([[ACME]]);
  const seen = fakeFetch();
  const config = { portalUrl: 'https://board.example', agentToken: 'agent-token', tailor: '' };
  const t = await tailoredFor({ config, portal, browser: null, item: { id: 'i1', jobId: 5, company: 'ACME Inc', title: 'Platform Engineer' } });
  assert.equal(t.resumeId, 'r1');
  assert.equal(t.made, false);
  assert.match(t.note, /Used the tailored resume for Acme/);
  assert.equal(t.file, join(FOLDER, ACME.fileName));
  assert.equal(readFileSync(t.file, 'utf8'), 'PDF-BYTES');
  assert.deepEqual(seen, [['https://board.example/api/agent/tailored/r1/file', 'Bearer agent-token']]);
  assert.deepEqual(portal.calls[0], ['/api/agent/tailored', { auth: true, cache: true }]);

  // A second role at the company: the same resume, no second download.
  const again = await tailoredFor({ config, portal, browser: null, item: { id: 'i2', jobId: 6, company: 'Acme', title: 'Backend Engineer' } });
  assert.equal(again.resumeId, 'r1');
  assert.equal(seen.length, 1);
});

test('no tailored resume and tailoring off: the match’s pick, nothing opened', async () => {
  const portal = fakePortal([[ACME]]);
  const browser = { start: () => assert.fail('no page is opened when tailoring is off') };
  const t = await tailoredFor({ config: { portalUrl: 'https://x', tailor: 'off' }, portal, browser, item: { jobId: 7, company: 'Globex' } });
  assert.deepEqual(t, { resumeId: '', note: '' });
});

test('tailoring off: even a company’s tailored resume isn’t used', async () => {
  const portal = fakePortal([[ACME]]);
  const t = await tailoredFor({ config: { portalUrl: 'https://x', tailor: 'off' }, portal, browser: null, item: { id: 'i9', jobId: 9, company: 'Acme' } });
  assert.deepEqual(t, { resumeId: '', note: '' });
  assert.equal(portal.calls.length, 0);
});

test('tailoring "ask": stops once with a link, then goes on as is', async () => {
  const browser = { start: () => assert.fail('"ask" never tailors by itself') };
  const config = { portalUrl: 'https://board.example', tailor: 'ask' };
  const item = { id: 'q-ask', jobId: 77, company: 'Hooli', title: 'SWE' };
  const first = await tailoredFor({ config, portal: fakePortal([[ACME]]), browser, item });
  assert.equal(first.ask, true);
  assert.match(first.note, /Tailor your resume for Hooli\? .*https:\/\/board\.example\/resumes\/latex\?tailor=77 .*Try again/);
  const second = await tailoredFor({ config, portal: fakePortal([[ACME]]), browser, item });
  assert.equal(second.ask, undefined);
  assert.equal(second.resumeId, '');
  assert.match(second.note, /used your resume as it is/);
  // A company that has one is never asked about.
  const acme = await tailoredFor({ config, portal: fakePortal([[ACME]]), browser, item: { id: 'q-acme', jobId: 78, company: 'Acme' } });
  assert.equal(acme.resumeId, 'r1');
});

function fakeBrowser(verdict) {
  const opened = [];
  return {
    opened,
    async start() {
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

test('tailoring on: the board page makes it once, then it is used', async () => {
  const made = { ...ACME, resumeId: 'r2', companyKey: 'globex', company: 'Globex', title: 'Globex - SWE - 2026-12-09 1500', fileName: 'Globex - SWE - 2026-12-09 1500.pdf' };
  const portal = fakePortal([[ACME], [ACME, made]]);
  fakeFetch('GLOBEX');
  const browser = fakeBrowser({ state: 'saved', resumeId: 'r2', message: made.title });
  const config = { portalUrl: 'https://board.example', agentToken: 't', tailor: 'Aggressive' };
  const t = await tailoredFor({ config, portal, browser, item: { id: 'i3', jobId: 42, company: 'Globex', title: 'SWE' } });
  assert.deepEqual(browser.opened, ['https://board.example/resumes/latex?tailor=42&auto=aggressive&template=jake&fit=1']);
  assert.equal(t.resumeId, 'r2');
  assert.equal(t.made, true);
  assert.match(t.note, /^Tailored a resume for Globex/);
  assert.ok(existsSync(join(FOLDER, made.fileName)));
});

test('a refused or signed-out page leaves the pick and says why', async () => {
  for (const [verdict, why] of [
    [{ state: 'refused', message: 'Experience: “Python” isn’t in your resume for this part' }, /truth check refused it .*Python/],
    [{ state: 'signed_out' }, /sign in to the job board once/],
    [{ state: 'timeout' }, /longer than 4 minutes/],
  ]) {
    const portal = fakePortal([[]]);
    const t = await tailoredFor({ config: { portalUrl: 'https://x', tailor: 'honest' }, portal, browser: fakeBrowser(verdict), item: { jobId: 1, company: 'Initech' } });
    assert.equal(t.resumeId, '');
    assert.match(t.note, why);
  }
});

test('the rules see the tailored resume as the pick', () => {
  const match = { pick: { resumeId: 'base', weak: false }, resumes: [{ id: 'base', score: 88 }] };
  const m = withTailored(match, { resumeId: 'r1' });
  assert.equal(m.pick.resumeId, 'r1');
  assert.equal(m.pick.tailored, true);
  assert.equal(m.resumes[0].score, 88);
  assert.equal(withTailored(match, { resumeId: '' }), match);
  assert.equal(findFor([ACME], 'acme inc.').resumeId, 'r1');
  assert.equal(findFor([ACME], ''), null);
});

test("the tailoring page gets the template and fit: Jake's and one page unless config says otherwise", () => {
  assert.equal(pageOptions({}), '&template=jake&fit=1');
  assert.equal(pageOptions({ tailorTemplate: 'own', tailorFit: false }), '&template=own&fit=0');
  assert.equal(pageOptions({ tailorTemplate: '../x' }), '&template=jake&fit=1');
});
