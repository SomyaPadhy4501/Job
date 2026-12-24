'use strict';

// Workday's sign-in and create-account step, with the one Workday email and
// password the user saved on the job board (Autofill page). Runs only on Workday hosts, in the top
// frame (its own manifest entry; never injected on other sites).
//
// - "Sign in with email" is chosen when Workday asks how to sign in.
// - Sign-in form: fills the profile email and the password, and presses
//   Sign In once, only after the user has interacted with the page (never in
//   an unattended window). If that fails, it offers Create account or Forgot
//   password, and makes no more automatic attempts until the password changes.
// - Create-account form: fills email, password and verify password, ticks
//   Workday's own "I agree" box and presses Create Account once (the user
//   asked for this; same conditions as Sign In). With a CAPTCHA on the form,
//   or anything off, it stops and asks instead. Then the verify-email link is
//   opened from Gmail by autofill-codes.js.
// Clicks are limited to Workday's sign-in controls, found by automation id,
// inside the sign-in panel. No CAPTCHA is ever touched.
//
// The apply agent (agent/ in the repo): when you approved, in chat, that its
// run may sign in and create accounts on this site, the worker says so
// (autofill:agentAccounts) and the same steps run without a click: Sign In
// once, and when that fails (no account at this company yet) Create Account
// once; when creating fails (you already have one) Sign In once more.
// Never more than one attempt of each per page.
(() => {
  if (window !== window.top || globalThis.__jobWorkdayLogin) return;
  globalThis.__jobWorkdayLogin = true;

  const $ = (root, id) => root.querySelector(`[data-automation-id="${id}"]`);
  const visible = (el) => !!el && el.isConnected && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const handled = new WeakSet();
  let note = null;
  let userTyped = false;
  let busy = false;
  const agentTried = { signIn: false, create: false };
  let afterCreateFailed = false;

  // The agent's approval for this page; asked again for a few seconds, since
  // the page can draw its form before the agent's approval is stored.
  async function agentApproval(ms = 8000) {
    const until = Date.now() + ms;
    for (;;) {
      try {
        if ((await ask('agentAccounts')).allowed) return true;
      } catch {}
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  // ─── Auto-apply (autofill.js) ─────────────────────────────────────────
  // In a window auto-apply opened for a job you queued, `__jobAutoRun` is set
  // by autofill.js (only on the worker's word; a page can't reach this
  // script's globals). Then sign-in is pressed, and with `accounts` an
  // account is created, without waiting for a click, and what happened is
  // left in `__jobSignIn` for the auto-apply run to read.
  // The apply agent's run on a site you approved for it (agent-bridge.js
  // agentAccounts, with "accounts" on) is run the same way (owner's call,
  // 2026-12-10): sign in without waiting for a click, create the account
  // when there's none, wait for the email verification Gmail opens, hand
  // the sign-in to you when it can't, and leave what happened in
  // `__jobSignIn`, which the agent reads (autofill.js agentSignIn). It was
  // the older one-try path, which reported nothing.
  let agentRun = null;
  // Nothing is done on a page until it's known whether the agent's run was
  // approved for it (stored before the agent opens or reloads it: one ask), so one
  // path handles it, never both.
  let agentChecked = false;
  const auto = () => globalThis.__jobAutoRun || agentRun;
  agentApproval(0).then((ok) => {
    if (ok && !globalThis.__jobAutoRun) {
      agentRun = { id: 'agent', accounts: true, agent: true };
      globalThis.__jobAgentRun = agentRun;
    }
    agentChecked = true;
    setTimeout(() => step(), 0);
  });
  function report(state, extra = {}) {
    globalThis.__jobSignIn = { ...(globalThis.__jobSignIn || {}), ...extra, state, at: Date.now() };
    // What was tried, kept for this run on the site's next page (its sign-in
    // and sign-up forms are often two pages), so each is tried once only.
    const run = globalThis.__jobAutoRun?.id;
    const s = globalThis.__jobSignIn;
    if (run)
      try {
        sessionStorage.setItem('jobAutoSignIn:' + run, JSON.stringify({ triedCreate: s.triedCreate, triedSignIn: s.triedSignIn, locked: s.locked }));
      } catch {}
  }
  const handledAuto = new WeakSet();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // The site's own words about a failed sign-in ("Verify your account
  // before you sign in or request a verification email.", "Wrong email
  // address or password"), shown to you as they are.
  const UNVERIFIED =
    /verify (?:your )?(?:account|email|e-mail)|not (?:yet )?verified|verification (?:email|link)|activate your account|confirm your (?:email|account)/i;
  // Workday's own boxes: "errorMessage", and "inputAlert" paragraphs under
  // a field ("Error: Please enter your password"), in the sign-in panel or
  // on the application page around it.
  const ERROR_BOXES =
    '[data-automation-id="errorMessage"],[data-automation-id="inputAlert"],[data-automation-id*="error" i],[data-automation-id*="alert" i],[role="alert"],[aria-live="assertive"],[class*="error" i]';
  function siteError(scope) {
    const page = document.querySelector('[data-automation-id="applyFlowPage"]');
    for (const where of [scope || document, ...(scope && page && page !== scope ? [page] : [])]) {
      for (const el of where.querySelectorAll(ERROR_BOXES)) {
        if (el.matches('input,textarea,select')) continue;
        const words = (el.textContent || '').replace(/\s+/g, ' ').replace(/^error:\s*/i, '').trim();
        if (words && words.length <= 300 && visible(el)) return words;
      }
    }
    return '';
  }
  // Auto-apply: waits for the verification link to be opened from Gmail
  // (autofill-codes.js), pressing the page's "Resend verification" once
  // if nothing came within RESEND_AFTER_MS: a retry hours later finds the
  // account's first email too old to use, and only a new one helps. True
  // once a link was opened.
  const RESEND_AFTER_MS = 40_000;
  async function awaitVerification(scope) {
    report('verifying', { message: 'Waiting for the verification email (opened from Gmail)…' });
    globalThis.__jobVerifyAgain?.(true);
    let resent = false;
    const started = Date.now();
    for (const until = started + 400_000; Date.now() < until; await sleep(1000)) {
      const v = globalThis.__jobVerify;
      if (v?.state === 'opened') {
        v.consumed = true;
        await sleep(6000); // the link's page has loaded (gmail.js): the site needs a moment to mark the account
        report('working', { verified: true });
        return true;
      }
      if (v?.state === 'unavailable') return false;
      const none = v?.state === 'none';
      if (none && resent) return false;
      if (none || (!resent && Date.now() - started > RESEND_AFTER_MS)) {
        const panel = document.querySelector('[data-automation-id="signInContent"]') || scope;
        const again = [...(panel || document).querySelectorAll('a,button,[role="button"]')].find((b) =>
          visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' &&
          /resend|send (?:it |the email |a new (?:link|email) )?again|request (?:a )?(?:new )?verification/i.test(b.textContent || '')
        );
        if (!again) {
          if (none) return false;
          continue;
        }
        resent = true;
        press(again, panel);
        await sleep(3000);
        // A search still going finds this email too; one that just opened a
        // link must not be thrown away for another.
        if (!['looking', 'opened'].includes(globalThis.__jobVerify?.state)) globalThis.__jobVerifyAgain?.(true);
      }
    }
    return false;
  }
  function unverified(site, said) {
    const verification = globalThis.__jobVerify;
    report('needs-verify', {
      message:
        (said ? `The site says: “${said}” ` : '') +
        `Your account at ${site} needs its email verified` +
        '. ' +
        (verification?.state === 'unavailable' ? (verification.message || 'Gmail lookup failed.') + ' ' :
          verification?.state === 'none' ? 'No matching verification link was found in the last 15 minutes. ' : '') +
        'Open the latest verification email for your job-site login or request a new one, then press Retry.',
    });
  }
  // Just after making the account here: most sites ask you to verify your
  // email first. Sign-in waits for that, once, instead of failing (and
  // using up attempts) before the account is verified.
  // An account here that your job-site password didn't open: a different
  // password at this site. Never reset for you: you sign in once yourself.
  function existing(site, said) {
    yourTurn(
      said
        ? `You seem to have an account at ${site} already, and your job-site password didn’t sign in (the site says: “${said}”).`
        : `Signing in at ${site} didn’t go through, and the site said nothing about why.`
    );
  }
  // Auto-apply: you sign in yourself, in this window. The run waits (up to
  // 8 minutes; its window flashes and a notification brings it forward)
  // and goes on once you're in. `why`: what happened. Nothing here touches
  // the form meanwhile (step()).
  const YOUR_TURN_MS = 8 * 60_000;
  function yourTurn(why) {
    say(why + ' Sign in here yourself: auto-apply goes on once you’re in.');
    report('your-turn', {
      message: why + ' Sign in there yourself once (or use its Forgot password), then press Retry.',
      until: Date.now() + YOUR_TURN_MS,
    });
    const started = Date.now();
    const timer = setInterval(async () => {
      if (Date.now() - started > YOUR_TURN_MS) return clearInterval(timer);
      if ([...document.querySelectorAll('input[type="password"]')].some(visible)) return;
      clearInterval(timer);
      hide();
      // You're in: this site is remembered as one where you have an account.
      await ask('loginResult', { result: 'you' }).catch(() => {});
      report('signed-in');
    }, 1000);
  }
  // A locked account or too many tries ("try again later"), where a new
  // account couldn't be made instead (`then`: what the site said to that).
  function locked(said, then) {
    report('failed', {
      message:
        `The site says: “${said}”` +
        (then === undefined ? '' : ' A new account couldn’t be made either' + (then ? `: “${then}”` : '') + '.') +
        ' Wait a while, then sign in there yourself and press Retry.',
    });
  }
  // You have an account here, as far as this browser knows.
  let siteKnown = false;
  async function verifiedFirst(scope) {
    const s = globalThis.__jobSignIn;
    if (!auto() || !s?.created || s.verified) return true;
    const asks = () => UNVERIFIED.test((scope?.innerText || document.body?.innerText || '').slice(0, 20000));
    for (let i = 0; i < 6 && !asks() && !globalThis.__jobVerify; i++) await sleep(500);
    if (!asks() && !globalThis.__jobVerify) return true;
    if (await awaitVerification(scope)) return true;
    unverified(s.site || location.hostname, siteError(scope));
    return false;
  }

  async function ask(type, params = {}) {
    const r = await chrome.runtime.sendMessage({ type: 'autofill:' + type, ...params });
    if (!r?.ok) throw new Error(r?.error || 'The extension could not answer.');
    return r.data;
  }

  // Same approach as the autofill adapters: native setter, then events.
  function set(el, value) {
    el.focus();
    let proto = Object.getPrototypeOf(el);
    while (proto) {
      const d = Object.getOwnPropertyDescriptor(proto, 'value');
      if (d?.set) {
        d.set.call(el, value);
        break;
      }
      proto = Object.getPrototypeOf(proto);
    }
    for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
    // Left as a person leaves it, so the site checks and keeps it.
    JobApplicationPages.leaveField(el);
    return el.value === value;
  }

  // Workday puts a transparent "click_filter" over its buttons, and only it
  // answers a press (JobApplicationPages.pressTarget): the button under it
  // does nothing, which looked like "the site said nothing" whenever the
  // button was off-screen. Brought into view first, as a person would.
  function press(button, panel) {
    try {
      button.scrollIntoView({ block: 'center' });
    } catch {}
    const target = JobApplicationPages.pressTarget(button, panel) || button;
    const r = target.getBoundingClientRect();
    const x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const Ctor = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
      target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 }));
    }
  }

  // A small notice in the corner (closed shadow root, own styles).
  function say(text, actions = []) {
    if (!note) {
      const host = document.createElement('div');
      const root = host.attachShadow({ mode: 'closed' });
      (globalThis.__jobHosts ||= new Set()).add(host); // steps aside for the agent (autofill.js)
      const style = document.createElement('style');
      style.textContent =
        ':host{all:initial;position:fixed;left:20px;bottom:20px;z-index:2147483647}' +
        'div{font:13px/1.45 Inter,system-ui,sans-serif;color:#1a1d26;background:#fff;border:1px solid #e6e8ee;border-radius:12px;' +
        'padding:12px 14px;max-width:340px;box-shadow:0 12px 32px rgba(15,23,42,.14)}' +
        'strong{display:block;margin-bottom:4px}p{margin:0 0 8px}' +
        'button{font:600 12.5px Inter,system-ui,sans-serif;margin:0 6px 0 0;padding:6px 10px;border-radius:8px;border:1px solid #d4d7e0;background:#fff;cursor:pointer}' +
        'button.main{background:#0a65cc;border-color:#0a65cc;color:#fff}';
      const box = document.createElement('div');
      box.setAttribute('role', 'status');
      root.append(style, box);
      document.body.append(host);
      note = { host, box };
    }
    const title = document.createElement('strong');
    title.textContent = 'Job board autofill';
    const p = document.createElement('p');
    p.textContent = text;
    const buttons = actions.map(([label, fn, main]) => {
      const b = document.createElement('button');
      b.textContent = label;
      if (main) b.className = 'main';
      b.onclick = (e) => e.isTrusted && fn();
      return b;
    });
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.onclick = (e) => e.isTrusted && hide();
    note.box.replaceChildren(title, p, ...buttons, close);
  }
  function hide() {
    globalThis.__jobHosts?.delete(note?.host);
    note?.host.remove();
    note = null;
  }

  async function credentials() {
    let account;
    try {
      account = await ask('getProfile');
    } catch {
      say('Connect the extension to your job board account (extension popup) to sign in here automatically.');
      return null;
    }
    let secret;
    try {
      secret = await ask('sitePassword', auto() ? { autoRun: true } : {});
    } catch (err) {
      say(err.message);
      if (auto()) report('failed', { message: err.message });
      return null;
    }
    if (!secret?.password) {
      say('Set your Workday email and password on the job board (Autofill page → Workday accounts) to sign in to Workday automatically.');
      if (auto()) report('no-login', { message: 'Save your job-site email and password on the Autofill page, then press Retry.' });
      return null;
    }
    const email = secret.email || account.profile?.contact?.email || account.user?.email;
    siteKnown = !!secret.known;
    return { email, password: secret.password, auto: secret.autoSignIn, known: !!secret.known };
  }

  function outline(el) {
    if (el) el.style.outline = '3px solid #0a65cc';
  }

  // Puts the login back into boxes Workday emptied after a refused sign-in
  // (once the email is verified, the same login is pressed again).
  let refill = () => {};
  async function signIn(panel, email, password) {
    if (!(await verifiedFirst(panel))) return;
    const creds = await credentials();
    if (!creds || !panel.isConnected) return;
    set(email, creds.email || '');
    set(password, creds.password);
    refill = () => {
      if (!email.value) set(email, creds.email || '');
      if (!password.value) set(password, creds.password);
    };
    const button = $(panel, 'signInSubmitButton');
    if (!button) return;
    // Auto-apply's run (autoapply.js): press it, unless it failed here before.
    if (auto()) {
      if (!creds.auto) return yourTurn('Signing in with your job-site password failed here before, so it isn’t tried again.');
      report('working', { action: 'sign-in', triedSignIn: true });
      press(button, panel);
      watch(panel);
      return;
    }
    const go = () => {
      hide();
      press(button, panel);
      watch(panel);
    };
    const ready = () => !userTyped && document.visibilityState === 'visible' && panel.isConnected && button.isConnected;
    if (creds.auto && ready() && navigator.userActivation?.hasBeenActive) return go();
    outline(button);
    say(creds.auto ? 'Email and password are filled in. Click Sign In.' : 'Signing in failed here before, so it wasn’t tried again. Check the password, then click Sign In.', [
      ['Sign in', go, true],
    ]);
    // The agent: once, and after a failed sign-in only when creating the
    // account just failed (the account exists).
    if ((creds.auto || afterCreateFailed) && !agentTried.signIn && (await agentApproval()) && ready()) {
      agentTried.signIn = true;
      go();
    } else if (!creds.auto && !afterCreateFailed && !agentTried.create && (await agentApproval(1000))) {
      // Signing in failed at this company before: create the account instead.
      const create = $(panel, 'createAccountLink');
      if (create && visible(create)) {
        hide();
        create.click();
      }
    }
  }

  // Success: the sign-in panel goes away. Failure: still there after ~8 s
  // (with Workday's error message, or nothing new at all).
  function watch(panel) {
    const started = Date.now();
    const timer = setInterval(async () => {
      const gone = !visible(panel) || !document.contains(panel);
      if (gone) {
        clearInterval(timer);
        hide();
        refill = () => {};
        await ask('loginResult', { result: 'ok' }).catch(() => {});
        if (auto()) report('signed-in');
        return;
      }
      if (Date.now() - started < 8000) return;
      // What Workday said ("Verify your account before you sign in…").
      const said = siteError(panel);
      // Nothing said yet: Workday may still be at it (a slow site, or a
      // background window), so up to 25 s in all.
      if (!said && Date.now() - started < 25000) return;
      clearInterval(timer);
      const needsVerify = UNVERIFIED.test(said);
      // Not verified yet, or nothing said: the password isn't known to be
      // wrong, so it isn't marked failed.
      await ask('loginResult', { result: needsVerify ? 'verify' : said ? 'failed' : 'unclear', error: said }).catch(() => {});
      if (auto() && needsVerify) {
        // Twice at most: a new email ("Resend") can cancel the link in the
        // one that arrived just before it.
        const tries = globalThis.__jobSignIn?.verifyTries || 0;
        if (tries < 2 && (await awaitVerification(panel))) {
          report('working', { action: 'sign-in', verifyTries: tries + 1 });
          // Drawn again meanwhile: step() signs in on the new one.
          if (!panel.isConnected) return step();
          const again = $(panel, 'signInSubmitButton');
          if (again) {
            refill();
            press(again, panel);
            return watch(panel);
          }
        }
        return unverified(globalThis.__jobSignIn?.site || location.hostname, said);
      }
      const create = $(panel, 'createAccountLink');
      // Auto-apply: what Workday said decides what's next. No account here
      // yet, or a locked one ("try again later"): an account is made (when
      // you allowed it), with the same email and password, without asking.
      // Never where you have one that only the password didn't open (this
      // browser signed you in or made it here).
      const hint = JobApplicationPages.signInHint(said);
      const fresh = hint === 'none' || hint === 'locked';
      if (auto() && siteKnown && !fresh) return existing(location.hostname, said);
      if (auto()) {
        if (create && auto().accounts !== false && !globalThis.__jobSignIn?.triedCreate) {
          report('working', { action: 'create', triedCreate: true, ...(hint === 'locked' ? { locked: said } : {}) });
          create.click();
          return;
        }
        if (hint === 'locked') return locked(said);
        if (auto().accounts === false)
          return report('needs-account', {
            message: 'This company needs a Workday account. Turn on account creation in the extension, or sign in yourself with Open.',
          });
        return yourTurn((said ? `Workday says: “${said}” ` : '') + 'Couldn’t sign in here with your job-site password, or create an account.');
      }
      // The apply agent: no account at this company yet, so create it (once).
      if (create && visible(create) && !agentTried.create && (await agentApproval(1000))) {
        hide();
        create.click();
        return;
      }
      if (needsVerify)
        return say(`Workday says: “${said}” Open the verification email (check spam too), then sign in.`);
      say((said ? `Workday says: “${said}” ` : 'Signing in didn’t work. ') + 'No account at this company yet, or a different password?', [
        ...(create ? [['Create account', () => { hide(); create.click(); }, true]] : []),
        ['Forgot password', () => { hide(); $(panel, 'forgotPasswordLink')?.click(); }],
      ]);
    }, 500);
  }

  // A real CAPTCHA (not Workday's "noCaptchaWrapper" around its buttons).
  function captcha(panel) {
    return !!panel.querySelector(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile, [data-automation-id*="captcha" i]:not([data-automation-id="noCaptchaWrapper"])'
    );
  }

  async function createAccount(panel, email, password, verify) {
    const creds = await credentials();
    if (!creds || !panel.isConnected) return;
    // Auto-apply on a sign-up form where you have an account: sign in.
    if (auto() && creds.known && !globalThis.__jobSignIn?.triedSignIn) {
      const toSignIn = $(panel, 'signInLink');
      if (toSignIn) {
        report('working', { action: 'sign-in', triedSignIn: true });
        toSignIn.click();
        return;
      }
    }
    set(email, creds.email || '');
    set(password, creds.password);
    set(verify, creds.password);
    const agree = $(panel, 'createAccountCheckbox');
    const button = $(panel, 'createAccountSubmitButton');
    // Workday's account terms you agree to, as the page words them.
    const terms = [
      ...[...panel.querySelectorAll('[data-automation-id="richText"]')].map((n) => n.textContent.replace(/\s+/g, ' ').trim()).filter((t) => /privacy|terms|agree|consent/i.test(t)),
      agree ? (agree.closest('[data-automation-id^="formField"]')?.textContent || 'I Agree').replace(/\s+/g, ' ').trim() : '',
    ]
      .filter(Boolean)
      .map((t) => t.slice(0, 400));
    const create = () => {
      if (auto()) report('working', { action: 'create', terms });
      // Workday's own terms box only, inside this panel.
      if (agree && !agree.checked) press(agree, panel);
      if (agree && !agree.checked) agree.click();
      if (agree && !agree.checked) {
        outline(agree.closest('[data-automation-id^="formField"]') || agree);
        say('Tick “I agree”, then click Create Account.');
        return;
      }
      press(button, panel);
      watchCreate(panel);
    };
    // Auto-apply's run (autoapply.js): create it, unless it can't.
    if (auto()) {
      if (auto().accounts === false)
        return report('needs-account', { message: 'This company needs a Workday account. Turn on account creation in the extension, or use Open.' });
      if (captcha(panel)) return report('captcha', { message: 'Workday asks to prove you’re a person before making an account here. Use Open to do it yourself.' });
      // (A failed sign-in just before is why it's here: that doesn't stop it.)
      if (!button) return report('failed', { message: 'Couldn’t create a Workday account here. Use Open to do it yourself.' });
      // Let Workday's form notice the typed values first.
      await new Promise((r) => setTimeout(r, 400));
      if (panel.isConnected) create();
      return;
    }
    const ready = () => !userTyped && !!button && !captcha(panel) && document.visibilityState === 'visible' && panel.isConnected;
    if (creds.auto && ready() && navigator.userActivation?.hasBeenActive) {
      // Let Workday's form notice the typed values first.
      await new Promise((r) => setTimeout(r, 400));
      if (panel.isConnected) create();
      return;
    }
    outline(button);
    say(
      captcha(panel)
        ? 'Email and password are filled in. Solve the check on the page, tick “I agree”, then click Create Account.'
        : 'Email and password are filled in. Create the account with your Workday password?',
      captcha(panel) || !button ? [] : [['Create account', () => { hide(); create(); }, true]]
    );
    // The agent: once. A failed sign-in here is why the account is created,
    // so that failure doesn't stop it.
    if (!agentTried.create && (await agentApproval()) && ready()) {
      agentTried.create = true;
      hide();
      await new Promise((r) => setTimeout(r, 400));
      if (panel.isConnected) create();
    }
  }

  // Created: the form goes away (Workday then asks to verify the email, or
  // signs in). Still there after ~10 s: say so, and try nothing more.
  function watchCreate(panel) {
    const started = Date.now();
    const timer = setInterval(async () => {
      const verify = panel.querySelector('input[type="password"][data-automation-id="verifyPassword"]');
      if (!visible(panel) || !document.contains(panel) || !visible(verify)) {
        clearInterval(timer);
        say('Account created with your Workday password. If Workday asks you to verify your email, the link is opened from Gmail for you.');
        // The password works here now: sign-in may be tried again, and the
        // account is remembered as yours.
        await ask('loginResult', { result: 'created' }).catch(() => {});
        if (auto()) report('created', { site: location.hostname, created: true });
        return;
      }
      if (Date.now() - started < 10000) return;
      clearInterval(timer);
      const said = siteError(panel);
      const hint = JobApplicationPages.signInHint(said);
      await ask('loginResult', { result: 'failed', error: said }).catch(() => {});
      if (auto()) {
        // Made after a locked sign-in: no second try at signing in.
        const lockedSaid = globalThis.__jobSignIn?.locked;
        if (lockedSaid) return locked(lockedSaid, said);
        // Already have one here: sign in instead (once), else it's yours.
        const toSignIn = $(panel, 'signInLink');
        if (hint === 'exists' && toSignIn && !globalThis.__jobSignIn?.triedSignIn) {
          report('working', { action: 'sign-in', triedSignIn: true });
          toSignIn.click();
          return;
        }
        if (hint === 'exists') return existing(location.hostname, said);
        return report('failed', {
          message: said
            ? `Workday didn’t create the account. It says: “${said}”`
            : 'Workday didn’t create the account. You may already have one here, or your password doesn’t fit its rules.',
        });
      }
      const signInLink = $(panel, 'signInLink');
      // The agent: the account probably exists already, so sign in (once).
      if (signInLink && visible(signInLink) && !agentTried.signIn && (await agentApproval(1000))) {
        afterCreateFailed = true;
        hide();
        signInLink.click();
        return;
      }
      say('Workday didn’t create the account. You may already have one here, or the password doesn’t fit its rules.', [
        ...(signInLink ? [['Sign in instead', () => { hide(); signInLink.click(); }, true]] : []),
      ]);
    }, 500);
  }

  function step() {
    if (!agentChecked) return;
    if (busy) return;
    // Your turn to sign in (yourTurn): the form is yours.
    if (auto() && globalThis.__jobSignIn?.state === 'your-turn') return;
    const panel = $(document, 'signInContent');
    if (!visible(panel)) return;
    const email = panel.querySelector('input[data-automation-id="email"]');
    const password = panel.querySelector('input[type="password"][data-automation-id="password"]');
    const verify = panel.querySelector('input[type="password"][data-automation-id="verifyPassword"]');
    const byEmail = $(panel, 'SignInWithEmailButton');
    // An auto-apply run takes over a form handled before it started.
    const seen = auto() ? handledAuto : handled;
    if (!email && visible(byEmail) && !seen.has(byEmail)) {
      seen.add(byEmail);
      if (navigator.userActivation?.hasBeenActive || auto()) byEmail.click();
      else {
        say('Sign in with email to continue.', [['Sign in with email', () => { hide(); byEmail.click(); }, true]]);
        agentApproval().then((ok) => ok && visible(byEmail) && (hide(), byEmail.click()));
      }
      return;
    }
    if (!email || !password || seen.has(password)) return;
    seen.add(password);
    if (!auto() && (password.value || email.value)) return; // The user (or the browser) already filled it.
    password.addEventListener('input', (e) => e.isTrusted && (userTyped = true));
    busy = true;
    (verify ? createAccount(panel, email, password, verify) : signIn(panel, email, password)).finally(() => {
      busy = false;
    });
  }

  let pending = 0;
  new MutationObserver(() => {
    clearTimeout(pending);
    pending = setTimeout(step, 300);
  }).observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(step, 500);
  globalThis.__jobWorkdayStep = () => step();
})();
