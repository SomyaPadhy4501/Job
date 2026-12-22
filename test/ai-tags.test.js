'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, classifyBatch, validate, excerpt, requestModel, requestBatch, modelPool } = require('../src/services/ai-tags');
const { tagStored, sponsorshipFor } = require('../src/services/ai-tagger');
const { modelOptions, configured, GEMINI_MODELS, GEMINI_BATCH } = require('../src/services/model-options');
const { tagKey, noTagKey, textMd5 } = require('../src/services/tag-key');
const samples = require('./tag-examples.json');

const answer = async (posting) => samples.find((s) => posting.description.startsWith(s.description.slice(0, 200))).expected;

// A stored row as unreadForTags returns it.
function row(sample, i, extra = {}) {
  return {
    id: i + 1, apply_url: sample.apply_url, job_title: sample.job_title, description: sample.description,
    company_name: 'Tiny Startup Nobody Sponsors', source: 'greenhouse',
    role_type: 'SWE', sponsorship: 'UNKNOWN', restriction: '', text_md5: textMd5(sample.job_title, sample.description), ...extra,
  };
}
// A store holding `rows`; saved writes land in store.saved.
function store(rows) {
  const s = {
    saved: [],
    unreadForTags: async ({ limit }) => ({ rows: rows.slice(0, limit), remaining: rows.length }),
    saveTags: async (w) => { s.saved.push(...w); return w.length; },
  };
  return s;
}
const run = (rows, opts = {}) => {
  const st = opts.store || store(rows);
  return tagStored({ store: st, options: { model: 'fixture' }, budgetMs: 60_000, limit: 100, since: '', infer: answer, ...opts, store: st })
    .then((stats) => ({ stats, saved: st.saved }));
};

test('requires literal, decision-relevant evidence', () => {
  const sample = samples[0];
  assert.throws(() => validate(sample.expected, 'No evidence here.'));
  assert.throws(() => validate({ ...sample.expected, reason: 'refused' }, sample.description));
  assert.throws(() => validate(null, sample.description), /shape/);
});

test('a long JD keeps its opening and its sponsorship lines within the model context', async () => {
  const sample = samples[0];
  const filler = Array.from({ length: 600 }, (_, i) => `Duty ${i}: build and run services.`).join('\n');
  const long = `${sample.description}\n${filler}\nWe do not sponsor visas.`;
  const cut = excerpt(long);
  assert.ok(cut.length <= 9000, `excerpt is ${cut.length} chars`);
  assert.ok(cut.startsWith(sample.description.slice(0, 100)));
  assert.ok(cut.endsWith('We do not sponsor visas.'));
  const out = await classify({ ...sample, description: long }, { model: 'fixture' }, (p) => {
    assert.equal(p.description, cut);
    return { ...sample.expected, reason: 'refused', quote: 'We do not sponsor visas.' };
  });
  assert.equal(out.sponsorship, 'NO');
});


test('a JD silent on sponsorship falls back to the employer H-1B record', () => {
  const silent = { reason: 'silent' };
  assert.equal(sponsorshipFor(silent, { company_name: 'Google' }), 'YES');
  assert.equal(sponsorshipFor(silent, { company_name: 'Tiny Startup Nobody Sponsors' }), 'UNKNOWN');
  assert.equal(sponsorshipFor({ reason: 'refused' }, { company_name: 'Google' }), 'NO');
  assert.equal(sponsorshipFor({ reason: 'conflicting' }, { company_name: 'Google' }), 'UNKNOWN');
});


test('stored postings get the model verdict, keyed to the text it read', async () => {
  const rows = samples.map((s, i) => row(s, i));
  const { stats, saved } = await run(rows);
  assert.deepEqual([stats.tagged, stats.failed, stats.saved, stats.remaining], [samples.length, 0, samples.length, 0]);
  for (const [i, s] of samples.entries()) {
    const w = saved.find((x) => x.id === i + 1);
    const want = s.expected.role_type === 'OTHER' ? 'SWE' : s.expected.role_type; // OTHER keeps the rule family
    assert.equal(w.role_type, want, s.apply_url);
    assert.equal(w.sponsorship, { offered: 'YES', refused: 'NO' }[s.expected.reason] || 'UNKNOWN', s.apply_url);
    assert.equal(w.key, tagKey(s.job_title, s.description));
    assert.equal(w.text_md5, rows[i].text_md5);
  }
  // A refusal in the JD becomes the board's no-sponsorship restriction.
  const refused = samples.findIndex((s) => s.expected.reason === 'refused');
  assert.equal(saved.find((x) => x.id === refused + 1).restriction, 'NO_SPONSORSHIP');
});

