#!/usr/bin/env node
'use strict';
// Workday employer discovery from Common Crawl. Every Workday employer's
// careers site lives at <tenant>.wd<N>.myworkdayjobs.com/<site>, and Common
// Crawl's URL index lists the ones the web links to (one month: ~1,800
// tenants). So the real tenant, shard and site come from the crawl instead of
// being guessed from a company name, as discover-sponsors.js does; a tenant
// that isn't the company name ("fmr", "cat") is still found.
//
// Each tenant not already in src/config.js is matched to the USCIS sponsor list
// (src/data/h1b-sponsors.json) through the same name-to-tenant guesses
// discover-sponsors.js uses. A match on the full name ("tmobile" ↔ T-Mobile
// USA) is printed as is; a match on the first word only ("american" ↔ American
// Airlines) is marked CHECK. Employers covered by another board, the Playwright
// scraper, or the mine-lists.js skip lists are left out.
//
//   node scripts/discover-workday.js                  # latest 3 crawls, ≥ 3 approvals
//   node scripts/discover-workday.js --crawls 6 --min 20
//   node scripts/discover-workday.js --verify         # one search per site, from this machine
//   node scripts/discover-workday.js --fresh          # ignore cached index pages
//
// --verify asks each new site for "software engineer" postings, one request a
// second, and pauses on a 429/403 (Workday rate-limits by address); it stops
// early only if the block outlasts the pauses.
// Review the output before pasting entries into src/config.js.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { COMPANIES } = require('../src/config');
const { looksUS } = require('../src/services/normalize');
const { send, runWithConcurrency } = require('../src/collectors/http');
const SPONSORS = require('../src/data/h1b-sponsors.json');
const { candidatesFor, buildCovered, display, GENERIC, WD_SKIP_SITE } = require('./discover-sponsors');
const { SCRAPER, SKIP, SKIP_NAME } = require('./mine-lists');
const { stripSuffixes } = require('./ats-slugs');

// src/config.js also loads this script's own output (cadence 'wide'); compare
// against the hand-configured boards only, or a rerun would drop them all.
const CONFIGURED = COMPANIES.filter((c) => c.cadence !== 'wide');
const CC = 'https://index.commoncrawl.org';
const UA = 'job-aggregator (+https://github.com/SomyaPadhy4501/Job)';
const CACHE = path.join(os.tmpdir(), 'job-discover-workday');
const WD_URL = /^https?:\/\/([a-z0-9-]+)\.wd(\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Za-z]{2}\/)?([A-Za-z0-9_-]+)(?=[/?#]|$)/;
// Locale prefixes ("/es/...", "/fr-CA/...") and paths with no site in them.
const NOT_SITE = /^([a-z]{2}(-[a-z]{2})?|job|details|wday|robots|favicon|sitemap)$/i;
const NOT_RECRUITING = /nonrecruit|faculty|broadbean|confidential/i;

function parseWorkdayUrl(url) {
  const m = String(url || '').match(WD_URL);
  if (!m || NOT_SITE.test(m[3]) || NOT_RECRUITING.test(m[3])) return null;
  return { tenant: m[1], wd: m[2], site: m[3] };
}

// tenant → { tenant, wd, sites: [{ site, urls }] } with the most-linked site first.
function collectTenants(urls) {
  const byTenant = new Map();
  for (const url of urls) {
    const p = parseWorkdayUrl(url);
    if (!p || WD_SKIP_SITE.test(p.site)) continue;
    if (!byTenant.has(p.tenant)) byTenant.set(p.tenant, { tenant: p.tenant, wd: p.wd, sites: new Map() });
    const t = byTenant.get(p.tenant);
    // Site names are case-insensitive on Workday; keep the first spelling seen.
    const key = p.site.toLowerCase();
    const s = t.sites.get(key) || { site: p.site, urls: 0 };
    s.urls++;
    t.sites.set(key, s);
  }
  return [...byTenant.values()]
    .map((t) => ({ ...t, sites: [...t.sites.values()].sort((a, b) => b.urls - a.urls) }))
    .filter((t) => t.sites.length);
}

// tenant guess → the sponsor it most likely is. A guess equal to the whole name
// (suffixes stripped) beats a first-words prefix, then more approvals win.
function sponsorIndex(sponsors) {
  const idx = new Map();
  for (const [key, v] of Object.entries(sponsors)) {
    const approvals = v.approvals_last_2fy || 0;
    const { joined, tenants } = candidatesFor(key);
    for (const t of tenants) {
      const strong = t === joined && !GENERIC.has(t);
      const prev = idx.get(t);
      if (prev && (prev.strong > strong || (prev.strong === strong && prev.approvals >= approvals))) continue;
      idx.set(t, { key, approvals, strong });
    }
  }
  return idx;
}

// Sponsors that are out of scope are dropped before indexing, so a tenant a
// university would claim ("quintavo") can still match the airline of that name.
function eligible(key, approvals, minApprovals, covered) {
  if (approvals < minApprovals || covered(key)) return false;
  const core = stripSuffixes(key);
  return !(SKIP.has(key) || SKIP.has(core.join('-')) || SCRAPER.includes(core.join('')) || SCRAPER.includes(core[0]) || SKIP_NAME.test(key.replace(/-/g, ' ')));
}

function matchTenants(tenants, { sponsors = SPONSORS, companies = CONFIGURED, minApprovals = 3 } = {}) {
  const covered = buildCovered(companies);
  const idx = sponsorIndex(Object.fromEntries(Object.entries(sponsors).filter(([key, v]) => eligible(key, v.approvals_last_2fy || 0, minApprovals, covered))));
  const known = new Set(companies.filter((c) => c.source === 'workday').map((c) => c.tenant));
  const out = [];
  const rest = [];
  for (const t of tenants) {
    if (known.has(t.tenant)) continue;
    const s = idx.get(t.tenant);
    if (!s) { rest.push(t); continue; }
    out.push({ ...t, sponsor: s.key, approvals: s.approvals, strong: s.strong, displayName: display(stripSuffixes(s.key)) });
  }
  out.sort((a, b) => b.strong - a.strong || b.approvals - a.approvals);
  return { matched: out, unmatched: rest.length, rest };
}

// ─── Common Crawl ────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getText(url, tries = 4, waitMs = 5_000) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120_000) });
      if (res.ok) return await res.text();
      if (i >= tries || ![429, 500, 502, 503, 504].includes(res.status)) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (i >= tries) throw new Error(`${err.message} for ${url}`);
    }
    await sleep(waitMs * i);
  }
}

