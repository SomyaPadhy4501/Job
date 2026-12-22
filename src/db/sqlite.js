'use strict';

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { CONFIG } = require('../config');
const { DISQUALIFYING_SQL } = require('../services/clearance');
const { windows, historyCutoff, pastRetention } = require('./reposts');
const { VERSION: TAG_VERSION, md5 } = require('../services/tag-key');

// AI tags in upsertJob's UPDATE: the same rules as pg.js (AI_KEPT / AI_READ),
// with md5() registered on the connection in getDb().
const STORED_TEXT_MD5 = `md5(COALESCE(job_title,'') || '|' || CASE WHEN COALESCE(@description,'') = '' THEN COALESCE(description,'') ELSE @description END)`;
const AI_KEPT = `ai_tag_key = @tag_version || ':' || ${STORED_TEXT_MD5}`;
const AI_READ = `ai_tag_key IN (@tag_version || ':' || ${STORED_TEXT_MD5}, @tag_version || '-no:' || ${STORED_TEXT_MD5})`;

let db = null;

function getDb() {
  if (db) return db;
  const dbPath = path.resolve(CONFIG.dbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // Postgres has md5(); the AI tag key (src/services/tag-key.js) needs it here too.
  db.function('md5', { deterministic: true }, (v) => (v == null ? null : md5(String(v))));
  initSchema(db);
  migrate(db);
  return db;
}

function initSchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      dedupe_key     TEXT    NOT NULL UNIQUE,
      source         TEXT    NOT NULL,
      external_id    TEXT,
      company_name   TEXT    NOT NULL,
      job_title      TEXT    NOT NULL,
      location       TEXT,
      apply_url      TEXT    NOT NULL,
      description    TEXT,
      date_posted    TEXT,
      sponsorship    TEXT    NOT NULL DEFAULT 'UNKNOWN',
      role_type      TEXT    NOT NULL DEFAULT 'OTHER',
      category       TEXT    NOT NULL DEFAULT 'SMALL',
      restriction    TEXT    NOT NULL DEFAULT '',
      yoe_min        INTEGER NOT NULL DEFAULT -1,
      is_entry_level INTEGER NOT NULL DEFAULT 0,
      is_mid_level   INTEGER NOT NULL DEFAULT 0,
      first_seen_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      last_seen_at   TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_company    ON jobs (company_name);
    CREATE INDEX IF NOT EXISTS idx_jobs_sponsor    ON jobs (sponsorship);
    CREATE INDEX IF NOT EXISTS idx_jobs_title      ON jobs (job_title);
    CREATE INDEX IF NOT EXISTS idx_jobs_posted     ON jobs (date_posted);
    CREATE INDEX IF NOT EXISTS idx_jobs_role       ON jobs (role_type);
    CREATE INDEX IF NOT EXISTS idx_jobs_entry      ON jobs (is_entry_level);
    CREATE INDEX IF NOT EXISTS idx_jobs_applyurl   ON jobs (apply_url);

    CREATE TABLE IF NOT EXISTS collection_runs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at      TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at     TEXT,
      companies_ok    INTEGER NOT NULL DEFAULT 0,
      companies_fail  INTEGER NOT NULL DEFAULT 0,
      jobs_inserted   INTEGER NOT NULL DEFAULT 0,
      jobs_updated    INTEGER NOT NULL DEFAULT 0,
      errors          TEXT
    );
  `);
}

// Additive migrations for existing DBs created before these columns/indexes existed.
function migrate(database) {
  const cols = database.prepare("PRAGMA table_info(jobs)").all().map((r) => r.name);
  if (!cols.includes('role_type')) {
    database.exec("ALTER TABLE jobs ADD COLUMN role_type TEXT NOT NULL DEFAULT 'OTHER'");
    database.exec("CREATE INDEX IF NOT EXISTS idx_jobs_role ON jobs (role_type)");
  }
  if (!cols.includes('is_entry_level')) {
    database.exec('ALTER TABLE jobs ADD COLUMN is_entry_level INTEGER NOT NULL DEFAULT 0');
    database.exec('CREATE INDEX IF NOT EXISTS idx_jobs_entry ON jobs (is_entry_level)');
  }
  if (!cols.includes('is_mid_level')) {
    database.exec('ALTER TABLE jobs ADD COLUMN is_mid_level INTEGER NOT NULL DEFAULT 0');
    database.exec('CREATE INDEX IF NOT EXISTS idx_jobs_mid ON jobs (is_mid_level)');
  }
  if (!cols.includes('category')) {
    database.exec("ALTER TABLE jobs ADD COLUMN category TEXT NOT NULL DEFAULT 'SMALL'");
    // Backfill existing rows with their computed category. Runs once when the
    // column is first added; a no-op on subsequent boots.
    // eslint-disable-next-line global-require
    const { classifyCategory } = require('../services/category');
    const rows = database
      .prepare('SELECT id, company_name, source FROM jobs')
      .all();
    const upd = database.prepare('UPDATE jobs SET category = ? WHERE id = ?');
    const tx = database.transaction((list) => {
      for (const r of list) upd.run(classifyCategory(r.company_name, r.source), r.id);
    });
    tx(rows);
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] backfilled category on ${rows.length} rows`);
  }
  if (!cols.includes('restriction')) {
    database.exec("ALTER TABLE jobs ADD COLUMN restriction TEXT NOT NULL DEFAULT ''");
  }
  if (!cols.includes('yoe_min')) {
    // -1 means "the posting states no number", which is distinct from 0
    // ("no experience required"). Both are meaningful, so don't collapse them.
    database.exec('ALTER TABLE jobs ADD COLUMN yoe_min INTEGER NOT NULL DEFAULT -1');
  }
  if (!cols.includes('missed_runs')) {
    // Closed-job detection's miss count (src/services/closed.js, migration 006).
    database.exec('ALTER TABLE jobs ADD COLUMN missed_runs INTEGER NOT NULL DEFAULT 0');
  }
  // Repost tracking (src/db/reposts.js, migration 012).
  if (!cols.includes('repost_count')) {
    database.exec('ALTER TABLE jobs ADD COLUMN repost_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.includes('listed_since')) {
    database.exec('ALTER TABLE jobs ADD COLUMN listed_since TEXT');
  }
  // Senior roles, countries and translations (migration 013).
  if (!cols.includes('is_senior')) database.exec('ALTER TABLE jobs ADD COLUMN is_senior INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('country')) database.exec("ALTER TABLE jobs ADD COLUMN country TEXT NOT NULL DEFAULT 'US'");
  if (!cols.includes('lang')) database.exec('ALTER TABLE jobs ADD COLUMN lang TEXT');
  if (!cols.includes('title_en')) database.exec('ALTER TABLE jobs ADD COLUMN title_en TEXT');
  if (!cols.includes('description_en')) database.exec('ALTER TABLE jobs ADD COLUMN description_en TEXT');
  // AI tags (migration 028).
  if (!cols.includes('ai_tag_key')) database.exec('ALTER TABLE jobs ADD COLUMN ai_tag_key TEXT');
  if (!cols.includes('ai_tag_model')) database.exec('ALTER TABLE jobs ADD COLUMN ai_tag_model TEXT');
  if (!cols.includes('ai_tag_quote')) database.exec('ALTER TABLE jobs ADD COLUMN ai_tag_quote TEXT');
  database.exec(`
    CREATE TABLE IF NOT EXISTS job_history (
      role_key       TEXT    PRIMARY KEY,
      first_seen_at  TEXT    NOT NULL,
      last_seen_at   TEXT    NOT NULL,
      last_posted    TEXT,
      repost_count   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_job_history_last_seen ON job_history (last_seen_at);
  `);
  // Always ensure the category index exists — outside the ADD-COLUMN branch
  // so fresh DBs (where the column was created by initSchema) also get it.
  database.exec('CREATE INDEX IF NOT EXISTS idx_jobs_category ON jobs (category)');
  // Same placement rule for restriction. (idx_jobs_mid above is created inside
  // its ADD-COLUMN branch and is therefore missing on fresh DBs — don't copy it.)
  database.exec('CREATE INDEX IF NOT EXISTS idx_jobs_restriction ON jobs (restriction)');

  // Reclassify category on every boot so a tightened/loosened startup list
  // propagates immediately. The classifier collapses to { 'STARTUP', '' }
  // now — no Big Tech / Mid / Small distinctions.
  // eslint-disable-next-line global-require
  const { classifyCategory } = require('../services/category');
  const catRows = database
    .prepare('SELECT id, company_name, source, category FROM jobs')
    .all();
  let catUpdated = 0;
  const updCat = database.prepare('UPDATE jobs SET category = ? WHERE id = ?');
  const catTx = database.transaction((list) => {
    for (const r of list) {
      const next = classifyCategory(r.company_name, r.source);
      if (next !== r.category) { updCat.run(next, r.id); catUpdated++; }
    }
  });
  catTx(catRows);
  if (catUpdated > 0) {
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] reclassified category on ${catUpdated} rows`);
  }

  // Reclassify role_type + level on every boot and drop rows that no longer
  // pass the filters. This is the escape hatch when we tighten the classifier
  // (e.g. excluding electrical/propulsion engineer from SWE): existing rows
  // stay stuck with their old role_type until they're refetched, so this
  // migration converges the DB to the current rules immediately.
  // eslint-disable-next-line global-require
  const { classifyRole, passesLevel } = require('../services/normalize');
  const allRows = database
    .prepare('SELECT id, source, job_title, role_type, ai_tag_key FROM jobs')
    .all();
  let reclassified = 0;
  const updRole = database.prepare('UPDATE jobs SET role_type = ? WHERE id = ?');
  const killIds = [];
  // A role the AI read from the stored text (ai_tag_key, migration 028) is
  // the model's verdict, which this rule pass must not overwrite.
  const aiRead = (r) => String(r.ai_tag_key || '').startsWith(`${TAG_VERSION}:`);
  const tx = database.transaction((list) => {
    for (const r of list) {
      const nextRole = classifyRole(r.job_title, r.source);
      if (!aiRead(r) && nextRole !== r.role_type) {
        updRole.run(nextRole, r.id);
        reclassified++;
      }
      // Drop rows that would fail the current collector-time filters. We
      // assume FILTER_SOFTWARE=true (the default) — any OTHER row isn't
      // supposed to be in the DB. Also drop rows whose title no longer
      // passes the intern / management rejects (prune-rejected judges
      // seniority words against the description).
      if (nextRole === 'OTHER' || !passesLevel(r.job_title, 'permissive')) {
        killIds.push(r.id);
      }
    }
  });
  tx(allRows);
  let deleted = 0;
  if (killIds.length) {
    const del = database.prepare('DELETE FROM jobs WHERE id = ?');
    const delTx = database.transaction((ids) => {
      for (const id of ids) { del.run(id); deleted++; }
    });
    delTx(killIds);
  }
  if (reclassified || deleted) {
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] reclassified role_type on ${reclassified} rows; deleted ${deleted} that no longer match filters`);
  }

  // Reclassify sponsorship on every boot using the updated classifier
  // (USCIS H-1B lookup added 2026-04-24). This converges all existing rows
  // to the improved signal immediately without requiring a re-collect.
  // Restriction (clearance / ITAR / citizenship) is recomputed in the same pass
  // — it reads the same inputs, so a separate pass would double the scan.
  // eslint-disable-next-line global-require
  const { classifySponsorship } = require('../services/classifier');
  const { stripHtml } = require('../services/normalize');
  // eslint-disable-next-line global-require
  const { deriveRestriction } = require('../services/clearance');
  // eslint-disable-next-line global-require
  const { employerFromApplyUrl } = require('../collectors/getro');
  // Sources that pre-label sponsorship via `sponsorship_override` in
  // normalizeJob (see src/collectors/ghlistings.js). Their rows carry an empty
  // description, so re-running the rule-based classifier over them throws the
  // curated answer away and falls back to the company-level USCIS lookup —
  // which flipped all 16 curated NOs (KBR, Leidos, General Dynamics…) to
  // YES/UNKNOWN on every boot. Never recompute sponsorship for these.
  const CURATED_SPONSORSHIP_SOURCES = ['ghlistings'];
  // eslint-disable-next-line global-require
  const { storedLevelFlags } = require('../services/normalize');
  const sponsorRows = database
    .prepare(
      `SELECT id, job_title, description, company_name, source, apply_url, sponsorship,
              restriction, yoe_min, is_entry_level, is_mid_level, is_senior, country, title_en, description_en
         FROM jobs`,
    )
    .all();
  let sponsorUpdated = 0;
  let restrictionUpdated = 0;
  let yoeUpdated = 0;
  const updSpons = database.prepare('UPDATE jobs SET sponsorship = ? WHERE id = ?');
  const updRestr = database.prepare('UPDATE jobs SET restriction = ? WHERE id = ?');
  const updYoe = database.prepare(
    'UPDATE jobs SET yoe_min = ?, is_entry_level = ?, is_mid_level = ?, is_senior = ? WHERE id = ?',
  );
  const levelMode = CONFIG.entryLevelMode || 'permissive';
  const sponsorTx = database.transaction((list) => {
    for (const r of list) {
      const text = `${r.job_title || ''}\n${stripHtml(r.description || '')}`;
      // Only update if changed — avoids unnecessary writes on every boot.
      // The current values come from the outer SELECT; re-querying per row here
      // was an N+1 (the category pass above is the pattern to follow).
      // AI-tagged rows are treated like curated ones: the stored verdict stands.
      const curated = aiTags || CURATED_SPONSORSHIP_SOURCES.includes(r.source);
      let sponsorship = r.sponsorship;
      if (!curated) {
        // Getro's employer fallback, as in the collector (employerFromApplyUrl).
        const fallbacks = r.source === 'getro' ? [employerFromApplyUrl(r.apply_url)].filter(Boolean) : [];
        sponsorship = classifySponsorship(text, r.company_name, fallbacks);
        if (sponsorship !== r.sponsorship) {
          updSpons.run(sponsorship, r.id);
          sponsorUpdated++;
        }
      }
      // A curated source's label (ghlistings "U.S. Citizenship is Required")
      // is never persisted separately, so the stored verdict stands in for it.
      const nextRestriction = deriveRestriction({
        job_title: r.job_title,
        description: stripHtml(r.description || ''),
        company_name: r.company_name,
        sponsorship,
        restriction_override: curated ? r.restriction : undefined,
      });
      if (nextRestriction !== r.restriction) {
        updRestr.run(nextRestriction, r.id);
        restrictionUpdated++;
      }

      // The level, read as the collect reads it (normalize.js levelOf): the
      // main requirement in years and one of entry / mid / senior. A source's
      // label isn't persisted, so a row whose flags didn't come from stated
      // years keeps them as its label when nothing else says (storedLevelFlags).
      // German rows are read in English once translated.
      const german = r.country === 'DE';
      const lvl = storedLevelFlags(r, {
        title: (german && r.title_en) || r.job_title || '',
        description: stripHtml((german && r.description_en) || r.description || ''),
        mode: levelMode,
      });
      if (
        lvl.yoe_min !== r.yoe_min ||
        lvl.is_entry_level !== r.is_entry_level ||
        lvl.is_mid_level !== r.is_mid_level ||
        lvl.is_senior !== r.is_senior
      ) {
        updYoe.run(lvl.yoe_min, lvl.is_entry_level, lvl.is_mid_level, lvl.is_senior, r.id);
        yoeUpdated++;
      }
    }
  });
  sponsorTx(sponsorRows);
  if (sponsorUpdated > 0) {
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] reclassified sponsorship on ${sponsorUpdated} rows`);
  }
  if (restrictionUpdated > 0) {
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] reclassified restriction on ${restrictionUpdated} rows`);
  }
  if (yoeUpdated > 0) {
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] recomputed experience level on ${yoeUpdated} rows`);
  }
  // 2026-04-24: add apply_url index so upsertJob can do a secondary dedupe
  // lookup by URL (catches near-duplicates where the dedupe_key differs only
  // due to cosmetic drift — "Google LLC" vs "Google", "SF, CA, USA" vs "SF, CA").
  database.exec('CREATE INDEX IF NOT EXISTS idx_jobs_applyurl ON jobs (apply_url)');

  // One-shot cleanup: remove existing apply_url duplicates (keep oldest row).
  // No-op if the DB is already clean, so safe to run on every boot.
  const dupes = database
    .prepare('SELECT COUNT(*) AS c FROM (SELECT apply_url FROM jobs GROUP BY apply_url HAVING COUNT(*) > 1)')
    .get().c;
  if (dupes > 0) {
    const removed = database
      .prepare('DELETE FROM jobs WHERE id NOT IN (SELECT MIN(id) FROM jobs GROUP BY apply_url)')
      .run().changes;
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] removed ${removed} apply_url duplicates across ${dupes} URLs`);
  }

  // One-shot: delete rows with known-broken apply_urls left over from before
  // the 2026-04-24 Workday/Microsoft URL fixes. Workday rows without an
  // `/en-US/{site}/` path segment redirect through a resolver to
  // `community.workday.com/invalid-url`; Microsoft rows under
  // `jobs.careers.microsoft.com` 301 to the bare homepage, dropping the job
  // ID. If these roles are still open, the next collect run re-inserts them
  // under the correct URL.
  const brokenWd = database
    .prepare(
      "DELETE FROM jobs WHERE source = 'workday' AND apply_url LIKE '%myworkdayjobs.com/job/%'"
    )
    .run().changes;
  const brokenMs = database
    .prepare(
      "DELETE FROM jobs WHERE source = 'microsoft' AND apply_url LIKE 'https://jobs.careers.microsoft.com%'"
    )
    .run().changes;
  if (brokenWd + brokenMs > 0) {
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] removed broken-url rows: workday=${brokenWd}, microsoft=${brokenMs}`);
  }

  // Undo the earlier "stamp date_posted on first insert" experiment. Those
  // stamps collide with real upstream-provided dates in the sort order —
  // rows with no real posting date ended up appearing ahead of genuinely
  // dated rows (e.g. HN comments from April 1-15 getting buried under
  // Workday rows stamped today). We detect an auto-stamped row by the tight
  // time proximity of `date_posted` to `first_seen_at` (within 5 seconds).
  // Real upstream dates are rarely that close to our insert time.
  const unstamped = database
    .prepare(
      `UPDATE jobs
       SET date_posted = NULL
       WHERE date_posted IS NOT NULL
         AND ABS(strftime('%s', date_posted) - strftime('%s', first_seen_at)) <= 5`
    )
    .run().changes;
  if (unstamped > 0) {
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] un-stamped date_posted on ${unstamped} rows`);
  }

  // Re-apply the current location rule (US or Germany, countryOf) to every
  // row and purge ones that no longer qualify. The filter was tightened
  // 2026-04-24 to reject "Remote, United Arab Emirates" / "Vancouver, BC, CA"
  // and friends — without this, rows admitted by the old looser filter keep
  // lingering until they'd naturally age out. Lazy-required here to avoid a
  // circular import at module load.
  // eslint-disable-next-line global-require
  const { countryOf } = require('../services/normalize');
  const rowsWithLoc = database
    .prepare("SELECT id, location FROM jobs WHERE location IS NOT NULL AND location != ''")
    .all();
  const nonUsIds = rowsWithLoc.filter((r) => !countryOf(r.location)).map((r) => r.id);
  if (nonUsIds.length > 0) {
    const del = database.prepare('DELETE FROM jobs WHERE id = ?');
    const tx = database.transaction((ids) => {
      for (const id of ids) del.run(id);
    });
    tx(nonUsIds);
    // eslint-disable-next-line no-console
    console.log(`[db.migrate] removed ${nonUsIds.length} non-US rows after looksUS tightening`);
  }
}

