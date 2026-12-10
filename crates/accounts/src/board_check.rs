//! The board's AI check: for US-board postings the rules couldn't settle,
//! an open model on Groq reads the sentences about where the job is and
//! about visas, and says whether a person living in the US can take it and
//! whether it refuses sponsorship or needs citizenship
//! (`crates/api/src/board_check.rs`, `POST /api/cron/board-check`,
//! `migrations/022_board_ai_check.sql`).
//!
//! The rules (src/services/geo.js, classifier.js, clearance.js) run first and
//! hide most such postings on their own; this catches the phrasings they
//! can't read ("Location: LATAM", "you'll need the right to work in Canada",
//! "we can only consider candidates with permanent work authorization").
//!
//! Guarded the way [`crate::match_review`] is: only excerpts are sent (the
//! sentences that mention a place or a visa, never the whole posting), and a
//! verdict that hides a job counts only when it quotes the excerpt it was
//! given. A made-up or paraphrased quote leaves the job shown.

use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};

/// Bumped when the instructions or the excerpts change: postings read by an
/// older version are read again.
pub const VERSION: u32 = 1;

/// Postings in one request. Groq's free tier counts tokens a minute (6,000
/// on most models), so a request stays near 2,500.
pub const BATCH: usize = 8;

/// The most of one posting's excerpts sent.
const MAX_EXCERPT: usize = 1_100;
/// The most of one sentence kept, around its keyword.
const MAX_SENTENCE: usize = 280;
/// A quote shorter than this proves nothing ("no").
const MIN_QUOTE: usize = 12;

/// One posting as the check reads it.
#[derive(Debug, Clone)]
pub struct Posting {
    pub id: i32,
    pub title: String,
    pub company: String,
    pub location: String,
    pub description: String,
}

/// What the check decided for one posting. Only `us == Some(false)` and a
/// non-empty `restriction` change what the board shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verdict {
    pub id: i32,
    /// `Some(true)` open to someone in the US, `Some(false)` abroad (with a
    /// quote), `None` unsure.
    pub us: Option<bool>,
    /// ISO 3166 alpha-2, when the model named one.
    pub country: Option<String>,
    /// `""`, `"NO_SPONSORSHIP"`, `"CITIZENSHIP"` or `"CLEARANCE"`.
    pub restriction: &'static str,
    /// The posting's words the verdict rests on.
    pub note: Option<String>,
}

impl Verdict {
    /// A posting with nothing worth sending: read, nothing changes.
    pub fn nothing(id: i32) -> Self {
        Self {
            id,
            us: None,
            country: None,
            restriction: "",
            note: None,
        }
    }
}

static RELEVANT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:sponsor\w*|visas?|h-?1-?b|opt|cpt|stem opt|f-?1|green ?cards?|permanent (?:resident|residence|work)|citizens?(?:hip)?|u\.?s\.? persons?|itar|export control\w*|clearances?|polygraph|work(?:ing)? authori[sz]ation|authori[sz]ed to work|eligib\w* to work|right to work|work permit|legally (?:able|allowed|permitted) to work|based (?:in|out of)|located in|locations?|reside\w*|relocat\w*|time ?zones?|remote\w*|on-?site|hybrid|in-office|countr(?:y|ies)|nationals?|anywhere)\b",
    )
    .expect("relevant pattern")
});

/// Equal-opportunity and E-Verify boilerplate: it names citizenship and work
/// authorization but says nothing about this job.
static BOILERPLATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:regardless of|without regard|discriminat\w*|equal (?:employment )?opportunity|protected (?:veteran|characteristic|status|class)|e-?verify|reasonable accommodation|affirmative action|pay transparency|know your rights|fair chance|arrest (?:or|and) conviction)\b")
        .expect("boilerplate pattern")
});

static SENTENCE_END: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[.!?;]\s+|\n+|\s+[•·▪●]\s+").expect("sentence pattern"));

