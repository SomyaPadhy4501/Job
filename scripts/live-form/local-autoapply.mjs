// Local end-to-end auto-apply test: the real extension in a throwaway Chrome
// profile, the local job board (localhost:5173 → API :4100), a made-up test
// account, and live job postings. The extension fills each application in a
// background window up to "Approval needed"; nothing is ever approved.
// Every request a job site's page sends with the made-up applicant in it, or
// a file (uploads, submits, "Next" on a multi-step form), is blocked, so no
// test data reaches a company; page loads go through. Page alerts are closed.
//
// Needs the local API (docker compose up -d api) and web app (npm --prefix web
// run dev). Chrome no longer loads an extension from the command line, so it
// goes in through the DevTools pipe (Extensions.loadUnpacked).
//
//   node scripts/live-form/local-autoapply.mjs <jobs.txt> <out.json> [noresume]
//
// jobs.txt: one "<name> <job link>" per line. "noresume": the test account
// has no resume (Workable hides its form while it reads an uploaded one, and
// uploads are blocked here). "approve": what reaches Approval needed is
// approved, to run the submit step (its Submit request is blocked). Each
// run's summary lands in out.json.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [jobsFile, outFile, mode = ''] = process.argv.slice(2);
const NO_RESUME = mode === 'noresume';
// "approve": what reaches Approval needed is approved, so the extension runs
// its submit step too. Submit's own request carries the made-up applicant,
// so it is blocked like everything else: nothing reaches the company.
const APPROVE = mode === 'approve';
// FAKE_UPLOADS=1: uploads get a made-up "stored" reply instead of being
// refused (nothing is sent either way).
const FAKE_UPLOADS = !!process.env.FAKE_UPLOADS;
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const HERE = path.dirname(fileURLToPath(import.meta.url));
// EXT_DIR: another copy of the extension (one with debug logging, say).
const EXT = process.env.EXT_DIR || path.resolve(HERE, '..', '..', 'extension');
const BOARD = 'http://localhost:5173';
const jobs = readFileSync(jobsFile, 'utf8').trim().split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const dir = mkdtempSync(path.join(tmpdir(), 'local-autoapply-'));
const chrome = spawn(
  CHROME,
  ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,900',
    // A headless browser's own user agent gets SmartRecruiters' robot check (DataDome).
    '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
);
const toChrome = chrome.stdio[3],
  fromChrome = chrome.stdio[4];
let nextId = 0;
const pending = new Map();
const listeners = [];
function send(method, params = {}, sessionId) {
  const msg = { id: ++nextId, method, params, ...(sessionId ? { sessionId } : {}) };
  toChrome.write(JSON.stringify(msg) + '\0');
  return new Promise((resolve, reject) => pending.set(msg.id, { resolve, reject, method }));
}
let buf = '';
fromChrome.on('data', (d) => {
  buf += d;
  for (let i; (i = buf.indexOf('\0')) >= 0; ) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(p.method + ': ' + m.error.message)) : p.resolve(m.result);
    } else for (const l of listeners) l(m);
  }
});

