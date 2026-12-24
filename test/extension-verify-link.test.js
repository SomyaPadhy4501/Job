'use strict';
// The emailed "verify your account" link (extension/autofill-codes.js): the
// sign-in helpers and the application ask for it with `force`, so Gmail is
// searched even when the page's own words don't say "verify" (Workday's
// sign-in panel right after Create Account often doesn't). Without that, the
// run waited minutes for a search that never started, then stopped with
// "Open the verification email ... then press Retry".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

const source = fs.readFileSync(path.join(__dirname, '../extension/autofill-codes.js'), 'utf8');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function load({ host = 'acme.wd5.myworkdayjobs.com', body = '<p>Create Account</p>', reply = { opened: true }, speed = 1 } = {}) {
  const { window, document } = parseHTML(`<html><head><title>Careers</title></head><body>${body}</body></html>`);
  if (typeof window.HTMLElement.prototype.attachShadow !== 'function')
    window.HTMLElement.prototype.attachShadow = function () {
      return this;
    };
  const sent = [];
  const context = vm.createContext({
    window,
    document,
    location: { hostname: host, pathname: '/en-US/Careers/login' },
    MutationObserver: class {
      observe() {}
    },
    setTimeout: (fn, ms = 0) => setTimeout(fn, ms / speed),
    clearTimeout,
    chrome: {
      runtime: {
        sendMessage: async (msg) => {
          sent.push(msg);
          return { ok: true, data: typeof reply === 'function' ? reply() : reply };
        },
      },
    },
  });
  context.globalThis = context;
  window.top = window;
  context.window = window;
  vm.runInContext(source, context, { filename: 'autofill-codes.js' });
  return { context, sent };
}

test('asked with force, it looks for the verify link at once, though the page never says "verify"', async () => {
  const { context, sent } = load();
  await tick(700); // the script's own first look: no verify words, so nothing
  assert.equal(sent.filter((m) => m.type === 'autofill:openVerifyLink').length, 0);
  context.__jobVerifyAgain(true);
  await tick(20);
  assert.equal(sent.filter((m) => m.type === 'autofill:openVerifyLink').length, 1);
  assert.equal(context.__jobVerify?.state, 'opened');
});

test('without force it still waits for the page’s own words', async () => {
  const { context, sent } = load();
  context.__jobVerifyAgain();
  await tick(20);
  assert.equal(sent.filter((m) => m.type === 'autofill:openVerifyLink').length, 0);
  assert.equal(context.__jobVerify, undefined);
});

test('nothing in Gmail yet: the state says "looking" at once, never a stale answer', async () => {
  let arrived = false;
  const { context } = load({ reply: () => ({ opened: arrived }) });
  context.__jobVerify = { state: 'none' }; // left by an earlier look
  context.__jobVerifyAgain(true);
  assert.equal(context.__jobVerify.state, 'looking');
  arrived = true; // the email lands: the next look (1.5 s) opens it and the poll ends
  await tick(1700);
  assert.equal(context.__jobVerify.state, 'opened');
});

test('Greenhouse never opens links (its codes are typed in instead)', async () => {
  const { context, sent } = load({ host: 'job-boards.greenhouse.io' });
  context.__jobVerifyAgain(true);
  await tick(20);
  assert.equal(sent.filter((m) => m.type === 'autofill:openVerifyLink').length, 0);
});

test('Workday sign-in consumes an already opened link once, then allows a new request', async () => {
  const { context, sent } = load({ body: '<div data-automation-id="signInContent">Please verify your account.</div>' });
  context.__jobVerifyAgain(true);
  await tick(20);
  const opened = context.__jobVerify;
  assert.equal(opened.state, 'opened');
  context.__jobVerifyAgain(true);
  assert.equal(context.__jobVerify, opened);
  assert.equal(sent.length, 1);
  context.__jobVerifyAgain(true);
  await tick(20);
  assert.equal(sent.length, 2);
  assert.equal(context.__jobVerify.state, 'opened');
});

test('a passing failure (a timeout, Gmail busy) doesn’t end the search; one that lasts does, with its words', async () => {
  let asks = 0;
  const passing = load({ speed: 200, reply: () => {
    if (++asks < 4) throw new Error('Couldn\'t reach Gmail. Try again shortly.');
    return { opened: true };
  } });
  passing.context.__jobVerifyAgain(true);
  await tick(150);
  assert.equal(asks, 4);
  assert.equal(passing.context.__jobVerify.state, 'opened');

  let refused = 0;
  const lasting = load({ speed: 200, reply: () => {
    refused++;
    throw new Error('Connect the Gmail account used for your saved job-site login in Alerts & Connectors.');
  } });
  lasting.context.__jobVerifyAgain(true);
  await tick(150);
  assert.equal(refused, 1, 'asked once');
  assert.equal(lasting.context.__jobVerify.state, 'unavailable');
  assert.match(lasting.context.__jobVerify.message, /Connect the Gmail account/);

  let down = 0;
  const board = load({ speed: 200, reply: () => {
    down++;
    throw new Error('Could not reach the job board. Try again in a moment.');
  } });
  board.context.__jobVerifyAgain(true);
  await tick(300);
  assert.equal(down, 6, 'not forever');
  assert.equal(board.context.__jobVerify.state, 'unavailable');
});
