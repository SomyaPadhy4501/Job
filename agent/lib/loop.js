// The fill loop's budgets and checks, pure (no browser, no network), so they
// are tested in Node: test/agent-loop.test.mjs.
//
// From the cloud auto-apply design's feedback loops: every page has a budget
// of tries, the whole application has a time limit, a page the application
// keeps coming back to stops it, and an answer the site changes after it was
// filled (a resume parser rewriting a name or a date) is put back once, then
// stops it before anything is sent. The stuck-page helper (assist.js) keeps
// its own limit of three tries.

export const BUDGET = Object.freeze({
  // Fills, presses and repairs on one page before it stops.
  actionsPerPage: 12,
  // Times a page may be seen again after the application moved past it
  // (going back once to fix something is fine; a circle is not).
  revisits: 1,
  // Filling one application, from its first form page to the last.
  activeMs: 15 * 60_000,
  // Times answers the site changed are put back before it stops.
  driftRepairs: 1,
});

export const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

// Boxes whose value can be read back and typed again as text.
const TEXTY = new Set(['', 'text', 'email', 'tel', 'textarea', 'number', 'url', 'search']);

// A search-and-pick box (Workday's prompt, a combobox): its answer is the
// pick, shown beside it as a tag, and the box itself is empty or holds only
// search words. Reading the box back says nothing about the answer, and
// typing into it only searches (on Verizon's Country Phone Code a retype
// was emptied again, and the application stopped as if a parser rewrote it).
export const pickBox = (f) => !!f?.picker || clean(f?.type).toLowerCase() === 'combo';

// The same answer drawn differently ("(202) 555-0100" for "2025550100",
// "pat@x" for "Pat@X"): the page's format, not a different answer.
export function sameAnswer(a, b) {
  const x = clean(a).slice(0, 200);
  const y = clean(b).slice(0, 200);
  if (x === y) return true;
  const alnum = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return alnum(x) !== '' && alnum(x) === alnum(y);
}

// Filled boxes that now hold a different answer than the fill reported
// (`fields` from the fill's report, `dom` the boxes' values by id, read
// back after the page had a moment). Date parts are typed with keystrokes
// elsewhere and are left out, and so are boxes that were left empty and
// search-and-pick boxes (`pickBox`).
export function drifted(fields = [], dom = {}) {
  return fields.filter(
    (f) =>
      f?.id &&
      !f.datePart &&
      !pickBox(f) &&
      TEXTY.has(clean(f.type).toLowerCase()) &&
      clean(f.value) &&
      Object.prototype.hasOwnProperty.call(dom, f.id) &&
      !sameAnswer(dom[f.id], f.value)
  );
}

// After Next didn't move: the fields the page marked wrong that the fill had
// an answer for, so typing that answer again may be all it takes (even when
// the box shows it already: Workday can call a box empty that visibly holds
// text it never noticed). Matched by label, then only when exactly one
// reported field has it.
export function repairable(fieldErrors = [], fields = []) {
  const out = [];
  for (const e of fieldErrors) {
    const label = clean(e?.label).toLowerCase();
    if (!label) continue;
    const hits = fields.filter((f) => clean(f.label).toLowerCase() === label);
    const f = hits.length === 1 ? hits[0] : null;
    if (f?.id && clean(f.value) && !pickBox(f) && TEXTY.has(clean(f.type).toLowerCase()) && !out.includes(f)) out.push(f);
  }
  return out;
}

// Fields named by their labels (or ids) among the ones a fill reported, that
// hold an answer in a box typed into: what is typed with real key presses
// before Next is pressed, because this site didn't notice it before.
export function typedOnes(named = [], fields = []) {
  const ids = new Set(named.map((n) => n?.id).filter(Boolean));
  const labels = new Set(named.map((n) => clean(typeof n === 'string' ? n : n?.label).toLowerCase()).filter(Boolean));
  return fields.filter(
    (f) => f?.id && clean(f.value) && !f.datePart && !pickBox(f) && TEXTY.has(clean(f.type).toLowerCase()) &&
      (ids.has(f.id) || labels.has(clean(f.label).toLowerCase()))
  );
}

// Whether two stops were about the same marked fields, so what didn't help
// the first time isn't tried again.
export function sameMarks(a = [], b = []) {
  const key = (list) => [...new Set(list.map((f) => clean(f?.label).toLowerCase()).filter(Boolean))].sort().join('|');
  return key(a) !== '' && key(a) === key(b);
}