/// The sentences of `description` that mention a place or a visa, cut to a
/// sentence's worth around the keyword, at most [`MAX_EXCERPT`] characters
/// in all. Empty when there are none: such a posting is not sent.
pub fn excerpts(description: &str) -> Vec<String> {
    let text = description.replace('\r', "");
    let mut out: Vec<String> = Vec::new();
    let mut used = 0usize;
    for raw in SENTENCE_END.split(&text) {
        let sentence = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        let Some(hit) = RELEVANT.find(&sentence) else {
            continue;
        };
        if BOILERPLATE.is_match(&sentence) {
            continue;
        }
        let cut = around(&sentence, hit.start(), MAX_SENTENCE);
        if cut.chars().count() < 8 || out.iter().any(|s| s == &cut) {
            continue;
        }
        let n = cut.chars().count();
        if used + n > MAX_EXCERPT {
            break;
        }
        used += n;
        out.push(cut);
    }
    out
}

/// At most `max` characters of `s`, on word boundaries, keeping the byte
/// offset `at` inside.
fn around(s: &str, at: usize, max: usize) -> String {
    let chars: Vec<(usize, char)> = s.char_indices().collect();
    if chars.len() <= max {
        return s.to_owned();
    }
    let at_char = chars.iter().position(|(b, _)| *b >= at).unwrap_or(0);
    let start = at_char.saturating_sub(max / 3);
    let end = (start + max).min(chars.len());
    let mut piece: String = chars[start..end].iter().map(|(_, c)| c).collect();
    if start > 0 {
        piece = match piece.split_once(' ') {
            Some((_, rest)) => rest.to_owned(),
            None => piece,
        };
    }
    if end < chars.len()
        && let Some((head, _)) = piece.rsplit_once(' ')
    {
        piece = head.to_owned();
    }
    piece.trim().to_owned()
}

pub const RULES: &str = r#"You check job postings for a US job board. Its users live in the United States, and many need an employer to sponsor a work visa (H-1B). For each posting you get its title, company, location and the sentences from it that mention a place or a visa. Judge only from those words; never from what you know about the company.

For each posting answer:
- us_ok: "yes" if a person living in the United States can hold this job: it is in the US, or remote and open to people in the US. "no" if the posting puts the job in another country, or limits it to people living outside the US (for example "remote within India", "must be based in Canada", "Location: LATAM", "open to candidates in Europe only"). "unsure" if it doesn't say, or says both.
- country: the ISO 3166 alpha-2 code of the one country the posting puts the job in ("US", "IN", "CA", "GB"...), or "" if it names none or several.
- sponsorship: "no" if it says the employer will not sponsor a work visa, or that applicants must be able to work in the US without sponsorship now or in the future, or that it only considers people with permanent work authorization. "yes" if it says it sponsors or will consider sponsoring. "unstated" otherwise. "Must be authorized to work in the US" alone is "unstated": visa holders are authorized too.
- citizenship: true only if the job requires US citizenship, a green card or permanent residence, "US person" status (ITAR), or a security clearance. Equal-opportunity wording ("regardless of citizenship") is false.
- evidence: when us_ok is "no", sponsorship is "no" or citizenship is true, copy the shortest exact words from the posting's sentences that show it, at most 200 characters, unchanged. Otherwise "".

