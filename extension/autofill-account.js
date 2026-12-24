'use strict';

// Sign-in and create-account pages on job sites other than Workday
// (autofill-login.js has Workday): iCIMS, Taleo, SuccessFactors, Oracle,
// SmartRecruiters, Phenom, Avature and other application systems, and a
// company's own career site. Uses the one job-site email and password saved
// on the job board (Autofill page; the same login as Workday).
//
// - On a known application system: the email (and on sign-up the password
//   twice, plus your name) is filled as soon as the form shows. Sign in is
//   pressed once, only after you've interacted with the page; on sign-up a
//   notice offers Create account, which you press.
// - On any other job site: a notice asks first; nothing is filled until you
//   press Fill on it.
// - Never ticks a terms or consent box, never touches a CAPTCHA, never fills
//   a field you already typed in, stops after a failed sign-in until the
//   password changes on the job board. Top frame only.
// - Pages that ask for the email first (iCIMS and others: email, then Next,
//   then the password or a sign-up form): the email is filled; Next is
//   pressed after you've interacted with the page.
// - The apply agent (agent/ in the repo), when you approved in chat that its
//   run may sign in and create accounts on this site (autofill:agentAccounts):
//   the same steps run without a click, once each per page: Sign in, and
//   after a failed sign-in the site's sign-up link; Create account, ticking
//   only the boxes the sign-up form requires (its terms), never optional ones.
(() => {
  if (window !== window.top || globalThis.__jobAccount) return;
  globalThis.__jobAccount = true;
  const P = globalThis.JobApplicationPages;
  const host = location.hostname;
  const known = !!P?.applySystem?.(host);
  const JOBS = /career|\bjobs?\b|apply|application|candidate|talent|recruit|hiring|requisition|vacanc|opportunit/i;
  // Elsewhere it sleeps until an auto-apply run wakes it (`__jobAccountStep`).
  const jobsPage = known || JOBS.test(host + ' ' + location.pathname + ' ' + document.title);

  const visible = (el) => !!el && el.isConnected && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  const handled = new WeakSet();
  let note = null;
  let busy = false;
  let typed = false;
  const agentTried = { signIn: false, create: false, email: false, signUpLink: false };
  // The agent's approval for this page; asked again for a few seconds, since
  // the page can draw its form before the approval is stored.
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
    setTimeout(() => globalThis.__jobAccountStep?.(), 0);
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
  function siteError(scope) {
    const boxes = [
      ...(scope || document).querySelectorAll('[data-automation-id="errorMessage"],[role="alert"],[aria-live="assertive"],[class*="error" i]'),
    ];
    for (const el of boxes) {
      const words = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (words && words.length <= 300 && visible(el)) return words;
    }
    return '';
  }
  // Auto-apply: waits for the verification link to be opened from Gmail
  // (autofill-codes.js), pressing the page's "Resend verification" once
  // if nothing came within RESEND_AFTER_MS (the account's first email is
  // too old to use on a later try). True once a link was opened.
  const RESEND_AFTER_MS = 40_000;
  async function awaitVerification(scope) {
    report('verifying', { message: 'Waiting for the verification email (opened from Gmail)…' });
    globalThis.__jobVerifyAgain?.(true);
    let resent = false;
    const started = Date.now();
    for (const until = started + 400_000; Date.now() < until; await sleep(1000)) {
      const v = globalThis.__jobVerify;
      if (v?.state === 'opened') {
        await sleep(6000); // the link's page has loaded (gmail.js): the site needs a moment to mark the account
        report('working', { verified: true });
        return true;
      }
      if (v?.state === 'unavailable') return false;
      const none = v?.state === 'none';
      if (none && resent) return false;
      if (none || (!resent && Date.now() - started > RESEND_AFTER_MS)) {
        const again = [...(scope || document).querySelectorAll('a,button,[role="button"]')].find((b) =>
          visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' &&
          /resend|send (?:it |the email |a new (?:link|email) )?again|request (?:a )?(?:new )?verification/i.test(b.textContent || '')
        );
        if (!again) {
          if (none) return false;
          continue;
        }
        resent = true;
        again.click();
        await sleep(3000);
        // A search still going finds this email too; one that just opened a
        // link must not be thrown away for another.
        if (!['looking', 'opened'].includes(globalThis.__jobVerify?.state)) globalThis.__jobVerifyAgain?.(true);
      }
    }
    return false;
  }
  function unverified(site, said) {
    const v = globalThis.__jobVerify;
    report('needs-verify', {
      message:
        (said ? `The site says: “${said}” ` : '') +
        `Your account at ${site} needs its email verified. ` +
        (v?.state === 'unavailable' ? (v.message || 'Gmail lookup failed.') + ' ' :
          v?.state === 'none' ? 'No matching verification link was found in the last 15 minutes. ' : '') +
        'Open the verification email in your inbox (check spam too), then press Retry.',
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
  let siteKnown = false;
  // The link to this site's other form (sign in <-> sign up), never a
  // Google/LinkedIn/… button.
  const otherForm = (re) =>
    [...document.querySelectorAll('a,button,[role="button"],[role="tab"]')].find(
      (b) => visible(b) && re.test(text(b)) && text(b).length <= 40 && !/google|linkedin|apple|facebook|microsoft|indeed|forgot|reset/i.test(text(b))
    );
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

  document.addEventListener('input', (e) => e.isTrusted && e.target?.matches?.('input') && (typed = true), true);

  async function ask(type, params = {}) {
    const r = await chrome.runtime.sendMessage({ type: 'autofill:' + type, ...params });
    if (!r?.ok) throw new Error(r?.error || 'The extension could not answer.');
    return r.data;
  }

  function set(el, value, force = false) {
    if (!el || !value || (el.value && !force)) return false; // (a form may have no last-name box)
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

  function press(button) {
    const r = button.getBoundingClientRect();
    const x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      const Ctor = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
      button.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 }));
    }
    button.click();
  }

  function say(message, actions = []) {
    if (!note) {
      const box = document.createElement('div');
      const root = box.attachShadow({ mode: 'closed' });
      (globalThis.__jobHosts ||= new Set()).add(box); // steps aside for the agent (autofill.js)
      const style = document.createElement('style');
      style.textContent =
        ':host{all:initial;position:fixed;left:20px;bottom:20px;z-index:2147483647}' +
        'div{font:13px/1.45 Inter,system-ui,sans-serif;color:#1a1d26;background:#fff;border:1px solid #e6e8ee;border-radius:12px;' +
        'padding:12px 14px;max-width:340px;box-shadow:0 12px 32px rgba(15,23,42,.14)}' +
        'strong{display:block;margin-bottom:4px}p{margin:0 0 8px}' +
        'button{font:600 12.5px Inter,system-ui,sans-serif;margin:0 6px 0 0;padding:6px 10px;border-radius:8px;border:1px solid #d4d7e0;background:#fff;cursor:pointer}' +
        'button.main{background:#0a65cc;border-color:#0a65cc;color:#fff}';
      const inner = document.createElement('div');
      inner.setAttribute('role', 'status');
      root.append(style, inner);
      document.body.append(box);
      note = { host: box, box: inner };
    }
    const title = document.createElement('strong');
    title.textContent = 'Job board autofill';
    const p = document.createElement('p');
    p.textContent = message;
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
    note?.host.remove();
    note = null;
  }

  const describe = (el) =>
    [el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute('aria-label'), text(el.labels?.[0]), text(el.closest('label'))]
      .join(' ')
      .toLowerCase();
  const CAPTCHA =
    'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],.g-recaptcha,.h-captcha,.cf-turnstile,[data-sitekey]';
  const SIGN_UP = /create (?:an? |your )?account|create (?:a )?profile|register|sign ?up|new (?:user|candidate)|join (?:our )?talent/i;
  const SIGN_IN = /sign ?in|log ?in|login|returning (?:user|candidate)|existing (?:user|candidate)/i;

  // The sign-in or sign-up form on the page now, if any.
  function findForm() {
    const passwords = [...document.querySelectorAll('input[type="password"]')].filter(
      (el) => visible(el) && !el.disabled && !el.readOnly
    );
    if (!passwords.length) return null;
    const scope = passwords[0].closest('form') || passwords[0].closest('[role="dialog"],main,section,div[class*="login" i],div[class*="register" i]') || document.body;
    const pw = passwords.filter((el) => scope.contains(el));
    if (!pw.length || pw.length > 3) return null;
    const inputs = [...scope.querySelectorAll('input')].filter(
      (el) => visible(el) && !el.disabled && !el.readOnly && /^(?:text|email|tel|)$/i.test(el.getAttribute('type') || '')
    );
    const emails = inputs.filter((el) => el.type === 'email' || /e-?mail|user ?name|username|login|user id|userid/.test(describe(el)));
    const field = (re) => inputs.find((el) => re.test(describe(el)) && !emails.includes(el));
    const buttons = [...scope.querySelectorAll('button,input[type="submit"],[role="button"]')].filter(visible);
    const words = (b) => text(b) || b.value || b.getAttribute('aria-label') || '';
    const confirmBox = pw.length >= 2 || /confirm|re-?enter|retype|verify/.test(describe(pw[pw.length - 1]));
    const scopeText = text(scope).slice(0, 3000);
    const signUp = confirmBox || (SIGN_UP.test(scopeText) && !SIGN_IN.test(buttons.map(words).join(' ')));
    const submit = buttons.find((b) => (signUp ? SIGN_UP : SIGN_IN).test(words(b)) && !/forgot|reset|google|linkedin|apple|facebook|microsoft|indeed/i.test(words(b)));
    return {
      scope,
      signUp,
      passwords: pw,
      emails,
      first: field(/first ?name|given name|fname/),
      last: field(/last ?name|family name|surname|lname/),
      submit,
      captcha: !!scope.querySelector(CAPTCHA) || !!document.querySelector(CAPTCHA),
    };
  }

  async function credentials(confirmed) {
    let secret;
    try {
      secret = await ask('sitePassword', auto() ? { confirmed: true, autoRun: true } : confirmed ? { confirmed: true } : {});
    } catch (err) {
      say(err.message);
      if (auto()) report('failed', { message: err.message });
      return null;
    }
    if (!secret?.password) {
      say('Set your job-site email and password on the job board (Autofill page → Workday accounts) to sign in and create accounts automatically.');
      if (auto()) report('no-login', { message: 'Save your job-site email and password on the Autofill page, then press Retry.' });
      return null;
    }
    let profile = null;
    try {
      profile = await ask('getProfile');
    } catch {}
    const email = secret.email || profile?.profile?.contact?.email || profile?.user?.email || '';
    siteKnown = !!secret.known;
    return { email, password: secret.password, auto: secret.autoSignIn, known: !!secret.known, identity: profile?.profile?.identity || {} };
  }

  // Auto-apply: sign in, or make the account (when you allowed it), with
  // no click; the terms box of a sign-up form is ticked and its words kept
  // for your summary. A CAPTCHA, or no clear button, stops it.
  async function autoFill(form, creds) {
    const run = auto();
    for (const el of form.emails) set(el, creds.email, true);
    for (const el of form.passwords) set(el, creds.password, true);
    if (form.signUp && creds.known && !globalThis.__jobSignIn?.triedSignIn) {
      const toSignIn = otherForm(SIGN_IN);
      if (toSignIn) {
        report('working', { action: 'sign-in', triedSignIn: true });
        toSignIn.click();
        return;
      }
    }
    if (form.signUp) {
      if (run.accounts === false)
        return report('needs-account', { message: 'This site needs an account. Turn on account creation in the extension, or use Open.' });
      if (form.captcha) return report('captcha', { message: 'The site asks to prove you’re a person before making an account. Use Open to do it yourself.' });
      if (!form.submit) return report('failed', { message: 'Couldn’t find the Create account button here. Use Open to do it yourself.' });
      set(form.first, creds.identity.firstName, true);
      set(form.last, creds.identity.lastName, true);
      const terms = [];
      for (const box of form.scope.querySelectorAll('input[type="checkbox"]')) {
        const words = text(box.labels?.[0] || box.closest('label') || box.parentElement).slice(0, 400);
        const required = box.required || box.getAttribute('aria-required') === 'true';
        if (!visible(box) || box.checked || !(required || /terms|privacy|agree|consent|policy/i.test(words))) continue;
        if (/newsletter|marketing|promotion|job alerts?|updates? about|text messages?|sms/i.test(words)) continue;
        box.click();
        if (box.checked) terms.push(words || 'Terms');
      }
      report('working', { action: 'create', terms });
      await new Promise((r) => setTimeout(r, 400));
      press(form.submit);
      return watch(form, true);
    }
    if (form.captcha) return report('captcha', { message: 'The site asks to prove you’re a person before signing in. Use Open to do it yourself.' });
    if (!form.submit) return report('failed', { message: 'Couldn’t find the Sign in button here. Use Open to do it yourself.' });
    if (!creds.auto) return yourTurn('Signing in with your job-site password failed here before, so it isn’t tried again.');
    // Boxes the site emptied after a refused sign-in get the login back
    // before it's pressed again (once the email is verified).
    form.refill = () => {
      for (const el of form.emails) set(el, creds.email);
      for (const el of form.passwords) set(el, creds.password);
    };
    report('working', { action: 'sign-in', triedSignIn: true });
    await new Promise((r) => setTimeout(r, 300));
    press(form.submit);
    watch(form, false);
  }

  async function fill(form, confirmed) {
    if (auto() && !form.signUp && !(await verifiedFirst(form.scope))) return;
    const creds = await credentials(confirmed);
    if (!creds || !form.scope.isConnected) return;
    if (auto()) return autoFill(form, creds);
    if (form.emails.some((el) => el.value) || form.passwords.some((el) => el.value)) return; // You (or the browser) filled it.
    for (const el of form.emails) set(el, creds.email);
    for (const el of form.passwords) set(el, creds.password);
    if (form.signUp) {
      set(form.first, creds.identity.firstName);
      set(form.last, creds.identity.lastName);
      const terms = [...form.scope.querySelectorAll('input[type="checkbox"]')].filter((b) => visible(b) && !b.checked);
      const create = () => {
        hide();
        const open = [...form.scope.querySelectorAll('input[type="checkbox"][required],input[type="checkbox"][aria-required="true"]')].filter(
          (b) => visible(b) && !b.checked
        );
        if (open.length) {
          open[0].style.outline = '3px solid #0a65cc';
          return say('Tick the required box (terms or privacy), then press Create account again.', [['Create account', create, true]]);
        }
        if (form.submit?.isConnected) {
          press(form.submit);
          watch(form, true);
        }
      };
      if (form.captcha || !form.submit)
        return say('Email and password are filled in. Finish the check on the page (if any), then create the account yourself.');
      if (form.submit) form.submit.style.outline = '3px solid #0a65cc';
      say(
        terms.length
          ? 'Email and password are filled in. Tick the terms box if you agree, then Create account.'
          : 'Email and password are filled in with your job-site login. Create the account?',
        [['Create account', create, true]]
      );
      if (!agentTried.create && !typed && (await agentApproval()) && form.submit.isConnected) {
        agentTried.create = true;
        for (const box of form.scope.querySelectorAll('input[type="checkbox"][required],input[type="checkbox"][aria-required="true"]'))
          if (visible(box) && !box.checked) box.click();
        create();
      }
      return;
    }
    const mayPress =
      known &&
      creds.auto &&
      !typed &&
      !form.captcha &&
      form.submit &&
      document.visibilityState === 'visible' &&
      navigator.userActivation?.hasBeenActive;
    if (!form.submit || form.captcha) return say('Email and password are filled in. Sign in yourself.');
    const go = () => {
      hide();
      press(form.submit);
      watch(form, false);
    };
    if (mayPress) return go();
    form.submit.style.outline = '3px solid #0a65cc';
    say(
      creds.auto ? 'Email and password are filled in. Sign in?' : 'Signing in failed here before, so it wasn’t tried again. Check the password, then sign in.',
      [['Sign in', go, true]]
    );
    if (creds.auto && !agentTried.signIn && !typed && (await agentApproval()) && form.submit.isConnected) {
      agentTried.signIn = true;
      go();
    } else if (!creds.auto && (await agentApproval(1000))) signUpInstead();
  }

  // The site's own link to its sign-up form, beside a sign-in form.
  function signUpInstead() {
    if (agentTried.signUpLink) return false;
    const link = [...document.querySelectorAll('a,button,[role="button"]')].find(
      (el) => visible(el) && SIGN_UP.test(text(el)) && text(el).length < 60 && !/google|linkedin|apple|facebook|microsoft|indeed/i.test(text(el))
    );
    if (!link) return false;
    agentTried.signUpLink = true;
    hide();
    link.click();
    return true;
  }

  // An email-only first step: one email box and one Next / Continue button.
  const NEXT = /^(?:next|continue|proceed|sign ?in|log ?in)$/i;
  const NOT_ACCOUNT = /talent (?:community|network|pool)|newsletter|subscribe|job alerts?|stay (?:connected|in touch)|refer a friend/i;
  function emailFirst() {
    if (agentTried.email) return;
    const boxes = [...document.querySelectorAll('input')].filter(
      (el) => visible(el) && !el.disabled && !el.readOnly && /^(?:text|email|)$/i.test(el.getAttribute('type') || '')
    );
    const emails = boxes.filter((el) => el.type === 'email' || /e-?mail/.test(describe(el)));
    if (emails.length !== 1 || boxes.length > 2 || emails[0].value) return;
    const scope = emails[0].closest('form') || emails[0].closest('[role="dialog"],main,section') || document.body;
    const words = text(scope).slice(0, 2000);
    if (NOT_ACCOUNT.test(words)) return;
    if (!SIGN_IN.test(words) && !/\/(?:login|logon|signin|sign-in|register)\b/i.test(location.pathname)) return;
    const next = [...scope.querySelectorAll('button,input[type="submit"],[role="button"]')].filter(
      (b) => visible(b) && NEXT.test(text(b) || b.value || '')
    );
    if (next.length !== 1 || scope.querySelector(CAPTCHA)) return;
    agentTried.email = true;
    busy = true;
    (async () => {
      // Your saved login for this site, auto-apply's run, or the apply agent's approval.
      const agent = known || !!auto() || (await agentApproval(3000));
      if (!agent) return;
      let profile = null, secret = null;
      try {
        secret = await ask('sitePassword', { confirmed: true });
      } catch {}
      try {
        profile = await ask('getProfile');
      } catch {}
      const email = secret?.email || profile?.profile?.contact?.email || profile?.user?.email || '';
      if (!email || !set(emails[0], email)) return;
      if (navigator.userActivation?.hasBeenActive || auto() || (await agentApproval(1000))) {
        await new Promise((r) => setTimeout(r, 300));
        if (next[0].isConnected) press(next[0]);
      } else say('Your job-site email is filled in. Press Next to continue.');
    })().finally(() => (busy = false));
  }

  // Signed in or created: the password boxes go away. Still there after
  // ~10 s: say so, and stop automatic attempts until the password changes.
  function watch(form, created) {
    const started = Date.now();
    const timer = setInterval(async () => {
      const gone = form.passwords.every((el) => !visible(el));
      if (gone) {
        clearInterval(timer);
        hide();
        // Signed in, or an account made with this password: sign-in may be
        // tried again, and the account is remembered as yours.
        await ask('loginResult', { result: created ? 'created' : 'ok' }).catch(() => {});
        if (created) say('Account created with your job-site login. If the site emails a code or a link, it is filled or opened from Gmail for you.');
        if (auto()) report(created ? 'created' : 'signed-in', created ? { site: location.hostname, created: true } : {});
        return;
      }
      if (Date.now() - started < 10000) return;
      // What the site said about it, shown as it is.
      const said = siteError(form.scope) || siteError(document);
      // Nothing said yet: the site may still be at it, so up to 25 s in all.
      if (!said && Date.now() - started < 25000) return;
      clearInterval(timer);
      const needsVerify = !created && UNVERIFIED.test(said);
      // A sign-in with nothing said: the password isn't known to be wrong.
      await ask('loginResult', { result: needsVerify ? 'verify' : said || created ? 'failed' : 'unclear', error: said }).catch(() => {});
      if (auto() && needsVerify) {
        // Twice at most: a new email ("Resend") can cancel the link in the
        // one that arrived just before it.
        const tries = globalThis.__jobSignIn?.verifyTries || 0;
        if (tries < 2 && (await awaitVerification(document))) {
          report('working', { action: 'sign-in', verifyTries: tries + 1 });
          if (form.submit?.isConnected) {
            form.refill?.();
            press(form.submit);
            return watch(form, false);
          }
        }
        return unverified(globalThis.__jobSignIn?.site || location.hostname, said);
      }
      if (auto()) {
        // What the site said decides what's next.
        const hint = JobApplicationPages.signInHint(said);
        // A new account after a locked sign-in didn't work: no second try
        // at signing in.
        const lockedSaid = globalThis.__jobSignIn?.locked;
        if (created && lockedSaid) return locked(lockedSaid, said);
        if (created && hint === 'locked') return locked(said);
        if (created && hint === 'exists') {
          // Already have one here: the sign-in form instead (once).
          const toSignIn = !globalThis.__jobSignIn?.triedSignIn && otherForm(SIGN_IN);
          if (toSignIn) {
            report('working', { action: 'sign-in', triedSignIn: true });
            toSignIn.click();
            return;
          }
          return existing(location.hostname, said);
        }
        // No account here yet, or a locked one ("try again later"): the
        // sign-up form, once, without asking (unless you turned that off).
        // Never where you have one that only the password didn't open.
        const fresh = hint === 'none' || hint === 'locked';
        if (!created && siteKnown && !fresh) return existing(location.hostname, said);
        const signUp = !created && auto().accounts !== false && !globalThis.__jobSignIn?.triedCreate ? otherForm(SIGN_UP) : null;
        if (signUp) {
          report('working', { action: 'create', triedCreate: true, ...(hint === 'locked' ? { locked: said } : {}) });
          signUp.click();
          return;
        }
        if (hint === 'locked') return locked(said);
        if (!created) return yourTurn((said ? `The site says: “${said}” ` : '') + 'Couldn’t sign in here with your job-site login.');
        return report('failed', {
          message:
            (said ? `The site says: “${said}” ` : '') + 'It didn’t create the account. You may already have one here, or your password doesn’t fit its rules.',
        });
      }
      // The apply agent: no account here yet, so open the sign-up form (once).
      if (!created && (await agentApproval(1000)) && signUpInstead()) return;
      say(
        (said ? `The site says: “${said}” ` : '') +
          (needsVerify
            ? 'Open the verification email (check spam too), then sign in.'
            : created
              ? 'The site didn’t create the account. You may already have one here, or the password doesn’t fit its rules.'
              : 'Signing in didn’t work. No account here yet, or a different password?')
      );
    }, 500);
  }

  function step() {
    if (!agentChecked) return;
    if (busy) return;
    // Your turn to sign in (yourTurn): the form is yours.
    if (auto() && globalThis.__jobSignIn?.state === 'your-turn') return;
    const form = findForm();
    // An auto-apply run takes over a form handled before it started.
    const seen = auto() ? handledAuto : handled;
    if (!form) return emailFirst();
    if (seen.has(form.passwords[0])) return;
    seen.add(form.passwords[0]);
    if (!auto() && (form.passwords.some((el) => el.value) || form.emails.some((el) => el.value))) return;
    if (known || auto()) {
      busy = true;
      fill(form, false).finally(() => (busy = false));
      return;
    }
    const fillHere = () => {
      hide();
      busy = true;
      fill(form, true).finally(() => (busy = false));
    };
    say(
      form.signUp
        ? 'Create your account here with your job-site email and password?'
        : 'Sign in here with your job-site email and password?',
      [['Fill', fillHere, true]]
    );
    // The agent's approved run: no notice to press.
    agentApproval().then((ok) => ok && !busy && form.scope.isConnected && fillHere());
  }

  let pending = 0,
    watching = false;
  function watchPage() {
    if (watching) return;
    watching = true;
    new MutationObserver(() => {
      clearTimeout(pending);
      pending = setTimeout(step, 400);
    }).observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(step, 600);
  }
  if (jobsPage) watchPage();
  globalThis.__jobAccountStep = () => {
    watchPage();
    step();
  };
})();
