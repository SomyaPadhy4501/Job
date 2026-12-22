'use strict';

// Years-of-experience reader.
//
// Job titles are a poor level signal on their own — 1,229 of 1,731 rows in this
// corpus carry neither an entry nor a mid flag, because most titles say only
// "Software Engineer". Descriptions are far better: 35.5% state an explicit
// number. This module pulls that number out so the level flags reflect what the
// posting actually asks for.
//
// experienceProfile() gives two readings of a posting:
//   - min / max / top / degree: every stated number (see the function);
//   - required: the posting's main requirement, read the way a candidate reads
//     it. Only what the posting asks for: its required / minimum / basic
//     qualifications when it has such a section, never its preferred or
//     nice-to-have lines, never the shorter path offered for a higher degree
//     ("or 1 year of experience with an advanced degree", "OR Master's AND 1+
//     year") or the longer one without a degree ("Option 2: 4 years"). Of what
//     is left, the highest number: a candidate has to meet every requirement, so
//     "5 years of software development. 3 years of testing. 1 year of design"
//     asks for 5. The level flags key on `required` (normalize.js levelOf).
//     `min` read Microsoft's "Senior Software Engineer" (Required: Bachelor's AND
//     4+ years; Preferred: … "Have 1 year experience to leverage AI") as a 1-year
//     role, so the board listed it under Entry / new grad (2026-12-21).
//
// No LLM / no API — pure regex over the normalized description.

const { normalizeForMatch } = require('./clearance');

// Company-history and tenure boilerplate, which is the dominant false positive:
//   "named to Fortune's best workplaces for 7+ years"
//   "for 8 years, Scale has been the leading AI data foundry"
//   "for more than 25 years, we've been pioneering..."
// These read as "N years" but describe the employer, not the candidate. Matched
// against the text immediately BEFORE the number.
const NARRATIVE_BEFORE =
  /(?:\bfor\b|more than|over the (?:past|last)|in the (?:past|last)|history of|founded|celebrating|been (?:named|recognized))\s*$/i;

