//! A job posting read for matching: its sections, the skills it asks for and
//! how much each counts, its requirement lines, and its role families.
//!
//! Stored descriptions are one line (the collector collapses line breaks), so
//! sections are found by their heading words ("Minimum Qualifications",
//! "Nice to have", "Benefits"…) rather than by layout.

use std::sync::LazyLock;

use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};

use super::Families;
use super::similar::{Bag, bag};
use super::skills::{SkillId, vocabulary};
use crate::rank::families;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Section {
    Title,
    Required,
    Responsibilities,
    Unlabeled,
    Preferred,
    /// About the company, benefits, pay, equal opportunity: ignored.
    Boilerplate,
}

impl Section {
    /// How much a skill mentioned here counts.
    pub fn weight(self) -> f32 {
        match self {
            Section::Title => 2.0,
            Section::Required => 1.0,
            Section::Responsibilities => 0.7,
            Section::Unlabeled => 0.6,
            Section::Preferred => 0.5,
            Section::Boilerplate => 0.0,
        }
    }

    /// Whether a skill asked for here and missing from a resume is worth
    /// pointing out.
    pub fn is_core(self) -> bool {
        matches!(
            self,
            Section::Title | Section::Required | Section::Responsibilities | Section::Unlabeled
        )
    }
}

pub struct JobInput<'a> {
    pub title: &'a str,
    pub description: &'a str,
    /// The board's role type (`SWE`, `MLE`, `SRE`…), or empty.
    pub role_type: &'a str,
}