test('an answer rejected twice keeps the rule tags and marks the posting read', async () => {
  const r = row(samples[2], 0);
  const { stats, saved } = await run([r], { infer: async () => ({ ...samples[2].expected, reason: 'silent' }) });
  assert.deepEqual([stats.tagged, stats.failed], [0, 1]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].key, noTagKey(r.job_title, r.description));
  assert.equal(saved[0].role_type, undefined); // tags left as they are
  assert.equal(saved[0].sponsorship, undefined);
});

test('an outage or spent quota stops the call and leaves the rest unread', async () => {
  const rows = samples.map((s, i) => row(s, i));
  let calls = 0;
  const down = await run(rows, { infer: async () => { calls++; throw new Error('Model HTTP 503 (overloaded)'); } });
  assert.equal(calls, 1);
  assert.ok(down.stats.unavailable);
  assert.deepEqual([down.stats.asked, down.saved.length, down.stats.remaining], [0, 0, rows.length]);

  const spent = await run(rows, { infer: async () => { throw new Error('Model HTTP 429: no model left (a quota, b quota)'); } });
  assert.ok(spent.stats.quota);
  assert.equal(spent.saved.length, 0);

  await assert.rejects(run(rows, { infer: async () => { throw new Error('Model HTTP 401 (x)'); } }), /GEMINI_API_KEY/);

  // No model slot left inside the budget (a resting model): the call ends, no outage.
  const resting = await run(rows, {
    infer: async () => { throw Object.assign(new Error('No model free before the time budget ends'), { name: 'TimeoutError', budget: true }); },
  });
  assert.deepEqual([resting.stats.unavailable, resting.stats.asked, resting.saved.length], [false, 0, 0]);

  // The call's own budget: postings it didn't reach stay unread.
  const late = await run(rows, {
    budgetMs: 3500,
    infer: async (posting) => { await new Promise((r) => setTimeout(r, 1000)); return answer(posting); },
  });
  assert.ok(late.stats.tagged >= 1 && late.stats.tagged < rows.length);
  assert.equal(late.stats.unavailable, false);
  assert.equal(late.stats.remaining, rows.length - late.stats.tagged);
});

test('Gemini is the default model setup; another OpenAI-compatible endpoint can replace it', () => {
  const gemini = modelOptions({ GEMINI_API_KEY: ' key-with-newline\n' });
  assert.equal(gemini.endpoint, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.deepEqual(gemini.models, GEMINI_MODELS);
  assert.equal(gemini.key, 'key-with-newline');
  assert.equal(gemini.structured, true);
  assert.equal(gemini.rpm, 15);
  assert.deepEqual(modelOptions({ GEMINI_API_KEY: 'k', AI_TAG_MODELS: 'a, b' }).models, ['a', 'b']);
  assert.throws(() => modelOptions({}), /GEMINI_API_KEY/);
  assert.equal(configured({}), false);
  assert.equal(configured({ GEMINI_API_KEY: 'k' }), true);

  const generic = modelOptions({ GEMINI_API_KEY: 'k', AI_MODEL_URL: 'https://other.example/v1/chat/completions', AI_MODEL: 'm1,m2' });
  assert.deepEqual([generic.endpoint, generic.models, generic.key, generic.structured], ['https://other.example/v1/chat/completions', ['m1', 'm2'], undefined, false]);
  assert.throws(() => modelOptions({ AI_MODEL_URL: 'http://other.example/v1/chat/completions', AI_MODEL: 'm' }), /HTTPS/);
  assert.equal(modelOptions({ AI_MODEL_URL: 'http://127.0.0.1:11434/v1/chat/completions', AI_MODEL: 'm' }).endpoint, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.throws(() => modelOptions({ AI_MODEL_URL: 'https://other.example/x' }), /AI_MODEL/);
});

// requestModel against a fake fetch: `script` answers each call in turn.
async function withFetch(script, fn) {
  const real = global.fetch;
  const seen = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body.model);
    const next = script.shift();
    if (next instanceof Error) throw next;
    const [status, payload] = next;
    return new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), { status });
  };
  try {
    await fn(seen);
  } finally {
    global.fetch = real;
  }
}
const ok = (result) => [200, { choices: [{ message: { content: JSON.stringify(result) } }] }];
const quota = (id, extra = '') => [429, `[{"error":{"code":429,"details":[{"violations":[{"quotaId":"${id}"}]}${extra}]}}]`];
const opts = (models) => ({ endpoint: 'https://ai.example/v1/chat/completions', key: 'k', structured: true, timeout: 5000, pool: modelPool(models, 60000) });

