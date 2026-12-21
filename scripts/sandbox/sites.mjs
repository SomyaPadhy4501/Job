// Fake employers for the apply sandbox, and the ledger of what each one
// received. Served over plain HTTP on 127.0.0.1; the sandbox browsers reach
// them only through request interception (net.mjs), at the https addresses
// the real systems use, so the extension and the agent treat them as
// Greenhouse, Lever, Ashby, Workday and a company's own careers site.
// Nothing here ever talks to a real host.
//
//   node scripts/sandbox/sites.mjs        serves alone and prints its address
//
// Each posting keeps every submission it gets (accepted or refused), with
// the applicant, every field by its label and any file (name, size, whether
// it is a PDF). A second accepted submission from one applicant to one
// posting is marked `duplicate`: the run fails on it.
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The postings. `fields`: name (as posted), label (as shown), type, required,
// options. `chaos`: confirmDelayMs (the thank-you page comes late),
// failFirst (each applicant's first send is refused with a server error),
// lateStep (a Workday step draws its fields a little after it appears).
export const POSTINGS = {
  greenhouse: {
    id: 'greenhouse',
    host: 'job-boards.greenhouse.io',
    path: '/sandboxrobotics/jobs/4001',
    company: 'Sandbox Robotics',
    title: 'Software Engineer, Platform',
    system: 'Greenhouse',
    chaos: { confirmDelayMs: 4000 },
    fields: [
      { name: 'first_name', label: 'First Name', type: 'text', required: true },
      { name: 'last_name', label: 'Last Name', type: 'text', required: true },
      { name: 'email', label: 'Email', type: 'email', required: true },
      { name: 'phone', label: 'Phone', type: 'tel' },
      { name: 'resume', label: 'Resume/CV', type: 'file', required: true },
      { name: 'linkedin', label: 'LinkedIn Profile', type: 'url' },
      { name: 'q_auth', label: 'Are you legally authorized to work in the United States?', type: 'select', options: ['Yes', 'No'], required: true },
      { name: 'q_why', label: 'Why do you want to work at Sandbox Robotics?', type: 'textarea', required: true },
      { name: 'gender', label: 'Gender', type: 'select', options: ['Male', 'Female', 'Decline To Self Identify'] },
      { name: 'consent', label: 'I agree to the Sandbox Robotics candidate privacy notice', type: 'checkbox', required: true },
    ],
  },
  lever: {
    id: 'lever',
    host: 'jobs.lever.co',
    path: '/lumenlabs/5f1c2a9e-0b7d-4c1e-9a43-2f6d8e1b7c10',
    company: 'Lumen Labs',
    title: 'Backend Engineer',
    system: 'Lever',
    chaos: { failFirst: true, confirmDelayMs: 1500 },
    fields: [
      { name: 'name', label: 'Full name', type: 'text', required: true },
      { name: 'email', label: 'Email', type: 'email', required: true },
      { name: 'phone', label: 'Phone', type: 'tel', required: true },
      { name: 'org', label: 'Current company', type: 'text' },
      { name: 'urls[LinkedIn]', label: 'LinkedIn URL', type: 'url' },
      { name: 'resume', label: 'Resume/CV', type: 'file', required: true },
      { name: 'cards[q1]', label: 'Describe a system you designed and what you would change about it now', type: 'textarea', required: true },
      { name: 'comments', label: 'Additional information', type: 'textarea' },
    ],
  },
  ashby: {
    id: 'ashby',
    host: 'jobs.ashbyhq.com',
    path: '/northwind/0b6f6c1e-8d2a-4f3b-9c71-5a2e4d9f8b33',
    company: 'Northwind AI',
    title: 'Machine Learning Engineer',
    system: 'Ashby',
    chaos: { confirmDelayMs: 2500 },
    fields: [
      { name: '_systemfield_name', label: 'Name', type: 'text', required: true },
      { name: '_systemfield_email', label: 'Email', type: 'email', required: true },
      { name: 'phone', label: 'Phone Number', type: 'tel' },
      { name: '_systemfield_resume', label: 'Resume', type: 'file', required: true },
      { name: 'linkedin', label: 'LinkedIn Profile', type: 'url' },
      { name: 'q_project', label: 'Tell us about a project you are proud of', type: 'textarea', required: true },
    ],
  },
  workday: {
    id: 'workday',
    host: 'contoso.wd5.myworkdayjobs.com',
    path: '/en-US/Careers/job/Boston-MA/Software-Engineer_R100',
    company: 'Contoso',
    title: 'Software Engineer I',
    system: 'Workday',
    chaos: { lateStep: 2, confirmDelayMs: 2000 },
    // Pages of the application after the sign-in; the fourth is Review.
    pages: [
      {
        title: 'My Information',
        fields: [
          { name: 'fn', label: 'First Name', type: 'text', required: true },
          { name: 'ln', label: 'Last Name', type: 'text', required: true },
          { name: 'ph', label: 'Phone Number', type: 'tel', required: true },
          { name: 'a1', label: 'Address Line 1', type: 'text', required: true },
          { name: 'city', label: 'City', type: 'text', required: true },
        ],
      },
      {
        title: 'My Experience',
        fields: [
          { name: 'cv', label: 'Resume/CV', type: 'file', required: true },
          { name: 'li', label: 'LinkedIn', type: 'url' },
        ],
      },
      {
        title: 'Application Questions',
        fields: [
          { name: 'auth', label: 'Are you legally authorized to work in the country where this position is located?', type: 'select', options: ['Yes', 'No'], required: true },
          { name: 'why', label: 'Why are you interested in this role at Contoso?', type: 'textarea', required: true },
        ],
      },
    ],
  },
  careers: {
    id: 'careers',
    host: 'careers.fabrikam.example',
    path: '/jobs/77',
    company: 'Fabrikam',
    title: 'Data Engineer',
    system: 'Company site',
    chaos: { confirmDelayMs: 1000 },
    fields: [
      { name: 'first', label: 'First Name', type: 'text', required: true },
      { name: 'last', label: 'Last Name', type: 'text', required: true },
      { name: 'email', label: 'Email Address', type: 'email', required: true },
      { name: 'phone', label: 'Phone Number', type: 'tel', required: true },
      { name: 'cv', label: 'Resume', type: 'file', required: true },
      { name: 'years', label: 'How many years of professional data engineering experience do you have?', type: 'select', options: ['Less than 1', '1-2', '3-5', 'More than 5'], required: true },
      { name: 'certify', label: 'I certify that the information in this application is true and complete', type: 'checkbox', required: true },
    ],
  },
};
for (const p of Object.values(POSTINGS)) p.url = `https://${p.host}${p.path}`;
if (POSTINGS.workday.pages) POSTINGS.workday.fields = POSTINGS.workday.pages.flatMap((p) => p.fields);

