#!/usr/bin/env node
'use strict';

// Finds company job boards this board doesn't collect yet, from freehire.me's
// public job search (https://freehire.me, open source: strelov1/freehire).
// freehire crawls ~200 job sources and labels each posting with the ATS it
// came from and the company's slug there. For the ATSes we have a collector
// for, that names a board we can read ourselves.
//
// Only freehire's search API is used (robots.txt allows /api/v1/jobs). Its
// posting links go through /api/v1/go/, which robots.txt disallows and which
// this never touches: every board is then read from the ATS's own public API,
// the same call the collector makes.
//
// Searched twice: companies posting tech roles in the US, then in Germany
// (the board's two countries).
//
// A board is kept when
//   - it isn't configured already (same source and slug, or the same company
//     on another board), and isn't a staffing firm, a job board, or an
//     employer the other discovery scripts leave out (mine-lists.js),
//   - it answers with at least one software posting in the US or Germany, and
//   - it lists at least one of the titles freehire saw for that company, so a
//     slug that happens to name another company's board is left out.
// Boards from the previous file are checked again, so one that closed drops
// out and one freehire stopped listing stays while it is still live.
//
//   node scripts/discover-freehire.js                      # print what it finds
//   node scripts/discover-freehire.js --write src/data/freehire-discovered.json
//   node scripts/discover-freehire.js --days 14 --pages 5  # smaller run

const fs = require('fs');
const { COMPANIES } = require('../src/config');
const { getCollector } = require('../src/collectors');
const { runWithConcurrency } = require('../src/collectors/http');
const { countryOf, looksSoftware, cleanCompanyName, titleForRules } = require('../src/services/normalize');
const { SCRAPER, SKIP, SKIP_NAME } = require('./mine-lists');

const API = process.env.FREEHIRE_API_URL || 'https://freehire.me';
const UA = 'job-aggregator (+https://github.com/SomyaPadhy4501/Job)';
// freehire source name → our collector. All of these take { source, slug }.
const SOURCES = ['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable', 'recruitee', 'pinpoint', 'gem', 'bamboohr', 'rippling'];
const PAGE = 100; // freehire's largest page
const VERIFY_CONCURRENCY = 4;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Not employers: staffing and recruiting firms, and job boards that relay
// other sites' postings (Jobgether is one of freehire's own sources).
const NOT_EMPLOYER = /staffing|recruit|talent (solutions|partners|group|acquisition)|\bjobgether\b|\bjob ?board\b|\bhiring (partners|agency)\b/i;

// The same employers discover-workday.js leaves out (mine-lists.js), plus the above.
function leftOut(c) {
  const slug = c.slug.toLowerCase();
  const name = `${c.company || ''} ${slug.replace(/-/g, ' ')}`;
  return SKIP.has(slug) || SCRAPER.includes(slug) || SKIP_NAME.test(name) || NOT_EMPLOYER.test(name);
}

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
}

