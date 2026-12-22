'use strict';

// Where the AI tagger (src/services/ai-tags.js) sends postings. Read on Vercel
// by POST /admin/ai-tag, and locally by `npm run tags:check`; the key lives in
// Vercel's env only (AGENTS #4: no AI keys in GitHub Actions).
//
//   - GEMINI_API_KEY: Google's Gemini API through its OpenAI-compatible
//     endpoint, with a pool of free-tier models. AI_TAG_MODELS
//     (comma-separated) replaces the pool.
//   - AI_MODEL_URL + AI_MODEL (+ AI_API_KEY): any other OpenAI-compatible
//     chat-completions endpoint; wins when set. AI_MODEL may list several
//     models. AI_STRUCTURED=true sends the strict JSON schema.

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

// Measured 2026-12-22 on the project's free-tier key with the labeled postings
// (test/tag-examples.json): gemini-3.1-flash-lite 7/7 in ~1 s each, its
// preview twin 6/7 (one 503). Each has its own quota of 15 requests a minute.
// Gemma 4 and every full Flash model answered 503/429 on most requests, and
// gemini-2.5-* is closed to new users. The models the drafts and match review
// use (crates/accounts/src/gemini.rs DEFAULT_MODELS) are left out on purpose,
// so tagging never spends the quota of features people wait on.
const GEMINI_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview'];
const FREE_RPM = 15;
// Postings per request (AI_TAG_BATCH). The free tier's daily quota counts
// requests (500 a day per model, measured 2026-12-22), so a batch of N reads
// N times as many postings a day: 6 a request measured 7/7 on the labeled
// postings and no sponsorship change on 30 real ones (AI_TAGGING.md,
// "Batching"). Another endpoint gets one posting a request
// unless AI_TAG_BATCH says otherwise.
const GEMINI_BATCH = 6;
const batchOf = (raw, fallback) => (Number(raw) >= 1 ? Math.min(10, Math.floor(Number(raw))) : fallback);

const list = (s) => String(s || '').split(',').map((m) => m.trim()).filter(Boolean);

function endpointUrl(raw) {
  const url = new URL(raw);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new Error('Use HTTPS (or a loopback address) for AI_MODEL_URL');
  }
  if (url.username || url.password || url.hash) throw new Error('Invalid AI_MODEL_URL');
  return url.href;
}

function modelOptions(env = process.env) {
  const rpm = Number(env.AI_TAG_RPM) > 0 ? Number(env.AI_TAG_RPM) : FREE_RPM;
  if (env.AI_MODEL_URL?.trim()) {
    const models = list(env.AI_MODEL);
    if (!models.length) throw new Error('Configure AI_MODEL for AI_MODEL_URL');
    return {
      endpoint: endpointUrl(env.AI_MODEL_URL.trim()), models, model: models[0],
      // Trimmed: a pasted secret often carries a newline, an invalid header.
      key: env.AI_API_KEY?.trim() || undefined,
      structured: env.AI_STRUCTURED === 'true', timeout: 30000, rpm,
      concurrency: Number(env.AI_TAG_CONCURRENCY) > 0 ? Number(env.AI_TAG_CONCURRENCY) : 1,
      batch: batchOf(env.AI_TAG_BATCH, 1),
    };
  }
  const key = env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error('Configure GEMINI_API_KEY (or AI_MODEL_URL and AI_MODEL)');
  const models = list(env.AI_TAG_MODELS).length ? list(env.AI_TAG_MODELS) : GEMINI_MODELS;
  // Requests in flight at once: answers take 0.6-7 s and some stall, so one at
  // a time used a fraction of the per-minute quota (6 postings in 45 s).
  const concurrency = Number(env.AI_TAG_CONCURRENCY) > 0 ? Number(env.AI_TAG_CONCURRENCY) : 4;
  const batch = batchOf(env.AI_TAG_BATCH, GEMINI_BATCH);
  return { endpoint: GEMINI_URL, models, model: models[0], key, structured: true, timeout: 30000, rpm, concurrency, batch };
}

// True when modelOptions() would succeed: the endpoint answers 503 otherwise.
function configured(env = process.env) {
  try {
    modelOptions(env);
    return true;
  } catch {
    return false;
  }
}

module.exports = { modelOptions, configured, GEMINI_MODELS, GEMINI_BATCH };
