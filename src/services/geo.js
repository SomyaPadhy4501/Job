'use strict';

// Where a posting is, read from its location text and, for remote postings,
// its description. Used by normalize.js (looksUS, countryOf, normalizeJob) so
// the US board keeps only jobs a person in the US can take.
//
// Two leaks this closes (live rows, 2026-12-09):
//   - Workday offices abroad that contain a US city name as a substring:
//     "1401-G-India: ASF Insignia Campus, …, Gurugram" passed on "sf ", and
//     "…, Hafeezpet Phoenix, Hyderabad" on "phoenix". US city names are now
//     matched as whole words, and a country name in an office settles it.
//   - "Remote - Ukraine" passed as a bare remote: most countries weren't in
//     the foreign list. Every country is now.
// And remote postings whose description says the job is abroad ("This role
// is remote within India", "CTC: 18 LPA") are read as abroad.

// Every country except the US, in lower case, as postings spell them. Left
// out on purpose: "georgia" (a US state; Tbilisi is in FOREIGN_MARKERS) and
// "jersey" (New Jersey). Names that are also small US towns (Lebanon, PA;
// Holland, MI; Peru, IN) are guarded by the state code that follows them.
const COUNTRIES = [
  'afghanistan', 'albania', 'algeria', 'andorra', 'angola', 'antigua and barbuda', 'argentina', 'armenia',
  'australia', 'austria', 'azerbaijan', 'bahamas', 'bahrain', 'bangladesh', 'barbados', 'belarus', 'belgium',
  'belize', 'benin', 'bhutan', 'bolivia', 'bosnia and herzegovina', 'bosnia', 'botswana', 'brazil', 'brasil',
  'brunei', 'bulgaria', 'burkina faso', 'burundi', 'cambodia', 'cameroon', 'canada', 'cape verde',
  'central african republic', 'chad', 'chile', 'china', 'colombia', 'comoros', 'congo', 'costa rica',
  "cote d'ivoire", 'ivory coast', 'croatia', 'cuba', 'cyprus', 'czech republic', 'czechia', 'denmark',
  'djibouti', 'dominican republic', 'dominica', 'ecuador', 'egypt', 'el salvador', 'equatorial guinea',
  'eritrea', 'estonia', 'eswatini', 'ethiopia', 'fiji', 'finland', 'france', 'gabon', 'gambia', 'germany',
  'deutschland', 'ghana', 'greece', 'grenada', 'guatemala', 'guinea', 'guinea-bissau', 'guyana', 'haiti',
  'honduras', 'hong kong', 'hungary', 'iceland', 'india', 'indonesia', 'iran', 'iraq', 'ireland', 'israel',
  'italy', 'italia', 'jamaica', 'japan', 'jordan', 'kazakhstan', 'kenya', 'kiribati', 'kosovo', 'kuwait',
  'kyrgyzstan', 'laos', 'latvia', 'lebanon', 'lesotho', 'liberia', 'libya', 'liechtenstein', 'lithuania',
  'luxembourg', 'macau', 'macao', 'madagascar', 'malawi', 'malaysia', 'maldives', 'mali', 'malta',
  'marshall islands', 'mauritania', 'mauritius', 'mexico', 'méxico', 'micronesia', 'moldova', 'monaco',
  'mongolia', 'montenegro', 'morocco', 'mozambique', 'myanmar', 'namibia', 'nauru', 'nepal', 'netherlands',
  'the netherlands', 'new zealand', 'nicaragua', 'niger', 'nigeria', 'north korea', 'north macedonia',
  'macedonia', 'norway', 'oman', 'pakistan', 'palau', 'palestine', 'panama', 'papua new guinea', 'paraguay',
  'peru', 'philippines', 'poland', 'polska', 'portugal', 'qatar', 'romania', 'russia', 'russian federation',
  'rwanda', 'saint lucia', 'samoa', 'san marino', 'saudi arabia', 'senegal', 'serbia', 'seychelles',
  'sierra leone', 'singapore', 'slovakia', 'slovenia', 'solomon islands', 'somalia', 'south africa',
  'south korea', 'korea', 'republic of korea', 'south sudan', 'spain', 'españa', 'sri lanka', 'sudan',
  'suriname', 'sweden', 'switzerland', 'syria', 'taiwan', 'tajikistan', 'tanzania', 'thailand',
  'timor-leste', 'togo', 'tonga', 'trinidad and tobago', 'tunisia', 'turkey', 'türkiye', 'turkiye',
  'turkmenistan', 'tuvalu', 'uganda', 'ukraine', 'united arab emirates', 'uae', 'united kingdom', 'uk',
  'great britain', 'england', 'scotland', 'wales', 'northern ireland', 'uruguay', 'uzbekistan', 'vanuatu',
  'vatican city', 'venezuela', 'vietnam', 'viet nam', 'yemen', 'zambia', 'zimbabwe',
];

