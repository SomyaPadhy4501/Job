'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../extension/autofill-fields');
const pages = require('../extension/application-pages');
const profile = {
  identity: { firstName: 'Pat', lastName: 'Example' },
  workAuth: {
    authorizedUS: true,
    requiresSponsorshipNow: false,
    requiresSponsorshipFuture: true,
    visaStatus: 'f1_opt',
  },
  contact: { email: 'pat@example.invalid' },
  links: { linkedin: 'https://example.invalid/link' },
  eeo: { gender: 'decline' },
};
const field = (label, extra = {}) => ({ label, type: 'text', ...extra });
const answer = (label, p = profile) => F.resolve(field(label), p)[0];
test('a "select all that apply" group in the summary: its options, several allowed, and never an agreement to tick', () => {
  const s = F.autoSummary(
    [
      { label: 'I certify that I hold the following certifications*', type: 'checkbox', group: 'Needs you', required: true, value: '', kind: 'protected', single: false, options: ['Chartered Financial Analyst (CFA)', 'Certified Financial Planner (CFP)', 'None'] },
      { label: 'I certify that the information in this application is true.', type: 'checkbox', group: 'Needs you', required: true, value: '', kind: 'protected', single: true },
    ],
    { url: 'https://vanguard.wd5.myworkdayjobs.com/x', title: 'X', company: 'Vanguard', filledAt: 'now' }
  );
  const group = s.fields.find((f) => /following certifications/.test(f.label));
  assert.equal(group.multiple, true);
  assert.deepEqual(group.options, ['Chartered Financial Analyst (CFA)', 'Certified Financial Planner (CFP)', 'None']);
  assert.deepEqual(
    s.agreements.map((a) => a.label),
    ['I certify that the information in this application is true.'],
    'the group is yours to answer, however it is worded'
  );
});

test('Workday\'s County box ("regionSubdivision1") is left for you, never given the state', () => {
  const c = (label, id, type = 'text') => F.classify({ label, type, id, automationId: 'formField-' + id, name: id });
  assert.deepEqual(c('County', 'regionSubdivision1'), { kind: 'manual' });
  assert.deepEqual(c('State*', 'countryRegion', 'combo'), { kind: 'profile', path: 'address.state' });
  assert.deepEqual(c('Country*', 'country', 'combo'), { kind: 'profile', path: 'address.country' });
  assert.deepEqual(c('Postal Code*', 'postalCode'), { kind: 'profile', path: 'address.postalCode' });
});

test('questions as live Greenhouse, Lever and Ashby forms word them (2026-12-06)', () => {
  const f1 = { ...profile, education: [{ school: 'Northeastern University', degree: 'M.S.', endDate: '2026-05' }], experience: [{ company: 'Acme', title: 'SWE' }] };
  // Sponsorship: Robinhood (Greenhouse), Notion (Ashby), Spotify (Lever).
  for (const label of [
    'Will you now (or in the future) require visa sponsorship in order to work in the US?*',
    'Will you now or in the future require Notion to sponsor an immigration case in order to employ you?',
    'Would you now or in the future require work authorization to accept employment where this role is based?',
  ]) {
    assert.deepEqual(F.classify(field(label)), { kind: 'sponsorship', when: 'either' }, label);
    assert.equal(answer(label, f1), 'Yes', label);
  }
  const spotify = {
    label: 'Would you now or in the future require work authorization to accept employment where this role is based?',
    type: 'select',
    options: ['Select...', 'Yes, I will require work authorization now and/or in the future', 'No, I will not require work authorization now or in the future'],
  };
  assert.equal(F.pick(spotify.options, F.resolve(spotify, f1)), 1);
  // A US citizen or permanent resident (Robinhood), from your visa status.
  const citizen = 'Are you a US citizen or lawful permanent resident?';
  assert.equal(answer(citizen, f1), 'No');
  assert.equal(answer(citizen, { workAuth: { visaStatus: 'permanent_resident' } }), 'Yes');
  assert.equal(answer(citizen, { workAuth: {} }), undefined);
  // Worked here before, its options saying so (Robinhood), and with a note after the question.
  const robinhood = {
    label: 'Have you ever worked for Robinhood as an employee, intern or contractor? Note that providing false or misleading information may result in disqualification from the hiring process.',
    type: 'combo',
    options: [
      'I currently work at Robinhood as a full-time employee or intern',
      'I have previously worked at Robinhood as a full-time employee or intern (Hoodie Alumni)',
      'I have never worked at Robinhood',
    ],
  };
  assert.deepEqual(F.classify(robinhood), { kind: 'workedAt', names: ['robinhood'] });
  assert.equal(robinhood.options[F.pick(robinhood.options, F.resolve(robinhood, f1))], 'I have never worked at Robinhood');
  // Worked there: "Yes" names none of those options, so it's yours to pick.
  assert.equal(F.pick(robinhood.options, F.resolve(robinhood, { experience: [{ company: 'Robinhood Markets' }] })), -1);
  // The same asked with boxes (Spotify on Lever): the "No" box.
  const boxes = { label: 'Have you ever been previously employed by Spotify?✱', type: 'checkbox', members: [{}, {}, {}], options: ['No', 'Yes - Intern', 'Yes - Full Time Employment'] };
  assert.equal(F.classify(boxes).kind, 'workedAt');
  assert.deepEqual([...F.resolve(boxes, f1)].slice(0, 1), ['No']);
  // How you heard, asked with boxes, from your profile; any other group of boxes stays yours.
  const heard = { label: 'How did you hear about this opportunity? (select all that apply)', type: 'checkbox', members: [{}, {}], options: ['LinkedIn', 'Glassdoor'] };
  assert.deepEqual(F.classify(heard), { kind: 'profile', path: 'misc.howDidYouHear' });
  assert.equal(F.classify({ ...heard, label: 'What technologies are you most comfortable with? (check all that apply)' }).kind, 'protected');
  assert.equal(F.classify({ ...heard, members: undefined }).kind, 'protected', 'a single box is never answered this way');
  // A university question with an instruction after it (Palantir on Lever).
  assert.equal(
    answer('Which university are you currently attending or did you last attend? Please select "Other (School Not Listed)" if not listed', f1),
    'Northeastern University'
  );
  // "What is your location?" over a list of countries (Spotify on Lever): your country.
  const countries = ['Select...', 'Afghanistan', 'Albania', 'Algeria', 'Andorra', 'Angola', 'Korea, Republic of', 'Canada', 'Mexico', 'France', 'Germany', 'India', 'Japan', 'Brazil', 'Chile', 'China', 'Peru', 'Spain', 'Italy', 'Kenya', 'Nepal', 'United States'];
  const home = { address: { city: 'Boston', state: 'Massachusetts', country: 'United States' } };
  const where = { label: 'What is your location?', type: 'select', options: countries };
  assert.equal(countries[F.pick(countries, F.resolve(where, home))], 'United States');
  assert.deepEqual([...F.resolve({ ...where, type: 'text', options: undefined }, home)], ['Boston, Massachusetts, United States']);
});

test('sponsorship distinguishes present, future, either, and unknown', () => {
  for (const label of [
    'Do you now or will you in the future require immigration sponsorship to work at Cloudflare?',
    'Will you now or in the future require sponsorship for employment visa status (e.g., H-1B, etc.)?',
    'Will you require visa sponsorship now or in the future?',
    'Will you, now or in the future, require visa sponsorship to work in the United States?',
    'Will you require sponsorship in the future?',
  ])
    assert.equal(answer(label), 'Yes', label);
  assert.equal(answer('Do you currently require visa sponsorship?'), 'No');
  // No time given: Yes when you need it now or later (the owner's call, 2026-12-09).
  assert.equal(answer('Do you require visa sponsorship?'), 'Yes');
  const label = 'Will you require sponsorship now or in the future?';
  for (const [now, future, expected] of [
    [false, null, undefined],
    [null, true, 'Yes'],
    [null, null, undefined],
    [false, false, 'No'],
  ]) {
    assert.equal(
      answer(label, { workAuth: { requiresSponsorshipNow: now, requiresSponsorshipFuture: future } }),
      expected
    );
  }
});
test('negations, compound questions, exceptions and non-US scope require the applicant', () => {
  for (const label of [
    'Do you not require visa sponsorship?',
    'Will you never need sponsorship in the future?',
    'Can you work without sponsorship now or in the future?',
    'Will you be able to work without ever needing sponsorship?',
    'Can you confirm you do not require current or future sponsorship?',
    'Are you not legally authorized to work in the United States?',
    'Are you legally authorized to work in the US without sponsorship?',
    'Are you legally authorized to work in the country for which you are applying?',
    'Are you legally authorized to work in the United States and Canada?',
    'Are you currently based in the U.S. or Canada and/or currently authorized to work in one of these locations?',
    'Will you require immigration sponsorship to work in Canada?',
    'Which visa would you need in the future?',
    'Do you now require sponsorship and have a security clearance?',
    'If you require visa sponsorship, please explain.',
  ]) {
    const d = field(label);
    assert.deepEqual(F.resolve(d, profile, [{ question: label, answer: 'Yes' }]), [], label);
  }
});
test('work authorization and visa status are independent', () => {
  assert.equal(answer('Are you legally authorized to work in the U.S.?'), 'Yes');
  assert.equal(
    answer('Are you eligible to work in the United States?', { workAuth: { authorizedUS: false } }),
    'No'
  );
  assert.equal(
    answer('Are you eligible to work in the United States?', { workAuth: { visaStatus: 'citizen' } }),
    undefined
  );
  const opts = ['F-1 CPT', 'F-1 OPT', 'F-1 STEM OPT', 'H-1B'];
  assert.equal(F.pick(opts, F.resolve(field('What is your current visa status?'), profile)), 1);
  assert.equal(F.pick(['Yes, but only for 12 months', 'No'], ['Yes']), -1);
  assert.equal(F.pick(['F-1', 'F-1 STEM OPT'], ['F-1 OPT']), -1);
});
test('real identifiers, explicit EEO choices, and empty profile values', () => {
  for (const [d, val] of [
    [field('', { name: 'first_name' }), 'Pat'],
    [field('Legal Name', { id: '_systemfield_name' }), 'Pat Example'],
    [field('', { name: 'urls[LinkedIn]' }), profile.links.linkedin],
    [field('', { automationId: 'legalNameSection_firstName' }), 'Pat'],
    [field('Legal Name (if different than above)', { id: 'name' }), undefined],
    [field('Gender'), 'Decline'],
    [field('Race'), undefined],
    // No preferred name in the profile: your first name, said so.
    [field('Preferred Name'), 'Pat'],
  ])
    assert.equal(F.resolve(d, profile)[0], val, JSON.stringify(d));
  assert.deepEqual(F.resolve(field('Race'), profile, [{ question: 'Race', answer: 'Decline' }]), []);
  assert.equal(F.pick(['Decline to answer', 'Decline'], F.resolve(field('Gender'), profile)), -1);
});
test('qualification checks, puzzles, essays and self ratings require the same saved question', () => {
  for (const question of [
    'Do you have a minimum of 7 years of experience building software?',
    'Rate your proficiency in C++',
    'Solve this puzzle',
    'Why do you want to work at Ramp?',
  ]) {
    const d = field(question);
    assert.deepEqual(F.resolve(d, profile), []);
    assert.deepEqual(F.resolve(d, profile, [{ question: 'Please   ' + question, answer: 'My own answer' }]), [
      'My own answer',
    ]);
  }
  for (const [a, b] of [
    ['Do you have 7+ years?', 'Do you have 7 years?'],
    ['Rate your C++', 'Rate your C#'],
    ['Why join X?', 'Why join Y?'],
    ['Have you worked here?', 'Have you never worked here?'],
  ]) {
    assert.equal(F.savedAnswer(a, [{ question: b, answer: 'yes' }]), null);
  }
  assert.equal(
    F.savedAnswer('Why?', [
      { question: 'Why?', answer: 'a' },
      { question: 'Please why?', answer: 'b' },
    ]),
    null
  );
});
test('protected fields cannot resolve via answer bank or identity fallback', () => {
  for (const d of [
    field('I certify that the information is correct'),
    field('Background-check consent'),
    field('Name', { name: 'eeo[disabilitySignature]' }),
    field('Privacy Policy', { type: 'checkbox' }),
    field('Email', { name: 'h-captcha-response' }),
    field('Do you agree to the terms?'),
  ]) {
    assert.deepEqual(F.resolve(d, profile, [{ question: d.label, answer: 'Yes' }]), []);
  }
});
test('resume ranking uses whole tags, title before body and preference on ties', () => {
  const resumes = [
    { id: 'a', tags: ['AI'], isDefault: true },
    { id: 'b', tags: ['Backend'] },
    { id: 'c', tags: ['AI'] },
  ];
  assert.deepEqual(
    F.rankResumes(resumes, 'Backend Engineer', 'AI research', 'c').map((r) => r.id),
    ['b', 'c', 'a']
  );
  assert.equal(F.rankResumes(resumes, 'Retail', '', 'b')[0].id, 'b');
});
test('capture excludes application, personal and embedded job routes and in-flight personal responses', () => {
  for (const href of [
    'https://jobs.lever.co/x/uuid/apply',
    'https://jobs.ashbyhq.com/x/uuid',
    'https://boards.greenhouse.io/embed/job_app?token=9',
    'https://job-boards.greenhouse.io/x/jobs/1',
    'https://x.myworkdayjobs.com/en-US/Jobs/userHome',
    'https://careers.example/apply',
  ]) {
    assert.equal(pages.privatePage(href), true, href);
    assert.equal(pages.publicResponse(href, '/jobs'), false);
  }
  const board = 'https://x.myworkdayjobs.com/en-US/Careers';
  assert.ok(pages.publicResponse(board, '/wday/cxs/x/Careers/jobs'));
  assert.equal(pages.publicResponse(board, '/wday/cxs/x/Careers/candidateProfile'), false);
  assert.equal(pages.publicResponse(board, 'https://other.invalid/wday/cxs/x/Careers/jobs'), false);
  assert.equal(pages.ats('jobs.lever.co.example.invalid'), '');
});
test('"now or in the future" sponsorship wordings all resolve from both profile answers', () => {
  const labels = [
    'Will you now, or in the future, require sponsorship for employment visa status (e.g., H-1B visa status)?',
    'Will you now or in the future require sponsorship for employment visa status (e.g. H-1B visa)?',
    'Will you now or will you in the future require sponsorship?',
    'Do you now, or will you in the future, require sponsorship to work in the US?',
    'Will you now or in the future require visa sponsorship to work in the U.S.?',
    'Do you require sponsorship now or in the future to work in the United States?',
    'Will you require visa sponsorship now or in the future to work in the US? (Optional)',
    'Will you now or at any time in the future require employment sponsorship?',
  ];
  const auth = (now, future) => ({ workAuth: { requiresSponsorshipNow: now, requiresSponsorshipFuture: future } });
  for (const label of labels) {
    assert.deepEqual(F.classify(field(label)), { kind: 'sponsorship', when: 'either' }, label);
    assert.equal(answer(label, auth(false, false)), 'No', label);
    assert.equal(answer(label, auth(true, false)), 'Yes', label);
    assert.equal(answer(label, auth(false, true)), 'Yes', label);
    // Unknown is never read as "No".
    assert.equal(answer(label, auth(false, null)), undefined, label);
    assert.equal(answer(label, auth(null, null)), undefined, label);
    assert.equal(answer(label, {}), undefined, label);
  }
  // Present-only and future-only wording use only their own answer.
  assert.equal(answer('Do you currently require sponsorship?', auth(false, null)), 'No');
  assert.equal(answer('Do you currently require sponsorship?', auth(null, false)), undefined);
  assert.equal(answer('Will you require sponsorship in the future?', auth(true, null)), undefined);
});
test('"Are you legally authorized…" uses only workAuth.authorizedUS and only for the US', () => {
  for (const label of [
    'Are you legally authorized to work in the United States?',
    'Are you legally authorized to work in the United States of America?',
    'Are you currently legally authorized to work in the U.S.?',
    'Are you legally eligible to work in the US?',
    'Are you authorized to work in the USA? *',
  ]) {
    assert.deepEqual(F.classify(field(label)), { kind: 'authorizedUS' }, label);
    assert.equal(answer(label, { workAuth: { authorizedUS: true } }), 'Yes', label);
    assert.equal(answer(label, { workAuth: { authorizedUS: false } }), 'No', label);
    assert.equal(answer(label, { workAuth: { authorizedUS: null } }), undefined, label);
    // Citizenship or a visa status never stands in for the explicit answer.
    assert.equal(answer(label, { workAuth: { visaStatus: 'citizen', requiresSponsorshipNow: false } }), undefined);
  }
});
test('non-US and multi-country authorization or sponsorship questions stay blank, even with a saved answer', () => {
  const p = {
    workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: false },
  };
  for (const label of [
    'Are you legally authorized to work in Canada?',
    'Are you legally authorized to work in the United Kingdom?',
    'Are you authorized to work in the EU?',
    'Are you legally authorized to work in the US or Canada?',
    'Will you require sponsorship to work in the United Kingdom?',
    'Will you now or in the future require sponsorship to work in Germany?',
    'Do you require a visa to work in India?',
    'Do you have the right to work in the UK?',
    'Are you eligible to work in any country without sponsorship?',
    'Are you a US citizen?',
    'Do you or will you require sponsorship?',
  ]) {
    assert.notEqual(F.classify(field(label)).kind, 'question', label);
    assert.deepEqual(F.resolve(field(label), p, [{ question: label, answer: 'Yes' }]), [], label);
  }
});
test('unknown (null) profile values are never filled, explicit false is', () => {
  const p = {
    misc: { over18: null, howDidYouHear: null },
    preferences: { relocate: false, workMode: null, salaryExpectation: null },
    eeo: { gender: null, veteran: 'decline' },
  };
  assert.equal(answer('Are you 18 years of age or older?', p), undefined);
  assert.equal(answer('Are you willing to relocate?', p), 'No');
  assert.equal(answer('How did you hear about us?', p), undefined);
  assert.equal(answer('Salary expectations', p), undefined);
  assert.equal(answer('Gender', p), undefined);
  assert.ok(F.resolve(field('Veteran status'), p).includes('Decline to answer'));
  assert.equal(answer('Preferred work mode', p), undefined);
  assert.deepEqual(
    F.resolve(field('Preferred work mode'), { preferences: { workMode: 'onsite' } }).slice(0, 2),
    ['On-site', 'Onsite']
  );
  assert.equal(
    F.pick(['Remote', 'Hybrid', 'On-site'], F.resolve(field('Preferred work mode'), { preferences: { workMode: 'remote' } })),
    0
  );
});
test('passwords, consent and attestation controls are protected whatever the profile holds', () => {
  for (const d of [
    field('Email', { type: 'password' }),
    field('First name', { type: 'checkbox' }),
    field('I acknowledge that I have read the notice'),
    field('Do you consent to receiving SMS messages?'),
    field('By submitting, I attest that my answers are true'),
    field('Signature'),
    field('Are you legally authorized to work in the US?', { options: ['I agree', 'I do not agree'] }),
  ]) {
    assert.equal(F.classify(d).kind, 'protected', d.label);
    assert.deepEqual(F.resolve(d, { ...profile, identity: { firstName: 'Pat' } }, [{ question: d.label, answer: 'Yes' }]), []);
  }
});

