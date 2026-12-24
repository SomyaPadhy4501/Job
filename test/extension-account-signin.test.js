'use strict';
// The sign-in helper for sites other than Workday (extension/autofill-account.js)
// in an auto-apply run: what the site says after a failed sign-in decides
// what's next. Run against a fake page in linkedom, with time sped up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const Pages = require('../extension/application-pages');

const SOURCE = fs.readFileSync(path.join(__dirname, '../extension/autofill-account.js'), 'utf8');
const RealDate = Date;

// Loads the helper on `html` for an auto-apply run. `kept`: what an earlier
// page of the run left (as autofill.js restores it). `onPress(doc)`: what
// the site does when a button is pressed.
function page(html, { known = false, kept = null, onPress = () => {} } = {}) {
  const win = parseHTML('<html><body>' + html + '</body></html>');
  const { document } = win;
  const hidden = (el) => {
    for (let n = el; n && n.getAttribute; n = n.parentElement) if (n.hasAttribute('hidden')) return true;
    return false;
  };
  Object.defineProperty(win.HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return hidden(this) ? 0 : 10; } });
  Object.defineProperty(win.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return hidden(this) ? 0 : 10; } });
  win.HTMLElement.prototype.getClientRects = function () { return hidden(this) ? [] : [{}]; };
  win.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 10 });
  for (const b of document.querySelectorAll('button')) b.addEventListener('click', () => onPress(document, b));
  const store = new Map();
  const sent = [];
  const start = RealDate.now();
  // Time runs 50x fast, so the 10-second wait for the site's answer is short:
  // the helper's clock and its timers alike. Its timers don't keep the test
  // process alive once the tests are done (a your-turn wait lasts 8 minutes).
  const SPEED = 50;
  const FastDate = class extends RealDate {
    static now() { return start + (RealDate.now() - start) * SPEED; }
  };
  const sandbox = {
    document,
    location: { hostname: 'careers.acme.example', href: 'https://careers.acme.example/login', pathname: '/login' },
    navigator: {},
    Event: win.Event,
    MouseEvent: win.Event,
    Date: FastDate,
    setTimeout: (fn, ms = 0, ...args) => setTimeout(fn, ms / SPEED, ...args).unref(),
    clearTimeout,
    setInterval: (fn, ms = 0, ...args) => setInterval(fn, ms / SPEED, ...args).unref(),
    clearInterval,
    MutationObserver: class { observe() {} },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    JobApplicationPages: Pages,
    chrome: {
      runtime: {
        sendMessage: async (msg) => {
          sent.push(msg);
          if (msg.type === 'autofill:sitePassword') return { ok: true, data: { email: 'pat@example.com', password: 'pw-123456', autoSignIn: true, known } };
          if (msg.type === 'autofill:getProfile') return { ok: true, data: { profile: { identity: { firstName: 'Pat', lastName: 'Lee' } } } };
          return { ok: true, data: {} };
        },
      },
    },
    __jobAutoRun: { id: 'job-1', accounts: true },
    __jobSignIn: kept ? { ...kept } : undefined,
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  sandbox.__jobAccountStep();
  return { document, sandbox, store, sent };
}