Answer with JSON only: {"jobs":[{"id":<the posting's id>,"us_ok":"yes|no|unsure","country":"","sponsorship":"no|yes|unstated","citizenship":false,"evidence":""}]}, one entry for every posting, with the ids given."#;

/// The user message: one block per posting.
pub fn prompt(batch: &[(Posting, Vec<String>)]) -> String {
    let mut out = String::from("Postings:\n");
    for (p, lines) in batch {
        out.push_str(&format!(
            "\n### id {}\nTitle: {}\nCompany: {}\nLocation: {}\nSentences:\n",
            p.id,
            one_line(&p.title, 200),
            one_line(&p.company, 120),
            one_line(
                if p.location.trim().is_empty() {
                    "(none given)"
                } else {
                    &p.location
                },
                200
            ),
        ));
        for l in lines {
            out.push_str("- ");
            out.push_str(l);
            out.push('\n');
        }
    }
    out
}

fn one_line(s: &str, max: usize) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "jobs": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "integer" },
                        "us_ok": { "type": "string", "enum": ["yes", "no", "unsure"] },
                        "country": { "type": "string" },
                        "sponsorship": { "type": "string", "enum": ["no", "yes", "unstated"] },
                        "citizenship": { "type": "boolean" },
                        "evidence": { "type": "string" },
                    },
                    "required": ["id", "us_ok", "country", "sponsorship", "citizenship", "evidence"],
                    "additionalProperties": false,
                },
            },
        },
        "required": ["jobs"],
        "additionalProperties": false,
    })
}

/// GPT-OSS on Groq refuses `reasoning_format`; its reasoning is left out of
/// the reply with `include_reasoning` instead, and kept short.
fn gpt_oss(model: &str) -> bool {
    model.to_ascii_lowercase().contains("gpt-oss")
}

/// The chat completion body (Groq, OpenAI-compatible) for one batch.
pub fn chat_body(model: &str, batch: &[(Posting, Vec<String>)]) -> Value {
    // GPT-OSS's reasoning counts against the answer's token limit.
    let room = if gpt_oss(model) { 2048 } else { 1024 };
    let mut body = json!({
        "model": model,
        "messages": [
            { "role": "system", "content": RULES },
            { "role": "user", "content": prompt(batch) },
        ],
        "response_format": {
            "type": "json_schema",
            "json_schema": { "name": "board_check", "strict": true, "schema": schema() },
        },
        "temperature": 0,
        "max_completion_tokens": 120 * batch.len() + room,
    });
    if gpt_oss(model) {
        body["include_reasoning"] = json!(false);
        body["reasoning_effort"] = json!("low");
    } else if crate::drafting::reasons(model) {
        body["reasoning_format"] = json!("hidden");
    }
    body
}

#[derive(Deserialize)]
struct Reply {
    jobs: Vec<Item>,
}

#[derive(Deserialize)]
struct Item {
    id: i64,
    #[serde(default)]
    us_ok: String,
    #[serde(default)]
    country: String,
    #[serde(default)]
    sponsorship: String,
    #[serde(default)]
    citizenship: bool,
    #[serde(default)]
    evidence: String,
}

fn squash(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_alphanumeric() {
                c.to_lowercase().next().unwrap_or(c)
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// `quote` appears in `sent` (whole words, case and punctuation ignored).
fn quoted(sent: &str, quote: &str) -> bool {
    let q = squash(quote);
    q.chars().count() >= MIN_QUOTE && format!(" {} ", squash(sent)).contains(&format!(" {q} "))
}

static CLEARANCE_WORDS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:clearance|ts/sci|top secret|secret|polygraph)\b")
        .expect("clearance pattern")
});

/// The verdicts in a model's answer, checked against what was sent. A
/// posting the answer leaves out gets no verdict (it is read again next
/// time); `None` when the answer isn't the JSON asked for.
const STATE_CODES: [&str; 51] = [
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS",
    "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY",
    "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV",
    "WI", "WY", "DC",
];
/// Lowercase; Georgia is left out (also a country).
const STATE_NAMES: [&str; 50] = [
    "alabama",
    "alaska",
    "arizona",
    "arkansas",
    "california",
    "colorado",
    "connecticut",
    "delaware",
    "florida",
    "hawaii",
    "idaho",
    "illinois",
    "indiana",
    "iowa",
    "kansas",
    "kentucky",
    "louisiana",
    "maine",
    "maryland",
    "massachusetts",
    "michigan",
    "minnesota",
    "mississippi",
    "missouri",
    "montana",
    "nebraska",
    "nevada",
    "new hampshire",
    "new jersey",
    "new mexico",
    "new york",
    "north carolina",
    "north dakota",
    "ohio",
    "oklahoma",
    "oregon",
    "pennsylvania",
    "rhode island",
    "south carolina",
    "south dakota",
    "tennessee",
    "texas",
    "utah",
    "vermont",
    "virginia",
    "washington",
    "west virginia",
    "wisconsin",
    "wyoming",
    "district of columbia",
];
/// Canada's province codes: "Vancouver, BC, CA" is Canada, not California.
const PROVINCE_CODES: [&str; 13] = [
    "AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT",
];