// Common Crawl's index server answers 504 for minutes at a time: on
// 2026-12-10 the page count of the newest crawl failed four times in 30
// seconds and took the whole run down. The few calls a run can't do without
// (the crawl list, each crawl's page count) get 8 tries, 7 minutes of pauses.
const PATIENT = [8, 15_000];

async function crawlUrls(crawlId, { fresh, cached }) {
  const api = `${CC}/${crawlId}-index?url=*.myworkdayjobs.com&output=json&fl=url`;
  let pages;
  if (cached) {
    pages = fs.readdirSync(CACHE).filter((f) => f.startsWith(`${crawlId}-`)).reduce((n, f) => Math.max(n, Number(f.split('-').pop().split('.')[0]) + 1), 0);
  } else {
    try {
      pages = JSON.parse(await getText(`${api}&showNumPages=true`, ...PATIENT)).pages;
    } catch (err) {
      // One crawl that won't answer costs its share of employers, like a
      // failed index page; the other crawls still count, and the write's
      // shrink check catches a list that comes out too short.
      return { urls: [], pages: 0, failed: 0, error: err.message };
    }
  }
  const urls = [];
  let failed = 0;
  for (let p = 0; p < pages; p++) {
    const file = path.join(CACHE, `${crawlId}-${p}.jsonl`);
    let text;
    if (!fresh && fs.existsSync(file)) text = fs.readFileSync(file, 'utf8');
    else if (cached) { failed++; continue; } else {
      try {
        text = await getText(`${api}&page=${p}`);
        fs.writeFileSync(file, text);
      } catch (err) {
        failed++;
        process.stderr.write(`  ${crawlId} page ${p}: ${err.message}\n`);
        continue;
      }
      await sleep(1_000);
    }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try { urls.push(JSON.parse(line).url); } catch { /* truncated line */ }
    }
  }
  return { urls, pages, failed };
}

// ─── Verify ──────────────────────────────────────────────────────────────────

