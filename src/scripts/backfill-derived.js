'use strict';

// One-shot backfill: recompute the fields derived from a posting's text —
// `sponsorship`, `restriction` (clearance / ITAR / citizenship / no-sponsorship
// / defense employer), and the level: `yoe_min` (the posting's main
// requirement) with the is_entry_level / is_mid_level / is_senior flags, read
// by the same levelOf the collect uses — and update rows that changed.
//
// Usage (safe, dry-run by default):
//   node src/scripts/backfill-derived.js                  # local SQLite
//   node src/scripts/backfill-derived.js --apply
//   DATABASE_URL=... node src/scripts/backfill-derived.js # Neon
//   DATABASE_URL=... node src/scripts/backfill-derived.js --apply
//   ... backfill-derived.js --country DE [--apply]    # only Germany rows
//
// Germany rows (jobs.country = 'DE') are read in English where the translator
// has added it, and their sponsorship comes from the posting's own words
// (src/services/sponsorship-de.js), not the US H-1B filings.
//
// Backend routing mirrors src/db/index.js: DATABASE_URL present -> Postgres,
// otherwise SQLite. Unlike reclassify-sponsorship.js this handles both, because
// the dry run is the main safety mechanism and you want to preview against
// local data before pointing it at production.
//
// SQLite also self-heals via the boot pass in src/db/sqlite.js, so this script
// is strictly required only for Postgres, which has no programmatic migration.
//
// Idempotent: every field here is a pure function of job_title, description
// and company_name, none of which this script writes. Re-running always converges, so a bad
// pattern set is fixed by correcting it and running again — no restore needed.

const { deriveRestriction, DISQUALIFYING } = require('../services/clearance');
const { classifySponsorship } = require('../services/classifier');
const { classifyGermanSponsorship } = require('../services/sponsorship-de');
const { employerFromApplyUrl } = require('../collectors/getro');
const { stripHtml, cleanCompanyName, storedLevelFlags } = require('../services/normalize');
const { CONFIG } = require('../config');

const APPLY = process.argv.includes('--apply');
const COUNTRY = (() => {
  const i = process.argv.indexOf('--country');
  return i >= 0 ? String(process.argv[i + 1] || '').toUpperCase() : null;
})();
const USE_PG = !!process.env.DATABASE_URL;
const BATCH = 500; // description is the heavy column — don't load it all at once

// Matches the boot pass in src/db/sqlite.js exactly. classifyRestriction
// re-normalizes internally, but feeding it the identical input here means the
// two code paths cannot silently diverge.
function textFor(row) {
  return `${englishTitle(row)}\n${stripHtml(englishText(row))}`;
}
const german = (row) => row.country === 'DE';
const englishTitle = (row) => (german(row) && row.title_en) || row.job_title || '';
const englishText = (row) => (german(row) && row.description_en) || row.description || '';

// Same list as the boot pass in src/db/sqlite.js: these sources pre-label
// sponsorship and carry no description, so recomputing would discard the label.
const CURATED_SPONSORSHIP_SOURCES = ['ghlistings'];

