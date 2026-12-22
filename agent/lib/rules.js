// Pure helpers for the apply agent: no browser, no network.
//
// The agent never decides to submit by itself (owner's call, 2026-12-10):
// every application it fills goes to the Queue page for the user's
// approval, and only the one they approved is sent (pipeline.js).

// Words on a page that mean a person has to act.
const CAPTCHA = /recaptcha|hcaptcha|turnstile|captcha|are you a robot|verify you are human/i;

// Workday sometimes serves a security interstitial instead of the posting.
export function securityCheck(text) {
  return /^\s*security check(?:\s*$|\s+(?:support id\s*:|verify\b|please\b|checking\b))/i.test(String(text || ''));
}

const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// The control on a posting that opens its application.
export const APPLY_TEXT =
  /^(apply|apply now|apply for (this )?(job|position|role|opportunity)|apply to (this )?(job|position|role)|apply online|apply manually|i'?m interested|start (your |my )?application|begin (your )?application|continue to (the )?application)$/i;

// Whether a control's visible text and its aria-label name an Apply. A label
// may add the job's title ("Apply to Data Scientist"); a label that names a
// different action ("SAVE" labelled "Apply to job") is never an Apply.
export function applyControl(text, label = '') {
  const t = tidy(text);
  const l = tidy(label);
  if (!t) return APPLY_TEXT.test(l);
  if (!l || l.toLowerCase() === t.toLowerCase()) return APPLY_TEXT.test(t);
  return APPLY_TEXT.test(t) && /^apply (?:to|for|now)\b/i.test(l) &&
    !/\b(?:submit|send|save|sign ?(?:in|up)|log ?in|withdraw|delete|share|refer)\b|\b(?:with|using|via) (?:linkedin|indeed|google|apple|facebook|seek|xing)\b/i.test(l);
}

// Job boards that list other employers' jobs. A form on their own pages (a
// profile, "upload your resume") is never the application: the agent only
// follows their Apply link to the employer.
const AGGREGATORS = /(^|\.)builtin\.com$/i;
export function aggregator(url) {
  try {
    return AGGREGATORS.test(new URL(url).hostname.replace(/\.$/, ''));
  } catch {
    return false;
  }
}

// Outside accounts the agent never signs in with, by the name people know.
const PROVIDERS = [
  [/(^|\.)(apple\.com|icloud\.com)$/i, 'Apple ID'],
  [/(^|\.)google\.com$/i, 'Google account'],
  [/(^|\.)(microsoftonline\.com|live\.com|outlook\.com)$/i, 'Microsoft account'],
  [/(^|\.)linkedin\.com$/i, 'LinkedIn account'],
  [/(^|\.)facebook\.com$/i, 'Facebook account'],
  [/(^|\.)github\.com$/i, 'GitHub account'],
  [/(^|\.)amazon\.com$/i, 'Amazon account'],
  [/(^|\.)yahoo\.com$/i, 'Yahoo account'],
];
export function identityProvider(url) {
  let host = '';
  try {
    host = new URL(url).hostname.replace(/\.$/, '');
  } catch {
    return '';
  }
  return PROVIDERS.find(([re]) => re.test(host))?.[1] || '';
}

// A bot check shown instead of the page (Cloudflare, DataDome, AWS WAF). Only
// a near-empty page counts, so an invisible widget on a real form never does.
// The agent never solves or works around one.
const WALL_TEXT = /please complete (?:a|the) security check|verify (?:that )?you are (?:a )?human|checking (?:if the site connection is secure|your browser)|are you a robot|confirm (?:that )?you(?:'re| are) (?:a )?human|press (?:&|and) hold/i;
export function botWall({ title = '', text = '', frames = [] } = {}) {
  if (frames.some((u) => /^https:\/\/[^/]*captcha-delivery\.com\/captcha/i.test(String(u)))) return true;
  const body = tidy(text);
  if (body.length >= 600) return false;
  if (/^\s*(?:just a moment|attention required|one more step)\b/i.test(title)) return true;
  if (frames.some((u) => /^https:\/\/(?:challenges\.cloudflare\.com\/|[^/]+\/cdn-cgi\/challenge-platform\/)/i.test(String(u)))) return true;
  return WALL_TEXT.test(body);
}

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
