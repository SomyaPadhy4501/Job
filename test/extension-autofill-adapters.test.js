'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const A = require('../extension/autofill-adapters');
const F = require('../extension/autofill-fields');

// Time runs 20x fast in this file. The adapters wait by the clock for an ATS's
// search results (up to 9 s a search, 30 s in a Workday picker), so a fake
// page that never answers would cost that much real time. Every wait is scaled
// alike, the adapters' and the fake pages' own setTimeout, so their order holds.
// Each test file runs in its own process, so nothing else sees this.
// TEST_SPEED=1 runs it in real time.
{
  const SPEED = Number(process.env.TEST_SPEED) || 20;
  const realSetTimeout = setTimeout;
  const realNow = Date.now;
  const start = realNow();
  globalThis.setTimeout = (fn, ms = 0, ...args) => realSetTimeout(fn, ms / SPEED, ...args);
  Date.now = () => start + (realNow() - start) * SPEED;
}

function fixture(ats, html) {
  const { document, window } = parseHTML('<html><body>' + html + '</body></html>');
  return { document, window, adapter: A.create(document, ats) };
}
test('Lever reads question titles separately from alternatives and preserves prefilled controls', async () => {
  const { adapter, document } = fixture(
    'lever',
    '<form id="application-form"><li class="application-question"><label><div class="application-label">LinkedIn URL</div><input name="urls[LinkedIn]"></label></li>' +
      '<li class="application-question"><div class="application-label">Do you currently require sponsorship?</div><label><input type="radio" name="cards[abc][field1]">Yes</label><label><input type="radio" name="cards[abc][field1]">No</label></li>' +
      '<li class="application-question"><div class="application-label">Privacy acknowledgement</div><input required type="checkbox"></li>' +
      '<textarea name="h-captcha-response"></textarea><div class="h-captcha"><input></div><button>Submit Application</button></form>'
  );
  const [link, radio, privacy] = adapter.collect();
  assert.equal(adapter.collect().length, 3);
  assert.deepEqual(radio.options, ['Yes', 'No']);
  radio.members[1].checked = true;
  assert.equal(await adapter.write(radio, ['Yes']), false);
  assert.equal(await adapter.write(privacy, ['Yes']), false);
  const seen = [];
  for (const name of ['input', 'change', 'blur']) document.addEventListener(name, () => seen.push(name));
  Object.defineProperty(link.el, 'value', {
    get() {
      return this.getAttribute('value') || '';
    },
    set() {
      throw Error('React tracker called');
    },
  });
  assert.ok(await adapter.write(link, ['https://example.invalid']));
  assert.deepEqual(seen, ['input', 'change', 'blur']);
  assert.equal(await adapter.write(link, ['new value']), false);
});
test('Ashby discovers systemfield and custom yes/no controls but excludes the companion checkbox', async () => {
  const question = 'Do you have a minimum of 7 years of experience building software?';
  const { adapter, document } = fixture(
    'ashby',
    '<div class="ashby-application-form-field-entry"><label for="_systemfield_name">Legal Name</label><input id="_systemfield_name"></div>' +
      '<div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title _required_42">' +
      question +
      '</label>' +
      '<div class="ashby-application-form-input-yesno"><button aria-pressed="false" data-option="yes">Yes</button><button aria-pressed="false" data-option="no">No</button><input type="checkbox"></div></div><button>Submit</button>'
  );
  const [name, yn] = adapter.collect();
  assert.equal(adapter.collect().length, 2);
  assert.equal(F.classify(name).path, 'fullName');
  assert.ok(yn.required);
  assert.deepEqual(F.resolve(yn, {}), []);
  let clicks = 0;
  document.addEventListener('click', (e) => {
    clicks++;
    e.target.setAttribute('aria-pressed', 'true');
  });
  assert.ok(await adapter.write(yn, F.resolve(yn, {}, [{ question, answer: 'No' }])));
  assert.equal(adapter.read(yn), 'No');
  assert.equal(await adapter.write(yn, ['Yes']), false);
  assert.equal(clicks, 1);
});
test('Workday opens its listbox, picks one exact option, and excludes implicit submit buttons', async () => {
  const { adapter, document } = fixture(
    'workday',
    '<form data-automation-id="applicationForm"><label for="state">State</label>' +
      '<button type="button" id="state" aria-controls="states" aria-haspopup="listbox">Select One</button>' +
      '<label for="country">Country</label><button id="country" aria-haspopup="listbox">Select One</button><button type="submit">Next</button></form>'
  );
  const [state, country] = adapter.collect();
  document.getElementById('state').onclick = () => {
    const list = document.createElement('div');
    list.id = 'states';
    list.setAttribute('role', 'listbox');
    list.innerHTML = '<div role="option">North Carolina</div><div role="option">California</div>';
    document.body.append(list);
    list.onclick = (e) => {
      state.el.textContent = e.target.textContent;
      list.remove();
    };
  };
  assert.ok(await adapter.write(state, ['California']));
  assert.equal(adapter.read(state), 'California');
  let submit = false;
  country.el.onclick = () => {
    submit = true;
  };
  assert.equal(await adapter.write(country, ['US']), false);
  assert.equal(submit, false);
});
test('Greenhouse react-select opens from keyboard and preserves a previous selection', async () => {
  const { adapter, window, document } = fixture(
    'greenhouse',
    '<form id="application-form"><label for="field">What is your current visa status?</label>' +
      '<div class="select__control"><input id="field" role="combobox" aria-controls="list"></div></form>'
  );
  window.KeyboardEvent = window.Event;
  const [d] = adapter.collect();
  d.el.addEventListener('keydown', () => {
    const list = document.createElement('div');
    list.id = 'list';
    list.innerHTML = '<div role="option">F-1 OPT</div>';
    document.body.append(list);
    list.onclick = (e) => {
      const selected = document.createElement('div');
      selected.className = 'select__single-value';
      selected.textContent = e.target.textContent;
      d.el.before(selected);
      list.remove();
    };
  });
  assert.ok(await adapter.write(d, ['F-1 OPT']));
  assert.equal(adapter.read(d), 'F-1 OPT');
  assert.equal(await adapter.write(d, ['F-1 OPT']), false);
});
for (const ats of ['greenhouse', 'lever', 'ashby', 'workday']) {
  test(ats + ' expands only the requested education rows and binds separate records', async () => {
    const { adapter, document } = fixture(
      ats,
      '<form id="application-form" data-automation-id="applicationForm"><div class="education--container" data-field-path="education">' +
        '<div class="education--form"><label>School<input></label></div><button type="button">Add another</button><button>Next</button></div></form>'
    );
    const button = document.querySelector('button');
    let clicks = 0;
    button.onclick = () => {
      clicks++;
      button.before(document.querySelector('.education--form').cloneNode(true));
    };
    const profile = { education: [{ school: 'One' }, { school: 'Two' }] };
    await adapter.expand(profile);
    await adapter.expand(profile);
    assert.equal(clicks, 1);
    assert.deepEqual(
      adapter.collect().map((d) => [...F.resolve(d, profile)]),
      [['One'], ['Two']]
    );
  });
}
test('skips credential forms and file attachment if the user picks a file during fetch', async () => {
  const { adapter } = fixture(
    'ashby',
    '<div class="ashby-application-form-field-entry"><label>Resume</label><input type="file" id="_systemfield_resume"></div>' +
      '<form><div data-field-path="email"><input type="email"></div><input type="password"></form>'
  );
  const [resume] = adapter.collect();
  assert.equal(adapter.collect().length, 1);
  assert.equal(
    await adapter.write(resume, [], async () => {
      resume.el.files = [{ name: 'mine.pdf' }];
      return {};
    }),
    false
  );
  assert.equal(adapter.read(resume), 'mine.pdf');
});

test('experience rows with opaque IDs are scoped by section heading and employer label', async () => {
  const { adapter, document } = fixture(
    'lever',
    '<form id="application-form"><section><h3>Work experience</h3>' +
      '<fieldset><label>Company name<input></label><label>Job title<input></label></fieldset>' +
      '<button type="button">Add another</button></section></form><button>Add another</button>'
  );
  const profile = {
    experience: [
      { company: 'Example', title: 'Intern' },
      { company: 'Demo', title: 'Engineer' },
    ],
  };
  const button = document.querySelector('section button');
  button.onclick = () => button.before(document.querySelector('fieldset').cloneNode(true));
  await adapter.expand(profile);
  assert.deepEqual(
    adapter.collect().map((d) => [...F.resolve(d, profile)]),
    [['Example'], ['Intern'], ['Demo'], ['Engineer']]
  );
});

test('never clicks an option nested in a submit button', async () => {
  const { adapter, document } = fixture(
    'workday',
    '<form data-automation-id="jobApplicationPage"><label for="state">State</label>' +
      '<button type="button" id="state" aria-haspopup="listbox" aria-controls="states">Select One</button>' +
      '<div id="states" role="listbox"><button type="submit"><span role="option">California</span></button></div></form>'
  );
  let clicks = 0;
  document.querySelector('[type="submit"]').onclick = () => clicks++;
  assert.equal(await adapter.write(adapter.collect()[0], ['California']), false);
  assert.equal(clicks, 0);
});

test('values already on the form are never overwritten, for every control type', async () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form">' +
      '<label for="first_name">First name</label><input id="first_name" value="Typed">' +
      '<label for="city">City</label><select id="city"><option value="">Select</option><option value="b" selected>Boston</option><option value="n">NYC</option></select>' +
      '<label for="visa">What is your current visa status?</label><div class="select__control"><div class="select__single-value">H-1B</div><input id="visa" role="combobox" aria-controls="vl"></div>' +
      '<div class="field-wrapper"><label>Are you willing to relocate?</label><label><input type="radio" name="r" value="y" checked>No</label><label><input type="radio" name="r" value="n">Yes</label></div>' +
      '<label for="essay">Why do you want to work here?</label><textarea id="essay">My own words</textarea>' +
      '</form>'
  );
  let clicks = 0;
  document.addEventListener('click', () => clicks++);
  const fields = adapter.collect();
  assert.equal(fields.length, 5);
  const p = {
    identity: { firstName: 'Pat' },
    address: { city: 'NYC' },
    workAuth: { visaStatus: 'f1_opt' },
    preferences: { relocate: true },
  };
  const answers = [{ question: 'Why do you want to work here?', answer: 'Saved' }];
  for (const d of fields) {
    assert.ok(adapter.read(d), d.label + ' reads as answered');
    assert.equal(adapter.available(d), false, d.label);
    assert.equal(await adapter.write(d, F.resolve(d, p, answers)), false, d.label);
  }
  assert.equal(document.getElementById('first_name').value, 'Typed');
  assert.equal(document.getElementById('city').value, 'b');
  assert.equal(document.querySelector('input[name=r]:checked').value, 'y');
  assert.equal(document.getElementById('essay').value, 'My own words');
  assert.equal(clicks, 0);
});

test('submit, navigation and destructive buttons are never clicked, even as options or "Add" rows', async () => {
  const labels = [
    'Submit application', 'Apply', 'Apply now', 'Next', 'Continue', 'Save and Continue', 'Review',
    'Back', 'Previous', 'Finish', 'Send', 'Sign in', 'Create Account', 'Remove', 'Delete', 'Done',
  ];
  const { adapter, document } = fixture(
    'workday',
    '<form data-automation-id="applicationForm"><label for="hear">How did you hear about us?</label>' +
      '<button type="button" id="hear" aria-haspopup="listbox" aria-controls="opts">Select One</button>' +
      '<div id="opts" role="listbox">' + labels.map((l) => '<div role="option">' + l + '</div>').join('') + '</div>' +
      labels.map((l) => '<button type="button">' + l + '</button>').join('') +
      '<button data-automation-id="bottom-navigation-next-button">Save</button></form>'
  );
  const clicked = [];
  let submits = 0;
  document.addEventListener('click', (e) => clicked.push(e.target.textContent));
  document.addEventListener('submit', () => submits++);
  const [hear] = adapter.collect();
  for (const l of labels) assert.equal(await adapter.write(hear, [l]), false, l);
  assert.deepEqual(clicked.filter((t) => t !== 'Select One'), []);
  // A yes/no style choice inside an implicit submit button is refused.
  const ashby = fixture(
    'ashby',
    '<form><div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title">Are you willing to relocate?</label>' +
      '<div class="ashby-application-form-input-yesno"><button data-option="yes">Yes</button><button data-option="no">No</button></div></div></form>'
  );
  let ashbyClicks = 0;
  ashby.document.addEventListener('click', () => ashbyClicks++);
  const [yn] = ashby.adapter.collect();
  assert.equal(await ashby.adapter.write(yn, ['Yes']), false);
  assert.equal(ashbyClicks, 0);
  assert.equal(submits, 0);
});

test('password inputs and credential forms are never collected or written', async () => {
  const { adapter, document } = fixture(
    'workday',
    '<div data-automation-id="applicationForm"><label for="pw">Password</label><input type="password" id="pw">' +
      '<label for="email">Email</label><input id="email" type="email"></div>' +
      '<form data-automation-id="applicationForm"><label for="e2">Email</label><input id="e2"><input type="password"></form>'
  );
  const fields = adapter.collect();
  assert.deepEqual(fields.map((d) => d.el.id), ['email']);
  assert.ok(await adapter.write(fields[0], ['pat@example.invalid']));
  assert.equal(document.getElementById('pw').value, '');
  assert.equal(document.getElementById('e2').value, '');
});

test('acknowledgement checkboxes stay unticked and CAPTCHA widgets are skipped', async () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form"><div class="field-wrapper"><label><input type="checkbox" id="ack" required>I acknowledge the privacy notice</label></div>' +
      '<div class="g-recaptcha" data-sitekey="x"><textarea name="g-recaptcha-response"></textarea></div>' +
      '<div class="cf-turnstile"><input name="cf-turnstile-response"></div></form>'
  );
  const fields = adapter.collect();
  assert.equal(fields.length, 1);
  assert.equal(F.classify(fields[0]).kind, 'protected');
  assert.equal(await adapter.write(fields[0], ['Yes']), false);
  assert.ok(!document.getElementById('ack').checked && !document.getElementById('ack').hasAttribute('checked'));
});

test('final-value check notices a value the form reverted, and saved answers are the control\'s own', async () => {
  const { adapter, document } = fixture(
    'lever',
    '<form id="application-form"><li class="application-question"><label><div class="application-label">Phone</div><input name="phone"></label></li>' +
      '<li class="application-question"><div class="application-label">Have you worked here before?</div><label><input type="radio" name="q1">Yes</label><label><input type="radio" name="q1">No</label></li></form>' +
      '<form><input type="radio" name="q1" checked></form>'
  );
  const [phone, radio] = adapter.collect();
  assert.ok(await adapter.write(phone, ['2025550100']));
  assert.ok(adapter.holds(phone, ['2025550100']));
  document.querySelector('input[name=phone]').value = '';
  assert.equal(adapter.holds(phone, ['2025550100']), false);
  // A checked radio of the same name elsewhere blocks filling, but is not an answer to save.
  assert.equal(adapter.read(radio), 'Already selected');
  assert.equal(adapter.answer(radio), '');
  radio.members[1].checked = true;
  assert.equal(adapter.answer(radio), 'No');
});

test('an attachment counts as kept when the ATS replaced the input with an upload widget or file chip', () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form"><div class="field-wrapper"><div class="label">Resume/CV</div><label for="resume">Attach</label><input id="resume" type="file"></div></form>'
  );
  const [resume] = adapter.collect();
  assert.equal(adapter.holds(resume, ['cv.pdf']), false);
  const box = document.querySelector('.field-wrapper');
  box.innerHTML = '<div role="progressbar" aria-valuenow="40"></div>';
  assert.equal(resume.el.isConnected, false);
  assert.equal(adapter.holds(resume, ['cv.pdf']), false, 'progress alone is not a completed upload');
  box.innerHTML = '<span>cv.pdf</span><button type="button">Remove</button>';
  assert.ok(adapter.holds(resume, ['cv.pdf']));
  box.innerHTML = '<button type="button">Attach</button>';
  assert.equal(adapter.holds(resume, ['cv.pdf']), false);
});

test('an embedded resume upload survives replacement of the entire picker, without reading another file', () => {
  const { adapter, document } = fixture('greenhouse',
    '<form id="application-form"><div id="resume-field"><div class="file-upload"><input id="resume" type="file" required></div></div>' +
    '<div><input type="file" id="cover_letter"><span>cv.pdf</span></div></form>');
  const [resume] = adapter.collect();
  const field = document.querySelector('#resume-field');
  Object.defineProperty(resume.el, 'files', { value: [{ name: 'cv.pdf' }] });
  assert.ok(adapter.holds(resume, ['cv.pdf']));
  assert.equal(adapter.holds(resume, ['other.pdf']), false);
  field.innerHTML = '<span>Upload failed</span>';
  assert.equal(adapter.holds(resume, ['cv.pdf']), false);
  assert.ok(adapter.blank(resume));
  field.innerHTML = '<span class="file-upload__filename">My CV.pdf</span>';
  assert.ok(adapter.holds(resume, ['My CV.pdf']));
  assert.equal(adapter.read(resume), 'My CV.pdf');
  assert.equal(adapter.blank(resume), false);
});

// Company-built forms (Tesla, Amazon, career sites): no known container.
const COMPANY_PAGE =
  '<header><form class="newsletter-signup__form"><label for="nl">Email</label><input id="nl" type="email"></form></header>' +
  '<main><h1>Software Engineer, New Grad</h1>' +
  '<form id="careers-apply" action="/careers/apply/submit">' +
  '<div class="form-group"><span class="label">First Name</span><input name="fn"></div>' +
  '<div class="form-group"><span class="label">Last Name</span><input name="ln"></div>' +
  '<div class="form-group"><input name="em" type="email" placeholder="Email"></div>' +
  '<div class="form-group"><label>Mobile <input name="ph" autocomplete="tel"></label></div>' +
  '<div class="form-group"><input name="c1" autocomplete="address-level2" aria-label="Where do you live"></div>' +
  '<div class="form-group"><span class="label">Resume</span><input type="file" name="resume"></div>' +
  '<div class="form-group"><span class="label">Will you now or in the future require sponsorship for employment visa status?</span>' +
  '<label><input type="radio" name="spon" value="yes">Yes</label><label><input type="radio" name="spon" value="no">No</label></div>' +
  '<div class="form-group"><span class="label">Why Tesla?</span><textarea name="why"></textarea></div>' +
  '<div class="form-group"><label><input type="checkbox" name="ack"> I certify the information is accurate</label></div>' +
  '<button type="submit">Submit application</button></form>' +
  '<form role="search"><input name="q" placeholder="Search jobs"><input name="loc" placeholder="Location"></form>' +
  '</main><footer><form><input type="email" placeholder="Email"><input placeholder="Name"></form></footer>';

