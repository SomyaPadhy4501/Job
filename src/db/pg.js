'use strict';

/**
 * Postgres backend for src/db/index.js.
 * Activated when DATABASE_URL env var is set.
 * Exports the same API as src/db/sqlite.js — all functions return Promises.
 *
 * Schema: run migrations/001_init.sql once against Neon before deploying.
 * No programmatic migrations here — additive migrations go into new .sql files.
 */

const { Pool } = require('pg');
const { CONFIG } = require('../config');
const { DISQUALIFYING_SQL } = require('../services/clearance');
const { windows, historyCutoff, pastRetention } = require('./reposts');
const { VERSION: TAG_VERSION } = require('../services/tag-key');

let pool = null;

// AI tags (migration 028, src/services/tag-key.js) in upsertJob's UPDATE, where
// $3 is the fetched description and $19 the tag version. The text a re-fetch
// leaves stored: the stored title (never updated) and the new description, or
// the stored one when the fetch has none.
const STORED_TEXT_MD5 = `md5(COALESCE(job_title,'') || '|' || CASE WHEN COALESCE($3::text,'') = '' THEN COALESCE(description,'') ELSE $3::text END)`;
// The model read exactly this text: its verdict stands over the rules' one.
const AI_KEPT = `ai_tag_key = $19::text || ':' || ${STORED_TEXT_MD5}`;
// The model read this text (verdict or none): keep the marker, else clear it so
// POST /admin/ai-tag reads the changed posting again.
const AI_READ = `ai_tag_key IN ($19::text || ':' || ${STORED_TEXT_MD5}, $19::text || '-no:' || ${STORED_TEXT_MD5})`;

function getPool() {
  if (pool) return pool;
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // Neon requires SSL in production; allow self-signed certs on dev branches.
    ssl: process.env.DATABASE_URL.includes('localhost')
      ? false
      : { rejectUnauthorized: false },
    max: 5,              // serverless: keep pool small
    idleTimeoutMillis: 10_000,
    // Neon free tier auto-suspends; cold-start can take 10s+ on first hit.
    connectionTimeoutMillis: 30_000,
  });
  pool.on('error', (err) => {
    // eslint-disable-next-line no-console
    console.error('[pg] pool error', err.message);
  });
  return pool;
}

// Convenience: returns the pool (mirrors getDb() on the SQLite backend).
function getDb() {
  return getPool();
}

// ISO timestamp helper — avoids importing from config.
function now() {
  return new Date().toISOString();
}

// Upserts the role's job_history row (src/db/reposts.js) and returns its
// repost count and first sighting, which the jobs row copies.
async function trackHistory(db, job, isNew) {
  const w = windows();
  const { rows } = await db.query(
    `INSERT INTO job_history AS h (role_key, first_seen_at, last_seen_at, last_posted, repost_count)
     VALUES ($1, $2, $2, $3, 0)
     ON CONFLICT (role_key) DO UPDATE SET
       repost_count = h.repost_count + CASE
         WHEN $4::boolean AND h.last_seen_at < $5 THEN 1
         WHEN EXCLUDED.last_posted >= $6 AND h.last_posted < $7 AND h.first_seen_at < $7 THEN 1
         ELSE 0 END,
       last_seen_at = EXCLUDED.last_seen_at,
       last_posted  = GREATEST(h.last_posted, EXCLUDED.last_posted)
     RETURNING repost_count, first_seen_at`,
    [job.dedupe_key, w.now, job.date_posted || null, isNew, w.dayAgo, w.recent, w.weekAgo],
  );
  return rows[0];
}

/**
 * Upsert a single normalised job row.
 * `client` is an optional pg.PoolClient for use inside a transaction.
 * Returns { inserted: 0|1, updated: 0|1 }.
 */
