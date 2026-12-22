'use strict';

// /jobs?level= — the board's Level filter, run through the real Express app
// on a throwaway SQLite file. Rows written by the rules before 2026-12-21 can
// carry both an entry/mid flag and is_senior = 1 (Microsoft "Senior Software
// Engineer" showed as "entry · 1+ yrs"). Until a backfill rewrites them the
// filter itself must keep such a row out of Entry and Mid.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'level-filter-'));
process.env.DB_PATH = path.join(dir, 'jobs.db');
delete process.env.DATABASE_URL;

const { bulkUpsert } = require('../src/db');
const { createApp } = require('../src/api/server');

function job(title, [entry, mid, senior]) {
  return {
    dedupe_key: `acme|${title}|`.toLowerCase(),
    source: 'test',
    external_id: title,
    company_name: 'Acme',
    job_title: title,
    location: 'Austin, TX',
    apply_url: `https://example.com/${encodeURIComponent(title)}`,
    description: '',
    date_posted: new Date().toISOString(),
    sponsorship: 'YES',
    role_type: 'SWE',
    is_entry_level: entry,
    is_mid_level: mid,
    is_senior: senior,
    category: '',
    restriction: '',
    yoe_min: -1,
  };
}

test('the Level filter never lists a senior-flagged row under Entry or Mid', async (t) => {
  await bulkUpsert([
    job('Software Engineer I', [1, 0, 0]),
    job('Software Engineer II', [0, 1, 0]),
    // Stale rows from the old rules: a range flag and is_senior at once.
    job('Senior Software Engineer', [1, 0, 1]),
    job('Staff Software Engineer', [0, 1, 1]),
    job('Principal Engineer', [0, 0, 1]),
  ]);

  const server = createApp().listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const titles = async (query) => {
    const body = await (await fetch(`${base}/jobs?${query}`)).json();
    return body.data.map((r) => r.job_title).sort();
  };

  assert.deepEqual(await titles('level=entry'), ['Software Engineer I']);
  assert.deepEqual(await titles('level=mid'), ['Software Engineer II']);
  assert.deepEqual(await titles('level=early'), ['Software Engineer I', 'Software Engineer II']);
  assert.deepEqual(await titles(''), ['Software Engineer I', 'Software Engineer II']);
  assert.deepEqual(await titles('level=senior'), [
    'Principal Engineer',
    'Senior Software Engineer',
    'Staff Software Engineer',
  ]);
  assert.equal((await titles('level=any')).length, 5);
});
