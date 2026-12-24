'use strict';
// gmail.js in the worker, against a fake portal: what it asks for, what it
// trusts in the answer, and which links it opens. Gmail itself is read by the
// portal (crates/api/src/connectors.rs, tested in crates/api/tests/api.rs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pages = require('../extension/application-pages');

// Objects from the sandbox have its own prototypes.
const plain = (v) => JSON.parse(JSON.stringify(v));

const source = fs.readFileSync(path.join(__dirname, '../extension/gmail.js'), 'utf8');

function store(initial) {
  const data = { ...initial };
  return {
    data,
    get: async (k) => (typeof k === 'string' ? (k in data ? { [k]: data[k] } : {}) : {}),
    set: async (v) => Object.assign(data, v),
    remove: async (k) => [].concat(k).forEach((x) => delete data[x]),
  };
}

// `answers`: path -> the portal's JSON answer (or a function of the body).
function load(answers, createTab) {
  const opened = [];
  const asked = [];
  const session = store({ gmailToken: { token: 'old' } });
  const local = store({ gmailEmail: 'old@example.invalid' });
  const sandbox = {
    self: {},
    chrome: {
      storage: { session, local },
      tabs: {
        create: createTab || (async (o) => (opened.push(o.url), { id: 1 })),
        remove: async () => {},
        // Loaded a moment after it was opened.
        onUpdated: { addListener: (fn) => setImmediate(() => fn(1, { status: 'complete' })), removeListener() {} },
      },
    },
    JobApplicationPages: pages,
    URL,
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  async function request(p, init, optional, say) {
    const body = init?.body ? JSON.parse(init.body) : null;
    asked.push({ path: p, method: init?.method || 'GET', body, say });
    const answer = answers[p];
    if (answer === undefined) {
      if (optional) return null;
      throw new Error('Portal request failed (HTTP 404).');
    }
    const value = typeof answer === 'function' ? answer(body) : answer;
    return new Response(JSON.stringify(value));
  }
  return { G: sandbox.self.AutofillGmail, request, opened, asked, session, local };
}

test('codes: asks the portal with the shape and the used ids, remembers each email', async () => {
  const { G, request, asked } = load({
    'gmail/code': (b) => (b.skip.includes('m1') ? { code: null, messageId: null } : { code: '482913', messageId: 'm1' }),
  });
  assert.equal(await G.findCode(request, 'workday', 'acme', { length: 6, charset: 'digits' }), '482913');
  assert.deepEqual(asked[0], {
    path: 'gmail/code',
    method: 'POST',
    body: { site: 'workday', tenant: 'acme', length: 6, charset: 'digits', skip: [] },
    say: true,
  });
  assert.equal(await G.findCode(request, 'workday', 'acme', { length: 6, charset: 'digits' }), null, 'used once');
  assert.deepEqual(plain(asked[1].body.skip), ['m1']);
});

test('codes from several Gmail accounts: asked the same way, every used email remembered', async () => {
  // The portal reads every connected inbox and answers the newest fitting
  // email; the extension never names an account.
  const inboxes = [
    { id: 'b1', code: '222222' },
    { id: 'a1', code: '111111' },
  ];
  const { G, request, asked, session } = load({
    'gmail/code': (b) => {
      const m = inboxes.find((x) => !b.skip.includes(x.id));
      return m ? { code: m.code, messageId: m.id } : { code: null, messageId: null };
    },
  });
  const shape = { length: 6, charset: 'digits' };
  assert.equal(await G.findCode(request, 'workday', 'acme', shape), '222222');
  assert.equal(await G.findCode(request, 'workday', 'acme', shape), '111111');
  assert.equal(await G.findCode(request, 'workday', 'acme', shape), null);
  assert.deepEqual(plain(asked[2].body.skip), ['b1', 'a1']);
  assert.deepEqual(plain(session.data.gmailUsed), ['b1', 'a1']);
  for (const a of asked) assert.deepEqual(Object.keys(a.body).sort(), ['charset', 'length', 'site', 'skip', 'tenant']);
});

test('codes: only the shape the page asked for, whatever the portal answers', async () => {
  for (const [code, shape] of [
    ['12345', { length: 6, charset: 'digits' }],
    ['A1B2C3', { length: 6, charset: 'digits' }],
    ['<img src=x>', { length: 0, charset: 'alnum' }],
    [42, { length: 0, charset: 'alnum' }],
  ]) {
    const { G, request } = load({ 'gmail/code': { code, messageId: 'x1' } });
    assert.equal(await G.findCode(request, 'greenhouse', '', shape), null, String(code));
  }
  const { G, request, asked } = load({ 'gmail/code': { code: 'A1B2C3D4', messageId: 'g1' } });
  assert.equal(await G.findCode(request, 'greenhouse', '', { length: 8, charset: 'alnum' }), 'A1B2C3D4');
  assert.equal('tenant' in asked[0].body, false);
  assert.equal('company' in asked[0].body, false);
  // With the board and the company on the page: both go to the portal.
  await G.findCode(request, 'greenhouse', 'discord', { length: 8, charset: 'alnum' }, 'Discord');
  assert.equal(asked[1].body.tenant, 'discord');
  assert.equal(asked[1].body.company, 'Discord');
});

test('verify links: this company only, https, opened by the worker', async () => {
  for (const link of [
    'https://evil.example/verify?x=1',
    'https://other.wd5.myworkdayjobs.com/verify?t=2',
    'http://acme.wd5.myworkdayjobs.com/verify?t=2',
    'https://acme.wd5.myworkdayjobs.com/en-US/External/jobs',
    'javascript:alert(1)',
    null,
  ]) {
    const { G, request, opened } = load({ 'gmail/verify-link': { link, messageId: 'x' } });
    assert.equal(await G.openVerifyLink(request, 'acme'), false, String(link));
    assert.deepEqual(opened, []);
  }
  const good = 'https://acme.wd5.myworkdayjobs.com/en-US/External/activate?token=abc&x=1';
  const { G, request, opened, session } = load({ 'gmail/verify-link': { link: good, messageId: 'v1' } });
  assert.equal(await G.openVerifyLink(request, 'acme'), true);
  assert.deepEqual(opened, [good]);
  assert.deepEqual(plain(session.data.gmailUsed), ['v1']);
});

test('the old in-extension token is cleared', async () => {
  const { session, local } = load({});
  await new Promise((r) => setImmediate(r));
  assert.equal(session.data.gmailToken, undefined);
  assert.equal(local.data.gmailEmail, undefined);
});

test('the portal saying "not connected" reaches the caller', async () => {
  const { G } = load({});
  const request = async () => {
    throw new Error('Connect Gmail in Alerts & Connectors on the job board to fill codes.');
  };
  await assert.rejects(G.findCode(request, 'workday', 'acme', {}), /Alerts & Connectors/);
});

test('a tab creation failure leaves the verification email available for retry', async () => {
  const link = 'https://acme.wd1.myworkdayjobs.com/verify?token=example';
  const { G, request, session } = load({ 'gmail/verify-link': { link, messageId: 'v2' } }, async () => {
    throw new Error('tab unavailable');
  });
  await assert.rejects(G.openVerifyLink(request, 'acme'), /tab unavailable/);
  assert.equal(session.data.gmailUsed, undefined);
});