async function upsertJob(job, client) {
  const db = client || getPool();

  // Primary lookup: the same link. A link names one posting, while one
  // company|title|location key can cover several (separate openings are keyed
  // `<key>#<opening>`, see dedupe.js). Matching the key first let an opening
  // whose group had shrunk back to the plain key overwrite an older row that
  // held a different opening, leaving the opening's own row as a duplicate.
  let existing;
  if (job.apply_url) {
    const { rows: byUrl } = await db.query(
      'SELECT id FROM jobs WHERE apply_url = $1 LIMIT 1',
      [job.apply_url],
    );
    existing = byUrl[0];
  }

  // Secondary lookup: dedupe_key. The same role under a new link (re-listed)
  // or relayed by another source with a different one.
  if (!existing) {
    const { rows: byKey } = await db.query(
      'SELECT id FROM jobs WHERE dedupe_key = $1',
      [job.dedupe_key],
    );
    existing = byKey[0];
  }

  const history = await trackHistory(db, job, !existing);

  // Retention (CONFIG.retentionDays): an undated role first seen before the
  // window isn't stored again once deleted; its history row is still kept.
  if (!existing && !job.date_posted && pastRetention(history.first_seen_at, CONFIG.retentionDays)) {
    return { inserted: 0, updated: 0 };
  }

  if (existing) {
    // A re-fetch that comes back without a description (a rate-limited detail
    // request, a row past a collector's per-run cap) must not erase the one
    // already stored: sponsorship, restriction, level and experience were derived
    // from that text, and recomputing them from nothing turns a stored "will not
    // sponsor" back into a USCIS-driven YES. Keep the stored values only when the
    // stored row actually has text; rows that never had any still update freely.
    //
    // date_posted keeps the EARLIEST date seen. Employers re-list a role to bump
    // it (new posting date, same company/title/location), and taking the new
    // date put a weeks-old job back at the top of the 7-day window as if new.
    // ISO-8601 strings compare correctly as text, and LEAST ignores NULLs.
    // A Built In link never replaces an employer's own: Built In's needs a
    // Built In sign-in before it reaches the company (builtin-resolve.js).
    await db.query(
      `UPDATE jobs
         SET last_seen_at   = $1,
             apply_url      = CASE WHEN $2 ~* '^https?://(www\\.)?builtin\\.com/'
                                    AND apply_url !~* '^https?://(www\\.)?builtin\\.com/'
                                   THEN apply_url ELSE $2 END,
             description    = CASE WHEN COALESCE($3::text,'') = '' THEN description ELSE $3::text END,
             location       = $4,
             date_posted    = LEAST(date_posted, COALESCE($5, date_posted)),
             sponsorship    = CASE WHEN ${AI_KEPT} THEN sponsorship
                                   WHEN COALESCE($3::text,'') = '' AND COALESCE(description,'') <> '' THEN sponsorship ELSE $6 END,
             role_type      = CASE WHEN ${AI_KEPT} THEN role_type ELSE $7 END,
             category       = $8,
             is_entry_level = CASE WHEN COALESCE($3::text,'') = '' AND COALESCE(description,'') <> '' THEN is_entry_level ELSE $9 END,
             is_mid_level   = CASE WHEN COALESCE($3::text,'') = '' AND COALESCE(description,'') <> '' THEN is_mid_level ELSE $10 END,
             restriction    = CASE WHEN ${AI_KEPT} THEN restriction
                                   WHEN COALESCE($3::text,'') = '' AND COALESCE(description,'') <> '' THEN restriction ELSE $11 END,
             ai_tag_key     = CASE WHEN ${AI_READ} THEN ai_tag_key ELSE NULL END,
             yoe_min        = CASE WHEN COALESCE($3::text,'') = '' AND COALESCE(description,'') <> '' THEN yoe_min ELSE $12 END,
             repost_count   = $14,
             listed_since   = $15,
             is_senior      = CASE WHEN COALESCE($3::text,'') = '' AND COALESCE(description,'') <> '' THEN is_senior ELSE $16 END,
             country        = $17,
             lang           = CASE WHEN COALESCE($3::text,'') = '' AND COALESCE(description,'') <> '' THEN lang ELSE $18 END,
             -- A changed posting is translated again (src/scripts/translate-jobs.js).
             description_en = CASE WHEN COALESCE($3::text,'') = '' OR $3::text = description THEN description_en ELSE NULL END
       WHERE id = $13`,
      [
        now(),
        job.apply_url,
        job.description,
        job.location,
        job.date_posted,
        job.sponsorship,
        job.role_type,
        job.category,
        job.is_entry_level,
        job.is_mid_level,
        // `?? ''` is load-bearing: pg binds undefined -> NULL, and a
        // NOT NULL DEFAULT does not rescue an explicitly-passed NULL — it
        // raises a not-null violation that aborts the whole bulkUpsert.
        job.restriction ?? '',
        job.yoe_min ?? -1,
        existing.id,
        history.repost_count,
        history.first_seen_at,
        job.is_senior ?? 0,
        job.country || 'US',
        job.lang ?? null,
        TAG_VERSION,
      ],
    );
    return { inserted: 0, updated: 1 };
  }

  const ts = now();
  await db.query(
    `INSERT INTO jobs
       (dedupe_key, source, external_id, company_name, job_title, location,
        apply_url, description, date_posted, sponsorship, role_type, category,
        is_entry_level, is_mid_level, first_seen_at, last_seen_at, restriction, yoe_min,
        repost_count, listed_since, is_senior, country, lang)
     VALUES
       ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16,$17,$18,$19,$20,$21,$22)`,
    [
      job.dedupe_key,
      job.source,
      job.external_id,
      job.company_name,
      job.job_title,
      job.location,
      job.apply_url,
      job.description,
      job.date_posted,
      job.sponsorship,
      job.role_type,
      job.category,
      job.is_entry_level,
      job.is_mid_level,
      // $15 is deliberately reused for both first_seen_at and last_seen_at.
      // New columns are APPENDED after it so that reuse stays untouched —
      // renumbering here would be a silent-corruption risk CI cannot catch.
      ts,
      job.restriction ?? '',
      job.yoe_min ?? -1,
      history.repost_count,
      history.first_seen_at,
      job.is_senior ?? 0,
      job.country || 'US',
      job.lang ?? null,
    ],
  );
  return { inserted: 1, updated: 0 };
}