test('company-built forms: the application form is found, decoy forms are ignored', () => {
  const { adapter } = fixture('generic', COMPANY_PAGE);
  const fields = adapter.collect();
  const names = fields.map((d) => d.name);
  assert.deepEqual(names, ['fn', 'ln', 'em', 'ph', 'c1', 'resume', 'spon', 'why', 'ack']);
  const profile = {
    identity: { firstName: 'Pat', lastName: 'Example' },
    contact: { email: 'pat@example.invalid', phone: '2025550100' },
    address: { city: 'Boston' },
    workAuth: { requiresSponsorshipNow: false, requiresSponsorshipFuture: true },
  };
  const by = Object.fromEntries(fields.map((d) => [d.name, d]));
  assert.equal(by.fn.label, 'First Name');
  assert.equal(by.em.label, 'Email', 'placeholder is the last resort');
  assert.deepEqual(F.resolve(by.fn, profile), ['Pat']);
  assert.deepEqual(F.resolve(by.ln, profile), ['Example']);
  assert.deepEqual(F.resolve(by.em, profile), ['pat@example.invalid']);
  assert.deepEqual(F.resolve(by.ph, profile), ['2025550100']);
  assert.deepEqual(F.resolve(by.c1, profile), ['Boston'], 'autocomplete hint when the label is unusual');
  assert.equal(F.classify(by.resume).kind, 'resume');
  assert.equal(F.classify(by.spon).kind, 'sponsorship');
  assert.deepEqual(F.resolve(by.spon, profile), ['Yes']);
  assert.equal(F.classify(by.why).kind, 'question', 'essays only from saved answers');
  assert.equal(F.classify(by.ack).kind, 'protected', 'attestations are never ticked');
});

test('company-built pages without an application form give nothing to fill', () => {
  const { adapter } = fixture(
    'generic',
    '<header><form class="newsletter"><input type="email" placeholder="Email"><input placeholder="Name"></form></header>' +
      '<main><h1>Careers</h1><form role="search"><input name="q"><input name="loc"><select name="team"><option>All</option></select></form>' +
      '<form><input name="user"><input type="password" name="pw"></form></main>'
  );
  assert.deepEqual(adapter.collect(), []);
});

test('company-built forms keep what the user typed and never press submit', async () => {
  const { adapter, document } = fixture('generic', COMPANY_PAGE);
  const fields = adapter.collect();
  const fn = fields.find((d) => d.name === 'fn');
  fn.el.value = 'Patricia';
  assert.equal(await adapter.write(fn, ['Pat']), false);
  assert.equal(fn.el.value, 'Patricia');
  let submits = 0;
  document.addEventListener('submit', () => submits++);
  // (Radio clicks need a real browser; linkedom doesn't toggle them.)
  const email = fields.find((d) => d.name === 'em');
  assert.ok(await adapter.write(email, ['pat@example.invalid']));
  assert.equal(email.el.value, 'pat@example.invalid');
  assert.equal(submits, 0);
  assert.ok(!fields.some((d) => d.el.type === 'submit'), 'the submit button is never a field');
});

// ─── Education and experience from the profile ─────────────────────────────
const eduProfile = {
  education: [
    { school: 'Northeastern University', degree: 'M.S.', field: 'Computer Science', gpa: '3.8', startDate: '2024-09', endDate: '2026-05' },
  ],
  experience: [
    { company: 'Old Co', title: 'Analyst', startDate: '2022-06', endDate: '2023-12', current: false },
    { company: 'Acme', title: 'Software Engineer', startDate: '2024-01', endDate: '', current: true },
  ],
};

// linkedom has no select.value setter and no checkbox state: just enough of both.
function formPolyfill(window) {
  const Select = Object.getPrototypeOf(window.document.createElement('select'));
  Object.defineProperty(Select, 'value', {
    configurable: true,
    get() {
      return this.querySelector('option[selected]')?.getAttribute('value') || '';
    },
    set(v) {
      for (const o of this.querySelectorAll('option')) o.toggleAttribute('selected', o.getAttribute('value') === v);
    },
  });
  const Input = Object.getPrototypeOf(window.document.createElement('input'));
  Object.defineProperty(Input, 'checked', {
    configurable: true,
    get() {
      return this.hasAttribute('checked');
    },
    set(v) {
      this.toggleAttribute('checked', !!v);
    },
  });
  Input.click = function () {
    if (this.getAttribute('type') === 'checkbox') this.checked = !this.checked;
    this.dispatchEvent(new window.Event('click', { bubbles: true }));
  };
}
const selected = (sel) => sel.querySelector('option[selected]')?.textContent;

async function fillAll(adapter, profile) {
  const out = {};
  for (const d of adapter.collect()) {
    const values = F.resolve(d, profile);
    out[d.label || d.automationId] = values.length ? await adapter.write(d, values) : null;
  }
  return out;
}

test('Greenhouse education: degree and discipline selects, month and year selects, school typed', async () => {
  const opts = (list) => '<option value="">Select...</option>' + list.map((o, i) => `<option value="${i + 1}">${o}</option>`).join('');
  const { adapter, document, window } = fixture(
    'greenhouse',
    '<form id="application-form"><div class="education--container"><div class="education--form">' +
      '<div class="field-wrapper"><label for="school">School</label><input id="school"></div>' +
      `<div class="field-wrapper"><label for="degree">Degree</label><select id="degree">${opts(["Associate's Degree", "Bachelor's Degree", "Master's Degree", 'Other'])}</select></div>` +
      `<div class="field-wrapper"><label for="discipline">Discipline</label><select id="discipline">${opts(['Computer Science', 'Engineering'])}</select></div>` +
      `<fieldset><legend>Start date</legend><label for="sm">Month</label><select id="sm">${opts(['January', 'September'])}</select><label>Year<input></label></fieldset>` +
      `<fieldset><legend>End date</legend><label for="em">Month</label><select id="em">${opts(['May', 'June'])}</select><label>Year<input></label></fieldset>` +
      '</div></div><button>Submit Application</button></form>'
  );
  formPolyfill(window);
  await fillAll(adapter, eduProfile);
  const value = (sel) => document.querySelector(sel);
  assert.equal(value('#school').value, 'Northeastern University');
  assert.equal(selected(value('#degree')), "Master's Degree");
  assert.equal(selected(value('#discipline')), 'Computer Science');
  const [startM, endM] = document.querySelectorAll('fieldset select');
  const [startY, endY] = document.querySelectorAll('fieldset input');
  assert.equal(selected(startM), 'September');
  assert.equal(startY.value, '2024');
  assert.equal(selected(endM), 'May');
  assert.equal(endY.value, '2026');
});

// The employment section of a live job-boards.greenhouse.io form (2026-12-05),
// trimmed: rows are ".employment-form" (one hyphen) in ".employment--container",
// months are react-select comboboxes, years are text boxes.
function greenhouseEmploymentRow(i) {
  const text = (id, label, max = 255) =>
    `<div class="text-input-wrapper"><div class="input-wrapper"><label id="${id}-${i}-label" for="${id}-${i}" class="label label">${label}</label>` +
    `<input id="${id}-${i}" class="input input__single-line" aria-label="${label}" aria-required="false" type="text" maxLength="${max}"/></div></div>`;
  const month = (id, label) =>
    `<div class="select"><div class="select__container"><label id="${id}-${i}-label" for="${id}-${i}" class="label select__label">${label}</label>` +
    `<div class="select-shell"><div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>` +
    `<div class="select__input-container" data-value=""><input class="select__input" id="${id}-${i}" type="text" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" aria-labelledby="${id}-${i}-label" aria-required="false" role="combobox" value=""/></div></div></div></div></div></div>`;
  return (
    '<div class="employment-form"><hr/><div class="header-row"><p class="body body--medium">Employment</p></div>' +
    text('company-name', 'Company name') +
    text('title', 'Title') +
    `<div class="date-row">${month('start-date-month', 'Start date month')}${text('start-date-year', 'Start date year', 4)}</div>` +
    `<div class="date-row">${month('end-date-month', 'End date month')}${text('end-date-year', 'End date year', 4)}</div>` +
    `<div class="checkbox" id="current-role-${i}"><div class="checkbox__wrapper"><div class="checkbox__input"><input aria-required="false" type="checkbox" id="current-role-${i}_1" name="current-role-${i}" value="1"/></div><label for="current-role-${i}_1">Current role</label></div></div>` +
    '</div>'
  );
}

test('Greenhouse employment (newer boards): each row is a job from your profile, its dates never your start date', async () => {
  const { adapter, document, window } = fixture(
    'greenhouse',
    '<form id="application-form" class="application--form"><div class="employment--container">' +
      greenhouseEmploymentRow(0) +
      greenhouseEmploymentRow(1) +
      '<button class="add-another-button" type="button">Add another</button></div><button type="submit">Submit application</button></form>'
  );
  formPolyfill(window);
  const fields = adapter.collect();
  const byId = (id) => fields.find((d) => d.el.id === id);
  for (const i of [0, 1]) {
    const kinds = ['company-name', 'title', 'start-date-month', 'start-date-year', 'end-date-month', 'end-date-year', 'current-role'].map((id) => {
      const d = byId(id === 'current-role' ? `current-role-${i}_1` : `${id}-${i}`);
      assert.ok(d, `${id}-${i} collected`);
      assert.deepEqual(d.row && [d.row.section, d.row.index], ['experience', i], `${id}-${i} is in row ${i}`);
      return F.classify(d);
    });
    assert.deepEqual(
      kinds.map((c) => c.field),
      ['company', 'title', 'startDate', 'startDate', 'endDate', 'endDate', 'current']
    );
    assert.ok(kinds.every((c) => c.kind === 'row'));
  }
  // The months come from the same entries (June 2022, December 2023).
  assert.ok(F.resolve(byId('start-date-month-0'), eduProfile).includes('06'));
  assert.ok(F.resolve(byId('end-date-month-0'), eduProfile).includes('12'));
  // The month dropdowns are react-select (opened with mouse events this test
  // DOM lacks); their values are checked above.
  for (const d of adapter.collect().filter((x) => x.type !== 'combo')) {
    const values = F.resolve(d, eduProfile);
    if (values.length) await adapter.write(d, values);
  }
  const value = (id) => document.getElementById(id).value;
  assert.equal(value('company-name-0'), 'Old Co');
  assert.equal(value('title-0'), 'Analyst');
  assert.equal(value('start-date-year-0'), '2022');
  assert.equal(value('end-date-year-0'), '2023');
  assert.equal(value('company-name-1'), 'Acme');
  assert.equal(value('title-1'), 'Software Engineer');
  assert.equal(value('start-date-year-1'), '2024');
  assert.equal(value('end-date-year-1'), '', 'a current job has no end');
  assert.equal(document.getElementById('current-role-1_1').checked, true);
  assert.equal(document.getElementById('current-role-0_1').checked, false);
});

test('outside a work history, "Start date year" is never your earliest start date, and the AI never picks a date', () => {
  for (const label of ['Start date month', 'Start date year', 'End date month', 'End date year']) {
    assert.notEqual(F.classify({ label, type: 'text' }).path, 'preferences.earliestStart', label);
    assert.equal(F.choosable(label), false, label);
  }
  assert.equal(F.classify({ label: 'Earliest start date', type: 'text' }).path, 'preferences.earliestStart');
});

test('an empty profile fills no education or experience field', async () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form"><div class="field-wrapper"><label for="s">School</label><input id="s"></div>' +
      '<div class="field-wrapper"><label for="g">GPA</label><input id="g"></div>' +
      '<div class="field-wrapper"><label for="m">Major</label><input id="m"></div></form>'
  );
  const result = await fillAll(adapter, {});
  assert.deepEqual(Object.values(result), [null, null, null]);
  assert.deepEqual([...document.querySelectorAll('input')].map((i) => i.value), ['', '', '']);
});

test('Workday My Experience: two jobs, Add, Workday month/year boxes, "I currently work here"', async () => {
  const job = (n) =>
    `<div data-automation-id="workExperience-${n}"><div data-automation-id="formField-jobTitle"><label for="t${n}">Job Title</label><input id="t${n}"></div>` +
    `<div data-automation-id="formField-companyName"><label for="c${n}">Company</label><input id="c${n}"></div>` +
    `<div data-automation-id="formField-currentlyWorkHere"><label for="w${n}">I currently work here</label><input type="checkbox" id="w${n}"></div>` +
    `<div data-automation-id="formField-startDate"><label>From</label><input aria-label="Month" data-automation-id="dateSectionMonth-input"><input aria-label="Year" data-automation-id="dateSectionYear-input"></div></div>`;
  const { adapter, document, window } = fixture(
    'workday',
    '<div data-automation-id="applyFlowPage"><div data-automation-id="workExperienceSection"><h3>Work Experience</h3>' +
      job(1) +
      '<button type="button" data-automation-id="Add">Add Another</button></div>' +
      '<button data-automation-id="bottom-navigation-next-button">Save and Continue</button></div>'
  );
  const add = document.querySelector('[data-automation-id="Add"]');
  add.onclick = () => add.insertAdjacentHTML('beforebegin', job(2));
  formPolyfill(window);
  await adapter.expand(eduProfile);
  assert.equal(document.querySelectorAll('[data-automation-id^="workExperience-"]').length, 2, 'one Add click');
  await fillAll(adapter, eduProfile);
  const v = (sel) => document.querySelector(sel);
  assert.equal(v('#t1').value, 'Analyst');
  assert.equal(v('#c2').value, 'Acme');
  assert.equal(v('#w1').checked, false);
  assert.equal(v('#w2').checked, true);
  const months = document.querySelectorAll('[data-automation-id="dateSectionMonth-input"]');
  const years = document.querySelectorAll('[data-automation-id="dateSectionYear-input"]');
  assert.deepEqual([months[0].value, years[0].value, months[1].value, years[1].value], ['06', '2022', '01', '2024']);
});

test('honeypot fields are never collected or filled', () => {
  const { adapter } = fixture(
    'workday',
    '<div data-automation-id="applyFlowPage"><div data-automation-id="formField-email"><label for="e">Email Address</label><input id="e"></div>' +
      '<label for="b">Enter website. This input is for robots only, do not enter if you\'re human.</label><input id="b" data-automation-id="beecatcher"></div>'
  );
  assert.deepEqual(adapter.collect().map((d) => d.el.id), ['e']);
});

test('a real box scrolled far above the screen is not taken for an off-page trap', () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form"><label for="essay">Why do you want to work here?</label><textarea id="essay"></textarea>' +
      '<label for="trap">Website</label><input id="trap"></form>'
  );
  const at = (el, left, top) =>
    (el.getBoundingClientRect = () => ({ left, top, right: left + 540, bottom: top + 80, width: 540, height: 80 }));
  // Rippling, after the fill scrolled down to the EEO dropdowns: the essay
  // box sits 2,060 px above the screen with the page scrolled 3,732 px.
  Object.defineProperty(document.documentElement, 'scrollTop', { value: 3732, configurable: true });
  at(document.getElementById('essay'), 20, -2140);
  // A trap pushed 9,999 px off the left edge stays a trap at any scroll.
  at(document.getElementById('trap'), -9999, 300);
  const [essay, ...rest] = adapter.collect();
  assert.equal(essay.el.id, 'essay');
  assert.deepEqual(rest.map((d) => d.el.id), []);
  assert.equal(adapter.unavailable(essay), '');
});

test('Redraft replaces an AI draft only while the box still holds it', async () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form"><label for="essay">Why do you want to work here?</label><textarea id="essay"></textarea>' +
      '<label for="first_name">First name</label><input id="first_name"></form>'
  );
  const [essay, name] = adapter.collect();
  const box = document.getElementById('essay');
  assert.ok(await adapter.write(essay, ['First draft.']));
  assert.ok(await adapter.replace(essay, 'First draft.', 'Second draft.'));
  assert.equal(box.value, 'Second draft.');
  // Edited by you: never replaced.
  box.value = 'Second draft, my edit.';
  assert.equal(await adapter.replace(essay, 'Second draft.', 'Third draft.'), false);
  assert.equal(box.value, 'Second draft, my edit.');
  // Not a question box, or the page moved on: nothing changes.
  assert.ok(await adapter.write(name, ['Pat']));
  assert.equal(await adapter.replace(name, 'Pat', 'Sam'), false);
  assert.equal(await adapter.replace(essay, 'Second draft, my edit.', 'X', () => false), false);
});

// Rippling's application form (ats.rippling.com), as served on 2026-12-05:
// standard fields name their label with aria-labelledby next to a generic
// aria-label ("textbox", "Search", "Select..."); custom questions are a <p>
// above a box with no label, aria-label or placeholder at all.
const RIPPLING_PAGE =
  '<main><form>' +
  '<div data-testid="field"><div><span id="f8-label">First name</span><span>*</span></div>' +
  '<div><input id="f8" name="_lro" placeholder="First name" aria-labelledby="f8-label" aria-required="true"></div></div>' +
  '<div data-testid="field"><div><span id="f20-label">Pronouns</span></div>' +
  '<div><div><input id="f20" name="jaK" placeholder="Search" aria-label="Search" aria-labelledby="f20-label"></div></div></div>' +
  '<div data-testid="field"><div><span id="f42-label">Location</span><span>*</span></div>' +
  '<div><div><div><input id="f42" name="GDr" aria-label="textbox" aria-labelledby="f42-label" aria-autocomplete="list"></div></div></div></div>' +
  '<div class="marginY--36"><div class="paddingX--16"><div class="marginBottom--4"><p>Whats your core technical strengths and key projects or things you\'ve built in the past<div></div></p></div></div>' +
  '<div class="css-fuqajr"><div class="css-1fttcpj"><div class="css-yqjhl6"><textarea id="f71" maxlength="10000" required></textarea></div><div id="tip-70"></div></div></div></div>' +
  '<div class="marginY--36"><div class="paddingX--16"><div class="marginBottom--4"><p>Any Additional information</p></div></div>' +
  '<div><div><div><textarea id="f79" maxlength="10000"></textarea></div></div></div></div>' +
  '<div class="marginY--36"><div class="paddingX--16"><div class="marginBottom--4"><p>How did you hear about NeoSigma?</p></div></div>' +
  '<div><div><div><input id="f83" name="f4z" aria-required="true"></div></div></div></div>' +
  '<div class="marginY--36"><div class="paddingX--16"><div class="marginBottom--4"><p>Why do you want to join NeoSigma?<div></div></p></div></div>' +
  '<div><div><div><textarea id="f87" maxlength="10000" required></textarea></div></div></div></div>' +
  '<div data-testid="field"><div><span id="f97-label">Please identify your race</span></div>' +
  '<div><div><input id="f97" name="AmS" placeholder="Select..." aria-label="Select..." aria-labelledby="f97-label" aria-haspopup="listbox"></div></div></div>' +
  '<button type="submit">Apply</button></form></main>';

test('Rippling: questions are read from the text above them, and generic aria-labels give way', () => {
  const { adapter } = fixture('generic', RIPPLING_PAGE);
  const by = Object.fromEntries(adapter.collect().map((d) => [d.id, d]));
  assert.equal(by.f8.label, 'First name');
  assert.equal(by.f20.label, 'Pronouns', 'not the aria-label "Search"');
  assert.equal(by.f42.label, 'Location', 'not the aria-label "textbox"');
  assert.equal(by.f97.label, 'Please identify your race', 'not the aria-label "Select..."');
  assert.equal(by.f71.label, "Whats your core technical strengths and key projects or things you've built in the past");
  assert.equal(by.f79.label, 'Any Additional information');
  assert.equal(by.f83.label, 'How did you hear about NeoSigma?');
  assert.equal(by.f87.label, 'Why do you want to join NeoSigma?');
  assert.ok(by.f71.required && by.f87.required);
  // The race question is EEO now, never a "new question".
  assert.notEqual(F.classify(by.f97).kind, 'question');
  // AI drafts: the open questions only, not "additional information" or "how did you hear".
  const items = Object.values(by).map((d) => ({ label: d.label, type: d.type, kind: F.classify(d).kind, maxLength: d.maxLength, id: d.id }));
  assert.deepEqual(F.draftCandidates(items).map((x) => x.id), ['f71', 'f87']);
});

