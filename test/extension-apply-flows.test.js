'use strict';
// Auto-apply phase 2's site rules (extension/apply-flows.js), against
// markup read from live postings on 2026-12-06 (trimmed), and the general
// rules for sites it doesn't know.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const A = require('../extension/apply-flows');

function page(url, html) {
  const { document } = parseHTML('<html><body>' + html + '</body></html>');
  Object.defineProperty(document, 'location', { value: new URL(url), configurable: true });
  return document;
}

test('where each known system\'s application starts; blocked boards are never opened', () => {
  const e = A.entryUrl;
  assert.equal(
    e('https://cvshealth.wd1.myworkdayjobs.com/en-US/CVS_Health_Careers/job/Remote/Software-Engineer_R1112525'),
    'https://cvshealth.wd1.myworkdayjobs.com/en-US/CVS_Health_Careers/job/Remote/Software-Engineer_R1112525/apply/applyManually'
  );
  assert.equal(
    e('https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/X_R1/apply'),
    'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/X_R1/apply'
  );
  assert.equal(
    e('https://icfcjb.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Aerospace/job/130591'),
    'https://icfcjb.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Aerospace/job/130591/apply/email'
  );
  assert.equal(e('https://apply.workable.com/j/3891B45B6C'), 'https://apply.workable.com/j/3891B45B6C/apply/');
  assert.equal(e('https://ats.rippling.com/opendoor/jobs/d9e0'), 'https://ats.rippling.com/opendoor/jobs/d9e0/apply?step=application');
  assert.equal(e('https://acme.recruitee.com/o/java-dev'), 'https://acme.recruitee.com/o/java-dev/c/new');
  assert.equal(e('https://co.pinpointhq.com/en/postings/120f'), 'https://co.pinpointhq.com/en/postings/120f/applications/new');
  assert.equal(e('https://jobs.lever.co/zoox/abc'), 'https://jobs.lever.co/zoox/abc/apply');
  assert.equal(e('https://jobs.ashbyhq.com/Clera/450a'), 'https://jobs.ashbyhq.com/Clera/450a/application');
  assert.equal(e('https://careers.example.com/jobs/42#top'), 'https://careers.example.com/jobs/42', 'any other site: as it is');
  for (const no of ['https://www.linkedin.com/jobs/view/1', 'https://www.indeed.com/viewjob?jk=1', 'http://jobs.lever.co/a/b', 'nope'])
    assert.equal(e(no), '', no);
  assert.equal(A.label('https://acme.wd1.myworkdayjobs.com/x'), 'Workday');
  assert.equal(A.known('https://careers.example.com/jobs/42'), false);
  assert.equal(A.account('https://icfcjb.fa.ocs.oraclecloud.com/x'), 'email');
  assert.equal(A.steps('https://jobs.lever.co/a/b'), false);
  assert.equal(A.ready('https://job-boards.greenhouse.io/acme/jobs/123'), true);
  assert.equal(A.ready('https://jobs.lever.co/zoox/abc'), true);
  assert.equal(A.ready('https://jobs.ashbyhq.com/Clera/450a'), true);
  assert.equal(A.ready('https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/X_R1'), false);
  assert.equal(A.ready('https://www.linkedin.com/jobs/view/1'), false);
  assert.equal(A.ready('http://jobs.lever.co/zoox/abc'), false);
});

const workdayStep = (n, of, title, button) =>
  '<div data-automation-id="applyFlowPage"><ol data-automation-id="progressBar">' +
  `<li data-automation-id="progressBarActiveStep"><label>current step ${n} of ${of}</label><label>${title}</label></li></ol>` +
  '<div data-automation-id="formField-legalNameSection_firstName"><label for="f">First Name</label><input id="f"></div>' +
  `<button data-automation-id="bottom-navigation-previous-button">Back</button><button data-automation-id="bottom-navigation-next-button">${button}</button></div>`;

