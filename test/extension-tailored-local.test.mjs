// The extension's copy of tailored resumes kept on this computer
// (extension/tailored-local.js), run in a VM with a stub chrome and IndexedDB:
// who may add, read and list them, and that only PDFs go in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fakeIndexedDB } from './fake-idb.mjs';

const source = readFileSync(new URL('../extension/tailored-local.js', import.meta.url), 'utf8');

function load({ portalUrl = 'https://board.example' } = {}) {
  let listener;
  const context = {
    indexedDB: fakeIndexedDB(),
    URL,
    atob,
    btoa,
    console,
    chrome: {
      runtime: { id: 'ext', onMessage: { addListener: (fn) => (listener = fn) } },
      storage: { local: { get: async () => ({ portalUrl }) } },
    },
  };
  context.globalThis = context;
  vm.runInNewContext(source, context);
  const send = (msg, sender) =>
    new Promise((resolve) => {
      const async = listener(msg, sender, resolve);
      if (async !== true) resolve(undefined);
    });
  return { send, context };
}

const BOARD = { id: 'ext', url: 'https://board.example/resumes', tab: { id: 1 }, frameId: 0 };
const EMPLOYER = { id: 'ext', url: 'https://jobs.lever.co/acme/1/apply', tab: { id: 2 }, frameId: 0 };
const PDF = Buffer.from('%PDF-1.5 tailored').toString('base64');
const ENTRY = { companyKey: 'acme', company: 'Acme', title: 'Acme - SWE - 2026-12-10 1430', fileName: 'Acme - SWE - 2026-12-10 1430.pdf', roles: ['SWE'], mode: 'aggressive', savedAt: '2026-12-10T14:30:00.000Z' };

test('the board page adds one, Autofill lists it and reads its PDF, the board deletes it', async () => {
  const { send } = load();
  const put = await send({ type: 'tailoredLocal:put', entry: ENTRY, base64: PDF }, BOARD);
  assert.equal(put.ok, true, put.error);
  assert.deepEqual(JSON.parse(JSON.stringify((await send({ type: 'tailoredLocal:list' }, BOARD)).items)), [{ companyKey: 'acme', savedAt: ENTRY.savedAt }]);
  const page = await send({ type: 'tailoredLocal:forPage' }, EMPLOYER);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].id, 'local:acme');
  assert.equal(page.items[0].company, 'Acme');
  assert.equal(page.items[0].pdf, undefined, 'the list carries no file');
  const file = await send({ type: 'tailoredLocal:file', id: 'local:acme' }, EMPLOYER);
  assert.equal(file.ok, true);
  assert.equal(file.name, ENTRY.fileName);
  assert.equal(Buffer.from(file.base64, 'base64').toString(), '%PDF-1.5 tailored');
  assert.equal((await send({ type: 'tailoredLocal:delete', companyKey: 'acme' }, BOARD)).ok, true);
  assert.equal((await send({ type: 'tailoredLocal:forPage' }, EMPLOYER)).items.length, 0);
  assert.match((await send({ type: 'tailoredLocal:file', id: 'local:acme' }, EMPLOYER)).error, /isn’t in the extension any more/);
});

test('only the board’s own top frame may add, delete or list them', async () => {
  const { send } = load();
  const refused = [
    EMPLOYER,
    { ...BOARD, frameId: 3 },
    { ...BOARD, url: 'https://board.example.evil.test/resumes' },
    { ...BOARD, id: 'another-extension' },
    { ...BOARD, tab: undefined },
    { ...BOARD, url: 'https://localhost/resumes' },
  ];
  for (const sender of refused) {
    for (const msg of [{ type: 'tailoredLocal:put', entry: ENTRY, base64: PDF }, { type: 'tailoredLocal:delete', companyKey: 'acme' }, { type: 'tailoredLocal:list' }]) {
      const r = await send(msg, sender);
      assert.equal(r.ok, false, `${msg.type} from ${sender.url} frame ${sender.frameId}`);
      assert.match(r.error, /Unsupported sender/);
    }
  }
  // The board running on this computer (development) may.
  assert.equal((await send({ type: 'tailoredLocal:list' }, { ...BOARD, url: 'http://localhost:5173/resumes' })).ok, true);
});

test('Autofill reads them only on https pages, and only from this extension', async () => {
  const { send } = load();
  await send({ type: 'tailoredLocal:put', entry: ENTRY, base64: PDF }, BOARD);
  for (const sender of [{ ...EMPLOYER, url: 'http://jobs.example/apply' }, { ...EMPLOYER, id: 'other' }, { ...EMPLOYER, tab: undefined }]) {
    assert.equal((await send({ type: 'tailoredLocal:file', id: 'local:acme' }, sender)).ok, false);
    assert.equal((await send({ type: 'tailoredLocal:forPage' }, sender)).ok, false);
  }
  assert.equal((await send({ type: 'tailoredLocal:file', id: 'acme' }, EMPLOYER)).ok, false);
});

test('only PDFs with a company go in, cleaned', async () => {
  const { send } = load();
  const html = Buffer.from('<html>not a pdf</html>').toString('base64');
  assert.match((await send({ type: 'tailoredLocal:put', entry: ENTRY, base64: html }, BOARD)).error, /isn’t a PDF/);
  assert.match((await send({ type: 'tailoredLocal:put', entry: { ...ENTRY, companyKey: '../x' }, base64: PDF }, BOARD)).error, /no company/);
  const odd = { ...ENTRY, fileName: '../../etc/passwd', mode: 'bold', title: 'A\nB' };
  assert.equal((await send({ type: 'tailoredLocal:put', entry: odd, base64: PDF }, BOARD)).ok, true);
  const [item] = (await send({ type: 'tailoredLocal:forPage' }, EMPLOYER)).items;
  assert.equal(item.fileName, '.. .. etc passwd.pdf');
  assert.equal(item.mode, 'honest');
  assert.equal(item.title, 'A B');
  // Messages that aren't ours are left for the other listeners.
  assert.equal(await send({ type: 'autofill:getProfile' }, EMPLOYER), undefined);
});

test('the apply agent hands over its copy through the worker', async () => {
  const { send, context } = load();
  const r = await context.agentPutTailored({ entry: ENTRY, base64: PDF });
  assert.deepEqual({ ...r }, { ok: true, id: 'local:acme' });
  assert.equal((await send({ type: 'tailoredLocal:forPage' }, EMPLOYER)).items[0].id, 'local:acme');
  const bad = await context.agentPutTailored({ entry: ENTRY, base64: '' });
  assert.equal(bad.ok, false);
});
