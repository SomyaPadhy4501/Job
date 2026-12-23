// The extension's tailored-resume module (extension/tailored-local.js): what the
// job board's list becomes for the panels, which ids it uses, and which PDFs may
// be attached. The worker's reads (autofill:tailored, autofill:tailoredFile) are
// tested in extension-autofill-api.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = require('../extension/tailored-local.js');

const PDF = Buffer.from('%PDF-1.5 tailored');
const ENTRY = {
  companyKey: 'acme',
  company: 'Acme',
  title: 'Acme - SWE - 2026-12-10 1430',
  fileName: 'Acme - SWE - 2026-12-10 1430.pdf',
  roles: ['SWE'],
  mode: 'aggressive',
  savedAt: '2026-12-10T14:30:00.000Z',
  size: 18,
  resumeId: '7f0e5c1a-2b3d-4e5f-8a9b-0c1d2e3f4a5b',
  jobIds: [5],
  baseResumeId: null,
};

test('a listed tailored resume becomes a panel item under its local id', () => {
  assert.equal(T.idFor('acme'), 'local:acme');
  assert.deepEqual(T.clean(ENTRY), {
    id: 'local:acme',
    companyKey: 'acme',
    company: 'Acme',
    title: 'Acme - SWE - 2026-12-10 1430',
    fileName: 'Acme - SWE - 2026-12-10 1430.pdf',
    roles: ['SWE'],
    mode: 'aggressive',
    savedAt: '2026-12-10T14:30:00.000Z',
  });
  assert.deepEqual(
    T.list({ tailored: [ENTRY] }).map((i) => i.id),
    ['local:acme']
  );
});

test('an entry without a usable company key is left out of the list', () => {
  for (const companyKey of ['', '../x', 'a b', undefined, 42]) {
    assert.equal(T.clean({ ...ENTRY, companyKey }), null, String(companyKey));
  }
  assert.equal(T.clean(null), null);
  assert.deepEqual(
    T.list({ tailored: [{ ...ENTRY, companyKey: '../x' }, ENTRY] }).map((i) => i.id),
    ['local:acme']
  );
  assert.deepEqual(T.list(null), []);
  assert.deepEqual(T.list({ tailored: 'nope' }), []);
});

test('file names end in .pdf with no folders; modes and text are cleaned', () => {
  const item = T.clean({ ...ENTRY, fileName: '../../etc/passwd', mode: 'bold', title: 'A\nB', roles: [' SWE ', '', 'x'.repeat(200)] });
  assert.equal(item.fileName, '.. .. etc passwd.pdf');
  assert.equal(item.mode, 'honest');
  assert.equal(item.title, 'A B');
  assert.equal(item.roles[0], 'SWE');
  assert.equal(item.roles[1].length, 120);
  assert.equal(T.clean({ ...ENTRY, fileName: undefined }).fileName, 'Tailored resume.pdf');
});

test('only a real PDF of a sane size is attached', () => {
  assert.equal(T.checkPdf(PDF).length, PDF.length);
  assert.throws(() => T.checkPdf(Buffer.from('<html>not a pdf</html>')), /isn’t a PDF/);
  assert.throws(() => T.checkPdf(Buffer.alloc(0)), /empty or over 5 MB/);
  assert.throws(() => T.checkPdf(Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(T.MAX_BYTES)])), /over 5 MB/);
});