test('Rippling: a date in three boxes (month / day / year) takes its question from above and fills each part', async () => {
  const { adapter } = fixture(
    'generic',
    '<main><form>' +
      '<div data-testid="field"><div><span id="fn-label">First name</span></div><div><input id="fn" aria-labelledby="fn-label"></div></div>' +
      '<div class="marginY--36"><div class="paddingX--16"><div class="marginBottom--4"><p>What is your earliest tentative joining date?</p></div></div>' +
      '<div><div><div class="css-1pxjq3n">' +
      '<input id="field-63-month" placeholder="MM" aria-label="month" aria-required="true"><span>/</span>' +
      '<input id="field-63-day" placeholder="DD" aria-label="day" aria-required="true"><span>/</span>' +
      '<input id="field-63-year" placeholder="YYYY" aria-label="year" aria-required="true">' +
      '</div></div></div></div>' +
      '<button type="submit">Apply</button></form></main>'
  );
  const by = Object.fromEntries(adapter.collect().map((d) => [d.id, d]));
  const month = by['field-63-month'], day = by['field-63-day'], year = by['field-63-year'];
  assert.equal(month.label, 'What is your earliest tentative joining date? (month)');
  assert.equal(day.datePart, 'day');
  assert.equal(year.datePart, 'year');
  const profile = { preferences: { earliestStart: '2026-06-15' } };
  for (const d of [month, day, year]) assert.equal(F.classify(d).path, 'preferences.earliestStart', d.label);
  assert.equal(F.resolve(month, profile)[0], '06');
  assert.deepEqual(F.resolve(day, profile), ['15']);
  assert.deepEqual(F.resolve(year, profile), ['2026']);
  assert.ok(await adapter.write(day, F.resolve(day, profile)));
  assert.equal(day.el.value, '15');
  // A joining date is never drafted by AI.
  assert.equal(F.draftable('What is your earliest tentative joining date?'), false);
});

test('Rippling: the hidden résumé input is named by its upload label, so the resume goes there', () => {
  // Live markup (2026-12-05, classes dropped): the input is display:none
  // inside a <label> that is aria-labelledby the screen-reader file count
  // and the "Résumé" heading.
  const upload = (n, testid, title, star) =>
    `<div data-testid="field"><div><span id="field-${n}-label">${title}</span>${star ? '<span>*</span>' : ''}</div><div>` +
    `<div data-testid="screen-reader-only" id="file-input-${n + 2}">Total 0 file selected</div>` +
    `<label data-testid="${testid}" type="DEFAULT" tabindex="-1" aria-labelledby="file-input-${n + 2} field-${n}-label">` +
    `<input title="" accept=".doc,.docx,.pdf" data-testid="input-${testid}" type="File">` +
    '<button data-testid="test_button" type="button"><span><span><div><span>Drop or select (.doc / .docx / .pdf)</span></div></span></span></button></label>' +
    `<span id="field-${n}-helptext">The résumé will be parsed to fill in the application details</span></div></div>`;
  const { adapter } = fixture(
    'generic',
    '<main><form><div><h1>Application: Member of Technical Staff - Evals Research Engineer</h1>' +
      upload(4, 'resume', 'Résumé', true) +
      upload(59, 'cover_letter', 'Cover letter', false) +
      '<button type="submit">Apply</button></div></form></main>'
  );
  const files = adapter.collect().filter((d) => d.type === 'file');
  assert.deepEqual(files.map((d) => d.label), ['Résumé', 'Cover letter']);
  assert.deepEqual(files.map((d) => F.classify(d).kind), ['resume', 'coverLetter']);
  assert.equal(F.attachmentTargets(files).resume, files[0]);
});

test('Rippling: text-message consent is a drawn radio group, read from the sentence above and clicked where you would', async () => {
  // Live markup (2026-12-05, classes dropped): each choice is a <div
  // role="radio"> over an aria-hidden input; the question is the paragraph
  // above the group, with bold "Yes" / "No" inside it.
  const choice = (n, value, words) =>
    `<div data-testid="radio-label-sms_opt_in" data-value="${value}" role="radio" tabindex="0" aria-labelledby="label-sms_opt_in-${n}" aria-checked="false">` +
    `<div><div data-indeterminate="false"><input data-testid="radio-sms_opt_in" aria-hidden="true" tabindex="-1" type="radio" value="${value}" name="sms_opt_in"></div></div>` +
    `<div id="label-sms_opt_in-${n}"><div><div><p>${words}</p></div></div></div></div>`;
  const question =
    'Check Yes or No to indicate your agreement to receive text message updates from NeoSigma regarding your job application. Frequency may vary. Message and data rates may apply. Reply HELP for assistance. Reply STOP to opt out of future messaging.';
  const page = () => {
    const p = fixture(
      'generic',
      '<main><form><div><h1>Application: Member of Technical Staff</h1>' +
        '<div data-testid="field"><div><span id="field-8-label">First name</span></div><div><input id="field-8" aria-labelledby="field-8-label"></div></div>' +
        '<div data-testid="field"><div><span id="field-12-label">Last name</span></div><div><input id="field-12" aria-labelledby="field-12-label"></div></div>' +
        '<div data-testid="field"><div><span id="field-16-label">Email</span></div><div><input id="field-16" aria-labelledby="field-16-label"></div></div>' +
        '<div><p>Check <strong>Yes</strong> or <strong>No</strong> to indicate your agreement to receive text message updates from NeoSigma regarding your job application. Frequency may vary. Message and data rates may apply. Reply HELP for assistance. Reply STOP to opt out of future messaging.</p>' +
        '<div data-testid="field"><div><div data-testid="sms_opt_in" id="field-116" role="radiogroup">' +
        choice(119, 'true', 'Yes - I consent to receiving text messages') +
        choice(120, 'false', 'No - I do not consent to receiving text messages') +
        '</div><div data-testid="screen-reader-only"></div></div></div></div>' +
        '<p>By submitting this application, you consent to us processing your personal information in accordance with our Privacy Policy.</p>' +
        '<button type="submit">Apply</button></div></form></main>'
    );
    // Like Rippling: a click on the drawn choice selects it.
    p.document.addEventListener('click', (e) => {
      const picked = e.target.closest?.('[role="radio"]');
      if (!picked) return;
      for (const c of picked.parentElement.querySelectorAll('[role="radio"]')) {
        c.setAttribute('aria-checked', String(c === picked));
        c.querySelector('input').checked = c === picked;
      }
    });
    return p;
  };
  const { adapter, document } = page();
  const sms = adapter.collect().find((d) => d.name === 'sms_opt_in');
  assert.ok(sms, 'the hidden radios are collected through their drawn choices');
  assert.equal(sms.type, 'radio');
  assert.equal(sms.members.length, 2);
  assert.equal(sms.label, question);
  assert.deepEqual(sms.options, ['Yes - I consent to receiving text messages', 'No - I do not consent to receiving text messages']);
  assert.equal(F.classify(sms).kind, 'textConsent');
  assert.deepEqual(F.resolve(sms, {}), [], 'not set: left for you');
  assert.ok(await adapter.write(sms, F.resolve(sms, { preferences: { textMessages: true } })));
  assert.equal(document.querySelector('[data-value="true"]').getAttribute('aria-checked'), 'true');
  assert.equal(adapter.read(sms), 'Yes - I consent to receiving text messages');
  // No picks the other choice.
  const other = page();
  const no = other.adapter.collect().find((d) => d.name === 'sms_opt_in');
  assert.ok(await other.adapter.write(no, F.resolve(no, { preferences: { textMessages: false } })));
  assert.equal(other.document.querySelector('[data-value="false"]').getAttribute('aria-checked'), 'true');
});

// The live markup (2026-12-05, classes dropped): the question sits nine
// wrappers above its three boxes, and the EEO dropdowns are a <div
// role="combobox"> (Gender, Veteran) or a search <input> (Race) whose menu
// opens on a mouse press, never on ArrowDown.
const RIPPLING_LIVE =
  '<main><form>' +
  '<div><div><div><p>What is your earliest tentative joining date?</p></div></div>' +
  '<div data-testid="field"><div><div data-testid="customQuestions.6afad40a.1b4775bb"><div><div id="field-63" data-title="Date"><div>' +
  '<span data-icon="CALENDAR_OUTLINE" aria-hidden="true"></span><div>' +
  '<div data-testid="month"><input data-input="month" id="field-63-month" aria-required="true" maxlength="2" placeholder="MM" aria-label="month" role="spinbutton"></div><p>/</p>' +
  '<div data-testid="day"><input data-input="day" id="field-63-day" aria-required="true" maxlength="2" placeholder="DD" aria-label="day" role="spinbutton"></div><p>/</p>' +
  '<div data-testid="year"><input data-input="year" id="field-63-year" aria-required="true" maxlength="4" placeholder="YYYY" aria-label="year" role="spinbutton"></div>' +
  '</div></div><div></div></div></div></div><div data-testid="screen-reader-only"></div></div></div></div>' +
  '<div data-testid="field"><div><span id="field-91-label">Gender</span></div><div><div data-testid="eeoc.gender"><div><div data-testid="select-controller"><div>' +
  '<div id="field-91" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="field-91-label" aria-label="Select..." tabindex="0"><p>Select...</p></div>' +
  '</div></div></div></div></div></div>' +
  '<div data-testid="field"><div><span id="field-97-label">Please identify your race</span></div><div><div data-testid="eeoc.race"><div><div data-testid="select-controller"><div><div><div data-testid="select-search-input">' +
  '<input id="field-97" placeholder="Select..." aria-label="Select..." aria-labelledby="field-97-label" role="combobox" aria-haspopup="listbox" aria-expanded="false" data-pebble-searchable-select="true">' +
  '</div></div></div></div></div></div></div></div>' +
  '<div data-testid="field"><div><span id="field-110-label">Veteran Status</span></div><div><div data-testid="eeoc.veteranStatus"><div><div data-testid="select-controller"><div>' +
  '<div id="field-110" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="field-110-label" aria-label="Select..." tabindex="0"><p>Select...</p></div>' +
  '</div></div></div></div></div></div>' +
  '<button type="submit">Apply</button></form></main>';
const RIPPLING_OPTIONS = {
  'field-91': ['Male', 'Female', 'Non-binary', 'Choose not to disclose'],
  'field-97': ['American Indian or Alaskan Native', 'Asian', 'Black or African American', 'White', 'Two or more races', 'Choose not to disclose'],
  'field-110': ['I am not a protected veteran', 'I identify as one or more of the classifications of a protected veteran', 'Choose not to disclose'],
};
function ripplingLive() {
  const page = fixture('generic', RIPPLING_LIVE);
  const { document, window } = page;
  window.KeyboardEvent = window.Event;
  window.MouseEvent = window.Event;
  // Menus open on a press only; an option click shows its label and closes.
  document.addEventListener('mousedown', (e) => {
    const box = e.target.closest?.('[role="combobox"]');
    if (!box || document.getElementById(box.id + '-list')) return;
    box.setAttribute('aria-expanded', 'true');
    box.setAttribute('aria-controls', box.id + '-list');
    const list = document.createElement('ul');
    list.id = box.id + '-list';
    list.setAttribute('role', 'listbox');
    list.innerHTML = RIPPLING_OPTIONS[box.id].map((o, i) => `<li id="${box.id}-o${i}" role="option"><div><p>${o}</p></div></li>`).join('');
    list.addEventListener('click', (ev) => {
      const li = ev.target.closest('[role="option"]');
      if (box.localName === 'input') box.value = li.textContent;
      else box.querySelector('p').textContent = li.textContent;
      box.setAttribute('aria-expanded', 'false');
      list.remove();
    });
    document.body.append(list);
  });
  return page;
}

test('Rippling (live markup): the date nine wrappers under its question fills, and div dropdowns are fields', async () => {
  const { adapter } = ripplingLive();
  const by = Object.fromEntries(adapter.collect().map((d) => [d.id, d]));
  assert.equal(by['field-63-month'].label, 'What is your earliest tentative joining date? (month)');
  assert.equal(by['field-91'].label, 'Gender');
  assert.equal(by['field-91'].type, 'combo');
  assert.equal(by['field-110'].label, 'Veteran Status');
  assert.equal(by['field-97'].label, 'Please identify your race');
  const profile = { preferences: { earliestStart: '2027-01-15' } };
  for (const part of ['month', 'day', 'year']) {
    const d = by['field-63-' + part];
    assert.ok(await adapter.write(d, F.resolve(d, profile)), part);
  }
  assert.deepEqual(['month', 'day', 'year'].map((p) => by['field-63-' + p].el.value), ['01', '15', '2027']);
});

test('Rippling (live markup): EEO dropdowns open with a press and pick the profile answer', async () => {
  for (const [eeo, want] of [
    [{ gender: 'Male', race: 'Asian', veteran: 'I am a protected veteran' }, ['Male', 'Asian', 'I identify as one or more of the classifications of a protected veteran']],
    [{ gender: 'decline', race: 'American Indian or Alaska Native', veteran: 'decline' }, ['Choose not to disclose', 'American Indian or Alaskan Native', 'Choose not to disclose']],
  ]) {
    const { adapter } = ripplingLive();
    const by = Object.fromEntries(adapter.collect().map((d) => [d.id, d]));
    const ids = ['field-91', 'field-97', 'field-110'];
    for (const id of ids) assert.ok(await adapter.write(by[id], F.resolve(by[id], { eeo })), id);
    assert.deepEqual(ids.map((id) => adapter.read(by[id])), want);
    // Filled: never chosen again over the answer.
    assert.equal(adapter.available(by['field-91']), false);
  }
});

test('a box that can’t take a draft says why', () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form"><label for="a">Why do you want to work here?</label><textarea id="a"></textarea>' +
      '<label for="b">Describe a project</label><textarea id="b"></textarea></form>'
  );
  const [a, b] = adapter.collect();
  assert.equal(adapter.unavailable(a), '');
  document.getElementById('a').disabled = true;
  assert.equal(adapter.unavailable(a), 'the box is disabled');
  document.getElementById('b').value = 'My own words';
  assert.equal(adapter.unavailable(b), 'the box already has text');
  document.getElementById('b').remove();
  assert.equal(adapter.unavailable(b), 'the box is gone from the page');
});

test('peekOptions reads a list without choosing anything', async () => {
  const { adapter, document } = fixture(
    'generic',
    '<main><form>' +
      '<div class="form-group"><label for="fn">First Name</label><input id="fn" name="fn"></div>' +
      '<div class="form-group"><label for="ln">Last Name</label><input id="ln" name="ln"></div>' +
      '<div class="form-group"><label for="deg">Do you have a CS degree?</label><select id="deg" name="deg"><option value="">Select...</option><option>Yes</option><option>No</option></select></div>' +
      '<button type="submit">Submit application</button></form></main>'
  );
  const deg = adapter.collect().find((d) => d.id === 'deg');
  assert.deepEqual(F.realOptions(await adapter.peekOptions(deg)), ['Yes', 'No']);
  assert.equal(document.getElementById('deg').value, '');
});

test('Workday rows known only by control ids; a dropdown label is the question alone; a GPA written as 3.80 holds 3.8', () => {
  const { adapter, window } = fixture(
    'workday',
    '<div data-automation-id="applyFlowPage">' +
      '<div><h3>Education</h3><div>' +
      '<div data-automation-id="formField-schoolName"><label for="education-4--schoolName">School or University</label><input id="education-4--schoolName" data-uxi-widget-type="selectinput"></div>' +
      '<div data-automation-id="formField-degree"><label for="education-4--degree">Degree</label><button type="button" aria-haspopup="listbox" id="education-4--degree" aria-label="Degree Select One Required">Select One</button></div>' +
      '<div data-automation-id="formField-gradeAverage"><label for="education-4--gradeAverage">Overall Result (GPA)</label><input id="education-4--gradeAverage"></div>' +
      '</div></div>' +
      '<div><h3>Work Experience</h3><div>' +
      '<div><label for="workExperience-1--jobTitle">Job Title</label><input id="workExperience-1--jobTitle" value="Software Engineer"></div>' +
      '<div><label for="workExperience-1--companyName">Company</label><input id="workExperience-1--companyName"></div>' +
      '</div></div>' +
      '<div><label for="skills">Type to Add Skills</label><input id="skills"></div>' +
      '</div>'
  );
  formPolyfill(window);
  const fields = adapter.collect();
  const byId = (id) => fields.find((d) => d.el.id === id);
  const degree = byId('education-4--degree');
  assert.equal(degree.label, 'Degree');
  assert.ok(degree.required, 'the label ended in "Required"');
  assert.equal(degree.row?.section, 'education');
  assert.deepEqual(F.classify(degree), { kind: 'row', field: 'degree' });
  assert.deepEqual(F.classify(byId('education-4--schoolName')), { kind: 'row', field: 'school' });
  const gpa = byId('education-4--gradeAverage');
  assert.deepEqual(F.classify(gpa), { kind: 'row', field: 'gpa' });
  gpa.el.value = '3.80';
  assert.ok(adapter.holds(gpa, ['3.8']));
  assert.equal(adapter.holds(gpa, ['3.9']), false);
  // The job row Workday filled from the resume is your Acme entry (the
  // second one), so its blank Company comes from there.
  const company = byId('workExperience-1--companyName');
  assert.equal(company.row?.section, 'experience');
  const rows = F.matchRows(fields, eduProfile, adapter.read);
  assert.equal(rows.get(company.rowElement), 1);
  // A box outside every row stays out of them.
  assert.equal(byId('skills').row, undefined);
});

