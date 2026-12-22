// How a job's fields read on the board: labels, pills, dates.

export const ROLE_LABEL = {
  SWE: 'SWE',
  MLE: 'MLE',
  AI: 'AI',
  DS: 'Data Science',
  DATA_ENG: 'Data Eng',
  SRE: 'DevOps/SRE',
  SECURITY: 'Security',
  MOBILE: 'Mobile',
  OTHER: 'Other',
};

export const ROLE_OPTIONS = [
  ['', 'Any role'],
  ['SWE', 'SWE / SDE'],
  ['MLE', 'ML Engineer'],
  ['AI', 'AI / Research'],
  ['DS', 'Data Scientist'],
  ['DATA_ENG', 'Data Engineer'],
  ['SRE', 'DevOps / SRE'],
  ['SECURITY', 'Security'],
  ['MOBILE', 'Mobile'],
];

// One plain ladder. '' (the default) leaves out senior roles: everything up to
// mid-level, stated or not. The server still reads the old 'early' value
// (bookmarks, saved alerts); useUrlFilters folds it into ''.
export const LEVEL_OPTIONS = [
  ['', 'Entry & mid'],
  ['entry', 'Entry / new grad'],
  ['mid', 'Mid-level'],
  ['senior', 'Senior'],
  ['any', 'All levels'],
];

export const COUNTRY_OPTIONS = [
  ['US', 'United States'],
  ['DE', 'Germany'],
];

// The title to show: German postings in English once translated.
export function shownTitle(job) {
  return (job.lang && job.title_en) || job.job_title;
}

export const SPONSORSHIP_OPTIONS = [
  ['YES', 'Sponsors visas'],
  ['ANY', 'Any'],
  ['NO', 'Does not sponsor'],
  ['UNKNOWN', 'Unknown'],
];

// US board: what's hidden by default, as one pill. No-sponsorship,
// citizens-only and clearance roles (restriction) and postings the AI check placed abroad (abroad) are
// both hidden unless you ask to include them.
export const INCLUDE_OPTIONS = [
  ['hide', 'Nothing extra'],
  ['restricted', 'No-sponsor & citizens-only'],
  ['abroad', 'Outside the US'],
  ['all', 'Both'],
];

export function includeOf({ restriction, abroad }) {
  const r = restriction !== 'hide',
    a = abroad !== 'hide';
  return r && a ? 'all' : r ? 'restricted' : a ? 'abroad' : 'hide';
}

export function includeFilters(value) {
  return {
    restriction: value === 'restricted' || value === 'all' ? 'all' : 'hide',
    abroad: value === 'abroad' || value === 'all' ? 'all' : 'hide',
  };
}

export const SPONSORSHIP_LABEL = { YES: 'Sponsors', NO: 'No sponsorship', UNKNOWN: 'Sponsorship unknown' };

// The Germany board's visa filter: what the posting itself says
// (src/services/sponsorship-de.js), not H-1B filings.
export const VISA_OPTIONS_DE = [
  ['ANY', 'Any'],
  ['YES', 'Visa or relocation help'],
  ['NO', 'Needs an existing permit'],
  ['UNKNOWN', "Doesn't say"],
];
export const VISA_TEXT_DE = {
  YES: 'The posting offers visa sponsorship or relocation support.',
  NO: "The posting won't sponsor a visa, or asks for an EU or German work permit you already hold.",
  UNKNOWN: "The posting doesn't say whether it helps with a visa or work permit.",
};

export const RESTRICTION_LABEL = {
  CLEARANCE: 'clearance',
  EXPORT_CONTROL: 'ITAR / US person',
  CITIZENSHIP: 'US citizens only',
  GOVERNMENT: 'gov / federal',
  DEFENSE_EMPLOYER: 'defense employer',
  NO_SPONSORSHIP: 'no sponsorship',
  EXPORT_ADVISORY: 'export note',
  CLEARANCE_PREFERRED: 'clearance a plus',
};

