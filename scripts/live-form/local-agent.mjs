// Local test of the apply agent on live postings: nothing reaches a company.
//
// The agent code and extension from this working tree, headless Chromium
// (no window; --visible shows one), the local board (Rust API on :4100, web app on :5173) and a test
// account of its own (dev sign-in, made-up applicant). It watches that
// account's local Queue like `npm run watch` does, and never touches the
// installed agent (~/.jobboard-agent) or the live board.
//
// Every request a job site's page sends with the test account's details
// (its profile's name, email or phone, the made-up applicant) or with any
// file is blocked; page loads go through. With your own local account
// (--email=you@…), every request with a body is blocked, whatever it holds:
// your details never leave this computer, and multi-step forms stop where a
// step would be saved. Applications you approve on the
// local Queue are never sent in this mode. accounts, drafts and tailoring
// are off; the AI helper (visual navigation) is on, through the local API.
//
// Needs: docker compose up -d api, and the web app (npm --prefix web run dev,
// with BOARD_API=https://job-two-xi.vercel.app for live listings). Then:
//
//   node scripts/live-form/local-agent.mjs [jobs.txt] [--email=you@example.com] [--visible] [--once]
//
// jobs.txt (optional): job links to queue first, one per line. Sign in to
// http://localhost:5173 with the email it prints (local email sign-in) to
// queue more ("Paste any job's link") and read what it filled. Ctrl+C stops.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = process.env.LOCAL_API || 'http://127.0.0.1:4100';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(API)) throw new Error('LOCAL_API must be the local API (http://127.0.0.1:<port>).');
const args = process.argv.slice(2);
const TEST_EMAIL = 'agent-local@example.test';
const EMAIL = (args.find((a) => a.startsWith('--email='))?.slice(8) || process.env.LOCAL_AGENT_EMAIL || TEST_EMAIL).trim().toLowerCase();
// A made-up account (example.test) gets the made-up applicant; yours is never changed.
const TEST_ACCOUNT = EMAIL.endsWith('@example.test');
const HEADLESS = !args.includes('--visible');
const ONCE = args.includes('--once');
const jobsFile = args.find((a) => !a.startsWith('--'));
const EVERY_MS = 20_000;

