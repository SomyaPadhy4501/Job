// One queue item from start to finish, with no Claude in the loop: the
// server's resume match, the application opened in its own tab, through any
// sign-in (the extension, with your saved job-site login, when accounts are
// allowed), every page filled up to the one with Submit, the rules, then
// Submit (mode "submit" and every rule passing) or the queue status with a
// note and the open questions. The server sends the Telegram message for
// each status (crates/api: agent notifications).
//
// Used by the background runner (run.js) and Claude Code's tools (mcp.js).
// Results are kept in results.json (HOME), so a later look costs nothing.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { HOME, log } from './config.js';
import { decide, applicationUrl } from './rules.js';
import { tailoredFor, withTailored } from './tailor.js';
import { Lessons, parseReply, heldNote, hostOf } from './lessons.js';

const RESULTS = join(HOME, 'results.json');
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export function loadResults() {
  try {
    return JSON.parse(readFileSync(RESULTS, 'utf8'));
  } catch {
    return {};
  }
}
function saveResult(r) {
  const all = loadResults();
  all[r.itemId] = r;
  // The newest 200.
  const kept = Object.values(all)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 200);
  mkdirSync(HOME, { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(Object.fromEntries(kept.map((x) => [x.itemId, x])), null, 1));
}

const host = (u) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return '';
  }
};

// Every page's fields as one report for the rules.
function combine(pages, stop) {
  const last = pages[pages.length - 1];
  if (!last) return null;
  const resumePage = pages.find((p) => p.fields?.some((f) => f.kind === 'resume'));
  return {
    ok: true,
    ats: pages.find((p) => p.ats && p.ats !== 'generic')?.ats || last.ats,
    url: last.url,
    resumeId: (resumePage || pages[0]).resumeId,
    fields: pages.flatMap((p) => p.fields || []),
    pages: pages.length,
    complete: stop === 'final',
    status: last.status,
  };
}

// The questions to put to you: required fields left open, by label. A
// choice's options go after the label, ` [options: Yes | No]`, so the Queue
// page's form can offer them (and Telegram shows them); the form saves the
// answer under the bare label, the one the extension looks up.
function openQuestions(fields) {
  const seen = new Set();
  const out = [];
  for (const f of fields || []) {
    const bare = clean(f.label || f.name || '');
    if (!bare || seen.has(bare.toLowerCase())) continue;
    seen.add(bare.toLowerCase());
    const options = (f.options || []).map(clean).filter(Boolean).slice(0, 12);
    const tail = options.length >= 2 ? ` [options: ${options.join(' | ')}]` : '';
    const label = tail && bare.length + tail.length <= 300 ? bare + tail : bare.slice(0, 300);
    out.push({ label, required: !!f.required });
    if (out.length >= 10) break;
  }
  return out;
}

const STOPS = {
  needs_account: (a) =>
    a?.why ||
    `Signing in or creating an account on ${a?.host || 'this site'} is needed. Turn on "accounts" in the agent's config (it uses the job-site login saved on the Autofill page), or sign in yourself.`,
  failed: (a) =>
    `Sign-in needed: the sign-in step didn't finish on ${a?.host || host(a?.url) || 'the site'}: ${a?.why || 'check the password on the Autofill page'}${a?.pageSays ? ` The site said: "${a.pageSays}".` : ''}`,
  no_form: () => 'No application form opened from this link. Open it and apply yourself.',
  closed: () => 'The posting looks closed (no longer accepting applications).',
  applied: () => 'The site says you already applied to this job.',
  stuck: (x) => `A page didn't move on: ${(x.errors || []).join(' | ') || 'no error shown'}.`,
  fill_failed: (x) => `The fill didn't run: ${x.report?.message || x.report?.error || 'no answer from the extension'}.`,
  account_mid_way: () => 'Sign-in needed: the site asked to sign in part-way through the application.',
  too_many_pages: () => 'More than 10 pages: finish it yourself.',
};

/**
 * @returns {Promise<object>} the result kept in results.json:
 *   { itemId, jobId, company, title, url, ats, score, pages, outcome, note, questions, reasons, at }
 *   outcome: submitted | ready (filled, Submit is yours) | would_submit (dry run) | needs_you | error
 */