// Named parameters better-sqlite3 needs bound even when a caller's row
// predates them.
function extra(job) {
  return { ...job, is_senior: job.is_senior ?? 0, country: job.country || 'US', lang: job.lang ?? null };
}

// Upserts the role's job_history row and returns its repost count and first
// sighting (see src/db/reposts.js and trackHistory in pg.js).
function trackHistory(database, job, isNew) {
  const w = windows();
  return database
    .prepare(
      `INSERT INTO job_history (role_key, first_seen_at, last_seen_at, last_posted, repost_count)
       VALUES (@key, @now, @now, @posted, 0)
       ON CONFLICT (role_key) DO UPDATE SET
         repost_count = repost_count + CASE
           WHEN @isNew = 1 AND last_seen_at < @dayAgo THEN 1
           WHEN excluded.last_posted >= @recent AND last_posted < @weekAgo AND first_seen_at < @weekAgo THEN 1
           ELSE 0 END,
         last_seen_at = excluded.last_seen_at,
         last_posted  = CASE WHEN last_posted IS NULL OR excluded.last_posted > last_posted
                             THEN COALESCE(excluded.last_posted, last_posted) ELSE last_posted END
       RETURNING repost_count, first_seen_at`
    )
    .get({ key: job.dedupe_key, posted: job.date_posted || null, isNew: isNew ? 1 : 0, ...w });
}