test('"require <employer> to sponsor you" wording: US or unstated only, timeframe respected', () => {
  const profile = { workAuth: { requiresSponsorshipNow: false, requiresSponsorshipFuture: true } };
  const radio = (label) => ({ label, type: 'radio', options: ['Yes', 'No'] });
  for (const q of [
    'Will you require Stripe to sponsor you for a US work permit now or in the future? *',
    'Do you now or in the future need Acme Corp to sponsor you for a visa to work in the United States?',
    'Will you require us to sponsor you for a work visa in the future?',
  ]) {
    assert.equal(F.classify(radio(q)).kind, 'sponsorship', q);
    assert.deepEqual(F.resolve(radio(q), profile), ['Yes'], q);
  }
  // No time given: Yes when you need it now or later (the owner's call, 2026-12-09).
  assert.deepEqual(F.resolve(radio('Will you require us to sponsor you for a work visa?'), profile), ['Yes']);
  for (const q of [
    'Will you require Stripe to sponsor you for a work permit in Canada now or in the future?',
    'Will you require Stripe to sponsor you for a UK work permit?',
  ])
    assert.notEqual(F.classify(radio(q)).kind, 'sponsorship', q);
});

test('"this country" and "the country where the job is located" read as the US; named countries stay blank', () => {
  const profile = { workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: true } };
  const yesno = (label) => ({ label, type: 'yesno', options: ['Yes', 'No'] });
  assert.deepEqual(F.resolve(yesno('Are you authorized to work in the country where the job is located?'), profile), ['Yes']);
  assert.deepEqual(F.resolve(yesno('Are you legally authorized to work in this country?'), profile), ['Yes']);
  assert.deepEqual(
    F.resolve(yesno('Will you now or in the future require sponsorship for employment visa status in this country?'), profile),
    ['Yes']
  );
  for (const q of [
    'Are you authorized to work in Canada?',
    'Will you now or in the future require sponsorship for employment visa status in Canada?',
  ])
    assert.deepEqual(F.resolve(yesno(q), profile), [], q);
});

test('location search: the city must lead and every profile part must appear', () => {
  const options = [
    'San Francisco, California, United States',
    'San Francisco Bay Area, California, United States',
    'San Francisco de Macorís, Duarte, Dominican Republic',
    'San Francisco, Córdoba, Argentina',
  ];
  assert.strictEqual(F.pickPlace(options, 'San Francisco, CA, USA'), 0);
  assert.strictEqual(F.pickPlace(options, 'San Francisco, California, United States of America'), 0);
  // A bare city is ambiguous here, so nothing is picked.
  assert.strictEqual(F.pickPlace(options, 'San Francisco'), -1);
  assert.strictEqual(F.pickPlace(['Portland, Oregon, United States', 'Portland, Maine, United States'], 'Portland, ME'), 1);
  assert.strictEqual(F.pickPlace(['Bogotá, Colombia'], 'Bogota, Colombia'), 0);
  assert.strictEqual(F.placeQuery('San Francisco, CA, USA'), 'San Francisco');
  assert.strictEqual(F.placeQuery(''), '');
});

test('date pickers get US-order text; start-date questions read the profile', () => {
  assert.strictEqual(F.usDate('2027-01-15'), '01/15/2027');
  assert.strictEqual(F.usDate('soon'), '');
  assert.deepStrictEqual(F.classify({ label: 'When can you start a new role?', type: 'text' }), {
    kind: 'profile',
    path: 'preferences.earliestStart',
  });
  assert.deepStrictEqual(F.classify({ label: 'Where are you currently located?', type: 'combo' }), {
    kind: 'profile',
    path: 'location',
  });
});

// ─── Education and experience from the profile ─────────────────────────────
const eduProfile = {
  education: [
    { school: 'University of California, Berkeley', degree: 'Bachelor of Science', field: 'Electrical Engineering and Computer Sciences', gpa: '3.6', startDate: '2018-08', endDate: '2022-05' },
    { school: 'Northeastern University', degree: 'M.S.', field: 'CS', gpa: '3.8/4.0', startDate: '2024-09', endDate: '2026-05' },
  ],
  experience: [
    { company: 'Old Co', title: 'Analyst', startDate: '2022-06', endDate: '2023-12', current: false },
    { company: 'Acme', title: 'Software Engineer', startDate: '2024-01', endDate: '', current: true },
  ],
};
const plain = (v) => [...v];

test('standalone education questions read the latest education entry, never the answer bank', () => {
  const answers = [{ question: 'School', answer: 'Stale saved answer' }];
  const r = (label, extra = {}) => plain(F.resolve({ label, type: 'text', ...extra }, eduProfile, answers));
  assert.deepEqual(r('School'), ['Northeastern University']);
  assert.deepEqual(r('What school do you attend?'), ['Northeastern University']);
  assert.deepEqual(r('Major'), ['CS', 'Computer Science']);
  assert.deepEqual(r('GPA'), ['3.8/4.0']);
  assert.deepEqual(r('GPA (out of 4.0)'), ['3.8']);
  assert.deepEqual(r('Cumulative GPA', { type: 'number' }), ['3.8']);
  assert.deepEqual(r('Expected graduation date'), ['05/2026']);
  assert.deepEqual(r('Graduation year'), ['2026']);
  assert.deepEqual(r('Expected graduation date', { placeholder: 'MM/YY' }), ['05/26']);
  assert.deepEqual(r('Current job title'), ['Software Engineer']);
  assert.deepEqual(r('Most recent employer'), ['Acme']);
  assert.equal(F.classify({ label: 'Degree', type: 'select' }).kind, 'education');
});

test('nothing in the profile leaves education questions empty', () => {
  for (const label of ['School', 'Degree', 'Major', 'GPA', 'Graduation date', 'Highest level of education', 'Current job title'])
    assert.deepEqual(plain(F.resolve({ label, type: 'text' }, {})), [], label);
  // A year-only end date doesn't invent a month.
  const yearOnly = { education: [{ school: 'X', endDate: '2026' }] };
  assert.deepEqual(plain(F.resolve({ label: 'Graduation date', type: 'text' }, yearOnly)), []);
  assert.deepEqual(plain(F.resolve({ label: 'Graduation year', type: 'text' }, yearOnly)), ['2026']);
  // A day picker needs a day.
  assert.deepEqual(plain(F.resolve({ label: 'Expected graduation date', type: 'text', datePicker: true }, eduProfile)), []);
  const withDay = { education: [{ school: 'X', endDate: '2026-05-15' }] };
  assert.deepEqual(plain(F.resolve({ label: 'Expected graduation date', type: 'text', datePicker: true }, withDay)), ['2026-05-15']);
});

test('degree levels and option wordings: own text, then abbreviations, then the level', () => {
  assert.equal(F.degreeLevel('B.S.'), 'bachelor');
  assert.equal(F.degreeLevel('BTech in CSE'), 'bachelor');
  assert.equal(F.degreeLevel('Master of Science'), 'master');
  assert.equal(F.degreeLevel('MBA'), 'mba');
  assert.equal(F.degreeLevel('Ph.D'), 'doctorate');
  assert.equal(F.degreeLevel('Associate’s'), 'associate');
  assert.equal(F.degreeLevel('Basket weaving'), null);
  const greenhouse = ["Associate's Degree", "Bachelor's Degree", 'Doctor of Philosophy (Ph.D.)', 'High School', "Master's Degree", 'Master of Business Administration (M.B.A.)', 'Other (Bootcamp, etc)'];
  const degree = (text) => F.resolve({ label: 'Degree', type: 'select' }, { education: [{ school: 'X', degree: text }] });
  assert.equal(greenhouse[F.pick(greenhouse, degree('M.S.'))], "Master's Degree");
  assert.equal(greenhouse[F.pick(greenhouse, degree('B.S.'))], "Bachelor's Degree");
  assert.equal(greenhouse[F.pick(greenhouse, degree('MBA'))], 'Master of Business Administration (M.B.A.)');
  assert.equal(greenhouse[F.pick(greenhouse, degree('PhD'))], 'Doctor of Philosophy (Ph.D.)');
  // The profile's own wording wins over a generic option.
  assert.equal(F.pick(['Bachelor of Science', 'Bachelor of Arts', "Bachelor's Degree"], degree('B.S.')), 0);
  // Two options for the same level and no closer wording: ambiguous, empty.
  assert.equal(F.pick(["Bachelor's", 'Bachelors Degree'], degree('B.A. Something')), -1);
  assert.equal(F.pick(greenhouse, degree('Certificate in Cooking')), -1);
  // Highest level across entries.
  const highest = F.resolve({ label: 'Highest level of education', type: 'select' }, eduProfile);
  assert.equal(greenhouse[F.pick(greenhouse, highest)], "Master's Degree");
});

