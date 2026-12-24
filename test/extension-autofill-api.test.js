'use strict';
// Runs the worker's autofill-api.js against stub chrome/IndexedDB/fetch and
// checks it speaks the portal contract: paths, bearer auth, null handling.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pages = require('../extension/application-pages');

const source = fs.readFileSync(path.join(__dirname, '../extension/autofill-api.js'), 'utf8');
const tailoredSource = fs.readFileSync(path.join(__dirname, '../extension/tailored-local.js'), 'utf8');
const POPUP = 'chrome-extension://ext/popup.html';
const ATS_TAB = { id: 'ext', url: 'https://jobs.lever.co/acme/1234/apply', tab: { id: 1 } };
const FROM_POPUP = { id: 'ext', url: POPUP };

function area(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) {
      if (typeof keys === 'string') return keys in data ? { [keys]: data[keys] } : {};
      if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
      return Object.fromEntries(Object.entries(keys || {}).map(([k, v]) => [k, k in data ? data[k] : v]));
    },
    async set(v) {
      Object.assign(data, structuredClone(v));
    },
    async remove(k) {
      for (const key of [].concat(k)) delete data[key];
    },
  };
}
function fakeIndexedDB() {
  const store = {};
  return {
    open() {
      const req = {};
      setImmediate(() => {
        req.result = {
          close() {},
          transaction() {
            const tx = {
              objectStore: () => ({
                put(value, k) {
                  store[k] = structuredClone(value);
                  setImmediate(() => tx.oncomplete());
                  return { result: k };
                },
                get(k) {
                  const r = { result: store[k] && structuredClone(store[k]) };
                  setImmediate(() => tx.oncomplete());
                  return r;
                },
              }),
            };
            return tx;
          },
        };
        req.onsuccess();
      });
      return req;
    },
  };
}
const contractProfile = {
  user: { email: 'pat@example.invalid', name: 'Pat Example' },
  profile: {
    schema: 1,
    identity: { firstName: 'Pat', middleName: null, lastName: 'Example', preferredName: null, pronouns: null },
    workAuth: { authorizedUS: null, requiresSponsorshipNow: null, requiresSponsorshipFuture: null, visaStatus: null, optEndDate: null },
    eeo: { gender: 'decline', hispanicLatino: null, race: null, veteran: null, disability: null },
    misc: { over18: null, howDidYouHear: null },
  },
  resumes: [
    { id: 'r-1', title: 'Backend', tags: ['Backend'], isDefault: true, fileName: 'cv.pdf', mimeType: 'application/pdf', sizeBytes: 3 },
    { id: 'r-2', title: 'ML', tags: ['ML'], isDefault: false, fileName: 'ml.pdf', mimeType: 'application/pdf', sizeBytes: 3 },
  ],
  answers: [{ question: 'Why us?', answer: 'Because.' }],
};

function load({ portalUrl = 'https://portal.example', routes = {}, granted = [], gmail, wake } = {}) {
  const calls = [];
  let listener;
  const local = area({ portalUrl });
  const session = area();
  const chrome = {
    runtime: {
      id: 'ext',
      getURL: (p) => 'chrome-extension://ext/' + p,
      onMessage: { addListener: (fn) => (listener = fn) },
    },
    storage: { local, session },
    // Sites allowed with "Autofill this page" (optional host permissions).
    permissions: { contains: async ({ origins }) => origins.every((o) => granted.includes(o)) },
  };
  async function fetch(url, init) {
    calls.push({ url, init });
    const u = new URL(url);
    const route = routes[(init.method || 'GET') + ' ' + u.pathname + u.search];
    if (!route) return new Response('', { status: 404 });
    return typeof route === 'function' ? route(init) : route();
  }
  const sandbox = {
    chrome,
    fetch,
    indexedDB: fakeIndexedDB(),
    crypto: globalThis.crypto,
    TextEncoder,
    AbortSignal,
    URL,
    btoa,
    JobApplicationPages: pages,
    AutofillGmail: gmail,
    ...(wake ? { agentAutoApplyWake: wake } : {}),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(tailoredSource, sandbox);
  vm.runInNewContext(source, sandbox);
  // Replies are JSON-serialized, as chrome.runtime messaging does.
  const send = (msg, sender = ATS_TAB) =>
    new Promise((resolve) => {
      assert.equal(listener(msg, sender, (r) => resolve(JSON.parse(JSON.stringify(r)))), true);
    });
  return { send, calls, local, session, share: (...a) => sandbox.AutofillShare(...a), auto: () => sandbox.AutofillAutoApply };
}
const json = (body, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('tailored resumes come from the job board: the list, and one PDF by its company key, with bearer auth', async () => {
  const api = load({
    routes: {
      'GET /api/autofill/profile': json(contractProfile),
      'GET /api/autofill/tailored': json({
        tailored: [
          { companyKey: 'acme', company: 'Acme', title: 'SWE', fileName: 'Acme - SWE.pdf', roles: ['SWE'], mode: 'honest', savedAt: '2026-12-10T14:30:00.000Z', resumeId: 'r-9' },
          { companyKey: '../x', company: 'Bad', title: 'x', fileName: 'x.pdf', roles: [], mode: 'honest', savedAt: '' },
        ],
      }),
      'GET /api/autofill/tailored/acme/file': () => new Response(Buffer.from('%PDF-1.5 tailored'), { headers: { 'Content-Type': 'application/pdf' } }),
      'GET /api/autofill/tailored/caf%C3%A9/file': () => new Response(Buffer.from('%PDF-1.5 cafe'), { headers: { 'Content-Type': 'application/pdf' } }),
    },
  });
  assert.equal((await api.send({ type: 'autofill:configure', token: 'tok-1' }, FROM_POPUP)).ok, true);
  const { binding } = (await api.send({ type: 'autofill:getProfile' })).data;
  const list = await api.send({ type: 'autofill:tailored', binding }, FROM_POPUP);
  assert.equal(list.ok, true, list.error);
  assert.deepEqual(
    list.data.tailored.map((t) => t.id),
    ['local:acme'],
    'an entry with a bad company key is left out'
  );
  const file = await api.send({ type: 'autofill:tailoredFile', companyKey: 'acme', binding }, FROM_POPUP);
  assert.equal(file.ok, true, file.error);
  assert.equal(file.data.mimeType, 'application/pdf');
  assert.equal(Buffer.from(file.data.base64, 'base64').toString(), '%PDF-1.5 tailored');
  const accented = await api.send({ type: 'autofill:tailoredFile', companyKey: 'café', binding }, ATS_TAB);
  assert.equal(accented.ok, true, accented.error);
  const tailoredCalls = api.calls.filter((c) => new URL(c.url).pathname.startsWith('/api/autofill/tailored'));
  assert.deepEqual(
    tailoredCalls.map((c) => new URL(c.url).pathname),
    ['/api/autofill/tailored', '/api/autofill/tailored/acme/file', '/api/autofill/tailored/caf%C3%A9/file']
  );
  for (const c of tailoredCalls) assert.equal(c.init.headers.Authorization, 'Bearer tok-1');
});

test('a portal without the list has none; a missing or non-PDF file, a bad key, a stale binding and a foreign page are refused', async () => {
  const api = load({
    routes: {
      'GET /api/autofill/profile': json(contractProfile),
      'GET /api/autofill/tailored/html/file': () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }),
    },
  });
  await api.send({ type: 'autofill:configure', token: 'tok-1' }, FROM_POPUP);
  const { binding } = (await api.send({ type: 'autofill:getProfile' })).data;
  assert.deepEqual((await api.send({ type: 'autofill:tailored', binding })).data, { tailored: [] });
  assert.match((await api.send({ type: 'autofill:tailoredFile', companyKey: 'nobody', binding })).error, /isn’t on the job board any more/);
  assert.match((await api.send({ type: 'autofill:tailoredFile', companyKey: 'html', binding })).error, /isn’t a PDF/);
  assert.match((await api.send({ type: 'autofill:tailoredFile', companyKey: '../x', binding })).error, /Invalid tailored resume/);
  assert.match((await api.send({ type: 'autofill:tailored', binding: 'stale' })).error, /Reopen Autofill/);
  assert.match((await api.send({ type: 'autofill:tailoredFile', companyKey: 'acme', binding: 'stale' })).error, /Reopen Autofill/);
  const elsewhere = { id: 'ext', url: 'http://jobs.example/apply', tab: { id: 3 } };
  assert.match((await api.send({ type: 'autofill:tailored', binding }, elsewhere)).error, /Unsupported site/);
});

