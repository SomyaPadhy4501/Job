//! Reusing the user's own answers for questions worded another way (owner's
//! call, 2026-12-12). Application forms ask the same things in many words:
//! "Will you now or in the future require sponsorship?" on one site, a
//! paragraph listing visa types on the next. The extension reuses a saved
//! answer only when the wording is nearly the same, so the rest came back to
//! the user every time.
//!
//! Here a new question is matched to one the user already answered, and that
//! answer is reused as the user wrote it: the model only says which saved
//! question asks the same thing (and, for a list, which choice says the same
//! as the user's answer). It never writes an answer. Two more cases:
//!
//! - "Have you ever been employed by KPMG?" with no saved answer: the user's
//!   work history in their profile says no when KPMG isn't in it
//!   ([`worked_there`]), marked for them to check.
//! - A list that doesn't offer the user's answer as worded ("LinkedIn" when
//!   the choices are "Social media - LinkedIn", …): the choice that means it
//!   ([`pick_option`] first, else the model).
//!
//! Everything matched shows where it came from on the Queue page, and nothing
//! is sent before the user approves the application.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::drafting::{reasons, tune};
use crate::{clean_line, truncate_chars};

/// Questions one request may match.
pub const MAX_QUESTIONS: usize = 20;
/// Saved answers shown to the model, the most related first.
pub const MAX_CANDIDATES: usize = 60;
/// Choices kept per question.
pub const MAX_OPTIONS: usize = 40;
const MAX_TEXT: usize = 400;
const MAX_ANSWER: usize = 600;

/// A question the fill couldn't answer.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub id: String,
    pub label: String,
    /// The choices of a list or a radio group, as shown.
    #[serde(default)]
    pub options: Vec<String>,
    /// The user's own answer the list didn't offer as worded: only the
    /// choice that means it is wanted.
    #[serde(default)]
    pub intended: String,
}

/// One saved answer (global, or for this company).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SavedAnswer {
    pub question: String,
    pub answer: String,
}

/// An answer for a question.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Matched {
    pub id: String,
    pub value: String,
    /// "saved" (an answer the user gave to another wording), "history" (the
    /// work history in their profile) or "option" (the choice meaning the
    /// user's own answer).
    pub how: &'static str,
    /// Shown with the answer: where it came from.
    pub note: String,
}

/// The questions cleaned and cut to size, at most [`MAX_QUESTIONS`], each id
/// once.
pub fn clean_questions(raw: Vec<Question>) -> Vec<Question> {
    let mut seen = HashSet::new();
    raw.into_iter()
        .filter_map(|q| {
            let id = truncate_chars(&clean_line(&q.id), 40).to_owned();
            let label = truncate_chars(&clean_line(&q.label), MAX_TEXT).to_owned();
            if id.is_empty() || label.is_empty() || !seen.insert(id.clone()) {
                return None;
            }
            let mut options: Vec<String> = Vec::new();
            for o in q.options {
                let o = truncate_chars(&clean_line(&o), 200).to_owned();
                if !o.is_empty() && !options.contains(&o) {
                    options.push(o);
                }
                if options.len() == MAX_OPTIONS {
                    break;
                }
            }
            Some(Question {
                id,
                label,
                options,
                intended: truncate_chars(&clean_line(&q.intended), 200).to_owned(),
            })
        })
        .take(MAX_QUESTIONS)
        .collect()
}