// ─── Pages ────────────────────────────────────────────────────────────────
function control(f, wrap = 'field-wrapper') {
  const req = f.required ? ' required' : '';
  const star = f.required ? ' *' : '';
  const id = f.name.replace(/[^\w]/g, '_');
  if (f.type === 'checkbox')
    return `<div class="${wrap}"><label><input type="checkbox" id="${id}" name="${esc(f.name)}" value="yes"${req}> ${esc(f.label)}${star}</label></div>`;
  let input;
  if (f.type === 'select')
    input = `<select id="${id}" name="${esc(f.name)}"${req}><option value="">Select...</option>${f.options.map((o) => `<option>${esc(o)}</option>`).join('')}</select>`;
  else if (f.type === 'textarea') input = `<textarea id="${id}" name="${esc(f.name)}"${req}></textarea>`;
  else if (f.type === 'file') input = `<input type="file" id="${id}" name="${esc(f.name)}" accept=".pdf,.doc,.docx"${req}>`;
  else input = `<input type="${f.type === 'text' ? 'text' : f.type}" id="${id}" name="${esc(f.name)}"${req}>`;
  return `<div class="${wrap}"><label for="${id}">${esc(f.label)}${star}</label>${input}</div>`;
}
const page = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>${body}</body></html>`;
const thanks = (p) => page(`Thank you - ${p.company}`, `<h1>Thank you for applying to ${esc(p.company)}!</h1><p>Your application has been submitted. We will be in touch.</p>`);

function greenhousePage(p) {
  return page(
    `Job Application for ${p.title} at ${p.company}`,
    `<div id="app_body"><h1 class="app-title">${esc(p.title)}</h1><div class="company-name">at ${esc(p.company)}</div>
    <p>Build the platform our robots run on.</p>
    <form id="application-form" method="post" action="${p.path}/submit" enctype="multipart/form-data">
    ${p.fields.map((f) => control(f)).join('\n')}
    <button type="submit" id="submit_app">Submit application</button></form></div>`
  );
}

function leverPage(p) {
  const li = (f) => {
    const req = f.required ? ' required' : '';
    const star = f.required ? '<span class="required">✱</span>' : '';
    const input =
      f.type === 'textarea'
        ? `<textarea name="${esc(f.name)}"${req}></textarea>`
        : f.type === 'file'
          ? `<input type="file" name="${esc(f.name)}" id="resume-upload-input"${req}>`
          : `<input type="${f.type === 'text' ? 'text' : f.type}" name="${esc(f.name)}"${req}>`;
    return `<li class="application-question"><label><div class="application-label">${esc(f.label)}${star}</div><div class="application-field">${input}</div></label></li>`;
  };
  return page(
    `${p.company} - ${p.title}`,
    `<div class="posting-headline"><h2>${esc(p.title)}</h2></div>
    <form id="application-form" method="post" action="${p.path}/apply" enctype="multipart/form-data">
    <div class="section application-form"><h4>Submit your application</h4><ul>${p.fields.map(li).join('\n')}</ul></div>
    <button type="submit" class="postings-btn template-btn-submit">Submit application</button></form>`
  );
}
function leverPosting(p) {
  return page(`${p.company} - ${p.title}`, `<h2>${esc(p.title)}</h2><p>${esc(p.company)} builds research tools.</p><a class="postings-btn" href="${p.path}/apply">Apply for this job</a>`);
}

function ashbyPage(p) {
  const entry = (f) => {
    const id = f.name;
    const req = f.required ? ' required' : '';
    const input =
      f.type === 'textarea'
        ? `<textarea id="${id}" name="${id}"${req}></textarea>`
        : `<input type="${f.type === 'text' ? 'text' : f.type}" id="${id}" name="${id}"${req}>`;
    return `<div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title${f.required ? ' _required_' : ''}" for="${id}">${esc(f.label)}${f.required ? '<span>*</span>' : ''}</label>${input}<p class="err" hidden></p></div>`;
  };
  return page(
    `${p.title} @ ${p.company}`,
    `<div id="root"><h1>${esc(p.title)}</h1><div id="form">${p.fields.map(entry).join('\n')}
    <button type="button" id="submit" class="ashby-application-form-submit-button">Submit Application</button><p id="formError"></p></div></div>
    <script>
    document.getElementById('submit').addEventListener('click', async () => {
      const button = document.getElementById('submit');
      const data = new FormData();
      let missing = 0;
      for (const el of document.querySelectorAll('#form input, #form textarea, #form select')) {
        const empty = el.type === 'file' ? !el.files.length : !el.value.trim();
        const err = el.parentElement.querySelector('.err');
        if (el.required && empty) { missing++; if (err) { err.hidden = false; err.textContent = 'This field is required'; } continue; }
        if (err) err.hidden = true;
        if (el.type === 'file') { if (el.files[0]) data.append(el.name, el.files[0]); }
        else data.append(el.name, el.value);
      }
      if (missing) return;
      button.disabled = true;
      button.textContent = 'Submitting...';
      const r = await fetch(location.pathname.replace(/\\/application$/, '') + '/submit', { method: 'POST', body: data });
      if (r.ok) document.getElementById('root').innerHTML = '<h1>Thanks for applying!</h1><p>Your application has been submitted.</p>';
      else { button.disabled = false; button.textContent = 'Submit Application'; document.getElementById('formError').textContent = 'Something went wrong. Please try again.'; }
    });
    </script>`
  );
}

