'use strict';

// Regression tests for the US-location heuristic.
//
// This function decides whether a row is collected at all, so both directions
// matter: a false negative silently drops a US job, a false positive pollutes
// the board with roles that can't be applied to from the US.

const test = require('node:test');
const assert = require('node:assert');
const { looksUS, normalizeJob } = require('../src/services/normalize');

test('accepts plain US locations', () => {
  for (const loc of ['New York, NY', 'Austin, TX', 'San Francisco, CA, USA', 'Boston, Massachusetts']) {
    assert.strictEqual(looksUS(loc), true, loc);
  }
});

test('accepts multi-country labels that always include the US', () => {
  // These used to fall through every branch and return false.
  for (const loc of ['North America', 'Americas', 'USCA']) {
    assert.strictEqual(looksUS(loc), true, loc);
  }
});

test('a named US city outranks a foreign marker in the same string', () => {
  // Stripe and Databricks post multi-city roles. Checking foreign markers first
  // rejected these outright on the word "Toronto" / "Europe", dropping genuine
  // US openings.
  assert.strictEqual(looksUS('Toronto, New York, San Francisco'), true);
  assert.strictEqual(looksUS('San Francisco or Remote (North America, Europe)'), true);
  assert.strictEqual(looksUS('Dallas, Texas; San Francisco, California; Vancouver, Canada'), true);
});

test('still rejects genuinely foreign locations', () => {
  for (const loc of [
    'London, United Kingdom',
    'Bengaluru',
    'Remote - Canada',
    'Toronto, Ontario',
    'Remote, United Arab Emirates',
  ]) {
    assert.strictEqual(looksUS(loc), false, loc);
  }
});

test('rejects Vancouver BC without the two-letter state token rescuing it', () => {
  // The ambiguous "ca" token matches both California and Canada, which is why
  // the two-letter check must stay BELOW the foreign-marker check even though
  // the city check moved above it.
  assert.strictEqual(looksUS('Vancouver, BC, CA'), false);
});

test('accepts US facility names that carry no state abbreviation', () => {
  // Enterprise Workday boards name buildings, not cities. 88 USAA postings were
  // dropped on "San Antonio Home Office" alone before these cities were added.
  for (const loc of [
    'San Antonio Home Office I',
    'Tampa Campus',
    'Plano Legacy',
    'Phoenix Campus (Main)',
    'SMYRNA PACES SUMMIT - 9125',
    'JOLIET RDC - 5851',
  ]) {
    assert.strictEqual(looksUS(loc), true, loc);
  }
});

test('rejects foreign locations that use an ISO alpha-3 country code', () => {
  // "Barcelona, ESP" / "Kraków, POL" appear in Workday feeds and match no
  // foreign-marker word.
  for (const loc of ['Barcelona, ESP', 'Kraków, POL', 'Amman, JOR', 'Barcelona ESP', 'Dublin, IRL']) {
    assert.strictEqual(looksUS(loc), false, loc);
  }
});

test('an ISO-3 country code outranks a US city name that also exists abroad', () => {
  // Cambridge and Birmingham are in the US city list AND in the UK. The ISO
  // check must run before the city check or these pass as US.
  assert.strictEqual(looksUS('Cambridge, GBR'), false);
  assert.strictEqual(looksUS('Birmingham, GBR'), false);
  // ...while the US ones still resolve.
  assert.strictEqual(looksUS('Cambridge, MA'), true);
});

test('foreign regions whose codes collide with US states are still rejected', () => {
  // Each ends in a token the state fallback read as a US state: IN (Indiana),
  // IL (Illinois), CA (California), CO (Colorado), or the full name Georgia.
  // "British Columbia" also contains the US city "columbia". The last three
  // were live Workday rows on 2026-11-01.
  for (const loc of [
    'Noida, Uttar Pradesh, IN',
    'Gurugram, Haryana, IN',
    'Haifa, Haifa District, IL',
    'Burnaby, BC, CA',
    'Vancouver, British Columbia, CA',
    'Medellín, Antioquia, CO',
    'Tbilisi, Georgia',
    'IN Sector 142 Noida',
    'IN Trivandrum',
    'Haifa HEALTHCARE HA IL 2',
  ]) {
    assert.strictEqual(looksUS(loc), false, loc);
  }
});

