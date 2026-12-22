'use strict';

// Retention (CONFIG.retentionDays, 7 since 2026-12-22): rows past the window
// are deleted, and an undated role whose first sighting is past it isn't
// stored again when a source still lists it (it would otherwise come back as
// new every collect). Runs the real SQLite store on a throwaway file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-'));
process.env.DB_PATH = path.join(dir, 'jobs.db');
process.env.RETENTION_DAYS = '7';
delete process.env.DATABASE_URL;

const { pastRetention } = require('../src/db/reposts');

const DAY = 86_400_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

test('pastRetention: by first sighting, off without a window', () => {
  assert.equal(pastRetention(ago(8), 7), true);
  assert.equal(pastRetention(ago(6), 7), false);
  assert.equal(pastRetention(null, 7), false);
  assert.equal(pastRetention(ago(100), 0), false);
});

let sqlite = null;
try {
  sqlite = require('../src/db/sqlite');
  sqlite.getDb();
} catch {
  sqlite = null;
}

function job(key, extra = {}) {
  return {
    dedupe_key: key,
    source: 'test',
    external_id: key,
    company_name: 'Acme',
    job_title: 'Software Engineer',
    location: 'Austin, TX',
    apply_url: `https://example.com/${key}`,
    description: 'Build things.',
    date_posted: null,
    sponsorship: 'UNKNOWN',
    role_type: 'SWE',
    is_entry_level: 0,
    is_mid_level: 1,
    category: '',
    restriction: '',
    yoe_min: -1,
    ...extra,
  };
}

const count = (key) => sqlite.getDb().prepare('SELECT COUNT(*) AS n FROM jobs WHERE dedupe_key = ?').get(key).n;

test('prune deletes past the window; a still-listed undated role is not stored again', { skip: !sqlite && 'better-sqlite3 not loadable here' }, () => {
  const { upsertJob, pruneStaleJobs, getDb } = sqlite;

  upsertJob(job('old-dated', { date_posted: ago(9) }));
  upsertJob(job('new-dated', { date_posted: ago(2) }));
  upsertJob(job('undated-old'));
  upsertJob(job('undated-new'));
  // The undated role was first seen 10 days ago; its row only a day ago (it
  // was deleted and stored again before this guard).
  getDb().prepare('UPDATE job_history SET first_seen_at = ? WHERE role_key = ?').run(ago(10), 'undated-old');
  getDb().prepare('UPDATE jobs SET first_seen_at = ?, listed_since = ? WHERE dedupe_key = ?').run(ago(1), ago(10), 'undated-old');

  pruneStaleJobs(7);
  assert.equal(count('old-dated'), 0);
  assert.equal(count('new-dated'), 1);
  assert.equal(count('undated-old'), 0, "aged by the role's first sighting, not the row's");
  assert.equal(count('undated-new'), 1);

  // The next collect still lists it: not stored again, its history still kept.
  assert.deepEqual(upsertJob(job('undated-old')), { inserted: 0, updated: 0 });
  assert.equal(count('undated-old'), 0);
  const h = getDb().prepare('SELECT last_seen_at FROM job_history WHERE role_key = ?').get('undated-old');
  assert.ok(h.last_seen_at > ago(1));
});