#[derive(Debug, Clone, PartialEq)]
pub struct JobSkill {
    pub skill: SkillId,
    /// The section where it counts most.
    pub section: Section,
    /// The section weight with a small bonus for repeats, before rarity.
    pub weight: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Unit {
    pub text: String,
    pub bag: Bag,
}

#[derive(Debug, Clone, PartialEq)]
pub struct JobProfile {
    pub title: String,
    pub has_description: bool,
    /// Heaviest first.
    pub skills: Vec<JobSkill>,
    /// Requirement and responsibility lines, for text similarity.
    pub units: Vec<Unit>,
    pub families: Families,
}

const HEADINGS: &[(&str, Section)] = &[
    ("requirements", Section::Required),
    ("job requirements", Section::Required),
    ("minimum requirements", Section::Required),
    ("basic requirements", Section::Required),
    ("qualifications", Section::Required),
    ("minimum qualifications", Section::Required),
    ("basic qualifications", Section::Required),
    ("required qualifications", Section::Required),
    ("key qualifications", Section::Required),
    ("required skills", Section::Required),
    ("must have", Section::Required),
    ("must haves", Section::Required),
    ("must-haves", Section::Required),
    ("what you'll need", Section::Required),
    ("what you will need", Section::Required),
    ("what you need", Section::Required),
    ("what you'll bring", Section::Required),
    ("what you bring", Section::Required),
    ("what we're looking for", Section::Required),
    ("what we are looking for", Section::Required),
    ("what we look for", Section::Required),
    ("who you are", Section::Required),
    ("about you", Section::Required),
    ("you have", Section::Required),
    ("you might be a fit if", Section::Required),
    ("your background", Section::Required),
    ("skills and experience", Section::Required),
    ("skills & experience", Section::Required),
    ("preferred qualifications", Section::Preferred),
    ("preferred skills", Section::Preferred),
    ("preferred experience", Section::Preferred),
    ("desired qualifications", Section::Preferred),
    ("additional qualifications", Section::Preferred),
    ("nice to have", Section::Preferred),
    ("nice to haves", Section::Preferred),
    ("nice-to-have", Section::Preferred),
    ("nice-to-haves", Section::Preferred),
    ("bonus points", Section::Preferred),
    ("bonus points if", Section::Preferred),
    ("pluses", Section::Preferred),
    ("extra credit", Section::Preferred),
    ("responsibilities", Section::Responsibilities),
    ("key responsibilities", Section::Responsibilities),
    ("job responsibilities", Section::Responsibilities),
    ("what you'll do", Section::Responsibilities),
    ("what you will do", Section::Responsibilities),
    ("what you'll be doing", Section::Responsibilities),
    ("what you'll work on", Section::Responsibilities),
    ("your role", Section::Responsibilities),
    ("the role", Section::Responsibilities),
    ("about the role", Section::Responsibilities),
    ("about the job", Section::Responsibilities),
    ("about the team", Section::Responsibilities),
    ("role overview", Section::Responsibilities),
    ("job description", Section::Responsibilities),
    ("your impact", Section::Responsibilities),
    ("in this role", Section::Responsibilities),
    ("in this role you will", Section::Responsibilities),
    ("day to day", Section::Responsibilities),
    ("the opportunity", Section::Responsibilities),
    ("benefits", Section::Boilerplate),
    ("our benefits", Section::Boilerplate),
    ("perks", Section::Boilerplate),
    ("perks and benefits", Section::Boilerplate),
    ("perks & benefits", Section::Boilerplate),
    ("benefits and perks", Section::Boilerplate),
    ("what we offer", Section::Boilerplate),
    ("compensation", Section::Boilerplate),
    ("pay range", Section::Boilerplate),
    ("salary range", Section::Boilerplate),
    ("base salary", Section::Boilerplate),
    ("pay transparency", Section::Boilerplate),
    ("equal opportunity", Section::Boilerplate),
    ("equal employment opportunity", Section::Boilerplate),
    ("about us", Section::Boilerplate),
    ("who we are", Section::Boilerplate),
    ("our mission", Section::Boilerplate),
    ("our values", Section::Boilerplate),
    ("why join us", Section::Boilerplate),
    ("accommodations", Section::Boilerplate),
    ("privacy notice", Section::Boilerplate),
];

/// Words near a skill that make it a nice-to-have wherever it's written.
const PREFERRED_CUES: &[&str] = &[
    "preferred",
    "a plus",
    "nice to have",
    "nice-to-have",
    "bonus",
    "ideally",
];

static HEADING_FINDER: LazyLock<AhoCorasick> = LazyLock::new(|| {
    AhoCorasickBuilder::new()
        .ascii_case_insensitive(true)
        .match_kind(MatchKind::LeftmostLongest)
        .build(HEADINGS.iter().map(|(h, _)| *h))
        .expect("heading patterns build")
});

static CUE_FINDER: LazyLock<AhoCorasick> = LazyLock::new(|| {
    AhoCorasickBuilder::new()
        .ascii_case_insensitive(true)
        .build(PREFERRED_CUES)
        .expect("cue patterns build")
});

/// Bytes around a skill searched for a preferred cue.
const CUE_BEFORE: usize = 60;
const CUE_AFTER: usize = 100;
const MAX_UNITS: usize = 60;
const WINDOW_WORDS: usize = 20;
const WINDOW_STEP: usize = 10;
const MIN_UNIT_TERMS: usize = 3;

impl JobProfile {
    pub fn read(input: &JobInput<'_>) -> JobProfile {
        let vocab = vocabulary();
        let text = normalize_quotes(input.description);
        let sections = split(&text);
        let mut skills: Vec<(SkillId, Section, u32)> = Vec::new();
        let mut note = |skill: SkillId, section: Section| match skills
            .iter_mut()
            .find(|(s, _, _)| *s == skill)
        {
            Some((_, best, count)) => {
                *count += 1;
                if section.weight() > best.weight() {
                    *best = section;
                }
            }
            None => skills.push((skill, section, 1)),
        };
        for hit in vocab.find(input.title) {
            note(hit.skill, Section::Title);
        }
        for (start, end, section) in &sections {
            if *section == Section::Boilerplate {
                continue;
            }
            for hit in vocab.find(&text[*start..*end]) {
                let (s, e) = (start + hit.start, start + hit.end);
                let section =
                    if *section != Section::Preferred && near_cue(&text, s, e, *start, *end) {
                        Section::Preferred
                    } else {
                        *section
                    };
                note(hit.skill, section);
            }
        }
        let mut skills: Vec<JobSkill> = skills
            .into_iter()
            .map(|(skill, section, count)| JobSkill {
                skill,
                section,
                weight: section.weight() * (1.0 + 0.1 * (count.saturating_sub(1).min(3)) as f32),
            })
            .collect();
        skills.sort_by(|a, b| b.weight.total_cmp(&a.weight).then(a.skill.cmp(&b.skill)));

        let mut units = Vec::new();
        for (start, end, section) in &sections {
            if *section == Section::Boilerplate {
                continue;
            }
            for piece in pieces(&text[*start..*end]) {
                for window in windows(piece) {
                    let bag = bag(&window);
                    if bag.len() >= MIN_UNIT_TERMS && units.len() < MAX_UNITS {
                        units.push(Unit { text: window, bag });
                    }
                }
            }
        }

        let mut fam = Families::default();
        for f in families(input.title) {
            fam.add(f, 2.0);
        }
        for (f, w) in super::role_type_families(input.role_type) {
            fam.add(f, 2.0 * w);
        }
        for s in &skills {
            for f in &vocab.skill(s.skill).families {
                fam.add(f, 0.5 * s.weight);
            }
        }

        JobProfile {
            title: input.title.trim().to_owned(),
            has_description: !text.trim().is_empty(),
            skills,
            units,
            families: fam,
        }
    }