const nameKey = (name) => cleanCompanyName(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const titleKey = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// freehire allows 300 requests a window and says when it resets; a 429 waits
// that out once.
async function search(params) {
  const url = `${API}/api/v1/jobs/search?${params}`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (res.ok) return res.json();
    if (res.status === 429 && attempt < 2) {
      await sleep((Number(res.headers.get('x-ratelimit-reset')) || 30) * 1000);
      continue;
    }
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
}

// Companies freehire saw posting tech roles in `country` ('us' or 'de') on
// `source` in the last `days`.
async function candidatesFor(source, days, pages, country) {
  const bySlug = new Map();
  for (let page = 0; page < pages; page++) {
    const q = new URLSearchParams({ source, countries: country, is_tech: 'tech', posted_within_days: String(days), limit: String(PAGE), offset: String(page * PAGE) });
    const d = await search(q);
    for (const j of d.data || []) {
      if (!j.company_slug) continue;
      const c = bySlug.get(j.company_slug) || { source, slug: j.company_slug, company: j.company, titles: new Set() };
      c.titles.add(titleKey(j.title));
      bySlug.set(j.company_slug, c);
    }
    if ((d.data || []).length < PAGE) break;
    await sleep(300);
  }
  return [...bySlug.values()];
}

// "metropolis" → "Metropolis"; names that already have capitals stay as given.
function displayName(company, slug) {
  const name = String(company || slug).trim();
  return name === name.toLowerCase() ? name.replace(/\b[a-z]/g, (ch) => ch.toUpperCase()) : name;
}

async function verify(c) {
  const collector = getCollector(c.source);
  let jobs;
  try {
    jobs = await collector.fetchCompany({ source: c.source, slug: c.slug, displayName: c.displayName });
  } catch (err) {
    return { ok: false, why: err.message.slice(0, 80) };
  }
  if (!Array.isArray(jobs) || !jobs.length) return { ok: false, why: 'no postings' };
  // US or German software postings (the field keeps its old name).
  const usSoftware = jobs.filter((j) => countryOf(j.location || '', j.countries) && looksSoftware(titleForRules(j.job_title || ''), c.source)).length;
  if (!usSoftware) return { ok: false, why: 'no US or German software postings' };
  // Freshly found: one of freehire's titles must be on the board. Already in
  // the file: it passed that once, and freehire may not list it any more.
  if (c.titles?.size && !jobs.some((j) => c.titles.has(titleKey(j.job_title)))) return { ok: false, why: 'titles differ (another company?)' };
  return { ok: true, usSoftware, postings: jobs.length };
}

async function main() {
  const days = Number(arg('--days', 30));
  const pages = Number(arg('--pages', 20));
  const writeTo = arg('--write', null);

  const configured = COMPANIES.filter((c) => !c.discovered);
  const haveBoard = new Set(configured.map((c) => `${c.source}:${String(c.slug || '').toLowerCase()}`));
  const haveName = new Set(configured.map((c) => nameKey(c.displayName || c.company || c.slug)).filter(Boolean));
  const previous = writeTo && fs.existsSync(writeTo) ? JSON.parse(fs.readFileSync(writeTo, 'utf8')).companies : [];

  const candidates = new Map();
  for (const country of ['us', 'de']) {
    for (const source of SOURCES) {
      let found;
      try {
        found = await candidatesFor(source, days, pages, country);
      } catch (err) {
        console.error(`${source} (${country}): ${err.message}`);
        continue;
      }
      let fresh = 0;
      for (const c of found) {
        const key = `${source}:${c.slug.toLowerCase()}`;
        if (haveBoard.has(key) || haveName.has(nameKey(c.company)) || leftOut(c)) continue;
        const had = candidates.get(key);
        if (had) {
          for (const t of c.titles) had.titles.add(t);
          continue;
        }
        candidates.set(key, { ...c, displayName: displayName(c.company, c.slug) });
        fresh++;
      }
      console.error(`${source} (${country}): ${found.length} companies posting tech roles, ${fresh} new to the list`);
    }
  }
  for (const p of previous) {
    const key = `${p.source}:${p.slug.toLowerCase()}`;
    if (!candidates.has(key) && !haveBoard.has(key) && !leftOut({ ...p, company: p.displayName })) candidates.set(key, { ...p, titles: null });
  }

  const list = [...candidates.values()];
  console.error(`checking ${list.length} boards on their own ATS…`);
  let done = 0;
  const why = {};
  await runWithConcurrency(list, VERIFY_CONCURRENCY, async (c) => {
    c.check = await verify(c);
    if (!c.check.ok) {
      const reason = /^(HTTP|Not found)/.test(c.check.why) ? 'board not found' : c.check.why;
      why[reason] = (why[reason] || 0) + 1;
    }
    if (++done % 100 === 0) console.error(`  ${done}/${list.length}`);
  });
  const rows = list
    .filter((c) => c.check?.ok)
    .map((c) => ({ source: c.source, slug: c.slug, displayName: c.displayName, usSoftware: c.check.usSoftware, postings: c.check.postings }))
    .sort((a, b) => a.source.localeCompare(b.source) || a.slug.localeCompare(b.slug));
  console.error(`kept ${rows.length}; left out: ${JSON.stringify(why)}`);

  if (!writeTo) {
    for (const r of rows) console.log(`${r.source}\t${r.slug}\t${r.displayName}\t${r.usSoftware} US software of ${r.postings}`);
    return;
  }
  // An ATS that was down during the run would empty the list; keep the old
  // file instead (it is checked again next month).
  if (rows.length < previous.length * 0.8) {
    console.log(`::warning::Not writing ${writeTo}: ${rows.length} boards, down from ${previous.length}`);
    return;
  }
  fs.writeFileSync(writeTo, `${JSON.stringify({ generatedAt: new Date().toISOString(), companies: rows }, null, 1)}\n`);
  console.log(`Wrote ${rows.length} boards to ${writeTo}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
