// Reads application folders (Applications/<Company type>/<Folder>/) into the
// Application object the extension and the MCP server show. Read-only: nothing
// here writes into the resume folder.
import fs from 'node:fs';
import path from 'node:path';
import { APPLICATIONS_DIR, RESUMES_DIR, INDEX_FILE, readJson } from './paths.js';

const MAX_TEXT = 700 * 1024;

function read(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_TEXT) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function mtime(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

const plain = (s) => String(s || '')
  .replace(/\*\*|__|`/g, '')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  .replace(/\s+/g, ' ')
  .trim();

// ---------- check.txt / cover_check.txt ----------

export function parseCheck(text) {
  if (!text) return null;
  const lines = text.split('\n');
  const out = { result: null, fail: 0, warn: 0, keywords: null, warnings: [], failures: [] };
  for (const line of lines) {
    const m = /^(PASS|WARN|FAIL|INFO|RESULT)\s+(.*)$/.exec(line.trim());
    if (!m) continue;
    const [, level, rest] = m;
    if (level === 'WARN') out.warnings.push(rest);
    if (level === 'FAIL') out.failures.push(rest);
    if (level === 'RESULT') {
      out.result = /^FAIL/i.test(rest) ? 'FAIL' : /^PASS/i.test(rest) ? 'PASS' : rest.split(/\s/)[0];
      const f = /(\d+)\s+fail/i.exec(rest);
      const w = /(\d+)\s+warn/i.exec(rest);
      out.fail = f ? Number(f[1]) : out.failures.length;
      out.warn = w ? Number(w[1]) : out.warnings.length;
      out.summary = rest;
    }
    const k = /JD keywords in the PDF:\s*(\d+)\s*\/\s*(\d+)\s*(?:\((.*)\))?/i.exec(rest);
    if (k) {
      out.keywords = out.keywords || {};
      Object.assign(out.keywords, {
        hit: Number(k[1]), total: Number(k[2]),
        found: k[3] ? k[3].split(',').map((s) => s.trim()).filter(Boolean) : [],
      });
    }
    const miss = /JD keywords not in the PDF(?: text)?:\s*(.*)$/i.exec(rest);
    if (miss) {
      out.keywords = out.keywords || {};
      out.keywords.missing = miss[1].split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  if (!out.result) {
    out.fail = out.failures.length;
    out.warn = out.warnings.length;
    out.result = out.fail ? 'FAIL' : null;
  }
  if (out.keywords && !out.keywords.missing) out.keywords.missing = [];
  return out;
}

// Words the checks say are new relative to the source: things the user must be
// able to stand behind before the PDF goes anywhere.
function parseClaims(check, cover) {
  const reworded = [];
  for (const w of check?.warnings || []) {
    const m = /^(.*?):\s*reworded from ([A-Z0-9-]+)[^;]*;\s*words not in that source:\s*([^;]*)/i.exec(w);
    if (m) reworded.push({ entry: m[1].trim(), source: m[2], words: m[3].split(',').map((s) => s.trim()).filter(Boolean) });
  }
  let coverTerms = [];
  for (const w of cover?.warnings || []) {
    const m = /NOT on your resume[^:]*:\s*(.*)$/i.exec(w);
    if (m) coverTerms = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  }
  return { reworded, coverTerms };
}

// ---------- markdown ----------

// The body of "## <n>. ..." up to the next "## ".
function section(md, n) {
  if (!md) return null;
  const re = new RegExp(`^##\\s*${n}\\.[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'm');
  const m = re.exec(md);
  return m ? m[1] : null;
}

// Top-level "- " items, with their indented continuation lines folded in.
function items(body) {
  if (!body) return [];
  const out = [];
  let cur = null;
  for (const line of body.split('\n')) {
    if (/^[-*]\s+/.test(line)) {
      if (cur) out.push(cur);
      cur = line.replace(/^[-*]\s+/, '');
    } else if (cur !== null && /^\s+[-*]\s+/.test(line)) {
      cur += (/[:;]$/.test(cur.trim()) ? ' ' : '; ') + line.trim().replace(/^[-*]\s+/, '');
    } else if (cur !== null && /^\s+\S/.test(line)) {
      cur += ' ' + line.trim();
    } else if (cur !== null && line.trim() === '') {
      // blank lines inside an item's sub-list are fine
    } else if (cur !== null) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  if (!out.length) {
    const para = plain(body);
    if (para && !/^(nothing|none|n\/a)\b/i.test(para)) out.push(para);
  }
  return out.map(plain).filter(Boolean);
}

// "## Bottom line", first line: **About 5–15% for a cold application** (judgment, not data).
// Older notes said "Rough estimate: Low to moderate. About 5–15% ...".
function bottomLine(md) {
  if (!md) return null;
  const m = /^##\s*Bottom line[^\n]*\n+([^\n]+)/im.exec(md);
  if (!m) return null;
  const text = plain(m[1]);
  const band = /(\d+)\s*[–-]\s*(\d+)\s*%/.exec(text);
  const under = !band && /(?:under|below|less than|<)\s*(\d+)\s*%/i.exec(text);
  const about = /\bAbout\s+(.+?)\s+for an? cold/i.exec(text);
  const label = /estimate:\s*([^.]+)\./i.exec(text);
  return {
    text,
    band: about ? about[1].trim() : band ? `${band[1]}–${band[2]}%` : under ? `under ${under[1]}%` : null,
    low: band ? Number(band[1]) : under ? 0 : null,
    high: band ? Number(band[2]) : under ? Number(under[1]) : null,
    label: label ? label[1].trim() : null,
  };
}

export function parseJdHeader(md) {
  const out = {};
  if (!md) return out;
  const head = md.split(/^---\s*$/m)[0];
  for (const m of head.matchAll(/^[-*]\s*\*\*([^*:]+):?\*\*:?\s*(.+)$/gm)) {
    const key = m[1].trim().toLowerCase();
    const val = m[2].trim();
    if (key === 'company') out.company = val;
    else if (key === 'role') out.roleTitle = val;
    else if (key === 'req id' || key === 'req' || key === 'requisition') out.reqId = val;
    else if (key === 'link' || key === 'url') out.link = (/(https?:\/\/\S+)/.exec(val) || [])[1] || val;
    else if (key === 'location') out.location = val;
    else if (key === 'deadline') out.deadline = val;
  }
  return out;
}

// ---------- LaTeX safety scan ----------

// pdfTeX can read any file it can name (openin_any=p does not stop
// \input{/etc/hosts} in BasicTeX 2026; tested), so a resume.tex that a prompt
// injection steered could pull a private file onto the page. Anything here that
// the master doesn't use as often is a reason not to serve the PDF.
const RISKY = /\\(input|include|InputIfFileExists|IfFileExists|openin|read|readline|lstinputlisting|verbatiminput|VerbatimInput|includegraphics|includepdf|pdfximage|pdffiledump|filedump|pdfmdfivesum|pdffilesize|pdfobj|pdfannot|pdfliteral|special|directlua|write18|immediate|openout|catcode|scantokens|csname|endlinechar|everyeof|usepackage|RequirePackage|def|edef|gdef|xdef|let|newcommand|renewcommand)\b/g;

function counts(tex) {
  const c = {};
  for (const m of String(tex || '').replace(/(^|[^\\])%.*$/gm, '$1').matchAll(RISKY)) c[m[1]] = (c[m[1]] || 0) + 1;
  return c;
}

const masterCounts = new Map();
function baseCounts(file) {
  const key = `${file}:${mtime(file)}`;
  if (!masterCounts.has(key)) masterCounts.set(key, counts(read(file)));
  return masterCounts.get(key);
}

export function scanTex(texFile, masterFile) {
  const tex = read(texFile);
  if (tex == null) return [];
  const have = counts(tex);
  const base = baseCounts(masterFile);
  const out = [];
  for (const [cmd, n] of Object.entries(have)) {
    if (n > (base[cmd] || 0)) out.push(`\\${cmd} ×${n} (master ×${base[cmd] || 0})`);
  }
  if (/(?:\{|\s)(?:\/|~\/|\.\.\/)[^}\s]*\}/.test(tex.replace(/(^|[^\\])%.*$/gm, '$1').replace(/https?:\/\/[^}\s]*/g, ''))) {
    out.push('a file path outside the folder');
  }
  return out;
}

