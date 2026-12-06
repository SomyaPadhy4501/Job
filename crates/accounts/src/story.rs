//! "Your story": documents the user writes about themselves (or has ChatGPT
//! or Claude write from what it knows of them), so AI drafts can answer
//! "Why this role?" and "Tell us about a time…" with the user's own plans,
//! voice and true stories instead of the resume alone.
//!
//! - `user` (USER.md): background, what they're looking for, career plan.
//! - `soul` (SOUL.md): voice, values, motivation, phrases to avoid.
//! - `stories` (STORIES.md): true stories for behavioral questions, one per
//!   `##` heading.
//! - `notes` (NOTES.md): anything else (companies admired, interests).
//!
//! Stored encrypted (`Field::UserStory`), read only by the drafting server.
//! A request gets USER and SOUL, then the stories most related to the
//! questions asked, within a size budget (a free model's per-minute token
//! limit is small).

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::{clean_text, truncate_chars};

/// One document, in characters.
pub const MAX_DOC: usize = 12_000;
/// All four together, in characters.
pub const MAX_TOTAL: usize = 30_000;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Story {
    pub user: String,
    pub soul: String,
    pub stories: String,
    pub notes: String,
}

impl Story {
    /// The documents tidied (control characters out, at most one blank line
    /// in a row), or why they can't be saved.
    pub fn cleaned(&self) -> Result<Story, &'static str> {
        let doc = |s: &str| clean_text(&s.replace("\r\n", "\n"));
        let out = Story {
            user: doc(&self.user),
            soul: doc(&self.soul),
            stories: doc(&self.stories),
            notes: doc(&self.notes),
        };
        let sizes = [&out.user, &out.soul, &out.stories, &out.notes].map(|s| s.chars().count());
        if sizes.iter().any(|&n| n > MAX_DOC) {
            return Err("Each document can be at most 12,000 characters.");
        }
        if sizes.iter().sum::<usize>() > MAX_TOTAL {
            return Err("All four documents together can be at most 30,000 characters.");
        }
        Ok(out)
    }

    pub fn is_empty(&self) -> bool {
        [&self.user, &self.soul, &self.stories, &self.notes]
            .iter()
            .all(|s| s.trim().is_empty())
    }

    /// What one draft request gets, within `budget` characters: USER and
    /// SOUL (each capped), the stories that share the most words with the
    /// questions, then the notes in what's left.
    pub fn for_questions(&self, questions: &[&str], budget: usize) -> StoryView {
        let user = cap(&self.user, budget * 3 / 8);
        let soul = cap(&self.soul, budget / 5);
        let mut left = budget.saturating_sub(user.chars().count() + soul.chars().count());
        let notes_cap = left / 5;

        let asked: HashSet<String> = questions.iter().flat_map(|q| words(q)).collect();
        let mut scored: Vec<(usize, usize, String)> = sections(&self.stories)
            .into_iter()
            .enumerate()
            .map(|(i, s)| (words(&s).intersection(&asked).count(), i, s))
            .collect();
        // Most related first; ties keep the order the user wrote them in.
        scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        let mut stories = Vec::new();
        let story_room = left.saturating_sub(notes_cap);
        let mut used = 0;
        for (_, _, s) in scored {
            let n = s.chars().count();
            if used + n <= story_room {
                used += n;
                stories.push(s);
            }
        }
        left = left.saturating_sub(used);
        let notes = cap(&self.notes, left);
        StoryView {
            user,
            soul,
            stories,
            notes,
        }
    }
}

/// The part of a [`Story`] one request sees.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StoryView {
    pub user: String,
    pub soul: String,
    pub stories: Vec<String>,
    pub notes: String,
}

impl StoryView {
    pub fn is_empty(&self) -> bool {
        self.user.is_empty()
            && self.soul.is_empty()
            && self.stories.is_empty()
            && self.notes.is_empty()
    }