// A page filled again (after a moment, after Next didn't move it, or after a
// step from the helper): the answers the first fill gave now read as ones
// the page already held ("Already answered"). They keep the first fill's
// group and reason ("AI drafts", "Your phone, as a mobile number"), which is
// what the Queue page shows you for each answer. Matched by place, label and
// type; anything else is left as the second fill reported it.
export function keepLabels(first, again) {
  const prior = first?.items || [];
  for (const [i, field] of (again?.items || []).entries()) {
    const old = prior[i];
    if (!old || old.label !== field.label || old.type !== field.type) continue;
    if (clean(old.value) && field.value === old.value && field.group === 'Skipped' && old.group !== 'Skipped')
      Object.assign(field, { group: old.group, reason: old.reason, ...(old.letter ? { letter: old.letter } : {}) });
  }
  return again;
}

// One application's progress against the budget. `enter` when a page is
// reached, `act` for each fill, press or repair; each answers '' to go on, or
// the stop: 'no_progress', 'step_limit', 'time_limit'.
export class Progress {
  constructor({ budget = {}, now = Date.now } = {}) {
    this.budget = { ...BUDGET, ...budget };
    this.now = now;
    this.started = now();
    this.visits = new Map();
    this.actions = 0;
    this.total = 0;
    this.repairs = [];
    this.page = '';
  }

  timeLeft() {
    return Math.max(0, this.budget.activeMs - (this.now() - this.started));
  }

  enter(key) {
    this.actions = 0;
    this.page = String(key || '');
    const n = (this.visits.get(this.page) || 0) + 1;
    this.visits.set(this.page, n);
    if (this.page && n > 1 + this.budget.revisits) return 'no_progress';
    return this.timeLeft() ? '' : 'time_limit';
  }

  act() {
    this.actions++;
    this.total++;
    if (this.actions > this.budget.actionsPerPage) return 'step_limit';
    return this.timeLeft() ? '' : 'time_limit';
  }

  repaired(kind, labels = []) {
    this.repairs.push({ kind, labels: labels.map((l) => clean(l).slice(0, 80)).slice(0, 10) });
  }

  stats() {
    return { pages: this.visits.size, actions: this.total, repairs: this.repairs.map((r) => r.kind), ms: this.now() - this.started };
  }
}

// ─── POST-gated Submit loop (R-A6: never double-submit) ───────────────────

const NOISE_HOST = /(?:google-analytics|googletagmanager|doubleclick|googlesyndication|segment|amplitude|mixpanel|sentry|datadoghq|bugsnag|hotjar|clarity\.ms|facebook\.com|connect\.facebook|linkedin\.com|px\.ads|bing\.com|tiktok|pinterest|twitter\.com|onetrust|cookielaw|recaptcha|hcaptcha|turnstile|arkoselabs|perimeterx|datadome|newrelic|nr-data)/i;
const NOISE_PATH = /(?:^|\/)(?:analytics|telemetry|metrics|beacon|track(?:er|ing)?|events?|log(?:s|ging)?|ping|heartbeat|rum|csp-report|consent|cookies?|feature-?flags?)(?:\/|$|\?)/i;

// Whether a request could be the application submission itself. Defaults to
// true for unknown same-site POST/PUT requests so R-A6 never retries blindly.
export function isSubmitRequest({ method, url, pageUrl }) {
  if (!/^(POST|PUT)$/i.test(String(method || ''))) return false;
  let u;
  let p;
  try {
    u = new URL(String(url || ''));
    p = new URL(String(pageUrl || ''));
  } catch {
    return false;
  }
  if (!/^https?:$/i.test(u.protocol)) return false;
  if (NOISE_HOST.test(u.hostname)) return false;
  // Require the same host or shared base domain (e.g. api.greenhouse.io vs boards.greenhouse.io).
  const baseOf = (h) => h.toLowerCase().split('.').slice(-2).join('.');
  const sameSite = u.hostname.toLowerCase() === p.hostname.toLowerCase() || baseOf(u.hostname) === baseOf(p.hostname);
  if (!sameSite) return false;
  if (NOISE_PATH.test(u.pathname)) return false;
  return true;
}

// Which press methods to try at most once each (never through an opaque cover).
export function submitPlan({ covered = false, hasClickFilter = false, coverTransparent = true } = {}) {
  if (!covered) return ['click', 'script', 'mouse'];
  if (!coverTransparent) return [];
  if (hasClickFilter) return ['mouse', 'script'];
  return ['script', 'mouse'];
}

// Pure decision after waiting for a Submit attempt. Any application POST/PUT
// that fired immediately blocks further retries (R-A6).
export function nextSubmitAction({ confirmed = false, captcha = false, errors = [], postsSent = 0, stillHasSubmit = false, attemptsLeft = 0 } = {}) {
  if (confirmed) return 'confirmed';
  if (captcha) return 'captcha';
  if (errors?.length > 0) return 'error';
  if (postsSent > 0) return 'wait_or_unclear';
  if (stillHasSubmit && attemptsLeft > 0) return 'retry';
  return 'unclear';
}