// ─── Blocking what would carry test data to a job site ───────────────────
const blocked = [];
const timeline = [];
const local = (u) => /^(?:localhost|127\.0\.0\.1)$/.test(new URL(u).hostname) || u.startsWith('chrome-extension:') || u.startsWith('data:') || u.startsWith('blob:');
listeners.push(async (m) => {
  if (m.method === 'Target.attachedToTarget') {
    const s = m.params.sessionId,
      t = m.params.targetInfo;
    try {
      // A frame the page opens (a CAPTCHA's), for the timeline.
      if (t.type === 'iframe') timeline.push({ at: Date.now(), frame: (t.url || '').slice(0, 160) });
      if (['page', 'iframe'].includes(t.type)) {
        await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, s);
        await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, s);
        if (t.type === 'page') {
          await send('Runtime.enable', {}, s);
          await send('Page.enable', {}, s);
        }
      }
    } catch {}
    send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {});
  }
  // The extension's own words in a run window ([auto-apply], [Job autofill]) and page errors.
  if (m.method === 'Runtime.consoleAPICalled') {
    const text = (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    if (/\[(?:auto-apply|Job autofill)\]/.test(text)) timeline.push({ at: Date.now(), console: text.slice(0, 300) });
  }
  // A page's alert or confirm (HPE's, when its upload is blocked) freezes it: logged and closed.
  if (m.method === 'Page.javascriptDialogOpening') {
    timeline.push({ at: Date.now(), dialog: (m.params.type + ': ' + m.params.message).slice(0, 200), url: m.params.url.slice(0, 120) });
    send('Page.handleJavaScriptDialog', { accept: true }, m.sessionId).catch(() => {});
  }
  if (m.method === 'Target.targetInfoChanged' && m.params.targetInfo.type === 'page') {
    const u = m.params.targetInfo.url;
    if (!/^(?:chrome-extension|about|http:\/\/localhost)/.test(u)) timeline.push({ at: Date.now(), page: u.slice(0, 160) });
  }
  if (m.method === 'Fetch.requestPaused') {
    const { requestId, request } = m.params;
    // Only what carries the made-up applicant or a file is stopped: page
    // loads (Ashby and Gem read their pages with POSTs) go through.
    const body = request.postData || '';
    const read = ['GET', 'HEAD', 'OPTIONS'].includes(request.method) || local(request.url);
    const carries =
      (request.hasPostData && !request.postData) ||
      /multipart\/form-data/i.test(request.headers?.['Content-Type'] || request.headers?.['content-type'] || '') ||
      /testa|probe@|example\.com|6175550123|617[ .)-]*555|1 example st|%PDF|Testa-Probe/i.test(body);
    const file = (request.hasPostData && !request.postData) || /multipart\/form-data/i.test(request.headers?.['Content-Type'] || request.headers?.['content-type'] || '') || /%PDF/.test(body);
    if (read || !carries) send('Fetch.continueRequest', { requestId }, m.sessionId).catch(() => {});
    else if (FAKE_UPLOADS && file) {
      // FAKE_UPLOADS=1: an upload is answered here as if the site stored it
      // (the file never leaves this machine), so a form that needs one
      // (SmartRecruiters' "Resume *") can go on to its next step.
      const name = new URL(request.url).searchParams.get('filename') || 'resume.pdf';
      const reply = { id: 'local-test-file', fileId: 'local-test-file', fileName: name, name, attachmentType: 'RESUME' };
      blocked.push('faked ' + request.method + ' ' + request.url.slice(0, 110));
      send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(reply)).toString('base64') }, m.sessionId).catch(() => {});
    } else {
      blocked.push(request.method + ' ' + request.url.slice(0, 120));
      send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, m.sessionId).catch(() => {});
    }
  }
});