// The same lead-ins also introduce real requirements, when experience follows
// the number: "What we're looking for: 8+ years of software engineering
// experience", "more than 5 years of experience". Reading those as company
// history dropped the requirement, so Databricks' "Staff Fullstack Engineer"
// read as asking for 2 years (2026-11-23). Up to five words may sit between.
const EXPERIENCE_AFTER =
  /^\d{1,2}\s*\+?\s*(?:(?:-|–|—|to)\s*\d{1,2}\s*\+?\s*)?years?['’]?\s+(?:of\s+)?(?:[\w/&+.#-]+\s+){0,5}?experience\b/i;

// "Bachelor's degree and 2 years", "Master's degree with 0-2 years": what a
// candidate holding that degree needs, as opposed to the longer path offered
// without one (Walmart: "Option 2: 4 years' experience"). Same sentence only,
// and "a 4-year degree" is a degree's length, not experience.
const DEGREE_YEARS =
  /\b(?:bachelor|master)['’]?s?\b[^.;:]{0,120}?\b(\d{1,2})\s*\+?\s*(?:(?:-|–|—|to)\s*\d{1,2}\s*\+?\s*)?years?\b(?![\s-]*(?:degree|program|diploma|course))/gi;

// Degree durations — "a 4 year degree", "4-year program". Distinct from
// "Bachelor's degree + 3 years of experience", which is a real requirement, so
// this only fires when the number is directly bound to the degree noun.
const DEGREE_BOUND = /\b\d{1,2}[\s-]*year\b[\s-]*(?:degree|program|diploma|course)/i;

// "N years" that measures something other than the candidate's experience.
// Checked against the text starting AT the number:
//   "are 18 years of age or older"                  — Amazon, an age floor
//   "you have 10 years to exercise your options"    — Chainguard, an option window
//   "Nearly 30 years later, that question still…"   — Intuitive, company history
//   "learn more in 1 year here than 10 years in another place" — Artemis
// All otherwise land in a requirements-shaped sentence and would be counted.
const NOT_EXPERIENCE_AFTER =
  /^\d{1,2}\s*\+?\s*(?:-|–|—|to)?\s*\d{0,2}\s*years?\s+(?:of age\b|to exercise|to vest|of vesting|of warranty|of service\b|of employment\b|of (?:continuous|uninterrupted)\b|of tenure\b|of (?:history|innovation|excellence|partnership)\b|ago\b|old\b|later\b|from now\b|in a row\b|running\b|in business\b|(?:in|at) (?:another|a different|any other|other)\b)/i;

// The same, told by the words just before the number:
//   "eligible for a sabbatical after 5 years", "every 2 years"  — tenure, cadence
//   "Contract Duration: 1 year"                                 — SBT Global, a contract
//   "…in 1 year here than 10 years in another place"            — a comparison
//   "we have over 15 years of experience in fintech"            — the company's own
//   "with payback in one to three years"                        — Carbon Robotics, a product's return
// Each also covers a range's second number ("within 1-2 years").
const NOT_EXPERIENCE_BEFORE =
  /(?:\b(?:after|every|each|per|within|first|next)|\b(?:duration|contract(?:\s+(?:length|term))?|term|assignment)\s*:?|\bpayback(?:\s+period)?(?:\s+(?:in|of|under))?|(?<!\b(?:more|less|fewer|greater|longer|no\s+less|not\s+less)\s)\bthan|\b(?:we|our\s+(?:team|company|founders?|leaders(?:hip)?))\s+(?:have|has|bring|brings)(?:\s+(?:over|more\s+than|nearly|almost))?)(?:\s*\d{1,2}\s*(?:-|–|—|to|or))?\s*$/i;

// "With 20+ years of experience, Acme is the leader in…": the employer's
// experience, opening a sentence about itself.
const COMPANY_WITH_BEFORE = /(?:^|[.!?]\s+)with\s+(?:over\s+|more\s+than\s+|nearly\s+|almost\s+)?$/i;
const COMPANY_WITH_AFTER =
  /^[^.;]{0,80}?experience\s*,\s*(?:we|our|it|they|the\s+company|[A-Z][\w&.'’-]*(?:\s+[A-Z][\w&.'’-]*)?\s+(?:is|has|was|offers|provides|helps|delivers|serves|remains|continues))\b/;

// Ranges first — "2-4 years", "2 to 4 years". Captures both ends.
// "1 or 2 years" is a range too (its low end is the bar).
const RANGE = /\b(\d{1,2})\s*(?:-|–|—|to|or)\s*(\d{1,2})\s*\+?\s*years?\b/gi;

// Single values — "3+ years", "minimum of 5 years", "at least 2 years".
const SINGLE = /\b(\d{1,2})\s*\+?\s*years?\b/gi;

// A match only counts as a requirement if the surrounding window looks like a
// qualifications statement rather than prose. Deliberately broad: many postings
// write "4+ years as a software engineer" with no literal "experience" nearby.
const REQUIREMENT_CONTEXT =
  /experience|exp\.|background|minimum|at least|require|qualification|proven|track record|working|professional|industry|hands[\s-]?on|building|developing|as an?\b|\bin\b/i;

// "N years of/as/in <something>" is itself requirement-shaped, even when no
// other cue word is nearby — "3+ years of software development" carries no
// word from REQUIREMENT_CONTEXT but is plainly a requirement. Checked on the
// text starting at the number, and only after the exclusions above have run,
// so "18 years of age" and "10 years to exercise" are already gone.
const YEARS_OF_SHAPE =
  /^\d{1,2}\s*\+?\s*(?:-|–|—|to)?\s*\d{0,2}\s*years?\s+(?:of|as|in|with|working|building|shipping|developing|leading|designing|professional|relevant|industry|hands)/i;

const MAX_REASONABLE_YEARS = 25; // guards against "25 years, we've been pioneering"

// The board's experience ceiling: only roles asking for 0-2 years. A posting
// whose main requirement is above this is marked senior by normalizeJob (the
// board hides senior roles by default). Postings that state no number are
// judged by their title and wording instead.
const MAX_YOE = 2;

// A posting that asks for this many years anywhere is a senior role, whatever
// smaller numbers it also mentions (see levelOf in normalize.js).
const SENIOR_YEARS = 5;

// Spelled-out numbers, as sponsorship-filing postings and many others write
// them: "four (4) years of experience" (Peloton's "Senior Software Engineer"
// asks for exactly that, and was read as asking for 1), "five or more years",
// "two years", "3 yrs".
const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15,
};
const WORDS = Object.keys(NUMBER_WORDS).join('|');
const WORD_WITH_DIGITS = new RegExp(String.raw`\b(?:${WORDS})\s*\(\s*(\d{1,2})(\s*\+)?\s*\)`, 'gi');
const WORD_BEFORE_YEARS = new RegExp(String.raw`\b(${WORDS})(?=\s*(?:\+|-?\s*plus|or\s+more)?\s*(?:years?|yrs?)\b)`, 'gi');
// The low end of a spelled-out range: "Two to three years" (US Bank's
// "Software Engineer 1" read as 3), "four to six years", "one or two years".
const NUM = String.raw`(?:${WORDS}|\d{1,2})`;
const WORD_STARTING_RANGE = new RegExp(String.raw`\b(${WORDS})(?=\s*(?:-|–|—|to|or)\s*${NUM}\s*\+?\s*(?:years?|yrs?)\b)`, 'gi');
// "between one and three years" -> "1-3 years".
const BETWEEN_YEARS = new RegExp(String.raw`\bbetween\s+(${NUM})\s*(?:and|&)\s*(${NUM})(?=\s*\+?\s*(?:years?|yrs?)\b)`, 'gi');
const digitsOf = (w) => (/^\d+$/.test(w) ? w : String(NUMBER_WORDS[w.toLowerCase()]));
function spellDigits(t) {
  return t
    .replace(WORD_WITH_DIGITS, '$1$2')
    .replace(BETWEEN_YEARS, (_, lo, hi) => `${digitsOf(lo)}-${digitsOf(hi)}`)
    .replace(WORD_STARTING_RANGE, (w) => digitsOf(w))
    .replace(WORD_BEFORE_YEARS, (w) => digitsOf(w))
    .replace(/\ba\s+(?=year\s+of\s+(?:[\w-]+\s+){0,3}?experience\b)/gi, '1 ')
    .replace(/\b(\d{1,2})\s*(?:or\s+more|-?\s*plus)\s+(years?|yrs?)\b/gi, '$1+ $2')
    .replace(/\b(\d{1,2}\s*\+?\s*)yrs?\b\.?/gi, '$1years');
}