test('Workday: Save and Continue moves on; on the Review step only Submit sends it', () => {
  const url = 'https://cvshealth.wd1.myworkdayjobs.com/en-US/CVS/job/X/apply/applyManually';
  let doc = page(url, workdayStep(2, 6, 'My Information', 'Save and Continue'));
  assert.equal(A.nextButton(doc).textContent, 'Save and Continue');
  assert.equal(A.submitButton(doc), null);
  assert.equal(A.isFinal(doc), false);
  assert.equal(A.stepTitle(doc), 'My Information');
  doc = page(url, workdayStep(6, 6, 'Review', 'Submit'));
  assert.equal(A.nextButton(doc), null, 'Submit is never a step');
  assert.equal(A.submitButton(doc).textContent, 'Submit');
  assert.equal(A.isFinal(doc), true);
  // A "Submit" anywhere before Review isn't the last step.
  doc = page(url, workdayStep(4, 6, 'Application Questions', 'Submit'));
  assert.equal(A.isFinal(doc), false);
});

test('Workday, newer layout (Vanguard): its pageFooter buttons step on, back and submit', () => {
  const url = 'https://vanguard.wd5.myworkdayjobs.com/en-US/vanguard_external/job/Malvern-PA/X_1/apply';
  const step = (n, of, title, buttons) =>
    '<main><div data-automation-id="applyFlowPage"><ol data-automation-id="progressBar">' +
    `<li data-automation-id="progressBarActiveStep"><label>current step ${n} of ${of}</label><label>${title}</label></li></ol>` +
    '<div data-automation-id="formField-source"><label for="s">How Did You Hear About Us?</label><input id="s"></div>' +
    `<div><div data-automation-id="pageFooter"><div>${buttons}</div></div></div></div></main>`;
  let doc = page(url, step(1, 5, 'My Information', '<button data-automation-id="pageFooterNextButton" type="submit">Save and Continue</button>'));
  assert.equal(A.nextButton(doc)?.textContent, 'Save and Continue');
  assert.equal(A.workdayBack(doc), null, 'no Back on the first step');
  assert.equal(A.isFinal(doc), false);
  doc = page(
    url,
    step(3, 5, 'Application Questions', '<button data-automation-id="pageFooterBackButton">Back</button><button data-automation-id="pageFooterNextButton" type="submit">Save and Continue</button>')
  );
  assert.equal(A.workdayBack(doc)?.textContent, 'Back');
  assert.equal(A.nextButton(doc)?.textContent, 'Save and Continue');
  doc = page(url, step(5, 5, 'Review', '<button data-automation-id="pageFooterBackButton">Back</button><button data-automation-id="pageFooterNextButton" type="submit">Submit</button>'));
  assert.equal(A.nextButton(doc), null, 'Submit is never a step');
  assert.equal(A.submitButton(doc)?.textContent, 'Submit');
  assert.equal(A.isFinal(doc), true);
});

test('Oracle: the email step\'s Next, then Submit at the end', () => {
  const url = 'https://icfcjb.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Aerospace/job/130591/apply/email';
  const flow = (buttons) =>
    '<main><label for="primary-email-0">Email Address</label><input id="primary-email-0" name="primary-email" type="email">' +
    '<input id="legal-disclaimer-checkbox" type="checkbox"><label for="legal-disclaimer-checkbox">I have read the Important Privacy Information</label>' +
    buttons +
    '</main><div role="dialog"><button class="button app-dialog__footer-button end-session-button">End Session</button></div>';
  let doc = page(url, flow('<button class="button apply-flow-pagination__button">Cancel</button><button class="button apply-flow-pagination__button" type="submit">Next</button>'));
  assert.equal(A.nextButton(doc).textContent, 'Next');
  assert.equal(A.isFinal(doc), false);
  doc = page(url, flow('<button class="button apply-flow-pagination__button" type="submit">Submit</button>'));
  assert.equal(A.nextButton(doc), null);
  assert.equal(A.submitButton(doc).textContent, 'Submit');
  assert.equal(A.isFinal(doc), true);
});

