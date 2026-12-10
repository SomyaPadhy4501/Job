// A look at the fields a fill left alone: each collected field's label, kind
// and the text around it (six wrappers up), for reading why. Nothing is
// typed or pressed. Run with inspect.mjs's fourth argument:
//   node scripts/live-form/inspect.mjs <url> <out.json> - scripts/live-form/dump.js
(async () => {
  const F = AutofillFields;
  const P = JobApplicationPages;
  const ats = P.ats(location.hostname) || 'generic';
  const adapter = AutofillAdapters.create(document, ats);
  const around = (el, up = 6) => {
    let n = el;
    for (let i = 0; i < up && n?.parentElement; i++) n = n.parentElement;
    return (n?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  };
  const fields = adapter.collect().map((d) => {
    const c = F.classify(d);
    return {
      label: d.label,
      lead: d.labelLead,
      type: d.type,
      kind: c.kind + (c.path ? ':' + c.path : c.field ? ':' + c.field : ''),
      options: (d.options || []).slice(0, 12),
      el: d.el.outerHTML.slice(0, 240),
      // The element(s) naming it, as markup.
      labelHtml: [
        ...(d.el.id ? [...document.querySelectorAll(`label[for="${CSS.escape(d.el.id)}"]`)] : []),
        ...(d.el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)),
      ]
        .filter(Boolean)
        .map((n) => n.outerHTML.slice(0, 500)),
      around: around(d.el),
    };
  });
  // Frames: an application inside another system's page (Greenhouse on Stripe).
  const frames = [...document.querySelectorAll('iframe')].map((f) => ({ src: f.src, id: f.id, title: f.title, w: f.offsetWidth, h: f.offsetHeight }));
  return { url: location.href, ats, title: document.title, frames, fields };
})();