function careersPosting(p) {
  return page(
    `${p.title} - ${p.company} Careers`,
    `<h1>${esc(p.title)}</h1><p>Join ${esc(p.company)}'s data platform team.</p><a href="${p.path}/apply" target="_blank" rel="opener">Apply now</a>`
  );
}
function careersForm(p) {
  return page(
    `Apply - ${p.title} - ${p.company}`,
    `<main><h1>Apply: ${esc(p.title)}</h1>
    <form id="apply" method="post" action="${p.path}/apply/send" enctype="multipart/form-data">
    ${p.fields.map((f) => control(f, 'form-group')).join('\n')}
    <button type="submit">Submit application</button></form></main>`
  );
}

// A small Workday: the sign-in panel (checked by the site), then the pages of
// POSTINGS.workday with Workday's automation ids, then Review and Submit,
// which posts everything entered, by label. Values are kept across steps as
// Workday keeps them.
function workdayApp(p) {
  const pages = JSON.stringify(p.pages);
  const late = p.chaos.lateStep || 0;
  return page(
    `Apply - ${p.title}`,
    `<div id="app"></div><script>
const PAGES = ${pages};
const LATE = ${late};
const app = document.getElementById('app');
const state = { values: {}, files: {}, account: '' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function signIn(message) {
  app.innerHTML = '<div data-automation-id="signInContent"><h2>Sign In</h2>' +
    '<label for="em">Email Address</label><input id="em" data-automation-id="email" type="text">' +
    '<label for="pw">Password</label><input id="pw" data-automation-id="password" type="password">' +
    '<button data-automation-id="signInSubmitButton">Sign In</button>' +
    (message ? '<p data-automation-id="inputAlert">' + esc(message) + '</p>' : '') + '</div>';
  app.querySelector('[data-automation-id=signInSubmitButton]').addEventListener('click', async () => {
    const email = app.querySelector('#em').value.trim(), password = app.querySelector('#pw').value;
    const r = await fetch('/__signin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
    if (r.ok) { state.account = email; render(0); } else signIn('Wrong email address or password.');
  });
}
function field(f) {
  const id = f.name, req = f.required ? ' required aria-required="true"' : '';
  const star = f.required ? '<abbr title="required">*</abbr>' : '';
  let input;
  if (f.type === 'select') input = '<select id="' + id + '"' + req + '><option value="">Select One</option>' + f.options.map((o) => '<option>' + esc(o) + '</option>').join('') + '</select>';
  else if (f.type === 'textarea') input = '<textarea id="' + id + '"' + req + '></textarea>';
  else if (f.type === 'file') input = '<input id="' + id + '" type="file"' + req + '>';
  else input = '<input id="' + id + '" type="' + (f.type === 'text' ? 'text' : f.type) + '"' + req + '>';
  return '<div data-automation-id="formField-' + id + '"><label for="' + id + '">' + esc(f.label) + star + '</label>' + input + '</div>';
}
function render(n) {
  const review = n === PAGES.length;
  const title = review ? 'Review' : PAGES[n].title;
  const fields = review ? '' : PAGES[n].fields.map(field).join('');
  const later = LATE && n === LATE - 1;
  app.innerHTML = '<div data-automation-id="applyFlowPage"><h2 data-automation-id="pageHeaderTitle">' + title + '</h2>' +
    '<div data-automation-id="progressBarActiveStep">current step ' + (n + 1) + ' of ' + (PAGES.length + 1) + ' ' + title + '</div>' +
    (review ? '<p>Check your application, then submit it.</p>' : '') +
    '<div id="fields">' + (later ? '' : fields) + '</div><div data-automation-id="errors"></div>' +
    '<button data-automation-id="pageFooterNextButton">' + (review ? 'Submit' : 'Save and Continue') + '</button></div>';
  if (later) setTimeout(() => { const at = app.querySelector('#fields'); if (at) { at.innerHTML = fields; restore(n); } }, 2000);
  else restore(n);
  app.querySelector('[data-automation-id=pageFooterNextButton]').addEventListener('click', () => (review ? send() : next(n)));
}
// Values typed earlier come back when a step is shown again.
function restore(n) {
  if (n >= PAGES.length) return;
  for (const f of PAGES[n].fields) {
    const el = app.querySelector('#' + f.name);
    if (el && f.type !== 'file' && state.values[f.label] != null) el.value = state.values[f.label];
  }
}
async function next(n) {
  const empty = [];
  for (const f of PAGES[n].fields) {
    const el = app.querySelector('#' + f.name);
    if (!el) { empty.push(f.label); continue; }
    if (f.type === 'file') {
      const file = el.files[0];
      if (file) {
        const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
        state.files[f.label] = { filename: file.name, size: file.size, pdf: String.fromCharCode(...head) === '%PDF-' };
      }
      if (!file && !state.files[f.label] && f.required) empty.push(f.label);
    } else {
      state.values[f.label] = el.value;
      if (f.required && !el.value.trim()) empty.push(f.label);
    }
  }
  if (empty.length) {
    app.querySelector('[data-automation-id=errors]').innerHTML = '<div data-automation-id="errorMessage">Errors: ' + empty.map((l) => '<p data-automation-id="inputAlert">' + esc(l) + ' is required.</p>').join('') + '</div>';
    return;
  }
  render(n + 1);
}
async function send() {
  const button = app.querySelector('[data-automation-id=pageFooterNextButton]');
  button.disabled = true;
  const r = await fetch('/__submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: location.pathname, account: state.account, fields: state.values, files: state.files }) });
  if (r.ok) app.innerHTML = '<h1>Application Submitted</h1><p>Thank you for applying to ${esc(p.company)}.</p>';
  else { button.disabled = false; app.querySelector('[data-automation-id=errors]').innerHTML = '<p data-automation-id="inputAlert">Something went wrong. Try again.</p>'; }
}
signIn('');
</script>`
  );
}

