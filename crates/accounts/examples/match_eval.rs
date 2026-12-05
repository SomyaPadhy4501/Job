//! Checks the resume scorer against your own judgement, and shows what each
//! of its four parts adds.
//!
//! ```text
//! cargo run -p accounts --example match_eval -- [DIR] [--today YYYY-MM] [--verbose]
//! ```
//!
//! `DIR` (default `eval`, git-ignored because it holds your real resumes):
//!
//! - `resumes/NAME.pdf` (or `.docx`, `.txt`): one file per resume. `NAME` is
//!   its title, as on the Resumes page.
//! - `jobs/JOB.txt`: one posting per file. Line 1 is the job title; an
//!   optional line 2 `role: MLE` gives the board's role type; the rest is the
//!   description, pasted as is.
//! - `labels.txt`: your ranking per job, best first, one job per line:
//!   `JOB: Backend SWE > Platform > General`. `#` starts a comment. Resumes you
//!   leave out of a line are ignored for that job.
//!
//! Prints each job's ranking, then top-1 agreement (the scorer's best is your
//! best), pairwise agreement and NDCG@3, for the default weights and with each
//! part switched off.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::{env, fs, process};

use accounts::matching::job::{JobInput, JobProfile};
use accounts::matching::resume::{Month, ResumeInput, ResumeProfile};
use accounts::matching::score::{Candidate, Corpus, MatchResult, Weights, score};
use accounts::parser::extract_text;
use accounts::upload::FileKind;
use uuid::Uuid;

struct Resume {
    name: String,
    id: Uuid,
    profile: Option<ResumeProfile>,
}

struct Job {
    name: String,
    profile: JobProfile,
}

fn main() {
    let mut dir = PathBuf::from("eval");
    let mut today = None;
    let mut verbose = false;
    let mut args = env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--today" => {
                let v = args.next().unwrap_or_default();
                today = Some(Month::parse(&v).unwrap_or_else(|| fail(&format!("bad --today {v}"))));
            }
            "--verbose" | "-v" => verbose = true,
            "-h" | "--help" => {
                eprintln!("usage: match_eval [DIR] [--today YYYY-MM] [--verbose]");
                return;
            }
            _ => dir = PathBuf::from(a),
        }
    }
    let today = today.unwrap_or_else(|| {
        let now = time::OffsetDateTime::now_utc();
        Month {
            year: now.year(),
            month: u8::from(now.month()).into(),
        }
    });

    let resumes = read_resumes(&dir.join("resumes"), today);
    let jobs = read_jobs(&dir.join("jobs"));
    let labels = read_labels(&dir.join("labels.txt"), &resumes, &jobs);
    let corpus = Corpus::from_jobs(jobs.iter().map(|j| &j.profile));
    println!(
        "{} resumes, {} jobs, {} labelled\n",
        resumes.len(),
        jobs.len(),
        labels.len()
    );

    let base = Weights::default();
    let run = |w: &Weights| -> Vec<(String, MatchResult)> {
        jobs.iter()
            .map(|j| {
                let cands: Vec<Candidate<'_>> = resumes
                    .iter()
                    .map(|r| Candidate {
                        id: r.id,
                        title: &r.name,
                        is_default: false,
                        profile: r.profile.as_ref(),
                    })
                    .collect();
                (j.name.clone(), score(&j.profile, &cands, &corpus, &[], w))
            })
            .collect()
    };

    let results = run(&base);
    for (job, result) in &results {
        let theirs = labels.get(job).map(|l| l.join(" > ")).unwrap_or_default();
        println!(
            "{job}{}",
            if theirs.is_empty() {
                String::new()
            } else {
                format!("   (you: {theirs})")
            }
        );
        for r in &result.resumes {
            let p = r.parts;
            let f = |v: Option<f32>| v.map_or("  – ".to_owned(), |v| format!("{:.2}", v));
            println!(
                "  {:>3} {:<28} skills {} bullets {} role {} focus {}",
                r.score,
                truncate(&r.title, 28),
                f(p.skills),
                f(p.bullets),
                f(p.role),
                f(p.focus)
            );
            if verbose {
                let m: Vec<&str> = r.matched.iter().map(|m| m.skill.as_str()).collect();
                let x: Vec<&str> = r.missing.iter().map(|m| m.skill.as_str()).collect();
                println!("      matched: {}", m.join(", "));
                println!("      missing: {}", x.join(", "));
                for pair in &r.pairs {
                    println!(
                        "      {:.2}  {}  ⇄  {}",
                        pair.similarity, pair.requirement, pair.line
                    );
                }
            }
        }
        if let Some(pick) = &result.pick {
            println!(
                "  pick: {:?}, margin {}{}",
                pick.confidence,
                pick.margin,
                if pick.weak { ", weak" } else { "" }
            );
        }
        println!();
    }

    if labels.is_empty() {
        println!("No labels.txt entries yet: add your ranking per job to get agreement numbers.");
        return;
    }
    let report = |name: &str, w: &Weights| {
        let m = metrics(&run(w), &labels, &resumes);
        println!(
            "{name:<16} top-1 {:>5.1}%   pairs {:>5.1}%   NDCG@3 {:.3}",
            m.0 * 100.0,
            m.1 * 100.0,
            m.2
        );
    };
    report("default", &base);
    report(
        "no skills",
        &Weights {
            skills: 0.0,
            ..base.clone()
        },
    );
    report(
        "no bullets",
        &Weights {
            bullets: 0.0,
            ..base.clone()
        },
    );
    report(
        "no role",
        &Weights {
            role: 0.0,
            ..base.clone()
        },
    );
    report(
        "no focus",
        &Weights {
            focus: 0.0,
            ..base.clone()
        },
    );
}

