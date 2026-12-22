//! The voice conversation's AI (`voice.rs`): a Groq model reads a sentence
//! said to Siri (or typed into the board's "Try it here" box), with the list
//! of jobs just read out, and turns it into one of the board's commands
//! ([`Intent`]). A question about a job ("does number 2 sponsor visas?",
//! "what skills does it need?") it answers from the job's posting.
//!
//! The keyword rules (`speech.rs`) still answer the short replies they can't
//! get wrong ("yes", "more", "queue them"), and take over whenever the AI is
//! off (no `GROQ_API_KEY`), out of its daily share, slow, or answers with
//! something that isn't a command.
//!
//! The models are `VOICE_MODELS` (comma-separated Groq ids), by default
//! [`DEFAULT_MODELS`], tried in order: a model Groq retired, refused or rate
//! limited hands over to the next. They aren't the drafts', the board
//! check's or tailoring's models, so each of those keeps its own free quota.
//! At most `VOICE_AI_PER_DAY` requests a model a day (default
//! [`DEFAULT_PER_DAY`]), counted in `usage_counters`. What was said is never
//! logged: `accounts::groq` logs statuses and token counts only.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use accounts::groq;
use db::alerts::JobRow;

use crate::AppState;
use crate::speech::{self, Ask, Intent, MAX_MINUTES, Target, Window};

/// Fast models with their own free quotas on Groq, in the order tried.
pub const DEFAULT_MODELS: [&str; 2] = [
    "meta-llama/llama-4-scout-17b-16e-instruct",
    "llama-3.1-8b-instant",
];
const DEFAULT_PER_DAY: i64 = 900;
const MAX_MODELS: usize = 3;
/// Reading one sentence, every model together: Siri waits.
const UNDERSTAND_TIME: Duration = Duration::from_secs(6);
/// Answering one question about jobs.
const ANSWER_TIME: Duration = Duration::from_secs(9);
/// The same for Alexa, which gives up on a skill after 8 seconds in all.
const QUICK_UNDERSTAND_TIME: Duration = Duration::from_millis(3000);
const QUICK_ANSWER_TIME: Duration = Duration::from_millis(4000);

/// How long the AI may take: Siri waits longer than Alexa.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Pace {
    #[default]
    Normal,
    /// Alexa: the whole answer must be back within 8 seconds.
    Quick,
}

impl Pace {
    fn understand(self) -> Duration {
        match self {
            Pace::Normal => UNDERSTAND_TIME,
            Pace::Quick => QUICK_UNDERSTAND_TIME,
        }
    }

    fn answer(self) -> Duration {
        match self {
            Pace::Normal => ANSWER_TIME,
            Pace::Quick => QUICK_ANSWER_TIME,
        }
    }
}
/// Characters of postings sent with one question, shared by its jobs.
const POSTING_CHARS: usize = 9000;
/// The longest answer read out.
const ANSWER_CHARS: usize = 600;
/// A question takes at most this many jobs ("which of these are remote?").
pub const ASK_MAX_JOBS: usize = 5;

/// The board's roles and levels, as `speech.rs` names them.
const ROLES: [&str; 8] = [
    "SWE", "MLE", "AI", "DS", "DATA_ENG", "SRE", "SECURITY", "MOBILE",
];
const LEVELS: [&str; 3] = ["entry", "early", "mid"];

/// Words that make a short sentence worth the AI anyway: questions, which
/// the keyword rules would read as a search or as "tell me about".
const QUESTION_WORDS: &[&str] = &[
    "what",
    "whats",
    "which",
    "who",
    "why",
    "how",
    "when",
    "where",
    "does",
    "do",
    "is",
    "are",
    "can",
    "salary",
    "pay",
    "visa",
    "visas",
    "sponsor",
    "sponsors",
    "remote",
    "skills",
    "need",
    "require",
    "requirements",
    "experience",
];

fn env_number(name: &str, default: i64) -> i64 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|n| *n > 0)
        .unwrap_or(default)
}