export const RESTRICTION_TITLE = {
  CLEARANCE: 'Requires a US security clearance — needs US citizenship, not obtainable on a visa.',
  EXPORT_CONTROL: 'ITAR / export control: restricted to US persons (citizens or green-card holders).',
  CITIZENSHIP: 'Posting explicitly requires US citizenship.',
  GOVERNMENT: 'Government / federal / defense programme role — almost always needs citizenship or a clearance.',
  DEFENSE_EMPLOYER: 'Defense / ITAR employer whose roles are effectively US-person only; no description was available to say otherwise.',
  NO_SPONSORSHIP: 'Posting says the employer will not sponsor a visa.',
  EXPORT_ADVISORY: 'Mentions export-control law but imposes no citizenship requirement — still applicable.',
  CLEARANCE_PREFERRED: 'Clearance listed as preferred, not required — still applicable.',
};

// The same restriction codes on the Germany board. The collect's detector
// reads clearance, citizenship and export-control wording in any posting; in
// Germany a clearance is the national security check (Sicherheitsüberprüfung)
// and nothing about it is a US matter.
const RESTRICTION_LABEL_DE = {
  ...RESTRICTION_LABEL,
  CLEARANCE: 'security check',
  EXPORT_CONTROL: 'export control',
  CITIZENSHIP: 'citizenship required',
  GOVERNMENT: 'government',
  DEFENSE_EMPLOYER: 'defence employer',
  NO_SPONSORSHIP: 'no visa help',
};
const RESTRICTION_TITLE_DE = {
  CLEARANCE: 'Needs a German security clearance (Sicherheitsüberprüfung). Defence employers often limit this to German or EU citizens.',
  EXPORT_CONTROL: 'Export-controlled work: may be limited by nationality.',
  CITIZENSHIP: 'The posting requires a particular citizenship.',
  GOVERNMENT: 'A government or defence programme role: these often need German or EU citizenship.',
  DEFENSE_EMPLOYER: 'A defence employer: roles often need German or EU citizenship or a security clearance.',
  NO_SPONSORSHIP: "The posting won't sponsor a visa or work permit, or asks for one you already hold.",
  EXPORT_ADVISORY: 'Mentions export-control law, without a nationality requirement.',
  CLEARANCE_PREFERRED: 'A security clearance is preferred, not required.',
};
export function restrictionLabel(job) {
  const r = job.restriction;
  return (job.country === 'DE' ? RESTRICTION_LABEL_DE : RESTRICTION_LABEL)[r] || 'restricted';
}
export function restrictionTitle(job) {
  const r = job.restriction;
  return (job.country === 'DE' ? RESTRICTION_TITLE_DE : RESTRICTION_TITLE)[r] || 'Restricted role';
}