test('schools and majors match only the same name', () => {
  const school = (s) => F.resolve({ label: 'School', type: 'combo' }, { education: [{ school: s }] });
  assert.equal(F.pick(['University of California - Berkeley', 'University of California - Davis'], school('University of California, Berkeley')), 0);
  assert.equal(F.pick(['The University of Texas at Austin'], school('University of Texas at Austin')), 0);
  assert.equal(F.pick(['Texas A&M University'], school('Texas A and M University')), 0);
  assert.equal(F.pick(['UC Berkeley'], school('University of California, Berkeley')), -1);
  const major = (s) => F.resolve({ label: 'Major', type: 'select' }, { education: [{ school: 'X', field: s }] });
  assert.equal(F.pick(['Computer Science', 'Engineering'], major('CS')), 0);
  assert.equal(F.pick(['Computer Science', 'Engineering'], major('Electrical Engineering and Computer Sciences')), -1);
});

test('which education entry and job answer a standalone question', () => {
  assert.equal(F.primaryEducation(eduProfile.education).school, 'Northeastern University');
  const inProgress = [{ school: 'Done', endDate: '2027-05' }, { school: 'Now', startDate: '2025-09', endDate: '' }];
  assert.equal(F.primaryEducation(inProgress).school, 'Now');
  assert.equal(F.highestEducation([{ school: 'A', degree: 'PhD', endDate: '2020' }, { school: 'B', degree: 'BS', endDate: '2024' }]).school, 'A');
  assert.equal(F.primaryEducation([]), undefined);
});

test('row dates: start/end labels and Month/Year boxes inside a dated group', () => {
  const row = { section: 'education', index: 1 };
  const month = { label: 'Month', type: 'select', row, safetyText: 'From', members: [] };
  assert.deepEqual(F.classify(month), { kind: 'row', field: 'startDate' });
  assert.equal(F.pick(['January', 'September', 'December'], F.resolve(month, eduProfile)), 1);
  const year = { label: 'Year', type: 'text', row, safetyText: 'To (Actual or Expected)' };
  assert.deepEqual(plain(F.resolve(year, eduProfile)), ['2026']);
  const wdMonth = { label: '', type: 'text', row, automationId: 'dateSectionMonth-input', boxId: 'formField-endDate' };
  assert.deepEqual(F.classify(wdMonth), { kind: 'row', field: 'endDate' });
  assert.equal(F.pick(['05'], F.resolve(wdMonth, eduProfile)), 0);
  const monthInput = { label: 'End date', type: 'month', row };
  assert.deepEqual(plain(F.resolve(monthInput, eduProfile)), ['2026-05']);
  // Labels that used to be manual inside a row.
  for (const [label, field] of [['Degree Type', 'degree'], ['Overall Result (GPA)', 'gpa'], ['Field of Study', 'field'], ['Graduation Date', 'endDate']])
    assert.deepEqual(F.classify({ label, type: 'text', row }), { kind: 'row', field }, label);
});

test('"I currently work here" is ticked only for the current job; other checkboxes stay protected', () => {
  const box = (index) => ({ label: 'I currently work here', type: 'checkbox', row: { section: 'experience', index } });
  assert.deepEqual(F.classify(box(1)), { kind: 'row', field: 'current' });
  assert.deepEqual(plain(F.resolve(box(1), eduProfile)), ['Checked']);
  assert.deepEqual(plain(F.resolve(box(0), eduProfile)), []);
  assert.equal(F.classify({ label: 'I agree to the terms', type: 'checkbox', row: { section: 'experience', index: 0 } }).kind, 'protected');
  assert.equal(F.classify({ label: 'I currently work here', type: 'checkbox' }).kind, 'protected', 'outside an experience row');
});

test('EEO, visa, work-authorization and source questions in their common wordings', () => {
  const profile = {
    eeo: { gender: 'Male', race: 'Asian', hispanicLatino: 'No', veteran: 'I am a protected veteran', disability: 'No' },
    workAuth: { visaStatus: 'f1_opt', authorizedUS: true },
    misc: { howDidYouHear: 'LinkedIn' },
  };
  const choose = (label, options, p = profile) => options[F.pick(options, F.resolve({ label, type: 'radio' }, p))];
  assert.equal(choose('What gender do you identify as?', ['Man', 'Woman', 'Non-binary']), 'Man');
  assert.equal(
    choose('Race/Ethnicity', ['Asian (Not Hispanic or Latino)', 'White (Not Hispanic or Latino)', 'Hispanic or Latino']),
    'Asian (Not Hispanic or Latino)'
  );
  assert.equal(
    choose('Race', ['Asian', 'White', 'Hispanic or Latino'], { eeo: { race: 'White', hispanicLatino: 'Yes' } }),
    'Hispanic or Latino'
  );
  assert.equal(
    choose('Disability Status', [
      'Yes, I have a disability (or previously had a disability)',
      'No, I do not have a disability and have not had one in the past',
      'I do not want to answer',
    ]),
    'No, I do not have a disability and have not had one in the past'
  );
  // Ashby's veteran wording.
  const ashbyVeteran = [
    'I identify as one or more of the classifications of protected veteran listed above',
    'I am not a protected veteran',
    'I decline to self-identify',
  ];
  assert.equal(choose('Veteran Status', ashbyVeteran), ashbyVeteran[0]);
  assert.equal(choose('Are you a protected veteran?', ashbyVeteran, { eeo: { veteran: 'decline' } }), ashbyVeteran[2]);
  assert.deepEqual(F.classify({ label: 'What is your current visa status?' }), { kind: 'visa' });
  assert.deepEqual(F.classify({ label: 'Do you have the legal right to work in the United States?' }), { kind: 'authorizedUS' });
  for (const label of ['How did you hear about OpenAI?', 'How did you hear about this position?', 'Where did you hear about us?'])
    assert.deepEqual(F.resolve({ label, type: 'text' }, profile), ['LinkedIn']);
});

test("Verizon's Workday disclosures (live, 2026-12-21): \"Please provide your …\" is answered from your EEO choices", () => {
  const profile = { eeo: { gender: 'Male', race: 'Asian', hispanicLatino: 'No', veteran: 'I am not a protected veteran', disability: 'No' } };
  const choose = (label, options, p = profile) => options[F.pick(options, F.resolve({ label, type: 'radio' }, p))];
  // Both were "Complete personally" (asked on the Queue page) though the
  // profile had them.
  assert.deepEqual(F.classify({ label: 'Please provide your Gender' }), { kind: 'eeo', field: 'gender' });
  assert.equal(choose('Please provide your Gender', ['Female', 'Male', 'Prefer Not to Say']), 'Male');
  assert.equal(choose('Please provide your Gender', ['Female', 'Male', 'Prefer Not to Say'], { eeo: { gender: 'Female' } }), 'Female');
  assert.deepEqual(F.classify({ label: 'Please provide your veteran status' }), { kind: 'eeo', field: 'veteran' });
  const verizonVeteran = ['I am a Protected Veteran', 'I am NOT a Protected Veteran', 'Prefer not to say'];
  assert.equal(choose('Please provide your veteran status', verizonVeteran), 'I am NOT a Protected Veteran');
  assert.equal(choose('Please provide your veteran status', verizonVeteran, { eeo: { veteran: 'I am a protected veteran' } }), 'I am a Protected Veteran');
  // The same question asked with the other verbs.
  for (const [label, field] of [
    ['Please specify your gender', 'gender'],
    ['Please share your gender identity', 'gender'],
    ['Tell us your gender', 'gender'],
    ['Please enter your veteran status', 'veteran'],
    ['Please provide your race/ethnicity', 'race'],
    ['Please provide your disability status', 'disability'],
    ['I identify my gender as', 'gender'],
    ['I identify my race as', 'race'],
    ['Are you of Hispanic, Latino, or Spanish origin?', 'hispanicLatino'],
  ])
    assert.deepEqual(F.classify({ label }), { kind: 'eeo', field }, label);
  assert.equal(choose('Are you of Hispanic, Latino, or Spanish origin?', ['Yes', 'No', 'I decline to self-identify']), 'No');
  // A sentence that only mentions it is no such question.
  assert.notDeepEqual(F.classify({ label: 'Please provide your veteran status documentation (DD-214)' }), { kind: 'eeo', field: 'veteran' });
  // Questions the profile doesn't answer stay yours.
  assert.notEqual(F.classify({ label: 'Are you currently an active military spouse, or has your spouse previously served in the U.S. Military?' }).kind, 'eeo');
});

test('field names inside other wordings fill from the profile', () => {
  const p = {
    identity: { firstName: 'Pat', lastName: 'Example', preferredName: 'P' },
    contact: { email: 'pat@example.invalid', phone: '555-0100' },
    links: { linkedin: 'https://example.invalid/in/pat', github: 'https://example.invalid/pat', website: 'https://pat.example' },
    address: { city: 'Boston', state: 'MA', country: 'United States', postalCode: '02115', line1: '1 Main St' },
    preferences: { salaryExpectation: '150000', earliestStart: '2026-06-01', relocate: true },
    misc: { over18: true },
  };
  for (const [label, want] of [
    ['What is your first name?', 'Pat'],
    ['Please enter your First Name *', 'Pat'],
    ['First Name (required)', 'Pat'],
    ['Last Name / Surname', 'Example'],
    ['Mobile Phone Number (include country code)', '+1 555-0100'],
    ['Your email address', 'pat@example.invalid'],
    ['Confirm Email Address', 'pat@example.invalid'],
    ['LinkedIn Profile URL', p.links.linkedin],
    ['Link to your LinkedIn', p.links.linkedin],
    ['GitHub URL (optional)', p.links.github],
    ['Personal website or blog', p.links.website],
    ['Zip / Postal Code', '02115'],
    ['Current City', 'Boston'],
    ['City, State', 'Boston, MA'],
    ['Street address', '1 Main St'],
    ['What are your salary expectations?', '150000'],
    ['Are you willing to relocate?', 'Yes'],
    ['Are you at least 18 years of age?', 'Yes'],
  ])
    assert.equal(F.resolve(field(label), p)[0], want, label);
  // Someone else's details, a second value, or a question about a field: never.
  for (const label of [
    'Referrer email',
    'Email of the employee who referred you',
    'Emergency contact phone',
    'Reference phone number',
    'Name of your reference',
    'Previous employer phone',
    'Legal Name (if different than above)',
    'Do you have a LinkedIn?',
    'Have you lived in this state for 2 years?',
    'Company website',
    'Opt in to SMS',
    'Statement of purpose',
  ])
    assert.deepEqual(F.resolve(field(label), p), [], label);
  // Asked from the profile's own country of citizenship (empty here).
  assert.equal(F.classify(field('Country of citizenship')).kind, 'citizenship');
  assert.deepEqual(F.resolve(field('Country of citizenship'), { workAuth: {} }), []);
  // Option lists: states and the US in their own spelling.
  assert.equal(F.pick(['Massachusetts', 'Maine'], F.resolve(field('State', { type: 'select', members: [] }), p)), 0);
  assert.equal(
    F.pick(['Canada', 'United States of America'], F.resolve(field('Country', { type: 'select', members: [] }), p)),
    1
  );
});

test('saved answers match other wordings, never other numbers, negations, technologies or employers', () => {
  const bank = [
    { question: 'Why are you interested in this role?', answer: 'Interest' },
    { question: 'How many years of professional experience do you have with Python?', answer: '5' },
    { question: 'Are you comfortable working in the office 3 days a week?', answer: 'Yes' },
    { question: 'Why do you want to work at Ramp?', answer: 'Ramp answer', company: 'ramp' },
  ];
  assert.equal(F.savedAnswer('Why are you interested in this position', bank), 'Interest');
  assert.equal(F.savedAnswer('How many years of experience do you have with Python?', bank), '5');
  assert.equal(F.savedAnswer('Are you comfortable working in office 3 days per week?', bank), 'Yes');
  for (const q of [
    'How many years of experience do you have with Java?',
    'Are you comfortable working in the office 4 days a week?',
    'Are you not comfortable working in the office 3 days a week?',
    'What interests you about our mission?',
  ])
    assert.equal(F.savedAnswer(q, bank), null, q);
  // A company's own answer only for that company.
  assert.equal(F.savedAnswer('Why do you want to work at Ramp?', bank, 'ramp'), 'Ramp answer');
  assert.equal(F.savedAnswer('Why do you want to work at Ramp?', bank, 'brex'), null);
  assert.equal(F.savedAnswer('Why do you want to work at Ramp?', bank), null);
  // Two different answers just as close: ambiguous, left empty.
  assert.equal(
    F.savedAnswer('Why are you interested in this job?', [
      { question: 'Why are you interested in this role?', answer: 'a' },
      { question: 'Why are you interested in this position?', answer: 'b' },
    ]),
    null
  );
});

test('a plain Yes/No picks the one option that only restates it', () => {
  assert.equal(F.pick(['Yes, I am authorized to work in the US', 'No, I am not'], ['Yes']), 0);
  assert.equal(F.pick(['Yes - I will need sponsorship', 'No - I will not need sponsorship'], ['No']), 1);
  assert.equal(F.pick(['Yes, now', 'Yes, in the future', 'No'], ['Yes']), -1);
  assert.equal(F.pick(['Yes, but only for 12 months', 'No'], ['Yes']), -1);
  assert.equal(F.pick(['Not sure', 'No'], ['No']), 1);
});

test('application systems, site domains and where their emails may come from', () => {
  assert.equal(pages.applySystem('careers-acme.icims.com'), 'icims');
  assert.equal(pages.applySystem('acme.taleo.net'), 'taleo');
  assert.equal(pages.applySystem('career8.successfactors.com'), 'successfactors');
  assert.equal(pages.applySystem('icims.com.evil.example'), '');
  assert.equal(pages.applySystem('careers.acme.com'), '');
  assert.equal(pages.siteDomain('careers.acme.com'), 'acme.com');
  assert.equal(pages.siteDomain('jobs.acme.co.uk'), 'acme.co.uk');
  assert.equal(pages.siteDomain('localhost'), '');
  assert.deepEqual(pages.mailDomains('https://careers-acme.icims.com/jobs/1'), ['icims.com']);
  assert.deepEqual(pages.mailDomains('https://www.tesla.com/careers/apply'), ['tesla.com']);
  assert.deepEqual(pages.mailDomains('http://www.tesla.com/careers/apply'), []);
  assert.deepEqual(pages.linkHosts('https://careers.acme.com/verify'), ['acme.com']);
  assert.ok(pages.hostWithin('https://login.acme.com/activate', ['acme.com']));
  assert.ok(!pages.hostWithin('https://acme.com.evil.example/activate', ['acme.com']));
});