// The markup of Workday's "My Experience" page (an NVIDIA tenant, saved
// 2026-12-05), with made-up values: rows tagged "education-44--null", a
// data-fkit-id on every field box too, a hidden value box beside each
// dropdown button, and multiselects that keep picked items as pills.
function workdayMyExperience() {
  const box = (row, name, label, control) =>
    `<div data-automation-id="formField-${name}" data-fkit-id="${row}--${name}"><label for="${row}--${name}"><span>${label}<abbr aria-hidden="true">*</abbr></span></label><div><div>${control}</div><div></div></div></div>`;
  const text = (row, name, value = '') => `<input type="text" id="${row}--${name}" name="${name}" aria-required="true" value="${value}">`;
  const multi = (id, value, picked = []) =>
    `<div data-automation-id="multiSelectContainer" data-uxi-widget-type="multiselect"><div data-automation-id="multiselectInputContainer"><div>` +
    `<input enterkeyhint="search" placeholder="Search" autocomplete="off" data-uxi-widget-type="selectinput" id="${id}" value="${value}">` +
    `<div data-automation-id="promptAriaInstruction" aria-hidden="true">${picked.length} items selected</div></div>` +
    (picked.length
      ? '<div><ul role="listbox" data-automation-id="selectedItemList" aria-label="items selected">' +
        picked
          .map(
            (p) =>
              `<li role="presentation" data-automation-id="menuItem"><div role="option" data-automation-id="selectedItem" aria-label="${p}, press delete to clear value."><p data-automation-id="promptOption">${p}</p></div></li>`
          )
          .join('') +
        '</ul></div>'
      : '') +
    '</div></div>';
  const job = (n, title, company) =>
    `<div role="group" aria-labelledby="Work-Experience-${n}-panel"><h5 id="Work-Experience-${n}-panel">Work Experience ${n}</h5><div data-fkit-id="workExperience-${n}--null">` +
    box(`workExperience-${n}`, 'jobTitle', 'Job Title', text(`workExperience-${n}`, 'jobTitle', title)) +
    box(`workExperience-${n}`, 'companyName', 'Company', text(`workExperience-${n}`, 'companyName', company)) +
    box(
      `workExperience-${n}`,
      'currentlyWorkHere',
      'I currently work here',
      `<input id="workExperience-${n}--currentlyWorkHere" type="checkbox" name="currentlyWorkHere">`
    ) +
    '</div></div>';
  const school = (n, name, degree, field, picked) =>
    `<div role="group" aria-labelledby="Education-${n}-panel"><h5 id="Education-${n}-panel">Education ${n}</h5><div data-fkit-id="education-${n}--null">` +
    box(`education-${n}`, 'schoolName', 'School or University', text(`education-${n}`, 'schoolName', name)) +
    box(
      `education-${n}`,
      'degree',
      'Degree',
      `<div><button aria-haspopup="listbox" type="button" value="" aria-label="Degree ${degree} Required" name="degree" id="education-${n}--degree">${degree}</button><input type="text" class="css-77hcv" value=""></div>`
    ) +
    box(`education-${n}`, 'fieldOfStudy', 'Field of Study', multi(`education-${n}--fieldOfStudy`, field, picked)) +
    box(
      `education-${n}`,
      'gradeAverage',
      'Overall Result (GPA)',
      `<input type="text" id="education-${n}--gradeAverage" name="gradeAverage" value="">`
    ) +
    '</div></div>';
  return fixture(
    'workday',
    '<div data-automation-id="applyFlowMyExpPage">' +
      '<div role="group" aria-labelledby="Work-Experience-section"><h4 id="Work-Experience-section">Work Experience</h4>' +
      job(29, 'Software Engineer', '') +
      job(31, 'Engineer', 'Initech Pune') +
      job(32, 'Barista', 'Coffee Place') +
      '</div><div role="group" aria-labelledby="Education-section"><h4 id="Education-section">Education</h4>' +
      school(44, 'Northeastern University', 'Select One', 'Data Analytics', []) +
      school(45, 'State University', 'Bachelors', '', ['Computer Engineering']) +
      '</div>' +
      '<div data-automation-id="formField-skills" data-fkit-id="skills--skills"><label for="skills--skills">Type to Add Skills</label><div><div>' +
      multi('skills--skills', '', ['Rust', 'Go']) +
      '</div></div></div></div>'
  );
}

test('Workday My Experience (real markup): one row per entry, no hidden Degree box, picked items read as the answer', () => {
  const { adapter, window } = workdayMyExperience();
  formPolyfill(window);
  const fields = adapter.collect();
  const byId = (id) => fields.find((d) => d.el.id === id);
  // Rows: three jobs and two schools, every box in its own entry's row.
  const rowsOf = (section) => new Set(fields.filter((d) => d.row?.section === section).map((d) => d.rowElement)).size;
  assert.equal(rowsOf('experience'), 3);
  assert.equal(rowsOf('education'), 2);
  assert.equal(byId('education-45--gradeAverage').row.index, 1);
  // The dropdown is the question; the hidden value box beside it is not one.
  assert.equal(fields.filter((d) => /degree/i.test(d.label)).length, 2);
  const degree = byId('education-44--degree');
  assert.equal(degree.label, 'Degree');
  assert.ok(degree.required);
  assert.equal(adapter.read(degree), '', '"Select One" is no answer');
  assert.equal(adapter.read(byId('education-45--degree')), 'Bachelors');
  // Field of Study: typed search text is no answer, a picked item is.
  assert.ok(adapter.blank(byId('education-44--fieldOfStudy')));
  assert.equal(adapter.read(byId('education-45--fieldOfStudy')), 'Computer Engineering');
  // Skills Workday already picked: answered, and never an AI question.
  const skills = byId('skills--skills');
  assert.equal(F.classify(skills).kind, 'skills');
  assert.equal(adapter.read(skills), 'Rust, Go');
  // Rows Workday filled from the resume, matched to the profile's entries.
  const profile = {
    experience: [
      { company: 'Acme', title: 'Software Engineer', current: true },
      { company: 'Initech', title: 'Engineer', current: false },
    ],
    education: [
      { school: 'State University', degree: 'B.E.', field: 'Computer Engineering' },
      { school: 'Northeastern University', degree: 'M.S.', field: 'Computer Science', gpa: '3.9' },
    ],
  };
  const rows = F.matchRows(fields, profile, adapter.read);
  const rowOf = (id) => rows.get(byId(id).rowElement);
  assert.equal(rowOf('workExperience-29--companyName'), 0, 'the same title, company left blank');
  assert.equal(rowOf('workExperience-31--companyName'), 1, '"Initech Pune" is Initech');
  assert.equal(rowOf('workExperience-32--companyName'), -1, 'a job not in the profile');
  assert.equal(rowOf('education-44--schoolName'), 1);
  assert.equal(rowOf('education-45--schoolName'), 0);
});

test('Workday Field of Study: typed, searched on Enter, and the matching result picked', async () => {
  const { adapter, document, window } = workdayMyExperience();
  formPolyfill(window);
  // linkedom has no KeyboardEvent: one that carries its key.
  window.KeyboardEvent = class extends window.Event {
    constructor(type, init = {}) {
      super(type, init);
      this.key = init.key;
    }
  };
  const input = document.getElementById('education-44--fieldOfStudy');
  // Workday: Enter shows results in a new listbox; a click adds a pill.
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div role="listbox" data-automation-id="activeListContainer"><div role="option">Computer Engineering</div><div role="option">Computer Science</div></div>'
    );
    for (const option of document.querySelectorAll('[data-automation-id="activeListContainer"] [role="option"]'))
      option.addEventListener('click', () => {
        const container = input.closest('[data-uxi-widget-type="multiselect"]');
        container.insertAdjacentHTML(
          'beforeend',
          `<ul role="listbox" data-automation-id="selectedItemList"><li><div role="option" data-automation-id="selectedItem"><p>${option.textContent}</p></div></li></ul>`
        );
        document.querySelector('[data-automation-id="activeListContainer"]').remove();
        input.value = '';
      });
  });
  const field = adapter.collect().find((d) => d.el === input);
  const values = F.resolve(field, { education: [{ school: 'Northeastern University', field: 'Computer Science' }] });
  assert.ok(await adapter.write(field, values));
  assert.equal(adapter.read(field), 'Computer Science');
  assert.ok(adapter.holds(field, values));
});

// linkedom has no KeyboardEvent: one that carries its key.
function keyEvents(window) {
  if (!window.MouseEvent) window.MouseEvent = window.Event;
  window.KeyboardEvent = class extends window.Event {
    constructor(type, init = {}) {
      super(type, init);
      this.key = init.key;
    }
  };
}

test('Workday: an empty Work Experience section gets its rows from its own Add button', async () => {
  const { adapter, document, window } = fixture(
    'workday',
    '<div data-automation-id="applyFlowMyExpPage">' +
      '<div role="group" aria-labelledby="Work-Experience-section"><h4 id="Work-Experience-section">Work Experience</h4>' +
      '<button data-automation-id="add-button" id="addJob">Add</button></div>' +
      '<div role="group" aria-labelledby="Education-section"><h4 id="Education-section">Education</h4>' +
      '<div role="group" aria-labelledby="Education-1-panel"><div data-fkit-id="education-44--null"><div data-automation-id="formField-schoolName" data-fkit-id="education-44--schoolName">' +
      '<label for="education-44--schoolName">School or University</label><input id="education-44--schoolName"></div></div></div>' +
      '<button data-automation-id="add-button" id="addSchool">Add Another</button></div>' +
      '<div role="group" aria-labelledby="Websites-section"><h4 id="Websites-section">Websites</h4><button data-automation-id="add-button">Add</button></div>' +
      '</div>'
  );
  formPolyfill(window);
  let jobs = 0;
  const add = document.getElementById('addJob');
  add.addEventListener('click', () => {
    jobs++;
    add.insertAdjacentHTML(
      'beforebegin',
      `<div role="group" aria-labelledby="Work-Experience-${jobs}-panel"><div data-fkit-id="workExperience-${jobs}--null">` +
        `<div data-automation-id="formField-companyName" data-fkit-id="workExperience-${jobs}--companyName"><label for="workExperience-${jobs}--companyName">Company</label><input id="workExperience-${jobs}--companyName"></div></div></div>`
    );
    add.textContent = 'Add Another';
  });
  await adapter.expand({
    experience: [{ company: 'Acme' }, { company: 'Initech' }],
    education: [{ school: 'Northeastern University' }],
  });
  assert.equal(jobs, 2, 'two jobs added with the Work Experience button');
  assert.equal(document.querySelectorAll('[data-fkit-id="education-44--null"]').length, 1, 'no school added');
  const companies = adapter.collect().filter((d) => /companyName/.test(d.el.id));
  assert.deepEqual(companies.map((d) => d.row.index), [0, 1]);
});

test('Workday redraws a row: the box now on the page is checked, and a dropdown pick reads the new button', async () => {
  const { adapter, document, window } = workdayMyExperience();
  formPolyfill(window);
  const fields = adapter.collect();
  const school = fields.find((d) => d.el.id === 'education-45--gradeAverage');
  assert.ok(await adapter.write(school, ['3.9']));
  // The page swaps the box for a new one holding the same value.
  school.el.insertAdjacentHTML('afterend', '<input type="text" id="education-45--gradeAverage-new" value="3.9">');
  const fresh = school.el.nextElementSibling;
  school.el.remove();
  fresh.id = 'education-45--gradeAverage';
  assert.ok(adapter.holds(school, ['3.9']), 'the redrawn box holds it');
  // Degree: picking redraws the button; the pick is read from the new one.
  const degree = fields.find((d) => d.el.id === 'education-44--degree');
  degree.el.setAttribute('aria-expanded', 'false');
  degree.el.addEventListener('click', () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<ul role="listbox" id="degrees"><li role="option">Bachelors</li><li role="option">Masters</li></ul>'
    );
    degree.el.setAttribute('aria-expanded', 'true');
    for (const option of document.querySelectorAll('#degrees [role="option"]'))
      option.addEventListener('click', () => {
        const button = document.getElementById('education-44--degree');
        button.insertAdjacentHTML(
          'afterend',
          `<button aria-haspopup="listbox" type="button" aria-label="Degree ${option.textContent} Required" id="education-44--degree">${option.textContent}</button>`
        );
        button.remove();
        document.getElementById('degrees').remove();
      });
  });
  keyEvents(window);
  const values = F.resolve(degree, { education: [{ school: 'Northeastern University', degree: 'M.S.' }] });
  assert.ok(await adapter.write(degree, values));
  assert.equal(document.getElementById('education-44--degree').textContent, 'Masters');
  assert.ok(adapter.holds(degree, values));
});

test('Workday month and year boxes count only what Workday took (aria-valuenow), typed or pressed as keys', async () => {
  const spinBox = (id, part) =>
    `<div data-automation-id="formField-startDate" data-fkit-id="workExperience-1--startDate"><fieldset><legend><label><span>From</span></label></legend>` +
    `<div role="group" data-automation-id="dateInputWrapper"><div aria-hidden="true" data-automation-id="dateSection${part}-display">${part === 'Month' ? 'MM' : 'YYYY'}</div>` +
    `<input role="spinbutton" aria-label="${part}" aria-valuemax="${part === 'Month' ? 12 : 9999}" aria-valuemin="1" aria-valuetext="${part === 'Month' ? 'MM' : 'YYYY'}" id="${id}" data-automation-id="dateSection${part}-input" value=""></div></fieldset></div>`;
  const { adapter, document, window } = fixture(
    'workday',
    '<div data-automation-id="applyFlowMyExpPage"><div role="group" aria-labelledby="Work-Experience-section"><h4 id="Work-Experience-section">Work Experience</h4>' +
      '<div data-fkit-id="workExperience-1--null"><div data-automation-id="formField-companyName"><label for="workExperience-1--companyName">Company</label><input id="workExperience-1--companyName" value="Acme"></div>' +
      spinBox('workExperience-1--startDate-dateSectionMonth-input', 'Month') +
      spinBox('workExperience-1--startDate-dateSectionYear-input', 'Year') +
      '</div></div></div>'
  );
  formPolyfill(window);
  keyEvents(window);
  const month = document.getElementById('workExperience-1--startDate-dateSectionMonth-input');
  const year = document.getElementById('workExperience-1--startDate-dateSectionYear-input');
  // The month takes a typed value; the year only keys.
  month.addEventListener('input', () => month.setAttribute('aria-valuenow', String(Number(month.value))));
  let keys = '';
  year.addEventListener('keydown', (e) => {
    keys += e.key;
    year.setAttribute('aria-valuenow', keys);
  });
  const fields = adapter.collect();
  const box = (el) => fields.find((d) => d.el === el);
  assert.equal(adapter.read(box(month)), '', '"MM" is no value');
  const profile = { experience: [{ company: 'Acme', startDate: '2024-06' }] };
  for (const el of [month, year]) {
    const d = box(el);
    const values = F.resolve(d, profile);
    assert.ok(await adapter.write(d, values), el.id);
    assert.ok(adapter.holds(d, values), el.id);
  }
  assert.equal(month.getAttribute('aria-valuenow'), '6');
  assert.equal(year.getAttribute('aria-valuenow'), '2024');
  // A box Workday ignores is reported as not filled.
  year.remove();
  const ignored = month.cloneNode(true);
  ignored.id = 'workExperience-1--startDate-dateSectionYear-input';
  ignored.setAttribute('aria-label', 'Year');
  ignored.removeAttribute('aria-valuenow');
  month.parentElement.appendChild(ignored);
  const d = adapter.collect().find((x) => x.el === ignored);
  assert.ok(d, 'collected');
  assert.deepEqual(F.classify(d), { kind: 'row', field: 'startDate' });
  assert.equal(adapter.read(d), '');
  assert.equal(await adapter.write(d, F.resolve(d, profile)), false);
  assert.equal(adapter.holds(d, F.resolve(d, profile)), false);
});

test('Field of Study missing from the list: shorter searches, then the closest result, said so', async () => {
  assert.equal(F.closestOption(['Data Science', 'Data Analytics', 'Engineering'], 'Data Analytics Engineering'), 1);
  assert.equal(F.closestOption(['Applied Mathematics', 'Physics'], 'Mathematics'), 0);
  assert.equal(F.closestOption(['Computer Engineering', 'Biology'], 'Computer Science'), 0, 'half the words, one telling');
  assert.equal(F.closestOption(['Political Science', 'Biology'], 'Computer Science'), -1, '"Science" alone is not close');
  assert.equal(F.closestOption(['Information Systems (Suggested)'], 'Management Information Systems'), 0);
  assert.deepEqual(F.searchQueries(F.resolve({ label: 'Field of Study', type: 'text', row: { section: 'education', index: 0 } }, { education: [{ field: 'Data Analytics Engineering' }] })), [
    'Data Analytics Engineering',
    'Data Analytics',
    'Computer Science',
    'Computer Engineering',
  ]);

  const { adapter, document, window } = workdayMyExperience();
  formPolyfill(window);
  keyEvents(window);
  const input = document.getElementById('education-44--fieldOfStudy');
  const searched = [];
  // Workday's search: results for the words it knows, "No Items" otherwise.
  const list = { 'Data Analytics': ['Data Science', 'Data Analytics'], Engineering: ['Computer Engineering'] };
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    searched.push(input.value);
    document.getElementById('results')?.remove();
    const found = list[input.value] || [];
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div role="listbox" id="results">' + (found.length ? found.map((o) => `<div role="option">${o}</div>`).join('') : '<p>No Items.</p>') + '</div>'
    );
    for (const option of document.querySelectorAll('#results [role="option"]'))
      option.addEventListener('click', () => {
        input
          .closest('[data-uxi-widget-type="multiselect"]')
          .insertAdjacentHTML('beforeend', `<ul role="listbox" data-automation-id="selectedItemList"><li><div role="option" data-automation-id="selectedItem"><p>${option.textContent}</p></div></li></ul>`);
        document.getElementById('results').remove();
        input.value = '';
      });
  });
  const field = adapter.collect().find((d) => d.el === input);
  const values = F.resolve(field, { education: [{ school: 'Northeastern University', field: 'Data Analytics Engineering' }] });
  assert.ok(await adapter.write(field, values));
  assert.deepEqual(searched, ['Data Analytics Engineering', 'Data Analytics']);
  assert.equal(adapter.read(field), 'Data Analytics');
  assert.match(values.note, /closest option to your “Data Analytics Engineering”/);
  assert.ok(adapter.holds(field, values));
});

test('Field of Study nothing in the list comes close to: what the list showed is kept for you; your answer takes its closest option', async () => {
  const { adapter, document, window } = workdayMyExperience();
  formPolyfill(window);
  keyEvents(window);
  const input = document.getElementById('education-44--fieldOfStudy');
  const searched = [];
  const hold = (label) => {
    input
      .closest('[data-uxi-widget-type="multiselect"]')
      .insertAdjacentHTML('beforeend', `<ul role="listbox" data-automation-id="selectedItemList"><li><div role="option" data-automation-id="selectedItem"><p>${label}</p></div></li></ul>`);
    document.getElementById('results')?.remove();
    input.value = '';
  };
  // Tempus's: no match shows the whole list from the top; one match is
  // taken by Workday itself on Enter.
  const list = (q) => {
    if (/^computer engineering$/i.test(q)) return ['Computer Engineering'];
    if (/science/i.test(q)) return ['Political Science', 'Biology'];
    return ['Accounting', 'Actuarial Science', 'Advertising'];
  };
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    searched.push(input.value);
    document.getElementById('results')?.remove();
    const found = list(input.value);
    if (found.length === 1) return hold(found[0]);
    document.body.insertAdjacentHTML('beforeend', '<div role="listbox" id="results">' + found.map((o) => `<div role="option">${o}</div>`).join('') + '</div>');
    for (const option of document.querySelectorAll('#results [role="option"]')) option.addEventListener('click', () => hold(option.textContent));
  });
  const field = adapter.collect().find((d) => d.el === input);
  // Your profile's field: nothing close ("Science" alone isn't).
  const values = F.resolve(field, { education: [{ school: 'Northeastern University', field: 'Library Science' }] });
  assert.equal(await adapter.write(field, values), false);
  assert.ok(adapter.blank(field));
  assert.deepEqual(values.seen, ['Political Science'], 'only results with a word of the search; the list from the top is no answer');
  // Your profile's "Computer Engineering Pune": Workday takes its one
  // result for "Computer Engineering" by itself, and that's the closest.
  searched.length = 0;
  const pune = F.resolve(field, { education: [{ school: 'Pune University', field: 'Computer Engineering Pune' }] });
  assert.ok(await adapter.write(field, pune));
  assert.deepEqual(searched, ['Computer Engineering Pune', 'Computer Engineering']);
  assert.equal(adapter.read(field), 'Computer Engineering');
  assert.match(pune.note, /closest option to your “Computer Engineering Pune”/);
  // Your answer on the Queue page is shaped the same way (closest too).
  const mine = F.answerValues(field, 'Comp Engineering (Pune)');
  assert.equal(mine.near.kind, 'field');
  // Anything else is still your answer as you typed it.
  assert.deepEqual([...F.answerValues({ label: 'Desired salary', type: 'text' }, '$150k')], ['$150k']);
});