export function fmtDate(s) {
  if (!s) return '—';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtDateTime(s) {
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Short age: "just now", "5m", "3h", "2d", then the date.
export function fmtAge(s) {
  if (!s) return null;
  const ms = Date.now() - new Date(s).getTime();
  if (Number.isNaN(ms) || ms < 0) return null;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(ms / 86_400_000);
  if (days < 7) return `${days}d ago`;
  return new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// The posting date when the source gave one, else when we first saw the job.
export function postedAt(job) {
  return job.date_posted || job.first_seen_at;
}

export function Age({ job }) {
  const ts = postedAt(job);
  const age = fmtAge(ts);
  if (!age) return null;
  const title = job.date_posted
    ? `Posted ${fmtDateTime(ts)}`
    : `The source gave no posting date; first seen ${fmtDateTime(ts)}`;
  return (
    <span className="age" title={title}>
      {job.date_posted ? age : `seen ${age}`}
    </span>
  );
}

// yoe_min is the lowest years-of-experience figure stated in the posting;
// -1 means the posting stated none.
export function years(job) {
  return typeof job.yoe_min === 'number' && job.yoe_min >= 0 ? job.yoe_min : null;
}

// One level per job. Senior comes first: a row stored with the entry flag too
// (before 2026-12-21 the two were set apart) is a senior role.
export function levelText(job) {
  const yrs = years(job);
  const suffix = yrs != null ? ` · ${yrs === 0 ? 'no exp' : `${yrs}+ yrs`}` : '';
  if (job.is_senior) return `senior${suffix}`;
  if (job.is_entry_level) return `entry${suffix}`;
  if (job.is_mid_level) return `mid${suffix}`;
  if (yrs != null) return `${yrs}+ yrs`;
  return null;
}

export function LevelPill({ job }) {
  const text = levelText(job);
  if (!text) return null;
  const yrs = years(job);
  const kind = job.is_senior ? 'senior' : job.is_entry_level ? 'entry' : job.is_mid_level ? 'mid' : 'senior';
  return (
    <span className={`tag tag-${kind}`} title={yrs != null ? `Posting states ${yrs}+ years` : 'Level inferred from the title'}>
      {text}
    </span>
  );
}

export function SponsorTag({ job }) {
  // Germany: only a posting that offers help gets a tag; a "no" shows as the
  // NO_SPONSORSHIP restriction (RestrictionPill), so it isn't said twice.
  if (job.country === 'DE') {
    return job.sponsorship === 'YES' ? <span className="tag tag-sponsor-YES">visa help</span> : null;
  }
  const s = job.sponsorship || 'UNKNOWN';
  return <span className={`tag tag-sponsor-${s}`}>{SPONSORSHIP_LABEL[s] || s}</span>;
}

// Fixed base class + data attribute rather than an interpolated class name, so
// a value without a specific CSS rule still renders styled instead of invisible.
// The AI check's verdict (migrations/022): a posting it found outside the
// US, or refusing sponsorship / needing citizenship, with the posting's own
// words as the tooltip. Shown when a filter lets such a job through.
const AI_RESTRICTION_LABEL = { NO_SPONSORSHIP: 'no sponsorship', CITIZENSHIP: 'US citizens only', CLEARANCE: 'clearance' };
export function AiCheckPill({ job }) {
  if (job.country === 'DE') return null;
  const abroad = job.ai_us === 0;
  const r = !job.restriction && AI_RESTRICTION_LABEL[job.ai_restriction];
  if (!abroad && !r) return null;
  const label = abroad ? `outside US${job.ai_country && job.ai_country !== 'US' ? ` (${job.ai_country})` : ''}` : r;
  const said = job.ai_note ? ` The posting says: “${job.ai_note}”` : '';
  return (
    <span className="tag tag-restriction" data-reason={abroad ? 'ABROAD' : job.ai_restriction} title={`Read by AI.${said}`}>
      {label}
    </span>
  );
}

export function RestrictionPill({ job }) {
  const r = job.restriction;
  if (!r) return null;
  return (
    <span className="tag tag-restriction" data-reason={r} title={restrictionTitle(job)}>
      {restrictionLabel(job)}
    </span>
  );
}

// A role the employer took down and listed again, or re-dated as new while
// the board had known it for over a week (src/db/reposts.js). Often a listing
// that stays up whether or not anyone is hired from it.
export function repostText(job) {
  const n = job.repost_count || 0;
  if (n < 1) return null;
  const since = job.listed_since ? ` First seen ${fmtDateTime(job.listed_since)}.` : '';
  return `Taken down and listed again, or re-dated as new, ${n === 1 ? 'once' : `${n} times`}.${since}`;
}

export function RepostTag({ job }) {
  const n = job.repost_count || 0;
  if (n < 1) return null;
  return (
    <span className="tag tag-repost" title={repostText(job)}>
      {n > 1 ? `Reposted ${n}×` : 'Reposted'}
    </span>
  );
}

const SOURCE_LABEL = {
  ghlistings: 'GitHub listings',
  mdtable: 'GitHub listings',
  hn_hiring: 'HN Who is hiring',
  oracle_hcm: 'Oracle HCM',
  smartrecruiters: 'SmartRecruiters',
  goldman_sachs: 'Goldman Sachs',
  extension: 'Shared by users',
  builtin: 'Built In',
};

export function sourceLabel(s) {
  if (!s) return '';
  return SOURCE_LABEL[s] || s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