function upsertJob(job) {
  const database = getDb();
  // Primary lookup: the same link. A link names one posting, while one
  // company|title|location key can cover several (separate openings are keyed
  // `<key>#<opening>`, see dedupe.js). Matching the key first let an opening
  // whose group had shrunk back to the plain key overwrite an older row that
  // held a different opening, leaving the opening's own row as a duplicate.
  // The link also merges the same role published by two sources with slightly
  // different formatting ("Google LLC" vs "Google").
  let existing = job.apply_url
    ? database.prepare('SELECT id FROM jobs WHERE apply_url = ? LIMIT 1').get(job.apply_url)
    : undefined;
  // Secondary lookup: canonical dedupe_key. The same role under a new link
  // (re-listed) or relayed by another source with a different one.
  if (!existing) {
    existing = database
      .prepare('SELECT id FROM jobs WHERE dedupe_key = ?')
      .get(job.dedupe_key);
  }

  const history = trackHistory(database, job, !existing);

  // Retention: see pg.js upsertJob (an undated role first seen before the
  // window isn't stored again once deleted).
  if (!existing && !job.date_posted && pastRetention(history.first_seen_at, CONFIG.retentionDays)) {
    return { inserted: 0, updated: 0 };
  }

  if (existing) {
    database
      .prepare(
        // Keep derived fields when this fetch has no description but the stored
        // row does, and keep the earliest date_posted so a re-listed role isn't
        // shown as new — same rules as the Postgres upsert (see src/db/pg.js).
        // A Built In link never replaces an employer's own (it needs a Built
        // In sign-in). LIKE is case-insensitive for ASCII here.
        `UPDATE jobs
         SET last_seen_at   = datetime('now'),
             apply_url      = CASE WHEN (@apply_url LIKE 'http%://builtin.com/%' OR @apply_url LIKE 'http%://www.builtin.com/%')
                                    AND NOT (apply_url LIKE 'http%://builtin.com/%' OR apply_url LIKE 'http%://www.builtin.com/%')
                                   THEN apply_url ELSE @apply_url END,
             description    = CASE WHEN COALESCE(@description,'') = '' THEN description ELSE @description END,
             location       = @location,
             date_posted    = CASE WHEN date_posted IS NULL OR @date_posted < date_posted
                                   THEN COALESCE(@date_posted, date_posted) ELSE date_posted END,
             sponsorship    = CASE WHEN ${AI_KEPT} THEN sponsorship
                                   WHEN COALESCE(@description,'') = '' AND COALESCE(description,'') <> '' THEN sponsorship ELSE @sponsorship END,
             role_type      = CASE WHEN ${AI_KEPT} THEN role_type ELSE @role_type END,
             category       = @category,
             is_entry_level = CASE WHEN COALESCE(@description,'') = '' AND COALESCE(description,'') <> '' THEN is_entry_level ELSE @is_entry_level END,
             is_mid_level   = CASE WHEN COALESCE(@description,'') = '' AND COALESCE(description,'') <> '' THEN is_mid_level ELSE @is_mid_level END,
             restriction    = CASE WHEN ${AI_KEPT} THEN restriction
                                   WHEN COALESCE(@description,'') = '' AND COALESCE(description,'') <> '' THEN restriction ELSE @restriction END,
             ai_tag_key     = CASE WHEN ${AI_READ} THEN ai_tag_key ELSE NULL END,
             yoe_min        = CASE WHEN COALESCE(@description,'') = '' AND COALESCE(description,'') <> '' THEN yoe_min ELSE @yoe_min END,
             repost_count   = @repost_count,
             listed_since   = @listed_since,
             is_senior      = CASE WHEN COALESCE(@description,'') = '' AND COALESCE(description,'') <> '' THEN is_senior ELSE @is_senior END,
             country        = @country,
             lang           = CASE WHEN COALESCE(@description,'') = '' AND COALESCE(description,'') <> '' THEN lang ELSE @lang END,
             description_en = CASE WHEN COALESCE(@description,'') = '' OR @description = description THEN description_en ELSE NULL END
         WHERE id = @id`
      )
      .run({ ...extra(job), id: existing.id, repost_count: history.repost_count, listed_since: history.first_seen_at, tag_version: TAG_VERSION });
    return { inserted: 0, updated: 1 };
  }

  // Leave `date_posted` null when upstream didn't provide one. We used to
  // stamp today's date at insert time, but that conflated "newly discovered"
  // with "newly posted" and pushed stamped rows to the top of the sort —
  // burying real-dated rows like HN-hiring comments (which have accurate
  // timestamps from April but lose to Workday rows stamped today). The UI
  // now falls back to `first_seen_at` for display of null-dated rows, and
  // the retention sweep uses `first_seen_at` as the age proxy.
  database
    .prepare(
      `INSERT INTO jobs
        (dedupe_key, source, external_id, company_name, job_title, location,
         apply_url, description, date_posted, sponsorship, role_type, category,
         is_entry_level, is_mid_level, restriction, yoe_min, repost_count, listed_since,
         is_senior, country, lang)
       VALUES
        (@dedupe_key, @source, @external_id, @company_name, @job_title, @location,
         @apply_url, @description, @date_posted, @sponsorship, @role_type, @category,
         @is_entry_level, @is_mid_level, @restriction, @yoe_min, @repost_count, @listed_since,
         @is_senior, @country, @lang)`
    )
    .run({ ...extra(job), repost_count: history.repost_count, listed_since: history.first_seen_at });
  return { inserted: 1, updated: 0 };
}