// ---------- index.json (written by run.js) ----------

export function readIndex() {
  const idx = readJson(INDEX_FILE, null);
  return idx && typeof idx === 'object' ? { apps: idx.apps || {}, requests: idx.requests || {} } : { apps: {}, requests: {} };
}

// ---------- folders ----------

export function appDirs() {
  const out = [];
  let types = [];
  try {
    types = fs.readdirSync(APPLICATIONS_DIR, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const t of types) {
    if (!t.isDirectory() || t.name.startsWith('.')) continue;
    let folders = [];
    try {
      folders = fs.readdirSync(path.join(APPLICATIONS_DIR, t.name), { withFileTypes: true });
    } catch { continue; }
    for (const f of folders) {
      if (f.isDirectory() && !f.name.startsWith('.')) out.push(path.join(APPLICATIONS_DIR, t.name, f.name));
    }
  }
  return out;
}

// Accepts "Type/Folder", "Applications/Type/Folder" or an absolute path, and
// returns the real absolute folder only if it is an application folder.
export function resolveAppDir(id) {
  if (!id || typeof id !== 'string') return null;
  let p = id;
  if (!path.isAbsolute(p)) p = p.startsWith('Applications/') ? path.join(RESUMES_DIR, p) : path.join(APPLICATIONS_DIR, p);
  let real;
  let root;
  try {
    real = fs.realpathSync(p);
    root = fs.realpathSync(APPLICATIONS_DIR);
  } catch {
    return null;
  }
  const rel = path.relative(root, real);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).length !== 2) return null;
  if (!fs.statSync(real).isDirectory()) return null;
  return real;
}