test('US places that read like "City, Region, CC" are kept', () => {
  // Live ghlistings rows (2026-11-01). A rule that treated any trailing
  // two-letter ISO code as a country dropped these as Israel and Vatican City,
  // which is why trailing codes are read in the collectors that know the
  // format instead (see `countries` in normalizeJob).
  for (const loc of [
    'Abbott Park, Green Oaks, IL',
    'Arlington County, Arlington, VA',
    'Seattle, WA, Austin, TX, Santa Clara, CA, Westford, MA',
    'Seattle, WA; Vancouver, British Columbia',
    'Columbia, SC',
    'Koreatown, Los Angeles, CA',
  ]) {
    assert.strictEqual(looksUS(loc), true, loc);
  }
});

test('countries reported by the collector outrank the location string', () => {
  const { normalizeJob } = require('../src/services/normalize');
  const row = {
    source: 'microsoft', company_name: 'Microsoft', job_title: 'Software Engineer',
    apply_url: 'https://apply.careers.microsoft.com/careers/job/1', description: '',
  };
  const opts = { filterUSOnly: true, filterSoftwareOnly: true };
  // "IN" alone looks like Indiana to the string filter...
  assert.strictEqual(looksUS('IN'), true);
  // ...but the collector knows it's India.
  assert.strictEqual(normalizeJob({ ...row, location: 'IN', countries: ['IN'] }, opts), null);
  assert.ok(normalizeJob({ ...row, location: 'Redmond, WA, US', countries: ['US', 'IN'] }, opts));
  // No countries (or an empty list) falls back to the string.
  assert.ok(normalizeJob({ ...row, location: 'Austin, TX' }, opts));
  assert.ok(normalizeJob({ ...row, location: 'Austin, TX', countries: [] }, opts));
});

test('treats a missing location as unknown rather than foreign', () => {
  assert.strictEqual(looksUS(''), true);
  assert.strictEqual(looksUS(null), true);
  assert.strictEqual(looksUS(undefined), true);
});

test('bare remote is assumed US on a US-focused board', () => {
  assert.strictEqual(looksUS('Remote'), true);
  // ...but not when a foreign marker is present.
  assert.strictEqual(looksUS('Remote - United Kingdom'), false);
});

// ─── Apply-link dedupe ────────────────────────────────────────────────────────

const { stripTracking, canonicalUrl } = require('../src/services/normalize');
const { dedupeBatch } = require('../src/services/dedupe');

test('stripTracking drops tracking params but keeps ones that identify the job', () => {
  assert.strictEqual(
    stripTracking('https://careers.roblox.com/jobs/8259453?gh_jid=8259453&utm_source=simplify&gh_src=x'),
    'https://careers.roblox.com/jobs/8259453?gh_jid=8259453',
  );
});

test('canonicalUrl ignores scheme, www, trailing slash, tracking and param order', () => {
  assert.strictEqual(
    canonicalUrl('http://WWW.amazon.jobs/en/jobs/1/ds/?utm_source=x&b=2&a=1'),
    canonicalUrl('https://amazon.jobs/en/jobs/1/ds?a=1&b=2'),
  );
  assert.notStrictEqual(canonicalUrl('https://x.com/job?jobId=1'), canonicalUrl('https://x.com/job?jobId=2'));
  // Fragments identify jobs on hash-routed boards and extension placeholders.
  assert.notStrictEqual(
    canonicalUrl('https://www.tesla.com/careers/search/?site=US#job-1'),
    canonicalUrl('https://www.tesla.com/careers/search/?site=US#job-2'),
  );
});