// Cities and regions abroad that no US place shares, weighted to where the
// board's leaks come from (India first). A US city name in the same office
// doesn't rescue these ("Hafeezpet Phoenix, Hyderabad"); a US state does
// ("Delhi, NY" is not Delhi).
const FOREIGN_PLACES = [
  // India: cities, then states and union territories.
  'bangalore', 'bengaluru', 'hyderabad', 'secunderabad', 'chennai', 'madras', 'mumbai', 'bombay', 'navi mumbai',
  'thane', 'pune', 'new delhi', 'delhi ncr', 'noida', 'greater noida', 'gurgaon', 'gurugram', 'ghaziabad',
  'faridabad', 'kolkata', 'calcutta', 'ahmedabad', 'gandhinagar', 'vadodara', 'surat', 'kochi', 'cochin',
  'trivandrum', 'thiruvananthapuram', 'coimbatore', 'madurai', 'mysore', 'mysuru', 'mangalore', 'mangaluru',
  'jaipur', 'chandigarh', 'mohali', 'indore', 'bhopal', 'nagpur', 'nashik', 'lucknow', 'kanpur', 'bhubaneswar',
  'visakhapatnam', 'vizag', 'vijayawada', 'guntur', 'warangal', 'hubli', 'belgaum', 'belagavi', 'goa',
  'dehradun', 'patna', 'ranchi', 'raipur', 'guwahati', 'ludhiana', 'amritsar', 'hafeezpet', 'hitech city',
  'hi-tech city', 'gachibowli', 'madhapur', 'whitefield', 'electronic city', 'manyata', 'powai', 'andheri',
  'hinjewadi', 'magarpatta', 'kharadi', 'cyber city', 'karnataka', 'telangana', 'tamil nadu', 'maharashtra',
  'uttar pradesh', 'haryana', 'kerala', 'gujarat', 'west bengal', 'andhra pradesh', 'odisha', 'rajasthan',
  'madhya pradesh', 'punjab', 'bihar', 'jharkhand', 'chhattisgarh', 'uttarakhand', 'assam',
  // Elsewhere in Asia and the Pacific.
  'karachi', 'lahore', 'islamabad', 'rawalpindi', 'dhaka', 'colombo', 'kathmandu', 'manila', 'makati',
  'taguig', 'cebu', 'quezon city', 'pasig', 'jakarta', 'bandung', 'kuala lumpur', 'petaling jaya', 'penang',
  'cyberjaya', 'bangkok', 'ho chi minh', 'saigon', 'hanoi', 'da nang', 'shenzhen', 'shanghai', 'beijing',
  'guangzhou', 'hangzhou', 'chengdu', 'nanjing', 'suzhou', 'wuhan', 'xian', "xi'an", 'tianjin', 'dalian',
  'hsinchu', 'taipei', 'kaohsiung', 'tokyo', 'osaka', 'yokohama', 'kyoto', 'fukuoka', 'seoul', 'busan',
  'pangyo', 'seongnam', 'sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'canberra', 'auckland',
  'wellington',
  // Middle East and Africa.
  'dubai', 'abu dhabi', 'riyadh', 'jeddah', 'doha', 'tel aviv', 'tel-aviv', 'herzliya', 'haifa',
  "ra'anana", 'raanana', 'petah tikva', 'jerusalem', 'cairo', 'lagos', 'nairobi', 'johannesburg',
  'cape town', 'casablanca', 'kigali', 'accra',
  // Latin America.
  'são paulo', 'sao paulo', 'rio de janeiro', 'belo horizonte', 'florianópolis', 'florianopolis', 'curitiba',
  'porto alegre', 'recife', 'buenos aires', 'córdoba', 'montevideo', 'bogotá', 'bogota', 'medellín',
  'medellin', 'guadalajara', 'monterrey', 'ciudad de méxico', 'mexico city', 'cdmx', 'tijuana', 'querétaro',
  'queretaro', 'lima', 'santiago de chile', 'quito', 'san josé, costa rica', 'heredia',
  // Europe (only names no US place uses).
  'kraków', 'krakow', 'wrocław', 'wroclaw', 'gdańsk', 'gdansk', 'warsaw', 'warszawa', 'poznań', 'poznan',
  'łódź', 'lodz', 'bucharest', 'cluj', 'iasi', 'timișoara', 'timisoara', 'budapest', 'prague', 'praha',
  'brno', 'bratislava', 'ljubljana', 'zagreb', 'belgrade', 'novi sad', 'sofia, bulgaria', 'kyiv', 'kiev',
  'lviv', 'kharkiv', 'odesa', 'minsk', 'vilnius', 'kaunas', 'riga', 'tallinn', 'helsinki', 'espoo',
  'stockholm', 'gothenburg', 'göteborg', 'malmö', 'malmo', 'copenhagen', 'aarhus', 'oslo', 'bergen, norway',
  'amsterdam', 'rotterdam', 'eindhoven', 'utrecht', 'the hague', 'brussels', 'antwerp', 'ghent', 'leuven',
  'luxembourg city', 'zürich', 'zurich', 'geneva', 'genève', 'lausanne', 'basel', 'lisbon', 'lisboa',
  'porto, portugal', 'madrid', 'barcelona', 'valencia, spain', 'seville', 'málaga', 'malaga', 'bilbao',
  'milan', 'milano', 'turin', 'torino', 'bologna', 'munich', 'münchen', 'frankfurt', 'stuttgart', 'düsseldorf',
  'cologne', 'köln', 'edinburgh', 'glasgow', 'belfast', 'reading, uk', 'cambridge, uk', 'manchester, uk',
  'istanbul', 'ankara', 'athens, greece', 'thessaloniki', 'yerevan', 'tbilisi', 'baku', 'almaty',
  // Canada (cities no US place shares).
  'toronto', 'montréal', 'montreal', 'vancouver, bc', 'vancouver, british columbia', 'calgary', 'edmonton',
  'ottawa', 'mississauga', 'waterloo, on', 'waterloo, ontario', 'kitchener', 'winnipeg', 'halifax, ns',
  'québec', 'quebec', 'burnaby', 'markham', 'brampton', 'ontario, canada', 'british columbia', 'alberta',
  'nova scotia',
];