// Delete jobs whose posted date is older than `days` days, OR whose first_seen_at
// is older than `days` days when date_posted is unknown. Returns the count
// removed. Called at the end of every collect run.
//
// Why the first sighting instead of `last_seen_at` for null-dated rows: we want
// "N days since we discovered the role" (`listed_since`, the role's first
// sighting in job_history, else this row's `first_seen_at`), not "N days since
// we last saw it on an upstream feed". The latter is effectively never-aging because last_seen_at
// refreshes every successful collect run.
function pruneStaleJobs(days) {
  if (!days || days <= 0) return 0;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const r = getDb()
    .prepare(
      `DELETE FROM jobs
       WHERE (date_posted IS NOT NULL AND date_posted < @cutoff)
          OR (date_posted IS NULL AND COALESCE(listed_since, first_seen_at) < @cutoff)`
    )
    .run({ cutoff });
  getDb().prepare('DELETE FROM job_history WHERE last_seen_at < ?').run(historyCutoff());
  return r.changes;
}

// See pg.js.
function describedApplyUrls(source) {
  const rows = getDb()
    .prepare("SELECT apply_url FROM jobs WHERE source = ? AND COALESCE(description, '') <> ''")
    .all(source);
  return new Set(rows.map((r) => r.apply_url));
}

