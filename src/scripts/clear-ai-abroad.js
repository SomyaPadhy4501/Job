'use strict';

// Un-hide US-board rows the AI board check placed abroad although their
// location names a US place (geo.js `namesUSPlace`) or the AI itself said the
// country is the US: Confluence Technologies' "Pittsburgh, PA" was hidden on
// 2026-12-10 over a line about UK work rights for another office. The check
// no longer does this (crates/accounts/src/board_check.rs `read_reply`); this
// clears what it stored before. The row stays read (ai_key kept), so the
// check doesn't send it again; a restriction it found stays.
//
// Usage (dry run by default — prints every row it would un-hide):
//   DATABASE_URL=... node src/scripts/clear-ai-abroad.js
//   DATABASE_URL=... node src/scripts/clear-ai-abroad.js --apply

const { namesUSPlace, locationLineAbroad } = require('../services/geo');

const APPLY = process.argv.includes('--apply');

// Rows whose abroad verdict doesn't stand: the AI said the US, or the
// location names a US place and the AI's quote isn't the posting's own
// "Location:" line abroad (Appian's "Location: India Chennai" stays hidden).
function wronglyAbroad(row) {
  if (row.ai_us !== 0) return false;
  if (String(row.ai_country || '').toUpperCase() === 'US') return true;
  return namesUSPlace(row.location) && !locationLineAbroad(row.ai_note);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is unset');
    process.exit(1);
  }
  // eslint-disable-next-line global-require
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
    max: 2,
  });
  try {
    const { rows } = await pool.query(
      'SELECT id, company_name, job_title, location, ai_country, ai_us, ai_note, ai_model FROM jobs WHERE ai_us = 0',
    );
    const wrong = rows.filter(wronglyAbroad);
    console.log(`${rows.length} rows placed abroad by the AI check; ${wrong.length} name a US place.`);
    for (const r of wrong) {
      console.log(`  #${r.id} | ${r.company_name} | ${r.job_title} | ${r.location} | AI: ${r.ai_country || '?'} "${String(r.ai_note || '').slice(0, 120)}" (${r.ai_model || '?'})`);
    }
    if (!APPLY) {
      console.log('Dry run. Re-run with --apply to un-hide them.');
      return;
    }
    if (wrong.length) {
      const ids = wrong.map((r) => r.id);
      // The note was the abroad quote unless a restriction also hid the row.
      const res = await pool.query(
        `UPDATE jobs SET ai_us = NULL, ai_country = NULL,
                ai_note = CASE WHEN ai_restriction = '' THEN NULL ELSE ai_note END
          WHERE id = ANY($1) AND ai_us = 0`,
        [ids],
      );
      console.log(`Un-hid ${res.rowCount} rows.`);
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { wronglyAbroad };
