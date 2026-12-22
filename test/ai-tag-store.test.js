'use strict';

// AI tags in the store (migration 028): POST /admin/ai-tag reads unread
// postings and saves verdicts keyed to the text it read; the collect's upsert
// must keep a verdict while the text is unchanged and clear the key when it
// changes, so the posting is read again. Runs the real SQLite backend on a
// throwaway file; src/db/pg.js has the same SQL for Postgres.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-tag-store-'));
process.env.DB_PATH = path.join(dir, 'jobs.db');
delete process.env.DATABASE_URL;

const { upsertJob, unreadForTags, saveTags, getDb } = require('../src/db/sqlite');
const { tagKey, noTagKey, textMd5 } = require('../src/services/tag-key');

const TEXT = 'Build backend services in Go. We will sponsor H-1B visas for this role.';
function job(extra = {}) {
  return {
    dedupe_key: 'acme|software engineer|austin', source: 'greenhouse', external_id: '1',
    company_name: 'Acme', job_title: 'Software Engineer', location: 'Austin, TX',
    apply_url: 'https://boards.greenhouse.io/acme/jobs/1', description: TEXT,
    date_posted: new Date().toISOString(), sponsorship: 'UNKNOWN', role_type: 'SWE',
    is_entry_level: 1, is_mid_level: 0, category: '', restriction: '', yoe_min: 0, is_senior: 0, country: 'US',
    ...extra,
  };
}
const stored = () => getDb().prepare('SELECT * FROM jobs WHERE apply_url = ?').get(job().apply_url);
const unread = () => unreadForTags({ limit: 10, since: '2000-01-01' });

test('an AI verdict survives re-collects of the same text and is read again after an edit', () => {
  upsertJob(job());
  let { rows, remaining } = unread();
  assert.equal(remaining, 1);
  assert.equal(rows[0].text_md5, textMd5('Software Engineer', TEXT));

  // A verdict saved against text that changed since it was read is dropped.
  assert.equal(saveTags([{ id: rows[0].id, text_md5: 'stale', key: 'k', model: 'm', role_type: 'MLE' }]), 0);

  assert.equal(saveTags([{
    id: rows[0].id, text_md5: rows[0].text_md5, key: tagKey('Software Engineer', TEXT), model: 'gemini-test',
    quote: 'We will sponsor H-1B visas for this role.', role_type: 'MLE', sponsorship: 'YES', restriction: '',
  }]), 1);
  assert.equal(unread().remaining, 0);

  // The next collect brings the same text with the rules' tags: the AI's stand.
  upsertJob(job({ sponsorship: 'UNKNOWN', role_type: 'SWE' }));
  let r = stored();
  assert.deepEqual([r.role_type, r.sponsorship, r.ai_tag_model], ['MLE', 'YES', 'gemini-test']);
  assert.equal(r.ai_tag_key, tagKey('Software Engineer', TEXT));

  // A re-fetch without a description is still the text the model read.
  upsertJob(job({ description: '', role_type: 'SWE' }));
  r = stored();
  assert.deepEqual([r.role_type, r.sponsorship, r.description], ['MLE', 'YES', TEXT]);

  // An edited posting gets the rules' tags and is unread again.
  upsertJob(job({ description: `${TEXT} New: on-call rotation.`, role_type: 'SRE', sponsorship: 'UNKNOWN' }));
  r = stored();
  assert.deepEqual([r.role_type, r.sponsorship, r.ai_tag_key], ['SRE', 'UNKNOWN', null]);
  assert.equal(unread().remaining, 1);
});

test('a posting the model could not answer for stays read, with the rules deciding its tags', () => {
  const { rows } = unread();
  const r0 = rows[0];
  assert.equal(saveTags([{ id: r0.id, text_md5: r0.text_md5, key: noTagKey(r0.job_title, r0.description), model: 'gemini-test' }]), 1);
  assert.equal(stored().role_type, 'SRE'); // tags untouched
  assert.equal(unread().remaining, 0);

  // Same text again: the rules' tags apply (there is no AI verdict), the marker stays.
  upsertJob(job({ description: r0.description, role_type: 'SWE' }));
  const r = stored();
  assert.equal(r.role_type, 'SWE');
  assert.equal(r.ai_tag_key, noTagKey(r0.job_title, r0.description));
  assert.equal(unread().remaining, 0);
});

test('only visible US postings with text are offered to the model', () => {
  upsertJob(job({ dedupe_key: 'acme|de', apply_url: 'https://boards.greenhouse.io/acme/jobs/2', country: 'DE' }));
  upsertJob(job({ dedupe_key: 'acme|nodesc', apply_url: 'https://boards.greenhouse.io/acme/jobs/3', description: '' }));
  upsertJob(job({ dedupe_key: 'acme|hidden', apply_url: 'https://boards.greenhouse.io/acme/jobs/4', restriction: 'CLEARANCE' }));
  upsertJob(job({ dedupe_key: 'acme|senior', apply_url: 'https://boards.greenhouse.io/acme/jobs/5', is_senior: 1, is_entry_level: 0 }));
  upsertJob(job({ dedupe_key: 'acme|entry', apply_url: 'https://boards.greenhouse.io/acme/jobs/6' }));
  const { rows, remaining } = unread();
  assert.equal(remaining, 2);
  // Entry and mid-level first.
  assert.deepEqual(rows.map((r) => r.apply_url), ['https://boards.greenhouse.io/acme/jobs/6', 'https://boards.greenhouse.io/acme/jobs/5']);
});
