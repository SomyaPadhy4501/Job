// Pure helpers for the apply agent: no browser, no network.
//
// The agent never decides to submit by itself (owner's call, 2026-12-10):
// every application it fills goes to the Queue page for the user's
// approval, and only the one they approved is sent (pipeline.js).

// Words on a page that mean a person has to act.
const CAPTCHA = /recaptcha|hcaptcha|turnstile|captcha|are you a robot|verify you are human/i;

export function looksLikeCaptcha(text) {
  return CAPTCHA.test(String(text || ''));
}

// The URL of the application form for a posting link.
export function applicationUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const parts = u.pathname.split('/').filter(Boolean);
  if (u.hostname === 'jobs.lever.co' || u.hostname === 'jobs.eu.lever.co') {
    if (parts.length === 2) u.pathname = '/' + parts.join('/') + '/apply';
  } else if (u.hostname === 'jobs.ashbyhq.com') {
    if (parts.length === 2) u.pathname = '/' + parts.join('/') + '/application';
  } else if (/(^|\.)(myworkdayjobs|myworkdaysite)\.com$/.test(u.hostname)) {
    // A posting (/…/job/<place>/<title>_<req>) → its manual application,
    // which starts with Workday's sign-in or create-account step.
    const applying = parts.some((p) => /^(apply|applyManually|autofillWithResume|useMyLastApplication)$/i.test(p));
    if (parts.includes('job') && !applying) u.pathname = '/' + parts.join('/') + '/apply/applyManually';
  } else if (u.hostname === 'apply.workable.com') {
    if (parts.length === 3 && parts[1] === 'j') u.pathname = '/' + parts.join('/') + '/apply/';
  } else if (u.hostname === 'jobs.jobvite.com') {
    if (parts.length === 3 && parts[1] === 'job') u.pathname = '/' + parts.join('/') + '/apply';
  } else if (/\.oraclecloud\.com$/.test(u.hostname) && /\/job\/\d+\/?$/.test(u.pathname)) {
    // Oracle Recruiting: the application starts with your email and an emailed code.
    u.pathname = u.pathname.replace(/\/$/, '') + '/apply/email';
  } else if (/(^|\.)pinpointhq\.com$/.test(u.hostname) && /^\/postings\/[^/]+\/?$/.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\/$/, '') + '/applications/new';
  } else if (/(^|\.)recruitee\.com$/.test(u.hostname) && /^\/o\/[^/]+\/?$/.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\/$/, '') + '/c/new';
  } else if (/(^|\.)teamtailor\.com$/.test(u.hostname) && /^\/jobs\/[^/]+\/?$/.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\/$/, '') + '/applications/new';
  } else if (/(^|\.)breezy\.hr$/.test(u.hostname) && /^\/p\/[^/]+\/?$/.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\/$/, '') + '/apply';
  }
  return u.toString();
}

export function atsOf(url) {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {}
  if (/(^|\.)greenhouse\.io$/.test(host)) return 'greenhouse';
  if (/(^|\.)lever\.co$/.test(host)) return 'lever';
  if (host === 'jobs.ashbyhq.com') return 'ashby';
  if (/myworkdayjobs\.com$|myworkdaysite\.com$|myworkday\.com$/.test(host)) return 'workday';
  if (/(^|\.)smartrecruiters\.com$/.test(host)) return 'smartrecruiters';
  if (/(^|\.)icims\.com$/.test(host)) return 'icims';
  if (host === 'apply.workable.com') return 'workable';
  if (/\.oraclecloud\.com$/.test(host)) return 'oracle';
  return 'generic';
}
