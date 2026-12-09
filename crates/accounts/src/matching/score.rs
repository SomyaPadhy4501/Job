//! Scores every resume for one job: up to five parts between 0 and 1, a
//! 0–100 score, the reasons, and which resume to use with how sure we are.
//!
//! - **Skills**: the job's skills, weighted by section and rarity, times how
//!   strongly the resume shows each (partial credit for a related skill).
//! - **Bullets**: how much the resume's lines talk about what the job's
//!   requirement lines do.
//! - **Role**: role-family fit.
//! - **Focus**: how much of what the resume shows is about this job; a
//!   tailored resume beats one that lists everything.
//! - **Semantic**: how close the resume's meaning is to the posting's, from
//!   Gemini embeddings ([`super::semantic`]), so "built payment services"
//!   meets "low latency transaction systems" with no word in common. Given
//!   by the caller ([`score_with`]); without it the other four decide, the
//!   same as before.
//!
//! A part the job gives nothing for (no description, no skills found) is left
//! out and the others share its weight.

use std::collections::HashMap;

use serde::Serialize;
use uuid::Uuid;

use super::job::{JobProfile, Section};
use super::resume::{Place, ResumeProfile};
use super::similar::cosine;
use super::skills::{SkillId, vocabulary};

/// How many current postings mention each skill, for rarity.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Corpus {
    docs: u32,
    df: HashMap<SkillId, u32>,
}

/// Below this many postings, every skill counts the same.
const MIN_CORPUS: u32 = 20;
/// A skill in this share of postings has rarity 1.
const REFERENCE_SHARE: f32 = 0.1;

impl Corpus {
    pub fn new(docs: u32, df: HashMap<SkillId, u32>) -> Corpus {
        Corpus { docs, df }
    }

    /// Counts from the jobs themselves.
    pub fn from_jobs<'a>(jobs: impl IntoIterator<Item = &'a JobProfile>) -> Corpus {
        let mut c = Corpus::default();
        for job in jobs {
            c.docs += 1;
            for s in &job.skills {
                *c.df.entry(s.skill).or_default() += 1;
            }
        }
        c
    }

    /// ln(1 + N/(1+df)), scaled so a skill in 10% of postings is 1, clipped
    /// to 0.4–2.5.
    pub fn idf(&self, skill: SkillId) -> f32 {
        if self.docs < MIN_CORPUS {
            return 1.0;
        }
        let n = self.docs as f32;
        let raw = |df: f32| (1.0 + n / (1.0 + df)).ln();
        let df = self.df.get(&skill).copied().unwrap_or(0) as f32;
        (raw(df) / raw(n * REFERENCE_SHARE)).clamp(0.4, 2.5)
    }
}

/// The score's tunable numbers. Starting values, to be tuned with the eval
/// harness (`examples/match_eval.rs`).
#[derive(Debug, Clone, PartialEq)]
pub struct Weights {
    pub skills: f32,
    pub bullets: f32,
    pub role: f32,
    pub focus: f32,
    /// Embedding similarity (when the caller has it).
    pub semantic: f32,
    /// Credit for a related skill (same group), times its evidence.
    pub related: f32,
    /// Focus at or above this share counts fully.
    pub focus_full: f32,
    /// Bullet similarity mapped from `bullets_low..bullets_high` to 0..1.
    pub bullets_low: f32,
    pub bullets_high: f32,
    /// Embedding cosine mapped from `semantic_low..semantic_high` to 0..1:
    /// unrelated postings sit near the low end, the same job near the top.
    pub semantic_low: f32,
    pub semantic_high: f32,
}

impl Default for Weights {
    fn default() -> Self {
        Weights {
            skills: 0.40,
            bullets: 0.25,
            role: 0.20,
            focus: 0.15,
            // About 30% of the score when present; the four above keep
            // their old ratios to each other either way.
            semantic: 0.45,
            related: 0.4,
            focus_full: 0.4,
            bullets_low: 0.05,
            bullets_high: 0.40,
            semantic_low: 0.45,
            semantic_high: 0.80,
        }
    }
}