async function call(url, body) {
  const res = await send(url, {
    method: body ? 'POST' : 'GET',
    headers: { 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  // A 403 in JSON is one tenant's own refusal ("permission denied" for a
  // private site); a 429, or a 403/503 web page, is Workday refusing this machine.
  const json = /json/i.test(res.headers.get('content-type') || '');
  if (res.status === 429 || ([403, 503].includes(res.status) && !json)) return { blocked: res.status };
  if (!res.ok) return { error: `HTTP ${res.status}` };
  try {
    return { data: await res.json() };
  } catch {
    return { error: 'non-JSON answer' };
  }
}

// One "software engineer" search, then the first hit's detail, whose
// hiringOrganization names the employer ("fmr" → Fidelity Investments …).
async function inspect({ tenant, wd, site }) {
  const base = `https://${tenant}.wd${wd}.myworkdayjobs.com/wday/cxs/${tenant}/${site}`;
  const list = await call(`${base}/jobs`, { appliedFacets: {}, limit: 20, offset: 0, searchText: 'software engineer' });
  if (!list.data) return list;
  const posts = Array.isArray(list.data.jobPostings) ? list.data.jobPostings : [];
  const us = posts.filter((j) => looksUS(j.locationsText || ''));
  const out = { total: list.data.total || 0, us: us.length, name: '' };
  // A US posting names the US entity ("Deutsche Bank", not its Bangalore branch).
  const pick = us[0] || posts[0];
  if (pick) {
    await sleep(500);
    const detail = await call(`${base}${pick.externalPath}`);
    if (detail.blocked) return detail;
    out.name = String(detail.data?.hiringOrganization?.name || '').trim();
  }
  return out;
}

// Workday's hiringOrganization is the legal entity of one posting, often with
// a cost-centre code or a foreign subsidiary's country and form: "631 Booz
// Allen Hamilton United States", "Aptiv India Private", "Asml Us Lp Us20".
// Codes go, then country and entity words at either end.
const LEGAL_JUNK = new Set(('the usa us u s uk india canada taiwan japan china germany france mexico brazil ireland singapore australia ' +
  'netherlands poland spain italy iberica america americas united states kingdom international global private pvt pte limited ltd ' +
  'sas sa ulc bhd gmbh ag bv nv plc inc llc lp llp corp corporation company co federal operations personnel holdings group de of and').split(' '));
const CODE = /^(\d+|[a-z]{1,3}\d{2,})$/;

function legalKey(legal) {
  let words = String(legal || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/).filter((w) => w && !CODE.test(w));
  const junk = (w) => LEGAL_JUNK.has(w) || w.length === 1;
  while (words.length && junk(words[0])) words = words.slice(1);
  while (words.length && junk(words[words.length - 1])) words = words.slice(0, -1);
  return words.join('-');
}

// A display name from the legal name; '' when there is none or it is a
// sentence rather than a name (some foreign entities run past six words).
function nameFrom(legal) {
  const key = legalKey(legal);
  if (!key || key.split('-').length > 6) return '';
  return display(stripSuffixes(key));
}

// Which checked employers go into the data file: live software hits, and not
// ruled out the way mine-lists.js rules employers out (universities,
// hospitals, government, law firms, clearance-bound) or already covered by a
// board on another platform (Qualcomm's PCSX site, say), which would show
// every opening twice.
function keepDiscovered(row, covered = buildCovered(CONFIGURED)) {
  if (!(row.softwareHits > 0)) return false;
  for (const name of [row.legalName, row.displayName]) {
    const key = legalKey(name);
    if (!key) continue;
    const core = stripSuffixes(key);
    if (SKIP_NAME.test(String(name)) || SKIP.has(key) || SKIP.has(core.join('-')) || SCRAPER.includes(core[0]) || covered(key)) return false;
  }
  return true;
}

// A 429 (or a WAF page) pauses every worker, then the same site is asked
// again: Workday's Cloudflare throttles GitHub's runners now and then
// (2026-12-02 on), and stopping at the first one threw away whole runs.
// Only a block that outlasts every pause stops the check early.
const BLOCK_PAUSES_MIN = [1, 2, 4, 8, 15, 15];

async function verifyAll(list, concurrency) {
  let blocked = null;
  let done = 0;
  let pauseUntil = 0;
  let strikes = 0;
  await runWithConcurrency(list, concurrency, async (t) => {
    for (;;) {
      if (blocked) return;
      const wait = pauseUntil - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        t.check = await inspect({ tenant: t.tenant, wd: t.wd, site: t.sites[0].site });
      } catch (err) {
        t.check = { error: err.message.slice(0, 60) };
      }
      if (!t.check.blocked) {
        strikes = 0;
        break;
      }
      if (strikes >= BLOCK_PAUSES_MIN.length) {
        if (!blocked) blocked = `${t.tenant}: ${t.check.blocked}`;
        return;
      }
      if (Date.now() >= pauseUntil) {
        const minutes = BLOCK_PAUSES_MIN[strikes++];
        pauseUntil = Date.now() + minutes * 60_000;
        process.stderr.write(`  ${t.tenant}: HTTP ${t.check.blocked}, pausing ${minutes} min\n`);
      }
      delete t.check;
    }
    if (++done % 100 === 0) process.stderr.write(`  verified ${done}/${list.length}\n`);
    await sleep(1_000);
  });
  return blocked;
}

// ─── Main ────────────────────────────────────────────────────────────────────

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : def;
}

const q = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

function argStr(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
}

// What --verify found for one site, as the tail of its config comment.
function checkNote(c) {
  if (!c || c.blocked) return '';
  if (c.error) return `, ${c.error}`;
  return `, ${c.total} "software engineer" postings (${c.us}/20 US)`;
}

async function main() {
  const crawls = arg('--crawls', 3);
  const minApprovals = arg('--min', 3);
  const fresh = process.argv.includes('--fresh');
  const cached = process.argv.includes('--cached');
  const all = process.argv.includes('--all');
  const writeTo = argStr('--write');
  fs.mkdirSync(CACHE, { recursive: true });

  const ids = JSON.parse(await getText(`${CC}/collinfo.json`, ...PATIENT)).slice(0, crawls).map((c) => c.id);
  const urls = [];
  let answered = 0;
  for (const id of ids) {
    const r = await crawlUrls(id, { fresh, cached });
    if (r.error) {
      process.stderr.write(`${id}: skipped, no page count (${r.error})\n`);
      continue;
    }
    answered++;
    process.stderr.write(`${id}: ${r.urls.length} Workday URLs from ${r.pages - r.failed}/${r.pages} index pages\n`);
    urls.push(...r.urls);
  }
  if (!answered) throw new Error(`no crawl of ${ids.join(', ')} gave its page count`);

  const tenants = collectTenants(urls);
  const { matched, unmatched, rest } = matchTenants(tenants, { minApprovals });
  const known = tenants.filter((t) => CONFIGURED.some((c) => c.source === 'workday' && c.tenant === t.tenant)).length;
  console.log(`# ${tenants.length} Workday employers in ${ids.join(', ')}: ${known} already configured, ${matched.length} new H-1B sponsors (${minApprovals}+ approvals), ${unmatched} not matched to an eligible sponsor`);

  const targets = all ? [...matched, ...rest] : matched;
  if (process.argv.includes('--verify') || writeTo) {
    const blocked = await verifyAll(targets, arg('--concurrency', 3));
    if (blocked) {
      console.log(`# Verify stopped early, Workday blocked this machine (${blocked})`);
      // A cut-short check would drop every employer it never reached.
      if (writeTo) {
        console.log(`# Not writing ${writeTo}`);
        process.exitCode = 1;
        return;
      }
    }
  }

  if (writeTo) {
    const rows = targets
      .filter((t) => t.check && !t.check.blocked && !t.check.error)
      .map((t) => ({
        tenant: t.tenant,
        wd: t.wd,
        site: t.sites[0].site,
        // A tenant that is a sponsor's whole name ("tmobile") names the
        // employer better than one posting's legal entity does.
        displayName: (t.strong && t.displayName) || nameFrom(t.check.name) || t.displayName || t.tenant,
        legalName: t.check.name || undefined,
        sponsor: t.sponsor,
        strong: t.strong,
        approvals: t.approvals,
        softwareHits: t.check.total,
        usOnFirstPage: t.check.us,
      }))
      .filter((r) => keepDiscovered(r))
      .sort((a, b) => a.tenant.localeCompare(b.tenant));
    const checked = targets.filter((t) => t.check).length;
    // Common Crawl index pages fail now and then; a list that shrank by a
    // fifth is a bad crawl, not 20% of Workday employers leaving.
    const previous = fs.existsSync(writeTo) ? JSON.parse(fs.readFileSync(writeTo, 'utf8')).companies.length : 0;
    if (rows.length < previous * 0.8) {
      console.log(`# Not writing ${writeTo}: ${rows.length} employers, down from ${previous}`);
      process.exitCode = 1;
      return;
    }
    fs.writeFileSync(writeTo, `${JSON.stringify({ generatedAt: new Date().toISOString(), crawls: ids, companies: rows }, null, 1)}\n`);
    console.log(`# Wrote ${rows.length} live Workday employers (${rows.filter((r) => r.softwareHits > 0).length} with software hits) of ${checked} checked to ${writeTo}`);
    return;
  }

  for (const strong of [true, false]) {
    const group = matched.filter((m) => m.strong === strong);
    if (!group.length) continue;
    console.log(strong ? '\n# Config entries (tenant is the sponsor\'s name)' : '\n# CHECK: tenant matches only the first word(s) of the sponsor\'s name');
    for (const m of group) {
      const site = m.sites[0].site;
      const fields = `source: 'workday', slug: '${m.tenant}-${site.toLowerCase()}', tenant: '${m.tenant}', wd: '${m.wd}', site: '${q(site)}', displayName: '${q(m.displayName)}'`;
      const others = m.sites.slice(1, 4).map((s) => s.site);
      console.log(`  { ${fields} },  // ${m.approvals} approvals (${m.sponsor}), ${m.sites[0].urls} crawled URLs${checkNote(m.check)}${others.length ? `; other sites: ${others.join(', ')}` : ''}`);
    }
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('discover-workday failed:', err);
    process.exit(1);
  });
}

module.exports = { parseWorkdayUrl, collectTenants, sponsorIndex, matchTenants, inspect, nameFrom, keepDiscovered };