test('AI drafts: only open free-text questions, never ones only you can answer', () => {
  const q = (label, type = 'textarea', extra = {}) => ({ label, type, kind: F.classify({ label, type }).kind, ...extra });
  const open = [
    q('Why do you want to work at Stripe?'),
    q('Tell us about a project you are proud of'),
    q('Describe a technical challenge you solved.'),
    q('What interests you about this role?', 'text'),
  ];
  const closed = [
    q('Will you now or in the future require visa sponsorship?'),
    q('Are you legally authorized to work in the United States?', 'text'),
    q('What are your salary expectations?'),
    q('Are you willing to relocate?'),
    q('How did you hear about us?', 'text'),
    q('Have you worked for Stripe before?'),
    q('How many years of experience do you have with Go?', 'text'),
    q('Cover letter'),
    q('Anything else you would like us to know?'),
    q('LinkedIn profile', 'text'),
    q('Gender'),
    q('Preferred first name', 'text'),
    q('Why us?', 'textarea', { maxLength: 10 }),
    { label: 'Why Stripe?', type: 'select', kind: 'question' },
  ];
  assert.deepEqual(F.draftCandidates([...open, ...closed]).map((x) => x.label), open.map((x) => x.label));
  const many = Array.from({ length: 12 }, (_, i) => q('Describe project number ' + i));
  assert.equal(F.draftCandidates(many).length, 8);
  assert.equal(F.draftable('Why do you want to join us?'), true);
  assert.equal(F.draftable('Do you require sponsorship now or in the future?'), false);
  assert.equal(F.draftable(''), false);
});

test('Current company: the current job, else the latest one with a note when it has ended', () => {
  const company = (experience) => F.resolve(field('Current company'), { experience });
  const ended = company([
    { company: 'Acme Labs', startDate: '2026-04', endDate: '2026-07' },
    { company: 'Beta Co', startDate: '2026-01', endDate: '2026-04' },
  ]);
  assert.deepEqual([...ended], ['Acme Labs']);
  assert.match(ended.note, /most recent job/);
  const now = company([
    { company: 'Acme Labs', startDate: '2026-04', endDate: '2026-07' },
    { company: 'Now Inc', startDate: '2026-08', current: true },
  ]);
  assert.deepEqual([...now], ['Now Inc']);
  assert.equal(now.note, undefined);
  assert.equal(company([{ company: 'Open Co', startDate: '2026-09', endDate: '' }]).note, undefined);
  assert.deepEqual(company([]), []);
});

test('Website: your website, else your portfolio, else your GitHub, saying which', () => {
  const site = (links) => F.resolve(field('Website link', { type: 'url' }), { links });
  assert.deepEqual([...site({ website: 'https://pat.example.com', portfolio: 'https://p.example' })], ['https://pat.example.com']);
  const portfolio = site({ portfolio: 'https://p.example', github: 'https://github.com/pat' });
  assert.deepEqual([...portfolio], ['https://p.example']);
  assert.match(portfolio.note, /portfolio/);
  assert.match(site({ github: 'https://github.com/pat' }).note, /GitHub/);
  assert.deepEqual(site({}), []);
});

test('an upload prompt that lists file types still counts as a prompt, so the section names the document', () => {
  const upload = (label, section) => F.classify({ type: 'file', label, section }).kind;
  assert.equal(upload('Drop or select (.doc / .docx / .pdf)', 'Résumé'), 'resume');
  assert.equal(upload('Drop or select (.doc / .docx / .pdf)', 'Cover letter'), 'coverLetter');
  assert.equal(upload('Upload a file .pdf, .docx', 'Resume/CV'), 'resume');
  // A prompt under another document's heading stays yours.
  assert.equal(upload('Drop or select (.pdf)', 'Transcript'), 'protected');
  assert.equal(upload('Upload your portfolio (.pdf)', 'Resume'), 'protected');
});

test('text-message consent is answered from the profile choice alone, and only when it is about texts alone', () => {
  const radio = (label, options = ['Yes', 'No']) => field(label, { type: 'radio', options });
  const box = (label) => field(label, { type: 'checkbox' });
  const yes = { preferences: { textMessages: true } };
  const no = { preferences: { textMessages: false } };
  const sms = radio('Do you consent to receiving SMS messages?');
  assert.equal(F.classify(sms).kind, 'textConsent');
  assert.equal(F.pick(sms.options, F.resolve(sms, yes)), 0);
  assert.equal(F.pick(sms.options, F.resolve(sms, no)), 1);
  // Not set: left for you, never a saved answer.
  assert.deepEqual(F.resolve(sms, {}, [{ question: sms.label, answer: 'Yes' }]), []);
  // Rippling's wording: the choices say more than Yes / No.
  const rippling = radio(
    'Check Yes or No to indicate your agreement to receive text message updates from NeoSigma regarding your job application. Frequency may vary. Message and data rates may apply. Reply HELP for assistance. Reply STOP to opt out of future messaging.',
    ['Yes - I consent to receiving text messages', 'No - I do not consent to receiving text messages']
  );
  assert.equal(F.classify(rippling).kind, 'textConsent');
  assert.equal(F.pick(rippling.options, F.resolve(rippling, yes)), 0);
  assert.equal(F.pick(rippling.options, F.resolve(rippling, no)), 1);
  // An opt-in box is ticked for yes and left alone for no.
  const optIn = box('I agree to receive text messages about my application');
  assert.equal(F.classify(optIn).kind, 'textConsent');
  assert.deepEqual(F.resolve(optIn, yes), ['Checked']);
  assert.deepEqual(F.resolve(optIn, no), []);
  // Greenhouse's smsConsent box (the adapter names it "SMS consent").
  assert.equal(F.classify(box('SMS consent')).kind, 'textConsent');
  // Anything more than texts stays yours, whatever the profile says.
  for (const d of [
    box('I agree to the Terms of Service and Privacy Policy and to receive text messages'),
    box('I consent to receive calls and text messages, including by autodialer'),
    box('Send me marketing texts and promotions'),
    box('I consent to receive email and SMS updates'),
    radio('Can we contact you on WhatsApp or by text message?'),
    box('I certify my answers are true and agree to receive SMS updates'),
    field('Mobile number for SMS updates', { type: 'tel' }),
  ]) {
    assert.notEqual(F.classify(d).kind, 'textConsent', d.label);
    if (d.type !== 'tel') assert.deepEqual(F.resolve(d, yes), [], d.label);
  }
});

test('in-office questions: full-time, hybrid and plain ones are answered from the profile, mixed ones stay yours', () => {
  const radio = (label) => ({ label, type: 'radio', options: ['Yes', 'No'] });
  const full = radio('Are you willing to work in-office 5 days a week in San Francisco?');
  const hybrid = radio('Are you open to a hybrid schedule (3 days on-site)?');
  const plain = radio('Are you willing to work onsite?');
  const inPerson = radio('This role is in-person. Are you able to work from our SF office?');
  assert.deepEqual(F.classify(full), { kind: 'office', scope: 'full' });
  assert.deepEqual(F.classify(hybrid), { kind: 'office', scope: 'hybrid' });
  assert.deepEqual(F.classify(plain), { kind: 'office', scope: 'any' });
  assert.deepEqual(F.classify(inPerson), { kind: 'office', scope: 'any' });
  for (const mixed of [
    'Are you willing to relocate and work on-site?',
    'How many days a week can you work in the office?',
    'Do you require visa sponsorship to work on-site?',
    'Are you willing to travel to client sites?',
  ])
    assert.notEqual(F.classify(radio(mixed)).kind, 'office', mixed);
  const answer = (d, preferences) => F.resolve(d, { preferences })[0] || null;
  // Remote only: No to all of them.
  for (const d of [full, hybrid, plain]) assert.equal(answer(d, { workMode: 'remote' }), 'No');
  // Hybrid but not full-time: Yes to hybrid, No to full-time, the plain one is left to you.
  const hybridOnly = { workMode: 'hybrid', inOffice: false };
  assert.equal(answer(hybrid, hybridOnly), 'Yes');
  assert.equal(answer(full, hybridOnly), 'No');
  assert.equal(answer(plain, hybridOnly), null);
  // Full-time in the office: Yes to all.
  for (const d of [full, hybrid, plain, inPerson]) assert.equal(answer(d, { workMode: 'any', inOffice: true }), 'Yes');
  // Nothing set: nothing filled.
  for (const d of [full, hybrid, plain]) assert.equal(answer(d, {}), null);
  // Never drafted by AI.
  assert.equal(F.draftable('Are you willing to work in-office 5 days a week?'), false);
});

test("Flatiron Health's questions: sponsorship wording, follow-up, relocation, past employers and current employer", () => {
  const combo = (label, options = ['Yes', 'No']) => ({ label, type: 'combo', options });
  const profile = {
    workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: true },
    preferences: { relocate: true, workMode: 'hybrid', inOffice: false },
    experience: [
      { company: 'Acme Corp', title: 'SWE Intern', current: false, endDate: '2025-08' },
      { company: 'State University Lab', title: 'Research Assistant', endDate: '2024-05' },
    ],
  };
  const answer = (label, p = profile, options) => F.resolve(combo(label, options), p)[0] || null;
  assert.equal(answer('Do you now, or will you in the future, require sponsorship to work in the United States? (e.g. F-1, OPT-EAD, H-1B, etc.)'), 'Yes');
  assert.equal(
    answer('If yes you will require sponsorship: Are you willing to answer questions to help the company evaluate potential sponsorship of a work visa?'),
    'Yes'
  );
  assert.equal(answer('Are you willing to relocate to the preferred primary location of the position?', profile, ['Yes', 'No', 'Currently living in preferred primary location']), 'Yes');
  assert.equal(answer('Have you ever worked for Flatiron Health before?'), 'No');
  assert.equal(answer('Do you now or have you ever worked for Roche or a Roche subsidiary?'), 'No');
  // Yes, said the way the options say it ("Yes, I am a former employee"),
  // else a plain Yes.
  for (const q of ['Have you ever worked for Acme Corp?', 'Are you a former employee of Acme?']) {
    const v = F.resolve(combo(q), profile);
    assert.ok(v.includes('Yes') && /^Yes, I am a (?:former|current) employee$/.test(v[0]), q);
  }
  assert.equal(answer('Does your current employer have any restrictions on your ability to work as a part time or full time employee at Flatiron Health?'), 'No');
  assert.equal(answer('Do you currently work for an oncology data provider, EMR company, BioPharma company, contract research organization (CRO), or OncoEMR customer?'), 'No');
  assert.equal(answer('Are you currently employed?'), 'No');
  // With a current job, questions about it stay yours; "employed" is Yes.
  const working = { ...profile, experience: [{ company: 'Initech', title: 'Engineer', current: true }] };
  assert.equal(answer('Does your current employer have any restrictions on your ability to work here?', working), null);
  assert.equal(answer('Are you currently employed?', working), 'Yes');
  // No work history at all: nothing to go on.
  assert.equal(answer('Have you ever worked for Flatiron Health before?', { ...profile, experience: [] }), null);
  // No sponsorship answers in the profile: the follow-up stays yours.
  assert.equal(answer('If yes you will require sponsorship: Are you willing to answer questions to help the company evaluate potential sponsorship of a work visa?', { workAuth: {} }), null);
  // Still yours: notices to acknowledge, relocation at your own expense, relatives.
  assert.equal(F.classify(combo('Please select "Acknowledge" below to signify that you have read and understand this notice.', ['Acknowledge'])).kind, 'protected');
  assert.equal(answer('Are you willing to relocate at your own expense?'), null);
  assert.equal(answer('Do you have any relatives working at Flatiron Health?'), null);
});

test('AI choice answers: only questions no rule settles, never sensitive ones; prompts dropped from options', () => {
  const q = (label, type = 'combo') => ({ label, type, kind: F.classify({ label, type, options: ['Yes', 'No'] }).kind });
  const open = [
    q('Do you have relatives currently working at Flatiron Health?'),
    q('Do you have a bachelor\'s degree in Computer Science?', 'select'),
    q('Are you comfortable working in a fast-paced startup?', 'radio'),
  ];
  const closed = [
    q('Do you require visa sponsorship?'),
    q('Are you legally authorized to work in the United States?'),
    q('Gender'),
    q('Please select "Acknowledge" below to confirm you read this notice'),
    q('How did you hear about us?'),
    q('How many years of experience do you have with Python?'),
    q('Have you ever worked for Flatiron Health before?'), // a rule answers it
    q('Why do you want to work here?', 'textarea'),
  ];
  assert.deepEqual(F.choiceCandidates([...open, ...closed]).map((x) => x.label), open.map((x) => x.label));
  assert.deepEqual(F.realOptions(['Select...', 'Yes', 'No', '', 'Choose one']), ['Yes', 'No']);
});

test('person questions: preferred names, "the country you are applying to", U.S. person and citizenship', () => {
  const f1 = {
    identity: { firstName: 'Dev', lastName: 'Rao', preferredName: '' },
    workAuth: { authorizedUS: true, requiresSponsorshipNow: true, requiresSponsorshipFuture: true, visaStatus: 'f1_opt', citizenship: 'India' },
  };
  const card = { ...f1, workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: false, visaStatus: 'permanent_resident' } };
  const choice = (label, options = ['Yes', 'No']) => ({ label, type: 'combo', options });
  const one = (d, p) => F.resolve(d, p)[0] ?? null;
  // Preferred first name: yours, else your first name (with a note saying so).
  const first = F.resolve(field('Preferred First Name'), f1);
  assert.deepEqual([...first], ['Dev']);
  assert.match(first.note, /first name/);
  assert.equal(one(field('Preferred First Name'), { ...f1, identity: { ...f1.identity, preferredName: 'D' } }), 'D');
  // "If different": left empty, never your legal name again.
  const last = field('Preferred Last Name (if different from legal last name)');
  assert.equal(F.classify(last).kind, 'ifDifferent');
  assert.deepEqual(F.resolve(last, f1), []);
  // "The country you are applying to" reads as the US.
  assert.equal(one(choice('Do you have the right to work in the country you are applying to?'), f1), 'Yes');
  assert.equal(one(choice('Will you now or in the future require sponsorship in the country you are applying to?'), f1), 'Yes');
  assert.equal(one(choice('Will you now or in the future require sponsorship in the country you are applying to?'), card), 'No');
  // U.S. person (export control): from the visa status.
  const usPerson = choice(
    'Are you a U.S. citizen or national, U.S. lawful permanent resident, refugee admitted under 8 U.S.C. 1157, or asylee granted under 8 U.S.C. 1158?'
  );
  assert.equal(F.classify(usPerson).kind, 'usPerson');
  assert.equal(one(usPerson, f1), 'No');
  assert.equal(one(usPerson, card), 'Yes');
  assert.equal(one(usPerson, { workAuth: {} }), null);
  // The follow-up: your country, or "N/A" for a U.S. person.
  const country = choice(
    "If no, please identify your most recent country of citizenship or permanent residency. If yes, select 'N/A'.",
    ['N/A', 'Canada', 'India', 'United States']
  );
  assert.equal(F.pick(country.options, F.resolve(country, f1)), 2);
  assert.equal(F.pick(country.options, F.resolve(country, card)), 0);
  assert.deepEqual(F.resolve(country, { workAuth: { visaStatus: 'f1_opt' } }), []);
  // Salary stays yours.
  assert.equal(F.draftable('What salary range are you comfortable with for this role?'), false);
});