// Rows per transaction. One transaction for the whole run meant a single bad
// row (say a dedupe_key clash with a scraper ingest landing at the same moment)
// rolled back every job the run had fetched.
const UPSERT_CHUNK = 250;

// Redoes a failed chunk one row at a time, each behind a savepoint, so only
// the rows that really fail are skipped. If every row fails, the problem isn't
// the rows (connection lost, schema mismatch): throw so the run fails loudly.
async function upsertRowByRow(client, rows) {
  let inserted = 0;
  let updated = 0;
  let failed = 0;
  let lastErr;
  await client.query('BEGIN');
  try {
    for (const row of rows) {
      await client.query('SAVEPOINT row_upsert');
      try {
        const r = await upsertJob(row, client);
        await client.query('RELEASE SAVEPOINT row_upsert');
        inserted += r.inserted;
        updated += r.updated;
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT row_upsert');
        failed++;
        lastErr = err;
        console.warn(`[db] skipped one job (${row.apply_url || row.dedupe_key}): ${err.message}`);
      }
    }
    if (failed === rows.length) throw lastErr;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
  return { inserted, updated, failed };
}

// Chunks saved at once, each on its own pooled connection (the pool holds 5).
// Every row costs 3-4 round trips to Neon, so one connection took 14+ minutes
// for the ~8,000 rows a collect has fetched since all levels and 45 days are
// kept (2026-12-05), and the workflow's timeout killed it mid-save. A run's
// rows are deduped first, so two chunks never write the same row.
const UPSERT_WORKERS = 4;

// One chunk in one transaction; if any row fails, redo it row by row.
async function upsertChunk(client, chunk) {
  try {
    await client.query('BEGIN');
    const r = { inserted: 0, updated: 0, failed: 0 };
    for (const row of chunk) {
      const one = await upsertJob(row, client);
      r.inserted += one.inserted;
      r.updated += one.updated;
    }
    await client.query('COMMIT');
    return r;
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    return upsertRowByRow(client, chunk);
  }
}

/**
 * Bulk-upsert normalised rows in transactions of UPSERT_CHUNK rows,
 * UPSERT_WORKERS chunks at a time. Returns { inserted, updated, failed }.
 */
async function bulkUpsert(rows) {
  if (!rows.length) return { inserted: 0, updated: 0, failed: 0 };
  const chunks = [];
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) chunks.push(rows.slice(i, i + UPSERT_CHUNK));
  const total = { inserted: 0, updated: 0, failed: 0 };
  let next = 0;
  const worker = async () => {
    const client = await getPool().connect();
    try {
      while (next < chunks.length) {
        const r = await upsertChunk(client, chunks[next++]);
        total.inserted += r.inserted;
        total.updated += r.updated;
        total.failed += r.failed;
      }
    } finally {
      client.release();
    }
  };
  await Promise.all(Array.from({ length: Math.min(UPSERT_WORKERS, chunks.length) }, worker));
  return total;
}

