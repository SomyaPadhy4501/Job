'use strict';

// Where a posting is (src/services/geo.js, used by normalize.js), and the
// no-sponsorship / citizenship phrasings added on 2026-12-09. Both decide
// whether a job shows on the US board by default.

const test = require('node:test');
const assert = require('node:assert');
const { looksUS, countryOf, postingCountry, normalizeJob } = require('../src/services/normalize');
const { officeVerdict, remoteAbroad, bareRemote } = require('../src/services/geo');
const { classifySponsorship } = require('../src/services/classifier');
const { deriveRestriction } = require('../src/services/clearance');

test('offices abroad that contain a US city name are not US (live Genpact rows)', () => {
  for (const loc of [
    '1401-G-India: ASF Insignia Campus, Tower C, Kings Canyon Bld, G to 10 Flr, Gurugram',
    '1401-G-India: Floor 1 to 12, Hafeezpet Phoenix, Hyderabad',
  ]) {
    assert.strictEqual(looksUS(loc), false, loc);
    assert.strictEqual(countryOf(loc), null, loc);
  }
});

test('a remote posting in any named country is not US', () => {
  for (const loc of [
    'Remote - Ukraine',
    'Remote - India',
    'India (Remote)',
    'Honduras, Remote',
    'Remote, Kenya',
    'Remote - Philippines',
    'Remote | Vietnam',
    'Bangalore',
    'Pune, MH',
    'Hyderabad, Telangana',
    'Whitefield, Bengaluru',
    'Navi Mumbai',
    'Gurgaon / Noida',
    'Lagos, Nigeria',
    'Kraków, Poland',
    'São Paulo',
    'Remote - LATAM',
  ]) {
    assert.strictEqual(countryOf(loc), null, loc);
  }
});

test('German offices still go to the Germany board', () => {
  assert.strictEqual(countryOf('Düsseldorf, Remote'), 'DE');
  assert.strictEqual(countryOf('Berlin, Germany'), 'DE');
});

test('US places stay US, including towns named after countries', () => {
  for (const loc of [
    'Remote (US)',
    'Remote - US',
    'US - Remote (Any location)',
    'Remote, United States',
    'USA - GA (Remote)',
    'USAVAReston',
    'Fort MillCharlotte',
    '100 Mathilda PlaceSte 100 SunnyvaleCA 94086 6017',
    '1000 Nicollet Mall MinneapolisMN 55403 2542',
    'Albuquerque, New Mexico',
    'Lebanon, PA',
    'Holland, MI',
    'Toronto, New York, San Francisco',
    'Bangalore, India; Austin, TX',
    'San Antonio Home Office I',
    'Phoenix, AZ',
    'Phoenix Campus (Main)',
    'Indianapolis, Indiana',
    'Koreatown, Los Angeles, CA',
    'Remote',
    'Remote - California',
  ]) {
    assert.strictEqual(countryOf(loc), 'US', loc);
  }
});

test('one office verdict: a US state or code keeps a country-named town in the US', () => {
  assert.strictEqual(officeVerdict('Remote - Ukraine'), 'FOREIGN');
  assert.strictEqual(officeVerdict('Lebanon, PA'), null);
  assert.strictEqual(officeVerdict('Albuquerque, New Mexico'), null);
  assert.strictEqual(officeVerdict('Remote (US)'), 'US');
  assert.strictEqual(officeVerdict('Chennai, TN'), null); // TN reads as Tennessee here; FOREIGN_MARKERS settles it
  assert.strictEqual(countryOf('Chennai, TN'), null);
});

test('bare remote locations are the ones the description decides', () => {
  for (const loc of ['Remote', 'Fully Remote', 'Work from home', 'Virtual', 'Remote - Anywhere', '100% Remote']) {
    assert.strictEqual(bareRemote(loc), true, loc);
  }
  for (const loc of ['Remote - US', 'Remote, TX', 'Austin, TX', 'Remote - India', '']) {
    assert.strictEqual(bareRemote(loc), false, loc);
  }
});