test('one-page systems: each one\'s own final button, never "save for later", "write here instead" or a cookie button', () => {
  let doc = page(
    'https://apply.workable.com/raydar/j/3891B45B6C/apply',
    '<form><input name="firstname"><button type="button">+ Add</button><button data-ui="apply-button" type="submit">Submit application</button></form>' +
      '<div role="dialog" aria-label="Cookie Consent"><button data-ui="cookie-consent-accept">Accept all</button></div>'
  );
  assert.equal(A.submitButton(doc).getAttribute('data-ui'), 'apply-button');
  assert.equal(A.isFinal(doc), true);

  doc = page(
    'https://thecoteam.pinpointhq.com/en/postings/120f/applications/new',
    '<form><input name="first_name"><button id="application-save-later-link" type="button">Save application for later</button>' +
      '<button name="button" type="submit">Submit Application</button></form>'
  );
  assert.equal(A.submitButton(doc).textContent, 'Submit Application');

  doc = page(
    'https://jobs.gem.com/apartment-list/am9i',
    '<div><input name="email"><button type="submit">Apply and save</button><button type="submit">Apply without saving</button></div>'
  );
  assert.equal(A.submitButton(doc).textContent, 'Apply without saving', 'no Gem profile kept');

  doc = page(
    'https://deintraumjobwartet.recruitee.com/o/java/c/new',
    '<form><input name="name"><button type="submit">Stattdessen hier schreiben</button><button type="submit">Senden</button></form>'
  );
  assert.equal(A.submitButton(doc).textContent, 'Senden');
  assert.equal(A.nextButton(doc), null);
});

test('any other site: only a plain Next is a step, the last page is the one with a lone submit', () => {
  const url = 'https://careers.example.com/apply/42';
  let doc = page(url, '<form><input name="a"><button>Save for later</button><button>Next</button></form>');
  assert.equal(A.nextButton(doc).textContent, 'Next');
  assert.equal(A.isFinal(doc), false);
  doc = page(url, '<form><input name="a"><button>Back</button><button>Submit my application</button></form>');
  assert.equal(A.nextButton(doc), null);
  assert.equal(A.isFinal(doc), true);
  // Two candidates, or none: unsure, so nothing.
  doc = page(url, '<form><button>Next</button><button>Continue</button></form>');
  assert.equal(A.nextButton(doc), null);
  doc = page(url, '<form><button>Submit</button><button>Send application</button></form>');
  assert.equal(A.submitButton(doc), null);
  doc = page(url, '<form><input name="a"><button>Continue with LinkedIn</button><button>Apply with Indeed</button></form>');
  assert.equal(A.nextButton(doc), null);
  assert.equal(A.submitButton(doc), null);
  assert.equal(A.isFinal(doc), false, 'no clear way on: Needs you');
  // "Continue" that would submit (it says so) isn't a step.
  doc = page(url, '<form><button>Continue and submit</button></form>');
  assert.equal(A.nextButton(doc), null);
});

test('a posting\'s Apply button, codes, waiting for a verification email, confirmations', () => {
  const url = 'https://careers.example.com/jobs/42';
  let doc = page(url, '<main><h1>Engineer</h1><a href="/apply">Apply with LinkedIn</a><a href="/apply/42">Apply now</a></main>');
  assert.equal(A.startButton(doc).textContent, 'Apply now');
  doc = page(url, '<form><label for="c">Verification code</label><input id="c" autocomplete="one-time-code"><button>Verify</button><button>Resend code</button></form>');
  assert.ok(A.codeBox(doc));
  assert.equal(A.codeButton(doc).textContent, 'Verify');
  doc = page(url, '<main><p>Please check your email and verify your account to continue.</p></main>');
  assert.equal(A.waitingForEmail(doc), true);
  doc = page(url, '<main><h2>Thank you for applying!</h2></main>');
  assert.equal(A.confirmed(doc), true);
  doc = page('https://acme.wd1.myworkdayjobs.com/en-US/C/userHome', '<main><h2>Application Submitted</h2></main>');
  assert.equal(A.confirmed(doc), true);
  doc = page(url, '<main><h2>Engineer</h2><p>Apply to join us.</p></main>');
  assert.equal(A.confirmed(doc), false);
});