test('the model pool moves past a busy model, a spent quota and a missing model', async () => {
  const posting = { job_title: 'x', description: 'y' };
  const want = { role_type: 'SWE', specialty: '', reason: 'silent', quote: '' };

  // Per-minute quota: that model waits, the other answers.
  await withFetch([quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', ',{"retryDelay":"30s"}'), ok(want)], async (seen) => {
    const o = opts(['a', 'b']);
    const got = await requestModel(posting, o);
    assert.deepEqual(got, want);
    assert.equal(got.model, 'b'); // the answering model rides along, not enumerable
    assert.deepEqual(seen, ['a', 'b']);
    assert.equal(o.pool.models[0].out, '');
    assert.ok(o.pool.models[0].nextAt > Date.now() + 29000);
  });

  // Per-day quota and a retired model are set aside for the run.
  await withFetch([quota('GenerateRequestsPerDayPerProjectPerModel-FreeTier'), [404, '{}'], ok(want)], async (seen) => {
    const o = opts(['a', 'b', 'c']);
    await requestModel(posting, o);
    assert.deepEqual(seen, ['a', 'b', 'c']);
    assert.deepEqual(o.pool.models.map((m) => m.out), ['quota', 'missing', '']);
  });

  // Overloaded (503) or stalled: the next model.
  await withFetch([[503, '{}'], Object.assign(new Error('aborted'), { name: 'TimeoutError' }), ok(want)], async (seen) => {
    const o = opts(['a', 'b', 'c']);
    await requestModel(posting, o);
    assert.deepEqual(seen, ['a', 'b', 'c']);
  });

  // Every model spent: an outage the tagger stops on.
  await withFetch([quota('PerDay'), quota('PerDay')], async () => {
    await assert.rejects(requestModel(posting, opts(['a', 'b'])), /no model left \(a quota, b quota\)/);
  });

  // A refused key is not retried.
  await withFetch([[401, '{}']], async () => {
    await assert.rejects(requestModel(posting, opts(['a', 'b'])), /HTTP 401 \(a\)/);
  });
});

test('a rejected answer gets one correction, validated like the first', async () => {
  const r = samples[2];
  const wrong = { ...r.expected, reason: 'silent' };
  const options = { model: 'fixture', timeout: 30000 };
  let calls = 0;
  const tag = await classify(r, options, async (posting, settings, correction) => {
    calls++;
    if (!correction) return wrong;
    assert.deepEqual(correction.result, wrong);
    assert.match(correction.problem, /empty quote/);
    assert.ok(settings.timeout <= options.timeout);
    return r.expected;
  });
  assert.equal(calls, 2);
  assert.equal(tag.sponsorship, 'NO');
  await assert.rejects(classify(r, options, async () => wrong), /empty quote/);
});

test('several postings run at once, and side-by-side requests never share a pacing slot', async () => {
  const rows = samples.map((smp, i) => row(smp, i));
  let inFlight = 0;
  let most = 0;
  const { stats, saved } = await run(rows, {
    options: { model: 'fixture', concurrency: 3 },
    infer: async (posting) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 30));
      inFlight--;
      return answer(posting);
    },
  });
  assert.equal(most, 3);
  assert.deepEqual([stats.tagged, saved.length], [rows.length, rows.length]);

  // Four requests at once over one model paced at 1 a second: four distinct slots.
  const starts = [];
  const real = global.fetch;
  global.fetch = async () => {
    starts.push(Date.now());
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 });
  };
  try {
    const o = { endpoint: 'https://ai.example/v1/chat/completions', timeout: 10000, pool: modelPool(['a'], 60) };
    await Promise.all([1, 2, 3, 4].map(() => requestModel({ job_title: 'x', description: 'y' }, o)));
  } finally {
    global.fetch = real;
  }
  starts.sort((a, b) => a - b);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 900, `slot ${i} came ${starts[i] - starts[i - 1]} ms after the last`);
});

// A batched model double: answers each posting with its sample's label.
const answerAll = async (postings) => Promise.all(postings.map(answer));