function isNarrative(before) {
  return NARRATIVE_BEFORE.test(before.slice(-28));
}

// Every requirement-shaped "N years" in the text, in order: { n, hi, index,
// end, strong }. `n` is the number asked (a range's low end), `hi` a range's
// high end. `strong` marks the unmistakable ones ("3+ years", "2-4 years",
// "N years of …", "N years' experience", "at least N years"); a bare "N years"
// that only sits near a cue word is weaker evidence.
function readMentions(t) {
  const mentions = [];
  const spans = [];
  const scan = (regex, handler) => {
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(t)) !== null) {
      const before = t.slice(Math.max(0, m.index - 40), m.index);
      const after = t.slice(m.index, m.index + 70);
      if (isNarrative(before) && !EXPERIENCE_AFTER.test(after)) continue;
      if (COMPANY_WITH_BEFORE.test(before) && COMPANY_WITH_AFTER.test(after)) continue;
      if (DEGREE_BOUND.test(after)) continue;
      if (NOT_EXPERIENCE_AFTER.test(after)) continue;
      if (NOT_EXPERIENCE_BEFORE.test(before)) continue;
      const shaped = YEARS_OF_SHAPE.test(after) || EXPERIENCE_AFTER.test(after);
      if (!shaped && !REQUIREMENT_CONTEXT.test(before + after)) continue;
      handler(m, before, shaped);
    }
  };

  // Ranges are unambiguous, so take them first and let them define both ends.
  scan(RANGE, (m) => {
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
    if (lo > MAX_REASONABLE_YEARS || hi > MAX_REASONABLE_YEARS) return;
    if (hi < lo) return;
    mentions.push({ n: lo, hi, index: m.index, end: m.index + m[0].length, strong: true });
    spans.push([m.index, m.index + m[0].length]);
  });

  // A range's upper end is not a second minimum: "2-4 years" asks for 2.
  scan(SINGLE, (m, before, shaped) => {
    if (spans.some(([a, b]) => m.index > a && m.index < b)) return;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n > MAX_REASONABLE_YEARS) return;
    const strong =
      shaped ||
      m[0].includes('+') ||
      /\b(?:minimum|min\.?|at\s+least)\s*(?:of\s+)?$/i.test(before) ||
      /^\d{1,2}\s*\+?\s*years?\s+(?:required|minimum)\b/i.test(t.slice(m.index, m.index + 40));
    mentions.push({ n, hi: null, index: m.index, end: m.index + m[0].length, strong });
  });

  return mentions.sort((a, b) => a.index - b.index);
}

