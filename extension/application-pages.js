'use strict';

// Shared by the isolated capture script and the worker. URL checks are also
// repeated after asynchronous operations because ATS navigation can be in-place.
(function (root) {
  function ats(host) {
    if (/(?:^|\.)(?:myworkdayjobs|myworkdaysite)\.com$/.test(host)) return 'workday';
    return (
      {
        'boards.greenhouse.io': 'greenhouse',
        'job-boards.greenhouse.io': 'greenhouse',
        // EU data residency boards (StubHub and others): same forms, same mail.
        'boards.eu.greenhouse.io': 'greenhouse',
        'job-boards.eu.greenhouse.io': 'greenhouse',
        'jobs.lever.co': 'lever',
        'jobs.eu.lever.co': 'lever',
        'jobs.ashbyhq.com': 'ashby',
      }[host] || ''
    );
  }
  function privatePage(href) {
    const url = new URL(href);
    if (
      /(?:^|\/)(?:apply|application|applications|userHome|candidateHome|login|signin)(?:\/|$)/i.test(
        url.pathname
      )
    )
      return true;
    const site = ats(url.hostname);
    if (site === 'workday') return /\/job\/|candidate|apply|register/i.test(url.pathname);
    if (site) return url.pathname.split('/').filter(Boolean).length > 1 || url.searchParams.has('gh_jid');
    return false;
  }
  // On supported ATS boards only public listing responses can cross from
  // page world to capture. This also covers prefetches before an SPA changes URL.
  function publicResponse(href, response) {
    if (privatePage(href)) return false;
    const page = new URL(href),
      site = ats(page.hostname);
    if (!site) return true;
    const url = new URL(response, page);
    if (url.origin !== page.origin) return false;
    if (site === 'workday') return /^\/wday\/cxs\/[^/]+\/[^/]+\/jobs$/.test(url.pathname);
    if (site === 'ashby') return ['ApiJobBoard', 'ApiJobBoardWithTeams'].includes(url.searchParams.get('op'));
    return /^\/(?:v0\/postings\/[^/]+|v1\/boards\/[^/]+\/jobs)$/.test(url.pathname);
  }
  // The Workday company a page belongs to: the host's first label on
  // myworkdayjobs.com ("nvidia" in nvidia.wd5.myworkdayjobs.com), the path on
  // myworkdaysite.com (wd1.myworkdaysite.com/en-US/recruiting/<tenant>/...).
  function workdayTenant(href) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return '';
    }
    if (/(?:^|\.)myworkdayjobs\.com$/.test(url.hostname)) return url.hostname.split('.')[0].toLowerCase();
    if (/(?:^|\.)myworkdaysite\.com$/.test(url.hostname)) {
      const m = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?recruiting\/([^/]+)/i.exec(url.pathname);
      return m ? m[1].toLowerCase() : '';
    }
    return '';
  }
  // The Greenhouse job board a page belongs to: the first path segment on
  // (job-)boards.greenhouse.io/<board>/jobs/..., or `for` on the embedded form
  // (job-boards.greenhouse.io/embed/job_app?for=<board>). Codes are matched to
  // the company with it, since every Greenhouse company mails from one address.
  function greenhouseBoard(href) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return '';
    }
    if (ats(url.hostname) !== 'greenhouse') return '';
    const first = url.pathname.split('/').filter(Boolean)[0] || '';
    const board = (first === 'embed' || !first ? url.searchParams.get('for') || '' : first).toLowerCase();
    return /^[a-z0-9_-]{1,64}$/.test(board) ? board : '';
  }
  // ─── Application systems, for autofill, sign-in and emailed codes ───────
  // Not used by listing capture (see `ats` above). Each system: the hosts its
  // application pages live on, and the domains its emails come from. A code
  // or link from Gmail is used on a page only when the email came from the
  // page's own system, or from the employer's own domain.
  const SYSTEMS = {
    workday: { hosts: ['myworkdayjobs.com', 'myworkdaysite.com', 'myworkday.com'], mail: ['myworkday.com'] },
    greenhouse: { hosts: ['greenhouse.io'], mail: ['greenhouse.io', 'greenhouse-mail.io'] },
    lever: { hosts: ['lever.co'], mail: ['lever.co'] },
    ashby: { hosts: ['ashbyhq.com'], mail: ['ashbyhq.com'] },
    icims: { hosts: ['icims.com'], mail: ['icims.com'] },
    smartrecruiters: { hosts: ['smartrecruiters.com'], mail: ['smartrecruiters.com'] },
    taleo: { hosts: ['taleo.net'], mail: ['taleo.net', 'oracle.com'] },
    oracle: { hosts: ['oraclecloud.com'], mail: ['oraclecloud.com', 'oracle.com'] },
    successfactors: {
      hosts: ['successfactors.com', 'successfactors.eu', 'sapsf.com', 'sapsf.eu', 'sapsf.cn'],
      mail: ['successfactors.com', 'successfactors.eu', 'sapsf.com', 'sap.com'],
    },
    jobvite: { hosts: ['jobvite.com'], mail: ['jobvite.com'] },
    workable: { hosts: ['workable.com'], mail: ['workable.com', 'workablemail.com'] },
    bamboohr: { hosts: ['bamboohr.com'], mail: ['bamboohr.com'] },
    breezy: { hosts: ['breezy.hr'], mail: ['breezy.hr'] },
    jazzhr: { hosts: ['applytojob.com', 'jazzhr.com'], mail: ['applytojob.com', 'jazzhr.com'] },
    recruitee: { hosts: ['recruitee.com'], mail: ['recruitee.com'] },
    teamtailor: { hosts: ['teamtailor.com'], mail: ['teamtailor.com', 'teamtailor-mail.com'] },
    personio: { hosts: ['personio.de', 'personio.com'], mail: ['personio.de', 'personio.com'] },
    rippling: { hosts: ['rippling.com', 'rippling-ats.com'], mail: ['rippling.com'] },
    eightfold: { hosts: ['eightfold.ai'], mail: ['eightfold.ai'] },
    avature: { hosts: ['avature.net'], mail: ['avature.net'] },
    phenom: { hosts: ['phenompeople.com'], mail: ['phenompeople.com', 'phenom.com'] },
    paylocity: { hosts: ['paylocity.com'], mail: ['paylocity.com'] },
    ukg: { hosts: ['ultipro.com', 'ukg.net', 'ukg.com'], mail: ['ultipro.com', 'ukg.com', 'ukg.net'] },
    adp: { hosts: ['adp.com'], mail: ['adp.com'] },
    dayforce: { hosts: ['dayforcehcm.com'], mail: ['dayforcehcm.com', 'ceridian.com', 'dayforce.com'] },
    cornerstone: { hosts: ['csod.com'], mail: ['csod.com'] },
    paycom: { hosts: ['paycomonline.net', 'paycomonline.com'], mail: ['paycomonline.com', 'paycomonline.net'] },
    gem: { hosts: ['gem.com'], mail: ['gem.com'] },
    wellfound: { hosts: ['wellfound.com'], mail: ['wellfound.com'] },
    dover: { hosts: ['dover.com', 'dover.io'], mail: ['dover.com'] },
    pinpoint: { hosts: ['pinpointhq.com'], mail: ['pinpointhq.com'] },
    comeet: { hosts: ['comeet.com', 'comeet.co'], mail: ['comeet.com', 'comeet.co'] },
    freshteam: { hosts: ['freshteam.com'], mail: ['freshteam.com'] },
    zoho: { hosts: ['zohorecruit.com', 'zohorecruit.eu'], mail: ['zohorecruit.com', 'zohorecruit.eu'] },
    trinet: { hosts: ['trinethire.com'], mail: ['trinethire.com', 'trinet.com'] },
    applicantpro: { hosts: ['applicantpro.com'], mail: ['applicantpro.com'] },
    clearcompany: { hosts: ['clearcompany.com'], mail: ['clearcompany.com'] },
    hirebridge: { hosts: ['hirebridge.com'], mail: ['hirebridge.com'] },
    amazon: { hosts: ['amazon.jobs'], mail: ['amazon.jobs', 'amazon.com'] },
  };
  const within = (host, domain) => host === domain || host.endsWith('.' + domain);
  // The application system a host belongs to, or ''.
  function applySystem(host) {
    const h = String(host || '').toLowerCase();
    for (const [name, s] of Object.entries(SYSTEMS)) if (s.hosts.some((d) => within(h, d))) return name;
    return '';
  }
  // The site's own domain: the last two labels, three under a two-part
  // country suffix (careers.acme.co.uk → acme.co.uk).
  const TWO_PART = /^(?:co|com|org|net|ac|gov|edu|ne|or)\.[a-z]{2}$/;
  function siteDomain(host) {
    const labels = String(host || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
    if (labels.length < 2 || labels.every((l) => /^\d+$/.test(l))) return '';
    const two = labels.slice(-2).join('.');
    return TWO_PART.test(two) && labels.length >= 3 ? labels.slice(-3).join('.') : two;
  }
  // Where this page's emails may come from: its system's mail domains, plus
  // the employer's own domain on a company-hosted page.
  function mailDomains(href) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return [];
    }
    if (url.protocol !== 'https:') return [];
    const system = applySystem(url.hostname);
    if (system) return [...SYSTEMS[system].mail];
    const own = siteDomain(url.hostname);
    return own ? [own] : [];
  }
  // Where an emailed "verify your account" link for this page may point: its
  // system's hosts, or the employer's own domain.
  function linkHosts(href) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return [];
    }
    if (url.protocol !== 'https:') return [];
    const system = applySystem(url.hostname);
    if (system) return [...SYSTEMS[system].hosts];
    const own = siteDomain(url.hostname);
    return own ? [own] : [];
  }
  // Whether a link's host is one of these domains or below one.
  function hostWithin(href, domains) {
    try {
      const h = new URL(href).hostname.toLowerCase();
      return domains.some((d) => within(h, d));
    } catch {
      return false;
    }
  }
  // ─── Job pages, for detection and tailoring (job-page.js, side panel) ───
  // Sites that show other companies' jobs. LinkedIn, Indeed and Glassdoor
  // are never collected from (see extract.js): there the extension only
  // recognises the job from the address, and reads the page when you press
  // Tailor. `posting` says whether an address shows one job.
  const AGGREGATORS = {
    linkedin: {
      hosts: ['linkedin.com'],
      sensitive: true,
      posting: (u) => /^\/jobs\/view\/\d+/.test(u.pathname) || u.searchParams.has('currentJobId'),
    },
    indeed: {
      hosts: ['indeed.com'],
      sensitive: true,
      posting: (u) => /\/(?:m\/)?viewjob/.test(u.pathname) || u.searchParams.has('vjk') || u.searchParams.has('jk'),
    },
    glassdoor: {
      hosts: ['glassdoor.com'],
      sensitive: true,
      posting: (u) => /\/job-listing\//i.test(u.pathname) || u.searchParams.has('jl'),
    },
    handshake: { hosts: ['joinhandshake.com'], posting: (u) => /\/(?:stu\/)?jobs\/\d+/.test(u.pathname) },
    wellfound: { hosts: ['wellfound.com', 'angel.co'], posting: (u) => /\/jobs\/\d+/.test(u.pathname) },
    builtin: {
      hosts: [
        'builtin.com',
        'builtinnyc.com',
        'builtinsf.com',
        'builtinla.com',
        'builtinboston.com',
        'builtinchicago.org',
        'builtinaustin.com',
        'builtinseattle.com',
        'builtincolorado.com',
      ],
      posting: (u) => /^\/job\//.test(u.pathname),
    },
    simplify: { hosts: ['simplify.jobs'], posting: (u) => /^\/p\//.test(u.pathname) },
    jobright: { hosts: ['jobright.ai'], posting: (u) => /^\/jobs\/info\//.test(u.pathname) },
    ycombinator: {
      hosts: ['ycombinator.com', 'workatastartup.com'],
      posting: (u) => /\/companies\/[^/]+\/jobs\/[\w-]+|^\/jobs\/\d+/.test(u.pathname),
    },
    ziprecruiter: { hosts: ['ziprecruiter.com'], posting: (u) => /\/job\//i.test(u.pathname) || u.searchParams.has('jid') },
    dice: { hosts: ['dice.com'], posting: (u) => /^\/job-detail\//.test(u.pathname) },
    hiringcafe: { hosts: ['hiring.cafe'], posting: (u) => /\/viewjob\//.test(u.pathname) },
  };
  function aggregator(host) {
    const h = String(host || '').toLowerCase();
    for (const [name, a] of Object.entries(AGGREGATORS)) if (a.hosts.some((d) => within(h, d))) return name;
    return '';
  }
  // One posting's page and its application page, per system: hints only.
  // The page itself (JSON-LD, the form) decides in job-page.js.
  const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const PAGES = {
    greenhouse: { posting: /\/jobs\/\d+/, apply: /^\/embed\/job_app/ },
    lever: { posting: new RegExp('^/[^/]+/' + UUID + '/?$', 'i'), apply: new RegExp('^/[^/]+/' + UUID + '/apply', 'i') },
    ashby: {
      posting: new RegExp('^/[^/]+/' + UUID + '/?$', 'i'),
      apply: new RegExp('^/[^/]+/' + UUID + '/application', 'i'),
    },
    workday: { posting: /\/job\//, apply: /\/apply(?:\/|$)|\/applyManually|\/autofillWithResume|\/useMyLastApplication/i },
    smartrecruiters: { posting: /^\/[^/]+\/\d{6,}/, apply: /\/oneclick-ui\/|\/apply/ },
    icims: { posting: /\/jobs\/\d+\/[^/]*\/job/, apply: /\/jobs\/\d+\/[^/]*\/(?:login|candidate)|\/jobs\/candidate/ },
    workable: { posting: /\/j\/[0-9a-f]{6,}/i, apply: /\/j\/[0-9a-f]{6,}\/apply/i },
    oracle: { posting: /\/job\/\d+/, apply: /\/apply\// },
    taleo: { posting: /jobdetail\.ftl/i, apply: /jobapply\.ftl|\/flow\.jsf/i },
    successfactors: { posting: /\/job\/|career_job_req_id|jobId=/i, apply: /\/talentcommunity\/apply|\/apply/i },
    jobvite: { posting: /\/job\/[a-z0-9]+/i, apply: /\/apply/i },
    rippling: { posting: new RegExp('/jobs/' + UUID, 'i'), apply: /\/apply/ },
    breezy: { posting: /^\/p\//, apply: /\/apply/ },
    bamboohr: { posting: /\/careers\/\d+/, apply: /\/careers\/\d+\/apply/ },
    recruitee: { posting: /^\/o\//, apply: /\/c\/new/ },
    teamtailor: { posting: /^\/jobs\/\d+/, apply: /\/applications\/new/ },
    pinpoint: { posting: /\/postings\//, apply: /\/applications\/new/ },
    jazzhr: { posting: /^\/apply\/[a-z0-9]+/i, apply: /^\/apply\/[a-z0-9]+/i },
    dover: { posting: /^\/apply\//, apply: /^\/apply\// },
    gem: { posting: /^\/[^/]+\/[a-z0-9-]{6,}/i, apply: /\/apply/ },
    eightfold: { posting: /pid=|\/job\//, apply: /\/apply/ },
    amazon: { posting: /\/jobs\/\d+/, apply: /\/applicant\// },
  };
  // A company's own site: a job id in the query (?gh_jid=, ?ashby_jid=,
  // ?jobId=…) or a path that names one job.
  const JOB_ID_PARAMS = ['gh_jid', 'ashby_jid', 'jobId', 'job_id', 'jobid', 'jid', 'reqId', 'requisitionId'];
  const GENERIC_POSTING = /\/(?:jobs?|careers?|positions?|openings?|vacanc\w*|requisitions?|opportunit\w+)\/(?:[^/?#]*\/)*[^/?#]*\d{3,}|\/job\/[^/?#]+/i;
  const GENERIC_APPLY = /\/(?:apply|application|applications|candidate)(?:\/|$|\?)/i;
  // What an address says about a page, before reading it:
  // {system, aggregator, sensitive, posting, apply, embedParam}.
  function jobPage(href) {
    let u;
    try {
      u = new URL(href);
    } catch {
      return { system: '', aggregator: '', sensitive: false, posting: false, apply: false, embedParam: '' };
    }
    const host = u.hostname.toLowerCase();
    const agg = aggregator(host);
    if (agg) {
      const a = AGGREGATORS[agg];
      return { system: '', aggregator: agg, sensitive: !!a.sensitive, posting: a.posting(u), apply: false, embedParam: '' };
    }
    const system = ats(host) || applySystem(host);
    const p = PAGES[system];
    const embedParam = JOB_ID_PARAMS.find((k) => u.searchParams.has(k)) || '';
    const path = u.pathname + (system === 'taleo' || system === 'successfactors' || system === 'eightfold' ? u.search : '');
    return {
      system,
      aggregator: '',
      sensitive: false,
      posting: p ? p.posting.test(path) : !!embedParam || GENERIC_POSTING.test(u.pathname),
      apply: p ? p.apply.test(path) : GENERIC_APPLY.test(u.pathname),
      embedParam,
    };
  }
  // What a site's sign-in or sign-up message says about your account there
  // (autofill-login.js, autofill-account.js): 'unverified' (verify your
  // email first), 'exists' (an account with this email is already there),
  // 'none' (no account with this email), 'locked' (too many tries / locked),
  // 'wrong' (wrong email or password), or '' when it says none of these.
  function signInHint(message) {
    const t = String(message || '').replace(/\s+/g, ' ');
    if (/verify (?:your )?(?:account|email|e-mail)|not (?:yet )?verified|verification (?:email|link)|activate your account|confirm your (?:email|account)/i.test(t))
      return 'unverified';
    if (
      /already (?:exists|registered|in use|taken|been registered|have an account|has an account|associated)|account (?:with|for) (?:this|that|the) e-?mail(?: address)? (?:already )?exists|e-?mail(?: address)? (?:is )?already (?:taken|used|registered|in use|exists)|user(?:name)? already exists|already a (?:user|member|candidate)/i.test(t)
    )
      return 'exists';
    if (
      /no account|(?:couldn['’]?t|could not|cannot|can['’]?t|unable to) find (?:an |any |your )?account|account (?:does not|doesn['’]?t) exist|(?:e-?mail|user)(?: address| name)? (?:is |was )?not (?:found|registered|recognized|recognised)|don['’]?t have an account|unknown (?:user|e-?mail)|not (?:a )?registered/i.test(t)
    )
      return 'none';
    if (/locked|too many (?:failed |sign[- ]?in |login )?attempts|temporarily (?:disabled|blocked|suspended)|try again later/i.test(t)) return 'locked';
    if (
      /(?:wrong|incorrect|invalid|bad) (?:e-?mail|password|user ?name|credentials|login|sign[- ]?in)|(?:e-?mail|password|user ?name|credentials)(?: (?:you entered|entered))? (?:is |are |was )?(?:wrong|incorrect|invalid|not valid)|(?:password|credentials)s? (?:does not|doesn['’]?t|do not|don['’]?t) match|(?:sign[- ]?in|log[- ]?in) (?:failed|unsuccessful)|unable to (?:sign|log) ?in/i.test(t)
    )
      return 'wrong';
    return '';
  }
  // Leaves a box the way a person does, by moving focus on: a site checks,
  // formats and keeps what was typed when you leave the box (Workday's
  // "Enter a valid format for Phone Number."), and React hears that as
  // focusout, never as the plain "blur" event sent before. The box loses
  // focus for real when it has it; else (a background window) the same
  // events are sent. Never Enter or Tab keys: Enter sends a form.
  function leaveField(el) {
    if (!el?.isConnected) return;
    const doc = el.ownerDocument,
      win = doc.defaultView;
    let left = false;
    const heard = () => (left = true);
    el.addEventListener('focusout', heard);
    try {
      const focused = (el.getRootNode?.() || doc).activeElement === el || doc.activeElement === el;
      if (focused && typeof el.blur === 'function') el.blur();
    } catch {}
    el.removeEventListener('focusout', heard);
    if (left) return;
    const Focus = typeof win.FocusEvent === 'function' ? win.FocusEvent : win.Event;
    el.dispatchEvent(new Focus('blur', { bubbles: true, composed: true }));
    el.dispatchEvent(new Focus('focusout', { bubbles: true, composed: true }));
  }
  // What to press for a Workday button: its transparent "click_filter"
  // overlay (beside it, the same size). The <button> under it is
  // aria-hidden and does nothing when pressed (Stevens, 2026-12-07: no
  // sign-in, no error). Found by its place, not by what's at the button's
  // centre, which is nothing when the button is off-screen (a small or
  // background window). Else the element at the centre, inside `panel`,
  // else the button itself.
  function pressTarget(button, panel) {
    if (!button) return null;
    const overlay = [...(button.parentElement?.children || [])].find(
      (el) => el !== button && el.getAttribute('data-automation-id') === 'click_filter'
    );
    if (overlay) return overlay;
    const doc = button.ownerDocument;
    const r = button.getBoundingClientRect?.();
    const at = r && typeof doc?.elementFromPoint === 'function' ? doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    return at && (!panel || panel.contains(at)) ? at : button;
  }
  const api = Object.freeze({
    aggregator,
    ats,
    applySystem,
    greenhouseBoard,
    hostWithin,
    jobPage,
    linkHosts,
    mailDomains,
    privatePage,
    publicResponse,
    signInHint,
    pressTarget,
    leaveField,
    siteDomain,
    workdayTenant,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.JobApplicationPages = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