export function loadApplication(dir) {
  const real = resolveAppDir(dir);
  if (!real) return null;
  const root = fs.realpathSync(APPLICATIONS_DIR);
  const id = path.relative(root, real).split(path.sep).join('/');
  const [type, folder] = id.split('/');
  const f = (n) => path.join(real, n);

  const appJson = readJson(f('app.json'), {}) || {};
  const jdHead = parseJdHeader(read(f('jd.md')));
  const nameM = /^(.+?)_(.+?)_(\d{4}-\d{2}-\d{2})(?:_v(\d+))?$/.exec(folder) || [];

  let names = [];
  try { names = fs.readdirSync(real); } catch { /* empty */ }
  const pdfs = names.filter((n) => /\.pdf$/i.test(n));
  const coverPdf = (appJson.company_token && appJson.role_token && pdfs.find((n) => n === `Somya_Padhy_${appJson.company_token}_${appJson.role_token}_Cover_Letter.pdf`))
    || pdfs.find((n) => /_Cover_Letter\.pdf$/i.test(n)) || null;
  const resumePdf = (appJson.company_token && appJson.role_token && pdfs.find((n) => n === `Somya_Padhy_${appJson.company_token}_${appJson.role_token}.pdf`))
    || pdfs.find((n) => n !== coverPdf && /^Somya_Padhy_.*\.pdf$/i.test(n)) || null;
  const has = (n) => (names.includes(n) ? n : null);

  const check = parseCheck(read(f('.build/check.txt')));
  const cover = parseCheck(read(f('.build/cover_check.txt')));
  const report = read(f('report.md'));
  const chances = bottomLine(read(f('interview_chances.md')));

  const index = readIndex();
  const rec = index.apps[id] || null;

  // A hard screen-out run (unattended rules): jd.md and report.md §1 only,
  // app.json status=Blocked, no PDFs to serve.
  const blocked = String(appJson.status || '').toLowerCase() === 'blocked';

  // Can this folder's PDFs be handed to a job board?
  const notServable = [];
  if (blocked) notServable.push('blocked');
  if (!blocked && !resumePdf) notServable.push('no resume PDF');
  if (!blocked && !check) notServable.push('no check results (.build/check.txt)');
  else if (check && check.result !== 'PASS') notServable.push(`resume checks: ${check.result || 'unknown'} (${check.fail} fail)`);
  if (cover && cover.result !== 'PASS') notServable.push(`cover letter checks: ${cover.result || 'unknown'} (${cover.fail} fail)`);
  if (resumePdf && mtime(f('resume.tex')) > mtime(f(resumePdf)) + 60_000) notServable.push('resume.tex changed after the PDF was built');
  if (coverPdf && mtime(f('cover_letter.tex')) > mtime(f(coverPdf)) + 60_000) notServable.push('cover_letter.tex changed after the PDF was built');
  if (rec && rec.tampered) notServable.push(`the run that made it changed protected files: ${rec.tampered.slice(0, 5).join(', ')}`);
  const texFlags = [
    ...scanTex(f('resume.tex'), path.join(RESUMES_DIR, 'master', 'master_resume.tex')).map((s) => `resume.tex: ${s}`),
    ...scanTex(f('cover_letter.tex'), path.join(RESUMES_DIR, 'master', 'cover_letter_template.tex')).map((s) => `cover_letter.tex: ${s}`),
  ];
  if (texFlags.length) notServable.push(...texFlags.map((s) => `LaTeX not like the master: ${s}`));

  const kw = check?.keywords || null;
  const fileList = {
    resume: blocked ? null : resumePdf,
    cover: blocked ? null : coverPdf,
    resumeTex: has('resume.tex'),
    coverTex: has('cover_letter.tex'),
    coverText: has('cover_letter.txt'),
    formAnswers: has('form_answers.md'),
    jd: has('jd.md'),
    report: has('report.md'),
    chances: has('interview_chances.md'),
    preview: fs.existsSync(f('.build/preview.png')) ? '.build/preview.png' : null,
  };

  return {
    id,
    path: real,
    type,
    folder,
    company: appJson.company || jdHead.company || (nameM[1] || '').replace(/-/g, ' ') || null,
    role: appJson.role || (nameM[2] || '').replace(/-/g, ' ') || null,
    roleTitle: appJson.role_title || jdHead.roleTitle || null,
    reqId: appJson.req || jdHead.reqId || null,
    link: appJson.link || jdHead.link || null,
    location: jdHead.location || null,
    date: appJson.created || nameM[3] || null,
    version: nameM[4] ? Number(nameM[4]) : 1,
    deadline: appJson.deadline || jdHead.deadline || null,
    status: appJson.status || null,
    blocked,
    files: fileList,
    scores: {
      keywords: kw ? { hit: kw.hit ?? null, total: kw.total ?? null, found: kw.found || [], missing: kw.missing || [] } : null,
      resume: check ? { result: check.result, fail: check.fail, warn: check.warn, summary: check.summary || null } : null,
      cover: cover ? { result: cover.result, fail: cover.fail, warn: cover.warn, summary: cover.summary || null } : null,
      chances,
    },
    flags: items(section(report, 1)),
    needsOk: items(section(report, 8)),
    claims: parseClaims(check, cover),
    servable: notServable.length === 0,
    notServable,
    requestId: rec ? rec.requestId : null,
    updatedAt: new Date(Math.max(mtime(real), mtime(f('report.md')), mtime(f('.build/check.txt')), resumePdf ? mtime(f(resumePdf)) : 0)).toISOString(),
  };
}