// ─── Which numbers the posting asks for ──────────────────────────────────────

// Section headings, as they read once the markup is stripped to one line.
// Preferred / nice-to-have sections list what would help; required / minimum /
// basic ones list what is asked. The preferred alternatives come first, so
// "Preferred Qualifications" is not read as the bare "Qualifications".
// Not after an article or "meet": Amazon's "Even if you do not meet all of the
// preferred qualifications and skills listed in the job below" is prose.
const NOT_PROSE = String.raw`(?<!\b(?:the|of|all|our|these|those|any|meet|meets|meeting)\s+)`;
// "Qualifications" as postings misspell it: Microsoft's "Preferred
// Qualificaitons 3–5 years …" was read as required (Software Engineer #42992).
const QUALIFICATIONS = String.raw`(?:qualifications?|qualificaitons?|qualifcations?|qualfications?|qualifiactions?)`;
const HEADINGS = new RegExp(
  [
    String.raw`(?<pref>${NOT_PROSE}\b(?:preferred|desired|desirable|bonus|nice[\s-]to[\s-]have|good[\s-]to[\s-]have)\s+(?:${QUALIFICATIONS}|requirements?|skills?|experiences?|criteria|points|education)\b` +
      String.raw`|\bnice[\s-]to[\s-]haves?\b|\bbonus\s+points\b|\bpluses\s*:|\beven\s+better\s+if\b|\bextra\s+credit\b` +
      String.raw`|\b(?:what\s+)?(?:will|would|could|might)\s+(?:make|set)\s+you\s+(?:stand\s+out|apart)\b|\bwhat\s+sets\s+you\s+apart\b|\bstand\s+out\s+(?:if|with)\b` +
      String.raw`|\b(?:preferred|bonus|plus|desired)\s*:|\bwe(?:'|’)?d\s+love\s+(?:it\s+)?if\b|\bit(?:'|’)?s\s+a\s+(?:big\s+)?plus\s+if\b)`,
    String.raw`(?<req>${NOT_PROSE}\b(?:required|minimum|basic|must[\s-]have|key|essential|core|mandatory)\s+(?:${QUALIFICATIONS}|requirements?|skills?|experiences?|criteria|education)\b` +
      String.raw`|\b(?:${QUALIFICATIONS}|requirements?)\s*:|\bwhat\s+you(?:'|’)?ll\s+(?:need|bring)\b|\bwhat\s+you\s+(?:need|bring|have)\b` +
      String.raw`|\bwhat\s+(?:we(?:'|’)?re|we\s+are)\s+looking\s+for\b|\bwho\s+you\s+are\b|\babout\s+you\b|\byou\s+(?:have|bring|should\s+have|will\s+have)\s*:` +
      String.raw`|\bmust[\s-]haves?\b|\byour\s+(?:background|experience|qualifications|profile|skills)\s*:|\b(?:the\s+)?ideal\s+candidate\b)`,
  ].join('|'),
  'gi',
);
// A heading written as a bare capitalised word ("Qualifications 6+ years of…",
// Artemis). Case-sensitive: "gather requirements" in prose is not one.
const BARE_HEADING = /\b(?:Qualifications|Requirements|QUALIFICATIONS|REQUIREMENTS)\b/g;