static US_NAMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:usa|united states)\b|\bU\.S\.|^\s*US\s?[-–]").expect("US words")
});

/// Whether a location names the United States or a state in its own words
/// ("Pittsburgh, PA", "Austin, Texas", "Remote, USA", "US-CA-Dublin"): the
/// board's rules put such a posting in the US, and the AI's "abroad" doesn't
/// override that. A bare "Remote" names nothing (src/services/geo.js
/// `namesUSPlace` is the same rule).
pub fn names_us_place(location: &str) -> bool {
    if US_NAMED.is_match(location) {
        return true;
    }
    let parts: Vec<&str> = location
        .split([',', ';', '|', '(', ')', '/'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let first = |p: &str| p.split_whitespace().next().unwrap_or("").to_owned();
    let canadian = parts
        .iter()
        .any(|p| PROVINCE_CODES.contains(&first(p).as_str()));
    parts.iter().any(|p| {
        let w = first(p);
        w == "US"
            || (STATE_CODES.contains(&w.as_str()) && !(canadian && w == "CA"))
            || STATE_NAMES.contains(&p.to_lowercase().as_str())
    })
}

mod places;

static LOCATION_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:job |work )?location\s*:\s*(.+)").expect("location line")
});
static ABROAD_PLACE: LazyLock<Regex> = LazyLock::new(|| {
    let names: Vec<String> = places::ABROAD.iter().map(|p| regex::escape(p)).collect();
    regex::RegexBuilder::new(&format!(
        r"(?i)(?:^|[^\p{{L}}\p{{N}}])(?:{})(?:$|[^\p{{L}}\p{{N}}])",
        names.join("|")
    ))
    .size_limit(64 << 20)
    .build()
    .expect("places abroad")
});
/// "US" or "America" as a word, in capitals.
static US_WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(?:US|America)\b").expect("US word"));

/// A line of the posting that states the job's location, abroad, and names
/// no US place: "Location: India Chennai (5 days/week)". Such a line places
/// the job abroad even when the location field names a US state (Appian's
/// "McLean, Virginia", its headquarters, on a job in Chennai).
fn location_line_abroad(line: &str) -> bool {
    let Some(place) = LOCATION_LINE.captures(line).and_then(|c| c.get(1)) else {
        return false;
    };
    let place = place.as_str();
    ABROAD_PLACE.is_match(place) && !names_us_place(place) && !US_WORD.is_match(place)
}