pub struct Candidate<'a> {
    pub id: Uuid,
    pub title: &'a str,
    pub is_default: bool,
    /// `None` when the resume's text couldn't be read (a scanned PDF).
    pub profile: Option<&'a ResumeProfile>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Parts {
    pub skills: Option<f32>,
    pub bullets: Option<f32>,
    pub role: Option<f32>,
    pub focus: Option<f32>,
    pub semantic: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Label {
    Strong,
    Good,
    Fair,
    Weak,
}

impl Label {
    fn of(score: u8) -> Label {
        match score {
            75.. => Label::Strong,
            60.. => Label::Good,
            45.. => Label::Fair,
            _ => Label::Weak,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Matched {
    pub skill: String,
    pub place: Place,
    pub section: Section,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Missing {
    pub skill: String,
    pub section: Section,
    /// Your other resumes that show it.
    pub on_resumes: Vec<Uuid>,
    /// It's in your profile's skills.
    pub in_profile: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pair {
    pub requirement: String,
    pub line: String,
    pub similarity: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeScore {
    pub id: Uuid,
    pub title: String,
    pub readable: bool,
    pub score: u8,
    pub label: Label,
    pub parts: Parts,
    pub matched: Vec<Matched>,
    pub missing: Vec<Missing>,
    pub pairs: Vec<Pair>,
    pub years: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Confidence {
    /// The user has one readable resume.
    Only,
    Clear,
    Likely,
    TossUp,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub resume_id: Uuid,
    pub confidence: Confidence,
    /// Points ahead of the second-best resume.
    pub margin: u8,
    /// Even the best resume is a weak match.
    pub weak: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchResult {
    /// The posting has no description: scored on its title only.
    pub title_only: bool,
    /// The skills the job asks for, heaviest first.
    pub job_skills: Vec<String>,
    /// Best first; unreadable resumes last.
    pub resumes: Vec<ResumeScore>,
    pub pick: Option<Pick>,
}

const CLEAR_MARGIN: u8 = 8;
const LIKELY_MARGIN: u8 = 3;
const WEAK_SCORE: u8 = 45;
const MAX_MATCHED: usize = 8;
const MAX_MISSING: usize = 5;
const MAX_PAIRS: usize = 3;
const MIN_PAIR: f32 = 0.2;
const MAX_JOB_SKILLS: usize = 12;
const MAX_QUOTE: usize = 160;
const FOCUS_PRIOR: f32 = 1.0;

/// Scores `candidates` for `job`. `profile_skills` are the skills in the
/// user's profile, for "you have it but this resume doesn't show it".
pub fn score(
    job: &JobProfile,
    candidates: &[Candidate<'_>],
    corpus: &Corpus,
    profile_skills: &[String],
    w: &Weights,
) -> MatchResult {
    score_with(job, candidates, corpus, profile_skills, w, &HashMap::new())
}

/// [`score`] with each resume's embedding cosine to the job, by resume id
/// (from [`super::semantic::cosine`]). A resume missing from `semantic` is
/// scored without that part.
pub fn score_with(
    job: &JobProfile,
    candidates: &[Candidate<'_>],
    corpus: &Corpus,
    profile_skills: &[String],
    w: &Weights,
    semantic: &HashMap<Uuid, f32>,
) -> MatchResult {
    let vocab = vocabulary();
    let weights: Vec<(SkillId, f32, Section)> = job
        .skills
        .iter()
        .map(|s| (s.skill, s.weight * corpus.idf(s.skill), s.section))
        .collect();
    let known: Vec<SkillId> = profile_skills
        .iter()
        .flat_map(|s| vocab.skills_in(s))
        .collect();

    let mut scored: Vec<(usize, ResumeScore, bool)> = candidates
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let s = match c.profile {
                Some(p) => {
                    let sem = semantic.get(&c.id).copied();
                    score_one(job, c, p, candidates, &weights, &known, corpus, w, sem)
                }
                None => ResumeScore {
                    id: c.id,
                    title: c.title.to_owned(),
                    readable: false,
                    score: 0,
                    label: Label::Weak,
                    parts: Parts {
                        skills: None,
                        bullets: None,
                        role: None,
                        focus: None,
                        semantic: None,
                    },
                    matched: Vec::new(),
                    missing: Vec::new(),
                    pairs: Vec::new(),
                    years: 0.0,
                },
            };
            (i, s, c.is_default)
        })
        .collect();
    scored.sort_by(|a, b| {
        b.1.readable
            .cmp(&a.1.readable)
            .then(b.1.score.cmp(&a.1.score))
            .then(b.2.cmp(&a.2))
            .then(a.0.cmp(&b.0))
    });
    let resumes: Vec<ResumeScore> = scored.into_iter().map(|(_, s, _)| s).collect();

    let readable: Vec<&ResumeScore> = resumes.iter().filter(|r| r.readable).collect();
    let pick = readable.first().map(|best| {
        let (confidence, margin) = match readable.get(1) {
            None => (Confidence::Only, 0),
            Some(second) => {
                let margin = best.score - second.score;
                let c = if margin >= CLEAR_MARGIN {
                    Confidence::Clear
                } else if margin >= LIKELY_MARGIN {
                    Confidence::Likely
                } else {
                    Confidence::TossUp
                };
                (c, margin)
            }
        };
        Pick {
            resume_id: best.id,
            confidence,
            margin,
            weak: best.score < WEAK_SCORE,
        }
    });

    MatchResult {
        title_only: !job.has_description,
        job_skills: weights
            .iter()
            .filter(|(s, _, _)| !vocab.is_role_word(*s))
            .take(MAX_JOB_SKILLS)
            .map(|(s, _, _)| vocab.skill(*s).name.clone())
            .collect(),
        resumes,
        pick,
    }
}

#[allow(clippy::too_many_arguments)]
fn score_one(
    job: &JobProfile,
    me: &Candidate<'_>,
    p: &ResumeProfile,
    all: &[Candidate<'_>],
    weights: &[(SkillId, f32, Section)],
    known: &[SkillId],
    corpus: &Corpus,
    w: &Weights,
    semantic: Option<f32>,
) -> ResumeScore {
    let vocab = vocabulary();

    // Skills, with partial credit from a related skill.
    let credit = |skill: SkillId| -> f32 {
        let direct = p.strength(skill);
        let related = vocab
            .siblings(skill)
            .map(|s| p.strength(s))
            .fold(0.0, f32::max);
        direct.max(w.related * related)
    };
    let total: f32 = weights.iter().map(|(_, wt, _)| wt).sum();
    let skills = (total > 0.0).then(|| {
        weights
            .iter()
            .map(|(s, wt, _)| wt * credit(*s))
            .sum::<f32>()
            / total
    });

    // Focus: the share of the resume's evidence that this job asks for.
    let focus = (!weights.is_empty()).then(|| {
        let mass = |e: &super::resume::Evidence, s: &SkillId| e.strength * corpus.idf(*s);
        let relevant: f32 = p
            .evidence
            .iter()
            .filter(|(s, _)| job.weight_of(**s).is_some())
            .map(|(s, e)| mass(e, s))
            .sum();
        let all: f32 = p.evidence.iter().map(|(s, e)| mass(e, s)).sum::<f32>() + FOCUS_PRIOR;
        (relevant / all / w.focus_full).min(1.0)
    });

    let role = (!job.families.is_empty() && !p.families.is_empty())
        .then(|| job.families.cosine(&p.families));

    // Bullets: each requirement's best line; the better-covered half counts.
    let mut best: Vec<(f32, usize, usize)> = job
        .units
        .iter()
        .enumerate()
        .filter_map(|(u, unit)| {
            p.lines
                .iter()
                .enumerate()
                .map(|(l, line)| (cosine(&unit.bag, &line.bag), u, l))
                .max_by(|a, b| a.0.total_cmp(&b.0))
        })
        .collect();
    best.sort_by(|a, b| b.0.total_cmp(&a.0));
    let bullets = (!best.is_empty()).then(|| {
        let k = (best.len() / 2).clamp(3, 10).min(best.len());
        let mean = best[..k].iter().map(|b| b.0).sum::<f32>() / k as f32;
        ((mean - w.bullets_low) / (w.bullets_high - w.bullets_low)).clamp(0.0, 1.0)
    });

    let semantic = semantic
        .map(|cos| ((cos - w.semantic_low) / (w.semantic_high - w.semantic_low)).clamp(0.0, 1.0));
    let parts = Parts {
        skills,
        bullets,
        role,
        focus,
        semantic,
    };
    let (sum, weight) = [
        (parts.skills, w.skills),
        (parts.bullets, w.bullets),
        (parts.role, w.role),
        (parts.focus, w.focus),
        (parts.semantic, w.semantic),
    ]
    .iter()
    .filter_map(|(part, wt)| part.map(|v| (v * wt, *wt)))
    .fold((0.0, 0.0), |(s, t), (v, wt)| (s + v, t + wt));
    let score = if weight > 0.0 {
        (100.0 * sum / weight).round().clamp(0.0, 100.0) as u8
    } else {
        0
    };

    let mut matched: Vec<(f32, Matched)> = weights
        .iter()
        .filter_map(|(s, wt, section)| {
            p.evidence.get(s).map(|e| {
                (
                    wt * e.strength,
                    Matched {
                        skill: vocab.skill(*s).name.clone(),
                        place: e.place,
                        section: *section,
                    },
                )
            })
        })
        .collect();
    matched.sort_by(|a, b| b.0.total_cmp(&a.0));

    let missing: Vec<Missing> = weights
        .iter()
        .filter(|(s, _, section)| {
            section.is_core() && p.strength(*s) == 0.0 && !vocab.is_role_word(*s)
        })
        .take(MAX_MISSING)
        .map(|(s, _, section)| Missing {
            skill: vocab.skill(*s).name.clone(),
            section: *section,
            on_resumes: all
                .iter()
                .filter(|c| c.id != me.id && c.profile.is_some_and(|o| o.strength(*s) > 0.0))
                .map(|c| c.id)
                .collect(),
            in_profile: known.contains(s),
        })
        .collect();

    let pairs = best
        .iter()
        .filter(|b| b.0 >= MIN_PAIR)
        .take(MAX_PAIRS)
        .map(|(sim, u, l)| Pair {
            requirement: crate::truncate_chars(&job.units[*u].text, MAX_QUOTE).to_owned(),
            line: crate::truncate_chars(&p.lines[*l].text, MAX_QUOTE).to_owned(),
            similarity: (sim * 100.0).round() / 100.0,
        })
        .collect();

    ResumeScore {
        id: me.id,
        title: me.title.to_owned(),
        readable: true,
        score,
        label: Label::of(score),
        parts,
        matched: matched
            .into_iter()
            .take(MAX_MATCHED)
            .map(|(_, m)| m)
            .collect(),
        missing,
        pairs,
        years: (p.years * 10.0).round() / 10.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::matching::job::JobInput;
    use crate::matching::resume::{Month, ResumeInput};

    const TODAY: Month = Month {
        year: 2026,
        month: 11,
    };

    const BACKEND_JOB: &str = "About the role Join the payments team. What you'll do Design and operate low latency payment services in Go on Kubernetes. Own APIs used by millions of merchants. Minimum Qualifications Experience building distributed systems in Go, Java or Python. Experience with PostgreSQL and Redis. Preferred Qualifications Experience with Kafka. Benefits Health insurance and a learning stipend.";

    const ML_JOB: &str = "What you'll do Train and evaluate deep learning models for ranking and recommendation. Requirements Experience with PyTorch and Python. Familiarity with model serving and feature engineering. Nice to have Experience with Spark.";

    const BACKEND_RESUME: &str = "Jane Doe
EXPERIENCE
Software Engineer Intern Jun 2025 – Aug 2025
Acme Payments, Boston, MA
• Built payment services in Go handling 2M requests a day at low latency
• Designed REST APIs for merchants backed by PostgreSQL and Redis
• Added Kafka consumers for settlement events
PROJECTS
Raft KV — a distributed key-value store in Go
SKILLS
Languages: Go, Python, Java
Tools: Docker, Kubernetes, AWS
";

    const ML_RESUME: &str = "Jane Doe
EXPERIENCE
Machine Learning Intern Jun 2025 – Aug 2025
Acme Payments, Boston, MA
• Trained PyTorch ranking models for merchant recommendations
• Built feature engineering pipelines in Python and Spark
PROJECTS
Recommender — deep learning recommendation model served with FastAPI
SKILLS
Languages: Python, SQL, Go
ML: PyTorch, scikit-learn, Pandas, NumPy
";

    const GENERAL_RESUME: &str = "Jane Doe
EXPERIENCE
Software Engineer Intern Jun 2025 – Aug 2025
Acme Payments, Boston, MA
• Worked on internal tools for the support team
SKILLS
Languages: Python, Java, JavaScript, Go, C++, Rust, Ruby, PHP
Tools: React, Angular, Docker, Kubernetes, AWS, PyTorch, PostgreSQL, Redis, Kafka, Spark
";

    fn read(title: &str, text: &str) -> ResumeProfile {
        ResumeProfile::read(
            &ResumeInput {
                title,
                tags: &[],
                text,
            },
            TODAY,
        )
    }

    struct Fixture {
        ids: [Uuid; 3],
        profiles: [ResumeProfile; 3],
    }

    fn fixture() -> Fixture {
        Fixture {
            ids: [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()],
            profiles: [
                read("Backend SWE", BACKEND_RESUME),
                read("ML Engineer", ML_RESUME),
                read("General SWE", GENERAL_RESUME),
            ],
        }
    }

    fn run(f: &Fixture, title: &str, desc: &str, role: &str) -> MatchResult {
        let job = JobProfile::read(&JobInput {
            title,
            description: desc,
            role_type: role,
        });
        let titles = ["Backend SWE", "ML Engineer", "General SWE"];
        let cands: Vec<Candidate<'_>> = (0..3)
            .map(|i| Candidate {
                id: f.ids[i],
                title: titles[i],
                is_default: i == 2,
                profile: Some(&f.profiles[i]),
            })
            .collect();
        score(&job, &cands, &Corpus::default(), &[], &Weights::default())
    }

    #[test]
    fn the_tailored_resume_wins_each_job() {
        let f = fixture();
        let backend = run(&f, "Backend Engineer, Payments", BACKEND_JOB, "SWE");
        assert_eq!(backend.resumes[0].id, f.ids[0], "{backend:#?}");
        let ml = run(&f, "Machine Learning Engineer", ML_JOB, "MLE");
        assert_eq!(ml.resumes[0].id, f.ids[1], "{ml:#?}");
        // The list-everything resume loses on focus.
        let general = backend.resumes.iter().find(|r| r.id == f.ids[2]).unwrap();
        assert!(general.parts.focus < backend.resumes[0].parts.focus);
    }

    #[test]
    fn reasons_and_pick() {
        let f = fixture();
        let r = run(&f, "Backend Engineer, Payments", BACKEND_JOB, "SWE");
        let best = &r.resumes[0];
        assert!(
            best.matched
                .iter()
                .any(|m| m.skill == "Go" && m.place == Place::Experience)
        );
        assert!(!best.pairs.is_empty(), "{best:#?}");
        let ml = r.resumes.iter().find(|x| x.id == f.ids[1]).unwrap();
        let pg = ml.missing.iter().find(|m| m.skill == "PostgreSQL");
        // The backend resume shows PostgreSQL; the ML one doesn't.
        assert!(
            pg.unwrap().on_resumes.contains(&f.ids[0]),
            "{:#?}",
            ml.missing
        );
        assert!(ml.missing.iter().all(|m| m.skill != "Backend development"));
        let pick = r.pick.unwrap();
        assert_eq!(pick.resume_id, f.ids[0]);
        assert_ne!(pick.confidence, Confidence::Only);
        assert!(!r.title_only);
        assert!(r.job_skills.contains(&"Go".to_owned()));
        assert!(!r.job_skills.contains(&"Backend development".to_owned()));
    }

    #[test]
    fn adding_a_required_skill_never_lowers_the_score() {
        let f = fixture();
        let before = run(&f, "Backend Engineer", BACKEND_JOB, "SWE");
        let with = format!("{ML_RESUME}Databases: PostgreSQL, Redis\n");
        let mut f2 = fixture();
        f2.ids = f.ids;
        f2.profiles[1] = read("ML Engineer", &with);
        let after = run(&f2, "Backend Engineer", BACKEND_JOB, "SWE");
        let get = |r: &MatchResult| r.resumes.iter().find(|x| x.id == f.ids[1]).unwrap().score;
        assert!(get(&after) > get(&before));
    }

    #[test]
    fn title_only_and_unreadable() {
        let f = fixture();
        let job = JobProfile::read(&JobInput {
            title: "Machine Learning Engineer",
            description: "",
            role_type: "MLE",
        });
        let cands = [
            Candidate {
                id: f.ids[0],
                title: "Backend SWE",
                is_default: true,
                profile: Some(&f.profiles[0]),
            },
            Candidate {
                id: f.ids[1],
                title: "ML Engineer",
                is_default: false,
                profile: Some(&f.profiles[1]),
            },
            Candidate {
                id: f.ids[2],
                title: "Scan",
                is_default: false,
                profile: None,
            },
        ];
        let r = score(&job, &cands, &Corpus::default(), &[], &Weights::default());
        assert!(r.title_only);
        assert_eq!(r.resumes[0].id, f.ids[1]);
        assert_eq!(r.resumes[2].id, f.ids[2]);
        assert!(!r.resumes[2].readable);
        assert!(r.resumes[0].parts.bullets.is_none());
    }

    #[test]
    fn one_resume_and_profile_skills() {
        let f = fixture();
        let job = JobProfile::read(&JobInput {
            title: "Backend Engineer",
            description: BACKEND_JOB,
            role_type: "SWE",
        });
        let cands = [Candidate {
            id: f.ids[1],
            title: "ML Engineer",
            is_default: true,
            profile: Some(&f.profiles[1]),
        }];
        let r = score(
            &job,
            &cands,
            &Corpus::default(),
            &["Redis".to_owned()],
            &Weights::default(),
        );
        assert_eq!(r.pick.unwrap().confidence, Confidence::Only);
        let redis = r.resumes[0]
            .missing
            .iter()
            .find(|m| m.skill == "Redis")
            .unwrap();
        assert!(redis.in_profile && redis.on_resumes.is_empty());
    }

    #[test]
    fn meaning_moves_the_pick_and_is_optional() {
        let f = fixture();
        let job = JobProfile::read(&JobInput {
            title: "Backend Engineer, Payments",
            description: BACKEND_JOB,
            role_type: "SWE",
        });
        let titles = ["Backend SWE", "ML Engineer", "General SWE"];
        let cands: Vec<Candidate<'_>> = (0..3)
            .map(|i| Candidate {
                id: f.ids[i],
                title: titles[i],
                is_default: i == 2,
                profile: Some(&f.profiles[i]),
            })
            .collect();
        let w = Weights::default();
        let plain = score(&job, &cands, &Corpus::default(), &[], &w);
        // No embeddings: the same as `score`.
        let none = score_with(&job, &cands, &Corpus::default(), &[], &w, &HashMap::new());
        assert_eq!(plain, none);
        assert!(plain.resumes.iter().all(|r| r.parts.semantic.is_none()));

        let close = HashMap::from([(f.ids[0], 0.85), (f.ids[1], 0.40), (f.ids[2], 0.55)]);
        let with = score_with(&job, &cands, &Corpus::default(), &[], &w, &close);
        let get = |r: &MatchResult, i: usize| {
            r.resumes
                .iter()
                .find(|x| x.id == f.ids[i])
                .cloned()
                .unwrap()
        };
        assert_eq!(get(&with, 0).parts.semantic, Some(1.0));
        assert_eq!(get(&with, 1).parts.semantic, Some(0.0));
        assert!(get(&with, 0).score >= get(&plain, 0).score);
        assert!(get(&with, 1).score < get(&plain, 1).score);
        assert_eq!(with.resumes[0].id, f.ids[0]);
    }

    #[test]
    fn rarity() {
        let mut df = HashMap::new();
        let v = vocabulary();
        let (git, cuda) = (v.lookup("Git").unwrap(), v.lookup("CUDA").unwrap());
        df.insert(git, 600);
        df.insert(cuda, 10);
        let c = Corpus::new(1000, df);
        assert!(c.idf(cuda) > 1.5 && c.idf(git) < 0.6);
        assert_eq!(Corpus::new(5, HashMap::new()).idf(git), 1.0);
    }
}