test('Oracle on its own branded address, Greenhouse inside a company page, a PIN box, a form-footer Next (live 2026-12-09)', () => {
  // careers.oracle.com and careers.americanexpress.com are Oracle Recruiting.
  assert.equal(A.system('https://careers.americanexpress.com/en/sites/CX_1/job/26016937'), 'oracle');
  assert.equal(A.entryUrl('https://careers.oracle.com/en/sites/jobsearch/job/353368'), 'https://careers.oracle.com/en/sites/jobsearch/job/353368/apply/email');
  assert.equal(A.system('https://careers.example.com/jobs/42'), '');
  // A link naming its Greenhouse board and job: Greenhouse's own form.
  assert.equal(
    A.entryUrl('https://coreweave.com/careers/job?gh_jid=4733366006&board=coreweave'),
    'https://job-boards.greenhouse.io/embed/job_app?for=coreweave&token=4733366006'
  );
  // The form in a frame (Stripe): its page, by board and job number, never
  // the frame's page-bound signature.
  const stripe = page(
    'https://stripe.com/careers/apply/android-engineer-terminal-us/8465328',
    '<iframe title="Greenhouse application for Android Engineer" height="2124" src="https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=8465328&validityToken=abc"></iframe><iframe width="4" height="4" src="https://b.stripecdn.com/privacy.html"></iframe>'
  );
  assert.equal(A.applicationFrame(stripe), 'https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=8465328');
  assert.equal(A.applicationFrame(page('https://acme.com/x', '<iframe height="4" src="https://ads.example.com/a"></iframe>')), '');
  // "Enter your PIN" is an emailed code (a stray backspace hid "pin" before).
  assert.ok(A.codeBox(page('https://acme.com/x', '<label for="c">Enter your PIN</label><input id="c">')));
  // Oracle's Next sits in a <footer> inside its <form>: the form's, so usable.
  const oracle = page(
    'https://careers.oracle.com/en/sites/jobsearch/job/353368/apply/email',
    '<form><input type="email" name="primary-email"><footer class="apply-flow-pagination__buttons"><button type="button" class="button apply-flow-pagination__button">Cancel</button><button type="submit" class="button apply-flow-pagination__button">Next</button></footer></form><footer><button>Next</button></footer>'
  );
  assert.equal(A.nextButton(oracle)?.textContent, 'Next');
  assert.ok(A.nextButton(oracle).closest('form'));
});

test("SmartRecruiters' Next sits in <main>'s <footer> with no form, and a web component's button is pressed on its own inner button", () => {
  const doc = page(
    'https://jobs.smartrecruiters.com/oneclick-ui/company/BoschGroup/publication/73b32b60-aa68-4d89-8f69-b84dabe5a58c',
    '<header><button>Next</button></header><main><oc-oneclick-form><footer class="form-section"><spl-button type="primary">Next</spl-button></footer></oc-oneclick-form></main><footer><a href="/privacy">Privacy Notice</a></footer>'
  );
  const next = A.nextButton(doc);
  assert.equal(next?.localName, 'spl-button');
  // A <footer> outside the page's content is still the site's own.
  const site = page('https://acme.example/apply', '<main><input name="q"></main><footer><button>Next</button></footer>');
  assert.equal(A.nextButton(site), null);
  // The press lands on the button the component draws inside.
  const pressed = [];
  const inner = doc.createElement('button');
  inner.addEventListener('click', () => pressed.push('inner'));
  next.attachShadow({ mode: 'open' }).appendChild(inner);
  next.addEventListener('click', () => pressed.push('outer only'));
  A.press(next);
  assert.deepEqual(pressed, ['inner']);
});

test('extension blocks every domain in the API and web policy, including subdomains', () => {
  const sites = require('../blocked-sites.json');
  assert.deepEqual(A.BLOCKED, sites);
  for (const site of sites) assert.equal(A.blocked('https://jobs.' + site + '/apply'), true);
});