test('Workday rows the page filled: each takes the profile entry it holds, blanks take the rest', () => {
  const p = {
    experience: [
      { company: 'Acme', title: 'Engineer', current: true },
      { company: 'Globex', title: 'Intern', current: false },
      { company: 'Initech', title: 'Analyst', current: false },
    ],
  };
  const rowA = { name: 'A' },
    rowB = { name: 'B' },
    rowC = { name: 'C' },
    rowD = { name: 'D' };
  const box = (rowElement, index, label, shown = '') => ({ label, type: 'text', row: { section: 'experience', index }, rowElement, shown });
  const fields = [
    // Row 0 holds Globex (the page's own order), row 1 a company you never listed.
    box(rowA, 0, 'Company', 'Globex'),
    box(rowA, 0, 'Job Title', 'Intern'),
    box(rowB, 1, 'Company', 'Hooli'),
    box(rowC, 2, 'Company'),
    box(rowC, 2, 'Job Title'),
    box(rowD, 3, 'Job Title', 'Analyst'),
  ];
  const rows = F.matchRows(fields, p, (d) => d.shown);
  assert.equal(rows.get(rowA), 1);
  assert.equal(rows.get(rowB), -1);
  assert.equal(rows.get(rowD), 2);
  // The blank row takes the entry no filled row holds.
  assert.equal(rows.get(rowC), 0);
  // Nothing filled anywhere: the usual order.
  const blank = F.matchRows(fields.map((d) => ({ ...d, shown: '' })), p, (d) => d.shown);
  assert.deepEqual([rowA, rowB, rowC, rowD].map((r) => blank.get(r)), [0, 1, 2, 3]);
});

test('questions worded their own way still fill from the profile: phone type, state names, how you heard', () => {
  const p = { contact: { phone: '617 555 0100' }, address: { state: 'MA' }, misc: { howDidYouHear: 'LinkedIn' } };
  // "Phone Device Type": your phone, as a mobile.
  for (const label of ['Phone Device Type', 'Phone Type', 'Type of phone', 'Device Type'])
    assert.deepEqual(F.classify({ label, type: 'combo' }), { kind: 'profile', path: 'contact.phoneType' }, label);
  const type = F.resolve({ label: 'Phone Device Type', type: 'combo' }, p);
  assert.equal(F.pick(['Home', 'Mobile', 'Work'], type), 1);
  assert.equal(F.pick(['Home Phone', 'Personal Cell', 'Work Phone'], type), 1);
  assert.deepEqual(F.resolve({ label: 'Phone Device Type', type: 'combo' }, {}), []);
  // A Workday "State" dropdown (no option list until it opens): "MA" is Massachusetts.
  const state = F.resolve({ label: 'State', type: 'combo' }, p);
  assert.equal(F.pick(['Maine', 'Massachusetts', 'Michigan'], state), 1);
  // "LinkedIn" fits the one option that names it.
  const heard = F.resolve({ label: 'How Did You Hear About Us?', type: 'combo' }, p);
  assert.deepEqual(heard, ['LinkedIn']);
  assert.equal(F.pick(['Company Website', 'Job Board - LinkedIn', 'Employee Referral'], heard), 1);
  assert.equal(F.pick(['LinkedIn Job Posting', 'LinkedIn Recruiter Message'], heard), -1, 'two options name it: ambiguous');
  assert.equal(F.pick(['Company Website', 'Indeed'], heard), -1);
  // Loose matching is only for how you heard: a state stays exact.
  assert.equal(F.pick(['North Massachusetts Region'], state), -1);
});

test('choices the profile answers in other words go to the AI; fact boxes are looked up in the profile', () => {
  const heard = { label: 'How did you hear about us?', type: 'combo', kind: 'profile' };
  assert.deepEqual(F.choiceCandidates([heard]), []);
  assert.deepEqual(F.choiceCandidates([{ ...heard, retry: true }]).map((x) => x.label), [heard.label]);
  assert.deepEqual(F.choiceCandidates([{ label: 'Were you referred by an employee?', type: 'combo', kind: 'question' }]), []);

  const q = (label, type = 'text') => ({ label, type, kind: F.classify({ label, type }).kind });
  const asked = [
    q('Which state do you currently reside in?'),
    q('Mobile #'),
    q('Your current place of residence'),
  ];
  const refused = [
    q('Reference phone number'),
    q('Emergency contact name'),
    q('Why do you want to work here?'),
    q('Describe your last project', 'textarea'),
    q('Gender'),
    q('What are your salary expectations?'),
  ];
  const got = F.lookupCandidates([...asked, ...refused]).map((x) => x.label);
  for (const r of refused) assert.ok(!got.includes(r.label), r.label);
  for (const a of asked.filter((x) => x.kind === 'question')) assert.ok(got.includes(a.label), a.label);

  // The AI names a path; the value comes from the profile.
  const p = { address: { state: 'MA', city: 'Boston' }, contact: { phone: '617 555 0100' } };
  const state = F.lookupValues({ label: 'Which state do you currently reside in?', type: 'text' }, p, 'address.state');
  assert.deepEqual([...state], ['MA']);
  assert.equal(state.from, 'state');
  assert.deepEqual(F.lookupValues({ label: 'x', type: 'text' }, p, 'eeo.gender'), []);
  assert.deepEqual(F.lookupValues({ label: 'x', type: 'text' }, p, 'address.postalCode'), []);
});

test('the summary keeps a dropdown or search picker’s options for the job board, up to 250', () => {
  const states = Array.from({ length: 60 }, (_, i) => 'State ' + i);
  const s = F.autoSummary(
    [
      { label: 'State', type: 'combo', group: 'Needs you', required: true, value: '', options: ['Select One', ...states] },
      { label: 'How Did You Hear About Us?', type: 'text', picker: true, group: 'Needs you', required: true, value: '', options: ['Job Board', 'Company Website'] },
      { label: 'City', type: 'text', group: 'Needs you', required: true, value: '', options: ['ignored'] },
    ],
    { url: 'https://example.invalid' }
  );
  const by = Object.fromEntries(s.fields.map((f) => [f.label, f]));
  assert.equal(by.State.options.length, 60);
  assert.equal(by.State.options[0], 'State 0');
  assert.deepEqual(by['How Did You Hear About Us?'].options, ['Job Board', 'Company Website']);
  assert.equal(by.City.options, undefined);
  assert.equal(F.realOptions(states).length, 30, 'the AI still gets 30');
  assert.deepEqual(F.realOptions(['Yes', 'Yes', 'No']), ['Yes', 'No']);
});

test('languages, licenses, a clearance, a driver\'s license, travel and notice period come from the profile', () => {
  const radio = (label, options = ['Yes', 'No']) => ({ label, type: 'radio', options });
  const select = (label, options) => ({ label, type: 'select', options });
  const p = {
    workAuth: { visaStatus: 'f1_opt', clearance: 'none' },
    languages: [
      { name: 'English', level: 'fluent' },
      { name: 'Hindi', level: 'native' },
      { name: 'Farsi', level: 'conversational' },
    ],
    certifications: ['FINRA Series 7', 'AWS Certified Solutions Architect'],
    preferences: { travel: 25, noticeWeeks: 2 },
    misc: { driversLicense: true },
  };
  const one = (d, profile = p) => F.resolve(d, profile)[0] ?? null;

  // Languages: yes/no by name and level, a level list, a typed list.
  assert.equal(one(radio('Do you speak Hindi?')), 'Yes');
  assert.equal(one(radio('Are you fluent in English?')), 'Yes');
  assert.equal(one(radio('Are you a native English speaker?')), 'No');
  assert.equal(one(radio('Do you speak Spanish?')), 'No');
  assert.equal(one(radio('Are you fluent in Persian?')), 'No');
  assert.equal(one(radio('Do you have conversational Persian?')), 'Yes');
  assert.equal(one(radio('Do you speak Spanish or Hindi?')), 'Yes');
  assert.equal(one(radio('Are you proficient in Python?')), null);
  assert.equal(F.classify(radio('Are you proficient in Python?')).path, undefined);
  const level = select('Hindi proficiency', ['Select...', 'Basic', 'Conversational', 'Fluent', 'Native or bilingual']);
  assert.equal(level.options[F.pick(level.options, F.resolve(level, p))], 'Native or bilingual');
  assert.equal(one({ label: 'What languages do you speak?', type: 'text' }), 'English (fluent), Hindi (native), Farsi (conversational)');
  // Nothing listed: left for you.
  assert.equal(one(radio('Do you speak Spanish?'), {}), null);

  // Licenses and certifications.
  assert.equal(one(radio('Do you hold an active FINRA Series 7 license?')), 'Yes');
  assert.equal(one(radio('Are you Series 7 registered?')), 'Yes');
  assert.equal(one(radio('Are you a CFA charterholder?')), 'No');
  assert.equal(one(radio('Do you have any certifications?')), 'Yes');
  // Shares a word with one of yours: the AI decides, with your list.
  assert.equal(one(radio('Do you hold an AWS certification?')), null);
  assert.equal(F.classify(radio('Do you hold an AWS certification?')).ask, true);
  assert.equal(one(radio('Do you hold your Series 7 and Series 63 licenses?')), null);
  // None held; not filled in.
  assert.equal(one(radio('Do you have any professional certifications?'), { certifications: [] }), 'No');
  assert.equal(one(radio('Are you a CFA charterholder?'), { certifications: [] }), 'No');
  assert.equal(one(radio('Are you a CFA charterholder?'), {}), null);
  assert.equal(one({ label: 'Certifications', type: 'text' }), 'FINRA Series 7, AWS Certified Solutions Architect');
  assert.equal(one({ label: 'Certifications', type: 'text' }, { certifications: [] }), 'None');
  // Agreements and plans stay what they were.
  assert.equal(F.classify({ label: 'I certify that the information above is true', type: 'checkbox' }).kind, 'protected');
  assert.notEqual(F.classify(radio('Are you willing to obtain your Series 7 within 90 days?')).path, 'certifications');

  // A security clearance: none held, and on a visa it can't be had.
  assert.equal(one(radio('Do you have an active security clearance?')), 'No');
  assert.equal(one(radio('Are you able to obtain a security clearance?')), 'No');
  assert.equal(one(radio('Are you able to obtain a security clearance?'), { workAuth: { visaStatus: 'citizen' } }), null);
  assert.equal(one(radio('Do you hold an active TS/SCI clearance?'), { workAuth: { clearance: 'secret' } }), 'No');
  assert.equal(one(radio('Do you hold an active Secret clearance?'), { workAuth: { clearance: 'ts_sci' } }), 'Yes');
  const levels = select('What is your current security clearance level?', ['None', 'Secret', 'Top Secret', 'TS/SCI']);
  assert.equal(levels.options[F.pick(levels.options, F.resolve(levels, { workAuth: { clearance: 'top_secret' } }))], 'Top Secret');
  assert.equal(F.choosable('Do you have an active security clearance?', true), false);

  // A driver's license, alone.
  assert.equal(one(radio("Do you have a valid driver's license?")), 'Yes');
  assert.equal(one(radio("Do you have a valid driver's license and reliable transportation?")), null);
  assert.notEqual(F.classify({ label: "Driver's license number", type: 'text' }).path, 'misc.driversLicense');

  // Travel: at most 25%.
  assert.equal(one(radio('Are you willing to travel up to 25% of the time?')), 'Yes');
  assert.equal(one(radio('Are you willing to travel up to 50% of the time?')), 'No');
  assert.equal(one(radio('Are you willing to travel?')), 'Yes');
  assert.equal(one(radio('Are you comfortable with frequent travel?')), null);
  assert.equal(one(radio('Are you willing to travel?'), { preferences: { travel: 0 } }), 'No');
  assert.equal(one(radio('Are you willing to travel to our New York office for an onsite interview?')), null);
  const travel = select('How much are you willing to travel?', ['0%', 'Up to 25%', 'Up to 50%', '75%+']);
  assert.equal(travel.options[F.pick(travel.options, F.resolve(travel, p))], 'Up to 25%');

  // Notice period: two weeks.
  assert.equal(one({ label: 'What is your notice period?', type: 'text' }), '2 weeks');
  const notice = select('Notice period', ['Immediately', '2 weeks', '1 month', '2 months', '3 months']);
  assert.equal(notice.options[F.pick(notice.options, F.resolve(notice, p))], '2 weeks');
  assert.equal(one(radio('Do you have a notice period?')), 'Yes');
  assert.equal(one({ label: 'What is your notice period?', type: 'text' }, { preferences: { noticeWeeks: 0 } }), 'None (available immediately)');

  // A field lookup may name them; a choice the profile didn't settle may go to the AI.
  assert.equal(F.lookupValues({ label: 'Spoken languages and level', type: 'text' }, p, 'languages')[0], 'English (fluent), Hindi (native), Farsi (conversational)');
  assert.equal(F.lookupValues({ label: 'Required notice', type: 'text' }, p, 'preferences.noticeWeeks')[0], '2 weeks');
  assert.deepEqual(F.choiceCandidates([{ label: 'Do you hold an AWS certification?', type: 'radio', kind: 'profile', retry: true }]).length, 1);
});


