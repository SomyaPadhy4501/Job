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
    ['preferences.earliestStart', /\b(?:start date|available to start|availability to start|able to start|can you start|could you start|date available|available start)\b/],
  ];
  const keywordBlock = {
    'contact.email': /\b(?:opt|subscribe|newsletter|marketing)\b/,
    'contact.phone': /\b(?:type|device|extension|ext|country|code|opt|consent|sms|text me|whatsapp)\b/,
    'address.line1': /\b(?:e-?mail|web|ip|ethereum|wallet|line 2|address 2)\b/,
    'address.state': /\b(?:united states|statement|status|state of (?:the|your)|license|licence|issued|birth)\b/,
    'address.country': /\b(?:code|citizen|citizenship|nationality|birth|passport|issued|other than|outside)\b/,
    'address.city': /\b(?:birth|born)\b/,
    'links.website': /\b(?:company|employer|school)\b/,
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
  const START_LABEL = /^(?:start date|from|start|date from|from date|start month|start year)$/;
  const END_LABEL =
    /^(?:end date|to|end|date to|to date|end month|end year|graduation date|expected graduation date|expected graduation|graduation|to \(actual or expected\)|completion date|end date \(or expected\))$/;
  const CURRENT_JOB =
    /^(?:i (?:currently )?work here|currently work here|i am currently working (?:here|in this role)|current(?:ly)? employed(?: here)?|current (?:job|role|position|employer)|present|still working here)$/;
  const protectedText =
    /captcha|turnstile|acknowledg|privacy|consent|certif(?:y|ication)|attest|signature|background.check|terms of|agree(?:ment)?\b|i (?:accept|affirm|confirm|declare|understand|authorize)|by (?:checking|submitting|selecting)/i;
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
      '(?: for (?:an? )?(?:employment visa status|work visa)| (?:to work|for employment) in (?:the )?(?:us|united states)| to work at [\\w.-]+)?' +
      // "...in this country" / "...where the job is located": every job on
      // this board is in the US, so these mean the US (marked "check it").
      '(?: in (?:this country|the country where (?:the|this) (?:job|role|position) is located))?$'
  );
  // "Will you require Stripe to sponsor you for a US work permit now or in
  // the future?": the employer named in the middle. US (or no country) only;
  // the whole question must match, so another country's permit never does.
  const sponsorYou = new RegExp(
    '^(?:do|will) you (?:' +
      time +
      " )?(?:require|need) (?:[a-z0-9.&'-]+(?: [a-z0-9.&'-]+){0,3} )?to sponsor you" +
      '(?: for (?:an? )?(?:(?:us|united states) )?(?:work permit|work visa|employment visa|visa|work authorization))?' +
      '(?: to work in (?:the )?(?:us|united states))?(?: ' +
      time +
      ')?$'
  );
  function authQuestion(q) {
    const prompt = q.replace(/\s*\(e\.g\.,? (?:h-?1b(?: visa)?(?: status)?)(?:,? etc\.?)?\)$/i, '').replace(/,\s+/g, ' ');
    if (sponsor.test(prompt) || sponsorYou.test(prompt)) {
      const now = /\bnow\b|\bcurrently\b/.test(prompt);
      const future = /\bfuture\b/.test(prompt);
      return {
        kind: 'sponsorship',
        when: now && future ? 'either' : now ? 'now' : future ? 'future' : 'unspecified',
      };
    }
    if (
      /^(?:are you (?:currently )?(?:legally )?(?:authori[sz]ed|eligible|permitted) to work|do you have (?:the )?(?:legal )?(?:right|authori[sz]ation) to work) in (?:(?:the )?(?:us|united states(?: of america)?)|this country|the country where (?:the|this) (?:job|role|position) is located)$/.test(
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
  concept('sponsor', 'sponsor sponsors sponsored sponsoring sponsorship');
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
  const PICK = 'what is your how would describe which identify as with please select indicate choose one best self identification voluntary state';
  const INTENTS = [
    {
      need: ['sponsor', 'need'],
      allow: words_(ASK + ' sponsor need visa work employer company immigration status h1b tn permit now future us country job role position where located point time new eg etc going'),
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
    { need: ['gender'], allow: words_(ASK + ' ' + PICK + ' gender identity'), result: () => ({ kind: 'eeo', field: 'gender' }) },
    {
      need: ['hispanic'],
      allow: words_(ASK + ' ' + PICK + ' hispanic origin descent heritage ethnicity race or and'),
      result: () => ({ kind: 'eeo', field: 'hispanicLatino' }),
    },
    {
      need: ['race'],
      allow: words_(ASK + ' ' + PICK + ' race background origin group category and or'),
      result: () => ({ kind: 'eeo', field: 'race' }),
    },
    {
      need: ['veteran'],
      allow: words_(ASK + ' ' + PICK + ' veteran protected status military us'),
      result: () => ({ kind: 'eeo', field: 'veteran' }),
    },
    {
      need: ['disability'],
      allow: words_(ASK + ' ' + PICK + ' disability status person or history had past'),
      result: () => ({ kind: 'eeo', field: 'disability' }),
    },
  ];
  function intentWords(label) {
    const t = key(label)
      .replace(/\((?:e\.?g\.?|i\.?e\.?|for example|such as|optional|required)[^)]*\)/g, ' ')
      .replace(/\bh[\s-]?1[\s-]?b\b/g, ' h1b ')
      .replace(/\bunited states(?: of america)?\b/g, ' us ')
      .replace(/\blegally able\b/g, ' authorized ')
      .replace(/\b(?:legal )?right to work\b/g, ' authorized work ')
      .replace(/\b(?:find out|come across)\b/g, ' hear ')
      .replace(/\bat any (?:point|time)(?: in time)?\b/g, ' ')
      .replace(/\s+/g, ' ')
      // "now or in the future": one timeframe, not two questions.
      .replace(/\bnow,? or (?:in the )?(?:near )?(?:future|later)\b/g, ' now future ')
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
      /^(?:(?:name of )?(?:your )?(?:school|university|college|institution|educational institution|school or university|university or college|school\/university|college\/university)(?: name)?|(?:what|which) (?:school|university|college) (?:do|did) you (?:attend|go to)|where (?:do|did) you (?:go to school|study))$/,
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
      /^(?:(?:expected |anticipated )?(?:date of )?graduation(?: date| month| year| month\/year| date \(.*\))?|when (?:do|will|did) you graduate|grad(?:uation)? year|class year|expected completion date|graduation date \(actual or expected\))$/,
    ],
  ];
  const jobQuestions = [
    ['title', /^(?:(?:your )?current (?:job )?title|current position|current role|most recent (?:job )?title|most recent position)$/],
    ['company', /^(?:most recent (?:employer|company))$/],
  ];
  function eduQuestion(label) {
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
    return tiered([[own], equiv, level ? GENERIC[level] : []], 'degree');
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
    return tiered([[own], full ? [full] : []], 'name');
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
  const norms = { degree: degreeNorm, name: nameNorm, month: monthNumber };

  // "2026-05" / "2026" / "2026-05-15", shown the way the control wants it.
  function datePart(value, d) {
    const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(clean(value));
    if (!m) return [];
    const [, y, mo, day] = m;
    const label = key(d.label);
    const ids = [d.automationId, d.boxId].filter(Boolean).join(' ').toLowerCase();
    const part = /month/.test(ids) || /^(?:month|start month|end month)$/.test(label)
      ? 'month'
      : /year/.test(ids) || /^(?:year|start year|end year|graduation year|grad year|class year)$/.test(label) || /\byear\b/.test(label) && !/month/.test(label)
        ? 'year'
        : '';
    if (part === 'year') return [y];
    if (part === 'month') return mo ? tiered([[mo]], 'month') : [];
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
    if (field === 'school' || field === 'company') return tiered([[clean(v)]], 'name');
    if (field === 'field') return fieldValues(v);
    if (field === 'gpa') return gpaValue(v, d);
    if (field === 'startDate' || field === 'endDate') return datePart(v, d);
    return [clean(v)];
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
  const RESUME_LABEL = new RegExp(`^${VERB}(?:${DOC})(?: ?(?:\/|or|and|&) ?(?:${DOC}))?${TAIL}$`);
  const COVER_LABEL = new RegExp(`^${VERB}cover(?:ing)? ?letter${TAIL}$`);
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
    if (NOT_RESUME.test(raw)) return 'excluded';
    return resume && RESUME_LABEL.test(n) ? 'resume' : '';
  }
  // A label that only says how to upload ("Attach", "Choose file", "Drop
  // files here"), naming no document.
  function uploadPrompt(value) {
    return key(value)
      .replace(/[^a-z&]+/g, ' ')
      .split(' ')
      .filter(Boolean)
      .every((w) => PROMPT_WORDS.has(w));
  }
  function attachmentKind(d, ids) {
    const own = labelKind(d.label);
    if (own === 'excluded') return 'protected';
    const coverId = ids.some((id) => /(?:^| )cover letter(?: |$)/.test(id));
    const resumeId = ids.some((id) => ['systemfield resume', 'resume'].includes(id));
    const idKind = coverId && resumeId ? 'excluded' : coverId ? 'coverLetter' : resumeId ? 'resume' : '';
    if (own) return idKind && idKind !== own ? 'protected' : own;
    if (!uploadPrompt(d.label)) return 'protected';
    const section = labelKind(d.section);
    if (idKind === 'excluded') return 'protected';
    if (idKind) return ['resume', 'coverLetter'].includes(section) && section !== idKind ? 'protected' : idKind;
    return ['resume', 'coverLetter'].includes(section) ? section : 'protected';
  }
  // The label to show for an attachment: its section heading when its own
  // label is only an upload prompt and the heading names what it holds.
  function attachmentLabel(d) {
    const kind = classify(d).kind;
    return ['resume', 'coverLetter'].includes(kind) && uploadPrompt(d.label) && labelKind(d.section) === kind
      ? clean(d.section)
      : d.label;
  }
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

  function classify(d) {
    const label = key(d.label);
    const plain = labelKey(d.label);
    const ids = [d.automationId, d.name, d.id].filter(Boolean).map(idKey);
    const context = [label, ...ids, d.safetyText, ...(d.options || [])].join(' ');
    if (d.type === 'checkbox' && d.row?.section === 'experience' && CURRENT_JOB.test(label) && !protectedText.test(context))
      return { kind: 'row', field: 'current' };
    if (
      protectedText.test(context) ||
      /\bshare (?:my|your) (?:resume|contact|personal)/i.test(context) ||
      ['password', 'checkbox'].includes(d.type)
    )
      return { kind: 'protected' };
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
    const auth = authQuestion(label);
    if (auth) return auth;
    const meant = d.type !== 'textarea' && d.type !== 'file' && reworded(label);
    if (meant) return meant;
    if (sensitive.test(label)) return { kind: 'manual' };
    for (const [field, pattern] of Object.entries(eeoKeys)) {
      if (pattern.test(label)) return { kind: 'eeo', field };
    }
    if (eeoText.test(label) || d.eeo || ids.some((id) => id.startsWith('eeo '))) return { kind: 'manual' };
    const edu = eduQuestion(label) || (plain !== label && eduQuestion(plain));
    if (edu && d.type !== 'file') return edu;
    if (/^(?:how|where) did you (?:first )?(?:hear|learn|find out) about (?:us|this|the|our|[a-z0-9.&' -]{1,40}$)/.test(label) || /^(?:referral )?source$|^how did you hear$|^(?:source|how you heard)(?: of (?:application|referral))?$/.test(plain))
      return { kind: 'profile', path: 'misc.howDidYouHear' };
    if (label === 'preferred name | what would you like us to call you')
      return { kind: 'profile', path: 'identity.preferredName' };
    if (/^(?:are you|confirm (?:that )?you are|i am) (?:at least |over )?(?:18|eighteen)(?: years(?: of age| old)?)?(?: or older| and older| or over)?$/.test(plain))
      return { kind: 'profile', path: 'misc.over18' };
    if (/^(?:are you |would you be )?(?:willing|open|able) to relocate(?: for this (?:role|position|job|opportunity))?$/.test(plain))
      return { kind: 'profile', path: 'preferences.relocate' };
    const path =
      aliases.get(label) ||
      aliases.get(plain) ||
      (!label && ids.map((id) => aliases.get(id)).find(Boolean)) ||
      (!aliases.has(label) && autocompletePath(d.autocomplete)) ||
      keywordPath(plain) ||
      // Unlabelled-looking fields named for what they hold ("phoneNumber").
      (label.split(' ').length <= 2 && ids.map((id) => aliases.get(id) || keywordPath(id)).find(Boolean));
    if (path && d.type !== 'textarea') return { kind: 'profile', path };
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
  // A saved answer for this question: the same wording first, else the one
  // most similar wording. Answers saved for one company are used only there.
  function savedAnswer(question, answers, company = '') {
    const k = questionKey(question);
    if (!k) return null;
    const here = clean(company).toLowerCase();
    const usable = (answers || []).filter((a) => {
      const only = clean(a.company).toLowerCase();
      return clean(a.answer) && (!only || (here && only === here));
    });
    // An answer saved for this company outranks a general one.
    const ranked = [...usable].sort((a, b) => Number(!!clean(b.company)) - Number(!!clean(a.company)));
    const decide = (list) => {
      const values = new Set(list.map((a) => clean(a.answer)));
      return values.size === 1 ? values.values().next().value : values.size > 1 ? false : null;
    };
    for (const scoped of [ranked.filter((a) => clean(a.company)), ranked.filter((a) => !clean(a.company))]) {
      const exact = decide(scoped.filter((a) => questionKey(a.question) === k));
      if (exact === false) return null;
      if (exact) return exact;
    }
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
    const fuzzy = decide(found);
    return fuzzy || null;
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
  ];
  // The profile stores one wording per veteran answer; forms use others
  // (Ashby: "I identify as one or more of the classifications of protected
  // veteran listed above"). pick() still needs exactly one option to match.
  const genderLabels = {
    Female: ['Female', 'Woman', 'Female/Woman', 'Woman/Female', 'Cisgender woman'],
    Male: ['Male', 'Man', 'Male/Man', 'Man/Male', 'Cisgender man'],
    'Non-binary': ['Non-binary', 'Nonbinary', 'Non binary', 'Non-binary/non-conforming', 'Gender non-conforming'],
  };
  const disabilityLabels = {
    Yes: ['Yes', 'Yes, I have a disability (or previously had a disability)', 'Yes, I have a disability, or have had one in the past', 'Yes, I have a disability'],
    No: ['No', 'No, I do not have a disability and have not had one in the past', "No, I don't have a disability", 'No, I do not have a disability'],
  };
  const raceLabels = (race, hispanic) => {
    const own = race ? [race, race + ' (Not Hispanic or Latino)', race + ' (not Hispanic or Latino)'] : [];
    if (race === 'Two or More Races') own.push('Two or more races', 'Multiracial');
    // Forms that fold the Hispanic/Latino question into race.
    return hispanic === 'Yes' ? tiered([['Hispanic or Latino', 'Hispanic/Latino', 'Hispanic or Latinx'], own]) : own;
  };
  const veteranLabels = {
    'I am not a protected veteran': ['I am not a protected veteran', 'Not a protected veteran', 'I am not a veteran'],
    'I am a protected veteran': [
      'I am a protected veteran',
      'I identify as one or more of the classifications of protected veteran listed above',
      'I identify as one or more of the classifications of protected veteran',
      'I identify as a protected veteran',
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
    if (when === 'unspecified' && now !== future) return null;
    if (now === true || future === true) return true;
    return now === false && future === false ? false : null;
  }
  function resolve(d, profile = {}, answers = [], company = '') {
    const c = classify(d);
    let value;
    switch (c.kind) {
      case 'profile':
        // Phones and countries are worked out from the whole profile.
        if (c.path === 'contact.phone') return phoneValues(profile, d);
        if (c.path === 'contact.phoneCountryCode') return phoneCodeValues(profile, d);
        if (c.path === 'address.country') return addressCountryValues(profile);
        value = profileValue(profile, c.path);
        // Nothing in the profile: a saved answer to the same question, if any.
        if ((value == null || value === '') && /^(?:preferences|misc)\./.test(c.path)) value = savedAnswer(d.label, answers, company);
        if (c.path === 'preferences.workMode') return workModeLabels[value] || [];
        // Option lists spell states their own way.
        if (d.members && typeof value === 'string' && clean(value) && c.path === 'address.state') return stateValues(value);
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
        break;
      case 'sponsorship':
        value = sponsorship(c.when, profile.workAuth || {});
        break;
      case 'visa':
        return visaLabels[profile.workAuth?.visaStatus] || [];
      case 'eeo':
        value = profile.eeo?.[c.field];
        if (value === 'decline') return decline;
        if (c.field === 'veteran' && veteranLabels[value]) return veteranLabels[value];
        if (c.field === 'gender' && genderLabels[value]) return genderLabels[value];
        if (c.field === 'disability' && disabilityLabels[value]) return disabilityLabels[value];
        if (c.field === 'race' && (value || profile.eeo?.hispanicLatino === 'Yes'))
          return raceLabels(value, profile.eeo?.hispanicLatino);
        break;
      case 'question':
        value = savedAnswer(d.label, answers, company);
        break;
      default:
        return [];
    }
    if (typeof value === 'boolean') return [value ? 'Yes' : 'No'];
    return (typeof value === 'number' || typeof value === 'string') && clean(value)
      ? [String(value).trim()]
      : [];
  }
  function pick(options, values) {
    // A country (or its calling code) in any of the ways forms list it.
    if (values.country) return pickCountry(options, values.country);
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
  const placeParts = (value) => clean(value).split(',').map(placePart).filter(Boolean);
  function placeQuery(value) {
    return placeParts(value).length ? clean(value).split(',')[0].trim() : '';
  }
  function pickPlace(options, value) {
    const want = placeParts(value);
    if (!want.length) return -1;
    const matches = options
      .map((option, i) => {
        const have = placeParts(option);
        return have[0] === want[0] && want.slice(1).every((w) => have.slice(1).includes(w)) ? i : -1;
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
    similar,
    labelKey,
    rankResumes,
    attachmentRank,
    attachmentTargets,
    attachmentLabel,
    degreeLevel,
    primaryEducation,
    highestEducation,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AutofillFields = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
