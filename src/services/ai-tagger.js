'use strict';

// AI role and sponsorship tags for stored postings, run by POST /admin/ai-tag
// on Vercel (src/api/server.js) after each collect (.github/scripts/ai-tag.sh).
// The model's verdict lands in the same role_type / sponsorship / restriction
// columns the rule classifiers fill, so the board, its filters and the API
// need no change.
//
//   - Each call reads the US postings the model hasn't read yet (ai_tag_key,
//     migration 028), entry and mid-level first, then newest, within a time
//     budget, and writes each verdict with the key of the text it read.
//   - The collect keeps a verdict while the posting's text is unchanged and
//     clears the key when it changes (src/db upsertJob), so an edited
//     posting is read again; so do the backfill scripts.
//   - A posting the model can't answer for (an answer that fails validation
//     twice) keeps its rule tags and is marked read, so it isn't asked about
//     again until its text changes. Postings a call didn't reach (budget, a
//     model outage, every model's quota spent) stay unread for the next call.

const { classify, classifyBatch, modelPool } = require('./ai-tags');
const { tagKey, noTagKey } = require('./tag-key');
const { approvalsFor, normSlug, USCIS_THRESHOLD } = require('./classifier');
const { deriveRestriction } = require('./clearance');

// The JD's own statement decides; when it says nothing (or only "case by
// case" / "transfers"), fall back to the employer's USCIS H-1B record, the
// same signal the rule classifier uses (classifier.js step 4).
function sponsorshipFor(tag, job) {
  if (tag.reason === 'offered') return 'YES';
  if (tag.reason === 'refused') return 'NO';
  if (tag.reason === 'conflicting') return 'UNKNOWN';
  const names = [job.company_name, ...(job.sponsor_company_fallbacks || [])];
  if (job.source === 'getro') {
    // eslint-disable-next-line global-require
    const fromUrl = require('../collectors/getro').employerFromApplyUrl(job.apply_url);
    if (fromUrl) names.push(fromUrl);
  }
  return names.some((n) => n && approvalsFor(normSlug(n)) >= USCIS_THRESHOLD) ? 'YES' : 'UNKNOWN';
}

function applyTag(job, tag) {
  // OTHER means "outside the tracked families". The rules already admitted
  // this posting as software; keep their family rather than hide a real job
  // on one model answer.
  if (tag.role_type !== 'OTHER') job.role_type = tag.role_type;
  job.sponsorship = sponsorshipFor(tag, job);
  // A rule NO_SPONSORSHIP came from the rule verdict, so recompute it from the
  // model's; any other blocking restriction (clearance, ITAR, citizenship,
  // excluded employer) stands.
  job.restriction = deriveRestriction({
    job_title: job.job_title,
    description: job.description,
    company_name: job.company_name,
    sponsorship: job.sponsorship,
    restriction_override: job.restriction === 'NO_SPONSORSHIP' ? undefined : job.restriction,
  });
}

const OUTAGE = /HTTP (?:408|429|5\d\d)|fetch failed|timeout|aborted|ECONN|ENOTFOUND|EAI_AGAIN/i;
const MISCONFIGURED = /HTTP (?:400|401|403)/;
// A request needs about this long; a call doesn't start one with less left.
const MIN_REQUEST_MS = 3000;
// One batched request carries at most this many postings, and stops growing
// at about this much JD text (each JD is cut to 9,000 characters first).
const BATCH_MAX = 10;
const BATCH_CHARS = 40000;

/**
 * Tags up to `limit` unread postings within `budgetMs`.
 * @param {object} opts
 * @param {object} opts.store     src/db (unreadForTags, saveTags)
 * @param {object} opts.options   model options (model-options.js)
 * @param {number} opts.budgetMs  no request starts after this much time
 * @param {number} opts.limit     postings read from the store
 * @param {string} opts.since     ISO time: only postings first seen since
 * @param {Function} [opts.infer] test double for the one-posting model call
 * @param {Function} [opts.inferBatch] test double for the batched model call
 * @param {Function} [opts.onTag] (row, ruleTags, modelTag, job) after each accepted verdict
 * @param {Function} [opts.onError] (row, err) after each failed posting
 * @returns {Promise<object>} counts for the log and the caller
 */
