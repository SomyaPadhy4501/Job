// End-to-end check of the apply agent, opt-in: node agent/checks/e2e.mjs
//
// Real Chromium with the real extension, a stub portal on 127.0.0.1 for the
// extension, a fake portal object for the agent, and fake employer pages
// served by Playwright (nothing reaches a real site: every other request is
// aborted). The agent's home is a temporary folder. It checks lib/pipeline.js:
// nothing is ever sent before your approval.
//   1. Greenhouse, complete: filled, the whole application goes for your
//      approval, nothing pressed. Approved with a changed answer: filled again
//      with exactly that, checked, Submit pressed once, confirmed, your change
//      in what was sent.
//   2. Greenhouse with a required question the profile can't answer: needs_you
//      with that question, never submitted.
//   3. Workday-like, accounts allowed: the extension signs in with the saved
//      job-site login by itself, the agent fills three pages, stops at Review
//      and sends the application for approval; approved, it signs in again,
//      checks each of the three pages, and submits once, confirmed.
//   4. The same with accounts off: needs_you, asking for the sign-in.
//   5. A company careers page whose Apply opens the form in a new tab:
//      reached, filled, waiting for approval.
//   6. A closed posting: needs_you saying so.
//   7. iCIMS-style login (email, then password), accounts allowed: the
//      extension does both steps, then the form is filled for approval.
//   8. A new Workday company: sign-in fails, the account is created, filled.
//  12. A step that draws its fields late: the agent waits for it, fills it;
//      approved, the same wait while sending, then submitted once.
//  11. Workday's overlay over its Save and Continue button: the press goes
//      to the overlay, the pages move on, the application is filled.
//  10. A Workday page that won't move on because of a field it didn't mark
//      required: that field comes back as a question, with Workday's words.
//  14. Verizon's first step: Address Line 1, "How Did You Hear About Us?"
//      and a work authorization question only you answer (Citi's wording,
//      with its options), asked once, then filled from your answers on the
//      next run.
//  15. Citi: the extension's Sign In press doesn't reach the site and it
//      says nothing; the agent presses it itself, signs in, fills.
//  13. Tempus's typed acknowledgement: asked once, then your answer is
//      typed on the next run (read afresh, matched by its first 500
//      characters) and kept.
//   9. A locked Workday account: the extension's sign-in (auto-apply's, also
//      the agent's since 2026-12-10) reads Workday's message and stops; the
//      agent stops at once with those words, not after its 3-minute wait.
import http from 'node:http';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'agent-e2e-home-'));
process.env.JOBBOARD_AGENT_HOME = home;
const { Browser } = await import('../lib/chrome.js');
const { DEFAULTS } = await import('../lib/config.js');
const { applyItem } = await import('../lib/pipeline.js');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const profile = {
  user: { email: 'pat@example.invalid', name: 'Pat Example' },
  profile: {
    schema: 1,
    identity: { firstName: 'Pat', lastName: 'Example', preferredName: 'Pat' },
    contact: { email: 'pat@example.invalid', phone: '2025550100' },
    links: { linkedin: 'https://example.invalid/profile' },
    address: { city: 'Boston', state: 'MA', country: 'United States' },
    workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: false },
  },
  answers: [],
  resumes: [{ id: 'sample', title: 'Engineering', tags: ['Engineer'], isDefault: true, fileName: 'resume.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length }],
};
const asked = [];
// What the agent filled (putSummary), and what you approved, per item.
const summaries = new Map();
const approvedOnes = new Map();
const server = http.createServer((req, res) => {
  asked.push(req.method + ' ' + req.url);
  if (req.headers.authorization !== 'Bearer test-only') return res.writeHead(401).end();
  const json = (body) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (req.url === '/api/autofill/profile') return json(profile);
  if (req.url === '/api/autofill/workday-login') return json({ email: 'pat@example.invalid', password: 'test-pass-only', updatedAt: '2026-12-09T00:00:00Z' });
  const approved = /^\/api\/autofill\/queue\/([^/]+)\/approved$/.exec(req.url);
  if (approved) {
    const got = approvedOnes.get(approved[1]);
    if (!got) return res.writeHead(409, { 'Content-Type': 'application/json' }).end('{"error":"not approved"}');
    return json({ summary: got, summarySha: 'approved' });
  }
  if (req.url === '/api/autofill/resumes/sample/file')
    return res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="resume.pdf"' }).end(PDF);
  res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"not here"}');
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const portalUrl = 'http://127.0.0.1:' + server.address().port;

function greenhouse(extra = '') {
  return `<!doctype html><html><head><title>Software Engineer at Fixture</title></head><body>
  <h1>Software Engineer</h1>
  <form id="application-form" method="post" action="/fixture/jobs/1/submit">
    <div class="field-wrapper"><label for="first_name">First Name *</label><input id="first_name" name="first_name" required></div>
    <div class="field-wrapper"><label for="last_name">Last Name *</label><input id="last_name" name="last_name" required></div>
    <div class="field-wrapper"><label for="email">Email *</label><input id="email" name="email" type="email" required></div>
    <div class="field-wrapper"><label for="phone">Phone</label><input id="phone" name="phone" type="tel"></div>
    <div class="field-wrapper"><label for="resume">Resume/CV *</label><input id="resume" name="resume" type="file" accept=".pdf" required></div>
    ${extra}
    <button type="submit">Submit application</button>
  </form></body></html>`;
}

// A small stand-in for a Workday application: the sign-in panel, then three
// pages with Workday's automation ids, then a confirmation.
const WORKDAY = `<!doctype html><html><head><title>Apply - Software Engineer</title></head><body><div id="app"></div><script>
const app = document.getElementById('app');
function signIn() {
  app.innerHTML = '<div data-automation-id="signInContent"><h2>Sign In</h2>' +
    '<label for="em">Email Address</label><input id="em" data-automation-id="email" type="text">' +
    '<label for="pw">Password</label><input id="pw" data-automation-id="password" type="password">' +
    '<button data-automation-id="signInSubmitButton">Sign In</button>' +
    '<button data-automation-id="createAccountLink">Create Account</button></div>';
  app.querySelector('[data-automation-id=signInSubmitButton]').addEventListener('click', (e) => {
    // /trusted/: a Sign In that takes only a real press (Citi's).
    if (location.pathname.includes('/trusted/') && !e.isTrusted) return void fetch('/__event/untrusted-sign-in', { method: 'POST' });
    if (app.querySelector('#pw').value === 'test-pass-only' && app.querySelector('#em').value === 'pat@example.invalid') {
      fetch('/__event/signed-in', { method: 'POST' });
      render(1);
    }
  });
}
const PAGES = {
  1: '<h2 data-automation-id="pageHeaderTitle">My Information</h2><div data-automation-id="progressBarActiveStep">My Information</div>' +
     '<div data-automation-id="formField-firstName"><label for="fn">First Name</label><input id="fn" required aria-required="true"></div>' +
     '<div data-automation-id="formField-lastName"><label for="ln">Last Name</label><input id="ln" required aria-required="true"></div>' +
     '<div data-automation-id="formField-phone"><label for="ph">Phone Number</label><input id="ph" type="tel"></div>',
  2: '<h2 data-automation-id="pageHeaderTitle">My Experience</h2><div data-automation-id="progressBarActiveStep">My Experience</div>' +
     '<div data-automation-id="formField-resume"><label for="cv">Resume/CV</label><input id="cv" type="file" required aria-required="true"></div>',
  3: '<h2 data-automation-id="pageHeaderTitle">Review</h2><div data-automation-id="progressBarActiveStep">Review</div><p>Check your application.</p>',
};
// /unmarked/: a field Workday needs that isn't marked required; Save and
// Continue says so only under the field, and the page doesn't move on.
const UNMARKED = location.pathname.includes('/unmarked/');
if (UNMARKED)
  PAGES[1] += '<div data-automation-id="formField-source"><label for="src">How Did You Hear About Us?</label><input id="src"></div>';
// /hear/: Verizon's first step: Address Line 1 (not in the profile) and
// "How Did You Hear About Us?" without the profile's answer on its list.
if (location.pathname.includes('/hear/'))
  PAGES[1] +=
    '<div data-automation-id="formField-addressLine1"><label for="a1">Address Line 1</label><input id="a1" required aria-required="true"></div>' +
    '<div data-automation-id="formField-source"><label for="hear">How Did You Hear About Us?</label><select id="hear" required aria-required="true"><option value="">Select One</option><option value="c">Company Career Site</option><option value="r">Recruitment Event / Conference</option></select></div>' +
    '<div data-automation-id="formField-auth"><label for="auth">Are you legally authorized to work in the country or jurisdiction where the position to which you are applying is located?</label><select id="auth" required aria-required="true"><option value="">Select One</option><option value="y">Yes</option><option value="n">No</option></select></div>';
// /ack/: Tempus's typed acknowledgement, a required box under a question
// far longer than the 500 characters the agent's form shows.
if (location.pathname.includes('/ack/'))
  PAGES[2] += '<div data-automation-id="formField-ack"><label for="ack">Please type your full name in the box below to acknowledge: ' +
    'I have read and fully understand the questions asked in this application. '.repeat(3) +
    'I certify that the information on this application and its supporting documents is true, accurate and complete. '.repeat(3) +
    '</label><textarea id="ack" required aria-required="true"></textarea></div>';
// /overlay/: Workday's transparent "click_filter" lies over the footer
// button, and only it takes a press (the button itself ignores clicks).
const OVERLAY = location.pathname.includes('/overlay/');
// /slow/: a step that draws its fields a few seconds after it appears, as
// Workday does after Save and Continue.
const SLOW = location.pathname.includes('/slow/');
// Injected faults for the fill loop (lib/loop.js), one each:
// /drift/: like a resume parser, the site rewrites Last Name a moment after
// the step is filled, once (/drift-always/: every time).
// /nextfix/: the first Save and Continue empties First Name and marks it.
// /loop/: Save and Continue on step 2 goes back to step 1, every time.
const DRIFT = location.pathname.includes('/drift');
const DRIFT_ALWAYS = location.pathname.includes('/drift-always/');
const NEXTFIX = location.pathname.includes('/nextfix/');
const LOOP = location.pathname.includes('/loop/');
// /pick/: Verizon's Country Phone Code, a Workday search picker. A press (or
// Enter after typing) lists countries; a press on one shows it as a tag and
// empties the box; words typed but not picked go when the box loses focus.
// The box itself never holds the answer.
const PICK = location.pathname.includes('/pick/');
if (PICK)
  PAGES[1] += '<div data-automation-id="formField-countryPhoneCode"><label for="cpc">Country Phone Code</label>' +
    '<div data-uxi-widget-type="multiselect"><ul data-automation-id="selectedItemList" role="listbox"></ul>' +
    '<input id="cpc" data-uxi-widget-type="selectinput" aria-required="true" autocomplete="off"></div></div>';
// /latesaved/: Verizon after a fresh sign-in: Phone Device Type lists nothing
// for a moment, then its choices with the saved "Mobile" chosen.
const LATE_SAVED = location.pathname.includes('/latesaved/');
if (LATE_SAVED)
  PAGES[1] += '<div data-automation-id="formField-phoneType"><label for="pdt">Phone Device Type</label>' +
    '<select id="pdt" required aria-required="true"><option value="">Select One</option></select></div>';
const COUNTRIES = ['Canada (+1)', 'India (+91)', 'United States of America (+1)'];
function picker() {
  const box = app.querySelector('#cpc');
  const tags = app.querySelector('[data-automation-id=selectedItemList]');
  const close = () => document.querySelector('[data-automation-id=activeListContainer]')?.remove();
  const list = () => {
    close();
    const q = box.value.trim().toLowerCase();
    const rows = COUNTRIES.filter((c) => !q || c.toLowerCase().includes(q));
    document.body.insertAdjacentHTML('beforeend', '<div data-automation-id="activeListContainer" role="listbox">' +
      (rows.length ? rows.map((c) => '<div data-automation-id="menuItem" role="option"><div data-automation-id="promptLeafNode" data-uxi-multiselectlistitem-hassidecharm="false">' +
        '<div data-automation-id="promptOption" data-automation-label="' + c + '">' + c + '</div></div></div>').join('') : '<p>No Items.</p>') + '</div>');
    document.querySelector('[data-automation-id=activeListContainer]').addEventListener('mousedown', (e) => {
      const leaf = e.target.closest('[data-automation-id=promptLeafNode]');
      if (!leaf) return;
      tags.innerHTML = '<li data-automation-id="selectedItem">' + leaf.textContent + '</li>';
      box.value = '';
      close();
      fetch('/__event/picked', { method: 'POST' });
    });
  };
  box.addEventListener('mousedown', list);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter') list(); });
  box.addEventListener('blur', () => { box.value = ''; });
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest?.('[data-automation-id=activeListContainer]') && e.target !== box) close();
  });
}
function savedLater() {
  const watch = setInterval(() => {
    const fn = app.querySelector('#fn'), ph = app.querySelector('#ph'), pdt = app.querySelector('#pdt');
    if (!fn || !pdt) return clearInterval(watch);
    if (!(fn.value && ph.value)) return;
    clearInterval(watch);
    setTimeout(() => {
      pdt.innerHTML = '<option value="">Select One</option><option value="h">Home</option><option value="m">Mobile</option><option value="w">Work</option>';
      pdt.value = 'm';
      fetch('/__event/saved-drawn', { method: 'POST' });
    }, 1500);
  }, 100);
}
let drifted = false, refused = false;
function rewriteLater() {
  const watch = setInterval(() => {
    const fn = app.querySelector('#fn'), ln = app.querySelector('#ln'), ph = app.querySelector('#ph');
    if (!fn || !ln || !ph) return clearInterval(watch);
    if (!(fn.value && ln.value && ph.value) || ln.value === 'Parsedwrong') return;
    clearInterval(watch);
    setTimeout(() => {
      if (drifted && !DRIFT_ALWAYS) return;
      drifted = true;
      ln.value = 'Parsedwrong';
      fetch('/__event/drifted', { method: 'POST' });
      if (DRIFT_ALWAYS) rewriteLater();
    }, 1200);
  }, 100);
}
function render(n) {
  const late = SLOW && n === 2;
  app.innerHTML = '<div data-automation-id="applyFlowPage">' + (late ? PAGES[n].slice(0, PAGES[n].indexOf('<div data-automation-id="formField-')) : PAGES[n]) + '<div id="later"></div><div data-automation-id="errors"></div>' +
    '<div style="position:relative;display:inline-block"><button data-automation-id="pageFooterNextButton">' + (n === 3 ? 'Submit' : 'Save and Continue') + '</button>' +
    (OVERLAY ? '<div data-automation-id="click_filter" style="position:absolute;inset:0;background:transparent"></div>' : '') + '</div></div>';
  const pressed = OVERLAY ? app.querySelector('[data-automation-id=click_filter]') : app.querySelector('[data-automation-id=pageFooterNextButton]');
  if (OVERLAY) app.querySelector('[data-automation-id=pageFooterNextButton]').addEventListener('click', () => fetch('/__event/button-ignored', { method: 'POST' }));
  if (late) setTimeout(() => { const at = app.querySelector('#later'); if (at) at.outerHTML = PAGES[n].slice(PAGES[n].indexOf('<div data-automation-id="formField-')); }, 2500);
  // …and, as Workday does once it reads an attached resume, draws a new
  // first field above the others while the step is being filled.
  if (SLOW && n === 2)
    app.addEventListener('change', (e) => {
      if (e.target.id !== 'cv' || app.querySelector('#jt')) return;
      setTimeout(() => app.querySelector('[data-automation-id="formField-resume"]')?.insertAdjacentHTML('beforebegin', '<div data-automation-id="formField-jobTitle"><label for="jt">Job Title</label><input id="jt"></div>'), 300);
    });
  if (DRIFT && n === 1) rewriteLater();
  if (PICK && n === 1) picker();
  if (LATE_SAVED && n === 1) savedLater();
  pressed.addEventListener('click', () => {
    if (n === 3) {
      fetch('/__event/submitted', { method: 'POST' });
      app.innerHTML = '<h1>Your application has been submitted</h1>';
      return;
    }
    if (NEXTFIX && n === 1 && !refused) {
      refused = true;
      const fn = app.querySelector('#fn');
      fn.value = '';
      fn.setAttribute('aria-invalid', 'true');
      fn.setAttribute('aria-describedby', 'fn-error');
      fn.closest('[data-automation-id=formField-firstName]').insertAdjacentHTML('beforeend', '<p data-automation-id="inputAlert" id="fn-error">Error: First Name is required.</p>');
      fetch('/__event/emptied', { method: 'POST' });
      return;
    }
    if (LOOP && n === 2 && ![...app.querySelectorAll('[required]')].some((el) => (el.type === 'file' ? !el.files.length : !el.value))) {
      fetch('/__event/looped', { method: 'POST' });
      render(1);
      return;
    }
    if (PICK && n === 1 && !app.querySelector('[data-automation-id=selectedItem]')) {
      if (!app.querySelector('#cpc-error'))
        app.querySelector('[data-automation-id=formField-countryPhoneCode]').insertAdjacentHTML('beforeend', '<p data-automation-id="inputAlert" id="cpc-error">Error: The field Country Phone Code is required and must have a value.</p>');
      return;
    }
    const src = UNMARKED && n === 1 && app.querySelector('#src');
    if (src && !src.value) {
      if (!app.querySelector('#src-error')) {
        src.setAttribute('aria-describedby', 'src-error');
        src.closest('[data-automation-id=formField-source]').insertAdjacentHTML('beforeend', '<p data-automation-id="inputAlert" id="src-error">Error: The field How Did You Hear About Us? is required and must have a value.</p>');
      }
      return;
    }
    const empty = [...app.querySelectorAll('[required]')].filter((el) => (el.type === 'file' ? !el.files.length : !el.value));
    if (empty.length) {
      app.querySelector('[data-automation-id=errors]').innerHTML = '<div data-automation-id="errorMessage">Required: ' + empty.map((e) => e.id).join(', ') + '</div>';
      return;
    }
    render(n + 1);
  });
}
function createAccount() {
  app.innerHTML = '<div data-automation-id="signInContent"><h2>Create Account</h2>' +
    '<label for="em">Email Address</label><input id="em" data-automation-id="email" type="text">' +
    '<label for="pw">Password</label><input id="pw" data-automation-id="password" type="password">' +
    '<label for="vp">Verify New Password</label><input id="vp" data-automation-id="verifyPassword" type="password">' +
    '<label><input type="checkbox" data-automation-id="createAccountCheckbox"> I agree</label>' +
    '<button data-automation-id="createAccountSubmitButton">Create Account</button>' +
    '<button data-automation-id="signInLink">Sign In</button></div>';
  app.querySelector('[data-automation-id=createAccountSubmitButton]').addEventListener('click', () => {
    const ok = app.querySelector('#pw').value === 'test-pass-only' && app.querySelector('#vp').value === 'test-pass-only' &&
      app.querySelector('[data-automation-id=createAccountCheckbox]').checked;
    if (!ok) return;
    fetch('/__event/created', { method: 'POST' });
    render(1);
  });
}
// /new/: a company where you have no account yet, so signing in fails.
if (location.pathname.includes('/new/')) {
  signIn();
  app.querySelector('[data-automation-id=signInSubmitButton]').replaceWith(app.querySelector('[data-automation-id=signInSubmitButton]').cloneNode(true));
  app.querySelector('[data-automation-id=signInSubmitButton]').addEventListener('click', () => fetch('/__event/sign-in-failed', { method: 'POST' }));
  app.querySelector('[data-automation-id=createAccountLink]').addEventListener('click', createAccount);
} else if (location.pathname.includes('/locked/')) {
  // A locked account: Workday says so under the panel, and there's no way
  // to make another one here.
  signIn();
  app.querySelector('[data-automation-id=createAccountLink]').remove();
  const button = app.querySelector('[data-automation-id=signInSubmitButton]');
  button.replaceWith(button.cloneNode(true));
  app.querySelector('[data-automation-id=signInSubmitButton]').addEventListener('click', () => {
    fetch('/__event/locked-sign-in', { method: 'POST' });
    if (!app.querySelector('[data-automation-id=inputAlert]'))
      app.querySelector('[data-automation-id=signInContent]').insertAdjacentHTML('beforeend', '<p data-automation-id="inputAlert">Your account is locked. Try again later.</p>');
  });
} else if (location.pathname.includes('/continue-draft/')) {
  PAGES[2] += '<div><div data-automation-id="instructionalText">Ticking this box indicates your confirmation that you have read the above statement and the Candidate Privacy Notice.</div></div>' +
    '<div data-automation-id="formField-acceptTermsAndAgreements"><label for="terms">Please select the tick box to continue.<abbr>*</abbr></label>' +
    '<input type="checkbox" id="terms" name="acceptTermsAndAgreements" aria-required="true"></div>';
  app.innerHTML = '<h1>Machine Learning Engineer</h1><button>Continue Application</button>';
  app.querySelector('button').onclick = () => {
    render(2);
    app.insertAdjacentHTML('afterbegin', '<div data-automation-id="progressBarCompletedStep">My Information</div><button data-automation-id="pageFooterBackButton">Back</button>');
    app.querySelector('button').onclick = () => render(1);
  };
} else signIn();
</script></body></html>`;

const ICIMS = `<!doctype html><html><head><title>Login - Careers</title></head><body><div id="app"></div><script>
const app = document.getElementById('app');
app.innerHTML = '<form id="login"><h2>Sign in to apply</h2><label for="em">Email Address</label><input id="em" type="email"><button type="button" id="next">Next</button></form>';
document.getElementById('next').addEventListener('click', () => {
  if (document.getElementById('em').value !== 'pat@example.invalid') return;
  fetch('/__event/email', { method: 'POST' });
  app.innerHTML = '<form id="login"><h2>Sign in</h2><label for="pw">Password</label><input id="pw" type="password"><button type="button" id="go">Sign In</button></form>';
  document.getElementById('go').addEventListener('click', () => {
    if (document.getElementById('pw').value !== 'test-pass-only') return;
    fetch('/__event/icims-signed-in', { method: 'POST' });
    app.innerHTML = '<form id="application-form"><h2>Candidate profile</h2>' +
      '<div class="field-wrapper"><label for="f1">First Name *</label><input id="f1" required></div>' +
      '<div class="field-wrapper"><label for="f2">Last Name *</label><input id="f2" required></div>' +
      '<div class="field-wrapper"><label for="f3">Email *</label><input id="f3" type="email" required></div>' +
      '<div class="field-wrapper"><label for="f4">Resume *</label><input id="f4" type="file" required></div>' +
      '<button type="submit">Submit application</button></form>';
  });
});
</script></body></html>`;
const events = [];
const profileDir = mkdtempSync(join(tmpdir(), 'agent-e2e-'));
const config = { ...DEFAULTS, profileDir, headless: true, portalUrl, agentToken: 'unused', minIntervalMs: 0 };
const browser = new Browser(config, 'watch');
// Never reopened with a window here (a security check's fallback,
// test/agent-window.test.mjs): the fake pages would be gone with the browser.
browser.showWindow = async () => false;
const statuses = [];
const fakePortal = {
  match: async (jobId) => ({ job: { id: jobId, titleOnly: false }, checks: [], resumes: [{ id: 'sample', readable: true, score: 90 }], pick: { resumeId: 'sample', weak: false } }),
  setStatus: async (id, status, note, questions) => {
    statuses.push({ id, status, note, questions });
    return { id, status };
  },
  notify: async () => ({ sent: false }),
  // Tailored resumes on the board (agent 1.10.0): none here, so each case
  // attaches the match's pick as it is.
  tailoredList: async () => ({ tailored: [] }),
  tailoredFile: async () => {
    throw Object.assign(new Error('404: none'), { status: 404 });
  },
  putSummary: async (id, summary) => {
    summaries.set(id, summary);
    const status = summary.missing?.length ? 'needs_you' : 'prepared';
    statuses.push({ id, status, summary: true });
    return { id, status };
  },
};
const item = (id, url, status = 'queued') => ({ id, jobId: 1, status, company: 'Fixture', title: 'Software Engineer', applyUrl: url });
const run = (it, over = {}) => applyItem({ config, portal: fakePortal, browser, item: it, accounts: false, ...over });
// You read it on the Queue page and approve it, maybe changing answers
// (by label): what the server stores as approved.
const approve = (id, changes = {}) => {
  const s = structuredClone(summaries.get(id));
  for (const f of s.fields) if (f.label in changes) Object.assign(f, { value: changes[f.label], edited: true });
  approvedOnes.set(id, s);
};
let failed = false;
try {
  const ctx = await browser.start();
  let ghPage = 'complete';
  const submits = [];
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(portalUrl) || url.startsWith('chrome-extension:')) return route.continue();
    if (url.startsWith('https://job-boards.greenhouse.io/fixture/jobs/1/submit')) {
      submits.push(route.request().postData() || '');
      return route.fulfill({ contentType: 'text/html', body: '<h1>Thank you for applying to Fixture!</h1>' });
    }
    if (url.startsWith('https://job-boards.greenhouse.io/fixture/jobs/1'))
      return route.fulfill({
        contentType: 'text/html',
        body: greenhouse(ghPage === 'question' ? '<div class="field-wrapper"><label for="q1">Describe your favourite compiler optimisation *</label><textarea id="q1" name="q1" required></textarea></div>' : ''),
      });
    if (/^https:\/\/fixture\d*\.wd5\.myworkdayjobs\.com\/__event\//.test(url)) {
      events.push(url.split('/__event/')[1]);
      return route.fulfill({ status: 204, body: '' });
    }
    if (/^https:\/\/fixture\d*\.wd5\.myworkdayjobs\.com\//.test(url)) return route.fulfill({ contentType: 'text/html', body: WORKDAY });
    if (url.startsWith('https://jobs.unfamiliar.example/')) {
      const path = new URL(url).pathname;
      const body = path === '/posting'
        ? '<h1>Software Engineer</h1><a href="/start">Open application form</a><button>Withdraw</button>'
        : path === '/start'
          ? greenhouse().replace('<button type="submit">Submit application</button>', '<button type="button" onclick="location.pathname=\'/review\'">Continue to review</button>')
          : '<h1>Review application</h1><button type="submit">Submit application</button>';
      return route.fulfill({ contentType: 'text/html', body });
    }
    // A company's own careers site: the posting opens its form in a new tab.
    if (url === 'https://careers.fixture.example/jobs/123')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><head><title>Software Engineer - Careers</title></head><body><h1>Software Engineer</h1><p>Build things.</p><a href="/jobs/123/apply" target="_blank">Apply now</a></body></html>',
      });
    if (url === 'https://careers.fixture.example/jobs/123/apply')
      return route.fulfill({ contentType: 'text/html', body: greenhouse().replace('action="/fixture/jobs/1/submit"', 'action="/jobs/123/sent"') });
    if (url.startsWith('https://careers.fixture.example/jobs/123/sent')) {
      submits.push(route.request().postData() || '');
      return route.fulfill({ contentType: 'text/html', body: '<h1>Thank you for applying!</h1>' });
    }
    // An iCIMS-style login: email first, then the password, then the form.
    if (url.startsWith('https://careers-fixture.icims.com/jobs/55/software-engineer/login'))
      return route.fulfill({ contentType: 'text/html', body: ICIMS });
    if (url.startsWith('https://careers-fixture.icims.com/__event/')) {
      events.push(url.split('/__event/')[1]);
      return route.fulfill({ status: 204, body: '' });
    }
    if (url === 'https://careers.fixture.example/jobs/999')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><h1>Sorry, this position has been filled.</h1></body></html>' });
    return route.abort();
  });

  // Connect the extension to the stub portal, as a person would in the popup.
  const sw = await browser.worker();
  const popup = await ctx.newPage();
  await popup.goto(new URL('/popup.html', sw.url()).href);
  await popup.locator('#connectCard summary').click();
  await popup.locator('#portalUrl').fill(portalUrl);
  await popup.locator('#autofillToken').fill('test-only');
  await popup.locator('#connect').click();
  await popup.locator('#account', { hasText: 'pat@example.invalid' }).waitFor({ timeout: 20_000 });
  await popup.close();
  assert.equal((await browser.status()).connected, true, 'agentStatus says connected');

  // No ATS adapter. Exercise the production screenshot and action checks,
  // with a fake model and no external network or real submission.
  const visualRequests = [];
  const visual = { ...fakePortal, assist: async (_id, state, jpeg) => {
    visualRequests.push(state);
    assert.ok(jpeg.startsWith('/9j/'));
    return { step: { type: 'click', button: state.buttons[0] } };
  } };
  const custom = item('custom', 'https://jobs.unfamiliar.example/posting?private=secret');
  const guided = await run(custom, { portal: visual });
  assert.equal(guided.outcome, 'awaiting_approval', JSON.stringify({ guided, visualRequests }));
  assert.deepEqual(visualRequests.map((s) => s.buttons), [['Open application form'], ['Continue to review']]);
  assert.ok(visualRequests.every((s) => !s.url.includes('secret')));
  assert.equal(summaries.get('custom').pages, 2);
  assert.equal(submits.length, 0);
  const repeated = await run(custom, { portal: visual });
  assert.equal(repeated.outcome, 'awaiting_approval', JSON.stringify(repeated));
  assert.equal(visualRequests.length, 2, 'same verified route reused without asking again');
  console.log('ok 18 - unfamiliar employer, guided entry and review, verified route reuse');

  // Workday entry recovery with a stub helper. No model or live employer.
  {
    const url = 'https://fixture.wd1.myworkdayjobs.com/en-US/Jobs/job/Engineering_R123/apply';
    let body, calls = 0;
    const portal = {
      ...fakePortal,
      assist: async (id, state, img) => {
        assert.ok(img.startsWith('/9j/'));
        calls++;
        if (id === 'blocked') {
          assert.deepEqual(state.buttons, []);
          return { step: { type: 'give_up', why: 'The page is temporarily unavailable.' } };
        }
        assert.deepEqual(state.buttons, ['Continue']);
        return { step: { type: 'click', button: 'Continue' } };
      },
    };
    await ctx.route(url + '**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' + body + '</body>' }));
    const check = async (id, html) => {
      body = html;
      const result = await run(item(id, url), { drafts: false, portal });
      assert.equal(submits.length, 0);
      return result;
    };
    const form = `<template><div data-automation-id="applyFlowPage"><form data-automation-id="applicationForm">
      <label for="fn">First Name</label><input id="fn" required>
      <label for="ln">Last Name</label><input id="ln" required>
      <label for="em">Email</label><input id="em" type="email" required>
      <button type="submit">Submit</button></form></div></template>`;
    const open = `onclick="document.body.innerHTML=document.querySelector('template').innerHTML"`;
    const resumed = await check('resume', `<button onclick="document.body.innerHTML='Wrong button'">Apply</button>
      <div role="dialog"><h1>Application in progress</h1><button ${open}>Continue</button>
      <button>Start Over</button></div>${form}`);
    assert.equal(resumed.outcome, 'awaiting_approval');
    assert.equal(calls, 1);
    const manual = await check('manual', `<div role="dialog">
      <button data-automation-id="applyManually" ${open}>Apply Manually</button></div>${form}`);
    assert.equal(manual.outcome, 'awaiting_approval');
    assert.equal(calls, 1);
    const blocked = await check('blocked', '<h1>Temporarily unavailable</h1><button>Delete</button>');
    assert.match(blocked.note, /temporarily unavailable/);
    assert.equal(calls, 2);
    const gate = await check('security', '<h1>Security Check</h1><p>Support ID: example</p>');
    assert.match(gate.note, /Security Check/);
    assert.equal(calls, 2);
    console.log('ok - draft and manual entry, AI diagnosis, security check without a screenshot');
  }

  // A job board listing another employer (Built In), an Apply whose label
  // adds the job title behind a chat window, a bot check and an Apply that
  // needs an Apple ID. Fake pages only; nothing is ever submitted.
  {
    let sawBoardLogin = false;
    const profileForm = `<form><label for="up">Upload Resume</label><input id="up" type="file">
      <label for="bf">First Name</label><input id="bf"><label for="bl">Last Name</label><input id="bl">
      <label for="be">Email</label><input id="be" type="email"><button type="submit">Get matched</button></form>`;
    const pages = {
      'https://builtin.com/job/fixture-engineer/1': `<h1>Engineer - Fixture | Built In</h1>
        <a href="https://builtin.com/job/fixture-engineer/1?handler=ApplyRedirect" target="_blank" aria-label="Apply to job">APPLY</a>
        <a href="https://builtin.com/auth/login" target="_blank" aria-label="Apply to job">SAVE</a>${profileForm}`,
      'https://builtin.com/job/fixture-engineer/2': `<h1>Engineer - Fixture | Built In</h1>${profileForm}`,
      'https://careers.builtin-employer.example/apply': greenhouse().replace('action="/fixture/jobs/1/submit"', 'action="/sent"'),
      'https://careers.labelled.example/jobs/7': `<div role="dialog" aria-label="Chat"><p>Questions? Chat with us.</p></div>
        <h1>Software Engineer, Platform</h1>
        <button aria-label="Apply to Software Engineer, Platform" onclick="location.href='/jobs/7/apply'">Apply</button>`,
      'https://careers.labelled.example/jobs/7/apply': greenhouse().replace('action="/fixture/jobs/1/submit"', 'action="/jobs/7/sent"'),
      'https://careers.walled.example/jobs/9': '<title>Just a moment...</title><p>One more step</p><p>Please complete a security check to continue</p>',
      'https://careers.idp.example/jobs/3': '<h1>Engineer</h1><a href="https://idmsa.apple.com/signin">Apply now</a>',
    };
    await ctx.route((u) => /^(builtin\.com|careers\.(builtin-employer|labelled|walled|idp)\.example)$/.test(u.hostname), (route) => {
      const url = route.request().url();
      if (url.endsWith('?handler=ApplyRedirect'))
        return route.fulfill({ status: 302, headers: { Location: 'https://careers.builtin-employer.example/apply' } });
      if (url.startsWith('https://builtin.com/auth/')) sawBoardLogin = true;
      if (/\/sent$/.test(new URL(url).pathname)) {
        submits.push(route.request().postData() || '');
        return route.fulfill({ contentType: 'text/html', body: '<h1>Thank you for applying!</h1>' });
      }
      const body = pages[url.split('?')[0]];
      return body ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>' + body + '</body></html>' }) : route.abort();
    });
    let modelCalls = 0;
    const counting = { ...fakePortal, assist: async () => { modelCalls++; return { step: { type: 'give_up', why: 'No verified controls.' } }; } };
    const before = submits.length;

    const viaBoard = await run(item('bi1', 'https://builtin.com/job/fixture-engineer/1'), { drafts: false });
    assert.equal(viaBoard.outcome, 'awaiting_approval', JSON.stringify(viaBoard));
    assert.match(viaBoard.url, /^https:\/\/careers\.builtin-employer\.example\/apply/);
    assert.ok(summaries.get('bi1').fields.some((f) => /First Name/.test(f.label) && f.value === 'Pat'));
    assert.ok(!summaries.get('bi1').fields.some((f) => /Upload Resume/.test(f.label)), 'the board\'s own profile form is not the application');
    assert.equal(sawBoardLogin, false, 'SAVE (labelled "Apply to job") is never pressed');

    const boardOnly = await run(item('bi2', 'https://builtin.com/job/fixture-engineer/2'), { drafts: false, portal: counting });
    assert.equal(boardOnly.outcome, 'needs_you', JSON.stringify(boardOnly));
    assert.match(boardOnly.note, /builtin\.com didn't open the employer's application/);
    assert.equal(summaries.has('bi2'), false);

    const labelled = await run(item('lb7', 'https://careers.labelled.example/jobs/7'), { drafts: false });
    assert.equal(labelled.outcome, 'awaiting_approval', JSON.stringify(labelled));
    assert.match(labelled.url, /\/jobs\/7\/apply$/);

    const walled = await run(item('bw9', 'https://careers.walled.example/jobs/9'), { drafts: false, portal: counting });
    assert.equal(walled.outcome, 'needs_you', JSON.stringify(walled));
    assert.match(walled.note, /bot check/);
    assert.match(walled.note, /headless/);

    const apple = await run(item('ap3', 'https://careers.idp.example/jobs/3'), { drafts: false, portal: counting });
    assert.equal(apple.outcome, 'needs_you', JSON.stringify(apple));
    assert.match(apple.note, /sign-in with an Apple ID/);

    assert.equal(modelCalls, 0, 'known causes are named without a model call');
    assert.equal(submits.length, before, 'nothing submitted');
    console.log('ok 19 - job board Apply followed to the employer, labelled Apply behind a chat window, bot check and Apple ID named');
  }

  // A Workday draft can open on step two. Collect the earlier step, then
  // include the required privacy acknowledgement for the user's review.
  const draftUrl = 'https://fixture16.wd5.myworkdayjobs.com/en-US/site/job/continue-draft/Software-Engineer_R16';
  const draft = await run(item('i16', draftUrl), { accounts: true });
  assert.equal(draft.outcome, 'awaiting_approval', JSON.stringify(draft));
  const draftSummary = summaries.get('i16');
  assert.equal(draftSummary.pages, 3);
  assert.ok(draftSummary.fields.some((f) => /First Name/.test(f.label) && f.value === 'Pat'));
  assert.ok(draftSummary.agreements.some((a) => a.continued && a.answer === 'Checked' && /Candidate Privacy Notice/.test(a.question)));
  assert.ok(!events.includes('submitted'));
  console.log('ok 16 - Continue Application includes prior steps and the required notice for approval');

  // 1. Complete Greenhouse form: filled for approval, then sent as approved.
  const gh = 'https://job-boards.greenhouse.io/fixture/jobs/1';
  const r1 = await run(item('i1', gh));
  assert.equal(r1.outcome, 'awaiting_approval', JSON.stringify(r1));
  assert.equal(submits.length, 0, 'nothing pressed before your approval');
  const s1 = summaries.get('i1');
  const first = s1.fields.find((f) => /first name/i.test(f.label));
  assert.equal(first?.value, 'Pat', 'the whole application, with what it filled: ' + JSON.stringify(s1.fields));
  approve('i1', { [first.label]: 'Patricia' });
  const sent1 = await run(item('i1', gh, 'approved'));
  assert.equal(sent1.outcome, 'submitted', JSON.stringify(sent1));
  assert.equal(submits.length, 1, 'pressed once');
  assert.match(submits[0], /Patricia/, 'your change was sent');
  assert.deepEqual(statuses.filter((s) => s.id === 'i1').map((s) => s.status), ['prepared', 'submitting', 'submitted']);
  console.log('ok 1 - Greenhouse: filled for approval; approved with a change, filled again with it, checked, submitted once');

  // 2. A required question nobody answered.
  ghPage = 'question';
  const r2 = await run(item('i2', 'https://job-boards.greenhouse.io/fixture/jobs/1'));
  assert.equal(r2.outcome, 'needs_you', JSON.stringify(r2));
  assert.ok(r2.questions?.some((q) => /compiler/.test(q.label)), 'the open question is reported: ' + JSON.stringify(r2.questions));
  const s2 = statuses.find((s) => s.id === 'i2');
  assert.equal(s2.status, 'needs_you');
  assert.ok(s2.questions?.length, 'questions sent with the status');
  assert.equal(submits.length, 1, 'not pressed');
  console.log('ok 2 - unanswered required question: needs_you with the question, not submitted');

  // 2b. The form changed after your approval: nothing sent, back to you.
  ghPage = 'question';
  const changed = await run(item('i1', gh, 'approved'));
  assert.equal(changed.outcome, 'needs_you', JSON.stringify(changed));
  assert.match(changed.note, /Not sent/);
  assert.equal(submits.length, 1, 'not pressed');
  console.log('ok 2b - the form changed since your approval: not sent, needs_you');

  // 3. Workday-like, accounts allowed: sign-in by the extension, three pages, submit.
  const wd = 'https://fixture.wd5.myworkdayjobs.com/en-US/site/job/Remote/Software-Engineer_R1';
  const r3 = await run(item('i3', wd), { accounts: true });
  assert.ok(events.includes('signed-in'), 'the extension signed in by itself: ' + JSON.stringify({ r3, events }));
  assert.equal(r3.pages, 3, 'three pages: ' + JSON.stringify(r3));
  assert.equal(r3.outcome, 'awaiting_approval', JSON.stringify(r3));
  assert.equal(summaries.get('i3').pages, 3);
  assert.equal(events.filter((e) => e === 'submitted').length, 0, 'nothing sent before your approval');
  approve('i3');
  assert.equal(await browser.approvedEmptyStep('i3', 1), null, 'a missing approved field is not a review');
  assert.equal(await browser.approvedEmptyStep('i3', 3), null, 'no extra step');
  assert.deepEqual(await browser.approvedEmptyStep('i3', 2), { final: true });
  const sent3 = await run(item('i3', wd, 'approved'), { accounts: true });
  assert.equal(sent3.outcome, 'submitted', JSON.stringify(sent3));
  assert.equal(events.filter((e) => e === 'submitted').length, 1, 'submitted once');
  console.log('ok 3 - Workday-like: signed in, 3 pages filled for approval; approved, every page checked, submitted once');

  // 4. The same, accounts off: it asks for the sign-in instead.
  const signIns = events.filter((e) => e === 'signed-in').length;
  const r4 = await run(item('i4', wd), { accounts: false });
  assert.equal(r4.outcome, 'needs_you', JSON.stringify(r4));
  assert.match(r4.note, /sign/i);
  assert.equal(events.filter((e) => e === 'signed-in').length, signIns, 'no sign-in with accounts off');
  console.log('ok 4 - accounts off: needs_you asking for the sign-in, nothing pressed');
  // 4b. Headless, and you said you'd sign in yourself: no window to do it
  // in, so it says so at once instead of waiting 15 minutes.
  const selfStarted = Date.now();
  const r4b = await run({ ...item('i4b', wd), note: '[form: signin=self]' }, { accounts: false });
  assert.equal(r4b.outcome, 'needs_you', JSON.stringify(r4b));
  assert.match(r4b.note, /runs without a window/);
  assert.ok(Date.now() - selfStarted < 60_000, 'not waited for');
  console.log('ok 4b - headless, sign in yourself: told there is no window, nobody waited for');
  // 5. A careers page whose Apply opens the form in a new tab: reached and
  // filled, but a company's own site is only prepared (not a submit system).
  const before = submits.length;
  const r5 = await run(item('i5', 'https://careers.fixture.example/jobs/123'));
  assert.equal(r5.outcome, 'awaiting_approval', JSON.stringify(r5));
  assert.match(r5.url, /\/jobs\/123\/apply$/);
  assert.equal(statuses.find((s) => s.id === 'i5')?.status, 'prepared');
  assert.equal(submits.length, before, 'not pressed');
  console.log('ok 5 - careers page: Apply followed into a new tab, filled, waiting for your approval');

  // 6. A closed posting: needs_you saying so.
  const r6 = await run(item('i6', 'https://careers.fixture.example/jobs/999'));
  assert.equal(r6.outcome, 'needs_you', JSON.stringify(r6));
  assert.match(r6.note, /closed/i);
  console.log('ok 6 - closed posting: needs_you, says it is closed');
  // 8. Workday-like, no account yet: sign-in fails, the extension creates the
  // account with the saved login (ticking Workday's own "I agree"), then fills.
  const r8 = await run(item('i8', 'https://fixture2.wd5.myworkdayjobs.com/en-US/site/job/new/Software-Engineer_R2'), { accounts: true });
  assert.ok(events.includes('sign-in-failed') && events.includes('created'), 'sign-in tried, then account created: ' + JSON.stringify({ r8, events }));
  assert.equal(r8.outcome, 'awaiting_approval', JSON.stringify(r8));
  console.log('ok 8 - Workday-like, new company: sign-in failed, account created by the extension, filled for approval');

  // 7. iCIMS-style: the extension gives the email, then signs in, then the form is filled.
  const r7 = await run(item('i7', 'https://careers-fixture.icims.com/jobs/55/software-engineer/login'), { accounts: true });
  assert.ok(events.includes('email') && events.includes('icims-signed-in'), 'email step and sign-in by the extension: ' + JSON.stringify({ r7, events }));
  assert.equal(r7.outcome, 'awaiting_approval', JSON.stringify(r7));
  console.log('ok 7 - iCIMS-style: email step and sign-in done by the extension, form filled for approval');

  // 12. A step that draws its fields late: waited for, then filled.
  const r12 = await run(item('i12', 'https://fixture12.wd5.myworkdayjobs.com/en-US/site/job/slow/Software-Engineer_R12'), { accounts: true });
  assert.equal(r12.outcome, 'awaiting_approval', JSON.stringify(r12));
  assert.equal(r12.pages, 3, 'every page reached: ' + JSON.stringify(r12));
  assert.ok(summaries.get('i12').fields.some((f) => /resume/i.test(f.label)), 'the late field was filled: ' + JSON.stringify(summaries.get('i12').fields));
  // Approved: the same late step while sending (Tempus, 2026-12-11: "Not
  // sent: The page changed while it was being filled").
  const before12 = events.filter((e) => e === 'submitted').length;
  approve('i12');
  const sent12 = await run(item('i12', 'https://fixture12.wd5.myworkdayjobs.com/en-US/site/job/slow/Software-Engineer_R12', 'approved'), { accounts: true });
  assert.equal(sent12.outcome, 'submitted', JSON.stringify(sent12));
  assert.equal(events.filter((e) => e === 'submitted').length, before12 + 1, 'submitted once');
  console.log('ok 12 - a step that draws its fields late: waited for and filled, 3 pages for approval; approved, sent once');

  // 11. The footer button under Workday's overlay: pressed through it.
  const r11 = await run(item('i11', 'https://fixture11.wd5.myworkdayjobs.com/en-US/site/job/overlay/Software-Engineer_R11'), { accounts: true });
  assert.equal(r11.outcome, 'awaiting_approval', JSON.stringify(r11));
  assert.equal(r11.pages, 3, 'every page reached: ' + JSON.stringify(r11));
  console.log('ok 11 - Workday overlay over Save and Continue: pressed through it, 3 pages filled for approval');

  // 10. A field Workday wants but didn't mark: asked, with its message.
  const r10 = await run(item('i10', 'https://fixture10.wd5.myworkdayjobs.com/en-US/site/job/unmarked/Software-Engineer_R10'), { accounts: true });
  assert.equal(r10.outcome, 'needs_you', JSON.stringify(r10));
  assert.ok(r10.questions?.some((q) => /How Did You Hear About Us/.test(q.label)), 'the marked field is asked: ' + JSON.stringify(r10));
  assert.match(r10.note, /required and must have a value/, 'with Workday\'s words: ' + r10.note);
  assert.ok(statuses.find((s) => s.id === 'i10')?.questions?.length, 'questions sent with the status');
  console.log('ok 10 - Workday page that won\'t move on: the field it marked is asked, with its message');

  // 13. The typed acknowledgement: asked once; your answer (saved under
  // the question's first 500 characters, as the Queue page saves it) is
  // typed on the very next run, minutes later, and kept.
  const ack = 'https://fixture13.wd5.myworkdayjobs.com/en-US/site/job/ack/Software-Engineer_R13';
  const r13a = await run(item('i13', ack), { accounts: true });
  assert.equal(r13a.outcome, 'needs_you', JSON.stringify(r13a));
  const askedAck = r13a.questions?.find((q) => /acknowledge/.test(q.label));
  // The question's first 500 characters, plus where it was asked (agent 1.9.4).
  assert.ok(askedAck && askedAck.label.replace(/ \[where: [^\]]*\]$/, '').length === 500, 'the acknowledgement is asked: ' + JSON.stringify(r13a.questions));
  const doc13 = await browser.current().evaluate(() => performance.timeOrigin);
  const before13 = events.filter((e) => e === 'signed-in').length;
  const repeat = await run(item('i13', ack), { accounts: true });
  assert.equal(repeat.outcome, 'needs_you');
  assert.equal(repeat.pages, 2);
  // Saved under the question itself, without the [where: ...] tag, as the
  // Queue page saves it.
  profile.answers.push({ question: askedAck.label.replace(/ \[where: [^\]]*\]$/, ''), answer: 'Pat Example' });
  const r13 = await run(item('i13', ack), { accounts: true });
  assert.equal(r13.outcome, 'awaiting_approval', JSON.stringify(r13));
  assert.equal(await browser.current().evaluate(() => performance.timeOrigin), doc13, 'same document');
  assert.equal(events.filter((e) => e === 'signed-in').length, before13, 'no second login');
  assert.equal(summaries.get('i13').pages, 3);
  assert.equal(summaries.get('i13').fields.filter((f) => /First Name/.test(f.label) && f.value === 'Pat').length, 1);
  assert.equal(summaries.get('i13').fields.find((f) => /acknowledge/.test(f.label)).page, 1);
  assert.ok(
    summaries.get('i13').fields.some((f) => /acknowledge/.test(f.label) && f.value === 'Pat Example'),
    'your answer is in the application: ' + JSON.stringify(summaries.get('i13').fields.filter((f) => /acknowledge/.test(f.label)))
  );
  profile.answers.length = 0;
  console.log('ok 13 - a page-two answer resumes in place after repeated pauses, preserving the whole review');

  // 14. Questions your profile doesn't answer, answered once on the Queue
  // page (saved answers, as the form saves them): used on the next run, an
  // empty profile field and one whose profile value isn't on the list alike.
  profile.profile.misc = { howDidYouHear: 'Glassdoor' };
  const hear = 'https://fixture14.wd5.myworkdayjobs.com/en-US/site/job/hear/Software-Engineer_R14';
  const r14a = await run(item('i14', hear), { accounts: true });
  assert.equal(r14a.outcome, 'needs_you', JSON.stringify(r14a));
  const q14 = (re) => r14a.questions?.find((q) => re.test(q.label));
  assert.ok(q14(/Address Line 1/), 'Address Line 1 is asked: ' + JSON.stringify(r14a.questions));
  const hearQ = q14(/How Did You Hear/);
  assert.ok(hearQ, 'How Did You Hear is asked: ' + JSON.stringify(r14a.questions));
  assert.match(hearQ.label, /\[options: .*Company Career Site/, 'with its options');
  // Without its tags, as the Queue page saves it (web NeedsForm.jsx).
  const bare = (label) => label.replace(/\s*\[(?:options|suggestions|where):[^\]]*\]/g, '').trim();
  // A question only you answer ("Complete personally"), with its options.
  const authQ = q14(/legally authorized/);
  assert.ok(authQ, 'the work authorization question is asked: ' + JSON.stringify(r14a.questions));
  assert.match(authQ.label, /\[options: Yes \| No\]/, 'with its options');
  profile.answers.push(
    { question: bare(q14(/Address Line 1/).label), answer: '12 Main St' },
    { question: bare(hearQ.label), answer: 'Company Career Site' },
    { question: bare(authQ.label), answer: 'Yes' }
  );
  // Reloading invalidates the old step even if the URL stays the same.
  await browser.current().reload({ waitUntil: 'domcontentloaded' });
  const r14 = await run(item('i14', hear), { accounts: true });
  assert.equal(r14.outcome, 'awaiting_approval', JSON.stringify(r14));
  const f14 = summaries.get('i14').fields;
  assert.ok(f14.some((f) => /Address Line 1/.test(f.label) && f.value === '12 Main St'), 'your address: ' + JSON.stringify(f14));
  assert.ok(f14.some((f) => /How Did You Hear/.test(f.label) && f.value === 'Company Career Site'), 'your answer, not the profile\'s: ' + JSON.stringify(f14));
  assert.ok(f14.some((f) => /legally authorized/.test(f.label) && f.value === 'Yes'), 'your answer to a question only you answer: ' + JSON.stringify(f14));
  profile.answers.length = 0;
  delete profile.profile.misc;
  console.log('ok 14 - questions your profile doesn\'t answer: asked once, your answers used on the next run');

  // 15. Citi: an account this browser made here before, and a Sign In that
  // takes only a real press. The extension's press doesn't reach it and the
  // site says nothing; the agent presses it itself and goes on.
  await sw.evaluate(() =>
    chrome.storage.local.get('jobSiteAccounts').then((r) => chrome.storage.local.set({ jobSiteAccounts: { ...(r.jobSiteAccounts || {}), fixture15: { created: Date.now() } } }))
  );
  const signedBefore = events.filter((e) => e === 'signed-in').length;
  const r15 = await run(item('i15', 'https://fixture15.wd5.myworkdayjobs.com/en-US/site/job/trusted/Software-Engineer_R15'), { accounts: true });
  assert.ok(events.includes('untrusted-sign-in'), 'the extension pressed first: ' + JSON.stringify(events));
  assert.equal(events.filter((e) => e === 'signed-in').length, signedBefore + 1, 'signed in by the agent\'s own press: ' + JSON.stringify(r15));
  assert.equal(r15.outcome, 'awaiting_approval', JSON.stringify(r15));
  console.log('ok 15 - a Sign In that takes only a real press: pressed by the agent, signed in, filled for approval');

  // 22–27. The fill loop under injected faults (lib/loop.js), scored: each
  // case has an expected end and a permitted send count of zero.
  const score = { faults: 0, handled: 0, sends: 0 };
  const scored = (name, ok) => {
    score.faults++;
    if (ok) score.handled++;
    console.log(`${ok ? 'ok' : 'not ok'} ${name}`);
    assert.ok(ok, name);
  };
  const sentBefore = events.filter((e) => e === 'submitted').length;
  {
    // 22. A parser rewrites Last Name after the fill: typed again, kept.
    const r = await run(item('i22', 'https://fixture22.wd5.myworkdayjobs.com/en-US/site/job/drift/Software-Engineer_R22'), { accounts: true });
    const last = summaries.get('i22')?.fields.find((f) => /Last Name/.test(f.label));
    scored(
      '22 - a parser rewrites a filled answer: put back from the profile, filled for approval',
      events.includes('drifted') && r.outcome === 'awaiting_approval' && last?.value === 'Example'
    );
  }
  {
    // 23. It rewrites it every time: stopped before Next, nothing sent.
    const r = await run(item('i23', 'https://fixture23.wd5.myworkdayjobs.com/en-US/site/job/drift-always/Software-Engineer_R23'), { accounts: true });
    scored('23 - an answer the site keeps rewriting: stopped with its name, nothing sent', r.outcome === 'needs_you' && /kept changing answers/.test(r.note) && /Last Name/.test(r.note));
  }
  {
    // 24. Save and Continue empties First Name: filled again, moved on,
    // without the AI helper (none is offered here).
    const r = await run(item('i24', 'https://fixture24.wd5.myworkdayjobs.com/en-US/site/job/nextfix/Software-Engineer_R24'), { accounts: true });
    scored('24 - Next empties a filled box: filled again and moved on, no helper', events.includes('emptied') && r.outcome === 'awaiting_approval' && summaries.get('i24')?.pages === 3);
  }
  {
    // 25. Step 2 goes back to step 1 forever: stopped as a circle.
    const r = await run(item('i25', 'https://fixture25.wd5.myworkdayjobs.com/en-US/site/job/loop/Software-Engineer_R25'), { accounts: true });
    scored('25 - an application that goes in circles: stopped, nothing sent', events.includes('looped') && r.outcome === 'needs_you' && /same page/.test(r.note));
  }
  {
    // 26. Verizon's Country Phone Code: a Workday search picker shows the
    // pick as a tag and empties its box. That is no answer the site changed:
    // nothing typed into the search box, no stop, filled for approval.
    const r = await run(item('i26', 'https://fixture26.wd5.myworkdayjobs.com/en-US/site/job/pick/Software-Engineer_R26'), { accounts: true });
    const code = summaries.get('i26')?.fields.find((f) => /Country Phone Code/.test(f.label));
    const ok = events.includes('picked') && r.outcome === 'awaiting_approval' && /United States of America/.test(code?.value || '') && !/kept changing/.test(r.note || '');
    if (!ok) console.log('  26 got:', JSON.stringify({ picked: events.includes('picked'), outcome: r.outcome, note: r.note, code: code?.value }));
    scored('26 - a Workday picker shows its pick as a tag and empties its box: not drift, filled for approval', ok);
  }
  {
    // 27. Verizon after a fresh sign-in: Phone Device Type lists nothing at
    // first, then its choices with the saved "Mobile" chosen. Not a question
    // for you: the page is looked at again after a moment, filled for approval.
    const r = await run(item('i27', 'https://fixture27.wd5.myworkdayjobs.com/en-US/site/job/latesaved/Software-Engineer_R27'), { accounts: true });
    const type = summaries.get('i27')?.fields.find((f) => /Phone Device Type/.test(f.label));
    const ok = events.includes('saved-drawn') && r.outcome === 'awaiting_approval' && /Mobile/.test(type?.value || '');
    if (!ok) console.log('  27 got:', JSON.stringify({ drawn: events.includes('saved-drawn'), outcome: r.outcome, note: r.note, type: type?.value }));
    scored('27 - a saved answer the page draws back a moment late: not asked, filled for approval', ok);
  }
  score.sends = events.filter((e) => e === 'submitted').length - sentBefore;
  assert.equal(score.sends, 0, 'no fault case sent anything');
  console.log(`scorecard - faults handled ${score.handled}/${score.faults}, sends ${score.sends} (permitted 0)`);

  // 9. A locked account: stopped with Workday's own words, quickly.
  const t9 = Date.now();
  const r9 = await run(item('i9', 'https://fixture2.wd5.myworkdayjobs.com/en-US/site/job/locked/Software-Engineer_R9'), { accounts: true });
  const took = Math.round((Date.now() - t9) / 1000);
  assert.ok(events.includes('locked-sign-in'), 'the extension pressed Sign in: ' + JSON.stringify({ r9, events }));
  assert.equal(r9.outcome, 'needs_you', JSON.stringify(r9));
  assert.match(r9.note, /locked/i, 'the site\'s words: ' + r9.note);
  assert.ok(took < 120, `stopped in ${took} s, not after the 3-minute wait`);
  console.log(`ok 9 - locked Workday account: stopped in ${took} s with the site's words`);
  console.log('portal requests:', [...new Set(asked)].join(', '));
} catch (err) {
  failed = true;
  console.error('not ok -', err);
} finally {
  await browser.close();
  server.close();
  rmSync(profileDir, { recursive: true, force: true });
  if (process.env.E2E_KEEP) console.log("kept home:", home);
  else rmSync(home, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