test('a tailored queue item attaches its company’s copy or stops; the base resume is never put in its place', () => {
  const autofillSrc = fs.readFileSync(path.join(__dirname, '../extension/autofill.js'), 'utf8');
  const autoapplySrc = fs.readFileSync(path.join(__dirname, '../extension/autoapply.js'), 'utf8');
  assert.match(autofillSrc, /task\.resumeTailored === true \? \{ company: task\.company \|\| jobCompany\(\) \}/);
  assert.match(autofillSrc, /msg\.resumeTailored === true \? \{ company: autoCompany \}/);
  assert.match(autofillSrc, /if \(!t\) throw new Error\(TAILORED_GONE\)/);
  assert.match(autofillSrc, /localFile\(resume, data\.binding\)/);
  // The agent's fill picks a tailored resume by its own id: accepted without the list, read by its id.
  assert.match(autofillSrc, /!unlisted\(opts\.resumeId\)/);
  assert.match(autofillSrc, /unlisted\(pickedId\) \? \{ id: pickedId/);
  assert.match(autoapplySrc, /resumeId: item\.resumeTailored === true \? '' : item\.resumeId \|\| ''/);
  assert.match(autoapplySrc, /\.\.\.\(run\.resumeTailored === true \? \{ resumeTailored: true \} : \{\}\)/);
});

test('profile, resume file, ranking and answers use the /api/autofill contract with bearer auth', async () => {
  let posted;
  const api = load({
    routes: {
      'GET /api/autofill/profile': json(contractProfile),
      'GET /api/autofill/resumes?title=Software%20Engineer%2C%20New%20Grad': json({ resumes: [contractProfile.resumes[1], contractProfile.resumes[0]] }),
      'GET /api/autofill/resumes/r-1/file': () =>
        new Response(new Uint8Array([37, 80, 68]), {
          headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="cv.pdf"' },
        }),
      'POST /api/autofill/answers': (init) => {
        posted = { body: JSON.parse(init.body), type: init.headers['Content-Type'] };
        return json({ saved: 1 })();
      },
    },
  });
  assert.deepEqual(await api.send({ type: 'autofill:configure', token: ' tok-1 ' }, FROM_POPUP), { ok: true, data: {} });
  const profile = await api.send({ type: 'autofill:getProfile' });
  assert.equal(profile.ok, true, profile.error);
  assert.equal(profile.data.user.email, 'pat@example.invalid');
  assert.equal(profile.data.profile.workAuth.authorizedUS, null);
  const binding = profile.data.binding;
  assert.ok(binding);

  const first = api.calls[0];
  assert.equal(first.url, 'https://portal.example/api/autofill/profile');
  assert.equal(first.init.headers.Authorization, 'Bearer tok-1');
  assert.equal(first.init.credentials, 'omit');
  assert.equal(first.init.redirect, 'error');

  const ranked = await api.send({ type: 'autofill:rankResumes', title: '  Software Engineer,\n New Grad ', binding });
  assert.deepEqual(ranked.data.resumes.map((r) => r.id), ['r-2', 'r-1']);

  const file = await api.send({ type: 'autofill:getResume', id: 'r-1', binding });
  assert.deepEqual(file.data, { base64: Buffer.from('%PD').toString('base64'), fileName: 'cv.pdf', mimeType: 'application/pdf' });

  const saved = await api.send({ type: 'autofill:saveAnswers', binding, answers: [{ question: 'Why us?', answer: 'Mission.', extra: 1 }] });
  assert.deepEqual(saved, { ok: true, data: { saved: 1 } });
  assert.deepEqual(posted, { body: { answers: [{ question: 'Why us?', answer: 'Mission.' }] }, type: 'application/json' });

  // Saving invalidates the cached profile so the new answer is used next fill.
  await api.send({ type: 'autofill:getProfile' });
  assert.equal(api.calls.filter((c) => c.url.endsWith('/profile')).length, 2);
  assert.ok(api.calls.every((c) => c.url.startsWith('https://portal.example/api/autofill/')));
});

test('a portal without server-side ranking answers 404 and the extension falls back', async () => {
  const api = load({ routes: { 'GET /api/autofill/profile': json(contractProfile) } });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  const { data } = await api.send({ type: 'autofill:getProfile' });
  assert.deepEqual(await api.send({ type: 'autofill:rankResumes', title: 'SWE', binding: data.binding }), {
    ok: true,
    data: { resumes: null },
  });
});

test('a rejected token tells the user to reconnect', async () => {
  const api = load({ routes: { 'GET /api/autofill/profile': json({}, 401) } });
  await api.send({ type: 'autofill:configure', token: 'old' }, FROM_POPUP);
  const r = await api.send({ type: 'autofill:getProfile' }, FROM_POPUP);
  assert.equal(r.ok, false);
  assert.match(r.error, /turned this connection off.*click Connect/);
});

test('only HTTPS (or loopback) portals, the popup for configuration, and https tabs for data', async () => {
  const insecure = load({ portalUrl: 'http://portal.example' });
  assert.match((await insecure.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP)).error, /HTTPS/);
  const loopback = load({ portalUrl: 'http://127.0.0.1:8787' });
  assert.equal((await loopback.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP)).ok, true);

  const api = load({ routes: { 'GET /api/autofill/profile': json(contractProfile) } });
  assert.match((await api.send({ type: 'autofill:configure', token: 't' })).error, /popup/);
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  for (const sender of [
    { id: 'ext', url: 'https://evil.example/apply' },
    { id: 'ext', url: 'http://jobs.lever.co/acme/1/apply', tab: { id: 2 } },
    { id: 'other', url: ATS_TAB.url, tab: { id: 2 } },
  ])
    assert.equal((await api.send({ type: 'autofill:getProfile' }, sender)).ok, false, sender.url);
  assert.equal(api.calls.length, 0);
  // A stale binding (token changed since the panel opened) is refused.
  assert.match((await api.send({ type: 'autofill:getResume', id: 'r-1', binding: 'stale' })).error, /Account changed/);
  // Changing the portal URL after connecting invalidates the token.
  api.local.data.portalUrl = 'https://other.example';
  assert.match((await api.send({ type: 'autofill:getProfile' })).error, /Not connected to the job board/);
  // The token is never written to chrome.storage (readable by content scripts).
  assert.ok(!JSON.stringify(api.local.data).includes('"t"'));
});

test('malformed answers are refused before anything is sent', async () => {
  const api = load({ routes: { 'GET /api/autofill/profile': json(contractProfile) } });
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  const { data } = await api.send({ type: 'autofill:getProfile' });
  for (const answers of [[], [{ question: 'Q', answer: '  ' }], [{ question: '', answer: 'A' }], 'x'])
    assert.equal((await api.send({ type: 'autofill:saveAnswers', binding: data.binding, answers })).ok, false);
  assert.equal(api.calls.filter((c) => c.init.method === 'POST').length, 0);
});

test('any https tab may ask for the profile; plain http and non-tab senders may not', async () => {
  const api = load({
    routes: { 'GET /api/autofill/profile': json(contractProfile) },
    granted: ['http://insecure.example/*'],
  });
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  for (const url of ['https://www.tesla.com/careers/search/job/apply/123', 'https://www.amazon.jobs/en/jobs/1/apply'])
    assert.equal((await api.send({ type: 'autofill:getProfile' }, { id: 'ext', url, tab: { id: 3 } })).ok, true, url);
  for (const sender of [
    { id: 'ext', url: 'http://insecure.example/apply', tab: { id: 3 } },
    { id: 'ext', url: 'https://www.tesla.com/careers/apply' },
    { id: 'other-extension', url: 'https://www.tesla.com/careers/apply', tab: { id: 3 } },
  ])
    assert.equal((await api.send({ type: 'autofill:getProfile' }, sender)).ok, false, sender.url);
});

test("shared listings go to /api/capture/jobs with the user's token, in batches of 200", async () => {
  const bodies = [];
  const api = load({
    routes: {
      'POST /api/capture/jobs': (init) => {
        bodies.push({ body: JSON.parse(init.body), auth: init.headers.Authorization, credentials: init.credentials });
        return json({ inserted: 1, updated: 2, rejected: 3, refused: 4 })();
      },
    },
  });
  await assert.rejects(api.share('https://www.tesla.com/careers', [{}]), /Not connected to the job board/);
  await api.send({ type: 'autofill:configure', token: 'tok-9' }, FROM_POPUP);
  const rows = Array.from({ length: 250 }, (_, i) => ({ job_title: 'SWE ' + i, apply_url: 'https://www.tesla.com/' + i }));
  const total = await api.share('https://www.tesla.com/careers', rows);
  assert.deepEqual(JSON.parse(JSON.stringify(total)), { inserted: 2, updated: 4, rejected: 6, refused: 8 });
  assert.deepEqual(bodies.map((b) => b.body.jobs.length), [200, 50]);
  assert.equal(bodies[0].body.pageUrl, 'https://www.tesla.com/careers');
  assert.equal(bodies[0].auth, 'Bearer tok-9');
  assert.equal(bodies[0].credentials, 'omit');
});

// The API takes 256 KB a request; Workday rows carry whole descriptions.
test('shared listings with long descriptions go in requests under 200 KB', async () => {
  const sizes = [];
  const api = load({
    routes: {
      'POST /api/capture/jobs': (init) => {
        sizes.push([JSON.parse(init.body).jobs.length, init.body.length]);
        return json({ inserted: 1 })();
      },
    },
  });
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  const rows = Array.from({ length: 30 }, (_, i) => ({
    job_title: 'SWE ' + i,
    apply_url: 'https://acme.wd5.myworkdayjobs.com/job/' + i,
    description: 'é'.repeat(10_000),
  }));
  await api.share('https://acme.wd5.myworkdayjobs.com/', rows);
  assert.equal(sizes.reduce((n, [jobs]) => n + jobs, 0), 30);
  assert.ok(sizes.length > 1);
  for (const [, chars] of sizes) assert.ok(chars * 2 < 256 * 1024, 'each request fits the API limit');
});

