'use strict';

// Visa sponsorship for a job in Germany, read from the posting itself.
//
// The US verdict (src/services/classifier.js) comes from the employer's H-1B
// filings, which say nothing about hiring into Germany. Here only the
// posting's own words count, in English or German:
//
//   YES      says it sponsors a visa, helps with one, or supports relocation
//            ("We can sponsor visas to Germany", "Blue Card", "Visum",
//            "relocation support to Hamburg");
//   NO       says it won't, or asks for a permit you already hold ("unable to
//            provide visa sponsorship", "must hold a valid EU work
//            authorization", "gültige Arbeitserlaubnis");
//   UNKNOWN  says neither (most postings).
//
// Read a sentence at a time, because "sponsor" alone is mostly noise here
// ("sponsored gym membership", "executive sponsorship"). In order, first hit
// wins: a refused visa, a visa offered, a permit required, relocation help.
// So "We can sponsor visas to Germany; for any other country you need an
// existing right to work" is YES, and "unable to provide visa sponsorship or
// relocation" is NO.

const VISA = new RegExp(
  [
    String.raw`visa[\s/-]*sponsor`,
    String.raw`sponsor\w*\s+(?:\w+\s+){0,3}(?:visas?|work\s+permits?)\b`,
    String.raw`\bvisas?\s+(?:support|assistance|help|process|application)`,
    String.raw`(?:help|support|assist)\w*\s+(?:\w+\s+){0,4}(?:visas?|work\s+permits?|immigration)\b`,
    String.raw`\bh-?1b\b`,
    String.raw`blue\s+card|blaue\s+karte`,
    String.raw`\bvisum\w*|visa-?unterst[üu]tzung|visa-?sponsoring`,
  ].join('|'),
  'i',
);
const NEGATION = /\b(?:not|no|unable|cannot|can't|can\s+not|won't|will\s+not|without|neither|nor|don't|doesn't|isn't|aren't|kein\w*|nicht|ohne)\b/i;

const PERMIT_REQUIRED = new RegExp(
  [
    String.raw`(?:must|need\s+to|needs\s+to|required\s+to|should|will\s+need\s+to)\s+(?:already\s+)?(?:have|hold|possess)\b.{0,60}\b(?:work\s+permit|work\s+authori[sz]ation|right\s+to\s+work|citizenship)`,
    String.raw`\b(?:hold|have)\s+(?:a\s+|an\s+)?(?:valid|existing|unrestricted|full|current)\s+(?:\w+\s+){0,2}(?:work\s+permit|work\s+authori[sz]ation|right\s+to\s+work)`,
    String.raw`(?:work\s+permit|work\s+authori[sz]ation|right\s+to\s+work|citizenship)\b.{0,60}\b(?:is|are)\s+(?:required|mandatory|a\s+must|necessary)`,
    String.raw`\b(?:full|existing|unrestricted)\s+right\s+to\s+work\b`,
    String.raw`without\s+(?:the\s+need\s+for\s+|requiring\s+)?(?:visa\s+)?sponsorship`,
    String.raw`(?:g[üu]ltige|bestehende|uneingeschr[äa]nkte)\s+(?:arbeitserlaubnis|arbeitsgenehmigung)`,
    String.raw`(?:arbeitserlaubnis|arbeitsgenehmigung)\b.{0,40}\b(?:erforderlich|vorausgesetzt|notwendig|voraussetzung|zwingend)`,
    String.raw`\beu-?(?:staatsb[üu]rgerschaft|staatsangeh[öo]rigkeit)`,
  ].join('|'),
  'i',
);

const RELOCATION = /relocation\s+(?:support|assistance|package|budget|bonus|help|allowance|benefits?)|(?:support|help|assist)\w*\s+(?:\w+\s+){0,3}(?:relocat\w*|your\s+move)\b|umzugs(?:unterst[üu]tzung|hilfe|kosten|pauschale)|relocation-?(?:paket|unterst[üu]tzung)/i;

// Before splitting: markup and entities go (the ";" of "&nbsp;" would end a
// sentence), and abbreviations lose their dots, so "U.S. visa" stays in the
// sentence with its "may not be able to".
const ABBREVIATION = /\b(?:u\.s\.a?\.?|e\.g\.|i\.e\.|z\.\s?b\.|bzw\.|ca\.|inkl\.|etc\.)/gi;
function sentences(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:[a-z]+|#\d+|#x[\da-f]+);/gi, ' ')
    .replace(ABBREVIATION, (m) => m.replace(/[.\s]/g, ''))
    .split(/[.!?;\n•·▪●]+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function classifyGermanSponsorship(text) {
  const parts = sentences(text);
  const visa = parts.filter((s) => VISA.test(s));
  if (visa.some((s) => NEGATION.test(s))) return 'NO';
  if (visa.length) return 'YES';
  if (parts.some((s) => PERMIT_REQUIRED.test(s))) return 'NO';
  if (parts.some((s) => RELOCATION.test(s) && !NEGATION.test(s))) return 'YES';
  return 'UNKNOWN';
}

module.exports = { classifyGermanSponsorship };
