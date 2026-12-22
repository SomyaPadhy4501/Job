'use strict';

const { classifySponsorship } = require('./classifier');
const { classifyGermanSponsorship } = require('./sponsorship-de');
const { classifyCategory } = require('./category');
const { deriveRestriction } = require('./clearance');
const { experienceProfile, askedYears, MAX_YOE, SENIOR_YEARS } = require('./experience');
const { officeVerdict, prefixVerdict, offices: geoOffices, remoteAbroad, bareRemote } = require('./geo');

// Some APIs send the markup itself escaped: Greenhouse's content=true returns
// "&lt;p&gt;8+&amp;nbsp;years…". Stripping tags before unescaping left the tags
// in the stored text and "&nbsp;" between the number and "years", so the years
// were never read. Escaped markup is unescaped first.
const ESCAPED_TAG = /&lt;\/?[a-z][a-z0-9]*[^&]{0,200}?&gt;/i;

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function stripHtml(html) {
  if (!html) return '';
  let s = String(html);
  if (ESCAPED_TAG.test(s)) s = decodeEntities(s);
  return s
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d{1,6});/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

// ─── Company names ───────────────────────────────────────────────────────────
//
// Some sources hand us a page headline instead of an employer: the browser
// extension read Tesla's careers page as "Build your Career at Tesla". The
// USCIS lookup can't resolve that, so all 150 Tesla rows landed UNKNOWN.
const HEADLINE_COMPANY = /\b(?:careers?|jobs?|work|life|opportunities)\s+(?:at|with|@)\s+(.+)$/i;

function cleanCompanyName(name) {
  const n = String(name || '').trim();
  const m = n.match(HEADLINE_COMPANY);
  if (!m) return n;
  const named = m[1].trim();
  return named.split(/\s+/).length <= 4 ? named : n;
}

// ─── Apply-link canonicalisation ─────────────────────────────────────────────
//
// The same posting arrives under several URLs: one source appends
// ?utm_source=…, another ?gh_src=…, a third drops the "www.". On 2026-10-31 the
// live board held 97 duplicate rows this way, mostly the same job from two
// sources (Amazon via its own collector and via the GitHub new-grad list).
//
// Only parameters that are purely tracking are stripped from the STORED link.
// Others are load-bearing — gh_jid and jobId identify the posting on embedded
// boards — so they stay.
const TRACKING_PARAM = /^(?:utm_[a-z_]+|gh_src|_gl|_ga|fbclid|gclid|mc_cid|mc_eid|trk|ref|referer|referrer|lever-source|lever-origin)$/i;

function stripTracking(url) {
  const s = String(url || '').trim();
  let u;
  try { u = new URL(s); } catch { return s; }
  for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAM.test(k)) u.searchParams.delete(k);
  return u.toString();
}