test("a refused share reports the portal's reason", async () => {
  const api = load({
    routes: { 'POST /api/capture/jobs': json({ error: "You've shared 3000 listings today" }, 429) },
  });
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  await assert.rejects(api.share('https://www.tesla.com/', [{}]), /3000 listings today/);
});

const WORKDAY = (extra = {}) => ({
  id: 'ext',
  url: 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Boston/SWE_1/apply',
  tab: { id: 7 },
  frameId: 0,
  documentLifecycle: 'active',
  ...extra,
});

// The Workday email and password are set on the job board; the worker reads
// them from the account (GET /api/autofill/workday-login) for Workday pages.
function workdayLogin(login) {
  return { 'GET /api/autofill/workday-login': (init) => json(typeof login === 'function' ? login(init) : login)() };
}

test('Workday sign-in: read from the account, with the bearer token, never kept locally', async () => {
  let auth;
  const api = load({
    routes: workdayLogin((init) => ((auth = init.headers.Authorization), { email: 'wd@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' })),
  });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  const ok = await api.send({ type: 'autofill:sitePassword' }, WORKDAY());
  assert.deepEqual(ok, { ok: true, data: { email: 'wd@example.invalid', password: 'Str0ng!Password', autoSignIn: true, known: false } });
  assert.equal(auth, 'Bearer tok');
  assert.ok(!JSON.stringify(api.local.data).includes('Str0ng'));
  assert.ok(!JSON.stringify(api.session.data).includes('Str0ng'));
  // The popup has nothing to set any more.
  assert.equal((await api.send({ type: 'autofill:setSitePassword', password: 'Str0ng!Password' }, FROM_POPUP)).ok, false);
});

test('Workday sign-in: nothing set on the site, or an older site, gives no password', async () => {
  const unset = load({ routes: workdayLogin({ email: null, password: null }) });
  await unset.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  assert.deepEqual((await unset.send({ type: 'autofill:sitePassword' }, WORKDAY())).data, { password: null });
  const older = load();
  await older.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  assert.deepEqual((await older.send({ type: 'autofill:sitePassword' }, WORKDAY())).data, { password: null });
  // Not connected: asks to connect.
  assert.match((await load().send({ type: 'autofill:sitePassword' }, WORKDAY())).error, /Connect/);
});

test('Workday sign-in: only the top frame of a Workday page gets it', async () => {
  const api = load({ granted: ['https://careers.example/*'], routes: workdayLogin({ email: 'wd@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' }) });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  for (const sender of [
    ATS_TAB, // Lever
    { id: 'ext', url: 'https://careers.example/apply', tab: { id: 3 }, frameId: 0 }, // a site allowed with "Autofill this page"
    WORKDAY({ frameId: 2 }), // a frame inside the Workday page
    WORKDAY({ documentLifecycle: 'prerender' }),
    FROM_POPUP,
  ]) {
    const r = await api.send({ type: 'autofill:sitePassword' }, sender);
    assert.equal(r.ok, false, sender.url);
  }
});

test('Workday sign-in: a failed sign-in stops automatic attempts; a password changed on the site resets it', async () => {
  let login = { email: 'wd@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' };
  const api = load({ routes: workdayLogin(() => login) });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, WORKDAY())).data.autoSignIn, true);
  await api.send({ type: 'autofill:loginResult', result: 'failed' }, WORKDAY());
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, WORKDAY())).data.autoSignIn, false);
  // Another company is unaffected.
  const other = WORKDAY({ url: 'https://other.wd1.myworkdayjobs.com/x/job/1' });
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, other)).data.autoSignIn, true);
  // Three fills per company per 10 minutes.
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, WORKDAY())).ok, true);
  assert.match((await api.send({ type: 'autofill:sitePassword' }, WORKDAY())).error, /Too many/);
  // Changed on the site: a fresh company may try again automatically.
  login = { email: 'wd@example.invalid', password: 'An0ther!Password', updatedAt: 't2' };
  const third = WORKDAY({ url: 'https://third.wd1.myworkdayjobs.com/x/job/1' });
  await api.send({ type: 'autofill:loginResult', result: 'failed' }, third);
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, third)).data.autoSignIn, true);
});

test('Greenhouse boards come from the page address, embedded forms included', () => {
  assert.equal(pages.greenhouseBoard('https://job-boards.greenhouse.io/discord/jobs/123'), 'discord');
  assert.equal(pages.greenhouseBoard('https://boards.greenhouse.io/AndurilIndustries/jobs/9?gh_src=x'), 'andurilindustries');
  assert.equal(pages.greenhouseBoard('https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=1'), 'stripe');
  assert.equal(pages.greenhouseBoard('https://job-boards.greenhouse.io/embed/job_app?for=../x'), '');
  assert.equal(pages.greenhouseBoard('https://jobs.lever.co/acme/1'), '');
});

test('Workday companies are told apart on both Workday hosts', () => {
  assert.equal(pages.workdayTenant('https://nvidia.wd5.myworkdayjobs.com/en-US/X/job/1'), 'nvidia');
  assert.equal(pages.workdayTenant('https://wd1.myworkdaysite.com/en-US/recruiting/Acme/External/job/1'), 'acme');
  assert.equal(pages.workdayTenant('https://wd1.myworkdaysite.com/recruiting/beta/x'), 'beta');
  assert.equal(pages.workdayTenant('https://jobs.lever.co/acme/1'), '');
});

test('Gmail: asked through the portal; other sites only with their own mail domains', async () => {
  const asked = [];
  const gmail = {
    findCode: async (request, site, tenant, shape, company, domains) =>
      (asked.push({ site, tenant, shape, company, domains, request: typeof request }), '123456'),
    openVerifyLink: async (request, tenant, other) => (asked.push({ verify: tenant, other }), true),
  };
  const api = load({ gmail });
  const gh = { id: 'ext', url: 'https://job-boards.greenhouse.io/acme/jobs/1', tab: { id: 4 }, frameId: 3 };
  // Not connected to an account yet: nothing to ask.
  assert.match((await api.send({ type: 'autofill:findCode', length: 6 }, gh)).error, /Not connected to the job board/);
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  // Connecting happens on the portal now, never in the extension.
  assert.equal((await api.send({ type: 'autofill:gmailConnect' }, FROM_POPUP)).ok, false);
  // The popup no longer shows Gmail; status lives on the job board.
  assert.equal((await api.send({ type: 'autofill:gmailStatus' }, FROM_POPUP)).ok, false);
  for (const sender of [FROM_POPUP, { id: 'ext', url: 'http://careers.example/apply', tab: { id: 3 }, frameId: 0 }]) {
    assert.equal((await api.send({ type: 'autofill:findCode', length: 6 }, sender)).ok, false, sender.url);
  }
  assert.deepEqual(
    (await api.send({ type: 'autofill:findCode', length: 8, charset: 'whatever', company: '  Acme \n Corp ' }, gh)).data,
    { code: '123456' }
  );
  assert.deepEqual((await api.send({ type: 'autofill:findCode', length: 99 }, WORKDAY())).data, { code: '123456' });
  // iCIMS mails for many employers: its domain, and the company on the page.
  const icims = { id: 'ext', url: 'https://careers-acme.icims.com/jobs/1/login', tab: { id: 5 }, frameId: 0 };
  assert.equal((await api.send({ type: 'autofill:findCode', length: 6, charset: 'digits', company: 'Acme' }, icims)).ok, true);
  // A company's own career site: only its own domain, no company needed.
  const own = { id: 'ext', url: 'https://careers.acme.co.uk/account/verify', tab: { id: 6 }, frameId: 0 };
  assert.equal((await api.send({ type: 'autofill:findCode', company: 'Acme' }, own)).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), [
    // Greenhouse: the board from the page's address and the company it shows.
    { site: 'greenhouse', tenant: 'acme', company: 'Acme Corp', domains: [], shape: { length: 8, charset: 'alnum' }, request: 'function' },
    // Workday: the tenant; a company name from the page is never sent.
    { site: 'workday', tenant: 'acme', company: '', domains: [], shape: { length: 0, charset: 'alnum' }, request: 'function' },
    { site: 'other', tenant: '', company: 'Acme', domains: ['icims.com'], shape: { length: 6, charset: 'digits' }, request: 'function' },
    { site: 'other', tenant: '', company: '', domains: ['acme.co.uk'], shape: { length: 0, charset: 'alnum' }, request: 'function' },
  ]);
  asked.length = 0;
  // Verify links: the page itself only (top frame), never Greenhouse.
  assert.equal((await api.send({ type: 'autofill:openVerifyLink' }, gh)).ok, false);
  assert.equal((await api.send({ type: 'autofill:openVerifyLink' }, { ...gh, frameId: 0 })).ok, false);
  assert.equal((await api.send({ type: 'autofill:openVerifyLink' }, WORKDAY({ frameId: 1 }))).ok, false);
  assert.deepEqual((await api.send({ type: 'autofill:openVerifyLink' }, WORKDAY())).data, { opened: true });
  assert.deepEqual((await api.send({ type: 'autofill:openVerifyLink', company: 'Acme' }, own)).data, { opened: true });
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), [
    { verify: 'acme', other: null },
    { other: { domains: ['acme.co.uk'], hosts: ['acme.co.uk'], company: '' } },
  ]);
});

