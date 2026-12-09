//! Answers to an application form's fields from the profile and the answer
//! bank, for an agent that fills the form itself instead of the extension
//! (Muse, `api/src/muse.rs`). The agent sends the labels it sees; it gets a
//! value only for what the user already told the board, so it never needs
//! the whole profile.
//!
//! The same caution as the extension: nothing is guessed. Work
//! authorization and sponsorship come only from the user's own answers,
//! self-identification only from their explicit choices ("decline"
//! included), and agreements, signatures and essays are never answered
//! unless the user saved that exact answer. Anything else comes back empty,
//! with the reason, for the agent to leave blank and ask the user.

use serde::{Deserialize, Serialize};

use crate::answers::{normalize_company, normalize_question};
use crate::profile::Profile;

/// Fields one call may ask about.
pub const MAX_FIELDS: usize = 80;
pub const MAX_LABEL_CHARS: usize = 300;
pub const MAX_OPTIONS: usize = 100;

/// A field as the agent sees it on the page.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FieldIn {
    pub label: String,
    /// text, textarea, select, radio, checkbox, date, email, tel, file.
    #[serde(rename = "type")]
    pub kind: String,
    /// The choices of a select or a radio group, as shown.
    pub options: Vec<String>,
    pub required: bool,
}

/// A saved answer (the answer bank), decrypted. `company` is empty for one
/// that applies everywhere.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Saved {
    pub question: String,
    pub answer: String,
    pub company: String,
}

/// What to put in a field, or why it's left to the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub label: String,
    /// The text to type, or the choice to pick (one of the options when
    /// there are options). None: leave it.
    pub value: Option<String>,
    /// "profile", "answers", "resume", or "" when there's no value.
    pub source: &'static str,
    /// Why there's no value.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub why: String,
    pub required: bool,
}

const NOT_KNOWN: &str = "Not in your profile or saved answers.";
const YOURS: &str = "Only you can agree to this.";
const OWN_WORDS: &str = "This needs your own words (save an answer on the board to reuse it).";
const NO_CHOICE: &str = "None of the choices matches what you told the board.";

/// The answer for one field.
pub fn answer(profile: &Profile, saved: &[Saved], company: &str, field: &FieldIn) -> Answer {
    let label = crate::clean_line(&field.label);
    let label = crate::truncate_chars(&label, MAX_LABEL_CHARS).to_owned();
    let mut out = Answer {
        label: label.clone(),
        value: None,
        source: "",
        why: String::new(),
        required: field.required,
    };
    let q = normalize_question(&label);
    if q.is_empty() {
        out.why = NOT_KNOWN.to_owned();
        return out;
    }
    if field.kind == "file" {
        out.source = "resume";
        out.why = "Upload the resume file from get_next_job.".to_owned();
        return out;
    }
    // The user's own saved answer to this exact question wins.
    if let Some(a) = saved_answer(saved, company, &q) {
        return pick(out, a.to_owned(), "answers", &field.options);
    }
    if let Some(why) = personal(&q) {
        out.why = why.to_owned();
        return out;
    }
    match from_profile(profile, &q) {
        Some(value) => pick(out, value, "profile", &field.options),
        None => {
            out.why = NOT_KNOWN.to_owned();
            out
        }
    }
}

/// Answers for every field, in order (at most [`MAX_FIELDS`]).
pub fn answer_all(
    profile: &Profile,
    saved: &[Saved],
    company: &str,
    fields: &[FieldIn],
) -> Vec<Answer> {
    fields
        .iter()
        .take(MAX_FIELDS)
        .map(|f| {
            let mut f = f.clone();
            f.options.truncate(MAX_OPTIONS);
            answer(profile, saved, company, &f)
        })
        .collect()
}

fn saved_answer<'a>(saved: &'a [Saved], company: &str, q: &str) -> Option<&'a str> {
    let ours = normalize_company(company);
    let same = |s: &&Saved| normalize_question(&s.question) == q && !s.answer.trim().is_empty();
    let for_us = |s: &&Saved| !ours.is_empty() && normalize_company(&s.company) == ours;
    let everywhere = |s: &&Saved| s.company.trim().is_empty();
    saved
        .iter()
        .filter(same)
        .find(for_us)
        .or_else(|| saved.iter().filter(same).find(everywhere))
        .map(|s| s.answer.trim())
}