test('Eightfold and Phenom wordings: a title over help text, race as boxes, the employer named at the end, declines, preferred-name Yes/No, a resume sentence', () => {
  // "Veteran Status<br>If you believe you belong to … by selecting the box":
  // the first line decides; the whole reads like an agreement.
  const veteran = { label: 'Veteran StatusIf you believe you belong to any of the categories of protected veterans listed above, please indicate by selecting the appropriate box below.', labelLead: 'Veteran Status', safetyText: 'please indicate by selecting the appropriate box below', type: 'combo' };
  assert.deepEqual(F.classify(veteran), { kind: 'eeo', field: 'veteran' });
  assert.equal(F.classify({ ...veteran, labelLead: '' }).kind, 'protected');
  // A first line that is no known question changes nothing.
  assert.equal(F.classify({ label: 'Terms I agree to the terms of this application', labelLead: 'Terms', type: 'checkbox' }).kind, 'protected');
  // Race as a group of boxes named only by its section.
  const race = { label: 'Application questions', type: 'checkbox', members: [1, 2, 3, 4, 5, 6, 7], options: ['American Indian or Alaskan Native', 'Asian', 'Black or African American', 'Hispanic or Latino', 'Native Hawaiian or Other Pacific Islander', 'White (Not of Hispanic Origin)', 'Do not wish to identify'] };
  assert.deepEqual(F.classify(race), { kind: 'eeo', field: 'race' });
  const declined = F.resolve(race, { eeo: { race: 'decline' } });
  assert.equal(race.options[F.pick(race.options, declined)], 'Do not wish to identify');
  // "… for PayPal?", "… by PayPal?": the employer at the end changes nothing.
  assert.deepEqual(F.classify({ label: 'Are you legally authorized to work in the United States for PayPal?', type: 'combo' }), { kind: 'authorizedUS' });
  assert.deepEqual(F.classify({ label: 'Will you now or in the future require work sponsorship by PayPal?', type: 'combo' }), { kind: 'sponsorship', when: 'either' });
  // A place still isn't stripped as if it were an employer.
  assert.equal(F.classify({ label: 'Are you legally authorized to work in the United States for the next 3 years?', type: 'combo' }).kind, 'manual');
  // Eightfold's decline wordings.
  const vet = ['I IDENTIFY AS ONE OR MORE OF THE CLASSIFICATIONS OF PROTECTED VETERANS LISTED ABOVE', 'I IDENTIFY AS A VETERAN, JUST NOT A PROTECTED VETERAN', 'I AM NOT A VETERAN', 'I DO NOT WISH TO SELF-IDENTIFY'];
  assert.equal(vet[F.pick(vet, F.resolve({ label: 'Veteran Status', type: 'select', options: vet }, { eeo: { veteran: 'decline' } }))], 'I DO NOT WISH TO SELF-IDENTIFY');
  const gender = ['Female', 'Male', 'Non binary', 'Not declared'];
  assert.equal(gender[F.pick(gender, F.resolve({ label: 'Gender:', type: 'select', options: gender }, { eeo: { gender: 'decline' } }))], 'Not declared');
  // "I have a preferred name": Yes / No, never the name typed in.
  const preferred = { label: 'I have a preferred name', type: 'select', options: ['Please Select', 'Yes', 'No'] };
  assert.deepEqual(F.resolve(preferred, { identity: { firstName: 'Pat' } }), ['No']);
  assert.deepEqual(F.resolve(preferred, { identity: { firstName: 'Patricia', preferredName: 'Pat' } }), ['Yes']);
  // A sentence that says to upload your resume is the resume box; one that
  // names another document isn't.
  assert.equal(F.classify({ label: '* Make completing your job application easier by uploading your resume or CV.', type: 'file' }).kind, 'resume');
  assert.equal(F.classify({ label: 'Please upload your transcript and resume', type: 'file' }).kind, 'protected');
});

test('wordings from a real local auto-apply run (2026-12-09): language boxes, city and state, notice period in a text area', () => {
  const p = { languages: [{ name: 'English', level: 'fluent' }, { name: 'Hindi', level: 'native' }], address: { city: 'Boston', state: 'MA' }, preferences: { noticeWeeks: 2 } };
  // Lever's "Language Skill(s) (Check all that apply)": the languages you speak.
  const langs = { label: 'Language Skill(s) (Check all that apply)✱', type: 'checkbox', members: [1, 2, 3, 4, 5], options: ['English', 'Spanish', 'French', 'Hindi', 'Mandarin'] };
  assert.equal(F.classify(langs).mode, 'boxes');
  assert.deepEqual(F.resolve(langs, p), ['English; Hindi']);
  assert.deepEqual(F.resolve({ ...langs, options: ['Spanish', 'French', 'German'] }, p), []);
  // A box group that isn't languages stays an agreement or yours.
  assert.notEqual(F.classify({ label: 'Which of these apply?', type: 'checkbox', members: [1, 2, 3], options: ['Python', 'Java', 'Go'] }).path, 'languages');
  // Stripe: "If located in the US, in what city and state do you reside?"
  assert.deepEqual(F.resolve({ label: 'If located in the US, in what city and state do you reside?', type: 'text' }, p), ['Boston, MA']);
  // Pinpoint asks the notice period in a text area.
  assert.deepEqual(F.resolve({ label: 'What is your notice period?', type: 'textarea' }, p), ['2 weeks']);
});

test('"Do you live in the United States?" comes from your address (Workable, real local run)', () => {
  const ask = (label) => ({ label, type: 'radio', options: ['Yes', 'No'] });
  assert.deepEqual(F.resolve(ask('Do you live in the United States?'), { address: { country: 'United States' } }), ['Yes']);
  assert.deepEqual(F.resolve(ask('Are you currently based in the U.S.?'), { address: { country: 'Canada' } }), ['No']);
  assert.deepEqual(F.resolve(ask('Do you live in the United States?'), {}), []);
  // Mixed with anything else, it stays yours.
  assert.notEqual(F.classify(ask('Are you based in the US or willing to relocate?')).kind, 'livesInUS');
});

test('years of experience from the dates of your jobs, and more education and sponsorship wordings (your queue, 2026-12-09)', () => {
  const p = {
    experience: [
      { company: 'Example AI', title: 'Software Engineer (AI/ML) Intern', startDate: '2025-06', endDate: '2025-12', description: 'Built ML pipelines in Python and SQL' },
      { company: 'Acme', title: 'Data Analyst', startDate: '2023-01', endDate: '2024-06', description: 'SQL dashboards' },
      // Overlapping months count once.
      { company: 'Acme', title: 'Analyst (part time)', startDate: '2024-01', endDate: '2024-03', description: 'Reports' },
    ],
    education: [{ school: 'Example University', degree: 'Master of Science', field: 'Computer Science', endDate: '2026-05' }],
    workAuth: { visaStatus: 'f1_opt', requiresSponsorshipNow: false, requiresSponsorshipFuture: true },
    misc: { howDidYouHear: 'LinkedIn' },
  };
  const text = (label) => ({ label, type: 'text' });
  assert.deepEqual([...F.resolve(text('Years of experience *'), p)], ['2']);
  assert.deepEqual([...F.resolve(text('How many years of related experience do you have?'), p)], ['2']);
  assert.deepEqual([...F.resolve(text('How many years of hands on experience do you have with SQL?'), p)], ['2']);
  assert.deepEqual([...F.resolve(text('How many years of hands on experience do you have with Python?'), p)], ['1']);
  // A skill no job names is left for you, as is an empty work history.
  assert.deepEqual([...F.resolve(text('How many years of experience do you have with Kubernetes?'), p)], []);
  assert.deepEqual([...F.resolve(text('Years of experience'), {})], []);
  // A list of ranges: the one that holds it.
  const ranges = { label: 'Years of experience', type: 'select', options: ['Select', '0-1 years', '1-3 years', '3-5 years', '5+ years'] };
  assert.equal(ranges.options[F.pick(ranges.options, F.resolve(ranges, p))], '1-3 years');
  const bins = { label: 'Years of experience *', type: 'select', options: ['Select...', '0-2 years', '3-5 years', '6-10 years', '10+ years'] };
  assert.equal(bins.options[F.pick(bins.options, F.resolve(bins, p))], '0-2 years');
  // A threshold question isn't a count: the AI or you.
  assert.notEqual(F.classify({ label: 'Do you have a minimum of 2 years of mobile engineering experience?', type: 'radio' }).kind, 'experienceYears');
  // Education asked in other words.
  assert.deepEqual([...F.resolve(text('What college/university did you attend?'), p)], ['Example University']);
  assert.deepEqual([...F.resolve(text('The year you last graduated from highest degree'), p)], ['2026']);
  // "sponsorships", "Green Card holder", "or where did you find".
  assert.equal(F.classify({ label: 'Do you require work sponsorships? *', type: 'combo' }).kind, 'sponsorship');
  assert.deepEqual([...F.resolve({ label: 'Are you a US citizen or Green Card holder?', type: 'radio', options: ['Yes', 'No'] }, p)], ['No']);
  assert.deepEqual([...F.resolve(text('How did you hear about, or where did you find, this job posting?'), p)], ['LinkedIn']);
});

test('years for a skill on your skills list, years as choice buttons, and sponsorship with no time (retried queue, 2026-12-09)', () => {
  const p = {
    skills: ['Python', 'SQL'],
    experience: [
      { company: 'Example AI', title: 'ML Engineer Intern', startDate: '2025-06', endDate: '2025-12', description: 'Built agents' },
      { company: 'Acme', title: 'Research Assistant', startDate: '2023-09', endDate: '2025-05', description: 'Deep learning research' },
    ],
    workAuth: { requiresSponsorshipNow: false, requiresSponsorshipFuture: true },
  };
  // Python is a skill no job names: all the work history, said so.
  const python = F.resolve({ label: 'How many years of hands on experience do you have with Python?', type: 'number' }, p);
  assert.deepEqual([...python], ['2']);
  assert.match(python.note, /in your skills/);
  // Neither in a job nor in the skills: left for you.
  assert.deepEqual([...F.resolve({ label: 'How many years of experience do you have with Rust?', type: 'number' }, p)], []);
  // Choice buttons (Obin AI on Gem): the range that holds the completed years.
  const radio = { label: 'Years of experience *', type: 'radio', options: ['0-2 years', '3-5 years', '6-10 years', '10+ years'] };
  assert.equal(radio.options[F.pick(radio.options, F.resolve(radio, p))], '0-2 years');
  // No time given, needed later: Yes.
  assert.deepEqual(F.resolve({ label: 'Do you require work sponsorships? *', type: 'radio', options: ['Yes', 'No'] }, p), ['Yes']);
  // A one-sentence project description is written by the AI, not looked up.
  const project = { label: 'Single sentence description of your last project in building AI agents *', type: 'text', kind: 'question' };
  assert.equal(F.draftCandidates([project]).length, 1);
  assert.equal(F.lookupCandidates([project]).length, 0);
});

test('"(Required) Allow us to process your personal information." is an agreement, ticked when you approve (Pinpoint)', () => {
  const s = F.autoSummary(
    [{ label: '(Required) Allow us to process your personal information. *', type: 'checkbox', group: 'Needs you', required: true, value: '', kind: 'protected', single: true }],
    { url: 'https://confluence.pinpointhq.com/x', title: 'X', company: 'C', filledAt: 'now' }
  );
  assert.equal(s.agreements[0]?.answer, 'Checked');
  assert.deepEqual(s.missing, []);
  // A fact question about data still isn't one.
  const fact = F.autoSummary([{ label: 'Have you read our data protection policy before?', type: 'checkbox', group: 'Needs you', required: true, value: '', kind: 'protected', single: true }], { url: 'https://x.example/y', title: 'X', company: 'C', filledAt: 'now' });
  assert.equal(fact.agreements.length ? fact.agreements[0].answer : '', '');
});

test('a list\'s "0 - Other", one-choice agreement dropdowns, and "confirm receipt" (Coinbase on Greenhouse, 2026-12-09)', () => {
  // A school not in the list takes its catch-all, however it's spelled.
  for (const other of ['0 - Other', 'Other (School Not Listed)', 'Other - not listed']) {
    const labels = ['Aalborg University', other, 'Abilene Christian University'];
    assert.equal(F.listPick(labels, Object.defineProperty(['Example Institute of Technology'], 'near', { value: { kind: 'name', other: true } })).index, 1, other);
  }
  const summary = (label, options) =>
    F.autoSummary([{ label, type: 'combo', group: 'Needs you', required: true, value: '', kind: 'protected', options }], { url: 'https://job-boards.greenhouse.io/x', title: 'X', company: 'C', filledAt: 'now' });
  assert.deepEqual(summary('Please confirm receipt of the above linked Global Data Privacy Notice and US Arbitration Agreement.*', ['Yes, I confirm']).agreements.map((a) => a.answer), ['Yes, I confirm']);
  assert.deepEqual(summary('I understand that the company may use AI tools to assist in the application process. *', ['I understand']).agreements.map((a) => a.answer), ['I understand']);
  // Confirming a fact is no agreement.
  assert.deepEqual(summary('Please confirm your phone number', ['Yes', 'No']).agreements.map((a) => a.answer), []);
});

test("SmartRecruiters' screening wordings (live, Bosch): the job's location, sponsorship for work authorization, a link word, decline and veteran answers", () => {
  const radio = (label, options = ['Yes', 'No']) => ({ type: 'radio', label, options, members: options.map(() => ({})) });
  assert.deepEqual(F.classify(radio("Are you authorized to work in the job's location? *")), { kind: 'authorizedUS' });
  assert.deepEqual(F.classify(radio('Will you now or in the future require sponsorship for work authorization in the U.S.? *')), { kind: 'sponsorship', when: 'either' });
  assert.deepEqual(F.classify(radio('Are you a protected veteran? (definitions) *', ['Yes', 'No', 'Prefer not to answer'])), { kind: 'eeo', field: 'veteran' });
  const pick = (d, profile) => d.options[F.pick(d.options, F.resolve(d, profile))] || '';
  const gender = { type: 'combo', label: 'Gender', options: ['Male', 'Female', 'Prefer not to answer'] };
  assert.equal(pick(gender, { eeo: { gender: 'decline' } }), 'Prefer not to answer');
  const veteran = radio('Are you a protected veteran? (definitions) *', ['Yes', 'No', 'Prefer not to answer']);
  assert.equal(pick(veteran, { eeo: { veteran: 'I am not a protected veteran' } }), 'No');
  assert.equal(pick(veteran, { eeo: { veteran: 'I am a protected veteran' } }), 'Yes');
  // Not being a protected veteran doesn't say whether you served: yours.
  const served = radio('Are you a veteran? *');
  assert.equal(pick(served, { eeo: { veteran: 'I am not a protected veteran' } }), '');
  assert.equal(pick(served, { eeo: { veteran: 'I am a protected veteran' } }), 'Yes');
});