test("Gmail: the portal's own message reaches the page", async () => {
  // The real gmail.js, wired to the real authenticated `request`.
  const gmailSource = fs.readFileSync(path.join(__dirname, '../extension/gmail.js'), 'utf8');
  const box = { self: {}, chrome: { storage: { session: area(), local: area() } }, JobApplicationPages: pages, URL };
  box.globalThis = box;
  vm.runInNewContext(gmailSource, box);
  const api = load({
    gmail: box.self.AutofillGmail,
    routes: {
      'POST /api/autofill/gmail/code': json({ error: 'Connect Gmail in Alerts & Connectors on the job board to fill codes.', code: 'conflict' }, 409),
    },
  });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  const gh = { id: 'ext', url: 'https://job-boards.greenhouse.io/acme/jobs/1', tab: { id: 4 }, frameId: 3 };
  assert.match((await api.send({ type: 'autofill:findCode', length: 6 }, gh)).error, /Alerts & Connectors/);
  const call = api.calls.find((c) => c.url.endsWith('/api/autofill/gmail/code'));
  assert.equal(call.init.headers.Authorization, 'Bearer tok');
  assert.equal(call.init.credentials, 'omit');
  assert.deepEqual(JSON.parse(call.init.body), { site: 'greenhouse', tenant: 'acme', length: 6, charset: 'alnum', skip: [] });
});

test("AI drafts: the tab's own address, a longer wait, and only the questions sent come back", async () => {
  let posted;
  const waits = [];
  const timeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => (waits.push(ms), timeout.call(AbortSignal, ms));
  try {
    const api = load({
      routes: {
        'GET /api/autofill/profile': json(contractProfile),
        'POST /api/autofill/draft': (init) => {
          posted = JSON.parse(init.body);
          return json({
            drafts: [
              { id: 'q0', answer: 'I want to build payments at Acme.', note: 'Check the number 87: it isn’t in your resume or story' },
              { id: 'q1', answer: 'Line one\nline two', note: 42 },
              { id: 'q7', answer: 'Not asked.' },
              { id: 'q0', answer: 'A second answer to q0.' },
            ],
            skipped: [
              { id: 'q2', reason: 'Only you can answer this.' },
              { id: 'q9', reason: 'Not asked.' },
            ],
            resumeId: 'r-1',
          })();
        },
      },
    });
    await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
    const { data } = await api.send({ type: 'autofill:getProfile' });
    const r = await api.send({
      type: 'autofill:draft',
      binding: data.binding,
      url: 'https://elsewhere.example/claimed',
      title: '  Backend   Engineer ',
      company: 'Acme',
      text: 'About Acme.\nWe build payments.',
      resumeId: 'r-1',
      questions: [
        { id: 'q0', label: 'Why Acme?', kind: 'long' },
        { id: 'q1', label: 'What interests you?', kind: 'short', maxChars: 12 },
        { id: 'q2', label: 'Salary expectations?', kind: 'long' },
      ],
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(posted.url, ATS_TAB.url);
    assert.equal(posted.title, 'Backend Engineer');
    assert.equal(posted.text, 'About Acme.\nWe build payments.');
    assert.equal(posted.resumeId, 'r-1');
    assert.deepEqual(posted.questions, [
      { id: 'q0', label: 'Why Acme?', kind: 'long' },
      { id: 'q1', label: 'What interests you?', kind: 'short', maxChars: 12 },
      { id: 'q2', label: 'Salary expectations?', kind: 'long' },
    ]);
    // A draft's note (text only) comes through; anything else is dropped.
    assert.deepEqual(r.data.drafts, [
      { id: 'q0', answer: 'I want to build payments at Acme.', note: 'Check the number 87: it isn’t in your resume or story' },
      { id: 'q1', answer: 'Line one' },
    ]);
    assert.deepEqual(r.data.skipped, [{ id: 'q2', reason: 'Only you can answer this.' }]);
    assert.ok(waits.includes(28000), String(waits));
  } finally {
    AbortSignal.timeout = timeout;
  }
});

test('AI drafts: refused from the popup, LinkedIn, a stale account or when turned off; the portal says why', async () => {
  let reply = json({ error: 'You can draft answers 40 times a day. Try again tomorrow.', code: 'rate_limited' }, 429);
  const api = load({
    routes: {
      'GET /api/autofill/profile': json(contractProfile),
      'POST /api/autofill/draft': () => reply(),
    },
  });
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  const { data } = await api.send({ type: 'autofill:getProfile' });
  const ask = { type: 'autofill:draft', binding: data.binding, title: 'Engineer', questions: [{ id: 'q0', label: 'Why us?' }] };
  const linkedin = { id: 'ext', url: 'https://www.linkedin.com/jobs/view/123', tab: { id: 2 } };
  assert.match((await api.send(ask, FROM_POPUP)).error, /application pages/);
  assert.match((await api.send(ask, linkedin)).error, /LinkedIn/);
  assert.match((await api.send({ ...ask, binding: 'stale' })).error, /Reopen Autofill/);
  assert.match((await api.send({ ...ask, binding: undefined })).error, /Reopen Autofill/);
  assert.match((await api.send({ ...ask, questions: [{ id: 'x', label: 'Why us?' }] })).error, /Nothing to draft/);
  assert.match((await api.send({ ...ask, questions: [] })).error, /Nothing to draft/);
  await api.local.set({ aiDrafts: false });
  assert.match((await api.send(ask)).error, /off/);
  assert.equal(api.calls.filter((c) => c.url.endsWith('/draft')).length, 0);
  await api.local.set({ aiDrafts: true });
  assert.equal((await api.send(ask)).error, 'You can draft answers 40 times a day. Try again tomorrow.');
  reply = () => new Response('', { status: 404 });
  assert.match((await api.send(ask)).error, /draft answers yet/);
});

test('AI drafts: choice questions carry their options, and only an exact option comes back', async () => {
  let posted;
  const api = load({
    routes: {
      'GET /api/autofill/profile': json(contractProfile),
      'POST /api/autofill/draft': (init) => {
        posted = JSON.parse(init.body);
        return json({
          drafts: [
            { id: 'q0', answer: 'No' },
            { id: 'q1', answer: 'Maybe' },
          ],
          skipped: [],
        })();
      },
    },
  });
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  const { data } = await api.send({ type: 'autofill:getProfile' });
  const r = await api.send({
    type: 'autofill:draft',
    binding: data.binding,
    title: 'Engineer',
    questions: [
      { id: 'q0', label: 'Do you have relatives at Acme?', kind: 'choice', options: ['Yes', 'No', 'Yes', ''], maxChars: 5 },
      { id: 'q1', label: 'Do you have a CS degree?', kind: 'choice', options: ['Yes', 'No'] },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(posted.questions[0], { id: 'q0', label: 'Do you have relatives at Acme?', kind: 'choice', options: ['Yes', 'No'] });
  assert.deepEqual(r.data.drafts, [{ id: 'q0', answer: 'No', choice: true }], 'an answer outside the options is dropped');
  const one = await api.send({
    type: 'autofill:draft',
    binding: data.binding,
    questions: [{ id: 'q0', label: 'Pick one', kind: 'choice', options: ['Only'] }],
  });
  assert.match(one.error, /Nothing to draft/);
});

test('auto-apply: next, summary and result go to /api/autofill/autoapply with the bearer token only', async () => {
  const ID = '00000000-0000-4000-8000-000000000001';
  const seen = [];
  const route = (body) => (init) => {
    seen.push({ body: JSON.parse(init.body), auth: init.headers.Authorization, credentials: init.credentials, redirect: init.redirect });
    return json(body)();
  };
  const api = load({
    routes: {
      'POST /api/autofill/autoapply/next': route({ item: { id: ID, task: 'fill', url: 'https://jobs.lever.co/acme/1' } }),
      ['GET /api/autofill/autoapply/' + ID]: (init) => {
        assert.equal(init.body, undefined, 'a GET has no body');
        return json({ item: { id: ID, url: 'https://jobs.lever.co/acme/1', answers: [] } })();
      },
      ['PUT /api/autofill/autoapply/' + ID + '/summary']: route({ status: 'prepared' }),
      ['POST /api/autofill/autoapply/' + ID + '/result']: (init) =>
        JSON.parse(init.body).outcome === 'submitted' ? json({ error: 'Only an application you approved can be submitted.' }, 403)() : route({ status: 'needs_you' })(init),
    },
  });
  // Without a connected token: nothing is asked.
  assert.deepEqual(JSON.parse(JSON.stringify(await api.auto().next())), { signedOut: true });
  assert.equal(api.calls.length, 0);
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  assert.equal((await api.auto().next()).item.id, ID);
  assert.equal((await api.auto().summary(ID, { fields: [] })).status, 'prepared');
  assert.deepEqual(seen[1].body, { summary: { fields: [] } });
  await api.auto().result(ID, 'needs_you', 'x'.repeat(500));
  assert.equal(seen[2].body.reason.length, 400);
  await assert.rejects(api.auto().result(ID, 'submitted'), /approved/);
  for (const s of seen) assert.deepEqual([s.auth, s.credentials, s.redirect], ['Bearer tok', 'omit', 'error']);
  assert.equal((await api.auto().item(ID)).item.url, 'https://jobs.lever.co/acme/1');
  await assert.rejects(api.auto().item('../me'), /Invalid queue item/);
  await assert.rejects(api.auto().summary('../../admin', {}), /Invalid queue item/);
});

test('auto-apply: the job-site login goes to the auto-apply window\'s own tab on any site, and to no other tab', async () => {
  const api = load({ routes: workdayLogin({ email: 'me@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' }) });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  const site = (tabId, extra = {}) => ({ id: 'ext', url: 'https://careers.example-corp.com/apply/42', tab: { id: tabId }, frameId: 0, ...extra });
  // No run: an unknown site's page can't have it by asking.
  assert.equal((await api.send({ type: 'autofill:sitePassword', autoRun: true }, site(5))).ok, false);
  await api.session.set({ autoApplyRun: { id: 'run-1', tabId: 5 } });
  const ok = await api.send({ type: 'autofill:sitePassword', autoRun: true }, site(5));
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.data.password, 'Str0ng!Password');
  for (const sender of [site(6), site(5, { frameId: 3 }), { ...site(5), url: 'http://careers.example-corp.com/apply' }]) {
    const r = await api.send({ type: 'autofill:sitePassword', autoRun: true }, sender);
    assert.equal(r.ok, false, JSON.stringify(sender));
  }
  // Without saying it's the run, the run's own tab is treated like any page.
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, site(5))).ok, false);
});

test('sign-in: "verify your account" isn\'t a wrong password, and the limit says what the site said', async () => {
  const api = load({ routes: workdayLogin({ email: 'me@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' }) });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  const said = 'Verify your account before you sign in or request a verification email.';
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, WORKDAY())).data.autoSignIn, true);
  await api.send({ type: 'autofill:loginResult', result: 'verify', error: said }, WORKDAY());
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, WORKDAY())).data.autoSignIn, true, 'the password is fine');
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, WORKDAY())).ok, true);
  const limit = await api.send({ type: 'autofill:sitePassword' }, WORKDAY());
  assert.match(limit.error, /Too many sign-in attempts here/);
  assert.ok(limit.error.includes(said), limit.error);
});

