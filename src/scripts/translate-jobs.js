'use strict';

// English for German postings. The collect stores a German posting as it is
// and marks it (jobs.lang = 'de'); this fills title_en and description_en,
// which the board shows in place of the German, with the original a click
// away. Runs after each collect (.github/workflows/translate.yml).
//
// The translating is done offline by scripts/translate.py (an open-source
// German-English model on the CPU: no account, key or per-use cost). This
// script picks the rows, feeds them through it, and stores the result.
//
// German text hides what the collect reads from a posting: years asked
// ("mindestens 3 Jahre Berufserfahrung") and new-grad wording. Once a posting
// is in English, its level is read again from the English, as normalizeJob
// would have (yoe_min, entry / mid / senior), and so is visa sponsorship
// (src/services/sponsorship-de.js), from the original and the English.
//
//   TRANSLATE_MODEL=/path/to/translate-de_en-1_3 node src/scripts/translate-jobs.js
//
// Env: TRANSLATE_MODEL (the unzipped Argos package, required),
// TRANSLATE_LIMIT (rows per run, default 600), TRANSLATE_MINUTES (stop
// feeding new rows after this, default 25), PYTHON (default python3),
// DATABASE_URL (Postgres; else the local SQLite file).

const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');
const { experienceProfile, levelFromYears } = require('../services/experience');
const { levelVerdict, looksExplicitEntry, looksMidLevel, passesLevel, stripGenderTag } = require('../services/normalize');
const { classifyGermanSponsorship } = require('../services/sponsorship-de');
const { CONFIG } = require('../config');

const MODEL = process.env.TRANSLATE_MODEL;
const LIMIT = Number(process.env.TRANSLATE_LIMIT || 600);
const MINUTES = Number(process.env.TRANSLATE_MINUTES || 25);
const PYTHON = process.env.PYTHON || 'python3';
const USE_PG = !!process.env.DATABASE_URL;

// The same level reading normalizeJob does, from the English text.
const NEW_GRAD_TEXT = /\b(?:new\s+(?:college\s+)?grad(?:uate)?s?|recent\s+grad(?:uate)?s?|entry[\s-]level|career\s+(?:starter|entry)|graduates?|no\s+(?:prior\s+)?(?:professional\s+)?experience\s+(?:is\s+)?required)\b/i;
function levels(title, text) {
  const years = experienceProfile(`${title}\n${text}`);
  const fromYears = levelFromYears(years);
  let is_entry_level = 0;
  let is_mid_level = 0;
  if (fromYears) ({ is_entry_level, is_mid_level } = fromYears);
  else if (looksExplicitEntry(title) || NEW_GRAD_TEXT.test(text)) is_entry_level = 1;
  else if (looksMidLevel(title)) is_mid_level = 1;
  const mode = CONFIG.entryLevelMode || 'permissive';
  const senior = mode !== 'off' && !levelVerdict({ title, description: text, years }).keep;
  return {
    yoe_min: years ? years.min : -1,
    is_entry_level,
    is_mid_level,
    is_senior: senior ? 1 : 0,
  };
}

// Sponsorship from the German and the English together. A "no" sets the
// NO_SPONSORSHIP restriction, as deriveRestriction does at collect time; a
// restriction with another cause (clearance…) stays.
function visa(row, english) {
  const sponsorship = classifyGermanSponsorship(`${row.description || ''}\n${english}`);
  let restriction = row.restriction || '';
  if (sponsorship === 'NO' && !restriction) restriction = 'NO_SPONSORSHIP';
  if (sponsorship !== 'NO' && restriction === 'NO_SPONSORSHIP') restriction = '';
  return { sponsorship, restriction };
}

function store() {
  const SELECT_SQL = `SELECT id, job_title, description, restriction FROM jobs
     WHERE lang IS NOT NULL AND description_en IS NULL
     ORDER BY first_seen_at DESC LIMIT `;
  if (USE_PG) {
    // eslint-disable-next-line global-require
    const { Pool } = require('pg');
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
      max: 2,
    });
    return {
      pending: async () => (await pool.query(`${SELECT_SQL}$1`, [LIMIT])).rows,
      save: (id, f) =>
        pool.query(
          `UPDATE jobs SET title_en = $2, description_en = $3, yoe_min = $4, is_entry_level = $5,
                  is_mid_level = $6, is_senior = $7, sponsorship = $8, restriction = $9 WHERE id = $1`,
          [id, f.title_en, f.description_en, f.yoe_min, f.is_entry_level, f.is_mid_level, f.is_senior, f.sponsorship, f.restriction],
        ),
      drop: (id) => pool.query('DELETE FROM jobs WHERE id = $1', [id]),
      close: () => pool.end(),
    };
  }
  // eslint-disable-next-line global-require
  const db = require('../db/sqlite').getDb();
  const update = db.prepare(
    `UPDATE jobs SET title_en = @title_en, description_en = @description_en, yoe_min = @yoe_min,
            is_entry_level = @is_entry_level, is_mid_level = @is_mid_level, is_senior = @is_senior,
            sponsorship = @sponsorship, restriction = @restriction WHERE id = @id`,
  );
  return {
    pending: async () => db.prepare(`${SELECT_SQL}?`).all(LIMIT),
    save: async (id, f) => update.run({ id, ...f }),
    drop: async (id) => db.prepare('DELETE FROM jobs WHERE id = ?').run(id),
    close: () => {},
  };
}

async function main() {
  if (!MODEL) throw new Error('Set TRANSLATE_MODEL to the unzipped Argos de-en package.');
  const db = store();
  const rows = await db.pending();
  console.log(`${rows.length} German postings to translate`);
  if (!rows.length) return db.close();

  const py = spawn(PYTHON, [path.join(__dirname, '../../scripts/translate.py'), '--model', MODEL], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = new Promise((resolve, reject) => {
    py.on('error', reject);
    py.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`translate.py exited with ${code}`))));
  });

  // Feed until the time budget is spent; what's left waits for the next run.
  const deadline = Date.now() + MINUTES * 60_000;
  let fed = 0;
  (async () => {
    for (const r of rows) {
      if (Date.now() > deadline) break;
      const line = `${JSON.stringify({ id: r.id, title: stripGenderTag(r.job_title), text: r.description || '' })}\n`;
      if (!py.stdin.write(line)) await new Promise((res) => py.stdin.once('drain', res));
      fed++;
    }
    py.stdin.end();
  })();

  const byId = new Map(rows.map((r) => [r.id, r]));
  let done = 0;
  let dropped = 0;
  const mode = CONFIG.entryLevelMode || 'permissive';
  for await (const line of readline.createInterface({ input: py.stdout })) {
    if (!line.trim()) continue;
    const t = JSON.parse(line);
    const title = t.title_en || '';
    // An internship or a manager's job once in English ("Werkstudent" read
    // as "working student" is caught at collect time; this is the rest).
    if (title && !passesLevel(title, mode)) {
      await db.drop(t.id);
      dropped++;
      continue;
    }
    const row = byId.get(t.id);
    await db.save(t.id, {
      title_en: title || null,
      description_en: t.text_en || '',
      ...levels(title, t.text_en || ''),
      ...visa(row, t.text_en || ''),
    });
    done++;
    if (done % 50 === 0) console.log(`  ${done} translated`);
  }
  await exited;
  console.log(`Translated ${done} of ${fed} fed (${rows.length} waiting); removed ${dropped} internships or management roles.`);
  await db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