test('Workday Degree: the button shows the choice; its value is an id (as in Chrome), never the answer', async () => {
  const { adapter, document, window } = workdayMyExperience();
  formPolyfill(window);
  keyEvents(window);
  // Chrome: a <button>'s value is its value attribute.
  const Button = Object.getPrototypeOf(document.createElement('button'));
  const before = Object.getOwnPropertyDescriptor(Button, 'value');
  Object.defineProperty(Button, 'value', {
    configurable: true,
    get() {
      return this.getAttribute('value') || '';
    },
  });
  try {
    const degree = adapter.collect().find((d) => d.el.id === 'education-44--degree');
    degree.el.addEventListener('click', () => {
      document.body.insertAdjacentHTML('beforeend', '<ul role="listbox" id="degrees"><li role="option">Bachelors</li><li role="option">Masters</li></ul>');
      degree.el.setAttribute('aria-expanded', 'true');
      for (const option of document.querySelectorAll('#degrees [role="option"]'))
        option.addEventListener('click', () => {
          degree.el.textContent = option.textContent;
          degree.el.setAttribute('value', '0c40f6bd1d8f10ae2a311f3f76248d7a');
          document.getElementById('degrees').remove();
        });
    });
    const values = F.resolve(degree, { education: [{ school: 'Northeastern University', degree: 'M.S.' }] });
    assert.ok(await adapter.write(degree, values));
    assert.equal(adapter.read(degree), 'Masters');
    assert.ok(adapter.holds(degree, values));
  } finally {
    if (before) Object.defineProperty(Button, 'value', before);
    else delete Button.value;
  }
});

test('see-through boxes: a Workday date spin button is a field, a see-through text box stays a bot trap', () => {
  const { adapter, document, window } = fixture(
    'workday',
    '<div data-automation-id="applyFlowMyExpPage"><div data-fkit-id="workExperience-1--null">' +
      '<div data-automation-id="formField-companyName"><label for="workExperience-1--companyName">Company</label><input id="workExperience-1--companyName"></div>' +
      '<div data-automation-id="formField-startDate"><fieldset><legend><label><span>From</span></label></legend>' +
      '<input role="spinbutton" aria-label="Year" aria-valuemax="9999" aria-valuemin="1" aria-valuetext="YYYY" id="workExperience-1--startDate-dateSectionYear-input" data-automation-id="dateSectionYear-input" data-opacity="0" value=""></fieldset></div>' +
      '<div data-automation-id="formField-trap"><label for="trap">Nickname</label><input id="trap" data-opacity="0"></div>' +
      '</div></div>'
  );
  formPolyfill(window);
  window.getComputedStyle = (el) => ({ display: 'block', visibility: 'visible', opacity: el.getAttribute('data-opacity') ?? '1' });
  const ids = adapter.collect().map((d) => d.el.id);
  assert.ok(ids.includes('workExperience-1--startDate-dateSectionYear-input'), 'the year box is collected');
  assert.ok(!ids.includes('trap'), 'a see-through text box is still a trap');
  assert.ok(document.getElementById('trap'));
});

test('Workday results drawn as promptOptions outside any listbox are found and pressed', async () => {
  const { adapter, document, window } = workdayMyExperience();
  formPolyfill(window);
  keyEvents(window);
  const input = document.getElementById('education-44--fieldOfStudy');
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || document.getElementById('results')) return;
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div id="results" data-automation-id="activeListContainer">' +
        ['Computer Engineering', 'Computer Science']
          .map((o) => `<div data-automation-id="promptLeafNode"><div data-automation-id="promptOption" data-automation-label="${o}">${o}</div></div>`)
          .join('') +
        '</div>'
    );
    for (const leaf of document.querySelectorAll('#results [data-automation-id="promptLeafNode"]'))
      leaf.addEventListener('click', () => {
        input
          .closest('[data-uxi-widget-type="multiselect"]')
          .insertAdjacentHTML('beforeend', `<ul role="listbox" data-automation-id="selectedItemList"><li><div role="option" data-automation-id="selectedItem"><p>${leaf.textContent}</p></div></li></ul>`);
        document.getElementById('results').remove();
        input.value = '';
      });
  });
  const field = adapter.collect().find((d) => d.el === input);
  const values = F.resolve(field, { education: [{ school: 'Northeastern University', field: 'Computer Science' }] });
  assert.ok(await adapter.write(field, values));
  assert.equal(adapter.read(field), 'Computer Science');
});

test('any list without your answer: closest field, related field, same degree level, then "Other"', () => {
  const values = (field, entry) =>
    F.resolve({ label: field, type: 'select', options: [], members: [], row: { section: 'education', index: 0 } }, { education: [entry] });
  const field = values('Field of Study', { field: 'Data Analytics Engineering' });
  const choose = (labels, v) => {
    const { index, how } = F.listPick(labels, v);
    return index < 0 ? null : [labels[index], how];
  };
  // Most of its words beat a related field.
  assert.deepEqual(choose(['Computer Science', 'Data Analytics', 'Biology'], field), ['Data Analytics', 'closest']);
  // No Data Analytics: Computer Science, else Computer Engineering (related).
  assert.deepEqual(choose(['Biology', 'Computer Engineering', 'Computer Science', 'Engineering'], field), ['Computer Science', 'closest']);
  assert.deepEqual(choose(['Biology', 'Computer Engineering', 'Engineering'], field), ['Computer Engineering', 'closest']);
  // Another site's wording of a related field.
  assert.deepEqual(choose(['History', 'Computer and Information Sciences'], field), ['Computer and Information Sciences', 'closest']);
  // Nothing related: "Other", never a stranger.
  assert.deepEqual(choose(['History', 'Political Science', 'Other (please specify)'], field), ['Other (please specify)', 'other']);
  assert.equal(choose(['History', 'Political Science'], field), null);
  // Degrees: the same level in the list's own words.
  const ms = values('Degree', { degree: 'M.S.' });
  assert.deepEqual(choose(['Undergraduate', 'Graduate', 'Doctorate'], ms), ['Graduate', 'closest']);
  assert.deepEqual(choose(['High School Graduate', 'Masters / Graduate', 'Bachelors'], ms), ['Masters / Graduate', 'closest']);
  assert.deepEqual(choose(['Undergraduate', 'Graduate'], values('Degree', { degree: 'B.E.' })), ['Undergraduate', 'closest']);
  // Schools: yours or "Other", never another school.
  const school = values('School', { school: 'Savitribai Phule Pune University' });
  assert.deepEqual(choose(['Pune Institute of Technology', 'Other'], school), ['Other', 'other']);
  assert.equal(choose(['Pune Institute of Technology'], school), null);
  // Your own answer is always first.
  assert.deepEqual(choose(['Other', 'Data Analytics Engineering'], field), ['Data Analytics Engineering', 'exact']);
  assert.match(F.nearNote(field, 'Computer Science', 'closest'), /closest option to your “Data Analytics Engineering”/);
  assert.match(F.nearNote(school, 'Other', 'other'), /isn’t in the list: chose “Other”/);
});

test('the closest option works in a plain <select>, a radio group and a dropdown menu alike', async () => {
  const { adapter, document, window } = fixture(
    'greenhouse',
    '<form id="application-form">' +
      '<div class="field-wrapper"><label for="discipline">Discipline</label><select id="discipline"><option value="">Select...</option><option value="1">Biology</option><option value="2">Computer Science</option><option value="3">History</option></select></div>' +
      '<fieldset class="field-wrapper"><legend>Degree</legend><label><input type="radio" name="deg" value="u">Undergraduate</label><label><input type="radio" name="deg" value="g">Graduate</label></fieldset>' +
      '<div class="field-wrapper"><label for="major">Major</label><button type="button" aria-haspopup="listbox" id="major" aria-expanded="false">Select...</button><ul role="listbox" id="majors" hidden><li role="option">History</li><li role="option">Computer Engineering</li></ul></div>' +
      '</form>'
  );
  formPolyfill(window);
  keyEvents(window);
  const major = document.getElementById('major');
  const list = document.getElementById('majors');
  major.setAttribute('aria-controls', 'majors');
  major.addEventListener('click', () => {
    list.removeAttribute('hidden');
    major.setAttribute('aria-expanded', 'true');
  });
  for (const option of list.querySelectorAll('[role="option"]'))
    option.addEventListener('click', () => {
      major.textContent = option.textContent;
      list.setAttribute('hidden', '');
      major.setAttribute('aria-expanded', 'false');
    });
  // linkedom doesn't tick a clicked radio: the browser would.
  for (const radio of document.querySelectorAll('input[name="deg"]'))
    radio.addEventListener('click', () => {
      for (const other of document.querySelectorAll('input[name="deg"]')) other.checked = other === radio;
    });
  const profile = { education: [{ school: 'Northeastern University', degree: 'M.S.', field: 'Data Analytics Engineering' }] };
  const fields = adapter.collect();
  const by = (label) => fields.find((d) => F.clean(d.label).startsWith(label));
  for (const [label, want] of [
    ['Discipline', 'Computer Science'],
    ['Degree', 'Graduate'],
    ['Major', 'Computer Engineering'],
  ]) {
    const d = by(label);
    assert.ok(d, label);
    const values = F.resolve(d, profile);
    assert.ok(await adapter.write(d, values), label);
    assert.equal(F.clean(adapter.read(d)), want, label);
    assert.match(values.note, /closest option/, label);
    assert.ok(adapter.holds(d, values), label);
  }
});

test('a search list without your field searches related fields, and takes a weaker result only last', async () => {
  const { adapter, document, window } = workdayMyExperience();
  formPolyfill(window);
  keyEvents(window);
  const input = document.getElementById('education-44--fieldOfStudy');
  const searched = [];
  // This site has no Data Analytics: "Data Analytics" finds Business
  // Analytics (a weaker match); "Computer Science" finds itself.
  const list = { 'Data Analytics': ['Business Analytics'], 'Computer Science': ['Computer Science', 'Computer Science Education'] };
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    searched.push(input.value);
    document.getElementById('results')?.remove();
    const found = list[input.value] || [];
    document.body.insertAdjacentHTML('beforeend', '<div role="listbox" id="results">' + found.map((o) => `<div role="option">${o}</div>`).join('') + '</div>');
    for (const option of document.querySelectorAll('#results [role="option"]'))
      option.addEventListener('click', () => {
        input
          .closest('[data-uxi-widget-type="multiselect"]')
          .insertAdjacentHTML('beforeend', `<ul role="listbox" data-automation-id="selectedItemList"><li><div role="option" data-automation-id="selectedItem"><p>${option.textContent}</p></div></li></ul>`);
        document.getElementById('results').remove();
        input.value = '';
      });
  });
  const field = adapter.collect().find((d) => d.el === input);
  const values = F.resolve(field, { education: [{ school: 'Northeastern University', field: 'Data Analytics Engineering' }] });
  assert.ok(await adapter.write(field, values));
  assert.deepEqual(searched, ['Data Analytics Engineering', 'Data Analytics', 'Computer Science']);
  assert.equal(adapter.read(field), 'Computer Science');
  assert.match(values.note, /closest option/);
});

test('Workday "How Did You Hear About Us?": searched, and the one result that names your answer picked', async () => {
  const { adapter, document, window } = fixture(
    'workday',
    '<div data-automation-id="applyFlowPage"><div data-automation-id="formField-source"><label for="source--source"><span>How Did You Hear About Us?<abbr>*</abbr></span></label>' +
      '<div data-automation-id="multiSelectContainer" data-uxi-widget-type="multiselect"><div data-automation-id="multiselectInputContainer">' +
      '<input enterkeyhint="search" placeholder="Search" autocomplete="off" data-uxi-widget-type="selectinput" id="source--source">' +
      '</div></div></div></div>'
  );
  formPolyfill(window);
  window.KeyboardEvent = class extends window.Event {
    constructor(type, init = {}) {
      super(type, init);
      this.key = init.key;
    }
  };
  const input = document.getElementById('source--source');
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div role="listbox" data-automation-id="activeListContainer"><div role="option">Job Board - LinkedIn</div><div role="option">Company Website</div></div>'
    );
    for (const option of document.querySelectorAll('[data-automation-id="activeListContainer"] [role="option"]'))
      option.addEventListener('click', () => {
        input
          .closest('[data-uxi-widget-type="multiselect"]')
          .insertAdjacentHTML(
            'beforeend',
            `<ul role="listbox" data-automation-id="selectedItemList"><li><div role="option" data-automation-id="selectedItem"><p>${option.textContent}</p></div></li></ul>`
          );
        document.querySelector('[data-automation-id="activeListContainer"]').remove();
        input.value = '';
      });
  });
  const field = adapter.collect().find((d) => d.el === input);
  const values = F.resolve(field, { misc: { howDidYouHear: 'LinkedIn' } });
  assert.ok(await adapter.write(field, values));
  assert.equal(adapter.read(field), 'Job Board - LinkedIn');
  assert.ok(adapter.holds(field, values));
});

// A Workday search picker as it is on a live form (Vanguard's "How Did You
// Hear About Us?", inspected Dec 2026): a press on the box opens a list in a
// popup; each row is a "menuItem" whose inner "promptLeafNode" takes a press
// (the row itself doesn't); a category (side arrow, no radio) opens its own
// choices under a Back arrow; only 14 rows are drawn until the list is
// scrolled; a press on a chosen row un-chooses it; Enter searches (results
// may name one choice twice, from two categories); Escape does nothing, and
// only a press elsewhere on the page closes the list.
function liveWorkdayPicker({ tree, picked = [], searchable = true, enterTakesLone = false }) {
  const { adapter, document, window } = fixture(
    'workday',
    '<div data-automation-id="applyFlowPage"><h2>My Information</h2><div data-automation-id="formField-source"><label for="source--source"><span>How Did You Hear About Us?<abbr aria-hidden="true">*</abbr></span></label>' +
      '<div data-automation-id="multiSelectContainer" data-uxi-widget-type="multiselect"><div data-automation-id="multiselectInputContainer"><div>' +
      '<input enterkeyhint="search" placeholder="Search" aria-required="true" autocomplete="off" data-uxi-widget-type="selectinput" id="source--source" value="">' +
      '</div></div><div data-pills></div></div></div></div>'
  );
  formPolyfill(window);
  keyEvents(window);
  const input = document.getElementById('source--source');
  const state = { open: false, level: null, rows: [], scrollTop: 0, presses: [], picked: [...picked] };
  const ROW = 32,
    DRAWN = 14;
  const pills = () => {
    document.querySelector('[data-pills]').innerHTML = state.picked.length
      ? '<ul role="listbox" data-automation-id="selectedItemList">' +
        state.picked
          .map((l) => `<li role="presentation" data-automation-id="menuItem"><div role="option" data-automation-id="selectedItem"><p data-automation-id="promptOption" data-automation-label="${l}">${l}</p></div></li>`)
          .join('') +
        '</ul>'
      : '';
  };
  const levelRows = (level) =>
    level === null
      ? Object.keys(tree).map((k) => ({ label: k, category: Array.isArray(tree[k]) }))
      : tree[level].map((l) => ({ label: l, category: false, path: level }));
  let box = null;
  const draw = () => {
    if (!state.open) {
      document.querySelector('[data-automation-id="responsiveMonikerPrompt"]')?.remove();
      box = null;
      return;
    }
    let popup = document.querySelector('[data-automation-id="responsiveMonikerPrompt"]');
    if (!popup) {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div data-automation-id="responsiveMonikerPrompt"><div data-automation-id="multiSelectHeader"></div><div role="listbox" data-automation-id="activeListContainer"><div role="presentation"></div></div></div>'
      );
      popup = document.querySelector('[data-automation-id="responsiveMonikerPrompt"]');
      box = popup.querySelector('[data-automation-id="activeListContainer"]');
      // The list draws the rows in view; scrolling draws others.
      Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => DRAWN * ROW });
      Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => Math.max(DRAWN, state.rows.length) * ROW });
      Object.defineProperty(box, 'scrollTop', {
        configurable: true,
        get: () => state.scrollTop,
        set: (v) => (state.scrollTop = Math.max(0, Math.min(v, Math.max(0, state.rows.length - DRAWN) * ROW))),
      });
      box.addEventListener('scroll', () => draw());
    }
    popup.querySelector('[data-automation-id="multiSelectHeader"]').innerHTML =
      typeof state.level === 'string' && tree[state.level] ? `<span data-automation-id="backButton"></span><span data-automation-id="promptTitle">${state.level}</span>` : '';
    const first = Math.floor(state.scrollTop / ROW);
    box.firstElementChild.innerHTML = state.rows
      .slice(first, first + DRAWN)
      .map((r, i) => {
        const on = !r.category && state.picked.includes(r.label);
        return (
          `<div role="option" data-automation-id="menuItem" data-row="${first + i}" aria-label="${r.label} ${on ? 'checked' : 'not checked'}">` +
          `<div data-automation-id="promptLeafNode" data-automation-checked="${on ? 'Checked' : 'Not Checked'}" data-uxi-multiselectlistitem-hassidecharm="${r.category}" data-uxi-multiselectlistitem-isselected="${on}">` +
          (r.category ? '' : '<div data-automation-id="radioBtn"></div>') +
          `<div data-automation-id="promptOption" data-automation-label="${r.label}">${r.label}</div></div></div>`
        );
      })
      .join('');
  };
  const show = (level, rows) => {
    state.open = true;
    state.level = level;
    state.rows = rows;
    state.scrollTop = 0;
    draw();
  };
  input.addEventListener('click', () => state.open || show(null, levelRows(null)));
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !searchable || !input.value) return;
    const q = input.value.toLowerCase();
    const found = Object.entries(tree).flatMap(([k, v]) => {
      if (Array.isArray(v)) return v.filter((l) => l.toLowerCase().includes(q)).map((l) => ({ label: l, category: false, path: k }));
      return k.toLowerCase().includes(q) ? [{ label: k, category: false }] : [];
    });
    show('§search', found);
    // Workday on Enter, with one result: takes it by itself (Vanguard's Skills).
    if (enterTakesLone && found.length === 1) {
      state.picked = [found[0].label];
      pills();
      draw();
    }
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-automation-id="backButton"]')) return show(null, levelRows(null));
    const leaf = e.target.closest?.('[data-automation-id="promptLeafNode"]');
    if (!leaf || !state.open) return;
    const row = state.rows[Number(leaf.parentElement.getAttribute('data-row'))];
    state.presses.push(row.path ? row.path + ' > ' + row.label : row.label);
    if (row.category) return show(row.label, levelRows(row.label));
    // One answer (radio): a press chooses it, or un-chooses it if chosen.
    state.picked = state.picked.includes(row.label) ? [] : [row.label];
    pills();
    draw();
  });
  document.addEventListener('mousedown', (e) => {
    if (e.target === input || e.target.closest?.('[data-automation-id="responsiveMonikerPrompt"]')) return;
    state.open = false;
    draw();
  });
  pills();
  const field = adapter.collect().find((d) => d.el === input);
  return { adapter, document, window, input, field, state, popup: () => document.querySelector('[data-automation-id="responsiveMonikerPrompt"]') };
}
const JOB_BOARDS = ['12twenty', 'AboveBoard', 'Brokerhunter.com', 'CFA Institute', 'CFP Board', 'Entelo', 'Glassdoor', 'Hackajob', 'Handshake', 'Indeed', 'LinkedIn', 'Naukri', 'Other', 'RecruitMilitary', 'Simply Hired', 'The Muse'];
const VANGUARD_SOURCES = { 'Job Board': JOB_BOARDS, 'Social Media': ['Facebook', 'LinkedIn'], 'Company Website': null };