    /// All of it as one text (for checking a draft's facts against).
    pub fn all_text(&self) -> String {
        let mut parts = vec![self.user.as_str(), self.soul.as_str()];
        parts.extend(self.stories.iter().map(String::as_str));
        parts.push(&self.notes);
        parts.join("\n")
    }
}

/// Cut at a paragraph or line end when the text is longer than `max`.
fn cap(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let cut = truncate_chars(text, max);
    let end = cut
        .rfind('\n')
        .filter(|&i| i * 2 >= cut.len())
        .unwrap_or(cut.len());
    cut[..end].trim_end().to_owned()
}

/// A stories document split into stories: one per Markdown heading, or per
/// blank-line-separated block when it has no headings.
pub fn sections(doc: &str) -> Vec<String> {
    let doc = doc.trim();
    if doc.is_empty() {
        return Vec::new();
    }
    let has_headings = doc.lines().any(|l| l.trim_start().starts_with('#'));
    let mut out: Vec<String> = Vec::new();
    if has_headings {
        let mut current = String::new();
        for line in doc.lines() {
            if line.trim_start().starts_with('#') && !current.trim().is_empty() {
                out.push(current.trim().to_owned());
                current.clear();
            }
            current.push_str(line);
            current.push('\n');
        }
        if !current.trim().is_empty() {
            out.push(current.trim().to_owned());
        }
        // A lone top heading ("# STORIES.md") isn't a story.
        out.retain(|s| s.lines().count() > 1 || !s.starts_with('#'));
    } else {
        out = doc
            .split("\n\n")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
    }
    out
}

fn words(s: &str) -> HashSet<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() > 3)
        .map(str::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn story() -> Story {
        Story {
            user: "New grad in CS, looking for backend roles in Boston.".into(),
            soul: "Direct and warm. Avoid 'passionate'.".into(),
            stories: "# STORIES.md\n\n## Learning Rust quickly\nI learned Rust in two weeks to fix a memory leak.\n\n## A failure\nI shipped a bug to production; I added tests.\n\n## Teamwork\nI paired with a designer on onboarding.".into(),
            notes: "I admire Stripe's API design.".into(),
        }
    }

    #[test]
    fn cleaning_tidies_and_limits_size() {
        let s = Story {
            user: "a\r\n\r\n\r\n\r\nb".into(),
            ..Story::default()
        };
        assert_eq!(s.cleaned().unwrap().user, "a\n\nb");
        let big = Story {
            user: "x".repeat(MAX_DOC + 1),
            ..Story::default()
        };
        assert!(big.cleaned().is_err());
        let total = Story {
            user: "x".repeat(MAX_DOC),
            soul: "x".repeat(MAX_DOC),
            stories: "x".repeat(MAX_DOC),
            ..Story::default()
        };
        assert!(total.cleaned().is_err());
        assert!(Story::default().is_empty() && !story().is_empty());
    }

    #[test]
    fn stories_split_by_heading_or_paragraph() {
        let s = sections(&story().stories);
        assert_eq!(s.len(), 3);
        assert!(s[0].starts_with("## Learning Rust quickly"));
        assert_eq!(sections("One story.\n\nAnother story.").len(), 2);
        assert!(sections("  ").is_empty());
    }

    #[test]
    fn related_stories_come_first_and_the_budget_holds() {
        let v = story().for_questions(&["Tell us about a time you had a failure"], 10_000);
        assert!(v.stories[0].contains("A failure"));
        assert_eq!(v.stories.len(), 3);
        assert!(v.notes.contains("Stripe"));
        let small = story().for_questions(&["Tell us about a failure"], 220);
        let total = small.user.chars().count()
            + small.soul.chars().count()
            + small
                .stories
                .iter()
                .map(|s| s.chars().count())
                .sum::<usize>()
            + small.notes.chars().count();
        assert!(total <= 220, "{total}");
        assert!(small.stories.iter().all(|s| !s.contains("Teamwork")) || small.stories.len() < 3);
    }
}