    pub fn weight_of(&self, skill: SkillId) -> Option<&JobSkill> {
        self.skills.iter().find(|s| s.skill == skill)
    }
}

fn normalize_quotes(s: &str) -> String {
    s.replace(['’', '‘'], "'")
}

/// The description's sections as byte ranges. Text before the first heading
/// is `Unlabeled`.
fn split(text: &str) -> Vec<(usize, usize, Section)> {
    let mut marks: Vec<(usize, usize, Section)> = Vec::new();
    for m in HEADING_FINDER.find_iter(text) {
        if is_heading(text, m.start(), m.end()) {
            marks.push((m.start(), m.end(), HEADINGS[m.pattern().as_usize()].1));
        }
    }
    let mut out = Vec::new();
    let mut from = 0;
    let mut section = Section::Unlabeled;
    for (start, end, next) in marks {
        if start > from {
            out.push((from, start, section));
        }
        from = end;
        section = next;
    }
    if from < text.len() {
        out.push((from, text.len(), section));
    }
    out
}

/// A heading starts with a capital, isn't inside a word, and is followed by a
/// colon, a line break, a capital, a digit or a bullet ("Requirements 3+
/// years…", "What you'll do: Build…"), not by more of a sentence ("the
/// requirements of the role").
fn is_heading(text: &str, start: usize, end: usize) -> bool {
    let first = text[start..].chars().next();
    if !first.is_some_and(char::is_uppercase) {
        return false;
    }
    if text[..start]
        .chars()
        .next_back()
        .is_some_and(char::is_alphanumeric)
    {
        return false;
    }
    let rest = &text[end..];
    if rest.starts_with(|c: char| c.is_alphanumeric()) {
        return false;
    }
    match rest.trim_start_matches([' ', '\t']).chars().next() {
        None => true,
        Some(c) => {
            c == ':'
                || c == '\n'
                || c.is_uppercase()
                || c.is_ascii_digit()
                || matches!(c, '•' | '-' | '*' | '–' | '—' | '·' | '▪' | '(')
        }
    }
}

fn near_cue(text: &str, start: usize, end: usize, lo: usize, hi: usize) -> bool {
    let from = floor_char(text, start.saturating_sub(CUE_BEFORE).max(lo));
    let to = floor_char(text, (end + CUE_AFTER).min(hi));
    CUE_FINDER.find(&text[from..to]).is_some()
}

fn floor_char(s: &str, mut i: usize) -> usize {
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

/// Sentences, list items and lines.
fn pieces(text: &str) -> impl Iterator<Item = &str> {
    text.split(['.', '!', '?', ';', '\n', '•', '·', '▪'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
}

/// A piece of at most `WINDOW_WORDS` words as is; a longer one (a run-on
/// list) as overlapping windows.
fn windows(piece: &str) -> Vec<String> {
    let words: Vec<&str> = piece.split_whitespace().collect();
    if words.len() <= WINDOW_WORDS + WINDOW_STEP {
        return vec![words.join(" ")];
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < words.len() {
        let end = (i + WINDOW_WORDS).min(words.len());
        out.push(words[i..end].join(" "));
        if end == words.len() {
            break;
        }
        i += WINDOW_STEP;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill(job: &JobProfile, name: &str) -> Option<Section> {
        let id = vocabulary().lookup(name).unwrap();
        job.weight_of(id).map(|s| s.section)
    }

    const ONE_LINE: &str = "About the role We build the payments platform. What you'll do Design and operate low latency payment services in Go on Kubernetes. Minimum Qualifications 2+ years of experience with Java or Python. Experience with PostgreSQL. Preferred Qualifications Experience with Kafka. Terraform is a plus. Benefits Health insurance, 401(k), and a Python learning stipend. Equal Opportunity We welcome everyone.";

    fn backend_job() -> JobProfile {
        JobProfile::read(&JobInput {
            title: "Backend Engineer, Payments",
            description: ONE_LINE,
            role_type: "SWE",
        })
    }

    #[test]
    fn sections_from_heading_words_on_one_line() {
        let job = backend_job();
        assert_eq!(skill(&job, "Go"), Some(Section::Responsibilities));
        assert_eq!(skill(&job, "Kubernetes"), Some(Section::Responsibilities));
        assert_eq!(skill(&job, "Java"), Some(Section::Required));
        assert_eq!(skill(&job, "PostgreSQL"), Some(Section::Required));
        assert_eq!(skill(&job, "Apache Kafka"), Some(Section::Preferred));
        // An inline "is a plus" makes it preferred.
        assert_eq!(skill(&job, "Terraform"), Some(Section::Preferred));
        // Python is required; its mention under Benefits doesn't count.
        assert_eq!(skill(&job, "Python"), Some(Section::Required));
        // The title's skill counts most.
        assert_eq!(skill(&job, "Backend development"), Some(Section::Title));
        assert_eq!(job.skills[0].section, Section::Title);
    }

    #[test]
    fn heading_words_inside_sentences_are_not_headings() {
        let text =
            "You will meet the requirements of our customers. Responsibilities include on-call.";
        let marks: Vec<Section> = split(text).into_iter().map(|(_, _, s)| s).collect();
        assert_eq!(marks, [Section::Unlabeled]);
    }

    #[test]
    fn units_skip_boilerplate_and_families_follow_the_title() {
        let job = backend_job();
        assert!(
            job.units
                .iter()
                .any(|u| u.text.contains("payment services"))
        );
        assert!(!job.units.iter().any(|u| u.text.contains("insurance")));
        assert_eq!(job.families.top(1, 0.2), ["backend"]);
        assert!(job.has_description);
    }

    #[test]
    fn long_runs_become_windows() {
        let run = (0..50)
            .map(|i| format!("w{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let w = windows(&run);
        assert_eq!(w.len(), 4);
        assert!(w[0].starts_with("w0 ") && w[3].ends_with("w49"));
    }

    #[test]
    fn title_only() {
        let job = JobProfile::read(&JobInput {
            title: "iOS Engineer",
            description: "",
            role_type: "MOBILE",
        });
        assert!(!job.has_description);
        assert!(job.units.is_empty());
        assert_eq!(job.families.top(1, 0.2), ["mobile"]);
    }
}