test('Gem (live, Retool): a form of plain <div>s is found; unnamed Yes/No radios are one question; its drop box is the resume; links in text areas', async () => {
  const text = (label, i) =>
    `<div class="flex-30"><span class="bodyImportant-47">${label}<span class="requiredAsterisk-76"> *</span></span><div class="textField-77"><div class="inputWrapper-80"><div><input class="input-84 input-d${i}-90" type="text" value=""></div></div></div></div>`;
  const { adapter, document, window } = fixture(
    'generic',
    '<div id="content"><div class="jobPostingContent-15"><h1>Software Engineer</h1><div class="formContainer-25"><div class="form-38">' +
      text('First name', 0) + text('Last name', 1) + text('Email', 2) +
      '<div class="flex-30"><span class="bodyImportant-47">Resume<span> *</span></span><div><div><div class="container-105" role="presentation" tabindex="0"><input accept="application/pdf,.pdf" tabindex="-1" type="file"><div><span>Click to upload or drag and drop here</span></div></div></div></div></div>' +
      '<div class="flex-30"><div class="flex-30"><span class="bodyImportant-47">Are you willing to work hybrid (3-days a week) in our San Francisco office?<span> *</span></span></div><div><div class="flex-30"><div class="flex-30">' +
      '<div><input class="radioInput-112" id="hy-yes" type="radio"><label for="hy-yes"><span></span><div>Yes</div></label><div class="helpTextContainer-122"></div></div>' +
      '<div><input class="radioInput-112" id="hy-no" type="radio"><label for="hy-no"><span></span><div>No</div></label><div class="helpTextContainer-122"></div></div>' +
      '</div></div></div></div>' +
      '<div class="flex-30"><div class="flex-30"><span class="bodyImportant-47">Github URL</span></div><div class="textareaField-123"><div class="growWrap-124"><textarea class="textarea-125"></textarea></div></div></div>' +
      '</div></div></div></div>'
  );
  formPolyfill(window);
  for (const r of document.querySelectorAll('input[type=radio]'))
    r.click = function () {
      for (const o of document.querySelectorAll('input[type=radio]')) o.checked = o === this;
    };
  const fields = adapter.collect();
  assert.deepEqual(
    fields.map((d) => [d.label, d.type]),
    [
      ['First name *', 'text'],
      ['Last name *', 'text'],
      ['Email *', 'text'],
      ['Resume *', 'file'],
      ['Are you willing to work hybrid (3-days a week) in our San Francisco office? *', 'radio'],
      ['Github URL', 'textarea'],
    ]
  );
  const [, , , resume, hybrid, github] = fields;
  assert.equal(F.classify(resume).kind, 'resume');
  assert.deepEqual(hybrid.options, ['Yes', 'No']);
  assert.equal(F.classify(hybrid).kind, 'office');
  assert.deepEqual(F.classify(github), { kind: 'profile', path: 'links.github' });
  assert.equal(await adapter.write(hybrid, F.resolve(hybrid, { preferences: { inOffice: true, workMode: 'hybrid' } })), true);
  assert.equal(document.getElementById('hy-yes').checked, true);
});

test('Workable (live, Mindex): a drawn radio that takes its answer from its hidden input; the resume named by its title, not its button', async () => {
  const choice = (id, value, shown) =>
    `<div data-ui="option" aria-labelledby="q_label radio_label_${id}" id="wrapper_${id}" role="radio" aria-checked="false" tabindex="0"><label><input aria-required="true" required="" id="${id}" tabindex="-1" aria-hidden="true" type="radio" name="QA_12725707" value="${value}"><div><div><span id="radio_label_${id}">${shown}</span></div></div></label></div>`;
  const { adapter, document, window } = fixture(
    'generic',
    '<form><input name="firstname" aria-labelledby="fn_label"><span id="fn_label">First name</span><input name="lastname" aria-label="Last name">' +
      '<div><div><span><strong>*</strong></span><span><span id="q_label"><strong>Are you legally authorized to work in the United States?</strong></span></span></div>' +
      '<div><fieldset role="radiogroup" aria-labelledby="q_label">' + choice('yes1', 'true', 'YES') + choice('no1', 'false', 'NO') + '</fieldset></div></div>' +
      '<div><div><span><strong>*</strong></span><span><span id="res_label"><strong>Resume</strong></span></span></div><div data-role="dropzone"><div><div data-role="preview"><label for="input_files_input_z"></label></div></div>' +
      '<div><label tabindex="0" role="button" for="input_files_input_z" id="description_input_z">Choose file</label> <span>or drag and drop here</span></div>' +
      '<input data-ui="resume" tabindex="-1" id="input_files_input_z" type="file" aria-labelledby="res_label description_input_z" required=""></div></div>' +
      '</form>'
  );
  formPolyfill(window);
  // Workable's React reads the hidden input; a press on the drawn box does nothing.
  for (const r of document.querySelectorAll('input[type=radio]'))
    r.click = function () {
      for (const o of document.querySelectorAll('input[type=radio]')) {
        o.checked = o === this;
        o.closest('[role=radio]').setAttribute('aria-checked', String(o === this));
      }
    };
  const fields = adapter.collect();
  const auth = fields.find((d) => d.type === 'radio');
  assert.equal(auth.label, 'Are you legally authorized to work in the United States?');
  assert.equal(await adapter.write(auth, F.resolve(auth, { workAuth: { authorizedUS: true } })), true);
  assert.equal(document.getElementById('yes1').checked, true);
  const resume = fields.find((d) => d.type === 'file');
  assert.equal(resume.label, 'Resume');
  assert.equal(F.classify(resume).kind, 'resume');
});

test('BambooHR (live, Billigence): its resume box named by the text above it; "dd/mm/yyyy" is a whole date, typed that way', async () => {
  const { adapter, document } = fixture(
    'generic',
    '<form><label for="firstName">First Name<span> *</span></label><input id="firstName" name="firstName" type="text"><label for="lastName">Last Name<span> *</span></label><input id="lastName" name="lastName" type="text">' +
      '<div data-fabric-component="Flex"><p data-fabric-component="BodyText">Resume*</p><div data-fabric-component="FileUpload"><div data-fabric-component="FileUploadInput"><div data-fabric-component="FileUploadToggle"><div data-fabric-component="Flex">' +
      '<button tabindex="0" type="button" data-fabric-component="Button"><span></span><span>Choose File*</span></button><div data-fabric-component="Flex"><p data-fabric-component="BodyText">No file selected</p></div></div></div>' +
      '<input accept=".pdf,.doc,.docx" aria-invalid="false" aria-label="file-input" required="" tabindex="-1" type="file"></div><input name="resumeFileId" type="hidden" value=""></div></div>' +
      '<div data-fabric-component="DatePicker"><div><div data-fabric-component="TextField InputWrapper"><div><label for="FabricTextField-52">Date Available</label></div><div><div><input id="FabricTextField-52" placeholder="dd/mm/yyyy" type="text" value=""><div><button aria-label="Pick a date." type="button"></button></div></div></div></div></div></div>' +
      '</form>'
  );
  const fields = adapter.collect();
  const resume = fields.find((d) => d.type === 'file');
  assert.equal(resume.label, 'Resume*');
  assert.equal(F.classify(resume).kind, 'resume');
  const date = fields.find((d) => d.label === 'Date Available');
  assert.equal(date.datePart, '');
  const values = F.resolve(date, { preferences: { earliestStart: '2027-01-15' } });
  assert.deepEqual([...values], ['15/01/2027']);
  assert.equal(await adapter.write(date, values), true);
  assert.equal(document.getElementById('FabricTextField-52').value, '15/01/2027');
});

test('Pinpoint (live, Confluence): an older react-select, named past what it shows and its small-screen <select>, opened from the keyboard, its options named by class', async () => {
  const { adapter, document, window } = fixture(
    'generic',
    '<form><div><label for="fn">First name</label><input id="fn"></div><div><label for="ln">Last name</label><input id="ln"></div><div><label for="em">Email</label><input id="em" type="email"></div>' +
      '<div class="col-1-1"><label class="external-form__label external-form__label--required">State</label><div class="react-select css-b62m3t-container">' +
      '<div class="react-select__control"><div class="react-select__value-container"><div class="react-select__placeholder" id="react-select-3-placeholder">State</div>' +
      '<div class="react-select__input-container"><input class="react-select__input" id="application_form[application][town]" type="text" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" role="combobox" aria-describedby="react-select-3-placeholder" value=""></div></div>' +
      '<div class="react-select__indicators"></div></div><input name="application_form[application][town]" type="hidden" value=""></div>' +
      '<select class="hide-at-sm-block" id="application_form[application][town]" hidden><option value="blank">Select...</option><option value="MA">Massachusetts</option></select></div>' +
      '</form>'
  );
  keyEvents(window);
  const input = document.querySelector('.react-select__input');
  // Opens on ArrowDown only (a press does nothing), like Pinpoint's.
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' || document.getElementById('react-select-3-listbox')) return;
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'react-select-3-listbox');
    const menu = document.createElement('div');
    menu.className = 'react-select__menu';
    menu.id = 'react-select-3-listbox';
    menu.innerHTML =
      '<div class="react-select__menu-list"><div class="react-select__option" id="react-select-3-option-0">Alaska</div><div class="react-select__option" id="react-select-3-option-1">Massachusetts</div><div class="react-select__option" id="react-select-3-option-2">Michigan</div></div>';
    for (const o of menu.querySelectorAll('.react-select__option'))
      o.addEventListener('click', () => {
        document.querySelector('.react-select__placeholder').outerHTML = `<div class="react-select__single-value">${o.textContent}</div>`;
        menu.remove();
        input.setAttribute('aria-expanded', 'false');
      });
    input.closest('.react-select').appendChild(menu);
  });
  const state = adapter.collect().find((d) => d.type === 'combo');
  assert.equal(state.label, 'State');
  assert.deepEqual(F.classify(state), { kind: 'profile', path: 'address.state' });
  assert.equal(await adapter.write(state, F.resolve(state, { address: { state: 'Massachusetts' } })), true);
  assert.equal(adapter.read(state), 'Massachusetts');
});

test('Recruitee (live, Addepto): a phone code named without the country it shows; its list, drawn a few at a time, scrolled to yours', async () => {
  const countries = ['Afghanistan', 'Brazil', 'Canada', 'Denmark', 'France', 'Germany', 'India', 'Japan', 'Kenya', 'Mexico', 'Norway', 'Poland', 'Spain', 'Turkey', 'United Kingdom', 'United States', 'Vietnam'];
  const { adapter, document, window } = fixture(
    'generic',
    '<form id="offer-application-form"><label for="nm">Full name</label><input id="nm" name="candidate.name"><label for="em">Email address</label><input id="em" type="email" name="candidate.email">' +
      '<div><label for="tel">Phone number</label><div><div><button type="button" aria-controls="cc-menu" aria-expanded="false" aria-haspopup="listbox" id="country-select-input-candidate.phone" role="combobox" aria-label="Select country calling code: "><span></span></button>' +
      '<div aria-expanded="false" id="cc-menu" role="listbox"><div class="scroller"><ul></ul></div></div></div><input type="tel" name="candidate.phone" id="tel" value=""></div></div></form>'
  );
  window.KeyboardEvent = window.Event;
  const button = document.querySelector('button');
  const scroller = document.querySelector('.scroller');
  let top = 0;
  // A virtual list: 3 rows of 40px shown, 680px in all.
  Object.defineProperty(scroller, 'clientHeight', { get: () => 120 });
  Object.defineProperty(scroller, 'scrollHeight', { get: () => countries.length * 40 });
  Object.defineProperty(scroller, 'scrollTop', { get: () => top, set: (v) => (top = Math.max(0, Math.min(v, countries.length * 40 - 120))) });
  const draw = () => {
    const first = Math.floor(top / 40);
    scroller.querySelector('ul').innerHTML = countries
      .slice(first, first + 3)
      .map((c) => `<li><div role="option" aria-label="${c}"><div>${c}</div></div></li>`)
      .join('');
    for (const o of scroller.querySelectorAll('[role=option]'))
      o.addEventListener('click', () => {
        button.querySelector('span').textContent = o.getAttribute('aria-label');
        button.setAttribute('aria-label', 'Select country calling code: ' + o.getAttribute('aria-label'));
        button.setAttribute('aria-expanded', 'false');
      });
  };
  scroller.addEventListener('scroll', draw);
  button.addEventListener('click', () => {
    button.setAttribute('aria-expanded', 'true');
    top = 11 * 40; // opens around Poland
    draw();
  });
  const code = adapter.collect().find((d) => d.el === button);
  assert.equal(code.label, 'Phone country code');
  const values = F.resolve(code, { contact: { phone: '+1 617 555 0123' }, address: { country: 'United States' } });
  assert.equal(await adapter.write(code, values), true);
  assert.equal(button.textContent, 'United States');
});

test('SmartRecruiters (live, AbbVie): a City search picked by the whole place, from <spl-select-option> rows', async () => {
  const { adapter, document, window } = fixture(
    'generic',
    '<main><label for="fn">First name</label><input id="fn"><label for="ln">Last name</label><input id="ln"><label for="em">Email</label><input id="em" type="email">' +
      '<label for="city">City</label><input id="city" type="text" role="combobox" aria-autocomplete="list" aria-controls="menu-city" aria-expanded="false" aria-haspopup="listbox">' +
      '<div id="menu-city" role="listbox"></div></main>'
  );
  const city = document.getElementById('city');
  const menu = document.getElementById('menu-city');
  city.addEventListener('input', () => {
    if (!city.value) return (menu.innerHTML = '');
    menu.innerHTML = ['Boston, NY, US', 'Boston, MA, US', 'Boston, ENG, GB']
      .map((p) => `<spl-select-option value="${p}"><div><spl-truncate title="${p}">${p}</spl-truncate></div></spl-select-option>`)
      .join('');
    for (const o of menu.children)
      o.addEventListener('click', () => {
        city.value = o.getAttribute('value');
        menu.innerHTML = '';
      });
  });
  const d = adapter.collect().find((f) => f.el === city);
  const values = F.resolve(d, { address: { city: 'Boston', state: 'Massachusetts', country: 'United States' } });
  assert.deepEqual([...values], ['Boston']);
  assert.equal(await adapter.write(d, values), true);
  assert.equal(city.value, 'Boston, MA, US');
  void window;
});

test('Lever location (live, Spotify): searched on a key press, a place picked from its rows, and kept after the box loses focus', async () => {
  const { adapter, document, window } = fixture(
    'lever',
    '<form id="application-form"><ul><li class="application-question" data-qa="structured-contact-location-question"><label><div class="application-label">Current location <span class="required">✱</span></div>' +
      '<div class="application-field"><input class="location-input" data-qa="location-input" id="location-input" type="text" maxlength="100" name="location" required="">' +
      '<input id="selected-location" type="hidden" name="selectedLocation">' +
      '<div class="dropdown-container"><div class="dropdown-results"></div></div></div></label></li></ul></form>'
  );
  window.KeyboardEvent = window.Event;
  window.MouseEvent = window.MouseEvent || window.Event;
  // Lever's own script (retrieveLocations.js): a key press searches; a press
  // on a row takes it; leaving the box with the list open empties it.
  const input = document.getElementById('location-input');
  const hidden = document.getElementById('selected-location');
  const results = document.querySelector('.dropdown-results');
  const searches = [];
  input.addEventListener('keydown', () => {
    searches.push(input.value);
    setTimeout(() => {
      results.innerHTML =
        '<div class="dropdown-location" id="location-0">Boston, MA, USA</div><div class="dropdown-location" id="location-1">Boston, Lincolnshire, United Kingdom</div>';
    }, 30);
  });
  document.addEventListener('mousedown', (e) => {
    const row = e.target.closest?.('.dropdown-location');
    if (!row) return;
    input.value = row.textContent;
    hidden.value = JSON.stringify({ name: row.textContent });
    results.innerHTML = '';
  });
  input.addEventListener('blur', () => {
    if (results.children.length) input.value = hidden.value = '';
  });
  const [d] = adapter.collect();
  const values = F.resolve(d, { address: { city: 'Boston', state: 'Massachusetts', country: 'United States' } });
  assert.equal(await adapter.write(d, values), true);
  assert.deepEqual(searches, ['Boston']);
  assert.equal(input.value, 'Boston, MA, USA');
  assert.equal(JSON.parse(hidden.value).name, 'Boston, MA, USA');
  void window;
});

test('select2 over a hidden <select> (live, Spotify on Lever): the <select> is the field, picked by its own option', async () => {
  const { adapter, document, window } = fixture(
    'lever',
    '<form id="application-form"><ul><li class="application-question custom-question"><div><div class="application-label full-width university"><div class="text">What University do you attend?<span class="required">✱</span></div></div>' +
      '<div class="application-field full-width required-field"><div class="application-university">' +
      '<select data-qa="university-dropdown" name="cards[0bb3][field2]" id="university-picker-0bb3-2" required="" tabindex="-1" class="select2-hidden-accessible" aria-hidden="true">' +
      '<option value="">if you do not see your university listed, please select ‘other’</option><option value="Boston University">Boston University</option><option value="Northeastern University">Northeastern University</option><option value="Other">Other</option></select>' +
      '<span class="select2 select2-container select2-container--default"><span class="selection"><span class="select2-selection select2-selection--single" role="combobox" aria-autocomplete="list" aria-haspopup="true" aria-expanded="false" tabindex="0" aria-labelledby="select2-u-container">' +
      '<span class="select2-selection__rendered" id="select2-u-container"><span class="select2-selection__placeholder">if you do not see your university listed, please select ‘other’</span></span></span></span></span>' +
      '</div></div></div></li></ul></form>'
  );
  formPolyfill(window);
  const fields = adapter.collect();
  assert.equal(fields.length, 1, 'the drawn box is not a second field');
  const [d] = fields;
  assert.equal(d.type, 'select');
  assert.equal(d.label, 'What University do you attend?✱');
  assert.ok(d.anchor.classList.contains('select2-container'));
  const values = F.resolve(d, { education: [{ school: 'Northeastern University', degree: 'M.S.', endDate: '2026-05' }] });
  assert.equal(await adapter.write(d, values), true);
  assert.equal(document.querySelector('select').value, 'Northeastern University');
});

test('Ashby "select all that apply" (live, Notion): one question named by its title; your profile\'s answer ticks its box', async () => {
  const box = (i, name) =>
    `<div class="ashby-application-form-input-checkbox-group-option"><span class="ashby-application-form-input-checkbox-group-option-checkbox"><input type="checkbox" id="q-${i}" name="${name}"></span><label for="q-${i}" class="ashby-application-form-input-checkbox-group-option-label">${name}</label></div>`;
  const { adapter, document, window } = fixture(
    'ashby',
    '<div class="ashby-application-form-field-entry" data-field-path="hear"><fieldset class="_fieldEntry_1 ashby-application-form-input-checkbox-group">' +
      '<label class="_heading_1 ashby-application-form-question-title" for="hear">How did you hear about this opportunity? (select all that apply)</label>' +
      box(0, 'LinkedIn') + box(1, 'Glassdoor') + box(2, 'Notion Blog') +
      '</fieldset></div>'
  );
  formPolyfill(window);
  const fields = adapter.collect();
  assert.equal(fields.length, 1, 'one question, not three boxes');
  const [d] = fields;
  assert.equal(d.label, 'How did you hear about this opportunity? (select all that apply)');
  assert.deepEqual(d.options, ['LinkedIn', 'Glassdoor', 'Notion Blog']);
  assert.equal(d.required, false);
  const values = F.resolve(d, { misc: { howDidYouHear: 'LinkedIn' } });
  assert.equal(await adapter.write(d, values), true);
  assert.deepEqual([...document.querySelectorAll('input')].map((b) => b.checked), [true, false, false]);
  assert.equal(adapter.read(d), 'LinkedIn');
});