function jobsForCompanies(source, names) {
  const stmt = getDb().prepare(
    'SELECT id, company_name, apply_url, last_seen_at, missed_runs FROM jobs WHERE source = ? AND company_name = ?'
  );
  return names.flatMap((n) => stmt.all(source, n));
}

// See pg.js. last_seen_at here is "YYYY-MM-DD HH:MM:SS" while `since` is ISO,
// which compare wrongly as text; datetime() reads both.
function recordMisses({ reset, missed, closed }, since) {
  const database = getDb();
  const zero = database.prepare('UPDATE jobs SET missed_runs = 0 WHERE id = ?');
  const miss = database.prepare(
    'UPDATE jobs SET missed_runs = missed_runs + 1 WHERE id = ? AND datetime(last_seen_at) < datetime(?)'
  );
  const del = database.prepare('DELETE FROM jobs WHERE id = ? AND datetime(last_seen_at) < datetime(?)');
  let n = 0;
  database.transaction(() => {
    for (const id of reset) zero.run(id);
    for (const id of missed) miss.run(id, since);
    for (const id of closed) n += del.run(id, since).changes;
  })();
  return n;
}

function startRun() {
  return getDb().prepare('INSERT INTO collection_runs DEFAULT VALUES').run().lastInsertRowid;
}