fn squash(s: &str) -> String {
    s.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

// ---------------------------------------------------------------------------
// Choices

static YES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*(?:yes|y|true)\b").unwrap());
static NO: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\s*(?:no|n|false|none)\b").unwrap());

/// The one choice that says what `answer` says, without the model: the same
/// words, a Yes/No answer and the one choice starting that way, or the one
/// choice containing the answer (or contained in it). None when it isn't
/// clear.
pub fn pick_option(answer: &str, options: &[String]) -> Option<String> {
    let answer = clean_line(answer);
    if answer.is_empty() || options.is_empty() {
        return None;
    }
    let a = squash(&answer);
    if let Some(o) = options.iter().find(|o| squash(o) == a) {
        return Some(o.clone());
    }
    let one = |hits: Vec<&String>| (hits.len() == 1).then(|| hits[0].clone());
    for re in [&*YES, &*NO] {
        if re.is_match(&answer) {
            return one(options.iter().filter(|o| re.is_match(o)).collect());
        }
    }
    if a.len() >= 3 {
        let hits: Vec<&String> = options
            .iter()
            .filter(|o| {
                let o = squash(o);
                o.len() >= 3 && (o.contains(&a) || a.contains(&o))
            })
            .collect();
        return one(hits);
    }
    None
}

/// The choice the model named, if it's one of the options (the same words
/// once spaces and case are set aside).
pub fn real_option(named: &str, options: &[String]) -> Option<String> {
    let n = squash(named);
    if n.is_empty() {
        return None;
    }
    options.iter().find(|o| squash(o) == n).cloned()
}

// ---------------------------------------------------------------------------
// Work history

/// "Have you (ever) been employed by / worked for / worked at …".
static EMPLOYED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:(?:been\s+)?(?:directly\s+)?employed\s+(?:by|at|with)|worked\s+(?:for|at)|been\s+an?\s+(?:employee|intern|contractor)\s+(?:of|at|for)|previously\s+(?:worked|been\s+employed))\b",
    )
    .unwrap()
});
/// The employer named after it, in capitals ("KPMG LLP", "UPS").
static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\b(?:by|at|for|with|of)\s+((?:[A-Z][A-Za-z0-9&.'-]*)(?:\s+(?:[A-Z][A-Za-z0-9&.'-]*|&))*)",
    )
    .unwrap()
});
/// The employer meant as "this company".
static THIS_ONE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:us|this (?:company|organi[sz]ation|employer|firm)|our (?:company|organi[sz]ation|firm))\b").unwrap()
});

/// "No" for "Have you ever been employed by X?" when the user's work
/// history (the employers in their profile) doesn't include X; `company` is
/// the employer the application is for ("us", "this company", or its name).
/// None when the question isn't that, names no employer, or X is in the
/// history (the user tells the details), or the history is empty.
pub fn worked_there(label: &str, company: &str, employers: &[String]) -> Option<(String, String)> {
    if employers.iter().all(|e| squash(e).is_empty()) || !EMPLOYED.is_match(label) {
        return None;
    }
    let after = &label[EMPLOYED.find(label)?.start()..];
    let company_key = squash(company);
    let named = NAMED
        .captures(after)
        .map(|c| c[1].trim().to_owned())
        .filter(|n| squash(n).len() >= 2);
    let target = match named {
        Some(n) => n,
        None if THIS_ONE.is_match(after) && company_key.len() >= 2 => clean_line(company),
        None => {
            let low = squash(label);
            if company_key.len() >= 3 && low.contains(&company_key) {
                clean_line(company)
            } else {
                return None;
            }
        }
    };
    let t = squash(&target);
    if t.len() < 2 {
        return None;
    }
    let worked = employers.iter().any(|e| {
        let e = squash(e);
        !e.is_empty()
            && (e == t || (e.len() >= 3 && t.contains(&e)) || (t.len() >= 3 && e.contains(&t)))
    });
    if worked {
        return None;
    }
    Some((
        "No".to_owned(),
        format!(
            "Your work history doesn't list {}: check it",
            truncate_chars(&target, 60)
        ),
    ))
}

// ---------------------------------------------------------------------------
// The model

const RULES: &str = "You match questions on a job application to questions the candidate \
has already answered, so their own answers can be reused. You never write an answer.\n\
For each new question:\n\
- n: the number of the answered question that asks for the same fact, so that the \
candidate's answer to it is a correct answer here too. The same fact means the same \
thing asked about the same person, time and place: \"now\" and \"in the future\" differ, \
one country and another differ, one company and another differ, \"ever\" and \"in the \
last 3 years\" differ. A question asking two things matches only one that asked both. \
Give 0 when none does or you are unsure.\n\
- choice: when the new question lists choices, the choice that says the same as the \
candidate's answer, copied exactly; empty when none does or there are no choices.\n\
A question marked intended already has the candidate's answer: give n 0 and only the \
choice that means it.\n\
Reply with JSON only.";