test('one request carries several postings, each validated against its own JD', async () => {
  const rows = samples.slice(0, 4);
  const refused = samples.find((s) => s.expected.reason === 'refused');
  const silent = samples.findIndex((s, i) => i < 4 && s.expected.reason === 'silent');
  assert.ok(refused && silent >= 0, 'fixture needs a refused sample and a silent one among the first 4');
  let batches = 0;
  const alone = [];
  const outcomes = await classifyBatch(rows, { model: 'fixture', timeout: 30000 }, async (postings) => {
    batches++;
    assert.equal(postings.length, 4);
    const answers = await answerAll(postings);
    // Posting `silent` gets another posting's refusal quote: not in its own JD.
    answers[silent] = { ...answers[silent], reason: 'refused', quote: refused.expected.quote };
    answers[3 === silent ? 2 : 3] = null; // left out of the reply
    return answers;
  }, async (posting, settings, correction) => {
    alone.push({ title: posting.job_title, correction: correction?.problem || null });
    return answer(posting);
  });
  assert.equal(batches, 1);
  assert.equal(outcomes.length, 4);
  for (const [i, o] of outcomes.entries()) {
    assert.equal(o.row, rows[i]);
    assert.ok(o.tag, `${rows[i].apply_url}: ${o.error?.message}`);
    assert.equal(o.tag.reason, rows[i].expected.reason);
  }
  // The wrong quote earned one correction alone; the missing answer was asked alone from the start.
  const missing = 3 === silent ? 2 : 3;
  assert.deepEqual(alone.sort((a, b) => a.title.localeCompare(b.title)), [
    { title: rows[silent].job_title, correction: 'Evidence does not match the posting' },
    { title: rows[missing].job_title, correction: null },
  ].sort((a, b) => a.title.localeCompare(b.title)));

  // An answer rejected again after its correction fails that posting only.
  const twice = await classifyBatch(rows.slice(0, 2), { model: 'fixture', timeout: 30000 },
    async (postings) => [await answer(postings[0]), { role_type: 'SWE', specialty: '', reason: 'offered', quote: 'nowhere' }],
    async () => ({ role_type: 'SWE', specialty: '', reason: 'offered', quote: 'nowhere' }));
  assert.ok(twice[0].tag);
  assert.match(twice[1].error.message, /Evidence/);

  // The batched request failing as a whole rejects: every posting stays unread.
  await assert.rejects(classifyBatch(rows, { model: 'fixture' }, async () => { throw new Error('Model HTTP 503 (overloaded)'); }), /503/);
});

test('a batched request sends ids and maps the reply back by id', async () => {
  const want = { role_type: 'SWE', specialty: 'Backend', reason: 'silent', quote: '' };
  const real = global.fetch;
  let body;
  global.fetch = async (url, init) => {
    body = JSON.parse(init.body);
    const results = [
      { id: '3', ...want, specialty: 'three' },
      { id: '1', ...want, specialty: 'one' },
      { id: '2', ...want }, { id: '2', ...want }, // twice: no answer for 2
      { id: '9', ...want },
    ];
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }] }), { status: 200 });
  };
  try {
    const o = opts(['a']);
    const postings = [1, 2, 3, 4].map((n) => ({ job_title: `t${n}`, description: `d${n}` }));
    const got = await requestBatch(postings, o);
    assert.deepEqual(JSON.parse(body.messages[1].content).map((p) => p.id), ['1', '2', '3', '4']);
    assert.deepEqual(body.response_format.json_schema.schema.properties.results.items.properties.id.enum, ['1', '2', '3', '4']);
    assert.equal(got.length, 4);
    assert.deepEqual(got[0], { ...want, specialty: 'one' }); // no id: a correction sends it back as a one-posting answer
    assert.equal(got[0].model, 'a');
    assert.equal(got[1], null);
    assert.equal(got[2].specialty, 'three');
    assert.equal(got[3], null);
    assert.equal(o.pool.requests, 1);
  } finally {
    global.fetch = real;
  }
});

test('the tagger sends batches of options.batch postings and counts its requests', async () => {
  const rows = samples.map((s, i) => row(s, i));
  const sizes = [];
  const { stats, saved } = await run(rows, {
    options: { model: 'fixture', batch: 3, concurrency: 2 },
    infer: async () => { throw new Error('not asked alone'); },
    inferBatch: async (postings) => { sizes.push(postings.length); return answerAll(postings); },
  });
  assert.equal(sizes.reduce((a, b) => a + b, 0), rows.length);
  assert.ok(sizes.every((n) => n <= 3));
  assert.equal(sizes.length, Math.ceil(rows.length / 3));
  assert.deepEqual([stats.tagged, stats.failed, saved.length], [rows.length, 0, rows.length]);
  for (const w of saved) assert.equal(w.key, tagKey(rows[w.id - 1].job_title, rows[w.id - 1].description));

  // A batch that fails as a whole leaves all its postings unread.
  const down = await run(rows, {
    options: { model: 'fixture', batch: 3 },
    inferBatch: async () => { throw new Error('Model HTTP 429: no model left (a quota)'); },
  });
  assert.deepEqual([down.stats.asked, down.stats.quota, down.saved.length, down.stats.remaining], [0, true, 0, rows.length]);
});

test('Gemini batches postings by default; AI_TAG_BATCH changes it', () => {
  assert.equal(modelOptions({ GEMINI_API_KEY: 'k' }).batch, GEMINI_BATCH);
  assert.equal(modelOptions({ GEMINI_API_KEY: 'k', AI_TAG_BATCH: '4' }).batch, 4);
  assert.equal(modelOptions({ GEMINI_API_KEY: 'k', AI_TAG_BATCH: '50' }).batch, 10);
  assert.equal(modelOptions({ GEMINI_API_KEY: 'k', AI_TAG_BATCH: 'x' }).batch, GEMINI_BATCH);
  assert.equal(modelOptions({ AI_MODEL_URL: 'https://other.example/v1', AI_MODEL: 'm' }).batch, 1);
});
