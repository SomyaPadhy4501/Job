//! A resume read for matching: how strongly it shows each skill and where,
//! its lines for text similarity, its role families, and the years of
//! experience it shows.
//!
//! The input is the text of the file, which is what an employer reads, not
//! the profile copy the user may have edited.

use std::collections::{HashMap, HashSet};

use super::Families;
use super::similar::{Bag, bag};
use super::skills::{SkillId, vocabulary};
use crate::parser::ParsedResume;
use crate::parser::resume::{ResumeDocument, parse_document};
use crate::rank::families;

/// A calendar month, for recency and years of experience.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Month {
    pub year: i32,
    /// 1–12.
    pub month: u32,
}

impl Month {
    /// "2024-06", "2024-06-15" or "2024" (read as January).
    pub fn parse(s: &str) -> Option<Month> {
        let mut parts = s.trim().split('-');
        let year: i32 = parts.next()?.parse().ok()?;
        let month: u32 = match parts.next() {
            Some(m) => m.parse().ok()?,
            None => 1,
        };
        ((1900..=2100).contains(&year) && (1..=12).contains(&month))
            .then_some(Month { year, month })
    }

    fn index(self) -> i32 {
        self.year * 12 + self.month as i32 - 1
    }
}

/// Where on the resume a skill is shown, strongest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Experience,
    Project,
    Summary,
    SkillsList,
    Education,
    Other,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Evidence {
    /// 0–1: how convincingly the resume shows the skill.
    pub strength: f32,
    /// Where its strongest mention is.
    pub place: Place,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub text: String,
    pub bag: Bag,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResumeProfile {
    pub evidence: HashMap<SkillId, Evidence>,
    /// Experience bullets and titles, project and summary lines.
    pub lines: Vec<Line>,
    pub families: Families,
    /// Years of experience shown; internships count half.
    pub years: f32,
}

pub struct ResumeInput<'a> {
    pub title: &'a str,
    pub tags: &'a [String],
    pub text: &'a str,
}

const MAX_LINES: usize = 120;
const MIN_LINE_TERMS: usize = 2;
/// How a recent mention fades: full for a year, then −15% a year, to half.
const RECENCY_GRACE_YEARS: f32 = 1.0;
const RECENCY_DECAY: f32 = 0.15;
const RECENCY_FLOOR: f32 = 0.5;
const UNKNOWN_RECENCY: f32 = 0.8;

impl Place {
    fn strength(self) -> f32 {
        match self {
            Place::Experience => 1.0,
            Place::Project => 0.8,
            Place::Summary => 0.6,
            Place::SkillsList => 0.5,
            Place::Other => 0.4,
            Place::Education => 0.3,
        }
    }
}

impl ResumeProfile {
    /// Reads a resume from its file's text. `today` sets recency.
    pub fn read(input: &ResumeInput<'_>, today: Month) -> ResumeProfile {
        Self::from_document(input.title, input.tags, &parse_document(input.text), today)
    }

    /// For a resume whose file text isn't stored: what the parser kept
    /// (experience and skills, no projects or summary).
    pub fn from_parsed(title: &str, tags: &[String], parsed: &ParsedResume, today: Month) -> Self {
        let doc = ResumeDocument {
            experience: parsed.experience.clone(),
            skills: parsed.skills.clone(),
            education: parsed
                .education
                .iter()
                .map(|e| format!("{} {} {}", e.degree, e.field, e.school))
                .collect(),
            ..Default::default()
        };
        Self::from_document(title, tags, &doc, today)
    }

