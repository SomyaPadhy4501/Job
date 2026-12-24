// One queue item from start to finish, with no Claude in the loop: the
// server's resume match, the application opened in its own tab, through any
// sign-in and each page of the form. Only a separate approved run may
// press Submit after checking every step. Otherwise return the status with a
// note and the open questions. The server sends the Telegram message for
// each status (crates/api: agent notifications).
//
// Used by the background runner (run.js).
// Results are kept in results.json (HOME), so a later look costs nothing.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { HOME, log } from './config.js';
import { applicationUrl, aggregator } from './rules.js';
import { tailoredFor, withTailored } from './tailor.js';
import { Lessons, parseReply, heldNote, hostOf } from './lessons.js';
import { fieldContext } from './assist.js';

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
// page's form can offer them (and Telegram shows them); what a search list
// showed when none of it was taken (a school or field of study the list
// words its own way) goes as ` [suggestions: a | b]`, to pick from or type
// past. The form saves the answer under the bare label, the one the
// extension looks up.
// A field's question as you're asked it: in a row, the row first
// ("Education 2 · Field of Study*"), since every row asks the same.
const questionOf = (f) => {
  const label = clean(f.label || f.name || '');
  return f.row && !label.startsWith(f.row + ' · ') ? f.row + ' · ' + label : label;
};
const uploadLabel = (f) => {
  const label = clean(f.label || f.name || '');
  const ctx = fieldContext(f);
  return ctx ? `${ctx} · ${label}` : label;
};
const isUpload = (f) => ['file', 'drop'].includes(f.type) || ['resume', 'coverLetter'].includes(f.kind);
function openQuestions(fields) {
  const seen = new Set();
  const out = [];
  for (const f of fields || []) {
    if (isUpload(f)) continue;
    const bare = questionOf(f);
    if (!bare || seen.has(bare.toLowerCase())) continue;
    seen.add(bare.toLowerCase());
    const options = [...new Set((f.options || []).map(clean).filter(Boolean))];
    const searched = [...new Set((f.searched || []).map(clean).filter(Boolean))];
    const where = fieldContext(f, { includeRow: false }).replace(/[[\]]/g, '').slice(0, 140);
    // Reserve space for the choices and section context even for a full answer-bank question.
    const fit = (list, word, extra = 0) => {
      const room = 800 - bare.length - extra - ` [${word}: ]`.length;
      const kept = [];
      for (const o of list) if ([...kept, o].join(' | ').length <= room) kept.push(o);
      return kept;
    };
    const whereTag = where && bare.length + where.length + 12 <= 800 ? ` [where: ${where}]` : '';
    const choices = fit(options, 'options', whereTag.length);
    let tail = choices.length >= 2 ? ` [options: ${choices.join(' | ')}]` : '';
    if (!tail && searched.length) {
      const kept = fit(searched, 'suggestions', whereTag.length);
      if (kept.length) tail = ` [suggestions: ${kept.join(' | ')}]`;
    }
    const label = bare.slice(0, 500) + tail + whereTag;
    out.push({ label, required: !!f.required });
    if (out.length >= 10) break;
  }
  return out;
}

// A question's label without the options, suggestions or [where: ...] context tags.
const splitLabel = (label) => String(label || '').replace(/\s*\[(?:options|suggestions|where):[^\]]*\]/g, '').trim();