// resume: go on from the item's open tab (after answers were typed into it)
// instead of opening the application again. edited: answers typed by hand
// (Claude, with yours) are in the form, so it is never auto-submitted.
// approvals: honour "submit it for me" from the Queue page's form (the
// background runner only; Claude Code's tools never submit by themselves).
export async function applyItem({ config, portal, browser, item, accounts = false, allowSubmit = false, approvals = false, drafts = false, submitsLeft = 0, submittedThisRun = 0, resume = false, edited = 0, lessons = new Lessons(HOME) }) {
  // Your answers to the agent's form on the Queue page, if any.
  const reply = parseReply(item.note);
  const approved = !!(approvals && reply?.submit);
  const started = Date.now();
  const base = { itemId: item.id, jobId: item.jobId, company: item.company, title: item.title, at: new Date().toISOString() };
  const finish = async (r, status, statusNote, questions) => {
    const result = { ...base, ...r, seconds: Math.round((Date.now() - started) / 1000) };
    if (status) {
      try {
        await portal.setStatus(item.id, status, clean(statusNote).slice(0, 1000), questions?.length ? questions : undefined);
        result.status = status;
      } catch (err) {
        result.statusError = err.message;
        log('status failed', item.id, err.message);
      }
    }
    saveResult(result);
    log('item', item.id, result.outcome, result.note);
    // Nothing left to do in a submitted, closed or already-applied tab.
    if (result.outcome === 'submitted' || r.closeTab) await browser.closeTab(item.id).catch(() => {});
    return result;
  };

  // The server's fit (precomputed there; nothing for Claude to read).
  let match = null;
  try {
    match = await portal.match(item.jobId);
  } catch (err) {
    log('match failed', item.id, err.message);
  }
  const best = (match?.resumes || [])[0];
  base.score = best?.score ?? null;
  // The company's tailored resume (docs/resume-tailoring.md), made first when
  // config.tailor asks for it; else the match's pick. The rules see the one
  // that's attached.
  // Going on from an open tab never makes one: the form has its resume.
  const tailored = await tailoredFor({ config: resume ? { ...config, tailor: '' } : config, portal, browser, item });
  // "tailor": "ask": stop before the fill until you've tailored one (or not).
  if (tailored.ask) return finish({ outcome: 'needs_you', note: tailored.note, url: '', ats: null, pages: 0 }, 'needs_you', tailored.note);
  if (tailored.resumeId) match = withTailored(match, tailored);
  if (tailored.note) base.tailored = tailored.note;
  const resumeId = match?.pick?.resumeId || '';

  const postingUrl = item.applyUrl;
  const direct = applicationUrl(postingUrl);
  const site = hostOf(direct) || hostOf(postingUrl);
  // A direct link that showed no form on this site before: the posting.
  const firstUrl = lessons.postingFirst(site) ? postingUrl : direct;
  const signIn = lessons.signInPlan(site, reply);
  const hosts = accounts && signIn === 'try' && host(firstUrl) ? [host(firstUrl)] : [];
  try {
    await browser.allowAccounts(hosts);
    if (resume) browser.use(item.id);
    else await browser.open(firstUrl, item.id);
    const onWait = (h) =>
      portal
        .notify(`${item.company}: the agent's window is open on ${h}. Sign in there; it waits 15 minutes, then fills the application.`)
        .catch(() => {});
    const reach = resume ? { ok: true } : await browser.toForm({ postingUrl, accounts, hosts, firstUrl, signIn, onWait });
    if (!reach.ok) {
      const a = reach.account || reach;
      // Learned: a failed sign-in isn't repeated here until you say what to do.
      if (reach.stop === 'failed') lessons.signInFailed(site, a);
      const note =
        reach.stop === 'held' ? heldNote(a.host || site, lessons.get(site)) : (STOPS[reach.stop] || (() => reach.stop))(a);
      if (reach.stop !== 'held' && reach.stop !== 'closed' && reach.stop !== 'applied') lessons.problem(site, note);
      const closeTab = reach.stop === 'closed' || reach.stop === 'applied';
      return finish({ outcome: 'needs_you', note, url: browser.current().url(), ats: null, pages: 0, closeTab }, 'needs_you', note);
    }
    if (reach.signedIn) lessons.signInWorked(site, reach.signedIn.by);
    if (reach.fellBack && firstUrl !== postingUrl) lessons.update(site, { postingFirst: true });
    const all = await browser.fillAll({ resumeId, drafts });
    const fill = combine(all.pages, all.stop);
    const url = browser.current().url();
    if (all.stop !== 'final') {
      const questions = all.stop === 'needs_you' ? openQuestions(all.open) : [];
      const note =
        all.stop === 'needs_you'
          ? `${questions.length} question${questions.length === 1 ? '' : 's'} need you: ${questions.map((q) => q.label).join('; ')}`.slice(0, 1000)
          : (STOPS[all.stop] || (() => all.stop))(all);
      if (all.stop !== 'needs_you') lessons.problem(site, note);
      return finish({ outcome: 'needs_you', note, questions, url, ats: fill?.ats || null, pages: all.pages.length }, 'needs_you', note, questions);
    }

    // Every page filled, on the one with Submit: the rules.
    const page = await browser.inspect();
    const pageForRules = {
      ...page,
      ats: fill.ats && fill.ats !== 'generic' ? fill.ats : page.ats,
      steps: fill.pages > 1 ? 2 : page.steps,
    };
    const d = decide({ config, item, match, fill, page: pageForRules, submitsLeft, submittedThisRun, approved });
    if (edited) {
      d.reasons.unshift(`${edited} answer(s) were typed in by hand.`);
      d.submit = d.wouldSubmit = false;
      if (d.next === 'submit') d.next = 'prepared';
    }
    const common = { url, ats: pageForRules.ats, pages: fill.pages, reasons: d.reasons.slice(0, 8) };

    if (d.submit && (allowSubmit || approved)) {
      const why = approved ? 'you asked for it in the form and every safety check passed' : 'every auto-submit rule passed';
      // The server takes submitted_by_agent only from prepared.
      if (item.status !== 'prepared') await portal.setStatus(item.id, 'prepared', `Filled by the agent; ${why}.`);
      await portal.setStatus(item.id, 'submitted_by_agent', `Submitted by the agent: ${why}.`);
      const r = await browser.submit();
      if (r.confirmed) return finish({ ...common, outcome: 'submitted', note: `Submitted and confirmed (${r.how}).` });
      const note = `Submit ${r.pressed ? 'was pressed' : 'was not pressed'}, but ${r.why} Check the tab and finish it yourself.`;
      return finish({ ...common, outcome: 'needs_you', note }, 'needs_you', note);
    }
    if (d.wouldSubmit) {
      const note = d.submit
        ? 'Filled; every auto-submit rule passed. Waiting for your go-ahead to submit.'
        : 'Dry run: filled, and every auto-submit rule passed, so it would have been submitted.';
      return finish({ ...common, outcome: d.submit ? 'ready_to_submit' : 'would_submit', note }, 'prepared', note);
    }
    const why = d.reasons.slice(0, 3).join(' ');
    if (d.next === 'needs_you') {
      const note = `Filled, but: ${why}`;
      lessons.problem(site, note);
      return finish({ ...common, outcome: 'needs_you', note }, 'needs_you', note);
    }
    const note = `Filled and waiting for you to check and press Submit. Not auto-submitted: ${why}`;
    return finish({ ...common, outcome: 'ready', note }, 'prepared', note);
  } catch (err) {
    log('item error', item.id, err?.stack || err);
    const note = `The agent hit an error: ${clean(err?.message).slice(0, 300)}`;
    return finish({ outcome: 'error', note, url: (() => { try { return browser.current().url(); } catch { return ''; } })() }, 'needs_you', note);
  } finally {
    await browser.allowAccounts([]).catch(() => {});
  }
}

// One line per result, for Claude and the log: few tokens.
export function line(r) {
  const q = r.questions?.length ? ` [${r.questions.map((x) => x.label).join('; ')}]` : '';
  const t = r.tailored ? ` (${r.tailored})` : '';
  return `${r.itemId} ${r.company}: ${r.title} — ${r.outcome}${r.score != null ? ` (score ${r.score})` : ''}${r.pages ? `, ${r.pages}p` : ''}: ${r.note}${q}${t}`.slice(0, 600);
}