test('sign-in: an auto-apply window gets five tries per company in 10 minutes, and its message says what to do', async () => {
  const api = load({ routes: workdayLogin({ email: 'me@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' }) });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  await api.session.set({ autoApplyRun: { id: 'run-1', tabId: 9 } });
  const tab = WORKDAY({ tab: { id: 9 } });
  for (let i = 0; i < 5; i++) assert.equal((await api.send({ type: 'autofill:sitePassword', autoRun: true }, tab)).ok, true, 'try ' + (i + 1));
  await api.send({ type: 'autofill:loginResult', result: 'failed', error: 'Wrong email address or password' }, tab);
  const limit = await api.send({ type: 'autofill:sitePassword', autoRun: true }, tab);
  assert.match(limit.error, /Auto-apply stopped signing in here/);
  assert.match(limit.error, /Wrong email address or password/);
  assert.match(limit.error, /press Retry: Retry starts the count over/);
});

test('sign-in: a job you pressed Retry on starts the count over, once per site in that run', async () => {
  const api = load({ routes: workdayLogin({ email: 'me@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' }) });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  const tab = WORKDAY({ tab: { id: 9 } });
  const said = 'Verify your account before you sign in or request a verification email.';
  await api.session.set({ autoApplyRun: { id: 'run-1', tabId: 9, started: 1 } });
  for (let i = 0; i < 5; i++) assert.equal((await api.send({ type: 'autofill:sitePassword', autoRun: true }, tab)).ok, true);
  await api.send({ type: 'autofill:loginResult', result: 'verify', error: said }, tab);
  assert.equal((await api.send({ type: 'autofill:sitePassword', autoRun: true }, tab)).ok, false, 'the limit');
  // A run that didn't come from your Retry: still the limit.
  await api.session.set({ autoApplyRun: { id: 'run-1', tabId: 9, started: 2 } });
  assert.equal((await api.send({ type: 'autofill:sitePassword', autoRun: true }, tab)).ok, false);
  // You verified the account yourself and pressed Retry.
  await api.session.set({ autoApplyRun: { id: 'run-1', tabId: 9, started: 3, fresh: true } });
  for (let i = 0; i < 5; i++) assert.equal((await api.send({ type: 'autofill:sitePassword', autoRun: true }, tab)).ok, true, 'try ' + (i + 1));
  const again = await api.send({ type: 'autofill:sitePassword', autoRun: true }, tab);
  assert.equal(again.ok, false, 'once per site in that run');
  assert.doesNotMatch(again.error, /Verify your account/, 'the old message went with the old count');
  // Its next Retry: over again.
  await api.session.set({ autoApplyRun: { id: 'run-1', tabId: 9, started: 4, fresh: true } });
  assert.equal((await api.send({ type: 'autofill:sitePassword', autoRun: true }, tab)).ok, true);
});

test('sign-in results: nothing said doesn’t mark the password; signing in yourself remembers the site', async () => {
  const api = load({ routes: workdayLogin({ email: 'me@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' }) });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  const pw = async () => (await api.send({ type: 'autofill:sitePassword' }, WORKDAY())).data;
  assert.equal((await pw()).known, false);
  await api.send({ type: 'autofill:loginResult', result: 'unclear', error: '' }, WORKDAY());
  assert.equal((await pw()).autoSignIn, true, 'not marked failed');
  await api.send({ type: 'autofill:loginResult', result: 'failed', error: 'Wrong email address or password' }, WORKDAY());
  // You signed in yourself (with whatever password): an account there, and
  // the saved password stays marked.
  await api.send({ type: 'autofill:loginResult', result: 'you' }, WORKDAY());
  const after = await api.send({ type: 'autofill:sitePassword' }, WORKDAY());
  assert.equal(after.ok, true, after.error);
  assert.equal(after.data.known, true);
  assert.equal(after.data.autoSignIn, false);
});

test('what a site\'s sign-in message says about your account there', () => {
  const hint = pages.signInHint;
  assert.equal(hint('Verify your account before you sign in or request a verification email.'), 'unverified');
  assert.equal(hint('An account with this email address already exists.'), 'exists');
  assert.equal(hint('This email is already registered. Please sign in.'), 'exists');
  assert.equal(hint('We could not find an account with that email.'), 'none');
  assert.equal(hint('Email address not recognized'), 'none');
  assert.equal(hint('Your account is locked. Try again later.'), 'locked');
  assert.equal(hint('Wrong email address or password.'), 'wrong');
  assert.equal(hint('Invalid username or password'), 'wrong');
  assert.equal(hint('The password you entered is incorrect.'), 'wrong');
  assert.equal(hint('Something went wrong'), '', 'not about the account');
  assert.equal(hint(''), '');
});

test('sign-in: sites where you have an account are remembered (signed in, or made there), per company', async () => {
  const api = load({ routes: workdayLogin({ email: 'me@example.invalid', password: 'Str0ng!Password', updatedAt: 't1' }) });
  await api.send({ type: 'autofill:configure', token: 'tok' }, FROM_POPUP);
  const acme = WORKDAY();
  const other = WORKDAY({ url: 'https://other.wd1.myworkdayjobs.com/x/job/1' });
  const third = WORKDAY({ url: 'https://third.wd1.myworkdayjobs.com/x/job/1' });
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, acme)).data.known, false);
  await api.send({ type: 'autofill:loginResult', result: 'ok' }, acme);
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, acme)).data.known, true, 'signed in there');
  await api.send({ type: 'autofill:loginResult', result: 'created' }, other);
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, other)).data.known, true, 'an account made there');
  await api.send({ type: 'autofill:loginResult', result: 'failed', error: 'Wrong email address or password' }, third);
  assert.equal((await api.send({ type: 'autofill:sitePassword' }, third)).data.known, false, 'a failed sign-in proves nothing');
  // Kept in local storage: the site's name and when, nothing else.
  const kept = (await api.local.get('jobSiteAccounts')).jobSiteAccounts;
  assert.equal(Object.keys(kept).length, 2);
  for (const v of Object.values(kept)) for (const k of Object.keys(v)) assert.ok(['signedIn', 'created'].includes(k), k);
});

test('a Workday button is pressed through its click_filter overlay, never the dead button under it', () => {
  const { parseHTML } = require('linkedom');
  // Stevens's sign-in panel as it is (2026-12-07): the <button> is aria-hidden
  // and ignores presses; the overlay beside it is what Workday listens to.
  const { document } = parseHTML(`<div data-automation-id="signInContent"><form>
    <div data-automation-id="noCaptchaWrapper"><div>
      <div aria-label="Sign In" role="button" tabindex="0" data-automation-id="click_filter"></div>
      <button type="submit" data-automation-id="signInSubmitButton" tabindex="-2" aria-hidden="true">Sign In</button>
    </div></div>
    <div><button data-automation-id="createAccountLink">Create Account</button></div>
  </form></div>`);
  const panel = document.querySelector('[data-automation-id="signInContent"]');
  const signIn = document.querySelector('[data-automation-id="signInSubmitButton"]');
  assert.equal(pages.pressTarget(signIn, panel).getAttribute('data-automation-id'), 'click_filter');
  // No overlay: the button itself.
  const link = document.querySelector('[data-automation-id="createAccountLink"]');
  assert.equal(pages.pressTarget(link, panel), link);
  assert.equal(pages.pressTarget(null, panel), null);
});