const STOPS = {
  needs_account: (a) =>
    a?.why ||
    `Signing in or creating an account on ${a?.host || 'this site'} is needed. Turn on "accounts" in the agent's config (it uses the job-site login saved on the Autofill page), or ${a?.headless ? 'apply on the site yourself' : 'sign in yourself'}.`,
  failed: (a) =>
    `Sign-in needed: the sign-in step didn't finish on ${a?.host || hostOf(a?.url) || 'the site'}: ${a?.why || 'check the password on the Autofill page'}${a?.pageSays ? ` The site said: "${a.pageSays}".` : ''}`,
  no_window: (a) =>
    `You chose to sign in yourself on ${a?.host || 'this site'}, but the agent runs without a window ("headless" in its config.json). Let it use your saved job-site login ("accounts"), set "headless" to false for a window, or apply on the site yourself. Nothing was sent.`,
  draft_steps: () => 'A draft opened midway through. I could not verify the earlier steps. Open it to review them yourself.',
  uncertain_navigation: () => 'I could not verify a safe next step. Review the current application on the employer site. Nothing was sent.',
  security_check: () => 'The employer showed a Security Check before the application opened. Open the job to check access, then try again. Nothing was sent.',
  bot_check: (a) =>
    `The site showed a bot check (a CAPTCHA or browser verification) before the application. The agent never solves these. Open the job in your own browser to apply.${a?.headless ? ' The agent runs without a visible window ("headless" in its config.json), which these checks often flag. Set it to false to try again with a window.' : ''} Nothing was sent.`,
  identity_sign_in: (a) =>
    `This application needs a sign-in with ${a?.provider ? (/^[AEIOU]/i.test(a.provider) ? 'an ' : 'a ') + a.provider : 'an outside account'}. The agent never signs in with Apple, Google, Microsoft or LinkedIn accounts. Apply on the employer's site yourself. Nothing was sent.`,
  aggregator: (a) =>
    `${a?.host || 'The job board'} didn't open the employer's application from its Apply link (it may want its own profile or sign-in first). The agent never fills a job board's own forms. Open the job and apply on the employer's site. Nothing was sent.`,
  blocked_site: (a) =>
    `This job only has a ${hostOf(a?.url).replace(/^www\./, '') || 'job board'} link, and the agent never applies there. The board has no direct link for it${a?.company ? `: find it on ${a.company}'s own careers page` : ''}, add that link on the Queue page and remove this one. Nothing was filled or sent.`,
  no_form: () => 'The application form did not open. No safe next step was found.',
  closed: () => 'The posting looks closed (no longer accepting applications).',
  applied: () => 'The site says you already applied to this job.',
  stuck: (x) =>
    `A page didn't move on${x.pressed ? ` after "${x.pressed}" was pressed` : ''}: ${(x.errors || []).join(' | ') || 'the page showed no message'}.${x.shot ? ` A picture of it is on your computer: ${x.shot}` : ''}`,
  fill_failed: (x) => `The fill didn't run: ${x.report?.message || x.report?.error || 'no answer from the extension'}.`,
  account_mid_way: (x) => `Sign-in needed: the site asked to sign in, or for an emailed code, part-way through the application.${x?.why ? ' ' + x.why : ''}`,
  too_many_pages: () => 'More than 10 pages: finish it yourself.',
  // The fill loop's own stops (lib/loop.js). Nothing was sent in any of them.
  drift: (x) =>
    `The site kept changing answers after they were filled (${(x.drift || []).join(', ') || 'a box'}), as a resume parser can. They were typed again once and changed again, so the agent stopped. Nothing was sent: check those boxes on the site yourself.`,
  no_progress: (x) =>
    `The application kept coming back to the same page${x.page ? ` ("${x.page}")` : ''}, so the agent stopped instead of going round in circles. Nothing was sent.`,
  step_limit: (x) =>
    `A page${x.page ? ` ("${x.page}")` : ''} took too many tries without moving on, so the agent stopped. Nothing was sent.`,
  time_limit: () => 'Filling took longer than the agent allows for one application (15 minutes), so it stopped. Nothing was sent.',
};

/**
 * @returns {Promise<object>} the result kept in results.json:
 *   { itemId, jobId, company, title, url, ats, score, pages, outcome, note, questions, reasons, at }
 *   outcome: awaiting_approval (filled; the whole application waits for you
 *   on the Queue page) | submitted (the application you approved, sent) |
 *   needs_you | error
 */
