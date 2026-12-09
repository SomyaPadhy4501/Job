// When the agent may press Submit by itself. Pure: no browser, no network.
//
// The owner's rule (2026-12-09): submit automatically only applications that
// are a full match with nothing for a person to look at. Every check below
// must pass; any one failing means the application is left filled in its tab
// for the user (`prepared`, or `needs_you` when something is missing).
// In dry-run mode the same decision is made and reported as "would submit".
// The fit is the server's resume match (precomputed, no tokens); Claude's own
// read of each job was dropped at the owner's request.

// Field kinds a person must decide, even when the extension filled them.
const PERSONAL_KINDS = new Set(['protected', 'manual', 'question', 'skills']);
// Words on a page that mean a person has to act.
const CAPTCHA = /recaptcha|hcaptcha|turnstile|captcha|are you a robot|verify you are human/i;

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/**
 * @param {object} a
 * @param {object} a.config      loadConfig() result
 * @param {object} a.item        queue item ({ id, status, jobId })
 * @param {object} a.match       GET /api/agent/jobs/{id}/match body
 * @param {object} a.fill        the extension's agentFill report (every page's fields, `pages` filled)
 * @param {object} a.page        controller's look at the page: { ats, captcha, submitButtons, steps, passwordFields }
 * @param {number} a.submitsLeft from GET /api/agent/queue
 * @param {number} a.submittedThisRun
 * @param {boolean} a.approved   you asked for this one to be submitted, in the
 *   agent's form on the Queue page (2026-12-09). It waives only the calls that
 *   are yours to make: the resume score, fit warnings and the answers only you
 *   decide (you gave them). Every safety check still holds: a CAPTCHA, an
 *   empty required field, an AI-written answer, one submit button, the
 *   application system, the daily cap. It also stands in for mode "submit".
 * @returns {{ submit: boolean, mode: string, reasons: string[], next: 'submit'|'prepared'|'needs_you' }}
 */
export function decide({ config, item, match, fill, page, submitsLeft, submittedThisRun = 0, approved = false }) {
  const reasons = []; // why not
  const missing = []; // why it needs the user (not only a review)

  // The queue item.
  if (!item) reasons.push('Not in the apply queue.');
  else if (!['queued', 'prepared', 'needs_you'].includes(item.status)) reasons.push(`Queue status is ${item.status}.`);

  // The job and the server's fit checks.
  if (!match) reasons.push('No resume match from the server.');
  else {
    if (item && match.job?.id != null && item.jobId != null && Number(match.job.id) !== Number(item.jobId))
      reasons.push('The match is for another job.');
    if (match.job?.titleOnly && !approved) reasons.push('The posting has no description: scored on its title only.');
    for (const c of match.checks || []) {
      if (c.status === 'block') reasons.push(`Fit check: ${clean(c.text)}`);
      else if (c.status === 'warn' && !approved && !(config.allowWarnings || []).includes(c.kind)) reasons.push(`Fit warning: ${clean(c.text)}`);
    }
    const best = (match.resumes || [])[0];
    if (!best?.readable) reasons.push('No readable resume to score.');
    else if (best.score < config.minScore && !approved) reasons.push(`Resume score ${best.score} is under ${config.minScore}.`);
    if (match.pick?.weak && !approved) reasons.push('Even the best resume is a weak match.');
    if (fill?.resumeId && match.pick?.resumeId && fill.resumeId !== match.pick.resumeId)
      reasons.push('The resume attached is not the one the match picked.');
  }


  // The page.
  const ats = page?.ats || fill?.ats || 'generic';
  const systems = config.submitAts || [];
  if (!systems.includes('*') && !systems.includes(ats)) reasons.push(`Auto-submit is only for ${systems.join(', ')}; this is ${ats}.`);
  if (page?.captcha) missing.push('The page shows a CAPTCHA: you complete it.');
  if (page?.passwordFields) missing.push('The page asks for a password or an account.');
  // A multi-page form counts only when the agent went through every page
  // itself (fill.pages) and stopped on the one with Submit.
  if ((page?.steps || 1) > 1 && !(fill?.pages >= 1 && fill?.complete)) reasons.push('A multi-step application the agent did not finish: review each step.');
  if (page && page.submitButtons !== 1) reasons.push(`Found ${page.submitButtons || 0} submit buttons, not exactly one.`);

  // The fill.
  if (!fill?.ok) missing.push(`The fill didn't run: ${fill?.message || fill?.error || 'no report'}.`);
  else {
    const fields = fill.fields || [];
    if (!fields.length) missing.push('No form fields were found.');
    const resume = fields.find((f) => f.kind === 'resume');
    if (!resume) reasons.push('No resume upload on the form.');
    else if (resume.blank) missing.push('The resume is not attached.');
    for (const f of fields) {
      const name = f.label || f.name || f.id || 'a field';
      if (f.drafted || f.group === 'AI drafts') reasons.push(`AI wrote the answer to "${name}".`);
      else if (f.group === 'Needs you') {
        if (f.required) missing.push(`"${name}": ${f.reason || 'needs you'}.`);
        else reasons.push(`"${name}" is left for you: ${f.reason || 'needs you'}.`);
      } else if (f.required && f.blank) missing.push(`"${name}" is required and empty.`);
      else if (f.group === 'Filled' && PERSONAL_KINDS.has(f.kind) && !approved) reasons.push(`"${name}" is for you to decide.`);
      if (f.kind === 'coverLetter' && f.required && f.blank) missing.push('A cover letter is required.');
    }
  }

  // Limits.
  if (!(submitsLeft > 0)) reasons.push('No submissions left today (server cap).');
  if (submittedThisRun >= config.maxSubmitsPerRun) reasons.push(`This run already submitted ${submittedThisRun} (maxSubmitsPerRun).`);

  const all = [...missing, ...reasons];
  const ok = all.length === 0;
  return {
    submit: ok && (config.mode === 'submit' || approved),
    wouldSubmit: ok,
    mode: config.mode,
    reasons: all,
    next: ok ? (config.mode === 'submit' || approved ? 'submit' : 'prepared') : missing.length ? 'needs_you' : 'prepared',
  };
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