    pub fn from_document(
        title: &str,
        tags: &[String],
        doc: &ResumeDocument,
        today: Month,
    ) -> ResumeProfile {
        let vocab = vocabulary();
        let mut evidence: HashMap<SkillId, Evidence> = HashMap::new();
        let mut lines: Vec<Line> = Vec::new();
        let mut fam = Families::default();

        // The strongest single mention of each skill, which names its place.
        let mut best: HashMap<SkillId, f32> = HashMap::new();
        let mut show = |text: &str, place: Place, scale: f32| {
            for skill in vocab.skills_in(text) {
                let s = place.strength() * scale;
                let e = evidence.entry(skill).or_insert(Evidence {
                    strength: 0.0,
                    place,
                });
                let top = best.entry(skill).or_insert(0.0);
                if s > *top {
                    *top = s;
                    e.place = place;
                }
                // Noisy-OR: each further mention adds conviction.
                e.strength = 1.0 - (1.0 - e.strength) * (1.0 - s);
            }
        };

        for entry in &doc.experience {
            let r = recency(entry.end_date.as_str(), entry.current == Some(true), today);
            show(&entry.title, Place::Experience, r);
            show(&entry.description, Place::Experience, r);
            for f in families(&entry.title) {
                fam.add(f, r);
            }
        }
        for line in &doc.projects {
            show(line, Place::Project, 1.0);
        }
        for line in &doc.summary {
            show(line, Place::Summary, 1.0);
        }
        for line in &doc.skills {
            show(line, Place::SkillsList, 1.0);
        }
        for line in &doc.education {
            show(line, Place::Education, 1.0);
        }
        let other = if doc.unsectioned {
            Place::Summary
        } else {
            Place::Other
        };
        for line in &doc.other {
            show(line, other, 1.0);
        }

        let mut add_line = |text: &str| {
            let bag = bag(text);
            if bag.len() >= MIN_LINE_TERMS && lines.len() < MAX_LINES {
                lines.push(Line {
                    text: text.to_owned(),
                    bag,
                });
            }
        };
        for entry in &doc.experience {
            for bullet in entry.description.lines() {
                add_line(bullet);
            }
        }
        for line in doc.projects.iter().chain(&doc.summary) {
            add_line(line);
        }
        if doc.unsectioned {
            for line in &doc.other {
                add_line(line);
            }
        }

        let label = std::iter::once(title)
            .chain(tags.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" ");
        for f in families(&label) {
            fam.add(f, 2.0);
        }
        for (skill, e) in &evidence {
            for f in &vocab.skill(*skill).families {
                fam.add(f, 0.5 * e.strength);
            }
        }

        ResumeProfile {
            evidence,
            lines,
            families: fam,
            years: years_shown(doc, today),
        }
    }

    pub fn strength(&self, skill: SkillId) -> f32 {
        self.evidence.get(&skill).map_or(0.0, |e| e.strength)
    }

    /// What kind of roles the resume reads as ("backend", "platform").
    pub fn focus(&self) -> Vec<&'static str> {
        self.families.top(2, 0.25)
    }

    /// Its most convincingly shown skills, at most `n`.
    pub fn top_skills(&self, n: usize) -> Vec<&'static str> {
        let vocab = vocabulary();
        let mut all: Vec<(&SkillId, &Evidence)> = self.evidence.iter().collect();
        all.sort_by(|a, b| {
            b.1.strength
                .total_cmp(&a.1.strength)
                .then(a.1.place.cmp(&b.1.place))
                .then(a.0.cmp(b.0))
        });
        all.into_iter()
            .take(n)
            .map(|(id, _)| vocab.skill(*id).name.as_str())
            .collect()
    }
}

fn recency(end: &str, current: bool, today: Month) -> f32 {
    let end = if current {
        Some(today)
    } else {
        Month::parse(end)
    };
    let Some(end) = end else {
        return UNKNOWN_RECENCY;
    };
    let years_ago = (today.index() - end.index()).max(0) as f32 / 12.0;
    (1.0 - RECENCY_DECAY * (years_ago - RECENCY_GRACE_YEARS).max(0.0)).clamp(RECENCY_FLOOR, 1.0)
}

fn is_internship(title: &str) -> bool {
    let t = title.to_lowercase();
    [
        "intern",
        "co-op",
        "coop",
        "research assistant",
        "teaching assistant",
        "trainee",
        "apprentice",
    ]
    .iter()
    .any(|w| t.contains(w))
}

