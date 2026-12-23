'use strict';

// One job posting from the page you're on: title, company, location and the
// full description, for tailoring and match scores. It reads only this
// document, plus, on an application page that doesn't show the description,
// that ATS's own public job API (Greenhouse, Lever, Ashby, Workday). Nothing
// here sends anything anywhere: the side panel asks for the posting when you
// open the job card or press Tailor.
(function (root) {
  const MAX = 30000;
  const MIN_DESCRIPTION = 300;
  const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const clean = (s) =>
    String(s ?? '')
      .replace(/ /g, ' ')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, MAX);
  const abs = (href, base) => {
    try {
      return new URL(href, base).href;
    } catch {
      return '';
    }
  };

  // Markup to plain text with paragraphs and bullets kept. DOMParser
  // documents are inert: no scripts run and nothing loads.
  const BLOCK = /^(?:P|DIV|UL|OL|H[1-6]|BR|TR|SECTION|ARTICLE|HEADER|FOOTER|TABLE|BLOCKQUOTE|PRE|DL|DT|DD)$/;
  function htmlToText(html) {
    let source = String(html ?? '');
    if (!source.trim()) return '';
    const parser = new DOMParser();
    // Greenhouse's content=true sends the markup escaped (&lt;p&gt;).
    if (!/<[a-z]/i.test(source) && /&lt;[a-z]/i.test(source))
      source = parser.parseFromString(source, 'text/html').documentElement.textContent || '';
    const doc = parser.parseFromString(source, 'text/html');
    const out = [];
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) out.push(c.nodeValue);
        else if (c.nodeType === 1) {
          if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(c.tagName)) continue;
          if (c.tagName === 'LI') out.push('\n• ');
          else if (BLOCK.test(c.tagName)) out.push('\n');
          walk(c);
          if (BLOCK.test(c.tagName) || c.tagName === 'LI') out.push('\n');
        }
      }
    };
    walk(doc.body || doc.documentElement);
    return clean(out.join(''));
  }

  // ─── schema.org JobPosting ─────────────────────────────────────────────
  function jsonLdPostings(doc) {
    const out = [];
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
      let json;
      try {
        json = JSON.parse(s.textContent);
      } catch {
        continue;
      }
      const visit = (n, depth) => {
        if (!n || typeof n !== 'object' || depth > 6) return;
        if (Array.isArray(n)) return n.forEach((x) => visit(x, depth + 1));
        if (n['@graph']) visit(n['@graph'], depth + 1);
        if ([].concat(n['@type'] || []).includes('JobPosting')) out.push(n);
      };
      visit(json, 0);
    }
    return out;
  }
  function placeOf(n) {
    const places = [].concat(n.jobLocation || []).map((l) => {
      const a = l?.address ?? l;
      if (typeof a === 'string') return oneLine(a);
      return [a?.addressLocality, a?.addressRegion, a?.addressCountry?.name ?? a?.addressCountry]
        .map(oneLine)
        .filter(Boolean)
        .join(', ');
    });
    if (n.jobLocationType === 'TELECOMMUTE') places.unshift('Remote');
    return [...new Set(places.filter(Boolean))].slice(0, 3).join(' · ');
  }
  function fromJsonLd(doc, href) {
    const n = jsonLdPostings(doc)[0];
    if (!n) return null;
    const org = n.hiringOrganization;
    return {
      title: oneLine(n.title),
      company: oneLine(typeof org === 'string' ? org : org?.name),
      location: placeOf(n),
      description: htmlToText(n.description),
      jobId: oneLine(typeof n.identifier === 'object' ? n.identifier?.value : n.identifier),
      datePosted: oneLine(n.datePosted),
      postingUrl: (n.url && abs(n.url, href)) || href,
      method: 'jsonld',
    };
  }

  // ─── Per-site selectors ────────────────────────────────────────────────
  // `all`: the description is split over several blocks, joined in order.
  const SITES = {
    linkedin: {
      description: ['#job-details', '.jobs-description__content .jobs-box__html-content', '.jobs-description-content__text', '.show-more-less-html__markup', '.description__text'],
      title: ['.job-details-jobs-unified-top-card__job-title h1', '.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1'],
      company: ['.job-details-jobs-unified-top-card__company-name a', '.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name a', '.topcard__org-name-link', '.top-card-layout__second-subline a'],
      location: ['.job-details-jobs-unified-top-card__primary-description-container .tvm__text', '.job-details-jobs-unified-top-card__bullet', '.jobs-unified-top-card__bullet', '.topcard__flavor--bullet'],
    },
    indeed: {
      description: ['#jobDescriptionText'],
      title: ['[data-testid="jobsearch-JobInfoHeader-title"]', 'h1.jobsearch-JobInfoHeader-title', 'h2.jobsearch-JobInfoHeader-title'],
      company: ['[data-testid="inlineHeader-companyName"]', '[data-company-name="true"]', '.jobsearch-CompanyInfoContainer a'],
      location: ['[data-testid="inlineHeader-companyLocation"]', '[data-testid="job-location"]', '[data-testid="jobsearch-JobInfoHeader-companyLocation"]'],
    },
    glassdoor: {
      description: ['[class*="JobDetails_jobDescription"]', '.jobDescriptionContent', '#JobDescriptionContainer'],
      title: ['[data-test="job-title"]', '[id^="jd-job-title"]', 'h1'],
      company: ['[data-test="employer-name"]', '[class*="EmployerProfile_employerName"]'],
      location: ['[data-test="location"]', '[data-test="emp-location"]'],
    },
    greenhouse: {
      description: ['.job__description', '#content', '.job-post .content'],
      title: ['.job__title h1', '.app-title', 'h1.section-header', 'h1'],
      company: ['.company-name'],
      location: ['.job__location', '.location'],
    },
    lever: {
      description: ['[data-qa="job-description"]', '.posting-page .section-wrapper.page-full-width'],
      all: true,
      title: ['.posting-headline h2', 'h2'],
      location: ['.posting-categories .location', '.posting-category.location'],
    },
    ashby: {
      description: ['[class*="_descriptionText"]', '[class*="_jobPostingDescription"]', '.ashby-job-posting-right-pane'],
      title: ['h1[class*="_title"]', 'h1'],
      location: ['[class*="_location"]'],
    },
    workday: {
      description: ['[data-automation-id="jobPostingDescription"]'],
      title: ['[data-automation-id="jobPostingHeader"]'],
      location: ['[data-automation-id="locations"] dd', '[data-automation-id="locations"]'],
    },
    smartrecruiters: {
      description: ['[itemprop="description"]', '.job-sections', '#st-jobDescription'],
      title: ['h1.job-title', 'h1'],
      company: ['[itemprop="hiringOrganization"] [itemprop="name"]'],
      location: ['[itemprop="jobLocation"]'],
    },
    icims: {
      description: ['.iCIMS_JobContent', '.iCIMS_InfoMsg_Job', '#jobDescription'],
      title: ['.iCIMS_Header', 'h1'],
      location: ['.iCIMS_JobHeaderTag'],
    },
    oracle: {
      description: ['.job-details__description-content'],
      title: ['.job-details__title', 'h1'],
      location: ['.job-details__subtitle'],
    },
    successfactors: {
      description: ['[itemprop="description"]', '.jobdescription', '.job-description'],
      title: ['[itemprop="title"]', 'h1'],
      location: ['[itemprop="jobLocation"]', '.jobGeoLocation'],
    },
    workable: {
      description: ['[data-ui="job-description"]', '[data-ui="job-requirements"]', '[data-ui="job-benefits"]'],
      all: true,
      title: ['[data-ui="job-title"]', 'h1'],
      location: ['[data-ui="job-location"]'],
    },
    taleo: { description: ['.editablesection'], all: true, title: ['.titlepage', 'h1'] },
    jobvite: { description: ['.jv-job-detail-description'], title: ['.jv-header', 'h2', 'h1'], location: ['.jv-job-detail-meta'] },
    handshake: { description: ['[data-hook="job-description"]', '[class*="job-description"]'], title: ['h1'] },
  };
  const visibleText = (el) => clean(el?.innerText || el?.textContent || '');
  function first(doc, selectors) {
    for (const s of selectors || []) {
      let el;
      try {
        el = doc.querySelector(s);
      } catch {
        continue;
      }
      const t = oneLine(el?.innerText || el?.textContent);
      if (t) return t;
    }
    return '';
  }
  function siteDescription(doc, site) {
    const parts = [],
      used = [];
    for (const s of site.description || []) {
      let els;
      try {
        els = [...doc.querySelectorAll(s)];
      } catch {
        continue;
      }
      for (const el of els) {
        if (used.some((u) => u.contains(el) || el.contains(u))) continue;
        const t = visibleText(el);
        if (t.length < 80) continue;
        used.push(el);
        parts.push(t);
        if (!site.all) return t;
      }
    }
    return clean(parts.join('\n\n'));
  }

  // ─── Readable-text fallback ────────────────────────────────────────────
  // The block of the page that reads most like a job description: job words
  // (responsibilities, qualifications, years of experience…) in a long run of
  // text that isn't navigation, a form or a footer.
  const JOB_WORDS =
    /responsibilit|qualification|requirement|what you(?:'|’)ll (?:do|bring)|what we(?:'|’)re looking for|about the (?:role|job|team|position)|you will|you(?:'|’)ll|experience (?:with|in)|years of (?:professional )?experience|bachelor|degree|benefits|preferred|minimum|nice to have|salary|compensation/gi;
  function readable(doc) {
    let best = null,
      bestScore = 0;
    const els = doc.querySelectorAll('main, article, [role="main"], section, div');
    let checked = 0;
    for (const el of els) {
      if (++checked > 4000) break;
      const raw = el.textContent || '';
      if (raw.length < 600 || raw.length > 80000) continue;
      if (el.closest('nav,header,footer,aside,form,[role="navigation"],[role="banner"],[role="contentinfo"],[aria-hidden="true"]')) continue;
      const hits = Math.min(12, (raw.match(JOB_WORDS) || []).length);
      if (hits < 3) continue;
      // Prefer the tightest block that still holds the words: a parent with
      // the same hits but much more text scores lower.
      const score = hits * 1000 - raw.length / 40;
      if (score > bestScore) {
        best = el;
        bestScore = score;
      }
    }
    const text = best ? visibleText(best) : '';
    return text.length >= MIN_DESCRIPTION ? text : '';
  }

  // ─── Company and title fallbacks ───────────────────────────────────────
  function cap(s) {
    const t = oneLine(String(s || '').replace(/[-_]+/g, ' '));
    return t ? t.replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  }
  function companyFromUrl(href) {
    let u;
    try {
      u = new URL(href);
    } catch {
      return '';
    }
    const P = root.JobApplicationPages;
    const system = P?.ats(u.hostname) || P?.applySystem(u.hostname) || '';
    const seg = u.pathname.split('/').filter(Boolean);
    if (system === 'greenhouse') return cap(P.greenhouseBoard(href));
    if (system === 'workday') return cap(P.workdayTenant(href));
    // SmartRecruiters' application page names the company after "company"
    // (/oneclick-ui/company/BoschGroup/publication/…).
    if (system === 'smartrecruiters' && seg[0] === 'oneclick-ui') {
      const at = seg.indexOf('company');
      return at >= 0 && seg[at + 1] ? cap(seg[at + 1]) : '';
    }
    if (['lever', 'ashby', 'smartrecruiters', 'workable', 'gem', 'jobvite'].includes(system)) {
      const s = system === 'workable' || system === 'jobvite' ? seg.find((x) => !/^(?:j|job|jobs|careers)$/i.test(x)) : seg[0];
      return cap(s);
    }
    if (system) return cap(u.hostname.split('.')[0].replace(/^careers-?/, ''));
    return '';
  }
  function siteName(doc) {
    const n = oneLine(doc.querySelector('meta[property="og:site_name"]')?.content);
    const cleaned = n
      .replace(/^.*\b(?:careers?|jobs?|work|life|opportunities)\s+(?:at|with|@)\s+/i, '')
      .replace(/\s*[|\-–—]\s*(?:careers|jobs).*$/i, '')
      .replace(/\s+(?:careers|jobs)$/i, '');
    if (!cleaned || cleaned.split(/\s+/).length > 4) return '';
    return /^(?:apply|jobs?|careers?|home|job board|search|linkedin|indeed|glassdoor)$/i.test(cleaned) ? '' : cleaned;
  }
  function hostCompany(host) {
    const parts = String(host || '').toLowerCase().split('.').filter(Boolean);
    const generic = new Set(['www', 'careers', 'career', 'jobs', 'job', 'apply', 'join', 'work', 'boards', 'job-boards', 'explore', 'en', 'us', 'talent', 'hiring']);
    const core = parts.filter((p) => !generic.has(p)).slice(-2, -1)[0] || parts[0] || '';
    return cap(core);
  }
  function pageTitle(doc) {
    const og = oneLine(doc.querySelector('meta[property="og:title"]')?.content);
    const h1 = oneLine(doc.querySelector('h1')?.innerText);
    const t = h1 || og || oneLine(doc.title);
    // "Software Engineer | Acme Careers" → "Software Engineer"
    return t.split(/\s+[|–—]\s+|\s+-\s+(?=[^-]*$)/)[0].slice(0, 200);
  }

  // ─── An ATS's public job API, for application pages ───────────────────
  // These are the employers' own public posting endpoints, the same ones
  // their career pages read. Asked only from an application page that
  // doesn't show the description, on demand.
  const json = async (url) => {
    const res = await fetch(url, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  };
  async function fromAtsApi(href, frames) {
    const P = root.JobApplicationPages;
    const candidates = [href, ...(frames || [])];
    for (const link of candidates) {
      let u;
      try {
        u = new URL(link);
      } catch {
        continue;
      }
      const system = P?.ats(u.hostname) || '';
      const seg = u.pathname.split('/').filter(Boolean);
      const eu = /\.eu\./.test(u.hostname) ? '.eu' : '';
      try {
        if (system === 'greenhouse') {
          const board = P.greenhouseBoard(link);
          const id = u.searchParams.get('token') || u.searchParams.get('gh_jid') || seg[seg.indexOf('jobs') + 1];
          if (!board || !/^\d+$/.test(id || '')) continue;
          const j = await json(`https://boards-api${eu}.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${id}`);
          return {
            title: oneLine(j.title),
            company: oneLine(j.company_name) || cap(board),
            location: oneLine(j.location?.name),
            description: htmlToText(j.content),
            jobId: String(j.id || id),
            postingUrl: abs(j.absolute_url, link) || link,
            method: 'greenhouse-api',
          };
        }
        if (system === 'lever' && seg.length >= 2) {
          const j = await json(`https://api${eu}.lever.co/v0/postings/${encodeURIComponent(seg[0])}/${encodeURIComponent(seg[1])}`);
          const lists = (j.lists || []).map((l) => oneLine(l.text) + '\n' + htmlToText(l.content)).join('\n\n');
          return {
            title: oneLine(j.text),
            company: cap(seg[0]),
            location: oneLine(j.categories?.location),
            description: clean([j.descriptionPlain, lists, j.additionalPlain].filter(Boolean).join('\n\n')),
            jobId: String(j.id || seg[1]),
            postingUrl: j.hostedUrl || link,
            method: 'lever-api',
          };
        }
        if (system === 'ashby' && seg.length >= 2) {
          const board = await json(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(seg[0])}?includeCompensation=false`);
          const j = (board.jobs || []).find((x) => x.id === seg[1]);
          if (!j) continue;
          return {
            title: oneLine(j.title),
            company: cap(seg[0]),
            location: oneLine(j.location),
            description: clean(j.descriptionPlain || htmlToText(j.descriptionHtml)),
            jobId: j.id,
            postingUrl: j.jobUrl || link,
            method: 'ashby-api',
          };
        }
        if (system === 'workday' && u.origin === location.origin) {
          // /<lang>/<site>/job/<location>/<title>_<REQ>[/apply…] →
          // /wday/cxs/<tenant>/<site>/job/<location>/<title>_<REQ>
          const tenant = P.workdayTenant(link);
          const at = seg.indexOf('job');
          if (!tenant || at < 1) continue;
          const site = seg[at - 1];
          const rest = seg.slice(at + 1);
          const cut = rest.findIndex((x) => /^(?:apply|applyManually|autofillWithResume|useMyLastApplication)$/i.test(x));
          const path = (cut >= 0 ? rest.slice(0, cut) : rest).map(encodeURIComponent).join('/');
          const j = await json(`${u.origin}/wday/cxs/${encodeURIComponent(tenant)}/${encodeURIComponent(site)}/job/${path}`);
          const info = j.jobPostingInfo || {};
          return {
            title: oneLine(info.title),
            company: oneLine(j.hiringOrganization?.name) || cap(tenant),
            location: oneLine(info.location),
            description: htmlToText(info.jobDescription),
            jobId: oneLine(info.jobReqId),
            postingUrl: info.externalUrl || link.replace(/\/(?:apply|applyManually|autofillWithResume|useMyLastApplication)(?:\/.*)?$/i, ''),
            method: 'workday-api',
          };
        }
      } catch {
        // A blocked or failed public API: the next way is tried.
      }
    }
    return null;
  }

  // ─── The ladder ────────────────────────────────────────────────────────
  // Returns {title, company, location, description, jobId, postingUrl,
  // datePosted, method, source} or null when nothing like a posting is here.
  async function extract(doc, href, { frames = [], api = true } = {}) {
    const P = root.JobApplicationPages;
    const page = P?.jobPage(href) || {};
    const host = new URL(href).hostname;
    const siteKey = page.aggregator || page.system;
    const site = SITES[siteKey] || {};
    const ld = fromJsonLd(doc, href);
    let best = ld && ld.description.length >= MIN_DESCRIPTION ? ld : null;
    if (!best && site.description) {
      const description = siteDescription(doc, site);
      if (description.length >= MIN_DESCRIPTION) best = { description, method: 'page' };
    }
    if (!best && api) {
      const fromApi = await fromAtsApi(href, frames);
      if (fromApi?.description?.length >= MIN_DESCRIPTION) best = fromApi;
    }
    if (!best) {
      const description = readable(doc);
      if (description) best = { description, method: 'readable' };
    }
    if (!best) return null;
    // Fill what the winning way didn't give, from the page.
    const title = best.title || ld?.title || first(doc, site.title) || pageTitle(doc);
    const company =
      best.company ||
      ld?.company ||
      first(doc, site.company) ||
      (page.aggregator ? '' : companyFromUrl(href) || siteName(doc) || hostCompany(host));
    const where = best.location || ld?.location || first(doc, site.location);
    return {
      title: oneLine(title).slice(0, 200),
      company: oneLine(company).slice(0, 120),
      location: oneLine(where).slice(0, 200),
      description: clean(best.description),
      jobId: best.jobId || ld?.jobId || '',
      datePosted: best.datePosted || ld?.datePosted || '',
      postingUrl: best.postingUrl || ld?.postingUrl || href,
      method: best.method,
      source: page.aggregator || page.system || 'site',
    };
  }

  // Quick signals for detection (cheap; run on page changes):
  // a JobPosting in JSON-LD, or the site's own description block.
  function quick(doc, href) {
    const P = root.JobApplicationPages;
    const page = P?.jobPage(href) || {};
    const ld = jsonLdPostings(doc)[0];
    // hiringOrganization can be an object with no plain name; String() of it is "[object Object]".
    const orgName = (org) => (typeof org === 'string' ? org : typeof org?.name === 'string' ? org.name : '');
    if (ld) return { posting: true, title: oneLine(ld.title), company: oneLine(orgName(ld.hiringOrganization)) };
    const site = SITES[page.aggregator || page.system];
    if (site && !page.sensitive) {
      const d = siteDescription(doc, { ...site, all: false });
      if (d.length >= MIN_DESCRIPTION)
        return { posting: true, title: first(doc, site.title) || pageTitle(doc), company: first(doc, site.company) };
    }
    // Not proven by the page: the title and company still label the card
    // when the address says it shows one job.
    if (page.sensitive) return { posting: false };
    return { posting: false, title: pageTitle(doc), company: companyFromUrl(href) || siteName(doc) };
  }

  const api = Object.freeze({ extract, quick, htmlToText, fromJsonLd, readable, companyFromUrl });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.JobPosting = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