test('matching your saved answers: needs the connection, sends only clean questions, keeps only real choices', async () => {
  let posted;
  const api = load({
    routes: {
      'GET /api/autofill/profile': json(contractProfile),
      'POST /api/autofill/match-answers': (init) => {
        posted = JSON.parse(init.body);
        return json({
          answers: [
            { id: 'm0', value: 'No', how: 'saved', note: 'From your answer to “Do you need sponsorship?”: check it' },
            { id: 'm1', value: 'Maybe', how: 'saved', note: 'x' },
            { id: 'm9', value: 'Yes', how: 'saved', note: 'not asked' },
          ],
        })();
      },
    },
  });
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  const { data } = await api.send({ type: 'autofill:getProfile' });
  const ask = {
    type: 'autofill:matchAnswers',
    binding: data.binding,
    company: '  Acme ',
    questions: [
      { id: 'm0', label: 'Will you require sponsorship?', options: ['Yes', 'No'] },
      { id: 'm1', label: 'Are you open to travel?', options: ['Yes', 'No'] },
      { id: 'bad', label: 'Dropped' },
    ],
  };
  // Like every request for your data, it carries this connection's binding.
  assert.match((await api.send({ ...ask, binding: undefined })).error, /Reopen Autofill/);
  const r = await api.send(ask);
  assert.equal(r.ok, true, r.error);
  assert.equal(posted.company, 'Acme');
  assert.equal(posted.ai, true);
  assert.deepEqual(posted.questions.map((q) => q.id), ['m0', 'm1']);
  // Only questions asked, and a list's answer only one of its own choices.
  assert.deepEqual(r.data.answers, [{ id: 'm0', value: 'No', how: 'saved', note: 'From your answer to “Do you need sponsorship?”: check it' }]);
  // With AI drafts off, the board is told not to ask the AI.
  await api.local.set({ aiDrafts: false });
  await api.send(ask);
  assert.equal(posted.ai, false);
});

test('automatic learning requires the same answer the user actually entered', () => {
  const src = fs.readFileSync(path.join(__dirname, '../extension/autofill.js'), 'utf8');
  const el = { value: 'Python', matches: () => true };
  const d = { type: 'text', label: 'Which coding language do you prefer?', el };
  const drafted = new Set();
  const capture = vm.runInNewContext(src.slice(src.indexOf('const entered = new WeakMap()'), src.indexOf('function hold(submitted)')) +
    '\n({ rememberInput, typedAnswers })', {
    F: require('../extension/autofill-fields'), adapter: { collect: () => [d], answer: () => el.value },
    inRow: () => false, drafted,
  });
  capture.rememberInput({ target: el, isTrusted: false });
  assert.equal(capture.typedAnswers()[0].scope, undefined);
  capture.rememberInput({ target: el, isTrusted: true });
  assert.equal(capture.typedAnswers()[0].scope, 'global');
  el.value = 'Go';
  assert.equal(capture.typedAnswers()[0].scope, undefined);
  capture.rememberInput({ target: el, isTrusted: true });
  drafted.add(d.label);
  assert.equal(capture.typedAnswers()[0].scope, undefined);
});

test('only human answers retain automatic reuse scope and pending answers stay with the account', async () => {
  const api = load();
  const connect = (token) => api.send({ type: 'autofill:configure', token }, FROM_POPUP);
  await connect('first');
  const hold = () => api.send({ type: 'autofill:holdAnswers', company: 'Example', submitted: true, answers: [
    { question: 'Preferred shift?', answer: 'Day', scope: 'global' },
    { question: 'Why us?', answer: 'An AI draft', drafted: true, scope: 'global' },
  ] });
  const take = async () => (await api.send({ type: 'autofill:takeAnswers' })).data;
  await hold();
  const held = await take();
  assert.ok(held.binding);
  assert.equal(held.answers[0].scope, 'global');
  assert.equal(held.answers[1].scope, undefined);
  assert.equal(await take(), null);
  await hold();
  await connect('second');
  assert.equal(await take(), null);
});

test('matching reads the available choices and factual prompts, skips essays and preserves manual input', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../extension/autofill.js'), 'utf8');
  const F = require('../extension/autofill-fields');
  const records = [
    ['textarea', 'Why this role?'], ['yesno', 'Are you open to weekends?'],
    ['text', 'Which coding language do you prefer?'], ['combo', 'Preferred shift?'],
    ['text', 'What is your preferred work schedule?'],
  ].map(([type, label]) => ({ group: 'Needs you', d: { type, label, el: { isConnected: true, matches: () => false } } }));
  const filled = [];
  const context = {
    F, isFile: () => false, freshField: (r) => r.d, inRow: () => false, jobCompany: () => 'Example',
    adapter: {
      blank: (d) => !d.entered,
      peekOptions: (d) => d.type === 'yesno' ? ['Yes', 'No'] : ['Select...', 'Day', 'Night'],
      write: (d, values) => { filled.push(values[0]); return true; },
    },
    api: async (_, { questions }) => {
      assert.deepEqual(JSON.parse(JSON.stringify(questions.map((q) => q.options))), [['Yes', 'No'], [], ['Day', 'Night'], []]);
      assert.equal(questions[1].label, records[2].d.label);
      records[4].d.entered = true;
      return { answers: questions.map(({ id }, i) => ({ id, value: ['Yes', 'Python', 'Day', 'Late'][i] })) };
    },
  };
  const match = vm.runInNewContext(src.slice(src.indexOf('const MATCHABLE ='), src.indexOf('function lookupRecords(')) + '\nmatchSaved', context);
  const result = await match(records, () => true, 'binding');
  assert.equal(result.matched, 3);
  assert.deepEqual(filled, ['Yes', 'Python', 'Day']);
});

test('the fill sends its connection with the matching request', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../extension/autofill.js'), 'utf8');
  assert.match(src, /api\('matchAnswers', \{ binding, /);
  assert.match(src, /matchSaved\(records, active, data\.binding\)/);
});

test('the matcher finds a box Workday drew again, and says why it skipped one', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../extension/autofill.js'), 'utf8');
  const body = src.slice(src.indexOf('async function matchSaved('), src.indexOf('function lookupRecords('));
  // The same question found again on the page, not dropped as gone.
  assert.match(body, /const d = freshField\(r\);/);
  assert.doesNotMatch(body, /r\.d\.el\?\.isConnected && !inRow/);
  // Each skip has its reason, for the agent's log.
  for (const why of ['no longer on the page', 'already holds', 'no answer for it in your profile', 'its choices couldn’t be read'])
    assert.ok(body.includes(why), why);
  assert.match(body, /return \{ asked: questions\.length, matched, found: found\.length, skipped \}/);
  // A list's box the fill couldn't write because Workday drew it again is found and tried once more.
  assert.match(src, /const again = freshField\(\{ d \}, true\);/);
  const agent = require('node:fs').readFileSync(require('node:path').join(__dirname, '../agent/lib/chrome.js'), 'utf8');
  assert.match(agent, /report\?\.matching\?\.skipped\?\.length/);
});

test('a question with boxes to tick takes your saved answer and goes to the matcher', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../extension/autofill.js'), 'utf8');
  // Your saved answer ticks a question's boxes, never an agreement's.
  assert.match(src, /\(d\.type !== 'checkbox' \|\| F\.classify\(d\)\.group === true\) &&\s*\(d\.row \? rowAnswer\(d\) : F\.savedAnswer\(/);
  assert.doesNotMatch(src, /d\.type !== 'checkbox' && F\.savedAnswer/);
  const body = src.slice(src.indexOf('async function matchSaved('), src.indexOf('function lookupRecords('));
  assert.match(body, /!MATCHABLE\.includes\(F\.classify\(r\.d\)\.kind\) && !F\.classify\(r\.d\)\.group/);
  assert.match(body, /\['select', 'radio', 'combo', 'checkbox', 'yesno'\]\.includes\(type\)/);
});

test('the send check reads a question drawn as boxes apart as the choices ticked', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../extension/autofill.js'), 'utf8');
  const fn = src.slice(src.indexOf('function choiceValue('), src.indexOf('async function checkApprovedStep('));
  const F = require('../extension/autofill-fields');
  const choiceValue = require('node:vm').runInNewContext(fn + 'choiceValue', {
    F, itemLabel: (d) => d.label, adapter: { read: (d) => d.value },
  });
  const boxes = ['A', 'B', 'C'].map((option) => ({
    label: 'Choose all', type: 'checkbox', options: [option], value: option === 'B' ? '' : 'Checked',
  }));
  const here = boxes.map((d, i) => [d, i]);
  const grouped = new Set();
  assert.equal(choiceValue(boxes[0], { value: 'A; C' }, here, grouped), 'A; C');
  // The unticked box is part of this question. A different question stays separate.
  here.push([{ ...boxes[0], label: 'Consent' }, 3]);
  grouped.clear();
  assert.equal(choiceValue(boxes[0], { value: 'A; C' }, here, grouped), 'A; C');
  assert.deepEqual([...grouped], [0, 1, 2]);
});