test('dedupeBatch keeps the direct, described copy of a job seen twice', () => {
  const rows = [
    { source: 'ghlistings', company_name: 'Amazon', job_title: 'Data Scientist 1', location: 'Seattle', apply_url: 'https://www.amazon.jobs/en/jobs/1/ds?utm_source=Simplify', description: '' },
    { source: 'amazon', company_name: 'Amazon', job_title: 'Data Scientist I', location: 'Seattle, WA', apply_url: 'https://amazon.jobs/en/jobs/1/ds', description: 'Build models.' },
    { source: 'amazon', company_name: 'Amazon', job_title: 'SDE I', location: 'Seattle, WA', apply_url: 'https://amazon.jobs/en/jobs/2/sde', description: 'x' },
  ];
  assert.deepStrictEqual(dedupeBatch(rows).map((r) => r.job_title), ['Data Scientist I', 'SDE I']);
});

test('domain words do not reject a title whose head is an engineering role', () => {
  const { classifyRole } = require('../src/services/normalize');
  assert.strictEqual(classifyRole('Data Scientist (Marketing preferred)'), 'DS');
  assert.strictEqual(classifyRole('Data Scientist - Marketing'), 'DS');
  assert.strictEqual(classifyRole('Software Engineer, Finance Platform'), 'SWE');
  assert.strictEqual(classifyRole('Product Manager, Machine Learning'), 'OTHER');
  assert.strictEqual(classifyRole('Marketing Manager'), 'OTHER');
});

test('a trailing province or country rejects a location even after a US city name', () => {
  const { looksUS } = require('../src/services/normalize');
  assert.strictEqual(looksUS('Richmond Hill, Ontario'), false);
  assert.strictEqual(looksUS('Vancouver, British Columbia'), false);
  assert.strictEqual(looksUS('Richmond, VA'), true);
  assert.strictEqual(looksUS('Austin, TX'), true);
  assert.strictEqual(looksUS('Fremont, California'), true);
});

test('cleanCompanyName turns a careers-page headline into the employer', () => {
  const { cleanCompanyName } = require('../src/services/normalize');
  assert.strictEqual(cleanCompanyName('Build your Career at Tesla'), 'Tesla');
  assert.strictEqual(cleanCompanyName('Careers at Netflix'), 'Netflix');
  assert.strictEqual(cleanCompanyName('Capital One'), 'Capital One');
  assert.strictEqual(cleanCompanyName('Jobs at'), 'Jobs at');
});

test('shop-floor and manufacturing titles are not software roles (Tesla audit)', () => {
  const { classifyRole, passesLevel, looksUS } = require('../src/services/normalize');
  for (const t of [
    'CNC Programmer, Die Shop',
    'Metrology Programmer, LFP Cell Manufacturing',
    'Technical Sourcer, Software Engineering',
    'IT Manufacturing Support Technician, Infrastructure Engineering',
    'Production Engineer, Cathode',
  ]) assert.strictEqual(classifyRole(t), 'OTHER', t);
  assert.strictEqual(classifyRole('Production Engineer'), 'SRE');
  assert.strictEqual(classifyRole('Production Engineer, Infrastructure'), 'SRE');
  // Caught by the production dry run — new-grad and tooling PE roles stay in.
  assert.strictEqual(classifyRole('Production Engineer (University Grad)'), 'SRE');
  assert.strictEqual(classifyRole('Production Engineer, Support Tooling (Tooling and Frameworks)'), 'SRE');
  assert.strictEqual(classifyRole('Production Engineer, Lithium'), 'OTHER');
  assert.strictEqual(passesLevel('Production Engineering Supervisor, Megapack (Night Shift)', 'permissive'), false);
  assert.strictEqual(looksUS('Barcelona, Ct'), false);
  assert.strictEqual(classifyRole('Software Engineer, Factory Software'), 'SWE');
});

