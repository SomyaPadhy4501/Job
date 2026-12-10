(async () => {
  const F = AutofillFields;
  const P = JobApplicationPages;
  const ats = P.ats(location.hostname) || 'generic';
  // Made-up applicant: nothing here is the user's.
  const profile = {
    identity: { firstName: 'Testa', lastName: 'Probe', preferredName: '', pronouns: '' },
    contact: { email: 'testa.probe@example.com', phone: '+1 617 555 0123', phoneType: 'mobile' },
    address: { line: '1 Example St', city: 'Boston', state: 'Massachusetts', country: 'United States', postalCode: '02115' },
    links: { linkedin: 'https://www.linkedin.com/in/testa-probe', github: 'https://github.com/testa-probe', portfolio: 'https://testa.example.com' },
    workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: true, visaStatus: 'f1_opt' },
    eeo: { gender: 'decline', race: 'decline', hispanicLatino: 'decline', veteran: 'decline', disability: 'decline' },
    preferences: { relocate: true, earliestStart: '2027-01-15', workMode: 'hybrid', salaryExpectation: '', inOffice: true, textMessages: false },
    misc: { howDidYouHear: 'LinkedIn' },
    education: [{ school: 'Boston University', degree: 'Master of Science', field: 'Computer Science', gpa: '3.8', startDate: '2024-09', endDate: '2026-05' }],
    experience: [{ company: 'Example Labs', title: 'Software Engineer Intern', startDate: '2025-05', endDate: '2025-08', current: false }],
  };
  const short = (v, n = 70) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const attrs = (el) =>
    el
      ? [el.localName, el.id && '#' + el.id, el.name && 'name=' + el.name, el.getAttribute('role') && 'role=' + el.getAttribute('role'), el.type && 'type=' + el.type, el.className && typeof el.className === 'string' && '.' + el.className.split(/\s+/).slice(0, 2).join('.')]
          .filter(Boolean)
          .join(' ')
          .slice(0, 120)
      : '';
  const a = AutofillAdapters.create(document, ats);
  // Every control a person could fill, to compare with what collect() found.
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const controls = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),textarea,select,[role=combobox],[role=radio],[role=checkbox]')].filter(
    (el) => visible(el) || el.type === 'file'
  );
  const fields = a.collect();
  const seen = new Set(fields.flatMap((d) => [d.el, ...(d.members || [])]));
  const missed = controls.filter((el) => !/requiredInput/.test(el.className) && !seen.has(el) && ![...seen].some((s) => s && (s.contains?.(el) || el.contains?.(s))));
  const rows = [];
  const timed = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('timeout'), ms))]);
  for (const d of fields) {
    const c = F.classify(d);
    let values = [];
    try {
      values = F.resolve(d, profile, [], 'Example Co');
    } catch (e) {
      values = [];
      c.err = short(e.message);
    }
    const r = {
      label: short(d.label, 100),
      q: d.question ? short(d.question, 60) : undefined,
      type: d.type,
      req: !!d.required,
      kind: c.kind + (c.path ? ':' + c.path : c.field ? ':' + c.field : ''),
      opts: d.options?.length || 0,
      sample: (d.options || []).slice(0, 5).map((o) => short(o, 30)),
      values: values.slice(0, 2).map((v) => short(v, 40)),
      el: attrs(d.el),
    };
    if (d.row != null) r.row = d.row;
    if (c.err) r.err = c.err;
    const choice = ['select', 'combo', 'radio', 'yesno'].includes(d.type) || (d.type === 'checkbox' && (d.members?.length || 1) > 1);
    let tryValues = values,
      own = false;
    // Nothing from the profile: still check the widget takes an answer.
    if (!values.length && d.type !== 'file' && c.kind !== 'protected') {
      if (d.type === 'combo' && !d.options?.length) {
        try {
          d.options = await timed(a.peekOptions(d, () => true), 15000);
          if (!Array.isArray(d.options)) d.options = [];
        } catch (e) {
          d.options = [];
        }
        r.peeked = d.options.length;
        r.sample = d.options.slice(0, 5).map((o) => short(o, 30));
      }
      if (choice && d.options?.length) tryValues = [d.options[Math.min(1, d.options.length - 1)]];
      else if (['text', 'textarea', 'email', 'tel', 'url', 'number'].includes(d.type)) tryValues = [d.type === 'number' ? '3' : 'Probe answer'];
      else if (choice && ['combo'].includes(d.type)) tryValues = ['Boston'];
      own = true;
      r.probe = tryValues[0] && short(tryValues[0], 30);
    }
    if (d.type !== 'file' && tryValues.length && c.kind !== 'protected') {
      try {
        r.wrote = await timed(a.write(d, tryValues, null, () => true, { own }), 20000);
      } catch (e) {
        r.wrote = 'ERR ' + short(e.message, 80);
      }
      r.read = short(a.read(d), 50);
    }
    rows.push(r);
  }
  await new Promise((r) => setTimeout(r, 1500));
  // As the extension does after a fill (autofill.js): a profile answer the
  // page cleared again (a postal code resetting State) is filled once more.
  for (const [i, d] of fields.entries()) {
    const r = rows[i];
    if (!r.values?.length || r.probe || d.type === 'file' || !a.blank(d)) continue;
    try {
      r.rewrote = await timed(a.write(d, F.resolve(d, profile, [], 'Example Co'), null, () => true), 20000);
    } catch (e) {
      r.rewrote = 'ERR ' + short(e.message, 80);
    }
    r.read = short(a.read(d), 50);
  }
  await new Promise((r) => setTimeout(r, 800));
  // Still there after the page settles (React can put a value back).
  for (const [i, d] of fields.entries()) if (rows[i].read !== undefined) rows[i].kept = short(a.read(d), 50) === rows[i].read ? true : short(a.read(d), 50);
  const submit = a.submitButton?.();
  const openMenus = [...document.querySelectorAll('.select__menu,[role=listbox],.select2-container--open .select2-dropdown,.dropdown-container')].filter(visible).length;
  return {
    ats,
    url: location.href,
    title: document.title,
    count: fields.length,
    controls: controls.length,
    missed: missed.slice(0, 25).map((el) => attrs(el) + ' | ' + short(el.closest('label,fieldset,div')?.textContent, 60)),
    submit: submit ? short(submit.textContent || submit.value, 30) : null,
    challenge: a.challenge?.() || null,
    openMenus,
    submitShape: submit ? Object.keys(submit).slice(0, 5).join(',') + ' ' + (submit.localName || submit.el?.localName || '') : null,
    errors: (a.fieldErrors?.() || []).slice(0, 10).map((e) => short(e.d?.label, 40) + ': ' + short(e.error, 60)),
    rows,
  };
})()