test('every saved answer in the fill is looked up for the job’s company, not the address’s', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../extension/autofill.js'), 'utf8');
  const body = src.slice(src.indexOf('async function runFill('), src.indexOf('function companyName('));
  const calls = body.match(/F\.savedAnswer\([^;]*?\)\)?/g) || [];
  assert.ok(calls.length >= 3, 'the fill looks up saved answers');
  for (const call of calls) assert.doesNotMatch(call, /companyName\(\)/, call);
  // Why it matters: an answer saved for "Bosch" is missed under the address's "BoschGroup".
  const F = require('../extension/autofill-fields');
  const answers = [{ question: 'How did you hear about us?', answer: 'Career fair', company: 'Bosch' }];
  assert.equal(F.savedAnswer('How did you hear about us?', answers, 'Bosch'), 'Career fair');
  assert.equal(F.savedAnswer('How did you hear about us?', answers, 'BoschGroup'), null);
});

// One-click connect (1.32.0): the board's own page hands over a key.
const BOARD_TAB = { id: 'ext', url: 'https://portal.example/autofill?connect=1', tab: { id: 7 }, frameId: 0 };
const KEY_A = 'jbt_' + 'a'.repeat(43);
const KEY_B = 'jbt_' + 'b'.repeat(43);

test('the board page connects the extension with a key it checked, and learns which key it replaced', async () => {
  const api = load({
    routes: {
      'GET /api/autofill/resumes': (init) => json({ resumes: [] }, [KEY_A, KEY_B].includes(init.headers.Authorization.slice(7)) ? 200 : 401)(),
      'GET /api/autofill/profile': json(contractProfile),
    },
  });
  assert.deepEqual(await api.send({ type: 'autofill:boardStatus' }, BOARD_TAB), { ok: true, data: { connected: false } });
  assert.deepEqual(await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB), { ok: true, data: { replaced: '' } });
  assert.deepEqual(await api.send({ type: 'autofill:boardStatus' }, BOARD_TAB), { ok: true, data: { connected: true } });
  // Connecting again replaces the key, and says the start of the old one.
  assert.deepEqual(await api.send({ type: 'autofill:boardConnect', token: KEY_B }, BOARD_TAB), {
    ok: true,
    data: { replaced: KEY_A.slice(0, 10) },
  });
  const profile = await api.send({ type: 'autofill:getProfile' });
  assert.equal(profile.ok, true, profile.error);
  assert.equal(api.calls.at(-1).init.headers.Authorization, 'Bearer ' + KEY_B);
  assert.ok(api.calls.every((c) => c.init.credentials === 'omit'));
});

test('only the board’s own top frame may connect, only with a key the board accepts', async () => {
  const api = load({
    routes: { 'GET /api/autofill/resumes': (init) => json({ resumes: [] }, init.headers.Authorization === 'Bearer ' + KEY_A ? 200 : 401)() },
  });
  const other = { ...BOARD_TAB, url: 'https://evil.example/autofill' };
  const frame = { ...BOARD_TAB, frameId: 3 };
  const popupLike = { id: 'ext', url: 'https://portal.example/autofill' };
  for (const sender of [other, frame, popupLike, ATS_TAB])
    assert.match((await api.send({ type: 'autofill:boardConnect', token: KEY_A }, sender)).error, /Unsupported site/);
  assert.match((await api.send({ type: 'autofill:boardConnect', token: 'tok-1' }, BOARD_TAB)).error, /isn’t a job board key/);
  assert.equal(api.calls.length, 0);
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  // A key the board refuses never replaces the working one.
  assert.match((await api.send({ type: 'autofill:boardConnect', token: KEY_B }, BOARD_TAB)).error, /refused that key/);
  assert.deepEqual(await api.send({ type: 'autofill:boardStatus' }, BOARD_TAB), { ok: true, data: { connected: true } });
});

test('a key turned off on the board reads as not connected', async () => {
  let live = true;
  const api = load({ routes: { 'GET /api/autofill/resumes': () => json({ resumes: [] }, live ? 200 : 401)() } });
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  live = false;
  assert.deepEqual(await api.send({ type: 'autofill:boardStatus' }, BOARD_TAB), { ok: true, data: { connected: false } });
});

test('an extension not connected anywhere takes a board on this computer or the main board, and moves there', async () => {
  const LOCAL_TAB = { id: 'ext', url: 'http://localhost:5173/autofill', tab: { id: 8 }, frameId: 0 };
  const api = load({
    portalUrl: 'https://job-two-xi.vercel.app',
    routes: { 'GET /api/autofill/resumes': (init) => json({ resumes: [] }, init.headers.Authorization === 'Bearer ' + KEY_A ? 200 : 401)() },
  });
  assert.deepEqual(await api.send({ type: 'autofill:boardStatus' }, LOCAL_TAB), { ok: true, data: { connected: false } });
  assert.deepEqual(await api.send({ type: 'autofill:boardConnect', token: KEY_A }, LOCAL_TAB), { ok: true, data: { replaced: '' } });
  assert.equal(api.calls.at(-1).url, 'http://localhost:5173/api/autofill/resumes');
  assert.equal(api.local.data.portalUrl, 'http://localhost:5173');
  assert.deepEqual(await api.send({ type: 'autofill:boardStatus' }, LOCAL_TAB), { ok: true, data: { connected: true } });
  // Connected now: another local board, or the main one, may not take it over.
  const OTHER_LOCAL = { ...LOCAL_TAB, url: 'http://127.0.0.1:4000/autofill' };
  const MAIN_TAB = { ...LOCAL_TAB, url: 'https://job-two-xi.vercel.app/autofill' };
  for (const tab of [OTHER_LOCAL, MAIN_TAB])
    assert.match((await api.send({ type: 'autofill:boardConnect', token: KEY_A }, tab)).error, /Unsupported site/);
  assert.equal(api.local.data.portalUrl, 'http://localhost:5173');
});

test('an unconnected extension never moves to a site that is neither local nor the main board', async () => {
  const api = load({ routes: { 'GET /api/autofill/resumes': json({ resumes: [] }) } });
  for (const url of ['https://evil.example/autofill', 'https://other-board.vercel.app/autofill', 'http://192.168.1.5:5173/autofill'])
    assert.match((await api.send({ type: 'autofill:boardConnect', token: KEY_A }, { id: 'ext', url, tab: { id: 9 }, frameId: 0 })).error, /Unsupported site/);
  // A key the local board refuses changes nothing.
  const LOCAL_TAB = { id: 'ext', url: 'http://localhost:5173/autofill', tab: { id: 8 }, frameId: 0 };
  const refused = load({ routes: { 'GET /api/autofill/resumes': json({}, 401) } });
  assert.match((await refused.send({ type: 'autofill:boardConnect', token: KEY_A }, LOCAL_TAB)).error, /refused that key/);
  assert.equal(refused.local.data.portalUrl, 'https://portal.example');
  assert.equal(api.calls.length, 0);
});

// 1.32.3: a resume added, renamed or replaced on the board reaches the
// extension without anyone updating or reconnecting it.
function boardWithResumes(resumes) {
  const account = { ...contractProfile, resumes };
  const api = load({
    routes: {
      // The ranking route lists the same resumes, in its own order.
      'GET /api/autofill/resumes': () => json({ resumes: [...account.resumes].reverse() })(),
      'GET /api/autofill/profile': () => json(account)(),
    },
  });
  return { api, account, profileCalls: () => api.calls.filter((c) => c.url.endsWith('/profile')).length };
}
const NEW_RESUME = { id: 'r-3', title: 'New grad 2026', tags: [], isDefault: true, fileName: 'new.pdf', mimeType: 'application/pdf', sizeBytes: 3 };

test('the board saying its resumes changed drops the cached profile, and the next read has the new resume', async () => {
  const { api, account, profileCalls } = boardWithResumes(contractProfile.resumes);
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  const before = await api.send({ type: 'autofill:getProfile' });
  assert.deepEqual(before.data.resumes.map((r) => r.id), ['r-1', 'r-2']);
  const firstRevision = api.local.data.resumesRevision;
  assert.ok(firstRevision);
  // Deleted both on the board, uploaded a new one.
  account.resumes = [NEW_RESUME];
  assert.deepEqual(await api.send({ type: 'autofill:resumesChanged' }, BOARD_TAB), { ok: true, data: { changed: true } });
  assert.equal(api.session.data.autofillProfile, undefined);
  // Panels watch this key and reload their list.
  assert.notEqual(api.local.data.resumesRevision, firstRevision);
  const after = await api.send({ type: 'autofill:getProfile' });
  assert.deepEqual(after.data.resumes.map((r) => [r.id, r.title]), [['r-3', 'New grad 2026']]);
  assert.equal(profileCalls(), 2);
});