// ---------- finding the application for a job ----------

const DROP_PARAMS = /^(utm_.*|gh_src|source|src|ref|referrer|lever-source.*|lever-origin|trk|trackingid|codes?|mode|iis|iisn|_ga|_gl|fbclid|gclid)$/i;

export function normUrl(u) {
  try {
    const url = new URL(String(u));
    const keep = [...url.searchParams.entries()].filter(([k]) => !DROP_PARAMS.test(k)).sort(([a], [b]) => a.localeCompare(b));
    const q = keep.length ? '?' + keep.map(([k, v]) => `${k}=${v}`).join('&') : '';
    const p = url.pathname.replace(/\/+$/, '').replace(/\/(apply|application)$/i, '');
    return `${url.hostname.toLowerCase().replace(/^www\./, '')}${decodeURIComponent(p).toLowerCase()}${q}`;
  } catch {
    return null;
  }
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const words = (s) => new Set(norm(s).split(' ').filter((w) => w.length > 1 && !['and', 'the', 'of', 'for', 'new', 'grad', 'i', 'ii', 'iii'].includes(w)));

function overlap(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}

// Req IDs found in a URL (Workday's _JR123, Greenhouse's gh_jid, Lever's UUID).
function reqIdsIn(u) {
  const out = new Set();
  const s = String(u || '');
  for (const m of s.matchAll(/[_/-]((?:JR|R|REQ|JOB)[-_]?\d{4,})\b/gi)) out.add(m[1].toUpperCase().replace(/[-_]/g, ''));
  for (const m of s.matchAll(/[?&](?:gh_jid|jobId|job_id|jid|req|reqId)=([A-Za-z0-9-]+)/gi)) out.add(m[1].toUpperCase());
  return out;
}

const normReq = (id) => String(id).toUpperCase().replace(/[-_]/g, '');

// One company name starts with the other ("Acme" and "Acme Labs").
const sameCompany = (a, b) => a === b || a.startsWith(b) || b.startsWith(a);

export function findApplications(job = {}, { limit = 5 } = {}) {
  const index = readIndex();
  const wantUrl = job.url ? normUrl(job.url) : null;
  const wantReq = new Set([...(job.reqId ? [normReq(job.reqId)] : []), ...reqIdsIn(job.url)]);
  const wantCompany = norm(job.company);
  const out = [];
  for (const dir of appDirs()) {
    const app = loadApplication(dir);
    if (!app) continue;
    const rec = index.apps[app.id];
    const urls = [app.link, rec?.job?.url].filter(Boolean);
    let match = null;
    let score = 0;
    const appReq = app.reqId ? normReq(app.reqId) : null;
    const appCompany = norm(app.company);
    if (appReq && wantReq.has(appReq)) { match = 'req'; score = 3; }
    else if (wantUrl && urls.some((u) => normUrl(u) === wantUrl)) { match = 'url'; score = 3; }
    else if (wantCompany && appCompany && sameCompany(appCompany, wantCompany)) {
      const o = Math.max(overlap(job.title, app.roleTitle), overlap(job.title, app.role));
      if (o >= 0.6) { match = 'title'; score = 1 + o; }
    }
    if (match) out.push({ ...app, match, matchScore: score });
  }
  out.sort((a, b) => b.matchScore - a.matchScore || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return out.slice(0, limit);
}

export function recentApplications(limit = 10) {
  return appDirs()
    .map((d) => loadApplication(d))
    .filter(Boolean)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, Math.max(1, Math.min(50, Number(limit) || 10)));
}

// ---------- form_answers.md ----------

// The answers the rulebook drafts for the questions most forms ask (step 6b),
// as [{question, answer}]. Left out: what only the user fills ([YOU FILL],
// FILL- blocks), links, and anything about work authorization, sponsorship,
// salary or EEO, which the extension answers only from the user's profile.
const NOT_FROM_DRAFTS = /sponsor|visa|authori[sz]|citizen|clearance|immigra|salary|compensation|\bpay\b|gender|race|ethnic|veteran|disab|relocat|start date|hear about|links?$/i;
export function formAnswers(app) {
  const md = app?.files?.formAnswers ? read(path.join(app.path, app.files.formAnswers)) : '';
  const out = [];
  for (const block of md.split(/^## /m).slice(1)) {
    const nl = block.indexOf('\n');
    const question = block.slice(0, nl < 0 ? undefined : nl).trim();
    const answer = nl < 0 ? '' : block.slice(nl + 1).trim();
    if (!question || !answer || NOT_FROM_DRAFTS.test(question)) continue;
    if (/\[YOU FILL|FILL-/.test(answer)) continue;
    out.push({ question: question.slice(0, 300), answer: answer.slice(0, 4000) });
  }
  return out;
}