// Compute every derived field for one row. The level is read from the title
// and text as the collect reads it (storedLevelFlags); a row whose flags didn't
// come from stated years keeps them as its source's label when nothing in the
// title or text says otherwise.
function derive(row) {
  const text = textFor(row);
  const lvl = storedLevelFlags(row, {
    title: englishTitle(row),
    description: stripHtml(englishText(row)),
    mode: CONFIG.entryLevelMode || 'permissive',
  });
  // A headline stored as the employer ("Build your Career at Tesla") is fixed
  // here too: upserts match existing rows but never rewrite company_name, so a
  // re-capture alone can't repair it.
  const company_name = cleanCompanyName(row.company_name);
  row = { ...row, company_name };
  // With AI tagging on, stored sponsorship may be the model's verdict
  // (src/services/ai-tagger.js): keep it, as for curated sources.
  // Germany rows were stored with the US verdict (H-1B filings) before
  // sponsorship-de.js existed, and the tagger has been unreachable, so they're
  // re-read from the posting whatever AI_TAGGING says.
  const curated =
    CURATED_SPONSORSHIP_SOURCES.includes(row.source) || (process.env.AI_TAGGING === 'true' && !german(row));
  // Getro rows need the apply-URL employer as a second USCIS key, exactly as
  // the collector supplies it (see employerFromApplyUrl) — without it the dry
  // run proposed downgrading 279 Getro rows from YES to UNKNOWN.
  const fallbacks = row.source === 'getro' ? [employerFromApplyUrl(row.apply_url)].filter(Boolean) : [];
  let sponsorship;
  // A refusal the rules can read still wins over a stored verdict, as at
  // collect time (ai-tags.js refuses a model answer that contradicts one), so
  // new refusal patterns reach rows tagged before them.
  if (curated) sponsorship = row.description && classifySponsorship(text, row.company_name, fallbacks) === 'NO' ? 'NO' : row.sponsorship;
  else if (german(row)) sponsorship = classifyGermanSponsorship(`${row.description || ''}\n${row.description_en || ''}`);
  else sponsorship = classifySponsorship(text, row.company_name, fallbacks);
  return {
    company_name,
    sponsorship,
    restriction: deriveRestriction({
      job_title: englishTitle(row),
      description: stripHtml(englishText(row)),
      company_name: row.company_name,
      sponsorship,
      // The curated label isn't stored separately; the stored verdict stands in.
      restriction_override: curated ? row.restriction : undefined,
    }),
    yoe_min: lvl.yoe_min,
    is_entry_level: lvl.is_entry_level,
    is_mid_level: lvl.is_mid_level,
    is_senior: lvl.is_senior,
    level: lvl.level,
    reason: lvl.reason,
  };
}

function changed(row, next) {
  return (
    next.company_name !== row.company_name ||
    next.sponsorship !== row.sponsorship ||
    next.restriction !== (row.restriction || '') ||
    next.yoe_min !== row.yoe_min ||
    next.is_entry_level !== row.is_entry_level ||
    next.is_mid_level !== row.is_mid_level ||
    next.is_senior !== row.is_senior
  );
}

// A row's level as the board shows it. Stored rows could carry several flags
// at once (entry and senior) before levelOf; senior wins there, as on the pill.
function shownLevel(row) {
  if (Number(row.is_senior)) return Number(row.is_entry_level) || Number(row.is_mid_level) ? 'senior+entry/mid' : 'senior';
  if (Number(row.is_entry_level)) return 'entry';
  if (Number(row.is_mid_level)) return 'mid';
  return 'none';
}

// The words a level change rests on: the requirement sentence for the years
// it asks, so a reviewer can check the reading against the posting.
function excerptFor(row, next) {
  const text = stripHtml(englishText(row));
  if (next.yoe_min >= 0) {
    const m = text.match(new RegExp(`[^.;]{0,110}\\b${next.yoe_min}\\s*\\+?\\s*(?:\\)|(?:-|–|—|to)\\s*\\d{1,2}\\s*\\+?)?\\s*(?:years?|yrs?)[^.;]{0,70}`, 'i'));
    if (m) return m[0].trim();
  }
  return next.reason || '(no years stated)';
}

function sampleLevel(samples, key, row, next) {
  const list = samples.get(key) || [];
  if (list.length >= LEVEL_SAMPLES) return;
  const yoe = (n) => (n < 0 ? '-' : n);
  list.push(
    `#${row.id} ${row.company_name} | ${englishTitle(row)} | yoe ${yoe(row.yoe_min)}->${yoe(next.yoe_min)} | ${next.reason || 'nothing stated'} | ${excerptFor(row, next).slice(0, 220)}`
  );
  samples.set(key, list);
}

// Rows a dry run would newly hide, with the words that decide it, so a new
// pattern can be checked against real postings before --apply.
const SAMPLES = 25;
const LEVEL_SAMPLES = 30;
const DECIDING = /[^.;\n]{0,140}(?:sponsor|citizen|green card|permanent|clearance|u\.?s\.? person|itar|authori[sz]|h-?1-?b|opt\b|cpt\b|usc|gc\b)[^.;\n]{0,140}/i;
function sample(samples, key, row) {
  const list = samples.get(key) || [];
  if (list.length >= SAMPLES) return;
  const m = stripHtml(row.description || '').match(DECIDING);
  list.push(`#${row.id} ${row.company_name} | ${row.job_title} | ${m ? m[0].trim() : '(no text)'}`);
  samples.set(key, list);
}