test('a remote description that puts the job abroad', () => {
  for (const d of [
    'This role is based in Bangalore, India.',
    'You must reside in Canada to be considered.',
    'This is a remote role open to candidates in the Philippines.',
    'Fully remote within Poland.',
    'Location: Remote - India',
    'Compensation: 18-24 LPA',
    'CTC up to ₹30,00,000.',
    'Hybrid: 3 days a week at our office in Pune.',
  ]) {
    assert.strictEqual(remoteAbroad(d), 'ABROAD', d);
  }
});

test('a remote description that is open to the US, or says nothing, is not abroad', () => {
  assert.strictEqual(remoteAbroad('We are remote-first and hire across the US.'), null);
  assert.strictEqual(remoteAbroad('Join us! Our team is distributed.'), null);
  assert.strictEqual(remoteAbroad('We have offices in London and New York.'), null);
  assert.strictEqual(remoteAbroad(''), null);
  // Abroad and the US together: the AI check decides, the rules don't hide it.
  assert.strictEqual(remoteAbroad('Remote in the United States or Canada.'), null);
  assert.strictEqual(remoteAbroad('Our India-based team builds payments; you can be remote anywhere in the US.'), 'UNCLEAR');
});

test('a bare remote posting whose description says India is left off the US board', () => {
  assert.strictEqual(postingCountry('Remote', undefined, 'This role is remote within India.'), null);
  assert.strictEqual(postingCountry('Remote', undefined, 'Work from anywhere in the US.'), 'US');
  // A named US location is never overruled by the description.
  assert.strictEqual(postingCountry('Austin, TX', undefined, 'Our office in Pune is hybrid, 3 days a week.'), 'US');
  const job = normalizeJob(
    {
      source: 'greenhouse',
      company_name: 'Acme',
      job_title: 'Software Engineer',
      location: 'Remote',
      apply_url: 'https://boards.greenhouse.io/acme/jobs/1',
      description: 'We are hiring engineers based in Bengaluru, India. Remote within India.',
    },
    { filterUSOnly: true, filterSoftwareOnly: true, entryLevelMode: 'permissive' },
  );
  assert.strictEqual(job, null);
});

const verdict = (text) => {
  const sponsorship = classifySponsorship(text.toLowerCase(), 'Acme Unknown Co', []);
  return deriveRestriction({ job_title: 'Software Engineer', description: text, company_name: 'Acme Unknown Co', sponsorship });
};

test('no-sponsorship phrasings the classifier used to miss', () => {
  for (const text of [
    'We will not be sponsoring visas for this role.',
    'Not open to visa sponsorship.',
    'We cannot support visa sponsorship at this time.',
    'This role is not open to candidates who require sponsorship.',
    'OPT/CPT candidates will not be considered.',
    'The company is unable to support immigration sponsorship for this role.',
    'Applicants requiring immigration sponsorship now or in the future are not eligible.',
    'Must be a US citizen or green card holder; no H1B.',
  ]) {
    assert.ok(['NO_SPONSORSHIP', 'CITIZENSHIP'].includes(verdict(text)), text);
  }
});

test('citizenship phrasings the rules used to miss', () => {
  for (const text of [
    'Only US citizens and permanent residents will be considered.',
    'USC/GC only',
    'Must be able to pass a federal background check and be a US citizen.',
    'Requires U.S. citizenship due to government contract.',
  ]) {
    assert.strictEqual(verdict(text), 'CITIZENSHIP', text);
  }
});

test('open or neutral wording is left alone', () => {
  for (const text of [
    'We welcome applicants regardless of citizenship status.',
    'You do not need to be a US citizen to apply.',
    'We sponsor H-1B and support OPT candidates.',
    'No OPT experience required.',
    'We are an equal opportunity employer and do not discriminate on the basis of citizenship.',
    'Visa sponsorship is available for this role.',
    'Experience with GC tuning (garbage collection) in Java.',
    'Bonus points: Eligible for CJIS clearance (requires U.S. citizenship).',
  ]) {
    assert.strictEqual(verdict(text), '', text);
  }
});

