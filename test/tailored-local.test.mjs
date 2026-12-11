// Tailored resumes kept on the device (web/src/tailored-local.js): the folder
// you pick, this browser's storage, and the files the apply agent reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeFolder, fakeIndexedDB } from './fake-idb.mjs';
import { browserStore, checkPdf, folderStore, listAll, localId, makeEntry, parseEntry, safeName } from '../web/src/tailored-local.js';

const home = mkdtempSync(join(tmpdir(), 'tailored-local-'));
process.env.JOBBOARD_AGENT_HOME = home;
const agent = await import('../agent/lib/tailor.js');
test.after(() => rmSync(home, { recursive: true, force: true }));

const pdf = (text = 'tailored') => new TextEncoder().encode(`%PDF-1.5 ${text}`);
const acme = (extra = {}) =>
  makeEntry({
    company: 'Acme, Inc.',
    title: 'Acme - Backend Engineer - 2026-12-10 1430',
    roles: ['Backend Engineer'],
    mode: 'aggressive',
    jobIds: [42],
    baseResumeId: 'r1',
    template: 'jake',
    source: '\\documentclass{article}',
    when: new Date('2026-12-10T14:30:00Z'),
    ...extra,
  });

test('an entry names its company once, its files safely, and reads back the same', () => {
  const e = acme();
  assert.equal(e.companyKey, 'acme');
  assert.equal(e.fileName, 'Acme - Backend Engineer - 2026-12-10 1430.pdf');
  assert.equal(localId(e), 'local:acme');
  assert.equal(safeName('A/B: "Labs"'), 'A B Labs');
  assert.deepEqual(parseEntry(JSON.stringify(e)), e);
  assert.throws(() => makeEntry({ company: '', title: 'x' }), /no company/);
});

test('records that aren’t ours, or point outside the folder, are ignored', () => {
  assert.equal(parseEntry('not json'), null);
  assert.equal(parseEntry(JSON.stringify({ company: 'Acme', fileName: 'a.pdf' })), null);
  assert.equal(parseEntry(JSON.stringify({ ...acme(), fileName: '../secrets.pdf' })), null);
  assert.equal(parseEntry(JSON.stringify({ ...acme(), fileName: 'resume.exe' })), null);
  assert.equal(parseEntry(JSON.stringify({ ...acme(), mode: 'bold' })).mode, 'honest');
});

test('only PDFs, up to 5 MB', () => {
  assert.ok(checkPdf(pdf()));
  assert.throws(() => checkPdf(new TextEncoder().encode('<html>')), /isn’t a PDF/);
  assert.throws(() => checkPdf(new Uint8Array()), /empty/);
  assert.throws(() => checkPdf(new Uint8Array(5 * 1024 * 1024 + 1)), /over 5 MB/);
});

test('the folder: a PDF and its record, read back, one per company, removed together', async () => {
  const dir = fakeFolder();
  const store = folderStore(dir);
  const saved = await store.write(acme(), pdf('one'));
  assert.equal(saved.where, 'folder');
  assert.deepEqual([...dir.files.keys()].sort(), ['Acme - Backend Engineer - 2026-12-10 1430.pdf', 'Acme - Backend Engineer - 2026-12-10 1430.tailored.json']);
  // An older one for the same company, a record whose PDF is gone, and a stray file.
  await store.write(acme({ title: 'Acme - SRE - 2026-12-01 0900', when: new Date('2026-12-01T09:00:00Z') }), pdf('old'));
  dir.files.set('Globex - SWE.tailored.json', new TextEncoder().encode(JSON.stringify(makeEntry({ company: 'Globex', title: 'Globex - SWE' }))));
  dir.files.set('notes.txt', new TextEncoder().encode('hi'));
  const list = await store.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Acme - Backend Engineer - 2026-12-10 1430');
  assert.equal(list[0].source, '\\documentclass{article}');
  assert.equal(new TextDecoder().decode(await (await store.read(list[0])).arrayBuffer()), '%PDF-1.5 one');
  await store.remove(list[0]);
  assert.ok(!dir.files.has('Acme - Backend Engineer - 2026-12-10 1430.pdf'));
  assert.ok(!dir.files.has('Acme - Backend Engineer - 2026-12-10 1430.tailored.json'));
  // Removing what's already gone is fine.
  await store.remove(list[0]);
  await assert.rejects(store.write(acme(), new TextEncoder().encode('<html>not a pdf')), /isn’t a PDF/);
});

test('the apply agent reads what the board page writes', async () => {
  const dir = fakeFolder();
  await folderStore(dir).write(acme(), pdf());
  const real = join(home, 'shared-folder');
  rmSync(real, { recursive: true, force: true });
  (await import('node:fs')).mkdirSync(real);
  for (const [name, bytes] of dir.files) writeFileSync(join(real, name), bytes);
  const [t] = agent.readFolder(real);
  assert.equal(t.companyKey, 'acme');
  assert.equal(t.mode, 'aggressive');
  assert.deepEqual(t.roles, ['Backend Engineer']);
  assert.equal(t.file, join(real, 'Acme - Backend Engineer - 2026-12-10 1430.pdf'));
  // And the page reads what the agent writes.
  const made = acme({ company: 'Globex', title: 'Globex - SWE - 2026-12-10 1500' });
  agent.writeToFolder(real, { entry: made, pdf: Buffer.from(pdf('agent')).toString('base64') });
  const back = fakeFolder();
  for (const name of (await import('node:fs')).readdirSync(real)) back.files.set(name, (await import('node:fs')).readFileSync(join(real, name)));
  const keys = (await folderStore(back).list()).map((e) => e.companyKey).sort();
  assert.deepEqual(keys, ['acme', 'globex']);
});

test('this browser’s storage, when there’s no folder', async () => {
  const store = browserStore(fakeIndexedDB());
  assert.deepEqual(await store.list(), []);
  const saved = await store.write(acme(), pdf('browser'));
  assert.equal(saved.where, 'browser');
  const [e] = await store.list();
  assert.equal(e.companyKey, 'acme');
  assert.equal(e.pdf, undefined, 'the list carries no file');
  assert.equal(new TextDecoder().decode(await (await store.read(e)).arrayBuffer()), '%PDF-1.5 browser');
  await store.remove(e);
  assert.deepEqual(await store.list(), []);
  await assert.rejects(store.read(e), /isn’t in this browser/);
});

test('everything reachable, one per company, the folder’s first; a broken place is skipped', async () => {
  const folder = folderStore(fakeFolder());
  const browser = browserStore(fakeIndexedDB());
  await folder.write(acme(), pdf('folder'));
  await browser.write(acme({ title: 'Acme - newer in the browser' }), pdf('browser'));
  await browser.write(acme({ company: 'Globex', title: 'Globex - SWE' }), pdf('globex'));
  const broken = { where: 'folder', list: async () => Promise.reject(new Error('folder went away')) };
  const all = await listAll([broken, folder, browser]);
  assert.deepEqual(all.map((e) => [e.companyKey, e.where]), [['acme', 'folder'], ['globex', 'browser']]);
});