// Until the helper is done with this page (or has moved on to another form).
async function settled(sandbox, done) {
  for (let i = 0; i < 80; i++) {
    const s = sandbox.__jobSignIn;
    if (s && done(s)) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail('The helper didn’t finish: ' + JSON.stringify(sandbox.__jobSignIn));
}

const SIGN_IN = `
  <form>
    <input type="email" name="email">
    <input type="password" name="password">
    <button type="button">Sign in</button>
    <div role="alert" hidden></div>
  </form>
  <a href="#signup" id="signup">Create an account</a>`;
// The site's answer to Sign in, as its alert.
const answers = (said) => (doc) => {
  const alert = doc.querySelector('[role="alert"]');
  alert.textContent = said;
  alert.removeAttribute('hidden');
};
const clicks = (doc) => {
  const n = { count: 0 };
  doc.getElementById('signup').addEventListener('click', () => n.count++);
  return n;
};

test('a locked account ("try again later"): an account is made instead, without asking', async () => {
  const said = 'Your account is locked. Try again later.';
  const { document, sandbox, store } = page(SIGN_IN, { onPress: answers(said) });
  const signUp = clicks(document);
  const s = await settled(sandbox, (s) => s.action === 'create' || s.state === 'failed');
  assert.equal(s.state, 'working');
  assert.equal(s.action, 'create');
  assert.equal(s.triedCreate, true);
  assert.equal(s.locked, said, 'the site’s words, for if the new account fails too');
  assert.equal(signUp.count, 1, 'the sign-up link');
  // Kept for the sign-up page, if it's another page.
  assert.deepEqual(JSON.parse(store.get('jobAutoSignIn:job-1')), { triedCreate: true, triedSignIn: true, locked: said });
});

test('locked where this browser knows you have an account: an account is still tried', async () => {
  const said = 'Too many failed sign-in attempts. Please try again later.';
  const { document, sandbox } = page(SIGN_IN, { known: true, onPress: answers(said) });
  const signUp = clicks(document);
  const s = await settled(sandbox, (s) => s.action === 'create' || s.state === 'failed');
  assert.equal(s.action, 'create');
  assert.equal(signUp.count, 1);
});

test('no account found: one is made, without asking', async () => {
  const { document, sandbox } = page(SIGN_IN, { onPress: answers('No account found with this email address.') });
  const signUp = clicks(document);
  const s = await settled(sandbox, (s) => s.action === 'create' || s.state === 'failed');
  assert.equal(s.action, 'create');
  assert.equal(s.locked, undefined);
  assert.equal(signUp.count, 1);
});

test('a wrong password where you have an account: never a second account; you sign in, and it goes on', async () => {
  const said = 'Incorrect email or password.';
  const { document, sandbox, sent } = page(SIGN_IN, { known: true, onPress: answers(said) });
  const signUp = clicks(document);
  const s = await settled(sandbox, (s) => s.state === 'your-turn' || s.state === 'failed');
  assert.equal(s.state, 'your-turn', 'it waits for you instead of stopping');
  assert.match(s.message, /You seem to have an account at careers\.acme\.example already/);
  assert.match(s.message, /Incorrect email or password/);
  assert.ok(s.until > Date.now(), 'for a while');
  assert.equal(signUp.count, 0);
  assert.equal(sent.filter((m) => m.type === 'autofill:loginResult').at(-1).result, 'failed');
  // You sign in yourself: the form goes away, and the run goes on.
  document.querySelector('form').setAttribute('hidden', '');
  const after = await settled(sandbox, (s) => s.state === 'signed-in');
  assert.equal(after.state, 'signed-in');
  assert.equal(sent.filter((m) => m.type === 'autofill:loginResult').at(-1).result, 'you');
});

test('the site says nothing: it waits longer, never blames your password, and it’s your turn', async () => {
  // Nothing on the page after Sign in, and this browser knows the account.
  const { document, sandbox, sent } = page(SIGN_IN, { known: true });
  const signUp = clicks(document);
  const s = await settled(sandbox, (s) => s.state === 'your-turn' || s.state === 'failed');
  assert.equal(s.state, 'your-turn');
  assert.match(s.message, /^Signing in at careers\.acme\.example didn’t go through, and the site said nothing about why\./);
  assert.doesNotMatch(s.message, /password didn’t sign in/);
  assert.equal(sent.filter((m) => m.type === 'autofill:loginResult').at(-1).result, 'unclear', 'the password isn’t marked failed');
  assert.equal(signUp.count, 0);
});

test('locked, and the new account is refused (same email): it stops with both of the site’s answers', async () => {
  const locked = 'Your account is locked. Try again later.';
  const exists = 'An account with this email already exists.';
  const signUpForm = `
    <form>
      <input type="text" name="first_name" placeholder="First name">
      <input type="email" name="email">
      <input type="password" name="password">
      <input type="password" name="confirm_password" placeholder="Confirm password">
      <button type="button">Create account</button>
      <div role="alert" hidden></div>
    </form>
    <a href="#signin" id="signin">Sign in</a>`;
  const { document, sandbox } = page(signUpForm, {
    kept: { triedCreate: true, triedSignIn: true, locked },
    onPress: answers(exists),
  });
  let toSignIn = 0;
  document.getElementById('signin').addEventListener('click', () => toSignIn++);
  const s = await settled(sandbox, (s) => s.state === 'failed');
  assert.equal(
    s.message,
    `The site says: “${locked}” A new account couldn’t be made either: “${exists}”. Wait a while, then sign in there yourself and press Retry.`
  );
  assert.equal(toSignIn, 0, 'no second try at the locked sign-in');
  assert.equal(document.querySelector('input[name="first_name"]').value, 'Pat');
});

test('an unverified account: a new email is asked for early, once, and the login is put back before signing in again', async () => {
  const site = { verified: false, resent: 0, tries: [] };
  const { document, sandbox } = page(SIGN_IN.replace('<div role="alert" hidden></div>', '<div role="alert" hidden></div><button type="button" id="resend">Resend verification email</button>'), {
    onPress: (doc, b) => {
      if (b.id === 'resend') return void site.resent++;
      const pw = doc.querySelector('[name="password"]');
      site.tries.push(pw.value);
      if (site.verified) return void pw.setAttribute('hidden', '');
      pw.value = '';
      answers('Please verify your account before you sign in.')(doc);
    },
  });
  // Gmail: nothing until the new email is asked for (the first is too old).
  sandbox.__jobVerifyAgain = () => { sandbox.__jobVerify = { state: 'looking' }; }; // (forgets a link already opened)
  const inbox = setInterval(() => {
    if (!site.resent || site.verified) return;
    site.verified = true;
    sandbox.__jobVerify = { state: 'opened' };
  }, 20);
  try {
    await settled(sandbox, (s) => s.state === 'signed-in');
  } finally {
    clearInterval(inbox);
  }
  assert.equal(site.resent, 1);
  assert.deepEqual(site.tries, ['pw-123456', 'pw-123456'], 'never pressed with an emptied password box');
  assert.equal(document.querySelector('[name="password"]').value, 'pw-123456');
});
