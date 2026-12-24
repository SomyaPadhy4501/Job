//! The apply agent's stuck-page helper (owner's call, 2026-12-12): when the
//! agent's rules stop on a page (Next doesn't move it, or a list doesn't
//! offer the user's answer as worded), Gemini looks at a screenshot of it with
//! the page's fields, errors and buttons, and names one next step. The agent
//! does that step, looks again, and gives up after a few tries.
//!
//! Gemini may only:
//! - choose, in a field the user already answered (`intended`), the choice
//!   that means their answer;
//! - retype, in a box that already shows the user's answer while the page says
//!   it is empty or wrong (Workday not noticing filled-in text): the agent
//!   types that same answer again with real key presses. The model never sees
//!   or says the answer;
//! - attach, on an empty unrecognized file upload box whose section, heading,
//!   instructions and screenshot clearly ask for the candidate's resume/CV;
//! - press a button the page shows that isn't a final Submit (or Apply,
//!   Withdraw, Delete, Sign out, …);
//! - give up, saying why (citing the step/section/heading so the user knows
//!   which field needs them).
//!
//! It never writes an answer, never answers a question the user hasn't, and
//! never sends the application: the user approves it on the Queue page first.
//! Everything it picks is marked there.
//!
//! The model is a Gemini Live model (unlimited requests on the free tier),
//! asked through a function call (Live models answer in audio; a function
//! call comes back as JSON), else a normal Gemini request with the image.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::answer_match::real_option;
use crate::drafting::tune;
use crate::{clean_line, truncate_chars};

pub const MAX_FIELDS: usize = 40;
pub const MAX_BUTTONS: usize = 30;
pub const MAX_ERRORS: usize = 10;
pub const MAX_TRIED: usize = 10;
/// Boxes typed into (never a list, a choice, a tick box or an upload).
const TYPED: &[&str] = &[
    "", "text", "textarea", "number", "tel", "email", "url", "search",
];
/// The function a Live model calls with its step.
pub const FUNCTION: &str = "next_step";

/// A field on the stuck page, as the agent's fill saw it.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct FieldSeen {
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub options: Vec<String>,
    /// What the box holds now.
    pub value: String,
    /// The user's own answer the list didn't take as worded.
    pub intended: String,
    /// The box holds the user's answer. For a private one (pay, visa, ...)
    /// only this is sent, never `value`.
    pub filled: bool,
    /// Why the fill left it ("Not in this list", "This field is required").
    pub reason: String,
    pub required: bool,
    /// Where the field sits on the form (step title, section heading, row,
    /// and nearby instructional text) so the AI and user know the context.
    pub step: String,
    pub section: String,
    pub row: String,
    pub hint: String,
}

/// What the agent sends about a stuck page.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Stuck {
    /// "stuck" (Next didn't move the page) or "needs_you" (fields left open).
    pub problem: String,
    pub url: String,
    pub errors: Vec<String>,
    pub fields: Vec<FieldSeen>,
    /// The buttons and links the page shows.
    pub buttons: Vec<String>,
    /// Steps already tried on this page ("click: Close").
    pub tried: Vec<String>,
}

/// The step, checked.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Step {
    Choose {
        field: String,
        value: String,
        why: String,
    },
    Retype {
        field: String,
        why: String,
    },
    Attach {
        field: String,
        target: String,
        why: String,
    },
    Click {
        button: String,
        why: String,
    },
    GiveUp {
        why: String,
    },
}

fn cut(s: &str, n: usize) -> String {
    truncate_chars(&clean_line(s), n).to_owned()
}