// ─── Bodies ───────────────────────────────────────────────────────────────
function multipart(buf, type) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type || '');
  if (!m) return [];
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const parts = [];
  let at = buf.indexOf(boundary);
  while (at >= 0) {
    const start = at + boundary.length;
    if (buf.slice(start, start + 2).toString() === '--') break;
    const end = buf.indexOf(boundary, start);
    if (end < 0) break;
    const part = buf.slice(start + 2, end - 2); // skip CRLF after boundary and before the next
    const split = part.indexOf('\r\n\r\n');
    const head = part.slice(0, split).toString('utf8');
    const body = part.slice(split + 4);
    const name = /name="([^"]*)"/i.exec(head)?.[1] ?? '';
    const filename = /filename="([^"]*)"/i.exec(head)?.[1];
    parts.push(filename != null ? { name, filename, size: body.length, pdf: body.slice(0, 5).toString('latin1') === '%PDF-' } : { name, value: body.toString('utf8') });
    at = end;
  }
  return parts;
}
// The posted form as { fields: {label: value}, files: {label: {...}} }.
function readForm(p, body, type) {
  const byName = new Map(p.fields.map((f) => [f.name, f.label]));
  const out = { fields: {}, files: {}, unknown: {} };
  const put = (name, value) => {
    const label = byName.get(name);
    if (label) out.fields[label] = value;
    else out.unknown[name] = value;
  };
  if (/multipart\/form-data/i.test(type)) {
    for (const part of multipart(body, type)) {
      if ('filename' in part) {
        const label = byName.get(part.name) || part.name;
        if (part.filename || part.size) out.files[label] = { filename: part.filename, size: part.size, pdf: part.pdf };
      } else put(part.name, part.value);
    }
  } else for (const [k, v] of new URLSearchParams(body.toString('utf8'))) put(k, v);
  return out;
}