/// Questions only the user answers, unless they saved that exact answer.
fn personal(q: &str) -> Option<&'static str> {
    if has(q, &["text message", "text messages", "sms"]) {
        return None;
    }
    if has(
        q,
        &[
            "acknowledge",
            "acknowledgement",
            "consent",
            "i agree",
            "agree to",
            "certify",
            "attest",
            "terms",
            "privacy policy",
            "privacy notice",
            "signature",
            "e signature",
            "electronic signature",
        ],
    ) {
        return Some(YOURS);
    }
    if has(
        q,
        &[
            "cover letter",
            "why do you want",
            "why are you interested",
            "why this",
            "why us",
            "tell us about",
            "describe",
            "explain",
            "what interests you",
            "additional information",
            "anything else",
            "years of experience",
            "how many years",
        ],
    ) {
        return Some(OWN_WORDS);
    }
    None
}

/// Whether any of `needles` appears in `q` on word boundaries (both are
/// lowercase words separated by single spaces).
fn has(q: &str, needles: &[&str]) -> bool {
    let padded = format!(" {q} ");
    needles.iter().any(|n| padded.contains(&format!(" {n} ")))
}

fn yes_no(v: Option<bool>) -> Option<String> {
    v.map(|b| if b { "Yes" } else { "No" }.to_owned())
}

fn text(s: &str) -> Option<String> {
    let s = s.trim();
    (!s.is_empty()).then(|| s.to_owned())
}