test("a dropdown agreement keeps its options in the summary, so the Queue page can ask it as a dropdown (Coinbase's \"Please confirm receipt\")", () => {
  const label = 'Please confirm receipt of the above linked Global Data Privacy Notice and US Arbitration Agreement.*';
  const s = F.autoSummary([{ label, type: 'combo', kind: 'protected', required: true, options: ['Confirmed'], value: '', group: 'Needs you' }]);
  assert.deepEqual(s.agreements.map((a) => [a.answer, a.options]), [['Confirmed', ['Confirmed']]]);
  // A single box has no options to keep.
  const box = F.autoSummary([{ label: 'I agree to the privacy policy', type: 'checkbox', kind: 'protected', required: true, options: [''], value: '', single: true }]);
  assert.equal(box.agreements[0].options, undefined);
});

test('a school a list names its own way: found by its own words, never by "University"', () => {
  const profile = { education: [{ school: 'Northeastern University' }, { school: 'Savitribai Phule Pune University', degree: 'B.E.' }] };
  const school = (index) => ({ label: 'School or University*', type: 'text', row: { section: 'education', index } });
  const values = F.resolve(school(1), profile, []);
  assert.equal(values[0], 'Savitribai Phule Pune University');
  // Tempus's Workday, searched for "Pune" (seen live, 2026-12-10).
  const tempus = ["Arthur's Beauty School Inc-Pine Bluff", 'Pine Manor College', 'Pine Technical College', 'Pune University', 'University of Arkansas at Pine Bluff'];
  assert.deepEqual(F.listPick(tempus, values), { index: 3, how: 'closest', tier: 2 });
  // The search tries the school's own words after its full name.
  const queries = F.searchQueries(values);
  assert.equal(queries[0], 'Savitribai Phule Pune University');
  assert.ok(queries.includes('Pune'), JSON.stringify(queries));
  assert.ok(!queries.some((q) => /^university$/i.test(q)), 'never the word "University" alone');
  // The other way round: the list's name is longer than yours.
  const short = F.resolve(school(0), { education: [{ school: 'Pune University' }] }, []);
  assert.equal(F.listPick(['Savitribai Phule Pune University', 'MIT'], short).index, 0);
  // A Pune institute of technology is another kind of school.
  assert.equal(F.listPick(['Savitribai Phule Pune University', 'Pune Institute of Computer Technology'], short).index, 0);
  // Two of the same kind that both hold your words: ambiguous, none.
  assert.equal(F.listPick(['Savitribai Phule Pune University', 'Pune University Extension'], short).how === 'closest', false);
  // Not the same school: no pick (Ohio State isn't Ohio University).
  const ohio = F.resolve(school(0), { education: [{ school: 'Ohio State University' }] }, []);
  assert.equal(F.listPick(['Ohio University', 'Ohio Dominican University'], ohio).how === 'closest', false);
  // The same words in another order beat a longer name.
  const pune = F.resolve(school(0), { education: [{ school: 'Pune University' }] }, []);
  assert.equal(F.listPick(['Savitribai Phule Pune University', 'University of Pune'], pune).index, 1);
});

test("Workday's Application Questions as Tempus words them (live, 2026-12-10)", () => {
  // "The country in which this job is located" is the job's country, as
  // "the country where the job is located" always was: the US, on this
  // US-only board (it used to stay blank, so Tempus could never go on).
  assert.equal(F.classify(field('Are you legally authorized to work in the country in which this job is located?')).kind, 'authorizedUS');
  const authorized = { workAuth: { authorizedUS: true, requiresSponsorshipNow: false, requiresSponsorshipFuture: false } };
  const yesNo = (label) => ({ label, type: 'combo', options: ['Yes', 'No'], required: true });
  const eligible = yesNo('Are you eligible to work in the Country in which this position is located?*');
  assert.equal(F.classify(eligible).kind, 'authorizedUS');
  assert.equal(eligible.options[F.pick(eligible.options, F.resolve(eligible, authorized))], 'Yes');
  const sponsor = yesNo('Do you now or in the future require sponsorship to work in the US?*');
  assert.equal(F.classify(sponsor).kind, 'sponsorship');
  assert.equal(sponsor.options[F.pick(sponsor.options, F.resolve(sponsor, authorized))], 'No');
});

test('a long question cut short where it was asked keeps its saved answer (Tempus acknowledgement, live 2026-12-11)', () => {
  const full =
    'Please type your full name in the box below to acknowledge: I have read and fully understand the questions asked in this application. I certify that the information on this application and its supporting documents is true, accurate and complete. I understand and agree that failure to fully complete the form, or misrepresentation or omission of facts on this application or during any interview, represents grounds for elimination from consideration for employment.';
  // The agent's form gives the first 300 characters.
  const asked = full.slice(0, 300);
  const answers = [{ question: asked, answer: 'Pat Example' }];
  assert.equal(F.savedAnswer(full, answers), 'Pat Example');
  // A short question is never taken as the start of a longer one.
  assert.equal(F.savedAnswer('Are you willing to relocate to Austin?', [{ question: 'Are you willing to relocate', answer: 'Yes' }]), null);
});

test('a field your profile leaves empty takes your saved answer to it (Address Line 1 answered on the Queue page)', () => {
  const answers = [
    { question: 'Address Line 1', answer: '12 Main St' },
    { question: 'Postal Code', answer: '02115' },
  ];
  assert.deepEqual([...F.resolve(field('Address Line 1'), { address: { city: 'Boston' } }, answers)], ['12 Main St']);
  assert.deepEqual([...F.resolve(field('Postal Code'), { address: { city: 'Boston' } }, answers)], ['02115']);
  // Your profile's own value still comes first.
  assert.deepEqual([...F.resolve(field('Postal Code'), { address: { postalCode: '10001' } }, answers)], ['10001']);
  // "How did you hear": your answer matched loosely, as the profile's is
  // (LinkedIn is also "Job Board - LinkedIn").
  const hear = F.answerValues({ label: 'How Did You Hear About Us?', type: 'text' }, 'LinkedIn');
  assert.deepEqual([...hear], ['LinkedIn']);
  assert.equal(hear.loose, true);
});

test('a question asked with boxes to tick takes your own answer; an agreement never does', () => {
  const boxes = (label, options) => ({ label, type: 'checkbox', members: options.map(() => ({})), options });
  // Early Warning (Workday): one of a question's boxes, yours to answer once.
  const kind = F.classify(boxes('Are you interested in regular full-time or part time, contract or temporary employment?', ['Full time', 'Contract', 'Temporary', 'Part Time']));
  assert.deepEqual(kind, { kind: 'protected', group: true });
  // An agreement worded as boxes, and a single box, stay yours alone.
  assert.equal(F.classify(boxes('I certify that the information above is true', ['Yes', 'No'])).group, undefined);
  assert.equal(F.classify(boxes('By checking, I agree to the terms of use', ['I agree', 'I do not agree'])).group, undefined);
  assert.equal(F.classify({ label: 'Full time', type: 'checkbox', members: [{}], options: ['Full time'] }).group, undefined);
  // How you heard, with boxes, is still answered from your profile.
  assert.equal(F.classify(boxes('How did you hear about us?', ['LinkedIn', 'Indeed', 'Referral'])).kind, 'profile');
});

test('Workday self-identification: its own wording, the disability boxes and the signing date come from your profile', () => {
  const profile = { eeo: { race: 'Asian', hispanicLatino: 'No', veteran: 'I am a protected veteran', disability: 'No' } };
  const list = (label, options) => ({ label, type: 'select', options, members: options.map(() => ({})) });
  // "Please select the ethnicity which most accurately describes how you identify yourself."
  const races = ['American Indian or Alaska Native (Not Hispanic or Latino) (United States of America)', 'Asian (Not Hispanic or Latino) (United States of America)', 'Hispanic or Latino (United States of America)'];
  const ethnicity = list('Please select the ethnicity which most accurately describes how you identify yourself.', races);
  assert.deepEqual(F.classify(ethnicity), { kind: 'eeo', field: 'race' });
  assert.equal(races[F.pick(races, F.resolve(ethnicity, profile))], races[1]);
  const vets = ['I identify as one or more of the classifications of protected Veterans', 'I identify as a Veteran, just not a protected Veteran', 'I am not a Veteran', 'I do not wish to self-identify'];
  const veteran = list('Please select the veteran status which most accurately describes your status.', vets);
  assert.deepEqual(F.classify(veteran), { kind: 'eeo', field: 'veteran' });
  assert.equal(vets[F.pick(vets, F.resolve(veteran, profile))], vets[0]);
  // "Please check one of the boxes below:" as one group of boxes.
  const dis = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
  const boxes = { label: 'Please check one of the boxes below:*', type: 'checkbox', members: dis.map(() => ({})), options: dis };
  assert.deepEqual(F.classify(boxes), { kind: 'eeo', field: 'disability' });
  assert.equal(dis[F.pick(dis, F.resolve(boxes, profile))], dis[1]);
  assert.equal(dis[F.pick(dis, F.resolve(boxes, { eeo: { disability: 'decline' } }))], dis[2]);
  // …or drawn as boxes apart, each its own choice: only yours is ticked.
  const box = (label) => ({ label, type: 'checkbox', members: [{}], options: [label] });
  assert.deepEqual(F.classify(box(dis[0])), { kind: 'eeo', field: 'disability', box: true });
  assert.deepEqual([...F.resolve(box(dis[0]), profile)], []);
  assert.deepEqual([...F.resolve(box(dis[1]), profile)], ['Checked']);
  assert.deepEqual([...F.resolve(box(dis[1]), {})], [], 'nothing in your profile: yours to tick');
  // The form's "Date": today's, split in Workday's month / day / year.
  const t = new Date();
  const month = F.resolve({ label: 'Date* (month)', type: 'text', datePart: 'month' }, {});
  assert.deepEqual(F.classify({ label: 'Date* (month)', type: 'text', datePart: 'month' }), { kind: 'today' });
  assert.equal(month[0], String(t.getMonth() + 1).padStart(2, '0'));
  assert.match(month.note, /Today’s date/);
  assert.equal(F.resolve({ label: 'Date (year)', type: 'text', datePart: 'year' }, {})[0], String(t.getFullYear()));
  // Not a box that only says "Date" with no date in it, nor another date.
  assert.notEqual(F.classify({ label: 'Date', type: 'text' }).kind, 'today');
  assert.notEqual(F.classify({ label: 'Date of birth (month)', type: 'text', datePart: 'month' }).kind, 'today');
});

test('a required mark is no part of a question when your approval is checked', () => {
  assert.equal(F.entryKey({ label: 'Date* (month)', type: 'text', page: 4 }), F.entryKey({ label: 'Date (month)', type: 'text', page: 4 }));
  assert.equal(F.entryKey({ label: 'Name*', type: 'text' }), F.entryKey({ label: 'Name', type: 'text' }));
  assert.notEqual(F.entryKey({ label: 'Name', type: 'text' }), F.entryKey({ label: 'Name', type: 'select' }));
});
test('answer reuse distinguishes personal preferences, employer prompts and excluded controls', () => {
  const field = { type: 'select', kind: 'question', label: 'Which coding language do you prefer?', options: ['Python', 'Go'] };
  const summary = F.autoSummary([field, { ...field, label: 'Why this role?', type: 'textarea' },
    { ...field, label: 'Password' }, { ...field, row: true }, { ...field, kind: 'profile' },
    { ...field, kind: 'protected', type: 'checkbox', groupQuestion: true, single: false }]);
  assert.deepEqual(summary.fields.map((f) => f.reuseScope), ['global', 'company', undefined, undefined, undefined, 'global']);
  const bank = [{ question: field.label, answer: 'Python', company: 'Acme Labs' }];
  assert.deepEqual(F.resolve(field, {}, bank, 'acmelabs'), ['Python']);
  assert.deepEqual(F.resolve(field, {}, bank, 'Acme'), []);
  assert.equal(F.factualPrompt('Describe your ideal project'), false);
  assert.equal(F.factualPrompt('What is your preferred work schedule?'), true);
});
test('a previous-employment reply survives the old queue limit and outranks employer inference', () => {
  const label = 'Have you previously been employed with ' + 'Example Company, '.repeat(19) + 'or any affiliated company?';
  const d = { type: 'radio', label, options: ['Yes', 'No'] };
  assert.equal(F.classify(d).kind, 'workedAt');
  const old = { question: label.slice(0, 300), answer: 'No', company: 'Example' };
  assert.deepEqual(F.resolve(d, {}, [old], 'Example'), ['No']);
  assert.deepEqual(F.resolve(d, {}, [old], 'Elsewhere'), []);
  assert.deepEqual(F.resolve(d, {}, [old, { question: label, answer: 'Yes' }], 'Example'), ['Yes']);
});

test('a city picker may omit the country, but cannot change the state or country', () => {
  const home = 'Portland, Maine, USA';
  assert.equal(F.pickPlace(['Portland, OR', 'Portland, ME'], home), 1);
  assert.equal(F.pickPlace(['Portland, Cumberland County, Maine, United States'], home), 0);
  assert.equal(F.pickPlace(['Portland, ME, Canada'], home), -1);
  assert.equal(F.pickPlace(['Portland, OR'], home), -1);
  assert.equal(F.pickPlace(['Portland, ME', 'Portland, Maine'], home), -1);
});

