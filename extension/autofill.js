'use strict';

(() => {
  // Runs once per frame: from the manifest on the four ATS hosts, and on any
  // other site after you allow it from the popup ("Autofill this page").
  if (globalThis.__jobAutofill) {
    if (globalThis.__jobAutofillOpen) globalThis.__jobAutofill.openFromPanel();
    return;
  }
  const F = globalThis.AutofillFields;
  const hostName = location.hostname;
  // The four systems with their own adapters (EU Greenhouse and Lever
  // boards included); everything else is filled from its markup.
  const ats = globalThis.JobApplicationPages?.ats(hostName) || 'generic';
  // Embedded forms (Stripe shows Greenhouse in an iframe sized to the whole
  // form, under its own page header) hide a pinned corner: there the button
  // sits in the page flow, just above the form.
  const framed = window !== window.top;
  const formTop = () =>
    document.querySelector('#application-form,#application_form,form:has(input,textarea,select)');
  const pageTitle = () => F.clean(document.querySelector('h1')?.textContent || document.title);
  let adapter = AutofillAdapters.create(document, ats);
  // Messages to the extension. After the extension is updated or reloaded,
  // this copy of the script is orphaned and sendMessage throws at once: that
  // becomes a rejected promise (with a message saying what to do), never an
  // uncaught error on the page.
  function send(msg) {
    try {
      return chrome.runtime.sendMessage(msg);
    } catch (err) {
      return Promise.reject(err);
    }
  }
  // What a person reads when something fails: the service's own message, or
  // a plain sentence instead of a browser or script error.
  function explain(err) {
    const m = String(err?.message || err || '');
    if (/context invalidated|receiving end does not exist|message port closed|extension (?:was )?reloaded/i.test(m))
      return 'The extension was updated or reloaded. Reload this page, then try again.';
    if (!m || err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError || /^(?:Cannot read|Failed to execute|undefined is not)/.test(m)) {
      console.debug('[Job autofill]', err);
      return 'Something on this page got in the way. Fill the rest yourself, or reload and try again.';
    }
    return m;
  }
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'closed' });
  // Everything this extension draws on the page (this panel, and the notices
  // of the sign-in and code helpers): the apply agent's presses must not land
  // on it (agentAside).
  (globalThis.__jobHosts ||= new Set()).add(host);
  const element = (tag, value) => {
    const node = document.createElement(tag);
    if (value) node.textContent = value;
    return node;
  };
  // The job board's "Paper" look (web/src/styles.css): warm ground, white
  // card, beige hairlines, forest-green accent, serif title, sans body and
  // mono counts; dark when the system is. Every element sets its own display,
  // spacing and line height, so nothing about the page around it can stack
  // or squash the text. Fonts are never fetched here (that would tell a font
  // host every form you open): the board's typefaces show if installed,
  // Georgia and the system sans otherwise.
  const style = element(
    'style',
    (framed
      ? ':host{all:initial;display:block;position:relative;width:max-content;max-width:100%;margin:0 0 12px auto;'
      : ':host{all:initial;position:fixed;top:0;right:0;') +
      'z-index:2147483647;' +
      "--serif:'Newsreader',Georgia,'Times New Roman',serif;--sans:'Public Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;" +
      "--mono:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;" +
      '--bg:#fcfbf7;--panel:#fff;--soft:#f6f4ee;--line:#e2ddd0;--line-strong:#c9c3b4;--fg:#1b1a16;--muted:#6d6862;' +
      '--accent:#3f6b52;--accent-ink:#fff;--accent-soft:#eaf1eb;--accent-fg:#2f6b4a;--pill-bg:#f1efe8;--pill-fg:#57534a;' +
      '--ok:#2f6b4a;--ok-bg:#e6efe7;--warn:#9a5b28;--warn-bg:#f6eee4;--shadow:0 12px 32px rgba(27,26,22,.16)}' +
      '@media (prefers-color-scheme:dark){:host{--bg:#1e1c17;--panel:#28251b;--soft:#322f24;--line:#3e3b32;--line-strong:#57534a;' +
      '--fg:#e4e1d9;--muted:#a8a49d;--accent:#8dbb9f;--accent-ink:#15140f;--accent-soft:#243029;--accent-fg:#a6cdb5;' +
      '--pill-bg:#322f24;--pill-fg:#cbc7bf;--ok:#a6cdb5;--ok-bg:#243029;--warn:#d9a873;--warn-bg:#2a2118;--shadow:0 12px 32px rgba(0,0,0,.5)}}' +
      '*{box-sizing:border-box;margin:0;padding:0;position:static;float:none;height:auto;min-height:0;max-width:100%;' +
      'font-family:var(--sans);font-size:13px;line-height:1.5;' +
      'letter-spacing:normal;text-transform:none;text-align:left;color:var(--fg);background:none;border:0;-webkit-font-smoothing:antialiased}' +
      '[hidden]{display:none!important}' +
      'section,.card{display:flex;flex-direction:column;gap:12px;background:var(--bg);border:1px solid var(--line);border-radius:10px;' +
      'padding:16px;width:min(360px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;box-shadow:var(--shadow)}' +
      (framed ? '' : 'section{position:fixed;top:16px;right:16px}.card{position:fixed;right:20px;bottom:20px}') +
      '.head{display:flex;align-items:center;gap:10px}.head h2{flex:1}' +
      'h2{display:block;font-family:var(--serif);font-size:19px;font-weight:500;letter-spacing:-.01em;line-height:1.2}' +
      '.mark{display:grid;place-items:center;flex:none;width:24px;height:24px;border-radius:7px;background:var(--accent)}' +
      '.mark svg{display:block;width:14px;height:14px;stroke:var(--accent-ink)}' +
      // The edge tab: a small handle on the right edge; framed forms get an inline pill instead.
      (framed
        ? '.tab{display:inline-flex;align-items:center;gap:8px;padding:8px 16px 8px 8px;border-radius:999px;border:1px solid var(--accent);' +
          'background:var(--accent);font-weight:600;box-shadow:0 4px 14px rgba(27,26,22,.12);cursor:pointer}' +
          '.tab span{color:var(--accent-ink)}.tab .mark{background:rgba(255,255,255,.16)}'
        : '.tab{position:fixed;right:0;top:42%;display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 8px 10px 10px;' +
          'background:var(--panel);border:1px solid var(--line);border-right:0;border-radius:10px 0 0 10px;box-shadow:0 4px 14px rgba(27,26,22,.14);' +
          'cursor:pointer;transition:padding .15s}.tab:hover{padding-right:14px}.tab .mark{width:28px;height:28px;border-radius:8px}.tab .mark svg{width:16px;height:16px}' +
          '.tab .chev{display:block;color:var(--muted);font-size:18px;font-weight:600;line-height:14px}') +
      '.collapse{padding:2px 9px;border-color:transparent;color:var(--muted);font-size:18px;line-height:18px}.collapse:hover{background:var(--soft)}' +
      'p.banner{padding:10px 12px;border-radius:9px;background:var(--panel);border:1px solid var(--line);color:var(--fg);font-size:13px}' +
      'button.pill{display:flex;justify-content:center;width:100%;padding:11px 18px;border:1px solid var(--accent);border-radius:999px;font-size:14.5px;font-weight:600;' +
      'color:var(--accent-ink);background:var(--accent)}button.pill:hover{filter:brightness(1.06);border-color:var(--accent)}' +
      'p{display:block;color:var(--muted);font-size:12.5px}' +
      'label{display:block;font-size:10.5px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}' +
      'select{display:block;width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--panel);cursor:pointer}' +
      'button{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 14px;border:1px solid var(--line-strong);' +
      'border-radius:999px;background:var(--panel);font-weight:600;cursor:pointer}' +
      'button:hover{border-color:var(--muted)}button:disabled{opacity:.55;cursor:default}' +
      'button.main{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}button.main:hover{filter:brightness(1.06)}' +
      'button.ghost{background:var(--panel);color:var(--accent-fg);border-color:var(--line)}' +
      '.close{padding:4px 12px;font-weight:500;color:var(--muted)}' +
      'strong{display:flex;align-items:center;gap:6px;margin-top:4px;font-size:10.5px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}' +
      'strong .count{display:inline-flex;padding:0 7px;border-radius:999px;background:var(--pill-bg);color:var(--pill-fg);font-family:var(--mono);font-size:11px;font-weight:500;letter-spacing:0}' +
      'strong.filled .count{background:var(--ok-bg);color:var(--ok)}strong.needs .count{background:var(--warn-bg);color:var(--warn)}' +
      'ul{display:flex;flex-direction:column;gap:6px;list-style:none}' +
      'li{display:block;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--panel);overflow-wrap:anywhere}' +
      'li.needs{border-left:3px solid var(--warn)}li.filled{border-left:3px solid var(--ok)}' +
      // AI drafts: filled, but yours to read before you submit.
      'strong.drafted .count{background:var(--accent-soft,var(--pill-bg));color:var(--accent-fg)}li.drafted{border-left:3px solid var(--accent-fg)}' +
      'li .why{display:block;margin-top:2px;color:var(--muted);font-size:12px}' +
      'li br{display:none}' +
      'li label,.check{display:flex;align-items:center;gap:6px;margin-top:6px;font-size:13px;font-weight:500;letter-spacing:normal;text-transform:none;color:var(--fg)}' +
      'input[type=checkbox]{display:inline-block;width:14px;height:14px;flex:none;accent-color:var(--accent);border:1px solid var(--line-strong)}' +
      '.row{display:flex;gap:8px;flex-wrap:wrap}.ok{color:var(--ok)}' +
      '.resumes{display:flex;flex-direction:column;gap:4px}' +
      '.resume-row{display:flex;align-items:center;gap:8px;padding:9px 10px;border:1px solid var(--line);border-radius:9px;background:var(--panel);' +
      'font-size:13px;font-weight:500;letter-spacing:normal;text-transform:none;color:var(--fg);cursor:pointer;margin:0}' +
      '.resume-row.on{border-color:var(--accent);background:var(--accent-soft)}' +
      '.resume-row span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      'input[type=radio]{display:inline-block;width:14px;height:14px;flex:none;accent-color:var(--accent);margin:0}' +
      'button.small{padding:3px 10px;font-size:12px;font-weight:600;color:var(--accent-fg);border-color:var(--line)}'
  );
  // Static markup only (a pencil): nothing from the page goes in here.
  const mark = () => {
    const box = element('span');
    box.className = 'mark';
    box.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    return box;
  };
  const open = element('button'),
    panel = element('section');
  open.className = 'tab';
  open.setAttribute('aria-label', 'Open application autofill');
  open.title = 'Autofill (US SWE Jobs)';
  if (framed) open.append(mark(), element('span', 'Autofill'));
  else {
    const chev = element('span', '‹');
    chev.className = 'chev';
    chev.setAttribute('aria-hidden', 'true');
    open.append(mark(), chev);
  }
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Job application autofill');
  const close = element('button', framed ? 'Close' : '›');
  close.className = framed ? 'close' : 'collapse';
  close.setAttribute('aria-label', 'Close autofill');
  // The resume list: one row per resume, each with a Preview button that
  // opens the file in a new tab. Same interface the code used for the
  // <select> it replaces (value, disabled, add, replaceChildren).
  const picker = (() => {
    const box = element('div');
    box.className = 'resumes';
    box.setAttribute('role', 'radiogroup');
    box.setAttribute('aria-label', 'Resume');
    const rows = [];
    let value = '',
      disabled = false;
    const sync = () => {
      for (const r of rows) {
        r.radio.checked = r.id === value;
        r.radio.disabled = disabled;
        r.row.classList.toggle('on', r.id === value);
      }
    };
    return {
      box,
      get value() {
        return value;
      },
      set value(v) {
        value = v;
        sync();
      },
      get disabled() {
        return disabled;
      },
      set disabled(d) {
        disabled = d;
        sync();
      },
      replaceChildren() {
        rows.length = 0;
        box.replaceChildren();
      },
      // Whether the list has a row for this resume id. (It isn't a <select>:
      // no `options`, no `querySelector`.)
      has(id) {
        return rows.some((r) => r.id === id);
      },
      // Takes out the rows of these resume ids (a list redrawn after a
      // resume changed on the board); the other rows stay where they are.
      drop(ids) {
        for (let i = rows.length - 1; i >= 0; i--)
          if (ids.has(rows[i].id)) {
            rows[i].row.remove();
            rows.splice(i, 1);
          }
      },
      add(option) {
        const id = option.value;
        const row = element('label');
        row.className = 'resume-row';
        const radio = element('input');
        radio.type = 'radio';
        radio.name = 'job-autofill-resume';
        radio.onchange = () => {
          if (radio.checked) {
            value = id;
            sync();
          }
        };
        row.append(radio, element('span', option.text));
        if (id) {
          const preview = element('button', 'Preview');
          preview.type = 'button';
          preview.className = 'small';
          preview.onclick = (e) => {
            e.preventDefault();
            if (!e.isTrusted) return;
            const app = tailoredFor(id);
            send(app ? { type: 'tailor:openFile', folder: app.folder, which: 'resume' } : { type: 'autofill:previewResume', id }).catch(() => {});
          };
          row.append(preview);
        }
        rows.push({ id, radio, row });
        box.append(row);
        sync();
      },
    };
  })();
  const label = element('label', 'Resume');
  const fill = element('button', ats === 'workday' ? 'Fill this step' : 'Fill this page');
  fill.className = 'pill';
  const status = element('p'),
    results = element('div');
  status.setAttribute('role', 'status');
  status.className = 'banner';
  const head = element('div');
  head.className = 'head';
  head.append(mark(), element('h2', 'US SWE Jobs'), close);
  panel.append(head, status, fill, label, picker.box, results);
  shadow.append(style, panel, open);
  function mount() {
    if (host.isConnected || !document.body) return;
    const form = framed && formTop();
    if (form?.parentNode) form.parentNode.insertBefore(host, form);
    else document.body.append(host);
  }
  let generation = 0,
    busy = false,
    account,
    previousStep = '',
    tailored = [], // resumes tailored for this job on this Mac (bridge/, tailor.js)
    localTailored = [], // your tailored resumes on the job board (tailored-local.js), ids "local:<company>"
    matched = null, // the portal's match scores for this page, when it has them
    draftRun = 0, // bumped by every Fill and by closing, so a late AI reply never writes
    rankedIds = []; // the portal's resumes in its order, for auto-apply
  // Questions on this page an AI drafted: their answers are offered for this
  // company only when you save them after submitting.
  const drafted = new Set();
  const TAILORED = 'tailored:';
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // A tailored resume's own id (an ordinary resume row) may be picked before the
  // resume list shows it: the agent's fill and queue items name it this way.
  // The board checks ownership when the file is read.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const unlisted = (id) => UUID.test(String(id || ''));
  function ensureOption(id, label) {
    if (!picker.has(id)) picker.add(new Option(label, id));
    picker.value = id;
  }
  const tailoredFor = (value) => (String(value).startsWith(TAILORED) ? tailored[Number(value.slice(TAILORED.length))] : null);
  // A tailored resume from your job board, as a resume the fill can attach.
  const localFor = (value) => {
    const v = String(value || '');
    if (!v.startsWith('local:')) return null;
    const t = localTailored.find((l) => l.id === v);
    if (t) return { id: t.id, companyKey: t.companyKey, title: t.title, fileName: t.fileName, mimeType: 'application/pdf', local: true };
    // Not in the panel's list yet: its file by company key decides (none, an error).
    const companyKey = v.slice('local:'.length);
    return /^[\p{L}\p{N}]{1,120}$/u.test(companyKey)
      ? { id: v, companyKey, title: 'Tailored resume', fileName: 'Tailored resume.pdf', mimeType: 'application/pdf', local: true }
      : null;
  };
  const bytesOf = (base64) => Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
  async function localFile(resume, binding) {
    const r = await api('tailoredFile', { companyKey: resume.companyKey, binding });
    return new File([bytesOf(r.base64)], resume.fileName, { type: 'application/pdf' });
  }
  async function tailorApi(type, params = {}) {
    const r = await send({ type: 'tailor:' + type, ...params });
    if (!r?.ok) throw new Error(r?.error || 'Could not reach the tailoring bridge.');
    return r;
  }
  const marked = new Map();
  async function api(type, params = {}) {
    const r = await send({ type: 'autofill:' + type, ...params });
    if (!r?.ok) throw new Error(r?.error || 'Could not reach the autofill service.');
    return r.data;
  }
  function clearMarks() {
    for (const [el, { old, applied }] of marked) if (el.style.outline === applied) el.style.outline = old;
    marked.clear();
  }
  function step() {
    const active = document.querySelector(
      '[aria-current="step"],[data-automation-id="progressBarActiveStep"]'
    );
    const heading = document.querySelector('[data-automation-id="pageHeaderTitle"]');
    const firstField = ats === 'workday' && document.querySelector('[data-automation-id^="formField-"]');
    return [
      location.href,
      F.clean(active?.textContent),
      F.clean(heading?.textContent),
      firstField?.id || firstField?.dataset?.automationId,
    ].join('|');
  }
  function refresh() {
    results.replaceChildren();
    clearMarks();
  }
  function closePanel() {
    generation++;
    draftRun++;
    panel.hidden = true;
    open.hidden = false;
    busy = false;
    account = null;
    picker.disabled = false;
    picker.replaceChildren();
    refresh();
    open.focus();
  }
  close.onclick = (e) => {
    if (e.isTrusted) closePanel();
  };
  open.onclick = (e) => {
    if (e.isTrusted) show();
  };
  // Opening only loads your profile and resume list; nothing is filled until
  // you press "Fill this page".
  async function show() {
    if (!panel.hidden) return;
    const version = ++generation;
    panel.hidden = false;
    open.hidden = true;
    fill.disabled = true;
    close.focus();
    status.textContent = 'Loading profile…';
    try {
      const [data, settings] = await Promise.all([
        api('getProfile'),
        chrome.storage.local.get('autofillDefault'),
      ]);
      if (version !== generation) return;
      account = data;
      const title = pageTitle();
      picker.add(new Option('Leave resume empty', ''));
      const [ranked, fields, mine, kept] = await Promise.all([
        rank(data, title, settings.autofillDefault),
        // Best effort: the form still fills from its markup without it.
        api('formSchema', { binding: data.binding }).then((r) => r.fields, () => []),
        // Resumes tailored for this job on this Mac, if the bridge is installed.
        tailorApi('forPage', { title, company: globalThis.__jobPage?.state?.().company || companyName() }).then(
          (r) => r.applications || [],
          () => []
        ),
        // Your tailored resumes on the job board (one per company).
        api('tailored', { binding: data.binding }).then((r) => r.tailored || [], () => []),
      ]);
      if (version !== generation) return;
      if (fields.length)
        adapter = AutofillAdapters.create(document, ats, new Map(fields.map((f) => [f.name, f])));
      tailored = mine.filter((a) => a.resume);
      tailored.forEach((a, i) => {
        const kw = a.scores?.keywords;
        picker.add(
          new Option(
            'Tailored: ' + [a.company, a.role].filter(Boolean).join(' — ') + (kw ? ' · keywords ' + kw.hit + '/' + kw.total : '') +
              (a.servable?.resume ? '' : ' · checks not passed'),
            TAILORED + i
          )
        );
      });
      localTailored = kept;
      for (const t of localTailored)
        picker.add(new Option('Tailored for ' + [t.company, (t.roles || []).join(', ')].filter(Boolean).join(' — ') + ' · on the job board', t.id));
      for (const r of ranked) picker.add(new Option(r.title || r.fileName, r.id));
      rankedIds = ranked.map((r) => r.id);
      // A tailored resume for this company comes first; the portal's best
      // match otherwise.
      const here = norm([document.title, title, companyName(), hostName].join(' '));
      const fit = tailored.findIndex(
        (a) => a.servable?.resume && (a.match === 'url' || a.match === 'req' || (norm(a.company) && here.includes(norm(a.company))))
      );
      const company = norm(globalThis.__jobPage?.state?.().company || companyName());
      const keptFit = localTailored.find((t) => norm(t.company) && (norm(t.company) === company || here.includes(norm(t.company))));
      picker.value = fit >= 0 ? TAILORED + fit : keptFit ? keptFit.id : ranked[0]?.id || '';
      status.textContent =
        data.user.email + (fit >= 0 || keptFit ? ' · your tailored resume is picked; check it, then fill.' : ' · pick the resume for this role, then fill.');
      previousStep = step();
      fill.disabled = false;
    } catch (err) {
      if (version === generation) status.textContent = explain(err);
    }
  }
  // ─── Where the tab appears ──────────────────────────────────────────────
  // On the four ATSs at once. Anywhere else (company career sites, iCIMS,
  // Taleo, SuccessFactors, …) only once the page holds what looks like a job
  // application: a resume upload, or several of your profile's fields together
  // with job words, or a work-authorization / EEO question. Until then the
  // script only counts form controls now and then, and shows nothing.
  let active = false;
  const JOB_WORDS =
    /\b(?:apply|applying|application|applicant|resume|r[ée]sum[ée]|cv|cover letter|candidate|careers?|jobs?|positions?|role|hiring|recruit\w*|talent|employment|work experience|linkedin|requisition|vacanc\w+|opening)\b/i;
  function looksLikeApplication() {
    if (ats !== 'generic') return true;
    // A known system's application address (iCIMS, Oracle, Taleo,
    // SmartRecruiters…): their first step is often a sign-in or a lone
    // resume upload, which the checks below would miss.
    const page = globalThis.JobApplicationPages?.jobPage?.(location.href);
    if (page?.system && page.apply && document.querySelector('input:not([type=hidden]),textarea,select')) return true;
    const controls = document.querySelectorAll(
      'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]):not([type=password]),textarea,select'
    );
    if (controls.length < 3) return false;
    const fields = adapter.collect();
    if (fields.length < 3) return false;
    const kinds = fields.map((d) => [d, F.classify(d)]);
    if (kinds.some(([, c]) => c.kind === 'resume')) return true;
    if (kinds.some(([, c]) => ['sponsorship', 'authorizedUS', 'visa', 'eeo'].includes(c.kind))) return true;
    const profileHits = new Set(kinds.filter(([, c]) => c.kind === 'profile').map(([, c]) => c.path));
    const known = !!globalThis.JobApplicationPages?.applySystem?.(hostName);
    const words = JOB_WORDS.test(
      [location.pathname, location.search, document.title, F.clean(document.querySelector('h1,h2')?.textContent)].join(' ')
    );
    const contact = profileHits.has('contact.email') || profileHits.has('contact.phone');
    const name = ['identity.firstName', 'identity.lastName', 'fullName'].some((p) => profileHits.has(p));
    // A checkout or newsletter form has a name and an email too: it also
    // needs something only a job application asks for.
    const jobFields =
      ['links.linkedin', 'links.github', 'links.portfolio', 'preferences.salaryExpectation', 'preferences.earliestStart'].some((p) =>
        profileHits.has(p)
      ) || kinds.some(([, c]) => ['education', 'experience', 'row'].includes(c.kind));
    return contact && name && (known || words || jobFields);
  }
  function activate() {
    if (active) return;
    active = true;
    mount();
    // Full-document React hydration can replace the initial body after idle.
    new MutationObserver(mount).observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('submit', onSubmitLike, true);
    document.addEventListener('click', onSubmitLike, true);
    document.addEventListener('input', rememberInput, true);
    document.addEventListener('change', rememberInput, true);
    document.addEventListener('click', rememberChoice, true);
    // A page that follows a submit (Greenhouse's confirmation page) offers too.
    if (window === window.top) setTimeout(offerHeld, 1500);
    globalThis.__jobPage?.update(); // the side panel shows "form on this page"
  }
  function watchForApplication() {
    let last = 0,
      timer = 0;
    const check = () => {
      timer = 0;
      last = Date.now();
      if (active) return observer.disconnect();
      try {
        if (looksLikeApplication()) {
          observer.disconnect();
          activate();
        }
      } catch {}
    };
    // Single-page sites build the form after load (and after "Apply"):
    // look again when the page changes, at most every 1.5 s for the first
    // two minutes, then every 10 s (a busy web app that isn't a job site).
    const started = Date.now();
    const observer = new MutationObserver(() => {
      if (timer) return;
      const gap = Date.now() - started < 120_000 ? 1500 : 10_000;
      timer = setTimeout(check, Math.max(0, gap - (Date.now() - last)));
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    check();
  }
  // How many fields this frame's form has (0 when collecting them fails).
  function formFieldCount() {
    try {
      return adapter.collect().length;
    } catch {
      return 0;
    }
  }
  // "Autofill this page" in the side panel: open here if this frame has a form.
  function openFromPanel() {
    if (!formFieldCount()) return false;
    activate();
    show();
    return true;
  }
  globalThis.__jobAutofill = { show, openFromPanel, isActive: () => active };
  // The panel grows with the form's fields and your resumes until it covers
  // the bottom right of the window, where Workday has "Save and Continue":
  // the agent's own clicks then landed on the panel (Humana, Verizon).
  let asideTimer = 0;
  function stepAside(on) {
    clearTimeout(asideTimer);
    for (const h of globalThis.__jobHosts || [])
      if (on) h.style.setProperty('display', 'none', 'important');
      else h.style.removeProperty('display');
    if (on) asideTimer = setTimeout(() => stepAside(false), 120_000);
  }
  // Only a frame that opened answers, so the side panel hears from the frame
  // holding the form (any frame) or from none.
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg?.type === 'autofill:ping' && window === window.top) reply({ form: active, url: location.href, ats });
    else if (msg?.type === 'autofill:openHere' && openFromPanel()) reply({ opened: true });
    else if (msg?.type === 'autofill:agentFill') {
      // Only the frame holding a form answers (any frame, like openHere).
      if (!formFieldCount()) return;
      agentFill(msg).then(reply, (err) => reply({ ok: false, error: 'failed', message: explain(err) }));
      return true;
    } else if (msg?.type === 'autofill:agentSignIn') {
      // The apply agent's look at a sign-in on this page (the helpers in
      // autofill-login.js / autofill-account.js leave it here): what state
      // it's in, what it said, and Gmail's part. The top frame answers.
      if (window !== window.top) return;
      const s = globalThis.__jobSignIn || null;
      reply({
        ok: true,
        agentRun: !!globalThis.__jobAgentRun,
        state: s?.state || '',
        message: F.clean(s?.message || '').slice(0, 400),
        site: s?.site || location.hostname,
        created: !!s?.created,
        until: Number(s?.until) || 0,
        verify: globalThis.__jobVerify?.state || '',
        code: globalThis.__jobCodeState?.state || '',
        codeMessage: F.clean(globalThis.__jobCodeState?.message || '').slice(0, 300),
      });
    } else if (msg?.type === 'autofill:agentAside') {
      // The apply agent is about to press or picture the page: what this
      // extension draws over it steps aside, and comes back after (or by
      // itself, if the agent stopped meanwhile). Every frame does it.
      stepAside(!!msg.on);
      if (window === window.top) reply({ ok: true });
    } else if (msg?.type === 'autofill:agentSummary') {
      // Putting the steps together needs no form (Workday's last step, its
      // Review, has none): the page itself answers.
      if (window !== window.top) return;
      agentSummary(msg).then(reply, (err) => reply({ ok: false, error: 'failed', message: explain(err) }));
      return true;
    } else if (msg?.type === 'autofill:agentCheck') {
      if (!formFieldCount()) return;
      agentCheck(msg).then(reply, (err) => reply({ ok: false, error: 'failed', message: explain(err), problems: err?.problems || [] }));
      return true;
    } else if (msg?.type === 'autofill:agentProbe') {
      // Whether this frame holds an application form (nothing is filled).
      const count = formFieldCount();
      if (count) reply({ ok: true, url: location.href, ats, framed, count, step: step() });
    }
  });
  // A resume added, renamed, replaced or deleted on the board (the worker's
  // fingerprint of your resume list changed): an open panel redraws its list
  // at once. During a Fill it waits: the Fill reads the list itself.
  let resumesPending = false;
  async function reloadResumes() {
    if (!account || panel.hidden) return;
    if (busy) return void (resumesPending = true);
    resumesPending = false;
    try {
      const data = await api('getProfile', { binding: account.binding });
      if (!busy) await syncResumes(data);
      else resumesPending = true;
    } catch {}
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.resumesRevision) reloadResumes();
  });
  // Started from the popup (older path, scripts injected on demand): only
  // the frame holding the form opens its panel.
  if (globalThis.__jobAutofillOpen) openFromPanel();
  else watchForApplication();

  // The portal ranks resumes for the job title when it supports it; otherwise
  // (404, or an older portal) the tags are matched here against the page.
  async function rank(data, title, preferred) {
    const local = () =>
      F.rankResumes(data.resumes, title, document.body.innerText.slice(0, 30000), preferred);
    const byId = new Map(data.resumes.map((r) => [r.id, r]));
    // The portal's matcher scores each resume against this job (found on the
    // board by this page's address, else from the title): its pick first.
    matched = null;
    try {
      const m = await api('match', { binding: data.binding, job: { title }, preferredResumeId: preferred || undefined });
      if (m?.resumes?.length) {
        matched = m;
        const order = m.resumes.map((r) => r.id);
        if (m.pick?.resumeId) order.unshift(m.pick.resumeId);
        const ordered = order.map((id) => byId.get(id)).filter(Boolean);
        return [...new Set([...ordered, ...local()])];
      }
    } catch {}
    let server;
    try {
      server = (await api('rankResumes', { title, binding: data.binding })).resumes;
    } catch {
      return local();
    }
    if (!server) return local();
    const ordered = server.map((r) => byId.get(r.id)).filter(Boolean);
    return [...new Set([...ordered, ...local()])];
  }
  // The panel's portal resumes against a fresh profile: when one was added,
  // renamed, replaced or deleted since the panel opened, their options are
  // drawn again (tailored ones stay). Your pick stays while it exists;
  // otherwise, or when there was no resume before, the best match for this
  // job is picked. Resolves to whether the list changed.
  const resumesSig = (list) =>
    (list || []).map((r) => [r.id, r.title, r.fileName, r.isDefault ? 1 : 0, r.updatedAt, r.parseStatus].join('|')).join('\n');
  async function syncResumes(data) {
    if (!account || !Array.isArray(data?.resumes)) return false;
    if (resumesSig(data.resumes) === resumesSig(account.resumes)) {
      account = data;
      return false;
    }
    const before = picker.value,
      hadNone = !rankedIds.length;
    const { autofillDefault } = await chrome.storage.local.get('autofillDefault');
    const ranked = await rank(data, pageTitle(), autofillDefault);
    account = data;
    picker.drop(new Set(rankedIds));
    for (const r of ranked) picker.add(new Option(r.title || r.fileName, r.id));
    rankedIds = ranked.map((r) => r.id);
    const keep = before ? tailoredFor(before) || localFor(before) || rankedIds.includes(before) : !hadNone;
    picker.value = keep ? before : rankedIds[0] || '';
    return true;
  }
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  // Let an ATS's own resume parser finish before filling what is still empty.
  async function settle(active) {
    let last = Date.now();
    const watch = new MutationObserver(() => (last = Date.now()));
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    try {
      for (const start = Date.now(); active() && Date.now() - start < 5000 && Date.now() - last < 800; )
        await pause(100);
    } finally {
      watch.disconnect();
    }
  }
  const SENSITIVE = {
    sponsorship: 'From your work-authorization answers, check it',
    authorizedUS: 'From your work-authorization answers, check it',
    visa: 'From your visa status, check it',
    eeo: 'From your EEO choices, check it',
    textConsent: 'From your text-message choice in your profile, check it',
    office: 'From your work-location answers in your profile, check it',
    sponsorFollowUp: 'From your sponsorship answers, check it',
    workedAt: 'From the companies in your work history, check it',
    currentEmployer: 'From your work history (no current job listed), check it',
    usPerson: 'From your visa status, check it',
    citizenship: 'From your country of citizenship, check it',
    clearance: 'From your security clearance in your profile, check it',
  };
  async function fileFor(resume, binding) {
    const file = await api('getResume', { id: resume.id, binding });
    return new File([bytesOf(file.base64)], file.fileName || resume.fileName, { type: file.mimeType || resume.mimeType });
  }
  // ─── Drafted answers (Claude, from your tailored application) ──────────
  // Free-text questions still empty get "Draft with Claude": one short run
  // on this Mac drafts them all from your master resume's facts and this
  // job, reading only (bridge/). You see each draft and insert it yourself.
  // Never for work authorization, sponsorship, EEO, salary or consent
  // (F.draftable, shared with the AI drafts below).
  // Which saved answer a form's question asks for: the same topic (why this
  // company, a project you're proud of, a hard problem, graduation), else
  // most of the same words.
  const TOPICS = [
    ['why', /\bwhy\b.*\b(?:work|join|interest|apply|applying|company|team|role|us|here)\b|what (?:excites|interests|draws|attracts) you|motivat/i],
    ['proud', /proud|favou?rite project|project you|accomplishment|achievement/i],
    ['hard', /\b(?:hard|difficult|challenging|toughest)\b.*\b(?:problem|technical|situation|bug)\b|technical (?:problem|challenge)|obstacle/i],
    ['graduate', /graduat/i],
  ];
  const topicOf = (q) => TOPICS.find(([, re]) => re.test(q))?.[0] || '';
  function savedAnswerFor(label, saved) {
    const q = F.clean(label);
    const topic = topicOf(q);
    if (topic) return saved.find((a) => topicOf(a.question) === topic)?.answer || '';
    const words = (t) => new Set(norm(t).split(' ').filter((w) => w.length > 3));
    const want = words(q);
    let best = '',
      bestScore = 0;
    for (const a of saved) {
      const got = words(a.question);
      const common = [...want].filter((w) => got.has(w)).length;
      const score = want.size && got.size ? common / Math.max(want.size, got.size) : 0;
      if (score > bestScore) [best, bestScore] = [a.answer, score];
    }
    return bestScore >= 0.7 ? best : '';
  }
  // An education or experience row's box (Workday's "education-4--degree"
  // too, should its row go unrecognized): never an AI question.
  const inRow = (d) => !!d.row || /^(?:education|workExperience)-\d+--/.test(d.el?.id || '');
  // A question still waiting for you, its box on the page and empty.
  const stillOpen = (r) =>
    r.group === 'Needs you' && !r.action && !r.values?.choices?.length && r.d.el?.isConnected && !inRow(r.d) && adapter.blank(r.d);
  // Still-empty open questions an AI may draft (F.draftCandidates).
  function draftableRecords(records) {
    const items = records
      .filter(stillOpen)
      .map((r) => ({ label: r.d.label, type: r.d.type, kind: F.classify(r.d).kind, maxLength: r.d.el?.maxLength, record: r }));
    return F.draftCandidates(items).map((item) => item.record);
  }
  // Still-empty Yes/No and dropdown questions an AI may answer
  // (F.choiceCandidates): no rule settled them, or your profile has the
  // answer but no option is spelled that way (`retry`).
  // (None of these takes a field whose answer was a category, "Job Board":
  // its own choices go to you to pick from, never an AI's draft.)
  function choiceRecords(records) {
    const items = records
      .filter(stillOpen)
      .map((r) => {
        // `ask`: a question your profile answers (a language, a license,
        // travel) that it didn't settle this time: the AI may, with the same facts.
        const c = F.classify(r.d);
        if (['location', 'fullLocation', 'address.city'].includes(c.path)) return null;
        const retry = c.kind === 'profile' && (!!r.values?.length || c.ask === true);
        return { label: r.d.label, type: r.d.picker ? 'combo' : r.d.type, kind: c.kind, retry, record: r };
      });
    return F.choiceCandidates(items).map((item) => item.record);
  }
  // Still-empty questions your answer bank holds under other wording
  // ("Will you require sponsorship?" vs a paragraph listing visa types),
  // "Have you been employed by X?" (your work history says), and lists that
  // don't offer your answer as worded: the job board matches them
  // (crates/api/src/answer_match.rs) and your own answer is typed, marked
  // with where it came from. The board's AI only matches, never writes.
  // Work authorization and sponsorship your profile doesn't settle (left
  // empty there, or worded so the profile's rule doesn't apply) are matched
  // too: only ever to your own saved answers or your profile's.
  const MATCHABLE = ['question', 'manual', 'profile', 'authorizedUS', 'sponsorship', 'visa', 'citizenship', 'usPerson', 'livesInUS'];
  // Returns { asked, matched, error } for the agent's log. `binding`: this
  // connection's, as every request for your data carries (autofill-api.js).
  async function matchSaved(records, active, binding) {
    // Why a question waiting for you wasn't matched, for the agent's log
    // ("How Did You Hear About Us?: its choices couldn't be read").
    const skipped = [];
    const skip = (r, why) => skipped.length < 10 && skipped.push(F.clean(r.d.label).slice(0, 80) + ': ' + why);
    const open = [];
    for (const r of records) {
      if (r.group !== 'Needs you' || r.action || r.values?.choices?.length || !r.d.label || isFile(r.d)) continue;
      if (F.otherRole(r.d.label) || ['location', 'fullLocation', 'address.city'].includes(F.classify(r.d).path)) continue;
      // A question asked with boxes to tick (`group`) too, never an agreement.
      if (!MATCHABLE.includes(F.classify(r.d).kind) && !F.classify(r.d).group) continue;
      // Workday draws a box again after a list closes: the same question,
      // found again on the page.
      const d = freshField(r);
      if (inRow(d)) continue;
      if (!d.el?.isConnected) skip(r, 'no longer on the page');
      else if (!adapter.blank(d)) skip(r, 'already holds “' + F.clean(adapter.read(d)).slice(0, 40) + '”');
      else open.push(r);
    }
    if (!open.length) return { asked: 0, matched: 0, skipped };
    const questions = [];
    const asked = new Map();
    for (const r of open) {
      if (!active()) return;
      if (questions.length >= 20) break;
      const intended = /^Not in this list/.test(r.reason || '') && r.values?.length ? F.clean(r.values[0]) : '';
      let options = (r.seen || r.values?.seen || []).map((o) => F.clean(o)).filter(Boolean);
      const type = r.d.picker ? 'combo' : r.d.type;
      const choice = ['select', 'radio', 'combo', 'checkbox', 'yesno'].includes(type);
      if (choice) {
        try {
          const listed = F.realOptions(await adapter.peekOptions(r.d, active), 250);
          if (listed.length) options = listed;
        } catch {}
        if (options.length) r.options = options;
      }
      // A profile field (a school, how you heard) is matched only to say which choice means your answer.
      if (F.classify(r.d).kind === 'profile' && !intended) {
        skip(r, 'no answer for it in your profile');
        continue;
      }
      if ((choice || intended) && !options.length) {
        skip(r, 'its choices couldn’t be read');
        continue;
      }
      // An open text question ("Why us?") isn't: a saved essay can name
      // another employer. The AI drafts take those, with your saved answers.
      if (F.classify(r.d).kind === 'question' && !options.length &&
          (!['text', 'number', 'search', 'textarea'].includes(type) || !F.factualPrompt(r.d.label))) continue;
      // The choices kept for a long list: the ones sharing a word with your
      // answer first ("Social Media > LinkedIn" for "LinkedIn").
      if (intended && options.length > 40) {
        const words = new Set(F.clean(intended).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
        const near = (o) => F.clean(o).toLowerCase().split(/[^a-z0-9]+/).some((w) => words.has(w));
        options = [...options.filter(near), ...options.filter((o) => !near(o))];
      }
      const id = 'm' + questions.length;
      asked.set(id, r);
      questions.push({ id, label: F.clean(r.d.label).slice(0, 400), options: options.slice(0, 40), ...(intended ? { intended } : {}) });
    }
    if (!questions.length) return { asked: 0, matched: 0, skipped };
    let found = [];
    try {
      found = (await api('matchAnswers', { binding, company: jobCompany(), questions }))?.answers || [];
    } catch (err) {
      console.debug('[Job autofill] matching answers', err);
      return { asked: questions.length, matched: 0, skipped, error: F.clean(err?.message || err).slice(0, 120) };
    }
    let matched = 0;
    for (const m of found) {
      if (!active()) break;
      const r = asked.get(m.id);
      if (!r) continue;
      const d = freshField(r);
      if (!d.el?.isConnected || !adapter.blank(d) || d.el.matches(':focus') ||
          (d.el.maxLength > 0 && m.value.length > d.el.maxLength)) continue;
      const values = F.answerValues(r.d, m.value);
      try {
        if (await adapter.write(r.d, values, null, active, { own: true })) {
          Object.assign(r, { group: 'Filled', values, reason: F.clean(m.note || '') || 'From your saved answers: check it', action: null, matched: true, seen: undefined });
          matched++;
        }
      } catch (err) {
        console.debug('[Job autofill]', err);
      }
    }
    return { asked: questions.length, matched, found: found.length, skipped };
  }
  // Still-empty one-line boxes no rule recognized: the AI names the profile
  // field each asks for (F.lookupCandidates), and it's filled from there.
  function lookupRecords(records) {
    const items = records
      .filter(stillOpen)
      .map((r) => ({ label: r.d.label, type: r.d.type, kind: F.classify(r.d).kind, record: r }));
    return F.lookupCandidates(items).map((item) => item.record);
  }
  function offerDrafts(records, app) {
    const draftable = draftableRecords(records);
    if (!draftable.length) return;
    let batch = null;
    const draftAll = () =>
      (batch ||= (async () => {
        const questions = draftable.map((r, i) => ({
          id: String(i),
          label: F.clean(r.d.label).slice(0, 1000),
          ...(r.d.el?.maxLength > 0 ? { maxLength: r.d.el.maxLength } : {}),
        }));
        const title = pageTitle();
        const { id } = await tailorApi('draft', { folder: app.folder, job: { title, company: companyName(), url: location.href }, questions });
        for (let t = 0; t < 100; t++) {
          await pause(3000);
          const st = await tailorApi('draftStatus', { id });
          if (st.state === 'done') return new Map((st.drafts || []).map((x) => [String(x.id), String(x.answer || '')]));
          if (st.state === 'failed' || st.state === 'cancelled') throw new Error(st.error || 'Drafting failed');
        }
        throw new Error('Drafting took too long');
      })()).catch((err) => {
        batch = null;
        throw err;
      });
    draftable.forEach((r, i) => {
      let draft = null;
      r.action = {
        label: 'Draft with Claude',
        run: async ({ item, button }) => {
          if (draft === null) {
            button.textContent = 'Drafting… (about a minute)';
            draft = (await draftAll()).get(String(i)) || '';
            if (!draft) throw new Error('No draft for this one');
            item.append(element('p', draft.length > 600 ? draft.slice(0, 597) + '…' : draft));
            button.textContent = 'Insert draft';
            return 'keep';
          }
          if (!r.d.el.isConnected || adapter.read(r.d)) throw new Error('Already answered');
          if (!(await adapter.write(r.d, [draft], null, () => true))) throw new Error('Paste it yourself');
        },
      };
    });
  }
  // ─── AI drafts (the portal asks Google Gemini) ──────────────────────────
  // With no tailored application picked, the open questions still empty
  // after a Fill ("Why do you want to work here?", "Describe a project…")
  // are drafted from this job and the resume you picked, in one request,
  // and typed in under "AI drafts" for you to read and edit. Never for work
  // authorization, sponsorship, EEO, pay, dates or anything else only you
  // can answer (F.draftable; the portal refuses those too). Nothing is ever
  // submitted. Turned off by "Draft open questions with AI" in the
  // extension's settings.
  async function aiDraftsOn() {
    try {
      return (await chrome.storage.local.get({ aiDrafts: true })).aiDrafts !== false;
    } catch {
      return false;
    }
  }
  // The posting's text, when the portal doesn't know this job by its
  // address: this page, or its ATS's public posting API (job-extract.js),
  // at most 6 s.
  async function draftText() {
    if (matched?.job?.found === 'board') return '';
    const J = globalThis.JobPosting;
    if (!J) return '';
    try {
      const job = await Promise.race([
        J.extract(document, location.href, { api: true }),
        pause(6000).then(() => null),
      ]);
      return job?.description?.length >= 300 ? job.description.slice(0, 30000) : '';
    } catch {
      return '';
    }
  }
  // ─── The cover letter ──────────────────────────────────────────────────
  // Written by the board's AI for this job (crates/api/src/letters.rs), once
  // per job and resume: { letter } or { error }.
  async function askLetter(binding, resumeId) {
    try {
      return { letter: await api('coverLetter', { binding, resumeId, title: pageTitle(), company: jobCompany(), text: await draftText() }) };
    } catch (error) {
      return { error };
    }
  }
  // The one this page has attached, so a second fill still knows which it is.
  let pageLetter = null;
  const LETTER = 'AI cover letter for this job, read it before you approve';
  // An upload that takes only a file gets the letter's PDF. `approved`: the
  // letter of the application you approved, that one and no other.
  async function attachLetter(d, asked, approved, binding, active) {
    const holds = F.clean(adapter.read(d));
    if (holds) {
      const same = pageLetter && holds.includes(pageLetter.fileName);
      return { d, group: 'Skipped', reason: same ? LETTER : 'File already attached', values: [holds], ...(same ? { letter: pageLetter.id } : {}) };
    }
    const none = (reason) => ({ d, group: d.required ? 'Needs you' : 'Skipped', reason, values: [] });
    if (!asked && !approved) return none('No cover letter for this job: attach one yourself');
    const { letter, error } = approved ? { letter: { id: approved } } : await asked();
    if (error) return none('No AI cover letter: ' + explain(error));
    try {
      let file;
      const getFile = async () => {
        const got = await api('coverFile', { id: letter.id, binding });
        return (file = new File([bytesOf(got.base64)], got.fileName, { type: 'application/pdf' }));
      };
      if (!(await adapter.write(d, [], getFile, active))) return none(file ? 'Check the attachment' : 'This upload doesn’t take PDFs: attach a file yourself');
      pageLetter = { id: letter.id, fileName: file.name };
      return { d, group: 'Filled', reason: LETTER + (letter.note ? '. ' + letter.note : ''), values: [file.name], letter: letter.id };
    } catch (err) {
      return none(explain(err));
    }
  }
  // A letter too long for its box loses whole paragraphs from its end, never
  // its greeting or your name.
  function fitLetter(text, max) {
    if (!(max > 0) || text.length <= max) return text;
    const parts = text.split('\n\n');
    while (parts.length > 3 && parts.join('\n\n').length > max) parts.splice(-2, 1);
    const cut = parts.join('\n\n');
    return cut.length <= max ? cut : '';
  }
  async function typeLetter(records, asked, active) {
    const r = records.find((x) => F.coverLetterBox(x.d) && x.group !== 'Filled');
    if (!r || !adapter.blank(freshField(r))) return;
    const { letter, error } = await asked();
    if (!active()) return;
    if (error) {
      r.reason = 'No AI cover letter: ' + explain(error);
      return;
    }
    const text = fitLetter(letter.text, r.d.el?.maxLength || 0);
    if (!text) {
      r.reason = 'The AI cover letter is too long for this box';
      return;
    }
    const { text: typed, why } = await typeDraft(r, text, active);
    if (!typed) {
      r.reason = 'The AI cover letter couldn’t be typed in: ' + why;
      return;
    }
    Object.assign(r, { group: 'AI drafts', values: [typed], draft: typed, letter: letter.id, action: null, reason: LETTER + (letter.note ? '. ' + letter.note : '') });
  }
  // One request for these records' questions; `previous`: the drafts a
  // Redraft replaces. Answers come back in the records' order.
  async function askDrafts(list, binding, resumeId, previous = []) {
    const title = pageTitle();
    const company = jobCompany();
    const questions = list.map((r, i) =>
      r.choice
        ? { id: 'q' + i, label: F.clean(r.d.label).slice(0, 1000), kind: 'choice', options: r.choice }
        : r.lookup
          ? { id: 'q' + i, label: F.clean(r.d.label).slice(0, 1000), kind: 'field' }
          : {
            id: 'q' + i,
            label: F.clean(r.d.label).slice(0, 1000),
            kind: r.d.type === 'textarea' ? 'long' : 'short',
            ...(r.d.el?.maxLength > 0 ? { maxChars: r.d.el.maxLength } : {}),
            ...(previous[i] ? { previous: previous[i] } : {}),
          }
    );
    const got = await api('draft', { binding, resumeId, title, company, text: await draftText(), questions });
    const drafts = new Map((got?.drafts || []).map((x) => [x.id, x]));
    const reasons = new Map((got?.skipped || []).map((x) => [x.id, x.reason]));
    return list.map((_, i) => ({
      answer: drafts.get('q' + i)?.answer || '',
      // Something in the draft to check ("Check the number 87…").
      note: drafts.get('q' + i)?.note || '',
      reason: reasons.get('q' + i) || '',
    }));
  }
  // The page may have swapped a box for a new one since the fill (a React
  // re-render): the box now on the page with the same question.
  // `force`: look again even if the old box is still on the page (it may be
  // a leftover the page no longer uses).
  function freshField(r, force = false) {
    if (!force && r.d.el?.isConnected) return r.d;
    // By its id first: every education row has a "School or University".
    const candidates = adapter.collect().filter((x) => x.type === r.d.type && x.row?.name === r.d.row?.name);
    const byId = r.d.el?.id && candidates.find((x) => x.el.id === r.d.el.id);
    if (byId) return (r.d = byId);
    const same = candidates.filter((x) => F.fieldPrompt(x) === F.fieldPrompt(r.d));
    const now = same.find((x) => adapter.available(x)) || same[0];
    if (now) r.d = now;
    return r.d;
  }
  // Types one draft. Returns { text } as the box now holds it, or { why } it
  // couldn't (shown in the panel). A failure gets one more try a moment later,
  // with the box looked up again: some pages re-render or lock the form
  // briefly (parsing an attached resume) just as drafts arrive.
  async function typeDraft(r, answer, live) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) {
        await pause(900);
        freshField(r, true);
      }
      if (!live()) return { why: 'the page changed while drafting' };
      if (await adapter.write(r.d, [answer], null, live)) return { text: answer };
      // A page may tidy what it keeps (spaces, line breaks): that's still the draft.
      const kept = adapter.read(r.d);
      if (kept && F.clean(kept) === F.clean(answer)) return { text: kept };
    }
    const kept = adapter.read(r.d);
    return {
      why: adapter.unavailable(r.d) || (kept ? 'the page changed the text after typing' : 'the page didn’t keep the text'),
    };
  }
  function markDrafted(r, answer, binding, resumeId, note = '') {
    r.group = 'AI drafts';
    r.values = [answer];
    r.reason = note ? 'AI draft: ' + note : 'AI draft, read before submitting';
    r.draft = answer;
    drafted.add(F.clean(r.d.label).slice(0, 500));
    // A picked option: from your profile, to check; nothing to redraft.
    if (r.choice) {
      r.reason = 'AI answer from your profile, check it';
      r.action = null;
      return;
    }
    // Typing of your own in the box: it's yours from then on.
    if (!r.watched) {
      r.watched = true;
      r.d.el.addEventListener('input', (e) => e.isTrusted && (r.touched = true));
    }
    r.action = {
      label: 'Redraft',
      retry: true,
      run: async ({ button }) => {
        // Your own edits are never replaced.
        if (!r.d.el.isConnected || adapter.read(r.d) !== r.draft) throw new Error('You edited it; clear it to redraft');
        button.textContent = 'Redrafting…';
        const [next] = await askDrafts([r], binding, resumeId, [r.draft]);
        if (!next.answer) throw new Error(next.reason || 'No new draft this time');
        if (!(await adapter.replace(r.d, r.draft, next.answer, () => r.d.el.isConnected)))
          throw new Error('You edited it; clear it to redraft');
        r.draft = next.answer;
        r.values = [next.answer];
        button.textContent = 'Redraft';
        return 'keep';
      },
    };
  }
  // After a failed request: one question at a time, on your click.
  async function draftOne(r, binding, resumeId) {
    const [got] = await askDrafts([r], binding, resumeId);
    if (!got.answer) throw new Error(got.reason || 'No draft for this one');
    if (!r.d.el.isConnected || !adapter.blank(r.d)) throw new Error('Already answered');
    if (!(await adapter.write(r.d, [got.answer], null, () => r.d.el.isConnected))) throw new Error('Paste it yourself');
    drafted.add(F.clean(r.d.label).slice(0, 500));
  }
  // Types the drafts in once they arrive, unless the page moved on, the
  // panel closed, another Fill started, or you began answering yourself.
  async function applyDrafts(pending, list, records, live, binding, resumeId) {
    let result = await pending;
    if (!live() || busy) return;
    // Gemini's free tier is sometimes busy or slow (the same request took
    // 6 s once and 35 s the next): one more try before giving up.
    if (result.error && /busy|took too long|could not reach the job board|HTTP (?:502|503|504)/i.test(String(result.error?.message || ''))) {
      status.textContent = 'Trying the unanswered questions again. You can review the rest meanwhile.';
      await pause(2000);
      if (!live() || busy) return;
      result = await askDrafts(list, binding, resumeId).then(
        (drafts) => ({ drafts }),
        (error) => ({ error })
      );
      if (!live() || busy) return;
    }
    if (result.error) {
      for (const r of list) {
        if (r.lookup) {
          r.reason = 'Not matched to your profile (the AI didn’t answer): fill it yourself';
          continue;
        }
        r.reason = 'No AI draft: ' + explain(result.error);
        r.action = { label: 'Draft with AI', retry: true, run: () => draftOne(r, binding, resumeId) };
      }
      refresh();
      render(records);
      status.textContent = 'Review your answers before continuing. The AI drafts didn’t come through.';
      return;
    }
    busy = true;
    fill.disabled = true;
    let n = 0,
      found = 0;
    try {
      for (const [i, r] of list.entries()) {
        const { answer, reason, note } = result.drafts[i];
        if (!answer) {
          r.reason = r.lookup ? 'Nothing in your profile answers this: fill it yourself' : reason || 'No draft for this one: answer it yourself';
          continue;
        }
        freshField(r);
        if (!r.d.el.isConnected) {
          r.reason = 'The form changed: answer this one yourself';
          continue;
        }
        if (!adapter.blank(r.d) || r.d.el.matches(':focus')) {
          r.reason = 'You started this one, so it has no AI draft';
          continue;
        }
        // A field lookup: the AI named the profile field this box asks for;
        // its value comes from your profile, here.
        if (r.lookup) {
          const values = F.lookupValues(r.d, r.lookup.profile, answer);
          let ok = false;
          try {
            ok = values.length > 0 && (await adapter.write(r.d, values, null, live));
          } catch {}
          if (ok) {
            Object.assign(r, {
              group: 'Filled',
              values,
              action: null,
              reason: 'Your profile’s ' + values.from + ', matched to this question by AI: check it',
            });
            found++;
          } else r.reason = values.length ? 'Couldn’t fill your profile’s ' + values.from + ' here: fill it yourself' : 'Nothing in your profile answers this: fill it yourself';
          continue;
        }
        const typed = await typeDraft(r, answer, live);
        if (typed.text) {
          markDrafted(r, typed.text, binding, resumeId, note);
          n++;
        } else r.reason = 'Couldn’t type the draft here (' + typed.why + '): answer it yourself';
      }
      await pause(300);
      for (const r of list) {
        let kept = false;
        try {
          kept = r.group !== 'AI drafts' || adapter.holds(r.d, r.values);
        } catch {}
        if (!kept) {
          r.group = 'Needs you';
          r.reason = 'The form didn’t keep the AI draft: answer it yourself';
          r.action = null;
          n--;
        }
      }
    } finally {
      busy = false;
      fill.disabled = false;
      if (resumesPending) reloadResumes();
    }
    if (!live()) return;
    refresh();
    render(records);
    status.textContent =
      (n
        ? n + (n === 1 ? ' answer was' : ' answers were') + ' drafted by AI from this job, your resume and your story. Read and edit each one before you submit.'
        : 'Review your answers before continuing.' + (found ? '' : ' No AI drafts this time.')) +
      (found ? ' ' + found + (found === 1 ? ' question was' : ' questions were') + ' matched to your profile by AI: check them.' : '');
    if (n) recheckDrafts(list, records, live);
  }
  // A page can empty a box after it was filled (a re-render, a validation
  // pass). A moment later, an AI draft that vanished, from a box you haven't
  // typed in, is typed again once; if it won't stay, it's listed for you.
  async function recheckDrafts(list, records, live) {
    await pause(1500);
    if (!live() || busy) return;
    let changed = false;
    for (const r of list) {
      if (r.group !== 'AI drafts' || r.touched) continue;
      freshField(r);
      if (!r.d.el.isConnected || !adapter.blank(r.d) || r.d.el.matches(':focus')) continue;
      changed = true;
      let back = false;
      try {
        back = (await adapter.write(r.d, [r.draft], null, live)) && (await pause(300), adapter.holds(r.d, [r.draft]));
      } catch {}
      if (!back) {
        r.group = 'Needs you';
        r.reason = 'The page cleared the AI draft: Redraft won’t help here, answer it yourself';
        r.action = null;
      }
    }
    if (changed && live()) {
      refresh();
      render(records);
    }
  }
  async function tailoredFile(app, which) {
    const file = await tailorApi('file', { folder: app.folder, which });
    return new File([bytesOf(file.base64)], file.name, { type: file.mime || 'application/pdf' });
  }
  function render(records) {
    // AI drafts first: filled, but each one is yours to read and edit.
    for (const group of ['AI drafts', 'Filled', 'Needs you', 'Skipped']) {
      const rows = records.filter((r) => r.group === group);
      if (!rows.length) continue;
      const list = element('ul');
      const kind = { 'AI drafts': 'drafted', Filled: 'filled', 'Needs you': 'needs', Skipped: 'skipped' }[group];
      const title = element('strong', group);
      title.className = kind;
      const count = element('span', String(rows.length));
      count.className = 'count';
      title.append(count);
      results.append(title, list);
      for (const { d, reason, action } of rows) {
        const item = element('li');
        item.className = kind;
        item.textContent = F.fieldPrompt(d, 2000) || 'Unlabelled field';
        if (reason) {
          const why = element('span', reason);
          why.className = 'why';
          item.append(why);
        }
        if (action && group !== 'Filled') {
          const b = element('button', action.label);
          b.className = 'small';
          b.onclick = async (e) => {
            if (!e.isTrusted) return;
            b.disabled = true;
            try {
              if ((await action.run({ item, button: b })) !== 'keep') b.textContent = 'Done';
              else b.disabled = false;
            } catch (err) {
              b.textContent = explain(err);
              // Redraft can be tried again after a passing error.
              if (action.retry) setTimeout(() => ((b.textContent = action.label), (b.disabled = false)), 4000);
            }
          };
          const row = element('div');
          row.className = 'row';
          row.append(b);
          item.append(row);
        }
        list.append(item);
        if (d.required && group !== 'Filled' && d.anchor?.isConnected && d.anchor.style && adapter.blank(d)) {
          const old = d.anchor.style.outline;
          d.anchor.style.outline = '2px solid rgb(180, 96, 0)';
          marked.set(d.anchor, { old, applied: d.anchor.style.outline });
        }
      }
    }
  }
  fill.onclick = (e) => {
    if (!e.isTrusted || !account || busy) return;
    runFill().catch((err) => console.debug('[Job autofill]', err));
  };
  // One Fill: your click above, auto-apply (below) in its background
  // window, or the apply agent (agentFill below). Resolves to { records,
  // drafting, data, resume } once the page is filled (`drafting`: the AI
  // drafts being typed in, or null), or to nothing when the page changed
  // under it or a Fill is already running. `opts.resumeId` picks the resume
  // instead of the list; `opts.drafts === false` asks no AI (the agent
  // leaves open questions unanswered); `opts.auto` never uses a tailored
  // resume; `opts.sending` types the approved answers (`opts.answers`) and
  // nothing else.
  async function runFill(opts = {}) {
    if (!account || busy) return null;
    busy = true;
    fill.disabled = true;
    picker.disabled = true;
    const current = account,
      version = generation,
      initialStep = step(),
      run = ++draftRun;
    const active = () => version === generation && initialStep === step();
    refresh();
    status.textContent = 'Filling available fields…';
    try {
      // Recheck the account binding and refresh answers after a previous save.
      const data = await api('getProfile', { binding: current.binding, refreshAnswers: true });
      const employer = jobCompany();
      if (!active()) return;
      // A resume changed on the board since the panel opened: the list (and
      // a pick that was deleted) follows before anything is attached.
      resumesPending = false;
      await syncResumes(data);
      if (!active()) return;
      const app = opts.auto ? null : tailoredFor(picker.value);
      const local = app ? null : localFor(opts.resumeId ?? picker.value);
      const pickedId = opts.resumeId ?? picker.value;
      const resume = app
        ? null
        : local ||
          data.resumes.find((r) => r.id === pickedId) ||
          (unlisted(pickedId) ? { id: pickedId, title: 'Tailored resume', fileName: 'Tailored resume.pdf', mimeType: 'application/pdf' } : null);
      // Education and experience come from the resume being attached: each
      // resume can list different jobs and points (set per resume on the
      // Profile page). Without one, the profile's own lists are used. A
      // tailored resume keeps your jobs, titles and dates, so it uses your
      // default resume's.
      const { autofillDefault } = await chrome.storage.local.get('autofillDefault');
      const basis = (resume && !local ? resume : null) || ((app || local) && (data.resumes.find((r) => r.id === autofillDefault) || data.resumes.find((r) => r.isDefault) || data.resumes[0]));
      const own = basis && data.history?.[basis.id];
      const profile = own
        ? {
            ...data.profile,
            education: own.education?.length ? own.education : data.profile.education,
            experience: own.experience?.length ? own.experience : data.profile.experience,
          }
        : data.profile;
      const records = [];
      const initial = adapter.collect();
      const isUpload = (d) => ['resume', 'coverLetter'].includes(F.classify(d).kind);
      const targets = F.attachmentTargets(initial);
      const aiAttach = Array.isArray(opts.attach) ? opts.attach : [];
      const aiResume = new Set();
      if (!targets.resume && aiAttach.length) {
        const picked = initial.find(
          (d) =>
            isFile(d) &&
            !adapter.read(d) &&
            aiAttach.some(
              (a) =>
                a?.target === 'resume' &&
                ((a.id && d.el?.id === a.id) ||
                  (a.label &&
                    [d.label, F.fieldPrompt(d, 500), F.attachmentLabel(d)]
                      .map((s) => F.clean(s).toLowerCase())
                      .includes(F.clean(a.label).toLowerCase())))
            )
        );
        if (picked) {
          targets.resume = picked;
          aiResume.add(picked);
        }
      }
      const started = initial.some(
        (d) => ['text', 'email', 'tel', 'textarea', 'url'].includes(d.type) && adapter.read(d)
      );
      // Lever can parse an uploaded file directly into name/contact fields.
      // Attach first, and leave its parser to the user on a started form.
      // One upload of each kind gets the file (the required one, else the
      // first on screen); the cover letter from a tailored application here,
      // else written by AI below.
      let attachedResume = false;
      for (const kind of ['resume', 'coverLetter']) {
        const d = targets[kind];
        if (!d || (kind === 'coverLetter' && !app)) continue;
        let group = 'Needs you',
          reason,
          attached;
        const servable = app?.servable || {};
        const source =
          kind === 'resume'
            ? app
              ? servable.resume && (() => tailoredFile(app, 'resume'))
              : resume && (() => (local ? localFile(resume, data.binding) : fileFor(resume, data.binding)))
            : app?.cover && servable.cover && (() => tailoredFile(app, 'cover'));
        if (adapter.read(d)) {
          group = 'Skipped';
          reason = 'File already attached';
        } else if (!source) {
          if (kind === 'coverLetter') {
            group = d.required ? 'Needs you' : 'Skipped';
            reason = app ? 'The tailored cover letter didn’t pass its checks: attach it yourself' : 'No tailored cover letter for this job';
          } else reason = app ? 'The tailored resume didn’t pass its checks: attach it yourself' : 'Choose or attach a resume';
        } else if (started && ats === 'lever' && kind === 'resume') reason = 'Attach manually to review changes from resume parsing';
        else {
          try {
            const getFile = async () => (attached = await source());
            if (await adapter.write(d, [], getFile, active)) {
              group = 'Filled';
              if (aiResume.has(d)) reason = 'Picked by AI: identified as your resume upload';
              if (kind === 'resume') {
                attachedResume = true;
                // Remembered for this tab: when the page confirms your
                // submission, the tracker marks this application Applied.
                if (app) tailorApi('attached', { folder: app.folder }).catch(() => {});
              }
              await settle(active);
            } else reason = attached || !d.el?.accept ? 'Check the attachment' : 'This upload doesn’t take PDFs: attach a file yourself';
          } catch (err) {
            reason = explain(err);
          }
        }
        records.push({ d, group, reason, values: attached ? [attached.name] : [], ...(aiResume.has(d) ? { attachment: 'resume' } : {}) });
      }
      if (attachedResume && resume && !local && matched)
        api('matchChoice', { binding: data.binding, job: { title: pageTitle() }, resumeId: resume.id }).catch(() => {});
      if (!active()) return;
      await adapter.expand(profile, active);
      if (!active()) return;
      // The cover letter (not with a tailored application, which has its own):
      // a text box takes it before an upload does, one the form opens for it
      // ("Enter manually") included. Your own words first; else the board has
      // one written for this job from the resume going with it. Asked for
      // now, put in once the rest is filled.
      const letterWrites = !app && !opts.sending && opts.drafts !== false && (await aiDraftsOn());
      const isLetter = (label) => F.coverLetterBox({ type: 'textarea', label });
      const letterOwn =
        (opts.answers || []).some((a) => isLetter(a.label) && F.clean(a.value)) ||
        (!opts.sending && (data.answers || []).some((a) => isLetter(a.question) && F.savedAnswer(a.question, [a], employer, true)));
      let letterFile = app ? null : targets.coverLetter;
      if (letterFile && !opts.letter && !adapter.read(letterFile) && (letterWrites || letterOwn) && (await adapter.openTypedBox(letterFile, active))) letterFile = null;
      if (!active()) return;
      const letterBox = app ? null : adapter.collect().find((d) => F.coverLetterBox(d));
      // Both, side by side: the box has it, so an optional file stays out.
      if (letterFile && letterBox && !letterFile.required && !opts.letter) {
        records.push({ d: letterFile, group: 'Skipped', reason: 'The cover letter goes in the text box', values: [] });
        letterFile = null;
      }
      let letterAsked = null;
      const letterAsk = letterWrites ? () => (letterAsked ||= askLetter(data.binding, opts.resumeId || resume?.id)) : null;
      if (letterAsk && ((letterBox && !letterOwn && adapter.blank(letterBox)) || (letterFile && !adapter.read(letterFile)))) letterAsk();
      // Other uploads of the same kinds are left alone.
      const fields = adapter.collect().filter((d) => !isUpload(d));
      // The tailored form answers (form_answers.md) for this job.
      const saved = app?.formAnswers && app.servable?.resume
        ? await tailorApi('savedAnswers', { folder: app.folder }).then((r) => r.answers || [], () => [])
        : [];
      if (!active()) return;
      // Rows the page filled from your resume, maybe in its own order: each
      // takes the profile entry it holds (F.matchRows), and its blanks are
      // filled from that one. A row holding none of yours is left to you.
      const rowEntries = F.matchRows(fields, profile, adapter.read);
      for (const d of fields) {
        const index = rowEntries.get(d.rowElement);
        if (d.row && index >= 0 && index !== d.row.index) d.row = { ...d.row, index };
      }
      const mixed = new Set([...rowEntries].filter(([, index]) => index < 0).map(([row]) => row));
      // A generic "Location" or "Title" must never answer every job.
      const rowAnswer = (d) => {
        const prompt = F.fieldPrompt(d, 500);
        const same = (data.answers || []).filter((a) => [prompt, F.fieldPrompt(d, 300)].some((s) => F.clean(a.question).toLowerCase() === s.toLowerCase()));
        return F.savedAnswer(prompt, same, employer);
      };
      // Auto-apply: answers you gave for this job on the Queue page (an
      // edit, or a question an earlier fill couldn't answer) come first.
      const mine = opts.answers?.length ? answerFinder(opts.answers) : null;
      const keysOf = (list) => F.summaryKeys(list.map((d) => ({ label: itemLabel(d), type: d.type, page: opts.page || 0 })));
      const fieldKeys = keysOf(fields);
      // The apply agent's stuck-page helper: the choice its AI picked, in a
      // field where your own answer wasn't worded as the list words it
      // (agent/lib/assist.js). Marked on the Queue page for you to check.
      const helpedBy = opts.assist?.length
        ? new Map(opts.assist.map((a) => [F.clean(a.label).slice(0, 300).toLowerCase(), F.clean(a.value).slice(0, 200)]))
        : null;
      // Boxes the page marked wrong on an earlier try, which you were asked
      // about: they still hold the old answer, so the one you gave since
      // replaces it. Any other box that holds something stays as it is.
      const redo = opts.redo?.length ? opts.redo : null;
      async function redoOne(d) {
        if (!['text', 'textarea', 'select', 'combo', 'radio'].includes(d.type) || d.picker || !d.el.isConnected || adapter.blank(d)) return null;
        const prompt = F.fieldPrompt(d, 500).toLowerCase();
        if (!redo.some((a) => (a.id && a.id === d.el.id) || (a.label && F.clean(a.label).toLowerCase() === prompt))) return null;
        // Your answer to this very question (saved with or without the
        // label's required mark), never one to a similar question.
        const exact = (label) => F.savedAnswer(label, data.answers, employer, true);
        const yours = d.row ? rowAnswer(d) : exact(d.label) || exact(F.clean(d.label).replace(/\s*[*✱]+$/, ''));
        const shown = F.clean(adapter.read(d));
        if (!yours || F.clean(yours) === shown) return null;
        const values = ['text', 'textarea'].includes(d.type) ? [yours] : F.loosely([yours]);
        // A choice that already means your answer needs no second pick.
        if (d.type !== 'text' && d.type !== 'textarea' && F.pick([shown], values) === 0) return null;
        try {
          if (await adapter.replaceOwn(d, values, active))
            return { d, group: 'Filled', reason: 'Your new answer to this question', values, action: null };
        } catch {}
        return null;
      }
      async function fillOne(d, key) {
        // Sending what you approved: only that goes in. A box you approved
        // blank stays blank; filled now (a saved answer you gave since, an AI
        // match it didn't find the first time) it would no longer be what you
        // approved, and the check below would stop it (WEX, 2026-12-24).
        if (opts.sending && !mine?.(d, key)) return { d, group: 'Skipped', reason: 'As you approved it', values: [], action: null };
        const redone = redo && (await redoOne(d));
        if (redone) return redone;
        const helped = helpedBy?.get(F.fieldPrompt(d, 300).toLowerCase());
        if (helped && d.el.isConnected && adapter.blank(d)) {
          const helpedValues = F.answerValues(d, helped);
          try {
            if (await adapter.write(d, helpedValues, null, active, { own: true }))
              return { d, group: 'Filled', reason: 'Picked by AI from what the page shows, to match your answer: check it', values: [helped], action: null };
          } catch {}
        }
        const own = mine?.(d, key);
        let ownSeen = null;
        if (own && d.el.isConnected && adapter.blank(d)) {
          // A school, degree or field of study the list words its own way
          // takes its closest option, as your profile's would.
          const mineValues = F.answerValues(d, own);
          try {
            if (await adapter.write(d, mineValues, null, active, { own: true }))
              return { d, group: 'Filled', reason: mineValues.note || 'Your answer from the Queue page', values: [own], action: null };
          } catch {}
          ownSeen = mineValues.seen || null;
        }
        const kind = F.classify(d).kind;
        let values = F.resolve(d, profile, data.answers, employer);
        // Your own long answer, with the paragraphs you wrote it in.
        if (d.type === 'textarea' && values.length === 1) {
          const whole = (data.answers || []).find((a) => F.clean(a.answer) === values[0]);
          if (whole) values[0] = F.paragraphs(whole.answer);
        }
        if (d.row && kind === 'row' && !values.length && !mixed.has(d.rowElement)) {
          const answer = rowAnswer(d);
          if (answer) values = F.answerValues(d, answer);
        }
        // One fact you gave already, asked in other words: what you want to
        // earn, a diploma or degree your profile proves. Listed for you to
        // read like everything filled.
        if (!values.length && ['question', 'profile'].includes(kind)) {
          const pay = ['text', 'textarea', 'number'].includes(d.type) ? F.knownSalary(d.label, profile, data.answers) : '';
          const fact = pay ? '' : F.educationFact(d.label, profile);
          if (pay) values = Object.assign([d.type === 'number' ? pay.replace(/[^\d.]/g, '') : pay], { note: 'The salary you gave before for this question in other words: check it' });
          else if (fact) values = Object.assign([fact], { note: 'From the education in your profile' });
        }
        // A question your tailored form answers cover, when your answer bank
        // has nothing for it. Shown as "check it", like everything filled.
        let fromTailored = false;
        if (!values.length && saved.length && kind === 'question' && ['textarea', 'text'].includes(d.type) && F.draftable(d.label || '')) {
          const a = savedAnswerFor(d.label, saved);
          if (a && !(d.el?.maxLength > 0 && a.length > d.el.maxLength)) {
            values = [a];
            fromTailored = true;
          }
        }
        let group = 'Needs you',
          reason = '',
          action = null;
        // "United States (+1)" for a phone's country, "United States" for yours.
        const country = values.country
          ? values.country.name + (F.classify(d).path === 'contact.phoneCountryCode' ? ' (+' + values.country.dial + ')' : '')
          : '';
        if (!d.el.isConnected) {
          group = 'Skipped';
          reason = 'Form changed';
        } else if (!adapter.blank(d)) {
          // A country the page chose for you (from where you browse) that
          // isn't your profile's is pointed out, never overwritten.
          const shown = F.clean(adapter.read(d));
          if (country && F.pick([shown], values) !== 0) reason = 'The page chose “' + shown.slice(0, 60) + '”; your profile says ' + country;
          // A row the page filled from your resume ("Bachelors" in every
          // Workday degree): a value your matched entry disagrees with.
          else if (
            d.row &&
            !mixed.has(d.rowElement) &&
            ['degree', 'field', 'school', 'company', 'title'].includes(F.classify(d).field) &&
            values.length &&
            F.pick([shown], values) !== 0 &&
            // The closest option (or "Other") an earlier fill picked is fine.
            !(values.near && F.listPick([shown], values).index === 0)
          )
            reason = 'The page filled “' + shown.slice(0, 60) + '”; your profile says ' + F.clean(values[0]).slice(0, 60);
          else {
            group = 'Skipped';
            reason = 'Already answered';
          }
        } else if (app?.coverText && app.servable?.cover && d.type === 'textarea' && /cover letter/i.test(d.label || '')) {
          reason = 'Your tailored cover letter can go here';
          action = {
            label: 'Insert cover letter',
            run: async () => {
              const { text } = await tailorApi('coverText', { folder: app.folder });
              if (!text || !(await adapter.write(d, [text], null, () => true))) throw new Error('Paste it yourself');
            },
          };
        } else if (
          (kind === 'protected' || kind === 'manual') &&
          // A box to tick only when it's one of a question's boxes (`group`),
          // never an agreement.
          (d.type !== 'checkbox' || F.classify(d).group === true) &&
          (d.row ? rowAnswer(d) : F.savedAnswer(d.label, data.answers, employer))
        ) {
          // A question only you answer ("Complete personally": a box you
          // sign by typing your name, work authorization or sponsorship
          // worded the site's own way, relatives at the company): only your
          // own saved answer to that exact question (the one you gave on
          // the Queue page when it was asked), never your profile's, and
          // it's listed for you to read before anything is sent. A box to
          // tick (an agreement) never takes one.
          const own = d.row ? rowAnswer(d) : F.savedAnswer(d.label, data.answers, employer);
          const mine = ['text', 'textarea'].includes(d.type) ? [own] : F.loosely([own]);
          if (await adapter.write(d, mine, null, active, { own: true })) {
            // What the final check looks for in the box: this answer.
            values = mine;
            group = 'Filled';
            reason = 'Your own answer to this question: read it before you submit';
          } else {
            group = d.required ? 'Needs you' : 'Skipped';
            reason = 'Your answer “' + F.clean(own).slice(0, 40) + '” isn’t one of its options: choose one';
          }
        } else if (kind === 'protected') {
          group = d.required ? 'Needs you' : 'Skipped';
          reason = 'Complete personally';
        } else if (kind === 'textConsent' && d.type === 'checkbox' && profile.preferences?.textMessages === false) {
          // "No" to texts: the opt-in box stays unticked.
          group = d.required ? 'Needs you' : 'Skipped';
          reason = 'Left unticked: your profile says no to text messages';
        } else if (mixed.has(d.rowElement)) reason = 'The page filled this row with an entry that isn’t in your profile: check the row';
        else if (values.length) {
          try {
            let wrote = await adapter.write(d, values, null, active);
            // Workday draws a box again (after a list closes, or while the
            // step finishes drawing): the same question, found again on the
            // page, is tried once more.
            if (!wrote && !d.el.isConnected && active()) {
              const again = freshField({ d }, true);
              if (again !== d && again.el?.isConnected && adapter.blank(again)) {
                d = again;
                wrote = await adapter.write(d, values, null, active);
              }
            }
            if (wrote) {
              group = 'Filled';
              // `values.note`: where a stand-in value came from (your
              // portfolio for "Website", your latest job for "Current company").
              reason = fromTailored ? 'From your tailored form answers, check it' : values.note || SENSITIVE[kind] || '';
            } else if (values.choices?.length) {
              reason = '“' + F.clean(values[0]).slice(0, 60) + '” has more choices under it: pick one';
            } else {
              // A list without your profile's value (a school, a field of
              // study, how you heard of the job): your own saved answer to
              // this question (the one you gave on the Queue page when it
              // was asked), when it says something else; its closest option
              // too.
              const answer = own || !['row', 'profile', 'education', 'experience'].includes(kind) ? '' : d.row ? rowAnswer(d) : F.savedAnswer(d.label, data.answers, employer);
              const mineValues = answer && F.clean(answer) !== F.clean(values[0]) ? F.answerValues(d, answer) : null;
              if (mineValues && d.el.isConnected && adapter.blank(d) && (await adapter.write(d, mineValues, null, active, { own: true }))) {
                values = mineValues;
                group = 'Filled';
                reason = mineValues.note || 'Your saved answer to this question';
              } else if (mineValues?.choices?.length) {
                // Your answer is a category ("Job Board"): its choices.
                values.choices = mineValues.choices;
                reason = '“' + F.clean(mineValues[0]).slice(0, 60) + '” has more choices under it: pick one';
              } else {
                reason = country ? 'Choose ' + country : 'Not in this list: choose one of its options';
                // What the list offered when it was searched.
                const offered = [...(values.seen || []), ...(mineValues?.seen || []), ...(ownSeen || [])];
                if (offered.length) values.seen = [...new Set(offered)].slice(0, 40);
              }
            }
          } catch (err) {
            console.debug('[Job autofill]', err);
            reason = country ? 'Choose ' + country : 'Could not fill this control';
          }
        } else if (kind === 'eeo' && F.classify(d).box && profile.eeo?.disability) {
          // One box of the disability form drawn apart, not your answer.
          group = 'Skipped';
          reason = 'Left unticked: your profile’s answer is another of these boxes';
        } else if (kind === 'row' && F.classify(d).field === 'current' && profile[d.row?.section]?.[d.row.index]) {
          // A job your profile doesn't mark as current: the box stays unticked.
          group = 'Skipped';
          reason = 'Left unticked: not your current job in your profile';
        } else if (kind === 'ifDifferent') {
          group = 'Skipped';
          reason = 'Left empty: only needed if it differs from your legal name';
        } else {
          // New custom questions: you answer them, and after you submit the
          // extension offers to save them (offerHeld below).
          reason =
            F.otherRole(d.label) ? 'Your choice about a different role is needed' : kind === 'question'
              ? 'No matching answer found. Answer this one on the form.'
              : kind === 'manual'
                ? 'Complete personally'
                : kind === 'skills'
                  ? 'Pick your skills from the site’s list'
                  : kind === 'textConsent'
                    ? 'Pick Yes or No for text messages in your profile to fill this'
                    : 'Not in your profile (add it there to fill this)';
        }
        return {
          d,
          group,
          reason,
          values,
          action,
          ...(values.choices?.length ? { options: values.choices } : {}),
          // A search list's results, offered when nothing was taken.
          ...(group !== 'Filled' && values.seen?.length ? { seen: values.seen } : {}),
        };
      }
      // Never ask what you already answered: whatever rule left this box, your
      // own saved answer to this very question fills it. (An agreement to
      // tick, an upload and a search box keep their own rules.)
      async function answered(record) {
        const { d } = record;
        if (opts.sending) return record;
        if (record.group !== 'Needs you' || record.action || !d.label || isUpload(d) || !d.el?.isConnected || !adapter.blank(d)) return record;
        // A single box you said yes to when it was asked: ticked as you
        // answered. One that only points at a statement ("confirm the
        // statement above") means something else at every company, so there
        // only a yes you kept for this company counts.
        if (d.type === 'checkbox') {
          if (!d.required || (d.members?.length || 1) > 1) return record;
          const said = F.pointerBox(d.label) ? (data.answers || []).filter((a) => F.clean(a.company)) : data.answers;
          if (!/^(?:yes|checked|true|i (?:agree|accept|confirm|consent|acknowledge|certify|understand))\b/i.test(F.savedAnswer(d.label, said, employer, true) || '')) return record;
          if (await adapter.write(d, ['Checked'], null, active, { own: true }).catch(() => false))
            return { ...record, group: 'Filled', reason: 'Ticked, as you answered: read it before you submit', values: ['Checked'] };
          return record;
        }
        const yours = d.row ? rowAnswer(d) : F.savedAnswer(d.label, data.answers, employer, true);
        if (!yours) return record;
        const values = ['text', 'textarea'].includes(d.type) ? [yours] : F.answerValues(d, yours);
        if (await adapter.write(d, values, null, active, { own: true }).catch(() => false))
          return { ...record, group: 'Filled', reason: 'Your own answer to this question: read it before you submit', values: [yours] };
        // Not one of the site's choices as worded: said so, with your answer,
        // so the form under it isn't the same question all over again.
        if (!/^Not in this list|isn’t one of its options/.test(record.reason || ''))
          record.reason = 'Not in this list: choose one of its options';
        record.values = Object.assign([yours], { seen: record.values?.seen });
        return record;
      }
      async function fillRecord(d, key) {
        try {
          const record = await answered(await fillOne(d, key));
          records.push(record);
        } catch (err) {
          console.debug('[Job autofill]', err);
          records.push({ d, group: 'Needs you', reason: 'Could not fill this control', values: [] });
        }
      }
      for (const [i, d] of fields.entries()) {
        if (!active()) return;
        await fillRecord(d, fieldKeys[i]);
      }
      // A selection can reveal a subquestion. Keep the original profile
      // assignment even if React replaces the entire row while revealing it.
      const knownKeys = new Set(fieldKeys);
      const knownRows = new Map(fields.filter((d) => d.row).map((d) => [d.row.name, d]));
      async function fillFollowUps() {
        const visible = adapter.collect().filter((d) => !isUpload(d));
        const keys = keysOf(visible);
        let added = 0;
        for (const [i, d] of visible.entries()) {
          if (!active()) break;
          if (knownKeys.has(keys[i])) continue;
          if (d.row) {
            const prior = knownRows.get(d.row.name);
            if (!prior) continue;
            d.row = prior.row;
            if (mixed.has(prior.rowElement)) mixed.add(d.rowElement);
          }
          knownKeys.add(keys[i]);
          await fillRecord(d, keys[i]);
          added++;
        }
        return added;
      }
      // What the page cleared again after it was filled (a postal code that
      // looks up the address resets State; a country redraws the fields
      // under it): filled once more, else it's yours.
      await pause(600);
      if (!active()) return;
      await fillFollowUps();
      for (const r of records) {
        if (!active()) return;
        if (!r.values?.length || !r.d.el || !adapter.blank(r.d)) continue;
        const kind = F.classify(r.d).kind;
        if (['resume', 'coverLetter', 'protected', 'question', 'manual'].includes(kind)) continue;
        const missed = r.group === 'Needs you' && !r.action && /^(?:Check the value|Not in this list|Choose )/.test(r.reason || '');
        if (r.group !== 'Filled' && !missed) continue;
        const ok = await adapter.write(r.d, r.values, null, active).catch(() => false);
        if (ok && missed) Object.assign(r, { group: 'Filled', reason: SENSITIVE[kind] || '' });
        else if (!ok && r.group === 'Filled') {
          r.group = 'Needs you';
          r.reason = 'The page cleared this after it was filled: check it';
        }
      }
      // Resolve disclosure choices locally. They never need an AI draft.
      for (const r of records) {
        if (!active()) return;
        if (r.group !== 'Needs you' || F.classify(r.d).kind !== 'eeo' ||
            !['combo', 'select', 'radio'].includes(r.d.type)) continue;
        const d = freshField(r);
        if (!d.el?.isConnected || !adapter.blank(d)) continue;
        const options = F.realOptions(await adapter.peekOptions(d, active).catch(() => []));
        if (options.length < 2) {
          if (d.type === 'combo') r.reason = 'The menu did not load. Try again or choose on the form';
          continue;
        }
        r.options = options;
        const answer = F.savedAnswer(d.label, data.answers, employer, true);
        if (!answer || F.pick(options, r.values || []) >= 0) continue;
        const saved = F.answerValues(d, answer);
        if (F.pick(options, saved) >= 0 && await adapter.write(d, saved, null, active, { own: true }).catch(() => false))
          Object.assign(r, { group: 'Filled', values: saved, reason: 'Your saved answer to this question' });
      }
      let matching = null;
      try {
        if (active() && !opts.sending) matching = await matchSaved(records, active, data.binding);
        if (matching?.matched && active()) {
          await pause(300);
          if (active()) await fillFollowUps();
        }
      } catch (err) {
        console.debug('[Job autofill] matching answers', err);
      }
      if (!active()) return;
      if (letterFile) records.push(await attachLetter(letterFile, letterAsk, opts.letter, data.binding, active));
      if (letterAsk && letterBox) await typeLetter(records, letterAsk, active);
      if (!active()) return;
      if (app) offerDrafts(records, app);
      // AI drafts for the open questions still empty (not with a tailored
      // application, whose answers come from Claude above). Asked now, typed
      // in when they arrive, after this fill has finished.
      let drafting = null;
      if (!app && opts.drafts !== false && (await aiDraftsOn())) {
        // Auto-apply: questions with an AI draft kept from the last fill
        // (opts.keepDrafts) aren't asked again; that draft is typed instead.
        const kept = (r) => !!opts.keepDrafts?.has(labelKey(r.d));
        // A one-line box asking for a fact ("Which state do you live in?")
        // is looked up in your profile rather than drafted.
        const lookups = lookupRecords(records).filter((r) => !kept(r));
        const list = draftableRecords(records).filter((r) => !kept(r) && !lookups.includes(r));
        // Yes/No and dropdown questions no rule settled: their options are
        // read (a closed menu is opened and closed, nothing chosen) and they
        // go in the same request; the AI picks one only when your profile
        // settles it.
        for (const r of choiceRecords(records)) {
          if (!active()) return;
          if (kept(r)) continue;
          let options = [];
          try {
            options = F.realOptions(r.options?.length ? r.options : await adapter.peekOptions(r.d, active), 250);
          } catch {}
          if (options.length >= 2) {
            r.options = options;
            r.choice = options.slice(0, 30);
            list.push(r);
          }
        }
        // One-line boxes no rule recognized, however they're worded: the AI
        // names the profile field each asks for (never seeing its value).
        for (const r of lookups) {
          if (list.length >= 16) break;
          if (list.includes(r)) continue;
          r.lookup = { profile };
          list.push(r);
        }
        list.splice(16);
        if (list.length) {
          const resumeId = resume?.id;
          for (const r of list) r.reason = 'Drafting with AI…';
          drafting = {
            list,
            resumeId,
            pending: askDrafts(list, data.binding, resumeId).then(
              (drafts) => ({ drafts }),
              (error) => ({ error })
            ),
          };
        }
      }
      // Final-value check, after the form has had a chance to re-render.
      await pause(400);
      if (!active()) return;
      const kept = (r) => {
        try {
          return adapter.holds(r.d, r.values);
        } catch {
          return false;
        }
      };
      // Uploads may still be processing after the rest of the form settles.
      const uploads = records.filter((r) => r.group === 'Filled' && isFile(r.d));
      for (let i = 0; i < 24 && uploads.some((r) => !kept(r)); i++) {
        await pause(250);
        if (!active()) return;
      }
      for (const r of records) {
        if (r.group === 'Filled' && !kept(r)) {
          r.group = 'Needs you';
          r.reason = isFile(r.d) ? 'Could not verify the uploaded file' : 'The form did not keep the filled value, check it';
        }
      }
      if (active()) {
        previousStep = initialStep;
        render(records);
        status.textContent = records.length
          ? 'Review your answers before continuing.'
          : 'No application fields found on this page.';
        let typing = null;
        if (drafting) {
          const n = drafting.list.length;
          status.textContent = 'Drafting ' + n + (n === 1 ? ' answer' : ' answers') + ' with AI… Review the rest meanwhile.';
          typing = applyDrafts(
            drafting.pending,
            drafting.list,
            records,
            () => version === generation && initialStep === step() && run === draftRun,
            data.binding,
            drafting.resumeId
          ).catch((err) => console.debug('[Job autofill]', err));
        }
        return { records, drafting: typing, data, resume, matching };
      }
    } catch (err) {
      if (version === generation) status.textContent = explain(err);
      if (opts.auto) throw err;
    } finally {
      if (version === generation) {
        if (!active()) {
          refresh();
          status.textContent = 'Page changed. Review and fill this step.';
        }
        busy = false;
        fill.disabled = false;
        picker.disabled = false;
        if (resumesPending) reloadResumes();
      }
    }
  }
  // ─── The apply agent (agent/, see docs/agent-apply.md) ──────────────────
  // Only the extension's own worker sends `autofill:agentFill`, and only when
  // the agent's controller calls `agentFill` in the worker (agent-bridge.js);
  // no web page can reach either. It runs the same Fill as the button and
  // answers with what happened to every field, so the agent can decide
  // whether the application is complete. It never presses submit.
  const AGENT_VALUE_CHARS = 300;
  // An AI draft or a long answer, whole: it goes to the Queue page.
  const AGENT_LONG_CHARS = 4000;
  function agentRecord(r) {
    const d = r.d;
    let value = '';
    try {
      const raw = String(adapter.read(d) ?? '');
      value =
        r.group === 'AI drafts' || d.type === 'textarea'
          ? raw.trim().slice(0, AGENT_LONG_CHARS)
          : F.clean(raw).slice(0, AGENT_VALUE_CHARS);
    } catch {}
    let kind = '';
    try {
      kind = F.classify(d).kind || '';
    } catch {}
    return {
      label: F.fieldPrompt(d, 500),
      name: d.el?.name || '',
      id: d.el?.id || '',
      type: d.type || '',
      kind,
      required: !!d.required,
      group: r.group,
      reason: r.reason || '',
      value,
      // Your own answer the list didn't offer as worded (the stuck-page
      // helper may pick the choice meaning it).
      intended: /^Not in this list/.test(r.reason || '') && r.values?.length ? F.clean(r.values[0]).slice(0, 200) : '',
      // One box of a date split in three ("month"): the agent types it with
      // real keystrokes when the page didn't take the value (Workday).
      datePart: d.datePart || '',
      // A search-and-pick box (Workday's prompt): its answer is the pick
      // shown beside it as a tag, and the box itself holds only search words.
      // The agent never reads it back as an answer or types into it again.
      picker: !!d.picker,
      drafted: r.group === 'AI drafts',
      // A choice nothing settled: its options, for the agent's form for you.
      // A category's choices ("Job Board > LinkedIn") when your answer was
      // the category.
      options: (Array.isArray(r.choice) ? r.choice : Array.isArray(r.options) ? r.options : r.group === 'Needs you' && r.seen?.length ? r.seen : r.group === 'Needs you' && d.options?.length ? F.realOptions(d.options, 30) : [])
        .slice(0, 30)
        .map((o) => F.clean(o).slice(0, kind === 'eeo' ? 240 : 80)),
      // The row it's in, as the page numbers it ("Education 2"), plus its
      // section heading, step title and nearby instructions for full context.
      row: d.row?.name || '',
      section: F.clean(d.section || '').slice(0, 120),
      hint: F.clean(d.hint || '').slice(0, 240),
      step: F.clean(Flows.stepTitle(document) || '').slice(0, 120),
      // What a search list showed when nothing in it was taken: offered as
      // suggestions (you may still type your own).
      searched: Array.isArray(r.seen) ? r.seen.slice(0, 20).map((o) => F.clean(o).slice(0, 80)) : [],
      blank: (() => {
        try {
          if (isFile(d) && r.group === 'Filled') return !adapter.holds(d, r.values);
          return !!adapter.blank(d);
        } catch {
          return false;
        }
      })(),
    };
  }
  // openFromPanel started show(): wait up to 20 s for the profile and resume list.
  async function panelReady() {
    const until = Date.now() + 20_000;
    while ((!account || fill.disabled || busy) && Date.now() < until) await pause(200);
  }
  async function agentFill(opts = {}) {
    if (!openFromPanel()) return { ok: false, error: 'no_form', message: 'No application form in this frame.' };
    await panelReady();
    if (!account) return { ok: false, error: 'not_connected', message: F.clean(status.textContent) || 'The extension is not connected.' };
    if (fill.disabled || busy) return { ok: false, error: 'busy', message: 'The panel is still busy.' };
    if (opts.resumeId) {
      if (!account.resumes?.some((r) => r.id === opts.resumeId) && !localFor(opts.resumeId) && !unlisted(opts.resumeId))
        return { ok: false, error: 'no_resume', message: 'That resume is not in your account or your tailored resumes.' };
      ensureOption(opts.resumeId, 'Tailored resume');
    }
    const resumeId = picker.value;
    const assist = (Array.isArray(opts.assist) ? opts.assist : [])
      .filter((a) => typeof a?.label === 'string' && typeof a?.value === 'string')
      .slice(0, 20);
    const attach = (Array.isArray(opts.attach) ? opts.attach : [])
      .filter((a) => a?.target === 'resume' && (typeof a?.label === 'string' || typeof a?.id === 'string'))
      .slice(0, 5);
    const redo = (Array.isArray(opts.redo) ? opts.redo : [])
      .filter((a) => typeof a?.label === 'string' || typeof a?.id === 'string')
      .slice(0, 20);
    const outcome = await runFill({ drafts: !!opts.drafts, assist, attach, redo });
    if (!outcome) return { ok: false, error: 'page_changed', message: F.clean(status.textContent) || 'The page changed during the fill.' };
    if (outcome.drafting && opts.drafts) {
      // Allow both bounded draft attempts to finish before reporting blanks.
      await Promise.race([outcome.drafting, pause(90_000)]);
    }
    // Dropdowns still open whose options show only once opened (Workday's
    // "Select One"): read, nothing chosen, so the question put to you on
    // the Queue page offers the site's own choices.
    try {
      await peekChoices(outcome.records);
    } catch {}
    // `summary`: this step as the Queue page will show it for your approval
    // (agentSummary puts the steps together). The agreements the step won't
    // go on without are ticked, as auto-apply does: they're listed there for
    // you to read, and nothing is sent before you approve.
    let items;
    if (opts.summary) {
      const page = Number(opts.page) || 0;
      const title = F.clean(opts.title || '').slice(0, 200);
      items = itemsOf(outcome.records, page, title);
      const agreements = F.autoSummary(items).agreements.filter((a) => a.required && a.answer);
      try {
        await tickAgreements(agreements, page, items);
      } catch {}
      for (const r of outcome.records) {
        const it = summaryItem(r.d);
        if (r.group === 'Needs you' && it.kind === 'protected' && agreements.some((a) => F.clean(a.label) === F.clean(it.label)) && !adapter.blank(r.d))
          Object.assign(r, { group: 'Filled', reason: 'Agreement ticked: read it on the Queue page before you approve', action: null });
      }
    }
    return {
      ...(items ? { items, resume: outcome.resume ? { id: outcome.resume.id, title: outcome.resume.title, fileName: outcome.resume.fileName } : null } : {}),
      ok: true,
      url: location.href,
      ats,
      framed,
      step: step(),
      resumeId: tailoredFor(resumeId) ? '' : resumeId,
      status: F.clean(status.textContent),
      fields: outcome.records.map(agentRecord),
      // The answer matcher on this page: questions asked, answers typed.
      ...(outcome.matching ? { matching: outcome.matching } : {}),
    };
  }
  // The application as the Queue page shows it for your approval: every
  // step's items (from agentFill with `summary`), put together the way
  // auto-apply's own summary is.
  async function agentSummary(opts = {}) {
    const items = Array.isArray(opts.items) ? opts.items : [];
    const steps = (Array.isArray(opts.steps) ? opts.steps : []).map((t) => F.clean(t).slice(0, 200));
    const summary = summaryOf(items, opts.resume || null, steps);
    summary.pages = Math.max(1, Number(opts.pages) || 1);
    return { ok: true, summary };
  }
  // The apply agent's submit, one step: the approved application's answers
  // typed in and every field checked (checkApprovedStep). Nothing is
  // pressed here: the agent presses Next, and Submit on the last step, only
  // when this answers ok. `summary` comes from the worker, which reads the
  // approved one from the job board with this extension's own token.
  async function agentCheck(opts = {}) {
    if (!openFromPanel()) return { ok: false, error: 'no_form', message: 'No application form in this frame.' };
    await panelReady();
    if (!account) return { ok: false, error: 'not_connected', message: F.clean(status.textContent) || 'The extension is not connected.' };
    const summary = opts.summary;
    if (!summary || !Array.isArray(summary.fields)) return { ok: false, error: 'no_summary', message: 'The approved application is missing.' };
    const page = Number(opts.page) || 0;
    try {
      // The last step is the one the approved application ends on.
      const last = page === Math.max(1, Number(summary.pages) || 1) - 1;
      const replaced = opts.retypes ? [] : null;
      const final = await checkApprovedStep(summary, page, last, F.clean(opts.title || '').slice(0, 200), replaced);
      if (final && adapter.challenge()) return { ok: false, error: 'captcha', message: CAPTCHA_STOP };
      return { ok: true, final, ...(replaced?.length ? { replaced } : {}) };
    } catch (err) {
      // `page_changed`: the step was still drawing itself (Workday adds its
      // fields a few at a time); the agent waits for it and checks again.
      return { ok: false, error: err?.code || 'differs', message: 'Step ' + (page + 1) + ' (' + document.visibilityState + '). ' + explain(err), problems: err?.problems || [] };
    }
  }
  // ─── After you submit: offer to save the new answers ─────────────────────
  // Watches passively (never blocks or delays anything). When you submit an
  // application yourself, the custom questions you answered (on every step of
  // a multi-step form) are held across navigation. Only confirmed, directly
  // entered answers can be saved automatically. Other answers get a prompt.
  function companyName() {
    const parts = location.pathname.split('/').filter(Boolean);
    if (ats === 'ashby' || ats === 'lever') return parts[0] || '';
    if (ats === 'greenhouse')
      return new URLSearchParams(location.search).get('for') || (parts[0] !== 'embed' ? parts[0] : '') || '';
    if (ats === 'workday') return location.hostname.split('.')[0];
    // SmartRecruiters: /BoschGroup/744…, or /oneclick-ui/company/BoschGroup/… on its form.
    if (ats === 'smartrecruiters') return (parts[0] === 'oneclick-ui' ? parts[parts.indexOf('company') + 1] : parts[0]) || '';
    return location.hostname.replace(/^(?:www|careers|jobs|apply)\./, '').split('.')[0];
  }
  const entered = new WeakMap();
  function rememberChoice(e) {
    if (!e.isTrusted) return;
    if (e.target?.matches?.('input[type="radio"],input[type="checkbox"]')) {
      const el = e.target;
      entered.set(el, { value: el.value, checked: el.checked });
    }
    const button = e.target?.closest?.('.ashby-application-form-input-yesno button[data-option]');
    if (button) entered.set(button.parentElement, button);
  }
  function rememberInput(e) {
    const el = e.target;
    if (!e.isTrusted || !el?.matches?.('textarea, select, input:is([type="text"], [type="number"], :not([type]))')) return;
    entered.set(el, { value: el.value, checked: el.checked, index: el.selectedIndex });
  }
  function enteredByUser(d) {
    if (d.type === 'yesno') return d.members.some((m) => entered.get(m.parentElement) === m && m.getAttribute('aria-pressed') === 'true');
    const controls = ['radio', 'checkbox'].includes(d.type) ? d.members || [d.el] : [d.el];
    const selected = controls.filter((el) => !['radio', 'checkbox'].includes(d.type) || el.checked);
    return selected.length && selected.every((el) => {
      const last = entered.get(el);
      return last && last.value === el.value && last.checked === el.checked && last.index === el.selectedIndex;
    });
  }
  function typedAnswers() {
    const seen = new Set();
    const fields = adapter.collect();
    return fields
      .filter((d) => d.label && (F.classify(d).kind === 'question' || F.classify(d).group))
      .map((d) => {
        const question = F.clean(d.label).slice(0, 500);
        const answer = F.clean(adapter.answer(d) || '');
        if (drafted.has(question)) return { question, answer, drafted: true };
        const scope = F.reuseScope({ ...d, kind: 'question', single: (d.members?.length || 1) === 1 });
        const direct = scope && !inRow(d) && !d.picker && enteredByUser(d) &&
          fields.filter((other) => F.clean(other.label) === question).length === 1;
        return { question, answer, ...(direct ? { scope } : {}) };
      })
      .filter((a) => a.answer && a.answer.length <= 4000 && !seen.has(a.question) && seen.add(a.question));
  }
  function hold(submitted) {
    const answers = typedAnswers();
    if (!answers.length && !submitted) return;
    send({ type: 'autofill:holdAnswers', answers, company: jobCompany(), submitted }).catch(() => {});
  }
  // Final submission, on any ATS's wording: "Submit application", "Send",
  // "Apply", "Finish", "Complete application". A step button ("Next", "Save
  // and continue") only holds that step's answers for later.
  const finalWords = /^(?:submit|send|apply|finish|complete)\b|\bsubmit\b|\b(?:send|complete|finish) (?:my |your )?application\b/i;
  const stepWords = /^(?:next|continue|save and continue|save & continue|review)\b/i;
  const confirmation =
    /thank you for (?:applying|your application|your interest|submitting)|thanks for (?:applying|your application|your interest)|application (?:has been |was |is )?(?:submitted|received|sent|complete)|(?:we(?:'ve| have)|we) received your application|your application (?:has been )?(?:sent|submitted|received)|successfully (?:submitted|applied|received)/i;
  let watching = 0;
  // Single-page forms (Ashby, Workday) stay on this document: offer once the
  // page confirms the submission, never while the form is still being edited.
  function watchForConfirmation() {
    const mine = ++watching;
    const pageText = () => document.body?.innerText || '';
    // Text already on the page (a job description's "thank you for your
    // interest") isn't a confirmation.
    const already = confirmation.test(pageText());
    let tries = 0;
    const check = () => {
      if (mine !== watching || offered) return;
      const formGone = !adapter.collect().some((d) => ['text', 'textarea', 'email', 'combo', 'select', 'yesno', 'radio'].includes(d.type));
      if ((!already && confirmation.test(pageText())) || formGone) return void offerHeld();
      if (++tries < 20) setTimeout(check, 1000);
    };
    setTimeout(check, 1500);
  }
  function onSubmitLike(e) {
    try {
      submitLike(e);
    } catch {}
  }
  function submitLike(e) {
    if (!e.isTrusted || busy) return;
    const b =
      e.type === 'click' ? e.target?.closest?.('button,input[type=submit],[role=button]') : e.submitter;
    const words = F.clean(b?.textContent || b?.value || b?.getAttribute?.('aria-label') || '');
    // A form submitted by its "Next" button is a step, not the application.
    if (e.type === 'submit' && stepWords.test(words)) return;
    if (e.type === 'click') {
      if (!b || !words) return;
      if (stepWords.test(words)) return hold(false);
      if (!finalWords.test(words)) return;
    }
    hold(true);
    send({ type: 'tailor:submitted' }).catch(() => {});
    watchForConfirmation();
  }

  let offered = false;
  // ─── Applied: your tracker in Resumes for Job ─────────────────────────
  // After a submission this tab's Autofill attached a tailored resume to,
  // a confirmation page marks that application Applied (tools/track.py, then
  // a commit of only that folder and tracker.md, through the bridge).
  let appliedAsked = false;
  async function markApplied() {
    if (appliedAsked || !confirmation.test(document.body?.innerText || '')) return;
    appliedAsked = true;
    let r;
    try {
      r = await tailorApi('confirmApplied');
    } catch {
      return;
    }
    if (!r.changed) return;
    const card = element('div');
    card.className = 'card';
    card.setAttribute('role', 'status');
    const done = element('button', 'OK');
    done.onclick = (e) => e.isTrusted && card.remove();
    const row = element('div');
    row.className = 'row';
    row.append(done);
    card.append(element('h2', 'Marked as applied'), element('p', (r.label || 'Your tailored application') + ' is now “Applied” in your tracker.'), row);
    card.querySelector('h2').className = 'ok';
    shadow.append(card);
    setTimeout(() => card.remove(), 15000);
  }
  async function offerHeld() {
    markApplied();
    if (offered || window !== window.top && !document.querySelector('form')) return;
    let pending;
    try {
      pending = await api('takeAnswers');
    } catch {
      return;
    }
    if (!pending?.answers?.length) return;
    let bank;
    try {
      bank = account || (await api('getProfile'));
    } catch {
      return;
    }
    pending.answers = pending.answers.filter((a) => F.savedAnswer(a.question, bank.answers || [], pending.company || '') !== a.answer);
    if (!pending.answers.length || offered) return;
    offered = true;
    const { learnAnswers } = await chrome.storage.local.get({ learnAnswers: true });
    if (learnAnswers && pending.binding === bank.binding && confirmation.test(document.body?.innerText || '')) {
      const direct = pending.answers.filter((a) => !a.drafted && (a.scope === 'global' || (a.scope === 'company' && pending.company)));
      if (direct.length) {
        try {
          const answers = direct.map(({ question, answer, scope }) => ({ question, answer, ...(scope === 'company' ? { company: pending.company } : {}) }));
          const { saved } = await api('saveAnswers', { answers, binding: bank.binding });
          if (saved === answers.length) {
            pending.answers = pending.answers.filter((a) => !direct.includes(a));
            const notice = element('div');
            notice.className = 'card';
            notice.setAttribute('role', 'status');
            notice.textContent = 'Saved ' + saved + (saved === 1 ? ' answer' : ' answers') + ' for future applications. You can edit them in Settings.';
            shadow.append(notice);
            setTimeout(() => notice.remove(), 7000);
          }
        } catch {} // Keep the manual save card available on a failed save.
      }
    }
    if (!pending.answers.length) return;
    const card = element('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Save your answers');
    const n = pending.answers.length;
    const list = element('ul');
    const boxes = pending.answers.map((a) => {
      const item = element('li');
      const box = element('input');
      box.type = 'checkbox';
      box.checked = true;
      const lab = element('label');
      lab.append(box, a.question.length > 140 ? a.question.slice(0, 137) + '…' : a.question);
      const ans = element('p', a.answer.length > 160 ? a.answer.slice(0, 157) + '…' : a.answer);
      item.append(lab, ans);
      list.append(item);
      return { box, a };
    });
    const scope = element('label');
    scope.className = 'check';
    const scopeBox = element('input');
    scopeBox.type = 'checkbox';
    // An AI draft is about this company ("Why Stripe?"): kept for it alone
    // unless you untick this.
    scopeBox.checked = pending.answers.some((a) => a.drafted || a.scope === 'company');
    scope.append(scopeBox, pending.company ? 'Use only for ' + pending.company : 'Use only for this company');
    const msg = element('p', 'Next time a form asks the same question, it fills in by itself.');
    const keep = element('button', 'Save');
    keep.className = 'main';
    const skip = element('button', 'Not now');
    const row = element('div');
    row.className = 'row';
    row.append(keep, skip);
    const cardHead = element('div');
    cardHead.className = 'head';
    cardHead.append(element('h2', 'Save ' + n + (n === 1 ? ' new answer?' : ' new answers?')));
    card.append(cardHead, msg, list, scope, row);
    skip.onclick = (ev) => ev.isTrusted && card.remove();
    keep.onclick = async (ev) => {
      if (!ev.isTrusted) return;
      const chosen = boxes.filter((b) => b.box.checked).map((b) => ({
        ...b.a,
        ...(scopeBox.checked && pending.company ? { company: pending.company } : {}),
      }));
      if (!chosen.length) return card.remove();
      keep.disabled = skip.disabled = true;
      try {
        // A fresh page (after submit) hasn't loaded the account yet.
        const binding = bank.binding;
        const { saved } = await api('saveAnswers', { answers: chosen, binding });
        card.replaceChildren(element('h2', 'Saved ' + saved + (saved === 1 ? ' answer' : ' answers')));
        card.querySelector('h2').className = 'ok';
        setTimeout(() => card.remove(), 2500);
      } catch (err) {
        msg.textContent = explain(err);
        keep.disabled = skip.disabled = false;
      }
    };
    shadow.append(card);
    open.hidden = true;
    panel.hidden = true;
  }

  // ─── Auto-apply (autoapply.js) ──────────────────────────────────────────
  // In a window the extension's worker opened for a job you queued with
  // Auto-apply on the job board. Runs are started only by the worker (never
  // by a page), on any site: apply-flows.js knows the systems it can do
  // precisely; elsewhere it is careful, and stops when it isn't sure.
  //  · fill: walks the application step by step. When the site asks, it
  //    signs in, or creates the account, with your job-site login
  //    (autofill-login.js, autofill-account.js) and lets Gmail fill an
  //    emailed code (autofill-codes.js). It fills each step as "Fill this
  //    page" does (AI drafts included) and presses Next, up to the last
  //    step, which it never sends. A step that won't go on without an
  //    agreement gets it ticked (nothing is sent), and it's listed. Then a
  //    summary of every step goes to the job board, to wait for your
  //    approval.
  //  · submit: once you approved it, walks the same steps again, types
  //    your approved answers, checks every field holds what you approved,
  //    ticks the agreements you read, and presses the last step's Submit.
  //    Anything different, a CAPTCHA, or no clear button, and it stops and
  //    leaves the application to you.
  const Flows = globalThis.ApplyFlows;
  const CAPTCHA_STOP = 'This application has an “I’m not a robot” check, so auto-apply leaves it to you. Use Open to apply yourself.';
  const PICKED_GONE = 'The resume you picked is no longer on your Resumes page. Pick another on the Queue page and press Retry.';
  const APPROVED_GONE = 'The resume you approved is no longer on your Resumes page. Press Retry to fill it again.';
  const TAILORED_GONE = 'The tailored resume for this job isn’t on your job board. Tailor it on the Resumes page, or pick another resume on the Queue page and press Retry.';
  // The job's company as the board lists it, for an auto-apply run
  // (Bosch Group on SmartRecruiters' /oneclick-ui/ page).
  let autoCompany = '';
  // The company an application goes to: the board's, else the page's
  // (its posting, then its address). A job added by its link on a hiring
  // system's address may carry only the system's name ("Smartrecruiters").
  function jobCompany() {
    const bare = (s) => F.clean(s).toLowerCase().replace(/[^a-z0-9]/g, '');
    const board = autoCompany && bare(autoCompany) !== bare(ats) ? autoCompany : '';
    return board || F.clean(globalThis.__jobPage?.state?.()?.company || '') || companyName();
  }
  let autoTask = '', // the queue item this page works on
    autoClicked = null, // { id, at } once Submit was pressed on this page
    autoResume; // the resume this page attaches, once chosen
  const report = (msg) => send({ type: 'autoapply:report', ...msg });
  const isFile = (d) => d.type === 'file' || d.type === 'drop';
  // What the summary calls a control, and what it holds as the page shows it.
  function itemLabel(d) {
    return ['resume', 'coverLetter'].includes(F.classify(d).kind) ? F.attachmentLabel(d) : F.fieldPrompt(d);
  }
  function shownValue(d) {
    try {
      return F.clean(adapter.read(d));
    } catch {
      return '';
    }
  }
  // The same with its line breaks: a cover letter keeps its paragraphs from
  // the fill to your approval to what is sent.
  function shownText(d) {
    try {
      return String(adapter.read(d) ?? '').trim();
    } catch {
      return '';
    }
  }
  function summaryItem(d) {
    return {
      label: itemLabel(d),
      type: d.type,
      required: !!d.required,
      kind: F.classify(d).kind,
      ...(inRow(d) ? { row: true } : {}),
      ...(F.classify(d).group ? { groupQuestion: true } : {}),
      options: d.options || [],
      ...(d.picker ? { picker: true } : {}),
      single: (d.members?.length || 1) === 1,
      value: d.type === 'textarea' ? shownText(d) : shownValue(d),
      ...(d.question ? { question: d.question } : {}),
    };
  }
  const appFields = () => {
    try {
      return adapter.collect();
    } catch {
      return [];
    }
  };
  // The page's controls, each with its summary key (`page`: the step).
  function keyed(page = 0, fields = appFields()) {
    const keys = F.summaryKeys(fields.map((d) => ({ label: itemLabel(d), type: d.type, page })));
    return fields.map((d, i) => [d, keys[i]]);
  }
  function itemsOf(records, page, step) {
    return records.map((r) => {
      const d = freshField(r);
      const item = summaryItem(d);
      if (!item.options.length && r.options?.length) item.options = r.options;
      if (isFile(d)) {
        item.attachment = r.attachment || F.classify(d).kind;
        if (!item.value && r.group === 'Filled') item.value = F.clean(r.values?.[0]);
      }
      if (r.letter) item.letter = r.letter;
      return { ...item, group: r.group, reason: r.reason || '', page, step };
    });
  }
  function summaryOf(items, resume, steps) {
    const summary = F.autoSummary(items, {
      url: location.href,
      title: pageTitle(),
      company: jobCompany(),
      resume: resume ? { id: resume.id, name: resume.title || resume.fileName } : null,
      filledAt: new Date().toISOString(),
    });
    summary.steps = steps.slice(0, 20);
    const signIn = globalThis.__jobSignIn;
    if (signIn?.created || signIn?.state === 'created' || signIn?.triedCreate)
      summary.account = { site: signIn.site || location.hostname, created: true, terms: (signIn.terms || []).slice(0, 10) };
    return summary;
  }
  // Opens the panel (it shows what's happening, should you look at the
  // window) and loads your profile and resumes, once per page. `picked`:
  // the resume to attach (undefined: the best match for this job; '': none).
  // The company's tailored resume on your job board, for a queue item that
  // asks for it: its own copy, or none. Never another resume. The list is read
  // again once when the panel's copy doesn't have it (saved a moment ago).
  async function companyTailored(company) {
    const want = norm(company);
    const find = () => (want ? localTailored.find((l) => norm(l.company) === want) : null);
    let t = find();
    if (!t) {
      localTailored = (await api('tailored', { binding: account.binding })).tailored || [];
      t = find();
    }
    if (!t) throw new Error(TAILORED_GONE);
    return t.id;
  }
  async function ready(picked, gone) {
    activate();
    if (!account) await show();
    if (!account) throw new Error(status.textContent || 'Couldn’t load your profile.');
    if (autoResume !== undefined) return autoResume;
    // `picked` as { company }: a queue item that asks for its company's tailored resume.
    if (picked && typeof picked === 'object') {
      const id = await companyTailored(picked.company || jobCompany());
      if (picker.has(id)) picker.value = id;
      return (autoResume = id);
    }
    let resumeId = picked;
    // A resume uploaded on the board a moment ago may not be in the list
    // the panel opened with: read it again once before saying it's gone.
    if (resumeId && !rankedIds.includes(resumeId) && !localFor(resumeId))
      await api('getProfile', { binding: account.binding, fresh: true }).then(syncResumes, () => {});
    if (resumeId === undefined) resumeId = rankedIds.includes(picker.value) ? picker.value : rankedIds[0] || '';
    else if (resumeId && !rankedIds.includes(resumeId) && !localFor(resumeId) && !unlisted(resumeId))
      throw new Error(resumeId.startsWith('local:') ? TAILORED_GONE : gone);
    if (unlisted(resumeId)) ensureOption(resumeId, 'Tailored resume');
    else picker.value = resumeId;
    return (autoResume = resumeId);
  }
  const labelKey = (d) => F.clean(itemLabel(d)).slice(0, 400).toLowerCase();
  // The answers kept with a job: yours (typed on the Queue page) and the AI
  // drafts kept from its last fill (`ai: true`).
  function splitAnswers(answers) {
    const list = (Array.isArray(answers) ? answers : []).filter(
      (a) =>
        a && typeof a.label === 'string' && typeof a.value === 'string' && a.value.trim() &&
        // "yes" to a cover letter isn't one: the AI writes it.
        (!F.coverLetterBox({ type: 'textarea', label: a.label }) || F.readsAsLetter(a.value))
    );
    const drafts = list.filter((a) => a.ai === true);
    return { own: list.filter((a) => a.ai !== true), drafts, keep: new Set(drafts.map((a) => F.clean(a.label).slice(0, 400).toLowerCase())) };
  }
  // Finds an answer kept with the job for a control: by its exact place
  // (its step, label, type and which of the same label it is, as the
  // summary names it) when the answer carries one, else by its question.
  function answerFinder(answers) {
    const exact = new Map(),
      loose = new Map();
    for (const a of answers || []) {
      if (a.type) exact.set(F.entryKey({ label: a.label, type: a.type, n: Number(a.n) || 0, page: Number(a.page) || 0 }), a.value);
      else loose.set(F.clean(a.label).slice(0, 400).toLowerCase(), a.value);
    }
    return (d, key) => (key && exact.get(key)) || loose.get(labelKey(d));
  }
  // Answers you typed for this job on the Queue page, for the questions an
  // earlier fill couldn't answer: typed into the same question, whatever it
  // is (your own answer, never a guess). An AI draft there gives way.
  // `ai`: AI drafts kept from the job's last fill, typed again (still
  // listed as AI drafts) into the same questions, only where they're empty.
  async function applyAnswers(records, answers, { ai = false, page = 0 } = {}) {
    if (!answers?.length) return 0;
    const find = answerFinder(answers);
    const keys = F.summaryKeys(records.map((r) => ({ label: itemLabel(freshField(r)), type: r.d.type, page })));
    let n = 0;
    for (const [i, r] of records.entries()) {
      const d = r.d;
      if (isFile(d) || !d.el?.isConnected) continue;
      const value = find(d, keys[i]);
      if (!value) continue;
      let ok = shownValue(d) === F.clean(value);
      const values = F.loosely([value]);
      try {
        if (!ok && adapter.blank(d)) ok = await adapter.write(d, values, null, () => true, { own: !ai });
        else if (!ok && !ai && r.group === 'AI drafts' && r.draft) ok = await adapter.replace(d, r.draft, value, () => true);
      } catch {}
      if (!ok && values.choices?.length) {
        r.options = values.choices;
        r.reason = '“' + F.clean(value).slice(0, 60) + '” has more choices under it: pick one of them on the Queue page';
        continue;
      }
      if (ok && ai) {
        Object.assign(r, { group: 'AI drafts', values: [value], draft: value, action: null, reason: 'AI draft from the last fill, read before submitting' });
        drafted.add(F.clean(r.d.label).slice(0, 500));
        n++;
      } else if (ok) {
        Object.assign(r, { group: 'Filled', values: [value], reason: 'Your answer from the Queue page', action: null });
        n++;
      } else r.reason = ai ? 'The AI draft from the last fill didn’t fit here: answer it yourself' : 'Couldn’t type your answer from the Queue page here: answer it yourself';
    }
    return n;
  }

  // ─── The walk ────────────────────────────────────────────────────────
  async function waitFor(test, ms, every = 500) {
    for (const start = Date.now(); Date.now() - start < ms; await pause(every)) {
      try {
        if (test()) return true;
      } catch {}
    }
    try {
      return !!test();
    } catch {
      return false;
    }
  }
  const SIGN_IN_STOPS = ['failed', 'captcha', 'no-login', 'needs-account', 'needs-verify'];
  // A closed posting's own words (NetApp on Eightfold: "The job you are
  // looking for may have closed.").
  const CLOSED =
    /\b(?:this |the )?(?:job|position|posting|role|opening|requisition)(?: you are looking for| you're looking for)? (?:has|may have|is no longer|was|has been) (?:closed|expired|filled|been filled|no longer (?:available|open|accepting applications))\b[^.]{0,60}|\bno longer (?:accepting applications|available)\b|\bthis job has expired\b|\bjob (?:not found|is closed)\b/i;
  function signInStop() {
    const s = globalThis.__jobSignIn;
    if (s && SIGN_IN_STOPS.includes(s.state)) throw new Error(s.message || 'Couldn’t sign in here. Use Open to do it yourself.');
  }
  const shows = (el) => !!el && el.isConnected && !!(el.offsetWidth || el.offsetHeight || el.getClientRects?.().length);
  const passwordForm = () => [...document.querySelectorAll('input[type="password"]')].some(shows);
  // Where the page is: its address, step title and first fields.
  const signature = () =>
    [location.href, Flows.stepTitle(document), appFields().slice(0, 3).map((d) => d.el?.id || d.label).join(',')].join('|');
  // Oracle Recruiting's first step: your email and its terms, then Next.
  // The terms are the site's own, ticked only when you allowed accounts
  // (Workday's are the same); its honey-pot box is never filled. True once
  // Next was pressed.
  let oracleTries = 0;
  async function oracleEmailStep() {
    if (Flows.system(location.href) !== 'oracle') return false;
    const email = [...document.querySelectorAll('input[name="primary-email"],input[type="email"]')].find(shows);
    if (!email) return false;
    // Still here after Next: Oracle didn't take it, and trying again won't help.
    if (oracleTries++ > 0) {
      const said = [...document.querySelectorAll('[role="alert"],.input-row__error,[class*="error" i]')].map((n) => F.clean(n.textContent)).find(Boolean);
      throw new Error((said ? `Oracle says: “${said.slice(0, 200)}” ` : 'Oracle didn’t go past its email step. ') + 'Use Open to apply yourself.');
    }
    const account = await api('getProfile').catch(() => null);
    const own = F.clean(account?.profile?.contact?.email || account?.user?.email || '');
    if (!own) throw new Error('Oracle asks for your email first, and your profile has none. Add it on the Profile page.');
    const terms = document.querySelector('#legal-disclaimer-checkbox');
    if (terms && !terms.checked && globalThis.__jobAutoRun?.accounts === false)
      throw new Error('Oracle asks you to agree to its terms first. Turn on account creation in the extension, or use Open.');
    if (!(await adapter.write({ el: email, anchor: email, type: 'email', label: 'Email Address', options: [] }, [own], null, () => true)))
      throw new Error('Couldn’t type your email into Oracle’s first step. Use Open to apply yourself.');
    if (terms && !terms.checked) (terms.closest('label') || terms).click();
    if (terms && !terms.checked) throw new Error('Couldn’t tick Oracle’s terms. Use Open to do it yourself.');
    const next = Flows.nextButton(document);
    if (!next) return false;
    Flows.press(next);
    await pause(4000);
    return true;
  }
  // Presses a step's button and waits for the next step (on this page; a
  // new page ends this script, and the worker sends the run on to it).
  async function goOn(button, step) {
    const before = signature();
    Flows.press(button);
    const moved = await waitFor(() => signature() !== before, 20000, 400);
    if (!moved) {
      const why = adapter.formError();
      throw new Error(
        why ? `The site didn’t accept “${step}”: ${why}` : `Pressing Next on “${step}” didn’t move on. Use Open to finish it yourself.`
      );
    }
    await pause(1200);
  }
  // Workday opens a saved application where you left it: back to its
  // first step, so every step is filled and checked.
  async function toFirstStep() {
    if (Flows.system(location.href) !== 'workday') return;
    for (let i = 0; i < 8; i++) {
      const back = Flows.workdayBack(document);
      if (!shows(back) || back.disabled) return;
      await goOn(back, Flows.stepTitle(document) || 'this step');
    }
  }
  // Agreements a step lists: ticked with the answer that agrees, checked,
  // and marked on the summary's items (`ticked`) when given.
  async function tickAgreements(list, page, items) {
    if (!list.length) return;
    const byKey = new Map(keyed(page).map(([d, key]) => [key, d]));
    const keys = items ? F.summaryKeys(items) : [];
    for (const a of list) {
      const key = F.entryKey({ ...a, page });
      const d = byKey.get(key);
      // A dropdown whose options show only once it's open (Coinbase's
      // "Please confirm receipt…", one choice): read from its open list, as
      // the fill read it. One already holding the approved answer is fine.
      let item = d ? summaryItem(d) : null;
      if (item && !item.options.length && (d.type === 'combo' || d.picker) && shownValue(d) !== F.clean(a.answer))
        item = { ...item, options: F.realOptions(await adapter.peekOptions(d, () => d.el.isConnected).catch(() => []), 250) };
      const noticeChanged = F.pointerBox(a.label) &&
        (!item || F.clean(item.question) !== F.clean(a.question) || F.agreementAnswer(item) !== a.answer);
      if (!d || noticeChanged || (shownValue(d) !== F.clean(a.answer) && F.agreementAnswer(item) !== a.answer))
        throw stopped('An agreement changed on the form: “' + F.clean(a.label).slice(0, 80) + '”.', {
          problems: [problemOf({ ...a, page }, 'This agreement changed on the form', '')],
          retry: true,
        });
      if (shownValue(d) !== F.clean(a.answer)) await adapter.write(d, [a.answer], null, () => true, { own: true });
      await pause(150);
      if (!adapter.holds(d, [a.answer])) throw stopped('Couldn’t tick “' + F.clean(a.label).slice(0, 80) + '”.', { retry: true });
      const i = keys.indexOf(key);
      if (i >= 0) items[i].ticked = true;
    }
  }

  async function walk(task) {
    const submit = task.type === 'autoapply:submit';
    if (submit && (!task.summary || !Array.isArray(task.summary.fields)))
      throw new Error('The approved application is missing. Press Retry.');
    // The sign-in helpers act for this run from now on.
    globalThis.__jobAutoRun = { id: task.id, accounts: task.accounts !== false };
    // An account made on an earlier page of this run: still to verify, and
    // for the summary.
    if (task.account?.created && !globalThis.__jobSignIn?.created)
      globalThis.__jobSignIn = { ...(globalThis.__jobSignIn || {}), created: true, site: task.account.site, terms: task.account.terms || [] };
    // Sign-in or sign-up tried on this site's previous page, in this run.
    try {
      const kept = JSON.parse(sessionStorage.getItem('jobAutoSignIn:' + task.id) || 'null');
      if (kept && typeof kept === 'object')
        globalThis.__jobSignIn = {
          ...(globalThis.__jobSignIn || {}),
          ...(kept.triedCreate ? { triedCreate: true } : {}),
          ...(kept.triedSignIn ? { triedSignIn: true } : {}),
          ...(typeof kept.locked === 'string' && kept.locked ? { locked: kept.locked.slice(0, 300) } : {}),
        };
    } catch {}
    let accountSent = !!task.account?.created;
    const sendAccount = async () => {
      const s = globalThis.__jobSignIn;
      if (accountSent || !s?.created) return;
      accountSent = true;
      await report({ id: task.id, stage: 'account', site: s.site || location.hostname, terms: (s.terms || []).slice(0, 10) }).catch(() => {});
    };
    globalThis.__jobAccountStep?.();
    globalThis.__jobWorkdayStep?.();
    let page = Number(task.page) || 0;
    const items = submit ? [] : Array.isArray(task.sections) ? [...task.sections] : [];
    const steps = Array.isArray(task.steps) ? [...task.steps] : [];
    const answers = splitAnswers(task.answers);
    // Since the page last moved on (a sign-in, a start button): the form
    // gets 25 s from then to show.
    let started = Date.now();
    // How often each step (its title and fields) has come round, and how
    // often this page's Apply button was pressed.
    const repeats = new Map();
    let startPresses = 0;
    let first = true;
    for (let turn = 0; turn < 80; turn++) {
      await settle(() => true);
      signInStop();
      // A sign-in or sign-up form: the sign-in helpers handle it.
      if (passwordForm()) {
        status.textContent = 'Signing in with your job-site login…';
        globalThis.__jobAccountStep?.();
        globalThis.__jobWorkdayStep?.();
        // 45 s to sign in; longer while it waits for a verification email,
        // or for you to sign in yourself (its window is brought to you).
        let deadline = Date.now() + 45000;
        let told = false;
        await waitFor(() => {
          const s = globalThis.__jobSignIn;
          if (s?.state === 'verifying') deadline = Math.max(deadline, Date.now() + 30000);
          if (s?.state === 'your-turn') {
            deadline = Math.max(deadline, Number(s.until) || 0);
            if (!told) {
              told = true;
              report({ id: task.id, stage: 'your-turn' }).catch(() => {});
            }
          }
          return !passwordForm() || SIGN_IN_STOPS.includes(s?.state) || Date.now() > deadline;
        }, 600000);
        await sendAccount();
        signInStop();
        if (passwordForm()) {
          const said = globalThis.__jobSignIn?.message;
          throw new Error(said || 'Signing in didn’t finish here. Use Open to sign in yourself.');
        }
        started = Date.now();
        await pause(1500);
        continue;
      }
      if (adapter.challenge()) throw new Error(CAPTCHA_STOP);
      // An emailed code: Gmail fills it (autofill-codes.js), then its button.
      const code = Flows.codeBox(document);
      if (code && appFields().length < 4) {
        status.textContent = 'Waiting for the code the site emailed (read from Gmail)…';
        const got = await waitFor(
          () => !code.isConnected || !!code.value || ['unavailable', 'none'].includes(globalThis.__jobCodeState?.state),
          240000,
          1000
        );
        if (globalThis.__jobCodeState?.state === 'unavailable')
          throw new Error('The site emailed you a code, and Gmail isn’t connected on the job board, so auto-apply can’t read it. Connect Gmail (Alerts & Connectors), or use Open and enter it yourself.');
        if (!got || (code.isConnected && !code.value))
          throw new Error('The site emailed a code that didn’t come through Gmail. Use Open and enter it yourself.');
        if (code.isConnected) {
          await pause(800);
          Flows.codeButton(document)?.click();
        }
        await pause(3000);
        continue;
      }
      const fields = appFields();
      const final = Flows.isFinal(document);
      if (!fields.length && (!final || page === 0)) {
        if (Flows.waitingForEmail(document)) {
          // The site's verify link is opened from Gmail (autofill-codes.js);
          // then the application starts over, signed in.
          status.textContent = 'Waiting for the verification email (opened from Gmail)…';
          await sendAccount();
          // Look in Gmail now, whatever words this page uses for it
          // (autofill-codes.js only starts by itself on its own wording).
          globalThis.__jobVerifyAgain?.(true);
          await waitFor(() => ['opened', 'unavailable', 'none'].includes(globalThis.__jobVerify?.state), 240000, 1000);
          const v = globalThis.__jobVerify?.state;
          if (v !== 'opened')
            throw new Error(
              'The site sent you a verification email' +
                (v === 'unavailable' ? '. ' + (globalThis.__jobVerify.message || 'Gmail lookup failed') : ' that didn’t come through Gmail') +
                '. Open its link from your inbox (check spam too), then press Retry.'
            );
          await pause(9000);
          if (task.entry) return void location.assign(task.entry);
          started = Date.now();
          continue;
        }
        const start = Flows.startButton(document);
        // At most twice on a page: a button that opens nothing here (Coinbase's
        // "Apply now" opened Greenhouse in a new tab, pressed again and again).
        if (start && startPresses < 2) {
          startPresses++;
          // A link to the application on another page, maybe in a new tab:
          // followed in this tab, where the run goes on.
          const href = start.matches?.('a[href]') ? start.href : '';
          if (/^https:/i.test(href) && (start.target === '_blank' || new URL(href).origin !== location.origin)) {
            status.textContent = 'Opening the application form…';
            return void location.assign(href);
          }
          Flows.press(start);
          started = Date.now();
          await pause(3000);
          continue;
        }
        // The form is another system's page in a frame here: open that page.
        const framed = Flows.applicationFrame(document);
        if (framed && framed !== location.href) {
          status.textContent = 'Opening the application form…';
          return void location.assign(framed);
        }
        // Oracle's first step asks only your email (and its terms).
        if (await oracleEmailStep()) {
          started = Date.now();
          continue;
        }
        if (Date.now() - started < 25000) {
          await pause(1500);
          continue;
        }
        // A posting the board still lists but the company has closed.
        const closed = CLOSED.exec(document.body?.innerText || '');
        if (closed) throw new Error(`This job seems to have closed (the page says “${F.clean(closed[0]).slice(0, 120)}”). Skip it, or check with Open.`);
        throw new Error('Couldn’t find the application form on this page. Use Open to apply yourself.');
      }
      if (first && page === 0) {
        let count = fields.length;
        for (let i = 0; i < 8; i++) {
          await pause(1500);
          const now = appFields().length;
          if (now === count) break;
          count = now;
        }
        await toFirstStep();
      }
      first = false;
      const title = Flows.stepTitle(document) || `Step ${page + 1}`;
      const shape = title + '|' + appFields().map((d) => F.clean(d.label).slice(0, 40)).join(',');
      repeats.set(shape, (repeats.get(shape) || 0) + 1);
      if (repeats.get(shape) > 2) {
        const why = adapter.formError();
        throw new Error(
          (why ? `The site didn’t accept “${title}”: ${why}` : `The site kept showing “${title}” after Next.`) + ' Use Open to finish it yourself.'
        );
      }
      if (submit) {
        // A step found by its title (Workday reopens where you left off).
        const at = (task.summary.steps || []).indexOf(title);
        if (at >= 0) page = at;
        if (await submitStep(task, page, Flows.isFinal(document), title)) return;
      } else {
        steps[page] = title;
        if (await fillStep(task, page, Flows.isFinal(document), title, items, steps, answers)) return;
      }
      page++;
    }
    throw new Error('This application has more steps than auto-apply goes through. Use Open to finish it.');
  }

  // Dropdowns still to answer whose options show only once open (Workday's,
  // its search pickers): opened, read and closed, nothing chosen, so the job
  // board lists them for you to pick from.
  async function peekChoices(records) {
    for (const r of records) {
      const d = freshField(r);
      if (r.options?.length || d.options?.length || !(d.type === 'combo' || d.picker)) continue;
      if (r.group !== 'Needs you' || !d.el?.isConnected || !adapter.blank(d)) continue;
      try {
        const options = F.realOptions(await adapter.peekOptions(d, () => d.el.isConnected), 250);
        if (options.length >= 2 || (options.length === 1 && F.classify(d).kind === 'protected')) r.options = options;
      } catch {}
      await pause(150);
    }
  }
  async function fillStep(task, page, final, title, items, steps, answers) {
    const resumeId = await ready(task.resumeTailored === true ? { company: task.company || jobCompany() } : task.resumeId || undefined, PICKED_GONE);
    status.textContent = final ? 'Filling the last step…' : `Filling “${title}”…`;
    const own = answers.own.filter((a) => a.page === undefined || (Number(a.page) || 0) === page);
    const out = await runFill({ auto: true, resumeId, keepDrafts: answers.keep, answers: own, page });
    if (!out) throw new Error('The page changed while it was being filled. Press Retry to try again.');
    // The AI drafts, at most 2½ minutes.
    if (out.drafting) await Promise.race([out.drafting, pause(150_000)]);
    await applyAnswers(out.records, answers.drafts, { ai: true, page });
    await applyAnswers(out.records, own, { page });
    await peekChoices(out.records);
    await pause(800);
    const mine = itemsOf(out.records, page, title);
    const check = F.autoSummary(mine);
    // The last step, as the page is now that it's filled: Rippling's Apply
    // is held back until its form is complete, so it looked like a middle
    // step before (and "couldn't find how to go on" after).
    const last = final || Flows.isFinal(document) || (!Flows.nextButton(document) && !!Flows.pendingSubmit(document));
    if (last || check.missing.length) {
      // The last step (never sent), or a required question nothing
      // answered: the summary goes to the job board.
      const summary = summaryOf([...items, ...mine], out.resume, steps);
      summary.pages = page + 1;
      if (!summary.account && task.account?.created) summary.account = { ...task.account, created: true };
      await report({ id: task.id, stage: 'filled', summary });
      status.textContent = last
        ? 'Filled. Read it and press Submit on the job board’s Queue page to send it.'
        : 'Stopped: a required question needs your answer on the Queue page.';
      return true;
    }
    // Agreements this step won't go on without: ticked (nothing is sent).
    await tickAgreements(
      check.agreements.filter((a) => a.required && a.answer),
      page,
      mine
    );
    const next = Flows.nextButton(document);
    if (!next) throw new Error(`Couldn’t find how to go on from “${title}”. Use Open to finish it yourself.`);
    const go = await report({ id: task.id, stage: 'step', page, items: mine, title });
    if (!go?.ok) throw new Error('Auto-apply stopped. Press Retry.');
    items.push(...mine);
    await goOn(next, title);
    return false;
  }

  // What a field holds now, for the check against your approval. A choice
  // you approved among boxes ("No, I do not have a disability…") that the
  // page now draws as boxes apart, each its own field under the question:
  // the choices ticked among all of them.
  function choiceValue(d, f, here, grouped) {
    const approved = F.clean(f.value);
    if (d.type !== 'checkbox' || (d.members?.length || 1) > 1 || !approved || /^checked$/i.test(approved)) return F.clean(adapter.read(d));
    const labelOf = (x) => F.summaryKeys([{ label: itemLabel(x), type: x.type }])[0].replace(/\|\d+$/, '');
    const label = labelOf(d);
    const apart = here.filter(([x]) => x.type === 'checkbox' && (x.members?.length || 1) === 1 && labelOf(x) === label);
    if (apart.length < 2) return F.clean(adapter.read(d));
    const picked = [];
    for (const [box, key] of apart) {
      const value = F.clean(adapter.read(box));
      const option = F.clean(box.options?.[0]);
      if (value && (!option || !/^checked$/i.test(value))) return '';
      if (value) picked.push(option);
      grouped.add(key);
    }
    return picked.join('; ');
  }
  // One step of an approved application, before anything is pressed: every
  // approved answer typed into its own field, every field checked against
  // what you approved (a new required question stops it), and the
  // agreements you read ticked. Throws `stopped(...)` with the problems.
  // Returns whether this is the last step. Used by auto-apply's submit and
  // by the apply agent's (agentCheck).
  // `replaced` (the apply agent only): a list to put boxes in whose old
  // answer was replaced by one you changed before approving. Text put in by
  // a script can show without the site noticing, and the old answer would be
  // what is sent: the agent types those again with real keys and checks the
  // step once more. Auto-apply can't type, so for it the check stops instead.
  async function checkApprovedStep(summary, page, final, title, replaced = null) {
    const onPage = (e) => (Number(e.page) || 0) === page;
    const pages = Number(summary.pages) || 1;
    if (!final && page === pages - 1 && !Flows.nextButton(document) && Flows.pendingSubmit(document)) final = true;
    if (final !== (page === pages - 1))
      throw new Error('The form isn’t what you approved any more (its steps changed). Press Retry to fill it again.');
    const resumeId = await ready(summary.resume?.id || '', APPROVED_GONE);
    status.textContent = final ? 'Auto-apply is sending the application you approved…' : `Checking “${title}”…`;
    const fields = summary.fields.filter(onPage);
    // Every approved answer goes into its own field first (an answer you
    // edited on the Queue page included), before anything from the
    // profile; then the check below.
    const approved = fields.filter((f) => !isFile(f) && f.value).map((f) => ({ label: f.label, type: f.type, n: f.n || 0, page, value: f.value }));
    // The AI cover letter you approved, by its id: a letter never changes.
    const letter = fields.find((f) => isFile(f) && f.letter)?.letter || '';
    const out = await runFill({ auto: true, sending: true, drafts: false, resumeId, letter, answers: approved, page });
    if (!out) throw Object.assign(new Error('The page changed while it was being filled. Press Retry to try again.'), { code: 'page_changed' });
    await pause(600);
    // Your approved answers where the fill still left a box empty.
    // Something else already in a box is never replaced: the check stops.
    // Except an answer you changed on the Queue page: Workday keeps a draft
    // on its side, so the box comes back with the old answer you replaced.
    const wanted = new Map(approved.map((f) => [F.entryKey(f), f]));
    const edited = new Set(fields.filter((f) => f.edited).map((f) => F.entryKey({ ...f, page })));
    const replaceable = (d, key) =>
      !!replaced && edited.has(key) && !d.picker &&
      (['text', 'textarea'].includes(d.type) ? !!d.el.id : ['combo', 'select', 'radio'].includes(d.type));
    // Workday may mount an explanation only after its parent dropdown
    // settles, or replace it with an empty control when the draft loads.
    // Recollect on each pass. Never reuse a detached element or replace a
    // nonempty answer. The full comparison below still decides whether to go on.
    async function restoreBlanks(retry = false) {
      for (const [d, key] of keyed(page)) {
        const f = wanted.get(key);
        if (!f || (retry && !['text', 'textarea', 'combo', 'select'].includes(d.type))) continue;
        if (d.el?.isConnected === false || F.approvedValueMatches(d, f.value, shownValue(d))) continue;
        const old = !adapter.blank(d);
        if (old && !replaceable(d, key)) continue;
        try {
          if (old) {
            const done = await adapter.replaceOwn(d, [f.value]);
            if (done && ['text', 'textarea'].includes(d.type) && !replaced.some((r) => r.id === d.el.id)) replaced.push({ id: d.el.id, label: itemLabel(d) });
          } else await adapter.write(d, [f.value], null, () => true, { own: true });
        } catch {}
      }
    }
    await restoreBlanks();
    // Every field as you approved it (uploads can take a moment to show).
    const required = (summary.agreements || []).filter((a) => onPage(a) && a.required && a.answer);
    const known = new Set([...fields, ...required].map((e) => F.entryKey({ ...e, page })));
    function differences() {
      const differs = [];
      // Fail closed if collection or reading throws. A failed read is not an empty answer.
      const here = keyed(page, adapter.collect());
      const grouped = new Set();
      const byKey = new Map(here.map(([d, key]) => [key, d]));
      for (const f of fields) {
        if (isFile(f)) {
          // From this run's own fill, whose check knows Greenhouse swaps the
          // input for a file chip once a file is attached.
          const rec = out.records.find((r) => isFile(r.d) && F.classify(r.d).kind === f.attachment);
          const now = !rec ? '' : (rec.group === 'Filled' && F.clean(rec.values?.[0])) || shownValue(rec.d);
          if (!!now !== !!f.value || (now && f.value && now !== F.clean(f.value) && !now.includes(F.clean(f.value))))
            differs.push(problemOf({ ...f, page }, now ? 'A different file is attached' : 'The file didn’t attach', now));
          continue;
        }
        const d = byKey.get(F.entryKey({ ...f, page }));
        const now = d ? choiceValue(d, f, here, grouped) : '';
        if (d ? !F.approvedValueMatches(d, f.value, now) : f.value || f.required)
          differs.push(
            problemOf(
              { ...f, page },
              !d ? 'It’s gone from the form'
                : !now ? 'The form left it empty'
                : f.value ? 'The answer changed'
                : 'You approved it blank, and the form now shows “' + now.slice(0, 40) + '”',
              now
            )
          );
      }
      // Only exempt boxes whose selected options were actually compared
      // above. A same-label checkbox can be a new consent question.
      for (const [d, key] of here) {
        if (known.has(key) || grouped.has(key)) continue;
        const now = F.clean(adapter.read(d));
        if (now || d.required)
          differs.push(problemOf({ label: itemLabel(d), type: d.type, n: nOf(key), page },
            now ? 'This answer was not approved' : 'A new required question', now));
      }
      return differs;
    }
    function requireMatch(problems) {
      if (!problems.length) return;
      const labels = problems.slice(0, 3).map((p) => {
        const label = p.label.length > 90 ? p.label.slice(0, 48) + '…' + p.label.slice(-38) : p.label;
        return label + ' (' + p.type + ')';
      }).join(', ');
      throw stopped('The filled form isn’t what you approved. ' + problems[0].error + ' (' + labels + ').',
        { problems, retry: true });
    }
    const workday = ats === 'workday';
    const attempts = workday ? 5 : 3;
    let differs;
    for (let attempt = 0; attempt < attempts; attempt++) {
      await pause(attempt ? 1200 : 600);
      differs = differences();
      if (workday && !differs.length) {
        // A late draft can clear an answer after the first clean read.
        await pause(900);
        differs = differences();
      }
      if (!differs.length) break;
      if (workday && attempt < attempts - 1) await restoreBlanks(true);
    }
    requireMatch(differs);
    if (required.length) {
      await tickAgreements(required, page, null);
      // Agreeing can reveal questions or reset earlier answers.
      requireMatch(differences());
    }
    return final;
  }

  async function submitStep(task, page, final, title) {
    final = await checkApprovedStep(task.summary, page, final, title);
    if (!final) {
      const next = Flows.nextButton(document);
      if (!next) throw new Error(`Couldn’t find how to go on from “${title}”. Use Open to finish it yourself.`);
      const go = await report({ id: task.id, stage: 'advance', page });
      if (!go?.ok) throw new Error('Auto-apply stopped. Press Retry.');
      await goOn(next, title);
      return false;
    }
    if (adapter.challenge()) throw new Error(CAPTCHA_STOP);
    const button = Flows.submitButton(document) || adapter.submitButton().el;
    if (!button) throw new Error('Couldn’t find the Submit button on this page. Use Open to apply yourself.');
    // The worker notes the press before it happens: the page may navigate.
    const go = await report({ id: task.id, stage: 'clicking' });
    if (!go?.go) throw new Error('Auto-apply stopped before submitting. Press Retry.');
    autoClicked = { id: task.id, at: Date.now(), page };
    status.textContent = 'Sent the application you approved. Waiting for the site to confirm…';
    Flows.press(button);
    return true;
  }

  // "Open and fill" from the Queue page: this tab, in front of you, filled
  // like a background fill, with your Queue-page answers. Agreements and
  // Submit are yours; nothing is reported back.
  async function autoPrefill(answers, picked) {
    const { own, drafts, keep } = splitAnswers(answers);
    if (!(await waitFor(() => appFields().some((d) => ['text', 'email', 'tel', 'textarea'].includes(d.type)), 30000)))
      throw new Error('No application form showed up on this page.');
    const resumeId = await ready(picked || undefined, PICKED_GONE);
    status.textContent = 'Filling this application from your profile…';
    const out = await runFill({ auto: true, resumeId, keepDrafts: keep, answers: own });
    if (!out) throw new Error('The page changed while it was being filled. Fill it again from this panel.');
    if (out.drafting) await Promise.race([out.drafting, pause(150_000)]);
    await applyAnswers(out.records, drafts, { ai: true });
    const n = await applyAnswers(out.records, own);
    // The agreements the form requires are ticked too: you read them, and
    // submit, yourself.
    let agreed = 0;
    for (const r of out.records) {
      if (!r.d.required || !r.d.el?.isConnected) continue;
      const item = summaryItem(r.d);
      const answer = item.kind === 'protected' && !item.value ? F.agreementAnswer(item) : '';
      if (!answer) continue;
      try {
        if (await adapter.write(r.d, [answer], null, () => true, { own: true })) {
          Object.assign(r, { group: 'Filled', values: [answer], reason: 'Agreement ticked for you: read it before you submit', action: null });
          agreed++;
        }
      } catch {}
    }
    refresh();
    render(out.records);
    status.textContent =
      'Filled' +
      (n ? ', with ' + n + (n === 1 ? ' answer' : ' answers') + ' from your Queue page' : '') +
      (agreed ? '. The agreements it asks for are ticked: read them' : '') +
      '. Check everything, finish what’s left, then submit it yourself and mark it “I applied”.';
  }
  // A field that isn't what you approved, or that the site turned down, as
  // the job board shows it to you: its place (as the summary names it), what
  // it holds now, and why.
  const nOf = (key) => Number(String(key).split('|').pop()) || 0;
  function problemOf(f, error, now) {
    return {
      label: F.clean(f.label).slice(0, 400),
      type: String(f.type || ''),
      n: Number(f.n) || 0,
      // The step of a multi-step form (phase 2), counted from 0.
      ...(Number(f.page) > 0 ? { page: Number(f.page) } : {}),
      error: F.clean(error).slice(0, 300),
      value: F.clean(now ?? f.value ?? '').slice(0, 4000),
    };
  }
  // A stop the worker can act on: `problems` go to the job board, `retry`
  // says a fresh window may succeed (nothing was sent).
  const stopped = (message, extra) => Object.assign(new Error(message), extra);
  // The fields the site marked wrong after Submit.
  function siteProblems() {
    try {
      const page = autoClicked?.page || 0;
      const keys = new Map(keyed(page).map(([d, key]) => [d.el, key]));
      return adapter
        .fieldErrors()
        .map(({ d, error }) => problemOf({ label: itemLabel(d), type: d.type, n: nOf(keys.get(d.el)), page }, error, shownValue(d)));
    } catch {
      return [];
    }
  }
  // Asked by the worker after Submit, on this page or the one that followed
  // it: a confirmation (Greenhouse's /confirmation, Lever's /thanks, a
  // "Thank you for applying" in place of the form…), a CAPTCHA, or an error.
  function submittedState(id) {
    const formOpen = appFields().some((d) => ['text', 'email', 'tel', 'textarea'].includes(d.type));
    const confirmed =
      /\/(?:confirmation|thanks|thank-you|thank_you|submitted|success)(?:\/|$)/i.test(location.pathname) ||
      ((confirmation.test(document.body?.innerText || '') || Flows.confirmed(document)) && !formOpen);
    const settled = autoClicked?.id !== id || Date.now() - autoClicked.at > 4000;
    const error = !confirmed && formOpen && settled ? adapter.formError() : '';
    return {
      confirmed,
      challenge: !confirmed && adapter.challenge(),
      error,
      problems: error ? siteProblems() : [],
    };
  }
  // From the extension's own worker only: a page, or another extension's
  // script, can't send these.
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || window !== window.top) return;
    if (msg?.type === 'autoapply:check') return void reply(submittedState(msg.id));
    if (!['autoapply:fill', 'autoapply:submit', 'autoapply:prefill'].includes(msg?.type)) return;
    if (typeof msg.id !== 'string' || !msg.id) return;
    // The worker asks again until a page answers: one run per page.
    if (autoTask) return void reply({ accepted: autoTask === msg.id });
    autoTask = msg.id;
    autoCompany = typeof msg.company === 'string' ? F.clean(msg.company).slice(0, 120) : '';
    // A search box that lists nothing while this window is hidden (adapters'
    // search): the worker brings the window forward a few seconds.
    globalThis.__jobReveal = async () => {
      const r = await report({ id: msg.id, stage: 'reveal', ms: 8000 }).catch(() => null);
      if (r?.shown) await pause(1500);
      return !!r?.shown;
    };
    reply({ accepted: true, visibility: document.visibilityState });
    if (msg.type === 'autoapply:prefill') {
      autoPrefill(msg.answers, msg.resumeTailored === true ? { company: autoCompany } : msg.resumeId).catch((err) => (status.textContent = explain(err)));
      return;
    }
    walk(msg).catch((err) => {
      const reason = explain(err);
      status.textContent = reason;
      report({ id: msg.id, stage: 'failed', visibility: document.visibilityState, reason, problems: err?.problems || [], retry: err?.retry === true }).catch(() => {});
    });
  });

  if (ats === 'workday') {
    const observer = new MutationObserver(() => {
      if (panel.hidden || !account) return;
      const next = step();
      if (previousStep !== next) {
        previousStep = next;
        refresh();
        status.textContent = 'New application step. Select “Fill this step” when ready.';
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-current'],
    });
  }
})();