test('a nudge with nothing changed keeps the cache, whatever order the board lists resumes in', async () => {
  const { api, profileCalls } = boardWithResumes(contractProfile.resumes);
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  await api.send({ type: 'autofill:getProfile' });
  const revision = api.local.data.resumesRevision;
  assert.deepEqual(await api.send({ type: 'autofill:resumesChanged' }, BOARD_TAB), { ok: true, data: { changed: false } });
  assert.ok(api.session.data.autofillProfile);
  assert.equal(api.local.data.resumesRevision, revision);
  await api.send({ type: 'autofill:getProfile' });
  assert.equal(profileCalls(), 1);
});

test('a cached profile older than 30 s checks the board’s resume list first: a new title shows at once', async () => {
  const { api, account, profileCalls } = boardWithResumes(contractProfile.resumes);
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  await api.send({ type: 'autofill:getProfile' });
  const age = () => (api.session.data.autofillProfile.checked = Date.now() - 31_000);
  // Unchanged: the cache stays, marked checked.
  age();
  await api.send({ type: 'autofill:getProfile' });
  assert.equal(profileCalls(), 1);
  assert.ok(api.session.data.autofillProfile.checked > Date.now() - 5000);
  // Renamed on the board (on another device, no board tab open here).
  account.resumes = [{ ...contractProfile.resumes[0], title: 'Backend, 2026' }, contractProfile.resumes[1]];
  age();
  const renamed = await api.send({ type: 'autofill:getProfile' });
  assert.equal(renamed.data.resumes[0].title, 'Backend, 2026');
  assert.equal(profileCalls(), 2);
  // `fresh` (a panel that misses a resume) always reads the board.
  await api.send({ type: 'autofill:getProfile', fresh: true });
  assert.equal(profileCalls(), 3);
});

test('only the connected board’s top frame may say resumes changed', async () => {
  const { api } = boardWithResumes(contractProfile.resumes);
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  const before = api.calls.length;
  assert.match((await api.send({ type: 'autofill:resumesChanged' }, { ...BOARD_TAB, frameId: 2 })).error, /Unsupported site/);
  assert.deepEqual(await api.send({ type: 'autofill:resumesChanged' }, { ...BOARD_TAB, url: 'https://evil.example/x' }), {
    ok: true,
    data: { changed: false },
  });
  assert.equal(api.calls.length, before);
});

test('autofill:queueJob is side-panel only, refuses sensitive sites, posts to /api/autofill/queue and wakes auto-apply', async () => {
  let woke = 0;
  const api = load({
    wake: async () => {
      woke++;
    },
    routes: {
      'GET /api/autofill/resumes': json({ resumes: contractProfile.resumes }),
      'GET /api/autofill/profile': json(contractProfile),
      'POST /api/autofill/queue': (init) => {
        const body = JSON.parse(init.body);
        const mode = body.url.includes('greenhouse.io') ? 'extension' : 'agent';
        return json({ item: { id: 'q-1' }, added: true, mode }, 201)();
      },
    },
  });
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  const profile = await api.send({ type: 'autofill:getProfile' });
  const binding = profile.data.binding;

  // Content scripts may never queue jobs directly.
  assert.match(
    (await api.send({ type: 'autofill:queueJob', binding, url: 'https://job-boards.greenhouse.io/acme/jobs/1' }, ATS_TAB)).error,
    /side panel/i
  );
  // LinkedIn / Indeed / Glassdoor refused.
  assert.match(
    (await api.send({ type: 'autofill:queueJob', binding, url: 'https://www.linkedin.com/jobs/view/1' }, FROM_POPUP)).error,
    /doesn’t run on this site/i
  );
  // Ready ATS queues with mode=extension and wakes auto-apply.
  const gh = await api.send(
    { type: 'autofill:queueJob', binding, url: 'https://job-boards.greenhouse.io/acme/jobs/1', title: 'SWE', company: 'Acme', resumeId: 'r-1' },
    FROM_POPUP
  );
  assert.equal(gh.ok, true);
  assert.equal(gh.data.mode, 'extension');
  assert.equal(woke, 1);
  // Non-ready site with mode=agent does not wake extension auto-apply.
  const wd = await api.send(
    { type: 'autofill:queueJob', binding, url: 'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/SWE_1', title: 'SWE', company: 'Acme' },
    FROM_POPUP
  );
  assert.equal(wd.ok, true);
  assert.equal(wd.data.mode, 'agent');
  assert.equal(woke, 1);
});

test('autofill:queueJob reports a plain error when the board does not have POST /api/autofill/queue yet', async () => {
  const api = load({
    routes: {
      'GET /api/autofill/resumes': json({ resumes: contractProfile.resumes }),
      'GET /api/autofill/profile': json(contractProfile),
      'POST /api/autofill/queue': json({}, 404),
    },
  });
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  const profile = await api.send({ type: 'autofill:getProfile' });
  const r = await api.send(
    { type: 'autofill:queueJob', binding: profile.data.binding, url: 'https://job-boards.greenhouse.io/acme/jobs/1' },
    FROM_POPUP
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /updated job board/i);
});

test('autofill:queueJob forwards resumeTailored: true without sending any PDF', async () => {
  let received;
  const api = load({
    routes: {
      'GET /api/autofill/resumes': json({ resumes: contractProfile.resumes }),
      'GET /api/autofill/profile': json(contractProfile),
      'POST /api/autofill/queue': (init) => {
        received = JSON.parse(init.body);
        return json({ item: { id: 'q-2' }, added: true, mode: 'agent' }, 201)();
      },
    },
  });
  await api.send({ type: 'autofill:boardConnect', token: KEY_A }, BOARD_TAB);
  const profile = await api.send({ type: 'autofill:getProfile' });
  const r = await api.send(
    { type: 'autofill:queueJob', binding: profile.data.binding, url: 'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/1', resumeTailored: true },
    FROM_POPUP
  );
  assert.equal(r.ok, true);
  assert.equal(received.resumeTailored, true);
});

test('cover letters: asked for the page’s own address and resume; the PDF by its id, with bearer auth', async () => {
  const id = '11111111-2222-4333-8444-555555555555';
  let posted;
  let reply = () => json({ id, text: 'Dear Acme Hiring Team,\n\nHello.\n\nSincerely,\nPat Example', note: null, fileName: 'Pat Example - Cover Letter - Acme.pdf', model: 'm' })();
  const api = load({
    routes: {
      'GET /api/autofill/profile': json(contractProfile),
      'POST /api/autofill/cover': (init) => {
        posted = JSON.parse(init.body);
        return reply();
      },
      [`GET /api/autofill/cover/${id}/file`]: () =>
        new Response('%PDF-1.4\n%%EOF', { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename*=UTF-8''Pat%20Example%20-%20Cover%20Letter%20-%20Acme.pdf" } }),
    },
  });
  await api.send({ type: 'autofill:configure', token: 't' }, FROM_POPUP);
  const { data } = await api.send({ type: 'autofill:getProfile' });
  const ask = { type: 'autofill:coverLetter', binding: data.binding, url: 'https://elsewhere.example/claimed', title: ' Backend  Engineer ', company: 'Acme', text: 'We build payments.', resumeId: 'local:acme' };
  const r = await api.send(ask);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(posted, { url: ATS_TAB.url, title: 'Backend Engineer', company: 'Acme', text: 'We build payments.', resumeId: 'local:acme' });
  assert.deepEqual({ ...r.data }, { id, text: 'Dear Acme Hiring Team,\n\nHello.\n\nSincerely,\nPat Example', note: '', fileName: 'Pat Example - Cover Letter - Acme.pdf' });
  const file = await api.send({ type: 'autofill:coverFile', binding: data.binding, id });
  assert.equal(file.ok, true, file.error);
  assert.equal(file.data.fileName, 'Pat Example - Cover Letter - Acme.pdf');
  assert.equal(atob(file.data.base64), '%PDF-1.4\n%%EOF');
  assert.ok(api.calls.every((c) => !c.url.includes('/cover') || new Headers(c.init?.headers || c.headers).get('Authorization') === 'Bearer t'));

  // Not from LinkedIn, a stale account, a made-up id, or with AI drafts off.
  const sent = api.calls.length;
  assert.match((await api.send(ask, { id: 'ext', url: 'https://www.linkedin.com/jobs/view/1', tab: { id: 2 } })).error, /LinkedIn/);
  assert.match((await api.send({ ...ask, binding: 'stale' })).error, /Reopen Autofill/);
  assert.match((await api.send({ type: 'autofill:coverFile', binding: 'stale', id })).error, /Reopen Autofill/);
  assert.match((await api.send({ type: 'autofill:coverFile', binding: data.binding, id: '../profile' })).error, /Invalid cover letter/);
  await api.local.set({ aiDrafts: false });
  assert.match((await api.send(ask)).error, /off/);
  assert.equal(api.calls.length, sent);
  await api.local.set({ aiDrafts: true });
  // An older board has no cover letters; the board's own reason is shown.
  reply = () => new Response('', { status: 404 });
  assert.match((await api.send(ask)).error, /can’t write cover letters yet/);
  reply = () => json({ error: 'The AI is busy. Try again in a minute.' }, 503)();
  assert.equal((await api.send(ask)).error, 'The AI is busy. Try again in a minute.');
});