// ─── The server ───────────────────────────────────────────────────────────
export function createSites() {
  const ledger = []; // every submission: { posting, at, accepted, applicant, fields, files, duplicate }
  const refused = []; // requests for hosts that aren't in the sandbox
  const accounts = new Map(); // `${host} ${email}` -> password (fake Workday sign-in)
  const tries = new Map(); // `${posting} ${applicant}` -> sends seen

  function record(p, form, applicant) {
    const key = `${p.id} ${applicant}`;
    const n = (tries.get(key) || 0) + 1;
    tries.set(key, n);
    const accepted = !(p.chaos.failFirst && n === 1);
    const duplicate = accepted && ledger.some((s) => s.posting === p.id && s.applicant === applicant && s.accepted);
    const entry = { posting: p.id, company: p.company, at: new Date().toISOString(), try: n, accepted, duplicate, applicant, ...form };
    ledger.push(entry);
    return entry;
  }
  const applicantOf = (form, keys) => String(keys.map((k) => form.fields[k]).find(Boolean) || '').trim().toLowerCase();

  // One request to a fake site: { status, type, body, headers }.
  async function handle({ method, url, headers = {}, body = Buffer.alloc(0) }) {
    const u = new URL(url);
    const p = Object.values(POSTINGS).find((x) => x.host === u.hostname);
    const type = headers['content-type'] || headers['Content-Type'] || '';
    const html = (b, status = 200) => ({ status, type: 'text/html; charset=utf-8', body: b });
    if (!p || u.protocol !== 'https:') {
      refused.push({ method, url: url.slice(0, 200), at: new Date().toISOString() });
      return { status: 0, refused: true };
    }
    const path = u.pathname.replace(/\/+$/, '');
    if (/\/favicon\.ico$/.test(path)) return { status: 204, type: 'image/x-icon', body: '' };
    if (p.id === 'greenhouse') {
      if (method === 'POST' && path === p.path + '/submit') {
        const form = readForm(p, body, type);
        const s = record(p, form, applicantOf(form, ['Email']));
        await sleep(p.chaos.confirmDelayMs || 0);
        return s.accepted ? html(thanks(p)) : html(page('Error', '<h1>Something went wrong</h1><p>Please try again later.</p>'), 500);
      }
      if (path === p.path) return html(greenhousePage(p));
    }
    if (p.id === 'lever') {
      if (method === 'POST' && path === p.path + '/apply') {
        const form = readForm(p, body, type);
        const s = record(p, form, applicantOf(form, ['Email']));
        await sleep(p.chaos.confirmDelayMs || 0);
        return s.accepted
          ? html(page('Application submitted', '<div class="thanks"><h3>Application submitted!</h3><p>Thank you for applying. Your application has been submitted to Lumen Labs.</p></div>'))
          : html(page('Lever - Error', '<h3>Something went wrong</h3><p>We couldn’t save your application. Please try again later.</p>'), 500);
      }
      if (path === p.path + '/apply') return html(leverPage(p));
      if (path === p.path) return html(leverPosting(p));
    }
    if (p.id === 'ashby') {
      if (method === 'POST' && path === p.path + '/submit') {
        const form = readForm(p, body, type);
        const s = record(p, form, applicantOf(form, ['Email']));
        await sleep(p.chaos.confirmDelayMs || 0);
        return { status: s.accepted ? 200 : 500, type: 'application/json', body: JSON.stringify({ ok: s.accepted }) };
      }
      if (path === p.path || path === p.path + '/application') return html(ashbyPage(p));
    }
    if (p.id === 'careers') {
      if (method === 'POST' && path === p.path + '/apply/send') {
        const form = readForm(p, body, type);
        const s = record(p, form, applicantOf(form, ['Email Address']));
        await sleep(p.chaos.confirmDelayMs || 0);
        return s.accepted ? html(thanks(p)) : html(page('Error', '<h1>Something went wrong</h1>'), 500);
      }
      if (path === p.path + '/apply') return html(careersForm(p));
      if (path === p.path) return html(careersPosting(p));
    }
    if (p.id === 'workday') {
      if (method === 'POST' && path === '/__signin') {
        const { email = '', password = '' } = JSON.parse(body.toString('utf8') || '{}');
        const ok = accounts.get(`${p.host} ${email.toLowerCase()}`) === password && !!password;
        return { status: ok ? 200 : 401, type: 'application/json', body: JSON.stringify({ ok }) };
      }
      if (method === 'POST' && path === '/__submit') {
        const got = JSON.parse(body.toString('utf8') || '{}');
        const form = { fields: got.fields || {}, files: got.files || {}, unknown: {} };
        const s = record(p, form, String(got.account || '').toLowerCase());
        await sleep(p.chaos.confirmDelayMs || 0);
        return { status: s.accepted ? 200 : 500, type: 'application/json', body: JSON.stringify({ ok: s.accepted }) };
      }
      if (path.startsWith(p.path)) return html(workdayApp(p));
    }
    return html(page('Not found', '<h1>Page not found</h1>'), 404);
  }

  // The HTTP face: POST /__route { method, url, headers, body: base64 } for
  // the browsers' interception, GET /__ledger, POST /__accounts, GET /board
  // (a page on 127.0.0.1 where the extension's board script runs, to wake
  // auto-apply).
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const json = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    try {
      if (req.method === 'POST' && req.url === '/__route') {
        const r = JSON.parse(raw.toString('utf8'));
        const out = await handle({ method: r.method, url: r.url, headers: r.headers || {}, body: Buffer.from(r.body || '', 'base64') });
        return json(200, { ...out, body: out.body == null ? '' : Buffer.from(out.body).toString('base64') });
      }
      if (req.method === 'GET' && req.url === '/__ledger') return json(200, { ledger, refused });
      if (req.method === 'POST' && req.url === '/__accounts') {
        const { host, email, password } = JSON.parse(raw.toString('utf8'));
        accounts.set(`${host} ${String(email).toLowerCase()}`, password);
        return json(200, { ok: true });
      }
      if (req.method === 'GET' && req.url.startsWith('/board'))
        return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page('Sandbox board', '<h1>Apply sandbox</h1><p>This tab wakes auto-apply.</p>'));
      json(404, { error: 'not here' });
    } catch (err) {
      json(500, { error: String(err?.message || err) });
    }
  });
  return { server, ledger, refused, accounts, handle };
}

export async function startSites(port = 0) {
  const sites = createSites();
  await new Promise((done) => sites.server.listen(port, '127.0.0.1', done));
  sites.url = `http://127.0.0.1:${sites.server.address().port}`;
  sites.close = () => new Promise((done) => sites.server.close(done));
  return sites;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const s = await startSites(Number(process.env.SITES_PORT) || 0);
  console.log(`Fake employers on ${s.url} (ledger: ${s.url}/__ledger). Ctrl+C stops.`);
  for (const p of Object.values(POSTINGS)) console.log(`  ${p.system.padEnd(12)} ${p.url}`);
}