// Counts each field change under a "from->to" key. With `samples`, also keeps
// the deciding words of rows the change newly hides.
function tally(transitions, row, next, samples) {
  const bump = (key) => transitions.set(key, (transitions.get(key) || 0) + 1);
  if (next.sponsorship !== row.sponsorship) bump(`sponsorship ${row.sponsorship}->${next.sponsorship}`);
  const cur = row.restriction || '';
  if (next.restriction !== cur) {
    const key = `${cur || "''"}->${next.restriction || "''"}`;
    bump(key);
    if (samples && DISQUALIFYING.has(next.restriction)) sample(samples, key, row);
  }
  if (next.yoe_min !== row.yoe_min) {
    const yoe = (n) => (n < 0 ? 'none' : n);
    bump(`yoe ${yoe(row.yoe_min)}->${yoe(next.yoe_min)}`);
  }
  const from = shownLevel(row);
  const to = shownLevel(next);
  if (from !== to) {
    const key = `level ${from}->${to}`;
    bump(key);
    if (samples) sampleLevel(samples, key, row, next);
  }
}

function printSamples(samples) {
  for (const [key, list] of samples) {
    console.log(`\nSample ${key}:`);
    for (const line of list) console.log(`  ${line}`);
  }
}

// Rows per level as the board shows them, before and after.
function countLevels(counts, row, next) {
  const bump = (side, key) => counts[side].set(key, (counts[side].get(key) || 0) + 1);
  bump('before', shownLevel(row));
  bump('after', shownLevel(next || row));
}

function printLevels(counts) {
  console.log('\nLevels (rows):');
  const keys = [...new Set([...counts.before.keys(), ...counts.after.keys()])].sort();
  for (const k of keys) console.log(`  ${k.padEnd(18)} ${String(counts.before.get(k) || 0).padStart(7)} -> ${counts.after.get(k) || 0}`);
}