/// The saved answers worth showing: those sharing the most words with the
/// questions asked first, at most [`MAX_CANDIDATES`].
pub fn candidates(saved: &[SavedAnswer], questions: &[Question]) -> Vec<SavedAnswer> {
    let asked: Vec<HashSet<String>> = questions.iter().map(|q| words(&q.label)).collect();
    let mut scored: Vec<(usize, usize, &SavedAnswer)> = saved
        .iter()
        .enumerate()
        .filter(|(_, s)| !clean_line(&s.question).is_empty() && !clean_line(&s.answer).is_empty())
        .map(|(i, s)| {
            let w = words(&s.question);
            let score = asked
                .iter()
                .map(|q| q.intersection(&w).count())
                .max()
                .unwrap_or(0);
            (score, i, s)
        })
        .collect();
    scored.sort_by_key(|(score, i, _)| (std::cmp::Reverse(*score), *i));
    scored
        .into_iter()
        .take(MAX_CANDIDATES)
        .map(|(_, _, s)| SavedAnswer {
            question: truncate_chars(&clean_line(&s.question), MAX_TEXT).to_owned(),
            answer: truncate_chars(&clean_line(&s.answer), MAX_ANSWER).to_owned(),
        })
        .collect()
}

fn words(s: &str) -> HashSet<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() > 3)
        .map(str::to_lowercase)
        .collect()
}

/// What the model is shown: the new questions (with their choices) and the
/// answered ones, numbered from 1.
pub fn prompt(questions: &[Question], answered: &[SavedAnswer]) -> String {
    let new: Vec<Value> = questions
        .iter()
        .map(|q| {
            let mut v = json!({ "id": q.id, "question": q.label });
            if !q.options.is_empty() {
                v["choices"] = json!(q.options);
            }
            if !q.intended.is_empty() {
                v["intended"] = json!(q.intended);
            }
            v
        })
        .collect();
    let done: Vec<Value> = answered
        .iter()
        .enumerate()
        .map(|(i, s)| json!({ "n": i + 1, "question": s.question, "answer": s.answer }))
        .collect();
    json!({ "newQuestions": new, "answered": done }).to_string()
}

fn max_tokens(n: usize) -> usize {
    (120 * n + 256).min(3072)
}

/// Groq's chat completion body (strict structured output).
pub fn chat_body(model: &str, prompt: &str, ids: &[String]) -> Value {
    let mut body = json!({
        "model": model,
        "messages": [
            { "role": "system", "content": RULES },
            { "role": "user", "content": prompt },
        ],
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": "matches",
                "strict": true,
                "schema": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["matches"],
                    "properties": {
                        "matches": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "additionalProperties": false,
                                "required": ["id", "n", "choice"],
                                "properties": {
                                    "id": { "type": "string", "enum": ids },
                                    "n": { "type": "integer" },
                                    "choice": { "type": "string" },
                                },
                            },
                        },
                    },
                },
            },
        },
        "temperature": 0.0,
        "max_completion_tokens": max_tokens(ids.len()) + 2048,
    });
    if reasons(model) {
        body["reasoning_format"] = json!("hidden");
    }
    body
}

/// Gemini's `generateContent` body.
pub fn gemini_body(model: &str, prompt: &str, ids: &[String]) -> Value {
    let mut config = json!({
        "responseMimeType": "application/json",
        "responseSchema": {
            "type": "OBJECT",
            "required": ["matches"],
            "properties": {
                "matches": {
                    "type": "ARRAY",
                    "items": {
                        "type": "OBJECT",
                        "required": ["id", "n", "choice"],
                        "propertyOrdering": ["id", "n", "choice"],
                        "properties": {
                            "id": { "type": "STRING", "format": "enum", "enum": ids },
                            "n": { "type": "INTEGER" },
                            "choice": { "type": "STRING" },
                        },
                    },
                },
            },
        },
    });
    tune(&mut config, model, max_tokens(ids.len()));
    config["temperature"] = json!(0.0);
    json!({
        "systemInstruction": { "parts": [{ "text": RULES }] },
        "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
        "generationConfig": config,
    })
}