// Nothing is sent before you approve it on the Queue page. A queued job is
// filled to the page with Submit and the whole application goes to the
// Queue page ("Approval needed"), where you read it, change any answer, and
// press Submit. That job comes back here `approved`: it is filled again
// with exactly what you approved (the extension types it and checks every
// field, page by page), and only then is Submit pressed.
// resume: go on from the item's open tab (after answers were typed into it)
// instead of opening the application again.
export async function applyItem({ config, portal, browser, item, accounts = false, drafts, resume = false, lessons = new Lessons(HOME) }) {
  // Your answers to the agent's form on the Queue page, if any.
  const reply = parseReply(item.note);
  // "Try my job-site login again": the extension starts this reply's sites'
  // sign-in counts over once (keyed by the item and when you sent it back).
  browser.freshSignIn = reply?.signin === 'retry' ? `${item.id}:${item.updatedAt || ''}`.slice(0, 120) : '';
  const started = Date.now();
  const sending = item.status === 'approved';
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

  // Only a question stop can resume automatically. Approved sends
  // still start afresh and check the entire application.
  const paused = await browser.takeQuestions(item).catch(() => null);
  if (paused) {
    resume = true;
    log('continuing', item.id, 'step', paused.previous.length + 1);
  }
  if (browser.blockedLink?.(item.applyUrl)) {
    const note = STOPS.blocked_site({ url: item.applyUrl, company: item.company });
    return finish({ outcome: 'needs_you', note, url: item.applyUrl, ats: null, pages: 0 }, 'needs_you', note);
  }
  // The server's fit (precomputed there; nothing for Claude to read). A link
  // you pasted has no job on the board (jobId null): nothing to ask, and the
  // request would only cost a paced slot (portal.js) for a 404.
  let match = null;
  try {
    if (!paused && item.jobId != null && item.jobId !== '') match = await portal.match(item.jobId);
  } catch (err) {
    log('match failed', item.id, err.message);
  }
  const best = (match?.resumes || [])[0];
  base.score = best?.score ?? null;
  // The resume you picked on the board's Auto-apply step (as it is, or the
  // tailored one you approved), else the company's tailored resume
  // (docs/resume-tailoring.md), made first when config.tailor asks for it;
  // else the match's pick. A send uses the resume the approved application
  // names (the extension attaches it). Going on from an open tab never makes
  // one: the form has its resume.
  const tailored = sending || paused
    ? {}
    : await tailoredFor({ config: resume ? { ...config, tailor: '' } : config, portal, browser, item, ...(resume ? { choice: null } : {}) });
  // "tailor": "ask": stop before the fill until you've tailored one (or not).
  if (tailored.ask) return finish({ outcome: 'needs_you', note: tailored.note, url: '', ats: null, pages: 0 }, 'needs_you', tailored.note);
  // The tailored resume you approved isn't here: never another one instead.
  if (tailored.missing) return finish({ outcome: 'needs_you', note: tailored.note, url: '', ats: null, pages: 0 }, 'needs_you', tailored.note);
  if (tailored.resumeId || tailored.chosen) match = withTailored(match, tailored);
  if (tailored.note) base.tailored = tailored.note;
  const resumeId = paused?.resumeId ?? (match?.pick?.resumeId || '');

  const postingUrl = item.applyUrl;
  const direct = applicationUrl(postingUrl);
  const site = hostOf(direct) || hostOf(postingUrl);
  // A direct link that showed no form on this site before: the posting.
  const firstUrl = lessons.postingFirst(site) ? postingUrl : direct;
  const signIn = lessons.signInPlan(site, reply);
  // Never a job board's own sign-in (aggregator): only the employer's.
  const hosts = accounts && signIn === 'try' && hostOf(firstUrl) && !aggregator(firstUrl) ? [hostOf(firstUrl)] : [];
  try {
    // Sending: the server knows it's on its way (a stop turns it to "needs you").
    if (sending) await portal.setStatus(item.id, 'submitting', 'Sending the application you approved.');
    const assist = !sending && config.assist !== false && typeof portal.assist === 'function'
      ? (page, shot) => portal.assist(item.id, page, shot) : null;
    browser.beginNavigation({ assist, lessons, site, sending });
    // Every application starts without a window (config.headless), also when
    // the one before it needed one.
    if (!(resume && !sending)) await browser.hideWindow?.();
    await browser.allowAccounts(hosts);
    // A send always starts from a fresh application, as the approval was read.
    if (resume && !sending) browser.use(item.id);
    else await browser.open(firstUrl, item.id);
    // You sign in yourself in the agent's window: because you said so in its
    // form (15 minutes), or because the extension couldn't (`said`, its own
    // words; it waits up to 8 minutes).
    const onWait = (h, said) =>
      portal
        .notify(
          said
            ? `${item.company}: ${clean(said).slice(0, 300)} The agent's window is open on ${h}: sign in there, and it carries on.`
            : `${item.company}: the agent's window is open on ${h}. Sign in there; it waits 15 minutes, then ${sending ? 'sends the application you approved' : 'fills the application'}.`
        )
        .catch(() => {});
    let reach = resume && !sending ? { ok: true } : await browser.toForm({ postingUrl, accounts, hosts, firstUrl, signIn, onWait });
    // A security check shown to a browser without a window: this application
    // once more in an ordinary one. The agent never touches the check: when
    // the window shows it too, you're told and it waits while you answer it.
    const checked = () => ['security_check', 'bot_check'].includes(reach.stop);
    if (checked() && (await browser.showWindow?.())) {
      await browser.allowAccounts(hosts);
      await browser.open(firstUrl, item.id);
      reach = await browser.toForm({ postingUrl, accounts, hosts, firstUrl, signIn, onWait });
    }
    if (checked() && browser.headless === false && browser.waitForCheck) {
      await portal
        .notify?.(`${item.company}: the site shows a security check in the agent's window. Answer it there within 5 minutes and the agent carries on.`)
        ?.catch(() => {});
      if (await browser.waitForCheck()) {
        await browser.allowAccounts(hosts);
        reach = await browser.toForm({ postingUrl, accounts, hosts, firstUrl, signIn, onWait });
      }
    }
    // A sign-in or an emailed code asked for part-way.
    const gate = () => browser.throughAccount({ accounts, hosts, firstUrl, signIn, onWait });
    if (!reach.ok) {
      const a = reach.account || reach;
      // Learned: a failed sign-in isn't repeated here until you say what to do.
      if (reach.stop === 'failed') lessons.signInFailed(site, a);
      const reason =
        reach.stop === 'held' ? heldNote(a.host || site, lessons.get(site)) : (STOPS[reach.stop] || (() => reach.stop))(a);
      const note = reach.helper ? reason + ' The AI helper: ' + clean(reach.helper).slice(0, 240) : reason;
      if (reach.stop !== 'held' && reach.stop !== 'closed' && reach.stop !== 'applied') lessons.problem(site, note);
      const closeTab = reach.stop === 'closed' || reach.stop === 'applied';
      const told = sending ? `Not sent: ${note}` : note;
      return finish({ outcome: 'needs_you', note: told, url: browser.current().url(), ats: null, pages: 0, closeTab }, 'needs_you', told);
    }
    if (reach.signedIn) lessons.signInWorked(site, reach.signedIn.by);
    if (reach.fellBack && firstUrl !== postingUrl) lessons.update(site, { postingFirst: true });
    if (sending) return await sendApproved({ browser, item, finish, gate });

    // AI drafts (config.drafts, on by default) answer open questions; you
    // read and edit them with everything else before it's sent.
    const all = await browser.fillAll({ resumeId, drafts: drafts ?? config.drafts !== false, assist, paused, gate,
      typed: lessons.typedNeeded(site), onTyped: (labels) => lessons.typedWorked(site, labels) });
    const fill = combine(all.pages, all.stop);
    const url = browser.current().url();
    if (all.stop !== 'final') {
      // A page that wouldn't move on because of fields it marked wrong:
      // those fields are the questions, with what the page said.
      const flagged = all.stop === 'stuck' && all.fields?.length;
      // A flagged field the extension also left open keeps what it offered.
      const openAs = (f) => (all.open || []).find((o) => clean(o.label || o.name || '') === clean(f.label)) || f;
      // Every marked box shows an answer: nothing is missing, the site just
      // doesn't take it. Said so, instead of asking for an answer it has.
      const held = flagged && all.fields.every((f) => f.held);
      let questions = [];
      if (all.stop === 'needs_you') questions = openQuestions(all.open);
      else if (flagged) questions = openQuestions(all.fields.map(openAs)).map((q) => ({ ...q, required: true }));
      // Why each was left (the extension's reason): "Not in your profile",
      // or "Not in this list: choose one of its options" when the site's
      // list didn't take your wording.
      const why = (q) => clean((all.open || []).find((f) => questionOf(f) === splitLabel(q.label))?.reason || '');
      const uploads = (flagged ? all.fields.map(openAs) : all.open || []).filter(isUpload);
      const uploadNote = uploads.length
        ? 'Check the attachment and try again. ' + uploads.map((f) => [uploadLabel(f), f.reason || f.error].filter(Boolean).join(' — ')).join('; ')
        : '';
      const stopNote = () => {
        if (uploadNote && !questions.length) return uploadNote;
        if (all.stop === 'needs_you')
          return `${questions.length} question${questions.length === 1 ? '' : 's'} need you: ${questions.map((q) => (why(q) ? `${q.label} (${why(q)})` : q.label)).join('; ')}`.slice(0, 1000);
        if (held)
          return `The site didn't take ${all.fields.length === 1 ? 'an answer' : 'answers'} that ${all.fields.length === 1 ? 'is' : 'are'} already in the form, even typed again with real key presses: ${all.fields.map((f) => `"${f.label}"${f.error ? ` (it says: ${f.error})` : ''}`).join('; ')}. It may want another wording: give a different answer below and send it back${browser.headless ? '' : ', or correct it in the agent’s window'}.`.slice(0, 1000);
        if (flagged)
          return `The page wouldn't go on: it marked ${all.fields.map((f) => `"${f.label}"${f.error ? ` (${f.error})` : ''}`).join('; ')}. Answer below, or fix it in your profile, then send it back.`.slice(0, 1000);
        return (STOPS[all.stop] || (() => all.stop))(all);
      };
      const note = stopNote();
      if (all.stop !== 'needs_you') lessons.problem(site, note);
      // What the stuck-page helper made of it, when it gave up.
      const said = all.helper ? ` The AI helper: ${clean(all.helper).slice(0, 200)}` : '';
      if (questions.length)
        await browser.rememberQuestions(item, all.pages, resumeId, flagged
          ? { marked: all.fields.map((f) => ({ id: f.id || '', label: f.label })), tried: all.tried, helper: all.helper } : {}).catch(() => {});
      const told = (uploadNote && questions.length ? uploadNote + '. ' + note + said : note + said).slice(0, 1000);
      return finish({ outcome: 'needs_you', note: told, questions, url, ats: fill?.ats || null, pages: all.pages.length }, 'needs_you', told, questions);
    }

    // Every page filled, on the one with Submit: the whole application goes
    // to the Queue page for your approval. Nothing is pressed.
    const common = { url, ats: fill.ats && fill.ats !== 'generic' ? fill.ats : null, pages: fill.pages };
    const items = all.pages.flatMap((p) => p.items || []);
    const resumeUsed = all.pages.find((p) => p.resume)?.resume || null;
    const built = await browser.summarize({ items, resume: resumeUsed, pages: all.pages.length });
    if (!built?.ok || !built.summary) {
      const note = `Filled, but the application couldn't be put together for your approval: ${built?.message || 'no answer from the extension'}. Send it back to the agent to try again.`;
      return finish({ ...common, outcome: 'needs_you', note }, 'needs_you', note);
    }
    let saved;
    try {
      saved = await portal.putSummary(item.id, built.summary);
    } catch (err) {
      const note = `Filled, but the job board didn't take the application for your approval: ${clean(err.message).slice(0, 200)}`;
      return finish({ ...common, outcome: 'needs_you', note }, 'needs_you', note);
    }
    const waiting = saved?.status === 'prepared';
    const note = waiting
      ? 'Filled. The whole application waits for your approval on the Queue page: read it, change any answer, then press Submit there.'
      : 'Filled, but some required questions are still empty: answer them on the Queue page.';
    return finish({ ...common, outcome: waiting ? 'awaiting_approval' : 'needs_you', note });
  } catch (err) {
    log('item error', item.id, err?.stack || err);
    const note = `The agent hit an error: ${clean(err?.message).slice(0, 300)}`;
    const told = sending ? `Not sent. ${note}` : note;
    let url = '';
    try {
      url = browser.current().url();
    } catch {}
    return finish({ outcome: 'error', note: told, url }, 'needs_you', told);
  } finally {
    await browser.allowAccounts([]).catch(() => {});
  }
}