/// The request cut to size.
pub fn clean(mut s: Stuck) -> Stuck {
    s.problem = if s.problem == "needs_you" {
        "needs_you".into()
    } else {
        "stuck".into()
    };
    s.url = cut(&s.url, 300);
    s.errors = s
        .errors
        .iter()
        .map(|e| cut(e, 300))
        .filter(|e| !e.is_empty())
        .take(MAX_ERRORS)
        .collect();
    s.fields = s
        .fields
        .into_iter()
        .take(MAX_FIELDS)
        .map(|f| FieldSeen {
            label: cut(&f.label, 300),
            kind: cut(&f.kind, 20),
            options: f
                .options
                .iter()
                .map(|o| cut(o, 150))
                .filter(|o| !o.is_empty())
                .take(40)
                .collect(),
            value: cut(&f.value, 200),
            intended: cut(&f.intended, 200),
            filled: f.filled,
            reason: cut(&f.reason, 200),
            required: f.required,
            step: cut(&f.step, 120),
            section: cut(&f.section, 120),
            row: cut(&f.row, 120),
            hint: cut(&f.hint, 240),
        })
        .filter(|f| !f.label.is_empty())
        .collect();
    let mut seen = HashSet::new();
    s.buttons = s
        .buttons
        .iter()
        .map(|b| cut(b, 80))
        .filter(|b| !b.is_empty() && seen.insert(squash(b)))
        .take(MAX_BUTTONS)
        .collect();
    s.tried = s
        .tried
        .iter()
        .map(|t| cut(t, 120))
        .filter(|t| !t.is_empty())
        .take(MAX_TRIED)
        .collect();
    s
}

fn squash(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Buttons it never presses: sending, applying, leaving or undoing.
static FORBIDDEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:submit|send|apply|finish|complete|confirm and|withdraw|delete|remove|discard|cancel|sign ?out|log ?out|decline|reject|unsubscribe|close account)\b",
    )
    .unwrap()
});

pub const RULES: &str = "You help a job application agent that is stuck on a page of an \
application form. You see a screenshot of the page and, as JSON, its fields (with step, \
section, row, nearby hint text, what each holds and why it was left), the errors it shows, \
its buttons, and the steps already tried. Name ONE next step, by calling next_step:\n\
- choose: only for a field that has an \"intended\" answer (the candidate's own answer \
the list didn't take as worded): pick the choice that means the same, copied exactly \
from its choices or from the screenshot.\n\
- retype: only for a typed field with \"filled\": true that the page's errors name: the \
box already holds the candidate's own answer but the site didn't register it (it says the \
field is required or empty). The agent types the same answer again. Prefer this over \
give_up for such a field, whatever it asks (pay and visa too). Never say what the answer is.\n\
- attach: only for an empty file/drop upload box whose section heading, hint text or \
screenshot clearly asks for the candidate's resume or CV (even if it also allows optional \
other attachments, like \"Resume/CV/Other Attachments\"): set target to \"resume\". Never \
use attach for transcripts, portfolios, cover letters, photos, IDs, or recommendation-only \
uploads.\n\
- click: press one of the listed buttons, to close a pop-up or dialog in the way, \
dismiss a notice, or move on when nothing is left to fill. Never a button that submits, \
sends, applies, withdraws, deletes, cancels or signs out.\n\
- give_up: when the page needs an answer only the candidate can give (a field with no \
intended answer that isn't filled, an agreement, sponsorship, pay), a non-resume file upload, a CAPTCHA, a \
sign-in, or when the steps already tried didn't help. A field with an intended answer (a \
start date from the candidate's profile, say) is not one of those: the agent types it. \
Name the step/section/row and say plainly what the candidate must do, in one sentence.\n\
Never invent an answer. Never repeat a step that was already tried.";

/// What the model reads with the screenshot.
pub fn prompt(s: &Stuck) -> String {
    json!({
        "problem": if s.problem == "needs_you" {
            "Fields were left open on this page."
        } else {
            "Pressing Next didn't move to the next page."
        },
        "url": s.url,
        "errors": s.errors,
        "fields": s.fields,
        "buttons": s.buttons,
        "alreadyTried": s.tried,
    })
    .to_string()
}

