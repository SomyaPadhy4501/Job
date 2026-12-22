// The sandbox board: the real Rust API (dev binary) in its own container on
// port 4200, on its own database in the compose Postgres, with every AI key
// blank and outbound HTTP sent to a dead proxy, so it calls no model, no
// Gmail and no posting API. Plus `User`, one made-up test account signed in
// with the dev sign-in, doing what a person does on the board's pages.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DB = 'jobboard_sandbox';
const PG = 'job-pg-1';
const CONTAINER = 'job-sandbox-api';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sh(cmd, args, { check = true } = {}) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8' });
  if (check && r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 4).join(' ')}: ${(r.stderr || r.stdout || '').trim().slice(0, 400)}`);
  return (r.stdout || '').trim();
}
const psql = (db, sql) => sh('docker', ['exec', PG, 'psql', '-U', 'postgres', '-d', db, '-tAc', sql]);

async function health(api) {
  try {
    const r = await fetch(api + '/api/health', { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

// Database (created and migrated; migrations are idempotent, so they're all
// applied every time, in name order: the two 021 files included), then the
// API container. `reset`: a new, empty database.
export async function ensureBoard({ port = 4200, reset = false, say = console.log } = {}) {
  const api = `http://127.0.0.1:${port}`;
  if (!sh('docker', ['ps', '--filter', `name=^${PG}$`, '--format', '{{.Names}}'], { check: false })) {
    say('starting Postgres (docker compose up -d pg)');
    sh('docker', ['compose', 'up', '-d', 'pg']);
    await sleep(5000);
  }
  if (reset) {
    sh('docker', ['rm', '-f', CONTAINER], { check: false });
    psql('postgres', `DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  }
  if (psql('postgres', `SELECT 1 FROM pg_database WHERE datname = '${DB}'`) !== '1') {
    say(`creating database ${DB}`);
    psql('postgres', `CREATE DATABASE ${DB}`);
  }
  const files = readdirSync(join(REPO, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) sh('docker', ['exec', PG, 'psql', '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1', '-q', '-f', `/docker-entrypoint-initdb.d/${f}`]);
  say(`database ${DB}: ${files.length} migrations applied`);

  let h = await health(api);
  if (h && (h.draftProviders?.length || h.aiMatch)) throw new Error(`Port ${port} answers with AI turned on: that isn't the sandbox board. Stop it first.`);
  if (!h) {
    sh('docker', ['rm', '-f', CONTAINER], { check: false });
    const dead = 'http://127.0.0.1:9';
    const env = {
      API_ADDR: `0.0.0.0:${port}`,
      DATABASE_URL: `postgres://postgres:postgres@pg:5432/${DB}`,
      // No model, Gmail, Google or answer index: blank wins over .env.
      GEMINI_API_KEY: '', GROQ_API_KEY: '', GMAIL_CLIENT_ID: '', GMAIL_CLIENT_SECRET: '', PINECONE_API_KEY: '', PINECONE_INDEX_HOST: '', GOOGLE_CLIENT_ID: '',
      // Anything else the server would fetch (a posting's public API for a
      // pasted link) goes to a proxy that isn't there, so it fails at once.
      HTTPS_PROXY: dead, HTTP_PROXY: dead, ALL_PROXY: dead, https_proxy: dead, http_proxy: dead,
      STORAGE_FS_ROOT: '/blobs/sandbox',
      AUTOAPPLY_PER_DAY: '1000',
    };
    say(`starting the sandbox API on ${api} (first start compiles; a few minutes)`);
    sh('docker', ['compose', 'run', '-d', '--name', CONTAINER, '-p', `127.0.0.1:${port}:${port}`, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), 'api']);
    for (let i = 0; i < 120 && !(h = await health(api)); i++) await sleep(3000);
    if (!h) throw new Error(`The sandbox API didn't start: docker logs ${CONTAINER}`);
  }
  if (h.draftProviders?.length || h.aiMatch || !h.database) throw new Error('The sandbox API is not in sandbox shape: ' + JSON.stringify(h));
  return { api, health: h };
}