function sectionMarks(t) {
  const marks = [];
  HEADINGS.lastIndex = 0;
  for (let m; (m = HEADINGS.exec(t)) !== null;) {
    marks.push({ index: m.index, end: m.index + m[0].length, kind: m.groups.pref ? 'pref' : 'req' });
  }
  BARE_HEADING.lastIndex = 0;
  for (let m; (m = BARE_HEADING.exec(t)) !== null;) {
    const end = m.index + m[0].length;
    if (marks.some((k) => m.index < k.end && end > k.index)) continue; // part of a longer heading
    marks.push({ index: m.index, end, kind: 'req' });
  }
  return marks.sort((a, b) => a.index - b.index);
}

// Where one requirement ends and the next begins. Stripped list items run
// together ("…3+ years of Python experience Experience with AWS is a plus"), so
// a capitalised word that usually opens one counts as a break, as do sentence
// ends, semicolons and bullet characters.
const CLAUSE_BREAK =
  /[.!?](?=\s+[A-Z(\d])|[;•·▪●◦|]|\s[-–—]\s|\s(?=(?:Experience|Strong|Proficiency|Proficient|Knowledge|Familiarity|Familiar|Ability|Excellent|Solid|Deep|Bachelor|Master|PhD|Ph\.D|Doctorate|BS|MS|BA|Demonstrated|Proven|Understanding|Hands-on|Working|Background|Passion|Exposure|Prior|Previous|Expertise|Effective|Comfortable|Must|Minimum|Preferred|Nice|Bonus|Ideally|Degree|You|Your|At least)\b)/g;

function clauseBefore(t, index, floor) {
  const s = t.slice(Math.max(floor, index - 240), index);
  let cut = 0;
  CLAUSE_BREAK.lastIndex = 0;
  for (let m; (m = CLAUSE_BREAK.exec(s)) !== null;) cut = m.index + m[0].length;
  return s.slice(cut);
}

function clauseAfter(t, mention, ceiling) {
  const s = t.slice(mention.end, Math.min(ceiling, mention.end + 140));
  CLAUSE_BREAK.lastIndex = 0;
  const m = CLAUSE_BREAK.exec(s);
  return t.slice(mention.index, mention.end) + (m ? s.slice(0, m.index) : s);
}

// A requirement the posting itself calls optional: "2+ years of Go preferred",
// "5+ years (preferred)", "Ideally 3+ years", "Bonus: 4+ years". Not a field
// it would rather see: "Four to six years of … security engineering,
// preferably in healthcare" asks 4 (Banner Health).
const PREFERRED_AFTER =
  /\b(?:preferred|preferably(?!\s+(?:in|with|within|at|from|on|using|for|as|across|including|working|an?|the)\b)|(?:is|are|would\s+be)\s+(?:a\s+|an\s+)?(?:big\s+|huge\s+|strong\s+|definite\s+)?(?:plus|bonus|advantage|asset)|a\s+plus\b|nice[\s-]to[\s-]have|desired|desirable|advantageous|beneficial|helpful|not\s+required|optional)\b/i;
const PREFERRED_BEFORE =
  /\b(?:ideally|preferably|optionally|even\s+better|bonus(?:\s+points)?\s*(?:if|:)|nice[\s-]to[\s-]have\s*:?|(?:a\s+)?plus\s*:|preferred\s*:|desired\s*:)[^.;]{0,60}$/i;

// Degrees named in a requirement's own clause.
const BACHELOR =
  /\b(?:bachelor(?:['’]?s)?|b\.\s?s\.?|b\.\s?a\.?|b\.?sc|b\.?tech|b\.?eng|bs\s*\/\s*ms|ba\s*\/\s*bs|bs|undergraduate|(?:4|four)[\s-]year\s+(?:college\s+|university\s+)?degree|college\s+degree|university\s+degree)\b/i;
const ADVANCED =
  /\b(?:master(?:['’]?s)?|m\.\s?s\.?|m\.?sc|m\.?eng|ms\s+(?:degree|in)|mba|ph\.?\s?d\.?|doctor(?:ate|al)?|advanced\s+degree|graduate\s+degree|post[\s-]?graduate)\b/i;
// "…or 1 year of experience with an advanced degree" (Google).
const ADVANCED_AFTER =
  /^[^.;]{0,60}?\b(?:with|holding|having|plus|and)\s+(?:an?\s+|your\s+)?(?:advanced|graduate|master|m\.\s?s\b|ms\s+degree|ph\.?\s?d|doctor)/i;
// "…; or PhD with 3+ years", "OR Master's Degree in … AND 1+ year(s)".
const OR_ADVANCED =
  /\bor\s+(?:an?\s+|the\s+|with\s+an?\s+)?(?:master|m\.\s?s\.|ms\b|ph\.?\s?d|doctor|advanced|graduate)[^.;]{0,100}$/i;
// Credentials below a bachelor's, whose paths ask more years: "OR High school
// diploma/GED and four (4) years of relevant experience" (pae).
const LOWER_DEGREE = /\b(?:high\s+school|ged|h\.?s\.?\s+diploma|associate(?:['’]?s)?\s+degree)\b/i;
// The longer path for candidates without a bachelor's.
const NO_DEGREE = new RegExp(
  String.raw`\b(?:without\s+(?:an?\s+|the\s+)?(?:[\w'’]+\s+)?degree|in\s+lieu\s+of\s+(?:an?\s+)?(?:[\w'’]+\s+)?degree|instead\s+of\s+(?:an?\s+)?degree|no\s+degree)\b|` +
    LOWER_DEGREE.source,
  'i',
);

// A no-degree phrase that opens the years' own path: at the start of their
// clause or after an "or" ("Without a degree: 4+ years", "…; or, without a
// bachelor's degree, 5+ years"). Not one that ends the words of the number
// before (SpaceX: "… building software in lieu of a degree 1+ years of …").
const NO_DEGREE_LEAD =
  /(?:^\s*(?:[-–—•*]\s*)?|\bor,?\s+)(?:without|in\s+lieu\s+of|instead\s+of|no)\s+(?:an?\s+|the\s+)?(?:[\w'’]+\s+)?degree\b[^.;]{0,40}$/i;
// "… with a Bachelor's Degree", "… with MSc/BSc": the degree these years go with
// named after them (Visa: "2 or more years of work experience with a Bachelor's
// Degree or 1 or more years with an Advanced Degree").
const BACHELOR_AFTER =
  /^[^.;]{0,80}?\b(?:with|holding|having|plus|and)\s+(?:an?\s+|your\s+|the\s+)?(?:[\w.'’]+\s*\/\s*)?(?:bachelor|b\.\s?s\b|b\.?sc\b|basc\b|b\.\s?a\b|bs\b|ba\b|undergraduate)/i;
// An "or" that opens another degree path.
const NEXT_PATH =
  /\s(?:or|OR|Or)\s+(?=(?:an?\s+|the\s+)?(?:high\s+school|ged\b|h\.?s\.?\s|associate|bachelor|master|ph\.?\s?d|doctor|b\.\s?s|m\.\s?s|bs\b|ms\b|ba\b|degree))/i;

// Where the last match of `re` in `s` starts, or -1.
function lastMatch(re, s) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let at = -1;
  for (let m; (m = g.exec(s)) !== null;) {
    at = m.index;
    if (m[0] === '') g.lastIndex += 1;
  }
  return at;
}
const OPTION_LABEL = /\boption\s*(?:\d|[a-d]\b|one|two|three)\s*[:.)\-–]/i;

// The posting's main requirement in years, or null when it asks for none.
function mainRequirement(t, mentions) {
  const marks = sectionMarks(t);
  const sectionAt = (i) => {
    let kind = 'none';
    for (const mark of marks) {
      if (mark.index > i) break;
      kind = mark.kind;
    }
    return kind;
  };
  // A requirement's words stop at a heading: SpaceX's "BASIC QUALIFICATIONS:
  // 3+ years in platform security … PREFERRED SKILLS AND EXPERIENCE: …" ran on
  // into the next heading and read as a preferred line.
  const headingAfter = (i) => marks.find((k) => k.index >= i)?.index ?? t.length;
  const headingBefore = (i) => marks.reduce((end, k) => (k.end <= i ? Math.max(end, k.end) : end), 0);
  const read = mentions.map((m, i) => {
    const prevEnd = Math.max(i > 0 ? mentions[i - 1].end : 0, headingBefore(m.index));
    const nextStart = Math.min(i + 1 < mentions.length ? mentions[i + 1].index : t.length, headingAfter(m.end));
    const before = clauseBefore(t, m.index, prevEnd);
    const after = clauseAfter(t, m, nextStart);
    const lead = t.slice(Math.max(prevEnd, m.index - 160), m.index);
    // This number's own words after it, up to an "or" that opens the next
    // path ("… 5 years of relevant experience OR Associate's degree and …").
    const own = after.split(NEXT_PATH)[0];
    // The degree these years go with. A bachelor's named in the clause is that
    // path ("Bachelor's degree AND 4+ years"), and so is one named right after
    // them ("3+ years … with MSc/BSc"), unless the years replace it ("Bachelor's
    // degree, OR 3+ years", Visa) or go with a lower credential named after it
    // ("… OR Associate's degree and 2 years").
    const bachelorAfter = BACHELOR_AFTER.test(own);
    const advancedAfter = !bachelorAfter && ADVANCED_AFTER.test(own);
    const bachelorAt = lastMatch(BACHELOR, before);
    const degreeOr = !bachelorAfter && !advancedAfter && (bachelorAt >= 0 || ADVANCED.test(before)) && /\bor\s*$/i.test(before);
    const lowerPath = lastMatch(LOWER_DEGREE, before) > bachelorAt;
    // "without a bachelor's degree, 5+ years": the degree named is the one not held.
    const leadNoDegree = NO_DEGREE_LEAD.test(before);
    const bachelor = !leadNoDegree && (bachelorAfter || (bachelorAt >= 0 && !degreeOr && !lowerPath));
    return {
      ...m,
      section: sectionAt(m.index),
      before,
      after,
      lead,
      bachelor,
      advanced: !bachelor && !leadNoDegree && (advancedAfter || (!degreeOr && !lowerPath && ADVANCED.test(before))),
      // "in lieu of a degree" belongs to the years it follows: SpaceX's "… OR
      // 2+ years of professional experience building software in lieu of a
      // degree 1+ years of experience in full stack development" asks 1.
      noDegree: degreeOr || lowerPath || NO_DEGREE.test(own) || leadNoDegree,
      preferred: PREFERRED_AFTER.test(after) || PREFERRED_BEFORE.test(before),
    };
  });

  // A bachelor's degree named anywhere is the path a degree-holder takes, even
  // when it states no years: in Visa's "Bachelor's degree, OR 3+ years of
  // relevant work experience" the 3 years are the way in without one.
  const degreeNamed = BACHELOR.test(t);

  // The years one list of mentions asks: the highest of its main path, or null
  // when every number in it belongs to an alternative path (`degreeOnly` when
  // those are all paths without a bachelor's).
  const mainOf = (pool) => {
    if (!pool.length) return { years: null, degreeOnly: false };
    // Alternative paths. A higher degree's shorter path is one when it is
    // offered beside another ("or …", or a bachelor's path in the same
    // posting); alone, it is the requirement (Peloton: "Master's degree … and
    // four (4) years"). A path without a bachelor's is one beside a bachelor's.
    const anyBachelor = pool.some((m) => m.bachelor);
    const advancedPath = (m) => m.advanced && (anyBachelor || OR_ADVANCED.test(m.lead) || ADVANCED_AFTER.test(m.after));
    // A bare "or" before the years marks one only beside a bachelor's path that
    // states years ("Bachelor's and 2 years, or 4 years"): Intuitive's "Solid
    // quantitative background in Computer Science, …, Math, or 8–10+ years" is
    // the requirement.
    const noDegreePath = (m) =>
      !m.bachelor && !m.advanced && (anyBachelor || degreeNamed) &&
      (m.noDegree || OPTION_LABEL.test(m.before) || (anyBachelor && /\bor\s*$/i.test(m.lead)));
    const main = pool.filter((m) => !advancedPath(m) && !noDegreePath(m));
    if (main.length) {
      const strong = main.filter((m) => m.strong);
      return { years: Math.max(...(strong.length ? strong : main).map((m) => m.n)), degreeOnly: false };
    }
    // Every number is a degree path. Higher degrees only ("Master's and 4
    // years, or PhD and 2"): the lowest degree's path is the main one, and it
    // asks the most years.
    const degreePaths = pool.filter((m) => m.advanced);
    if (degreePaths.length) return { years: Math.max(...degreePaths.map((m) => m.n)), degreeOnly: false };
    return { years: null, degreeOnly: true };
  };

  // Required sections when the posting has them, else everything outside its
  // preferred ones; optional lines never count. When those ask for no years,
  // the rest (preferred lines) is all the posting says about experience:
  // SpaceX, Amazon and Google list every number under Preferred, and a
  // "Preferred: 5+ years" role is no entry-level one.
  const asked = (list) => list.filter((m) => !m.preferred);
  let pool = asked(read.filter((m) => m.section === 'req'));
  if (!pool.length) pool = asked(read.filter((m) => m.section !== 'pref'));
  const required = mainOf(pool);
  if (required.years != null) return required.years;
  const counted = new Set(pool);
  const preferred = mainOf(read.filter((m) => !counted.has(m)));
  if (preferred.years != null) return preferred.years;
  // Only the paths without a bachelor's state years (SpaceX: "Bachelor's degree
  // … OR 2+ years of professional software development experience in lieu of a
  // degree"): a degree-holder is asked for none.
  return required.degreeOnly || preferred.degreeOnly ? 0 : null;
}

// Every stated requirement, summarised:
//   min       the lowest number stated anywhere (what extractExperience returns);
//   max       the top of any range;
//   top       the highest minimum stated anywhere, preferred lines included;
//   degree    the requirement bound to a bachelor's or master's degree, if any;
//   required  the posting's main requirement (see the top of the file), or null
//             when every number sits in a preferred or optional line.
// `top` separates "Bachelor's and 2 years" from "2+ years of Go" sitting in a
// role that also asks for "8+ years of software engineering": both have min 2,
// only the second is senior.
function experienceProfile(text) {
  if (!text || typeof text !== 'string') return null;
  const t = spellDigits(normalizeForMatch(text, { keepCase: true }));
  if (!t) return null;

  const mentions = readMentions(t);
  if (!mentions.length) return null;

  const degrees = [];
  DEGREE_YEARS.lastIndex = 0;
  for (let m; (m = DEGREE_YEARS.exec(t)) !== null;) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n <= MAX_REASONABLE_YEARS) degrees.push(n);
  }

  const mins = mentions.map((m) => m.n);
  const maxes = mentions.filter((m) => m.hi != null).map((m) => m.hi);
  const min = Math.min(...mins);
  const max = maxes.length ? Math.max(...maxes) : null;
  return {
    min,
    max: max != null && max >= min ? max : null,
    top: Math.max(...mins),
    degree: degrees.length ? Math.min(...degrees) : null,
    required: mainRequirement(t, mentions),
  };
}

function extractExperience(text) {
  const p = experienceProfile(text);
  return p ? { min: p.min, max: p.max } : null;
}

// The number the level keys on: the main requirement when the profile has been
// read for one (null: the posting asks for none), else the lowest stated.
function askedYears(years) {
  if (!years) return null;
  const n = 'required' in years ? years.required : years.min;
  return typeof n === 'number' ? n : null;
}

// Map extracted years to the board's two level flags.
//   0-1 years  → entry   (new grad / early career)
//   2 years    → mid     (the "mid · 1-2 YOE" bucket)
//   3+ years   → neither (over MAX_YOE — normalizeJob marks these senior)
// Returns { is_entry_level, is_mid_level } or null when years are unknown, so
// callers can fall back to the title heuristics. normalize.js levelOf is the
// full reading (title, years, wording, source label); this is years alone.
function levelFromYears(years) {
  const n = askedYears(years);
  if (n == null) return null;
  if (n <= 1) return { is_entry_level: 1, is_mid_level: 0 };
  if (n <= MAX_YOE) return { is_entry_level: 0, is_mid_level: 1 };
  return { is_entry_level: 0, is_mid_level: 0 };
}

// True when the posting asks for more than the board's ceiling. Unknown years
// never exceed it.
function exceedsMaxYoe(years) {
  const n = askedYears(years);
  return n != null && n > MAX_YOE;
}

module.exports = { extractExperience, experienceProfile, levelFromYears, exceedsMaxYoe, askedYears, MAX_YOE, SENIOR_YEARS };
