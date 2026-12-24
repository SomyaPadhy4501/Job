'use strict';

(function (root) {
  const F =
    typeof module !== 'undefined' && module.exports ? require('./autofill-fields') : root.AutofillFields;
  const Pages =
    typeof module !== 'undefined' && module.exports ? require('./application-pages') : root.JobApplicationPages;
  const all = (el, selector) => [...el.querySelectorAll(selector)];
  // What an element shows as text. A <slot> in it shows the nodes put into
  // it from outside its shadow root, not its own fallback: a web
  // component's label (SmartRecruiters' <label> holds a <slot> that shows
  // <span slot="label-content">Are you authorized…?</span>).
  function shownText(node, depth = 0) {
    if (!node || depth > 40) return '';
    if (node.nodeType === 3) return node.data;
    if (node.nodeType !== 1 && node.nodeType !== 11) return '';
    if (node.localName === 'slot') {
      const put = node.assignedNodes?.({ flatten: true }) || [];
      if (put.length) return put.map((n) => shownText(n, depth + 1)).join('');
    }
    if (node.localName === 'style' || node.localName === 'script') return '';
    let out = '';
    for (const c of node.childNodes) out += shownText(c, depth + 1);
    return out;
  }
  const text = (el) => F.clean(el?.querySelector?.('slot') ? shownText(el) : el?.textContent);
  // An element named by id from `el`'s own shadow root (where a web
  // component's aria-labelledby points), else from the page.
  const byId = (el, id) => (id && (el?.getRootNode?.()?.getElementById?.(id) || el?.ownerDocument?.getElementById?.(id))) || null;
  const attr = (el, name) => el?.getAttribute(name) || '';
  const typeOf = (el) =>
    (attr(el, 'type') || (el.localName === 'input' ? 'text' : el.localName)).toLowerCase();
  const navigation =
    /\b(?:submit|next|continue|finish|apply|review|send|save|done|back|previous|sign ?in|log ?in|register|create account|delete|remove|withdraw)\b/i;
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  const captcha =
    '[data-sitekey],[id*="captcha" i],[name*="captcha" i],[class*="captcha" i],[class*="turnstile" i]';
  const wrapper =
    '.application-question,.ashby-application-form-field-entry,.ashby-application-form-input-radio-group,.field-wrapper,[data-automation-id^="formField"]';
  // `[role="combobox"]` that isn't an input: a dropdown built from a <div>
  // (Rippling's Gender, Veteran and Disability questions).
  const controls =
    'input,textarea,select,button[aria-haspopup="listbox"],[role="button"][aria-haspopup="listbox"],[role="combobox"]:not(input):not(select):not(textarea),.ashby-application-form-input-yesno';
  const roots = {
    greenhouse: '#application-form,#application_form',
    lever: '#application-form',
    ashby: '.ashby-application-form-field-entry,[data-field-path]',
    workday:
      '[data-automation-id="jobApplicationPage"],[data-automation-id^="applyFlow"],[data-automation-id="workdayApplicationForm"],[data-automation-id="applicationForm"]',
  };
  // Company-built forms (Tesla, Amazon, …): no known container, so the
  // application form is the one with the most fillable controls, preferring a
  // resume upload. Newsletter, search, sign-in and cookie forms never count.
  const pageChrome = 'header,nav,footer,[role="search"],[role="banner"],[role="navigation"],[role="contentinfo"]';
  const notApplication = /newsletter|subscribe|search|log-?in|sign-?in|sign-?up|cookie|consent-banner|feedback/i;
  const genericBox =
    '.form-group,.form-field,.form-item,.field,.question,[class*="form-field" i],[class*="FormField"],[class*="question" i],[data-testid*="field" i]';
  function fillable(el) {
    const type = typeOf(el);
    return !['hidden', 'submit', 'button', 'reset', 'image', 'search', 'password'].includes(type);
  }
  function genericRoot(doc) {
    const candidates = all(doc, 'form,[role="form"],main,[role="main"],[role="dialog"]').filter(
      (el) =>
        visible(el) &&
        !el.closest(pageChrome) &&
        !el.querySelector('input[type="password"]') &&
        !notApplication.test([el.id, attr(el, 'class'), attr(el, 'name'), attr(el, 'action'), attr(el, 'aria-label')].join(' '))
    );
    let best = null,
      bestScore = 0;
    for (const el of candidates) {
      const inputs = [...all(el, controls), ...openRoots(el).flatMap((r) => all(r, controls))].filter(
        (c) => fillable(c) && visible(c) && !outerHost(c).closest(pageChrome)
      );
      if (inputs.length < 2) continue;
      const score = inputs.length + (el.querySelector('input[type="file"]') ? 6 : 0) +
        (/\b(?:first name|last name|resume|cv|apply|application)\b/i.test(text(el).slice(0, 4000)) ? 3 : 0);
      // A form inside a larger candidate wins ties: it is the tighter scope.
      if (score > bestScore || (score === bestScore && best?.contains(el))) {
        best = el;
        bestScore = score;
      }
    }
    if (bestScore >= 3) return best;
    // No <form> or <main> around it (Gem's application is plain <div>s): the
    // smallest element holding every field on the page, when it reads like
    // an application.
    const loose = all(doc, controls).filter((c) => fillable(c) && visible(c) && !c.closest(pageChrome) && !c.closest('form'));
    if (loose.length < 3) return null;
    let common = loose[0].parentElement;
    while (common && !loose.every((c) => common.contains(c))) common = common.parentElement;
    return common &&
      common !== doc.body &&
      common !== doc.documentElement &&
      !common.querySelector('input[type="password"]') &&
      /(?:first name|last name|resume|cv|apply|application)/i.test(text(common).slice(0, 4000))
      ? common
      : null;
  }
  // The text next to a control on a form whose labels aren't linked to it:
  // the closest ancestor (a few levels up) that holds only this control.
  // First anything that calls itself a label; else the closest plain text
  // just before the control (Rippling's custom questions are a <p> above the
  // box, with no label, aria-label or placeholder at all).
  const questionText = 'p,h1,h2,h3,h4,h5,h6,span,div,strong,b';
  // `together(c)`: another control that belongs to the same question (the
  // other boxes of a date split in three).
  // `maxDepth`: how many wrappers up to look; a date split in three can sit
  // ~9 deep under its question (Rippling).
  // A bold word inside a sentence ("Check <strong>Yes</strong> or …"): the
  // sentence is the text, not the word.
  function emphasis(n) {
    if (!n.matches('strong,b,em,i,span')) return false;
    const block = n.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,li');
    return !!block && text(block) !== text(n);
  }
  function nearbyLabel(el, together = () => false, maxDepth = 4) {
    let p = el.parentElement;
    for (let depth = 0; p && depth < maxDepth && !p.matches('form,main,body'); depth++, p = p.parentElement) {
      const others = all(p, controls).filter(
        (c) =>
          c !== el &&
          // A control's own parts (the search box inside Rippling's drawn
          // dropdown) are no other question.
          !el.contains(c) &&
          fillable(c) &&
          // A hidden copy of a field (Pinpoint's <select> for small screens
          // beside each dropdown) is no other question; styled radios and
          // boxes are hidden on purpose, so they still count.
          (visible(c) || ['radio', 'checkbox'].includes(typeOf(c))) &&
          !together(c) &&
          !(c.name && c.name === el.name && ['radio', 'checkbox'].includes(typeOf(c)))
      );
      if (others.length) return '';
      const label = all(p, 'label,legend,[class*="label" i],[class*="Label"]').find(
        (n) => n !== el && !n.contains(el) && text(n)
      );
      if (label) return text(label);
      const before = all(p, questionText)
        .filter(
          (n) =>
            !n.contains(el) &&
            !n.querySelector(controls) &&
            // What a dropdown shows ("United States" in Pinpoint's Country)
            // is its answer, not its question.
            !n.closest('[class*="value-container" i],[class*="ValueContainer"],[class*="singleValue" i],[class*="single-value" i],[class*="placeholder" i]') &&
            n.compareDocumentPosition(el) & 4 && // n comes before the control
            text(n).length >= 2 &&
            text(n).length <= 300 &&
            ![...n.children].some((c) => text(c) === text(n)) && // the innermost one
            !emphasis(n) &&
            // A placeholder's word ("Select", read out beside Rippling's
            // drawn dropdowns) names no question.
            !genericAria.test(text(n))
        )
        .pop();
      if (before) return text(before);
    }
    return '';
  }
  // A box that only follows another question ("Please specify", "If yes,
  // please explain"): named with that question (collect).
  const BARE_FOLLOW_UP =
    /^(?:other|please specify|specify|please explain|explain|details|comments?|if (?:yes|other|so|applicable),? (?:please )?(?:specify|explain|describe|list|provide details)\.?)$/i;
  // One box of a date split in three ("MM" / "DD" / "YYYY"). Rippling labels
  // them only "month", "day" and "year", with the question above the group.
  function datePartOf(el) {
    const words = F.clean([attr(el, 'aria-label'), attr(el, 'placeholder')].join(' ')).toLowerCase();
    const id = (el.id || '').toLowerCase();
    // "dd/mm/yyyy" (BambooHR's Date Available) is a whole date's format.
    if (/\b(?:dd|mm)\s*[/.-]\s*(?:mm|dd)\b/.test(words)) return '';
    if (/^(?:month|mm)\b/.test(words) || /[-_]month$/.test(id)) return 'month';
    if (/^(?:day|dd)\b/.test(words) || /[-_]day$/.test(id)) return 'day';
    if (/^(?:year|yyyy|yy)\b/.test(words) || /[-_]year$/.test(id)) return 'year';
    return '';
  }
  // An aria-label that only names the kind of control ("textbox", "Search",
  // "Select..."): Rippling sets one beside a real aria-labelledby, which wins.
  const genericAria = /^(?:text ?box|textarea|text|input|edit|field|search|combo ?box|select|select\.\.\.|select…|choose|choose\.\.\.|dropdown)$/i;
  // A control's own aria-label, as the question. Workday's dropdown buttons
  // add what they show and "Required" ("Degree Select One Required"): the
  // question alone is "Degree". `required` says the label ended so.
  function ownAria(el, workday) {
    let label = F.clean(attr(el, 'aria-label'));
    if (!label || genericAria.test(label)) return { label: '', required: false };
    let required = false;
    if (workday && /\s+required$/i.test(label)) {
      required = true;
      label = label.replace(/\s+required$/i, '');
    }
    const shown = el.localName === 'button' || attr(el, 'role') === 'button' ? F.clean(el.textContent) : '';
    if (shown && label.length > shown.length && label.toLowerCase().endsWith(' ' + shown.toLowerCase()))
      label = label.slice(0, label.length - shown.length).trim();
    // Only what the button shows ("Select One Required" on Workday's
    // Application Questions, live on Tempus 2026-12-10): no question. The
    // field's legend names it instead.
    else if (shown && label.toLowerCase() === shown.toLowerCase()) label = '';
    return { label, required };
  }
  const rowSelectors = {
    // Workday tags a row "education-44--null"; each field box in it has a
    // data-fkit-id of its own ("education-44--schoolName"), which is no row.
    // Greenhouse's newer boards (job-boards.greenhouse.io) name a row
    // ".employment-form" inside ".employment--container" (seen on a live
    // posting, 2026-12-05); the older ones ".employment--form".
    education:
      '.education--form,.education-form,[data-education-row],[data-automation-id^="education-"],[data-fkit-id^="education-"][data-fkit-id$="--null"]',
    experience:
      '.employment--form,.employment-form,.experience--form,.experience-form,[data-experience-row],[data-automation-id^="workExperience-"],[data-fkit-id^="workExperience-"][data-fkit-id$="--null"]',
  };
  // Workday's newer layout tags no row, but each control's id carries one
  // ("workExperience-12--companyName", "education-4--degree").
  const rowIdPrefix = { education: /^(education-\d+)--/, experience: /^(workExperience-\d+)--/ };
  const sections = {
    education:
      '.education--container,[data-section="education"],[data-automation-id="educationSectionContainer"],[data-automation-id="educationSection"],[data-automation-id="education"],[role="group"][aria-labelledby="Education-section"]',
    experience:
      '.employment--container,.experience--container,[data-section="experience"],[data-automation-id="workExperienceSectionContainer"],[data-automation-id="workExperienceSection"],[data-automation-id="workExperience"],[role="group"][aria-labelledby="Work-Experience-section"]',
  };
  // Bot traps ("Enter website. This input is for robots only"): never filled.
  function honeypot(el) {
    const id = [attr(el, 'data-automation-id'), el.id, attr(el, 'name')].join(' ');
    if (/beecatcher|honey-?pot|hp_?field/i.test(id)) return true;
    const label = [attr(el, 'aria-label'), text(el.closest('label')), text(el.labels?.[0])].join(' ');
    if (/for robots only|leave (?:this )?(?:field )?(?:blank|empty)|do not (?:fill|enter)|if you(?:'re| are) (?:a )?human/i.test(label))
      return true;
    // Styled radios and checkboxes hide the real input on purpose; only
    // text-like fields are judged by how they're hidden.
    if (!/^(?:text|email|tel|url|number|search|textarea)$/.test(typeOf(el))) return false;
    // Workday's month and year boxes are see-through inputs under the
    // "MM" / "YYYY" they show: a spin button is a real field.
    if (attr(el, 'role') === 'spinbutton' && el.hasAttribute('aria-valuemax')) return false;
    if (attr(el, 'role') === 'combobox' || attr(el, 'aria-autocomplete') === 'list' || attr(el, 'aria-haspopup') === 'listbox') return false;
    const style = el.ownerDocument.defaultView?.getComputedStyle?.(el);
    if (style && (style.opacity === '0' || style.clipPath === 'inset(100%)' || style.clip === 'rect(0px, 0px, 0px, 0px)'))
      return true;
    const box = el.getBoundingClientRect?.();
    if (box && box.width && box.height) {
      if (box.width <= 1 || box.height <= 1) return true;
      // The box is measured from the visible screen. Add back how far the
      // page (and any scrolling panel) is scrolled, so a real field you've
      // scrolled past isn't taken for one pushed off the page.
      const [x, y] = style?.position === 'fixed' ? [0, 0] : scrolled(el);
      if (box.right + x < -500 || box.bottom + y < -500) return true;
    }
    return attr(el, 'tabindex') === '-1' && attr(el, 'autocomplete') === 'off';
  }
  function scrolled(el) {
    let x = 0,
      y = 0;
    for (let p = el.parentElement || el.getRootNode?.()?.host; p; p = p.parentElement || p.getRootNode?.()?.host) {
      x += p.scrollLeft || 0;
      y += p.scrollTop || 0;
    }
    return [x, y];
  }
  const placeholder = (s) =>
    /^(?:select(?: one| an option)?|please select|choose(?: one| an option)?|--)?[.\s…-]*$/i.test(s);
  // Inside an open shadow root, the host and its ancestors count too.
  function visible(el) {
    if (!el?.isConnected) return false;
    const win = el.ownerDocument.defaultView;
    for (let node = el; node; node = node.getRootNode?.()?.host) {
      if (node.closest('[hidden],[inert],[aria-hidden="true"],fieldset[disabled]')) return false;
      if (win.getComputedStyle) {
        for (let p = node; p?.nodeType === 1; p = p.parentElement) {
          const css = win.getComputedStyle(p);
          if (css.display === 'none' || css.visibility === 'hidden') return false;
        }
      }
    }
    return true;
  }
  // ─── Attachments ──────────────────────────────────────────────────────
  // Upload widgets that hide their <input type=file> behind a styled button.
  const dropZone =
    '[data-automation-id="file-upload-drop-zone"],[class*="dropzone" i],[class*="drop-zone" i],[class*="drop_zone" i],[data-testid*="dropzone" i],[data-testid*="drop-zone" i]';
  const uploadBox =
    dropZone +
    ',[data-automation-id*="upload" i],[data-testid*="upload" i],[class*="upload" i],[class*="attach" i],[class*="file-input" i],[class*="fileinput" i]';
  const fileName =
    '.file-upload__filename,.filename,[data-automation-id="fileName"],[data-automation-id="file-upload-item-name"],[class*="file-name" i],[class*="filename" i]';
  const fileInText = /[^\s/\\,;:()<>"']+\.(?:pdf|docx?|rtf|txt|odt|pages)\b/i;
  const fileCount = /^(?:total )?(?:\d+|no) files? (?:selected|chosen|attached|uploaded)$/i;
  const headings = 'h1,h2,h3,h4,h5,h6,legend,[role="heading"]';
  // The light-DOM element an element sits under (itself outside shadow roots).
  function outerHost(el) {
    let node = el;
    for (let host = node?.getRootNode?.()?.host; host; host = node.getRootNode?.()?.host) node = host;
    return node;
  }
  function hostChain(el) {
    const chain = [el];
    for (let host = el.getRootNode?.()?.host; host; host = host.getRootNode?.()?.host) chain.unshift(host);
    return chain;
  }
  // Document order across open shadow roots.
  function composedOrder(a, b) {
    const ca = hostChain(a),
      cb = hostChain(b);
    for (let i = 0; i < Math.max(ca.length, cb.length); i++) {
      const x = ca[i],
        y = cb[i];
      if (!x || !y) return x ? 1 : -1;
      if (x === y) continue;
      const pos = x.compareDocumentPosition(y);
      return pos & 4 ? -1 : pos & 2 ? 1 : 0;
    }
    return 0;
  }
  function openRoots(node, out = []) {
    for (const el of all(node, '*')) {
      if (el.shadowRoot) {
        out.push(el.shadowRoot);
        openRoots(el.shadowRoot, out);
      }
    }
    return out;
  }
  function uploadWidget(el) {
    for (let node = el; node; node = node.getRootNode?.()?.host) {
      const box = node === el ? node.parentElement?.closest(uploadBox) : node.closest(uploadBox);
      if (box) return box;
    }
    // react-dropzone's own box (Gem: "Click to upload or drag and drop
    // here"), named by nothing but its role.
    const parent = el.parentElement;
    return parent?.matches('[role="presentation"]') && parent.querySelectorAll('input').length === 1 ? parent : null;
  }
  // The heading, legend or titled section nearest before an upload control
  // ("Resume/CV" above Workday's drop zone), and the element that holds it.
  function sectionHeading(el) {
    let node = el;
    for (let depth = 0; node && depth < 8; depth++) {
      const p = node.parentElement;
      if (!p) {
        node = node.getRootNode?.()?.host;
        continue;
      }
      if (p.matches('body,html')) break;
      const before = all(p, headings).filter(
        (h) => !h.contains(node) && h.compareDocumentPosition(node) & 4 && text(h) && text(h).length <= 80
      );
      if (before.length) return { text: text(before.at(-1)), area: p };
      if (p.matches('section,fieldset,[role="region"],[role="group"]') && attr(p, 'aria-label'))
        return { text: F.clean(attr(p, 'aria-label')), area: p };
      if (p.matches('form,main,[role="main"],[role="form"]')) break;
      node = p;
    }
    return { text: '', area: null };
  }
  // Short instructional text inside a field's section before the control
  // (e.g. Workday's "You may attach your resume or any other documents…").
  function sectionHint(area, el) {
    if (!area || !el) return '';
    const hits = all(area, '[data-automation-id="instructionalText"],[role="note"],.help-text,.description')
      .filter((n) => !n.contains(el) && n.compareDocumentPosition(el) & 4 && text(n));
    return F.clean(text(hits.at(-1) || '')).slice(0, 240);
  }
  // A page without layout (tests) has no sizes; treat everything as sized.
  function sized(el) {
    const box = el.getBoundingClientRect?.();
    const page = el.ownerDocument.documentElement.getBoundingClientRect?.();
    if (!box || !page || (!page.width && !page.height)) return true;
    return box.width > 0 && box.height > 0;
  }
  // An input whose accept list rules out PDF gets nothing attached.
  function acceptsPdf(el) {
    const accept = attr(el, 'accept').toLowerCase().split(',').map((a) => a.trim()).filter(Boolean);
    return (
      !accept.length ||
      accept.some((a) => ['.pdf', 'pdf', 'application/pdf', 'application/*', '*/*', '*'].includes(a))
    );
  }
  const listTrigger = (el) =>
    el.localName === 'button' && !el.form && (attr(el, 'aria-haspopup') === 'listbox' || attr(el, 'role') === 'combobox');
  function safeButton(el) {
    if (!el || el.closest(captcha) || el.closest('a[href],[formaction],[disabled],[aria-disabled="true"],input[type="image"]'))
      return false;
    const submit = el.closest('[type="submit"]');
    if (submit && !(submit === el && listTrigger(el))) return false;
    const button = el.closest('button');
    if (button && (button.form || button.closest('form')) && attr(button, 'type').toLowerCase() !== 'button')
      return false;
    const action = button || el;
    // Navigation, submission and destructive actions stay with the user, even
    // when a site renders them as a plain button or a listbox option.
    return !navigation.test(
      [text(action), attr(action, 'aria-label'), action.id, attr(action, 'data-automation-id')].join(' ')
    );
  }
  function nativeSet(el, property, value) {
    // Bypass React's per-instance value tracker.
    let proto = Object.getPrototypeOf(el);
    while (proto) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, property);
      if (descriptor?.set) {
        descriptor.set.call(el, value);
        return;
      }
      proto = Object.getPrototypeOf(proto);
    }
    el[property] = value;
  }
  // Location search boxes: the ATS needs a place picked from its suggestions,
  // so a typed value alone doesn't count.
  const placePaths = ['location', 'fullLocation', 'address.city'];
  // Workday's month and year boxes are spin buttons: the value Workday
  // took is their aria-valuenow (absent while they show "MM" / "YYYY").
  const spin = (el) => el.localName === 'input' && attr(el, 'role') === 'spinbutton' && el.hasAttribute('aria-valuemax');
  // Type-to-search boxes that pick from a list (Workday's School picker is a
  // "selectinput").
  const searchBoxes = '[aria-autocomplete="list"],[role="combobox"],[data-automation-id="searchBox"],[data-uxi-widget-type="selectinput"]';
  function placeSearch(d) {
    return (
      d.el.localName === 'input' &&
      d.el.matches('[aria-autocomplete="list"],.location-input') &&
      placePaths.includes(F.classify(d).path)
    );
  }
  // The wrapper of one upload: the nearest one around `el` holding a file
  // box, when it holds only that one.
  function uploadGroup(el) {
    for (let p = el.parentElement, depth = 0; p && depth < 7 && !p.matches('form,main,body'); p = p.parentElement, depth++) {
      const files = all(p, 'input[type="file"]').length;
      if (files) return files === 1 ? p.closest('[role="group"][aria-labelledby]') || p : null;
    }
    return null;
  }
  // The button that opens a text box beside an upload ("Enter manually",
  // "or paste it").
  const TYPE_INSTEAD = /^(?:or )?(?:enter|type|paste|write)(?: (?:it|text|manually|in|your cover letter|cover letter|here))+$/i;
  function typeInsteadButton(file) {
    const group = uploadGroup(file);
    if (!group) return null;
    return all(group, 'button,[role="button"],a').find((b) => visible(b) && !b.disabled && TYPE_INSTEAD.test(text(b)) &&
      (b.localName !== 'a' || /^(?:#|javascript:|$)/i.test(attr(b, 'href')))) || null;
  }
  // That box, open: it takes text instead of the file. A box beside an upload
  // with no such button is a question of its own.
  function typedBox(file) {
    const group = uploadGroup(file);
    return (group && typeInsteadButton(file) && all(group, 'textarea').find((t) => visible(t) && !t.disabled)) || null;
  }
  // The text a tick box points at ("the statement above"): the nearest block
  // of words before it (after it, for "below"), in the wrappers around it that
  // hold no other field.
  function statementBeside(el, label) {
    const after = /\bbelow\b/i.test(label) && !/\babove\b/i.test(label);
    for (let p = el, depth = 0; p && depth < 10 && !p.matches('form,main,body'); p = p.parentElement, depth++) {
      const said = [];
      for (let n = after ? p.nextElementSibling : p.previousElementSibling; n; n = after ? n.nextElementSibling : n.previousElementSibling) {
        if (n.matches(controls) || all(n, controls).some((c) => fillable(c) && visible(c))) break;
        const words = visible(n) ? text(n).replace(/\u200b/g, '').trim() : '';
        // (The box's own label is no statement.)
        if (words && !n.matches('label') && F.clean(words) !== F.clean(label)) said[after ? 'push' : 'unshift'](words);
      }
      const statement = said.join(' ');
      if (statement.length >= 40) return statement;
    }
    return '';
  }
  // What an upload box's own button says ("Choose file" on Workable,
  // "file-input" on BambooHR, "Choose a file or drop it here"): no question.
  const UPLOAD_ONLY =
    /^(?:(?:choose|select|browse(?: for)?|add|attach|upload)(?: an?| your)? files?\*?(?: or drag (?:and|&) drop(?: (?:it|them))? here| or drop (?:it|them) here)?|choose a file or drop it here|(?:or )?drag (?:and|&) drop.*|or drop .*|click to upload.*|file-?input|file input|no file (?:selected|chosen)|or|select file|(?:accepted|supported|allowed) file (?:formats?|types?)\b.*|drag (?:&|and) drop files?.*|(?!.*\b(?:resume|résumé|cv|cover letter|transcript|portfolio)\b).*\b(?:pdf|docx?|txt|rtf|html?|odt)\b.*\b(?:pdf|docx?|txt|rtf|html?|odt)\b.*)$/i;
  // A label's first line, when a line break parts a short title from long
  // help text after it ("Veteran Status<br>If you believe…"); else ''.
  function leadLine(node) {
    if (!node?.innerHTML) return '';
    const at = node.innerHTML.search(/<br\s*\/?>/i);
    if (at < 0) return '';
    const head = node.ownerDocument.createElement('div');
    head.innerHTML = node.innerHTML.slice(0, at);
    const first = F.clean(head.textContent);
    const rest = F.clean(node.textContent).slice(first.length);
    return first && first.length <= 100 && rest.length >= 40 ? first : '';
  }
  // The question above an upload box: the nearest text before it, in the
  // wrappers holding no other field.
  function uploadQuestion(el) {
    for (let p = el.parentElement, depth = 0; p && depth < 6 && !p.matches('form,main,body'); p = p.parentElement, depth++) {
      if (all(p, controls).some((c) => c !== el && fillable(c) && visible(c))) return '';
      const before = all(p, questionText + ',label')
        .filter(
          (n) =>
            !n.contains(el) &&
            !n.querySelector(controls) &&
            !n.querySelector('button,[role="button"]') &&
            !n.closest('button,[role="button"]') &&
            n.compareDocumentPosition(el) & 4 &&
            text(n).length >= 2 &&
            text(n).length <= 120 &&
            !UPLOAD_ONLY.test(text(n)) &&
            ![...n.children].some((c) => text(c) === text(n))
        )
        .pop();
      if (before) return text(before);
    }
    return '';
  }
  // react-datepicker inputs take typed MM/DD/YYYY text.
  const datePicker = (el) =>
    el.matches('.ashby-application-form-input-date,.react-datepicker__input-container input');
  // Typed in, then left as a person leaves it (Pages.leaveField).
  function changed(el) {
    for (const event of ['input', 'change'])
      el.dispatchEvent(new el.ownerDocument.defaultView.Event(event, { bubbles: true, composed: true }));
    Pages.leaveField(el);
  }
  // What a control shows, including text slotted into it from outside its
  // shadow root (SmartRecruiters' picker shows "+1" that way).
  function shown(el) {
    const own = text(el);
    if (own || !el.querySelectorAll) return own;
    return F.clean(
      all(el, 'slot')
        .flatMap((slot) => slot.assignedNodes?.({ flatten: true }) || [])
        .map((n) => n.textContent)
        .join(' ')
    );
  }
  // Internals of a phone widget's own country menu (intl-tel-input), and the
  // search box inside a web-component dropdown: never fields of their own.
  const itiParts = '.iti__country-container,.iti__flag-container,.iti__dropdown-content,.iti__country-list';
  function widgetPart(el) {
    if (el.closest(itiParts)) return true;
    return el.getRootNode?.() !== el.ownerDocument && /^search\b/i.test(attr(el, 'aria-label') || attr(el, 'placeholder'));
  }
  // The phone field a control belongs to: a fieldset, group or "phone" box
  // (or web component) holding a phone input and at most a few controls.
  const phoneInput = 'input[type="tel" i],input[autocomplete~="tel" i],input[autocomplete~="tel-national" i],input[name*="phone" i],input[id*="phone" i]';
  function phoneGroup(el) {
    for (const node of hostChain(el).reverse()) {
      if (node !== el && /phone/i.test(node.localName)) return node;
      const box = node.closest?.('fieldset,[role="group"],[class*="phone" i]');
      if (!box) continue;
      const inside = all(box, controls).filter(fillable);
      if (inside.length <= 4 && all(box, phoneInput).some((p) => p !== el)) return box;
    }
    return null;
  }
  // Workday's check of a phone number (candidate-experience-apply-flow).
  const WORKDAY_PHONE = '[\\d\\s().-]{3,20}';
  // Whether a value passes a field's pattern (none: it does).
  function fitsPattern(d, value) {
    if (!d.pattern) return true;
    try {
      return new RegExp('^(?:' + d.pattern + ')$', 'u').test(value);
    } catch {
      return true;
    }
  }
  function create(doc, ats, schema = new Map()) {
    const scope = roots[ats];
    let generic = null;
    function inScope(el) {
      el = outerHost(el);
      if (ats === 'generic') return !!generic && generic.contains(el) && !el.closest(pageChrome);
      // Workday's sign-in panel belongs to autofill-login.js alone.
      if (ats === 'workday' && el.closest('[data-automation-id="signInContent"]')) return false;
      if (el.closest(scope)) return true;
      // Some Workday tenants use their own section IDs throughout the form.
      return (
        ats === 'workday' &&
        /\/apply(?:\/|$)/i.test(doc.location?.pathname || '') &&
        el.closest('form,[data-automation-id^="formField"],main') &&
        !el.closest('[data-automation-id*="signIn" i],form:has(input[type="password"])')
      );
    }
    const rowTitles = {
      experience: /^(?:work experience|employment(?: history)?|work history|experience|previous employer|job)\s*(?:#|no\.?|:|-)?\s*(\d+)\s*[:*]?$/i,
      education: /^(?:education(?: history)?|school)\s*(?:#|no\.?|:|-)?\s*(\d+)\s*[:*]?$/i,
    };
    const headingsInForm = 'h1,h2,h3,h4,h5,h6,legend,[role="heading"]';
    function addRowButton(b, section) {
      const name = F.clean(text(b) || attr(b, 'aria-label')).replace(/^\+\s*/, '');
      return section === 'experience'
        ? /^add(?: another| new)?(?: work experience| employment(?: history)?| experience| job| employer| position)?$/i.test(name)
        : /^add(?: another| new)?(?: education| school| degree)?$/i.test(name);
    }
    function sectionFor(section) {
      const explicit = all(doc, sections[section]).filter(visible);
      if (explicit.length) return explicit.length === 1 ? explicit[0] : null;
      const heading =
        section === 'education'
          ? /^education(?: history)?$/i
          : /^(?:work experience|employment history|work history|experience|employment)$/i;
      const headings = all(doc, headingsInForm).filter((el) => heading.test(text(el)) && visible(el));
      if (!headings.length) {
        const named = all(doc, 'button').filter((b) => inScope(b) && visible(b) &&
          addRowButton(b, section) && !addRowButton(b, section === 'experience' ? 'education' : 'experience'));
        return named.length === 1 ? named[0].parentElement : null;
      }
      if (headings.length !== 1) return null;
      // The box under the heading with the section's one Add button: an
      // empty section has no fields yet, and a box with two Add buttons
      // holds other sections too.
      for (let p = headings[0].parentElement; p && !p.matches('body,main,form'); p = p.parentElement) {
        const adds = all(p, 'button').filter((b) => visible(b) && addRowButton(b, section));
        if (adds.length > 1) return null;
        if (adds.length === 1) return p;
      }
      return null;
    }
    function rows(section) {
      const tagged = all(doc, rowSelectors[section]).filter(
        (el) => visible(el) && all(el, controls).some(inScope)
      );
      if (tagged.length)
        return tagged.filter((el) => !tagged.some((other) => el !== other && el.contains(other)));
      // Rows known by their controls' ids: each row is the smallest box
      // holding all of its own controls.
      const byId = new Map();
      for (const el of all(doc, '[id]')) {
        const m = rowIdPrefix[section].exec(el.id);
        if (m && inScope(el)) byId.set(m[1], [...(byId.get(m[1]) || []), el]);
      }
      if (byId.size) {
        const boxes = [...byId.values()].map((members) => {
          let p = members[0].parentElement;
          while (p && !members.every((m) => p.contains(m))) p = p.parentElement;
          return p;
        });
        const shown = boxes.filter((el) => el && visible(el));
        if (shown.length) return shown;
      }
      // Many company forms only identify rows by a heading or legend.
      // Never let a shared container turn several jobs into a single row.
      const numbered = all(doc, headingsInForm + ',[role="group"][aria-label]').filter(
        (h) => visible(h) && rowTitles[section].test(attr(h, 'aria-label') || text(h))
      );
      const containers = new Set();
      for (const h of numbered) {
        let p = h.matches('[role="group"]') ? h : h.parentElement;
        for (; p && !p.matches('form,main,body'); p = p.parentElement) {
          if (numbered.some((x) => x !== h && p.contains(x))) break;
          if (all(p, controls).some((el) => inScope(el) && fillable(el))) {
            containers.add(p);
            break;
          }
        }
      }
      if (containers.size) return [...containers];
      const area = sectionFor(section);
      if (!area) return [];
      // Where row IDs are opaque, recognize record groups by a school or
      // employer label inside a fieldset/row, within the named section.
      const primary =
        section === 'education'
          ? /^(?:school|school name|university)$/i
          : /^(?:employer|company|company name)$/i;
      const groups = all(area, 'fieldset,[role="group"],[data-row],.form-row,[data-field-path]').filter(
        (group) =>
          visible(group) &&
          group.querySelector(controls) &&
          all(group, 'label,.application-label').some((label) =>
            primary.test(text(label).replace(/[✱*]/g, '').trim())
          )
      );
      return groups.filter((el) => !groups.some((other) => el !== other && el.contains(other)));
    }
    // Extra fields on a file or drop descriptor: the upload widget, the
    // section heading (for label-less uploads) and whether it is on screen.
    function attachment(d, upload) {
      const heading = sectionHeading(d.el);
      d.upload = upload || null;
      // Greenhouse can replace the entire Attach button and its hidden input.
      // Keep the enclosing single-field containers before React removes them.
      d.uploadParents = [];
      if (d.type === 'file') {
        for (let p = d.el.parentElement; p && !p.matches('form,body,html'); p = p.parentElement) {
          if (all(p, 'input:not([type="hidden"]),textarea,select').some((el) => el !== d.el)) break;
          d.uploadParents.push(p);
          if (p === d.box || d.uploadParents.length === 6) break;
        }
      }
      d.section = heading.text;
      d.hint = sectionHint(heading.area, d.el);
      d.area = heading.area;
      d.shown = visible(d.anchor) && sized(d.anchor);
    }
    // Read the question tree from the inside out. A choice's text is
    // never a heading. Stop before reaching another employment record.
    function contextualize(d, previous) {
      if (['file', 'drop'].includes(d.type) || !d.label) return;
      const leaf = F.clean(d.label);
      const follow = BARE_FOLLOW_UP.test(leaf.replace(/\s*[*:]+$/, '')) ||
        /^(?:if (?:yes|no|so|other|applicable)\b|please (?:specify|explain|provide details)\b)/i.test(leaf);
      const parts = [leaf];
      const norm = (s) => F.clean(s).toLowerCase().replace(/[?:*\s]+$/, '');
      const add = (s) => {
        if (!s || !norm(s) || parts.some((p) => norm(p).includes(norm(s)))) return;
        if (rowTitles.experience.test(s) || rowTitles.education.test(s)) return;
        parts.unshift(s);
      };
      for (let p = d.el.parentElement; p && p !== d.rowElement && !p.matches('form,main,body'); p = p.parentElement) {
        const group = p.matches('fieldset,[role="group"],[role="radiogroup"],[data-question],.application-question,.field-wrapper,.ashby-application-form-field-entry');
        const heading = [...p.children].find((c) =>
          !c.contains(d.el) && c.matches('legend,h2,h3,h4,h5,h6,[role="heading"],.application-label,.ashby-application-form-question-title,[data-question-title]'));
        const title = (group && (attr(p, 'aria-label') || F.clean(attr(p, 'aria-labelledby').split(/\s+/).map((id) => text(byId(p, id))).join(' ')))) || text(heading);
        if (!title || title.length > 2000 || /^(?:personal information|education|work experience|application questions|additional information|contact information)$/i.test(title)) continue;
        if ((group && (follow || /\?|^(?:if|please|provide|describe|list|select|enter|tell us|reference|emergency contact|supervisor|manager)\b/i.test(title))) ||
            (heading && /\?/.test(title) && (heading.compareDocumentPosition(d.el) & 4) && all(p, headingsInForm).length === 1))
          add(title);
      }
      // A conditional field is sometimes a sibling of the Yes/No field.
      if (follow && parts.length === 1 && previous && previous.rowElement === d.rowElement &&
          previous.el.closest('form') === d.el.closest('form') &&
          ['radio', 'yesno', 'select', 'combo', 'checkbox'].includes(previous.type) &&
          (/\?/.test(previous.label) || previous.options?.some((o) => /^(yes|no|other)$/i.test(o))))
        add(previous.label);
      if (parts.length === 1) return;
      if (d.row) d.parentQuestion = parts.slice(0, -1).join(' · ');
      else {
        d.label = parts.join(' · ');
        d.labelLead = '';
      }
    }
    function collect() {
      if (ats === 'generic') generic = genericRoot(doc);
      const fields = [],
        choiceSets = new Map();
      const labels = new Map(all(doc, 'label[for]').map((label) => [attr(label, 'for'), label]));
      const rowMap = new Map();
      for (const section of Object.keys(rowSelectors)) {
        const entries = rows(section);
        const numbers = entries.map((el) => {
          const group = el.closest('[role="group"],fieldset');
          const titles = [attr(el, 'aria-label'), text(el.querySelector(headingsInForm)),
            attr(group, 'aria-label'), text(group?.querySelector(headingsInForm))];
          return Number(titles.map((s) => rowTitles[section].exec(s)).find(Boolean)?.[1]);
        });
        const numbered = numbers.every((n) => n > 0) && new Set(numbers).size === entries.length;
        entries.forEach((el, index) => {
          const number = numbered ? numbers[index] : index + 1;
          const name = (section === 'experience' ? 'Work Experience ' : 'Education ') + number;
          rowMap.set(el, { section, index, name, number });
        });
      }
      const shadows = openRoots(doc);
      const shadowFiles = shadows.flatMap((r) => all(r, 'input[type="file" i]'));
      // Web-component forms (SmartRecruiters) keep every field in a shadow root.
      const shadowControls = shadows.flatMap((r) => all(r, controls));
      // Several radios (or boxes) with no name, alone under one question's
      // text: that text and the box holding them; null for anything else.
      function unnamedChoices(el, type) {
        for (let p = el.parentElement, depth = 0; p && depth < 8 && !p.matches('form,main,body'); p = p.parentElement, depth++) {
          const inside = all(p, controls).filter(fillable);
          if (inside.some((c) => typeOf(c) !== type || attr(c, 'name'))) return null;
          const own = inside.flatMap((c) => [labels.get(c.id), c.closest('label')]).filter(Boolean);
          const question = all(p, questionText).find(
            (n) =>
              text(n) &&
              text(n).length <= 300 &&
              !n.querySelector(controls) &&
              !own.some((l) => l.contains(n) || n.contains(l)) &&
              ![...n.children].some((c) => text(c) === text(n))
          );
          if (question) return inside.length > 1 ? { box: p, question: text(question) } : null;
        }
        return null;
      }
      for (const el of [...all(doc, controls), ...shadowControls]) {
        if (
          widgetPart(el) ||
          !inScope(el) ||
          el.closest(captcha) ||
          el.closest('form')?.querySelector('input[type=password]') ||
          honeypot(el)
        )
          continue;
        let type = typeOf(el);
        // select2 (Spotify's university list on Lever) draws a box over a
        // hidden <select>: the <select> is the field, the box where it shows.
        if (el.matches('.select2-selection') && el.closest('.select2-container')?.previousElementSibling?.matches('select.select2-hidden-accessible'))
          continue;
        const buttons = el.matches('.ashby-application-form-input-yesno');
        if (!buttons && el.closest('.ashby-application-form-input-yesno')) continue;
        if (buttons) type = 'yesno';
        else if (el.matches('[role="combobox"],[aria-haspopup="listbox"]')) type = 'combo';
        // A combobox <div> wrapping its own text box (the ARIA 1.1 pattern):
        // the text box inside is the field.
        if (type === 'combo' && !['input', 'button', 'select'].includes(el.localName) && el.querySelector('input,select,textarea'))
          continue;
        // Workday keeps a dropdown's chosen value in a hidden box (no id or
        // name) beside its button: part of the dropdown, not a question.
        if (
          el.localName === 'input' &&
          !el.id &&
          !attr(el, 'name') &&
          [...(el.parentElement?.children || [])].some((c) => c.matches('button[aria-haspopup="listbox"]'))
        )
          continue;
        if (
          ![
            'text',
            'url',
            'email',
            'tel',
            'number',
            'month',
            'date',
            'textarea',
            'file',
            'checkbox',
            'select',
            'radio',
            'combo',
            'yesno',
          ].includes(type)
        )
          continue;
        const box = el.closest(wrapper) || (ats === 'generic' ? el.closest(genericBox) : null);
        let anchor = type === 'file' ? box || el.closest('.application--questions') || el : el;
        // A hidden file input behind a visible upload widget is still a target.
        const upload = type === 'file' ? uploadWidget(el) : null;
        if (upload && !visible(anchor) && visible(upload)) anchor = upload;
        if (el.matches('select.select2-hidden-accessible') && el.nextElementSibling?.matches('.select2-container')) anchor = el.nextElementSibling;
        // Rippling draws each choice as a <div role="radio"> over a hidden
        // (aria-hidden) input: the drawn choice is what's on screen.
        const choice = type === 'radio' ? el.closest('[role="radio"]') : null;
        if (choice && !visible(anchor) && visible(choice)) anchor = choice;
        // A choice that is disabled still belongs to its question: Workday's
        // disability form disables the other boxes once one is ticked, and
        // the question is all of them (a question whose choices are all
        // disabled is dropped below).
        const off = el.disabled || attr(el, 'aria-disabled') === 'true';
        if (!visible(anchor) || (off && type !== 'radio' && type !== 'checkbox') || (el.readOnly && type !== 'combo')) continue;
        const name = attr(el, 'name'),
          id = el.id || attr(box, 'data-field-path');
        const legend = el.closest('fieldset')?.querySelector('legend');
        // A question asked with one checkbox (OpenAI on Ashby: "I hereby
        // certify that…" over a single "I confirm I have read the above."):
        // the question, and whether it's required, are on the group's title,
        // not on the box. Groups of several boxes ("Select all that apply")
        // aren't one question per box, so they're left as they were.
        const boxGroup = type === 'checkbox' ? el.closest('.ashby-application-form-input-checkbox-group,fieldset') : null;
        const boxCount = boxGroup ? all(boxGroup, 'input[type="checkbox" i]').length : 0;
        const groupTitle =
          boxCount === 1 ? [...boxGroup.children].find((c) => c.matches('legend,.ashby-application-form-question-title')) : null;
        // Ashby's "select all that apply" (Notion: how you heard of the job)
        // names each box after its own option: the group is the question.
        const ashbyBoxes =
          boxCount > 1 && boxGroup.matches('.ashby-application-form-input-checkbox-group') ? boxGroup : null;
        const ashbyTitle = ashbyBoxes ? [...ashbyBoxes.children].find((c) => c.matches('.ashby-application-form-question-title,legend')) : null;
        const boxLabel =
          box?.querySelector('.application-label,.ashby-application-form-question-title') ||
          // On company-built forms the question is the text that wraps no
          // control; a choice's own <label> ("Yes") is not the question.
          (ats === 'generic' && box
            ? all(box, 'legend,[class*="label" i],[class*="Label"],h3,h4,p').find(
                // Never the box's own text: the "Select" a drawn dropdown
                // shows inside itself (Rippling) is no question.
                (n) => !n.querySelector(controls) && !n.closest('label') && !el.contains(n) && text(n) && !genericAria.test(text(n))
              )
            : null) ||
          box?.querySelector('legend,label');
        // A file input hidden inside its upload <label> takes that label's
        // aria-labelledby (Rippling: "Résumé"), minus the screen-reader
        // count ("Total 0 file selected").
        const labelledBy = (
          attr(el, 'aria-labelledby') || (type === 'file' ? attr(el.closest('label'), 'aria-labelledby') : '')
        )
          .split(/\s+/)
          .filter((id) => id && id !== el.id)
          .map((id) => text(byId(el, id)))
          .filter((t) => !fileCount.test(t))
          .join(' ');
        const root = el.getRootNode?.();
        const linked =
          labels.get(el.id) ||
          (root && root !== doc && el.id ? all(root, 'label[for]').find((l) => attr(l, 'for') === el.id) : null);
        const aria = ownAria(el, ats === 'workday');
        const ariaLabel = aria.label;
        // The question of a drawn radio group: the group's own label, else
        // the text above the group (never a choice's own text).
        const group = choice?.closest('[role="radiogroup"]');
        const groupLabel = group
          ? attr(group, 'aria-label') ||
            attr(group, 'aria-labelledby')
              .split(/\s+/)
              .filter(Boolean)
              .map((id) => text(byId(group, id)))
              .join(' ') ||
            nearbyLabel(group, (c) => group.contains(c), 6)
          : '';
        // A choice whose own label points at "<the question> yes" (Pinpoint
        // hides each Yes/No question that way, under one "3. Questions"
        // legend): the question is that text without the choice.
        let choiceQuestion = '';
        const ownLabel = ['radio', 'checkbox'].includes(type) ? linked || el.closest('label') : null;
        const ownRef = attr(ownLabel, 'aria-labelledby');
        if (ownRef) {
          const said = F.clean(ownRef.split(/\s+/).map((ref) => text(byId(ownLabel, ref))).join(' '));
          const own = text(ownLabel);
          if (own && said.length > own.length + 3 && said.toLowerCase().endsWith(own.toLowerCase()))
            choiceQuestion = F.clean(said.slice(0, said.length - own.length));
        }
        const ownWords = type === 'checkbox' && boxCount <= 1 ? text(linked || el.closest('label')) : '';
        let label =
          (['radio', 'checkbox', 'yesno'].includes(type) &&
            (choiceQuestion || (ownWords.length >= 15 ? ownWords : '') || F.clean(groupLabel) || text(boxLabel) || text(legend))) ||
          ariaLabel ||
          text(linked) ||
          labelledBy ||
          text(boxLabel) ||
          text(el.closest('label')) ||
          // A web component's own label attribute (<spl-input label="Email">).
          (root && root !== doc ? hostChain(el).reverse().map((h) => attr(h, 'label')).find(Boolean) : '') ||
          // A dropdown sits deeper under its label (Pinpoint's react-select: five
          // wrappers down from "Country").
          // Rippling's custom dropdowns sit deeper still (their question is a
          // <p> ten wrappers up, the box itself says only "Select").
          (ats === 'generic'
            ? nearbyLabel(el, undefined, type === 'combo' ? 6 : 4) || (type === 'combo' ? nearbyLabel(el, undefined, 10) : '') || attr(el, 'placeholder')
            : '');
        if (ashbyTitle && text(ashbyTitle)) label = text(ashbyTitle);
        const labelLead = leadLine(linked) || leadLine(attr(el, 'aria-labelledby') ? byId(el, attr(el, 'aria-labelledby').split(/\s+/)[0]) : null);
        // Radios and boxes with no name on a company-built form (Gem): the
        // choices under one question are that question, titled by its text.
        const unnamed = ats === 'generic' && (type === 'radio' || type === 'checkbox') && !name ? unnamedChoices(el, type) : null;
        if (unnamed) label = unnamed.question;
        // An upload box named only by its button: the question names it
        // (Workable's aria-labelledby holds both; BambooHR's is a <p> above).
        if (type === 'file' && UPLOAD_ONLY.test(F.clean(label))) {
          const said = attr(el, 'aria-labelledby')
            .split(/\s+/)
            .filter(Boolean)
            .map((ref) => text(byId(el, ref)))
            .filter((t) => t && !UPLOAD_ONLY.test(t))
            .join(' ');
          label = said || uploadQuestion(el) || label;
        }
        // SmartRecruiters: its resume box sits under the "Resume" title with
        // no label of its own; its "Easy Apply" box fills the form from a
        // resume and is left alone (like Ashby's "Autofill from resume").
        const dropzone = type === 'file' ? hostChain(el).find((h) => h.localName === 'spl-dropzone') : null;
        if (dropzone && attr(dropzone, 'data-test') === 'apply-with-resume-container') continue;
        if (dropzone && attr(dropzone, 'data-test') === 'resume-upload') label = 'Resume';
        // A box labelled only "month" / "day" / "year": the question above the
        // three boxes, plus which part this one is. On every system: Workday's
        // date boxes say only "Month" too, under "Desired Start Date".
        const BARE_PART = /^(?:month|day|year|mm|dd|yy|yyyy)$/i;
        const datePart = ['text', 'number'].includes(type) ? datePartOf(el) : '';
        // The question the field's box or fieldset shows, if it says more.
        const groupQuestion = () =>
          [text(legend), text(box?.querySelector('legend')), text(box?.querySelector('label'))].find(
            (t) => t && t.length <= 300 && !BARE_PART.test(t) && !BARE_FOLLOW_UP.test(t) && t.toLowerCase() !== F.clean(label).toLowerCase()
          ) || '';
        if (datePart && BARE_PART.test(F.clean(label))) {
          // Stops at the first wrapper holding any other control, so it never
          // takes the next question's text.
          const question = groupQuestion() || nearbyLabel(el, (c) => !!datePartOf(c), 10);
          if (question) label = question + ' (' + datePart + ')';
        }
        const meta = schema.get(name || id) || {};
        const d = {
          el,
          anchor,
          box,
          type,
          name,
          id,
          label: label || meta.label || '',
          labelLead: labelLead && labelLead !== F.clean(label) ? labelLead : '',
          datePart,
          automationId:
            attr(el, 'data-automation-id') || attr(box, 'data-automation-id').replace(/^formField-/, ''),
          required: !!(
            el.required ||
            el.hasAttribute('required') ||
            attr(el, 'aria-required') === 'true' ||
            (groupTitle && (/(?:^|\s)_required_/.test(attr(groupTitle, 'class')) || /[✱*]\s*$/.test(text(groupTitle)))) ||
            (ashbyTitle && /(?:^|\s)_required_/.test(attr(ashbyTitle, 'class'))) ||
            attr(el.closest('fieldset'), 'aria-required') === 'true' ||
            // Greenhouse marks the upload's wrapper, not its file box.
            (type === 'file' && attr(uploadGroup(el), 'aria-required') === 'true') ||
            aria.required ||
            /[✱*]/.test(label) ||
            boxLabel?.className.includes('_required_') ||
            meta.required
          ),
          autocomplete: attr(el, 'autocomplete'),
          placeholder: attr(el, 'placeholder'),
          maxLength: el.maxLength > 0 ? el.maxLength : 0,
          pattern: attr(el, 'pattern'),
          boxId: attr(box, 'data-automation-id'),
          datePicker: datePicker(el),
          safetyText: [text(legend), text(boxLabel), labelledBy].join(' '),
          eeo: !!el.closest(
            '.eeoc__container,.eeoc__question__wrapper,[class*="demographic"],[data-qa*="eeo"]'
          ),
        };
        if (groupTitle && text(groupTitle) && text(groupTitle) !== d.label) d.question = text(groupTitle).slice(0, 2000);
        // "Check this box to confirm the statement above.": the statement, for
        // you to read with it. Kept out when it says something only you can
        // say, so the box is asked, not ticked (F.agreementAnswer).
        if (type === 'checkbox' && !F.continueBox(d.label) && F.pointerBox(d.label)) {
          const statement = statementBeside(el, d.label);
          if (F.plainStatement(statement)) d.question = statement.slice(-2000);
        }
        // Workday puts the statement above the control, outside its label.
        // Include it in review so a generic tick-box prompt has context.
        if (ats === 'workday' && d.type === 'checkbox' && F.continueBox(d.label)) {
          const terms = el.closest('[data-automation-id="formField-acceptTermsAndAgreements"]');
          const statement = terms?.previousElementSibling?.querySelector('[data-automation-id="instructionalText"]');
          if (statement) d.question = text(statement).replace(/\u200b/g, '').trim().slice(-2000);
        }
        // An upload that also takes typed text (Greenhouse's "Enter manually"):
        // once its box is open, the box is the field, named by the upload it
        // belongs to, and the file beside it isn't asked for any more.
        if (type === 'file' && typedBox(el)) continue;
        if (type === 'textarea' && /^(?:$|(?:or )?(?:enter|type|paste|write)\b)/i.test(d.label)) {
          const group = uploadGroup(el);
          const title = group && text(doc.getElementById(attr(group, 'aria-labelledby').split(/\s+/)[0]) || group.querySelector('.upload-label,legend,label:not([for$="_text"])'));
          if (title) {
            d.label = title.replace(/\s*[*✱]+\s*$/, '');
            d.required = d.required || attr(group, 'aria-required') === 'true' || /[*✱]\s*$/.test(title);
          }
        }
        if (/captcha|turnstile/i.test([d.label, d.safetyText, d.automationId].join(' '))) continue;
        if (ats === 'lever' && boxLabel?.classList.contains('application-label')) d.label = text(boxLabel);
        if (['smsConsent', 'whatsAppConsent'].includes(name))
          d.label = name === 'smsConsent' ? 'SMS consent' : 'WhatsApp consent';
        if (
          type === 'file' &&
          /^(?:attach|upload)$/i.test(d.label) &&
          ['resume', 'cover_letter'].includes(id)
        ) {
          d.label = id === 'resume' ? 'Resume' : 'Cover letter';
        }
        if (type === 'file') attachment(d, upload);
        // The country picker of a phone field ("Country" next to "Phone")
        // chooses the calling code, not where you live.
        // Also Rippling's ("Search", in data-testid="phone_number-code") and
        // Recruitee's ("Select country calling code: Poland", which changes
        // with the country picked).
        if (el.closest('.phone-input__country,[data-testid="phone_number-code"]') || /^select country (?:calling |dialing |phone )?code\b/i.test(d.label))
          d.label = 'Phone country code';
        else if (
          type !== 'tel' &&
          !el.matches(phoneInput) &&
          /^(?:country|country code|code|country\/region|country or region|region)$/.test(F.labelKey(d.label)) &&
          phoneGroup(el)
        )
          d.label = 'Phone country code';
        for (let p = el; p; p = p.parentElement) {
          if (rowMap.has(p)) {
            d.row = rowMap.get(p);
            d.rowElement = p;
            break;
          }
        }
        if (type === 'radio' || type === 'checkbox') {
          // Workday's "select all that apply" boxes (Vanguard's FINRA exams)
          // have no name: the ones in one question's box are one question.
          const set = ashbyBoxes || name || (type === 'checkbox' && ats === 'workday' && box) || unnamed?.box || '';
          const list = choiceSets.get(set) || [];
          const previous =
            set &&
            list.find(
              (f) => f.type === type && f.el.form === el.form && f.box === box && f.rowElement === d.rowElement && f.label === d.label
            );
          if (previous) {
            previous.members.push(el);
            continue;
          }
          d.members = [el];
          list.push(d);
          choiceSets.set(set, list);
        }
        if (buttons) d.members = all(el, 'button[data-option]');
        // A Workday search picker ("How Did You Hear About Us?", Field of
        // Study): a list to pick from, though it looks like a text box.
        if (el.localName === 'input' && el.matches('[data-uxi-widget-type="selectinput"]')) d.picker = true;
        fields.push(d);
      }
      // Choices drawn as role="radio" elements with no input of their own
      // (SmartRecruiters' <spl-radio>s, put into a <fieldset
      // role="radiogroup"> from outside its shadow root): one radio question
      // per group, in its place among the others.
      const drawnIn = (g) => {
        const found = all(g, '[role="radio"]');
        for (const slot of all(g, 'slot'))
          for (const n of slot.assignedElements?.({ flatten: true }) || []) {
            if (n.matches('[role="radio"]')) found.push(n);
            found.push(...all(n, '[role="radio"]'));
          }
        return [...new Set(found)];
      };
      for (const g of [doc, ...shadows].flatMap((r) => all(r, '[role="radiogroup"]'))) {
        const drawn = drawnIn(g);
        const members = drawn.filter((m) => !m.matches('input') && !m.querySelector('input') && !m.shadowRoot?.querySelector('input'));
        if (members.length < 2 || members.length !== drawn.length) continue;
        const el = members[0];
        // A group that holds a field already found (Rippling's drawn choices
        // over real radios) is that field.
        if (fields.some((f) => f.members?.some((m) => members.includes(m)) || within(f.el, g) || members.some((m) => within(f.el, m))) || !inScope(el) || el.closest(captcha) || honeypot(el)) continue;
        const anchor = members.find(visible);
        if (!anchor || members.every((m) => attr(m, 'aria-disabled') === 'true')) continue;
        const label = F.clean(
          attr(g, 'aria-label') ||
            attr(g, 'aria-labelledby')
              .split(/\s+/)
              .filter(Boolean)
              .map((id) => text(byId(g, id)))
              .join(' ') ||
            nearbyLabel(g, (c) => members.includes(c), 6)
        );
        const d = {
          el,
          anchor,
          box: null,
          type: 'radio',
          name: '',
          id: (g.getRootNode?.()?.host || g).id || g.id || '',
          label,
          labelLead: '',
          datePart: '',
          automationId: '',
          required: attr(g, 'aria-required') === 'true' || /[✱*]/.test(label),
          autocomplete: '',
          placeholder: '',
          maxLength: 0,
          pattern: '',
          boxId: '',
          datePicker: false,
          safetyText: label,
          eeo: false,
          members,
        };
        const at = fields.findIndex((f) => composedOrder(el, f.el) < 0);
        fields.splice(at < 0 ? fields.length : at, 0, d);
      }
      // Drop-only upload zones (no file input anywhere inside them).
      const taken = fields.filter((d) => d.type === 'file');
      const zones = [doc, ...shadows].flatMap((r) => all(r, dropZone));
      for (const zone of zones) {
        if (
          zones.some((other) => other !== zone && other.contains(zone)) ||
          zone.querySelector('input[type="file" i]') ||
          shadowFiles.some((input) => zone.contains(outerHost(input)) || zone.contains(input)) ||
          !inScope(zone) ||
          !visible(zone) ||
          zone.closest(captcha) ||
          zone.closest('form')?.querySelector('input[type=password]')
        )
          continue;
        const box = zone.closest(wrapper) || (ats === 'generic' ? zone.closest(genericBox) : null);
        if (box && taken.some((d) => box.contains(d.el) || d.el.contains?.(box))) continue;
        const boxLabel = box?.querySelector('.application-label,.ashby-application-form-question-title,legend,label');
        const labelledBy = attr(zone, 'aria-labelledby')
          .split(/\s+/)
          .filter(Boolean)
          .map((id) => text(byId(zone, id)))
          .join(' ');
        const own = text(zone);
        const label =
          attr(zone, 'aria-label') || labelledBy || text(boxLabel) || (own.length <= 100 ? own : '') || '';
        const d = {
          el: zone,
          anchor: zone,
          box,
          type: 'drop',
          name: '',
          id: zone.id || attr(box, 'data-field-path'),
          label,
          automationId: attr(zone, 'data-automation-id') || attr(box, 'data-automation-id').replace(/^formField-/, ''),
          required: !!(
            attr(zone, 'aria-required') === 'true' ||
            /[✱*]/.test(label) ||
            boxLabel?.className?.includes?.('_required_')
          ),
          autocomplete: '',
          placeholder: '',
          boxId: attr(box, 'data-automation-id'),
          datePicker: false,
          safetyText: [text(boxLabel), labelledBy].join(' '),
          eeo: false,
        };
        if (/captcha|turnstile/i.test([d.label, d.safetyText, d.automationId].join(' '))) continue;
        attachment(d, zone);
        fields.push(d);
      }
      // Ranking inputs for F.attachmentRank, and a widget scope per upload
      // that holds no other upload (for holds()).
      const uploads = fields.filter((d) => d.type === 'file' || d.type === 'drop');
      [...uploads].sort((a, b) => composedOrder(a.el, b.el)).forEach((d, i) => (d.order = i));
      for (const d of uploads) {
        if (d.area && uploads.some((o) => o !== d && d.area.contains(outerHost(o.el)) && o.el !== d.el))
          d.area = null;
        d.label = F.attachmentLabel(d);
      }
      // A phone next to its own country-code control takes the national
      // number; so does one inside an intl-tel-input box (its flag is the code).
      const codeField = fields.some((d) => F.classify(d).path === 'contact.phoneCountryCode');
      for (const d of fields) {
        if (F.classify(d).path !== 'contact.phone') continue;
        d.iti = d.el.closest('.iti') || null;
        // Workday always asks the code in its own Country Phone Code box,
        // and takes the number only as digits, spaces, dashes, dots and
        // brackets, 3 to 20 of them (its page's own check: "Enter a valid
        // format for Phone Number."): never a "+".
        d.phoneSplit = !!(d.iti || codeField || ats === 'workday');
        if (ats === 'workday' && !d.pattern) d.pattern = WORKDAY_PHONE;
      }
      // Boxes and choices that are all disabled: nothing to answer.
      const off = (m) => m.disabled || attr(m, 'aria-disabled') === 'true';
      for (let i = fields.length - 1; i >= 0; i--) {
        const d = fields[i];
        if ((d.type === 'radio' || d.type === 'checkbox') && (d.members || [d.el]).every(off)) fields.splice(i, 1);
      }
      for (const d of fields) {
        if (d.type === 'select') d.members = all(d.el, 'option');
        if (d.members)
          d.options = d.members.map((m) =>
            // Ashby labels each radio with a sibling <label for=…>, not a wrapper.
            m.localName === 'input'
              ? text(m.closest('label')) || text(labels.get(m.id)) || text(m.closest('[role="radio"]')) || attr(m, 'value')
              : text(m) || attr(m, 'label') || attr(m, 'aria-label')
          );
      }
      fields.forEach((d, i) => contextualize(d, fields[i - 1]));
      for (const d of fields) {
        if (!d.section && !d.row && d.el) {
          const heading = sectionHeading(d.el);
          if (heading.text && F.clean(heading.text).toLowerCase() !== F.clean(d.label).toLowerCase()) {
            d.section = heading.text;
            if (!d.hint) d.hint = sectionHint(heading.area, d.el);
          }
        }
      }
      return fields;
    }

    // A "select all that apply" group: several boxes, one question. Your
    // answer to it is its options, "; " between them ("S7; SIE"), or one.
    const boxGroup = (d) => d.type === 'checkbox' && (d.members?.length || 0) > 1;
    const ticked = (m) => !!m.checked || attr(m, 'aria-checked') === 'true';
    // The boxes an answer names (by place), or null when a part names none.
    function groupPicks(d, values) {
      const list = Array.isArray(values) ? values : [values];
      const v = F.clean(list[0]);
      if (!v) return null;
      const whole = F.pick(d.options, list);
      if (whole >= 0) return [whole];
      const parts = v.split(/\s*;\s*/).filter(Boolean);
      const picks = parts.map((p) => F.pick(d.options, [p]));
      return parts.length && picks.every((i) => i >= 0) ? [...new Set(picks)] : null;
    }
    function read(d) {
      refresh(d);
      const el = d.el;
      if (d.type === 'file' || d.type === 'drop') {
        if (d.type === 'file' && el.isConnected && (el.files?.[0]?.name || el.value)) return el.files?.[0]?.name || el.value;
        return attachedName(d);
      }
      if (d.type === 'radio') {
        const selected =
          d.options[d.members.findIndex((m) => m.checked || attr(m.closest('[role="radio"]'), 'aria-checked') === 'true')];
        if (selected) return selected;
        const sibling =
          d.name &&
          all(doc, 'input[type="radio"]:checked').find((m) => m.name === d.name && m.form === el.form);
        return sibling ? 'Already selected' : '';
      }
      if (d.type === 'yesno') return text(d.members.find((m) => attr(m, 'aria-pressed') === 'true'));
      if (d.type === 'checkbox') {
        if (boxGroup(d)) return d.members.map((m, i) => (ticked(m) ? d.options[i] : '')).filter(Boolean).join('; ');
        return (d.members || [el]).some((m) => m.checked) ? 'Checked' : '';
      }
      if (d.type === 'select') return el.value ? text(d.members.find((o) => o.selected)) || el.value : '';
      // A Workday multiselect (Field of Study, Skills) holds what is picked
      // as items; text typed in its search box is no answer.
      if (el.matches('[data-uxi-widget-type="selectinput"]')) return pickedItems(d).join(', ');
      if (d.type === 'combo' || el.matches('[data-automation-id="searchBox"]')) {
        const selected =
          el
            .closest('.select__control,.react-select__control')
            ?.querySelector('.select__single-value,.select__multi-value,.react-select__single-value,.react-select__multi-value,[class*="-singleValue"]') ||
          d.box?.querySelector('[data-automation-id="selectedItem"],[data-automation-id="selectedItemList"]');
        // A button or <div> combobox shows its choice as its own text; its
        // value is no answer (Workday's is an id: "0c40f6bd…").
        const value =
          text(selected) || (el.matches('button,[role="button"],[role="combobox"]:not(input)') ? shown(el) : el.value || '');
        return placeholder(value) ? '' : value;
      }
      if (spin(el)) return attr(el, 'aria-valuenow') || '';
      return el.value || '';
    }
    const isPhone = (d) => d.type === 'tel' || F.classify(d).path === 'contact.phone';
    function blank(d) {
      const value = read(d);
      if (!value) return true;
      // A calling code alone, or a number the field's own rule refuses (one
      // Workday filled in from your account as "+1 (617) …"), is no answer.
      if (isPhone(d)) return /^\+\s?\d{1,4}$/.test(F.clean(value)) || !fitsPattern(d, F.clean(value));
      // A country list still on its first option and naming no country
      // ("International", "Choose a country") has no answer yet.
      if (d.type === 'select' && d.el.selectedIndex <= 0 && ['address.country', 'contact.phoneCountryCode'].includes(F.classify(d).path)) {
        const p = F.countryParts(value);
        return !p.country && !p.dials.length;
      }
      return false;
    }
    function widgets(d) {
      return [d.box, d.upload, ...(d.uploadParents || []), d.type === 'drop' ? d.el : null].filter(
        (n, i, list) => n?.isConnected && list.indexOf(n) === i
      );
    }
    // The web component a file box sits in (SmartRecruiters' <spl-dropzone>),
    // which draws the attached file's name in its own shadow root.
    const fileHost = (d) => {
      const chain = hostChain(d.el);
      return chain.length > 1 ? chain[chain.length - 2] : null;
    };
    // An element's text with what its open shadow roots draw.
    function deepText(node, depth = 0) {
      if (!node) return '';
      // A shadow root's text is its children's.
      let out = node.nodeType === 11 ? [...node.childNodes].map((c) => c.textContent || '').join(' ') : node.textContent || '';
      if (depth > 6) return out;
      for (const root of [node.shadowRoot, ...all(node, '*').map((n) => n.shadowRoot)]) if (root) out += ' ' + deepText(root, depth + 1);
      return out;
    }
    // A file the ATS shows as attached: its file-name chip, or a file name
    // in the upload widget's text.
    function attachedName(d) {
      for (const scope of widgets(d)) {
        const chip = all(scope, fileName).find((n) => text(n) && !/^(?:no file|none)\b/i.test(text(n)));
        if (chip) return text(chip);
      }
      for (const scope of widgets(d)) {
        const match = fileInText.exec(text(scope));
        if (match) return match[0];
      }
      const host = fileHost(d);
      const drawn = host && fileInText.exec(F.clean(deepText(host)));
      return drawn ? drawn[0] : '';
    }
    // The answer the user gave, for the answer bank: only an option of this
    // control itself (never the "Already selected" stand-in), never a file.
    function answer(d) {
      if (d.type === 'file' || d.type === 'drop' || (d.type === 'checkbox' && !boxGroup(d))) return '';
      if (d.type === 'radio') return d.options[d.members.findIndex((m) => m.checked)] || '';
      return F.clean(read(d));
    }
    // Final-value check: React forms can revert a programmatic value on the
    // next render, so a field counts as filled only if it still holds it.
    function holds(d, values) {
      if (d.type === 'file' || d.type === 'drop') {
        const boxes = widgets(d);
        if (boxes.some((box) => box.querySelector('[role="progressbar"]:not([aria-valuenow="100"])'))) return false;
        if (d.type === 'file' && d.el.isConnected && d.el.files?.length)
          return values.includes(d.el.files[0].name);
        // Greenhouse swaps the input for an upload widget, then a file chip.
        const named = (scope) => values.some((v) => v && text(scope).includes(F.clean(v)));
        if (boxes.some(named)) return true;
        // Drawn in its upload component's own shadow root (SmartRecruiters).
        const host = fileHost(d);
        if (host && values.some((v) => v && F.clean(deepText(host)).includes(v))) return true;
        // Workday can replace the whole drop zone; its section still shows the name.
        return !!d.area?.isConnected && named(d.area);
      }
      d = again(d);
      if (!d.el.isConnected) return false;
      if (placeSearch(d)) return F.pickPlace([read(d)], values.place || values[0]) === 0;
      if (d.type === 'checkbox') {
        if (!boxGroup(d)) return read(d) === values[0];
        const picks = groupPicks(d, values);
        return !!picks && d.members.every((m, i) => ticked(m) === picks.includes(i));
      }
      if (datePicker(d.el)) return !!values[0] && read(d) === F.usDate(values[0]);
      const value = read(d);
      if (values.phone) {
        const got = F.digitsOf(value),
          want = F.digitsOf(values[0]);
        return !!want && (got === want || got.endsWith(want));
      }
      // The closest option picked for you (values.picked) is what it holds.
      const now = d.el.matches('[data-uxi-widget-type="selectinput"]') ? pickedItems(d) : [value];
      if (values.picked && now.some((l) => F.clean(l) === F.clean(values.picked))) return true;
      if (d.members || d.type === 'combo' || values.country || values.match) return F.pick([value], values) === 0;
      // An option that names your answer ("Job Board - LinkedIn" for "LinkedIn").
      if (values.loose && now.some((l) => F.pick([l], values) === 0)) return true;
      if (value === values[0]) return true;
      // A number the form wrote its own way ("3.8" shown as "3.80").
      const number = /^\s*\d+(?:\.\d+)?\s*$/;
      return number.test(value) && number.test(values[0]) && Number(value) === Number(values[0]);
    }
    // The one box whose answer is being replaced (replaceOwn); every other box
    // that holds something is left alone.
    let replacing = null;
    function available(d) {
      return (
        visible(d.anchor) &&
        d.el.isConnected &&
        inScope(d.el) &&
        !d.el.disabled &&
        !d.el.closest(captcha) &&
        (!d.el.readOnly || d.type === 'combo') &&
        !['password', 'hidden'].includes(typeOf(d.el)) &&
        (typeOf(d.el) !== 'submit' || listTrigger(d.el)) &&
        !honeypot(d.el) &&
        (blank(d) || (!!replacing && replacing === d.el))
      );
    }
    // Why `available(d)` is false, in words for the panel ('' when it isn't).
    function unavailable(d) {
      if (!d.el.isConnected) return 'the box is gone from the page';
      if (!visible(d.anchor)) return 'the box is hidden';
      if (!inScope(d.el)) return 'the box is outside the application form';
      if (d.el.disabled) return 'the box is disabled';
      if (d.el.closest(captcha)) return 'the box is in a CAPTCHA';
      if (d.el.readOnly && d.type !== 'combo') return 'the box is read-only';
      if (honeypot(d.el)) return 'the box looks like a hidden trap field';
      if (!blank(d)) return 'the box already has text';
      return available(d) ? '' : 'the box can’t be typed in';
    }
    // The same box after the page drew it again (Workday redraws a row on
    // each change), found by its id; `d` itself while it's on the page.
    // A field the page drew again (choosing a country redraws the fields
    // under it: HPE's State and Phone Device Type): the same field by its
    // id, in place, a dropdown with its new options.
    // A group of boxes or choices the page drew again (Workday, after a box
    // is ticked): the same ones found again by their ids, else null.
    function regroup(d) {
      const old = d.members;
      if (!old?.length || old.every((m) => m.isConnected) || !old.every((m) => m.id)) return null;
      const found = old.map((m) => doc.getElementById(m.id));
      if (found.some((m, i) => !m || m.localName !== old[i].localName)) return null;
      const el = found[old.indexOf(d.el)] || found[0];
      return { members: found, el, anchor: found.find(visible) || el, box: el.closest(wrapper) || d.box };
    }
    function refresh(d) {
      if (['radio', 'checkbox'].includes(d?.type)) {
        const drawn = regroup(d);
        if (drawn) Object.assign(d, drawn);
        return d;
      }
      if (!d?.el || d.el.isConnected || !d.el.id || ['file', 'drop'].includes(d.type)) return d;
      const el = doc.getElementById(d.el.id);
      if (!el || el.localName !== d.el.localName) return d;
      Object.assign(d, { el, anchor: el, box: el.closest(wrapper) || d.box });
      if (d.type === 'select') {
        d.members = all(el, 'option');
        d.options = d.members.map((m) => text(m));
      }
      return d;
    }
    function again(d) {
      if (['radio', 'checkbox'].includes(d.type)) {
        const drawn = regroup(d);
        return drawn ? { ...d, ...drawn } : d;
      }
      if (d.el.isConnected || !d.el.id || d.members || ['file', 'drop'].includes(d.type)) return d;
      const el = doc.getElementById(d.el.id);
      if (!el || el.localName !== d.el.localName) return d;
      return { ...d, el, anchor: el, box: el.closest(wrapper) || d.box };
    }
    // The items picked in a Workday multiselect ("RabbitMQ (Suggested)").
    function pickedItems(d) {
      const list = d.el.closest('[data-uxi-widget-type="multiselect"]') || d.box;
      return all(list, '[data-automation-id="selectedItem"]').map((item) => text(item)).filter(Boolean);
    }
    function menuFor(el) {
      const id = attr(el, 'aria-controls') || attr(el, 'aria-owns');
      // The list may sit in an outer shadow root (SmartRecruiters' City: the
      // box inside <spl-input>, its list inside <spl-autocomplete>).
      const owned =
        id &&
        ([...hostChain(el)].reverse().map((n) => n.getRootNode?.().getElementById?.(id)).find(Boolean) || doc.getElementById(id));
      if (owned) return owned;
      const nearby = el
        .closest('.select-shell,[data-automation-id^="formField"]')
        ?.querySelector('[role="listbox"]:not([data-automation-id="selectedItemList"])');
      return nearby || null;
    }
    // A menu's options: its [role=option] elements, or the elements slotted
    // into it from outside its shadow root (SmartRecruiters' <spl-select-option>).
    function menuOptions(menu) {
      const own = all(menu, '[role="option"]');
      if (own.length) return own.map((o) => ({ el: o, label: text(o) }));
      // An older react-select (Pinpoint's State) names its options only by class.
      const classed = all(menu, '.react-select__option,.select__option');
      if (classed.length) return classed.map((o) => ({ el: o, label: text(o) }));
      // SmartRecruiters' City list: <spl-select-option>s, each drawing its
      // option inside its own shadow root.
      const drawn = [...menu.children].filter((o) => o.localName === 'spl-select-option');
      if (drawn.length) return drawn.map((o) => ({ el: o, label: text(o) || attr(o, 'label') }));
      return all(menu, 'slot')
        .flatMap((slot) => slot.assignedElements?.({ flatten: true }) || [])
        .filter((o) => attr(o, 'role') === 'option' || o.shadowRoot?.querySelector('[role="option"]'))
        .map((o) => ({ el: o, label: text(o) || attr(o, 'label') }));
    }
    async function combo(d, values, active) {
      const el = d.el,
        win = doc.defaultView;
      if (!safeButton(el) || !available(d)) return false;
      // A long country list may show only part of itself: after a moment,
      // type the country's name to narrow it (text comboboxes only).
      let typed = false,
        picked = false,
        scroller,
        scrolls = 0;
      const type = (v) => {
        nativeSet(el, 'value', v);
        el.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
      };
      const before = new Set(all(doc, '[role="listbox"]').filter(visible));
      // A full press (pointer and mouse events, then a click): what Rippling's
      // menus open on. ArrowDown doesn't open them.
      const press = () => {
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
          el.dispatchEvent(new win.MouseEvent(type, { button: 0, bubbles: true, cancelable: true, view: win }));
      };
      let pressed = false;
      const disclosure = ats === 'workday' && el.localName === 'button' && F.classify(d).kind === 'eeo';
      let opened, previous = '', stable = 0;
      if (disclosure) el.focus?.();
      if (el.localName === 'button' || ats === 'workday') el.click();
      else if (el.matches('[role="combobox"]:not(input),[data-pebble-searchable-select]')) {
        pressed = true;
        if (el.localName === 'input') el.focus();
        press();
      } else if (el.matches('.select__input')) {
        for (const type of ['mousedown', 'mouseup', 'click']) {
          el.dispatchEvent(
            new doc.defaultView.MouseEvent(type, {
              button: 0,
              bubbles: true,
              cancelable: true,
              view: doc.defaultView,
            })
          );
        }
      } else {
        el.focus();
        const win = doc.defaultView;
        // A web component's box (SmartRecruiters' <spl-autocomplete>: Gender,
        // Race) hears focus and keys only from events that leave its shadow
        // root, and a background window gives no real focus.
        if (el.getRootNode?.() !== doc) {
          const Focus = typeof win.FocusEvent === 'function' ? win.FocusEvent : win.Event;
          el.dispatchEvent(new Focus('focusin', { bubbles: true, composed: true }));
          el.dispatchEvent(new Focus('focus', { composed: true }));
        }
        el.dispatchEvent(
          new win.KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, composed: true })
        );
      }
      try {
        for (let n = 0; n < (disclosure ? 48 : 12); n++) {
          let menu = menuFor(el);
          // A Workday popover can be portalled to body with no controls or expanded attribute.
          if (disclosure && (!menu || !visible(menu))) {
            const added = all(doc, '[role="listbox"]').filter((m) =>
              !before.has(m) && visible(m) && !m.matches('[data-automation-id="selectedItemList"]'));
            menu = added.length === 1 ? added[0] : null;
          }
          if (disclosure && menu) opened = menu;
          if (!menu && !disclosure && ats === 'workday' && attr(el, 'aria-expanded') === 'true') {
            const added = all(doc, '[role="listbox"]').filter((m) => !before.has(m) && visible(m));
            if (added.length === 1) menu = added[0];
          }
          if (!active()) return false;
          // Still closed after the key: one press, as a person would click it.
          if (!menu && !pressed && n === 3 && el.localName !== 'button' && ats !== 'workday') {
            pressed = true;
            press();
          }
          // Once the filter text is typed the box holds it: that is not an answer.
          if (menu && (typed || available(d))) {
            const options = menuOptions(menu).filter((o) => visible(o.el) && safeButton(o.el));
            if (disclosure) {
              const labels = F.realOptions(options.map((o) => o.label));
              const current = JSON.stringify(labels);
              stable = current === previous ? stable + 1 : 0;
              previous = current;
              // A placeholder or a partially rendered list isn't the complete set of choices.
              if (labels.length < 2 || stable < 3 || attr(menu, 'aria-busy') === 'true') {
                await pause(35);
                continue;
              }
              d.options = labels;
              if (!values.peek && F.pick(options.map((o) => o.label), values) < 0) return false;
            }
            // Only looking (peekOptions): read the labels, pick nothing.
            if (values.peek) {
              if (!options.length) {
                await pause(35);
                continue;
              }
              values.peek.push(...options.map((o) => o.label).filter(Boolean));
              return false;
            }
            // Your own answer, else (once the list has had a moment to
            // fill) the closest option or "Other" (F.listPick).
            let { index, how } = F.listPick(options.map((o) => o.label), values);
            if (how !== 'exact' && n < 3) index = -1;
            if (index >= 0) {
              const label = F.clean(options[index].label);
              landing(options[index].el).click();
              // Workday redraws the button after a pick: read the one now there.
              for (let wait = 0; wait < 12 && !picked; wait++) {
                await pause(wait ? 50 : 35);
                const shown = F.clean(read(again(d)));
                picked = how === 'exact' ? F.pick([shown], values) === 0 : shown === label;
              }
              if (picked && how !== 'exact') nearPick(values, label, how);
              return picked;
            }
            if (!typed && n >= 3 && values.query && el.localName === 'input' && !el.readOnly) {
              typed = true;
              type(values.query);
              n = Math.min(n, 4);
            }
            // A list a button opens that draws only part of itself (Recruitee's
            // calling codes: the seven countries around the one chosen):
            // scrolled through from the top while it moves.
            if (n >= 3 && el.localName === 'button') {
              if (scroller === undefined) {
                scroller = [menu, ...all(menu, '*')].find((s) => s.scrollHeight > s.clientHeight + 4) || null;
                if (scroller) {
                  scroller.scrollTop = 0;
                  scroller.dispatchEvent(new win.Event('scroll'));
                  n = Math.min(n, 4);
                }
              } else if (scroller && scrolls < 120) {
                const top = scroller.scrollTop;
                scroller.scrollTop = top + Math.max(40, scroller.clientHeight * 0.8);
                scroller.dispatchEvent(new win.Event('scroll'));
                if (scroller.scrollTop !== top) {
                  scrolls++;
                  n = Math.min(n, 4);
                }
              }
            }
          }
          await pause(typed ? 60 : 35);
        }
        return false;
      } finally {
        if (typed && !picked && el.isConnected && el.value === values.query) type('');
        if (el.isConnected && (attr(el, 'aria-expanded') === 'true' || (!picked && opened?.isConnected && visible(opened)))) {
          el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
          el.blur();
        }
      }
    }
    // A dropdown's options, for an AI pick: its own list, or (a menu that
    // shows them only when open) opened, read and closed again, with nothing
    // chosen. Empty when there's nothing to read.
    async function peekOptions(d, active = () => true) {
      if (d.options?.length) return d.options;
      if (d.picker) {
        if (!available(d)) return [];
        try {
          return [...new Set(await pickerOptions(d, active))];
        } finally {
          closePrompt(d);
          // Not left focused: a focused box reads as one you're typing in
          // (and then gets no AI draft).
          if (d.el.isConnected && doc.activeElement === d.el) d.el.blur?.();
        }
      }
      if (d.type !== 'combo' || !available(d)) return [];
      const values = Object.assign([], { peek: [] });
      // Nothing is typed while peeking (no `query`), so the box stays empty.
      await combo(d, values, active);
      return [...new Set(values.peek.map((l) => F.clean(l)).filter(Boolean))];
    }
    // An intl-tel-input box: choose the phone's country from its flag menu
    // when the flag shows another (or none).
    async function itiCountry(d, iso) {
      const box = d.iti;
      if (!box?.isConnected || !iso) return false;
      const code = iso.toLowerCase();
      const flag = () => box.querySelector('.iti__selected-flag .iti__flag,.iti__selected-country .iti__flag');
      if (flag()?.classList.contains('iti__' + code)) return true;
      const button = box.querySelector('.iti__selected-country,.iti__selected-flag');
      if (!button || button.disabled || attr(button, 'aria-disabled') === 'true' || !safeButton(button)) return false;
      button.click();
      let item = null;
      for (let n = 0; n < 10 && !item; n++) {
        await pause(30);
        // The menu sits in the box, or in <body> when the site moves it there.
        item =
          box.querySelector(`.iti__country[data-country-code="${code}"]`) ||
          all(doc, `.iti__country-list .iti__country[data-country-code="${code}"]`).find(visible) ||
          null;
      }
      if (item) item.click();
      await pause(30);
      if (attr(button, 'aria-expanded') === 'true') button.click();
      return !!flag()?.classList.contains('iti__' + code);
    }
    // Type into a search box, then pick the one suggestion the matcher
    // accepts. Places by default; school and major lists pass their own.
    // Enter, as Workday's search boxes wait for it (with the legacy key
    // codes some handlers still read).
    function enter(el) {
      const win = doc.defaultView;
      for (const type of ['keydown', 'keypress', 'keyup'])
        el.dispatchEvent(new win.KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
    // Workday's search results: each a "promptOption" (its label in
    // data-automation-label) wherever the list is drawn, never the items
    // this box already holds.
    function promptResults(d) {
      const own = d.el.closest('[data-uxi-widget-type="multiselect"]');
      return all(doc, '[data-automation-id="promptOption"]')
        .filter((o) => visible(o) && !(own && own.contains(o)) && !o.closest('[data-automation-id="selectedItem"]'))
        .map((o) => ({
          // The inner row takes a press; the outer one ("menuItem") doesn't.
          el: o.closest('[data-automation-id="promptLeafNode"],[role="option"]') || o,
          label: F.clean(attr(o, 'data-automation-label') || text(o)),
        }));
    }
    // ─── Workday search pickers, by their list ──────────────────────────
    // As seen on a live Workday form (Vanguard, "How Did You Hear About
    // Us?"): a press opens the list; each row is a "menuItem" whose inner
    // "promptLeafNode" is what takes a press (a press on the row itself does
    // nothing). A category ("Job Board": a side arrow and no box to tick)
    // shows choices of its own, with a Back arrow above them. The list draws
    // only the rows in view, so it's scrolled for the rest; a row already
    // chosen is un-chosen by a press; and only a press elsewhere on the page
    // closes the list (Escape doesn't).
    const openLists = () => all(doc, '[data-automation-id="activeListContainer"]').filter(visible);
    const promptChoices = (d) => promptResults(d).filter((o) => o.label && safeButton(o.el));
    function chosen(el) {
      const marked = (n) =>
        attr(n, 'data-automation-checked') === 'Checked' || attr(n, 'data-uxi-multiselectlistitem-isselected') === 'true';
      return marked(el) || !!el.querySelector?.('[data-automation-checked="Checked"],[data-uxi-multiselectlistitem-isselected="true"]');
    }
    function isCategory(el) {
      const leaf = el.matches?.('[data-automation-id="promptLeafNode"]') ? el : el.querySelector?.('[data-automation-id="promptLeafNode"]') || el;
      return (
        attr(leaf, 'data-uxi-multiselectlistitem-hassidecharm') === 'true' &&
        !leaf.querySelector('[data-automation-id="radioBtn"],[data-automation-id="checkboxPanel"],input[type="radio"],input[type="checkbox"]')
      );
    }
    // F.pick, where one label listed twice (LinkedIn under "Job Board" and
    // under "Social Media") is one answer: its first place.
    function onePick(labels, target) {
      const clean = labels.map((l) => F.clean(l));
      const uniq = [...new Set(clean)];
      const i = F.pick(uniq, target);
      return i < 0 ? -1 : clean.indexOf(uniq[i]);
    }
    async function openPrompt(d, active) {
      const el = d.el,
        win = doc.defaultView;
      // A list left open (by this box or another) would be read as this one.
      closePrompt(d);
      for (const kind of ['mousedown', 'mouseup', 'click'])
        el.dispatchEvent(new win.MouseEvent(kind, { button: 0, bubbles: true, cancelable: true, view: win }));
      for (let n = 0; n < 40; n++) {
        await pause(75);
        if (!active() || !el.isConnected) return [];
        const got = promptChoices(d);
        if (got.length) return got;
      }
      return [];
    }
    function closePrompt(d) {
      const win = doc.defaultView;
      if (openLists().length && doc.body)
        for (const kind of ['mousedown', 'mouseup', 'click']) doc.body.dispatchEvent(new win.MouseEvent(kind, { bubbles: true, cancelable: true, view: win }));
      if (d.el.isConnected) d.el.blur();
    }
    // Through the open list from its top, scrolled a screen at a time, until
    // `look(rows)` (the rows drawn now) returns something.
    async function throughList(d, active, look) {
      const win = doc.defaultView;
      const box = openLists()[0];
      if (box && box.scrollTop) {
        box.scrollTop = 0;
        box.dispatchEvent(new win.Event('scroll'));
        await pause(120);
      }
      // More below: the list knows its sizes, and isn't at its end.
      const more = () =>
        !!box?.isConnected &&
        [box.scrollTop, box.clientHeight, box.scrollHeight].every(Number.isFinite) &&
        box.scrollTop + box.clientHeight < box.scrollHeight - 2;
      for (let n = 0; n < 60; n++) {
        const got = look(promptChoices(d));
        if (got) return got;
        if (!more()) return null;
        const was = box.scrollTop;
        box.scrollTop = Math.min(box.scrollHeight, was + Math.max(32, box.clientHeight - 64));
        // A list that doesn't scroll: all of it is drawn.
        if (!(box.scrollTop > was)) return null;
        box.dispatchEvent(new win.Event('scroll'));
        await pause(120);
        if (!active() || !d.el.isConnected) return null;
      }
      return null;
    }
    // Every choice in the open list: its label, and whether it's a category.
    async function listed(d, active) {
      const seen = new Map();
      await throughList(d, active, (rows) => {
        for (const o of rows) if (!seen.has(F.clean(o.label))) seen.set(F.clean(o.label), isCategory(o.el));
        return null;
      });
      return seen;
    }
    // Waits for the list to change after a press (into a category, or back).
    async function listChanged(d, before, active) {
      for (let n = 0; n < 30; n++) {
        await pause(75);
        if (!active() || !d.el.isConnected) return false;
        const now = promptChoices(d).map((o) => F.clean(o.label));
        if (now.length && now.some((l) => !before.includes(l))) return true;
      }
      return false;
    }
    // Into the category `ok` accepts (found wherever it is in the list).
    async function intoCategory(d, ok, active) {
      const o = await throughList(d, active, (rows) => rows.find((x) => ok(x.label) && isCategory(x.el)));
      if (!o) return false;
      const before = promptChoices(d).map((x) => F.clean(x.label));
      press(o.el);
      return listChanged(d, before, active);
    }
    // Back to the top of the list: its Back arrow, else closed and opened.
    async function backUp(d, active) {
      const back = all(doc, '[data-automation-id="backButton"]').find(visible);
      if (back) {
        const before = promptChoices(d).map((x) => F.clean(x.label));
        press(back);
        if (await listChanged(d, before, active)) return true;
      }
      return (await openPrompt(d, active)).length > 0;
    }
    // A search picker's choices for you to pick from on the job board: each
    // one, and each category's own as "Job Board > LinkedIn" (up to 250, in
    // about 30 s at most).
    async function pickerOptions(d, active) {
      const started = Date.now();
      if (!(await openPrompt(d, active)).length) return [];
      const top = await listed(d, active);
      const out = [];
      for (const [label, category] of top) {
        if (out.length >= 250 || !active()) break;
        if (!category) {
          out.push(label);
          continue;
        }
        if (Date.now() - started > 30000) break;
        if (!(await intoCategory(d, (l) => F.clean(l) === label, active))) continue;
        for (const [under] of await listed(d, active)) out.push(label + ' > ' + under);
        if (!(await backUp(d, active))) break;
      }
      return out.slice(0, 250);
    }
    // Your answer in a Workday search picker. Held already: nothing pressed.
    // "Job Board > LinkedIn": that category, then that choice. A plain
    // answer: searched for, else looked for in the list and then in each of
    // its categories. An answer that is a category itself isn't one: its
    // choices go on `values.choices` ("Job Board > LinkedIn", …) for you to
    // pick from on the job board.
    async function pickerWrite(d, values, active) {
      const path = F.clean(values[0]).split(/\s+>\s+/).filter(Boolean);
      const nested = values.length === 1 && path.length > 1;
      const target = nested ? [path[path.length - 1]] : values;
      const holding = () => pickedItems(d).find((l) => onePick([l], target) === 0);
      const done = () => {
        const got = holding();
        if (got) values.picked = F.clean(got);
        return !!got;
      };
      if (done()) return true;
      // A plain answer: Workday's own search first.
      if (!nested) {
        const found = await search(d, target, active, {
          queries: [...new Set([...target].map((v) => F.clean(v)).filter(Boolean))].slice(0, 3),
          match: (labels) => onePick(labels, target),
        });
        if (found && done()) return true;
      }
      if (!active() || !available(d)) return false;
      if (!(await openPrompt(d, active)).length) return false;
      const started = Date.now();
      // The answer among the rows drawn now: pressed, then held.
      const pickHere = async () => {
        const o = await throughList(d, active, (rows) => {
          const open = rows.filter((x) => !chosen(x.el));
          const i = onePick(open.map((x) => x.label), target);
          return i < 0 ? null : open[i];
        });
        if (!o) return null;
        const label = F.clean(o.label);
        if (isCategory(o.el)) return { category: label };
        press(o.el);
        for (let n = 0; n < 20 && !done(); n++) await pause(75);
        return { picked: done() };
      };
      try {
        for (const step of nested ? path.slice(0, -1) : [])
          if (!(await intoCategory(d, (l) => F.pick([l], [step]) === 0, active))) return false;
        let got = await pickHere();
        // Not on the top list: in each category, in turn.
        if (!got && !nested) {
          for (const [label, category] of await listed(d, active)) {
            if (!category || Date.now() - started > 30000 || !active()) continue;
            if (!(await backUp(d, active)) || !(await intoCategory(d, (l) => F.clean(l) === label, active))) continue;
            got = await pickHere();
            if (got) break;
          }
        }
        if (got?.category) {
          const prefix = [...(nested ? path.slice(0, -1) : []), got.category].join(' > ');
          if (await intoCategory(d, (l) => F.clean(l) === got.category, active))
            values.choices = [...(await listed(d, active)).keys()].map((l) => prefix + ' > ' + l).slice(0, 100);
          return false;
        }
        return !!got?.picked;
      } finally {
        closePrompt(d);
      }
    }
    // Whether a result has a word of the search (its first five letters).
    function sharesWord(label, query) {
      const stems = (t) => F.clean(t).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3).map((w) => w.slice(0, 5));
      const want = new Set(stems(query));
      return stems(label).some((w) => want.has(w));
    }
    // The options a search listed (`values.seen`, at most 40, "Other"
    // left out): offered to you when none was taken.
    function seen(values, labels) {
      const out = (values.seen ||= []);
      for (const l of labels) {
        const label = F.clean(l);
        if (label && out.length < 40 && !out.includes(label) && !/^others?$/i.test(label)) out.push(label);
      }
    }
    // A pick that isn't your own answer (the closest option, "Other"):
    // what the box should hold, and the panel says so.
    function nearPick(values, label, how) {
      values.picked = label;
      values.note = F.nearNote(values, label, how);
    }
    // Whether `node` is `host` or drawn inside it (through slots and
    // shadow roots).
    function within(node, host) {
      for (let n = node, i = 0; n && i < 200; i++, n = n.assignedSlot || n.parentNode || n.host || null) if (n === host) return true;
      return false;
    }
    // The first option or button a web component draws, however deep in
    // its shadow roots (SmartRecruiters' option draws a <spl-dropdown-item>
    // whose own shadow root holds the [role=option]).
    function innerOption(node, depth = 0) {
      const root = node?.shadowRoot;
      if (!root || depth > 8) return null;
      const own = root.querySelector('[role="option"],[role="menuitem"],[role="menuitemradio"],[role="treeitem"],button');
      if (own) return innerOption(own, depth + 1) || own;
      for (const host of all(root, '*')) {
        const found = host.shadowRoot && innerOption(host, depth + 1);
        if (found) return found;
      }
      return null;
    }
    // Where a person's click on an option lands. A web component's option
    // (SmartRecruiters' City list) takes a click inside its own drawing: on
    // the outer element a press reaches only the click() the page's code
    // gives that element, which this script's separate copy of the page
    // never sees. So: the innermost element drawn at its middle, down
    // through its open shadow roots (brought into view first if it's out
    // of sight), else the first option or button inside it however deep
    // (a dialog over the page covers its middle). An element with no
    // shadow root is pressed itself.
    function landing(el) {
      if (!el?.shadowRoot) return el;
      const hit = () => {
        const r = el.getBoundingClientRect?.();
        if (!r || !r.width || !r.height) return null;
        const x = r.left + r.width / 2,
          y = r.top + r.height / 2;
        let at = el;
        for (let n = 0; at.shadowRoot && n < 12; n++) {
          const next = at.shadowRoot.elementFromPoint?.(x, y);
          if (!next || next === at || !within(next, at)) break;
          at = next;
        }
        return at === el ? null : at;
      };
      let at = hit();
      if (!at) {
        el.scrollIntoView?.({ block: 'nearest' });
        at = hit();
      }
      return at || innerOption(el) || el;
    }
    // A full press on a result (Workday's options act on mouse down).
    // On Workday a row's inner "promptLeafNode" takes it, not the row.
    function press(el) {
      const win = doc.defaultView;
      const target = landing((el.matches?.('[role="option"]') && el.querySelector('[data-automation-id="promptLeafNode"]')) || el);
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'])
        target.dispatchEvent(new win.MouseEvent(type, { button: 0, bubbles: true, cancelable: true, composed: true, view: win }));
      target.click();
    }
    async function search(d, values, active, how = {}) {
      const found = await searchOnce(d, values, active, how);
      if (found || !d.el.isConnected || !active()) return found;
      // Nothing listed while this window is hidden behind yours: a list
      // drawn only on screen never shows. Once per box, the window is
      // brought forward a few seconds (by auto-apply, which puts yours back)
      // and the search tried again.
      const reveal = typeof globalThis.__jobReveal === 'function' ? globalThis.__jobReveal : null;
      if (!reveal || d.revealed || doc.visibilityState !== 'hidden') return found;
      d.revealed = true;
      if (!(await reveal().catch(() => false))) return found;
      return searchOnce(d, values, active, how);
    }
    async function searchOnce(d, values, active, how = {}) {
      const el = d.el,
        win = doc.defaultView,
        value = values[0],
        // `how.queries`: searches to try in turn (a field of study, then
        // shorter wordings of it), each kept while its results come in.
        queries = [...new Set([...(how.queries || [how.query ?? F.placeQuery(value)]), ...(values.near?.other ? ['Other'] : [])])].filter(Boolean),
        match = how.match || ((labels) => F.pickPlace(labels, values.place || value));
      let query = queries[0];
      if (!query || !available(d)) return false;
      const workdayPicker = ats === 'workday' && el.matches('[data-uxi-widget-type="selectinput"]');
      // Held already: a press on it would un-choose it.
      if (workdayPicker && pickedItems(d).some((l) => match([l]) === 0)) return true;
      const type = (v) => {
        nativeSet(el, 'value', v);
        el.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
      };
      // Lever's location box searches on a key press, not on input; Workday's
      // prompts on Enter.
      const lever = el.matches('.location-input');
      const ask = (q) => {
        type(q);
        if (ats === 'workday') enter(el);
        else if (lever) el.dispatchEvent(new win.KeyboardEvent('keydown', { key: q.slice(-1) || 'a', bubbles: true, cancelable: true }));
      };
      const before = new Set(all(doc, '[role="listbox"]').filter(visible));
      // Entered as a person enters it: a background window gives no real
      // focus, and a search web component (SmartRecruiters' City) may wait
      // for focus before it suggests anything.
      // Only inside a web component: react-select (Greenhouse) opens on
      // focus, and its own press below would close it again.
      if (el.getRootNode?.() !== doc) {
        el.focus?.();
        const Focus = typeof win.FocusEvent === 'function' ? win.FocusEvent : win.Event;
        el.dispatchEvent(new Focus('focusin', { bubbles: true, composed: true }));
        el.dispatchEvent(new Focus('focus', { composed: true }));
      }
      // react-select (Greenhouse) only opens its menu from a mouse press.
      if (el.matches('.select__input')) {
        for (const kind of ['mousedown', 'mouseup', 'click'])
          el.dispatchEvent(new win.MouseEvent(kind, { button: 0, bubbles: true, cancelable: true, view: win }));
      }
      // Workday's multiselect opens its prompt on a press.
      if (el.matches('[data-uxi-widget-type="selectinput"]')) {
        for (const kind of ['mousedown', 'mouseup', 'click'])
          el.dispatchEvent(new win.MouseEvent(kind, { button: 0, bubbles: true, cancelable: true, view: win }));
      }
      let picked = false,
        weaker = null;
      // What the box held before any search (a pick Workday makes by
      // itself is told apart from these).
      const heldBefore = new Set(workdayPicker ? pickedItems(d).map((l) => F.clean(l)) : []);
      // A multiselect may hold several items: the one just picked counts.
      const holding = (ok) => (el.matches('[data-uxi-widget-type="selectinput"]') ? pickedItems(d) : [read(d)]).some(ok);
      // The results now listed for this box.
      const results = () => {
        // Lever lists its places as plain rows under the box, taken on a press.
        if (lever)
          return all(el.closest('.application-field') || doc, '.dropdown-location')
            .filter(visible)
            .map((o) => ({ el: o, label: text(o) }));
        let menu = menuFor(el);
        if (!menu) {
          const added = all(doc, '[role="listbox"]').filter((m) => !before.has(m) && visible(m));
          if (added.length === 1) menu = added[0];
        }
        // Workday: its own rows first (the inner ones take a press), never
        // one already chosen (a press would un-choose it).
        if (workdayPicker) {
          const own = promptResults(d).filter((o) => safeButton(o.el) && !chosen(o.el));
          if (own.length) return own;
        }
        const options = menu ? menuOptions(menu).filter((o) => visible(o.el) && safeButton(o.el) && !(workdayPicker && chosen(o.el))) : [];
        return options.length || ats !== 'workday' ? options : promptResults(d).filter((o) => safeButton(o.el) && !chosen(o.el));
      };
      const pickNear = async (option) => {
        const label = F.clean(option.label);
        press(option.el);
        await pause(50);
        picked = holding((l) => F.clean(l) === label);
        if (picked) nearPick(values, label, option.how);
        return picked;
      };
      try {
        for (let q = 0; q < queries.length; q++) {
          query = queries[q];
          // "Other" only when nothing at all came close.
          if (query === 'Other' && weaker) break;
          // Results still listed from the last search belong to that one.
          const stale = new Set(results().map((o) => F.clean(o.label)));
          el.focus();
          ask(query);
          let near = null;
          // Suggestions come from the ATS's server: allow ~3 s (2 s a query
          // when there are several), and let a list left over from an
          // earlier query be replaced before giving up.
          // By the clock, not a count: a slow search (SmartRecruiters' City)
          // or a background window's slowed timers still get their time.
          for (const until = Date.now() + (queries.length > 1 ? 5000 : 9000); Date.now() < until; ) {
            await pause(50);
            if (!active() || !el.isConnected) return false;
            // Workday takes a search's one result by itself on Enter (seen
            // live on Vanguard's Skills): held, so nothing to press.
            if (workdayPicker && pickedItems(d).some((l) => match([l]) === 0)) return (picked = true);
            // …even when it isn't your wording (Tempus: "Computer
            // Engineering" for your "Computer Engineering Pune"): the
            // closest option counts as one pressed here does, said so.
            if (workdayPicker && values.near) {
              const took = pickedItems(d).filter((l) => !heldBefore.has(F.clean(l)));
              const choice = took.length ? F.listPick(took, values) : null;
              if (choice?.index >= 0 && (choice.how !== 'other' || query === 'Other')) {
                nearPick(values, F.clean(took[choice.index]), choice.how);
                return (picked = true);
              }
            }
            const options = results();
            const labels = options.map((o) => o.label);
            if (!how.match && labels.length) values.seen = labels.slice(0, 40);
            const index = match(labels);
            if (index >= 0) {
              press(options[index].el);
              // React may commit a selected city after the menu closes.
              for (let i = 0; i < (how.match ? 1 : 16) && active(); i++) {
                await pause(50);
                picked = holding((label) => match([label]) === 0);
                if (picked) break;
              }
              return picked;
            }
            // No result is your own answer: the closest (F.listPick), once
            // the list has stayed the same for a moment. "Other" only from
            // its own search, after everything else.
            const fresh = options.filter((o) => !stale.has(F.clean(o.label)));
            // What the list offered, for you to pick from on the job board
            // when nothing here is taken.
            // Only results with a word of the search: Workday shows its whole
            // list, from the top ("Accounting"…), when nothing matches.
            seen(values, fresh.map((o) => o.label).filter((l) => sharesWord(l, query)));
            if (values.near && fresh.length) {
              const choice = F.listPick(fresh.map((o) => o.label), values);
              const option = choice.index >= 0 && (choice.how !== 'other' || query === 'Other') ? fresh[choice.index] : null;
              if (option && near?.el === option.el && ++near.seen >= 6) break;
              near = option ? (near?.el === option.el ? near : { ...option, ...choice, seen: 0, query }) : null;
            }
          }
          // A close result (most of the words, a related field, the same
          // level) is taken now; a weaker one waits until every search has
          // been tried.
          if (near && (near.tier <= 2 || near.how === 'other')) return await pickNear(near);
          if (near && (!weaker || near.tier < weaker.tier)) weaker = { label: F.clean(near.label), query: near.query, tier: near.tier, how: near.how };
        }
        // The weaker result, searched for again.
        if (weaker) {
          query = weaker.query;
          ask(query);
          for (let n = 0; n < 40; n++) {
            await pause(50);
            if (!active() || !el.isConnected) return false;
            const option = results().find((o) => F.clean(o.label) === weaker.label);
            if (option) return await pickNear({ ...option, how: weaker.how });
          }
        }
        return false;
      } finally {
        if (el.isConnected && attr(el, 'aria-expanded') === 'true')
          el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        // Don't leave a half-typed city behind for the user to notice (nor,
        // in Workday's search pickers, the search once a choice is held).
        if ((!picked || workdayPicker) && el.isConnected && el.value === query) type('');
        // Workday's list closes only on a press elsewhere on the page.
        if (workdayPicker) closePrompt(d);
        el.blur();
      }
    }
    // `own`: the value is the user's own answer for this question (typed on
    // the job board's Queue page, or in a summary they approved), so it may
    // go into a question autofill never answers by itself (work
    // authorization worded its own way, an agreement). Hidden, disabled,
    // CAPTCHA, password and trap fields stay refused either way.
    async function write(d, values, getFile, active = () => true, { own = false } = {}) {
      refresh(d);
      if (!active() || !available(d)) return false;
      const kind = F.classify(d).kind;
      if (!own && (kind === 'protected' || kind === 'manual')) return false;
      if (kind === 'resume' || kind === 'coverLetter') {
        if (!getFile || !acceptsPdf(d.el)) return false;
        const file = await getFile();
        if (!active() || !available(d)) return false;
        const win = doc.defaultView;
        const transfer = new win.DataTransfer();
        transfer.items.add(file);
        if (d.type === 'drop') {
          for (const type of ['dragenter', 'dragover', 'drop'])
            d.el.dispatchEvent(new win.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
          await pause(150);
          return true;
        }
        nativeSet(d.el, 'files', transfer.files);
        changed(d.el);
        return true;
      }
      if (!values.length) return false;
      if (d.type === 'checkbox' && boxGroup(d)) {
        // Only ever your own answer (a group is never answered for you).
        const picks = groupPicks(d, values);
        if (!picks) return false;
        for (const i of picks) {
          const m = d.members[i];
          if (!m?.isConnected || m.disabled || !safeButton(m)) return false;
          if (!ticked(m)) m.click();
        }
        await pause(0);
        return picks.every((i) => ticked(d.members[i]));
      }
      if (d.type === 'checkbox') {
        const tick = /^(?:checked|yes|y|true|tick(?:ed)?|i (?:agree|accept|consent|confirm|acknowledge)|agree(?:d)?|accept(?:ed)?|ok(?:ay)?)$/i.test(F.clean(values[0]));
        if (!tick || !safeButton(d.el)) return false;
        if (!d.el.checked) d.el.click();
        await pause(0);
        return d.el.checked;
      }
      if (placeSearch(d)) {
        const place = values.place || values[0];
        const city = F.placeQuery(place);
        const region = F.clean(place).split(',').slice(0, 2).join(',');
        return search(d, values, active, { queries: [city, region] });
      }
      // School and major lists are too long to open: type the name up to the
      // first comma or dash and take the one option that is the same name.
      if (values.match === 'name' && d.el.localName === 'input' && d.el.matches(searchBoxes))
        return search(d, values, active, {
          query: F.clean(values[0]).split(/,| - | – /)[0],
          // Shorter wordings and related fields too (a field of study).
          queries: values.near ? F.searchQueries(values) : null,
          match: (labels) => F.pick(labels, values),
        });
      // A country (or calling code) in a type-to-search box (Workday's
      // "Country Phone Code"): type the country's name, pick its one option.
      if (values.country && d.type !== 'combo' && d.el.localName === 'input' && d.el.matches(searchBoxes))
        return search(d, values, active, { query: values.query, match: (labels) => F.pick(labels, values) });
      // Workday's search pickers ("How Did You Hear About Us?"): only the
      // choice that is your answer is picked (pickerWrite).
      if (d.picker) return pickerWrite(d, values, active);
      if (d.type === 'combo') return combo(d, values, active);
      if (d.members) {
        let i = F.pick(d.options, values),
          how = 'exact';
        // Two "+1" options (Canada and the US): their values ("US") tell them apart.
        if (i < 0 && values.country && d.type === 'select') i = F.pick(d.members.map((o) => attr(o, 'value')), values);
        // Not in the list: the closest option or "Other" (F.listPick).
        if (i < 0 && values.near) ({ index: i, how } = F.listPick(d.options, values));
        const m = d.members[i];
        if (!m?.isConnected || m.disabled || attr(m, 'aria-disabled') === 'true') return false;
        // A drawn radio (Rippling) is clicked where you'd click it.
        const target = (d.type === 'radio' && m.closest('[role="radio"]')) || m;
        if (d.type === 'select') {
          if (d.el.multiple || !d.el.contains(m) || !m.value || (how === 'exact' && F.pick([text(m)], values) !== 0)) return false;
          nativeSet(d.el, 'value', m.value);
          changed(d.el);
        } else if (safeButton(target)) {
          target.click();
          // Workable draws its choices too, but takes the answer from the
          // hidden input inside: pressed there when the drawn one didn't take.
          if (target !== m) {
            await pause(0);
            if (!m.checked && attr(target, 'aria-checked') !== 'true' && safeButton(m)) m.click();
          }
        } else return false;
        await pause(0);
        if (how === 'exact') return F.pick([read(d)], values) === 0;
        const label = F.clean(d.options[i]);
        if (F.clean(read(d)) !== label) return false;
        nearPick(values, label, how);
        return true;
      }
      // A text search box can look filled even when the ATS needs a location ID.
      // Workday's search pickers (School, Skills) keep only a picked option.
      if (d.el.matches('[aria-autocomplete="list"],.location-input,[data-uxi-widget-type="selectinput"]')) return false;
      if (datePicker(d.el)) {
        const shown = F.usDate(values[0]);
        if (!shown) return false;
        const win = doc.defaultView;
        d.el.focus();
        nativeSet(d.el, 'value', shown);
        d.el.dispatchEvent(new win.Event('input', { bubbles: true }));
        await pause(50);
        d.el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        d.el.blur();
        return d.el.value === shown;
      }
      if (values.phone) {
        const p = values.phone;
        if (d.iti) await itiCountry(d, p.country?.iso);
        if (!active() || !available(d)) return false;
        // A field that already holds its calling code ("+1 ") keeps it.
        const prefix = F.clean(d.el.value);
        const value = prefix && !d.phoneSplit && F.digitsOf(prefix) === p.dial ? prefix + ' ' + p.national : values[0];
        d.el.focus?.();
        nativeSet(d.el, 'value', value);
        changed(d.el);
        return F.digitsOf(d.el.value).endsWith(F.digitsOf(values[0]));
      }
      if (spin(d.el)) return spinTo(d, values);
      nativeSet(d.el, 'value', values[0]);
      changed(d.el);
      return d.el.value === values[0];
    }
    // A Workday month or year box: typed, and if Workday didn't take it
    // (aria-valuenow), pressed in as keys. True only once Workday shows it.
    async function spinTo(d, values) {
      const el = d.el,
        win = doc.defaultView;
      const want = values.map((v) => F.clean(v)).find((v) => /^\d{1,4}$/.test(v));
      if (!want) return false;
      const took = () => Number(attr(again(d).el, 'aria-valuenow')) === Number(want);
      el.focus?.();
      nativeSet(el, 'value', want);
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      await pause(40);
      if (!took() && el.isConnected) {
        for (const key of want)
          for (const type of ['keydown', 'keypress', 'keyup'])
            el.dispatchEvent(new win.KeyboardEvent(type, { key, code: 'Digit' + key, bubbles: true, cancelable: true }));
        await pause(40);
      }
      el.blur?.();
      return took();
    }
    // Opens the text box an upload offers instead of a file. True once it's
    // there (or was already), false when the upload takes only files.
    async function openTypedBox(d, active = () => true) {
      if (d.type !== 'file' || !d.el?.isConnected) return false;
      if (typedBox(d.el)) return true;
      const button = typeInsteadButton(d.el);
      if (!button || !active()) return false;
      button.click();
      for (let i = 0; i < 40 && active(); i++) {
        await pause(50);
        if (typedBox(d.el)) return true;
      }
      return false;
    }
    // Your newer answer in place of the one a box holds: only for a box the
    // site refused and you answered again, or an answer you changed when you
    // approved the application (autofill.js). `write`'s other refusals stand.
    async function replaceOwn(d, values, active = () => true) {
      if (!['text', 'textarea', 'select', 'combo', 'radio'].includes(d.type) || d.picker) return false;
      replacing = d.el;
      try {
        return await write(d, values, null, active, { own: true });
      } finally {
        replacing = null;
      }
    }
    // Redraft: swaps an AI draft for a new one, only while the box still
    // holds exactly that draft. Anything you typed there is never replaced.
    async function replace(d, expected, value, active = () => true) {
      if (!active() || !['text', 'textarea'].includes(d.type) || !d.el.isConnected) return false;
      if (F.classify(d).kind !== 'question' || !expected || read(d) !== expected) return false;
      nativeSet(d.el, 'value', '');
      changed(d.el);
      if (await write(d, [value], null, active)) return true;
      // Never leave the box empty: the previous draft goes back.
      if (d.el.isConnected && !read(d)) {
        nativeSet(d.el, 'value', expected);
        changed(d.el);
      }
      return false;
    }
    async function expand(profile, active = () => true) {
      if (ats === 'generic') generic = genericRoot(doc);
      for (const section of Object.keys(sections)) {
        const target = Math.min(profile[section]?.length || 0, 30);
        for (let n = rows(section).length; n < target; n++) {
          const area = sectionFor(section);
          if (!active() || !area || !visible(area)) break;
          const buttons = all(area, 'button').filter(
            (b) =>
              visible(b) &&
              safeButton(b) &&
              addRowButton(b, section)
          );
          if (buttons.length !== 1 || !(inScope(buttons[0]) || all(area, controls).some(inScope))) break;
          buttons[0].click();
          for (let attempt = 0; active() && rows(section).length === n && attempt < 30; attempt++) await pause(50);
          if (rows(section).length !== n + 1) break;
        }
      }
    }
    // ─── Auto-apply (autofill.js): only after you approved on the job board ──
    // The application's one final Submit button: { el }, or { why } there
    // isn't exactly one. A posting's own "Apply" link at the top of the page
    // isn't it: a Submit inside the form holding the fields comes first.
    function submitButton() {
      const forms = new Set(
        collect()
          .map((d) => d.el.closest?.('form'))
          .filter(Boolean)
      );
      const label = (b) => F.clean(text(b) || attr(b, 'value') || attr(b, 'aria-label'));
      const found = all(doc, 'button,input[type="submit"],[role="button"]').filter(
        (b) =>
          visible(b) &&
          !b.disabled &&
          attr(b, 'aria-disabled') !== 'true' &&
          !b.closest(captcha) &&
          !b.closest(pageChrome) &&
          F.SUBMIT_WORDS.test(label(b))
      );
      const inForm = found.filter((b) => [...forms].some((f) => f.contains(b)));
      let list = inForm.length ? inForm : found;
      const strong = list.filter((b) => /\b(?:submit|send)\b/i.test(label(b)));
      if (strong.length) list = strong;
      if (list.length === 1) return { el: list[0] };
      return {
        why: list.length ? 'There’s more than one Submit button on this page.' : 'Couldn’t find the Submit button on this page.',
      };
    }
    // A CAPTCHA waiting for a person: a visible "I'm not a robot" box or
    // challenge (reCAPTCHA, hCaptcha, Cloudflare Turnstile). Never solved
    // here: auto-apply stops and leaves it to you. An invisible check (the
    // reCAPTCHA badge) isn't one until it shows a challenge.
    function challenge() {
      return all(doc, 'iframe').some((f) => {
        const about = attr(f, 'src') + ' ' + attr(f, 'title');
        if (!/captcha|challenges\.cloudflare\.com|turnstile|\bchallenge\b/i.test(about) || /size=invisible/i.test(about)) return false;
        if (!visible(f)) return false;
        const r = f.getBoundingClientRect?.();
        return !!r && r.width > 30 && r.height > 30 && r.bottom > 0 && r.right > 0 && r.top < 1e4;
      });
    }
    // The first error the site shows after Submit ("This field is
    // required"), '' when there's none.
    function formError() {
      // Workday's own words under the field it marked ("Error: Enter a valid
      // format for Phone Number."), with the field's name.
      for (const el of all(doc, '[aria-invalid="true"]').filter(visible)) {
        const box = el.closest('[data-automation-id^="formField"]');
        const said = box && all(box, '[data-automation-id="inputAlert"],[data-automation-id="errorMessage"]').map((n) => F.clean(text(n))).find(Boolean);
        if (!said) continue;
        const d = collect().find((x) => x.el === el);
        const message = said.replace(/^error:\s*/i, '');
        return (d?.label ? F.clean(d.label).slice(0, 120) + ': ' : '') + message.slice(0, 300);
      }
      const notes = all(
        doc,
        '[role="alert"],.error,.error-message,.field-error,.helper-text--error,.application-error,[class*="error" i],[data-automation-id="inputAlert"],[data-automation-id="errorMessage"]'
      );
      for (const el of notes) {
        if (!visible(el) || el.closest(captcha) || el.closest(pageChrome)) continue;
        const t = F.clean(text(el));
        if (t && t.length <= 300 && !/^errors?$/i.test(t)) return t;
      }
      const invalid = all(doc, '[aria-invalid="true"]').find(visible);
      if (!invalid) return '';
      const d = collect().find((x) => x.el === invalid);
      return d?.label ? 'Check “' + F.clean(d.label).slice(0, 120) + '”.' : 'A field on the page is marked as invalid.';
    }
    // After Submit: each field the site marked wrong, with its message
    // ("This field is required"): [{ d, error }].
    function fieldErrors() {
      const out = [];
      const errorish = /error|required|invalid|must|please|enter|select|choose|missing|too (?:long|short)/i;
      for (const d of collect()) {
        const marked = [d.el, ...(d.members || [])].some((m) => attr(m, 'aria-invalid') === 'true');
        let message = '';
        // Text the field points to: its error message, or, once the site
        // marked the field, other text that reads like one. A placeholder
        // (Greenhouse's "Select...") or a hint ("Please share 3-4 sentences
        // on why…") is neither. Nodes that say they're errors come first.
        const ids = (name) => attr(d.el, name).split(/\s+/).filter(Boolean);
        const said = [...ids('aria-errormessage').map((id) => [id, true]), ...ids('aria-describedby').map((id) => [id, false])]
          .map(([id, own]) => {
            const n = doc.getElementById(id);
            const looks = !!n && (own || /error|invalid|alert/i.test([id, attr(n, 'class'), attr(n, 'role')].join(' ')));
            return { n, id, looks };
          })
          .filter(({ n, id }) => n && visible(n) && text(n) && text(n).length <= 300 && !/placeholder/i.test(id + ' ' + attr(n, 'class')))
          .sort((a, b) => Number(b.looks) - Number(a.looks));
        for (const { n, looks } of said) {
          if ((looks || marked) && errorish.test(text(n))) {
            message = text(n);
            break;
          }
        }
        const zone = d.box || d.el.parentElement;
        if (!message && zone)
          message =
            text(
              all(zone, '[role="alert"],.error,.error-message,.field-error,.helper-text--error,[class*="error" i]').find(
                (n) => visible(n) && text(n) && text(n).length <= 300 && !n.querySelector(controls)
              )
            ) || '';
        if (marked || message) out.push({ d, error: message || 'The site marked this answer as wrong.' });
      }
      return out.slice(0, 30);
    }
    return {
      collect,
      read,
      blank,
      write,
      replace,
      replaceOwn,
      openTypedBox,
      peekOptions,
      expand,
      available,
      unavailable,
      answer,
      holds,
      again,
      submitButton,
      challenge,
      formError,
      fieldErrors,
    };
  }

  const api = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AutofillAdapters = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