function report(rows, toUpdate, transitions, started) {
  console.log(`Scanned ${rows} rows.`);
  console.log(`\nProposed transitions (${toUpdate} rows):`);
  if (transitions.size === 0) {
    console.log('  (none)');
    return;
  }
  for (const [k, v] of [...transitions.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k.padEnd(34)} ${v}`);
  }
  const blocking = [...transitions.entries()]
    .filter(([k]) => DISQUALIFYING.has(k.split('->')[1]))
    .reduce((n, [, v]) => n + v, 0);
  console.log(`\n  will be hidden by default: ${blocking}`);
  console.log(`  elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

async function runPg() {
  // eslint-disable-next-line global-require
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL.includes('localhost')
      ? false
      : { rejectUnauthorized: false },
    max: 3,
  });

  const started = Date.now();
  const transitions = new Map();
  const samples = new Map();
  const levels = { before: new Map(), after: new Map() };
  const toUpdate = [];
  let scanned = 0;

  try {
    for (let offset = 0; ; offset += BATCH) {
      // eslint-disable-next-line no-await-in-loop
      const { rows } = await pool.query(
        `SELECT id, job_title, description, company_name, source, apply_url, sponsorship, restriction, yoe_min,
                is_entry_level, is_mid_level, is_senior, country, title_en, description_en
           FROM jobs WHERE ($3::text IS NULL OR country = $3) ORDER BY id LIMIT $1 OFFSET $2`,
        [BATCH, offset, COUNTRY],
      );
      if (rows.length === 0) break;
      scanned += rows.length;
      for (const r of rows) {
        const next = derive(r);
        const isChanged = changed(r, next);
        countLevels(levels, r, isChanged ? next : null);
        if (!isChanged) continue;
        tally(transitions, r, next, samples);
        toUpdate.push({ id: r.id, next });
      }
    }

    report(scanned, toUpdate.length, transitions, started);
    printLevels(levels);
    printSamples(samples);

    if (!APPLY) {
      console.log('\nDry run. Re-run with --apply to write changes.');
      return;
    }
    if (toUpdate.length === 0) {
      console.log('\nNothing to update.');
      return;
    }

    console.log(`\nApplying ${toUpdate.length} updates...`);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // 500 rows per statement: a level-rule change touches thousands of
      // rows, and one round trip each held the collect's row locks for minutes.
      for (let i = 0; i < toUpdate.length; i += BATCH) {
        const chunk = toUpdate.slice(i, i + BATCH);
        const col = (f) => chunk.map((u) => f(u.next));
        // eslint-disable-next-line no-await-in-loop
        await client.query(
          `UPDATE jobs AS j
              SET restriction = v.restriction, yoe_min = v.yoe_min,
                  is_entry_level = v.is_entry_level::smallint, is_mid_level = v.is_mid_level::smallint,
                  is_senior = v.is_senior, sponsorship = v.sponsorship, company_name = v.company_name
             FROM UNNEST($1::int[], $2::text[], $3::int[], $4::int[], $5::int[], $6::int[], $7::text[], $8::text[])
                  AS v(id, restriction, yoe_min, is_entry_level, is_mid_level, is_senior, sponsorship, company_name)
            WHERE j.id = v.id`,
          [
            chunk.map((u) => u.id),
            col((n) => n.restriction),
            col((n) => n.yoe_min),
            col((n) => n.is_entry_level),
            col((n) => n.is_mid_level),
            col((n) => n.is_senior),
            col((n) => n.sponsorship),
            col((n) => n.company_name),
          ],
        );
      }
      await client.query('COMMIT');
      console.log(`Committed in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

function runSqlite() {
  // eslint-disable-next-line global-require
  const Database = require('better-sqlite3');
  // eslint-disable-next-line global-require
  const path = require('path');

  const dbPath = path.resolve(CONFIG.dbPath);
  const db = new Database(dbPath, { readonly: !APPLY });

  const cols = db.prepare('PRAGMA table_info(jobs)').all().map((r) => r.name);
  if (!cols.includes('restriction')) {
    console.error(
      'Column `restriction` does not exist yet.\n' +
        'Start the app once (npm start) — src/db/sqlite.js adds it at boot.',
    );
    process.exit(1);
  }

  const started = Date.now();
  const transitions = new Map();
  const toUpdate = [];
  let scanned = 0;

  const select = db.prepare(
    `SELECT id, job_title, description, company_name, source, apply_url, sponsorship, restriction, yoe_min,
            is_entry_level, is_mid_level, is_senior, country, title_en, description_en
       FROM jobs WHERE (@country IS NULL OR country = @country) ORDER BY id LIMIT @limit OFFSET @offset`,
  );
  const samples = new Map();
  const levels = { before: new Map(), after: new Map() };
  for (let offset = 0; ; offset += BATCH) {
    const rows = select.all({ country: COUNTRY, limit: BATCH, offset });
    if (rows.length === 0) break;
    scanned += rows.length;
    for (const r of rows) {
      const next = derive(r);
      const isChanged = changed(r, next);
      countLevels(levels, r, isChanged ? next : null);
      if (!isChanged) continue;
      tally(transitions, r, next, samples);
      toUpdate.push({ id: r.id, next });
    }
  }

  report(scanned, toUpdate.length, transitions, started);
  printLevels(levels);
  printSamples(samples);

  if (!APPLY) {
    console.log('\nDry run. Re-run with --apply to write changes.');
    db.close();
    return;
  }
  if (toUpdate.length === 0) {
    console.log('\nNothing to update.');
    db.close();
    return;
  }

  console.log(`\nApplying ${toUpdate.length} updates...`);
  const upd = db.prepare(
    `UPDATE jobs
        SET restriction = ?, yoe_min = ?, is_entry_level = ?, is_mid_level = ?, is_senior = ?, sponsorship = ?,
            company_name = ?
      WHERE id = ?`,
  );
  const tx = db.transaction((list) => {
    for (const u of list) {
      upd.run(u.next.restriction, u.next.yoe_min, u.next.is_entry_level, u.next.is_mid_level, u.next.is_senior, u.next.sponsorship, u.next.company_name, u.id);
    }
  });
  tx(toUpdate);
  console.log(`Committed in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
  db.close();
}

(async () => {
  console.log(`Backend: ${USE_PG ? 'postgres' : 'sqlite'}${APPLY ? '' : '  (dry run)'}`);
  if (USE_PG) await runPg();
  else runSqlite();
})().catch((err) => {
  console.error('backfill-restriction failed:', err.message);
  process.exit(1);
});