fn step_schema() -> Value {
    json!({
        "type": "OBJECT",
        "required": ["type", "why"],
        "properties": {
            "type": { "type": "STRING", "enum": ["choose", "retype", "attach", "click", "give_up"] },
            "field": { "type": "STRING", "description": "choose/retype/attach: the field's label, as given" },
            "value": { "type": "STRING", "description": "choose: the choice, copied exactly" },
            "target": { "type": "STRING", "enum": ["resume"], "description": "attach: always \"resume\"" },
            "button": { "type": "STRING", "description": "click: the button's text, as given" },
            "why": { "type": "STRING", "description": "One short sentence." },
        },
    })
}

/// The Live session's tool: the one function it answers with.
pub fn live_tools() -> Value {
    json!([{
        "functionDeclarations": [{
            "name": FUNCTION,
            "description": "The one next step for the stuck application page.",
            "parameters": step_schema(),
        }],
    }])
}

/// A normal Gemini request with the screenshot (the Live model's backup).
pub fn gemini_body(model: &str, prompt: &str, jpeg_b64: &str) -> Value {
    let mut config = json!({
        "responseMimeType": "application/json",
        "responseSchema": step_schema(),
    });
    tune(&mut config, model, 400);
    config["temperature"] = json!(0.0);
    json!({
        "systemInstruction": { "parts": [{ "text": RULES }] },
        "contents": [{
            "role": "user",
            "parts": [
                { "inlineData": { "mimeType": "image/jpeg", "data": jpeg_b64 } },
                { "text": prompt },
            ],
        }],
        "generationConfig": config,
    })
}

/// The model's step, checked against the page: a choice only in a field the
/// user answered and only one of its choices (when the agent saw them); a
/// button only one the page shows, never a forbidden one, never one already
/// tried. Anything else is giving up.
pub fn check(raw: &Value, s: &Stuck) -> Step {
    let text = |k: &str| {
        raw.get(k)
            .and_then(Value::as_str)
            .map(clean_line)
            .unwrap_or_default()
    };
    let why = {
        let w = text("why");
        if w.is_empty() {
            "No reason given.".to_owned()
        } else {
            truncate_chars(&w, 300).to_owned()
        }
    };
    let refuse = |what: &str| Step::GiveUp {
        why: format!("The AI suggested a step it may not take ({what}). {why}"),
    };
    let tried: HashSet<String> = s.tried.iter().map(|t| squash(t)).collect();
    match text("type").as_str() {
        "choose" => {
            let label = squash(&text("field"));
            let Some(f) = s.fields.iter().find(|f| squash(&f.label) == label) else {
                return refuse("a field the page doesn't have");
            };
            if f.intended.is_empty() {
                return refuse("an answer you haven't given");
            }
            let named = text("value");
            let value = if f.options.is_empty() {
                (!named.is_empty()).then(|| truncate_chars(&named, 150).to_owned())
            } else {
                real_option(&named, &f.options)
            };
            let Some(value) = value else {
                return refuse("a choice the list doesn't have");
            };
            if tried.contains(&squash(&format!("choose: {}: {value}", f.label))) {
                return refuse("a step already tried");
            }
            Step::Choose {
                field: f.label.clone(),
                value,
                why,
            }
        }
        "retype" => {
            let label = squash(&text("field"));
            let Some(f) = s.fields.iter().find(|f| squash(&f.label) == label) else {
                return refuse("a field the page doesn't have");
            };
            if !TYPED.contains(&f.kind.as_str()) {
                return refuse("not a box to type in");
            }
            if !f.filled {
                return refuse("a box with no answer of yours in it");
            }
            if tried.contains(&squash(&format!("retype: {}", f.label))) {
                return refuse("a step already tried");
            }
            Step::Retype {
                field: f.label.clone(),
                why,
            }
        }
        "attach" => {
            let label = squash(&text("field"));
            let Some(f) = s.fields.iter().find(|f| squash(&f.label) == label) else {
                return refuse("a field the page doesn't have");
            };
            if !matches!(f.kind.as_str(), "file" | "drop") {
                return refuse("not a file upload field");
            }
            if !f.value.is_empty() {
                return refuse("an upload field that already has a file");
            }
            let target = text("target").to_lowercase();
            if target != "resume" {
                return refuse("only the resume may be attached here");
            }
            if tried.contains(&squash(&format!("attach: {}: {target}", f.label))) {
                return refuse("a step already tried");
            }
            Step::Attach {
                field: f.label.clone(),
                target,
                why,
            }
        }
        "click" => {
            let named = squash(&text("button"));
            let Some(b) = s.buttons.iter().find(|b| squash(b) == named) else {
                return refuse("a button the page doesn't show");
            };
            if FORBIDDEN.is_match(b) {
                return refuse("a button that sends, applies or undoes");
            }
            if tried.contains(&squash(&format!("click: {b}"))) {
                return refuse("a step already tried");
            }
            Step::Click {
                button: b.clone(),
                why,
            }
        }
        _ => Step::GiveUp { why },
    }
}

