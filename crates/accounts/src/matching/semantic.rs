//! Meaning, not just words: a resume and a job compared by their text
//! embeddings, 1,024 numbers each: Cloudflare Workers AI's `@cf/baai/bge-m3`
//! when the server has a Cloudflare token, else Gemini's
//! `gemini-embedding-2`.
//!
//! - A job is embedded as a *document* (its title and requirement lines) and
//!   a resume as a *search query* (its text, contact details removed), so
//!   "which jobs fit this resume" is a plain nearest-neighbour search. The
//!   same pair of vectors gives the match card's semantic part.
//! - Job vectors are public data and live in Postgres with pgvector
//!   (`job_embeddings`, scanned directly: migration 030 dropped the unused
//!   HNSW index), which does the nearest-neighbour
//!   search. Resume vectors are personal: they're stored encrypted with the
//!   resume ([`Stored`]) and only ever sent to Postgres as a query.
//!
//! Nothing here does HTTP or SQL: [`crate::cloudflare::CloudflareClient`]
//! and [`crate::gemini::GeminiClient::embed`] ask; the API crate stores and
//! searches.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::job::JobProfile;

pub const DEFAULT_MODEL: &str = "gemini-embedding-2";
/// Vector size: bge-m3's, and what Gemini is asked for;
/// `job_embeddings.embedding` is `vector(1024)` (migration 021).
pub const DIMS: usize = 1024;
/// The model takes 8,192 tokens; about four characters each, with room.
const MAX_JOB_CHARS: usize = 6_000;
const MAX_RESUME_CHARS: usize = 10_000;
/// Below this many requirement lines the description is embedded as well.
const FEW_UNITS: usize = 4;

/// Which side of the search a text is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    /// A job posting: what's searched.
    Job,
    /// A resume: what's searched with.
    Resume,
}

/// The text to embed for a job: its title, then its requirement and duty
/// lines (what the job is about, without benefits or legal boilerplate);
/// the description itself when those are few.
pub fn job_text(job: &JobProfile, description: &str) -> String {
    let mut text = job.title.trim().to_owned();
    for unit in &job.units {
        text.push('\n');
        text.push_str(unit.text.trim());
    }
    if job.units.len() < FEW_UNITS && !description.trim().is_empty() {
        text.push('\n');
        text.push_str(description.trim());
    }
    crate::truncate_chars(&text, MAX_JOB_CHARS).to_owned()
}

/// The text to embed for a resume, already redacted by the caller
/// ([`crate::drafting::redact`]).
pub fn resume_text(redacted: &str) -> String {
    crate::truncate_chars(redacted.trim(), MAX_RESUME_CHARS).to_owned()
}

/// `gemini-embedding-001` (and the older `text-embedding-*`) take the task
/// as a `taskType` field; later models take it written into the text.
pub fn uses_task_type(model: &str) -> bool {
    model == "gemini-embedding-001" || model.starts_with("text-embedding")
}

/// Workers AI models (`@cf/…`, bge-m3) take plain text on both sides.
pub fn is_workers_ai(model: &str) -> bool {
    model.starts_with("@cf/")
}

/// What to send for one text: the text (with the task written in for newer
/// Gemini models, plain for Workers AI) and the `taskType` for older ones.
pub fn request_text(
    model: &str,
    side: Side,
    title: &str,
    text: &str,
) -> (String, Option<&'static str>) {
    if uses_task_type(model) {
        let task = match side {
            Side::Job => "RETRIEVAL_DOCUMENT",
            Side::Resume => "RETRIEVAL_QUERY",
        };
        return (text.to_owned(), Some(task));
    }
    if is_workers_ai(model) {
        return (text.to_owned(), None);
    }
    let title = crate::clean_line(title);
    let title = if title.is_empty() {
        "none".to_owned()
    } else {
        title
    };
    let text = match side {
        Side::Job => format!("title: {title} | text: {text}"),
        Side::Resume => format!("task: search result | query: {text}"),
    };
    (text, None)
}

/// Scaled to length 1 (a zero vector stays zero), so a dot product is the
/// cosine and pgvector's `<=>` agrees with [`cosine`].
pub fn normalize(v: &mut [f32]) {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if n > 0.0 {
        v.iter_mut().for_each(|x| *x /= n);
    }
}

/// Cosine similarity, 0 for vectors of different sizes or a zero vector.
pub fn cosine(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let (mut dot, mut na, mut nb) = (0.0f32, 0.0f32, 0.0f32);
    for (x, y) in a.iter().zip(b) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    if na == 0.0 || nb == 0.0 {
        return 0.0;
    }
    (dot / (na.sqrt() * nb.sqrt())).clamp(-1.0, 1.0)
}

/// pgvector's text form, `[0.1,-0.2,…]`, to bind as `$1::vector`.
pub fn literal(v: &[f32]) -> String {
    let mut s = String::with_capacity(v.len() * 10 + 2);
    s.push('[');
    for (i, x) in v.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        // Finite always: a NaN would make Postgres refuse the whole vector.
        let x = if x.is_finite() { *x } else { 0.0 };
        s.push_str(&format!("{x}"));
    }
    s.push(']');
    s
}

