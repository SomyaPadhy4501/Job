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

use crate::answers::context_free;
use crate::drafting::{reasons, tune};
use crate::profile::{Profile, VisaStatus, WorkAuth, WorkMode};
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
        r"(?i)\b(?:(?:been\s+)?(?:directly\s+)?employed\s+(?:by|at|with)|worked\s+(?:for|at)|worked\s+in\s+(?:this|our)\s+(?:company|organi[sz]ation)|been\s+an?\s+(?:employee|intern|contractor)\s+(?:of|at|for)|(?:current|former|past|previous)\s+(?:or\s+former\s+)?(?:employee|intern|contractor)s?\s+(?:of|at|with|for)|currently\s+(?:employed|working)\s+(?:by|at|for)|previously\s+(?:worked|been\s+employed))\b",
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

/// "Are you currently employed by X?": only a job held now counts.
static CURRENTLY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bcurrently\s+(?:employed|working)\b").unwrap());

/// The answer [`worked_there`] gives, with the note shown beside it.
pub struct WorkedThere {
    pub answer: String,
    pub note: String,
    /// The matching job is the user's current one.
    pub current: bool,
}

/// What the user's work history says to "Have you ever been employed by
/// X?": "Yes" when X is one of the employers in their profile (with whether
/// it's their current job), "No" when it isn't. `jobs`: each employer and
/// whether it's the current job. `company` is the employer the application
/// is for ("us", "this company", or its name). None when the question isn't
/// that, names no employer, or the history is empty.
pub fn worked_there(label: &str, company: &str, jobs: &[(String, bool)]) -> Option<WorkedThere> {
    if jobs.iter().all(|(e, _)| squash(e).is_empty()) || !EMPLOYED.is_match(label) {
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
    let same = |e: &str| {
        let e = squash(e);
        !e.is_empty()
            && (e == t || (e.len() >= 3 && t.contains(&e)) || (t.len() >= 3 && e.contains(&t)))
    };
    let matching: Vec<bool> = jobs
        .iter()
        .filter(|(e, _)| same(e))
        .map(|(_, now)| *now)
        .collect();
    let now = matching.iter().any(|n| *n);
    let name = truncate_chars(&target, 60);
    let only_now = CURRENTLY.is_match(label) && !label.to_lowercase().contains("or have you");
    let (answer, note) = if now {
        (
            "Yes",
            format!("Your work history lists {name} as your current job: check it"),
        )
    } else if only_now {
        (
            "No",
            format!("Your work history doesn't list {name} as your current job: check it"),
        )
    } else if matching.is_empty() {
        (
            "No",
            format!("Your work history doesn't list {name}: check it"),
        )
    } else {
        (
            "Yes",
            format!("Your work history lists {name} as a past job: check it"),
        )
    };
    Some(WorkedThere {
        answer: answer.to_owned(),
        note,
        current: now,
    })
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
Extra notes (\"Verification will be required upon hire\"), examples or a longer wording \
of the same question are still the same fact. But a definition that changes what \
counts (a sponsorship question that says F-1 OPT counts as needing sponsorship, when \
the answered one said nothing of it) makes it a different fact. The job is in the \
United States unless the question names another country, so \"the country or \
jurisdiction where the position is located\" means the United States. \
Give 0 when none does or you are unsure.\n\
- choice: when the new question lists choices, the choice that says the same as the \
candidate's answer, copied exactly; empty when none does or there are no choices.\n\
Answered questions starting \"Your profile\" are facts from the candidate's profile. \
When the new question lists choices, such a fact also answers a question it settles \
beyond doubt though worded otherwise: travel \"Up to 10%\" answers \"Can you travel \
25% of the time?\" with No, a start date answers \"Desired start date\", a city and \
state answer \"Which state do you live in?\". Give its n and the choice that follows \
from it.\n\
A question marked intended already has the candidate's answer: give n 0 and only the \
choice that means it.\n\
Reply with JSON only.";

fn yes_no(b: bool) -> String {
    if b { "Yes" } else { "No" }.to_owned()
}

/// What the saved answers made from the profile start with.
pub const FROM_PROFILE: &str = "Your profile";

/// Everything in the user's profile that answers an application question,
/// as answered questions the model may match: a site's own wording of "When
/// can you start?", "How did you hear about us?", "Are you willing to
/// relocate?" or "Are you authorized to work in the US?" that the
/// extension's rules leave to the user (owner's call, 2026-12-12: what the
/// profile holds is never asked again). Only what is filled in.
pub fn profile_facts(p: &Profile) -> Vec<SavedAnswer> {
    let fact = |q: &str, a: String| SavedAnswer {
        question: format!("{FROM_PROFILE}: {q}"),
        answer: truncate_chars(&clean_line(&a), MAX_ANSWER).to_owned(),
    };
    let mut out = work_auth_facts(&p.work_auth);
    let pr = &p.preferences;
    let start = pr.earliest_start.trim();
    if !start.is_empty() {
        out.push(fact(
            "What is your earliest or desired start date (when can you start)?",
            start.to_owned(),
        ));
    }
    if let Some(r) = pr.relocate {
        out.push(fact("Are you willing to relocate for this job?", yes_no(r)));
    }
    if let Some(m) = pr.work_mode {
        let mode = match m {
            WorkMode::Onsite => "On-site",
            WorkMode::Hybrid => "Hybrid",
            WorkMode::Remote => "Remote",
            WorkMode::Any => "Any of on-site, hybrid or remote",
        };
        out.push(fact(
            "Which work arrangement do you prefer: on-site, hybrid or remote?",
            mode.to_owned(),
        ));
    }
    if let Some(o) = pr.in_office {
        out.push(fact(
            "Are you willing to work in the office full-time (on-site every day)?",
            yes_no(o),
        ));
    }
    if let Some(t) = pr.travel {
        out.push(fact(
            "At most how much of the time are you willing to travel for work?",
            if t == 0 {
                "None (0%)".to_owned()
            } else {
                format!("Up to {t}%")
            },
        ));
        out.push(fact("Are you willing to travel for work?", yes_no(t > 0)));
    }
    if let Some(w) = pr.notice_weeks {
        out.push(fact(
            "How much notice does your current employer need before you can start?",
            match w {
                0 => "None: available immediately".to_owned(),
                1 => "1 week".to_owned(),
                n => format!("{n} weeks"),
            },
        ));
    }
    if !pr.salary_expectation.trim().is_empty() {
        out.push(fact(
            "What are your salary expectations?",
            pr.salary_expectation.clone(),
        ));
    }
    if !p.misc.how_did_you_hear.trim().is_empty() {
        out.push(fact(
            "How did you hear about this job or company?",
            p.misc.how_did_you_hear.clone(),
        ));
    }
    if let Some(a) = p.misc.over18 {
        out.push(fact("Are you at least 18 years old?", yes_no(a)));
    }
    if let Some(d) = p.misc.drivers_license {
        out.push(fact("Do you hold a valid driver's license?", yes_no(d)));
    }
    let spoken: Vec<String> = p
        .languages
        .iter()
        .filter(|l| !l.name.trim().is_empty())
        .map(|l| {
            let level = l.level.trim();
            if level.is_empty() {
                l.name.trim().to_owned()
            } else {
                format!("{} ({level})", l.name.trim())
            }
        })
        .collect();
    if !spoken.is_empty() {
        out.push(fact(
            "Which languages do you speak, and how well? (Every one: a language not listed is one you don't speak.)",
            spoken.join(", "),
        ));
    }
    if let Some(certs) = &p.certifications {
        let held: Vec<&str> = certs
            .iter()
            .map(|c| c.trim())
            .filter(|c| !c.is_empty())
            .collect();
        out.push(fact(
            "Which professional licenses or certifications do you hold? (Every one.)",
            if held.is_empty() {
                "None".to_owned()
            } else {
                held.join(", ")
            },
        ));
    }
    let a = &p.address;
    let place: Vec<&str> = [a.city.trim(), a.state.trim(), a.country.trim()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    if !place.is_empty() {
        out.push(fact(
            "Where do you live now (city, state, country)?",
            place.join(", "),
        ));
    }
    let clearance = p.work_auth.clearance.trim();
    if !clearance.is_empty() {
        out.push(fact(
            "Do you hold an active security clearance, and which?",
            match clearance {
                "none" => "No: none".to_owned(),
                "ts_sci" => "Yes: TS/SCI".to_owned(),
                "top_secret" => "Yes: Top Secret".to_owned(),
                other => format!("Yes: {}", other.replace('_', " ")),
            },
        ));
    }
    for e in p.education.iter().take(3) {
        let what = [e.degree.trim(), e.field.trim()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" in ");
        if what.is_empty() {
            continue;
        }
        let school = e.school.trim();
        let end = e.end_date.trim();
        out.push(fact(
            "A degree you hold or are studying for (school, when it ends)",
            [what.as_str(), school, end]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", "),
        ));
    }
    out
}

/// The work authorization in the user's profile, as answered questions the
/// model may match (a site's own wording of "Are you authorized to work in
/// the US?" that the extension's rules leave to the user).
pub fn work_auth_facts(w: &WorkAuth) -> Vec<SavedAnswer> {
    let fact = |q: &str, a: String| SavedAnswer {
        question: format!("{FROM_PROFILE}'s work authorization: {q}"),
        answer: a,
    };
    let mut out = Vec::new();
    if let Some(a) = w.authorized_us {
        out.push(fact(
            "Are you legally authorized to work in the United States?",
            yes_no(a),
        ));
    }
    if let Some(n) = w.requires_sponsorship_now {
        out.push(fact(
            "Do you now require visa sponsorship to work in the United States?",
            yes_no(n),
        ));
    }
    if let Some(f) = w.requires_sponsorship_future {
        out.push(fact(
            "Will you in the future require visa sponsorship to keep working in the United States?",
            yes_no(f),
        ));
    }
    if let (Some(n), Some(f)) = (w.requires_sponsorship_now, w.requires_sponsorship_future) {
        out.push(fact(
            "Will you now or in the future require visa sponsorship to work in the United States?",
            yes_no(n || f),
        ));
    }
    let visa = match w.visa_status {
        Some(VisaStatus::Citizen) => Some("U.S. citizen"),
        Some(VisaStatus::PermanentResident) => Some("U.S. permanent resident (green card)"),
        Some(VisaStatus::H1b) => Some("H-1B"),
        Some(VisaStatus::F1Opt) => Some("F-1 OPT"),
        Some(VisaStatus::F1StemOpt) => Some("F-1 STEM OPT"),
        Some(VisaStatus::F1Cpt) => Some("F-1 CPT"),
        _ => None,
    };
    if let Some(v) = visa {
        out.push(fact(
            "What is your current work authorization or visa status?",
            v.to_owned(),
        ));
    }
    out
}

/// The saved answers worth showing, at most [`MAX_CANDIDATES`]: first those
/// the answer index found for these questions under other wording (`near`,
/// positions in `saved`, best first; see [`crate::pinecone`]), then those
/// sharing the most words with the questions. A saved "question" that is
/// only a choice or a bare follow-up ([`context_free`]) is never shown.
pub fn candidates(
    saved: &[SavedAnswer],
    questions: &[Question],
    near: &[usize],
) -> Vec<SavedAnswer> {
    let asked: Vec<HashSet<String>> = questions.iter().map(|q| words(&q.label)).collect();
    let mut scored: Vec<(usize, usize, usize, &SavedAnswer)> = saved
        .iter()
        .enumerate()
        .filter(|(_, s)| !clean_line(&s.question).is_empty() && !clean_line(&s.answer).is_empty())
        .filter(|(_, s)| !context_free(&s.question, &s.answer))
        .map(|(i, s)| {
            let w = words(&s.question);
            let score = asked
                .iter()
                .map(|q| q.intersection(&w).count())
                .max()
                .unwrap_or(0);
            let rank = near.iter().position(|&n| n == i).unwrap_or(usize::MAX);
            (rank, score, i, s)
        })
        .collect();
    scored.sort_by_key(|(rank, score, i, _)| (*rank, std::cmp::Reverse(*score), *i));
    scored
        .into_iter()
        .take(MAX_CANDIDATES)
        .map(|(_, _, _, s)| SavedAnswer {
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
            let note = if saved.question.starts_with(FROM_PROFILE) {
                "From your profile: check it".to_owned()
            } else {
                format!(
                    "From your answer to “{}”: check it",
                    truncate_chars(&saved.question, 120)
                )
            };
            out.push(Matched {
                id: q.id.clone(),
                value,
                how: "saved",
                note,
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
    fn work_history_answers_whether_you_worked_there() {
        let jobs = vec![
            ("Acme Corp".to_string(), true),
            ("Initech".to_string(), false),
        ];
        let a = |label: &str, company: &str| {
            worked_there(label, company, &jobs).map(|w| (w.answer, w.current))
        };
        let kpmg = worked_there(
            "Were you a partner and/or have you ever been employed by KPMG LLP in the last three years?",
            "Citigroup",
            &jobs,
        )
        .unwrap();
        assert_eq!(kpmg.answer, "No");
        assert!(kpmg.note.contains("KPMG LLP"), "{}", kpmg.note);
        assert_eq!(
            a(
                "Have you ever been directly employed by UPS or any of its subsidiaries?",
                "Ups Logistics"
            )
            .unwrap()
            .0,
            "No"
        );
        // In the history: Yes, current or past.
        assert_eq!(
            a("Have you previously worked for Initech?", "Globex"),
            Some(("Yes".into(), false))
        );
        assert_eq!(
            a("Are you a current or former employee of Acme?", "Globex"),
            Some(("Yes".into(), true))
        );
        assert!(
            worked_there("Have you previously worked for Initech?", "Globex", &jobs)
                .unwrap()
                .note
                .contains("past job")
        );
        // "Currently": only the job held now.
        assert_eq!(
            a("Are you currently employed by Initech?", "Globex")
                .unwrap()
                .0,
            "No"
        );
        assert_eq!(
            a("Are you currently employed by Acme Corp?", "Globex")
                .unwrap()
                .0,
            "Yes"
        );
        // "This company" is the application's.
        assert_eq!(
            a("Have you ever worked for us before?", "Globex")
                .unwrap()
                .0,
            "No"
        );
        assert_eq!(
            a("Have you ever worked for us before?", "Acme").unwrap().0,
            "Yes"
        );
        assert_eq!(
            a("Have you worked in this company before?", "Initech")
                .unwrap()
                .0,
            "Yes"
        );
        // Not about an employer.
        assert!(a("Have you worked with Python?", "Globex").is_none());
        assert!(a("Do you require sponsorship?", "Globex").is_none());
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
    fn the_profiles_work_authorization_becomes_answers() {
        let w = WorkAuth {
            authorized_us: Some(true),
            requires_sponsorship_now: Some(false),
            requires_sponsorship_future: Some(true),
            visa_status: Some(VisaStatus::F1StemOpt),
            ..Default::default()
        };
        let facts = work_auth_facts(&w);
        assert_eq!(facts.len(), 5);
        assert_eq!(facts[0].answer, "Yes");
        assert_eq!(facts[3].answer, "Yes", "now or in the future");
        assert_eq!(facts[4].answer, "F-1 STEM OPT");
        assert!(work_auth_facts(&WorkAuth::default()).is_empty());
    }

    #[test]
    fn everything_the_profile_holds_becomes_answers() {
        use crate::profile::{Language, Preferences};
        let mut p = Profile {
            preferences: Preferences {
                earliest_start: "2026-06-01".into(),
                relocate: Some(true),
                work_mode: Some(WorkMode::Hybrid),
                travel: Some(10),
                notice_weeks: Some(2),
                ..Default::default()
            },
            languages: vec![Language {
                name: "English".into(),
                level: "native".into(),
            }],
            certifications: Some(vec![]),
            ..Default::default()
        };
        p.misc.how_did_you_hear = "LinkedIn".into();
        p.address.city = "Boston".into();
        p.address.state = "MA".into();
        p.work_auth.authorized_us = Some(true);
        let facts = profile_facts(&p);
        let says = |q: &str| {
            facts
                .iter()
                .find(|f| f.question.contains(q))
                .map(|f| f.answer.clone())
                .unwrap_or_else(|| panic!("no fact for {q}"))
        };
        assert_eq!(says("start date"), "2026-06-01");
        assert_eq!(says("hear about"), "LinkedIn");
        assert_eq!(says("relocate"), "Yes");
        assert_eq!(says("work arrangement"), "Hybrid");
        assert_eq!(says("how much of the time"), "Up to 10%");
        assert_eq!(says("Are you willing to travel"), "Yes");
        assert_eq!(says("notice"), "2 weeks");
        assert_eq!(says("languages"), "English (native)");
        assert_eq!(says("certifications"), "None");
        assert_eq!(says("live now"), "Boston, MA");
        assert_eq!(says("authorized"), "Yes");
        assert!(facts.iter().all(|f| f.question.starts_with(FROM_PROFILE)));
        // Nothing filled in: nothing said.
        assert!(profile_facts(&Profile::default()).is_empty());
        // A match to one of them says it came from the profile.
        let questions = vec![q("a", "Desired Start Date", &[])];
        let raw = format!(
            r#"{{"matches":[{{"id":"a","n":{},"choice":""}}]}}"#,
            facts
                .iter()
                .position(|f| f.question.contains("start date"))
                .unwrap()
                + 1
        );
        let got = parse(&raw, &questions, &facts).unwrap();
        assert_eq!(got[0].value, "2026-06-01");
        assert_eq!(got[0].note, "From your profile: check it");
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
        let c = candidates(
            &saved,
            &[q("a", "Will you require visa sponsorship?", &[])],
            &[],
        );
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].question, "Require visa sponsorship");
        let p = prompt(&[q("a", "Q?", &["Yes", "No"])], &c);
        assert!(p.contains("\"n\":1") && p.contains("choices"));
    }

    #[test]
    fn index_hits_come_first_and_bare_choices_never() {
        let saved = vec![
            s("Start date flexibility", "Some"),
            s(
                "What is the earliest date you are available to work?",
                "2027-05-31",
            ),
            s("No", "No"),
            s("If yes, please explain", "OPT now, H-1B later"),
        ];
        let asked = [q("a", "When could you start?", &[])];
        // Word overlap alone shares "start" with the first only.
        let plain = candidates(&saved, &asked, &[]);
        assert_eq!(plain.len(), 2);
        assert_eq!(plain[0].question, "Start date flexibility");
        // The index found the second under other wording: it goes first.
        let near = candidates(&saved, &asked, &[1, 2]);
        assert_eq!(near.len(), 2);
        assert_eq!(
            near[0].question,
            "What is the earliest date you are available to work?"
        );
        assert!(near.iter().all(|c| c.question != "No"));
    }
}
