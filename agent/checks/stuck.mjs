// What stopped the agent on Humana, Verizon and Georgetown (2026-12-23), on
// fake pages: node agent/checks/stuck.mjs [case ...]
//
// Real Chromium with the real extension, like e2e.mjs: a stub portal on
// 127.0.0.1, fake employer pages served by Playwright, every other request
// aborted, a temporary agent home. Each case stands alone, so several can run
// at the same time in separate processes (each has its own browser):
//   typed     a box shows the answer but the site never noticed it: typed
//             again with real keys, moved on; the next job there starts so.
//   long      the same with an answer longer than the fill's report keeps:
//             typed whole, never cut short.
//   answer    the site refuses an answer; you give another on the Queue page:
//             it replaces the one in the box.
//   legal     Axos Bank's conviction question, 1,400 characters of notice under
//             it: asked once, and your answer (saved under the part you were
//             shown) is used on the next run.
//   terms     Adobe's "Check this box to confirm the statement above." over
//             ordinary terms: ticked, listed with the statement, not asked.
//   owntick   a box with your own facts: asked once, then ticked as you
//             answered, never asked again.
//   blank     a question you approved blank, for which an answer turned up
//             before sending (WEX): sent blank, as approved.
//   panel     many fields and resumes, a narrow window: our own panel doesn't
//             take the agent's click on Save and Continue.
//   send      an approved application, the same unnoticed box: typed, checked
//             against the approval again, sent once.
//   edited    you changed an answer before approving, and the site's draft
//             brings the old one back: yours is sent.
//   code      an emailed code asked for part-way: read from Gmail, entered.
//   verify    sign-in wants the email verified: the link is opened from Gmail
//             (after one failed look), then signed in.
//   lettertext  Tailscale's Greenhouse form (2026-12-24): a required cover
//             letter upload with "Enter manually". The AI letter goes in the
//             text box, paragraphs kept, and is sent as you edited it.
//   letterpdf an upload that takes only a file: the letter's PDF, and the very
//             one you approved is sent, never a new writing.
//   letterown your own letter for this employer goes in, none is written; one
//             saved for any company isn't used.
//   letteryes  Auto-apply's own way in: "yes" was kept with the job for the
//             cover letter and went in as the letter. The AI's goes in instead.
//   letterfail  no letter this time: the box is asked, with the reason.
import http from 'node:http';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CASES = ['typed', 'long', 'answer', 'legal', 'terms', 'owntick', 'blank', 'panel', 'send', 'edited', 'code', 'verify', 'lettertext', 'letterpdf', 'letterown', 'letteryes', 'letterfail'];
const picked = process.argv.slice(2).length ? process.argv.slice(2) : CASES;
for (const c of picked) if (!CASES.includes(c)) throw new Error(`No case "${c}". One of: ${CASES.join(', ')}`);