// The application you approved, sent: page by page, the extension types
// exactly what you approved and checks every field (a new required
// question, a changed form, a CAPTCHA: it stops, nothing sent); Next
// between pages, and Submit on the last one, are pressed only after that.
async function sendApproved({ browser, item, finish, gate = null }) {
  const stop = (why, problems = []) => {
    const which = problems.map((p) => `"${clean(p.label).slice(0, 60)}"${p.error ? ` (${clean(p.error).slice(0, 80)})` : ''}`).slice(0, 4);
    const note = `Not sent: ${clean(why).slice(0, 300)}${which.length ? ` ${which.join('; ')}.` : ''} Check it and approve it again, or apply yourself.`.slice(0, 1000);
    return finish({ outcome: 'needs_you', note, url: browser.current().url() }, 'needs_you', note);
  };
  for (let n = 0; n < 12; n++) {
    // A step with nothing to fill (Workday's Review) was a step in the fill
    // too: moved past, or the last one.
    if (n > 0 && !(await browser.probe(3000))) {
      const empty = await browser.approvedEmptyStep(item.id, n);
      if (!empty) return stop('A step is missing or no longer matches the approved application.');
      if (empty.final) {
        const control = await browser.nextButton();
        if (control && !control.submit) return stop('Another step appeared after the approved review.');
        return submitNow(true);
      }
      const next = await browser.nextOrNavigate();
      if (next?.stop) return stop(STOPS[next.stop]());
      if (next?.advanced) continue;
      if (next && !next.submit) {
        const moved = await browser.advance(next);
        if (moved.stop) return stop(STOPS[moved.stop]?.(moved) || moved.stop);
        continue;
      }
      return stop('The application ended before all approved steps were checked.');
    }
    const r = await browser.checkApproved({ itemId: item.id, page: n });
    if (!r?.ok) return stop(r?.message || 'the form isn’t what you approved any more.', r?.problems || []);
    if (r.final) return submitNow();
    const next = await browser.nextOrNavigate();
    if (next?.stop) return stop(STOPS[next.stop]());
    if (next?.advanced) continue;
    if (!next || next.submit) return stop(`couldn't find how to go on from step ${n + 1}.`);
    let moved = await browser.advance(next);
    // The page marked boxes that hold what you approved: typed again, checked
    // against your approval again, and Next pressed once more.
    if (moved.stop === 'stuck' && moved.fields?.length) moved = (await browser.retypeApproved({ itemId: item.id, page: n, marked: moved.fields })) || moved;
    if (moved.stop === 'changed') return stop(moved.message || 'the form isn’t what you approved any more.', moved.problems);
    // A sign-in or an emailed code part-way: through it, and the next step is
    // checked against your approval like any other.
    if (moved.stop === 'account_mid_way' && gate) {
      const through = await gate();
      if (through?.state === 'done') {
        await browser.steady();
        continue;
      }
      if (through?.why) moved = { ...moved, why: through.why };
    }
    if (moved.stop) return stop(STOPS[moved.stop]?.(moved) || moved.stop);
  }
  return stop('more steps than the application you approved.');

  async function submitNow(reviewOnly = false) {
    const s = await browser.submit({ reviewOnly });
    const url = browser.current().url();
    if (s.confirmed) return finish({ outcome: 'submitted', note: `Sent and confirmed (${s.how}).`, url }, 'submitted', `Sent the application you approved; the site confirmed it (${s.how}).`);
    const note = `Submit ${s.pressed ? 'was pressed' : 'was not pressed'}, but ${s.why} ${(browser.headless ?? browser.config?.headless) ? 'Check your email or the employer’s site to see whether it went through, and finish it there yourself.' : 'Check the agent’s window and finish it yourself.'}`;
    return finish({ outcome: 'needs_you', note, url }, 'needs_you', note);
  }
}

// One line per result, for Claude and the log: few tokens.
export function line(r) {
  const q = r.questions?.length ? ` [${r.questions.map((x) => x.label).join('; ')}]` : '';
  const t = r.tailored ? ` (${r.tailored})` : '';
  return `${r.itemId} ${r.company}: ${r.title} — ${r.outcome}${r.score != null ? ` (score ${r.score})` : ''}${r.pages ? `, ${r.pages}p` : ''}: ${r.note}${q}${t}`.slice(0, 600);
}