test('the site\'s errors: a placeholder ("Select...") or a hint is not one, a message the field points to is', () => {
  const { adapter } = fixture(
    'greenhouse',
    '<form id="application-form">' +
      // react-select points at its placeholder.
      '<div class="field-wrapper"><label for="pr">Pronouns</label><div class="select__control"><div id="react-select-pr-placeholder" class="select__placeholder">Select...</div><input id="pr" class="select__input" role="combobox" aria-describedby="react-select-pr-placeholder"></div></div>' +
      // A hint under the question.
      '<div class="field-wrapper"><label for="why">Why do you want to join Figma?</label><textarea id="why" aria-describedby="why-description"></textarea><p id="why-description">Please share 3-4 sentences on why you want to join Figma</p></div>' +
      // Marked wrong: the error, not the placeholder before it.
      '<div class="field-wrapper"><label for="hub">From which US hub do you prefer to work?</label><div class="select__control"><div id="react-select-hub-placeholder" class="select__placeholder">Select...</div><input id="hub" class="select__input" role="combobox" aria-invalid="true" aria-describedby="react-select-hub-placeholder hub-error"></div><p id="hub-error" class="helper-text helper-text--error">This field is required.</p></div>' +
      '</form>'
  );
  assert.deepEqual(
    adapter.fieldErrors().map((e) => [e.d.label, e.error]),
    [['From which US hub do you prefer to work?', 'This field is required.']]
  );
});

test('Workday "select all that apply" (live layout, Vanguard): one question with its options; only your answer ticks its boxes', async () => {
  const box = (id, label) =>
    `<div role="row"><div role="cell"><div><div><input id="${id}-Q1" type="checkbox" aria-checked="false" aria-required="true"><span></span></div><label for="${id}-Q1">${label}</label></div></div></div>`;
  const { adapter, document, window } = fixture(
    'workday',
    '<div data-automation-id="applyFlowPage"><div data-automation-id="applyFlowPrimaryQuestionsPage">' +
      '<div data-automation-id="formField-Q1" data-fkit-id="primaryQuestionnaire--Q1"><fieldset><legend><div><div data-automation-id="richText"><p>Have you ever taken a FINRA or any other self-regulatory organization licensing exam? (Select all that apply) (required)<abbr title="required">*</abbr></p></div></div></legend>' +
      '<div><span><fieldset data-automation-id="Q1-CheckboxGroup" id="primaryQuestionnaire--Q1" aria-required="true"><div role="grid">' +
      box('a', 'SIE') + box('b', 'S6') + box('c', 'S7') + box('d', 'No') +
      '</div></fieldset></span></div></fieldset></div>' +
      // A single checkbox elsewhere stays one agreement box.
      '<div data-automation-id="formField-terms"><input type="checkbox" id="terms" aria-required="true"><label for="terms">I certify that the information in this application is true.</label></div>' +
      '</div></div>'
  );
  formPolyfill(window);
  const fields = adapter.collect();
  const group = fields.find((d) => /FINRA/.test(d.label));
  assert.equal(fields.filter((d) => /FINRA/.test(d.label)).length, 1, 'one question, not four boxes');
  assert.deepEqual(group.options, ['SIE', 'S6', 'S7', 'No']);
  assert.equal(group.members.length, 4);
  assert.equal(fields.find((d) => d.el.id === 'terms').members.length, 1);
  assert.equal(adapter.read(group), '');
  // Never answered for you.
  assert.equal(await adapter.write(group, ['No']), false);
  assert.equal(adapter.read(group), '');
  // Your answer from the Queue page: the boxes it names.
  assert.equal(await adapter.write(group, ['S7; SIE'], null, () => true, { own: true }), true);
  assert.equal(adapter.read(group), 'SIE; S7');
  assert.ok(adapter.holds(group, ['S7; SIE']));
  assert.ok(!adapter.holds(group, ['SIE']));
  // A part that names no box: nothing ticked for it.
  const other = adapter.collect().find((d) => /FINRA/.test(d.label));
  assert.equal(await adapter.write(other, ['Series 99'], null, () => true, { own: true }), false);
});

test('Workday picker (live layout): its choices read through every category and the whole list, with nothing picked', async () => {
  const w = liveWorkdayPicker({ tree: VANGUARD_SOURCES });
  assert.ok(w.field.picker);
  const options = await w.adapter.peekOptions(w.field);
  assert.deepEqual(options, [...JOB_BOARDS.map((l) => 'Job Board > ' + l), 'Social Media > Facebook', 'Social Media > LinkedIn', 'Company Website']);
  assert.ok(options.includes('Job Board > The Muse'), 'rows drawn only after scrolling');
  assert.deepEqual(w.state.picked, [], 'nothing picked');
  assert.equal(w.popup(), null, 'and the list is closed (a press elsewhere: Escape does nothing)');
});

test('Workday picker (live layout): an answer it holds already is left alone (a press would un-choose it)', async () => {
  const w = liveWorkdayPicker({ tree: VANGUARD_SOURCES, picked: ['LinkedIn'] });
  const values = F.loosely(['LinkedIn']);
  // A box that holds an answer isn't written: the run counts it as answered.
  assert.equal(await w.adapter.write(w.field, values), false);
  assert.ok(w.adapter.holds(w.field, values));
  assert.deepEqual(w.state.presses, []);
  assert.deepEqual(w.state.picked, ['LinkedIn']);
});

test('Workday picker (live layout): "LinkedIn" found twice by the search is one answer, and the list is closed after', async () => {
  const w = liveWorkdayPicker({ tree: VANGUARD_SOURCES });
  const values = F.loosely(['LinkedIn']);
  assert.equal(await w.adapter.write(w.field, values), true);
  assert.deepEqual(w.state.picked, ['LinkedIn']);
  assert.deepEqual(w.state.presses, ['Job Board > LinkedIn']);
  assert.equal(values.picked, 'LinkedIn');
  assert.equal(w.popup(), null);
  assert.equal(w.input.value, '', 'no search text left behind');
});

test('Workday picker (live layout): a search\'s one result taken by Workday on Enter counts, with nothing pressed', async () => {
  const w = liveWorkdayPicker({ tree: VANGUARD_SOURCES, enterTakesLone: true });
  const values = F.loosely(['The Muse']);
  assert.equal(await w.adapter.write(w.field, values), true);
  assert.deepEqual(w.state.picked, ['The Muse']);
  assert.deepEqual(w.state.presses, [], 'a press would have un-chosen it');
  assert.equal(w.popup(), null);
});

test('Workday picker (live layout): without a search, the answer is found in its category, scrolled to', async () => {
  const w = liveWorkdayPicker({ tree: VANGUARD_SOURCES, searchable: false });
  assert.equal(await w.adapter.write(w.field, F.loosely(['The Muse'])), true);
  assert.deepEqual(w.state.picked, ['The Muse']);
  assert.equal(w.state.presses.at(-1), 'Job Board > The Muse');
  assert.equal(w.popup(), null);
});

test('Workday picker (live layout): "Social Media > LinkedIn" picks that one; a category alone lists its choices', async () => {
  let w = liveWorkdayPicker({ tree: VANGUARD_SOURCES });
  assert.equal(await w.adapter.write(w.field, F.loosely(['Social Media > LinkedIn'])), true);
  assert.deepEqual(w.state.presses, ['Social Media', 'Social Media > LinkedIn']);
  assert.deepEqual(w.state.picked, ['LinkedIn']);

  w = liveWorkdayPicker({ tree: VANGUARD_SOURCES, searchable: false });
  const values = F.loosely(['Job Board']);
  assert.equal(await w.adapter.write(w.field, values), false, 'a category is not an answer');
  assert.deepEqual(values.choices, JOB_BOARDS.map((l) => 'Job Board > ' + l));
  assert.deepEqual(w.state.picked, []);
  assert.equal(w.popup(), null);
});

test("Workday's phone number: the national number only, a filled-in \"+1 (…)\" replaced, and Workday's own error read", async () => {
  // Workday checks the number with /^[\d\s\-().]{3,20}$/ ("Enter a valid
  // format for Phone Number.", Stevens 2026-12-07) and asks the code in
  // its own Country Phone Code box.
  const page = (value = '') =>
    fixture(
      'workday',
      '<div data-automation-id="applicationForm"><div data-automation-id="formField-phoneNumber">' +
        '<label for="phoneNumber--phoneNumber">Phone Number*</label>' +
        `<input id="phoneNumber--phoneNumber" data-automation-id="phone-number" type="text" aria-required="true" value="${value}">` +
        '</div></div>'
    );
  const { adapter, document } = page('+1 (617) 555-0123');
  const [phone] = adapter.collect();
  assert.equal(F.classify(phone).path, 'contact.phone');
  assert.equal(phone.phoneSplit, true);
  // Filled in from the account with a "+": Workday refuses it, so it's no answer.
  assert.equal(adapter.blank(phone), true);
  const values = F.resolve(phone, { contact: { phone: '+1 617 555 0123' } });
  assert.equal(values[0], '617 555 0123');
  assert.ok(await adapter.write(phone, values));
  assert.equal(document.getElementById('phoneNumber--phoneNumber').value, '617 555 0123');
  assert.equal(adapter.blank(phone), false);
  // Another country's number: still without its "+code".
  const india = page();
  const [other] = india.adapter.collect();
  assert.equal(F.resolve(other, { contact: { phone: '+91 98765 43210' } })[0], '98765 43210');
  // What Workday said under the field it marked, with the field's name.
  const input = document.getElementById('phoneNumber--phoneNumber');
  input.setAttribute('aria-invalid', 'true');
  input.insertAdjacentHTML('afterend', '<p data-automation-id="inputAlert">Error: Enter a valid format for Phone Number.</p>');
  assert.match(adapter.formError(), /^Phone Number\*?: Enter a valid format for Phone Number\.$/);
});

test('a typed box is left as a person leaves it: focusout, which React forms listen for, and never Enter', async () => {
  // Live on Ashby (Ramp, 2026-12-07): every field's onBlur heard focusout,
  // none heard the plain "blur" event sent before.
  const { adapter, document } = fixture('greenhouse', '<form id="application-form"><label for="n">First Name</label><input id="n" name="first_name"></form>');
  const heard = [];
  for (const name of ['input', 'change', 'focusout', 'keydown', 'keyup', 'submit']) document.addEventListener(name, (e) => heard.push(e.type));
  const [name] = adapter.collect();
  assert.ok(await adapter.write(name, ['Pat']));
  assert.ok(heard.includes('focusout'), heard.join(','));
  assert.ok(heard.indexOf('input') < heard.indexOf('focusout'));
  assert.ok(!heard.some((t) => ['keydown', 'keyup', 'submit'].includes(t)), heard.join(','));
});


test('upload boxes named by a format hint or "or", a title over help text, a "honey-pot" trap, and a redrawn dropdown', async () => {
  // Eightfold: "Upload your resume" above a box labelled by its formats.
  const ef = fixture(
    'generic',
    '<form><div><div><h4>Upload your resume</h4><div><label for="f">Accepted file format: .pdf, .doc, .docx, .txt</label><input type="file" id="f"></div></div></div>' +
      '<label for="first">First Name</label><input id="first"><label for="last">Last Name</label><input id="last">' +
      '<label id="vl" for="v"><span>Veteran Status<br>If you believe you belong to any of the categories of protected veterans listed above, please indicate it below.</span></label>' +
      '<select id="v" aria-labelledby="vl"><option>I AM NOT A VETERAN</option><option>I DO NOT WISH TO SELF-IDENTIFY</option></select>' +
      '<label for="hp">honeypot</label><input id="hp" name="honey-pot"></form>'
  );
  const fields = ef.adapter.collect();
  const file = fields.find((d) => d.type === 'file');
  assert.equal(file.label, 'Upload your resume');
  assert.equal(F.classify(file).kind, 'resume');
  const veteran = fields.find((d) => d.el.id === 'v');
  assert.equal(veteran.labelLead, 'Veteran Status');
  assert.deepEqual(F.classify(veteran), { kind: 'eeo', field: 'veteran' });
  // Oracle's "honey-pot" is a bot trap: never a field.
  assert.ok(!fields.some((d) => d.el.id === 'hp'));
  // A dropdown the page drew again (a country change redraws the fields
  // under it): found again by its id, with its new options.
  const hpe = fixture('generic', '<form><label for="s">State</label><select id="s"><option value="">Please Select</option></select><label for="a">City</label><input id="a"><label for="b">Postal Code</label><input id="b"></form>');
  const state = hpe.adapter.collect().find((d) => d.el.id === 's');
  hpe.document.getElementById('s').outerHTML = '<select id="s"><option value="">Please Select</option><option value="USA-MA">Massachusetts</option></select>';
  assert.ok(await hpe.adapter.write(state, ['Massachusetts', 'MA']));
  assert.equal(hpe.document.getElementById('s').value, 'USA-MA');
});

test('a Yes/No question hidden behind its choices, and a drawn dropdown that shows only "Select" (real local run, 2026-12-09)', async () => {
  // Pinpoint: each choice's <label> points at "<question> yes", under one
  // "3. Questions" legend for every question.
  const pp = fixture(
    'generic',
    '<form><fieldset><legend>3. Questions</legend>' +
      '<div><input type="radio" id="q0y" name="a0" value="true"><label for="q0y" aria-labelledby="h0y">Yes</label><div id="h0y" style="display:none">Do you currently require VISA Sponsorship, or might you in the future? yes</div>' +
      '<input type="radio" id="q0n" name="a0" value="false"><label for="q0n" aria-labelledby="h0n">No</label><div id="h0n" style="display:none">Do you currently require VISA Sponsorship, or might you in the future? no</div></div>' +
      '</fieldset><label for="f">First name</label><input id="f"><label for="l">Last name</label><input id="l"></form>'
  );
  const visa = pp.adapter.collect().find((d) => d.type === 'radio');
  assert.equal(visa.label, 'Do you currently require VISA Sponsorship, or might you in the future?');
  assert.deepEqual(F.classify(visa), { kind: 'sponsorship', when: 'either' });
  // Rippling: the question is a <p> far above a drawn dropdown that shows "Select".
  const rp = fixture(
    'generic',
    '<form><label for="f">First name</label><input id="f"><label for="l">Last name</label><input id="l">' +
      '<div class="q"><p>Are you authorized to work in Canada?</p><div><div><div><div><div><div>' +
      '<div id="field-55" role="combobox" aria-haspopup="listbox" aria-label="Select" tabindex="0"><p>Select</p></div>' +
      '</div></div></div></div></div></div></div></form>'
  );
  const canada = rp.adapter.collect().find((d) => d.el.id === 'field-55');
  assert.equal(canada.label, 'Are you authorized to work in Canada?');
});

test("a filled react-select stays a field (its search box goes see-through), and Rippling's held-back Apply ends the form (2026-12-09)", () => {
  // Greenhouse: once Phone country code holds "+1" and focus leaves, its
  // search box is opacity 0. Taken for a bot trap, filled dropdowns dropped
  // out and the submit check called them "gone from the form".
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form"><label id="country-label" for="country">Phone country code</label>' +
      '<div class="select__control"><div class="select__value-container"><div class="select__single-value">+1</div>' +
      '<div class="select__input-container"><input class="select__input" id="country" role="combobox" aria-autocomplete="list" aria-haspopup="true" aria-labelledby="country-label" style="opacity: 0" value=""></div></div></div>' +
      '<label for="first">First Name</label><input id="first"><label for="last">Last Name</label><input id="last">' +
      '<label for="trap">Website</label><input id="trap" name="beecatcher" style="opacity: 0"></form>'
  );
  const fields = adapter.collect();
  assert.ok(fields.some((d) => d.el.id === 'country'), fields.map((d) => d.label).join(','));
  assert.ok(!fields.some((d) => d.el.id === 'trap'));
  // Rippling: "Apply" is aria-disabled until the form is complete.
  const A = require('../extension/apply-flows');
  const { document: rp } = parseHTML('<html><body><form><input name="a"><button type="submit" data-disabled="true" aria-disabled="true"><span>Apply</span></button></form></body></html>');
  Object.defineProperty(rp, 'location', { value: new URL('https://ats.rippling.com/acme/jobs/1/apply?step=application') });
  assert.ok(A.pendingSubmit(rp));
  assert.equal(A.nextButton(rp), null);
});

test("a city search that lists nothing while its window is hidden: brought forward once, searched again (SmartRecruiters' City)", async () => {
  const { adapter, document, window } = fixture(
    'generic',
    '<form><label for="f">First name</label><input id="f"><label for="l">Last name</label><input id="l">' +
      '<label for="city">City</label><input id="city" role="combobox" aria-autocomplete="list" aria-controls="list"><ul id="list" role="listbox"></ul></form>'
  );
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  window.MouseEvent ||= window.Event;
  window.KeyboardEvent ||= window.Event;
  const city = adapter.collect().find((d) => d.el.id === 'city');
  // The list only fills once the window is shown.
  let shown = 0;
  const list = document.getElementById('list');
  city.el.addEventListener('input', () => {
    if (shown && city.el.value) list.innerHTML = '<li role="option">Boston, MA, US</li><li role="option">Boston, NY, US</li>';
  });
  // Picking a suggestion puts it in the box, as the page does.
  list.addEventListener('click', (e) => (city.el.value = e.target.textContent));
  globalThis.__jobReveal = async () => {
    shown++;
    return true;
  };
  try {
    const values = F.resolve(city, { address: { city: 'Boston', state: 'MA', country: 'United States' } });
    const ok = await adapter.write(city, values);
    assert.equal(shown, 1);
    assert.ok(ok);
    // Once per box: a second failure doesn't bring it forward again.
    list.innerHTML = '';
    city.el.value = '';
    shown = 0;
    city.el.addEventListener('input', () => (list.innerHTML = ''));
    await adapter.write(city, values);
    assert.equal(shown, 0);
  } finally {
    delete globalThis.__jobReveal;
  }
});

test("a web component's option takes the press inside its own drawing (SmartRecruiters' City, from the extension's own copy of the page)", async () => {
  const { adapter, document, window } = fixture(
    'generic',
    '<main><label for="fn">First name</label><input id="fn"><label for="ln">Last name</label><input id="ln"><label for="em">Email</label><input id="em" type="email"><label for="city">City</label><input id="city" type="text" role="combobox" aria-autocomplete="list" aria-controls="menu-city" aria-expanded="false" aria-haspopup="listbox">' +
      '<div id="menu-city" role="listbox"></div></main>'
  );
  window.MouseEvent = window.MouseEvent || window.Event;
  const city = document.getElementById('city');
  const menu = document.getElementById('menu-city');
  // Each option draws a <spl-dropdown-item> whose own shadow root holds the
  // [role=option] that takes a click; the outer element has no handler (the
  // page's click() on it is never seen from the extension's copy).
  city.addEventListener('input', () => {
    if (!city.value) return (menu.innerHTML = '');
    menu.innerHTML = ['Boston, NY, US', 'Boston, MA, US'].map((p) => `<spl-select-option value="${p}">${p}</spl-select-option>`).join('');
    for (const o of menu.children) {
      const item = document.createElement('spl-dropdown-item');
      o.attachShadow({ mode: 'open' }).appendChild(item);
      const inner = document.createElement('div');
      inner.setAttribute('role', 'option');
      item.attachShadow({ mode: 'open' }).appendChild(inner);
      inner.addEventListener('click', () => {
        city.value = o.getAttribute('value');
        menu.innerHTML = '';
      });
    }
  });
  const d = adapter.collect().find((f) => f.el === city);
  const values = F.resolve(d, { address: { city: 'Boston', state: 'Massachusetts', country: 'United States' } });
  assert.equal(await adapter.write(d, values), true);
  assert.equal(city.value, 'Boston, MA, US');
});