const home = mkdtempSync(join(tmpdir(), 'agent-stuck-home-'));
process.env.JOBBOARD_AGENT_HOME = home;
const { Browser } = await import('../lib/chrome.js');
const { DEFAULTS } = await import('../lib/config.js');
const { applyItem } = await import('../lib/pipeline.js');
// No name but this computer's resolves: a tab the extension opens itself (the
// verify link) isn't always caught by the fake pages below.
const { chromium } = await import('playwright-core');
const launch = chromium.launchPersistentContext.bind(chromium);
chromium.launchPersistentContext = (dir, o) => launch(dir, { ...o, args: [...o.args, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });

const SALARY = 'What are your salary expectations for this job?';
const LEGAL =
  'Have you ever been convicted of, plead guilty or no contest to, or entered into a pretrial diversion or similar program concerning, any criminal offense (e.g., a misdemeanor or a felony) involving a crime of dishonesty, breach of trust, money laundering, violence, or a violation of laws pertaining to the illegal manufacture, distribution, or possession of controlled substances? ' +
  'For purposes of this Application, "dishonesty" means directly or indirectly to cheat or defraud, to cheat or defraud for monetary gain or its equivalent, or to wrongfully take property belonging to another in violation of any criminal statute. ' +
  'As used herein, for a conviction to be considered expunged, no one, including law enforcement, can be permitted access to the record, even by court order. ' +
  'If you answered Yes to this question, please note that a criminal conviction may not automatically disqualify you from employment by Axos Bank. As appropriate, factors such as the date, nature, job relatedness, and seriousness of the offense will be considered. ' +
  'You should also be aware that federal and state securities regulators may likewise impose certain statutory or other disqualifications from registration with regulated firms based on these or similar convictions or acts.';
const resume = (id) => ({ id, title: 'Resume ' + id, tags: [], isDefault: id === 'r0', fileName: 'resume.pdf', mimeType: 'application/pdf', sizeBytes: 40 });
const profile = {
  user: { email: 'pat@example.invalid', name: 'Pat Example' },
  profile: {
    schema: 1,
    identity: { firstName: 'Pat', lastName: 'Example' },
    contact: { email: 'pat@example.invalid', phone: '2025550100' },
    address: { city: 'Boston', state: 'MA', country: 'United States' },
    workAuth: {},
  },
  answers: [{ question: SALARY, answer: '130000' }],
  resumes: ['r0', 'r1', 'r2', 'r3', 'r4', 'r5'].map(resume),
};
const summaries = new Map();
const approvedOnes = new Map();
const gmail = { code: 0, link: 0 };
// The board's cover letters: each writing is a new one, with its own id.
const LETTER = 'Dear Fixture Hiring Team,\n\nAt Acme I built payment services in Go.\n\nI would like to talk about the work.\n\nSincerely,\nPat Example';
const letterId = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const letters = { asked: [], files: [], down: false };
// The extension's own auto-apply: the job it is handed, and what it reports.
const auto = { job: null, said: null };
const server = http.createServer((req, res) => {
  const json = (body, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (req.headers.authorization !== 'Bearer test-only') return res.writeHead(401).end();
  if (req.url === '/api/autofill/profile') return json(profile);
  if (req.url === '/api/autofill/workday-login') return json({ email: 'pat@example.invalid', password: 'test-pass-only', updatedAt: '2026-12-09T00:00:00Z' });
  if (req.url === '/api/autofill/gmail/code') return json(++gmail.code < 2 ? { code: null, messageId: null } : { code: '482913', messageId: 'c1' });
  // The first look fails, as a busy board can: the search must go on.
  if (req.url === '/api/autofill/gmail/verify-link')
    return ++gmail.link < 2
      ? json({ error: 'Couldn\'t reach Gmail. Try again shortly.' }, 503)
      : json({ link: 'https://fixture.wd5.myworkdayjobs.com/en-US/site/activate/abc', messageId: 'v1' });
  if (req.url === '/api/autofill/cover') {
    let body = '';
    req.on('data', (c) => (body += c)).on('end', () => {
      letters.asked.push(JSON.parse(body));
      if (letters.down) return json({ error: 'The AI is busy. Try again in a minute.' }, 503);
      json({ id: letterId(letters.asked.length), text: LETTER, note: 'Check the number 87.', fileName: 'Pat Example - Cover Letter - Fixture.pdf' });
    });
    return;
  }
  if (req.url === '/api/autofill/autoapply/next') {
    const job = auto.job;
    auto.job = null;
    return json({ item: job });
  }
  if (/^\/api\/autofill\/autoapply\/[^/]+\/(summary|result)$/.test(req.url)) {
    let body = '';
    req.on('data', (c) => (body += c)).on('end', () => {
      auto.said = JSON.parse(body);
      json({ status: 'prepared' });
    });
    return;
  }
  const file = /^\/api\/autofill\/cover\/([^/]+)\/file$/.exec(req.url);
  if (file) {
    letters.files.push(file[1]);
    return res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename*=UTF-8''Pat%20Example%20-%20Cover%20Letter%20-%20Fixture.pdf" }).end('%PDF-1.4\n% letter ' + file[1] + '\n%%EOF\n');
  }
  const approved = /^\/api\/autofill\/queue\/([^/]+)\/approved$/.exec(req.url);
  if (approved && approvedOnes.has(approved[1])) return json({ summary: approvedOnes.get(approved[1]), summarySha: 'approved' });
  json({ error: 'not here' }, 404);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const portalUrl = 'http://127.0.0.1:' + server.address().port;

// A small Workday: a page of questions, maybe a page asking for a code, then
// Review. `M` is what the site itself knows, apart from what a box shows.
const PAGE = `<!doctype html><html><head><title>Apply - Software Engineer</title></head><body style="margin:0"><div id="app"></div><script>
const app = document.getElementById('app'), at = (x) => location.pathname.includes('/' + x + '/');
const M = { salary: at('edited') ? '130000' : '' };
const tell = (name) => fetch('/__event/' + name, { method: 'POST' });
const field = (id, label, tag) => '<div data-automation-id="formField-' + id + '"><label for="' + id + '">' + label + '*</label><br>' + tag + '</div>';
const input = (id) => '<input id="' + id + '" aria-required="true">';
function render(n) {
  const title = ['', 'Application Questions', 'Security', 'Review'][n];
  let body = '';
  if (n === 1) {
    body = field('fn', 'First Name', input('fn')) + field('ln', 'Last Name', input('ln'));
    if (at('panel')) for (let i = 0; i < 9; i++) body += field('q' + i, 'Question number ' + i + ' about your background', '<textarea id="q' + i + '" aria-required="true">Answered</textarea>');
    else if (at('legal')) body += field('law', ${JSON.stringify(LEGAL)}, '<select id="law" aria-required="true"><option value="">Select One</option><option value="y">Yes</option><option value="n">No</option></select>');
    else if (at('terms') || at('owntick'))
      body += '<div role="group" aria-labelledby="t"><h4 id="t">Terms and Conditions</h4><div><div><div><div data-automation-id="instructionalText"><p>I consent to the processing of my information, as described in that policy.</p><p>I hereby certify that the provided information is true and accurate.</p></div></div></div>' +
        '<div data-automation-id="formField-acceptTermsAndAgreements"><label for="ok">' + (at('terms') ? 'Check this box to confirm the statement above.' : 'I am at least 18 years of age') + '*</label><div><input id="ok" type="checkbox" aria-required="true"></div></div></div></div>';
    else if (at('blank')) body += '<div data-automation-id="formField-nick"><label for="nick">What do your colleagues call you?</label><br><input id="nick"></div>';
    else if (!at('code') && !at('verify')) body += field('sal', ${JSON.stringify(SALARY)}, '<textarea id="sal" aria-required="true">' + M.salary + '</textarea>');
  } else if (n === 2) body = '<p>Enter the 6-digit code we sent you.</p><label for="code">Verification code</label><input id="code" inputmode="numeric" maxlength="6"><button id="go">Continue</button>';
  else body = '<p>Check your application.</p>';
  const foot = n === 2 ? '' : '<div data-automation-id="pageFooter" style="position:fixed;left:0;right:0;bottom:0;height:80px;background:#fff;text-align:right"><button data-automation-id="pageFooterNextButton" style="margin:20px 40px;height:40px;width:150px">' + (n === 3 ? 'Submit' : 'Save and Continue') + '</button></div>';
  app.innerHTML = '<div data-automation-id="applyFlowPage"><h2 data-automation-id="pageHeaderTitle">' + title + '</h2><div data-automation-id="progressBarActiveStep">' + title + '</div>' + body + '<div style="height:120px"></div>' + foot + '</div>';
  const sal = app.querySelector('#sal');
  // Text put in by a script shows, and is never noticed; typing is.
  if (sal) sal.addEventListener('input', (e) => { if (e.isTrusted) M.salary = sal.value; });
  if (n === 2) app.querySelector('#go').addEventListener('click', () => { if (app.querySelector('#code').value === '482913') { tell('code-entered'); render(3); } });
  app.querySelector('[data-automation-id=pageFooterNextButton]')?.addEventListener('click', () => {
    if (app.querySelector('#nick')) M.salary = app.querySelector('#nick').value;
    if (n === 3) { tell('submitted-' + (M.salary || 'none')); app.innerHTML = '<h1>Your application has been submitted</h1>'; return; }
    const bad = sal && (!M.salary || (at('answer') && M.salary !== '145000'));
    if (app.querySelector('#ok') && !app.querySelector('#ok').checked) return void tell('unticked');
    if (bad) {
      tell('refused');
      if (!app.querySelector('#e1')) {
        sal.setAttribute('aria-invalid', 'true'); sal.setAttribute('aria-describedby', 'e1');
        sal.insertAdjacentHTML('afterend', '<p id="e1" data-automation-id="inputAlert">Error: The field ${SALARY} is required and must have a value.</p>');
      }
      return;
    }
    render(at('code') ? 2 : 3);
  });
}
function signIn() {
  app.innerHTML = '<div data-automation-id="signInContent"><h2>Sign In</h2><label for="em">Email Address</label><input id="em" data-automation-id="email" type="text"><label for="pw">Password</label><input id="pw" data-automation-id="password" type="password"><button data-automation-id="signInSubmitButton">Sign In</button><div id="said"></div></div>';
  app.querySelector('button').addEventListener('click', () => {
    if (app.querySelector('#pw').value !== 'test-pass-only') return void tell('empty-sign-in');
    fetch('/__verified').then((r) => r.text()).then((yes) => {
      if (yes === 'yes') { tell('signed-in'); return render(1); }
      tell('unverified');
      app.querySelector('#pw').value = '';
      app.querySelector('#said').innerHTML = '<p data-automation-id="inputAlert">An email has been sent to you. Please verify your account.</p>';
    });
  });
}
if (at('verify')) signIn();
else render(1);
</script></body></html>`;

// Greenhouse's form, its cover letter upload as on Tailscale's: with "Enter
// manually" the typed box joins the file box, which stays; an attached file
// takes the file box's place.
const GREENHOUSE = `<!doctype html><html><head><title>Job Application for Software Engineer, Infrastructure at Fixture</title></head><body>
<h1>Software Engineer, Infrastructure</h1><form id="application-form">
<div class="field-wrapper"><label for="first_name">First Name*</label><input id="first_name" type="text" aria-required="true"></div>
<div class="field-wrapper"><label for="last_name">Last Name*</label><input id="last_name" type="text" aria-required="true"></div>
<div class="field-wrapper"><label for="email">Email*</label><input id="email" type="text" aria-required="true"></div>
<div class="field-wrapper"><div role="group" aria-labelledby="upload-label-cover_letter" aria-required="true" class="file-upload">
<div id="upload-label-cover_letter" class="label upload-label">Cover Letter<span class="required">*</span></div>
<div class="file-upload__wrapper"><div class="button-container"><div class="secondary-button"><button type="button" class="btn btn--pill">Attach</button><label class="visually-hidden" for="cover_letter">Attach</label><input id="cover_letter" type="file" accept=".pdf,.doc,.docx,.txt,.rtf" style="position:absolute;width:1px;height:1px;opacity:0"></div>
<div class="secondary-button" id="manual"><button type="button" class="btn btn--pill" data-testid="cover_letter-text">Enter manually</button></div></div>
<p>Accepted file types: pdf, doc, docx, txt, rtf</p></div></div></div>
<div class="application--submit"><button type="submit" class="btn btn--rounded">Submit application</button></div></form><script>
const $ = (id) => document.getElementById(id), wrap = document.querySelector('.file-upload__wrapper');
let file = null;
if (location.pathname.endsWith('/2')) $('manual').remove();
else $('manual').firstChild.onclick = () => setTimeout(() => {
  if (!$('cover_letter_text')) wrap.insertAdjacentHTML('beforeend', '<div class="text-input-wrapper"><label for="cover_letter_text" class="visually-hidden">Enter manually</label><textarea id="cover_letter_text" aria-required="false"></textarea></div>');
}, 150);
$('cover_letter').onchange = async (e) => {
  const f = e.target.files[0];
  file = { name: f.name, text: await f.text() };
  wrap.innerHTML = '<div class="file-upload__filename"><p>' + f.name + '</p><button type="button" aria-label="Remove file"><svg width="8" height="8"></svg></button></div>';
};
$('application-form').onsubmit = async (e) => {
  e.preventDefault();
  await fetch('/fixture/sent', { method: 'POST', body: JSON.stringify({ first: $('first_name').value, letter: $('cover_letter_text')?.value ?? null, file }) });
  document.body.innerHTML = '<h1>Thank you for applying.</h1>';
};
</script></body></html>`;

const events = [];
const helper = [];
const received = [];
const portal = {
  match: async () => ({ job: {}, checks: [], resumes: [], pick: null }),
  setStatus: async (id, status) => ({ id, status }),
  notify: async () => ({}),
  tailoredList: async () => ({ tailored: [] }),
  putSummary: async (id, summary) => (summaries.set(id, summary), { id, status: 'prepared' }),
  assist: async (_id, page) => (helper.push(page), { step: { type: 'give_up', why: 'Only you can say.' } }),
};
const profileDir = mkdtempSync(join(tmpdir(), 'agent-stuck-'));
const config = { ...DEFAULTS, profileDir, headless: true, portalUrl, agentToken: 'unused', minIntervalMs: 0 };
const browser = new Browser(config, 'check');
// Never reopened with a window here (a security check's fallback,
// test/agent-window.test.mjs): the fake pages would be gone with the browser.
browser.showWindow = async () => false;
// A window as narrow as the one on the user's screen.
const open = browser.open.bind(browser);
browser.open = async (...a) => {
  const page = await open(...a);
  await page.setViewportSize({ width: 769, height: 920 });
  return page;
};
const item = (id, path, status = 'queued') => ({ id, jobId: null, status, company: 'Fixture', title: 'Software Engineer', applyUrl: `https://fixture.wd5.myworkdayjobs.com/en-US/site/job/${path}/SWE_R1/apply` });
const run = (it, accounts = false) => applyItem({ config, portal, browser, item: it, accounts });
const log = () => readFileSync(join(home, 'agent.log'), 'utf8');
const salaryIn = (id) => summaries.get(id)?.fields.find((f) => /salary/i.test(f.label))?.value;
const greenhouse = (id, n, status) => ({ ...item(id, '', status), applyUrl: 'https://job-boards.greenhouse.io/fixture/jobs/' + n });
const letterIn = (id) => summaries.get(id)?.fields.filter((f) => /cover letter/i.test(f.label));
const approve = (id, value) => {
  const s = structuredClone(summaries.get(id));
  if (value) Object.assign(s.fields.find((f) => /salary/i.test(f.label)), { value, edited: true });
  approvedOnes.set(id, s);
};

const cases = {
  async typed() {
    const r = await run(item('t1', 'keys'));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    assert.equal(salaryIn('t1'), '130000');
    assert.equal(helper.length, 0, 'the AI isn’t needed');
    const refused = events.filter((e) => e === 'refused').length;
    assert.ok(refused > 0, 'the site called the filled box empty');
    // The next job at this company: typed before the first Next.
    const again = await run(item('t2', 'keys'));
    assert.equal(again.outcome, 'awaiting_approval', again.note);
    assert.equal(events.filter((e) => e === 'refused').length, refused, 'no Next that doesn’t move, the second time');
  },
  async long() {
    const essay = Array.from({ length: 900 }, (_, i) => 'word' + i).join(' ') + ' 🙂 end.';
    profile.answers[0].answer = essay;
    const r = await run(item('l1', 'keys'));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    assert.equal(await browser.current().evaluate(() => M.salary), essay, 'the whole answer reached the site');
  },
  async answer() {
    const r = await run(item('a1', 'answer'));
    assert.equal(r.outcome, 'needs_you');
    assert.match(r.note, /already in the form, even typed again/, r.note);
    assert.ok(r.questions?.some((q) => /salary/i.test(q.label)), 'asked for another answer');
    const box = helper[0]?.fields.find((f) => /salary/i.test(f.label));
    assert.equal(box?.filled, true, 'the AI is told the box holds an answer');
    assert.equal(JSON.stringify(helper).includes('130000'), false, 'and never which one');
    profile.answers[0].answer = '145000';
    const again = await run(item('a1', 'answer'));
    assert.equal(again.outcome, 'awaiting_approval', again.note);
    assert.equal(salaryIn('a1'), '145000', 'your new answer replaced the old one');
  },
  async legal() {
    profile.answers.length = 1;
    const r = await run(item('g1', 'legal'));
    assert.equal(r.outcome, 'needs_you');
    const q = r.questions?.find((x) => /convicted/.test(x.label));
    assert.ok(q, 'asked: ' + r.note);
    // As the Queue page saves it: the part you were shown, without its tags.
    profile.answers.push({ question: q.label.replace(/\s*\[(?:options|suggestions|where):[^\]]*\]/g, '').trim(), answer: 'No' });
    const again = await run(item('g1', 'legal'));
    assert.equal(again.outcome, 'awaiting_approval', again.note);
    assert.equal(summaries.get('g1').fields.find((f) => /convicted/.test(f.label))?.value, 'No');
    profile.answers.length = 1;
  },
  async terms() {
    const r = await run(item('m1', 'terms'));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    const a = summaries.get('m1').agreements?.find((x) => /statement above/.test(x.label));
    assert.equal(a?.answer, 'Checked');
    assert.match(a?.question || '', /provided information is true and accurate/, 'you read what it confirms');
  },
  async owntick() {
    const r = await run(item('o1', 'owntick'));
    assert.equal(r.outcome, 'needs_you', 'a fact about you is asked: ' + r.note);
    const q = r.questions?.find((x) => /18 years/.test(x.label));
    profile.answers.push({ question: q.label.replace(/\s*\[(?:options|suggestions|where):[^\]]*\]/g, '').trim(), answer: 'yes' });
    const again = await run(item('o1', 'owntick'));
    profile.answers.length = 1;
    assert.equal(again.outcome, 'awaiting_approval', again.note);
  },
  async blank() {
    profile.answers.length = 1;
    const r = await run(item('b1', 'blank'));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    approve('b1');
    profile.answers.push({ question: 'What do your colleagues call you?', answer: 'Patty' });
    const sent = await run(item('b1', 'blank', 'approved'));
    profile.answers.length = 1;
    assert.equal(sent.outcome, 'submitted', sent.note);
    assert.deepEqual(events.filter((e) => /^submitted/.test(e)), ['submitted-none'], 'blank, as you approved it');
  },
  async panel() {
    const r = await run(item('p1', 'panel'));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    assert.match(log(), /next pressed click/, 'a normal click reached the button: ' + log().split('\n').filter((l) => /next/.test(l)).join('; '));
    const shown = await browser.current().evaluate(() => document.querySelectorAll('div[style*="display: none"]').length);
    assert.equal(shown, 0, 'the panel comes back after the press');
  },
  async send() {
    await run(item('s1', 'send'));
    approve('s1');
    const r = await run(item('s1', 'send', 'approved'));
    assert.equal(r.outcome, 'submitted', r.note);
    assert.deepEqual(events.filter((e) => /^submitted/.test(e)), ['submitted-130000'], 'sent once, with your answer');
  },
  async edited() {
    const r = await run(item('e1', 'edited'));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    approve('e1', '145000');
    const sent = await run(item('e1', 'edited', 'approved'));
    assert.equal(sent.outcome, 'submitted', sent.note);
    // The site took the change only if it was noticed; else it was typed.
    assert.deepEqual(events.filter((e) => /^submitted/.test(e)), ['submitted-145000'], 'your changed answer was sent');
  },
  async code() {
    const r = await run(item('c1', 'code'), true);
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    assert.ok(events.includes('code-entered'), 'the code from Gmail was entered');
  },
  async verify() {
    const r = await run(item('v1', 'verify'), true);
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    const order = events.filter((e) => ['unverified', 'activated', 'signed-in', 'empty-sign-in'].includes(e));
    assert.deepEqual(order, ['unverified', 'activated', 'signed-in'], 'verified from Gmail, then signed in with the password put back');
  },
  async lettertext() {
    const r = await run(greenhouse('lt', 1));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    const [f, ...more] = letterIn('lt');
    assert.equal(more.length, 0, 'one cover letter to read, not the unused file box too');
    assert.deepEqual([f.type, f.group, f.value, f.required], ['textarea', 'drafted', LETTER, true], JSON.stringify(f));
    assert.match(f.reason, /read it before you approve.*Check the number 87/);
    assert.match(letters.asked[0].title, /Infrastructure/);
    // Changed by you before approving.
    const s = structuredClone(summaries.get('lt'));
    const mine = LETTER.replace('payment services', 'the billing system');
    Object.assign(s.fields.find((x) => /cover letter/i.test(x.label)), { value: mine, edited: true });
    approvedOnes.set('lt', s);
    const sent = await run(greenhouse('lt', 1, 'approved'));
    assert.equal(sent.outcome, 'submitted', sent.note);
    assert.deepEqual(received, [{ first: 'Pat', letter: mine, file: null }], 'your text, its paragraphs, and no file');
    assert.equal(letters.asked.length, 1, 'nothing written after you approved');
  },
  async letterpdf() {
    const r = await run(greenhouse('lp', 2));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    const [f, ...more] = letterIn('lp');
    assert.equal(more.length, 0);
    assert.deepEqual([f.type, f.group, f.value, f.letter], ['file', 'filled', 'Pat Example - Cover Letter - Fixture.pdf', letterId(1)], JSON.stringify(f));
    approve('lp');
    const sent = await run(greenhouse('lp', 2, 'approved'));
    assert.equal(sent.outcome, 'submitted', sent.note);
    assert.equal(received.length, 1);
    assert.match(received[0].file.text, new RegExp('letter ' + letterId(1)), 'the one you approved');
    assert.equal(letters.asked.length, 1, 'nothing written after you approved');
    assert.ok(letters.files.every((id) => id === letterId(1)));
  },
  async letterown() {
    profile.answers.push({ question: 'Cover Letter', answer: 'For anyone.' });
    const mine = 'Dear Fixture team,\n\nI wrote this one myself.';
    profile.answers.push({ question: 'Cover Letter*', answer: mine, company: 'Fixture' });
    const r = await run(greenhouse('lo', 1));
    assert.equal(r.outcome, 'awaiting_approval', r.note);
    assert.equal(letterIn('lo')[0].value, mine, JSON.stringify(letterIn('lo')));
    assert.equal(letters.asked.length, 0, 'yours is there: none written');
    profile.answers.pop();
    const again = await run(greenhouse('lo2', 1));
    profile.answers.length = 1;
    assert.equal(again.outcome, 'awaiting_approval', again.note);
    assert.equal(letterIn('lo2')[0].value, LETTER, 'not the one saved for any company');
  },
  async letteryes() {
    auto.said = null;
    auto.job = {
      id: letterId(900), task: 'fill', url: 'https://job-boards.greenhouse.io/fixture/jobs/1', company: 'Fixture', title: 'Software Engineer', resumeId: null,
      answers: [{ label: 'Cover Letter', value: 'yes', type: 'textarea', n: 0 }],
    };
    // The window the extension opens can start before the fake pages do.
    const caught = async (page) => {
      await page.waitForTimeout(700).catch(() => {});
      if (!/greenhouse/.test(page.url())) await page.goto('https://job-boards.greenhouse.io/fixture/jobs/1').catch(() => {});
    };
    browser.context.on('page', caught);
    assert.equal((await browser.wakeAutoApply()).ok, true);
    for (let i = 0; i < 120 && !auto.said; i++) await new Promise((r) => setTimeout(r, 500));
    browser.context.off('page', caught);
    const f = auto.said?.summary?.fields.find((x) => /cover letter/i.test(x.label));
    assert.deepEqual([f?.value, f?.group], [LETTER, 'drafted'], JSON.stringify(f || auto.said));
    assert.equal(letters.asked.length, 1);
  },
  async letterfail() {
    letters.down = true;
    const r = await run(greenhouse('lf', 1));
    letters.down = false;
    assert.equal(r.outcome, 'needs_you', r.note);
    assert.ok(r.questions?.some((q) => /cover letter/i.test(q.label)), 'asked: ' + JSON.stringify(r.questions));
    assert.match(letterIn('lf')?.[0]?.reason || r.note, /The AI is busy/, r.note);
  },
};

let failed = 0;
let verified = false;
try {
  const ctx = await browser.start();
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(portalUrl) || url.startsWith('chrome-extension:')) return route.continue();
    if (url === 'https://job-boards.greenhouse.io/fixture/sent') {
      received.push(JSON.parse(route.request().postData()));
      return route.fulfill({ status: 204, body: '' });
    }
    if (url.startsWith('https://job-boards.greenhouse.io/fixture/jobs/')) return route.fulfill({ contentType: 'text/html', body: GREENHOUSE });
    if (!url.startsWith('https://fixture.wd5.myworkdayjobs.com/')) return route.abort();
    if (url.endsWith('/__verified')) return route.fulfill({ body: verified ? 'yes' : 'no' });
    if (url.includes('/__event/')) {
      events.push(url.split('/__event/')[1]);
      return route.fulfill({ status: 204, body: '' });
    }
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  // The tab the extension opens for the verify link: the employer's side of it.
  ctx.on('page', () => {
    if (gmail.link < 2 || verified) return;
    verified = true;
    events.push('activated');
  });
  const sw = await browser.worker();
  const popup = await ctx.newPage();
  await popup.goto(new URL('/popup.html', sw.url()).href);
  await popup.locator('#connectCard summary').click();
  await popup.locator('#portalUrl').fill(portalUrl);
  await popup.locator('#autofillToken').fill('test-only');
  await popup.locator('#connect').click();
  await popup.locator('#account', { hasText: 'pat@example.invalid' }).waitFor({ timeout: 20_000 });
  await popup.close();
  for (const name of picked) {
    events.length = 0;
    helper.length = 0;
    received.length = letters.asked.length = letters.files.length = 0;
    profile.answers.length = 1;
    profile.answers[0].answer = '130000';
    const t = Date.now();
    try {
      await cases[name]();
      console.log(`ok ${name} (${Math.round((Date.now() - t) / 1000)} s)`);
    } catch (err) {
      failed++;
      console.log(`not ok ${name} (${Math.round((Date.now() - t) / 1000)} s):`, String(err?.message || err).slice(0, 700));
      console.log('  events:', events.join(', '));
    }
  }
} finally {
  await browser.close();
  server.close();
  rmSync(profileDir, { recursive: true, force: true });
  if (process.env.E2E_KEEP) console.log('kept home:', home);
  else rmSync(home, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