// US state names, blanked before country names are read, so "New Mexico" is
// not Mexico and "Indiana" never touches India (word boundaries do that too).
const US_STATE_NAMES = [
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware', 'florida',
  'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas', 'kentucky', 'louisiana', 'maine',
  'maryland', 'massachusetts', 'michigan', 'minnesota', 'mississippi', 'missouri', 'montana', 'nebraska',
  'nevada', 'new hampshire', 'new jersey', 'new mexico', 'new york', 'north carolina', 'north dakota', 'ohio',
  'oklahoma', 'oregon', 'pennsylvania', 'rhode island', 'south carolina', 'south dakota', 'tennessee', 'texas',
  'utah', 'vermont', 'virginia', 'washington', 'west virginia', 'wisconsin', 'wyoming', 'district of columbia',
];
const US_STATE_CODES = new Set(
  ('al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ' +
    'ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc').split(' '),
);

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whole words only, with letters outside ASCII ("são", "kraków") counted as
// letters: \b alone treats "ã" as a boundary.
const wordsRe = (list) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...list].sort((a, b) => b.length - a.length).map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'iu');

const COUNTRY_RE = wordsRe(COUNTRIES);
const FOREIGN_PLACE_RE = wordsRe(FOREIGN_PLACES);
const STATE_NAME_RE = wordsRe(US_STATE_NAMES);
const STATE_NAME_RE_G = new RegExp(STATE_NAME_RE.source, 'giu');
// "the US", "U.S.", "USA", "United States", "U.S.A", "US-based", "Remote (US)".
const US_WORDS = /(?<![\p{L}])(?:u\.s\.a?\.?|usa|united states(?: of america)?|us(?=$|[\s,;:)/\-–|]))(?![\p{L}])/iu;

