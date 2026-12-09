// End-to-end check of the apply agent, opt-in: node agent/test/e2e.live.mjs
//
// Real Chromium with the real extension, a stub portal on 127.0.0.1 and a
// fake Greenhouse page served by Playwright (nothing reaches a real
// employer: every other request is aborted). It checks that:
//   1. a complete form is filled by the extension through agentFill, every
//      rule passes, and Submit is pressed once and confirmed;
//   2. a form with a required question the profile can't answer is filled,
//      decided needs_you, and never submitted.
import http from 'node:http';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Browser } from '../lib/chrome.js';
import { DEFAULTS } from '../lib/config.js';
import { decide } from '../lib/rules.js';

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
const server = http.createServer((req, res) => {
  asked.push(req.method + ' ' + req.url);
  if (req.headers.authorization !== 'Bearer test-only') return res.writeHead(401).end();
  if (req.url === '/api/autofill/profile') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(profile));
  if (req.url === '/api/autofill/resumes/sample/file')
    return res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="resume.pdf"' }).end(PDF);
  res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"not here"}');
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const portal = 'http://127.0.0.1:' + server.address().port;

function form(extra = '') {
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
const submits = [];
const profileDir = mkdtempSync(join(tmpdir(), 'agent-e2e-'));
const config = { ...DEFAULTS, mode: 'submit', profileDir, headless: true, portalUrl: portal, agentToken: 'unused', minIntervalMs: 0 };
const browser = new Browser(config);
let failed = false;
try {
  const ctx = await browser.start();
  let page = 'complete';
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(portal) || url.startsWith('chrome-extension:')) return route.continue();
    if (url.startsWith('https://job-boards.greenhouse.io/fixture/jobs/1/submit')) {
      submits.push(route.request().postData() || '');
      return route.fulfill({ contentType: 'text/html', body: '<h1>Thank you for applying to Fixture!</h1>' });
    }
    if (url.startsWith('https://job-boards.greenhouse.io/fixture/jobs/1'))
      return route.fulfill({
        contentType: 'text/html',
        body: form(page === 'question' ? '<div class="field-wrapper"><label for="q1">Describe your favourite compiler optimisation *</label><textarea id="q1" name="q1" required></textarea></div>' : ''),
      });
    return route.abort();
  });

  // Connect the extension to the stub portal, as a person would in the popup.
  const sw = await browser.worker();
  const popup = await ctx.newPage();
  await popup.goto(new URL('/popup.html', sw.url()).href);
  await popup.locator('#connectCard summary').click();
  await popup.locator('#portalUrl').fill(portal);
  await popup.locator('#autofillToken').fill('test-only');
  await popup.locator('#connect').click();
  await popup.locator('#account', { hasText: 'pat@example.invalid' }).waitFor({ timeout: 20_000 });
  await popup.close();
  const status = await browser.status();
  assert.equal(status.connected, true, 'agentStatus says connected');

  const match = { job: { id: 1, titleOnly: false }, checks: [], resumes: [{ id: 'sample', readable: true, score: 90 }], pick: { resumeId: 'sample', weak: false } };
  const review = { verdict: 'strong', concerns: [] };

  // 1. Complete form: filled, decided submit, submitted once, confirmed.
  await browser.open('https://job-boards.greenhouse.io/fixture/jobs/1');
  const fill = await browser.fill({ resumeId: 'sample' });
  assert.equal(fill?.ok, true, 'fill ran: ' + JSON.stringify(fill));
  const byLabel = Object.fromEntries(fill.fields.map((f) => [f.label.replace(/\s*\*$/, ''), f]));
  assert.equal(byLabel['First Name']?.value, 'Pat');
  assert.equal(byLabel['Email']?.value, 'pat@example.invalid');
  assert.equal(byLabel['Resume/CV']?.group, 'Filled', 'resume attached: ' + JSON.stringify(byLabel['Resume/CV']));
  const look = await browser.inspect();
  assert.equal(look.submitButtons, 1);
  assert.equal(look.captcha, false);
  const d = decide({ config, item: { id: 'i1', status: 'prepared', jobId: 1 }, match, review, fill, page: look, submitsLeft: 3 });
  assert.deepEqual(d.reasons, [], 'no reasons');
  assert.equal(d.submit, true);
  const sent = await browser.submit();
  assert.equal(sent.confirmed, true, JSON.stringify(sent));
  assert.equal(submits.length, 1, 'pressed once');
  assert.match(submits[0], /Pat/);
  console.log('ok 1 - complete form filled, decided submit, submitted once and confirmed');

  // 2. A required question nobody answered: needs_you, never submitted.
  page = 'question';
  await browser.open('https://job-boards.greenhouse.io/fixture/jobs/1');
  const fill2 = await browser.fill({ resumeId: 'sample' });
  assert.equal(fill2?.ok, true);
  const q = fill2.fields.find((f) => /compiler/.test(f.label));
  assert.equal(q?.group, 'Needs you', JSON.stringify(q));
  const d2 = decide({ config, item: { id: 'i2', status: 'prepared', jobId: 1 }, match, review, fill: fill2, page: await browser.inspect(), submitsLeft: 3 });
  assert.equal(d2.submit, false);
  assert.equal(d2.next, 'needs_you');
  assert.equal(submits.length, 1, 'not pressed');
  console.log('ok 2 - unanswered required question decided needs_you, not submitted');
  console.log('portal requests:', asked.join(', '));
} catch (err) {
  failed = true;
  console.error('not ok -', err);
} finally {
  await browser.close();
  server.close();
  rmSync(profileDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