// A one-page PDF resume for a made-up person.
export function resumePdf(name, email, phone) {
  const lines = [name, `${email} | ${phone} | Boston, MA`, 'Made-up applicant for the apply sandbox. Not a real person.', '', 'EDUCATION',
    'Boston University - M.S. Computer Science, 2026', '', 'EXPERIENCE', 'Example Co - Software Engineer Intern, 2025', '- Built data pipelines in Python and SQL', '', 'SKILLS', 'Python, SQL, JavaScript, React, AWS'];
  const stream = 'BT /F1 11 Tf 72 740 Td 14 TL ' + lines.map((l) => `(${l.replace(/[()\\]/g, '')}) '`).join(' ') + ' ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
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

export function profileFor(p) {
  return {
    identity: { firstName: p.first, middleName: '', lastName: p.last, preferredName: '', pronouns: '' },
    contact: { email: p.email, phone: p.phone, phoneCountryCode: '+1' },
    address: { line1: p.street, line2: '', city: 'Boston', state: 'MA', postalCode: '02115', country: 'United States' },
    links: { linkedin: `https://www.linkedin.com/in/${p.first.toLowerCase()}-${p.last.toLowerCase()}-sandbox`, github: '', portfolio: '', website: '' },
    workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: false, visaStatus: 'citizen', citizenship: 'United States', clearance: 'none' },
    preferences: { relocate: true, earliestStart: '2027-02-01', workMode: 'hybrid', salaryExpectation: '', textMessages: false, inOffice: true, travel: 10, noticeWeeks: 2 },
    skills: ['Python', 'SQL', 'JavaScript', 'React', 'AWS'],
    education: [{ school: 'Boston University', degree: 'Master of Science', field: 'Computer Science', gpa: '', startDate: '2024-09', endDate: '2026-05' }],
    experience: [{ company: 'Example Co', title: 'Software Engineer Intern', location: 'Boston, MA', startDate: '2025-06', endDate: '2025-08', current: false, description: 'Built data pipelines in Python and SQL' }],
    languages: [{ name: 'English', level: 'native' }],
    certifications: [],
    eeo: { gender: 'decline', hispanicLatino: 'decline', race: 'decline', veteran: 'decline', disability: 'decline' },
    misc: { over18: true, howDidYouHear: 'Company Career Site', driversLicense: true },
  };
}

// One test account on the sandbox board, signed in with its own session.
export class User {
  constructor(api, person) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(api)) throw new Error('The sandbox only talks to a board on 127.0.0.1.');
    if (!/@sandbox\.test$/.test(person.email)) throw new Error('Sandbox users are @sandbox.test.');
    this.api = api;
    this.person = person;
    this.cookie = '';
  }

  async call(path, { method = 'GET', body, form, bearer } = {}) {
    const headers = { 'X-Requested-With': 'fetch', Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (bearer) headers.Authorization = 'Bearer ' + bearer;
    else if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(this.api + path, { method, headers, body: form || (body !== undefined ? JSON.stringify(body) : undefined) });
    const set = res.headers.getSetCookie?.() || [];
    if (set.length && !bearer) this.cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text };
  }
  async must(path, opts = {}) {
    const r = await this.call(path, opts);
    if (r.status >= 400) throw new Error(`${opts.method || 'GET'} ${path}: ${r.status} ${r.text.slice(0, 300)}`);
    return r.json;
  }

  async signIn() {
    await this.must('/api/auth/dev-login', { method: 'POST', body: { email: this.person.email, name: `${this.person.first} ${this.person.last}` } });
  }
  async setUp() {
    await this.signIn();
    const current = await this.must('/api/me/profile');
    await this.must('/api/me/profile', { method: 'PUT', body: { profile: { ...current.profile, ...profileFor(this.person) }, version: current.version } });
    const have = (await this.must('/api/me/resumes')).resumes || [];
    if (!have.length) {
      const form = new FormData();
      const file = `${this.person.first}-${this.person.last}-Resume.pdf`;
      form.append('file', new Blob([resumePdf(`${this.person.first} ${this.person.last}`, this.person.email, this.person.phone)], { type: 'application/pdf' }), file);
      form.append('title', 'Sandbox resume');
      await this.must('/api/me/resumes', { method: 'POST', form });
    }
    // The job-site login the extension signs in to Workday with.
    await this.must('/api/me/workday-login', { method: 'PUT', body: { email: this.person.email, password: this.person.sitePassword } });
  }
  async extensionKey(label) {
    return (await this.must('/api/me/tokens', { method: 'POST', body: { label } })).token;
  }
  async agentKey(label) {
    return (await this.must('/api/me/agent-tokens', { method: 'POST', body: { label } })).token;
  }
  async queue(url) {
    return (await this.must('/api/me/queue', { method: 'POST', body: { url } })).item;
  }
  async items() {
    const q = await this.must('/api/me/queue');
    return q.items || q.queue || [];
  }
  summary(id) {
    return this.must(`/api/me/queue/${id}/summary`);
  }
  events(id) {
    return this.must(`/api/me/queue/${id}/events`);
  }
  approve(id, summarySha, edits = []) {
    return this.must(`/api/me/queue/${id}/approve`, { method: 'POST', body: { summarySha, edits } });
  }
  // Answers for an auto-apply job (the Queue page's form for the extension):
  // kept with the job, and the job goes back to auto-apply.
  answerAuto(id, answers) {
    return this.must(`/api/me/queue/${id}/auto`, { method: 'POST', body: { answers } });
  }
  // Answers for the apply agent (NeedsForm): into the saved answers, then the
  // job is queued again for the agent's next fill.
  async answerAgent(item, answers, note = 'You answered the agent.') {
    for (const a of answers)
      await this.must('/api/me/answers', { method: 'PUT', body: { question: a.label, answer: a.value, scope: 'company', company: item.company } });
    return this.must(`/api/me/queue/${item.id}`, { method: 'PATCH', body: { status: 'queued', note } });
  }
}
