// The job board, as the agent sees it: the public board (/jobs) and the
// agent routes (/api/agent/*, bearer token with scope `agent`).
//
// Every request to the live site waits its turn: at most one every
// `minIntervalMs` (30 s), because Vercel's firewall blocks bursts from one
// address and then every extension call fails for a while. Board reads are
// cached for five minutes.
import { log } from './config.js';

const CACHE_MS = 5 * 60_000;
const TIMEOUT_MS = 30_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const itemPath = (itemId) => '/api/agent/queue/' + encodeURIComponent(itemId);

export class Portal {
  constructor(config, { fetchImpl = globalThis.fetch, now = Date.now, sleep, version = '' } = {}) {
    this.config = config;
    this.fetch = fetchImpl;
    this.now = now;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.version = String(version || '');
    this.cache = new Map();
    this.last = -Infinity; // the first request goes at once
    this.chain = Promise.resolve();
  }

  // One request at a time, spaced out.
  turn(fn) {
    const run = this.chain.then(async () => {
      const wait = this.last + this.config.minIntervalMs - this.now();
      if (wait > 0) await this.sleep(wait);
      try {
        return await fn();
      } finally {
        this.last = this.now();
      }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  // binary: the response is a file, returned as a Buffer (never parsed).
  // fresh: skips the read cache (the new value is still cached).
  async request(path, { method = 'GET', body, auth = false, cache = false, fresh = false, binary = false } = {}) {
    const url = this.config.portalUrl + path;
    const key = method + ' ' + url;
    const hit = cache && !fresh && this.cache.get(key);
    if (hit && this.now() - hit.at < CACHE_MS) return hit.data;
    if (auth && !this.config.agentToken)
      throw new Error('No agent token. Create one on the Queue page of the job board and put it in config.json as agentToken.');
    const data = await this.turn(async () => {
      const res = await this.fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(auth ? { Authorization: 'Bearer ' + this.config.agentToken } : {}),
          ...(auth && this.version ? { 'X-Agent-Version': this.version } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (binary) {
        const bytes = Buffer.from(await res.arrayBuffer());
        log(method, path, res.status, bytes.length);
        if (!res.ok) {
          const err = new Error(`${res.status}: ${bytes.toString('utf8', 0, 200) || res.statusText}`);
          err.status = res.status;
          throw err;
        }
        if (bytes.length > MAX_FILE_BYTES) throw new Error('the file is over 10 MB');
        return bytes;
      }
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {}
      log(method, path, res.status);
      if (!res.ok) {
        const why = json?.error || json?.message || text.slice(0, 200) || res.statusText;
        const err = new Error(`${res.status}: ${why}`);
        err.status = res.status;
        throw err;
      }
      return json;
    });
    if (cache) this.cache.set(key, { at: this.now(), data });
    return data;
  }

  // The public board.
  searchJobs(filters = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
    return this.request('/jobs?' + q, { cache: true });
  }
  getJob(id) {
    return this.request('/jobs/' + encodeURIComponent(id), { cache: true });
  }

  // The agent routes.
  queue() {
    return this.request('/api/agent/queue', { auth: true });
  }
  addToQueue({ jobId, url }) {
    return this.request('/api/agent/queue', { method: 'POST', auth: true, body: jobId ? { jobId } : { url } });
  }
  // questions: [{ label, required }] the application left for you (needs_you
  // only); the server shows them on the Queue page and in Telegram.
  setStatus(itemId, status, note, questions) {
    return this.request(itemPath(itemId), {
      method: 'POST',
      auth: true,
      body: { status, ...(note !== undefined ? { note } : {}), ...(questions?.length ? { questions } : {}) },
    });
  }
  // The stuck-page helper (lib/assist.js): the page the agent is stuck on, a
  // JPEG screenshot of it (base64) and its fields; the board's Gemini answers
  // { step: { type: choose | click | give_up, ... }, model }.
  assist(itemId, page, screenshot) {
    return this.request('/api/agent/assist', { method: 'POST', auth: true, body: { itemId, screenshot, ...page } });
  }
  // The whole application the agent filled, for your approval on the Queue
  // page (the extension wrote it). Answers with the item: `prepared`
  // ("Approval needed"), or `needs_you` when a required question is empty.
  putSummary(itemId, summary) {
    return this.request(itemPath(itemId) + '/summary', { method: 'PUT', auth: true, body: { summary } });
  }
  // Takes a queued job before starting on it (the board shows it under In
  // progress). { claimed: false, reason } when it isn't queued any more or
  // auto-apply owns it; a board without claims (404) lets every job through.
  async claim(itemId) {
    try {
      await this.request(itemPath(itemId) + '/claim', { method: 'POST', auth: true, body: {} });
      return { claimed: true };
    } catch (err) {
      if (err.status === 404) return { claimed: true };
      if (err.status === 409) return { claimed: false, reason: err.message.replace(/^409:\s*/, '') };
      throw err;
    }
  }
  // A message to your linked Telegram chat, for problems not tied to one job.
  notify(text) {
    return this.request('/api/agent/notify', { method: 'POST', auth: true, body: { text: String(text).slice(0, 600) } });
  }
  match(jobId) {
    return this.request('/api/agent/jobs/' + encodeURIComponent(jobId) + '/match', { auth: true, cache: true });
  }
  // The company's tailored resumes on the board ({ tailored: Entry[] }, one per
  // company). `fresh` skips the read cache, e.g. right after the board's page
  // saved one.
  tailoredList({ fresh = false } = {}) {
    return this.request('/api/agent/tailored', { auth: true, cache: true, fresh });
  }
  // One tailored resume's PDF as bytes (404 when the company has none).
  tailoredFile(companyKey) {
    return this.request('/api/agent/tailored/' + encodeURIComponent(companyKey) + '/file', { auth: true, binary: true });
  }
}
