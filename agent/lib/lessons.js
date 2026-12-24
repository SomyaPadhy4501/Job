// What the agent learned on each job site, so it doesn't make the same
// mistake twice (kept in lessons.json, HOME). Keyed by the application's
// host, e.g. hpe.wd5.myworkdayjobs.com: every job at that company shares it.
//
// - A sign-in that failed is not tried again the same way, on this job or
//   any other at that company, until you answer the agent's form on the
//   Queue page (a fresh try with your saved login, or you sign in yourself).
//   Repeating a wrong password also gets accounts locked. Trouble on the
//   board's side (the extension couldn't reach it, and the site said
//   nothing), the extension's 10-minute brake, and a site that only wants
//   the email verified are not failed sign-ins: no password was refused, so
//   they hold nothing back (noLockout).
// - A direct application link that showed no form: next time it starts from
//   the posting.
// - The last problem the site showed is kept, so the next note can say it.
// - Questions whose box noticed your answer only when it was typed with real
//   key presses (`typed`): typed that way at once next time.
// - A site that shows a security check to a browser without a window
//   (`window`): opened in a window from the start.
//
// Your answers to the form come back in the queue item's note as a tag the
// web page writes, `[form: signin=self]` (see parseReply).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const KEEP = 300; // the most sites remembered

export function hostOf(u) {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return '';
  }
}

// The extension's own words when the board, not the job site, failed it
// (extension/autofill-api.js `request`): a timeout, no connection, a key the
// board turned off.
const BOARD_TROUBLE = /job board took too long to answer|could not reach the job board|job board turned this connection off/i;

// A sign-in that stopped because of the board, with nothing from the site:
// it's no sign the login is wrong, and trying again can't lock an account.
export function boardTrouble({ why = '', pageSays = '' } = {}) {
  return !clean(pageSays) && BOARD_TROUBLE.test(clean(why));
}

// The extension's brake (extension/autofill-api.js: a few sign-ins per company
// in 10 minutes, then it hands out no password): it refused before the site
// saw a password, so it says nothing about the login and wears off by itself.
const BRAKE = /stopped signing in here after several tries in 10 minutes|too many sign-in attempts here/i;
// The site wants the account's email verified first: the password worked (the
// extension doesn't mark it failed either), so trying again can't lock it.
const VERIFY = /verify your (account|email)|an email has been sent to you|needs its email verified|confirm your email/i;

// A stopped sign-in that is no sign of a wrong password: the board failed it,
// the brake held it, or the site only wants the email verified. Not kept as a
// failed login, so "Try again" after you verified goes straight on.
export function noLockout({ why = '', pageSays = '' } = {}) {
  const said = `${clean(why)} ${clean(pageSays)}`;
  return boardTrouble({ why, pageSays }) || BRAKE.test(clean(why)) || VERIFY.test(said);
}

// Your answer to the agent's form, from the queue item's note.
//   signin: 'self' (you sign in in the agent's window; it waits for you)
//         | 'retry' (try the saved job-site login again: you fixed it)
export function parseReply(note) {
  const m = /\[form:([^\]]*)\]/i.exec(String(note || ''));
  if (!m) return null;
  const out = { signin: '' };
  for (const part of m[1].split(';')) {
    const [k, v] = part.split('=').map((s) => clean(s).toLowerCase());
    if (k === 'signin' && (v === 'self' || v === 'retry')) out.signin = v;
  }
  return out;
}

export class Lessons {
  constructor(home, now = () => Date.now()) {
    this.file = home ? join(home, 'lessons.json') : '';
    this.home = home;
    this.now = now;
    this.all = {};
    if (this.file) {
      try {
        this.all = JSON.parse(readFileSync(this.file, 'utf8')) || {};
      } catch {
        this.all = {};
      }
    }
  }

  get(host) {
    return this.all[String(host || '').toLowerCase()] || null;
  }

  update(host, change) {
    host = String(host || '').toLowerCase();
    if (!host) return null;
    const next = { ...(this.all[host] || {}), ...change, at: new Date(this.now()).toISOString() };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    this.all[host] = next;
    this.save();
    return next;
  }

  save() {
    if (!this.file) return;
    const kept = Object.entries(this.all)
      .sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)))
      .slice(0, KEEP);
    this.all = Object.fromEntries(kept);
    mkdirSync(this.home, { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.all, null, 1));
  }

  // How to treat a sign-in step on `host` for an item with this reply:
  //   'try'  : let the extension sign in or create the account
  //   'self' : you sign in yourself; wait for you, the extension stays out
  //   'hold' : it failed here before and you haven't said what to do: ask
  signInPlan(host, reply) {
    if (reply?.signin === 'self') return 'self';
    if (reply?.signin === 'retry') return 'try';
    const s = this.get(host)?.signIn;
    // A hold kept by an older agent for something that wasn't a refused
    // password (board trouble, the 10-minute brake, a verify-your-email step)
    // is let go too.
    return s?.ok === false && !noLockout(s) ? 'hold' : 'try';
  }

  // Not kept when it was no refused password (noLockout): the next job tries
  // the sign-in again. A real failure kept earlier stays as it was.
  signInFailed(host, { why, pageSays }) {
    if (noLockout({ why, pageSays })) return this.get(host);
    return this.update(host, {
      signIn: { ok: false, why: clean(why).slice(0, 200), pageSays: clean(pageSays).slice(0, 300), at: new Date(this.now()).toISOString() },
    });
  }

  signInWorked(host, how) {
    return this.update(host, { signIn: { ok: true, how, at: new Date(this.now()).toISOString() } });
  }

  // The direct application link showed no form here; the posting did.
  postingFirst(host) {
    return !!this.get(host)?.postingFirst;
  }

  // Labels only, never answers.
  typedNeeded(host) {
    const list = this.get(host)?.typed;
    return Array.isArray(list) ? list.filter((l) => typeof l === 'string') : [];
  }
  typedWorked(host, labels = []) {
    const add = labels.map((l) => clean(l).slice(0, 200)).filter(Boolean);
    if (!add.length) return this.get(host);
    return this.update(host, { typed: [...new Set([...this.typedNeeded(host), ...add])].slice(-30) });
  }

  problem(host, text) {
    return this.update(host, { lastProblem: clean(text).slice(0, 300) });
  }
}

// The note for a sign-in that is held back because it failed before.
export function heldNote(host, lesson) {
  const when = lesson?.signIn?.at ? new Date(lesson.signIn.at).toISOString().slice(0, 10) : 'before';
  const said = lesson?.signIn?.pageSays ? ` The site said: "${lesson.signIn.pageSays}".` : '';
  return `Sign-in needed: signing in on ${host} failed on ${when}${said} I didn't try the same login again. Tell me in the form what to do.`;
}
