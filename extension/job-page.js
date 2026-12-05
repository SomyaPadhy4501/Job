'use strict';

// What the open page is, for the side panel: a job posting, an application
// form, both, or neither. Runs in every frame of https pages (the manifest),
// so the panel never needs the tab's address (it can't read it without the
// "tabs" permission: before 1.23.0 a panel left open across tab switches
// showed "Open a job application" on the very form you were on).
//
// Each frame reports its own state to the worker when it changes: on load,
// on in-page navigation (single-page ATSs change the address without a new
// document), and when the page builds or swaps its content. The worker keeps
// it per tab (page-state.js).
//
// On LinkedIn, Indeed and Glassdoor only the address is used until you press
// Tailor or Score in the panel: then this reads the one job you're viewing,
// in this browser, and nothing else (see extract.js for why those sites are
// never collected from).
(() => {
  if (globalThis.__jobPage) return;
  const P = globalThis.JobApplicationPages,
    J = globalThis.JobPosting;
  if (!P || !J) return;
  const top = window === window.top;
  const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  let sentKey = '',
    timer = 0,
    href = location.href,
    dead = false;
  const readableSeen = new Map(); // href → bool, readable() is the costly check

  // ATS forms embedded from another site (a company page showing its
  // Greenhouse form in an iframe). Their frames report too; this list lets the
  // panel say so before the frame has loaded, or when it can't run there.
  function embeds() {
    if (!top) return [];
    const out = [];
    for (const f of document.querySelectorAll('iframe[src]')) {
      let u;
      try {
        u = new URL(f.src, location.href);
      } catch {
        continue;
      }
      if (u.protocol !== 'https:' || u.origin === location.origin) continue;
      const system = P.ats(u.hostname) || P.applySystem(u.hostname);
      if (system) out.push({ system, origin: u.origin });
      if (out.length >= 5) break;
    }
    return out;
  }
  // A company page that shows one job without JSON-LD or a telling address:
  // an Apply control plus a long block that reads like a job description.
  function looksLikePosting() {
    if (readableSeen.has(location.href)) return readableSeen.get(location.href);
    const apply = [...document.querySelectorAll('a,button,[role=button]')]
      .slice(0, 400)
      .some((b) => /^(?:apply|apply now|apply for this (?:job|position|role)|i'?m interested|start application)$/i.test(oneLine(b.textContent)));
    const yes = apply && !!J.readable(document);
    readableSeen.set(location.href, yes);
    return yes;
  }
  function compute() {
    const url = location.href;
    const page = P.jobPage(url);
    const form = !!globalThis.__jobAutofill?.isActive?.();
    let posting = page.posting,
      title = '',
      company = '';
    if (!page.sensitive) {
      const q = J.quick(document, url);
      posting = posting || q.posting;
      title = oneLine(q.title).slice(0, 200);
      company = oneLine(q.company).slice(0, 120);
      if (!posting && top && !form && document.readyState === 'complete') posting = looksLikePosting();
    }
    const application = form || (page.apply && !page.sensitive);
    const kind = posting && application ? 'both' : posting ? 'posting' : application ? 'application' : 'none';
    return {
      url,
      origin: location.origin,
      top,
      system: page.system,
      aggregator: page.aggregator,
      sensitive: page.sensitive,
      kind,
      form,
      title: kind === 'none' ? '' : title,
      company: kind === 'none' ? '' : company,
      embeds: embeds(),
      at: Date.now(),
    };
  }
  function report(force) {
    if (dead) return;
    let state;
    try {
      state = compute();
    } catch {
      return;
    }
    // Frames with nothing job-like stay quiet: most iframes are ads and widgets.
    if (!top && state.kind === 'none' && !sentKey) return;
    const key = JSON.stringify({ ...state, at: 0 });
    if (!force && key === sentKey) return;
    sentKey = key;
    try {
      chrome.runtime.sendMessage({ type: 'page:state', state }).catch(() => {});
    } catch {
      dead = true; // the extension was reloaded: this copy is orphaned
    }
  }
  const soon = (ms = 400) => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      report();
    }, ms);
  };

  // In-page navigation: history.pushState can't be seen from this isolated
  // world, so the address is polled (cheap) besides popstate / hashchange.
  setInterval(() => {
    if (location.href !== href) {
      href = location.href;
      soon(300);
    }
  }, 700);
  addEventListener('popstate', () => soon(300));
  addEventListener('hashchange', () => soon(300));
  addEventListener('pageshow', () => report(true)); // back/forward cache
  // Content built after load. Not on LinkedIn / Indeed / Glassdoor: the
  // address is all that's used there.
  if (!P.jobPage(location.href).sensitive) {
    const started = Date.now();
    new MutationObserver(() => soon(Date.now() - started < 120_000 ? 1500 : 10_000)).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || typeof msg?.type !== 'string' || !msg.type.startsWith('page:')) return;
    if (msg.type === 'page:get') {
      try {
        reply({ ok: true, state: compute() });
      } catch (err) {
        reply({ ok: false, error: err.message });
      }
      return;
    }
    // The full posting, on your click (Tailor, Score, or opening the job card).
    if (msg.type === 'page:job') {
      J.extract(document, location.href, { api: msg.api !== false }).then(
        (job) => reply({ ok: true, job }),
        (err) => reply({ ok: false, error: err.message })
      );
      return true;
    }
    // "Use selected text" when no description can be found.
    if (msg.type === 'page:selection') {
      reply({ ok: true, text: String(getSelection?.() || '').trim().slice(0, 60000) });
    }
  });

  globalThis.__jobPage = { update: () => soon(50), state: compute };
  report(true);
  if (document.readyState !== 'complete') addEventListener('load', () => soon(500), { once: true });
})();