test("SmartRecruiters' screening step (live, Bosch): labels slotted in from outside, drawn Yes/No choices, a ticked agreement", async () => {
  const { adapter, document, window } = fixture(
    'generic',
    '<main><label for="fn">First name</label><input id="fn"><label for="ln">Last name</label><input id="ln"><label for="em">Email</label><input id="em" type="email"><spl-radio-group id="g"><span slot="label-content">Are you authorized to work in the job\'s location?</span>' +
      '<spl-radio id="g1" role="radio" label="Yes" value="1" aria-checked="false"></spl-radio><spl-radio id="g2" role="radio" label="No" value="0" aria-checked="false"></spl-radio></spl-radio-group>' +
      '<spl-checkbox id="c"><span slot="label-content">I certify that I am at least 18 years of age</span></spl-checkbox></main>'
  );
  window.MouseEvent = window.MouseEvent || window.Event;
  // As drawn: the question's text comes into the label through a <slot>; the
  // choices into the radiogroup's.
  document.getElementById('g').attachShadow({ mode: 'open' }).innerHTML =
    '<label id="g-label"><slot name="label-content"></slot><span>*</span></label><fieldset role="radiogroup" aria-labelledby="g-label" aria-required="true"><slot></slot></fieldset>';
  document.getElementById('c').attachShadow({ mode: 'open' }).innerHTML =
    '<label id="c-label"><slot name="label-content"></slot><span>*</span></label><input type="checkbox" aria-labelledby="c-label" aria-required="true">';
  for (const id of ['g1', 'g2'])
    document.getElementById(id).addEventListener('click', () => {
      for (const r of document.querySelectorAll('spl-radio')) r.setAttribute('aria-checked', String(r.id === id));
    });
  const fields = adapter.collect();
  const radio = fields.find((f) => f.type === 'radio');
  const box = fields.find((f) => f.type === 'checkbox');
  assert.equal(radio.label, "Are you authorized to work in the job's location?*");
  assert.deepEqual(radio.options, ['Yes', 'No']);
  assert.equal(radio.required, true);
  assert.deepEqual(F.classify(radio), { kind: 'authorizedUS' });
  assert.equal(await adapter.write(radio, F.resolve(radio, { workAuth: { authorizedUS: true } })), true);
  assert.equal(document.getElementById('g1').getAttribute('aria-checked'), 'true');
  assert.equal(adapter.read(radio), 'Yes');
  assert.equal(box.label, 'I certify that I am at least 18 years of age*');
  assert.equal(F.agreementAnswer({ label: box.label, type: 'checkbox', options: [''] }), 'Checked');
});

test("an attached file's name drawn in its upload component's own shadow root counts as attached (SmartRecruiters' Resume)", async () => {
  const { adapter, document } = fixture('generic', '<main><label for="fn">First name</label><input id="fn"><label for="ln">Last name</label><input id="ln"><label for="em">Email</label><input id="em" type="email"><oc-resume-upload><h2>Resume *</h2><spl-dropzone data-test="resume-upload"></spl-dropzone></oc-resume-upload></main>');
  const zone = document.querySelector('spl-dropzone');
  const root = zone.attachShadow({ mode: 'open' });
  root.innerHTML = '<div class="c-spl-dropzone"><input type="file" accept=".pdf"></div><spl-file-list></spl-file-list>';
  const d = adapter.collect().find((f) => f.type === 'file');
  assert.equal(d.label, 'Resume');
  assert.equal(adapter.holds(d, ['Devarshi-Resume.pdf']), false);
  // After the upload: the list draws the stored file, in its own shadow root.
  root.querySelector('spl-file-list').attachShadow({ mode: 'open' }).innerHTML = '<span class="c-spl-file-list-item-name">Devarshi-Resume.pdf</span>';
  assert.equal(adapter.holds(d, ['Devarshi-Resume.pdf']), true);
  assert.equal(adapter.read(d), 'Devarshi-Resume.pdf');
});

test('bare labels get the question they belong to: Workday date boxes and "Please specify" (Early Warning, live 2026-12-12)', () => {
  const { adapter } = fixture(
    'workday',
    '<form data-automation-id="applicationForm">' +
      '<div data-automation-id="formField-desiredStartDate"><label>Desired Start Date</label><div>' +
      '<input id="m" type="text" aria-label="Month" data-automation-id="dateSectionMonth-input">' +
      '<input id="d" type="text" aria-label="Day" data-automation-id="dateSectionDay-input">' +
      '<input id="y" type="text" aria-label="Year" data-automation-id="dateSectionYear-input">' +
      '</div></div>' +
      '<fieldset><legend>How did you hear about us?</legend>' +
      '<div data-automation-id="formField-other"><label for="o">Please specify</label><input id="o" type="text"></div></fieldset>' +
      '</form>'
  );
  const by = Object.fromEntries(adapter.collect().map((d) => [d.id, d]));
  assert.equal(by.m.label, 'Desired Start Date (month)');
  assert.equal(by.d.label, 'Desired Start Date (day)');
  assert.equal(by.y.label, 'Desired Start Date (year)');
  assert.equal(by.m.datePart, 'month');
  assert.equal(by.o.label, 'How did you hear about us? · Please specify');
  // Your profile's earliest start date fills the parts.
  const profile = { preferences: { earliestStart: '2027-01' } };
  assert.deepEqual([...F.resolve(by.m, profile)], ['01']);
  assert.deepEqual([...F.resolve(by.y, profile)], ['2027']);
});

test('Workday: a question asked with boxes to tick is ticked with your own answer, never without it', async () => {
  const opts = ['Full time', 'Contract', 'Temporary', 'Part Time'];
  const boxes = () => {
    const { adapter, window } = fixture(
      'workday',
      '<div data-automation-id="applyFlowPage"><div data-automation-id="formField-q1"><fieldset><legend><label><span>Are you interested in regular full-time or part time, contract or temporary employment?</span><abbr>*</abbr></label></legend><div>' +
        opts.map((o, i) => `<div><input type="checkbox" id="c${i}" aria-required="true"><label for="c${i}">${o}</label></div>`).join('') +
        '</div></fieldset></div></div>'
    );
    formPolyfill(window);
    return { adapter, d: adapter.collect()[0] };
  };
  let { adapter, d } = boxes();
  assert.deepEqual(d.options, opts);
  assert.deepEqual(F.classify(d), { kind: 'protected', group: true });
  assert.equal(await adapter.write(d, F.loosely(['Full time']), null, () => true), false, 'not an answer of the profile or the AI');
  assert.equal(await adapter.write(d, F.loosely(['Full time']), null, () => true, { own: true }), true);
  assert.equal(adapter.read(d), 'Full time');
  // Several of them ("Full time; Contract").
  ({ adapter, d } = boxes());
  assert.equal(await adapter.write(d, F.loosely(['Full time; Contract']), null, () => true, { own: true }), true);
  assert.equal(adapter.read(d), 'Full time; Contract');
});

test('a group of boxes the page drew again after a tick is found again by its ids', async () => {
  const opts = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
  const html = (ticked) =>
    '<fieldset><legend><label>Please check one of the boxes below:<abbr>*</abbr></label></legend>' +
    opts.map((o, i) => `<div><input type="checkbox" id="d${i}"${i === ticked ? ' checked' : ''}><label for="d${i}">${o}</label></div>`).join('') +
    '</fieldset>';
  const { adapter, document, window } = fixture('workday', '<div data-automation-id="applyFlowPage"><div data-automation-id="formField-disability">' + html(-1) + '</div></div>');
  formPolyfill(window);
  const [d] = adapter.collect();
  assert.deepEqual(F.classify(d), { kind: 'eeo', field: 'disability' });
  const values = F.resolve(d, { eeo: { disability: 'No' } });
  assert.equal(await adapter.write(d, values), true);
  // Workday draws the boxes anew, the one ticked still ticked.
  document.querySelector('[data-automation-id="formField-disability"]').innerHTML = html(1);
  assert.equal(d.members[0].isConnected, false);
  assert.equal(adapter.holds(d, values), true, 'the new boxes hold it');
  assert.equal(adapter.read(d), opts[1]);
});

test('Workday disability form: the other boxes disabled once one is ticked still belong to the question', async () => {
  const opts = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
  const page = (ticked, allOff = false) =>
    '<div data-automation-id="applyFlowPage"><div data-automation-id="formField-disability"><fieldset><legend><label>Please check one of the boxes below:<abbr>*</abbr></label></legend>' +
    opts
      .map((o, i) => `<div><input type="checkbox" id="d${i}"${i === ticked ? ' checked' : ''}${allOff || (ticked >= 0 && i !== ticked) ? ' disabled' : ''}><label for="d${i}">${o}</label></div>`)
      .join('') +
    '</fieldset></div></div>';
  // As a send finds it: your box ticked, the others disabled.
  let { adapter, window } = fixture('workday', page(1));
  formPolyfill(window);
  let fields = adapter.collect();
  assert.equal(fields.length, 1);
  assert.equal(fields[0].members.length, 3);
  assert.deepEqual(fields[0].options, opts);
  assert.equal(adapter.read(fields[0]), opts[1], 'your choice, not "Checked"');
  assert.equal(adapter.holds(fields[0], F.resolve(fields[0], { eeo: { disability: 'No' } })), true);
  // A question whose boxes are all disabled is nothing to answer.
  ({ adapter, window } = fixture('workday', page(-1, true)));
  formPolyfill(window);
  assert.equal(adapter.collect().length, 0);
});
test('numbered work history expands to three records and keeps the displayed number when profile order differs', async () => {
  const job = (n) => '<fieldset><legend>Work Experience #' + n + '</legend>' +
    '<label for="co' + n + '">Company</label><input id="co' + n + '">' +
    '<label for="job' + n + '">Job Title</label><input id="job' + n + '">' +
    '<fieldset><legend>Did you supervise others?</legend><label for="team' + n + '">If yes, how many?</label><input id="team' + n + '"></fieldset></fieldset>';
  const { adapter, document, window } = fixture('generic', '<form id="application"><section><h2>Work History</h2>' +
    job(1) + '<button type="button">+ Add Another Job</button></section></form>');
  formPolyfill(window);
  const add = document.querySelector('button');
  let count = 1;
  add.onclick = () => add.insertAdjacentHTML('beforebegin', job(++count));
  const profile = { experience: [{ company: 'First', title: 'Engineer' }, { company: 'Second', title: 'Analyst' }, { company: 'Third', title: 'Intern' }] };
  await adapter.expand(profile);
  await adapter.expand(profile);
  assert.equal(count, 3);
  document.querySelector('#co1').value = 'Second';
  const fields = adapter.collect();
  const mapping = F.matchRows(fields, profile, adapter.read);
  for (const d of fields) {
    d.row = { ...d.row, index: mapping.get(d.rowElement) };
    const values = F.resolve(d, profile);
    if (values.length && adapter.blank(d)) await adapter.write(d, values);
  }
  assert.deepEqual([1, 2, 3].map((n) => document.querySelector('#job' + n).value), ['Analyst', 'Engineer', 'Intern']);
  assert.equal(F.fieldPrompt(fields.find((d) => d.id === 'team2')), 'Work Experience 2 · Did you supervise others? · If yes, how many?');
  assert.equal(F.fieldPrompt(fields.find((d) => d.id === 'job1')), 'Work Experience 1 · Job Title');
});

test('nested and adjacent follow-ups carry their own parent questions and options', () => {
  const { adapter } = fixture('greenhouse', '<form id="application-form">' +
    '<fieldset><legend>Do you have a professional license?</legend><div role="group" aria-label="If yes, provide details">' +
    '<label for="where">Issuing authority</label><input id="where"></div></fieldset>' +
    '<div><label for="source">How did you find this job?</label><select id="source"><option>Other</option><option>School</option></select></div>' +
    '<div><label for="more">Please specify</label><input id="more"></div>' +
    '<label for="email">Email</label><input id="email"></form>');
  const [authority, source, more, email] = adapter.collect();
  assert.equal(authority.label, 'Do you have a professional license? · If yes, provide details · Issuing authority');
  assert.deepEqual(source.options, ['Other', 'School']);
  assert.equal(more.label, 'How did you find this job? · Please specify');
  assert.equal(email.label, 'Email');
});

test('Tyson Workday opens both self-identification menus and retains the matching profile options', async () => {
  const profile = { eeo: { gender: 'Female', race: 'White', hispanicLatino: 'No' } };
  for (const [subject, choices] of [
    ['gender', ['Male', 'Female', 'Not declared']],
    ['race/ethnicity', ['Hispanic or Latino (United States of America)', 'White (Not Hispanic or Latino) (United States of America)']],
  ]) {
    const { adapter, document } = fixture('workday',
      '<form data-automation-id="applicationForm"><label for="answer">Please select the value which most accurately describes your ' + subject + '.*</label>' +
      '<button type="button" id="answer" aria-controls="choices" aria-haspopup="listbox">Select One</button></form>');
    const [field] = adapter.collect();
    field.el.onclick = () => {
      const list = document.createElement('div');
      list.id = 'choices';
      list.setAttribute('role', 'listbox');
      list.innerHTML = choices.map((c) => '<div role="option">' + c + '</div>').join('');
      document.body.append(list);
      list.onclick = (event) => {
        field.el.textContent = event.target.textContent;
        list.remove();
      };
    };
    assert.ok(await adapter.write(field, F.resolve(field, profile)));
    assert.equal(adapter.read(field), choices[1]);
  }
});

test('replaceOwn puts your newer answer in one filled box; a plain write never does', async () => {
  const { adapter, document } = fixture(
    'greenhouse',
    '<form id="application-form"><label for="pay">What are your salary expectations?</label><textarea id="pay">130000</textarea>' +
      '<label for="off">Locked</label><input id="off" value="x" disabled>' +
      '<label for="shift">Preferred shift</label><select id="shift"><option value="">Select</option><option value="d" selected>Day</option><option value="n">Night</option></select></form>'
  );
  const all = adapter.collect();
  const by = (id) => all.find((d) => d.el.id === id);
  assert.equal(await adapter.write(by('pay'), ['145000'], null, () => true, { own: true }), false);
  assert.equal(document.getElementById('pay').value, '130000');
  assert.equal(await adapter.replaceOwn(by('pay'), ['145000']), true);
  assert.equal(document.getElementById('pay').value, '145000');
  assert.equal(await adapter.replaceOwn(by('shift'), ['Night']), true);
  assert.equal(document.getElementById('shift').value, 'n');
  // Only that box, only that time.
  assert.equal(await adapter.write(by('pay'), ['1'], null, () => true, { own: true }), false);
});

// Adobe's Voluntary Disclosures (2026-12-24): the box says only "confirm the
// statement above"; it was asked again and again, a saved "yes" unused.
const TERMS = (statement, label = 'Check this box to confirm the statement above.') =>
  '<div data-automation-id="applyFlowPage"><div role="group" aria-labelledby="t"><h4 id="t">Terms and Conditions</h4><div>' +
  '<div><div><div data-automation-id="instructionalText">' + statement + '</div></div></div>' +
  '<div data-automation-id="formField-acceptTermsAndAgreements"><label for="ok"><span>' + label + '<abbr>*</abbr></span></label>' +
  '<div><div><input id="ok" type="checkbox" name="acceptTermsAndAgreements" aria-required="true"></div></div></div></div></div></div>';

test('a box that only points at a statement is read with that statement', () => {
  const plain = '<p>I consent to the processing of my information, as described in that policy.</p><p>I hereby certify that, to the best of my knowledge, the provided information is true and accurate.</p>';
  const [box] = fixture('workday', TERMS(plain)).adapter.collect();
  assert.match(box.question, /^I consent to the processing.*true and accurate\.$/);
  assert.doesNotMatch(box.question, /Check this box/, 'not its own label');
  // A statement only you can make isn't handed over as one to accept.
  const facts = '<p>I certify that I have never been convicted of a felony and that the provided information is true and accurate.</p>';
  assert.equal(fixture('workday', TERMS(facts)).adapter.collect()[0].question || '', '');
  // Any other wording keeps its own rules.
  assert.equal(fixture('workday', TERMS(plain, 'Check this box to confirm you are over 18')).adapter.collect()[0].question || '', '');
});

// Tailscale's cover letter upload on job-boards.greenhouse.io (2026-12-24):
// required, "Attach" or "Enter manually"; the typed box joins the file box.
const coverUpload = (manual) =>
  '<form id="application-form"><div role="group" aria-labelledby="upload-label-cover_letter" aria-required="true" class="file-upload">' +
  '<div id="upload-label-cover_letter" class="label upload-label">Cover Letter<span class="required">*</span></div>' +
  '<div class="file-upload__wrapper"><div class="button-container"><button type="button">Attach</button>' +
  '<label class="visually-hidden" for="cover_letter">Attach</label><input id="cover_letter" class="visually-hidden" type="file" accept=".pdf,.doc">' +
  (manual ? '<button type="button" data-testid="cover_letter-text">Enter manually</button>' : '') +
  '</div></div></div></form>';
test('a cover letter upload that takes typed text: its box is opened, named by the upload, and the file isn’t asked for', async () => {
  const { adapter, document } = fixture('greenhouse', coverUpload(true));
  const button = document.querySelector('[data-testid]');
  let presses = 0;
  button.addEventListener('click', () => {
    presses++;
    setTimeout(() => document.querySelector('.file-upload__wrapper').insertAdjacentHTML('beforeend',
      '<div class="text-input-wrapper"><label for="cover_letter_text">Enter manually</label><textarea id="cover_letter_text" aria-required="false"></textarea></div>'), 150);
  });
  const [file] = adapter.collect();
  assert.equal(F.classify(file).kind, 'coverLetter');
  assert.equal(file.required, true, 'the wrapper says so, not the file box');
  assert.equal(await adapter.openTypedBox(file), true);
  assert.equal(await adapter.openTypedBox(file), true, 'open already');
  assert.equal(presses, 1);
  const fields = adapter.collect();
  assert.deepEqual(fields.map((d) => [d.type, d.label, d.required]), [['textarea', 'Cover Letter', true]]);
  assert.ok(F.coverLetterBox(fields[0]));
  assert.ok(await adapter.write(fields[0], ['Dear team,\n\nHello.']));
  assert.equal(adapter.read(fields[0]), 'Dear team,\n\nHello.');
});
test('an upload that takes only a file has no text box to open', async () => {
  const { adapter } = fixture('greenhouse', coverUpload(false));
  const [file] = adapter.collect();
  assert.equal(await adapter.openTypedBox(file), false);
  assert.equal(adapter.collect().length, 1);
});