// A one-page PDF resume for the made-up applicant.
function testResume() {
  const lines = ['Testa Probe', 'testa.probe@example.com | +1 617 555 0123 | Boston, MA', 'Made-up applicant for testing. Not a real person.', '', 'EDUCATION', 'Boston University - M.S. Computer Science, 2026', '', 'EXPERIENCE', 'Example Co - Software Engineer Intern, 2025', '- Built data pipelines in Python and SQL', '', 'SKILLS', 'Python, SQL, JavaScript, React, AWS'];
  const stream = 'BT /F1 11 Tf 72 740 Td 14 TL ' + lines.map((l) => `(${l}) '`).join(' ') + ' ET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function page(url) {
  const { targetId } = await send('Target.createTarget', { url });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  return { targetId, sessionId };
}
async function evaluate(sessionId, expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

let result = { jobs: [], blocked, timeline };
try {
  const { id: extId } = await send('Extensions.loadUnpacked', { path: EXT });
  log('extension loaded', extId);
  await send('Target.setDiscoverTargets', { discover: true });
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });

  // The board, signed in as a made-up test account.
  const board = await page(BOARD + '/');
  await sleep(2500);
  const email = `autoapply-test-${Date.now()}@example.test`;
  const api = (p, init = {}) =>
    `fetch(${JSON.stringify(p)}, Object.assign({ credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' } }, ${JSON.stringify(init)})).then(async (r) => ({ status: r.status, body: await r.text() }))`;
  const call = async (p, init) => {
    const r = await evaluate(board.sessionId, api(p, init));
    let body = null;
    try {
      body = JSON.parse(r.body);
    } catch {}
    if (r.status >= 400) throw new Error(`${init?.method || 'GET'} ${p}: ${r.status} ${r.body.slice(0, 200)}`);
    return body;
  };
  await call('/api/auth/dev-login', { method: 'POST', body: JSON.stringify({ email, name: 'Testa Probe' }) });
  log('signed in as', email);

  // A made-up profile.
  const current = await call('/api/me/profile');
  const profile = {
    ...current.profile,
    identity: { firstName: 'Testa', middleName: '', lastName: 'Probe', preferredName: '', pronouns: '' },
    contact: { email: 'testa.probe@example.com', phone: '+1 617 555 0123', phoneCountryCode: '+1' },
    address: { line1: '1 Example St', line2: '', city: 'Boston', state: 'MA', postalCode: '02115', country: 'United States' },
    links: { linkedin: 'https://www.linkedin.com/in/testa-probe', github: 'https://github.com/testa-probe', portfolio: '', website: '' },
    workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: true, visaStatus: 'f1_opt', optEndDate: '2027-06', citizenship: 'India', clearance: 'none' },
    preferences: { relocate: true, earliestStart: '2027-01-15', workMode: 'hybrid', salaryExpectation: '', textMessages: false, inOffice: true, travel: 25, noticeWeeks: 2 },
    skills: ['Python', 'SQL', 'JavaScript', 'React', 'AWS'],
    education: [{ school: 'Boston University', degree: 'Master of Science', field: 'Computer Science', gpa: '', startDate: '2024-09', endDate: '2026-05' }],
    experience: [{ company: 'Example Co', title: 'Software Engineer Intern', location: 'Boston, MA', startDate: '2025-06', endDate: '2025-08', current: false, description: 'Built data pipelines in Python and SQL' }],
    languages: [{ name: 'English', level: 'fluent' }, { name: 'Hindi', level: 'native' }],
    certifications: [],
    eeo: { gender: 'decline', hispanicLatino: 'decline', race: 'decline', veteran: 'decline', disability: 'decline' },
    misc: { over18: true, howDidYouHear: 'LinkedIn', driversLicense: true },
  };
  await call('/api/me/profile', { method: 'PUT', body: JSON.stringify({ profile, version: current.version }) });
  log('profile saved');

  // A made-up resume (a one-page PDF), uploaded as the default (unless the
  // run is to see a form without one: Workable hides its form while it reads one).
  if (!NO_RESUME) {
    const pdf = testResume().toString('base64');
  const up = await evaluate(
    board.sessionId,
    `(async () => { const bytes = Uint8Array.from(atob(${JSON.stringify(pdf)}), (c) => c.charCodeAt(0));
      const f = new FormData(); f.append('file', new File([bytes], 'Testa-Probe-Resume.pdf', { type: 'application/pdf' })); f.append('title', 'Test resume');
      const r = await fetch('/api/me/resumes', { method: 'POST', body: f, credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } });
      return { status: r.status, body: (await r.text()).slice(0, 300) }; })()`
  );
  log('resume upload', up.status);
  if (up.status >= 400) throw new Error('resume upload: ' + up.body);
  }

  // The extension, connected to the local board with a token.
  const token = (await call('/api/me/tokens', { method: 'POST', body: JSON.stringify({ label: "local test" }) })).token;
  const popup = await page(`chrome-extension://${extId}/popup.html`);
  await sleep(1500);
  await evaluate(popup.sessionId, `chrome.storage.local.set({ portalUrl: ${JSON.stringify(BOARD)}, aiDrafts: true })`);
  const configured = await evaluate(popup.sessionId, `chrome.runtime.sendMessage({ type: 'autofill:configure', token: ${JSON.stringify(token)} })`);
  log('extension connected', JSON.stringify(configured).slice(0, 100));
  await send('Target.closeTarget', { targetId: popup.targetId });

  // The jobs, queued for auto-apply.
  for (const [name, url] of jobs) {
    try {
      const r = await call('/api/me/queue', { method: 'POST', body: JSON.stringify({ url, auto: true }) });
      result.jobs.push({ name, url, id: r.item.id, status: r.item.status });
    } catch (e) {
      result.jobs.push({ name, url, error: e.message.slice(0, 200) });
    }
  }
  log('queued', result.jobs.filter((j) => j.id).length, 'of', jobs.length);
  // Wake the extension (the board does this when you press Auto-apply).
  await evaluate(board.sessionId, `window.postMessage({ type: 'job-board:auto-apply' }, location.origin)`);

  // Until every job is done or waits on you (at most 40 minutes).
  const until = Date.now() + 40 * 60_000;
  let lastLine = '';
  while (Date.now() < until) {
    await sleep(20000);
    await evaluate(board.sessionId, `window.postMessage({ type: 'job-board:auto-apply' }, location.origin)`).catch(() => {});
    const q = await call('/api/me/queue');
    const items = q.items || q.queue || [];
    for (const j of result.jobs) {
      const it = items.find((x) => x.id === j.id);
      if (it) Object.assign(j, { status: it.status, note: it.note, hasSummary: it.hasSummary });
    }
    const line = result.jobs.map((j) => `${j.name}:${j.status || 'err'}`).join(' ');
    if (line !== lastLine) log(line);
    lastLine = line;
    writeFileSync(outFile, JSON.stringify(result, null, 1));
    if (result.jobs.every((j) => !j.id || ['prepared', 'needs_you', 'submitted', 'skipped'].includes(j.status))) break;
  }
  // Approved, then until each submit is done (at most 8 minutes).
  if (APPROVE) {
    for (const j of result.jobs.filter((x) => x.status === 'prepared')) {
      try {
        const s = await call(`/api/me/queue/${j.id}/summary`);
        await call(`/api/me/queue/${j.id}/approve`, { method: 'POST', body: JSON.stringify({ summarySha: s.summarySha }) });
        j.approved = true;
        log('approved', j.name);
      } catch (e) {
        j.approveError = e.message.slice(0, 200);
      }
    }
    await evaluate(board.sessionId, `window.postMessage({ type: 'job-board:auto-apply' }, location.origin)`).catch(() => {});
    for (const stop = Date.now() + 8 * 60_000; Date.now() < stop; ) {
      await sleep(15000);
      await evaluate(board.sessionId, `window.postMessage({ type: 'job-board:auto-apply' }, location.origin)`).catch(() => {});
      const items = (await call('/api/me/queue')).items || [];
      for (const j of result.jobs) {
        const it = items.find((x) => x.id === j.id);
        if (it) Object.assign(j, { status: it.status, note: it.note, hasSummary: it.hasSummary });
      }
      log(result.jobs.map((j) => `${j.name}:${j.status}`).join(' '));
      if (!result.jobs.some((j) => ['approved', 'submitting'].includes(j.status))) break;
    }
  }
  // What each run filled.
  for (const j of result.jobs.filter((x) => x.hasSummary)) {
    try {
      j.summary = await call(`/api/me/queue/${j.id}/summary`);
    } catch (e) {
      j.summaryError = e.message.slice(0, 200);
    }
  }
  writeFileSync(outFile, JSON.stringify(result, null, 1));
  log('done;', blocked.length, 'requests blocked');
} catch (e) {
  result.error = e.message;
  writeFileSync(outFile, JSON.stringify(result, null, 1));
  console.error('ERROR', e.message);
} finally {
  chrome.kill();
  await sleep(1500);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
  process.exit(0);
}