// A segment that is exactly a US state code: "Lebanon, PA", "Peru, IN".
function hasStateCode(office) {
  return office
    .split(/[,|/()\-–]/)
    .map((s) => s.trim().toLowerCase())
    .some((s) => US_STATE_CODES.has(s));
}

// ─── Workday-style country prefixes ──────────────────────────────────────────
// "IN-HYD-SAR1", "GB-London", "PL-Warsaw-Office": a leading ISO 3166 code in
// capitals and a dash names the country; "US-CA-Dublin" stays US. A code that
// is also a US state's (IN Indiana, CA California, DE Delaware, GA, PA, IL…)
// counts only when a city code of that country ("IN-HYD", "IN-BLR") or a place
// abroad ("IN-Maharashtra-Pune") follows, and no US state is named, so
// "IN-Indianapolis" and "CA-San Jose" fall through to the other rules.
const ISO2_ABROAD = new Set(
  ('AD AE AF AG AI AL AM AO AQ AR AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
    'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO ' +
    'FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM ' +
    'JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MQ ' +
    'MR MS MT MU MV MW MX MY MZ NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PS PT PW PY QA RE RO ' +
    'RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT ' +
    'TV TW TZ UA UG UK UY UZ VA VC VE VG VN VU WF WS YE YT ZA ZM ZW').split(' '),
);
// "NA" is left out on purpose: "NA-Remote" is as likely "not applicable" or
// North America as Namibia. The US's territories (PR, GU, VI, AS, MP, UM) are
// not abroad.
const CITY_CODES = {
  IN: ['HYD', 'BLR', 'BLR1', 'BNG', 'BAN', 'PNQ', 'PUN', 'MAA', 'CHN', 'BOM', 'MUM', 'DEL', 'NDL', 'CCU', 'KOL',
    'GGN', 'GUR', 'NOI', 'NOIDA', 'AMD', 'COK', 'TRV', 'CJB', 'JAI', 'IXC'],
  CA: ['YYZ', 'YVR', 'YUL', 'YOW', 'YYC', 'YEG', 'YWG', 'YHZ', 'YKF', 'TOR', 'MTL'],
  DE: ['BER', 'MUC', 'FRA', 'HAM', 'CGN', 'DUS', 'STR'],
  IL: ['TLV', 'HFA'],
  CO: ['BOG', 'MDE'],
  AR: ['BUE', 'EZE'],
  ID: ['JKT', 'CGK'],
  MA: ['CAS', 'CMN'],
};
const PREFIX_RE = /^\s*([A-Z]{2})\s?[-–]\s?(.*)$/s;

// 'US' or 'FOREIGN' from a leading country code, else null.
function prefixVerdict(office) {
  const m = PREFIX_RE.exec(String(office || ''));
  if (!m) return null;
  const [, code, rest] = m;
  if (code === 'US') return 'US';
  if (!ISO2_ABROAD.has(code)) return null;
  if (!US_STATE_CODES.has(code.toLowerCase())) return 'FOREIGN';
  const first = rest.split(/[-–\s,/]/)[0];
  if ((CITY_CODES[code] || []).includes(first)) return 'FOREIGN';
  const r = rest.toLowerCase();
  if (STATE_NAME_RE.test(r)) return null;
  if (FOREIGN_PLACE_RE.test(r) || COUNTRY_RE.test(r)) return 'FOREIGN';
  return null;
}

