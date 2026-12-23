'use strict';

// Auto-apply's knowledge of application systems (phase 2). For the systems
// below it knows where the application starts, which button moves to the
// next step, which one sends the application, and how the site says it was
// sent; their markup was read from live postings on 2026-12-06. On any
// other site it uses careful general rules instead and stops ("Needs you")
// whenever it isn't sure: it presses only buttons that plainly say "Next" or
// "Continue", and treats a page with a submit-type button and no such
// button as the last one, which is never pressed before you approve.
//
// Loaded by the worker (autoapply.js: where to start) and by the page
// (autofill.js: what to press). Pure functions over a document; no state.
(function (root) {
  const P =
    typeof module !== 'undefined' && module.exports ? require('./application-pages') : root.JobApplicationPages;
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const within = (host, d) => host === d || host.endsWith('.' + d);
  const hostOf = (url) => {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' ? u.hostname.toLowerCase() : '';
    } catch {
      return '';
    }
  };

  // Job boards that aren't the employer's application: their own rules
  // forbid automated applying, and the job board never sends you there.
  // Generated from blocked-sites.json by scripts/sync-blocked-sites.mjs.
  const BLOCKED = ["linkedin.com","indeed.com","glassdoor.com","ziprecruiter.com","monster.com"];
  const blocked = (url) => {
    const h = hostOf(url);
    return !h || BLOCKED.some((d) => within(h, d));
  };
  // Ready application systems extension auto-apply owns (must match
  // AUTO_APPLY_READY in crates/api/src/queue.rs and READY in web/src/components/AutoApply.jsx).
  const READY = [
    'greenhouse.io',
    'lever.co',
    'ashbyhq.com',
    'gem.com',
    'workable.com',
    'rippling.com',
    'rippling-ats.com',
    'pinpointhq.com',
    'recruitee.com',
    'bamboohr.com',
  ];
  const ready = (url) => {
    const h = hostOf(url);
    return !!h && !BLOCKED.some((d) => within(h, d)) && READY.some((d) => within(h, d));
  };

  // A step button, in the words sites use. Anything that could send the
  // application, leave it, or sign you in elsewhere is never a step.
  const NEXT = /^(?:next|continue|save (?:and|&) continue|save (?:and|&) next|next step|next page|proceed|continue to (?:the )?next (?:step|page)|weiter)$/i;
  const FINAL = /\b(?:submit|send|apply|finish|complete|absenden|senden|bewerben)\b/i;
  const NEVER =
    /indeed|linkedin|google|facebook|apple|microsoft|github|seek|xing|dropbox|save (?:(?:my |the )?application )?for later|save (?:and|&) (?:exit|close)|save draft|withdraw|cancel|back|previous|refer|share|log ?out|sign ?out|delete|remove|clear|discard|end session|cookie|accept all|decline all|reject all|write (?:it )?here instead|stattdessen/i;
  // The one final button, as most sites word it (English, and German for
  // the board's jobs in Germany).
  const SUBMIT = /^(?:submit|submit (?:my |your |the )?application|send (?:my |your |the )?application|apply|apply now|apply for (?:this|the) (?:job|position|role)|complete (?:my |your )?application|finish|senden|absenden|bewerbung (?:absenden|senden)|jetzt bewerben)$/i;
  const CONFIRMED =
    /thank you for (?:applying|your application|your interest in (?:joining|working))|application (?:has been |was |is )?(?:submitted|received|sent|complete)|(?:we(?:'ve| have)|we) received your application|successfully (?:submitted|applied)|you(?:'ve| have) (?:successfully )?applied|your application is (?:in|on its way)|vielen dank für ihre bewerbung/i;

  // Every element under `root`, open shadow roots included (SmartRecruiters
  // draws its buttons in web components).
  function deep(rootNode, selector, out = []) {
    for (const el of rootNode.querySelectorAll(selector)) out.push(el);
    for (const el of rootNode.querySelectorAll('*')) if (el.shadowRoot) deep(el.shadowRoot, selector, out);
    return out;
  }
  function visible(el) {
    if (!el?.isConnected) return false;
    for (let node = el; node; node = node.parentElement || node.getRootNode?.()?.host) {
      if (node.nodeType !== 1) continue;
      if (node.hidden || node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('inert')) return false;
      const win = node.ownerDocument?.defaultView;
      if (win?.getComputedStyle) {
        const css = win.getComputedStyle(node);
        if (css.display === 'none' || css.visibility === 'hidden') return false;
      }
    }
    return true;
  }
  const words = (b) => clean(b.textContent || b.value || b.getAttribute?.('aria-label') || '');
  // The site's own header, menus and footer, never the form's. A <header>
  // or <footer> inside the page's content (a <form>, <main>, <article>,
  // <section> or <aside>) is that part's own, as browsers and screen
  // readers read it: only one outside them is the site's banner or
  // footer. Oracle's Next and Submit sit in <footer
  // class="apply-flow-pagination__buttons"> in its form; SmartRecruiters'
  // Next in <footer class="form-section"> in <main>, with no form at all.
  const CHROME = 'header,nav,footer,[role="banner"],[role="navigation"],[role="contentinfo"],[role="dialog"][aria-label*="cookie" i]';
  function inPageChrome(b) {
    const c = b.closest(CHROME);
    return !!c && !(['header', 'footer'].includes(c.localName) && c.closest('form,main,article,section,aside'));
  }
  // Presses a page's button where a person's click lands: a web component's
  // button (SmartRecruiters' <spl-button>) draws its own <button> inside,
  // and a click there reaches the page's handlers on the outer one too.
  function press(b) {
    const inner = b?.shadowRoot?.querySelector('button,input[type="submit"],[role="button"]');
    (inner && !inner.disabled ? inner : b)?.click();
  }
  const usable = (b) => visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !inPageChrome(b);
  function buttons(doc) {
    return deep(doc, 'button,input[type="submit"],input[type="button"],[role="button"],spl-button').filter(usable);
  }
  const one = (list) => (list.length === 1 ? list[0] : null);

  // Workday: "current step 3 of 6 My Experience" on the progress bar.
  function workdayStep(doc) {
    const active = doc.querySelector('[data-automation-id="progressBarActiveStep"]');
    const m = /step (\d+) of (\d+)\s*(.*)$/i.exec(clean(active?.textContent));
    return m ? { at: Number(m[1]), of: Number(m[2]), title: clean(m[3]) } : null;
  }

  const WORKDAY_NEXT = '[data-automation-id="bottom-navigation-next-button"],[data-automation-id="pageFooterNextButton"]';
  const WORKDAY_BACK = '[data-automation-id="bottom-navigation-previous-button"],[data-automation-id="pageFooterBackButton"]';
  // The one shown, of a step button's possible names.
  const workdayButton = (doc, selector) => [...doc.querySelectorAll(selector)].find(visible) || null;

  const SYSTEMS = {
    workday: {
      label: 'Workday',
      account: 'password',
      steps: true,
      // A posting's own page: straight to "Apply Manually".
      entry: (u) => (/\/apply(?:\/|$)/i.test(u.pathname) ? u : ((u.pathname = u.pathname.replace(/\/+$/, '') + '/apply/applyManually'), u)),
      // Its step button: "bottom-navigation-next-button", or in the newer
      // layout "pageFooterNextButton" (Vanguard). On Review it says Submit.
      next(doc) {
        const b = workdayButton(doc, WORKDAY_NEXT);
        return b && usable(b) && !FINAL.test(words(b)) ? b : null;
      },
      submit(doc) {
        const b = workdayButton(doc, WORKDAY_NEXT + ',[data-automation-id="pageFooterSubmitButton"]');
        return b && usable(b) && /^submit$/i.test(words(b)) ? b : null;
      },
      title: (doc) => workdayStep(doc)?.title || '',
      confirmed: /application submitted|you(?:'ve| have) applied|congratulations|thank you for applying|thanks for applying/i,
    },
    oracle: {
      label: 'Oracle',
      account: 'email',
      steps: true,
      entry: (u) => {
        if (/\/job\/[^/]+$/.test(u.pathname)) u.pathname += '/apply/email';
        return u;
      },
      next(doc) {
        return one(deep(doc, 'button.apply-flow-pagination__button').filter((b) => usable(b) && /^next$/i.test(words(b))));
      },
      submit(doc) {
        return one(deep(doc, 'button.apply-flow-pagination__button').filter((b) => usable(b) && /^submit$/i.test(words(b))));
      },
      title: (doc) => clean(doc.querySelector('.apply-flow-block__title, .apply-flow-header__title, h1')?.textContent),
    },
    greenhouse: { label: 'Greenhouse', entry: (u) => u },
    lever: {
      label: 'Lever',
      entry: (u) => {
        const parts = u.pathname.split('/').filter(Boolean);
        if (parts.length === 2) u.pathname = '/' + parts.join('/') + '/apply';
        return u;
      },
    },
    ashby: {
      label: 'Ashby',
      entry: (u) => {
        const parts = u.pathname.split('/').filter(Boolean);
        if (parts.length === 2) u.pathname = '/' + parts.join('/') + '/application';
        return u;
      },
    },
    workable: {
      label: 'Workable',
      entry: (u) => {
        if (!/\/apply\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/+$/, '') + '/apply/';
        return u;
      },
      submit: (doc) => one(deep(doc, 'button[data-ui="apply-button"]').filter(usable)),
    },
    rippling: {
      label: 'Rippling',
      entry: (u) => {
        if (!/\/apply$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/+$/, '') + '/apply';
        if (!u.searchParams.get('step')) u.searchParams.set('step', 'application');
        return u;
      },
    },
    recruitee: {
      label: 'Recruitee',
      entry: (u) => {
        if (/\/o\/[^/]+\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/+$/, '') + '/c/new';
        return u;
      },
    },
    pinpoint: {
      label: 'Pinpoint',
      entry: (u) => {
        if (/\/postings\/[^/]+\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/+$/, '') + '/applications/new';
        return u;
      },
    },
    gem: {
      label: 'Gem',
      entry: (u) => u,
      // "Apply without saving": no Gem profile is kept for you.
      submit: (doc) => one(buttons(doc).filter((b) => /^apply without saving$/i.test(words(b)))),
    },
    smartrecruiters: {
      label: 'SmartRecruiters',
      steps: true,
      entry: (u) => u,
    },
  };

  // The system a link is on, when auto-apply knows it precisely ('' else).
  function system(url) {
    const h = hostOf(url);
    const name = h && P?.applySystem?.(h);
    if (name && SYSTEMS[name]) return name;
    // Oracle Recruiting on the employer's own address (careers.oracle.com,
    // careers.americanexpress.com): its page paths say so.
    try {
      if (ORACLE_PATH.test(new URL(url).pathname)) return 'oracle';
    } catch {}
    return '';
  }
  // A Greenhouse application by its board and job number.
  const greenhouseEmbed = (board, job) =>
    `https://job-boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(board)}&token=${encodeURIComponent(job)}`;
  const ORACLE_PATH = /^\/(?:hcmUI\/CandidateExperience\/)?[a-z]{2}(?:-[a-z]{2})?\/sites\/[^/]+\/(?:job|jobs|requisitions)\/[^/]+/i;
  // An application shown inside another system's frame (Greenhouse's form
  // in Stripe's or CoreWeave's page): the frame's own address, to open
  // instead. Only a large, shown frame on a known system or worded as an
  // application.
  function applicationFrame(doc) {
    for (const f of doc.querySelectorAll('iframe[src]')) {
      let u;
      try {
        u = new URL(f.src, doc.location?.href);
      } catch {
        continue;
      }
      if (u.protocol !== 'https:' || blocked(u.href)) continue;
      // Greenhouse's embed, signed for the page around it (CoreWeave's
      // validityToken): the same form by its board and job number, which
      // opens on its own even where the board's job page sends you back to
      // the company's site.
      const board = u.searchParams.get('for');
      const job = u.searchParams.get('token') || new URL(doc.location?.href || u.href).searchParams.get('gh_jid');
      if (/(?:^|\.)greenhouse\.io$/i.test(u.hostname) && /\/embed\/job_app\b/.test(u.pathname) && board && /^\d+$/.test(job || ''))
        return greenhouseEmbed(board, job);
      const big = (f.offsetHeight || Number(f.getAttribute('height')) || 0) >= 300 || /application|apply/i.test(f.title || '');
      const known = !!P?.applySystem?.(u.hostname) || /\/embed\/job_app\b|\/application\b|\/apply\b/i.test(u.pathname);
      if (big && known && visible(f)) return u.href;
    }
    return '';
  }
  const label = (url) => SYSTEMS[system(url)]?.label || '';
  // Where the application starts: the posting's apply page on a known
  // system, the link itself anywhere else ('' for a link it won't open).
  function entryUrl(url) {
    if (blocked(url)) return '';
    const u = new URL(url);
    u.hash = '';
    const gh = u.searchParams.get('gh_jid'),
      board = u.searchParams.get('board') || u.searchParams.get('for');
    if (!system(url) && /^\d+$/.test(gh || '') && /^[a-z0-9_-]+$/i.test(board || '')) return greenhouseEmbed(board, gh);
    const sys = SYSTEMS[system(url)];
    return (sys?.entry ? sys.entry(u) : u).href;
  }

  // ─── On the page ────────────────────────────────────────────────────────
  const sysFor = (doc) => SYSTEMS[system(doc.location?.href || '')] || null;
  // The button that moves to the next step: the system's own, else the one
  // button that plainly says so. None when unsure.
  function nextButton(doc) {
    const sys = sysFor(doc);
    if (sys?.next) return sys.next(doc);
    return one(buttons(doc).filter((b) => NEXT.test(words(b)) && !NEVER.test(words(b)) && !FINAL.test(words(b))));
  }
  // A final button the site still holds back (Rippling's "Apply" is
  // aria-disabled until its form is complete): the page is the last step
  // all the same.
  function pendingSubmit(doc) {
    const held = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true' || b.getAttribute('data-disabled') === 'true';
    return one(
      deep(doc, 'button,input[type="submit"],[role="button"]').filter(
        (b) => visible(b) && !inPageChrome(b) && held(b) && SUBMIT.test(words(b)) && !NEVER.test(words(b))
      )
    );
  }
  // The button that sends the application: the system's own, else the one
  // button worded as a final submit. None when unsure.
  function submitButton(doc) {
    const sys = sysFor(doc);
    if (sys?.submit) return sys.submit(doc);
    const list = buttons(doc).filter((b) => SUBMIT.test(words(b)) && !NEVER.test(words(b)));
    const strong = list.filter((b) => /\b(?:submit|send|senden|absenden)\b/i.test(words(b)));
    return one(strong.length ? strong : list);
  }
  // The last page: a final button and no step button. On Workday, its
  // Review step.
  function isFinal(doc) {
    const wd = system(doc.location?.href || '') === 'workday' ? workdayStep(doc) : null;
    if (wd) return wd.at === wd.of && !!submitButton(doc);
    return !nextButton(doc) && !!submitButton(doc);
  }
  function stepTitle(doc) {
    const sys = sysFor(doc);
    const own = sys?.title?.(doc);
    if (own) return own.slice(0, 120);
    const current = doc.querySelector('[aria-current="step"],[aria-current="page"][role="tab"],.step.active,.is-active[role="tab"]');
    return clean(current?.textContent || doc.querySelector('main h1, main h2, h1')?.textContent).slice(0, 120);
  }
  function confirmed(doc) {
    const text = doc.body?.innerText || doc.body?.textContent || '';
    const sys = sysFor(doc);
    return CONFIRMED.test(text) || !!(sys?.confirmed && sys.confirmed.test(text));
  }
  // A posting page with an Apply button and no form yet: the button that
  // opens the application (never "Apply with LinkedIn/Indeed").
  function startButton(doc) {
    const list = deep(doc, 'a,button,[role="button"]').filter(
      (b) =>
        usable(b) &&
        /^(?:apply|apply now|apply for (?:this|the) (?:job|position|role)|apply to (?:this )?job|i'm interested|start (?:your )?application|jetzt bewerben)$/i.test(words(b)) &&
        !NEVER.test(words(b))
    );
    return list[0] || null;
  }
  const labelOf = (el) =>
    clean((el.id && el.ownerDocument.querySelector(`label[for="${el.id}"]`)?.textContent) || el.closest('label')?.textContent);
  // A page asking for an emailed code: a code box, and little else.
  function codeBox(doc) {
    const boxes = [...doc.querySelectorAll('input')].filter(
      (el) =>
        visible(el) &&
        !el.disabled &&
        (el.getAttribute('autocomplete') === 'one-time-code' ||
          /verification|security|one[- ]time|otp|passcode|\bpin\b|confirmation/i.test(
            [el.name, el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder'), labelOf(el)].join(' ')
          ) ||
          (el.getAttribute('maxlength') === '1' && /^(?:tel|text|number)$/.test(el.getAttribute('type') || 'text')))
    );
    return boxes[0] || null;
  }
  function codeButton(doc) {
    return one(
      buttons(doc).filter((b) => /^(?:verify|verify code|continue|submit|submit code|next|confirm|sign in|log in)$/i.test(words(b)) && !NEVER.test(words(b)))
    );
  }
  const VERIFY_EMAIL =
    /verify (?:your )?(?:email|e-mail|account)(?: address)?|verification (?:email|link)|(?:activate|confirm) your (?:account|email|e-mail)|check your (?:email|inbox)/i;
  const waitingForEmail = (doc) => VERIFY_EMAIL.test(doc.body?.innerText || doc.body?.textContent || '') && !codeBox(doc);

  const api = {
    BLOCKED,
    READY,
    NEXT,
    SUBMIT,
    NEVER,
    blocked,
    ready,
    system,
    label,
    entryUrl,
    known: (url) => !!system(url),
    steps: (url) => !!SYSTEMS[system(url)]?.steps,
    account: (url) => SYSTEMS[system(url)]?.account || '',
    nextButton,
    submitButton,
    isFinal,
    stepTitle,
    confirmed,
    startButton,
    applicationFrame,
    pendingSubmit,
    press,
    codeBox,
    codeButton,
    waitingForEmail,
    workdayStep,
    workdayBack: (doc) => workdayButton(doc, WORKDAY_BACK),
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ApplyFlows = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