// Capital One writes the pay band after the title: "Machine Learning Engineer 5
// (Senior Manager, IC)". IC = individual contributor, so the band is not the
// job's seniority. The plain title passed the level filter while the labelled
// one was rejected for the words "Senior" and "Manager" inside the label — which
// dropped the level-5 AI/ML roles whose JDs say Capital One will consider
// sponsoring. Titles are verbatim from the live Workday list, 2026-10-31.
test('an ", IC" pay-band label does not make an individual-contributor role senior', () => {
  const { passesLevel } = require('../src/services/normalize');
  for (const title of [
    'Machine Learning Engineer 5 (Senior Manager, IC)',
    'Machine Learning Engineer 5',
    'Data Engineer 4 (Manager, IC)',
    'Full-stack Engineer 4 (Manager, IC)',
  ]) {
    assert.strictEqual(passesLevel(title, 'permissive'), true, title);
  }
});

test('management titles are rejected at the title gate; seniority words wait for the posting', () => {
  const { passesLevel, levelVerdict } = require('../src/services/normalize');
  for (const title of [
    'Director - AI Engineering',
    'Senior Manager- AI Engineer',
    'Distinguished AI Engineer',
    'Engineering Manager (IC)', // no comma: not a band label, still a manager
  ]) {
    assert.strictEqual(passesLevel(title, 'permissive'), false, title);
  }
  // A seniority word gets its description read; with nothing in range in it,
  // the role is still dropped (levelVerdict).
  assert.strictEqual(passesLevel('Senior Software Engineer (Remote)', 'permissive'), true);
  assert.strictEqual(levelVerdict({ title: 'Senior Software Engineer (Remote)', description: 'Build APIs.', years: null }).keep, false);
});

// ─── Titles the role filter used to miss (2026-11-02 Ashby audit) ────────────

test('AI-lab and startup engineering titles count as software', () => {
  const { classifyRole, passesLevel, levelVerdict } = require('../src/services/normalize');
  // Seen on OpenAI, Anthropic, Ramp, Linear and PostHog boards.
  assert.strictEqual(classifyRole('Member of Technical Staff (AI Inference Engineer)', 'ashby'), 'SWE');
  assert.strictEqual(passesLevel('Member of Technical Staff', 'permissive'), true, '"Technical Staff" is not a Staff level');
  assert.strictEqual(levelVerdict({ title: 'Staff Software Engineer', description: '', years: null }).keep, false, 'Staff with nothing in range');
  assert.strictEqual(classifyRole('Forward Deployed Engineer', 'ashby'), 'SWE');
  assert.strictEqual(classifyRole('Training: ML Framework Engineer', 'ashby'), 'MLE');
  assert.strictEqual(classifyRole('Researcher, Alignment', 'ashby'), 'AI');
  assert.strictEqual(classifyRole('Product Engineer', 'ashby'), 'SWE');
});

test('startup-only titles stay out elsewhere, and look-alikes stay out everywhere', () => {
  const { classifyRole } = require('../src/services/normalize');
  // A semiconductor test role at Micron or Intel.
  assert.strictEqual(classifyRole('Product Engineer', 'workday'), 'OTHER');
  assert.strictEqual(classifyRole('Product Engineer - DRAM', 'workday'), 'OTHER');
  assert.strictEqual(classifyRole('Researcher, Clinical', 'workday'), 'OTHER');
  for (const t of ['UX Researcher', 'User Researcher', 'Hardware Product Engineer', 'Mechanical Product Engineer', 'ML Sales Engineer', 'Network Engineer']) {
    assert.strictEqual(classifyRole(t, 'ashby'), 'OTHER', t);
  }
});

// ─── Sponsorship: brands filing under another name ──────────────────────────

test('every employer alias points at a sponsor in the USCIS data', () => {
  const { EMPLOYER_ALIASES, USCIS_THRESHOLD } = require('../src/services/classifier');
  const data = require('../src/data/h1b-sponsors.json');
  for (const [brand, key] of Object.entries(EMPLOYER_ALIASES)) {
    assert.ok(data[key], `${brand} → ${key} is missing from h1b-sponsors.json`);
    assert.ok(data[key].approvals_last_2fy >= USCIS_THRESHOLD, `${brand} → ${key} is under the threshold`);
  }
});