/// The answers in the model's reply, checked: only questions asked, each
/// once; a saved answer only by a number that was shown; a choice only when
/// it's one of the question's own (else [`pick_option`] on the user's
/// answer); a list question never gets an answer that isn't one of its
/// choices. None when the reply isn't JSON (the next provider is asked).
pub fn parse(raw: &str, questions: &[Question], answered: &[SavedAnswer]) -> Option<Vec<Matched>> {
    let raw = raw.trim();
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    let reply: Value = serde_json::from_str(raw.get(start..=end)?).ok()?;
    let list = reply.get("matches")?.as_array()?;
    let mut done = HashSet::new();
    let mut out = Vec::new();
    for m in list {
        let Some(id) = m.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(q) = questions.iter().find(|q| q.id == id) else {
            continue;
        };
        if !done.insert(id.to_owned()) {
            continue;
        }
        let named = m.get("choice").and_then(Value::as_str).unwrap_or("");
        if !q.intended.is_empty() {
            // Only the choice meaning the user's own answer.
            if let Some(choice) =
                real_option(named, &q.options).or_else(|| pick_option(&q.intended, &q.options))
            {
                out.push(Matched {
                    id: q.id.clone(),
                    value: choice,
                    how: "option",
                    note: format!(
                        "The choice that means your answer “{}”, picked by AI: check it",
                        truncate_chars(&q.intended, 80)
                    ),
                });
            }
            continue;
        }
        let n = m.get("n").and_then(Value::as_u64).unwrap_or(0) as usize;
        if n == 0 || n > answered.len() {
            continue;
        }
        let saved = &answered[n - 1];
        let value = if q.options.is_empty() {
            Some(saved.answer.clone())
        } else {
            real_option(named, &q.options).or_else(|| pick_option(&saved.answer, &q.options))
        };
        if let Some(value) = value {
            out.push(Matched {
                id: q.id.clone(),
                value,
                how: "saved",
                note: format!(
                    "From your answer to “{}”: check it",
                    truncate_chars(&saved.question, 120)
                ),
            });
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(id: &str, label: &str, options: &[&str]) -> Question {
        Question {
            id: id.into(),
            label: label.into(),
            options: options.iter().map(|s| s.to_string()).collect(),
            intended: String::new(),
        }
    }
    fn s(question: &str, answer: &str) -> SavedAnswer {
        SavedAnswer {
            question: question.into(),
            answer: answer.into(),
        }
    }

    #[test]
    fn a_choice_is_picked_only_when_clear() {
        let yn = vec!["Yes".to_string(), "No".to_string()];
        assert_eq!(pick_option("No", &yn).as_deref(), Some("No"));
        assert_eq!(
            pick_option("no, I won't need it", &yn).as_deref(),
            Some("No")
        );
        let long = vec![
            "Yes, I will require sponsorship".to_string(),
            "No, I will not require sponsorship".to_string(),
        ];
        assert_eq!(
            pick_option("No", &long).as_deref(),
            Some("No, I will not require sponsorship")
        );
        let heard = vec![
            "Social media - LinkedIn".to_string(),
            "Job board - Indeed".to_string(),
        ];
        assert_eq!(
            pick_option("LinkedIn", &heard).as_deref(),
            Some("Social media - LinkedIn")
        );
        // Two choices fit: not clear.
        let both = vec!["No".to_string(), "No preference".to_string()];
        assert_eq!(pick_option("no", &both).as_deref(), Some("No"));
        let vague = vec!["Maybe later".to_string(), "Maybe now".to_string()];
        assert_eq!(pick_option("Maybe", &vague), None);
        assert_eq!(real_option("no ", &yn).as_deref(), Some("No"));
        assert_eq!(real_option("Nope", &yn), None);
    }

    #[test]
    fn work_history_says_no_only_for_an_employer_it_lacks() {
        let jobs = vec!["Acme Corp".to_string(), "Initech".to_string()];
        let (v, note) = worked_there(
            "Were you a partner and/or have you ever been employed by KPMG LLP in the last three years?",
            "Citigroup",
            &jobs,
        )
        .unwrap();
        assert_eq!(v, "No");
        assert!(note.contains("KPMG LLP"), "{note}");
        assert!(
            worked_there(
                "Have you ever been directly employed by UPS or any of its subsidiaries?",
                "Ups Logistics",
                &jobs
            )
            .is_some()
        );
        // In the history: the user tells the details.
        assert!(worked_there("Have you previously worked for Initech?", "Globex", &jobs).is_none());
        // "This company" is the application's.
        assert!(worked_there("Have you ever worked for us before?", "Globex", &jobs).is_some());
        assert!(worked_there("Have you ever worked for us before?", "Acme", &jobs).is_none());
        // Not about an employer.
        assert!(worked_there("Have you worked with Python?", "Globex", &jobs).is_none());
        assert!(worked_there("Do you require sponsorship?", "Globex", &jobs).is_none());
        // No history: nothing to go on.
        assert!(worked_there("Have you ever been employed by KPMG?", "Globex", &[]).is_none());
    }

    #[test]
    fn the_reply_is_checked() {
        let questions = vec![
            q(
                "a",
                "Will you now or in the future require visa sponsorship?",
                &["Yes", "No"],
            ),
            q("b", "Why do you want this job?", &[]),
            q("c", "Do you have relatives at Citi?", &["Yes", "No"]),
            Question {
                intended: "LinkedIn".into(),
                ..q(
                    "d",
                    "How did you hear about us?",
                    &["Social media - LinkedIn", "Referral"],
                )
            },
        ];
        let answered = vec![
            s("Do you require sponsorship now or in the future?", "No"),
            s("Why us?", "I like the mission."),
        ];
        let raw = r#"{"matches":[
            {"id":"a","n":1,"choice":"No"},
            {"id":"a","n":2,"choice":""},
            {"id":"b","n":2,"choice":""},
            {"id":"c","n":7,"choice":"No"},
            {"id":"d","n":0,"choice":"Social media - LinkedIn"},
            {"id":"zz","n":1,"choice":"No"}
        ]}"#;
        let got = parse(raw, &questions, &answered).unwrap();
        assert_eq!(got.len(), 3, "{got:?}");
        assert_eq!(
            (got[0].id.as_str(), got[0].value.as_str(), got[0].how),
            ("a", "No", "saved")
        );
        assert!(got[0].note.contains("sponsorship now or in the future"));
        assert_eq!(got[1].value, "I like the mission.");
        assert_eq!(
            (got[2].id.as_str(), got[2].value.as_str(), got[2].how),
            ("d", "Social media - LinkedIn", "option")
        );
        // A made-up choice falls back to the user's own answer's choice.
        let raw = r#"{"matches":[{"id":"a","n":1,"choice":"Absolutely not"}]}"#;
        assert_eq!(parse(raw, &questions, &answered).unwrap()[0].value, "No");
        assert!(parse("not json", &questions, &answered).is_none());
    }

    #[test]
    fn questions_and_candidates_are_cut_to_size() {
        let many: Vec<Question> = (0..30).map(|i| q(&i.to_string(), "Q?", &[])).collect();
        assert_eq!(clean_questions(many).len(), MAX_QUESTIONS);
        let dup = vec![q("a", "One?", &[]), q("a", "Two?", &[]), q("b", "  ", &[])];
        assert_eq!(clean_questions(dup).len(), 1);
        let saved = vec![
            s("Unrelated thing", "x"),
            s("Require visa sponsorship", "No"),
            s("", "y"),
        ];
        let c = candidates(&saved, &[q("a", "Will you require visa sponsorship?", &[])]);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].question, "Require visa sponsorship");
        let p = prompt(&[q("a", "Q?", &["Yes", "No"])], &c);
        assert!(p.contains("\"n\":1") && p.contains("choices"));
    }
}