/// The step in a normal Gemini reply's JSON text.
pub fn parse_text(raw: &str, s: &Stuck) -> Option<Step> {
    let raw = raw.trim();
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    let v: Value = serde_json::from_str(raw.get(start..=end)?).ok()?;
    Some(check(&v, s))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page() -> Stuck {
        clean(Stuck {
            problem: "stuck".into(),
            url: "https://acme.wd5.myworkdayjobs.com/x".into(),
            errors: vec!["How Did You Hear About Us?: Choose an option".into()],
            fields: vec![
                FieldSeen {
                    label: "How Did You Hear About Us?".into(),
                    kind: "select".into(),
                    options: vec!["Social Media - LinkedIn".into(), "Referral".into()],
                    intended: "LinkedIn".into(),
                    reason: "Not in this list".into(),
                    required: true,
                    ..Default::default()
                },
                FieldSeen {
                    label: "Do you require sponsorship?".into(),
                    kind: "radio".into(),
                    options: vec!["Yes".into(), "No".into()],
                    required: true,
                    ..Default::default()
                },
            ],
            buttons: vec![
                "Save and Continue".into(),
                "Submit".into(),
                "Close".into(),
                "Close".into(),
            ],
            tried: vec!["click: Close".into()],
        })
    }

    #[test]
    fn a_choice_only_for_the_users_own_answer() {
        let s = page();
        let ok = check(
            &json!({"type":"choose","field":"How did you hear about us?","value":"social media - linkedin","why":"Means LinkedIn"}),
            &s,
        );
        assert_eq!(
            ok,
            Step::Choose {
                field: "How Did You Hear About Us?".into(),
                value: "Social Media - LinkedIn".into(),
                why: "Means LinkedIn".into()
            }
        );
        // An answer the user never gave.
        assert!(matches!(
            check(
                &json!({"type":"choose","field":"Do you require sponsorship?","value":"No","why":"x"}),
                &s
            ),
            Step::GiveUp { .. }
        ));
        // A choice the list doesn't have.
        assert!(matches!(
            check(
                &json!({"type":"choose","field":"How Did You Hear About Us?","value":"Twitter","why":"x"}),
                &s
            ),
            Step::GiveUp { .. }
        ));
    }

    #[test]
    fn buttons_only_shown_never_submit_never_again() {
        let s = page();
        assert_eq!(s.buttons.len(), 3);
        assert!(matches!(
            check(
                &json!({"type":"click","button":"save and continue","why":"x"}),
                &s
            ),
            Step::Click { .. }
        ));
        assert!(matches!(
            check(&json!({"type":"click","button":"Submit","why":"x"}), &s),
            Step::GiveUp { .. }
        ));
        assert!(matches!(
            check(&json!({"type":"click","button":"Close","why":"x"}), &s),
            Step::GiveUp { .. }
        ));
        assert!(matches!(
            check(
                &json!({"type":"click","button":"Delete account","why":"x"}),
                &s
            ),
            Step::GiveUp { .. }
        ));
        assert!(matches!(
            check(&json!({"type":"give_up","why":"Sponsorship is yours"}), &s),
            Step::GiveUp { .. }
        ));
        assert!(parse_text("```json\n{\"type\":\"give_up\",\"why\":\"x\"}\n```", &s).is_some());
        assert!(parse_text("nope", &s).is_none());
    }

    #[test]
    fn retype_only_a_filled_typed_box_once() {
        let field = |label: &str, kind: &str, filled: bool| FieldSeen {
            label: label.into(),
            kind: kind.into(),
            filled,
            required: true,
            ..Default::default()
        };
        let mut s = clean(Stuck {
            problem: "stuck".into(),
            errors: vec!["What are your salary expectations?: required".into()],
            fields: vec![
                field("What are your salary expectations?*", "textarea", true),
                field("Why us?", "textarea", false),
                field("Work authorization", "combo", true),
            ],
            ..Default::default()
        });
        let step = |s: &Stuck, name: &str| {
            check(
                &json!({"type":"retype","field":name,"why":"Not registered"}),
                s,
            )
        };
        assert_eq!(
            step(&s, "What are your salary expectations?"),
            Step::Retype {
                field: "What are your salary expectations?*".into(),
                why: "Not registered".into()
            }
        );
        for name in ["Why us?", "Work authorization", "Something else"] {
            assert!(matches!(step(&s, name), Step::GiveUp { .. }), "{name}");
        }
        s.tried = vec!["retype: What are your salary expectations?*".into()];
        assert!(matches!(
            step(&s, "What are your salary expectations?*"),
            Step::GiveUp { .. }
        ));
    }

    #[test]
    fn attach_only_for_empty_file_field_and_resume() {
        let s = clean(Stuck {
            problem: "needs_you".into(),
            fields: vec![
                FieldSeen {
                    label: "Upload a file (5MB max)*".into(),
                    kind: "file".into(),
                    required: true,
                    step: "My Experience".into(),
                    section: "Resume/CV/Other Attachments".into(),
                    hint: "You may attach your resume or any other documents.".into(),
                    ..Default::default()
                },
                FieldSeen {
                    label: "Already uploaded".into(),
                    kind: "file".into(),
                    value: "cv.pdf".into(),
                    ..Default::default()
                },
                FieldSeen {
                    label: "Why us?".into(),
                    kind: "textarea".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        });
        assert_eq!(
            check(
                &json!({"type":"attach","field":"Upload a file (5MB max)*","target":"resume","why":"Section asks for resume"}),
                &s
            ),
            Step::Attach {
                field: "Upload a file (5MB max)*".into(),
                target: "resume".into(),
                why: "Section asks for resume".into()
            }
        );
        // Non-resume target, filled upload, and non-file field are all refused.
        assert!(matches!(
            check(
                &json!({"type":"attach","field":"Upload a file (5MB max)*","target":"transcript","why":"x"}),
                &s
            ),
            Step::GiveUp { .. }
        ));
        assert!(matches!(
            check(
                &json!({"type":"attach","field":"Already uploaded","target":"resume","why":"x"}),
                &s
            ),
            Step::GiveUp { .. }
        ));
        assert!(matches!(
            check(
                &json!({"type":"attach","field":"Why us?","target":"resume","why":"x"}),
                &s
            ),
            Step::GiveUp { .. }
        ));
    }

    #[test]
    fn the_prompt_and_tools_carry_the_page() {
        let s = page();
        let p = prompt(&s);
        assert!(p.contains("alreadyTried") && p.contains("Social Media - LinkedIn"));
        let tools = live_tools();
        assert_eq!(tools[0]["functionDeclarations"][0]["name"], FUNCTION);
        let body = gemini_body("gemini-3.5-flash-lite", &p, "AAAA");
        assert_eq!(
            body["contents"][0]["parts"][0]["inlineData"]["mimeType"],
            "image/jpeg"
        );
    }
}