function finishRun(id, stats) {
  getDb()
    .prepare(
      `UPDATE collection_runs
       SET finished_at   = datetime('now'),
           companies_ok  = @companies_ok,
           companies_fail= @companies_fail,
           jobs_inserted = @jobs_inserted,
           jobs_updated  = @jobs_updated,
           errors        = @errors
       WHERE id = @id`
    )
    .run({ id, ...stats, errors: stats.errors ? JSON.stringify(stats.errors) : null });
}

// WHERE clause shared by queryJobs and queryCompanies (see pg.js).
function buildWhere({ search, title, sponsorship, company, companies, role, level, source, restriction, country }) {
  const clauses = [];
  const params = {};
  if (Array.isArray(companies) && companies.length) {
    const names = companies.map((c, i) => {
      params[`co${i}`] = c;
      return `@co${i}`;
    });
    clauses.push(`company_name IN (${names.join(', ')})`);
  }
  // Display window (CONFIG.visibleDays) — see pg.js.
  if (CONFIG.visibleDays > 0) {
    clauses.push('COALESCE(date_posted, first_seen_at) >= @visibleSince');
    params.visibleSince = new Date(Date.now() - CONFIG.visibleDays * 86_400_000).toISOString();
  }
  // `search` is strict company-name match now. "Meta" should surface Meta's
  // roles, not every title containing the word "meta" (e.g. GitLab's
  // "Professional Services Engineer - META"). A separate `title` param
  // handles free-text search within role titles.
  if (search) {
    clauses.push('LOWER(company_name) LIKE @q');
    params.q = `%${search.toLowerCase()}%`;
  }
  if (title) {
    clauses.push("(LOWER(job_title) LIKE @t OR LOWER(COALESCE(title_en, '')) LIKE @t)");
    params.t = `%${title.toLowerCase()}%`;
  }
  // 'US' unless asked for Germany — see pg.js.
  clauses.push('country = @country');
  params.country = country === 'DE' ? 'DE' : 'US';
  if (sponsorship) {
    clauses.push('sponsorship = @sponsorship');
    params.sponsorship = sponsorship;
  }
  if (company) {
    clauses.push('LOWER(company_name) = @company');
    params.company = company.toLowerCase();
  }
  if (role) {
    clauses.push('role_type = @role');
    params.role = role;
  }
  if (source) {
    clauses.push('source = @source');
    params.source = source;
  }
  // level: 'entry' → is_entry_level=1
  //        'mid'   → is_mid_level=1
  //        'early' → either entry OR mid (entry + 1-2 YOE bucket)
  //        ''      → any level that passed collection filters (i.e. not senior)
  // A senior row is never listed as entry or mid, even one stored with both
  // flags before levelOf made them exclusive (2026-12-21).
  if (level === 'entry') clauses.push('is_entry_level = 1 AND is_senior = 0');
  else if (level === 'mid') clauses.push('is_mid_level = 1 AND is_senior = 0');
  else if (level === 'early') clauses.push('(is_entry_level = 1 OR is_mid_level = 1) AND is_senior = 0');
  else if (level === 'senior') clauses.push('is_senior = 1');
  else if (level !== 'any') clauses.push('is_senior = 0');
  // restriction: 'hide' → drop roles a sponsorship candidate is legally barred
  //              from. EXPORT_ADVISORY / CLEARANCE_PREFERRED stay visible —
  //              they name a restriction but don't impose one on the candidate.
  //              'only' → just those roles. 'all' → no clause.
  if (restriction === 'hide') {
    clauses.push(`restriction NOT IN (${DISQUALIFYING_SQL})`);
  } else if (restriction === 'only') {
    clauses.push(`restriction IN (${DISQUALIFYING_SQL})`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return { where, params };
}

function queryJobs(filters) {
  const database = getDb();
  const { limit, offset } = filters;
  const { where, params } = buildWhere(filters);

  const total = database.prepare(`SELECT COUNT(*) AS c FROM jobs ${where}`).get(params).c;

  params.limit = limit;
  params.offset = offset;

  // Newest first. Rows with a known date_posted always come before rows
  // without one, so "no-date" Workday postings don't crowd out dated ones.
  // Within "no-date" rows, fall back to first_seen_at + id.
  const rows = database
    .prepare(
      `SELECT id, source, company_name, job_title, location, apply_url,
              date_posted, sponsorship, role_type, category, restriction, yoe_min,
              is_entry_level, is_mid_level, is_senior, country, lang, title_en,
              first_seen_at, last_seen_at, repost_count, listed_since
       FROM jobs
       ${where}
       ORDER BY
         COALESCE(date_posted, first_seen_at) DESC,
         first_seen_at DESC,
         id DESC
       LIMIT @limit OFFSET @offset`
    )
    .all(params);

  return { total, rows };
}

// AI tags: the same selection and guarded write as pg.js unreadForTags / saveTags.
const UNREAD = `country = 'US' AND COALESCE(description,'') <> ''
  AND restriction NOT IN (${DISQUALIFYING_SQL})
  AND (ai_tag_key IS NULL OR (ai_tag_key NOT LIKE @done AND ai_tag_key NOT LIKE @none))`;

function unreadForTags({ limit, since }) {
  const database = getDb();
  const params = { done: `${TAG_VERSION}:%`, none: `${TAG_VERSION}-no:%`, since };
  const rows = database.prepare(
    `SELECT id, source, company_name, job_title, description, apply_url, role_type, sponsorship, restriction,
            md5(COALESCE(job_title,'') || '|' || COALESCE(description,'')) AS text_md5
       FROM jobs WHERE ${UNREAD} AND first_seen_at >= @since
      ORDER BY is_senior ASC, first_seen_at DESC
      LIMIT @limit`,
  ).all({ ...params, limit });
  const remaining = database.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE ${UNREAD} AND first_seen_at >= @since`).get(params).n;
  return { rows, remaining };
}

function saveTags(tags) {
  const stmt = getDb().prepare(
    `UPDATE jobs
        SET role_type = COALESCE(@role_type, role_type), sponsorship = COALESCE(@sponsorship, sponsorship),
            restriction = COALESCE(@restriction, restriction),
            ai_tag_key = @key, ai_tag_model = @model, ai_tag_quote = @quote
      WHERE id = @id AND md5(COALESCE(job_title,'') || '|' || COALESCE(description,'')) = @text_md5`,
  );
  let saved = 0;
  for (const t of tags) {
    saved += stmt.run({
      id: t.id, role_type: t.role_type ?? null, sponsorship: t.sponsorship ?? null, restriction: t.restriction ?? null,
      key: t.key, model: t.model, quote: t.quote ?? null, text_md5: t.text_md5,
    }).changes;
  }
  return saved;
}

function getJobById(id) {
  return getDb().prepare('SELECT * FROM jobs WHERE id = ?').get(id);
}

function statsSummary() {
  const database = getDb();
  const total = database.prepare('SELECT COUNT(*) AS c FROM jobs').get().c;
  const bySponsor = database
    .prepare('SELECT sponsorship, COUNT(*) AS c FROM jobs GROUP BY sponsorship')
    .all();
  const byRole = database
    .prepare('SELECT role_type, COUNT(*) AS c FROM jobs GROUP BY role_type ORDER BY c DESC')
    .all();
  const bySource = database
    .prepare('SELECT source, COUNT(*) AS c FROM jobs GROUP BY source ORDER BY c DESC')
    .all();
  const entryLevel = database
    .prepare('SELECT COUNT(*) AS c FROM jobs WHERE is_entry_level = 1')
    .get().c;
  const midLevel = database
    .prepare('SELECT COUNT(*) AS c FROM jobs WHERE is_mid_level = 1')
    .get().c;
  const lastRun = database
    .prepare('SELECT * FROM collection_runs ORDER BY id DESC LIMIT 1')
    .get();
  const byCountry = database.prepare('SELECT country, COUNT(*) AS c FROM jobs GROUP BY country').all();
  return { total, entryLevel, midLevel, bySponsor, byRole, bySource, byCountry, lastRun };
}

// Wraps the SQLite transaction so callers can always `await bulkUpsert()`,
// regardless of which backend is active.
function bulkUpsert(rows) {
  const database = getDb();
  let inserted = 0;
  let updated = 0;
  const tx = database.transaction((list) => {
    for (const row of list) {
      const r = upsertJob(row);
      inserted += r.inserted;
      updated += r.updated;
    }
  });
  tx(rows);
  return Promise.resolve({ inserted, updated });
}

function queryCompanies(filters) {
  const database = getDb();
  const { limit, offset } = filters;
  const { where, params } = buildWhere(filters);
  const total = database
    .prepare(`SELECT COUNT(DISTINCT company_name) AS c FROM jobs ${where}`)
    .get(params).c;
  const rows = database
    .prepare(
      `SELECT company_name,
              COUNT(*) AS roles,
              MAX(date_posted) AS latest_posted,
              MAX(first_seen_at) AS latest_seen,
              MAX(sponsorship = 'YES') AS sponsors
         FROM jobs
         ${where}
        GROUP BY company_name
        ORDER BY MAX(COALESCE(date_posted, first_seen_at)) DESC, MAX(first_seen_at) DESC, company_name
        LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit, offset })
    .map((r) => ({ ...r, sponsors: !!r.sponsors }));
  return { total, rows };
}

// See pg.js. SQLite has window functions since 3.25.
function queryNewestJobs(filters, companies) {
  if (!companies.length) return [];
  const database = getDb();
  const { where, params } = buildWhere({ ...filters, companies });
  return database
    .prepare(
      `SELECT * FROM (
         SELECT id, source, company_name, job_title, location, apply_url,
                date_posted, sponsorship, role_type, category, restriction, yoe_min,
                is_entry_level, is_mid_level, first_seen_at, last_seen_at,
                repost_count, listed_since, is_senior, country, lang, title_en,
                ROW_NUMBER() OVER (
                  PARTITION BY company_name
                  ORDER BY COALESCE(date_posted, first_seen_at) DESC, first_seen_at DESC, id DESC
                ) AS rn
           FROM jobs ${where}
       ) WHERE rn = 1`
    )
    .all(params);
}

// See pg.js.
function deleteByApplyUrls(urls) {
  const stmt = getDb().prepare('DELETE FROM jobs WHERE apply_url = ?');
  let n = 0;
  getDb().transaction((list) => { for (const u of list) n += stmt.run(u).changes; })(urls);
  return n;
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