/// The voice models, in order: `VOICE_MODELS` when it names a valid one,
/// else [`DEFAULT_MODELS`]. Never the tailoring model, which is reserved.
pub fn models(listed: &str, reserved: &str) -> Vec<String> {
    let mut list: Vec<String> = listed
        .split(',')
        .map(str::trim)
        .filter(|m| groq::valid_model(m))
        .map(str::to_owned)
        .collect();
    if list.is_empty() {
        list = DEFAULT_MODELS.iter().map(|m| (*m).to_owned()).collect();
    }
    let mut seen = HashSet::new();
    list.retain(|m| m != reserved && seen.insert(m.clone()));
    list.truncate(MAX_MODELS);
    list
}

/// Whether the AI should read this sentence: not when the keyword rules
/// can't be wrong about it. A short reply with nothing left over ("yes",
/// "more", "queue number 2", "stop") stays with them; so do "stop" and
/// "skip", which end a question the user is being asked.
pub fn worth_asking(said: &str, parsed: &Intent) -> bool {
    let words = speech::words(said);
    if words.is_empty() || matches!(parsed, Intent::Hello | Intent::Bye | Intent::Skip) {
        return false;
    }
    let questioning = words.iter().any(|w| QUESTION_WORDS.contains(&w.as_str()));
    let leftover = match parsed {
        Intent::Show(ask) | Intent::Queue(Target::Matching(ask)) => !ask.words.is_empty(),
        _ => false,
    };
    words.len() > 4 || questioning || leftover
}

/// The chat completion for one request. JSON answers use Groq's JSON mode,
/// which every model there takes (strict schemas only some do).
pub fn chat_body(
    model: &str,
    messages: Value,
    json_out: bool,
    max_tokens: u32,
    temperature: f64,
) -> Value {
    let reasons = accounts::drafting::reasons(model);
    // A reasoning model's thinking counts against its answer's room.
    let room = if reasons {
        max_tokens + 1024
    } else {
        max_tokens
    };
    let mut body = json!({
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_completion_tokens": room,
    });
    if json_out {
        body["response_format"] = json!({ "type": "json_object" });
    }
    if groq::is_gpt_oss(model) {
        body["include_reasoning"] = json!(false);
        body["reasoning_effort"] = json!("low");
    } else if reasons {
        body["reasoning_format"] = json!("hidden");
    }
    body
}

