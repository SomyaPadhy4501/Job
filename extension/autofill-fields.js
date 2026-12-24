'use strict';

// Pure decisions shared by the isolated content script and the Node fixtures.
(function (root) {
  const clean = (value) =>
    String(value ?? '')
      .normalize('NFKC')
      .trim()
      .replace(/\s+/g, ' ');
  const key = (value) =>
    clean(value)
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/\bu\.s\.(?:a\.)?|\busa\b/g, 'united states')
      .replace(/(?:\s*\((?:optional|required)\)|[\s✱*?:.])+$/g, '')
      .trim();
  const idKey = (value) =>
    key(
      String(value || '')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/[_\[\]-]+/g, ' ')
    )
      .replace(/\blinked in\b/g, 'linkedin')
      .replace(/\bgit hub\b/g, 'github');
  const aliases = new Map();
  function alias(path, names) {
    for (const name of names.split('|')) aliases.set(name, path);
  }
  alias(
    'identity.firstName',
    'first name|legal first name|given name|given name(s)|legal name section first name'
  );
  alias('identity.middleName', 'middle name');
  alias('identity.lastName', 'last name|legal last name|family name|surname|legal name section last name');
  alias('fullName', 'legal name|full name|name|systemfield name');
  alias('identity.preferredName', 'preferred name|preferred first name');
  alias('identity.pronouns', 'pronouns|personal pronouns');
  alias('contact.email', 'email|e-mail|email address|systemfield email');
  alias('contact.phone', 'phone|phone number|mobile phone|telephone|mobile number');
  alias('contact.phoneCountryCode', 'phone country code|country phone code');
  alias('address.line1', 'address line 1|street address');
  alias('address.line2', 'address line 2|apartment');
  alias('address.city', 'city|town');
  alias('address.state', 'state|province|state/province');
  alias('address.postalCode', 'postal code|zip|zip code|zip/postal code');
  alias('address.country', 'country|country of residence');
  alias(
    'location',
    'current location|location|systemfield location|where are you currently located|where are you located|where are you currently based|where are you based'
  );
  alias('fullLocation', 'please indicate your current city, state, and country');
  // Greenhouse's "Location (City)" is a place search: the city alone is ambiguous.
  alias('location', 'location (city)');
  alias('currentCompany', 'org|current company|current employer');
  alias('skillList', 'skills|list your skills');
  alias('links.linkedin', 'linkedin|linkedin url|linkedin profile|urls linkedin');
  alias('links.github', 'github|github url|github profile|urls github');
  alias('links.portfolio', 'portfolio|portfolio url|urls portfolio');
  alias('links.website', 'website|personal website|website url');
  alias('preferences.relocate', 'are you willing to relocate|willing to relocate');
  alias(
    'preferences.earliestStart',
    'earliest start date|when can you start|when can you start a new role|when could you start|what is your earliest start date|earliest available start date|available start date'
  );
  alias('preferences.workMode', 'preferred work mode|work mode preference');
  alias('preferences.salaryExpectation', 'salary expectation|salary expectations|expected salary');
  alias('misc.over18', 'are you 18 years of age or older|are you at least 18 years old');
  alias(
    'misc.howDidYouHear',
    'how did you hear about us|how did you hear about this job|please tell us how you heard about this opportunity'
  );
  // Re-typed email ("Confirm email") is the same email.
  alias('contact.email', 'confirm email|confirm email address|re-enter email|re-enter email address|reenter email|retype email|verify email|verify email address|email confirmation');
  alias('cityState', 'city, state|city and state|city/state|current city and state|city, state/province');

  // Wording a form wraps around a field name: "Please enter your first name",
  // "What is your phone number?", "First Name (required)". Only presentation
  // is removed; a qualifier that changes the field ("if different than
  // above", "of your reference") stays, so the label then matches nothing.
  const HARMLESS_PAREN =
    /\s*\((?:optional|required|mandatory|if applicable|e\.?g\.?[^)]*|i\.?e\.?[^)]*|example[^)]*|include[^)]*code[^)]*|with[^)]*code[^)]*|mm\/dd\/yyyy|mm\/yyyy|dd\/mm\/yyyy|yyyy|url|full url|link|https?:[^)]*|preferred|primary)\)/g;
  function labelKey(value) {
    let k = key(value)
      .replace(HARMLESS_PAREN, '')
      .replace(/\s*[-–—|:]\s*(?:required|optional)$/, '')
      .replace(/\s+(?:required|optional)$/, '')
      .replace(/[\s✱*?:.]+$/, '')
      .trim();
    for (let i = 0; i < 3; i++) {
      const before = k;
      k = k
        .replace(/^(?:please |kindly )/, '')
        .replace(/^(?:enter|provide|type|input|add|share|list|give|include|tell us|let us know|fill in|specify|indicate|select|choose)\s+/, '')
        .replace(/^(?:what is|what's|what are|whats)\s+/, '')
        .replace(/^(?:your|the applicant's|applicant|candidate|candidate's)\s+/, '')
        .replace(/\s+(?:here|below)$/, '')
        .trim();
      if (k === before) break;
    }
    return k;
  }
  // Field names inside a longer label ("Mobile phone number for SMS
  // updates", "LinkedIn profile URL"). Never for someone else's details
  // (a referrer, a reference, an emergency contact), a second or other
  // value, or a long sentence: those stay questions.
  const SOMEONE_ELSE =
    /\b(?:refer(?:red|ral|rer|rer's|ring)?|reference|emergency|manager|supervisor|recruiter|parent|guardian|spouse|partner|contact person|next of kin|hiring|previous|former|prior|past|other|alternate|alternative|secondary|second|additional|another|if different|company's|employer's|school's|university's)\b/;
  const keywordPaths = [
    ['identity.preferredName', /\b(?:preferred (?:first )?name|nickname|name you (?:go by|prefer))\b/],
    ['identity.firstName', /\b(?:first name|given name|forename|first legal name|legal first name)\b/],
    ['identity.lastName', /\b(?:last name|family name|surname|last legal name|legal last name)\b/],
    ['identity.middleName', /\bmiddle name\b/],
    ['identity.pronouns', /\bpronouns?\b/],
    // "Phone country code", "Phone number country", "Country/Region code",
    // "Dialing code", "Phone prefix".
    [
      'contact.phoneCountryCode',
      /\b(?:phone|mobile|cell|telephone)(?: number)? (?:country(?:\/region)?(?: code)?|code|prefix)\b|\bcountry(?:\/region| \/ region)? (?:dialing |calling |phone )?code\b|\b(?:dial(?:ing)?|calling|isd|international) code\b|\bdial(?:ing)? prefix\b/,
    ],
    ['contact.email', /\be-?mail\b/],
    ['contact.phone', /\b(?:phone|mobile|cell|cellphone|telephone|contact number)\b/],
    ['links.linkedin', /\blinked ?in\b/],
    ['links.github', /\bgit ?hub\b/],
    ['links.portfolio', /\bportfolio\b/],
    ['links.website', /\b(?:website|web site|personal site|homepage|blog)\b/],
    ['address.postalCode', /\b(?:zip|postal|postcode|post code)\b/],
    ['address.line2', /\b(?:address line 2|address 2|apartment|apt|suite|unit)\b/],
    ['address.line1', /\b(?:street|address line 1|address 1|street address|home address|mailing address|residential address|address)\b/],
    ['cityState', /\bcity\b.*\bstate\b/],
    // Before the state: "Country/Region" is a country.
    ['address.country', /\bcountry\b/],
    ['address.city', /\b(?:city|town)\b/],
    ['address.state', /\b(?:state|province|region)\b/],
    ['currentCompany', /\b(?:current|present|most recent|latest) (?:company|employer|organization|organisation)\b/],
    ['preferences.salaryExpectation', /\b(?:salary|compensation|pay)\b.*\b(?:expect|expectation|requirement|desired|range)|\b(?:expected|desired|target) (?:salary|compensation|pay|base)\b/],
    ['preferences.earliestStart', /\b(?:start date|available to start|availability to start|able to start|can you start|could you start|date available|available start|joining date|join date|date of joining|date to join|can you join|available to join)\b/],
  ];
  const keywordBlock = {
    'contact.email': /\b(?:opt|subscribe|newsletter|marketing)\b/,
    'contact.phone': /\b(?:type|device|extension|ext|country|code|opt|consent|sms|text me|whatsapp)\b/,
    'address.line1': /\b(?:e-?mail|web|ip|ethereum|wallet|line 2|address 2)\b/,
    'address.state': /\b(?:united states|statement|status|state of (?:the|your)|license|licence|issued|birth)\b/,
    'address.country': /\b(?:code|citizen|citizenship|nationality|birth|passport|issued|other than|outside)\b/,
    'address.city': /\b(?:birth|born)\b/,
    'links.website': /\b(?:company|employer|school)\b/,
    'preferences.earliestStart': /^(?:start|end) (?:date )?(?:month|year|day)$/,
  };
  function keywordPath(plain) {
    if (!plain || plain.split(' ').length > 9 || SOMEONE_ELSE.test(plain)) return null;
    // A question, not a field name: "Have you lived in this state…?"
    if (/^(?:do|does|did|are|is|have|has|will|would|can|could|should|were|was|if|how|why|when|which|describe|explain)\b/.test(plain))
      return null;
    for (const [path, re] of keywordPaths) {
      if (!re.test(plain)) continue;
      if (keywordBlock[path]?.test(plain)) continue;
      return path;
    }
    return null;
  }

  // HTML autocomplete tokens (the last token, after any section-/billing
  // prefix). Used only when the label isn't one listed above: company-built
  // forms often carry these even when their labels are unusual. Sponsorship,
  // EEO and protected questions are decided before this and never reach it.
  const autocompleteHints = {
    'given-name': 'identity.firstName',
    'additional-name': 'identity.middleName',
    'family-name': 'identity.lastName',
    name: 'fullName',
    nickname: 'identity.preferredName',
    email: 'contact.email',
    tel: 'contact.phone',
    'tel-national': 'contact.phone',
    'tel-country-code': 'contact.phoneCountryCode',
    'address-line1': 'address.line1',
    'street-address': 'address.line1',
    'address-line2': 'address.line2',
    'address-level2': 'address.city',
    'address-level1': 'address.state',
    'postal-code': 'address.postalCode',
    'country-name': 'address.country',
    country: 'address.country',
    organization: 'currentCompany',
  };
  function autocompletePath(value) {
    const tokens = clean(value).toLowerCase().split(' ').filter(Boolean);
    if (!tokens.length || tokens.includes('off') || tokens.includes('on')) return null;
    return autocompleteHints[tokens[tokens.length - 1]] || null;
  }

  const rows = {
    education: {
      school:
        'school|university|school name|school or university|college|institution|university name|school or university name',
      degree: 'degree|degree type|type of degree|degree level',
      field: 'discipline|field of study|major|area of study|major/field of study|field of study/major',
      gpa: 'gpa|overall result (gpa)|cumulative gpa|overall gpa|gpa (out of 4.0)|grade point average',
    },
    experience: {
      company: 'company|company name|employer|employer name|organization',
      title: 'job title|position title|title|position|role',
      location: 'location|city',
      description: 'role description|job description|description|responsibilities|description of responsibilities',
    },
  };
  const START_LABEL = /^(?:start date|from|start|date from|from date|start month|start year|start date (?:month|year))$/;
  const END_LABEL =
    /^(?:end date|to|end|date to|to date|end month|end year|end date (?:month|year)|graduation date|expected graduation date|expected graduation|graduation|to \(actual or expected\)|completion date|end date \(or expected\))$/;
  const CURRENT_JOB =
    /^(?:i (?:currently )?work here|currently work here|i am currently working (?:here|in this role)|current(?:ly)? employed(?: here)?|current (?:job|role|position|employer)|present|still working here)$/;
  const protectedText =
    /captcha|turnstile|acknowledg|privacy|consent|certif(?:y|ication)|attest|signature|background.check|terms of|agree(?:ment)?\b|i (?:accept|affirm|confirm|declare|understand|authorize)|by (?:checking|submitting|selecting)/i;
  // Consent to text messages about the application (Rippling's "Yes - I
  // consent to receiving text messages", Greenhouse's smsConsent): answered
  // from your profile's choice, but only when the question is about texts
  // alone. One that also covers calls, email, marketing, terms, privacy or a
  // signature stays yours.
  const TEXTS = /\b(?:sms|texts|texting|text (?:messag(?:e|es|ing)|updates?|alerts?|notifications?)|receive (?:a )?texts?|text me)\b/;
  const NOT_JUST_TEXTS =
    /captcha|turnstile|privacy|polic(?:y|ies)|terms|certif|attest|signature|background|marketing|promotion|newsletter|e-?mails?\b|whats ?app|\bcalls?\b|voicemail|auto-?dial|sponsor|visa|accurate|true and (?:correct|complete)|share (?:my|your)/;
  const TEXT_YES = ['Yes', 'I consent', 'I agree', 'Opt in', 'Opt-in'];
  const TEXT_NO = ['No', 'I do not consent', 'I don’t consent', "I don't consent", 'I do not agree', 'Opt out', 'Opt-out'];
  function textConsent(d, context) {
    if (!['radio', 'select', 'combo', 'checkbox', 'yesno'].includes(d.type)) return false;
    return TEXTS.test(context) && !NOT_JUST_TEXTS.test(context);
  }
  // "Are you willing to work in-office / on-site?": a yes/no question about
  // the office alone. Full-time ones ("5 days", "every day") are answered from
  // the profile's in-office choice, hybrid ones ("3 days a week") from its
  // work mode, plain ones from the in-office choice (else remote-only means
  // No). Anything mixed with relocation, travel, pay or eligibility stays yours.
  const OFFICE =
    /\b(?:in[- ]office|in the office|on[- ]?site|in[- ]person|office[- ]based|hybrid|(?:from|at|in|into) (?:our|the|an?) (?:[a-z.]+ ){0,3}office|come in(?:to)? (?:the |our )?office|report (?:to|into) (?:the |our |an? )?office)\b/;
  const OFFICE_OTHER =
    /relocat|travel|sponsor|visa|authori[sz]|citizen|clearance|background|drug|salary|compensation|\bpay\b|shift|weekend|overtime|night|vaccin|commut(?:e|ing) (?:distance|time)/;
  const YES_NO_ASK =
    /(?:^|[.?!]\s*)(?:are|would|will|can|could|do|is|have) you\b|^(?:willing|open|able|comfortable|happy|okay|ok)\b|\bplease confirm\b|\bconfirm (?:that )?you\b/;
  const OFFICE_FULL =
    /\b(?:5|five) days?\b|\bfull[- ]time (?:in|on|at)\b|\bevery ?day\b|\bdaily\b|\bfully (?:on[- ]?site|in[- ]office|in[- ]person)\b|\b100 ?%/;
  const OFFICE_HYBRID = /\bhybrid\b|\b[1-4] (?:days?|x)\b|\b(?:one|two|three|four) days?\b|\bsome days\b|\bpart of the week\b|\bfew days\b/;
  function officeQuestion(d, label) {
    if (!['radio', 'select', 'combo', 'yesno', 'text'].includes(d.type)) return null;
    if (!OFFICE.test(label) || OFFICE_OTHER.test(label) || !YES_NO_ASK.test(label)) return null;
    // A text box only for a plain yes/no question, not "how many days".
    if (d.type === 'text' && /\bhow many\b|\bwhich\b|\bwhat\b|\bwhen\b/.test(label)) return null;
    return { kind: 'office', scope: OFFICE_FULL.test(label) ? 'full' : OFFICE_HYBRID.test(label) ? 'hybrid' : 'any' };
  }
  // ─── Years of experience, from your work history ───────────────────────
  // "Years of experience", "How many years of related experience do you
  // have?", "…of hands on experience do you have with Python?": worked out
  // from the dates of your jobs (overlaps counted once), never guessed. A
  // skill counts the jobs whose title or description names it; a skill no
  // job names is left for you. Shown as "from your work history, check it".
  const YEARS_ASKED =
    /^(?:how many |total |number of )?years? of ((?:(?:total|relevant|related|professional|work|industry|hands-on|hands on|full-time|full time|commercial|practical) )*)experience(?: do you have)?(?: (?:with|in|using|working with|working in) ([a-z0-9+#.\/ -]{1,40}?))?(?: do you have)?$/;
  function experienceQuestion(d, label) {
    if (!['text', 'number', 'select', 'radio', 'combo'].includes(d.type) || d.row) return null;
    const m = YEARS_ASKED.exec(label.replace(/\s*\(.*\)$/, '').replace(/[\s?*:.]+$/, ''));
    if (!m) return null;
    return { kind: 'experienceYears', skill: (m[2] || '').trim() };
  }
  const monthOf = (value, end) => {
    const v = clean(value);
    if (/^(?:present|current|now|today)$/i.test(v)) return null;
    const m = /^(\d{4})(?:-(\d{2}))?/.exec(v);
    return m ? Number(m[1]) * 12 + (m[2] ? Number(m[2]) - 1 : end ? 11 : 0) : NaN;
  };
  // Months worked, in the jobs that name `skill` (all jobs when none).
  function experienceMonths(experience, skill) {
    const today = new Date();
    const now = today.getFullYear() * 12 + today.getMonth();
    const word = skill ? new RegExp('(?:^|[^a-z0-9+#])' + skill.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9+#])', 'i') : null;
    const spans = [];
    for (const j of experience || []) {
      if (!j || !(clean(j.company) || clean(j.title))) continue;
      if (word && !word.test([j.title, j.description].join(' '))) continue;
      const start = monthOf(j.startDate, false);
      const end = j.current === true || /^(?:present|current|now)$/i.test(clean(j.endDate)) ? now : monthOf(j.endDate, true);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
      spans.push([start, Math.min(end, now) + 1]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    let months = 0,
      at = -Infinity;
    for (const [s, e] of spans) {
      const from = Math.max(s, at);
      if (e > from) months += e - from;
      at = Math.max(at, e);
    }
    return spans.length ? months : null;
  }
  // The range an option names, in years: "1-3 years", "3+", "Less than 1".
  function yearsRange(option) {
    const t = key(option).replace(/,/g, '');
    let m;
    if (/^(?:none|no experience|no|0 years?)$/.test(t)) return [0, 0];
    if ((m = /^(?:less than|under|fewer than|<)\s*(\d+(?:\.\d+)?)/.exec(t))) return [0, Number(m[1]) - 0.001];
    if ((m = /(\d+(?:\.\d+)?)\s*(?:\+|or more|and above|and up|plus|or above|or greater)/.exec(t))) return [Number(m[1]), Infinity];
    if ((m = /(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/.exec(t))) return [Number(m[1]), Number(m[2])];
    if ((m = /^(\d+(?:\.\d+)?)\s*(?:years?|yrs?)?$/.exec(t))) return [Number(m[1]), Number(m[1])];
    return null;
  }
  function experienceValues(c, d, profile) {
    let months = experienceMonths(profile.experience, c.skill);
    let note = 'From the dates in your work history (' + months + ' months' + (c.skill ? ' in jobs naming ' + c.skill : '') + '), check it';
    const listed = c.skill && (profile.skills || []).some((s) => clean(s).toLowerCase() === c.skill.toLowerCase());
    if (months === null && listed) {
      months = experienceMonths(profile.experience, '');
      note = c.skill + ' is in your skills and no job names it: all your work history counted (' + months + ' months), check it';
    }
    if (months === null) return [];
    const years = months / 12;
    // Whole years when typed (7 months is 1); a list's option by its ranges (pick).
    const values = Object.defineProperty([String(Math.round(years))], 'years', { value: years });
    values.note = note;
    return values;
  }
  // The option whose range holds `years` ("1-3 years"), else the nearest
  // plain number; -1 when the list says neither.
  function pickYears(options, years) {
    const ranged = options.map((o, i) => [i, yearsRange(o)]).filter(([, r]) => r);
    if (ranged.length < 2) return -1;
    // Completed years, as ranges count them (2 years 4 months is in "0-2 years").
    const whole = Math.floor(years);
    const held = ranged.filter(([, [lo, hi]]) => lo !== hi && whole >= lo && (hi === Infinity || whole <= hi));
    if (held.length === 1) return held[0][0];
    const plain = ranged.filter(([, [lo, hi]]) => lo === hi).sort((a, b) => Math.abs(a[1][0] - Math.round(years)) - Math.abs(b[1][0] - Math.round(years)));
    return plain.length && (!held.length || held.length > 1) ? plain[0][0] : -1;
  }
  // ─── Qualifications in your profile ───────────────────────────────────
  // Languages, licenses and certifications, a security clearance, a
  // driver's license, travel and notice period: a question about one of
  // them alone is answered from your profile. Mixed with anything else
  // (sponsorship, relocation, an interview trip) it stays yours. `ask`: when
  // your profile doesn't settle it, the AI may pick from the options, with
  // the same facts (never for a clearance).
  const QUAL_OTHER = /sponsor|visa|relocat|salary|compensation|\bpay\b|reimburs|expense|interview|onboarding|orientation|background|drug|criminal|polygraph/;
  const CHOICE_TYPES = ['radio', 'select', 'combo', 'yesno'];
  // The disability form's choices (the federal form's own wording).
  const DISABILITY_YES = /^yes,? i have a disability\b/i;
  const DISABILITY_NO = /^no,? i (?:do not|don['’]t) have a disability\b/i;
  // A form's signing date.
  const SIGNED_DATE = /^(?:date|today'?s date|todays date|current date|date signed|signed date|signature date|date of signature|date of signing)$/;
  // Spoken languages forms ask about (a programming language is never one).
  const LANGUAGE_NAMES = [
    'english', 'spanish', 'french', 'german', 'italian', 'portuguese', 'dutch', 'russian', 'ukrainian', 'polish', 'czech',
    'slovak', 'hungarian', 'romanian', 'bulgarian', 'serbian', 'croatian', 'bosnian', 'slovenian', 'macedonian', 'albanian',
    'greek', 'turkish', 'arabic', 'hebrew', 'persian', 'farsi', 'hindi', 'urdu', 'bengali', 'bangla', 'punjabi', 'gujarati',
    'marathi', 'tamil', 'telugu', 'kannada', 'malayalam', 'odia', 'nepali', 'sinhala', 'chinese', 'mandarin', 'cantonese',
    'japanese', 'korean', 'vietnamese', 'thai', 'indonesian', 'malay', 'tagalog', 'filipino', 'burmese', 'khmer', 'lao',
    'mongolian', 'kazakh', 'uzbek', 'armenian', 'georgian', 'azerbaijani', 'swahili', 'amharic', 'somali', 'yoruba', 'igbo',
    'hausa', 'zulu', 'xhosa', 'afrikaans', 'swedish', 'norwegian', 'danish', 'finnish', 'icelandic', 'estonian', 'latvian',
    'lithuanian', 'catalan', 'basque', 'galician', 'irish', 'welsh', 'haitian creole', 'american sign language',
  ];
  const LANGUAGE_SAME = { farsi: 'persian', mandarin: 'chinese', bangla: 'bengali', filipino: 'tagalog', asl: 'american sign language' };
  const LANGUAGE_RE = new RegExp('\\b(?:' + [...LANGUAGE_NAMES, 'asl'].join('|') + ')\\b', 'g');
  // The languages a text names, each once, as one spelling ("Farsi" is Persian).
  function languagesIn(text) {
    return [...new Set((key(text).match(LANGUAGE_RE) || []).map((n) => LANGUAGE_SAME[n] || n))];
  }
  const LANGUAGE_RANK = { basic: 1, conversational: 2, professional: 3, fluent: 4, native: 5 };
  const LANGUAGE_TEXT = { native: 'native', fluent: 'fluent', professional: 'professional working proficiency', conversational: 'conversational', basic: 'basic' };
  // A form's own wording for each level.
  const LANGUAGE_OPTIONS = {
    native: [['Native', 'Native speaker', 'Native or bilingual', 'Native or bilingual proficiency', 'Native/Bilingual', 'Native / Bilingual', 'Bilingual', 'Mother tongue'], ['Fluent/Native', 'Native/Fluent', 'Fluent / Native', 'Fluent']],
    fluent: [['Fluent', 'Full professional proficiency', 'Advanced'], ['Fluent/Native', 'Native/Fluent', 'Fluent / Native']],
    professional: [['Professional working proficiency', 'Professional', 'Business', 'Business level', 'Business fluent', 'Advanced'], ['Proficient']],
    conversational: [['Conversational', 'Intermediate', 'Limited working proficiency', 'Working knowledge']],
    basic: [['Basic', 'Beginner', 'Elementary', 'Elementary proficiency']],
  };
  const LANGUAGE_LIST = /^(?:languages?|languages? spoken|spoken languages?|language skills|languages? (?:you|i) (?:speak|know)|(?:what|which) languages? (?:do|can) you (?:speak|read|write|understand)(?: fluently)?|(?:what|which) languages? are you (?:fluent|proficient) in|(?:other )?languages? (?:you are )?(?:fluent|proficient) in|languages? and (?:proficiency|fluency)(?: levels?)?)$/;
  const LANGUAGE_ASK = /\b(?:speak|spoken|fluent|fluency|fluently|proficien\w*|bilingual|native|conversational|language|read|write|working knowledge|command of)\b/;
  function languageQuestion(d, label, plain) {
    if (/\b(?:programming|coding|code|software|scripting|query)\b/.test(label)) return null;
    // A list of languages to tick, each box one language.
    if (d.type === 'checkbox' && (d.members?.length || 0) > 2 && (d.options || []).filter((o) => languagesIn(o).length === 1).length >= 3)
      return { kind: 'profile', path: 'languages', mode: 'boxes', ask: true };
    if (d.type === 'text' && (LANGUAGE_LIST.test(plain) || LANGUAGE_LIST.test(label))) return { kind: 'profile', path: 'languages', mode: 'text' };
    if (!CHOICE_TYPES.includes(d.type)) return null;
    const names = languagesIn(label.split('?')[0]);
    if (!names.length || !LANGUAGE_ASK.test(label)) return null;
    // "What is your level of Spanish?", "Spanish proficiency": the level.
    if (!YES_NO_ASK.test(label) && names.length === 1 && /\b(?:proficiency|level|fluency|how well|ability)\b/.test(label))
      return { kind: 'profile', path: 'languages', mode: 'scale', languages: names, ask: true };
    if (!YES_NO_ASK.test(label)) return null;
    const need = /\bnative\b/.test(label)
      ? 'native'
      : /\b(?:fluent|fluency|fluently|bilingual|business|professional|proficien\w*|advanced|full)\b/.test(label)
        ? 'professional'
        : /\b(?:conversational|working knowledge|intermediate)\b/.test(label)
          ? 'conversational'
          : 'any';
    return { kind: 'profile', path: 'languages', mode: 'yesno', languages: names, need, any: /\bor\b|\beither\b/.test(label), ask: true };
  }
  function languageValues(c, profile, d = {}) {
    const list = (profile.languages || []).filter((l) => l && clean(l.name));
    if (!list.length) return [];
    // The boxes that are languages you speak (all of them, "; "-joined).
    if (c.mode === 'boxes') {
      const spoken = new Set(list.flatMap((l) => languagesIn(l.name)));
      const picks = (d.options || []).filter((o) => languagesIn(o).length === 1 && spoken.has(languagesIn(o)[0]));
      return picks.length ? [picks.join('; ')] : [];
    }
    if (c.mode !== 'yesno' && c.mode !== 'scale')
      return [list.map((l) => clean(l.name) + (LANGUAGE_TEXT[l.level] ? ' (' + LANGUAGE_TEXT[l.level] + ')' : '')).join(', ')];
    const held = (name) => list.find((l) => languagesIn(l.name).includes(name));
    if (c.mode === 'scale') {
      const l = held(c.languages[0]);
      if (!l) return tiered([['None', 'No proficiency', 'Not proficient', 'No knowledge']]);
      return LANGUAGE_OPTIONS[l.level] ? tiered(LANGUAGE_OPTIONS[l.level]) : [];
    }
    // true, false, or null when the level isn't said.
    const meets = (name) => {
      const l = held(name);
      if (!l) return false;
      if (c.need === 'any') return true;
      if (!LANGUAGE_RANK[l.level]) return null;
      return LANGUAGE_RANK[l.level] >= LANGUAGE_RANK[c.need];
    };
    const all = c.languages.map(meets);
    const value = c.any
      ? all.includes(true) || (all.includes(null) ? null : false)
      : all.includes(false) ? false : all.includes(null) ? null : true;
    return value === null ? [] : [value ? 'Yes' : 'No'];
  }

  // Licenses and certifications: "Do you hold an active FINRA Series 7
  // license?", "Are you a CFA charterholder?", "Do you have any
  // certifications?". Your list is every one you hold: one the question
  // names is Yes, one that shares no word with any of yours is No, and
  // anything between goes to the AI with your list.
  const CREDENTIAL = /\b(?:licen[cs]e[ds]?|licensure|certif(?:ied|ications?|icates?)|credentials?|designations?|charter ?holder|finra|series \d+)\b/;
  const CREDENTIAL_NOT = /\b(?:driver'?s?|driving|certify|attest|agree|accurate|true|correct|acknowledg|hereby|understand|degree|bachelor|master|phd|doctorate|software|business licen[cs]e|marriage|plan to|planning to|pursu\w*|working (?:on|towards?)|obtain|willing|within \d+|in the (?:next|future))\b/;
  const CREDENTIAL_LIST = /^(?:(?:any|relevant|professional|industry|current|active) )*(?:certifications?|licen[cs]es? (?:and|&|or|\/) certifications?|certifications? (?:and|&|or|\/) licen[cs]es?|professional licen[cs]es?|licen[cs]es and certificates|certificates)(?: (?:you )?(?:hold|have|held|earned))?$/;
  const CREDENTIAL_GENERIC = /\b(?:licen[cs]e[ds]?|licensure|certif\w*|credentials?|designations?|registered|registration|exams?|examination|active|valid|current|currently|professional|holder|finra|the|an?|in|of|for|and)\b/g;
  const credentialWords = (text) =>
    key(text).replace(/[^a-z0-9+#]+/g, ' ').replace(CREDENTIAL_GENERIC, ' ').replace(/\s+/g, ' ').trim();
  const ASK_WORDS = new Set('do you have hold possess are a any currently or is your did pass passed earn earned obtained'.split(' '));
  function credentialQuestion(d, label, plain) {
    if (d.type === 'text' && (CREDENTIAL_LIST.test(plain) || CREDENTIAL_LIST.test(label))) return { kind: 'profile', path: 'certifications', mode: 'text' };
    if (!CHOICE_TYPES.includes(d.type)) return null;
    const asked = label.split('?')[0];
    if (!CREDENTIAL.test(asked) || CREDENTIAL_NOT.test(asked) || !YES_NO_ASK.test(asked)) return null;
    const general = /\bany (?:(?:relevant|professional|industry|other|active|current) )*(?:licen|certif|credential)/.test(asked);
    return { kind: 'profile', path: 'certifications', mode: 'yesno', general, relevant: /\b(?:relevant|related|applicable)\b/.test(asked), ask: true };
  }
  // true, false, or null (the AI, or you).
  function credentialAnswer(c, label, profile) {
    const list = profile.certifications;
    if (!Array.isArray(list)) return null;
    const held = list.map(clean).filter(Boolean);
    if (c.general) return held.length ? (c.relevant ? null : true) : false;
    if (!held.length) return false;
    const asked = key(label).split('?')[0];
    const words = ' ' + credentialWords(asked) + ' ';
    const several = /\b(?:and|both|all|as well as)\b|&|\/|,/.test(asked.replace(/\band\/or\b/g, 'or'));
    if (held.some((h) => credentialWords(h) && words.includes(' ' + credentialWords(h) + ' '))) return several ? null : true;
    const mine = new Set(held.flatMap((h) => credentialWords(h).split(' ')).filter((w) => w.length >= 2 && !/^\d+$/.test(w)));
    const theirs = credentialWords(asked).split(' ').filter((w) => !ASK_WORDS.has(w));
    return theirs.some((w) => mine.has(w)) ? null : false;
  }

  // A security clearance: held now (at the level asked, or higher), or
  // "Are you able to obtain one?", which needs U.S. citizenship.
  const CLEARANCE_RANK = { none: 0, confidential: 1, secret: 2, top_secret: 3, ts_sci: 4 };
  const CLEARANCE_OPTIONS = {
    none: [['None', 'No clearance', 'No', 'I do not have a clearance', 'I do not have a security clearance', 'No active clearance'], ['N/A', 'Not applicable']],
    confidential: [['Confidential']],
    secret: [['Secret']],
    top_secret: [['Top Secret', 'TS']],
    ts_sci: [['TS/SCI', 'TS / SCI', 'Top Secret/SCI', 'Top Secret / SCI', 'TS/SCI with polygraph'], ['Top Secret']],
  };
  function clearanceQuestion(d, label) {
    if (!/\bclearance\b/.test(label) || !CHOICE_TYPES.includes(d.type)) return null;
    if (/\b(?:customs|export|medical|credit|financial|cash|inventory)\b/.test(label)) return null;
    const asked = label.split('?')[0];
    if (YES_NO_ASK.test(asked)) {
      if (/\b(?:obtain|eligible|eligibility|able to get|qualify|acquire)\b/.test(asked)) return { kind: 'clearance', mode: 'eligible' };
      const level = /\bts ?\/ ?sci\b|\btop secret ?\/ ?sci\b|\bsci\b/.test(asked)
        ? 4
        : /\btop secret\b|\bts\b/.test(asked) ? 3 : /\bsecret\b/.test(asked) ? 2 : 1;
      return { kind: 'clearance', mode: 'holds', level };
    }
    if (/\b(?:level|type|status|current|active|what|which)\b/.test(asked)) return { kind: 'clearance', mode: 'level' };
    return null;
  }
  function clearanceValues(c, profile) {
    const held = profile.workAuth?.clearance;
    const rank = CLEARANCE_RANK[held];
    if (c.mode === 'eligible') {
      if (rank > 0) return ['Yes'];
      const v = profile.workAuth?.visaStatus;
      if (['permanent_resident', 'h1b', 'f1_opt', 'f1_stem_opt', 'f1_cpt'].includes(v)) {
        const values = ['No'];
        values.note = 'A U.S. security clearance needs U.S. citizenship (your visa status)';
        return values;
      }
      return [];
    }
    if (rank === undefined) return [];
    if (c.mode === 'holds') return [rank >= c.level ? 'Yes' : 'No'];
    return tiered(CLEARANCE_OPTIONS[held]);
  }

  // "Do you have a valid driver's license?": yes or no alone.
  const DRIVERS = /\b(?:driver'?s?'?|drivers'|driving) licen[cs]e\b/;
  const DRIVERS_OTHER = /\b(?:number|no|#|state|class|expir\w*|issued|copy|upload|clean|record|points|violations?|commercial|cdl|insurance|insured|vehicle|car|transportation|reliable|and|or)\b/;
  function driversQuestion(d, label, plain) {
    if (!CHOICE_TYPES.includes(d.type) || !DRIVERS.test(label)) return null;
    const asked = label.split('?')[0];
    if (DRIVERS_OTHER.test(asked.replace(DRIVERS, ' '))) return null;
    if (YES_NO_ASK.test(asked) || /^(?:valid |current )?(?:driver'?s?'?|drivers'|driving) licen[cs]e$/.test(plain))
      return { kind: 'profile', path: 'misc.driversLicense' };
    return null;
  }

  // Travel: "Are you willing to travel up to 25%?", "How much can you
  // travel?". Your profile says at most how much (0, 10, 25, 50, 75, 100%).
  const TRAVEL = /\btravel(?:l?ing|l?ed)?\b/;
  const TRAVEL_OTHER = /\b(?:office|on-?site|commut\w*|history|visited|countries you|travel(?:l?ed)? to (?:the )?(?:united states|us)|have you (?:ever )?travel)/;
  function travelQuestion(d, label) {
    if (!TRAVEL.test(label) || QUAL_OTHER.test(label) || TRAVEL_OTHER.test(label)) return null;
    const asked = label.split('?')[0];
    const pct = (asked.match(/(\d{1,3})\s*(?:%|percent)/g) || []).map((m) => parseInt(m, 10)).filter((n) => n <= 100);
    if (CHOICE_TYPES.includes(d.type) && YES_NO_ASK.test(asked))
      return { kind: 'profile', path: 'preferences.travel', mode: 'yesno', percent: pct.length ? Math.max(...pct) : null, ask: true };
    if (/\b(?:how much|percent|percentage|%|amount|willingness|frequency|how often|extent)\b/.test(asked))
      return { kind: 'profile', path: 'preferences.travel', mode: CHOICE_TYPES.includes(d.type) ? 'scale' : d.type === 'text' ? 'text' : null, ask: true };
    return null;
  }
  const TRAVEL_OPTIONS = {
    0: [['None', 'No travel', '0%', 'Not willing to travel', 'No']],
    10: [['Up to 10%', '10%', '0-10%', '0 - 10%', '0% - 10%', '1-10%', '<10%', 'Less than 10%', 'Minimal']],
    25: [['Up to 25%', '25%', '0-25%', '0 - 25%', '0% - 25%', '10-25%', '10% - 25%', '<25%', 'Less than 25%']],
    50: [['Up to 50%', '50%', '25-50%', '25% - 50%', '0-50%', '<50%', 'Less than 50%']],
    75: [['Up to 75%', '75%', '50-75%', '50% - 75%']],
    100: [['100%', 'Up to 100%', '75-100%', '75% - 100%', '75%+', 'More than 75%', 'Over 75%', 'Any', 'Any amount', 'Unlimited']],
  };
  function travelValues(c, prefs = {}) {
    const most = prefs.travel;
    if (typeof most !== 'number') return [];
    if (c.mode === 'yesno') {
      const q = c.label || '';
      let yes;
      if (c.percent != null) yes = most >= c.percent;
      else if (/\b(?:international\w*|overseas|abroad|overnight)\b/.test(q)) yes = most === 0 ? false : null;
      else if (/\b(?:frequent\w*|extensive\w*|significant\w*|heavy|regular\w*|often|majority|most of)\b/.test(q)) yes = most >= 50 ? true : most <= 10 ? false : null;
      else if (/\b(?:occasional\w*|some|limited|minimal|periodic\w*|infrequent\w*|time to time|as (?:needed|required)|when (?:needed|required)|if (?:needed|required))\b/.test(q)) yes = most >= 10;
      else yes = most === 0 ? false : most >= 25 ? true : null;
      return yes === null ? [] : [yes ? 'Yes' : 'No'];
    }
    if (c.mode === 'scale') return tiered(TRAVEL_OPTIONS[most] || [[]]);
    return [most === 0 ? 'None' : most === 100 ? 'Any amount (up to 100%)' : 'Up to ' + most + '%'];
  }

  // Notice period: "What is your notice period?", a list of periods, or
  // "Do you have a notice period?".
  const NOTICE = /\bnotice period\b|\bhow much notice\b|\bnotice (?:do|would|will|must) you (?:need to )?(?:give|provide|serve)\b|\bweeks?'? notice\b/;
  function noticeQuestion(d, label) {
    if (!NOTICE.test(label) || QUAL_OTHER.test(label) || /\b(?:serving|currently on|bought out|buy ?out|negotiable)\b/.test(label)) return null;
    const asked = label.split('?')[0];
    if (CHOICE_TYPES.includes(d.type) && /^(?:do|does|will|would|are|is) (?:you|your)\b/.test(asked)) return { kind: 'profile', path: 'preferences.noticeWeeks', mode: 'yesno' };
    if (CHOICE_TYPES.includes(d.type)) return { kind: 'profile', path: 'preferences.noticeWeeks', mode: 'scale', ask: true };
    if (d.type === 'text' || d.type === 'textarea') return { kind: 'profile', path: 'preferences.noticeWeeks', mode: 'text' };
    return null;
  }
  const LESS_THAN_A_MONTH = ['Less than 1 month', 'Less than a month', 'Within 1 month', 'Within a month', 'Up to 1 month', '< 1 month', '0-30 days', '1-4 weeks', '2-4 weeks'];
  const ONE_TO_TWO_MONTHS = ['1-2 months', 'Up to 2 months', 'Less than 2 months', '30-60 days'];
  const NOTICE_OPTIONS = {
    0: [['Immediately', 'Immediate', 'Immediately available', 'Available immediately', 'None', 'No notice period', 'No notice', '0 days', '0 weeks'], ['Less than 1 week', 'Less than a week', '< 1 week', 'N/A', 'Not applicable']],
    1: [['1 week', 'One week', '7 days'], ['Less than 2 weeks', '< 2 weeks', 'Up to 2 weeks', ...LESS_THAN_A_MONTH]],
    2: [['2 weeks', 'Two weeks', '14 days', '15 days'], LESS_THAN_A_MONTH],
    3: [['3 weeks', 'Three weeks', '21 days'], LESS_THAN_A_MONTH],
    4: [['1 month', 'One month', 'A month', '4 weeks', '30 days'], ONE_TO_TWO_MONTHS],
    6: [['6 weeks', 'Six weeks', '45 days', '1.5 months'], ONE_TO_TWO_MONTHS],
    8: [['2 months', 'Two months', '8 weeks', '60 days'], ['Up to 2 months', '1-2 months', '30-60 days']],
    12: [['3 months', 'Three months', '12 weeks', '90 days'], ['3+ months', '2-3 months', 'Up to 3 months', '60-90 days']],
  };
  const NOTICE_TEXT = { 0: 'None (available immediately)', 1: '1 week', 2: '2 weeks', 3: '3 weeks', 4: '1 month', 6: '6 weeks', 8: '2 months', 12: '3 months' };
  function noticeValues(c, prefs = {}) {
    const weeks = prefs.noticeWeeks;
    if (typeof weeks !== 'number' || !NOTICE_TEXT[weeks]) return [];
    if (c.mode === 'yesno') return [weeks > 0 ? 'Yes' : 'No'];
    if (c.mode === 'scale') return tiered(NOTICE_OPTIONS[weeks]);
    return [NOTICE_TEXT[weeks]];
  }
  // One of the above, or null.
  function qualificationQuestion(d, label, plain) {
    if (d.row || sensitive.test(label) || eeoText.test(label)) return null;
    const c = clearanceQuestion(d, label) || driversQuestion(d, label, plain) || languageQuestion(d, label, plain) ||
      credentialQuestion(d, label, plain) || noticeQuestion(d, label) || travelQuestion(d, label);
    if (c && c.path === 'preferences.travel' && !c.mode) return null;
    // The words travel answers depend on ("occasionally", "overnight").
    if (c && c.path === 'preferences.travel') c.label = label;
    return c;
  }

  // ─── Questions your profile settles without asking them outright ───────
  // Each company words these its own way; these cover the common shapes, and
  // an AI pick (autofill.js) covers the rest of the choice questions.
  //
  // "If you will require sponsorship: are you willing to answer questions to
  // help the company evaluate sponsorship?": Yes, once the profile says
  // whether you need sponsorship. It's about answering questions, not a claim.
  const SPONSOR_FOLLOW_UP =
    /\b(?:willing|able|agree|happy|open) to (?:answer|respond to|complete|provide) (?:a few |some |additional |further |more )?(?:questions|information|details)\b.*\bsponsor/;
  // "Are you willing to relocate to the preferred primary location of the position?"
  const RELOCATE = /^(?:if (?:needed|required|necessary),? )?(?:are you |would you be |will you be )?(?:willing|open|able) to relocate\b/;
  const RELOCATE_OTHER = /\band\b|travel|sponsor|visa|salary|compensation|\bpay\b|\bcost|assistance|package|expense|without/;
  // "Have you ever worked for Flatiron Health before?", "Do you now or have
  // you ever worked for Roche or a Roche subsidiary?", "Are you a former
  // employee of Acme?": checked against the companies in your work history.
  const WORKED_AT = [
    // Also "Have you ever been previously employed by Spotify?" (Lever), and
    // "…been directly employed by UPS…", "…worked in this company before?".
    /^(?:have|did) you (?:ever |previously |directly |formerly )*(?:worked|been (?:previously |directly |formerly )*employed|interned|been (?:previously )?an? (?:employee|intern|contractor)) (for|at|with|by|in) (.+)$/,
    /^do you (?:now|currently),? or have you (?:ever )?(?:previously )?(?:worked|been employed|interned) (for|at|with|by|in) (.+)$/,
    /^(?:are|were) you (?:a |an )?(?:current or former|former or current|former|previous|past) (?:employee|intern|contractor) (of|at|with|for) (.+)$/,
  ];
  // "Are you currently employed by Acme?": a current job there.
  const WORKING_AT = /^(?:are you|is the candidate) currently (?:employed|working) (by|at|for|with) (.+)$/;
  // The company the application is for: "us", "this company", "here".
  const THIS_COMPANY = new Set(['us', 'this', 'here', 'our', 'the', 'this company', 'the company', 'our company', 'this organization', 'this organisation', 'our organization', 'our organisation', 'this employer', 'this firm', 'our firm']);
  // "Does your current employer have any restrictions…", "Do you currently
  // work for a BioPharma company…": No when your work history has no current
  // job; with one, they stay yours. "Are you currently employed?" either way.
  const EMPLOYED = /^(?:are you|is the candidate) currently (?:employed|working)\b/;
  const ABOUT_CURRENT =
    /^(?:does|do|is|are|will|would) (?:your|you) (?:current|present) (?:employer|company|job|role|position)\b|^do you currently work (?:for|at|in|with) (?:an?|any)\b/;
  const HISTORY_OTHER = /sponsor|visa|citizen|clearance|salary|compensation|\bpay\b|background|criminal|convict|relative|family|referr/;
  function companyNames(text) {
    const names = text
      // "UPS or any of its subsidiaries": UPS.
      .replace(/,?\s+(?:or|and) any of (?:its|their) (?:subsidiaries|affiliates|companies)(?: or affiliates)?\b.*$/, '')
      // "Robinhood as an employee, intern or contractor": the company alone.
      .replace(/\s+as an? (?:full[- ]time |part[- ]time )?(?:employee|intern|contractor|consultant|contingent worker)\b.*$/, '')
      .split(/,|\bor\b|\band\b|\//)
      .map((s) =>
        s
          .replace(/\([^)]*\)/g, ' ')
          .replace(/^\s*(?:a|an|any|one of|the)\s+/, '')
          .replace(/\s+(?:before|previously|in the past|or any of its (?:subsidiaries|affiliates)|subsidiar(?:y|ies)|affiliates?|companies|company|group of companies)\s*$/g, '')
          .replace(/\s+(?:before|previously|in the past)\s*$/, '')
          .trim()
      )
      .filter((s) => s.replace(/[^a-z0-9]/g, '').length >= 2);
    return [...new Set(names)];
  }
  // "Are you a U.S. citizen or national, U.S. lawful permanent resident,
  // refugee or asylee?" (export control: a "U.S. person"): Yes for a citizen
  // or green card holder, No on a visa, from your visa status.
  // Also "Are you a US citizen or lawful permanent resident?" (Robinhood on
  // Greenhouse): the same two answers.
  const US_PERSON =
    /\b(?:are you )?an? (?:united states|us) person\b|\b(?:united states|us) citizen\b.*\bpermanent resident\b.*\b(?:refugee|asylee)\b|^are you an? (?:united states|us) citizen or (?:an? )?(?:lawful |legal )?permanent resident(?: of the (?:united states|us))?$|^are you an? (?:united states|us) citizen or (?:an? )?green card holder$/;
  // "If no, please identify your most recent country of citizenship or
  // permanent residency. If yes, select 'N/A'."
  const CITIZENSHIP_COUNTRY = /\bcountry of (?:citizenship|nationality)\b|\bcitizenship country\b|\bnationality\b/;
  // "Preferred Last Name (if different from legal last name)": left empty
  // unless your profile has one that differs.
  const IF_DIFFERENT = /\bif (?:it(?:'s| is) )?different\b|\bif other than\b/;
  function settledByProfile(label) {
    if (US_PERSON.test(label)) return { kind: 'usPerson' };
    if (CITIZENSHIP_COUNTRY.test(label) && !/\bdual\b|\bother than\b/.test(label))
      return { kind: 'citizenship', naIfUsPerson: /\bif yes\b|\bn\/?a\b/.test(label) };
    if (/\bname\b/.test(label) && IF_DIFFERENT.test(label))
      // A preferred first name only where it is one; a legal or last name
      // "if different" stays empty.
      return /\b(?:preferred|nick)/.test(label) && !/\blast\b|\bsurname\b|\bfamily\b/.test(label)
        ? { kind: 'profile', path: 'identity.preferredName', strict: true }
        : { kind: 'ifDifferent' };
    if (SPONSOR_FOLLOW_UP.test(label)) return { kind: 'sponsorFollowUp' };
    if (RELOCATE.test(label) && !RELOCATE_OTHER.test(label)) return { kind: 'profile', path: 'preferences.relocate' };
    if (HISTORY_OTHER.test(label)) return null;
    // The question, without a note after it ("…contractor? Note that
    // providing false information…").
    const asked = label.split('?')[0].trim();
    const working = WORKING_AT.exec(asked);
    if (working) {
      const names = companyNames(working[2]);
      return names.length ? { kind: 'workedAt', names, current: true, ...(['with'].includes(working[1]) ? { loose: true } : {}) } : null;
    }
    for (const re of WORKED_AT) {
      const m = re.exec(asked);
      if (m) {
        const names = companyNames(m[2]);
        // "worked with" / "worked in" may name a skill ("Python"): only the
        // company the application is for counts there (resolve checks).
        return names.length ? { kind: 'workedAt', names, ...(['with', 'in'].includes(m[1]) ? { loose: true } : {}) } : null;
      }
    }
    if (EMPLOYED.test(label)) return { kind: 'currentEmployer', mode: 'employed' };
    if (ABOUT_CURRENT.test(label)) return { kind: 'currentEmployer', mode: 'about' };
    return null;
  }
  // true for a US citizen or permanent resident, false on a visa, null unset.
  function usPerson(auth) {
    const v = auth?.visaStatus;
    if (v === 'citizen' || v === 'permanent_resident') return true;
    if (['h1b', 'f1_opt', 'f1_stem_opt', 'f1_cpt'].includes(v)) return false;
    return null;
  }
  const squashName = (s) => clean(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  // true / false from your work history (null when it's empty); with
  // `current`, only a job you hold now counts. `.current` on the answer:
  // whether a matching job is your current one.
  function workedAt(names, experience, { current = false } = {}) {
    const jobs = (experience || []).filter((j) => squashName(j?.company).length >= 2);
    if (!jobs.length) return null;
    const wanted = names.map(squashName).filter((n) => n.length >= 2);
    const same = (c) => wanted.some((w) => c === w || (Math.min(c.length, w.length) >= 4 && (c.includes(w) || w.includes(c))));
    const now = (j) => j.current === true || /^(?:present|current|now|today)$/i.test(clean(j.endDate));
    const matching = jobs.filter((j) => same(squashName(j.company)));
    if (current) return matching.some(now);
    return matching.length ? { current: matching.some(now) } : false;
  }
  // true / false from your work history, null when it's empty.
  function currentlyEmployed(experience) {
    const jobs = (experience || []).filter((j) => j && (clean(j.company) || clean(j.title)));
    if (!jobs.length) return null;
    return jobs.some((j) => j.current === true || /^(?:present|current|now|today)$/i.test(clean(j.endDate)));
  }
  // true / false, or null when the profile doesn't settle it.
  function officeAnswer(scope, prefs = {}) {
    const full = typeof prefs.inOffice === 'boolean' ? prefs.inOffice : null;
    const mode = prefs.workMode || null;
    if (scope === 'hybrid') return mode === 'remote' ? false : mode ? true : full === true ? true : null;
    if (scope === 'full') return full ?? (mode === 'onsite' ? true : mode === 'remote' ? false : null);
    if (full === true) return true;
    if (mode === 'remote') return false;
    if (full === false) return mode === 'hybrid' || mode === 'any' ? null : false;
    return mode === 'onsite' || mode === 'any' ? true : null;
  }
  const sensitive =
    /sponsor|visa|work authori[sz]ation|authori[sz]ed to work|citizen|immigration|right to work|eligible to work|work permit|permitted to work/;
  const eeoText =
    /gender|hispanic|latin[oax]|ethnicity|race\b|veteran|disabilit|sexual orientation|self.identif/;
  const eeoKeys = {
    gender:
      /^(?:gender|sex|gender identity|what is your gender(?: identity)?|(?:what|which) gender do you identify (?:as|with)|(?:please )?(?:select|indicate|identify) your gender)$/,
    race: /^(?:race|ethnicity|race ?\/ ?ethnicity|ethnicity ?\/ ?race|race and ethnicity|race or ethnicity|ethnic background|racial\/ethnic background|(?:what is|please (?:select|indicate|identify)) your race(?: ?\/ ?ethnicity| and ethnicity| or ethnicity)?|(?:what is|please (?:select|indicate|identify)) your ethnicity)$/,
    hispanicLatino:
      /^(?:are you hispanic ?\/ ?latino|hispanic ?\/ ?latino|hispanic or latino|are you hispanic or latino|are you of hispanic or latino (?:origin|descent)|hispanic or latino (?:origin|ethnicity)|do you identify as hispanic or latino)$/,
    veteran:
      /^(?:(?:protected |united states |military ?\/ ?)?veteran(?:\s*status)?|are you a (?:protected |united states )?veteran|do you identify as a (?:protected )?veteran)$/,
    disability:
      /^(?:disability status|disability|do you have a disability|are you a person with a disability|voluntary self-identification of disability)$/,
  };

  // Match complete questions. A suffix about citizenship, another country, a
  // second qualification or an exception changes the proposition being asked.
  const time = '(?:now or in the future|now or at any time in the future|in the future|now|currently)';
  const sponsor = new RegExp(
    '^(?:do you|will you|(?:do|will) you now or (?:do|will) you) (?:' +
      time +
      ' )?' +
      '(?:require|need) (?:employment |employer |immigration |visa |work visa )?sponsorship(?: ' +
      time +
      ')?' +
      // "…sponsorship for work authorization in the U.S.?" (Bosch on SmartRecruiters).
      '(?: for (?:an? )?(?:employment visa status|work visa)| for (?:work|employment) authori[sz]ation(?: in (?:the )?(?:us|u\\.s\\.?|united states))?| (?:to work|for employment) in (?:the )?(?:us|united states)| to work at [\\w.-]+)?' +
      // "...in this country" / "...where the job is located": every job on
      // this board is in the US, so these mean the US (marked "check it").
      '(?: in (?:this country|the country where (?:the|this) (?:job|role|position) is located))?$'
  );
  // "Will you require Stripe to sponsor you for a US work permit now or in
  // the future?": the employer named in the middle. US (or no country) only;
  // the whole question must match, so another country's permit never does.
  // "Will you now or in the future require Notion to sponsor an immigration
  // case in order to employ you?" (Notion on Ashby) is the same question.
  const sponsorYou = new RegExp(
    '^(?:do|will|would) you (?:' +
      time +
      " )?(?:require|need) (?:[a-z0-9.&'-]+(?: [a-z0-9.&'-]+){0,3} )?to sponsor (?:you|an? (?:immigration |work |employment )?(?:case|petition|visa)(?: for you)?)" +
      '(?: for (?:an? )?(?:(?:us|united states) )?(?:work permit|work visa|employment visa|visa|work authorization))?' +
      '(?: (?:in order )?to employ you)?' +
      '(?: to work in (?:the )?(?:us|united states))?(?: ' +
      time +
      ')?$'
  );
  // "Would you now or in the future require work authorization to accept
  // employment where this role is based?" (Spotify on Lever, whose options
  // say "Yes, I will require work authorization now and/or in the future"):
  // needing an authorization you don't hold is needing sponsorship.
  const needAuthorization = new RegExp(
    '^(?:do|will|would) you (?:' +
      time +
      ' )?(?:require|need) (?:work|employment) authori[sz]ation(?: sponsorship)?' +
      '(?: to (?:accept employment|work)(?: where (?:this|the) (?:role|job|position) is (?:based|located)| in (?:the )?(?:us|united states))?)?' +
      '(?: ' +
      time +
      ')?$'
  );
  // "…in the country you are applying to": the job's country, read like
  // "this country" (this board is US-only; answers are marked "check it").
  const APPLYING_COUNTRY = /\bthe country (?:that )?(?:you are|you're|youre|you're) applying (?:to|in|for)\b/g;
  function authQuestion(q) {
    q = q.replace(APPLYING_COUNTRY, 'this country');
    // "Will you now (or in the future) require…" (Robinhood on Greenhouse).
    q = q.replace(/\bnow \((or (?:at any time )?in the future)\)/, 'now $1');
    const prompt = q.replace(/\s*\(e\.g\.,? (?:h-?1b(?: visa)?(?: status)?)(?:,? etc\.?)?\)$/i, '').replace(/,\s+/g, ' ');
    if (sponsor.test(prompt) || sponsorYou.test(prompt) || needAuthorization.test(prompt)) {
      const now = /\bnow\b|\bcurrently\b/.test(prompt);
      const future = /\bfuture\b/.test(prompt);
      return {
        kind: 'sponsorship',
        when: now && future ? 'either' : now ? 'now' : future ? 'future' : 'unspecified',
      };
    }
    if (
      // "…in the job's location" (SmartRecruiters): where the job is, the US here.
      /^(?:are you (?:currently )?(?:legally )?(?:authori[sz]ed|eligible|permitted) to work|do you have (?:the )?(?:legal )?(?:right|authori[sz]ation) to work) in (?:(?:the )?(?:us|united states(?: of america)?)|this country|the country (?:where|in which) (?:the|this) (?:job|role|position) is (?:located|based)|the (?:job|role|position)(?:'s|’s)? location|the location of (?:the|this) (?:job|role|position))$/.test(
        q
      )
    )
      return { kind: 'authorizedUS' };
    if (
      /^(?:(?:what is|please (?:select|indicate)) your (?:current )?)?(?:visa type|visa status|immigration status|work authorization status|current visa status|current immigration status)$/.test(
        q
      ) ||
      /^what (?:type of |kind of )?visa do you (?:currently )?(?:have|hold)$/.test(q)
    )
      return { kind: 'visa' };
    if (/^(?:opt end date|opt expiration date)$/.test(q))
      return { kind: 'profile', path: 'workAuth.optEndDate' };
    return null;
  }


  // ─── Reworded questions ──────────────────────────────────────────────────
  // The same question in other words ("Will you need a visa sponsor now or
  // later?", "Are you open to relocating if needed?", "How would you describe
  // your gender identity?"), recognized without any model: the wording is
  // reduced to concepts (need/require → need, sponsorship → sponsor, U.S. →
  // us, …), and a question counts only when it names its subject and EVERY
  // other word is one that subject allows. Any other word (a negation, a
  // second country, "assistance", "explain", an "and" joining two questions)
  // leaves it for you, exactly as before.
  const CONCEPT = {};
  const concept = (name, words) => words.split(' ').forEach((w) => (CONCEPT[w] = name));
  concept('need', 'need needs needed require requires required requiring requirement');
  concept('sponsor', 'sponsor sponsors sponsored sponsoring sponsorship sponsorships');
  concept('authorized', 'authorized authorised authorization authorisation eligible eligibility permitted allowed entitled');
  concept('legal', 'legal legally lawful lawfully');
  concept('work', 'work working employment employed');
  concept('now', 'now currently current present presently immediately');
  concept('future', 'future later eventually');
  concept('us', 'us america');
  concept('relocate', 'relocate relocating relocation relocated move moving');
  concept('hear', 'hear heard learn learned learnt find found discover discovered see saw');
  concept('18', '18 eighteen');
  concept('gender', 'gender sex');
  concept('race', 'race racial ethnicity ethnic');
  concept('hispanic', 'hispanic latino latina latinx');
  concept('veteran', 'veteran veterans');
  concept('disability', 'disability disabilities disabled');
  const words_ = (list) => new Set(list.split(' '));
  const ASK = 'a an the to for in at of on do does did will would are is be you your yours i am have has with by as please this that any';
  // "Please provide your Gender", "Please provide your veteran status"
  // (Verizon's Workday, live 2026-12-21): provide, specify, share, enter,
  // give and tell us ask for your answer as select and indicate do; "I
  // identify my gender as" asks it too.
  const PICK = 'what is your how would describe which identify as with please select indicate choose one best self identification voluntary state provide specify share enter give tell us my';
  // "…which most accurately describes your status" (Workday's own wording).
  const DESCRIBE = 'which that most accurately best describes describe how yourself status';
  const INTENTS = [
    {
      need: ['sponsor', 'need'],
      allow: words_(ASK + ' sponsor need visa work employer company immigration status h1b tn permit now future us country job role position where located point time new eg etc going order might may could'),
      result: (w) => {
        const now = w.includes('now'),
          future = w.includes('future');
        return { kind: 'sponsorship', when: now && future ? 'either' : now ? 'now' : future ? 'future' : 'unspecified' };
      },
    },
    {
      need: ['authorized', 'work'],
      where: true,
      allow: words_(ASK + ' authorized legal work us country where job role position located based now employer'),
      result: () => ({ kind: 'authorizedUS' }),
    },
    {
      need: ['relocate'],
      allow: words_(ASK + ' relocate willing open able consider considering interested role position job opportunity need necessary if new location city office we'),
      result: () => ({ kind: 'profile', path: 'preferences.relocate' }),
    },
    {
      need: ['18'],
      allow: words_(ASK + ' 18 at least years year age old older over above confirm can'),
      result: () => ({ kind: 'profile', path: 'misc.over18' }),
    },
    {
      need: ['hear'],
      oneOf: ['how', 'where'],
      allow: words_(ASK + ' how where hear first about us role position job opportunity opening posting listing ad advertisement company our'),
      result: () => ({ kind: 'profile', path: 'misc.howDidYouHear' }),
    },
    { need: ['gender'], allow: words_(ASK + ' ' + PICK + ' ' + DESCRIBE + ' value option response gender identity'), result: () => ({ kind: 'eeo', field: 'gender' }) },
    {
      need: ['hispanic'],
      // "Are you of Hispanic, Latino, or Spanish origin?" (the Census wording).
      allow: words_(ASK + ' ' + PICK + ' ' + DESCRIBE + ' hispanic latino latina latinx spanish origin descent heritage ethnicity race or and'),
      result: () => ({ kind: 'eeo', field: 'hispanicLatino' }),
    },
    {
      need: ['race'],
      allow: words_(ASK + ' ' + PICK + ' ' + DESCRIBE + ' value option response race background origin group category and or ethnicity'),
      result: () => ({ kind: 'eeo', field: 'race' }),
    },
    // Workday's own: "Please select the ethnicity which most accurately
    // describes how you identify yourself." (its choices are the races, with
    // "Hispanic or Latino" among them).
    {
      need: ['ethnicity'],
      allow: words_(ASK + ' ' + PICK + ' ' + DESCRIBE + ' ethnicity ethnic background origin group category'),
      result: () => ({ kind: 'eeo', field: 'race' }),
    },
    {
      need: ['veteran'],
      allow: words_(ASK + ' ' + PICK + ' ' + DESCRIBE + ' veteran protected status military us'),
      result: () => ({ kind: 'eeo', field: 'veteran' }),
    },
    {
      need: ['disability'],
      allow: words_(ASK + ' ' + PICK + ' ' + DESCRIBE + ' disability status person or history had past'),
      result: () => ({ kind: 'eeo', field: 'disability' }),
    },
  ];
  function intentWords(label) {
    const t = key(label)
      .replace(APPLYING_COUNTRY, ' this country ')
      .replace(/\((?:e\.?g\.?|i\.?e\.?|for example|such as|optional|required)[^)]*\)/g, ' ')
      .replace(/\bh[\s-]?1[\s-]?b\b/g, ' h1b ')
      .replace(/\bunited states(?: of america)?\b/g, ' us ')
      .replace(/\blegally able\b/g, ' authorized ')
      .replace(/\b(?:legal )?right to work\b/g, ' authorized work ')
      .replace(/\b(?:find out|come across)\b/g, ' hear ')
      .replace(/\bat any (?:point|time)(?: in time)?\b/g, ' ')
      .replace(/\s+/g, ' ')
      // "now or in the future": one timeframe, not two questions.
      // ("now, or will you in the future,": Flatiron Health's wording.)
      .replace(/\bnow,? \(?or (?:will you |would you |do you )?(?:in the )?(?:near )?(?:future|later)\b\)?/g, ' now future ')
      // "Do you currently require VISA Sponsorship, or might you in the
      // future?" (Pinpoint): the same one timeframe.
      .replace(/,? or (?:might|may|could|will|would) you(?: need(?: it| one)?| require(?: it| one)?)? (?:in the )?(?:near )?(?:future|later)\b/g, ' future ')
      .replace(/\bor (?:older|over|above)\b/g, ' older ')
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    return t ? t.split(' ').map((w) => CONCEPT[w] || w) : [];
  }
  function reworded(label) {
    const w = intentWords(label);
    if (!w.length || w.length > 24) return null;
    for (const intent of INTENTS) {
      if (!intent.need.every((c) => w.includes(c))) continue;
      if (intent.oneOf && !intent.oneOf.some((c) => w.includes(c))) continue;
      if (!w.every((x) => intent.allow.has(x))) continue;
      // Work authorization: only for the US, said outright or as "this
      // country" / "the country where the job is located".
      if (intent.where && !(w.includes('us') || (w.includes('country') && (w.includes('this') || w.includes('located'))))) continue;
      return intent.result(w);
    }
    return null;
  }

  // ─── Education and experience, from the profile only ─────────────────────
  // Standalone questions ("What school do you attend?", "Degree", "GPA"…)
  // answered from the profile's education/experience entries. Nothing in the
  // profile → nothing filled; no level, school or major is ever guessed.
  const eduQuestions = [
    [
      'school',
      /^(?:(?:name of )?(?:your )?(?:school|university|college|institution|educational institution|school or university|university or college|school\/university|college\/university)(?: name)?|(?:what|which) (?:school|university|college|college\/university|university\/college|school\/university) (?:do|did) you (?:attend|go to)|(?:what|which) (?:school|university|college) (?:are you (?:currently )?attending|do you (?:currently )?attend)(?: or (?:did|have) you (?:last|most recently) attend(?:ed)?)?|where (?:do|did) you (?:go to school|study))$/,
    ],
    [
      'highest',
      /^(?:(?:what is your )?highest (?:level of education|education level|level of degree|degree(?: earned| obtained| completed| received)?)(?: (?:completed|attained|achieved|obtained|earned))?|level of education|education level)$/,
    ],
    [
      'degree',
      /^(?:degree|degree type|type of degree|degree level|(?:your |current )?degree(?: program)?|what degree are you (?:pursuing|working towards|currently pursuing)|degree (?:pursuing|obtained|earned|in progress))$/,
    ],
    [
      'field',
      /^(?:major|field of study|area of study|discipline|course of study|program of study|concentration|(?:what is your )?(?:major|field of study)|major\/field of study|field of study\/major|major\(s\))$/,
    ],
    [
      'gpa',
      /^(?:(?:what is your )?(?:cumulative |overall |undergraduate |graduate )?(?:gpa|grade point average)(?: \(.*\))?|overall result \(gpa\))$/,
    ],
    [
      'endDate',
      /^(?:(?:expected |anticipated )?(?:date of )?graduation(?: date| month| year| month\/year| date \(.*\))?|when (?:do|will|did) you graduate|grad(?:uation)? year|class year|expected completion date|graduation date \(actual or expected\)|(?:the |what )?year (?:did )?you (?:last )?graduated?(?: from (?:your )?(?:highest|most recent|latest) degree)?)$/,
    ],
  ];
  const jobQuestions = [
    ['title', /^(?:(?:your )?current (?:job )?title|current position|current role|most recent (?:job )?title|most recent position)$/],
    ['company', /^(?:most recent (?:employer|company))$/],
  ];
  function eduQuestion(label) {
    // Without an instruction after the question ("…attend? Please select
    // 'Other' if not listed", Palantir on Lever).
    label = label.replace(/\?\s+(?:please|if)\b.*$/, '');
    for (const [field, re] of eduQuestions) if (re.test(label)) return { kind: 'education', field };
    for (const [field, re] of jobQuestions) if (re.test(label)) return { kind: 'experience', field };
    return null;
  }

  // Degree levels, read from free text ("B.S.", "BTech", "Master of Science").
  const RANK = { highSchool: 1, associate: 2, bachelor: 3, master: 4, mba: 4, doctorate: 5, md: 5, jd: 5 };
  const ABBR = {
    bachelor: ['bs', 'bsc', 'ba', 'ab', 'sb', 'be', 'beng', 'btech', 'bse', 'bba', 'bfa', 'bcs', 'bscs', 'bsee', 'bcom', 'bca'],
    master: ['ms', 'msc', 'ma', 'sm', 'meng', 'mtech', 'mcs', 'mse', 'mph', 'mfa', 'mas', 'mscs', 'msee', 'mca', 'mim', 'mps'],
    mba: ['mba'],
    doctorate: ['phd', 'dphil', 'edd', 'dsc'],
    md: ['md'],
    jd: ['jd'],
    associate: ['aa', 'as', 'aas'],
  };
  const degreeNorm = (s) =>
    clean(s)
      .toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/'s\b/g, 's')
      .replace(/['.(),\-–—/]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  function degreeLevel(text) {
    const t = degreeNorm(text);
    if (!t) return null;
    const head = t.split(/ (?:in|of|with) | - |,/)[0].replace(/ /g, '');
    for (const [level, list] of Object.entries(ABBR)) if (list.includes(head)) return level;
    if (/\b(?:doctor of medicine)\b/.test(t)) return 'md';
    if (/\bjuris doctor\b/.test(t)) return 'jd';
    if (/\bmaster of business administration\b/.test(t)) return 'mba';
    if (/\b(?:doctor of philosophy|doctorate|doctoral|phd)\b/.test(t)) return 'doctorate';
    if (/\bmasters?\b/.test(t)) return 'master';
    if (/\bbachelors?\b|\bundergraduate degree\b/.test(t)) return 'bachelor';
    if (/\bassociates?\b/.test(t)) return 'associate';
    if (/\bhigh school\b|\bsecondary school\b|\bged\b/.test(t)) return 'highSchool';
    return null;
  }
  // Same degree, other spellings (B.S. ↔ BS ↔ Bachelor of Science).
  const EQUIV = [
    ['B.S.', 'BS', 'B.Sc.', 'BSc', 'Bachelor of Science'],
    ['B.A.', 'BA', 'A.B.', 'Bachelor of Arts'],
    ['B.E.', 'BE', 'B.Eng.', 'BEng', 'Bachelor of Engineering'],
    ['B.Tech', 'B.Tech.', 'BTech', 'Bachelor of Technology'],
    ['M.S.', 'MS', 'M.Sc.', 'MSc', 'Master of Science'],
    ['M.A.', 'MA', 'Master of Arts'],
    ['M.Eng.', 'MEng', 'Master of Engineering'],
    ['M.Tech', 'M.Tech.', 'MTech', 'Master of Technology'],
    ['MBA', 'M.B.A.', 'Master of Business Administration', 'Master of Business Administration (M.B.A.)'],
    ['Ph.D.', 'PhD', 'Ph.D', 'Doctor of Philosophy', 'Doctor of Philosophy (Ph.D.)'],
    ['M.D.', 'MD', 'Doctor of Medicine', 'Doctor of Medicine (M.D.)'],
    ['J.D.', 'JD', 'Juris Doctor', 'Juris Doctor (J.D.)'],
  ];
  // The level in the wordings forms use for it.
  const GENERIC = {
    highSchool: ['High School', 'High School Diploma', 'High School or equivalent', 'High school diploma or GED', 'GED'],
    associate: ["Associate's Degree", "Associate's", 'Associates', 'Associate Degree', 'Associate'],
    bachelor: ["Bachelor's Degree", "Bachelor's", 'Bachelors', 'Bachelor', 'Bachelors Degree', 'Bachelor Degree'],
    master: ["Master's Degree", "Master's", 'Masters', 'Master', 'Masters Degree', 'Master Degree'],
    mba: ['Master of Business Administration (M.B.A.)', 'MBA', "Master's Degree", "Master's", 'Masters'],
    doctorate: ['Doctor of Philosophy (Ph.D.)', 'Doctorate', 'Doctoral Degree', 'Doctorate Degree', 'Ph.D.', 'PhD'],
    md: ['Doctor of Medicine (M.D.)', 'M.D.', 'MD'],
    jd: ['Juris Doctor (J.D.)', 'J.D.', 'JD'],
  };
  function degreeValues(text) {
    const own = clean(text);
    const level = degreeLevel(own);
    const head = own.split(/ (?:in|of) |,| - /i)[0];
    const equiv = EQUIV.find((list) => list.some((v) => degreeNorm(v) === degreeNorm(head) || degreeNorm(v) === degreeNorm(own))) || [];
    const values = tiered([[own], equiv, level ? GENERIC[level] : []], 'degree');
    values.near = { kind: 'degree', text: own, level, other: true };
    return values;
  }

  // Schools and majors: case, accents, "&"/"and", a leading "The", and
  // comma vs " - " don't matter. Nothing else is assumed.
  const nameNorm = (s) =>
    clean(s)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/^the /, '')
      .replace(/[-–—,().\/:']/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const FIELD_ABBR = {
    cs: 'Computer Science',
    'comp sci': 'Computer Science',
    ee: 'Electrical Engineering',
    ece: 'Electrical and Computer Engineering',
    ce: 'Computer Engineering',
    cse: 'Computer Science and Engineering',
    ds: 'Data Science',
    it: 'Information Technology',
    is: 'Information Systems',
    me: 'Mechanical Engineering',
  };
  function fieldValues(text) {
    const own = clean(text);
    const full = FIELD_ABBR[nameNorm(own)];
    const values = tiered([[own], full ? [full] : []], 'name');
    // A list without your field may take the closest one (listPick).
    values.near = { kind: 'field', text: full || own, other: true };
    return values;
  }

  // ─── Lists without your own answer: the closest option ──────────────────
  // Every dropdown, radio group, select and search list on every site goes
  // through listPick: your own answer first; then, for a field of study, the
  // option with at least half of its words (stems alike: "analytics" /
  // "analysis"), then a related field (Computer Science or Computer
  // Engineering for "Data Analytics Engineering"), then one sharing a
  // telling word, then a broader one ("Engineering"); for a degree, the same
  // level in other words ("Graduate", "Undergraduate"); last, "Other".
  // A shared word like "Science" alone never counts ("Political Science" is
  // not "Computer Science").
  const FIELD_STOP = new Set(['of', 'and', 'in', 'the', 'for', 'with', 'a', 'an', 'studies', 'study', 'suggested', 'degree', 'major']);
  const GENERIC_STEMS = new Set(['scien', 'engin', 'techn', 'appli', 'gener', 'syste', 'arts', 'admin', 'manag', 'progr']);
  const fieldWords = (s) =>
    clean(s)
      .toLowerCase()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w && !FIELD_STOP.has(w))
      .map((w) => w.slice(0, 5));
  // Related fields, best stand-ins first, for the families most applicants
  // come from. `is`: a field of the family, by its words.
  const FIELD_FAMILIES = [
    {
      is: /comput|software|\bdata\b|analytic|informatic|information (?:science|system|technolog)|machine learning|artificial intelligence|\bai\b|cyber|\bcs\b|statistic|robotic/,
      prefer: ['Computer Science', 'Computer Engineering', 'Software Engineering', 'Data Science', 'Information Technology', 'Information Systems', 'Computer Information Systems', 'Statistics', 'Mathematics'],
    },
    { is: /electric|electronic|\bee\b|\bece\b/, prefer: ['Electrical Engineering', 'Electronics Engineering', 'Electrical and Computer Engineering', 'Computer Engineering'] },
    { is: /mechanic|aerospace|aeronautic|mechatronic/, prefer: ['Mechanical Engineering', 'Aerospace Engineering', 'Mechatronics'] },
    { is: /business|financ|accounting|econom|marketing|management|commerce/, prefer: ['Business Administration', 'Business', 'Economics', 'Finance', 'Management'] },
    { is: /mathemat|\bmath\b|physics/, prefer: ['Mathematics', 'Applied Mathematics', 'Physics', 'Statistics'] },
  ];
  function fieldFamily(text) {
    const t = clean(text).toLowerCase();
    return FIELD_FAMILIES.find((family) => family.is.test(t)) || null;
  }
  // [index, tier] of the closest option to a field of study: tier 1 most of
  // its words, 2 a related field, 3 a telling word in common, 4 a broader
  // field; [-1, 0] when none.
  function fieldTier(labels, wanted) {
    const want = [...new Set(fieldWords(wanted))];
    if (!want.length) return [-1, 0];
    const scored = labels
      .map((label, i) => {
        const have = new Set(fieldWords(label));
        const shared = want.filter((w) => have.has(w));
        const telling = shared.some((w) => !GENERIC_STEMS.has(w));
        const broader = have.size > 0 && [...have].every((w) => want.includes(w));
        return { i, shared: shared.length, share: shared.length / want.length, extra: have.size - shared.length, telling, broader };
      })
      .filter((x) => x.shared && (x.telling || x.broader));
    const best = (list) => list.sort((a, b) => b.share - a.share || a.extra - b.extra)[0];
    const strong = best(scored.filter((x) => x.share >= 0.5 && x.telling));
    if (strong) return [strong.i, 1];
    // A related field by its usual name ("Computer Science").
    const family = fieldFamily(wanted);
    if (family) {
      const norm = labels.map((l) => nameNorm(clean(l).replace(/\([^)]*\)/g, ' ')));
      for (const name of family.prefer) {
        const i = norm.indexOf(nameNorm(name));
        if (i >= 0) return [i, 2];
      }
    }
    // Weaker: a telling word in common (less than half alike, so only a
    // clear winner), else any field of the family in other words
    // ("Computer and Information Sciences"), else a broader field.
    const weak = scored.filter((x) => x.telling).sort((a, b) => b.share - a.share || a.extra - b.extra);
    if (weak.length && (weak.length === 1 || weak[0].share > weak[1].share || weak[0].extra < weak[1].extra)) return [weak[0].i, 3];
    if (family) {
      const i = labels.findIndex((l) => family.is.test(clean(l).toLowerCase()));
      if (i >= 0) return [i, 3];
    }
    const broad = best(scored.filter((x) => x.broader));
    return broad ? [broad.i, 4] : [-1, 0];
  }
  function closestOption(labels, wanted) {
    return fieldTier(labels, wanted)[0];
  }
  // A degree's level in the list's own words.
  const LEVEL_WORDS = {
    highSchool: /\bhigh school\b|\bsecondary\b|\bged\b/,
    associate: /\bassociate/,
    bachelor: /\bbachelor|\bundergrad|\bbaccalaureate/,
    master: /\bmaster|\bpost ?grad|\bgraduate (?:degree|school|studies)\b|^graduate$/,
    mba: /\bmba\b|\bmaster|\bpost ?grad|^graduate$/,
    doctorate: /\bdoctor(?!.*medicine)|\bph\.? ?d\b|\bdoctoral\b/,
    md: /\bmd\b|doctor of medicine|\bmedical degree/,
    jd: /\bjd\b|juris doctor|\blaw degree/,
  };
  function levelOption(labels, level) {
    if (!level) return -1;
    const norm = labels.map((l) => clean(l).toLowerCase());
    const same = norm.findIndex((l) => degreeLevel(l) === level);
    if (same >= 0) return same;
    const words = LEVEL_WORDS[level];
    return words ? norm.findIndex((l) => words.test(l)) : -1;
  }
  const OTHER_OPTION =
    /^(?:(?:\d+\s*[-–:.)]\s*)?others?|others?\s*[-–(:,]\s*(?:(?:my )?(?:school|university|college|institution|field|major|degree|discipline)(?: of study)? )?(?:is )?not (?:listed|(?:in|on) (?:the|this) list)\)?|other[\s:(,-]+(?:please )?(?:specify|enter|list|type)[^a-z]*\)?|not listed|(?:my )?(?:school|university|college|institution|field|major|degree|discipline)(?: of study)? (?:is )?not (?:listed|(?:in|on) (?:the|this) list)|none of (?:the|these|the above)(?: options)?|none of the above)$/;
  // ─── Schools a list names its own way ──────────────────────────────────
  // "Savitribai Phule Pune University" is "Pune University" on Tempus's
  // Workday. A school's own words (never "University", "College", "of"…):
  // an option whose words are all yours (or yours all its), and the only
  // such option, is the same school. "State" and "Technology" count: Ohio
  // State University isn't Ohio University.
  const SCHOOL_STOP = new Set(['university', 'college', 'institute', 'school', 'of', 'the', 'and', 'at', 'in', 'for', 'campus']);
  function schoolWords(text) {
    return clean(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !SCHOOL_STOP.has(w));
  }
  // Words that say what kind of school it is: they must agree on both sides
  // (Ohio State University isn't Ohio University).
  const SCHOOL_KIND = new Set(['state', 'technology', 'tech', 'technical', 'polytechnic', 'community', 'medical', 'agricultural', 'open', 'national', 'international', 'central', 'engineering', 'law', 'arts', 'art', 'design', 'music', 'business', 'science', 'sciences']);
  function schoolTier(labels, text) {
    const mine = new Set(schoolWords(text));
    if (!mine.size) return [-1, 0];
    const kinds = (w) => [...new Set(w)].filter((x) => SCHOOL_KIND.has(x)).sort().join(' ');
    const mineKind = kinds([...mine]);
    // The same words in any order first, then a list name within yours,
    // then yours within the list's: the first with exactly one option wins.
    for (const within of [
      (w) => w.length === mine.size && w.every((x) => mine.has(x)),
      (w) => w.every((x) => mine.has(x)),
      (w) => [...mine].every((x) => w.includes(x)),
    ]) {
      const hits = labels.map((l, i) => [i, schoolWords(l)]).filter(([, w]) => w.length && kinds(w) === mineKind && within(w));
      if (hits.length === 1) return [hits[0][0], 2];
      if (hits.length > 1) return [-1, 0];
    }
    return [-1, 0];
  }

  // The option to choose for `values` among `labels`: { index, how, tier }.
  // how: 'exact' (your own answer), 'closest' or 'other'; index -1 if none.
  function listPick(labels, values) {
    const exact = pick(labels, values);
    if (exact >= 0) return { index: exact, how: 'exact', tier: 0 };
    const near = values?.near;
    if (!near) return { index: -1, how: '', tier: 0 };
    let index = -1,
      tier = 0;
    if (near.kind === 'field') [index, tier] = fieldTier(labels, near.text);
    else if (near.kind === 'degree') [index, tier] = [levelOption(labels, near.level), 1];
    else if (near.kind === 'school') [index, tier] = schoolTier(labels, near.text);
    if (index >= 0) return { index, how: 'closest', tier };
    if (near.other) {
      const other = labels.findIndex((l) => OTHER_OPTION.test(clean(l).toLowerCase()));
      if (other >= 0) return { index: other, how: 'other', tier: 5 };
    }
    return { index: -1, how: '', tier: 0 };
  }
  // The panel's words for a pick that isn't your own answer.
  function nearNote(values, label, how) {
    const own = clean(values?.near?.text || values?.[0] || '').slice(0, 60);
    return how === 'other'
      ? 'Your “' + own + '” isn’t in the list: chose “' + clean(label).slice(0, 40) + '”, check it'
      : 'The closest option to your “' + own + '”, check it';
  }
  // Searches to try in a type-to-search list, best first: your own names,
  // then for a field of study its first two words and its related fields'
  // usual names (at most five).
  function searchQueries(values) {
    const names = [...new Set([...values].map(clean).filter(Boolean))];
    const out = [...names];
    if (values.near?.kind === 'field') {
      for (const name of names) {
        const words = name.split(/\s+/).filter((w) => !FIELD_STOP.has(w.toLowerCase()));
        if (words.length >= 3) out.push(words.slice(0, 2).join(' '));
      }
      const family = fieldFamily(values.near.text);
      if (family) out.push(...family.prefer.slice(0, 2));
    }
    // A school: its own words one at a time, the last first (the place is
    // usually there: "… Pune University", "… California, Berkeley").
    if (values.near?.kind === 'school') {
      const words = clean(values.near.text)
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !SCHOOL_STOP.has(w.toLowerCase()));
      if (words.length > 1) out.push(...[...words].reverse());
    }
    return [...new Set(out)].slice(0, 5);
  }

  // Months for selects that list "06", "6", "June" or "Jun".
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  function monthNumber(s) {
    const t = clean(s).toLowerCase();
    const n = /^0?(\d{1,2})(?:\s|$|\b)/.exec(t);
    if (n && +n[1] >= 1 && +n[1] <= 12) return String(+n[1]);
    const i = MONTHS.findIndex((m) => t.startsWith(m) || new RegExp(`\\b${m}`).test(t));
    return i >= 0 ? String(i + 1) : '';
  }

  // Values in tiers: the first tier with exactly one matching option wins;
  // a tier matching two or more options stops (ambiguous: leave it empty).
  function tiered(tiers, match) {
    const kept = tiers.map((t) => t.filter((v) => clean(v))).filter((t) => t.length);
    const flat = [...new Set(kept.flat())];
    flat.tiers = kept;
    flat.match = match;
    return flat;
  }
  // Ignore only Workday's US country suffix. Keep other qualifiers and disable prefix matching.
  const eeoChoice = (s) => key(key(s).replace(/\s*\(united states(?: of america)?\)$/, ''));
  const norms = { eeoChoice, degree: degreeNorm, name: nameNorm, month: monthNumber };

  // "2026-05" / "2026" / "2026-05-15", shown the way the control wants it.
  function datePart(value, d) {
    const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(clean(value));
    if (!m) return [];
    const [, y, mo, day] = m;
    const label = key(d.label);
    const ids = [d.automationId, d.boxId].filter(Boolean).join(' ').toLowerCase();
    // `d.datePart`: one box of a date split in three, as the adapter found it.
    const part = d.datePart || (/month/.test(ids) || /^(?:month|start month|end month)$/.test(label) || (/\bmonth\b/.test(label) && !/\byear\b/.test(label))
      ? 'month'
      : /year/.test(ids) || /^(?:year|start year|end year|graduation year|grad year|class year)$/.test(label) || /\byear\b/.test(label) && !/month/.test(label)
        ? 'year'
        : '');
    if (part === 'year') return [y];
    if (part === 'month') return mo ? tiered([[mo]], 'month') : [];
    if (part === 'day') return day ? [day] : [];
    if (d.datePicker || d.type === 'date') return day ? [`${y}-${mo}-${day}`] : [];
    if (d.type === 'month') return mo ? [`${y}-${mo}`] : [];
    if (d.members) {
      // A select of whole dates is rare; only a plain year list fits.
      return [y];
    }
    const ph = clean(d.placeholder).toLowerCase();
    if (/^y{4}$/.test(ph)) return [y];
    if (!mo) return [];
    if (/^mm\s*\/\s*yy$/.test(ph)) return [`${mo}/${y.slice(2)}`];
    if (/^y{4}\s*-\s*mm$/.test(ph)) return [`${y}-${mo}`];
    if (/^mm\s*-\s*y{4}$/.test(ph)) return [`${mo}-${y}`];
    return [`${mo}/${y}`];
  }

  // "2027-01-15" as "15/01/2027" for a box whose placeholder is
  // "dd/mm/yyyy" (or "01/15/2027" for "mm/dd/yyyy"); '' for any other.
  function dateAsShown(value, placeholder) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean(value));
    const ph = /^(dd|mm)\s*([/.-])\s*(dd|mm)\s*\2\s*yyyy$/i.exec(clean(placeholder));
    if (!m || !ph || ph[1].toLowerCase() === ph[3].toLowerCase()) return '';
    const [, y, mo, day] = m;
    return (ph[1].toLowerCase() === 'dd' ? [day, mo, y] : [mo, day, y]).join(ph[2]);
  }
  const dateKey = (s) => {
    const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(clean(s));
    return m ? `${m[1]}-${m[2] || '00'}-${m[3] || '00'}` : '';
  };
  const hasEdu = (e) => e && (clean(e.school) || clean(e.degree) || clean(e.field));
  // The entry still in progress, else the one that ended last (ties: the
  // higher degree, then the first listed).
  function primaryEducation(list) {
    const rank = (e) => RANK[degreeLevel(e.degree)] || 0;
    return (list || [])
      .filter(hasEdu)
      .map((e, i) => ({ e, i, open: !clean(e.endDate) && !!clean(e.startDate), end: dateKey(e.endDate) }))
      .sort((a, b) => (b.open - a.open) || b.end.localeCompare(a.end) || rank(b.e) - rank(a.e) || a.i - b.i)[0]?.e;
  }
  function highestEducation(list) {
    const ranked = (list || []).filter(hasEdu).filter((e) => degreeLevel(e.degree));
    if (!ranked.length) return null;
    const top = Math.max(...ranked.map((e) => RANK[degreeLevel(e.degree)]));
    return primaryEducation(ranked.filter((e) => RANK[degreeLevel(e.degree)] === top));
  }
  function currentJob(list) {
    const jobs = (list || []).filter((j) => j && (clean(j.company) || clean(j.title)));
    const current = jobs.filter((j) => j.current === true);
    const pool = current.length ? current : jobs;
    return [...pool].sort((a, b) => dateKey(b.startDate).localeCompare(dateKey(a.startDate)))[0];
  }
  // "Current company": the job marked current, else the most recent one
  // (like the other experience questions), with a note when that job has
  // already ended, so you can change it if you've moved on.
  function companyNow(profile) {
    const job = currentJob(profile.experience);
    const company = clean(job?.company);
    if (!company) return [];
    const thisMonth = new Date().toISOString().slice(0, 7) + '-00';
    const ended = job.current !== true && clean(job.endDate) && dateKey(job.endDate) < thisMonth;
    const values = [company];
    if (ended) values.note = 'Your most recent job, which has ended: change it if you’ve moved on';
    return values;
  }
  // "Website": your website, else your portfolio, else your GitHub, saying
  // which one was used.
  function websiteLink(profile) {
    const links = profile.links || {};
    for (const [key, note] of [
      ['website', ''],
      ['portfolio', 'Your portfolio link'],
      ['github', 'Your GitHub link'],
    ]) {
      const url = clean(links[key]);
      if (!url) continue;
      const values = [url];
      if (note) values.note = note;
      return values;
    }
    return [];
  }

  function gpaValue(value, d) {
    const v = clean(value);
    const scaled = /^(\d+(?:\.\d+)?)\s*\/\s*\d+(?:\.\d+)?$/.exec(v);
    if (scaled && (d.type === 'number' || /out of|\/|scale/.test(key(d.label)))) return [scaled[1]];
    return v ? [v] : [];
  }

  // The values for one education or experience field.
  function eduValues(field, entry, d) {
    if (!entry) return [];
    const v = entry[field];
    if (field === 'current') return entry.current === true ? ['Checked'] : [];
    if (typeof v !== 'string' || !clean(v)) return [];
    if (field === 'degree') return degreeValues(v);
    if (field === 'company') return tiered([[clean(v)]], 'name');
    if (field === 'school') {
      // A school list without yours may take "Other" (never another school).
      const values = tiered([[clean(v)]], 'name');
      values.near = { kind: 'school', text: clean(v), other: true };
      return values;
    }
    if (field === 'field') return fieldValues(v);
    if (field === 'gpa') return gpaValue(v, d);
    if (field === 'startDate' || field === 'endDate') return datePart(v, d);
    return [clean(v)];
  }
  // Your own answer to a school, degree or field of study (typed on the
  // Queue page, or saved in your answers): shaped like your profile's, so a
  // list without your wording takes its closest option the same way.
  function answerValues(d, answer) {
    const c = classify(d);
    const field = c.kind === 'row' || c.kind === 'education' ? (c.field === 'highest' ? 'degree' : c.field) : '';
    if (['degree', 'school', 'field'].includes(field) && clean(answer)) return eduValues(field, { [field]: clean(answer) }, d);
    // "LinkedIn" is also "Job Board - LinkedIn", as from your profile.
    if (c.path === 'misc.howDidYouHear' && clean(answer)) return loose([clean(answer)]);
    if (c.kind === 'eeo') return tiered([[answer]], 'eeoChoice');
    return [answer];
  }

  // Rows the page filled itself (Workday reads your resume into them, in
  // its own order): each is matched to the profile entry it already holds,
  // by the same company (or school), else the most fields alike; blank rows
  // take the entries left over, in order. `read(d)` is what a box shows.
  // Returns rowElement → entry index, or -1 for a filled row that matches
  // none of yours.
  const ROW_KEY = { education: 'school', experience: 'company' };
  function sameStart(a, b) {
    const x = squashName(a),
      y = squashName(typeof b === 'string' ? b : '');
    return x.length >= 4 && y.length >= 4 && (x.startsWith(y) || y.startsWith(x));
  }
  function matchRows(fields, profile, read) {
    const groups = new Map();
    for (const d of fields) {
      if (!d.row || !d.rowElement || !ROW_KEY[d.row.section]) continue;
      if (!groups.has(d.rowElement)) groups.set(d.rowElement, { section: d.row.section, fields: [] });
      groups.get(d.rowElement).fields.push(d);
    }
    const out = new Map(),
      taken = { education: new Set(), experience: new Set() },
      blank = [];
    for (const [row, g] of groups) {
      const entries = profile?.[g.section] || [];
      const filled = g.fields
        .map((d) => ({ d, shown: clean(read(d)), c: classify(d) }))
        .filter((f) => f.shown && f.c.kind === 'row' && f.c.field !== 'current');
      if (!filled.length) {
        const { number, index } = g.fields[0].row;
        blank.push([row, g.section, number ? number - 1 : index]);
        continue;
      }
      let best = -1,
        bestScore = 0;
      entries.forEach((entry, j) => {
        if (taken[g.section].has(j)) return;
        let score = 0,
          keyAlike = null;
        for (const f of filled) {
          const alike = pick([f.shown], eduValues(f.c.field, entry, f.d)) === 0;
          // The page's own reading may add a place ("Stanley Black & Decker
          // Pune" for "Stanley Black & Decker"): the same name at the start.
          if (f.c.field === ROW_KEY[g.section]) keyAlike = alike || sameStart(f.shown, entry[f.c.field]);
          if (alike) score++;
        }
        // Another company (or school) is another entry, whatever else matches.
        if (keyAlike === false || score <= bestScore) return;
        best = j;
        bestScore = score;
      });
      if (best >= 0) taken[g.section].add(best);
      out.set(row, best);
    }
    const next = { education: 0, experience: 0 };
    for (const [row, section, position] of blank) {
      while (taken[section].has(next[section])) next[section]++;
      const index = position < (profile[section]?.length || 0) && !taken[section].has(position) ? position : next[section];
      taken[section].add(index);
      out.set(row, index);
    }
    return out;
  }

  // ─── Attachments: resume and cover letter uploads ──────────────────────
  // A file input (type 'file') or a drop-only upload zone (type 'drop') is a
  // resume or cover-letter target only when its own label, its id, or (when
  // the label is just an upload prompt) its section heading says so. Every
  // other document (transcript, portfolio, references, …) stays the user's.
  const NOT_RESUME =
    /\b(?:cover(?:ing)? ?letters?|motivation(?:al)? letters?|transcripts?|portfolios?|writing samples?|work samples?|samples?|other|additional|references?|recommendations?|certificat\w*|certs?|photos?|photographs?|pictures?|headshots?|images?|id|identification|passport|licen[cs]es?|supporting)\b/;
  const RESUME_WORD = /(?<![\p{L}\p{N}])(?:r[eé]sum[eé]s?|cvs?|curriculum vitae)(?![\p{L}\p{N}])/u;
  const COVER_WORD = /\bcover(?:ing)? ?letters?\b/;
  const VERB =
    "(?:please )?(?:(?:upload|attach|add|submit|drop|choose|select|include|provide|drag (?:and|&) drop)(?: (?:a|an|your|the|my))?(?: (?:most recent|recent|current|latest|updated|up to date))? )?";
  const DOC = "r[eé]sum[eé]|cv|curriculum vitae";
  const TAIL = '(?: (?:upload|file|document|attachment))?(?: here)?';
  const OTHER_TAIL = '(?: ?(?:\\/|or|and|&) ?other (?:attachments?|documents?|files?))?';
  const RESUME_LABEL = new RegExp(`^${VERB}(?:${DOC})(?: ?(?:\\/|or|and|&) ?(?:${DOC}))?${TAIL}${OTHER_TAIL}$`);
  const COVER_LABEL = new RegExp(`^${VERB}cover(?:ing)? ?letter${TAIL}$`);
  // A sentence that says to upload your resume ("Make completing your job
  // application easier by uploading your resume or CV.", Phenom's upload
  // box): a resume, when nothing else is named (NOT_RESUME is checked first).
  const RESUME_SENTENCE = new RegExp(
    `\\b(?:upload(?:ing)?|attach(?:ing)?|add(?:ing)?|submit(?:ting)?) (?:a |an |your |the |my )?(?:most recent |recent |current |latest |updated )?(?:${DOC})(?: (?:or|and|/) (?:${DOC}))?\\b`
  );
  const PROMPT_WORDS = new Set(
    'attach attached upload browse choose select add drop drag and or & a an your the file files document documents here to click tap no chosen from computer device my this enter manually dropbox google drive'.split(' ')
  );
  function attachmentText(value) {
    return key(value)
      .replace(/[✱*]/g, ' ')
      .replace(/\s*\([^)]*\)/g, ' ')
      .replace(/\s*[-–—|:]\s*(?:required|optional)$/, '')
      .replace(/\s+or\s+(?:click|tap|browse|select|choose|upload)\b.*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  // 'resume', 'coverLetter', 'excluded' (names another document, or both) or ''.
  function labelKind(value) {
    const raw = key(value);
    const n = attachmentText(value);
    if (!n) return '';
    const cover = COVER_WORD.test(raw);
    const resume = RESUME_WORD.test(raw);
    if (cover && resume) return 'excluded';
    if (cover) return NOT_RESUME.test(raw.replace(COVER_WORD, ' ')) ? 'excluded' : COVER_LABEL.test(n) ? 'coverLetter' : '';
    const rawNoOtherTail = resume ? raw.replace(/ ?(?:\/|or|and|&) ?other (?:attachments?|documents?|files?)\b/g, ' ') : raw;
    if (NOT_RESUME.test(rawNoOtherTail)) return 'excluded';
    return resume && (RESUME_LABEL.test(n) || RESUME_SENTENCE.test(n)) ? 'resume' : '';
  }
  // A label that only says how to upload ("Attach", "Choose file", "Drop
  // files here", "Drop or select (.doc / .docx / .pdf)"), naming no document.
  function uploadPrompt(value) {
    return key(value)
      .replace(/\([^)]*\)/g, ' ')
      .replace(/(?:^|[\s,/])\.?(?:pdf|docx?|rtf|txt|odt|pages)\b/g, ' ')
      .replace(/[^a-z&]+/g, ' ')
      .split(' ')
      .filter(Boolean)
      .every((w) => PROMPT_WORDS.has(w));
  }
  function attachmentKind(d, ids) {
    const own = labelKind(d.label);
    if (own === 'excluded') return 'protected';
    const coverId = ids.some((id) => /(?:^| )cover letter(?: |$)/.test(id));
    const resumeId = ids.some((id) => ['systemfield resume', 'resume', 'resumeattachments', 'resumeattachments attachments'].includes(id));
    const idKind = coverId && resumeId ? 'excluded' : coverId ? 'coverLetter' : resumeId ? 'resume' : '';
    if (own) return idKind && idKind !== own ? 'protected' : own;
    if (!uploadPrompt(d.label)) return 'protected';
    const section = labelKind(d.section);
    if (idKind === 'excluded') return 'protected';
    if (idKind) {
      if (['resume', 'coverLetter'].includes(section) && section !== idKind) return 'protected';
      if (section === 'excluded') return 'protected';
      return idKind;
    }
    return ['resume', 'coverLetter'].includes(section) ? section : 'protected';
  }
  // The label to show for an attachment: its section heading when its own
  // label is only an upload prompt and the heading names what it holds (or
  // gives context for an unrecognized upload box on Needs you).
  function attachmentLabel(d) {
    const kind = classify(d).kind;
    if (['resume', 'coverLetter'].includes(kind) && uploadPrompt(d.label) && labelKind(d.section) === kind)
      return clean(d.section);
    if (kind === 'protected' && uploadPrompt(d.label) && clean(d.section))
      return clean(d.section);
    return d.label;
  }
  // Whether a text box asks for the cover letter itself ("Cover Letter",
  // "Paste your cover letter here"), not a question that only mentions one;
  // or says so inside it (Lever's "Add a cover letter or anything else…").
  const coverLetterBox = (d) =>
    d?.type === 'textarea' &&
    (/^(?:add|paste|write|include|enter|type)(?: in)? (?:a|your) cover letter\b/i.test(clean(d.placeholder)) ||
    /^(?:please )?(?:(?:enter|type|paste|write|add|include|provide|attach|upload)(?: in)? )?(?:(?:your|a) )?(?:optional )?cover letter(?: (?:here|below|text|manually))?(?:\s*\((?:optional|required)\))?(?:\s*[*?:.✱])*$/i.test(clean(d.label)));
  // Whether an answer kept for it is a letter of yours, not a word about one:
  // "yes", typed when a form that wanted a letter was stuck, went in as the
  // letter (Tailscale, 2026-12-24). web/src/cover-letter.js has the same rule.
  const readsAsLetter = (text) => {
    const s = clean(text);
    return s.split(' ').length >= 15 || /^(?:dear|to whom|hi|hello)\b.{20,}/i.test(s);
  };
  // Sort key for choosing one attachment target per kind (lower is better):
  // required first, then shown on screen when collected (d.shown, set by the
  // adapter; unknown counts as shown), then document order (d.order).
  function attachmentRank(d) {
    const order = Number.isFinite(d.order) ? Math.min(d.order, 1e8 - 1) : 1e8 - 1;
    return (d.required ? 0 : 2e8) + (d.shown === false ? 1e8 : 0) + order;
  }
  // The best resume and cover-letter target among collected fields, or null.
  function attachmentTargets(fields) {
    const best = { resume: null, coverLetter: null };
    for (const d of fields) {
      const kind = classify(d).kind;
      if (kind in best && (!best[kind] || attachmentRank(d) < attachmentRank(best[kind]))) best[kind] = d;
    }
    return best;
  }

  const PHONE_TYPE = /^(?:phone|telephone|contact number)(?: device| number| line)? type$|^(?:phone )?device type$|^type of (?:phone|telephone|phone number|number)$/;
  // A label whose first line is the question ("Veteran Status") and the
  // rest help text that reads like an agreement ("…by selecting the box"):
  // the first line decides, when it is a question the rules know.
  function classify(d) {
    const whole = classifyLabel(d);
    if (!d.labelLead || !['protected', 'question', 'manual'].includes(whole.kind)) return whole;
    // Without the help text around it (`safetyText`), which is what read as an agreement.
    const lead = classifyLabel({ ...d, label: d.labelLead, labelLead: '', safetyText: '' });
    return ['protected', 'question', 'manual'].includes(lead.kind) ? whole : lead;
  }
  // Race and ethnicity as a group of boxes, named only by its section
  // ("Application questions" on Eightfold): known by its choices.
  const RACE_CHOICE = /american indian|alaska|\basian\b|black|african american|hispanic|latin[oax]|native hawaiian|pacific islander|\bwhite\b|two or more races/i;
  // A link word after a question ("Are you a protected veteran?
  // (definitions)" on SmartRecruiters) is no part of it.
  const LINK_WORDS = /\s*\((?:see )?(?:definitions?|details|more info(?:rmation)?|learn more|click here|read more)\)/gi;
  function classifyLabel(d) {
    const said = clean(d.label).replace(LINK_WORDS, ' ');
    const label = key(said);
    const plain = labelKey(said);
    const ids = [d.automationId, d.name, d.id].filter(Boolean).map(idKey);
    const context = [label, ...ids, d.safetyText, ...(d.options || [])].join(' ');
    if (d.type === 'checkbox' && d.row?.section === 'experience' && CURRENT_JOB.test(label) && !protectedText.test(context))
      return { kind: 'row', field: 'current' };
    if (textConsent(d, context)) return { kind: 'textConsent' };
    // Several boxes asking what your profile answers, with one box for it:
    // "Have you ever been previously employed by Spotify?" No / Yes - Intern /
    // Yes - Full Time (Lever), how you heard of the job (Notion on Ashby).
    // Any other group of boxes stays yours.
    // The disability form (Workday's self-identification: "Please check one
    // of the boxes below:" over "Yes, I have a disability…" / "No, I do not
    // have a disability…" / "I do not want to answer"): your profile's
    // answer. Asked as one group of boxes, or drawn as boxes apart, each
    // labelled with its own choice (`box`: ticked only when it's yours).
    if (['checkbox', ...CHOICE_TYPES].includes(d.type) && (d.options || []).some((o) => DISABILITY_YES.test(o)) && (d.options || []).some((o) => DISABILITY_NO.test(o)))
      return { kind: 'eeo', field: 'disability' };
    if (d.type === 'checkbox' && (d.members?.length || 1) === 1 && !d.row && (DISABILITY_YES.test(clean(d.label)) || DISABILITY_NO.test(clean(d.label))))
      return { kind: 'eeo', field: 'disability', box: true };
    // The date you sign a form on (that page's "Date", "Today's date",
    // "Date signed"): today's.
    if (!d.row && (d.datePart || d.datePicker || d.type === 'date') && SIGNED_DATE.test(plain.replace(/\s*\((?:month|day|year)\)$/, '').replace(/[\s✱*?:.]+$/, '')))
      return { kind: 'today' };
    if (d.type === 'checkbox' && (d.members?.length || 0) > 2 && (d.options || []).filter((o) => RACE_CHOICE.test(o)).length >= 3)
      return { kind: 'eeo', field: 'race' };
    if (d.type === 'checkbox' && (d.members?.length || 0) > 1 && !protectedText.test(context)) {
      const asked = classify({ ...d, type: 'radio' });
      if (asked.kind === 'workedAt' || (asked.kind === 'profile' && asked.path === 'misc.howDidYouHear')) return asked;
    }
    // "Do you hold an AWS certification?" is a question, not an agreement.
    const qualification = qualificationQuestion(d, label, plain);
    if (qualification) return qualification;
    const consent = protectedText.test(context) || /\bshare (?:my|your) (?:resume|contact|personal)/i.test(context);
    // Several boxes asking a question ("Are you interested in full-time,
    // part-time, contract or temporary employment?": Full time / Contract /
    // …): yours to answer, never the AI's, but your own answer to it (given
    // once on the Queue page) ticks its boxes. `group` tells it from an
    // agreement, which only you ever tick.
    if (!consent && d.type === 'checkbox' && (d.members?.length || 0) > 1 && (d.options || []).length > 1)
      return { kind: 'protected', group: true };
    if (consent || ['password', 'checkbox'].includes(d.type)) return { kind: 'protected' };
    if (d.type === 'file' || d.type === 'drop') return { kind: attachmentKind(d, ids) };
    if (d.row) {
      const names = rows[d.row.section];
      if (names) {
        for (const [field, labels] of Object.entries(names)) {
          const list = labels.split('|');
          if (list.includes(label) || list.includes(plain)) return { kind: 'row', field };
        }
        if (START_LABEL.test(label) || START_LABEL.test(plain)) return { kind: 'row', field: 'startDate' };
        if (END_LABEL.test(label) || END_LABEL.test(plain)) return { kind: 'row', field: 'endDate' };
        const boxIds = [d.boxId].filter(Boolean).map(idKey).join(' ');
        if (/^(?:month|year)$/.test(label) || /date section (?:month|year)/.test(ids.join(' '))) {
          const group = [key(d.safetyText || ''), boxIds].join(' ');
          if (/\b(?:start|from)\b/.test(group)) return { kind: 'row', field: 'startDate' };
          if (/\b(?:end|to|graduation|expected|completion)\b/.test(group)) return { kind: 'row', field: 'endDate' };
        }
      }
      return { kind: 'manual' };
    }
    // A list of skills to pick from (Workday's "Type to Add Skills").
    if (/^(?:(?:type )?to add |add |your )?skills$/.test(plain) || /^type to add skills$/.test(label)) return { kind: 'skills' };
    const employer = clean(d.label).replace(/\s+(?:for|by|at|with)\s+[A-Z][\w&.'’-]*(?:\s+[A-Z][\w&.'’-]*){0,3}(?=[\s?*:.]*$)/, '');
    const auth = authQuestion(label) || (employer !== clean(d.label) ? authQuestion(key(employer)) : null);
    if (auth) return auth;
    const meant = d.type !== 'textarea' && d.type !== 'file' && (reworded(label) || (employer !== clean(d.label) ? reworded(key(employer)) : null));
    if (meant) return meant;
    const settled = d.type !== 'textarea' && d.type !== 'file' && settledByProfile(label);
    if (settled) return settled;
    if (sensitive.test(label)) return { kind: 'manual' };
    for (const [field, pattern] of Object.entries(eeoKeys)) {
      if (pattern.test(label)) return { kind: 'eeo', field };
    }
    if (eeoText.test(label) || d.eeo || ids.some((id) => id.startsWith('eeo '))) return { kind: 'manual' };
    const edu = eduQuestion(label) || (plain !== label && eduQuestion(plain));
    if (edu && d.type !== 'file') return edu;
    const years = experienceQuestion(d, label) || (plain !== label && experienceQuestion(d, plain));
    if (years) return years;
    // A county (Workday's "County" box is "regionSubdivision1", which reads
    // as a region, so a state): not in your profile, so it's left for you.
    if (/^(?:county|parish|borough|county or parish)$/.test(plain)) return { kind: 'manual' };
    if (/^how did you (?:first )?hear about,? or where did you (?:first )?(?:find|see|come across),? (?:this|the|our) (?:job|role|position|posting|job posting|opportunity|opening)$/.test(plain) ||
      /^(?:how|where) did you (?:first )?(?:hear|learn|find out) about (?:us|this|the|our|[a-z0-9.&' -]{1,40}$)/.test(label) || /^(?:referral )?source$|^how did you hear$|^(?:source|how you heard)(?: of (?:application|referral))?$/.test(plain))
      return { kind: 'profile', path: 'misc.howDidYouHear' };
    // "Phone Device Type", "Phone Type", "Type of phone": the phone in your
    // profile, as a mobile.
    if (PHONE_TYPE.test(plain) || PHONE_TYPE.test(label.replace(/[\s✱*?:.]+$/, '')))
      return { kind: 'profile', path: 'contact.phoneType' };
    if (label === 'preferred name | what would you like us to call you')
      return { kind: 'profile', path: 'identity.preferredName' };
    if (/^(?:are you|confirm (?:that )?you are|i am) (?:at least |over )?(?:18|eighteen)(?: years(?: of age| old)?)?(?: or older| and older| or over)?$/.test(plain))
      return { kind: 'profile', path: 'misc.over18' };
    if (
      !d.row &&
      ['radio', 'select', 'combo', 'yesno'].includes(d.type) &&
      /^(?:do you (?:currently )?(?:live|reside)|are you (?:currently )?(?:living|residing|located|based)) in (?:the )?united states$/.test(plain || label)
    )
      return { kind: 'livesInUS' };
    if (!d.row && ['text', 'search'].includes(d.type) && /\b(?:what|which) city and state do you (?:currently )?(?:reside|live|reside in|live in)\b/.test(label))
      return { kind: 'profile', path: 'cityState' };
    if (/^(?:are you |would you be )?(?:willing|open|able) to relocate(?: for this (?:role|position|job|opportunity))?$/.test(plain))
      return { kind: 'profile', path: 'preferences.relocate' };
    const office = officeQuestion(d, label);
    if (office) return office;
    const path =
      aliases.get(label) ||
      aliases.get(plain) ||
      (!label && ids.map((id) => aliases.get(id)).find(Boolean)) ||
      (!aliases.has(label) && autocompletePath(d.autocomplete)) ||
      keywordPath(plain) ||
      // Unlabelled-looking fields named for what they hold ("phoneNumber").
      (label.split(' ').length <= 2 && ids.map((id) => aliases.get(id) || keywordPath(id)).find(Boolean));
    // A text area asks an open question, except for a link (Gem's "Github
    // URL" and "Website" are text areas).
    if (path && (d.type !== 'textarea' || /^links\./.test(path))) return { kind: 'profile', path };
    return { kind: label ? 'question' : 'manual' };
  }

  // Fuzzy only across presentation differences. Never drop substantive words,
  // numbers, negations or programming-language punctuation (C, C++, C#).
  function questionKey(text) {
    return clean(text)
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/^please\s+/, '')
      .replace(/^could you (?:please )?(tell|describe|explain|list)\b/, '$1')
      .replace(/^what's\b/, 'what is')
      .replace(/[?.✱\s]+$/g, '');
  }
  // The same question in other words: "Why are you interested in this
  // role?" ≈ "Why are you interested in this position". Words that don't
  // change the question are dropped and plurals folded; every number, negation
  // and symbol-bearing word (7+, C++, C#) must be the same on both sides, and
  // most remaining words must be shared. A different employer or technology
  // named in the question is a different question.
  const STOP = new Set(
    'a an the please kindly your you you\'re yours our us we this that these those of to for in on at by with about and or is are am be been being do does did will would can could should may might shall there here it its any some if as so me my i please tell describe explain share let know briefly'.split(
      ' '
    )
  );
  const NEGATION = /^(?:no|not|never|none|nor|without|except|cannot|can't|don't|doesn't|didn't|won't|wouldn't|isn't|aren't|wasn't|weren't|haven't|hasn't|hadn't|unable|non)$/;
  const FOLD = {
    position: 'role',
    job: 'role',
    opportunity: 'role',
    company: 'org',
    organization: 'org',
    organisation: 'org',
    employer: 'org',
    interested: 'interest',
    interesting: 'interest',
    excites: 'excite',
    excited: 'excite',
    exciting: 'excite',
    motivates: 'motivate',
    motivated: 'motivate',
    applying: 'apply',
    'e-mail': 'email',
    yrs: 'year',
    years: 'year',
    experiences: 'experience',
    // Same meaning, other words.
    reason: 'why',
    reasons: 'why',
    wish: 'want',
    like: 'want',
    desire: 'want',
    hope: 'want',
    compensation: 'salary',
    pay: 'salary',
    wage: 'salary',
    remuneration: 'salary',
    expectation: 'expect',
    expected: 'expect',
    desired: 'expect',
    requirement: 'expect',
    target: 'expect',
    begin: 'start',
    commence: 'start',
    earliest: 'start',
    availability: 'available',
    team: 'org',
    firm: 'org',
    expertise: 'skill',
    proficiency: 'skill',
    proficient: 'skill',
    skilled: 'skill',
    familiarity: 'experience',
    familiar: 'experience',
    background: 'experience',
    biggest: 'greatest',
    largest: 'greatest',
    accomplishment: 'achievement',
    project: 'project',
    relocation: 'relocate',
    relocating: 'relocate',
    move: 'relocate',
    moving: 'relocate',
    passionate: 'interest',
    passion: 'interest',
    drawn: 'interest',
    attract: 'interest',
    attracts: 'interest',
    attracted: 'interest',
    appeal: 'interest',
    appeals: 'interest',
    join: 'work',
    joining: 'work',
    working: 'work',
  };
  // Whole phrases that ask the same thing.
  const PHRASES = [
    [/\bwhat (?:makes|made|draws|drew|brings|brought|attracts|attracted|motivates|motivated|excites) you (?:to|about)\b/g, 'why interest'],
    [/\bwhy (?:do|would) you (?:want|wish|like)(?: to)?\b/g, 'why interest'],
    [/\bwhen (?:can|could|would|will) you (?:be (?:able|available) to )?start\b|\bhow (?:soon|quickly) (?:can|could) you start\b|\b(?:(?:earliest|available|possible|expected|desired|preferred|anticipated) )*start date\b/g, 'start date'],
    [/\bwhat (?:are|is) your (?:salary|compensation|pay)\b/g, 'salary'],
    [/\bnotice period\b/g, 'notice'],
    [/\bhow many years(?: of)?\b/g, 'year'],
  ];
  // A light stem, so "managing", "managed" and "manages" meet at "manag".
  function stem(w) {
    if (w.length < 6 || /[\d+#]/.test(w)) return w;
    return w.replace(/(?:ing|ed|ly|ment|ness|ion|ions)$/, '') || w;
  }
  const FILLER = new Set('really most main primary particular particularly specific specifically briefly short one two few sentence sentences word words have has had like give provide us what role'.split(' '));
  function words(text) {
    let t = questionKey(text);
    for (const [re, to] of PHRASES) t = t.replace(re, to);
    return t
      .replace(/[“”"]/g, '')
      .split(/[^\p{L}\p{N}+#']+/u)
      .map((w) => w.replace(/^'+|'+$/g, ''))
      .filter(Boolean)
      .map((w) => FOLD[w] || (w.length > 4 && /[^s]s$/.test(w) && !/(?:ss|us|is)$/.test(w) ? w.slice(0, -1) : w))
      .map((w) => FOLD[w] || w)
      .map((w) => (NEGATION.test(w) ? w : stem(w)));
  }
  function similar(a, b) {
    const wa = words(a),
      wb = words(b);
    const strict = (list) => list.filter((w) => NEGATION.test(w) || /\d|[+#]/.test(w)).sort().join(' ');
    if (strict(wa) !== strict(wb)) return 0;
    const ca = new Set(wa.filter((w) => !STOP.has(w) && !FILLER.has(w))),
      cb = new Set(wb.filter((w) => !STOP.has(w) && !FILLER.has(w)));
    // Two-word questions ("Desired salary", "When can you start?") must
    // mean exactly the same two things.
    if (ca.size < 3 || cb.size < 3) return ca.size >= 2 && ca.size === cb.size && [...ca].every((w) => cb.has(w)) ? 1 : 0;
    let shared = 0;
    for (const w of ca) if (cb.has(w)) shared++;
    // Each side may add at most one word the other lacks (or two in a long
    // question), and those words must be short connectives, not names.
    const extra = [...ca].filter((w) => !cb.has(w)).concat([...cb].filter((w) => !ca.has(w)));
    const allowed = Math.max(ca.size, cb.size) >= 7 ? 2 : 1;
    if (extra.length > allowed) return 0;
    return shared / (ca.size + cb.size - shared);
  }
  // The same question, or a long one cut short where it was asked (the
  // agent's form gives the first 300 characters of Tempus's two-page
  // acknowledgement): the saved wording is the start of this one.
  function sameQuestion(k, saved) {
    return k === saved || (saved.length >= 150 && k.startsWith(saved));
  }
  // Keep the displayed row number independent of the profile index chosen
  // by matchRows. Preserve the subquestion when a channel limits the label.
  function fieldPrompt(d, limit = 400) {
    const label = [d.row?.name, d.parentQuestion, d.label || d.name || d.automationId].map(clean).filter(Boolean).join(' · ');
    if (label.length <= limit || !label.includes(' · ')) return label.slice(0, limit);
    const end = Math.min(Math.floor(limit / 2), label.length - label.lastIndexOf(' · '));
    return label.slice(0, limit - end - 1) + '…' + label.slice(-end);
  }
  // A saved answer for this question: the same wording first, else the one
  // most similar wording. Answers saved for one company are used only there.
  // exactOnly: the same wording only (a retry of a saved answer), or the
  // start of a long one as it was put to you: asked and saved cut at 300 or
  // 500 characters, it could never equal the whole question again.
  const ASKED_CUT = 295;
  const askedAs = (question, saved) => {
    const k = key(saved);
    return key(question) === k || (clean(saved).length >= ASKED_CUT && k.length >= ASKED_CUT - 20 && key(question).startsWith(k));
  };
  // What you want to earn a year, asked in any words ("What is your desired
  // annual salary?"). Not an hourly rate, total compensation, another
  // currency, your current pay, or a yes-or-no about a posted range.
  function salaryAsk(label) {
    const s = clean(label).toLowerCase();
    return s.length <= 160 &&
      /\b(?:salary|salaries|base pay|pay|compensation)\b/.test(s) &&
      /\b(?:expect\w*|desired?|requirements?|target|looking for|seeking)\b/.test(s) &&
      !/\b(?:hour(?:ly)?|month(?:ly)?|week(?:ly)?|dai?ly|current(?:ly)?|previous|last|align\w*|posted|within|accept\w*|comfortable|total|bonus|equity|ote|commission|currency|euros?|eur|gbp|cad|inr|rate)\b/.test(s) &&
      !/^(?:is|are|do|does|did|can|could|would|will|have|has)\b/.test(s);
  }
  // Your one figure for it: from your profile, else what your answers for any
  // company say when they all name the same number. Two numbers: yours to say.
  function knownSalary(label, profile, answers) {
    if (!salaryAsk(label)) return '';
    const own = clean(profile?.preferences?.salaryExpectation);
    if (own) return own;
    const given = (answers || []).filter((a) => !clean(a.company) && salaryAsk(a.question) && /^[^\d\s]{0,3}\s?\d[\d,. ]*k?(?:\s*(?:usd|dollars?|per year|a year|\/ ?ye?a?r))?\.?$/i.test(clean(a.answer)));
    const amount = (v) => {
      const n = parseFloat(clean(v).replace(/[^\d.]/g, ''));
      return /\dk\b/i.test(clean(v)) ? n * 1000 : n;
    };
    return given.length && new Set(given.map((a) => amount(a.answer))).size === 1 ? clean(given[0].answer) : '';
  }
  // "Do you have a high school diploma or GED?", "Do you have a Bachelor's
  // degree?": "Yes" when a degree in your profile proves it (a finished one;
  // any college for high school). Never "No", and not for a named subject.
  function educationFact(label, profile, now = Date.now()) {
    const m = /^do you (?:have|hold|possess) (?:at least )?(?:an? )?(high school|associate|bachelor|master)(?:['’]?s)?(?: (?:diploma|degree))?(?:,? or (?:an? )?(?:ged|(?:its )?equivalent|higher|above|ged equivalent))*(?:\s*[?*:.✱])*$/i.exec(clean(label));
    if (!m) return '';
    const need = m[1].toLowerCase() === 'high school' ? 0 : RANK[m[1].toLowerCase()];
    const level = (text) => { const l = degreeLevel(text); return l && l !== 'highSchool' ? RANK[l] || 0 : 0; };
    const done = (e) => {
      const at = /(\d{4})(?:-(\d{1,2}))?/.exec(clean(e?.endDate));
      return !!at && Date.UTC(Number(at[1]), at[2] ? Number(at[2]) : 12) <= now;
    };
    return (profile?.education || []).some((e) => level(e?.degree) > 0 && (need === 0 || (done(e) && level(e.degree) >= need))) ? 'Yes' : '';
  }
  function savedAnswer(question, answers, company = '', exactOnly = false) {
    const k = questionKey(question);
    if (!k) return null;
    const companyKey = (name) => clean(name).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const here = companyKey(company);
    // A cover letter is written to one employer: one saved for any company
    // is never sent to another.
    const letter = coverLetterBox({ type: 'textarea', label: question });
    const usable = (answers || []).filter((a) => {
      const only = clean(a.company).toLowerCase();
      return clean(a.answer) && (only ? here && companyKey(only) === here : !letter) && (!letter || readsAsLetter(a.answer));
    });
    // An answer saved for this company outranks a general one.
    const ranked = [...usable].sort((a, b) => Number(!!clean(b.company)) - Number(!!clean(a.company)));
    const decide = (list) => {
      const values = new Set(list.map((a) => clean(a.answer)));
      return values.size === 1 ? values.values().next().value : values.size > 1 ? false : null;
    };
    for (const scoped of [ranked.filter((a) => clean(a.company)), ranked.filter((a) => !clean(a.company))]) {
      const exact = decide(scoped.filter((a) => exactOnly ? askedAs(question, a.question) : sameQuestion(k, questionKey(a.question))));
      if (exact === false) return null;
      if (exact) return exact;
    }
    if (exactOnly) return null;
    let best = 0,
      found = [];
    for (const a of ranked) {
      const s = similar(question, a.question);
      if (s < 0.6) continue;
      if (s > best + 1e-9) {
        best = s;
        found = [a];
      } else if (Math.abs(s - best) < 1e-9) found.push(a);
    }
    return decide(found) || null;
  }

  const visaLabels = {
    citizen: ['US Citizen', 'United States Citizen', 'U.S. Citizen'],
    permanent_resident: ['Permanent Resident', 'Green Card Holder'],
    h1b: ['H-1B', 'H1B'],
    f1_opt: ['F-1 OPT', 'F1 OPT'],
    f1_stem_opt: ['F-1 STEM OPT', 'F1 STEM OPT'],
    f1_cpt: ['F-1 CPT', 'F1 CPT'],
    other: ['Other'],
  };
  // Profile enums map to the usual option wording; pick() still needs exactly one match.
  const workModeLabels = {
    onsite: ['On-site', 'Onsite', 'On site', 'In office', 'In-office', 'In person'],
    hybrid: ['Hybrid'],
    remote: ['Remote', 'Fully remote'],
    any: ['Any', 'No preference', 'Flexible', 'Open to any'],
  };
  const decline = [
    'Decline',
    'Decline to answer',
    'Prefer not to say',
    'Decline to self identify',
    'I do not want to answer',
    "I don't wish to answer",
    'I decline to self-identify for protected veteran status',
    'I decline to self-identify',
    // Rippling and others.
    'Choose not to disclose',
    'I choose not to disclose',
    'Do not wish to identify',
    'I do not wish to identify',
    'I do not wish to self-identify',
    "I don't wish to self-identify",
    'Do not wish to self-identify',
    'Not declared',
    'Prefer not to declare',
    'I prefer not to declare',
    "I don't wish to identify",
    'Do not wish to answer',
    'I do not wish to answer',
    'Prefer not to disclose',
    'I prefer not to disclose',
    // SmartRecruiters and others.
    'Prefer not to answer',
    'I prefer not to answer',
    'Prefer not to respond',
    'I prefer not to respond',
    'Decline to state',
  ];
  const genderLabels = {
    Female: ['Female', 'Woman', 'Female/Woman', 'Woman/Female'],
    Male: ['Male', 'Man', 'Male/Man', 'Man/Male'],
    'Non-binary': ['Non-binary', 'Nonbinary', 'Non binary'],
  };
  const disabilityLabels = {
    Yes: ['Yes', 'Yes, I have a disability (or previously had a disability)', 'Yes, I have a disability, or have had one in the past', 'Yes, I have a disability'],
    No: ['No', 'No, I do not have a disability and have not had one in the past', "No, I don't have a disability", 'No, I do not have a disability'],
  };
  const raceLabels = (race, hispanic) => {
    const own = race ? [race] : [];
    if (race === 'Two or More Races') own.push('Two or more races', 'Multiracial');
    // Rippling spells it "Alaskan".
    if (race === 'American Indian or Alaska Native') own.push('American Indian or Alaskan Native');
    // A race alone does not establish a separate ethnicity answer.
    if (hispanic === 'No') own.push(...own.map((label) => label + ' (Not Hispanic or Latino)'));
    // Forms that fold the Hispanic/Latino question into race.
    return tiered(hispanic === 'Yes' ? [['Hispanic or Latino', 'Hispanic/Latino', 'Hispanic or Latinx'], own] : [own], 'eeoChoice');
  };
  // The profile stores one wording per veteran answer; forms use others
  // (Ashby: "I identify as one or more of the classifications of protected
  // veteran listed above"). pick() still needs exactly one option to match.
  const veteranLabels = {
    'I am not a protected veteran': ['I am not a protected veteran', 'Not a protected veteran', 'I am not a protected veteran as defined above'],
    'I am a protected veteran': [
      'I am a protected veteran',
      'I identify as one or more of the classifications of protected veteran listed above',
      'I identify as one or more of the classifications of protected veteran',
      // Rippling.
      'I identify as one or more of the classifications of a protected veteran',
      'I identify as a protected veteran',
      // Workday.
      'I identify as one or more of the classifications of protected Veterans',
    ],
  };
  function profileValue(profile, path) {
    if (path === 'skillList')
      return profile.skills?.filter((skill) => typeof skill === 'string' && clean(skill)).join(', ');
    if (path === 'fullName') {
      const { firstName, middleName, lastName } = profile.identity || {};
      return firstName && lastName && [firstName, middleName, lastName].filter(Boolean).join(' ');
    }
    if (path === 'cityState') {
      const { city, state } = profile.address || {};
      return city && state ? `${city}, ${state}` : null;
    }
    if (path === 'location' || path === 'fullLocation') {
      const { city, state, country } = profile.address || {};
      if (path === 'fullLocation' && !(city && state && country)) return null;
      return city && [city, state, country].filter(Boolean).join(', ');
    }
    if (path === 'currentCompany') {
      const current = (profile.experience || []).filter((job) => job.current === true);
      return current.length === 1 ? current[0].company : null;
    }
    return path.split('.').reduce((v, k) => v?.[k], profile);
  }
  function sponsorship(when, auth) {
    const now = auth.requiresSponsorshipNow,
      future = auth.requiresSponsorshipFuture;
    if (when === 'now') return now;
    if (when === 'future') return future;
    if (now === true || future === true) return true;
    return now === false && future === false ? false : null;
  }
  // `c`: what the field is (classify), or a field lookup's answer.
  function resolve(d, profile = {}, answers = [], company = '', c = classify(d)) {
    let value;
    switch (c.kind) {
      case 'profile':
        // Phones and countries are worked out from the whole profile.
        if (c.path === 'contact.phone') return phoneValues(profile, d);
        if (c.path === 'contact.phoneType') return phoneTypeValues(profile);
        if (c.path === 'contact.phoneCountryCode') return phoneCodeValues(profile, d);
        if (c.path === 'address.country') return addressCountryValues(profile);
        if (c.path === 'currentCompany') return companyNow(profile);
        if (c.path === 'links.website') return websiteLink(profile);
        if (c.path === 'languages') return languageValues(c, profile, d);
        if (c.path === 'certifications') {
          const list = profile.certifications;
          if (c.mode === 'yesno') {
            const yes = credentialAnswer(c, d.label, profile);
            return yes === null ? [] : [yes ? 'Yes' : 'No'];
          }
          if (!Array.isArray(list)) return [];
          const held = list.map(clean).filter(Boolean);
          return [held.length ? held.join(', ') : 'None'];
        }
        if (c.path === 'preferences.travel') return travelValues(c, profile.preferences);
        if (c.path === 'preferences.noticeWeeks') return noticeValues(c, profile.preferences);
        // "Preferred first name": yours, else your first name (said so),
        // except where it's asked only "if different".
        if (c.path === 'identity.preferredName') {
          const own = clean(profile.identity?.preferredName);
          const yesNo = (d.options || []).filter((o) => /^(?:yes|no)$/i.test(clean(o))).length === 2;
          if (yesNo) return [own && own !== clean(profile.identity?.firstName) ? 'Yes' : 'No'];
          if (own || c.strict) return own ? [own] : [];
          const first = clean(profile.identity?.firstName);
          if (!first) return [];
          const values = [first];
          values.note = 'Your first name (no preferred name in your profile)';
          return values;
        }
        // "What is your location?" over a list of countries (Spotify on
        // Lever): your country.
        if (c.path === 'location' && d.type === 'select' && d.options?.length > 20 && d.options.filter((o) => countryNamed(o)).length > d.options.length / 2) {
          const home = homeCountry(profile);
          if (home && pickCountry(d.options, home) >= 0) return countryChoice(home, home.name);
        }
        // A city, with the whole place behind it (`place`) for a box that
        // searches places: SmartRecruiters' City lists "Boston, MA, US" and
        // "Boston, NY, US", which the city alone can't choose between.
        if (c.path === 'address.city') {
          const city = clean(profile.address?.city);
          if (!city) return [];
          const place = profileValue(profile, 'location');
          return place && place !== city ? Object.defineProperty([city], 'place', { value: place }) : [city];
        }
        value = profileValue(profile, c.path);
        // A date split in three boxes (Rippling's MM / DD / YYYY): this box's part.
        if (c.path === 'preferences.earliestStart' && d.datePart && value) return datePart(value, d);
        // A whole date typed as its placeholder shows it ("dd/mm/yyyy" on BambooHR).
        if (c.path === 'preferences.earliestStart' && value) {
          const typed = dateAsShown(value, d.placeholder);
          if (typed) return [typed];
        }
        // Nothing in the profile: a saved answer to the same question, if any
        // (Address Line 1 you answered on the Queue page, a preference…).
        if (value == null || value === '') value = savedAnswer(d.label, answers, company);
        if (c.path === 'preferences.workMode') return workModeLabels[value] || [];
        // Option lists spell states their own way (a Workday dropdown too,
        // whose options show only once it's open).
        if ((d.members || d.type === 'combo') && typeof value === 'string' && clean(value) && c.path === 'address.state') return stateValues(value);
        // "LinkedIn" is also "Job Board - LinkedIn" or "LinkedIn job posting".
        if (c.path === 'misc.howDidYouHear' && typeof value === 'string' && clean(value)) return loose([clean(value)]);
        break;
      case 'row':
        if (d.row.section === 'education' || d.row.section === 'experience')
          return eduValues(c.field, profile[d.row.section]?.[d.row.index], d);
        value = profile[d.row.section]?.[d.row.index]?.[c.field];
        break;
      case 'education': {
        const list = profile.education;
        const entry = c.field === 'highest' ? highestEducation(list) : primaryEducation(list);
        return eduValues(c.field === 'highest' ? 'degree' : c.field, entry, d);
      }
      case 'experience':
        return eduValues(c.field, currentJob(profile.experience), d);
      case 'authorizedUS':
        value = profile.workAuth?.authorizedUS;
        // Not in your profile: your own saved answer to this question.
        if (value == null || value === '') value = savedAnswer(d.label, answers, company);
        break;
      case 'sponsorship':
        value = sponsorship(c.when, profile.workAuth || {});
        if (value == null || value === '') value = savedAnswer(d.label, answers, company);
        break;
      case 'visa':
        return visaLabels[profile.workAuth?.visaStatus] || [];
      case 'today': {
        // Today's date, the way the box wants it.
        const t = new Date();
        const iso = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
        const note = 'Today’s date, the date you sign this form';
        const out = d.datePart || d.datePicker || d.type === 'date' ? datePart(iso, d) : [dateAsShown(iso, d.placeholder) || iso];
        return out.length ? Object.assign(out, { note }) : out;
      }
      case 'eeo':
        value = profile.eeo?.[c.field];
        // One box of the disability form drawn apart: ticked only when its
        // choice is your answer.
        if (c.box) {
          const yours = value === 'decline' ? decline : disabilityLabels[value] || [];
          return yours.length && pick([clean(d.label)], yours) === 0 ? ['Checked'] : [];
        }
        if (value === 'decline') return ['race', 'gender', 'veteran'].includes(c.field) ? tiered([decline], 'eeoChoice') : decline;
        if (c.field === 'veteran' && veteranLabels[value]) {
          // A Yes/No question ("Are you a protected veteran?"): Yes for a
          // protected veteran; No only when it asks about a protected one.
          const yesNo = value === 'I am a protected veteran' ? 'Yes' : /\bprotected\b/.test(key(d.label)) ? 'No' : '';
          return tiered([yesNo ? [...veteranLabels[value], yesNo] : veteranLabels[value]], 'eeoChoice');
        }
        if (c.field === 'gender' && genderLabels[value]) return tiered([genderLabels[value]], 'eeoChoice');
        if (c.field === 'disability' && disabilityLabels[value]) return disabilityLabels[value];
        if (c.field === 'race' && (value || profile.eeo?.hispanicLatino === 'Yes'))
          return raceLabels(value, profile.eeo?.hispanicLatino);
        break;
      case 'question':
        value = savedAnswer(d.label, otherRole(d.label)
          ? answers.filter((a) => sameQuestion(questionKey(d.label), questionKey(a.question)))
          : answers, company);
        break;
      case 'livesInUS': {
        const home = homeCountry(profile);
        if (!home) return [];
        value = home.iso === 'US';
        break;
      }
      case 'usPerson':
        value = usPerson(profile.workAuth);
        if (value === null) return [];
        break;
      case 'citizenship': {
        if (c.naIfUsPerson && usPerson(profile.workAuth) === true) return ['N/A', 'NA', 'Not applicable'];
        const name =
          clean(profile.workAuth?.citizenship) || (profile.workAuth?.visaStatus === 'citizen' ? 'United States' : '');
        if (!name) return [];
        const target = countryNamed(name);
        return target ? countryChoice(target, target.name) : [name];
      }
      case 'clearance':
        return clearanceValues(c, profile);
      case 'experienceYears':
        return experienceValues(c, d, profile);
      case 'ifDifferent':
        return [];
      case 'sponsorFollowUp': {
        const w = profile.workAuth || {};
        if (typeof w.requiresSponsorshipNow !== 'boolean' && typeof w.requiresSponsorshipFuture !== 'boolean') return [];
        return ['Yes'];
      }
      case 'workedAt': {
        // A direct reply to this employer question outranks an inference
        // from work history. Older agents sent only the first 300 characters.
        const full = questionKey(d.label);
        const legacy = questionKey(clean(d.label).slice(0, 300));
        const direct = (answers || []).filter((a) => questionKey(a.question) === full);
        const reply = savedAnswer(d.label, direct.length ? direct :
          (answers || []).filter((a) => questionKey(a.question) === legacy), company);
        if (reply) return [reply];
        // "us", "this company": the company the application is for.
        const names = c.names.flatMap((n) => (THIS_COMPANY.has(n) ? (clean(company) ? [clean(company).toLowerCase()] : []) : [n]));
        if (!names.length) return [];
        // "worked with X" / "worked in X": only when X is this company.
        if (c.loose && !c.names.some((n) => THIS_COMPANY.has(n)) && !names.some((n) => squashName(n) === squashName(company))) return [];
        value = workedAt(names, profile.experience, { current: !!c.current });
        if (value === null) return [];
        // Yes: said the way the options say it ("Yes, I am a current
        // employee" / "Yes, a former employee"), else a plain Yes.
        if (value && typeof value === 'object') {
          return tiered([
            value.current
              ? ['Yes, I am a current employee', 'Yes, current employee', 'Current employee', 'Yes, currently', 'I currently work here']
              : ['Yes, I am a former employee', 'Yes, former employee', 'Former employee', 'Yes, previously', 'Yes, formerly', 'I have previously worked here'],
            ['Yes'],
          ]);
        }
        // Not working there now (maybe before): a plain No.
        if (value === false && c.current) return ['No'];
        // Options that say it ("I have never worked at Robinhood"), when
        // none is a plain No.
        if (value === false) {
          const n = c.names[0];
          return tiered([
            ['No'],
            ['Never', ...['have never worked', 'have not worked', 'have never been employed'].flatMap((s) => ['at', 'for', 'with', 'by'].flatMap((p) => ['I ' + s + ' ' + p + ' ' + n, 'No, I ' + s + ' ' + p + ' ' + n]))],
          ]);
        }
        break;
      }
      case 'currentEmployer': {
        const employed = currentlyEmployed(profile.experience);
        if (employed === null || (c.mode === 'about' && employed)) return [];
        value = c.mode === 'employed' ? employed : false;
        break;
      }
      // Working in the office: only what the profile settles (officeAnswer).
      case 'office':
        value = officeAnswer(c.scope, profile.preferences);
        if (value === null) return [];
        break;
      // Only your profile's explicit choice, never a saved answer or a guess.
      case 'textConsent': {
        const yes = profile.preferences?.textMessages;
        if (typeof yes !== 'boolean') return [];
        if (d.type === 'checkbox') return yes ? ['Checked'] : [];
        return [...(yes ? TEXT_YES : TEXT_NO)];
      }
      default:
        return [];
    }
    if (typeof value === 'boolean') return [value ? 'Yes' : 'No'];
    return (typeof value === 'number' || typeof value === 'string') && clean(value)
      ? [String(value).trim()]
      : [];
  }
  // Values an option may also contain, whole words, when exactly one does
  // ("LinkedIn" → "Job Board - LinkedIn"). Not enumerable: a plain list still.
  function loose(values) {
    Object.defineProperty(values, 'loose', { value: true });
    return values;
  }
  // A phone's type: the phone in your profile, taken as a mobile (what job
  // applications nearly always mean), and said so.
  function phoneTypeValues(profile) {
    if (!clean(profile.contact?.phone)) return [];
    const values = tiered([
      ['Mobile'],
      ['Cell', 'Cell Phone', 'Cellular', 'Mobile Phone', 'Mobile Number', 'Mobile/Cell', 'Cell/Mobile', 'Mobile / Cell'],
      ['Personal Mobile', 'Personal Cell', 'Personal Cell Phone', 'Home Cellular', 'Cellular Phone'],
    ]);
    values.note = 'Your phone, as a mobile number';
    return values;
  }
  function pick(options, values) {
    // A country (or its calling code) in any of the ways forms list it.
    if (values.country) return pickCountry(options, values.country);
    // Years of experience: the range that holds it.
    if (typeof values.years === 'number') return pickYears(options, values.years);
    const norm = norms[values.match] || key;
    const tiers = values.tiers || [values];
    for (const tier of tiers) {
      const acceptable = new Set(tier.map(norm).filter(Boolean));
      const matches = options.map((label, i) => (acceptable.has(norm(label)) ? i : -1)).filter((i) => i >= 0);
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) return -1;
    }
    // Options that say more than the value: "Yes" → "Yes, I am authorized
    // to work in the US", "No" → "No, I will not require sponsorship". Only
    // plain-text values, only an option that starts with the whole value, and
    // only when exactly one option does.
    if (values.match) return -1;
    for (const tier of tiers) {
      const wanted = tier.map(key).filter((v) => v && v.length <= 40);
      const matches = options
        .map((label, i) => {
          const o = key(label);
          // "Yes, but only for 12 months" is a different answer from "Yes".
          return wanted.some((v) => {
            const rest = o.slice(v.length);
            return (
              o.length > v.length &&
              o.startsWith(v) &&
              /^[\s,.;:(—–-]/.test(rest) &&
              !/\b(?:but|only|except|unless|however|although|though|limited|partial(?:ly)?|conditional(?:ly)?|with|after|until|pending|some|temporar\w*|depending|maybe|possibly|\d+)\b/.test(rest)
            );
          })
            ? i
            : -1;
        })
        .filter((i) => i >= 0);
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) return -1;
    }
    if (values.loose)
      for (const tier of tiers) {
        const wanted = tier.map(key).filter((v) => v.length >= 3);
        const matches = options
          .map((label, i) => (wanted.some((v) => (' ' + key(label).replace(/[^a-z0-9]+/g, ' ') + ' ').includes(' ' + v.replace(/[^a-z0-9]+/g, ' ') + ' ')) ? i : -1))
          .filter((i) => i >= 0);
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) return -1;
      }
    return -1;
  }
  // Location search boxes list places as "City, State, Country". The profile
  // may say "CA" or "USA"; every part the profile gives must appear, and the
  // city must be the first part, so "San Francisco Bay Area" never matches.
  const usStates = {
    al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado',
    ct: 'connecticut', de: 'delaware', dc: 'district of columbia', fl: 'florida', ga: 'georgia',
    hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky',
    la: 'louisiana', me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota',
    ms: 'mississippi', mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire',
    nj: 'new jersey', nm: 'new mexico', ny: 'new york', nc: 'north carolina', nd: 'north dakota',
    oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode island',
    sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont',
    va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming',
  };
  const titleCase = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  function stateValues(value) {
    const v = clean(value);
    const k = v.toLowerCase();
    const full = Object.hasOwn(usStates, k) ? usStates[k] : null;
    const abbr = Object.keys(usStates).find((a) => usStates[a] === k);
    return tiered([[v], full ? [titleCase(full)] : abbr ? [abbr.toUpperCase()] : []]);
  }
  // ─── Countries and phone numbers ─────────────────────────────────────────
  // ISO 3166 code, name, ISO alpha-3, calling code, other names. Forms list
  // countries as "United States +1", "USA (+1)", "🇺🇸 +1", "+1" or "US".
  const COUNTRY_TABLE = `US|United States|USA|1|United States of America;America;U.S.;U.S.A.;US of America
CA|Canada|CAN|1
GB|United Kingdom|GBR|44|UK;U.K.;Great Britain;Britain;England;Scotland;Wales;Northern Ireland;United Kingdom of Great Britain and Northern Ireland
AF|Afghanistan|AFG|93
AL|Albania|ALB|355
DZ|Algeria|DZA|213
AS|American Samoa|ASM|1
AD|Andorra|AND|376
AO|Angola|AGO|244
AI|Anguilla|AIA|1
AG|Antigua and Barbuda|ATG|1
AR|Argentina|ARG|54
AM|Armenia|ARM|374
AW|Aruba|ABW|297
AU|Australia|AUS|61
AT|Austria|AUT|43
AZ|Azerbaijan|AZE|994
BS|Bahamas|BHS|1
BH|Bahrain|BHR|973
BD|Bangladesh|BGD|880
BB|Barbados|BRB|1
BY|Belarus|BLR|375
BE|Belgium|BEL|32
BZ|Belize|BLZ|501
BJ|Benin|BEN|229
BM|Bermuda|BMU|1
BT|Bhutan|BTN|975
BO|Bolivia|BOL|591|Plurinational State of Bolivia
BA|Bosnia and Herzegovina|BIH|387|Bosnia
BW|Botswana|BWA|267
BR|Brazil|BRA|55|Brasil
IO|British Indian Ocean Territory|IOT|246
VG|British Virgin Islands|VGB|1|Virgin Islands, British
BN|Brunei|BRN|673|Brunei Darussalam
BG|Bulgaria|BGR|359
BF|Burkina Faso|BFA|226
BI|Burundi|BDI|257
KH|Cambodia|KHM|855
CM|Cameroon|CMR|237
CV|Cape Verde|CPV|238|Cabo Verde
BQ|Caribbean Netherlands|BES|599|Bonaire, Sint Eustatius and Saba
KY|Cayman Islands|CYM|1
CF|Central African Republic|CAF|236
TD|Chad|TCD|235
CL|Chile|CHL|56
CN|China|CHN|86|People's Republic of China;PRC;Mainland China;China (Mainland)
CX|Christmas Island|CXR|61
CC|Cocos (Keeling) Islands|CCK|61|Cocos Islands
CO|Colombia|COL|57
KM|Comoros|COM|269
CG|Congo|COG|242|Republic of the Congo;Congo-Brazzaville;Congo (Republic)
CD|Democratic Republic of the Congo|COD|243|DR Congo;DRC;Congo-Kinshasa;Congo (DRC);Congo, Democratic Republic of the
CK|Cook Islands|COK|682
CR|Costa Rica|CRI|506
CI|Côte d'Ivoire|CIV|225|Ivory Coast;Cote d'Ivoire
HR|Croatia|HRV|385
CU|Cuba|CUB|53
CW|Curaçao|CUW|599
CY|Cyprus|CYP|357
CZ|Czech Republic|CZE|420|Czechia
DK|Denmark|DNK|45
DJ|Djibouti|DJI|253
DM|Dominica|DMA|1
DO|Dominican Republic|DOM|1
EC|Ecuador|ECU|593
EG|Egypt|EGY|20
SV|El Salvador|SLV|503
GQ|Equatorial Guinea|GNQ|240
ER|Eritrea|ERI|291
EE|Estonia|EST|372
SZ|Eswatini|SWZ|268|Swaziland
ET|Ethiopia|ETH|251
FK|Falkland Islands|FLK|500|Falkland Islands (Malvinas)
FO|Faroe Islands|FRO|298
FJ|Fiji|FJI|679
FI|Finland|FIN|358
AX|Åland Islands|ALA|358|Aland Islands
FR|France|FRA|33
GF|French Guiana|GUF|594
PF|French Polynesia|PYF|689
GA|Gabon|GAB|241
GM|Gambia|GMB|220|The Gambia
GE|Georgia|GEO|995
DE|Germany|DEU|49|Deutschland
GH|Ghana|GHA|233
GI|Gibraltar|GIB|350
GR|Greece|GRC|30
GL|Greenland|GRL|299
GD|Grenada|GRD|1
GP|Guadeloupe|GLP|590
GU|Guam|GUM|1
GT|Guatemala|GTM|502
GG|Guernsey|GGY|44
GN|Guinea|GIN|224
GW|Guinea-Bissau|GNB|245
GY|Guyana|GUY|592
HT|Haiti|HTI|509
HN|Honduras|HND|504
HK|Hong Kong|HKG|852|Hong Kong SAR;Hong Kong SAR China;Hong Kong, China
HU|Hungary|HUN|36
IS|Iceland|ISL|354
IN|India|IND|91|Bharat
ID|Indonesia|IDN|62
IR|Iran|IRN|98|Islamic Republic of Iran;Iran, Islamic Republic of
IQ|Iraq|IRQ|964
IE|Ireland|IRL|353|Republic of Ireland
IM|Isle of Man|IMN|44
IL|Israel|ISR|972
IT|Italy|ITA|39|Italia
JM|Jamaica|JAM|1
JP|Japan|JPN|81
JE|Jersey|JEY|44
JO|Jordan|JOR|962
RU|Russia|RUS|7|Russian Federation
KZ|Kazakhstan|KAZ|7
KE|Kenya|KEN|254
KI|Kiribati|KIR|686
XK|Kosovo|XKX|383
KW|Kuwait|KWT|965
KG|Kyrgyzstan|KGZ|996
LA|Laos|LAO|856|Lao People's Democratic Republic;Lao PDR
LV|Latvia|LVA|371
LB|Lebanon|LBN|961
LS|Lesotho|LSO|266
LR|Liberia|LBR|231
LY|Libya|LBY|218
LI|Liechtenstein|LIE|423
LT|Lithuania|LTU|370
LU|Luxembourg|LUX|352
MO|Macao|MAC|853|Macau;Macao SAR;Macao SAR China;Macau SAR
MG|Madagascar|MDG|261
MW|Malawi|MWI|265
MY|Malaysia|MYS|60
MV|Maldives|MDV|960
ML|Mali|MLI|223
MT|Malta|MLT|356
MH|Marshall Islands|MHL|692
MQ|Martinique|MTQ|596
MR|Mauritania|MRT|222
MU|Mauritius|MUS|230
YT|Mayotte|MYT|262
MX|Mexico|MEX|52|México
FM|Micronesia|FSM|691|Federated States of Micronesia
MD|Moldova|MDA|373|Republic of Moldova
MC|Monaco|MCO|377
MN|Mongolia|MNG|976
ME|Montenegro|MNE|382
MS|Montserrat|MSR|1
MA|Morocco|MAR|212
EH|Western Sahara|ESH|212
MZ|Mozambique|MOZ|258
MM|Myanmar|MMR|95|Burma;Myanmar (Burma)
NA|Namibia|NAM|264
NR|Nauru|NRU|674
NP|Nepal|NPL|977
NL|Netherlands|NLD|31|Holland;The Netherlands;Nederland
NC|New Caledonia|NCL|687
NZ|New Zealand|NZL|64
NI|Nicaragua|NIC|505
NE|Niger|NER|227
NG|Nigeria|NGA|234
NU|Niue|NIU|683
NF|Norfolk Island|NFK|672
KP|North Korea|PRK|850|Democratic People's Republic of Korea;Korea, Democratic People's Republic of;Korea (North);DPRK
MK|North Macedonia|MKD|389|Macedonia;Republic of North Macedonia
MP|Northern Mariana Islands|MNP|1
NO|Norway|NOR|47
SJ|Svalbard and Jan Mayen|SJM|47
OM|Oman|OMN|968
PK|Pakistan|PAK|92
PW|Palau|PLW|680
PS|Palestine|PSE|970|Palestinian Territories;State of Palestine;Palestinian Territory
PA|Panama|PAN|507
PG|Papua New Guinea|PNG|675
PY|Paraguay|PRY|595
PE|Peru|PER|51
PH|Philippines|PHL|63
PL|Poland|POL|48
PT|Portugal|PRT|351
PR|Puerto Rico|PRI|1
QA|Qatar|QAT|974
RE|Réunion|REU|262|Reunion
RO|Romania|ROU|40
RW|Rwanda|RWA|250
BL|Saint Barthélemy|BLM|590|St. Barthélemy;Saint Barthelemy
SH|Saint Helena|SHN|290|St. Helena
KN|Saint Kitts and Nevis|KNA|1|St. Kitts and Nevis;St Kitts and Nevis
LC|Saint Lucia|LCA|1|St. Lucia;St Lucia
MF|Saint Martin|MAF|590|St. Martin
PM|Saint Pierre and Miquelon|SPM|508|St. Pierre and Miquelon
VC|Saint Vincent and the Grenadines|VCT|1|St. Vincent and the Grenadines;St Vincent and the Grenadines;St. Vincent & Grenadines
WS|Samoa|WSM|685
SM|San Marino|SMR|378
ST|São Tomé and Príncipe|STP|239|Sao Tome and Principe
SA|Saudi Arabia|SAU|966|Kingdom of Saudi Arabia;KSA
SN|Senegal|SEN|221
RS|Serbia|SRB|381
SC|Seychelles|SYC|248
SL|Sierra Leone|SLE|232
SG|Singapore|SGP|65
SX|Sint Maarten|SXM|1
SK|Slovakia|SVK|421|Slovak Republic
SI|Slovenia|SVN|386
SB|Solomon Islands|SLB|677
SO|Somalia|SOM|252
ZA|South Africa|ZAF|27
KR|South Korea|KOR|82|Korea;Republic of Korea;Korea, Republic of;Korea (South);Korea South
SS|South Sudan|SSD|211
ES|Spain|ESP|34|España
LK|Sri Lanka|LKA|94
SD|Sudan|SDN|249
SR|Suriname|SUR|597
SE|Sweden|SWE|46
CH|Switzerland|CHE|41
SY|Syria|SYR|963|Syrian Arab Republic
TW|Taiwan|TWN|886|Taiwan, Province of China;Republic of China
TJ|Tajikistan|TJK|992
TZ|Tanzania|TZA|255|United Republic of Tanzania;Tanzania, United Republic of
TH|Thailand|THA|66
TL|Timor-Leste|TLS|670|East Timor
TG|Togo|TGO|228
TK|Tokelau|TKL|690
TO|Tonga|TON|676
TT|Trinidad and Tobago|TTO|1|Trinidad & Tobago
TN|Tunisia|TUN|216
TR|Turkey|TUR|90|Türkiye;Turkiye
TM|Turkmenistan|TKM|993
TC|Turks and Caicos Islands|TCA|1|Turks & Caicos Islands
TV|Tuvalu|TUV|688
VI|U.S. Virgin Islands|VIR|1|US Virgin Islands;Virgin Islands, U.S.;United States Virgin Islands
UG|Uganda|UGA|256
UA|Ukraine|UKR|380
AE|United Arab Emirates|ARE|971|UAE;U.A.E.
UY|Uruguay|URY|598
UZ|Uzbekistan|UZB|998
VU|Vanuatu|VUT|678
VA|Vatican City|VAT|39|Holy See;Holy See (Vatican City State)
VE|Venezuela|VEN|58|Bolivarian Republic of Venezuela
VN|Vietnam|VNM|84|Viet Nam
WF|Wallis and Futuna|WLF|681
YE|Yemen|YEM|967
ZM|Zambia|ZMB|260
ZW|Zimbabwe|ZWE|263`;
  const countryKey = (s) =>
    clean(s)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[.’'`]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/^the /, '');
  const COUNTRIES = [];
  const countryByName = new Map();
  const countryByIso = new Map();
  const dialCodes = new Set();
  for (const line of COUNTRY_TABLE.split('\n')) {
    const [iso, name, iso3, dial, other = ''] = line.split('|');
    const c = { iso, name, iso3, dial };
    COUNTRIES.push(c);
    countryByIso.set(iso, c);
    dialCodes.add(dial);
    for (const n of [name, iso, iso3, ...other.split(';')].filter(Boolean)) {
      const k = countryKey(n);
      if (k && !countryByName.has(k)) countryByName.set(k, c);
    }
  }
  // A calling code shared by several countries means its main one (+1 the US).
  const MAIN_DIAL = { 1: 'US', 7: 'RU', 39: 'IT', 44: 'GB', 47: 'NO', 61: 'AU', 212: 'MA', 262: 'RE', 358: 'FI', 590: 'GP', 599: 'CW' };
  const byDial = (dial) => countryByIso.get(MAIN_DIAL[dial]) || COUNTRIES.find((c) => c.dial === dial) || null;
  // "United States", "USA", "US", "🇺🇸", "United States (US)".
  function countryNamed(text) {
    const parts = countryParts(text);
    return parts.dials.length ? null : parts.country;
  }
  // What an option (or a value) says: the country it names, if exactly one,
  // whether it names something else, and the calling codes in it.
  function countryParts(text) {
    let s = clean(text);
    const flags = [...s.matchAll(/([\u{1F1E6}-\u{1F1FF}])([\u{1F1E6}-\u{1F1FF}])/gu)].map((m) =>
      String.fromCharCode(m[1].codePointAt(0) - 0x1f1e6 + 65, m[2].codePointAt(0) - 0x1f1e6 + 65)
    );
    s = s.replace(/[\u{1F1E6}-\u{1F1FF}]/gu, ' ');
    const dials = [];
    // "+1", "(+44)", "+1 684", "(1)", "001", or an option that is only "1".
    s = s.replace(/\(\s*\+?\s*(\d{1,4})(?:[\s-](\d{3}))?\s*\)|(?:\+|\b00)\s*(\d{1,4})(?:[\s-](\d{3})\b)?/g, (_, a, b, c, e) => {
      dials.push((a || c) + (b || e || ''));
      return ' | ';
    });
    if (/^\s*\d{1,4}\s*$/.test(s) && !dials.length) {
      dials.push(s.trim());
      s = '';
    }
    const whole = countryKey(s.replace(/^[\s|:–—-]+|[\s|:–—-]+$/g, ''));
    let names = [];
    if (whole) {
      const one = countryByName.get(whole);
      names = one ? [one] : s.split(/\s+[|–—-]\s+|[()|\/]|\s+-|-\s+/).map(countryKey).filter(Boolean).map((k) => countryByName.get(k) || false);
    }
    const isos = new Set([...flags, ...names.filter(Boolean).map((c) => c.iso)]);
    const other = names.includes(false) || isos.size > 1;
    const country = !other && isos.size === 1 ? countryByIso.get([...isos][0]) || null : null;
    return { country, other: other || (isos.size === 1 && !country), dials };
  }
  // 2: names the country (with no other calling code); 1: only its calling
  // code; 0: anything else.
  function countryScore(option, target) {
    const p = countryParts(option);
    if (p.other || p.dials.some((d) => d !== target.dial)) return 0;
    if (p.country) return p.country.iso === target.iso ? 2 : 0;
    return p.dials.length ? 1 : 0;
  }
  // The option for a country: one that names it; else the one option that is
  // its calling code alone (two "+1" options could be the US or Canada).
  function pickCountry(options, target) {
    const scores = options.map((o) => countryScore(o, target));
    const named = scores.indexOf(2);
    if (named >= 0) return named;
    const bare = scores.map((s, i) => (s === 1 ? i : -1)).filter((i) => i >= 0);
    return bare.length === 1 ? bare[0] : -1;
  }
  // Values for a country control: the text to type first, and the country
  // itself for option lists (pick() matches every spelling of it).
  function countryChoice(target, first) {
    // Kept off the list itself, so the values still compare as plain text.
    return Object.defineProperties([first || target.name], {
      country: { value: target },
      query: { value: target.name },
    });
  }
  // The profile's country: what it says, else the US when the state is one.
  function homeCountry(profile) {
    const said = clean(profile.address?.country);
    if (said) return countryNamed(said);
    const state = key(profile.address?.state);
    return state && (Object.hasOwn(usStates, state) || Object.values(usStates).includes(state)) ? countryByIso.get('US') : null;
  }
  // The profile's phone as a calling code, the country it belongs to and the
  // national number, however it was typed: "+1 (617) 555-0100", "6175550100",
  // "+91 98765 43210" with or without a separate country code.
  function phoneParts(profile) {
    const raw = clean(profile.contact?.phone);
    const given = clean(profile.contact?.phoneCountryCode);
    const home = homeCountry(profile);
    const g = given ? countryParts(given) : { country: null, dials: [] };
    let dial = g.dials[0] || g.country?.dial || '';
    let national = raw;
    const intl = /^(?:\+|00)/.test(raw.replace(/^[\s(]+/, ''));
    if (intl) {
      const digits = raw.replace(/\D/g, '').replace(/^00/, '');
      const code = dial && digits.startsWith(dial) ? dial : ['4', '3', '2', '1'].map((n) => digits.slice(0, +n)).find((p) => dialCodes.has(p));
      if (code) {
        dial ||= code;
        const prefix = new RegExp('^[\\s(]*(?:\\+|00)\\s*' + code.split('').join('[\\s.-]?') + '\\)?');
        national = raw.replace(prefix, '');
      } else national = raw.replace(/^[\s(]*(?:\+|00)/, '');
    }
    national = national.replace(/^[\s.)-]+/, '').replace(/^\(0\)\s*/, '').trim();
    let nationalDigits = national.replace(/\D/g, '');
    if (!intl && nationalDigits.length === 11 && nationalDigits[0] === '1' && (dial === '1' || (!dial && (!home || home.dial === '1')))) {
      dial = '1';
      national = national.replace(/^1[\s.-]?/, '').trim();
      nationalDigits = nationalDigits.slice(1);
    }
    if (!dial && raw) dial = home?.dial || (nationalDigits.length === 10 ? '1' : '');
    const country = g.country && g.country.dial === dial ? g.country : home && home.dial === dial ? home : dial ? byDial(dial) : null;
    return { raw, dial, country, national, nationalDigits };
  }
  const digitsOf = (s) => String(s || '').replace(/\D/g, '');
  // The phone the way this field wants it: the national number next to a
  // separate country code (d.phoneSplit, set by the adapter), else US numbers
  // as typed and others with their "+code". A field too short for that, or
  // whose pattern refuses it, gets the digits alone.
  function phoneValues(profile, d) {
    const p = phoneParts(profile);
    if (!p.raw) return [];
    const full = p.dial ? `+${p.dial} ${p.national}` : p.raw;
    const wantsCode = /\b(?:country|area) code\b|\binternational\b|\+/.test(key(d.label) + ' ' + key(d.placeholder));
    const first = d.phoneSplit || d.autocomplete === 'tel-national' ? p.national : wantsCode || (p.dial && p.dial !== '1') ? full : p.national;
    const n = p.nationalDigits;
    const us = p.dial === '1' && n.length === 10 ? [`${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6)}`, `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`] : [];
    const candidates = [first, digitsOf(first), p.national, n, ...us, full, p.dial ? '+' + p.dial + n : ''].filter(Boolean);
    const max = Number(d.maxLength) > 0 ? Number(d.maxLength) : Infinity;
    let pattern = null;
    try {
      pattern = d.pattern ? new RegExp('^(?:' + d.pattern + ')$', 'u') : null;
    } catch {}
    const value = candidates.find((v) => v.length <= max && (!pattern || pattern.test(v))) || (max === Infinity ? first : '');
    if (!value) return [];
    return Object.defineProperty([value], 'phone', { value: p });
  }
  // The profile's country, typed as it is there; option lists take any
  // spelling of it.
  function addressCountryValues(profile) {
    const said = clean(profile.address?.country);
    const home = homeCountry(profile);
    return home ? countryChoice(home, said || home.name) : said ? [said] : [];
  }
  // The phone's calling code, for a code field, select or country picker.
  function phoneCodeValues(profile, d) {
    const p = phoneParts(profile);
    if (!p.dial) return [];
    const target = p.country || { iso: '', name: '', dial: p.dial };
    const max = Number(d.maxLength) > 0 ? Number(d.maxLength) : Infinity;
    const text = !d.members && d.type !== 'combo' && (/^\d{1,4}$/.test(clean(d.placeholder)) || p.dial.length + 1 > max) ? p.dial : `+${p.dial}`;
    return target.iso ? countryChoice(target, text) : [text];
  }
  const placePart = (part) => {
    const k = key(part)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/^united states of america$/, 'united states')
      .replace(/^us$/, 'united states');
    return Object.hasOwn(usStates, k) ? usStates[k] : k;
  };
  const placeParts = (value) => clean(value)
    .replace(/,\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?(?=,|$)/i, ', $1')
    .split(',').map(placePart).filter(Boolean);
  function placeQuery(value) {
    return placeParts(value).length ? clean(value).split(',')[0].trim() : '';
  }
  function pickPlace(options, value) {
    const want = placeParts(value);
    if (!want.length) return -1;
    const matches = options
      .map((option, i) => {
        const have = placeParts(option);
        if (have[0] !== want[0]) return -1;
        const state = want[1];
        // US city menus often omit the country. Require a matching state,
        // and never accept an explicitly different country or state.
        if (Object.values(usStates).includes(state) &&
            (want.length === 2 || (want.length === 3 && want[2] === 'united states'))) {
          const parts = have.slice(1).filter((p) => !p.endsWith(' county'));
          return parts[0] === state && (parts.length === 1 ||
            (parts.length === 2 && parts[1] === 'united states')) ? i : -1;
        }
        return want.slice(1).every((w) => have.slice(1).includes(w)) ? i : -1;
      })
      .filter((i) => i >= 0);
    return matches.length === 1 ? matches[0] : -1;
  }
  // Date pickers that take typed text (react-datepicker) read US order.
  function usDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean(iso));
    return m ? `${m[2]}/${m[3]}/${m[1]}` : '';
  }
  function rankResumes(resumes, title, page, preferred) {
    const words = (value) =>
      ' ' +
      clean(value)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
        .trim() +
      ' ';
    const heading = words(title),
      body = words(page);
    const synonyms = {
      swe: ['software engineer', 'software engineering'],
      ml: ['machine learning'],
      ai: ['artificial intelligence'],
    };
    const score = (r) =>
      (r.tags || []).filter(clean).reduce((sum, tag) => {
        const k = clean(tag).toLowerCase();
        const terms = [tag, ...(Object.hasOwn(synonyms, k) ? synonyms[k] : [])].map(words);
        return (
          sum + (terms.some((t) => heading.includes(t)) ? 4 : terms.some((t) => body.includes(t)) ? 1 : 0)
        );
      }, 0);
    return [...resumes].sort(
      (a, b) =>
        score(b) - score(a) ||
        Number(b.id === preferred) - Number(a.id === preferred) ||
        Number(!!b.isDefault) - Number(!!a.isDefault)
    );
  }

  // ─── Questions an AI may draft (autofill.js, /api/autofill/draft) ───────
  // Free-text questions only: a text area, or a one-line box that asks
  // something open ("Why…", "Describe…", "Tell us…"). Never a question only
  // you can answer: work authorization, sponsorship, EEO, pay, dates,
  // logistics, qualifications or contact details. The portal refuses the
  // same questions itself (crates/accounts/src/drafting.rs), whatever this
  // sends.
  const NOT_DRAFTED = new RegExp(
    [
      'sponsor|\\bvisas?\\b|immigra|authori[sz]|eligib|citizen|clearance',
      'gender|\\bsex\\b|pronoun|\\brac(?:e|ial)\\b|ethnic|hispanic|latin[oax]|veteran|military|disab',
      'sexual orientation|criminal|convict|felony|salary|compensation|\\bpay\\b|date of birth|\\bage\\b|social security',
      'relocat|start date|joining date|join date|date of joining|when can you start|availab|notice period|graduation date|expected graduation|\\bgpa\\b',
      'how did you (?:hear|find|learn)|where did you (?:hear|find|learn)|\\breferr(?:al|ed|er)',
      'signature|certify|attest|i agree|consent|acknowledg|background check|drug test|non-?compete',
      '\\brelatives?\\b|years of (?:relevant |professional |work )?experience',
      'do you have (?:a |an |the )?(?:bachelor|master|degree|phd|certif|license|\\d+\\+? years)',
      '\\bwilling\\b|on-?site|in[- ]office|in person|commut|hybrid work|work remotely',
      '\\bphone\\b|e-?mail|\\baddress\\b|linkedin|github|portfolio|website|\\burl\\b|\\bname\\b',
      'cover letter|additional information|other information|anything else',
    ].join('|'),
    'i'
  );
  // "Have you worked here before?": a fact about you, not something to draft.
  const YES_NO = /^\s*(?:are|do|did|have|has|were|will|would|is|was)\s+(?:you|your)\b/i;
  const OPEN_QUESTION =
    /\b(?:why|describe|description of|tell|explain|share|elaborate|walk us through|how would you|what (?:excites|interests|draws|attracts|motivates)|in (?:one|a single|1|two|2) sentences?|single sentence)\b/i;
  const MAX_DRAFTS = 8;
  // What a long label asks: its question sentences, each with the one before
  // it ("We have other openings. May we contact you about them?"), without the
  // notice around them. Axos Bank's "Have you ever been convicted of…?" has
  // 3,000 characters under it, with "other", "considered" and "job" among them.
  function asking(label) {
    const s = clean(label);
    if (s.length <= 300) return [s];
    const parts = s.split(/(?<=[.?!]["'”’)]*)\s+/);
    const asks = parts.map((p, i) => (p.includes('?') ? [parts[i - 1], p].filter(Boolean).join(' ') : '')).filter(Boolean);
    return asks.length ? asks : parts;
  }
  // Interest in applying for one role does not imply opting in to another.
  function otherRole(label) {
    return asking(label).some((s) =>
      /\b(?:also|other|another|additional|alternative|future|different)\b/i.test(s) &&
      /\b(?:consider(?:ed|ation)?|interested|apply|contacted)\b/i.test(s) &&
      /\b(?:jobs?|openings?|roles?|positions?|opportunit(?:y|ies))\b/i.test(s));
  }
  // Only short factual prompts can reuse a differently worded free-text
  // answer. Essays and company-specific prompts need their own context.
  function factualPrompt(label) {
    const s = clean(label);
    return lookupable(s) && !OPEN_QUESTION.test(s) &&
      !/\b(?:this (?:role|job|position|company|opportunity)|our (?:company|team)|here|yourself|motivation|cover letter|additional information|comments?|password|passcode|verification code|one.time code)\b/i.test(s);
  }
  function reuseScope(d) {
    if ((d.kind !== 'question' && !d.groupQuestion) || !d.label || d.row || d.attachment || coverLetterBox(d) ||
        !['text', 'textarea', 'number', 'radio', 'select', 'combo', 'yesno', 'checkbox'].includes(d.type) ||
        (d.type === 'checkbox' && d.single !== false) ||
        /\b(?:password|passcode|verification code|one.time code|secret|ssn|social security|signature|bank account|passport number|date of birth)\b/i.test(d.label)) return '';
    return !otherRole(d.label) && factualPrompt(d.label) && !/\b(?:employer|company|previously worked|referr\w*|applied|this job|this role|this position|us|our)\b/i.test(d.label)
      ? 'global' : 'company';
  }
  function draftable(label) {
    const text = clean(label);
    return !!text && !NOT_DRAFTED.test(text) && !YES_NO.test(text) && !reworded(text);
  }
  // `items`: { label, type, kind, maxLength } per still-empty field; the
  // ones to draft, at most MAX_DRAFTS (one request to the portal per form).
  function draftCandidates(items) {
    return items
      .filter((it) => {
        if (!it || it.kind !== 'question' || !['textarea', 'text'].includes(it.type)) return false;
        const label = clean(it.label);
        if (!draftable(label)) return false;
        if (it.maxLength > 0 && it.maxLength < 20) return false;
        if (it.type === 'text' && !OPEN_QUESTION.test(label) && !(label.split(/\s+/).length >= 6 && /\?\s*$/.test(label)))
          return false;
        return true;
      })
      .slice(0, MAX_DRAFTS);
  }

  // ─── Choice questions an AI may answer (Yes/No, dropdowns) ──────────────
  // The ones the rules above don't settle ("Do you have a degree in CS?",
  // "Are you open to relocating to New York?"): the AI picks an option only
  // when your profile settles it. Never work authorization, sponsorship,
  // EEO, pay, terms to acknowledge, how you heard, or years of experience;
  // the portal refuses the same ones itself (drafting.rs `choosable`).
  const CHOICE_BLOCKED = new RegExp(
    [
      'sponsor|\\bvisas?\\b|immigra|authori[sz]|eligib|citizen|clearance|work permit',
      'gender|\\bsex\\b|pronoun|\\brac(?:e|ial)\\b|ethnic|hispanic|latin[oax]|veteran|military|disab',
      'sexual orientation|transgender|lgbt|criminal|convict|felony|arrest',
      'salary|compensation|\\bpay\\b|date of birth|\\bage\\b|\\bssn\\b|social security',
      'signature|certify|attest|i agree|\\bagree\\b|consent|acknowledg|terms|privacy|background check|drug test',
      '\\breferr(?:al|ed|er)',
      'years of (?:relevant |professional |work )?experience|how many years',
      '\\b(?:start|end) (?:date )?(?:month|year|day)\\b|^(?:month|year|day)$',
    ].join('|'),
    'i'
  );
  const MAX_CHOICES = 8;
  // `retry`: a rule knew the question, but no option is your answer's spelling.
  function choosable(label, retry = false) {
    const text = clean(label);
    return !!text && !otherRole(text) && !CHOICE_BLOCKED.test(text) && (retry || !reworded(text)) && !eeoText.test(key(text));
  }
  // `items`: { label, type, kind, retry } per still-empty choice field; at
  // most MAX_CHOICES go with the form's one request. `retry`: your profile
  // has the answer, but none of the options is spelled that way ("MA" for
  // "Massachusetts", "LinkedIn" for "Social Media - LinkedIn").
  function choiceCandidates(items) {
    return items
      .filter((it) => it && (it.kind === 'question' || it.retry) && ['select', 'radio', 'combo', 'yesno'].includes(it.type) && choosable(it.label, !!it.retry))
      .slice(0, MAX_CHOICES);
  }

  // ─── Field lookups (the AI names the profile field a box asks for) ──────
  // A one-line box no rule recognized ("Which state do you reside in?",
  // "Mobile #"): the portal is told the names of the profile fields you've
  // filled, never their values, and the AI names the one the box asks for.
  // It is filled from your profile here. Never someone else's details, a
  // second value, or anything only you can answer.
  const LOOKUP_PATHS = new Map([
    ['identity.firstName', 'first name'], ['identity.middleName', 'middle name'], ['identity.lastName', 'last name'],
    ['fullName', 'full name'], ['identity.preferredName', 'preferred name'], ['contact.email', 'email'],
    ['contact.phone', 'phone'], ['address.line1', 'street address'], ['address.line2', 'address line 2'],
    ['address.city', 'city'], ['address.state', 'state'], ['address.postalCode', 'postal code'],
    ['address.country', 'country'], ['location', 'location'], ['links.linkedin', 'LinkedIn'], ['links.github', 'GitHub'],
    ['links.portfolio', 'portfolio'], ['links.website', 'website'], ['currentCompany', 'current company'],
    ['misc.howDidYouHear', '“How did you hear about us?” answer'],
    ['languages', 'languages'], ['certifications', 'licenses and certifications'],
    ['preferences.noticeWeeks', 'notice period'], ['preferences.travel', 'travel'],
  ]);
  const MAX_LOOKUPS = 8;
  function lookupable(label) {
    const text = clean(label);
    return !!text && text.length <= 300 && !CHOICE_BLOCKED.test(text) && !SOMEONE_ELSE.test(key(text)) && !eeoText.test(key(text)) && !reworded(text);
  }
  // `items`: { label, type, kind } per still-empty field; the one-line boxes
  // to look up, at most MAX_LOOKUPS.
  function lookupCandidates(items) {
    return items
      .filter((it) => it && it.kind === 'question' && ['text', 'email', 'tel', 'url', 'search'].includes(it.type) && lookupable(it.label) && !OPEN_QUESTION.test(clean(it.label)))
      .slice(0, MAX_LOOKUPS);
  }
  // A field lookup's answer, as the values to fill (none for a path this
  // extension doesn't know).
  function lookupValues(d, profile, path) {
    if (!LOOKUP_PATHS.has(path)) return [];
    const values = resolve(d, profile, [], '', { kind: 'profile', path });
    if (values.length) values.from = LOOKUP_PATHS.get(path);
    return values;
  }
  // A dropdown's real options, without its prompt ("Select...", "Choose one").
  // `max`: 30 for the AI; the job board's lists keep more (every state).
  function realOptions(options, max = 30) {
    return [...new Set((options || []).map(clean))]
      .filter((o) => o && !/^(?:select|choose|please select|pick|--|—)\b|^\.{3}$|^select\.\.\.$/i.test(o))
      .slice(0, max);
  }

  // ─── Auto-apply summary (autofill.js, autoapply.js) ───────────────────
  // What a background fill put on the page, for you to read on the job
  // board before anything is submitted. Built from plain items (no DOM) in
  // page order: { label, type, group, required, reason, value, kind,
  // options, attachment }. Each entry carries `n`, its place among entries
  // with the same label and type, so the submit run finds the same control.
  //
  // Agreements (acknowledgments, certifications, consent to a background
  // check, …) are never ticked by the fill. The required ones are listed with
  // their full text and ticked only when you press Submit; optional ones stay
  // unticked. A required question nothing could answer goes in `missing`,
  // and the job board then asks you instead of offering Submit.
  const AFFIRMATIVE =
    /^(?:yes|i agree|agree|i acknowledge|acknowledged?|i confirm|confirm(?:ed)?|i accept|accept(?:ed)?|i understand|understood|i certify|i attest)\b/i;
  const NEGATED = /\b(?:not|don['’]?t|do not|decline|disagree|no)\b/i;
  // Words that ask you to agree to something, and questions about facts
  // ("Have you signed a non-compete agreement?") that only you can answer.
  const AGREE_LABEL =
    /\b(?:acknowledg\w*|certif(?:y|ies|ication)|attest\w*|i (?:agree|confirm|understand|accept|consent|authori[sz]e|declare|affirm|have read|hereby)|do you (?:agree|confirm|understand|accept|consent|authori[sz]e)|(?:agree|consent) to|terms (?:of|and)|privacy (?:policy|notice|statement)|by (?:checking|selecting|submitting|clicking)|allow us to (?:process|store|use|keep|retain)|(?:please )?confirm (?:receipt|(?:that )?you (?:have )?(?:read|received|understand|agree|acknowledge))|acknowledge receipt|(?:process|processing|storage|use|retention) of (?:my|your) (?:personal )?(?:information|data)|data (?:protection|privacy|processing)|gdpr)\b/i;
  const NOT_AN_AGREEMENT = /^(?:have|has|had|did|do you have|were|was|are|is)\b|non-?compete|convict|criminal|felony|disciplin|terminat|sanction|relocat|sponsor/i;
  const continueBox = (label) => /^please select the tick box to continue\.?(?:\s*[*?])*$/i.test(clean(label));
  // A box whose own words only point at the statement beside it ("Check this
  // box to confirm the statement above.", Adobe): what it asks is in that
  // statement (`question`, read by the adapter). "…to confirm you are over 18"
  // states a fact about you and isn't one.
  const POINTER_BOX =
    /^(?:please )?(?:check|tick|select|click|mark)(?: on)? (?:this|the) (?:tick ?box|check ?box|box)(?: (?:above|below))? to (?:continue|proceed|(?:confirm|acknowledge|certify|accept|agree(?: (?:to|with))?|indicate (?:your )?(?:agreement|acceptance|consent|acknowledge?ment)(?: (?:to|of|with))?)(?: (?:that )?you (?:have read|agree to|accept|understand))?(?: (?:and|agree to|accept|understand|the|these|this|our|of|use|above|below|following|statements?|terms?|conditions?|privacy|policy|notice|declaration|certification|information|disclosures?|acknowledge?ment|agreement))*)(?:\s*[.*?:✱])*$/i;
  const pointerBox = (label) => continueBox(label) || POINTER_BOX.test(clean(label));
  // Statements you alone can make, whatever box is under them: facts about
  // you (a conviction, work authorization, a non-compete, relatives), and
  // giving up a right (arbitration, a waiver).
  const YOUR_STATEMENT =
    /non-?(?:compete|competition|solicit)|convict|criminal (?:record|offen[cs]e|histor)|felony|misdemeanou?r|sponsor|authori[sz]ed to work|(?:work|employment) authori[sz]ation|(?:eligible|eligibility|right|permit(?:ted)?) (?:to|for) (?:work|employment)|\bvisa\b|citizen|relocat|sanction|debar|arbitrat|waive|\brelatives?\b|family member|years? of age|\bI (?:am|do|did|was|have) (?:not|never)\b|\bI(?:'|’)m not\b|\bI haven(?:'|’)t\b/i;
  // Whether a statement beside such a box only asks you to accept the
  // employer's terms or to vouch for the application you read before it's sent.
  const plainStatement = (statement) => {
    const s = clean(statement);
    return s.length >= 40 && AGREE_LABEL.test(s) && !YOUR_STATEMENT.test(s);
  };
  // Other ways a tick box asks the same ("I have reviewed the job description",
  // "I am aware that…", "The above is true and complete").
  const TICK_AGREES =
    /\bi(?:'|’| a)m aware\b|\bi (?:have )?(?:carefully |fully )?(?:reviewed|understood|read)\b|\bi give (?:my )?(?:consent|permission|authori[sz]ation)\b|\bread and (?:understand|understood|agreed?|accept(?:ed)?)\b|\b(?:true|accurate|complete|correct)(?:,| and| &)[^.]{0,20}\b(?:true|accurate|complete|correct)\b/i;
  // The answer that agrees: a single checkbox ticked, or the one option of a
  // menu or Yes/No that says yes ("I acknowledge", "Yes"), on a question that
  // asks you to agree. '' otherwise (such a question is yours to answer).
  function agreementAnswer(item) {
    if (continueBox(item.label)) {
      const readNotice = /ticking this box indicates your confirmation that you have read the above statement and the candidate privacy notice\.?$/i;
      return item.required && item.type === 'checkbox' && item.single === true && readNotice.test(clean(item.question))
        ? 'Checked' : '';
    }
    if (pointerBox(item.label))
      return item.required && item.type === 'checkbox' && item.single === true && plainStatement(item.question) ? 'Checked' : '';
    const label = clean([item.question, item.label].filter(Boolean).join(' '));
    const agrees = AGREE_LABEL.test(label) || (item.type === 'checkbox' && TICK_AGREES.test(label) && !YOUR_STATEMENT.test(label));
    if (!agrees || NOT_AN_AGREEMENT.test(label)) return '';
    if (item.type === 'checkbox') return item.single === false ? '' : 'Checked';
    if (!['select', 'radio', 'yesno', 'combo'].includes(item.type)) return '';
    const yes = realOptions(item.options || []).filter((o) => AFFIRMATIVE.test(o) && !NEGATED.test(o));
    return yes.length === 1 ? yes[0] : '';
  }
  const SUMMARY_GROUPS = { Filled: 'filled', 'AI drafts': 'drafted', 'Needs you': 'needs', Skipped: 'skipped' };
  // A required mark ("Name*", "Date* (month)") is no part of the question:
  // Workday draws it on one visit and not the next.
  const summaryKey = (label, type) => clean(clean(label).replace(/\s*[*✱]+/g, '')).slice(0, 400).toLowerCase() + '|' + type;
  // A long answer as you read, approve and send it, its paragraphs kept.
  const paragraphs = (v) =>
    String(v ?? '').replace(/\r\n?/g, '\n').split('\n').map(clean).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  function autoSummary(items, info = {}) {
    const fields = [],
      agreements = [],
      missing = [];
    const seen = new Map();
    for (const it of items) {
      const label = clean(it.label).slice(0, 400) || 'Unlabelled field';
      // Multi-step forms (phase 2): `page` is the step, counted from 0, and
      // `step` its title ("My Information"); `n` counts within the step.
      const page = Number(it.page) || 0;
      const key = page + '|' + summaryKey(label, it.type);
      const n = seen.get(key) || 0;
      seen.set(key, n + 1);
      const value = (it.type === 'textarea' ? paragraphs(it.value) : clean(it.value)).slice(0, 4000);
      const required = !!it.required;
      const where = { ...(page ? { page } : {}), ...(it.step ? { step: clean(it.step).slice(0, 120) } : {}) };
      const answer = it.kind === 'protected' && !value ? agreementAnswer(it) : '';
      if (answer) {
        // `question`: the text a lone box sits under ("I hereby certify…"
        // over "I confirm I have read the above."), shown with it.
        // `continued`: a step that wouldn't go on without it, so it was
        // ticked during the fill (nothing was sent).
        const question = clean(it.question).slice(0, 2000);
        // A dropdown's or Yes/No's options, so the Queue page can ask it as one.
        const options = ['select', 'radio', 'yesno', 'combo'].includes(it.type) || it.picker ? realOptions(it.options || [], 250) : [];
        agreements.push({
          label,
          type: it.type,
          n,
          required,
          answer: required ? answer : '',
          ...(question ? { question } : {}),
          ...(options.length ? { options } : {}),
          ...where,
          ...(it.ticked ? { continued: true } : {}),
        });
        continue;
      }
      const group = value && it.group === 'Needs you' ? 'filled' : SUMMARY_GROUPS[it.group] || 'needs';
      const entry = { label, type: it.type, n, value, group, required, ...where };
      const scope = reuseScope(it);
      if (scope) entry.reuseScope = scope;
      if (it.reason) entry.reason = clean(it.reason).slice(0, 300);
      if (it.attachment) entry.attachment = it.attachment;
      // The AI cover letter attached: the Queue page shows its text, and the
      // approved application sends exactly this one.
      if (it.letter) entry.letter = String(it.letter);
      // A choice question's options, so you can answer or change it on the
      // job board.
      // A "select all that apply" group (`multiple`): its options too.
      const boxes = it.type === 'checkbox' && it.single === false;
      if (boxes) entry.multiple = true;
      if (['select', 'radio', 'yesno', 'combo'].includes(it.type) || it.picker || boxes) {
        const options = realOptions(it.options || [], 250);
        if (options.length) entry.options = options;
      }
      fields.push(entry);
      if (required && !value) missing.push(label.slice(0, 160));
    }
    return {
      version: 1,
      url: String(info.url || '').slice(0, 2000),
      title: clean(info.title).slice(0, 300),
      company: clean(info.company).slice(0, 200),
      resume: info.resume ? { id: String(info.resume.id || ''), name: clean(info.resume.name).slice(0, 200) } : null,
      fields: fields.slice(0, 400),
      agreements: agreements.slice(0, 50),
      missing: [...new Set(missing)].slice(0, 30),
      filledAt: info.filledAt || '',
    };
  }
  // The page's controls keyed the same way as the summary's entries.
  function summaryKeys(items) {
    const seen = new Map();
    return items.map((it) => {
      const key = (Number(it.page) || 0) + '|' + summaryKey(clean(it.label).slice(0, 400) || 'Unlabelled field', it.type);
      const n = seen.get(key) || 0;
      seen.set(key, n + 1);
      return key + '|' + n;
    });
  }
  // A leading year fixes the order. For year-last dates never guess which
  // of two possible months the site meant. Reject invalid calendar dates.
  function approvalDate(value) {
    const iso = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(value);
    const local = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/.exec(value);
    if (!iso && !local) return null;
    const year = Number(iso ? iso[1] : local[4]);
    let month = Number(iso ? iso[3] : local[1]);
    let day = Number(iso ? iso[4] : local[3]);
    if (local && month <= 12 && day <= 12 && day !== month) return null;
    if (local && month > 12) [day, month] = [month, day];
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? date.getTime() : null;
  }

  function approvedValueMatches(d, approved, actual) {
    const a = clean(approved), b = clean(actual);
    if (a === b) return true;
    if (d.type === 'date' || (d.type === 'text' && /\bdate\b/i.test(d.label) && !d.picker)) {
      const date = approvalDate(a);
      return date !== null && date === approvalDate(b);
    }
    if (!['text', 'tel'].includes(d.type) || d.picker || classify(d).path !== 'contact.phone') return false;
    const digits = (s) => s.replace(/[ ().-]/g, '');
    return /^\+?\d{7,15}$/.test(digits(a)) && digits(a) === digits(b) && a.startsWith('+') === b.startsWith('+');
  }

  const entryKey = (e) => (Number(e.page) || 0) + '|' + summaryKey(e.label, e.type) + '|' + (e.n || 0);
  // The one final Submit button's wording on Greenhouse, Lever and Ashby.
  const SUBMIT_WORDS = /^(?:submit|submit (?:my |your )?application|send (?:my |your )?application|apply|apply now)$/i;

  // Your own answer for a dropdown, also as part of an option that names
  // it, when exactly one does (an answer typed before the list was known).
  const loosely = (values) => loose([...values]);
  const api = {
    clean,
    classify,
    resolve,
    pick,
    pickPlace,
    placeQuery,
    phoneParts,
    countryParts,
    digitsOf,
    usDate,
    savedAnswer,
    fieldPrompt,
    similar,
    labelKey,
    rankResumes,
    attachmentRank,
    attachmentTargets,
    attachmentLabel,
    coverLetterBox,
    readsAsLetter,
    paragraphs,
    degreeLevel,
    primaryEducation,
    highestEducation,
    draftable,
    draftCandidates,
    matchRows,
    closestOption,
    listPick,
    answerValues,
    nearNote,
    searchQueries,
    choosable,
    choiceCandidates,
    lookupCandidates,
    factualPrompt,
    otherRole,
    reuseScope,
    lookupValues,
    loosely,
    realOptions,
    agreementAnswer,
    knownSalary,
    educationFact,
    pointerBox,
    plainStatement,
    continueBox,
    autoSummary,
    summaryKeys,
    entryKey,
    approvedValueMatches,
    SUBMIT_WORDS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AutofillFields = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