test('one-word and renamed brands resolve; same-word strangers do not', () => {
  const { classifySponsorship } = require('../src/services/classifier');
  // All read UNKNOWN on 2026-11-02, hiding their jobs from the default view.
  for (const name of ['OpenAI', 'Uber', 'JPMorgan Chase', 'Walmart', 'T-Mobile', 'AT&T', 'Cisco', 'Notion', 'Instana', 'Harvey']) {
    assert.strictEqual(classifySponsorship('Software Engineer', name), 'YES', name);
  }
  // Different employers that share a word with a USCIS filer. Harvey left this
  // list when Harvey AI Corporation began filing; it maps there, not to Harvey Nash.
  for (const name of ['Exa', 'Lattice', 'Outset', 'Weave', 'Pure']) {
    assert.strictEqual(classifySponsorship('Software Engineer', name), 'UNKNOWN', name);
  }
  // Posting text still wins over the alias.
  assert.strictEqual(classifySponsorship('We are unable to sponsor visas for this role.', 'OpenAI'), 'NO');
});

test('only http(s) apply links are kept: a javascript: or data: link is dropped', () => {
  const { normalizeJob } = require('../src/services/normalize');
  const row = (apply_url) => normalizeJob(
    { source: 'test', company_name: 'Acme', job_title: 'Software Engineer', location: 'Austin, TX', apply_url },
    { filterUSOnly: true, filterSoftwareOnly: true, entryLevelMode: 'off' },
  );
  assert.ok(row('https://boards.greenhouse.io/acme/jobs/1'));
  for (const bad of ['javascript:alert(document.cookie)', ' JavaScript:alert(1)', 'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)', '//evil.example/x', '/jobs/1']) {
    assert.strictEqual(row(bad), null, bad);
  }
});

test('a numeric level 3+ is read like III: in range only when the posting puts it there', () => {
  const run = (title, description) =>
    normalizeJob(
      {
        source: 'greenhouse',
        company_name: 'Acme',
        job_title: title,
        location: 'San Francisco, CA',
        description,
        apply_url: `https://example.com/jobs/${encodeURIComponent(title + description)}`,
        date_posted: new Date().toISOString(),
      },
      { filterUSOnly: true, filterSoftwareOnly: true, entryLevelMode: 'permissive' }
    );
  for (const title of ['Software Engineer 3', 'Software Engineer III']) {
    assert.strictEqual(run(title, 'Build things.').is_senior, 1, title);
    assert.strictEqual(run(title, 'Requires 1+ years of experience.').is_senior, 0, `${title} with a 0-2 year requirement`);
  }
  // Not a level: "3D" and "5G", and "2" is mid-level like II.
  for (const title of ['3D Graphics Software Engineer', '5G Software Engineer', 'Software Engineer 2']) {
    assert.strictEqual(run(title, 'Build things.').is_senior, 0, title);
  }
});

test('a Workday "DE" country prefix is Germany, not Delaware', () => {
  const { countryOf } = require('../src/services/normalize');
  for (const loc of ['DE Bundesweit', 'DE-Berlin', 'DE - Bundesweit']) {
    assert.strictEqual(looksUS(loc), false, loc);
    assert.strictEqual(countryOf(loc), 'DE', loc);
  }
  for (const loc of ['Wilmington, DE', 'Dover, DE', 'Newark, DE, USA', 'Hanover, NH', 'Hamburg, NY']) {
    assert.strictEqual(countryOf(loc), 'US', loc);
  }
});

test('a gender tag missing its closing bracket is still removed', () => {
  const { stripGenderTag } = require('../src/services/normalize');
  assert.strictEqual(stripGenderTag('Software Engineer – Algorithms Engineering (m/w/d'), 'Software Engineer – Algorithms Engineering');
  assert.strictEqual(stripGenderTag('Backend Entwickler (m/w/d)'), 'Backend Entwickler');
  assert.strictEqual(stripGenderTag('Software Engineer, D'), 'Software Engineer, D');
});