async function pruneStaleJobs(days) {
  if (!days || days <= 0) return 0;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const { rowCount } = await getPool().query(
    `DELETE FROM jobs
      WHERE (date_posted IS NOT NULL AND date_posted < $1)
         OR (date_posted IS NULL     AND COALESCE(listed_since, first_seen_at) < $1)`,
    [cutoff],
  );
  await getPool().query('DELETE FROM job_history WHERE last_seen_at < $1', [historyCutoff()]);
  return rowCount;
}

// Delete rows by apply link (see the expiry note in collect.js). Chunked so a
// big catalogue doesn't build one enormous parameter array.
async function deleteByApplyUrls(urls) {
  let n = 0;
  for (let i = 0; i < urls.length; i += 1000) {
    const { rowCount } = await getPool().query('DELETE FROM jobs WHERE apply_url = ANY($1)', [urls.slice(i, i + 1000)]);
    n += rowCount;
  }
  return n;
}

// Apply links of a source's jobs that already have a description, so a
// collector can skip re-reading them (upsert keeps a stored description when
// a run brings none).
async function describedApplyUrls(source) {
  const { rows } = await getPool().query(
    `SELECT apply_url FROM jobs WHERE source = $1 AND COALESCE(description, '') <> ''`,
    [source],
  );
  return new Set(rows.map((r) => r.apply_url));
}

// Stored rows of one source's companies, for closed-job detection
// (src/services/closed.js). Needs migrations/006_missed_runs.sql.
async function jobsForCompanies(source, names) {
  const { rows } = await getPool().query(
    `SELECT id, company_name, apply_url, last_seen_at, missed_runs
       FROM jobs
      WHERE source = $1 AND company_name = ANY($2)`,
    [source, names],
  );
  return rows;
}

// Applies a closed-job plan; returns the rows deleted. A row updated since the
// run started (a scraper or extension ingest landing meanwhile) was just seen,
// so it's neither counted nor deleted.
async function recordMisses({ reset, missed, closed }, since) {
  const db = getPool();
  if (reset.length) await db.query('UPDATE jobs SET missed_runs = 0 WHERE id = ANY($1)', [reset]);
  if (missed.length) {
    await db.query('UPDATE jobs SET missed_runs = missed_runs + 1 WHERE id = ANY($1) AND last_seen_at < $2', [
      missed,
      since,
    ]);
  }
  if (!closed.length) return 0;
  const { rowCount } = await db.query('DELETE FROM jobs WHERE id = ANY($1) AND last_seen_at < $2', [closed, since]);
  return rowCount;
}