async function tagStored({ store, options, budgetMs, limit, since, infer, inferBatch, onTag, onError }) {
  const deadline = Date.now() + budgetMs;
  const pool = options.pool || modelPool(options.models || [options.model], options.rpm);
  const requestsBefore = pool.requests || 0;
  // Postings per request (options.batch, model-options.js; 1 when unset).
  const size = Math.max(1, Math.min(BATCH_MAX, Math.floor(options.batch) || 1));
  const stats = {
    asked: 0, tagged: 0, failed: 0, saved: 0, remaining: 0, requests: 0, unavailable: false, quota: false,
    roleChanged: 0, sponsorshipChanged: 0, byModel: {}, setAside: [], roles: {}, sponsorship: {},
  };
  const { rows, remaining } = await store.unreadForTags({ limit, since });
  const writes = [];
  let next = 0;
  let stop = false;
  let fatal = null;

  // An accepted verdict.
  function accept(row, tag) {
    const job = { ...row };
    const rules = { role_type: row.role_type, sponsorship: row.sponsorship, restriction: row.restriction };
    applyTag(job, tag);
    const model = tag.model || options.model;
    writes.push({
      id: row.id, text_md5: row.text_md5, key: tagKey(row.job_title, row.description), model, quote: tag.quote,
      role_type: job.role_type, sponsorship: job.sponsorship, restriction: job.restriction ?? '',
    });
    stats.tagged++;
    stats.byModel[model] = (stats.byModel[model] || 0) + 1;
    if (job.role_type !== rules.role_type) stats.roleChanged++;
    if (job.sponsorship !== rules.sponsorship) stats.sponsorshipChanged++;
    stats.roles[job.role_type] = (stats.roles[job.role_type] || 0) + 1;
    stats.sponsorship[tag.reason] = (stats.sponsorship[tag.reason] || 0) + 1;
    onTag?.(row, rules, tag, job);
  }

  // A posting without a verdict. Sets `stop` on an outage or spent quota,
  // `fatal` on a refused key.
  function reject(row, err) {
    onError?.(row, err);
    if (MISCONFIGURED.test(err.message)) {
      fatal = new Error(`AI model rejected the request (${err.message}); check GEMINI_API_KEY / AI_TAG_MODELS`);
      stop = true;
      return;
    }
    // Cut off by this call's own budget, or no model slot left inside it:
    // left for the next call, and no outage.
    if (err.budget || (err.name === 'TimeoutError' && Date.now() >= deadline - MIN_REQUEST_MS)) {
      stats.asked--;
      if (err.budget) stop = true;
      return;
    }
    if (OUTAGE.test(err.message) || err.name === 'TimeoutError') {
      stats.asked--;
      stats.unavailable = true;
      stats.quota ||= /no model left/.test(err.message);
      stop = true;
      return;
    }
    // The model answered, but twice not in a way validate() accepts.
    stats.failed++;
    writes.push({ id: row.id, text_md5: row.text_md5, key: noTagKey(row.job_title, row.description), model: err.model || options.model });
  }

  // One request's postings: one, or a batch (classifyBatch). A batched
  // request that fails as a whole (outage, quota, budget) fails every posting
  // in it the same way, so they all stay unread.
  async function one(batch) {
    stats.asked += batch.length;
    const timeout = Math.max(1000, Math.min(options.timeout ?? 30000, deadline - Date.now()));
    const settings = { ...options, pool, until: deadline, timeout };
    let outcomes;
    try {
      outcomes = size === 1
        ? [{ row: batch[0], tag: await classify(batch[0], settings, infer) }]
        : await classifyBatch(batch, settings, inferBatch, infer);
    } catch (error) {
      outcomes = batch.map((row) => ({ row, error }));
    }
    for (const { row, tag, error } of outcomes) {
      if (error) reject(row, error);
      else accept(row, tag);
    }
  }

  // The next request's postings: up to `size`, within BATCH_CHARS of JD text.
  function take() {
    const batch = [rows[next++]];
    let chars = Math.min(9000, batch[0].description?.length || 0);
    while (batch.length < size && next < rows.length) {
      const more = Math.min(9000, rows[next].description?.length || 0);
      if (chars + more > BATCH_CHARS) break;
      chars += more;
      batch.push(rows[next++]);
    }
    return batch;
  }

  // `options.concurrency` requests at a time (model-options.js; 1 when unset),
  // sharing one paced pool, so each model still stays within its quota.
  const worker = async () => {
    while (!stop && next < rows.length && deadline - Date.now() >= MIN_REQUEST_MS) await one(take());
  };
  const workers = Math.max(1, Math.min(options.concurrency || 1, Math.ceil(rows.length / size)));
  await Promise.all(Array.from({ length: workers }, worker));
  if (fatal) throw fatal;
  stats.saved = writes.length ? await store.saveTags(writes) : 0;
  stats.remaining = Math.max(0, remaining - stats.saved);
  stats.requests = (pool.requests || 0) - requestsBefore;
  stats.setAside = pool.models.filter((m) => m.out).map((m) => `${m.id}: ${m.out}`);
  return stats;
}

module.exports = { tagStored, sponsorshipFor, applyTag };