test('a leading country code names the country (Workday "IN-HYD-SAR1"), not a US state', () => {
  // Live on the US board 2026-12-10 (Goc, Baker Hughes).
  for (const loc of [
    'IN-HYD-SAR1',
    'IN-BLR-BCPV',
    'IN-Maharashtra-Pune-7th Floor, Tower 1 & 2, Phoenix Millenium Towers S No. 132, 23. Pune-Bangalore Highway',
    'CA-Toronto',
    'CA-TOR-King St',
    'GB-London',
    'UK-Manchester',
    'PL-Warsaw',
    'MX-Guadalajara',
    'SG-Singapore',
    'IL-TLV',
  ]) {
    assert.strictEqual(postingCountry(loc, undefined, ''), null, loc);
    assert.strictEqual(looksUS(loc), false, loc);
  }
  // Even when the feed says US.
  assert.strictEqual(countryOf('IN-HYD-SAR1', ['US']), null);
  assert.strictEqual(countryOf('DE-Berlin', undefined), 'DE');
});

test('a US code or a state code with a US place stays US', () => {
  for (const loc of [
    'US-CA-Dublin',
    'IN-Indianapolis',
    'IN-IND-Indianapolis',
    'IN - Indianapolis, Indiana',
    'CA-San Jose',
    'DE-Wilmington',
    'DE-Newark, Delaware',
    'GA-Atlanta',
    'PA-Pittsburgh',
    'IL-Chicago',
    'CO-Denver',
    'MA-Boston',
    'NA-Remote',
    'San Francisco, CA, USA, London, UK',
    'london, wv, usa',
    'Vancouver, United States',
    'Remote - United States & Canada',
  ]) {
    assert.strictEqual(postingCountry(loc, undefined, ''), 'US', loc);
  }
});

test('a location naming a US place is never placed abroad by the AI check', () => {
  const { namesUSPlace } = require('../src/services/geo');
  const { wronglyAbroad } = require('../src/scripts/clear-ai-abroad');
  for (const loc of ['Pittsburgh, PA', 'Sunnyvale, CA 94086', 'Austin, Texas', 'Remote, USA', 'Remote - United States', 'US-CA-Dublin', 'New York, NY; London, UK']) {
    assert.strictEqual(namesUSPlace(loc), true, loc);
  }
  for (const loc of ['Remote', 'Vancouver, BC, CA', 'Newcastle upon Tyne , Tyne and Wear, Remote', 'IN-HYD-SAR1', 'Tbilisi, Georgia', 'Bangalore, India']) {
    assert.strictEqual(namesUSPlace(loc), false, loc);
  }
  // Live 2026-12-10: Confluence Technologies' Pittsburgh role; the AI said US yet hid it.
  assert.strictEqual(wronglyAbroad({ ai_us: 0, ai_country: 'US', location: 'Pittsburgh, PA' }), true);
  assert.strictEqual(wronglyAbroad({ ai_us: 0, ai_country: 'GB', location: 'Remote' }), false);
  assert.strictEqual(wronglyAbroad({ ai_us: 0, ai_country: 'GB', location: 'Newcastle upon Tyne , Tyne and Wear, Remote' }), false);
  assert.strictEqual(wronglyAbroad({ ai_us: null, ai_country: null, location: 'Pittsburgh, PA' }), false);
});

test('a "Location:" line abroad still hides a job whose location field names a US state', () => {
  const { locationLineAbroad } = require('../src/services/geo');
  const { wronglyAbroad } = require('../src/scripts/clear-ai-abroad');
  for (const line of ['Location: India Chennai (5 days/week)', 'Job Location: Bengaluru, Karnataka', 'Work location: Toronto, Ontario (hybrid)']) {
    assert.strictEqual(locationLineAbroad(line), true, line);
  }
  for (const line of ['Location: Chennai, India or Austin, Texas', 'Location: anywhere in the US or India', 'Location: Pittsburgh, PA', 'Work Location: Remote', 'right to work in the UK', 'You will work with teams in India']) {
    assert.strictEqual(locationLineAbroad(line), false, line);
  }
  // Live 2026-12-10: Appian stays hidden; Confluence comes back.
  assert.strictEqual(wronglyAbroad({ ai_us: 0, ai_country: 'IN', location: 'McLean, Virginia', ai_note: 'Location: India Chennai (5 days/week)' }), false);
  assert.strictEqual(wronglyAbroad({ ai_us: 0, ai_country: 'US', location: 'Pittsburgh, PA', ai_note: 'right to work in the UK' }), true);
  assert.strictEqual(wronglyAbroad({ ai_us: 0, ai_country: 'GB', location: 'Pittsburgh, PA', ai_note: 'right to work in the UK' }), true);
});
