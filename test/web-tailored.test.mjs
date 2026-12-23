// Tailored resumes on the server (web/src/tailored.js): the PDF check, the
// save's meta and form, the company match and the resume routes an entry uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPdf,
  findTailored,
  tailoredDeletePath,
  tailoredFilePath,
  tailoredForm,
  tailoredIds,
  tailoredMeta,
  tailoredSourcePath,
} from '../web/src/tailored.js';

const PDF = new TextEncoder().encode('%PDF-1.7\n%%EOF');
const ID = '0b6f0e5e-6a0e-4f6e-9a1e-2f1d3c4b5a69';

test('a PDF is checked: its magic bytes, not empty, at most 5 MB', () => {
  assert.equal(checkPdf(PDF).length, PDF.length);
  assert.equal(checkPdf(PDF.buffer).length, PDF.length, 'an ArrayBuffer is read too');
  assert.throws(() => checkPdf(new Uint8Array(0)), /empty or over 5 MB/);
  assert.throws(() => checkPdf(new Uint8Array(5 * 1024 * 1024 + 1)), /over 5 MB/);
  assert.throws(() => checkPdf(new TextEncoder().encode('<html>no</html>')), /isn’t a PDF/);
});

test('the save meta: company, title, roles, mode, job ids and the base resume, as the server reads them', () => {
  const meta = JSON.parse(
    tailoredMeta({
      company: 'Acme, Inc.',
      title: 'Acme - SWE - 2026-12-21 1400',
      roles: ['Software Engineer', '', 'Platform Engineer'],
      mode: 'aggressive',
      jobIds: [7, '8', 'x', 7.5],
      baseResumeId: ID,
    })
  );
  assert.equal(meta.company, 'Acme, Inc.');
  assert.equal(meta.title, 'Acme - SWE - 2026-12-21 1400');
  assert.deepEqual(meta.roles, ['Software Engineer', 'Platform Engineer']);
  assert.equal(meta.mode, 'aggressive');
  assert.deepEqual(meta.jobIds, [7, 8], 'only whole numbers');
  assert.equal(meta.baseResumeId, ID);
  // Any other mode is Honest, the server's default for several roles too.
  assert.equal(JSON.parse(tailoredMeta({ company: 'Acme', mode: 'bold' })).mode, 'honest');
  assert.throws(() => tailoredMeta({ company: '  ', title: 'x' }), /no company name/);
});

test('a save that replaces the company draft names it by its resume id, and only a real id', () => {
  assert.equal(JSON.parse(tailoredMeta({ company: 'Acme', replaces: ID })).replaces, ID);
  assert.equal('replaces' in JSON.parse(tailoredMeta({ company: 'Acme' })), false, 'a plain save replaces nothing');
  assert.equal('replaces' in JSON.parse(tailoredMeta({ company: 'Acme', replaces: '../x' })), false, 'not a UUID: dropped');
});

test('the save form: file, source and meta, the PDF checked first', () => {
  const form = tailoredForm({ pdf: PDF, source: '\\documentclass{article}', meta: '{"company":"Acme"}' });
  assert.equal(form.get('source'), '\\documentclass{article}');
  assert.equal(form.get('meta'), '{"company":"Acme"}');
  const file = form.get('file');
  assert.equal(file.type, 'application/pdf');
  assert.equal(file.size, PDF.length);
  assert.throws(() => tailoredForm({ pdf: new Uint8Array(3), source: '', meta: '' }), /empty or over 5 MB/);
});

test('one company is one entry, however it is spelled; no company, no entry', () => {
  const list = [
    { companyKey: 'acme', company: 'Acme, Inc.', resumeId: ID },
    { companyKey: 'globex', company: 'Globex', resumeId: '1c2d3e4f-0000-4000-8000-000000000001' },
  ];
  assert.equal(findTailored(list, 'ACME').resumeId, ID);
  assert.equal(findTailored(list, 'Acme Corp').resumeId, ID);
  assert.equal(findTailored(list, 'Initech'), null);
  assert.equal(findTailored(list, ''), null);
  assert.equal(findTailored(null, 'Acme'), null);
  assert.deepEqual([...tailoredIds(list)], [ID, '1c2d3e4f-0000-4000-8000-000000000001']);
});

test('an entry reads its file, source and delete through the resume routes', () => {
  const entry = { resumeId: ID, companyKey: 'acme' };
  assert.equal(tailoredFilePath(entry), `/api/me/resumes/${ID}/file`);
  assert.equal(tailoredSourcePath(entry), `/api/me/resumes/${ID}/source`);
  assert.equal(tailoredDeletePath(entry), `/api/me/resumes/${ID}`);
  // An id that isn't a UUID never reaches a URL.
  assert.throws(() => tailoredFilePath({ resumeId: '../etc' }), /no id/);
  assert.throws(() => tailoredDeletePath({}), /no id/);
});