/// Months covered by experience entries, merged, as years. Internship months
/// not also covered by a full role count half.
fn years_shown(doc: &ResumeDocument, today: Month) -> f32 {
    let mut full: HashSet<i32> = HashSet::new();
    let mut intern: HashSet<i32> = HashSet::new();
    for e in &doc.experience {
        let Some(start) = Month::parse(&e.start_date) else {
            continue;
        };
        let end = if e.current == Some(true) {
            today
        } else {
            Month::parse(&e.end_date).unwrap_or(start)
        };
        let set = if is_internship(&e.title) {
            &mut intern
        } else {
            &mut full
        };
        for m in start.index()..=end.index().min(today.index()) {
            set.insert(m);
        }
    }
    let extra = intern.difference(&full).count();
    (full.len() as f32 + 0.5 * extra as f32) / 12.0
}

#[cfg(test)]
mod tests {
    use super::*;

    const TODAY: Month = Month {
        year: 2026,
        month: 11,
    };

    const RESUME: &str = "Jane Doe
jane@example.com
EXPERIENCE
Software Engineer Intern Jun 2025 – Aug 2025
Acme Payments, Boston, MA
• Built payment services in Go handling 2M requests a day at low latency
• Added Kafka consumers for settlement events
Data Analyst Jan 2020 – Dec 2020
OldCo, Boston, MA
• Wrote SQL reports in Tableau
PROJECTS
Ledger — a double-entry ledger in Rust with PostgreSQL
SKILLS
Languages: Python, Go, Java, Rust
Tools: Docker, Kubernetes, AWS
";

    fn profile() -> ResumeProfile {
        ResumeProfile::read(
            &ResumeInput {
                title: "Backend SWE",
                tags: &[],
                text: RESUME,
            },
            TODAY,
        )
    }

    fn strength(p: &ResumeProfile, name: &str) -> f32 {
        p.strength(vocabulary().lookup(name).unwrap())
    }

    #[test]
    fn evidence_depends_on_where_a_skill_is_shown() {
        let p = profile();
        let go = &p.evidence[&vocabulary().lookup("Go").unwrap()];
        assert_eq!(go.place, Place::Experience);
        // Shown in a bullet beats listed under Skills.
        assert!(strength(&p, "Go") > strength(&p, "Java"));
        // A project beats the skills list.
        assert!(strength(&p, "PostgreSQL") > strength(&p, "Docker"));
        // A bullet from six years ago counts less than a recent one.
        assert!(strength(&p, "Apache Kafka") > strength(&p, "Tableau"));
        assert_eq!(strength(&p, "React"), 0.0);
    }

    #[test]
    fn lines_families_and_years() {
        let p = profile();
        assert!(p.lines.iter().any(|l| l.text.contains("settlement events")));
        assert!(
            p.lines
                .iter()
                .any(|l| l.text.contains("double-entry ledger"))
        );
        assert_eq!(p.focus()[0], "backend");
        // A year as an analyst plus three intern months at half.
        assert!((p.years - (12.0 + 1.5) / 12.0).abs() < 0.01, "{}", p.years);
        assert_eq!(p.top_skills(1), ["Go"]);
    }

    #[test]
    fn months_and_recency() {
        assert_eq!(
            Month::parse("2024-06"),
            Some(Month {
                year: 2024,
                month: 6
            })
        );
        assert_eq!(
            Month::parse("2024"),
            Some(Month {
                year: 2024,
                month: 1
            })
        );
        assert_eq!(Month::parse("June"), None);
        assert_eq!(recency("", true, TODAY), 1.0);
        assert_eq!(recency("2026-01", false, TODAY), 1.0);
        assert_eq!(recency("2010-01", false, TODAY), RECENCY_FLOOR);
        assert_eq!(recency("", false, TODAY), UNKNOWN_RECENCY);
    }

    #[test]
    fn falls_back_to_parsed_fields() {
        let parsed = crate::parser::parse_resume(RESUME);
        let p = ResumeProfile::from_parsed("Backend SWE", &[], &parsed, TODAY);
        assert!(strength(&p, "Go") > 0.9);
        // Projects aren't in the parsed fields.
        assert_eq!(strength(&p, "PostgreSQL"), 0.0);
    }
}