const home = process.env.JOBBOARD_AGENT_HOME || join(tmpdir(), 'jobboard-agent-local');
mkdirSync(home, { recursive: true });
process.env.JOBBOARD_AGENT_HOME = home;
const mod = (p) => import(pathToFileURL(join(REPO, p)).href);
const { Browser } = await mod('agent/lib/chrome.js');
const { DEFAULTS } = await mod('agent/lib/config.js');
const { applyItem, line } = await mod('agent/lib/pipeline.js');
const { Portal } = await mod('agent/lib/portal.js');
const say = (...a) => console.log(`[${new Date().toLocaleTimeString()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── The local board, as the test account ───────────────────────────────
let cookie = '';
async function call(path, { method = 'GET', body, form, bearer } = {}) {
  const headers = { 'X-Requested-With': 'fetch', Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  else if (cookie) headers.Cookie = cookie;
  const res = await fetch(API + path, { method, headers, body: form || (body ? JSON.stringify(body) : undefined) });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
async function must(path, opts) {
  let r = await call(path, opts);
  if (r.status === 401 && !opts?.bearer) {
    await signIn();
    r = await call(path, opts);
  }
  if (r.status >= 400) throw new Error(`${opts?.method || 'GET'} ${path}: ${r.status} ${r.text.slice(0, 200)}`);
  return r.json;
}
async function signIn() {
  // An empty name keeps an existing account's name (the dev sign-in sets it).
  const r = await call('/api/auth/dev-login', { method: 'POST', body: { email: EMAIL, name: TEST_ACCOUNT ? 'Testa Probe' : '' } });
  if (r.status >= 400) throw new Error(`Local sign-in failed (${r.status}). Is the local API running? ${r.text.slice(0, 160)}`);
}

const MADE_UP = {
  identity: { firstName: 'Testa', middleName: '', lastName: 'Probe', preferredName: '', pronouns: '' },
  contact: { email: 'testa.probe@example.com', phone: '+1 617 555 0123', phoneCountryCode: '+1' },
  address: { line1: '1 Example St', line2: '', city: 'Boston', state: 'MA', postalCode: '02115', country: 'United States' },
  links: { linkedin: 'https://www.linkedin.com/in/testa-probe', github: 'https://github.com/testa-probe', portfolio: '', website: '' },
  workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: true, visaStatus: 'f1_opt', optEndDate: '2027-06', citizenship: 'India', clearance: 'none' },
  preferences: { relocate: true, earliestStart: '2027-01-15', workMode: 'hybrid', salaryExpectation: '', textMessages: false, inOffice: true, travel: 25, noticeWeeks: 2 },
  skills: ['Python', 'SQL', 'JavaScript', 'React', 'AWS'],
  education: [{ school: 'Boston University', degree: 'Master of Science', field: 'Computer Science', gpa: '', startDate: '2024-09', endDate: '2026-05' }],
  experience: [{ company: 'Example Co', title: 'Software Engineer Intern', location: 'Boston, MA', startDate: '2025-06', endDate: '2025-08', current: false, description: 'Built data pipelines in Python and SQL' }],
  languages: [{ name: 'English', level: 'fluent' }],
  certifications: [],
  eeo: { gender: 'decline', hispanicLatino: 'decline', race: 'decline', veteran: 'decline', disability: 'decline' },
  misc: { over18: true, howDidYouHear: 'LinkedIn', driversLicense: true },
};
function testResume() {
  const lines = ['Testa Probe', 'testa.probe@example.com | +1 617 555 0123 | Boston, MA', 'Made-up applicant for testing. Not a real person.', '', 'EDUCATION', 'Boston University - M.S. Computer Science, 2026', '', 'EXPERIENCE', 'Example Co - Software Engineer Intern, 2025', '- Built data pipelines in Python and SQL', '', 'SKILLS', 'Python, SQL, JavaScript, React, AWS'];
  const stream = 'BT /F1 11 Tf 72 740 Td 14 TL ' + lines.map((l) => `(${l}) '`).join(' ') + ' ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// What must never leave this computer: the made-up applicant and whatever
// the test account's profile holds now (you may edit it on the local board).
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let BLOCK = /testa|probe@|example\.com|6175550123|617[ .)\-]*555|1 example st|%PDF|Testa-Probe/i;
async function refreshBlock() {
  const p = (await must('/api/me/profile')).profile || {};
  const words = [p.identity?.firstName, p.identity?.lastName, p.contact?.email, p.address?.line1]
    .map((s) => String(s || '').trim()).filter((s) => s.length >= 3).map(escape);
  const digits = String(p.contact?.phone || '').replace(/\D/g, '').slice(-7);
  if (digits.length === 7) words.push(digits.slice(0, 3) + '[^0-9]{0,3}' + digits.slice(3));
  BLOCK = new RegExp(['testa', 'probe@', 'example\\.com', '6175550123', '617[ .)\\-]*555', '1 example st', '%PDF', 'Testa-Probe', ...words].join('|'), 'i');
}

const stateFile = join(home, 'local-agent-state.json');
// Tokens per test account, so another LOCAL_AGENT_EMAIL never reuses them.
const saved = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
const state = (saved[EMAIL] ||= {});
const resultsFile = join(home, 'local-results.json');
const results = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : [];
const blocked = [];