function isWebUrl(url) {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

// Comparison key only — never stored or linked. Also ignores scheme, case of
// the host, a leading "www." , a trailing slash and parameter order.
//
// The fragment is KEPT. Hash-routed boards put the job in it ("#/job/123"),
// and the browser extension stores id-only postings as "<search page>#job-<id>".
// Dropping it made all 150 Tesla rows one "duplicate" on 2026-10-31, and the
// cleanup deleted 149 of them.
function canonicalUrl(url) {
  let u;
  try { u = new URL(stripTracking(url)); } catch { return String(url || '').trim().toLowerCase(); }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname.replace(/\/+$/, '') || '/';
  const params = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  const q = params.length ? `?${new URLSearchParams(params).toString()}` : '';
  return `${host}${path}${q}${u.hash || ''}`;
}

function normalizeLocation(loc) {
  if (!loc) return '';
  return String(loc).replace(/\s+/g, ' ').trim();
}

// Normalize any source's date string / number to ISO 8601.
// Handles: ISO strings, "Month DD, YYYY" (Amazon), Unix epoch seconds or ms.
// Returns null if unparseable — callers treat null as "unknown date".
function parseDateToIso(v) {
  if (v == null || v === '') return null;
  let d;
  if (typeof v === 'number') {
    d = new Date(v > 1e12 ? v : v * 1000); // seconds vs ms
  } else {
    const s = String(v).trim();
    if (!s) return null;
    d = new Date(s);
  }
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ─── US location heuristic ─────────────────────────────────────────────────
const US_STATES = new Set([
  'al','ak','az','ar','ca','co','ct','de','fl','ga','hi','id','il','in','ia',
  'ks','ky','la','me','md','ma','mi','mn','ms','mo','mt','ne','nv','nh','nj',
  'nm','ny','nc','nd','oh','ok','or','pa','ri','sc','sd','tn','tx','ut','vt',
  'va','wa','wv','wi','wy','dc',
]);
const US_STATE_NAMES = [
  'alabama','alaska','arizona','arkansas','california','colorado','connecticut',
  'delaware','florida','georgia','hawaii','idaho','illinois','indiana','iowa',
  'kansas','kentucky','louisiana','maine','maryland','massachusetts','michigan',
  'minnesota','mississippi','missouri','montana','nebraska','nevada',
  'new hampshire','new jersey','new mexico','new york','north carolina',
  'north dakota','ohio','oklahoma','oregon','pennsylvania','rhode island',
  'south carolina','south dakota','tennessee','texas','utah','vermont',
  'virginia','washington','west virginia','wisconsin','wyoming',
  'district of columbia',
];
// Enterprise employers name facilities rather than cities — "San Antonio Home
// Office I", "Tampa Campus", "Plano Legacy", "SMYRNA PACES SUMMIT - 9125".
// Those carry no state abbreviation, so without the city name here they were
// dropped as non-US: 88 USAA postings alone died on "San Antonio Home Office".
// Weighted toward the metros this board targets (TX, NJ, Atlanta, SF Bay, NY,
// Boston) but covers the large US metros generally.
const US_CITY_MARKERS = [
  // Northeast
  'new york','nyc','brooklyn','queens','manhattan','jersey city','newark',
  'hoboken','princeton','edison','boston','cambridge','somerville','waltham',
  'burlington','needham','quincy','philadelphia','pittsburgh','baltimore',
  'washington, dc','washington dc','arlington','alexandria','reston','mclean',
  'stamford','hartford','providence',
  // Southeast
  'atlanta','alpharetta','smyrna','marietta','duluth','charlotte','raleigh',
  'durham','miami','orlando','tampa','jacksonville','nashville','richmond',
  'columbia','birmingham',
  // Texas + South Central
  'austin','dallas','houston','san antonio','plano','irving','fort worth',
  'frisco','richardson','round rock','el paso','oklahoma city',
  // Midwest
  'chicago','minneapolis','st. paul','detroit','columbus','cleveland',
  'cincinnati','indianapolis','kansas city','st. louis','milwaukee','omaha',
  'joliet','madison','ann arbor',
  // West
  'san francisco','sf ','bay area','san jose','palo alto','mountain view',
  'sunnyvale','santa clara','menlo park','redwood city','cupertino','fremont',
  'oakland','berkeley','san mateo','los angeles','san diego','irvine',
  'seattle','bellevue','redmond','portland','denver','boulder','phoenix',
  'tempe','scottsdale','salt lake city','las vegas','albuquerque','boise',
];

// Foreign locations frequently use an ISO 3166 alpha-3 country code as the last
// token — "Barcelona, ESP", "Kraków, POL", "Amman, JOR". None of these appear in
// FOREIGN_MARKERS, so they would slip through any loosening of the default.
// Matched only as the FINAL token, because several codes collide with ordinary
// English words ("can", "are", "chn" is safe but "can" is not).
const FOREIGN_ISO3 = new Set([
  'esp','pol','jor','irl','gbr','deu','fra','ind','can','mex','bra','jpn','chn',
  'sgp','aus','nld','swe','che','isr','phl','rou','cze','prt','hun','tur','zaf',
  'kor','twn','hkg','mys','idn','vnm','tha','nzl','arg','chl','col','per','egy',
  'nga','are','sau','dnk','nor','fin','aut','bel','grc','ita','ukr','srb','hrv',
  'bgr','ltu','lva','est','svk','svn','mar','ken','pak','bgd','lka','npl','crc',
]);
function endsWithForeignIso3(l) {
  const tokens = l.trim().split(/[\s,]+/).filter(Boolean);
  const last = tokens[tokens.length - 1];
  return !!last && last.length === 3 && FOREIGN_ISO3.has(last);
}

// Any of these markers in a location string marks the row as non-US — they
// override the "bare remote → US" heuristic and the US_STATES `ca` fallback
// (which would otherwise match both California and Canada). Kept broad: it's
// cheaper to let a few borderline US rows through than to leak foreign ones.
const FOREIGN_TRAILING =
  /^(?:ontario|quebec|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick|newfoundland(?: and labrador)?|prince edward island|on|bc|qc|ab|canada|mexico|india|china|japan|germany|france|spain|ireland|united kingdom|uk|england|netherlands|poland|israel|singapore|philippines|brazil|australia|south korea|korea|taiwan)$/;

// From "noida" on: places whose country code or name collides with a US
// state, so without a marker they reach the state-token fallback: "Noida,
// Uttar Pradesh, IN" read as Indiana, "Haifa, Haifa District, IL" as Illinois,
// "Medellín, Antioquia, CO" as Colorado, "Tbilisi, Georgia" as Georgia.
const FOREIGN_MARKERS =
  /\b(worldwide|global|anywhere|emea|apac|latam|eu|europe|european|asia|asian|india|uk|united kingdom|ireland|scotland|wales|germany|deutschland|france|spain|portugal|netherlands|belgium|poland|czech|romania|hungary|denmark|norway|sweden|finland|switzerland|austria|canada|canadian|ontario|toronto|montreal|quebec|vancouver|calgary|british columbia|alberta|manitoba|brazil|mexico|argentina|chile|colombia|peru|australia|japan|singapore|israel|nigeria|egypt|china|turkey|dubai|uae|united arab emirates|saudi|qatar|bahrain|new zealand|south africa|thailand|vietnam|philippines|indonesia|malaysia|pakistan|bangladesh|berlin|london|paris|amsterdam|sydney|melbourne|bangalore|bengaluru|hyderabad|delhi|mumbai|chennai|pune|tokyo|seoul|tel aviv|bogota|santiago|buenos aires|taipei|hong kong|madrid|rome|athens|oslo|stockholm|copenhagen|helsinki|zurich|geneva|brussels|prague|budapest|warsaw|bucharest|lisbon|istanbul|barcelona|munich|frankfurt|milan|shanghai|beijing|grünheide|gruenheide|tilburg|eindhoven|krakow|noida|gurgaon|gurugram|kolkata|ahmedabad|kochi|coimbatore|jaipur|chandigarh|trivandrum|thiruvananthapuram|mysore|mysuru|karnataka|telangana|tamil nadu|maharashtra|uttar pradesh|haryana|kerala|gujarat|west bengal|andhra pradesh|haifa|herzliya|medell[ií]n|costa rica|burnaby|bavaria|shenzhen|taiwan|hsinchu|korea|tbilisi)\b/i;

// US city names as whole words: "ASF Insignia Campus, …, Gurugram" passed on
// the substring "sf " and "Hafeezpet Phoenix, Hyderabad" on "phoenix".
const US_CITY_RE = new RegExp(
  `(?<![a-z])(?:${US_CITY_MARKERS.map((c) => c.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![a-z])`,
);

function looksUS(location) {
  if (!location) return true; // unknown → don't drop
  const l = location.toLowerCase();

  // Explicit US → pass. "North America" / "Americas" / "USCA" (US+Canada) are
  // multi-country labels that always include the US, so they belong here — they
  // used to fall through every branch below and get dropped.
  if (/\b(u\.?s\.?a?\.?|united states)\b/.test(l)) return true;
  if (/\b(north america|americas|usca)\b/.test(l)) return true;

  // An ISO alpha-3 country code as the final token settles it, and must be
  // checked BEFORE the city list: several US city names also exist abroad, so
  // "Cambridge, GBR" and "Birmingham, GBR" would otherwise match a US city and
  // pass. Only the last token is considered — some codes collide with ordinary
  // words.
  if (endsWithForeignIso3(l)) return false;

  // Same reasoning for a trailing province or country name: "Richmond Hill,
  // Ontario" and "Vancouver, British Columbia" otherwise pass on the US city
  // names Richmond and Vancouver below (both arrived that way from Tesla's
  // board, 2026-10-31). Last segment only, so a multi-office "Austin, TX or
  // Toronto" listing that ends in a US place is unaffected.
  // Checked per office: "Dallas, Texas; …; Vancouver, Canada" lists US
  // offices too, so it's only foreign when every office ends abroad.
  const offices = geoOffices(l);
  if (offices.length && offices.every((o) => FOREIGN_TRAILING.test(o.split(',').pop().trim()))) return false;

  // Every office names another country, or a city abroad, and no US state
  // (geo.js): "1401-G-India: …, Hafeezpet Phoenix, Hyderabad", "Remote -
  // Ukraine", "Bangalore". Runs before the US city names, which also exist
  // abroad or inside foreign addresses.
  const verdicts = geoOffices(location).map(officeVerdict);
  if (verdicts.length && verdicts.every((v) => v === 'FOREIGN')) return false;

  // A named US city outranks a foreign marker. This must run BEFORE
  // FOREIGN_MARKERS: postings like "San Francisco or Remote (North America,
  // Europe)" name a real US office but were rejected outright on the word
  // "Europe". Safe to promote because US_CITY_MARKERS holds unambiguous city
  // names only — the ambiguous two-letter state tokens ("ca" matching both
  // California and Canada) stay below the foreign check, which is what the
  // "Vancouver, BC, CA" case actually needed.
  // Province names are blanked first: "British Columbia" contains "columbia",
  // which passed "Vancouver, British Columbia, CA" as Columbia, SC.
  const cityText = l.replace(/british columbia/g, ' ');
  if (US_CITY_RE.test(cityText)) return true;
  // Workday glues words: "Fort MillCharlotte", "100 Mathilda PlaceSte 100
  // SunnyvaleCA 94086". Split at a lower-to-upper change and look again.
  const unglued = location.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  if (unglued !== l && US_CITY_RE.test(unglued)) return true;
  // Workday glues country, state and city into one word: "USAVAReston".
  const glued = /(?:^|[\s,])usa([a-z]{2})[a-z]{3,}/.exec(l);
  if (glued && US_STATES.has(glued[1])) return true;

  // Explicit non-US country/region/city → reject. This runs BEFORE the remote
  // check so "Remote, United Arab Emirates" doesn't slip through via the
  // bare `\bremote\b` match, and BEFORE the US_STATES tokenization so
  // "Vancouver, BC, CA" doesn't register California via the `ca` token.
  if (FOREIGN_MARKERS.test(l)) return false;

  // Pure "remote" with no foreign marker → assume US for a US-centric board.
  if (/\bremote\b/.test(l)) return true;

  // Workday leads with an ISO alpha-2 country code: "DE Bundesweit",
  // "DE-Berlin". "de" is also Delaware's code, so a German place after it
  // would otherwise pass on the state token below.
  if (/^de(?:\s*[-,]\s*|\s+)/.test(l.trim()) && GERMAN_PLACES.test(l)) return false;

  // US state mentions.
  for (const name of US_STATE_NAMES) if (l.includes(name)) return true;
  const tokens = l.split(/[\s,;/|()\-]+/).filter(Boolean);
  for (const tok of tokens) if (US_STATES.has(tok)) return true;

  return false;
}

// A collector whose API reports each location's country separately passes
// them as `countries` ('US' for the United States). They outrank reading the
// joined location string, where a trailing country code is ambiguous:
// Microsoft's "IN" and "IL" are India and Israel, not Indiana and Illinois.
function inUS(location, countries) {
  return Array.isArray(countries) && countries.length ? countries.includes('US') : looksUS(location);
}

// ─── Germany ────────────────────────────────────────────────────────────────
// The board takes US and German roles only. A location is German when it
// names Germany or a German state or city. looksUS runs first, so a US town
// that shares a German name and carries its state ("Hanover, NH", "Hamburg,
// NY") stays American; the German cities FOREIGN_MARKERS already lists
// (Berlin, Munich, Frankfurt) never read as US.
const GERMAN_PLACES =
  /\b(germany|deutschland|bundesweit|berlin|munich|münchen|muenchen|hamburg|frankfurt|cologne|köln|koeln|stuttgart|düsseldorf|duesseldorf|dusseldorf|leipzig|dresden|hannover|hanover|nuremberg|nürnberg|nuernberg|karlsruhe|bonn|essen|dortmund|mannheim|heidelberg|aachen|bremen|potsdam|freiburg|darmstadt|walldorf|ingolstadt|wolfsburg|erlangen|münster|muenster|regensburg|augsburg|jena|kiel|lübeck|luebeck|mainz|wiesbaden|bochum|duisburg|grünheide|gruenheide|garching|unterföhring|unterfoehring|eschborn|böblingen|boeblingen|sindelfingen|ratingen|neuss|gütersloh|guetersloh|paderborn|osnabrück|osnabrueck|oldenburg|braunschweig|magdeburg|rostock|chemnitz|saarbrücken|saarbruecken|kassel|würzburg|wuerzburg|bielefeld|wuppertal|leverkusen|offenbach|heilbronn|pforzheim|tübingen|tuebingen|konstanz|ludwigshafen|koblenz|göttingen|goettingen|erfurt|bavaria|bayern|baden[- ]württemberg|baden[- ]wuerttemberg|nordrhein[- ]westfalen|north rhine[- ]westphalia|hesse|hessen|saxony|sachsen|niedersachsen|lower saxony|schleswig[- ]holstein|rheinland[- ]pfalz|rhineland[- ]palatinate|thüringen|thuringia|brandenburg)\b/i;

function looksGermany(location) {
  if (!location) return false;
  const l = location.toLowerCase();
  if (/(?:^|[\s,(])(deu|ger)$/.test(l.trim())) return true;
  return GERMAN_PLACES.test(l);
}

// 'US', 'DE', or null for anywhere else (and for no location at all: a
// posting that names no place can't be shown as either). `countries` is the
// per-office country list some collectors pass (ISO codes or names).
// Every office in the text ends in a foreign country or province name, or
// an ISO alpha-3 code for one ("Remote - Brazil, Brazil"; "Toronto, Ontario").
function endsAbroad(location) {
  const l = String(location).toLowerCase();
  if (/\b(u\.?s\.?a?\.?|united states)\b/.test(l)) return false;
  // Split the original text: a leading country code ("IN-HYD-SAR1") is read in capitals.
  const offices = geoOffices(location);
  return offices.length > 0 && offices.every((office) => {
    const o = office.toLowerCase();
    return FOREIGN_TRAILING.test(o.split(',').pop().trim()) || endsWithForeignIso3(o) || prefixVerdict(office) === 'FOREIGN';
  });
}

// countryOf, and for a posting that says only "Remote", its description:
// "This role is remote within India" is not a US job (geo.js remoteAbroad).
function postingCountry(location, countries, description) {
  const country = countryOf(location, countries);
  if (country === 'US' && bareRemote(location) && remoteAbroad(description) === 'ABROAD') return null;
  return country;
}

function countryOf(location, countries) {
  if (Array.isArray(countries) && countries.length) {
    const codes = countries.map((c) => String(c).trim().toUpperCase());
    // A feed's country code can be wrong: Viasat's lists "Remote - Brazil,
    // Brazil" as US. When the location text plainly ends in another country
    // in every office, the text wins.
    const says = (names) => names.some((n) => codes.includes(n));
    if (says(['US', 'USA', 'UNITED STATES'])) {
      if (location && endsAbroad(location)) return looksGermany(location) ? 'DE' : null;
      return 'US';
    }
    if (says(['DE', 'DEU', 'GERMANY', 'DEUTSCHLAND'])) return 'DE';
    return null;
  }
  if (!location || !String(location).trim()) return null;
  if (looksUS(location)) return 'US';
  if (looksGermany(location)) return 'DE';
  return null;
}

// German job titles say their gender options and use German job words. For
// the rules below (role, level) a title is read with those words in English:
// "Backend-Entwickler (m/w/d)" as "Backend software developer". The title
// stored and shown is the employer's, gender tag removed; the translator adds
// an English one (src/scripts/translate-jobs.js).
const GENDER_TAG = /\s*[([]\s*(?:[mwfdxi*]\s*[/|,]\s*){1,3}[mwfdxi*]\s*[)\]]|\s*\((?:all|alle)\s+gender[s]?\)|\s*\(gn\)|\s*\(w\/m\/divers\)|\s*\(m\/w\/divers\)/gi;
// Some boards cut the closing bracket: "Software Engineer (m/w/d".
const OPEN_GENDER_TAG = /\s*[([]\s*(?:[mwfdxi*]\s*[/|,]\s*){1,3}[mwfdxi*]\s*$/i;
function stripGenderTag(title) {
  return String(title || '').replace(GENDER_TAG, '').replace(OPEN_GENDER_TAG, '').replace(/\s{2,}/g, ' ').trim();
}

// Prefixes on "-entwickler" that name something other than software.
const NON_SOFTWARE_ENTWICKLER = /^(?:hardware|elektronik|produkt|gesch[äa]fts|business|personal|organisations|immobilien|konstruktions|maschinen|mechanik|schaltungs|leiterplatten|fpga|vertriebs|marken)$/i;
// Internship words also inside compounds: Pflichtpraktikum, Traumpraktikum,
// Schülerpraktikant.
const GERMAN_WORDS = [
  [/\b(werkstudent(?:in)?|[a-zäöüß]*praktikant(?:in)?|[a-zäöüß]*praktikum|abschlussarbeit|masterarbeit|bachelorarbeit|ausbildung|azubi|duales\s+studium|dualer?\s+student(?:in)?|trainee)\b/gi, 'intern'],
  [/\b(teamleiter(?:in)?|teamleitung|abteilungsleiter(?:in)?|bereichsleiter(?:in)?|leiter(?:in)?|leitung|gesch[äa]ftsf[üu]hrer(?:in)?)\b/gi, 'manager'],
  [/\b(berufseinsteiger(?:in)?|einsteiger(?:in)?|absolvent(?:in|en)?|hochschulabsolvent(?:in|en)?)\b/gi, 'entry-level'],
  [/\b(datenwissenschaftler(?:in)?)\b/gi, 'data scientist'],
  [/\b(dateningenieur(?:in)?)\b/gi, 'data engineer'],
  [/\b(softwareingenieur(?:in)?|software-ingenieur(?:in)?)\b/gi, 'software engineer'],
  [/\b(softwarearchitekt(?:in)?)\b/gi, 'software architect'],
  [/\bfachinformatiker(?:in)?\s+(?:f[üu]r\s+)?anwendungsentwicklung\b/gi, 'applications developer'],
  [/\b(anwendungsentwickler(?:in)?)\b/gi, 'applications developer'],
  [/\b(softwareentwicklung|anwendungsentwicklung)\b/gi, 'software developer'],
  [/\b(it[- ]sicherheits(?:ingenieur|experte|spezialist)(?:in)?)\b/gi, 'security engineer'],
  [/\b([a-zäöüß.#+]*?)[-\s]?entwickler(?:in)?\b/gi, (m, pre) => (pre && NON_SOFTWARE_ENTWICKLER.test(pre) ? `${pre} developer` : `${pre ? `${pre} ` : ''}software developer`)],
];
function titleForRules(title) {
  let t = stripGenderTag(title);
  if (!/[äöüß]|entwickl|informatik|leiter|leitung|werkstudent|praktik|ingenieur|einsteiger|absolvent|wissenschaftler|ausbildung|azubi|studium|gesch[äa]fts/i.test(t)) return t;
  for (const [re, to] of GERMAN_WORDS) t = t.replace(re, to);
  return t.replace(/\s{2,}/g, ' ').trim();
}

// 'de' when the text reads as German, else null (English or unknown). Counts
// common German function words; English postings rarely use any of them.
const GERMAN_WORD = /\b(und|der|die|das|mit|für|fuer|wir|sie|ist|nicht|auf|zu|ein|eine|einen|ihre|deine|dich|bei|von|oder|als|auch|werden|kenntnisse|erfahrung|aufgaben|dein|unser|unsere|bieten|suchen)\b/gi;
function detectLang(text) {
  const s = String(text || '').slice(0, 4000);
  const words = s.split(/\s+/).filter(Boolean).length;
  const germanWords = (s.match(GERMAN_WORD) || []).length;
  if (words < 8) return /[äöüß]/i.test(s) || germanWords >= 2 ? 'de' : null;
  return germanWords / words > 0.06 ? 'de' : null;
}

// ─── Role-type classifier ──────────────────────────────────────────────────
// Computer-science roles only: SWE, MLE, AI, DS, DATA_ENG, SRE, SECURITY,
// MOBILE. Everything else → OTHER (which the collect pipeline drops by
// default via `FILTER_SOFTWARE=true`).
//
// Strategy:
//   1. Early reject for titles that include a non-CS engineering discipline
//      (electrical, mechanical, aerospace, …) or an adjacent-but-not-CS role
//      (sales engineer, test engineer without "software", hardware, etc.).
//   2. Whitelist for each CS role — strict phrase matches, no bare "engineer"
//      fallback. If nothing matches → OTHER.
//
// The old classifier's bare `\bengineer\b → SWE` fallback was catching
// electrical/industrial/propulsion/chief engineer roles as "software".

// Hardware / physical-discipline cue words. If any of these appear in the
// title WITHOUT a compensating software cue (see HAS_SOFTWARE_CUE below),
// the role is hardware/physical engineering, not CS. Catches "Hardware
// Reliability Engineer", "Hardware Platform Engineer", "RF Engineer",
// "Silicon Design Engineer", etc., where the keywords "reliability" /
// "platform" / "engineer" might otherwise trigger a CS match.
const HARDWARE_CUE =
  /\b(hardware|firmware|asic|chip|silicon|physical[-\s]?design|\brf\b|radio[-\s]?frequency|antenna|photonic|microwave|fiber|laser|analog\s+design)\b/i;

// Software/CS cue words. Presence of any of these on a title that ALSO has a
// hardware cue means the role is software *for* hardware (e.g. embedded
// software engineer, FPGA software engineer) — keep it.
const HAS_SOFTWARE_CUE =
  /\b(software|\bml\b|machine\s+learning|\bai\b|artificial\s+intelligence|\bsde\b|\bswe\b|site\s+reliability|\bsre\b|devops|simulation|algorithm|compiler|embedded\s+software|data\s+(?:engineer|scientist)|programmer|backend|frontend|full[-\s]?stack)\b/i;

// Shop-floor and support roles whose titles borrow software words: "CNC
// Programmer, Die Shop", "Metrology Programmer", "IT Manufacturing Support
// Technician, Infrastructure Engineering", "Technical Sourcer, Software
// Engineering" all classified as SWE/SRE from Tesla's board (2026-10-31).
const SHOP_FLOOR_ROLE = /\b(?:cnc|metrology|machinist|technician|sourcer|operator)\b/i;
const MANUFACTURING_PROCESS =
  /\b(?:cathode|anode|lithium|cells?|battery|batteries|megapack|powerwall|stamping|die|paint|body in white|biw|general assembly|assembly|wire harness|casting|molding|moulding|weld(?:ing)?|machining|refinery|night shift|pilot line)\b/i;

// Non-CS engineering disciplines as the prefix to "engineer/developer".
// Catches "Electrical Engineer", "Propulsion Engineer", "Industrial Engineer",
// "Aerospace Engineer", etc.
const NON_CS_DISCIPLINE =
  /\b(electrical|mechanical|industrial|civil|chemical|aerospace|aeronautical|astronautical|propulsion|manufacturing|optical|structural|materials|nuclear|environmental|petroleum|biomedical|biochemical|thermal|acoustic|hydraulic|pneumatic|fluid|combustion|automotive|avionics|power|electronics?|instrumentation|flight|marine|ocean|welding|geotechnical|mining|agricultural|food|textile|paper)\s+(engineer|developer|specialist|scientist|technician)/i;

// "Title starts with a non-CS discipline" — catches "Propulsion Test
// Infrastructure Engineer" etc. where the discipline prefix gives the role
// away even when the rest of the title contains CS-ish words.
const STARTS_NON_CS_DISCIPLINE =
  /^\s*(electrical|mechanical|industrial|civil|chemical|aerospace|aeronautical|astronautical|propulsion|manufacturing|optical|structural|materials|nuclear|environmental|petroleum|biomedical|biochemical|thermal|acoustic|hydraulic|combustion|automotive|avionics|instrumentation|flight)\b/i;

// "Research Engineer, Mechanical" / "Research Scientist - Chemistry" / etc.
// A research title followed by a physical-science suffix. Strong non-CS
// signal — reject outright.
const RESEARCH_DISCIPLINE_SUFFIX =
  /\bresearch\s+(?:engineer|scientist)\s*[,\-]\s*(mechanical|electrical|industrial|civil|chemical|aerospace|aeronautical|propulsion|manufacturing|structural|materials|nuclear|biomedical|thermal|hydraulic|acoustic|automotive|avionics|power|optical|chemistry|physics|biology|biochemistry|neuroscience)\b/i;

// Adjacent-to-software roles that share keywords but aren't CS work.
const ADJACENT_NON_CS =
  /\b(quality|test(?!\s+automation)|process|project|program(?!ing|mer)|field|sales|pre[-\s]?sales|solutions|customer(?:\s+success)?|technical\s+support|service|safety|traffic|facilities|controls|integration|supply\s+chain|deployment|chief)\s+(engineer|architect|specialist|manager|analyst)\b/i;

// Business/finance analyst-adjacent titles that occasionally include
// "engineer" or "scientist". Reject.
const NON_CS_OTHER =
  /\b(business\s+(?:analyst|developer)|marketing|growth(?:\s+manager)?|finance|accountant|recruiter|hr|legal|counsel|paralegal|graphic\s+designer|ux\s+(?:designer|researcher(?!.*\bml\b))|content|writer|copywriter|operations\s+manager|program\s+manager|project\s+manager|product\s+manager|clinical|research\s+associate|lab\s+technician)\b/i;

// ─── CS whitelist — phrase-anchored, most specific first ───────────────────

// "ml X engineer" allows one word between: OpenAI's "ML Framework Engineer",
// "ML Infrastructure Engineer", "ML Systems Engineer".
const MLE_PATTERN =
  /\b(machine\s+learning\s+(?:engineer|developer)|\bml\s+(?:[a-z]+\s+)?(?:engineer|developer)|\bmle\b|applied\s+(?:scientist|researcher)|machine\s+learning\s+scientist|computer\s+vision\s+engineer|nlp\s+engineer|deep\s+learning\s+engineer)/i;

const AI_PATTERN =
  /\b(ai\s+(?:engineer|developer|researcher|scientist)|artificial\s+intelligence\s+(?:engineer|scientist)|research\s+engineer|research\s+scientist|ml\s+scientist|nlp\s+scientist|computer\s+vision\s+scientist|llm\s+(?:engineer|researcher|scientist))/i;

const DS_PATTERN =
  /\b(data\s+scientist|analytics\s+scientist|quantitative\s+(?:analyst|researcher)|quant\s+researcher|decision\s+scientist)/i;

const DATA_ENG_PATTERN =
  /\b(data\s+(?:engineer|developer)|analytics\s+engineer|etl\s+developer|bi\s+engineer|business\s+intelligence\s+engineer)/i;

const SECURITY_PATTERN =
  /\b(security\s+engineer|application\s+security|appsec|cybersecurity\s+(?:engineer|analyst)|infosec\s+engineer|offensive\s+security|detection\s+engineer|incident\s+response\s+engineer|security\s+software\s+engineer)/i;

const MOBILE_PATTERN =
  /\b((?:ios|android)\s+(?:engineer|developer)|mobile\s+(?:engineer|developer|software))/i;

// Note: removed bare `reliability engineer` — too ambiguous (hardware
// reliability engineers are common in defense/aerospace). Require "site
// reliability" or "sre" explicitly.
const SRE_PATTERN =
  /\b(site\s+reliability\s+engineer|\bsre\b|dev\s*ops\s+(?:engineer|developer)|platform\s+(?:engineer|developer|software\s+engineer)|infrastructure\s+(?:engineer|developer|software\s+engineer)|cloud\s+(?:engineer|developer|software\s+engineer)|production\s+engineer(?:ing)?|build\s+engineer|release\s+engineer|kubernetes\s+(?:engineer|developer)|observability\s+engineer)/i;

const SWE_PATTERN =
  /\b(software\s+(?:engineer|developer)|software\s+development\s+engineer|\bsde\b|\bswe\b|full[-\s]?stack\s+(?:engineer|developer)|front[-\s]?end\s+(?:engineer|developer)|back[-\s]?end\s+(?:engineer|developer)|web\s+(?:engineer|developer)|applications?\s+developer|embedded\s+software(?:\s+engineer)?|software\s+architect|systems\s+software\s+engineer|distributed\s+systems\s+engineer|programmer|game\s+(?:engineer|developer|programmer)|ios\s+developer|android\s+developer|robotics\s+software\s+engineer|autonomy\s+software\s+engineer|compiler\s+engineer|graphics\s+software\s+engineer|member\s+of\s+technical\s+staff|forward[-\s]deployed\s+(?:software\s+)?engineer)/i;

// Titles that mean software work only at software startups. "Product Engineer"
// is the full-stack SWE title at Ramp, Linear and PostHog, but a semiconductor
// test role at Micron or Intel; OpenAI titles research roles "Researcher,
// Alignment", while "Researcher" alone elsewhere can be anything. So these
// count only for postings from the startup ATSes.
const STARTUP_ATS = new Set(['ashby', 'greenhouse', 'lever']);
const STARTUP_SWE = /\bproduct\s+engineer\b/i;
const STARTUP_AI = /^researcher\b\s*(?:[,:(\-–—]|$)/i;

function classifyRole(title, source) {
  const t = (title || '').toLowerCase();
  if (!t) return 'OTHER';

  // Early rejects — anything flagged here is NOT a CS role, even if the rest
  // of the title would otherwise match a CS pattern.
  if (NON_CS_DISCIPLINE.test(t)) return 'OTHER';
  if (SHOP_FLOOR_ROLE.test(t)) return 'OTHER';
  // "Production Engineer" is an SRE title (Meta's usage, incl. "Production
  // Engineer (University Grad)"). Tesla's "Production Engineer, Cathode" /
  // "…, Lithium" are factory process roles — rejected only when the title
  // names a manufacturing process, so infra variants stay in.
  if (/^production engineer(?:ing)?\b/i.test(t) && MANUFACTURING_PROCESS.test(t)) return 'OTHER';
  if (RESEARCH_DISCIPLINE_SUFFIX.test(t)) return 'OTHER';
  if (STARTS_NON_CS_DISCIPLINE.test(t) && !HAS_SOFTWARE_CUE.test(t)) return 'OTHER';
  if (HARDWARE_CUE.test(t) && !HAS_SOFTWARE_CUE.test(t)) return 'OTHER';
  if (ADJACENT_NON_CS.test(t)) return 'OTHER';
  // Domain words ("marketing", "finance", "content") reject a title only when
  // its head isn't itself an engineering role: "Data Scientist (Marketing
  // preferred)" and "Data Scientist - Marketing" are data-science jobs, while
  // "Product Manager, Machine Learning" stays rejected — its head is the
  // product manager.
  if (NON_CS_OTHER.test(t) && !CORE_ROLE_HEAD.test(t.split(/[,(|:–—]|\s-\s/)[0])) return 'OTHER';

  // Most specific → least specific. Data-family before SRE-family so "Cloud
  // Data Engineer" lands as DATA_ENG rather than SRE. MLE/AI before plain
  // "Software Engineer" so "ML Software Engineer" is MLE not SWE.
  if (MLE_PATTERN.test(t)) return 'MLE';
  if (AI_PATTERN.test(t)) return 'AI';
  if (DS_PATTERN.test(t)) return 'DS';
  if (DATA_ENG_PATTERN.test(t)) return 'DATA_ENG';
  if (SECURITY_PATTERN.test(t)) return 'SECURITY';
  if (MOBILE_PATTERN.test(t)) return 'MOBILE';
  if (SRE_PATTERN.test(t)) return 'SRE';
  if (SWE_PATTERN.test(t)) return 'SWE';
  if (STARTUP_ATS.has(source)) {
    if (STARTUP_AI.test(t)) return 'AI';
    if (STARTUP_SWE.test(t)) return 'SWE';
  }

  return 'OTHER';
}

function looksSoftware(title, source) {
  return classifyRole(title, source) !== 'OTHER';
}

// ─── Entry-level filter ────────────────────────────────────────────────────
const CORE_ROLE_HEAD =
  /\b(?:software\s+(?:engineer|developer)|data\s+(?:scientist|engineer)|machine\s+learning\s+engineer|ml\s+engineer|applied\s+scientist|(?:backend|frontend|full[\s-]?stack)\s+(?:engineer|developer)|site\s+reliability\s+engineer|devops\s+engineer)\b/i;

// Level is decided from what the posting says, not from its title alone.
// Titles mean different things at different employers: Palo Alto Networks
// hires new grads as "Staff Software Engineer", Walmart's "Software Engineer
// III" asks for 2 years, and startups call a 2-year role "Senior". Three kinds
// of title words:
//   - internships and people-management / executive titles: rejected
//     whatever the posting says (INTERN_REJECT, MANAGEMENT_REJECT);
//   - seniority words (SENIORITY_WORDS): senior unless the posting puts the
//     role in range: stated years, or a new-grad track (levelOf). Even then
//     such a role is mid-level, never entry, unless its title names the
//     new-grad track (owner's call, 2026-12-21);
//   - everything else: kept unless the posting asks for more than MAX_YOE.

// Interns are rejected outright — user wants full-time only.
const INTERN_REJECT = [
  /\bintern(ship)?s?\b/, /\bco-?op\b/, /\bsummer\s+20\d\d\b/,
  // A German Werkstudent role advertised in English.
  /\bworking\s+students?\b/,
];

const MANAGEMENT_REJECT = [
  /\bmanager\b/, /\bdirector\b/, /\bhead of\b/, /\bvp\b/, /\bvice\s+president\b/,
  /\bsupervisor\b/, /\bdistinguished\b/,
  /\bchief\b/, // "Programs Chief Engineer", "Chief of Staff", etc.
];

// A level number right after the role word ("Software Engineer 3", "SDE-2",
// "Engineer II"), not a count that follows it: Comcast's "C++ Software
// Engineer - 2 Days ONSITE" is no Engineer 2. `\b` after the digit keeps "3D"
// and "5G" out.
const NOT_A_COUNT = String.raw`(?![\s-]*(?:\+|days?|years?|yrs?|months?|weeks?|hours?|hrs?|shifts?|nights?|weekends?|openings?|positions?|roles?|locations?|offices?|sites?)\b)`;
const roleNumeral = (numerals) =>
  new RegExp(String.raw`\b(engineer|developer|scientist|sde|swe)(?:\s*-\s*|\s+)?(${numerals})\b${NOT_A_COUNT}`, 'i');

// "II" is not here: at most companies it means 1-3 years, the user's range.
const SENIORITY_WORDS = [
  // "Member of Technical Staff" is a level-less title at AI labs, not Staff.
  /\bsenior\b/, /\bsr\.?\b/, /(?<!technical\s+)\bstaff\b/, /\bprincipal\b/,
  /\blead\b/, /\barchitect\b/,
  /\s(iii|iv|v|vi)\b/i, // space + III/IV/…
  /\s-\s*(iii|iv|v|vi)\b/i,
  // Numeric level 3+: "Software Engineer 3", "SDE3". The same rung as III.
  roleNumeral('[3-6]'),
];

// Entry-level title words. "Associate" counts only in front of the role
// ("Associate Software Engineer"): after it, it is a bank's corporate title
// ("Software Engineer - Associate" at Goldman Sachs asks for years), and
// "Senior Associate" / "Principal Associate" are seniority words anyway.
const ENTRY_POSITIVE = [
  /\bnew\s+grad(uate)?\b/, /\bnew\s+college\s+grad(uate)?\b/,
  /\b(early[\s-]career|early\s+in\s+career)\b/, /\buniversity\s+(hire|grad|program|student)\b/,
  /\bentry[\s-]level\b/, /\bjunior\b/, /\bjr\.?\b/,
  /\bassociate\s+(?:software|data|machine|ml|ai|cloud|back[\s-]?end|front[\s-]?end|full[\s-]?stack|devops|site|security|mobile|ios|android|web|applications?|platform|systems?|engineer|developer|scientist|programmer|research)\b/,
  roleNumeral('i|1'),
  /\bgraduate\s+(engineer|developer)\b/, /\bapprentice(ship)?\b/, /\btrainee\b/, /\bresiden(t|cy)\b/,
];

// Explicit mid-level (1-3 YOE) signals. Used to stamp an is_mid_level flag so
// the UI can show a "mid" pill and users can filter by level.
const MID_POSITIVE = [
  roleNumeral('ii|2'),
  /\bmid[\s-]?(level|career)\b/,
  /\b(1|2)\s*-\s*(2|3|4)\s+years?\b/i,
];

function looksIntern(title) {
  const t = (title || '').toLowerCase();
  return INTERN_REJECT.some((r) => r.test(t));
}

// A trailing ", IC" band label ("Machine Learning Engineer 5 (Senior Manager,
// IC)", "Data Engineer 4 (Manager, IC)") names the pay band an individual
// contributor sits in. It is not the job's seniority: the same role written
// without the label passes, so reading "Senior" and "Manager" out of it drops
// Capital One's level-5 ML and AI roles — the ones whose JDs say it will consider
// sponsoring — while keeping their unlabelled twins.
const IC_BAND_LABEL = /\([^)]*,\s*ic\s*\)/g;

// A new-grad / early-career track named in the title: "Staff Software Engineer
// (New Grad)" is the new-grad role, whatever the ladder calls it.
const NEW_GRAD_TRACK =
  /\b(?:new\s+(?:college\s+)?grad(?:uate)?s?|recent\s+grad(?:uate)?s?|university\s+(?:grad(?:uate)?s?|hire|program)|early[\s-]career|entry[\s-]level|campus\s+hire)\b/;

// The same, said in the description. Only phrases addressed to the candidate:
// "early career" or "university" alone also turn up in company boilerplate
// about its programmes, beside senior roles.
const NEW_GRAD_TEXT =
  /\b(?:new\s+(?:college\s+)?grad(?:uate)?s?|recent\s+(?:college\s+|university\s+)?grad(?:uate)?s?|recently\s+graduated|graduating\s+(?:in|by|between)\s+(?:20\d\d|spring|summer|fall|winter|december|may|june)|class\s+of\s+20\d\d|entry[\s-]level\s+(?:role|position|candidates?|engineers?|opportunit(?:y|ies))|no\s+(?:prior\s+)?(?:professional\s+)?(?:work\s+)?experience\s+(?:is\s+)?required)\b/i;

function lowerTitle(title) {
  return (title || '').toLowerCase().replace(IC_BAND_LABEL, ' ');
}

function looksManagement(title) {
  const t = lowerTitle(title);
  return MANAGEMENT_REJECT.some((r) => r.test(t));
}

function hasSeniorityWord(title) {
  const t = lowerTitle(title);
  return SENIORITY_WORDS.some((r) => r.test(t));
}

// The title alone reads senior or managerial. Informational: whether such a
// posting stays is levelVerdict's call.
function looksSeniorReject(title) {
  return looksManagement(title) || hasSeniorityWord(title);
}

function looksExplicitEntry(title) {
  const t = (title || '').toLowerCase();
  return ENTRY_POSITIVE.some((r) => r.test(t));
}

function looksMidLevel(title) {
  const t = (title || '').toLowerCase();
  return MID_POSITIVE.some((r) => r.test(t));
}

// Title-only gate. Collectors call it to decide which postings get a per-job
// description request, and normalizeJob calls it first. It rejects only what
// no description can change (internships, management); seniority words pass so
// their descriptions get read.
function passesLevel(title, mode) {
  // Always drop internships — user is looking for full-time roles.
  if (looksIntern(title)) return false;
  if (mode === 'off') return true;
  if (looksManagement(title)) return false;
  if (mode === 'strict') return looksExplicitEntry(title);
  return true; // 'permissive'
}

// Order for spending a capped per-run description budget: titles naming an
// entry track first, plain titles next, seniority words last.
function levelRank(title) {
  if (NEW_GRAD_TRACK.test(lowerTitle(title)) || looksExplicitEntry(title)) return 0;
  return hasSeniorityWord(title) ? 2 : 1;
}

// ─── The posting's level ─────────────────────────────────────────────────────
// One reading for the collect, the backfill, the SQLite boot pass and the
// German translator, so they cannot disagree, and one answer: 'entry', 'mid',
// 'senior', or null when nothing in the posting says. The board's flags
// (is_entry_level / is_mid_level / is_senior) all come from it, so a row is
// never "entry" and "senior" at once. It was, on 2026-12-21: Microsoft's
// "Senior Software Engineer" (Required: Bachelor's AND 4+ years) was marked
// senior, and also entry because a preferred "Have 1 year experience to
// leverage AI" was the lowest number in it; Intuitive's "Staff Software
// Engineer" (8-10+ years) was entry because SmartRecruiters labelled it so.
// Both listed under Entry / new grad.
//
// `years` is experienceProfile(title + description); its `required` is the
// posting's main requirement (preferred lines and alternative degree paths
// left out). `description` is plain text. `sourceLevel` is a source's own
// label ('entry' / 'mid'), used only when nothing else says. In order:
//   1. a title naming the new-grad track ("Staff Software Engineer (New
//      Grad)"): entry;
//   2. a main requirement above MAX_YOE: senior, whatever the title or label;
//   3. a seniority word in the title (Senior, Sr, Staff, Principal, Lead,
//      Architect, III and up): senior, unless the posting puts the role in
//      range: a main requirement within MAX_YOE with nothing of SENIOR_YEARS+
//      anywhere, or a new-grad track in its text. In range it is mid-level,
//      never entry: Rivian's "Sr. Software Engineer" asking 2+ years stays on
//      the default board, but not under Entry / new grad;
//   4. a mid-level title ("Software Engineer II"): mid;
//   5. a main requirement: 0-1 years entry, 2 mid;
//   6. nothing stated: an entry title ("Junior", "Software Engineer I"), a
//      new-grad track in the text, then the source's label; else null.
function levelOf({ title, description = '', years = null, sourceLevel = null, newGradText } = {}) {
  const asked = askedYears(years);
  const top = years && typeof years.top === 'number' ? years.top : null;
  const textTrack = newGradText ?? NEW_GRAD_TEXT.test(description || '');
  const plural = (n) => `${n} year${n === 1 ? '' : 's'}`;
  if (NEW_GRAD_TRACK.test(lowerTitle(title))) return { level: 'entry', reason: 'new-grad track', asked };
  if (asked != null && asked > MAX_YOE) return { level: 'senior', reason: `over ${MAX_YOE} years of experience`, asked };
  if (hasSeniorityWord(title)) {
    if (top != null && top >= SENIOR_YEARS) return { level: 'senior', reason: `senior title, the posting mentions ${top}+ years`, asked };
    if (asked != null) return { level: 'mid', reason: `asks for ${plural(asked)}`, asked };
    if (textTrack) return { level: 'mid', reason: 'new-grad track', asked };
    return { level: 'senior', reason: 'senior title, nothing in the posting puts it in range', asked };
  }
  if (looksMidLevel(title)) return { level: 'mid', reason: 'mid-level title', asked };
  if (asked != null) return { level: asked <= 1 ? 'entry' : 'mid', reason: `asks for ${plural(asked)}`, asked };
  if (looksExplicitEntry(title)) return { level: 'entry', reason: 'entry-level title', asked };
  if (textTrack) return { level: 'entry', reason: 'new-grad track', asked };
  if (sourceLevel === 'entry' || sourceLevel === 'mid') return { level: sourceLevel, reason: 'the source labels it', asked };
  return { level: null, reason: null, asked };
}

// The stored shape of levelOf: the three flags, at most one of them set, and
// yoe_min (the main requirement, -1 when the posting asks for none). With the
// level filter off (`mode` 'off') nothing is marked senior.
function levelFlags({ title, description, years, sourceLevel, newGradText, mode = 'permissive' } = {}) {
  const { level, reason, asked } = levelOf({ title, description, years, sourceLevel, newGradText });
  return {
    level,
    reason,
    yoe_min: asked ?? -1,
    is_entry_level: level === 'entry' ? 1 : 0,
    is_mid_level: level === 'mid' ? 1 : 0,
    is_senior: level === 'senior' && mode !== 'off' ? 1 : 0,
  };
}

// levelFlags for a stored row (backfill, SQLite boot pass). The source's label
// isn't stored, so a row whose flags weren't read from stated years (yoe_min
// -1) keeps them as its label; a row with years gets a fresh reading.
// `title` / `description` override the stored ones (the English of a German
// posting).
function storedLevelFlags(row, { title, description, newGradText, mode } = {}) {
  const ruleTitle = titleForRules(title ?? row.job_title ?? '');
  const text = description ?? stripHtml(row.description || '');
  const years = experienceProfile(`${ruleTitle}\n${text}`);
  const unread = row.yoe_min == null || Number(row.yoe_min) < 0;
  const sourceLevel = unread ? (Number(row.is_entry_level) ? 'entry' : Number(row.is_mid_level) ? 'mid' : null) : null;
  return levelFlags({ title: ruleTitle, description: text, years, sourceLevel, newGradText, mode });
}

// Whether a posting is in the board's range, with the reason (prune-rejected,
// tests): out only when levelOf calls it senior.
function levelVerdict({ title, description, years }) {
  const { level, reason } = levelOf({ title, description, years });
  if (level === 'senior') return { keep: false, reason };
  return reason && hasSeniorityWord(title) ? { keep: true, reason } : { keep: true };
}

// Dedupe key has to survive cosmetic drift between sources for the same role:
//   Google LLC (Workday) vs Google (ghlistings)
//   San Francisco, CA, USA vs San Francisco, CA vs SF, CA
//   Software Engineer (Remote) vs Software Engineer
// We strip corporate suffixes from the company, parenthetical modifiers + common
// qualifiers from the title, and country suffixes from the location before
// slugifying. Errs on the aggressive side — catching real duplicates matters
// more than preserving marginal distinctions. apply_url is used as a secondary
// dedupe check in upsertJob to catch anything this misses.
function normCompany(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|co|pbc|gmbh|plc|bv|ag)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
function normTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(remote|hybrid|onsite|on-site|us|usa|united states|full[\s-]?time|ft|contract|w2|h1b)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
function normLocation(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\b(united states|usa|us|u\.s\.a\.|u\.s\.)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
function buildDedupeKey(company, title, location) {
  return `${normCompany(company)}|${normTitle(title)}|${normLocation(location)}`;
}

// Main entry. Returns a DB-ready row or null if filtered out.
function normalizeJob(raw, { filterUSOnly, filterSoftwareOnly, entryLevelMode, retentionDays } = {}) {
  const company_name = cleanCompanyName(raw.company_name);
  const job_title = stripGenderTag(raw.job_title);
  const location = normalizeLocation(raw.location);
  const apply_url = stripTracking(raw.apply_url);
  const description = stripHtml(raw.description || '');
  const date_posted = parseDateToIso(raw.date_posted);

  if (!company_name || !job_title || !apply_url) return null;
  // The board renders this as a link: only a real web address, never
  // javascript: or data: (a crafted feed or captured page could send one).
  if (!isWebUrl(apply_url)) return null;

  // Retention: reject rows we already know are older than the window.
  // Null-dated rows fall through here — the DB sweep prunes them later via
  // last_seen_at if they stop appearing in upstream feeds.
  if (retentionDays && date_posted) {
    const ageMs = Date.now() - new Date(date_posted).getTime();
    if (ageMs > retentionDays * 24 * 60 * 60 * 1000) return null;
  }

  // German titles are read with their job words in English (titleForRules).
  const ruleTitle = titleForRules(job_title);
  const role_type = classifyRole(ruleTitle, raw.source);
  if (filterSoftwareOnly && role_type === 'OTHER') return null;
  // The board takes the US and Germany only: everything else, and postings
  // that name no place at all, are left out.
  const country = postingCountry(location, raw.countries, description);
  if (filterUSOnly && !country) return null;
  const mode = entryLevelMode || 'permissive';
  if (!passesLevel(ruleTitle, mode)) return null;

  // Years of experience the posting asks for, e.g. "3+ years of professional
  // android development experience". Titles alone leave most rows unlabelled —
  // the majority read only "Software Engineer" — so a stated number is the
  // better signal where one exists.
  const years = experienceProfile(`${ruleTitle}\n${description}`);

  // The level (levelOf): entry, mid or senior, or none stated, with yoe_min the
  // posting's main requirement. Senior roles (more than MAX_YOE years asked, or
  // a seniority word nothing in the posting brings into range) are kept and
  // marked; the board's Level filter hides them unless asked (they were dropped
  // here until 2026-12-05). A source's own label (the new-grad lists,
  // SmartRecruiters' experienceLevel, Google's EARLY) counts only when the
  // title and text say nothing: SmartRecruiters labels Intuitive's 8-10-year
  // "Staff Software Engineer" entry-level.
  const sourceLevel = raw.entry_level_override ? 'entry' : raw.mid_level_override ? 'mid' : null;
  const { yoe_min, is_entry_level, is_mid_level, is_senior } = levelFlags({ title: ruleTitle, description, years, sourceLevel, mode });

  // A source can supply a pre-labeled sponsorship (e.g. the New-Grad-2027 repo
  // tags every posting). Trust it over the rule-based classifier when present.
  // `sponsor_company_fallbacks` lets a source supply additional company keys for
  // the USCIS lookup when it can't be trusted to name the employer correctly —
  // see the note on classifySponsorship. Only affects the lookup; company_name
  // as stored and displayed is untouched.
  // In Germany only the posting's own words say anything (sponsorship-de.js):
  // the H-1B filings behind classifySponsorship are about the US.
  let sponsorship;
  if (raw.sponsorship_override && ['YES', 'NO', 'UNKNOWN'].includes(raw.sponsorship_override)) {
    sponsorship = raw.sponsorship_override;
  } else if (country === 'DE') {
    sponsorship = classifyGermanSponsorship(description);
  } else {
    sponsorship = classifySponsorship(`${ruleTitle}\n${description}`, company_name, raw.sponsor_company_fallbacks || []);
  }

  // Work-authorization restrictions (clearance / ITAR / citizenship). Kept in
  // its own column rather than folded into `sponsorship`: "this employer won't
  // sponsor" and "I am legally barred from this role" are different facts, and
  // separating them keeps the filter reversible and the reason auditable.
  // Classified against the full description, before the 20k truncation below.
  // deriveRestriction also covers rows with no description to read — see the
  // title / employer / no-sponsorship rules in clearance.js.
  const restriction = deriveRestriction({
    job_title,
    description,
    company_name,
    sponsorship,
    restriction_override: raw.restriction_override,
  });

  return {
    dedupe_key: buildDedupeKey(company_name, job_title, location),
    source: raw.source,
    external_id: raw.external_id ? String(raw.external_id) : null,
    company_name,
    job_title,
    location,
    apply_url,
    description: description.slice(0, 20_000),
    date_posted,
    sponsorship,
    role_type,
    is_entry_level,
    is_mid_level,
    category: classifyCategory(company_name, raw.source),
    restriction,
    yoe_min,
    // A level label doesn't outrank the posting's own text: a curated
    // "entry" row that asks for 3+ years is senior, and not also entry.
    is_senior,
    country: country || 'US',
    lang: country === 'DE' ? detectLang(`${job_title}\n${description}`) : null,
  };
}

module.exports = {
  normalizeJob,
  parseDateToIso,
  cleanCompanyName,
  stripTracking,
  canonicalUrl,
  stripHtml,
  buildDedupeKey,
  looksUS,
  inUS,
  looksGermany,
  countryOf,
  postingCountry,
  stripGenderTag,
  titleForRules,
  detectLang,
  US_STATES,
  looksSoftware,
  classifyRole,
  looksIntern,
  looksManagement,
  looksSeniorReject,
  looksExplicitEntry,
  looksMidLevel,
  passesLevel,
  levelRank,
  levelVerdict,
  levelOf,
  levelFlags,
  storedLevelFlags,
};
