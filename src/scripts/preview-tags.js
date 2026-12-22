'use strict';

// Checks the configured model against labeled postings before you change the
// model or the prompt. No database involved.
//
//   npm run tags:check              (uses .env: GEMINI_API_KEY, or AI_MODEL_URL + AI_MODEL)
//   node src/scripts/preview-tags.js test/tag-examples.json out.json --model
//   node src/scripts/preview-tags.js test/tag-examples.json out.json --fixture
//
// --fixture answers with each example's expected label (checks the plumbing
// and validation without a model). Exits non-zero if any posting is
// unreadable or disagrees with its label; writes each verdict to out.json.
// Postings go AI_TAG_BATCH to a request, as the tagger sends them (Gemini: 6;
// AI_TAG_BATCH=1 checks the one-posting prompt).

const fs = require('node:fs/promises');
const path = require('node:path');
const { classify, classifyBatch, modelPool } = require('../services/ai-tags');
const { stripHtml } = require('../services/normalize');

async function main() {
  const [input, output, mode] = process.argv.slice(2);
  if (!input || !output || !['--fixture', '--model'].includes(mode)) {
    throw new Error('Usage: node src/scripts/preview-tags.js input.json output.json --fixture|--model');
  }
  const examples = JSON.parse(await fs.readFile(input, 'utf8'));
  const fixture = mode === '--fixture';
  // eslint-disable-next-line global-require
  const options = fixture ? { model: 'fixture' } : require('../services/model-options').modelOptions();
  // One pool for the whole check, so each model is paced to its quota.
  if (!fixture) options.pool = modelPool(options.models, options.rpm);
  const rows = examples.map((row) => ({ ...row, description: stripHtml(row.description || '') }));
  const byText = new Map(rows.map((row) => [row.description, row.expected]));
  const infer = fixture ? async (posting) => byText.get(posting.description) : undefined;
  const inferBatch = fixture ? async (postings) => postings.map((p) => byText.get(p.description)) : undefined;
  const size = fixture ? Number(process.env.AI_TAG_BATCH) || 1 : options.batch || 1;

  const results = [];
  let failures = 0;
  for (let i = 0; i < rows.length; i += size) {
    const batch = rows.slice(i, i + size);
    const started = Date.now();
    let outcomes;
    try {
      outcomes = size === 1
        ? [{ row: batch[0], tag: await classify(batch[0], options, infer) }]
        : await classifyBatch(batch, options, inferBatch, infer);
    } catch (error) {
      outcomes = batch.map((row) => ({ row, error }));
    }
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    for (const { row, tag, error } of outcomes) {
      let problem = error?.message || '';
      const e = row.expected;
      if (tag && e && (tag.reason !== e.reason || tag.role_type !== e.role_type || (e.specialty && !tag.specialty))) {
        problem = `expected ${e.role_type} / ${e.reason}`;
      }
      if (problem) failures++;
      const got = tag ? `${tag.role_type} · ${tag.specialty || '-'} · ${tag.reason}${tag.model ? ` (${tag.model})` : ''}` : 'no answer';
      console.log(`${problem ? 'FAIL' : 'ok  '} ${seconds.padStart(5)}s  ${row.job_title} → ${got}${problem ? `  (${problem})` : ''}`);
      results.push({ apply_url: row.apply_url, job_title: row.job_title, tag: tag || null, problem });
    }
  }
  if (options.pool) console.log(`${options.pool.requests} requests for ${rows.length} postings (${size} a request)`);

  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify({ model: options.models?.join(', ') || options.model, at: new Date().toISOString(), results }, null, 2));
  if (failures) throw new Error(`${failures} of ${rows.length} postings failed. Details: ${output}`);
  console.log(`Verified ${rows.length} postings with ${options.models?.join(', ') || options.model}. Details: ${output}`);
}

main().catch((err) => { console.error(err.message); process.exitCode = 1; });