await signIn();
const current = await must('/api/me/profile');
if (TEST_ACCOUNT && !current.profile?.identity?.firstName) {
  await must('/api/me/profile', { method: 'PUT', body: { profile: { ...current.profile, ...MADE_UP }, version: current.version } });
  say('made-up profile saved');
}
const resumes = await must('/api/me/resumes');
if (TEST_ACCOUNT && !(resumes?.resumes || []).length) {
  const form = new FormData();
  form.append('file', new Blob([testResume()], { type: 'application/pdf' }), 'Testa-Probe-Resume.pdf');
  form.append('title', 'Test resume');
  await must('/api/me/resumes', { method: 'POST', form });
  say('made-up resume uploaded');
}
await refreshBlock();
if (!state.agentToken || (await call('/api/agent/queue', { bearer: state.agentToken })).status !== 200) {
  state.autofillToken = (await must('/api/me/tokens', { method: 'POST', body: { label: 'local agent test' } })).token;
  state.agentToken = (await must('/api/me/agent-tokens', { method: 'POST', body: { label: 'local agent test' } })).token;
  writeFileSync(stateFile, JSON.stringify(saved));
}
if (jobsFile) {
  const links = readFileSync(jobsFile, 'utf8').split(/\r?\n/).map((l) => l.trim().split(/\s+/).pop()).filter((l) => /^https:\/\//.test(l));
  const have = new Set(((await must('/api/me/queue')).items || []).map((i) => i.applyUrl || i.apply_url));
  let added = 0;
  for (const url of links.filter((u) => !have.has(u))) {
    const r = await call('/api/me/queue', { method: 'POST', body: { url } });
    if (r.status < 400) added++;
    else say('could not queue', url, r.status, r.text.slice(0, 120));
  }
  say(`queued ${added} of ${links.length} links`);
}

// ─── The agent ──────────────────────────────────────────────────────────
const config = {
  ...DEFAULTS, portalUrl: API, agentToken: state.agentToken, extensionToken: state.autofillToken, profileDir: join(home, 'chrome-profile'), extensionDir: join(REPO, 'extension'),
  headless: HEADLESS, browser: 'chromium', accounts: false, assist: true, drafts: false, tailor: 'off', minIntervalMs: 0,
};
const portal = new Portal(config);
const browser = new Browser(config, 'watch');
async function startBrowser() {
  if (browser.context) return;
  const ctx = await browser.start();
  await ctx.route('**/*', (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(API) || /^(?:chrome-extension|data|blob):/.test(url)) return route.continue();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return route.continue();
    const u = new URL(url);
    // A site's own browser check (Cloudflare, AWS WAF) carries no form data.
    if (u.pathname.startsWith('/cdn-cgi/challenge-platform/') || /(^|\.)awswaf\.com$/.test(u.hostname)) return route.continue();
    const buf = req.postDataBuffer();
    const type = req.headers()['content-type'] || '';
    const body = buf ? buf.toString('latin1') : '';
    let decoded = body;
    try { decoded = decodeURIComponent(body.replace(/\+/g, ' ')); } catch {}
    const carries = /multipart\/form-data|application\/octet-stream|application\/pdf/i.test(type) || BLOCK.test(body) || BLOCK.test(decoded) || BLOCK.test(url) ||
      (!TEST_ACCOUNT && !!buf?.length);
    if (!carries) return route.continue();
    blocked.push(req.method() + ' ' + url.slice(0, 140));
    say(`  blocked (${TEST_ACCOUNT ? 'test data' : 'your data stays here'}):`, req.method(), u.host + u.pathname.slice(0, 60));
    return route.abort('blockedbyclient');
  });
  // The agent connects its own extension with extensionToken (no window needed).
  const status = await browser.status();
  if (!status.connected) throw new Error('The extension did not connect to the local board' + (status.connectError ? ` (${status.connectError})` : '') + '.');
  say(`agent browser ready (extension ${status.version}, connected ${status.connected}, ${HEADLESS ? 'headless' : 'visible window'})`);
}

for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, async () => {
    say('Stopping.');
    await browser.close().catch(() => {});
    process.exit(0);
  });

say(`Local apply agent ${JSON.parse(readFileSync(join(REPO, 'agent', 'package.json'), 'utf8')).version} watching the local Queue of ${EMAIL}`);
say(`Board: http://localhost:5173 (sign in with ${EMAIL}). Agent files: ${home}. Ctrl+C stops.`);
const toldApproved = new Set();
for (;;) {
  try {
    await refreshBlock();
    const items = (await portal.queue()).items || [];
    for (const i of items.filter((x) => x.status === 'approved' && !toldApproved.has(x.id))) {
      toldApproved.add(i.id);
      say(`Not sending ${i.company}: approved applications are never sent in this local test.`);
    }
    for (const item of items.filter((x) => x.status === 'queued')) {
      const claim = await portal.claim(item.id);
      if (!claim.claimed) { say(`skipped ${item.company}: ${claim.reason}`); continue; }
      await startBrowser();
      say(`→ ${item.company}: ${item.title} (${item.applyUrl})`);
      const r = await applyItem({ config, portal, browser, item, accounts: false });
      say('  ' + line(r));
      results.push({ at: new Date().toISOString(), company: item.company, url: item.applyUrl, outcome: r.outcome, note: r.note, pages: r.pages, finalUrl: r.url });
      writeFileSync(resultsFile, JSON.stringify(results, null, 1));
    }
  } catch (err) {
    say('! pass failed:', String(err?.message || err).slice(0, 300));
  }
  if (ONCE) break;
  await sleep(EVERY_MS);
}
await browser.close().catch(() => {});
process.exit(0);