/// (top-1 agreement, pairwise agreement, mean NDCG@3) over labelled jobs.
fn metrics(
    results: &[(String, MatchResult)],
    labels: &HashMap<String, Vec<String>>,
    resumes: &[Resume],
) -> (f32, f32, f32) {
    let id_of = |name: &str| resumes.iter().find(|r| r.name == name).map(|r| r.id);
    let (mut top, mut pairs_ok, mut pairs, mut ndcg, mut n) = (0, 0, 0, 0.0, 0);
    for (job, result) in results {
        let Some(label) = labels.get(job) else {
            continue;
        };
        let ids: Vec<Uuid> = label.iter().filter_map(|l| id_of(l)).collect();
        if ids.len() < 2 {
            continue;
        }
        n += 1;
        // The scorer's order, restricted to the labelled resumes.
        let ours: Vec<Uuid> = result
            .resumes
            .iter()
            .map(|r| r.id)
            .filter(|id| ids.contains(id))
            .collect();
        if ours.first() == ids.first() {
            top += 1;
        }
        let pos =
            |id: &Uuid, list: &[Uuid]| list.iter().position(|x| x == id).unwrap_or(usize::MAX);
        for i in 0..ids.len() {
            for j in i + 1..ids.len() {
                pairs += 1;
                if pos(&ids[i], &ours) < pos(&ids[j], &ours) {
                    pairs_ok += 1;
                }
            }
        }
        let rel = |id: &Uuid| (ids.len() - pos(id, &ids)) as f32;
        let dcg = |list: &[Uuid]| -> f32 {
            list.iter()
                .take(3)
                .enumerate()
                .map(|(i, id)| (2f32.powf(rel(id)) - 1.0) / ((i + 2) as f32).log2())
                .sum()
        };
        ndcg += dcg(&ours) / dcg(&ids);
    }
    if n == 0 {
        return (0.0, 0.0, 0.0);
    }
    (
        top as f32 / n as f32,
        pairs_ok as f32 / pairs.max(1) as f32,
        ndcg / n as f32,
    )
}

fn read_resumes(dir: &Path, today: Month) -> Vec<Resume> {
    let mut out = Vec::new();
    for path in sorted_files(dir) {
        let name = stem(&path);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        let text = match ext.as_str() {
            "txt" => fs::read_to_string(&path).ok(),
            "pdf" | "docx" => {
                let kind = if ext == "pdf" {
                    FileKind::Pdf
                } else {
                    FileKind::Docx
                };
                let bytes =
                    fs::read(&path).unwrap_or_else(|e| fail(&format!("{}: {e}", path.display())));
                match extract_text(kind, &bytes) {
                    Ok(t) => Some(t),
                    Err(e) => {
                        eprintln!("{name}: can't read ({e}); scored as unreadable");
                        None
                    }
                }
            }
            _ => continue,
        };
        let profile = text.map(|t| {
            ResumeProfile::read(
                &ResumeInput {
                    title: &name,
                    tags: &[],
                    text: &t,
                },
                today,
            )
        });
        out.push(Resume {
            name,
            id: Uuid::new_v4(),
            profile,
        });
    }
    if out.is_empty() {
        fail(&format!("no resumes in {}", dir.display()));
    }
    out
}

fn read_jobs(dir: &Path) -> Vec<Job> {
    let mut out = Vec::new();
    for path in sorted_files(dir) {
        if path.extension().and_then(|e| e.to_str()) != Some("txt") {
            continue;
        }
        let text =
            fs::read_to_string(&path).unwrap_or_else(|e| fail(&format!("{}: {e}", path.display())));
        let mut lines = text.lines();
        let title = lines.next().unwrap_or("").trim().to_owned();
        let mut rest: Vec<&str> = lines.collect();
        let mut role = String::new();
        if let Some(r) = rest.first().and_then(|l| l.trim().strip_prefix("role:")) {
            role = r.trim().to_owned();
            rest.remove(0);
        }
        let description = rest.join("\n");
        out.push(Job {
            name: stem(&path),
            profile: JobProfile::read(&JobInput {
                title: &title,
                description: &description,
                role_type: &role,
            }),
        });
    }
    if out.is_empty() {
        fail(&format!("no jobs/*.txt in {}", dir.display()));
    }
    out
}

fn read_labels(path: &Path, resumes: &[Resume], jobs: &[Job]) -> HashMap<String, Vec<String>> {
    let Ok(text) = fs::read_to_string(path) else {
        return HashMap::new();
    };
    let mut out = HashMap::new();
    for (n, line) in text.lines().enumerate() {
        let line = line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let Some((job, order)) = line.split_once(':') else {
            fail(&format!("labels.txt line {}: expected `JOB: A > B`", n + 1));
        };
        let job = job.trim().to_owned();
        if !jobs.iter().any(|j| j.name == job) {
            fail(&format!("labels.txt line {}: no jobs/{job}.txt", n + 1));
        }
        let order: Vec<String> = order.split('>').map(|s| s.trim().to_owned()).collect();
        for name in &order {
            if !resumes.iter().any(|r| &r.name == name) {
                fail(&format!(
                    "labels.txt line {}: no resume named {name:?}",
                    n + 1
                ));
            }
        }
        out.insert(job, order);
    }
    out
}

fn sorted_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .unwrap_or_else(|e| fail(&format!("{}: {e}", dir.display())))
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file())
        .collect();
    files.sort();
    files
}

fn stem(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_owned()
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_owned()
    } else {
        format!("{}…", s.chars().take(n - 1).collect::<String>())
    }
}

fn fail(msg: &str) -> ! {
    eprintln!("match_eval: {msg}");
    process::exit(1)
}