/// Sends one request to the first voice model that answers within `budget`.
/// `None` when none does: no key, every model out of its share, or failing.
async fn send(
    state: &AppState,
    messages: Value,
    json_out: bool,
    max_tokens: u32,
    temperature: f64,
    budget: Duration,
) -> Option<String> {
    let client = state.groq.as_ref()?;
    let pool = state.pool().ok()?;
    let per_day = env_number("VOICE_AI_PER_DAY", DEFAULT_PER_DAY);
    let today = crate::http::today();
    let started = Instant::now();
    let listed = std::env::var("VOICE_MODELS").unwrap_or_default();
    for model in models(&listed, &state.config.drafts.tailor_model) {
        let left = budget.saturating_sub(started.elapsed());
        if left < Duration::from_secs(1) {
            break;
        }
        // Counted before sending: a refused request still spends quota.
        let used = db::bump_counter(pool, "global", &format!("voice_ai:{model}"), &today, 1)
            .await
            .ok()?;
        if used > per_day {
            continue;
        }
        let body = chat_body(&model, messages.clone(), json_out, max_tokens, temperature);
        match client.chat(&body, left).await {
            Ok(text) => return Some(text),
            Err(e) => tracing::warn!("voice ai: {model}: {e}"),
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Reading a sentence

const UNDERSTAND_RULES: &str = r#"You read one sentence a job seeker said to Siri and turn it into one command for their job board. Speech recognition makes mistakes ("cue" or "Q" means queue, "for" can be "four", "to" can be "two"), so go by what they most likely meant. Answer with only a JSON object:

{"action": "", "target": "", "numbers": [], "search": {}, "question": ""}

action, exactly one of:
- "show": find jobs. Put what they asked for in search. "What's new" or "any new jobs" is show with an empty search.
- "more": read the next jobs of the list.
- "details": the basics of one job (title, company, place, visa sponsorship, when it came in).
- "queue": add jobs to their apply queue. "Apply to", "add" and "save" mean queue too.
- "ask": any other question about a job or jobs in the list: skills, requirements, years of experience, salary, remote or not, visas, what the team does, how two compare. Put their question in question, with the job's number or company in it.
- "status": what's in their apply queue and what the apply agent did.
- "questions": answer the questions the apply agent left for them.
- "skip": skip the question they were just asked.
- "yes" or "no": a plain yes or no, for example to "Should I queue all 14?".
- "pause_alerts" or "resume_alerts": their job alerts.
- "help": what they can say.
- "bye": they're done ("stop", "that's all", "thanks, bye").
- "other": anything that isn't about their jobs or their queue, or you can't tell.

target, for details, queue and ask:
- "numbers": jobs by their number in the list. Put them in numbers: "the first three" is [1, 2, 3], "the last one" is [-1]. A job named by its company or title in the list means its number: "the Stripe one" is the Stripe job's number.
- "all": every job in the list ("them", "all of them", "these").
- "that": the job last talked about ("it", "that one").
- "search": only for queue, every job a description matches ("queue the jobs from the past hour"). Put the description in search.

search, for show and for queue with target "search":
{"minutes": null, "today": false, "yesterday": false, "role": null, "level": null, "places": [], "words": [], "any_sponsorship": false}
- minutes: how far back, in minutes: "past hour" is 60, "last 3 days" is 4320. today and yesterday for those words. Leave them null and false when no time is said.
- role: SWE, MLE, AI, DS, DATA_ENG, SRE, SECURITY, MOBILE, or null. Machine learning is MLE, data science is DS, data engineering is DATA_ENG, DevOps is SRE, iOS and Android are MOBILE.
- level: "entry" for new grad, entry level or junior; "early" for early career; "mid" for mid level; or null.
- places: each city, state or "remote" they named, one per item, as said: "Seattle", "Texas".
- words: only words that must appear in the job's title or company: a company ("Google"), a language or field ("Rust", "backend"). Never time, place, role, level or filler words.
- any_sponsorship: true only when they want jobs whether or not the company sponsors visas.

Examples:
"show me the jobs from the past hour" -> {"action":"show","search":{"minutes":60}}
"new grad machine learning jobs in Seattle today" -> {"action":"show","search":{"today":true,"role":"MLE","level":"entry","places":["Seattle"]}}
"any Google jobs" -> {"action":"show","search":{"words":["Google"]}}
"cue the second and third one" -> {"action":"queue","target":"numbers","numbers":[2,3]}
"apply to all of them" -> {"action":"queue","target":"all"}
"queue every backend job from the last 3 hours" -> {"action":"queue","target":"search","search":{"minutes":180,"words":["backend"]}}
"tell me about the Stripe one" (Stripe is number 4) -> {"action":"details","target":"numbers","numbers":[4]}
"does number 2 sponsor visas" -> {"action":"ask","target":"numbers","numbers":[2],"question":"Does number 2 sponsor visas?"}
"what skills does it need" -> {"action":"ask","target":"that","question":"What skills does this job need?"}
"which of these are remote" -> {"action":"ask","target":"all","question":"Which of these jobs are remote?"}
"how much does the Ramp job pay" (Ramp is number 1) -> {"action":"ask","target":"numbers","numbers":[1],"question":"How much does the Ramp job pay?"}
"next" -> {"action":"more"}
"yeah go ahead" -> {"action":"yes"}
"what's in my queue" -> {"action":"status"}
"what's the weather tomorrow" -> {"action":"other"}"#;

/// What the conversation is about, for the AI.
#[derive(Debug, Default)]
pub struct Context<'a> {
    /// What the last list is ("rust jobs from the last hour").
    pub label: &'a str,
    /// The jobs read out so far, with their numbers.
    pub listed: Vec<(usize, &'a JobRow)>,
    /// Jobs in the whole list.
    pub total: usize,
    /// The number of the job last talked about.
    pub focus: Option<usize>,
    /// Jobs waiting for a "yes" before they're queued.
    pub offer: Option<usize>,
}

/// The user's message: the conversation so far, then the sentence.
pub fn context_text(c: &Context<'_>, said: &str) -> String {
    let mut out = String::new();
    if c.listed.is_empty() {
        out.push_str("The list: none yet.\n");
    } else {
        out.push_str(&format!(
            "The list ({}), {} of {} read out so far:\n",
            c.label,
            c.listed.len(),
            c.total
        ));
        for (n, job) in &c.listed {
            let place = job.location.as_deref().unwrap_or("").trim();
            out.push_str(&format!(
                "{n}. {} at {}{}\n",
                crate::chat::short(job.job_title.trim(), 90),
                job.company_name.trim(),
                if place.is_empty() {
                    String::new()
                } else {
                    format!(", {}", crate::chat::short(place, 60))
                }
            ));
        }
    }
    if let Some(n) = c.focus {
        out.push_str(&format!("The job last talked about: number {n}.\n"));
    }
    if let Some(n) = c.offer {
        out.push_str(&format!(
            "Siri just asked: should I queue all {n}? (a yes or no answers it)\n"
        ));
    }
    out.push_str(&format!(
        "\nThe sentence: \"{}\"",
        said.replace(['"', '\n', '\r'], " ")
    ));
    out
}

/// Reads a sentence. `None` when the AI is off or gave no usable command:
/// the keyword rules answer then.
pub async fn understand(
    state: &AppState,
    c: &Context<'_>,
    said: &str,
    pace: Pace,
) -> Option<Intent> {
    let messages = json!([
        { "role": "system", "content": UNDERSTAND_RULES },
        { "role": "user", "content": context_text(c, said) },
    ]);
    let raw = send(state, messages, true, 300, 0.0, pace.understand()).await?;
    let intent = read_command(&raw);
    if intent.is_none() {
        tracing::warn!("voice ai: an answer that isn't a command");
    }
    intent
}

/// The JSON object in a model's answer, even inside a code fence.
fn json_part(raw: &str) -> Option<&str> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    (end > start).then(|| &raw[start..=end])
}

fn lower(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

/// Job numbers: 1 to 50, or -1 for the last; numbers given as text too.
fn numbers_of(v: &Value) -> Vec<i64> {
    let mut out = Vec::new();
    for n in v
        .get("numbers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let n = n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.round() as i64))
            .or_else(|| n.as_str().and_then(|s| s.trim().parse().ok()));
        if let Some(n) = n
            && (n == -1 || (1..=50).contains(&n))
            && !out.contains(&n)
        {
            out.push(n);
        }
    }
    out
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 60)
        .map(str::to_owned)
        .collect()
}

/// A search, as the keyword rules would have read it. The model's words go
/// through those rules too, so a role, level, place or time it left in them
/// still lands in its own field.
pub fn ask_of(search: Option<&Value>) -> Ask {
    let Some(o) = search.filter(|s| s.is_object()) else {
        return Ask::default();
    };
    let flag = |k: &str| o.get(k).and_then(Value::as_bool).unwrap_or(false);
    let pick = |k: &str, from: &[&'static str]| -> Option<&'static str> {
        let given = o.get(k).and_then(Value::as_str)?.trim();
        from.iter().find(|r| r.eq_ignore_ascii_case(given)).copied()
    };
    let minutes = o
        .get("minutes")
        .and_then(|m| m.as_f64().or_else(|| m.as_str()?.trim().parse().ok()))
        .filter(|m| m.is_finite() && *m > 0.0)
        .map(|m| (m.round() as i64).clamp(1, MAX_MINUTES));
    let window = if flag("today") {
        Some(Window::Today)
    } else if flag("yesterday") {
        Some(Window::Yesterday)
    } else {
        minutes.map(Window::Minutes)
    };
    let mut places: Vec<String> = Vec::new();
    for p in strings(o.get("places")).iter().take(4) {
        // "Seattle, WA" is Seattle: only the first place each names.
        let found = speech::ask_of(speech::words(&format!("in {p}"))).places;
        if let Some(first) = found.into_iter().next()
            && !places.contains(&first)
        {
            places.push(first);
        }
    }
    // Without "in": the rules would read whatever follows it as a city.
    let mut rest = speech::words(&strings(o.get("words")).join(" "));
    rest.retain(|w| !["in", "near", "around"].contains(&w.as_str()));
    let rest = speech::ask_of(rest);
    for p in rest.places {
        if !places.contains(&p) {
            places.push(p);
        }
    }
    Ask {
        window: window.or(rest.window),
        role: pick("role", &ROLES).or(rest.role),
        level: pick("level", &LEVELS).or(rest.level),
        places,
        words: speech::search_words(&rest.words),
        any_sponsorship: flag("any_sponsorship") || rest.any_sponsorship,
    }
}

/// Which jobs a command means. `None` for numbers without any.
fn target_of(v: &Value, searching: bool) -> Option<Target> {
    let numbers = numbers_of(v);
    Some(match lower(v, "target").as_str() {
        "all" | "them" | "listed" | "list" => Target::Listed,
        "search" | "matching" if searching => Target::Matching(ask_of(v.get("search"))),
        "numbers" | "number" => {
            if numbers.is_empty() {
                return None;
            }
            Target::Numbers(numbers)
        }
        _ if !numbers.is_empty() => Target::Numbers(numbers),
        _ => Target::That,
    })
}

/// The command in a model's answer; `None` when it makes no sense.
pub fn read_command(raw: &str) -> Option<Intent> {
    let v: Value = serde_json::from_str(json_part(raw)?).ok()?;
    Some(match lower(&v, "action").as_str() {
        "show" | "search" | "find" => Intent::Show(ask_of(v.get("search"))),
        "more" | "next" => Intent::More,
        "details" => Intent::Details(target_of(&v, false)?),
        "queue" | "apply" => Intent::Queue(target_of(&v, true)?),
        "ask" | "question" => {
            let question: String = v
                .get("question")
                .and_then(Value::as_str)
                .unwrap_or("")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if question.is_empty() {
                return None;
            }
            Intent::Ask {
                target: target_of(&v, false)?,
                question: crate::chat::short(&question, 300),
            }
        }
        "status" => Intent::Status,
        "questions" => Intent::Questions,
        "skip" => Intent::Skip,
        "yes" => Intent::Yes,
        "no" => Intent::No,
        "pause_alerts" => Intent::PauseAlerts,
        "resume_alerts" => Intent::ResumeAlerts,
        "help" => Intent::Help,
        "bye" | "stop" => Intent::Bye,
        "other" | "unclear" => Intent::Unclear,
        _ => return None,
    })
}

// ---------------------------------------------------------------------------
// Answering a question about jobs

const ANSWER_RULES: &str = "You answer a job seeker's spoken question about job postings on their job board, for Siri to read aloud. Use only the facts given for each job: never guess a salary, a requirement, a visa policy or anything else the posting doesn't say. If it doesn't say, answer that the posting doesn't mention it. Answer in one to three short sentences of plain speech: no lists, markdown, links or emojis. Name jobs by their number and company. Don't offer to do anything: the board does that.";

/// What a question is answered from, for one job.
#[derive(Debug, Default)]
pub struct JobFacts {
    pub n: usize,
    pub title: String,
    pub company: String,
    pub place: String,
    /// "sponsors visas", "doesn't sponsor visas" or "unknown", from the board.
    pub sponsorship: String,
    /// "3 hours ago".
    pub came_in: String,
    /// The posting as plain text.
    pub posting: String,
}

/// The user's message for a question: the question, then each job.
pub fn question_text(question: &str, jobs: &[JobFacts]) -> String {
    let room = POSTING_CHARS / jobs.len().max(1);
    let mut out = format!("The question: \"{}\"\n", question.replace('"', "'"));
    for j in jobs {
        let posting = j.posting.trim();
        out.push_str(&format!(
            "\nJob number {}: {} at {}\nLocation: {}\nVisa sponsorship, as the board knows it: {}\nCame in: {}\nThe posting:\n{}\n",
            j.n,
            j.title.trim(),
            j.company.trim(),
            if j.place.trim().is_empty() {
                "not given"
            } else {
                j.place.trim()
            },
            j.sponsorship,
            j.came_in,
            if posting.is_empty() {
                "(no posting text on the board)".to_owned()
            } else {
                crate::chat::short(posting, room)
            }
        ));
    }
    out
}

/// An answer fit to be read out: plain words, at most [`ANSWER_CHARS`],
/// ending at a sentence's end.
pub fn spoken_answer(raw: &str) -> Option<String> {
    let plain: String = raw
        .chars()
        .filter(|c| !matches!(c, '*' | '#' | '`' | '|'))
        .collect();
    let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    let plain = plain
        .strip_prefix("Answer:")
        .unwrap_or(&plain)
        .trim()
        .to_owned();
    if plain.is_empty() {
        return None;
    }
    if plain.chars().count() <= ANSWER_CHARS {
        return Some(plain);
    }
    let cut: String = plain.chars().take(ANSWER_CHARS).collect();
    Some(match cut.rfind(['.', '!', '?']) {
        Some(end) if end > ANSWER_CHARS / 3 => cut[..=end].to_owned(),
        _ => format!("{}…", cut.trim_end()),
    })
}

/// Answers a question about jobs from their postings; `None` when the AI is
/// off or didn't answer.
pub async fn answer(
    state: &AppState,
    question: &str,
    jobs: &[JobFacts],
    pace: Pace,
) -> Option<String> {
    let messages = json!([
        { "role": "system", "content": ANSWER_RULES },
        { "role": "user", "content": question_text(question, jobs) },
    ]);
    let raw = send(state, messages, false, 250, 0.2, pace.answer()).await?;
    spoken_answer(&raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(n: i32, title: &str, company: &str, place: &str) -> JobRow {
        JobRow {
            id: n,
            company_name: company.into(),
            job_title: title.into(),
            location: Some(place.into()),
            apply_url: "https://jobs.example/1".into(),
            date_posted: None,
            sponsorship: "YES".into(),
            role_type: "SWE".into(),
            first_seen_at: "2026-12-09T10:00:00Z".into(),
        }
    }

    #[test]
    fn the_models_skip_the_reserved_one() {
        assert_eq!(models("", "openai/gpt-oss-120b"), DEFAULT_MODELS.to_vec());
        assert_eq!(
            models(
                " a/one, openai/gpt-oss-120b, a/one, Bad Model, b/two",
                "openai/gpt-oss-120b"
            ),
            vec!["a/one".to_owned(), "b/two".to_owned()]
        );
        assert_eq!(models("a, b, c, d", "x").len(), MAX_MODELS);
    }

    #[test]
    fn short_sure_replies_stay_with_the_keyword_rules() {
        let sure = |said: &str| !worth_asking(said, &speech::parse(said));
        assert!(sure("yes"));
        assert!(sure("more"));
        assert!(sure("queue number 2"));
        assert!(sure("queue them"));
        assert!(sure("stop"));
        assert!(sure("skip"));
        assert!(sure(""));
        assert!(!sure("does number 2 sponsor visas"));
        assert!(!sure("what skills does it need"));
        assert!(!sure("can you show me some backend roles at google please"));
        assert!(!sure("zebra jobs"), "a word the rules didn't place");
    }

    #[test]
    fn commands_read_well() {
        assert_eq!(
            read_command(r#"{"action":"queue","target":"numbers","numbers":[2,"3",3,99]}"#),
            Some(Intent::Queue(Target::Numbers(vec![2, 3])))
        );
        assert_eq!(
            read_command("```json\n{\"action\":\"queue\",\"target\":\"all\"}\n```"),
            Some(Intent::Queue(Target::Listed))
        );
        assert_eq!(
            read_command(r#"{"action":"details","numbers":[-1]}"#),
            Some(Intent::Details(Target::Numbers(vec![-1])))
        );
        assert_eq!(
            read_command(r#"{"action":"details","target":"numbers","numbers":[]}"#),
            None,
            "numbers without any"
        );
        assert_eq!(read_command(r#"{"action":"more"}"#), Some(Intent::More));
        assert_eq!(read_command(r#"{"action":"other"}"#), Some(Intent::Unclear));
        assert_eq!(read_command(r#"{"action":"dance"}"#), None);
        assert_eq!(read_command("not json"), None);
        assert_eq!(
            read_command(
                r#"{"action":"ask","target":"numbers","numbers":[2],"question":"  Does number 2\nsponsor visas? "}"#
            ),
            Some(Intent::Ask {
                target: Target::Numbers(vec![2]),
                question: "Does number 2 sponsor visas?".into()
            })
        );
        assert_eq!(
            read_command(r#"{"action":"ask","target":"that","question":""}"#),
            None,
            "a question without one"
        );
    }

    #[test]
    fn searches_land_in_the_right_fields() {
        let Some(Intent::Show(ask)) = read_command(
            r#"{"action":"show","search":{"minutes":120,"role":"mle","level":"entry","places":["Seattle, WA","Texas"],"words":["Google"],"any_sponsorship":false}}"#,
        ) else {
            panic!("a show");
        };
        assert_eq!(ask.window, Some(Window::Minutes(120)));
        assert_eq!(ask.role, Some("MLE"));
        assert_eq!(ask.level, Some("entry"));
        assert_eq!(ask.places, vec!["seattle".to_owned(), ", tx".to_owned()]);
        assert_eq!(ask.words, vec!["google".to_owned()]);

        // Roles, levels, places and times left in the words still count.
        let Some(Intent::Queue(Target::Matching(ask))) = read_command(
            r#"{"action":"queue","target":"search","search":{"words":["new grad","machine learning","in Boston","rust"],"today":true,"role":"chef"}}"#,
        ) else {
            panic!("a queue by search");
        };
        assert_eq!(ask.window, Some(Window::Today));
        assert_eq!(ask.role, Some("MLE"), "an unknown role is dropped");
        assert_eq!(ask.level, Some("entry"));
        assert_eq!(ask.places, vec!["boston".to_owned()]);
        assert_eq!(ask.words, vec!["rust".to_owned()]);

        assert_eq!(
            read_command(r#"{"action":"show"}"#),
            Some(Intent::Show(Ask::default())),
            "what's new: the user's alerts decide"
        );
        let Some(Intent::Show(ask)) =
            read_command(r#"{"action":"show","search":{"minutes":"99999999"}}"#)
        else {
            panic!("a show");
        };
        assert_eq!(ask.window, Some(Window::Minutes(MAX_MINUTES)));
    }

    #[test]
    fn the_context_names_the_list() {
        let a = job(10, "Backend Engineer", "Stripe", "San Francisco, CA");
        let b = job(11, "SWE", "Ramp", "");
        let c = Context {
            label: "jobs from the last hour",
            listed: vec![(1, &a), (2, &b)],
            total: 7,
            focus: Some(2),
            offer: Some(14),
        };
        let text = context_text(&c, "queue the \"Stripe\" one");
        assert!(text.contains("The list (jobs from the last hour), 2 of 7 read out so far:"));
        assert!(text.contains("1. Backend Engineer at Stripe, San Francisco, CA\n"));
        assert!(text.contains("2. SWE at Ramp\n"));
        assert!(text.contains("number 2."));
        assert!(text.contains("queue all 14"));
        assert!(text.ends_with("The sentence: \"queue the  Stripe  one\""));
        assert!(context_text(&Context::default(), "hi").starts_with("The list: none yet."));
    }

    #[test]
    fn answers_read_aloud() {
        assert_eq!(
            spoken_answer("**Answer:** Number 2 at Stripe\n\nsponsors visas.").as_deref(),
            Some("Number 2 at Stripe sponsors visas.")
        );
        assert_eq!(spoken_answer("  ** "), None);
        let long = "It needs Rust. ".repeat(80);
        let said = spoken_answer(&long).unwrap();
        assert!(said.chars().count() <= ANSWER_CHARS && said.ends_with('.'));
    }

    #[test]
    fn questions_carry_the_postings() {
        let jobs = vec![JobFacts {
            n: 2,
            title: "Backend Engineer".into(),
            company: "Stripe".into(),
            place: String::new(),
            sponsorship: "sponsors visas".into(),
            came_in: "2 hours ago".into(),
            posting: "You know Rust. ".repeat(2000),
        }];
        let text = question_text("What \"skills\"?", &jobs);
        assert!(text.starts_with("The question: \"What 'skills'?\""));
        assert!(text.contains("Job number 2: Backend Engineer at Stripe"));
        assert!(text.contains("Location: not given"));
        assert!(text.len() < POSTING_CHARS + 600, "the posting is cut");
    }

    #[test]
    fn requests_fit_each_model() {
        let llama = chat_body("llama-3.1-8b-instant", json!([]), true, 300, 0.0);
        assert_eq!(llama["response_format"]["type"], "json_object");
        assert_eq!(llama["max_completion_tokens"], 300);
        assert!(llama.get("reasoning_format").is_none());
        let oss = chat_body("openai/gpt-oss-20b", json!([]), false, 250, 0.2);
        assert_eq!(oss["include_reasoning"], false);
        assert!(oss.get("response_format").is_none());
        let qwen = chat_body("qwen/qwen3-32b", json!([]), true, 300, 0.0);
        assert_eq!(qwen["reasoning_format"], "hidden");
        assert_eq!(qwen["max_completion_tokens"], 1324);
    }
}