test('AI can review factual experience but interest in another role needs a matching preference', () => {
  const items = ['Do you have Kubernetes experience in a professional production environment?',
    'Do you have any previous experience working in the trading industry/financial markets?',
    'Would you also like to be considered for our Python Post Trade role?']
    .map((label) => ({ label, type: 'radio', kind: 'question', options: ['Yes', 'No'] }));
  assert.deepEqual(F.choiceCandidates(items), items.slice(0, 2));
  assert.deepEqual(F.resolve(items[2], {}, [{question: items[2].label, answer: 'Yes', company: 'Acme'}], 'Acme'), ['Yes']);
  assert.deepEqual(F.resolve(items[2], {}, [{question: items[2].label, answer: 'Yes', company: 'Acme'}], 'Another'), []);
});

test('Tyson Workday: match reworded self-identification to explicit profile choices only', () => {
  const gender = ['Select One', 'Female', 'Male', 'Not declared'];
  const race = [
    'Asian (Not Hispanic or Latino) (United States of America)',
    'Hispanic or Latino (United States of America)',
    'I do not wish to answer. (United States of America)',
    'Native Hawaiian or Other Pacific Islander (Not Hispanic or Latino) (United States of America)',
  ];
  const choose = (subject, options, eeo, word = 'value') => {
    const label = 'Please select the ' + word + ' which most accurately describes your ' + subject + '.*';
    const field = { label, options, type: 'combo' };
    return F.pick(options, F.resolve(field, { eeo }));
  };
  assert.equal(choose('gender', gender, { gender: 'Female' }), 1);
  assert.equal(choose('gender', gender, { gender: 'Male' }, 'option'), 2);
  assert.equal(choose('gender', gender, { gender: 'decline' }), 3);
  assert.equal(choose('gender', gender, {}), -1);
  assert.equal(choose('gender', ['Male', 'Man'], { gender: 'Male' }), -1);
  assert.equal(choose('gender', ['Male (cisgender)'], { gender: 'Male' }), -1);
  assert.equal(choose('gender and race', gender, { gender: 'Female' }), -1);
  const pickRace = (eeo) => choose('race/ethnicity', race, eeo);
  assert.equal(pickRace({ race: 'Asian', hispanicLatino: 'No' }), 0);
  assert.equal(pickRace({ race: 'Asian', hispanicLatino: 'Yes' }), 1);
  assert.equal(pickRace({ race: 'decline' }), 2);
  assert.equal(pickRace({ race: 'Native Hawaiian or Other Pacific Islander', hispanicLatino: 'No' }), 3);
  assert.equal(pickRace({ race: 'Asian' }), -1);
  assert.equal(pickRace({ race: 'Asian', hispanicLatino: 'decline' }), -1);
  assert.equal(pickRace({}), -1);
});

test('Novartis Workday: Resume/CV/Other Attachments upload box is recognized as resume and unrecognized prompts keep section heading', () => {
  const novartis = {
    type: 'file',
    label: 'Upload a file (5MB max)*',
    section: 'Resume/CV/Other Attachments',
    el: { id: 'resumeAttachments--attachments' },
  };
  assert.equal(F.classify(novartis).kind, 'resume');
  assert.equal(F.attachmentLabel(novartis), 'Resume/CV/Other Attachments');

  const portfolio = {
    type: 'file',
    label: 'Upload a file (5MB max)*',
    section: 'Additional Portfolio',
    el: { id: 'portfolio--file' },
  };
  assert.equal(F.classify(portfolio).kind, 'protected');
  assert.equal(F.attachmentLabel(portfolio), 'Additional Portfolio');

  // A cover-letter-only section or competing resume+cover-letter heading stays protected/exact.
  const both = {
    type: 'file',
    label: 'Upload a file (5MB max)*',
    section: 'Resume and Cover Letter',
    el: { id: 'docs--file' },
  };
  assert.equal(F.classify(both).kind, 'protected');
});

// Axos Bank, 2026-12-24: "Have you ever been convicted of…?" was taken for a
// question about another role, from words in the legal notice under it, and
// the saved "No" (under the 500 characters that were asked) was never used.
const NOTICE =
  'Have you ever been convicted of, plead guilty or no contest to, or entered into a pretrial diversion or similar program concerning, any criminal offense (e.g., a misdemeanor or a felony) involving a crime of dishonesty, breach of trust, money laundering, violence, or a violation of laws pertaining to the illegal manufacture, distribution, or possession of controlled substances? ' +
  'For purposes of this Application, "dishonesty" means directly or indirectly to cheat or defraud, to cheat or defraud for monetary gain or its equivalent, or to wrongfully take property belonging to another in violation of any criminal statute. ' +
  'As appropriate, factors such as the date, nature, job relatedness, and seriousness of the offense will be considered. You should also be aware that regulators may impose other disqualifications.*';

test('a legal notice under a question doesn’t make it one about another role', () => {
  assert.equal(F.otherRole(NOTICE), false);
  assert.equal(F.otherRole('Would you also like to be considered for our Software Engineer – Platform role?'), true);
  assert.equal(F.otherRole('Are you interested in future opportunities with us?'), true);
  // Asked at the end of a long introduction, over two sentences.
  const intro = 'We hire across many teams and review every application by hand, which can take a few weeks at busy times of the year. '.repeat(3);
  assert.equal(F.otherRole(intro + 'We often have other openings that fit. May we keep your details to be considered for them?'), true);
  assert.equal(F.otherRole(intro + 'Would you like to be contacted about other roles?'), true);
});

test('your answer to a long question counts for the whole of it, though it was asked and saved cut short', () => {
  for (const cut of [500, 300]) {
    const answers = [{ question: NOTICE.slice(0, cut), answer: 'No' }];
    assert.equal(F.savedAnswer(NOTICE, answers, 'Axos Bank', true), 'No', cut + ' characters, the same question only');
    assert.equal(F.savedAnswer(NOTICE, answers, 'Axos Bank'), 'No');
  }
  // Not any short start of it, and not another long question.
  assert.equal(F.savedAnswer(NOTICE, [{ question: NOTICE.slice(0, 120), answer: 'No' }], '', true), null);
  assert.equal(F.savedAnswer(NOTICE.replace('convicted of', 'accused of'), [{ question: NOTICE.slice(0, 500), answer: 'No' }], '', true), null);
  // Saved for one company: only there.
  assert.equal(F.savedAnswer(NOTICE, [{ question: NOTICE.slice(0, 500), answer: 'No', company: 'Citi' }], 'Axos Bank', true), null);
});

test('an opt-in to other roles takes only your answer to that very question, also a long one cut short', () => {
  const optIn = 'We hire across many teams. '.repeat(12) + 'Would you also like to be considered for other roles at Acme?';
  const field = { label: optIn, type: 'combo', options: ['Yes', 'No'], el: {} };
  assert.equal(F.otherRole(optIn), true);
  assert.deepEqual([...F.resolve(field, {}, [{ question: optIn.slice(0, 300), answer: 'No' }], 'Acme')], ['No']);
  assert.deepEqual([...F.resolve(field, {}, [{ question: 'Would you like to be considered for other roles?', answer: 'Yes' }], 'Acme')], []);
});

test('a box that only points at a statement: ticked for ordinary terms, asked when it says something only you can', () => {
  const box = (question, change = {}) => ({ label: 'Check this box to confirm the statement above.*', type: 'checkbox', single: true, required: true, kind: 'protected', value: '', question, ...change });
  const plain = 'I understand that my information will be used in accordance with the Privacy Policy. I hereby certify that the provided information is true and accurate.';
  assert.equal(F.agreementAnswer(box(plain)), 'Checked');
  const listed = F.autoSummary([box(plain)]).agreements[0];
  assert.equal(listed.question, plain, 'you read the statement before you approve');
  for (const change of [{ required: false }, { single: false }, { type: 'radio' }, { question: '' }]) assert.equal(F.agreementAnswer(box(plain, change)), '');
  for (const yours of [
    'I certify that I have never been convicted of a felony.',
    'I acknowledge that I am authorized to work in the United States without sponsorship.',
    'I agree to resolve any dispute by binding arbitration and waive my right to a jury trial.',
    'I certify that I am not bound by a non-compete agreement with any employer.',
    'I confirm that none of my relatives work at the company.',
  ])
    assert.equal(F.agreementAnswer(box(yours)), '', yours);
  for (const label of ['Please tick the box to agree to the terms and conditions *', 'Tick this box to acknowledge that you have read the privacy notice', 'Check this box to continue'])
    assert.equal(F.pointerBox(label), true, label);
  for (const label of ['Check this box to confirm you are over 18', 'Check this box if you are a veteran', 'Check this box to receive job alerts', 'Check this box to confirm that you are authorized to work', 'I have a security clearance'])
    assert.equal(F.pointerBox(label), false, label);
});

test('a required tick box that says you read or vouch for something is an agreement; one that states a fact about you isn’t', () => {
  const box = (label) => ({ label, type: 'checkbox', single: true, required: true, kind: 'protected', value: '' });
  for (const label of ['I have reviewed the job description*', 'I am aware that this role is based in Boston', 'I give my consent to be contacted about this application', 'The information above is true and complete', 'I have read and understood the applicant notice'])
    assert.equal(F.agreementAnswer(box(label)), 'Checked', label);
  for (const label of ['I have 5 years of Python experience', 'I am at least 18 years of age', 'I am a protected veteran', 'I am aware that I am not bound by a non-compete', 'I have a security clearance'])
    assert.equal(F.agreementAnswer(box(label)), '', label);
});

test('your salary expectation is asked once, whatever the wording; anything it isn’t is still asked', () => {
  const answers = [
    { question: 'What are your salary expectations for this job?*', answer: '130000' },
    { question: 'What is your desired annual salary?*', answer: '$130,000' },
    { question: 'What is your desired total compensation?*', answer: '160000' },
    { question: 'What is your salary expectation?', answer: '90000', company: 'Citi' },
  ];
  for (const label of ['What is your desired base salary?*', 'What annual salary are you looking for?', 'Please state your salary requirements'])
    assert.equal(F.knownSalary(label, {}, answers), '130000', label);
  for (const label of ['Expected hourly rate', 'What is your desired total compensation?', 'What is your current salary?', 'Does the posted salary range meet your expectations?', 'Desired salary in EUR', 'Are your salary expectations within our range?'])
    assert.equal(F.knownSalary(label, {}, answers), '', label);
  // Two different numbers: yours to say. The profile's own comes first.
  assert.equal(F.knownSalary('Desired salary', {}, [...answers, { question: 'Expected salary', answer: '150k' }]), '');
  assert.equal(F.knownSalary('Desired salary', {}, [answers[0], { question: 'Expected salary', answer: '130k' }]), '130000');
  assert.equal(F.knownSalary('Desired salary', { preferences: { salaryExpectation: '140000' } }, answers), '140000');
  assert.equal(F.knownSalary('Desired salary', {}, [{ question: 'Expected salary', answer: 'Negotiable' }]), '');
});

test('a diploma or degree your profile proves is "Yes"; nothing is ever "No" by itself', () => {
  const now = Date.UTC(2026, 11, 24);
  const profile = { education: [{ school: 'A', degree: 'Master of Science', endDate: '2027-05' }, { school: 'B', degree: 'B.Tech', endDate: '2024-06' }] };
  for (const label of ['Do you have a high school diploma or GED?*', 'Do you have a Bachelor’s degree?', "Do you have at least a bachelor's degree or equivalent?", "Do you have an associate's degree or higher?"])
    assert.equal(F.educationFact(label, profile, now), 'Yes', label);
  for (const label of ["Do you have a Master's degree?", "Do you have a Bachelor's degree in Nursing?", 'Do you have a driver’s license?'])
    assert.equal(F.educationFact(label, profile, now), '', label);
  assert.equal(F.educationFact("Do you have a Master's degree?", profile, Date.UTC(2027, 7, 1)), 'Yes', 'once it is finished');
  assert.equal(F.educationFact('Do you have a high school diploma or GED?', { education: [] }, now), '');
});

test('a text box that asks for the cover letter is told from a question that mentions one', () => {
  const box = (label, extra) => F.coverLetterBox({ type: 'textarea', label, ...extra });
  for (const label of ['Cover Letter', 'Cover letter*', 'Cover Letter (optional)', 'Your cover letter', 'Paste your cover letter here', 'Please enter your cover letter below:', 'Cover letter text'])
    assert.equal(box(label), true, label);
  for (const label of ['Do you want to add a cover letter?', 'Why us? (instead of a cover letter)', 'Cover letter language', 'Additional information', ''])
    assert.equal(box(label), false, label);
  assert.equal(box('Additional information', { placeholder: 'Add a cover letter or anything else you want to share.' }), true, 'Lever');
  assert.equal(F.coverLetterBox({ type: 'file', label: 'Cover Letter' }), false);
});

test('a saved cover letter is used for its own employer and never another, nor kept from an edit', () => {
  const answers = [{ question: 'Cover Letter', answer: 'Dear Acme team, hire me for this role.' }];
  assert.equal(F.savedAnswer('Cover Letter*', answers, 'Tailscale'), null, 'one saved for any company');
  assert.equal(F.savedAnswer('Cover Letter', [{ ...answers[0], company: 'Acme' }], 'Tailscale'), null);
  assert.equal(F.savedAnswer('Cover Letter*', [{ ...answers[0], company: 'Acme' }], 'Acme'), 'Dear Acme team, hire me for this role.');
  const text = 'Dear Acme Hiring Team,\r\n\r\n  One  paragraph.\n\n\n\nAnother.\n\nSincerely,\nPat';
  const s = F.autoSummary([
    { label: 'Cover Letter*', type: 'textarea', kind: 'question', value: text, group: 'AI drafts', letter: 'l1' },
    { label: 'City', type: 'text', kind: 'question', value: 'New\nYork', group: 'Filled' },
  ]);
  assert.equal(s.fields[0].value, 'Dear Acme Hiring Team,\n\nOne paragraph.\n\nAnother.\n\nSincerely,\nPat', 'read, approved and sent with its paragraphs');
  assert.equal(s.fields[0].letter, 'l1');
  assert.equal(s.fields[0].reuseScope, undefined, 'not saved for the next job');
  assert.equal(s.fields[1].value, 'New York');
  assert.equal(F.approvedValueMatches({ type: 'textarea', label: 'Cover Letter' }, s.fields[0].value, text), true);
});