/// The profile's value for a question, by what it asks.
fn from_profile(p: &Profile, q: &str) -> Option<String> {
    let id = &p.identity;
    let auth = &p.work_auth;
    let school = p.education.first();
    let job = p.experience.first();
    // Contact and identity. Email before address ("email address").
    if has(q, &["email", "e mail"]) {
        return text(&p.contact.email);
    }
    if has(q, &["country code", "phone country", "dialing code"]) {
        return text(&p.contact.phone_country_code);
    }
    if has(q, &["phone", "mobile", "telephone", "cell", "phone number"]) {
        return text(&p.contact.phone);
    }
    if has(q, &["preferred name", "preferred first name", "nickname"]) {
        return text(&id.preferred_name).or_else(|| text(&id.first_name));
    }
    if has(q, &["middle name", "middle initial"]) {
        return text(&id.middle_name);
    }
    if has(q, &["first name", "given name", "legal first name"]) {
        return text(&id.first_name);
    }
    if has(
        q,
        &["last name", "family name", "surname", "legal last name"],
    ) {
        return text(&id.last_name);
    }
    if has(q, &["full name", "legal name", "your name"]) || q == "name" {
        let full = format!("{} {}", id.first_name.trim(), id.last_name.trim());
        return text(&full);
    }
    if has(q, &["pronouns"]) {
        return text(&id.pronouns);
    }
    // Links.
    if has(q, &["linkedin"]) {
        return text(&p.links.linkedin);
    }
    if has(q, &["github"]) {
        return text(&p.links.github);
    }
    if has(q, &["portfolio"]) {
        return text(&p.links.portfolio).or_else(|| text(&p.links.website));
    }
    if has(q, &["website", "personal site", "personal website", "blog"]) {
        return text(&p.links.website).or_else(|| text(&p.links.portfolio));
    }
    // Work authorization: the user's own answers only.
    if has(q, &["citizenship", "country of citizenship", "citizen of"]) && !has(q, &["us citizen"])
    {
        return text(&auth.citizenship);
    }
    if has(q, &["sponsorship", "sponsor", "visa sponsorship"]) {
        let future = has(q, &["future", "in the future"]);
        let now = has(q, &["now", "currently", "today"]) || !future;
        let either = has(q, &["now or in the future", "now or future"]) || (now && future);
        let (needs_now, needs_later) = (
            auth.requires_sponsorship_now,
            auth.requires_sponsorship_future,
        );
        return match (either, future) {
            (true, _) => match (needs_now, needs_later) {
                (Some(true), _) | (_, Some(true)) => yes_no(Some(true)),
                (Some(false), Some(false)) => yes_no(Some(false)),
                _ => None,
            },
            (false, true) => yes_no(needs_later),
            (false, false) => yes_no(needs_now),
        };
    }
    if has(
        q,
        &[
            "authorized to work",
            "legally authorized",
            "eligible to work",
            "right to work",
            "authorization to work",
            "work authorization",
        ],
    ) {
        return yes_no(auth.authorized_us);
    }
    // Self-identification: explicit choices only.
    let eeo = &p.eeo;
    if has(q, &["veteran", "protected veteran"]) {
        return eeo.veteran.as_deref().and_then(text);
    }
    if has(q, &["disability", "disabled"]) {
        return eeo.disability.as_deref().and_then(text);
    }
    if has(q, &["hispanic", "latino", "latinx"]) {
        return eeo.hispanic_latino.as_deref().and_then(text);
    }
    if has(q, &["race", "ethnicity", "racial"]) {
        return eeo.race.as_deref().and_then(text);
    }
    if has(q, &["gender", "sex"]) && !has(q, &["sexual orientation", "transgender"]) {
        return eeo.gender.as_deref().and_then(text);
    }
    // Preferences.
    if has(q, &["relocate", "relocation", "relocating"]) {
        return yes_no(p.preferences.relocate);
    }
    if has(
        q,
        &[
            "start date",
            "earliest start",
            "when can you start",
            "available to start",
        ],
    ) {
        return text(&p.preferences.earliest_start);
    }
    if has(
        q,
        &[
            "salary",
            "compensation",
            "desired pay",
            "pay expectation",
            "expected pay",
        ],
    ) {
        return text(&p.preferences.salary_expectation);
    }
    if has(q, &["in office", "onsite", "on site", "in person"]) {
        return yes_no(p.preferences.in_office);
    }
    if has(
        q,
        &[
            "18 years",
            "over 18",
            "at least 18",
            "18 or older",
            "age of 18",
        ],
    ) {
        return yes_no(p.misc.over18);
    }
    if has(q, &["text message", "text messages", "sms"]) {
        return yes_no(p.preferences.text_messages);
    }
    if has(
        q,
        &[
            "how did you hear",
            "how did you find",
            "where did you hear",
            "referral source",
        ],
    ) {
        return text(&p.misc.how_did_you_hear);
    }
    // Education and work, the most recent first.
    if has(q, &["school", "university", "college", "institution"]) {
        return school.and_then(|e| text(&e.school));
    }
    if has(
        q,
        &["field of study", "major", "discipline", "area of study"],
    ) {
        return school.and_then(|e| text(&e.field));
    }
    if has(q, &["degree"]) {
        return school.and_then(|e| text(&e.degree));
    }
    if has(q, &["gpa", "grade point average"]) {
        return school.and_then(|e| text(&e.gpa));
    }
    if has(
        q,
        &[
            "graduation",
            "graduation date",
            "grad date",
            "expected graduation",
        ],
    ) {
        return school.and_then(|e| text(&e.end_date));
    }
    if has(
        q,
        &[
            "current company",
            "current employer",
            "most recent employer",
        ],
    ) {
        return job.and_then(|e| text(&e.company));
    }
    if has(
        q,
        &[
            "current title",
            "job title",
            "current position",
            "current role",
        ],
    ) {
        return job.and_then(|e| text(&e.title));
    }
    // Address, only for a short label ("State", not "Please state why").
    // Line 2 before line 1.
    let a = &p.address;
    if q.split(' ').count() > 5 {
        return None;
    }
    if has(q, &["address line 2", "apartment", "suite", "apt"]) {
        return text(&a.line2);
    }
    if has(
        q,
        &["address line 1", "street address", "street", "address"],
    ) {
        return text(&a.line1);
    }
    if has(q, &["zip", "zip code", "postal code", "postcode", "postal"]) {
        return text(&a.postal_code);
    }
    if has(q, &["state", "province", "region"]) && !has(q, &["united states"]) {
        return text(&a.state);
    }
    if has(q, &["city", "town"]) && !has(q, &["state"]) {
        return text(&a.city);
    }
    if has(
        q,
        &[
            "location",
            "where are you located",
            "city and state",
            "city state",
        ],
    ) {
        let place = [a.city.trim(), a.state.trim()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        return text(&place);
    }
    if has(q, &["country"]) {
        return text(&a.country);
    }
    None
}

/// The value as one of the field's options, when it has options.
fn pick(mut out: Answer, value: String, source: &'static str, options: &[String]) -> Answer {
    if options.is_empty() {
        out.value = Some(value);
        out.source = source;
        return out;
    }
    match choose(&value, options) {
        Some(choice) => {
            out.value = Some(choice);
            out.source = source;
        }
        None => out.why = NO_CHOICE.to_owned(),
    }
    out
}

fn words(s: &str) -> String {
    normalize_question(s)
}

/// The option meaning `value`: the same words, then for yes/no and
/// "decline" the option that starts that way, then one containing the other.
fn choose(value: &str, options: &[String]) -> Option<String> {
    let v = words(value);
    if v.is_empty() {
        return None;
    }
    let shown: Vec<(String, &String)> = options
        .iter()
        .map(|o| (words(o), o))
        .filter(|(w, _)| !w.is_empty())
        .collect();
    if let Some((_, o)) = shown.iter().find(|(w, _)| *w == v) {
        return Some((*o).clone());
    }
    if v == "yes" || v == "no" {
        return shown
            .iter()
            .find(|(w, _)| w == &v || w.starts_with(&format!("{v} ")))
            .map(|(_, o)| (*o).clone());
    }
    if has(&v, &["decline", "prefer not", "not wish", "do not want"]) {
        return shown
            .iter()
            .find(|(w, _)| {
                has(
                    w,
                    &[
                        "decline",
                        "prefer not",
                        "not wish",
                        "do not wish",
                        "choose not",
                        "i don t wish",
                        "not to answer",
                        "not to disclose",
                    ],
                )
            })
            .map(|(_, o)| (*o).clone());
    }
    if v.len() < 3 {
        return None;
    }
    let mut close = shown
        .iter()
        .filter(|(w, _)| w.len() >= 3 && (has(w, &[v.as_str()]) || has(&v, &[w.as_str()])));
    match (close.next(), close.next()) {
        (Some((_, o)), None) => Some((*o).clone()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::{Education, Profile};

    fn me() -> Profile {
        let mut p = Profile::default();
        p.identity.first_name = "Ada".into();
        p.identity.last_name = "Lovelace".into();
        p.contact.email = "ada@example.com".into();
        p.contact.phone = "555 0100".into();
        p.address.city = "Boston".into();
        p.address.state = "MA".into();
        p.links.linkedin = "https://www.linkedin.com/in/ada".into();
        p.work_auth.authorized_us = Some(true);
        p.work_auth.requires_sponsorship_now = Some(false);
        p.work_auth.requires_sponsorship_future = Some(true);
        p.eeo.gender = Some("decline".into());
        p.education.push(Education {
            school: "Northeastern University".into(),
            degree: "Master's".into(),
            ..Education::default()
        });
        p
    }

    fn field(label: &str, options: &[&str]) -> FieldIn {
        FieldIn {
            label: label.into(),
            kind: if options.is_empty() { "text" } else { "select" }.into(),
            options: options.iter().map(|o| (*o).to_owned()).collect(),
            required: true,
        }
    }

    fn value(label: &str, options: &[&str]) -> Option<String> {
        answer(&me(), &[], "Acme", &field(label, options)).value
    }

    #[test]
    fn contact_and_identity_come_from_the_profile() {
        assert_eq!(value("First Name*", &[]).as_deref(), Some("Ada"));
        assert_eq!(value("Last name", &[]).as_deref(), Some("Lovelace"));
        assert_eq!(value("Full name", &[]).as_deref(), Some("Ada Lovelace"));
        assert_eq!(
            value("Email address", &[]).as_deref(),
            Some("ada@example.com")
        );
        assert_eq!(value("Phone", &[]).as_deref(), Some("555 0100"));
        assert_eq!(
            value("Current location", &[]).as_deref(),
            Some("Boston, MA")
        );
        assert_eq!(
            value("LinkedIn Profile", &[]).as_deref(),
            Some("https://www.linkedin.com/in/ada")
        );
        assert_eq!(
            value("School", &[]).as_deref(),
            Some("Northeastern University")
        );
    }

    #[test]
    fn work_authorization_uses_only_the_users_answers() {
        assert_eq!(
            value(
                "Are you legally authorized to work in the US?",
                &["Yes", "No"]
            )
            .as_deref(),
            Some("Yes")
        );
        assert_eq!(
            value("Will you now require sponsorship?", &[]).as_deref(),
            Some("No")
        );
        assert_eq!(
            value("Will you in the future require visa sponsorship?", &[]).as_deref(),
            Some("Yes")
        );
        assert_eq!(
            value(
                "Will you now or in the future require sponsorship?",
                &["Yes, I will", "No, I will not"]
            )
            .as_deref(),
            Some("Yes, I will")
        );
        // Not answered on the board: left to the user.
        let mut p = me();
        p.work_auth.authorized_us = None;
        let a = answer(
            &p,
            &[],
            "Acme",
            &field("Are you authorized to work in the US?", &[]),
        );
        assert_eq!(a.value, None);
        assert_eq!(a.why, NOT_KNOWN);
    }

    #[test]
    fn self_identification_is_only_an_explicit_choice() {
        assert_eq!(
            value("Gender", &["Male", "Female", "I don't wish to answer"]).as_deref(),
            Some("I don't wish to answer")
        );
        assert_eq!(value("Race", &["White", "Asian"]), None);
        assert_eq!(value("Veteran status", &[]), None);
    }

    #[test]
    fn agreements_and_essays_are_left_to_the_user() {
        let a = answer(
            &me(),
            &[],
            "Acme",
            &field("I acknowledge that the information is true", &[]),
        );
        assert_eq!((a.value, a.why.as_str()), (None, YOURS));
        let a = answer(
            &me(),
            &[],
            "Acme",
            &field("Why do you want to work at Acme?", &[]),
        );
        assert_eq!((a.value, a.why.as_str()), (None, OWN_WORDS));
        let a = answer(&me(), &[], "Acme", &field("Favourite colour", &[]));
        assert_eq!((a.value, a.why.as_str()), (None, NOT_KNOWN));
    }

    #[test]
    fn a_saved_answer_wins_and_a_company_answer_only_for_its_company() {
        let saved = vec![
            Saved {
                question: "Why do you want to work at Acme?".into(),
                answer: "Global answer".into(),
                company: String::new(),
            },
            Saved {
                question: "why do you want to work at acme".into(),
                answer: "For Acme".into(),
                company: "Acme, Inc.".into(),
            },
        ];
        let f = field("Why do you want to work at Acme?*", &[]);
        assert_eq!(
            answer(&me(), &saved, "acme", &f).value.as_deref(),
            Some("For Acme")
        );
        assert_eq!(
            answer(&me(), &saved, "Globex", &f).value.as_deref(),
            Some("Global answer")
        );
        let a = answer(&me(), &saved, "acme", &f);
        assert_eq!(a.source, "answers");
    }

    #[test]
    fn a_value_with_no_matching_choice_is_left_empty() {
        let a = answer(
            &me(),
            &[],
            "Acme",
            &field("State", &["California", "New York"]),
        );
        assert_eq!(a.value, None);
        assert_eq!(a.why, NO_CHOICE);
        assert_eq!(
            value("Degree", &["Bachelor's", "Master's", "PhD"]).as_deref(),
            Some("Master's")
        );
    }

    #[test]
    fn a_file_field_points_at_the_resume() {
        let mut f = field("Resume/CV", &[]);
        f.kind = "file".into();
        let a = answer(&me(), &[], "Acme", &f);
        assert_eq!((a.value, a.source), (None, "resume"));
    }

    #[test]
    fn at_most_max_fields_are_answered() {
        let many: Vec<FieldIn> = (0..MAX_FIELDS + 5).map(|_| field("Email", &[])).collect();
        assert_eq!(answer_all(&me(), &[], "Acme", &many).len(), MAX_FIELDS);
    }
}
