// What the agent learned on each job site, so it doesn't make the same
// mistake twice (kept in lessons.json, HOME). Keyed by the application's
// host, e.g. hpe.wd5.myworkdayjobs.com: every job at that company shares it.
//
// - A sign-in that failed is not tried again the same way, on this job or
//   any other at that company, until you answer the agent's form on the
//   Queue page (a fresh try with your saved login, or you sign in yourself).
//   Repeating a wrong password also gets accounts locked.
// - A direct application link that showed no form: next time it starts from
//   the posting.
// - The last problem the site showed is kept, so the next note can say it.
//
// Your answers to the form come back in the queue item's note as a tag the
// web page writes, `[form: signin=self; submit=yes]` (see parseReply).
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

// Your answer to the agent's form, from the queue item's note.
//   signin: 'self' (you sign in in the agent's window; it waits for you)
//         | 'retry' (try the saved job-site login again: you fixed it)
//   submit: true when you asked it to submit once everything is filled
export function parseReply(note) {
  const m = /\[form:([^\]]*)\]/i.exec(String(note || ''));
  if (!m) return null;
  const out = { signin: '', submit: false };
  for (const part of m[1].split(';')) {
    const [k, v] = part.split('=').map((s) => clean(s).toLowerCase());
    if (k === 'signin' && (v === 'self' || v === 'retry')) out.signin = v;
    if (k === 'submit') out.submit = v === 'yes';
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
    return this.get(host)?.signIn?.ok === false ? 'hold' : 'try';
  }

  signInFailed(host, { why, pageSays }) {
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