// Whether a location names the United States or a state in its own words
// ("Pittsburgh, PA", "Austin, Texas", "Remote, USA", "US-CA-Dublin"). The AI
// board check's "abroad" never overrides such a location (the same rule as
// crates/accounts/src/board_check.rs `names_us_place`). Georgia is left out
// (also a country); "Vancouver, BC, CA" is Canada.
const PROVINCE_CODES = new Set('AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '));
function namesUSPlace(location) {
  const l = String(location || '');
  if (/\b(?:usa|united states)\b/i.test(l) || /\bU\.S\./.test(l) || /^\s*US\s?[-–]/.test(l)) return true;
  const parts = l.split(/[,;|()/]/).map((s) => s.trim()).filter(Boolean);
  const first = (p) => p.split(/\s+/)[0];
  const canadian = parts.some((p) => PROVINCE_CODES.has(first(p)));
  return parts.some((p) => {
    const w = first(p);
    if (w === 'US') return true;
    if (/^[A-Z]{2}$/.test(w) && US_STATE_CODES.has(w.toLowerCase()) && !(canadian && w === 'CA')) return true;
    const n = p.toLowerCase();
    return n !== 'georgia' && US_STATE_NAMES.includes(n);
  });
}

// A line of the posting that states the job's location abroad and names no
// US place ("Location: India Chennai (5 days/week)"): it places the job
// abroad even when the location field names a US state (Appian's "McLean,
// Virginia", its headquarters). Same rule as board_check.rs
// `location_line_abroad`.
function locationLineAbroad(line) {
  const m = /\b(?:job |work )?location\s*:\s*(.+)/i.exec(String(line || ''));
  if (!m) return false;
  const place = m[1];
  if (namesUSPlace(place) || /\b(?:US|America)\b/.test(place)) return false;
  const p = place.toLowerCase();
  return COUNTRY_RE.test(p.replace(STATE_NAME_RE_G, ' ')) || FOREIGN_PLACE_RE.test(p);
}

// One office's verdict from its own words: 'US' when it names the United
// States, 'FOREIGN' when it names another country (and no US state) or a
// city abroad (and no US state), else null for normalize.js's older rules.
function officeVerdict(office) {
  const o = String(office || '').toLowerCase();
  if (!o.trim()) return null;
  if (US_WORDS.test(o)) return 'US';
  // Before the state codes: "IN-HYD-SAR1" is India, not Indiana.
  const prefixed = prefixVerdict(office);
  if (prefixed) return prefixed;
  const stateNamed = STATE_NAME_RE.test(o);
  const unstated = o.replace(STATE_NAME_RE_G, ' ');
  if (COUNTRY_RE.test(unstated) && !stateNamed && !hasStateCode(o)) return 'FOREIGN';
  if (FOREIGN_PLACE_RE.test(o) && !stateNamed && !hasStateCode(o)) return 'FOREIGN';
  return null;
}

// The offices in a location string: "A; B", "A or B", "A | B".
function offices(location) {
  return String(location || '')
    .split(/;|\s+or\s+|\|/i)
    .map((x) => x.trim())
    .filter(Boolean);
}

// ─── Remote postings whose description puts the job abroad ─────────────────