pub fn read_reply(raw: &str, batch: &[(Posting, Vec<String>)]) -> Option<Vec<Verdict>> {
    let text = raw.trim();
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    let reply: Reply = serde_json::from_str(text.get(start..=end)?).ok()?;
    let mut out = Vec::new();
    for (p, lines) in batch {
        let Some(item) = reply.jobs.iter().find(|i| i.id == i64::from(p.id)) else {
            continue;
        };
        // What the model was shown: the hiding verdicts must quote it.
        let shown = format!("{}\n{}", p.location, lines.join("\n"));
        let evidence: String = item.evidence.trim().chars().take(240).collect();
        let proven = quoted(&shown, &evidence);
        let country = item.country.trim().to_ascii_uppercase();
        let country = (country.len() == 2 && country.bytes().all(|b| b.is_ascii_uppercase()))
            .then_some(country);
        // "Abroad" counts only where the location leaves it open: not on a
        // location that names a US place ("Pittsburgh, PA" whose posting
        // mentions UK work rights for another office) unless the quote is the
        // posting's own "Location:" line abroad, and never when the model
        // itself says the country is the US.
        let location_line = lines
            .iter()
            .any(|l| location_line_abroad(l) && quoted(l, &evidence));
        let abroad_ok =
            country.as_deref() != Some("US") && (!names_us_place(&p.location) || location_line);
        let us = match item.us_ok.as_str() {
            "yes" => Some(true),
            "no" if proven && abroad_ok => Some(false),
            _ => None,
        };
        let restriction = if item.citizenship && proven {
            if CLEARANCE_WORDS.is_match(&evidence) {
                "CLEARANCE"
            } else {
                "CITIZENSHIP"
            }
        } else if item.sponsorship == "no" && proven {
            "NO_SPONSORSHIP"
        } else {
            ""
        };
        let hides = us == Some(false) || !restriction.is_empty();
        out.push(Verdict {
            id: p.id,
            us,
            country,
            restriction,
            note: hides.then_some(evidence),
        });
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn posting(id: i32, location: &str, description: &str) -> Posting {
        Posting {
            id,
            title: "Software Engineer".into(),
            company: "Acme".into(),
            location: location.into(),
            description: description.into(),
        }
    }

    #[test]
    fn excerpts_keep_place_and_visa_sentences_and_drop_boilerplate() {
        let d = "We build payments. You will write Rust and Go. This role is fully remote within India. \
                 We are unable to sponsor visas for this role. \
                 We are an equal opportunity employer and do not discriminate on the basis of citizenship. \
                 Benefits include lunch.";
        let got = excerpts(d);
        assert_eq!(
            got,
            vec![
                "This role is fully remote within India".to_string(),
                "We are unable to sponsor visas for this role".to_string(),
            ]
        );
    }

    #[test]
    fn a_posting_with_nothing_relevant_has_no_excerpts() {
        assert!(
            excerpts("We build payments. You will write Rust. Benefits include lunch.").is_empty()
        );
        assert!(excerpts("").is_empty());
    }

    #[test]
    fn excerpts_stay_within_the_budget() {
        let sentence =
            "Candidates must be based in the United States and able to travel to the office "
                .repeat(8);
        let d = (0..40)
            .map(|i| format!("{sentence} number {i}."))
            .collect::<Vec<_>>()
            .join(" ");
        let got = excerpts(&d);
        let total: usize = got.iter().map(|s| s.chars().count()).sum();
        assert!(!got.is_empty() && total <= MAX_EXCERPT, "{total}");
        assert!(got.iter().all(|s| s.chars().count() <= MAX_SENTENCE));
    }

    #[test]
    fn the_body_asks_for_strict_json_at_temperature_zero() {
        let p = posting(7, "Remote", "Remote within India.");
        let lines = excerpts(&p.description);
        let body = chat_body("qwen/qwen3.8-27b", &[(p, lines)]);
        assert_eq!(
            body["response_format"]["json_schema"]["strict"],
            json!(true)
        );
        assert_eq!(body["temperature"], json!(0));
        assert_eq!(body["reasoning_format"], json!("hidden"));
        let user = body["messages"][1]["content"].as_str().unwrap();
        assert!(user.contains("### id 7") && user.contains("- Remote within India"));
    }

    #[test]
    fn gpt_oss_gets_include_reasoning_not_reasoning_format() {
        let p = posting(7, "Remote", "Remote within India.");
        let lines = excerpts(&p.description);
        let body = chat_body("openai/gpt-oss-120b", &[(p, lines)]);
        assert!(body.get("reasoning_format").is_none(), "{body}");
        assert_eq!(body["include_reasoning"], json!(false));
        assert_eq!(body["reasoning_effort"], json!("low"));
        assert_eq!(
            body["response_format"]["json_schema"]["strict"],
            json!(true)
        );
        assert_eq!(body["max_completion_tokens"], json!(120 + 2048));
    }

    fn batch() -> Vec<(Posting, Vec<String>)> {
        [
            posting(
                1,
                "Remote",
                "This role is fully remote within India. Join our team.",
            ),
            posting(
                2,
                "Austin, TX",
                "We are unable to sponsor visas for this role.",
            ),
            posting(
                3,
                "Remote",
                "Applicants must hold an active Secret clearance.",
            ),
            posting(
                4,
                "New York, NY",
                "Hybrid, three days a week in our office.",
            ),
        ]
        .into_iter()
        .map(|p| {
            let l = excerpts(&p.description);
            (p, l)
        })
        .collect()
    }

    #[test]
    fn quoted_verdicts_hide_and_unquoted_ones_do_not() {
        let raw = r#"```json
        {"jobs":[
          {"id":1,"us_ok":"no","country":"in","sponsorship":"unstated","citizenship":false,"evidence":"fully remote within India"},
          {"id":2,"us_ok":"yes","country":"US","sponsorship":"no","citizenship":false,"evidence":"unable to sponsor visas"},
          {"id":3,"us_ok":"yes","country":"US","sponsorship":"unstated","citizenship":true,"evidence":"must hold an active Secret clearance"},
          {"id":4,"us_ok":"no","country":"CA","sponsorship":"no","citizenship":true,"evidence":"must be based in Toronto"}
        ]}
        ```"#;
        let got = read_reply(raw, &batch()).unwrap();
        assert_eq!(got.len(), 4);
        assert_eq!(got[0].us, Some(false));
        assert_eq!(got[0].country.as_deref(), Some("IN"));
        assert_eq!(got[0].note.as_deref(), Some("fully remote within India"));
        assert_eq!(
            (got[1].us, got[1].restriction),
            (Some(true), "NO_SPONSORSHIP")
        );
        assert_eq!(got[2].restriction, "CLEARANCE");
        // The model's quote isn't in posting 4: nothing is hidden.
        assert_eq!(
            (got[3].us, got[3].restriction, got[3].note.as_deref()),
            (None, "", None)
        );
    }

    #[test]
    fn a_missing_posting_gets_no_verdict_and_junk_is_refused() {
        let raw = r#"{"jobs":[{"id":2,"us_ok":"yes","country":"US","sponsorship":"unstated","citizenship":false,"evidence":""}]}"#;
        let got = read_reply(raw, &batch()).unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(
            got[0],
            Verdict {
                id: 2,
                us: Some(true),
                country: Some("US".into()),
                restriction: "",
                note: None
            }
        );
        assert!(read_reply("I can't help with that.", &batch()).is_none());
        // An id that wasn't sent is ignored.
        let raw = r#"{"jobs":[{"id":99,"us_ok":"no","country":"","sponsorship":"no","citizenship":true,"evidence":"x"}]}"#;
        assert!(read_reply(raw, &batch()).unwrap().is_empty());
    }

    #[test]
    fn a_short_quote_proves_nothing() {
        let raw = r#"{"jobs":[{"id":2,"us_ok":"yes","country":"US","sponsorship":"no","citizenship":false,"evidence":"sponsor"}]}"#;
        assert_eq!(read_reply(raw, &batch()).unwrap()[0].restriction, "");
    }

    #[test]
    fn a_us_location_is_never_hidden_as_abroad() {
        // Live 2026-12-10: Confluence Technologies, "Pittsburgh, PA", hidden
        // over a line about UK work rights.
        let p = posting(
            9,
            "Pittsburgh, PA",
            "You must have the right to work in the UK for our London office.",
        );
        let lines = excerpts(&p.description);
        let batch = vec![(p, lines)];
        let raw = r#"{"jobs":[{"id":9,"us_ok":"no","country":"GB","sponsorship":"unstated","citizenship":false,"evidence":"right to work in the UK"}]}"#;
        let v = &read_reply(raw, &batch).unwrap()[0];
        assert_eq!((v.us, v.note.as_deref()), (None, None));
        // The model naming the US as the country can't hide it either.
        let p = posting(
            10,
            "Remote",
            "Remote. You must have the right to work in the UK.",
        );
        let lines = excerpts(&p.description);
        let batch = vec![(p, lines)];
        let raw = r#"{"jobs":[{"id":10,"us_ok":"no","country":"US","sponsorship":"unstated","citizenship":false,"evidence":"right to work in the UK"}]}"#;
        assert_eq!(read_reply(raw, &batch).unwrap()[0].us, None);
        // A location that names no US place still can be.
        let p = posting(
            11,
            "Newcastle upon Tyne , Tyne and Wear, Remote",
            "Whilst this is primarily a remote role, ad-hoc travel may be required.",
        );
        let lines = excerpts(&p.description);
        let batch = vec![(p, lines)];
        let raw = r#"{"jobs":[{"id":11,"us_ok":"no","country":"GB","sponsorship":"unstated","citizenship":false,"evidence":"Newcastle upon Tyne"}]}"#;
        assert_eq!(read_reply(raw, &batch).unwrap()[0].us, Some(false));
    }

    #[test]
    fn us_places_are_named_by_state_country_or_us_prefix() {
        for loc in [
            "Pittsburgh, PA",
            "Sunnyvale, CA 94086",
            "Austin, Texas",
            "Remote, USA",
            "Remote - United States",
            "US-CA-Dublin",
            "New York, NY; London, UK",
            "Washington, D.C. (DC)",
        ] {
            assert!(names_us_place(loc), "{loc}");
        }
        for loc in [
            "Remote",
            "Vancouver, BC, CA",
            "Newcastle upon Tyne , Tyne and Wear, Remote",
            "IN-HYD-SAR1",
            "Tbilisi, Georgia",
            "Bangalore, India",
        ] {
            assert!(!names_us_place(loc), "{loc}");
        }
    }

    #[test]
    fn a_location_line_abroad_still_hides_a_us_named_location() {
        // Live 2026-12-10: Appian, "McLean, Virginia" (its headquarters), on a
        // job whose posting says it is in Chennai.
        let p = posting(
            12,
            "McLean, Virginia",
            "Senior Software Engineer\nLocation: India Chennai (5 days/week)\nYou will build our platform.",
        );
        let lines = excerpts(&p.description);
        let batch = vec![(p, lines)];
        let raw = r#"{"jobs":[{"id":12,"us_ok":"no","country":"IN","sponsorship":"unstated","citizenship":false,"evidence":"Location: India Chennai (5 days/week)"}]}"#;
        let v = &read_reply(raw, &batch).unwrap()[0];
        assert_eq!(v.us, Some(false));
        assert_eq!(
            v.note.as_deref(),
            Some("Location: India Chennai (5 days/week)")
        );
        // Confluence-style: a quote that isn't a location line keeps the US job.
        let p = posting(
            13,
            "Pittsburgh, PA",
            "Location: Pittsburgh, PA\nYou must have the right to work in the UK for our London office.",
        );
        let lines = excerpts(&p.description);
        let batch = vec![(p, lines)];
        let raw = r#"{"jobs":[{"id":13,"us_ok":"no","country":"GB","sponsorship":"unstated","citizenship":false,"evidence":"right to work in the UK"}]}"#;
        assert_eq!(read_reply(raw, &batch).unwrap()[0].us, None);
        // A location line that also names a US place doesn't count.
        for line in [
            "Location: Chennai, India or Austin, Texas",
            "Location: anywhere in the US or India",
            "Location: Pittsburgh, PA",
            "Work Location: Remote",
            "You will work with teams in India",
        ] {
            assert!(!location_line_abroad(line), "{line}");
        }
        for line in [
            "Location: India Chennai (5 days/week)",
            "Job Location: Bengaluru, Karnataka",
            "Work location: Toronto, Ontario (hybrid)",
        ] {
            assert!(location_line_abroad(line), "{line}");
        }
    }
}