/// Reads pgvector's text form back; `None` if it isn't one.
pub fn parse_literal(s: &str) -> Option<Vec<f32>> {
    let inner = s.trim().strip_prefix('[')?.strip_suffix(']')?;
    if inner.trim().is_empty() {
        return Some(Vec::new());
    }
    inner.split(',').map(|x| x.trim().parse().ok()).collect()
}

/// What the text and model were, so a changed resume (or model) is embedded
/// again. Hex SHA-256 of `model`, a newline and `text`.
pub fn fingerprint(model: &str, text: &str) -> String {
    let mut h = Sha256::new();
    h.update(model.as_bytes());
    h.update(b"\n");
    h.update(text.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// A resume's vector as stored (encrypted) in `resumes.embedding`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Stored {
    pub model: String,
    /// [`fingerprint`] of the text embedded.
    pub key: String,
    pub vector: Vec<f32>,
}

impl Stored {
    /// Still the vector for this text and model.
    pub fn fits(&self, model: &str, key: &str) -> bool {
        self.model == model && self.key == key && self.vector.len() == DIMS
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::matching::job::JobInput;

    #[test]
    fn job_text_is_the_title_and_requirements() {
        let desc = "About us We sell things. Requirements Experience building distributed systems in Go. Experience with PostgreSQL and Redis. Experience operating Kubernetes. What you'll do Own payment APIs used by millions. Benefits Free lunch.";
        let job = JobProfile::read(&JobInput {
            title: "Backend Engineer",
            description: desc,
            role_type: "SWE",
        });
        let text = job_text(&job, desc);
        assert!(text.starts_with("Backend Engineer\n"), "{text}");
        assert!(text.contains("distributed systems"), "{text}");
        let bare = JobProfile::read(&JobInput {
            title: "Backend Engineer",
            description: "",
            role_type: "SWE",
        });
        assert_eq!(job_text(&bare, ""), "Backend Engineer");
        let long = "word ".repeat(5_000);
        assert!(job_text(&bare, &long).chars().count() <= MAX_JOB_CHARS);
    }

    #[test]
    fn the_task_goes_where_the_model_wants_it() {
        let (t, task) = request_text("gemini-embedding-2", Side::Job, "SWE", "Go, Kafka");
        assert_eq!((t.as_str(), task), ("title: SWE | text: Go, Kafka", None));
        let (t, _) = request_text("gemini-embedding-2", Side::Resume, "", "Built Go services");
        assert_eq!(t, "task: search result | query: Built Go services");
        let (t, _) = request_text("gemini-embedding-2", Side::Job, " ", "x");
        assert_eq!(t, "title: none | text: x");
        let (t, task) = request_text("gemini-embedding-001", Side::Resume, "", "x");
        assert_eq!((t.as_str(), task), ("x", Some("RETRIEVAL_QUERY")));
        let (t, task) = request_text(
            "@cf/baai/bge-m3",
            Side::Job,
            "SWE",
            "SWE
Go, Kafka",
        );
        assert_eq!(
            (t.as_str(), task),
            (
                "SWE
Go, Kafka",
                None
            )
        );
    }

    #[test]
    fn cosine_and_normalize() {
        let mut a = vec![3.0, 4.0];
        normalize(&mut a);
        assert!((a[0] - 0.6).abs() < 1e-6 && (a[1] - 0.8).abs() < 1e-6);
        assert!((cosine(&a, &[6.0, 8.0]) - 1.0).abs() < 1e-6);
        assert!(cosine(&[1.0, 0.0], &[0.0, 1.0]).abs() < 1e-6);
        assert_eq!(cosine(&[1.0], &[1.0, 2.0]), 0.0);
        assert_eq!(cosine(&[0.0, 0.0], &[1.0, 2.0]), 0.0);
        let mut zero = vec![0.0, 0.0];
        normalize(&mut zero);
        assert_eq!(zero, [0.0, 0.0]);
    }

    #[test]
    fn pgvector_text_round_trips() {
        let v = vec![0.25, -1.5, 3.0];
        assert_eq!(literal(&v), "[0.25,-1.5,3]");
        assert_eq!(parse_literal(&literal(&v)).unwrap(), v);
        assert_eq!(parse_literal(" [1, 2] "), Some(vec![1.0, 2.0]));
        assert_eq!(literal(&[f32::NAN]), "[0]");
        assert!(parse_literal("1,2").is_none() && parse_literal("[a]").is_none());
    }

    #[test]
    fn a_changed_text_or_model_is_embedded_again() {
        let key = fingerprint("gemini-embedding-2", "resume");
        assert_eq!(key.len(), 64);
        let s = Stored {
            model: "gemini-embedding-2".into(),
            key: key.clone(),
            vector: vec![0.0; DIMS],
        };
        assert!(s.fits("gemini-embedding-2", &key));
        assert!(!s.fits(
            "gemini-embedding-2",
            &fingerprint("gemini-embedding-2", "new")
        ));
        assert!(!s.fits("gemini-embedding-001", &key));
        assert_ne!(key, fingerprint("gemini-embedding-001", "resume"));
    }
}