async function startRun() {
  const { rows } = await getPool().query(
    `INSERT INTO collection_runs (started_at) VALUES ($1) RETURNING id`,
    [now()],
  );
  return Number(rows[0].id);
}

async function finishRun(id, stats) {
  await getPool().query(
    `UPDATE collection_runs
        SET finished_at    = $1,
            companies_ok   = $2,
            companies_fail = $3,
            jobs_inserted  = $4,
            jobs_updated   = $5,
            errors         = $6
      WHERE id = $7`,
    [
      now(),
      stats.companies_ok,
      stats.companies_fail,
      stats.jobs_inserted,
      stats.jobs_updated,
      stats.errors ? JSON.stringify(stats.errors) : null,
      id,
    ],
  );
}

// WHERE clause shared by queryJobs and queryCompanies, so the grouped view
// and the flat list can never disagree about which rows a filter admits.
function buildWhere({ search, title, sponsorship, company, companies, role, level, source, restriction, country, abroad }) {
  const clauses = [];
  const params = [];
  let idx = 1;

  if (Array.isArray(companies) && companies.length) {
    clauses.push(`company_name = ANY($${idx++})`);
    params.push(companies);
  }
  // Display window (CONFIG.visibleDays). ISO-8601 strings compare correctly
  // as text, so no cast is needed.
  if (CONFIG.visibleDays > 0) {
    clauses.push(`COALESCE(date_posted, first_seen_at) >= $${idx++}`);
    params.push(new Date(Date.now() - CONFIG.visibleDays * 86_400_000).toISOString());
  }

  if (search) {
    clauses.push(`LOWER(company_name) LIKE $${idx++}`);
    params.push(`%${search.toLowerCase()}%`);
  }
  if (title) {
    // German postings match on their English title too.
    clauses.push(`(LOWER(job_title) LIKE $${idx} OR LOWER(COALESCE(title_en, '')) LIKE $${idx})`);
    idx++;
    params.push(`%${title.toLowerCase()}%`);
  }
  // 'US' unless asked for Germany ('DE'), so callers that predate countries
  // see what they always saw.
  clauses.push(`country = $${idx++}`);
  params.push(country === 'DE' ? 'DE' : 'US');
  // Postings the AI check (migrations/022) placed outside the US: hidden from
  // the US board unless asked ('all' shows them too, 'only' lists them).
  if (country !== 'DE') {
    if (abroad === 'only') clauses.push('ai_us = 0');
    else if (abroad !== 'all') clauses.push('ai_us IS DISTINCT FROM 0');
  }
  if (sponsorship) {
    clauses.push(`sponsorship = $${idx++}`);
    params.push(sponsorship);
  }
  if (company) {
    clauses.push(`LOWER(company_name) = $${idx++}`);
    params.push(company.toLowerCase());
  }
  if (role) {
    clauses.push(`role_type = $${idx++}`);
    params.push(role);
  }
  if (source) {
    clauses.push(`source = $${idx++}`);
    params.push(source);
  }
  // No level: everything but senior roles (is_senior), the board's range
  // until 2026-12-05. 'any' adds them back; 'senior' lists only them. A senior
  // row is never listed as entry or mid, even one stored with both flags
  // before levelOf made them exclusive (2026-12-21).
  if (level === 'entry')  clauses.push('is_entry_level = 1 AND is_senior = 0');
  else if (level === 'mid') clauses.push('is_mid_level = 1 AND is_senior = 0');
  else if (level === 'early') clauses.push('(is_entry_level = 1 OR is_mid_level = 1) AND is_senior = 0');
  else if (level === 'senior') clauses.push('is_senior = 1');
  else if (level !== 'any') clauses.push('is_senior = 0');
  // restriction: 'hide' drops roles a sponsorship candidate is legally barred
  // from. EXPORT_ADVISORY / CLEARANCE_PREFERRED stay visible — they name a
  // restriction without imposing one. Literal enum, no bind param, so `idx`
  // is undisturbed.
  // The AI check's verdicts (ai_restriction: no sponsorship, citizenship,
  // clearance) count with the rules'.
  if (restriction === 'hide') {
    clauses.push(`restriction NOT IN (${DISQUALIFYING_SQL}) AND ai_restriction = ''`);
  } else if (restriction === 'only') {
    clauses.push(`(restriction IN (${DISQUALIFYING_SQL}) OR ai_restriction <> '')`);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return { where, params, idx };
}

async function queryJobs(filters) {
  const { limit, offset } = filters;
  const { where, params, idx } = buildWhere(filters);

  const { rows: [{ c }] } = await getPool().query(
    `SELECT COUNT(*)::int AS c FROM jobs ${where}`,
    params,
  );

  const { rows } = await getPool().query(
    `SELECT id, source, company_name, job_title, location, apply_url,
            date_posted, sponsorship, role_type, category, restriction, yoe_min,
            is_entry_level, is_mid_level, is_senior, country, lang, title_en,
            first_seen_at, last_seen_at, repost_count, listed_since,
            ai_us, ai_country, ai_restriction, ai_note
       FROM jobs
       ${where}
      -- Undated rows (Tesla and most captures) sort by when the board first
      -- saw them, the date the page shows ("Seen 2h ago"). Sorting them
      -- after every dated row buried today's finds under week-old postings.
      ORDER BY
        COALESCE(date_posted, first_seen_at) DESC,
        first_seen_at DESC,
        id DESC
      LIMIT $${idx} OFFSET $${idx + 1}`,
    [...params, limit, offset],
  );

  return { total: c, rows };
}

// One row per company: how many roles match the filters, and the newest
// posting date — the grouped view's sort key, so a company surfaces when it
// posts something new, same as the flat list's newest-first order.
async function queryCompanies(filters) {
  const { limit, offset } = filters;
  const { where, params, idx } = buildWhere(filters);
  const { rows: [{ c }] } = await getPool().query(
    `SELECT COUNT(DISTINCT company_name)::int AS c FROM jobs ${where}`,
    params,
  );
  const { rows } = await getPool().query(
    `SELECT company_name,
            COUNT(*)::int AS roles,
            MAX(date_posted) AS latest_posted,
            MAX(first_seen_at) AS latest_seen,
            BOOL_OR(sponsorship = 'YES') AS sponsors
       FROM jobs
       ${where}
      GROUP BY company_name
      ORDER BY MAX(COALESCE(date_posted, first_seen_at)) DESC, MAX(first_seen_at) DESC, company_name
      LIMIT $${idx} OFFSET $${idx + 1}`,
    [...params, limit, offset],
  );
  return { total: c, rows };
}

// The newest matching job for each of `companies`, under the same filters —
// the grouped view shows it in the company's header row.
async function queryNewestJobs(filters, companies) {
  if (!companies.length) return [];
  const { where, params } = buildWhere({ ...filters, companies });
  const { rows } = await getPool().query(
    `SELECT * FROM (
       SELECT id, source, company_name, job_title, location, apply_url,
              date_posted, sponsorship, role_type, category, restriction, yoe_min,
              is_entry_level, is_mid_level, first_seen_at, last_seen_at,
              repost_count, listed_since, is_senior, country, lang, title_en,
              ai_us, ai_country, ai_restriction, ai_note,
              ROW_NUMBER() OVER (
                PARTITION BY company_name
                ORDER BY COALESCE(date_posted, first_seen_at) DESC, first_seen_at DESC, id DESC
              ) AS rn
         FROM jobs ${where}
     ) t WHERE rn = 1`,
    params,
  );
  return rows;
}

// AI tags (POST /admin/ai-tag, src/services/ai-tagger.js). US postings with
// text the model hasn't read under this tag version, hidden ones left out (a
// refusal or clearance the rules read stands whatever the model says).
// Entry and mid-level rows first, then newest. text_md5 lets saveTags skip a
// row whose text changed in between.
const UNREAD = `country = 'US' AND COALESCE(description,'') <> ''
  AND restriction NOT IN (${DISQUALIFYING_SQL})
  AND (ai_tag_key IS NULL OR (ai_tag_key NOT LIKE $1 AND ai_tag_key NOT LIKE $2))`;

async function unreadForTags({ limit, since }) {
  const params = [`${TAG_VERSION}:%`, `${TAG_VERSION}-no:%`, since];
  const { rows } = await getPool().query(
    `SELECT id, source, company_name, job_title, description, apply_url, role_type, sponsorship, restriction,
            md5(COALESCE(job_title,'') || '|' || COALESCE(description,'')) AS text_md5
       FROM jobs WHERE ${UNREAD} AND first_seen_at >= $3
      ORDER BY is_senior ASC, first_seen_at DESC
      LIMIT $4`,
    [...params, limit],
  );
  const { rows: [{ n }] } = await getPool().query(
    `SELECT COUNT(*)::int AS n FROM jobs WHERE ${UNREAD} AND first_seen_at >= $3`, params);
  return { rows, remaining: n };
}

// Writes the model's verdicts, or its "no answer" marker with the tags left
// as they are (null fields). Returns how many rows were written.
async function saveTags(tags) {
  let saved = 0;
  for (const t of tags) {
    const { rowCount } = await getPool().query(
      `UPDATE jobs
          SET role_type = COALESCE($2, role_type), sponsorship = COALESCE($3, sponsorship),
              restriction = COALESCE($4, restriction),
              ai_tag_key = $5, ai_tag_model = $6, ai_tag_quote = $7
        WHERE id = $1 AND md5(COALESCE(job_title,'') || '|' || COALESCE(description,'')) = $8`,
      [t.id, t.role_type ?? null, t.sponsorship ?? null, t.restriction ?? null, t.key, t.model, t.quote ?? null, t.text_md5],
    );
    saved += rowCount;
  }
  return saved;
}

async function getJobById(id) {
  const { rows } = await getPool().query('SELECT * FROM jobs WHERE id = $1', [id]);
  return rows[0] || null;
}

async function statsSummary() {
  const db = getPool();
  const [
    { rows: [{ c: total }] },
    { rows: bySponsor },
    { rows: byRole },
    { rows: bySource },
    { rows: [{ c: entryLevel }] },
    { rows: [{ c: midLevel }] },
    { rows: lastRunRows },
    { rows: byCountry },
  ] = await Promise.all([
    db.query('SELECT COUNT(*)::int AS c FROM jobs'),
    db.query('SELECT sponsorship, COUNT(*)::int AS c FROM jobs GROUP BY sponsorship'),
    db.query('SELECT role_type, COUNT(*)::int AS c FROM jobs GROUP BY role_type ORDER BY c DESC'),
    db.query('SELECT source, COUNT(*)::int AS c FROM jobs GROUP BY source ORDER BY c DESC'),
    db.query('SELECT COUNT(*)::int AS c FROM jobs WHERE is_entry_level = 1'),
    db.query('SELECT COUNT(*)::int AS c FROM jobs WHERE is_mid_level = 1'),
    db.query('SELECT * FROM collection_runs ORDER BY id DESC LIMIT 1'),
    db.query('SELECT country, COUNT(*)::int AS c FROM jobs GROUP BY country'),
  ]);

  return {
    total,
    entryLevel,
    midLevel,
    bySponsor,
    byRole,
    bySource,
    byCountry,
    lastRun: lastRunRows[0] || null,
  };
}

module.exports = {
  getDb,
  upsertJob,
  bulkUpsert,
  startRun,
  finishRun,
  queryJobs,
  queryCompanies,
  queryNewestJobs,
  getJobById,
  statsSummary,
  pruneStaleJobs,
  deleteByApplyUrls,
  jobsForCompanies,
  recordMisses,
  describedApplyUrls,
  unreadForTags,
  saveTags,
};