const ABROAD_WORDS = [
  ...COUNTRIES, ...FOREIGN_PLACES, 'emea', 'apac', 'latam', 'latin america', 'south america', 'central america',
  'europe', 'the eu', 'asia', 'asia pacific',
];
const ABROAD_GROUP = `(?:${[...ABROAD_WORDS].sort((a, b) => b.length - a.length).map(escape).join('|')})`;
const END = String.raw`(?![\p{L}\p{N}])`;
const re = (s) => new RegExp(s, 'iu');
// Statements about where this job or its holder is: "This role is based in
// India", "you must reside in Canada", "remote within Poland", "Remote -
// Brazil", "open to candidates in the UK", "hybrid, 3 days a week at our
// office in Pune". Pay in rupees says India too.
const ABROAD_STRONG = [
  re(String.raw`\b(?:role|position|job|opening|candidates?|applicants?|you|must|should|will|need to|required to|be)\b[^.\n]{0,25}?\b(?:based|located|living|residing|reside|live|work(?:ing)? from)\s+(?:in|within|out of|from)\s+(?:the\s+)?${ABROAD_GROUP}${END}`),
  re(String.raw`\bremote(?:ly)?\b[^.\n]{0,30}?\b(?:in|within|from|across)\s+(?:the\s+)?${ABROAD_GROUP}${END}`),
  re(String.raw`\bremote\s*[-–(,:]\s*${ABROAD_GROUP}${END}`),
  re(String.raw`\b(?:candidates|applicants|people|engineers|talent)\s+(?:who are\s+)?(?:located|based|living|residing)?\s*(?:in|from)\s+(?:the\s+)?${ABROAD_GROUP}${END}`),
  re(String.raw`\b(?:office|offices|hub|campus)\s+in\s+${ABROAD_GROUP}${END}[^.\n]{0,40}\b(?:hybrid|onsite|on-site|in-office|days a week)`),
  re(String.raw`\b(?:hybrid|onsite|on-site|in-office|days a week)\b[^.\n]{0,40}?\b(?:office|offices|hub|campus)\s+in\s+${ABROAD_GROUP}${END}`),
  /₹|\binr\b|\blpa\b|\b\d+(?:\.\d+)?\s*lakhs?\b|\blakhs? per annum\b/i,
];
// Looser mentions: a company "based in London", "our India-based team".
// They don't settle it; they make a posting worth the AI check.
const ABROAD_WEAK = [
  re(String.raw`\b(?:based|located|headquartered)\s+(?:in|out of)\s+(?:the\s+)?${ABROAD_GROUP}${END}`),
  re(String.raw`(?<![\p{L}])${ABROAD_GROUP}[\s-]+(?:based|remote)\b`),
];
// The same kinds of statements about the US ("remote in the US", "US-based",
// "must reside in the United States", "remote, Texas"): open to the US too.
const US_PLACE = `(?:usa|united states(?: of america)?|(?<!latin |south |central )america|${US_STATE_NAMES.map(escape).join('|')})`;
const US_STATEMENTS = [
  re(String.raw`\b(?:based|located|living|residing|reside|live|remote(?:ly)?|anywhere|candidates|applicants)\b[^.\n]{0,40}?\b${US_PLACE}${END}`),
  re(String.raw`\b${US_PLACE}[\s-]+(?:based|remote)\b`),
];

/**
 * For a posting whose location says only "Remote", what its description says
 * about where the job is:
 *   'ABROAD'  it plainly puts the job in another country, and never the US
 *   'UNCLEAR' it names somewhere abroad, but loosely or next to the US
 *   null      nothing about abroad
 */
function remoteAbroad(description) {
  // "US" and "U.S." are read before lower-casing, where "us" is a pronoun.
  const t = String(description || '')
    .replace(/\bU\.S\.(?:A\.?)?|\bUSA?\b/g, ' united states ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (!t.trim()) return null;
  const strong = ABROAD_STRONG.some((r) => r.test(t));
  const weak = strong || ABROAD_WEAK.some((r) => r.test(t));
  if (!weak) return null;
  const us = US_STATEMENTS.some((r) => r.test(t));
  return strong && !us ? 'ABROAD' : 'UNCLEAR';
}

// A location that says only that the job is remote, with no place: "Remote",
// "Remote - Anywhere", "Work from home", "Virtual". These are the ones whose
// description decides.
function bareRemote(location) {
  const l = String(location || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!l) return false;
  return /^(?:(?:fully|100|full|time|remote|virtual|work|from|at|home|wfh|telecommute|telework|distributed|flexible|hybrid|location|any|anywhere|or|first|position|role|based|nationwide|in|the)\s*)+$/.test(l);
}

module.exports = {
  COUNTRIES,
  FOREIGN_PLACES,
  officeVerdict,
  prefixVerdict,
  namesUSPlace,
  locationLineAbroad,
  offices,
  remoteAbroad,
  bareRemote,
  hasStateCode,
};
