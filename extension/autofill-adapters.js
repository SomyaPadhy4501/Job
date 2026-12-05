'use strict';

(function (root) {
  const F =
    typeof module !== 'undefined' && module.exports ? require('./autofill-fields') : root.AutofillFields;
  const all = (el, selector) => [...el.querySelectorAll(selector)];
  const text = (el) => F.clean(el?.textContent);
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
  const controls =
    'input,textarea,select,button[aria-haspopup="listbox"],[role="button"][aria-haspopup="listbox"],.ashby-application-form-input-yesno';
  const roots = {
    greenhouse: '#application-form,#application_form',
    lever: '#application-form',
    ashby: '.ashby-application-form-field-entry,[data-field-path]',
    workday:
      '[data-automation-id="jobApplicationPage"],[data-automation-id="applyFlowPage"],[data-automation-id="workdayApplicationForm"],[data-automation-id="applicationForm"]',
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
        (/(?:first name|last name|resume|cv|apply|application)/i.test(text(el).slice(0, 4000)) ? 3 : 0);
      // A form inside a larger candidate wins ties: it is the tighter scope.
      if (score > bestScore || (score === bestScore && best?.contains(el))) {
        best = el;
        bestScore = score;
      }
    }
    return bestScore >= 3 ? best : null;
  }
  // The text next to a control on a form whose labels aren't linked to it:
  // the closest ancestor (a few levels up) that holds only this control.
  function nearbyLabel(el) {
    let p = el.parentElement;
    for (let depth = 0; p && depth < 4 && !p.matches('form,main,body'); depth++, p = p.parentElement) {
      const others = all(p, controls).filter(
        (c) => c !== el && fillable(c) && !(c.name && c.name === el.name && ['radio', 'checkbox'].includes(typeOf(c)))
      );
      if (others.length) return '';
      const label = all(p, 'label,legend,[class*="label" i],[class*="Label"]').find(
        (n) => n !== el && !n.contains(el) && text(n)
      );
      if (label) return text(label);
    }
    return '';
  }
  const rowSelectors = {
    education: '.education--form,[data-education-row],[data-automation-id^="education-"]',
    experience: '.employment--form,.experience--form,[data-experience-row],[data-automation-id^="workExperience-"]',
  };
  const sections = {
    education:
      '.education--container,[data-section="education"],[data-automation-id="educationSectionContainer"],[data-automation-id="educationSection"],[data-automation-id="education"]',
    experience:
      '.employment--container,.experience--container,[data-section="experience"],[data-automation-id="workExperienceSectionContainer"],[data-automation-id="workExperienceSection"],[data-automation-id="workExperience"]',
  };
  // Bot traps ("Enter website. This input is for robots only"): never filled.
  function honeypot(el) {
    const id = [attr(el, 'data-automation-id'), el.id, attr(el, 'name')].join(' ');
    if (/beecatcher|honeypot|hp_?field/i.test(id)) return true;
    const label = [attr(el, 'aria-label'), text(el.closest('label')), text(el.labels?.[0])].join(' ');
    if (/for robots only|leave (?:this )?(?:field )?(?:blank|empty)|do not (?:fill|enter)|if you(?:'re| are) (?:a )?human/i.test(label))
      return true;
    // Styled radios and checkboxes hide the real input on purpose; only
    // text-like fields are judged by how they're hidden.
    if (!/^(?:text|email|tel|url|number|search|textarea)$/.test(typeOf(el))) return false;
    const style = el.ownerDocument.defaultView?.getComputedStyle?.(el);
    if (style && (style.opacity === '0' || style.clipPath === 'inset(100%)' || style.clip === 'rect(0px, 0px, 0px, 0px)'))
      return true;
    const box = el.getBoundingClientRect?.();
    if (box && box.width && box.height && (box.width <= 1 || box.height <= 1 || box.right < -500 || box.bottom < -500))
      return true;
    return attr(el, 'tabindex') === '-1' && attr(el, 'autocomplete') === 'off';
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
    return null;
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
  function placeSearch(d) {
    return (
      d.el.localName === 'input' &&
      d.el.matches('[aria-autocomplete="list"],.location-input') &&
      placePaths.includes(F.classify(d).path)
    );
  }
  // react-datepicker inputs take typed MM/DD/YYYY text.
  const datePicker = (el) =>
    el.matches('.ashby-application-form-input-date,.react-datepicker__input-container input');
  function changed(el) {
    for (const event of ['input', 'change', 'blur'])
      el.dispatchEvent(new el.ownerDocument.defaultView.Event(event, { bubbles: true, composed: true }));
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
    function sectionFor(section) {
      const explicit = all(doc, sections[section]).filter(visible);
      if (explicit.length) return explicit.length === 1 ? explicit[0] : null;
      const heading =
        section === 'education'
          ? /^education(?: history)?$/i
          : /^(?:work experience|employment history|experience)$/i;
      const headings = all(doc, 'h2,h3,h4,legend').filter((el) => heading.test(text(el)) && visible(el));
      if (headings.length !== 1) return null;
      for (let p = headings[0].parentElement; p && !p.matches('body,main,form'); p = p.parentElement) {
        if (p.querySelector(controls) && all(p, 'button').some((b) => /^add(?: another)?$/i.test(text(b))))
          return p;
      }
      return null;
    }
    function rows(section) {
      const tagged = all(doc, rowSelectors[section]).filter(
        (el) => visible(el) && all(el, controls).some(inScope)
      );
      if (tagged.length)
        return tagged.filter((el) => !tagged.some((other) => el !== other && el.contains(other)));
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
      d.section = heading.text;
      d.area = heading.area;
      d.shown = visible(d.anchor) && sized(d.anchor);
    }
    function collect() {
      const fields = [],
        choiceSets = new Map();
      if (ats === 'generic') generic = genericRoot(doc);
      const labels = new Map(all(doc, 'label[for]').map((label) => [attr(label, 'for'), label]));
      const rowMap = new Map();
      for (const section of Object.keys(rowSelectors))
        rows(section).forEach((el, index) => rowMap.set(el, { section, index }));
      const shadows = openRoots(doc);
      const shadowFiles = shadows.flatMap((r) => all(r, 'input[type="file" i]'));
      // Web-component forms (SmartRecruiters) keep every field in a shadow root.
      const shadowControls = shadows.flatMap((r) => all(r, controls));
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
        const buttons = el.matches('.ashby-application-form-input-yesno');
        if (!buttons && el.closest('.ashby-application-form-input-yesno')) continue;
        if (buttons) type = 'yesno';
        else if (el.matches('[role="combobox"],[aria-haspopup="listbox"]')) type = 'combo';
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
        if (
          !visible(anchor) ||
          el.disabled ||
          (el.readOnly && type !== 'combo') ||
          attr(el, 'aria-disabled') === 'true'
        )
          continue;
        const name = attr(el, 'name'),
          id = el.id || attr(box, 'data-field-path');
        const legend = el.closest('fieldset')?.querySelector('legend');
        const boxLabel =
          box?.querySelector('.application-label,.ashby-application-form-question-title') ||
          // On company-built forms the question is the text that wraps no
          // control; a choice's own <label> ("Yes") is not the question.
          (ats === 'generic' && box
            ? all(box, 'legend,[class*="label" i],[class*="Label"],h3,h4,p').find(
                (n) => !n.querySelector(controls) && !n.closest('label') && text(n)
              )
            : null) ||
          box?.querySelector('legend,label');
        const labelledBy = attr(el, 'aria-labelledby')
          .split(/\s+/)
          .filter((id) => id && id !== el.id)
          .map((id) => text(doc.getElementById(id)))
          .join(' ');
        const root = el.getRootNode?.();
        const linked =
          labels.get(el.id) ||
          (root && root !== doc && el.id ? all(root, 'label[for]').find((l) => attr(l, 'for') === el.id) : null);
        const label =
          (['radio', 'checkbox', 'yesno'].includes(type) && (text(boxLabel) || text(legend))) ||
          attr(el, 'aria-label') ||
          text(linked) ||
          labelledBy ||
          text(boxLabel) ||
          text(el.closest('label')) ||
          // A web component's own label attribute (<spl-input label="Email">).
          (root && root !== doc ? hostChain(el).reverse().map((h) => attr(h, 'label')).find(Boolean) : '') ||
          (ats === 'generic' ? nearbyLabel(el) || attr(el, 'placeholder') : '');
        const meta = schema.get(name || id) || {};
        const d = {
          el,
          anchor,
          box,
          type,
          name,
          id,
          label: label || meta.label || '',
          automationId:
            attr(el, 'data-automation-id') || attr(box, 'data-automation-id').replace(/^formField-/, ''),
          required: !!(
            el.required ||
            el.hasAttribute('required') ||
            attr(el, 'aria-required') === 'true' ||
            attr(el.closest('fieldset'), 'aria-required') === 'true' ||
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
        if (el.closest('.phone-input__country')) d.label = 'Phone country code';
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
          const list = choiceSets.get(name) || [];
          const previous =
            name &&
            list.find(
              (f) => f.type === type && f.el.form === el.form && f.box === box && f.label === d.label
            );
          if (previous) {
            previous.members.push(el);
            continue;
          }
          d.members = [el];
          list.push(d);
          choiceSets.set(name, list);
        }
        if (buttons) d.members = all(el, 'button[data-option]');
        fields.push(d);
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
          .map((id) => text(doc.getElementById(id)))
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
        d.phoneSplit = !!(d.iti || codeField);
      }
      for (const d of fields) {
        if (d.type === 'select') d.members = all(d.el, 'option');
        if (d.members)
          d.options = d.members.map((m) =>
            // Ashby labels each radio with a sibling <label for=…>, not a wrapper.
            m.localName === 'input' ? text(m.closest('label')) || text(labels.get(m.id)) || attr(m, 'value') : text(m)
          );
      }
      return fields;
    }

    function read(d) {
      const el = d.el;
      if (d.type === 'file' || d.type === 'drop') {
        if (d.type === 'file' && (el.files?.[0]?.name || el.value)) return el.files?.[0]?.name || el.value;
        return attachedName(d);
      }
      if (d.type === 'radio') {
        const selected = d.options[d.members.findIndex((m) => m.checked)];
        if (selected) return selected;
        const sibling =
          d.name &&
          all(doc, 'input[type="radio"]:checked').find((m) => m.name === d.name && m.form === el.form);
        return sibling ? 'Already selected' : '';
      }
      if (d.type === 'yesno') return text(d.members.find((m) => attr(m, 'aria-pressed') === 'true'));
      if (d.type === 'checkbox') return (d.members || [el]).some((m) => m.checked) ? 'Checked' : '';
      if (d.type === 'select') return el.value ? text(d.members.find((o) => o.selected)) || el.value : '';
      if (d.type === 'combo' || el.matches('[data-automation-id="searchBox"]')) {
        const selected =
          el
            .closest('.select__control')
            ?.querySelector('.select__single-value,.select__multi-value,[class*="-singleValue"]') ||
          d.box?.querySelector('[data-automation-id="selectedItem"],[data-automation-id="selectedItemList"]');
        const value = text(selected) || el.value || (el.matches('button,[role="button"]') ? shown(el) : '');
        return placeholder(value) ? '' : value;
      }
      return el.value || '';
    }
    const isPhone = (d) => d.type === 'tel' || F.classify(d).path === 'contact.phone';
    function blank(d) {
      const value = read(d);
      if (!value) return true;
      if (isPhone(d)) return /^\+\s?\d{1,4}$/.test(F.clean(value));
      // A country list still on its first option and naming no country
      // ("International", "Choose a country") has no answer yet.
      if (d.type === 'select' && d.el.selectedIndex <= 0 && ['address.country', 'contact.phoneCountryCode'].includes(F.classify(d).path)) {
        const p = F.countryParts(value);
        return !p.country && !p.dials.length;
      }
      return false;
    }
    function widgets(d) {
      return [d.box, d.upload, d.type === 'drop' ? d.el : null].filter(
        (n, i, list) => n?.isConnected && list.indexOf(n) === i
      );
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
      return '';
    }
    // The answer the user gave, for the answer bank: only an option of this
    // control itself (never the "Already selected" stand-in), never a file.
    function answer(d) {
      if (d.type === 'file' || d.type === 'drop' || d.type === 'checkbox') return '';
      if (d.type === 'radio') return d.options[d.members.findIndex((m) => m.checked)] || '';
      return F.clean(read(d));
    }
    // Final-value check: React forms can revert a programmatic value on the
    // next render, so a field counts as filled only if it still holds it.
    function holds(d, values) {
      if (d.type === 'file' || d.type === 'drop') {
        if (d.el.isConnected && read(d)) return true;
        // Greenhouse swaps the input for an upload widget, then a file chip.
        const named = (scope) => values.some((v) => v && text(scope).includes(v));
        if (widgets(d).some((box) => !!box.querySelector('[role="progressbar"]') || named(box))) return true;
        // Workday can replace the whole drop zone; its section still shows the name.
        return !!d.area?.isConnected && named(d.area);
      }
      if (!d.el.isConnected) return false;
      if (placeSearch(d)) return F.pickPlace([read(d)], values[0]) === 0;
      if (d.type === 'checkbox') return read(d) === values[0];
      if (datePicker(d.el)) return !!values[0] && read(d) === F.usDate(values[0]);
      const value = read(d);
      if (values.phone) {
        const got = F.digitsOf(value),
          want = F.digitsOf(values[0]);
        return !!want && (got === want || got.endsWith(want));
      }
      if (d.members || d.type === 'combo' || values.country) return F.pick([value], values) === 0;
      return value === values[0];
    }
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
        blank(d)
      );
    }
    function menuFor(el) {
      const id = attr(el, 'aria-controls') || attr(el, 'aria-owns');
      const owned = id && (el.getRootNode?.().getElementById?.(id) || doc.getElementById(id));
      if (owned) return owned;
      const nearby = el
        .closest('.select-shell,[data-automation-id^="formField"]')
        ?.querySelector('[role="listbox"]');
      return nearby || null;
    }
    // A menu's options: its [role=option] elements, or the elements slotted
    // into it from outside its shadow root (SmartRecruiters' <spl-select-option>).
    function menuOptions(menu) {
      const own = all(menu, '[role="option"]');
      if (own.length) return own.map((o) => ({ el: o, label: text(o) }));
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
        picked = false;
      const type = (v) => {
        nativeSet(el, 'value', v);
        el.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
      };
      const before = new Set(all(doc, '[role="listbox"]').filter(visible));
      if (el.localName === 'button' || ats === 'workday') el.click();
      else if (el.matches('.select__input')) {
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
        el.dispatchEvent(
          new win.KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true })
        );
      }
      try {
        for (let n = 0; n < 12; n++) {
          let menu = menuFor(el);
          if (!menu && ats === 'workday' && attr(el, 'aria-expanded') === 'true') {
            const added = all(doc, '[role="listbox"]').filter((m) => !before.has(m) && visible(m));
            if (added.length === 1) menu = added[0];
          }
          if (!active()) return false;
          // Once the filter text is typed the box holds it: that is not an answer.
          if (menu && (typed || available(d))) {
            const options = menuOptions(menu).filter((o) => visible(o.el) && safeButton(o.el));
            const index = F.pick(options.map((o) => o.label), values);
            if (index >= 0) {
              options[index].el.click();
              await pause(35);
              picked = F.pick([read(d)], values) === 0;
              return picked;
            }
            if (!typed && n >= 3 && values.query && el.localName === 'input' && !el.readOnly) {
              typed = true;
              type(values.query);
              n = Math.min(n, 4);
            }
          }
          await pause(typed ? 60 : 35);
        }
        return false;
      } finally {
        if (typed && !picked && el.isConnected && el.value === values.query) type('');
        if (el.isConnected && attr(el, 'aria-expanded') === 'true') {
          el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          el.blur();
        }
      }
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
    async function search(d, values, active, how = {}) {
      const el = d.el,
        win = doc.defaultView,
        value = values[0],
        query = how.query ?? F.placeQuery(value),
        match = how.match || ((labels) => F.pickPlace(labels, value));
      if (!query || !available(d)) return false;
      const type = (v) => {
        nativeSet(el, 'value', v);
        el.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
      };
      const before = new Set(all(doc, '[role="listbox"]').filter(visible));
      // react-select (Greenhouse) only opens its menu from a mouse press.
      if (el.matches('.select__input')) {
        for (const kind of ['mousedown', 'mouseup', 'click'])
          el.dispatchEvent(new win.MouseEvent(kind, { button: 0, bubbles: true, cancelable: true, view: win }));
      }
      el.focus();
      type(query);
      // Workday prompts search on Enter.
      if (ats === 'workday') el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      let picked = false;
      try {
        // Suggestions come from the ATS's server: allow ~3 s, and let a list
        // left over from an earlier query be replaced before giving up.
        for (let n = 0; n < 60; n++) {
          await pause(50);
          if (!active() || !el.isConnected) return false;
          let menu = menuFor(el);
          if (!menu) {
            const added = all(doc, '[role="listbox"]').filter((m) => !before.has(m) && visible(m));
            if (added.length === 1) menu = added[0];
          }
          const options = menu ? menuOptions(menu).filter((o) => visible(o.el) && safeButton(o.el)) : [];
          const index = match(options.map((o) => o.label));
          if (index < 0) continue;
          options[index].el.click();
          await pause(50);
          picked = match([read(d)]) === 0;
          return picked;
        }
        return false;
      } finally {
        if (el.isConnected && attr(el, 'aria-expanded') === 'true')
          el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        // Don't leave a half-typed city behind for the user to notice.
        if (!picked && el.isConnected && el.value === query) type('');
        el.blur();
      }
    }
    async function write(d, values, getFile, active = () => true) {
      if (!active() || !available(d)) return false;
      const kind = F.classify(d).kind;
      if (kind === 'protected' || kind === 'manual') return false;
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
      if (d.type === 'checkbox') {
        if (values[0] !== 'Checked' || !safeButton(d.el)) return false;
        if (!d.el.checked) d.el.click();
        await pause(0);
        return d.el.checked;
      }
      if (placeSearch(d)) return search(d, values, active);
      // School and major lists are too long to open: type the name up to the
      // first comma or dash and take the one option that is the same name.
      if (values.match === 'name' && d.el.localName === 'input' && d.el.matches('[aria-autocomplete="list"],[role="combobox"],[data-automation-id="searchBox"]'))
        return search(d, values, active, {
          query: F.clean(values[0]).split(/,| - | – /)[0],
          match: (labels) => F.pick(labels, values),
        });
      // A country (or calling code) in a type-to-search box (Workday's
      // "Country Phone Code"): type the country's name, pick its one option.
      if (values.country && d.type !== 'combo' && d.el.localName === 'input' && d.el.matches('[aria-autocomplete="list"],[role="combobox"],[data-automation-id="searchBox"]'))
        return search(d, values, active, { query: values.query, match: (labels) => F.pick(labels, values) });
      if (d.type === 'combo') return combo(d, values, active);
      if (d.members) {
        let i = F.pick(d.options, values);
        // Two "+1" options (Canada and the US): their values ("US") tell them apart.
        if (i < 0 && values.country && d.type === 'select') i = F.pick(d.members.map((o) => attr(o, 'value')), values);
        const m = d.members[i];
        if (!m?.isConnected || m.disabled || attr(m, 'aria-disabled') === 'true') return false;
        if (d.type === 'select') {
          if (d.el.multiple || !d.el.contains(m) || !m.value || F.pick([text(m)], values) !== 0) return false;
          nativeSet(d.el, 'value', m.value);
          changed(d.el);
        } else if (safeButton(m)) m.click();
        else return false;
        await pause(0);
        return F.pick([read(d)], values) === 0;
      }
      // A text search box can look filled even when the ATS needs a location ID.
      if (d.el.matches('[aria-autocomplete="list"],.location-input')) return false;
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
      nativeSet(d.el, 'value', values[0]);
      changed(d.el);
      return d.el.value === values[0];
    }
    async function expand(profile, active = () => true) {
      for (const section of Object.keys(sections)) {
        const target = Math.min(profile[section]?.length || 0, 30);
        for (let n = rows(section).length; n < target; n++) {
          const area = sectionFor(section);
          if (!active() || !area || !visible(area)) break;
          const buttons = all(area, 'button').filter(
            (b) =>
              visible(b) &&
              safeButton(b) &&
              /^add(?: another)?(?: education| work experience| experience)?$/i.test(text(b))
          );
          if (buttons.length !== 1 || !(inScope(buttons[0]) || all(area, controls).some(inScope))) break;
          buttons[0].click();
          for (let attempt = 0; rows(section).length === n && attempt < 10; attempt++) await pause(40);
          if (rows(section).length !== n + 1) break;
        }
      }
    }
    return { collect, read, blank, write, expand, available, answer, holds };
  }

  const api = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AutofillAdapters = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
