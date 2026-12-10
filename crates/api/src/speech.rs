//! What a spoken sentence asks for: the parser behind `voice.rs` (Siri,
//! through Apple Shortcuts, and the board's own "Talk to the board" box).
//!
//! Dictation hands over plain words, often with the small mistakes speech
//! recognition makes ("Q the past one hour jobs", "cue them"), so this reads
//! by keywords, never by exact phrases, and never needs a slash command.
//! It is pure and has no I/O: every rule is tested below.
//!
//! - [`parse`] turns a sentence into an [`Intent`].
//! - An [`Ask`] is the jobs a sentence describes: a time window ("past
//!   hour", "last 3 days", "today"), a role, a level, places, sponsorship,
//!   and any other words, matched against title and company.
//! - "Queue" (or "apply", "add", "save") with a time window or filters
//!   queues every job that matches; with numbers ("the first three",
//!   "number 2 and 4") it queues those from the last list read out; with
//!   "them" / "all of them" it queues that whole list.

/// The board's roles (`alerts::ROLES`), by the words people say for them.
/// Longest phrases first, so "data engineer" wins over "data".
const ROLE_PHRASES: &[(&[&str], &str)] = &[
    (&["machine", "learning", "engineer"], "MLE"),
    (&["machine", "learning"], "MLE"),
    (&["artificial", "intelligence"], "AI"),
    (&["data", "scientist"], "DS"),
    (&["data", "scientists"], "DS"),
    (&["data", "science"], "DS"),
    (&["data", "engineer"], "DATA_ENG"),
    (&["data", "engineers"], "DATA_ENG"),
    (&["data", "engineering"], "DATA_ENG"),
    (&["site", "reliability"], "SRE"),
    (&["dev", "ops"], "SRE"),
    (&["cyber", "security"], "SECURITY"),
    (&["software", "engineer"], "SWE"),
    (&["software", "engineers"], "SWE"),
    (&["software", "engineering"], "SWE"),
    (&["software", "developer"], "SWE"),
    (&["software", "developers"], "SWE"),
    (&["software", "development"], "SWE"),
    (&["ml"], "MLE"),
    (&["mle"], "MLE"),
    (&["ai"], "AI"),
    (&["llm"], "AI"),
    (&["sre"], "SRE"),
    (&["devops"], "SRE"),
    (&["security"], "SECURITY"),
    (&["cybersecurity"], "SECURITY"),
    (&["mobile"], "MOBILE"),
    (&["ios"], "MOBILE"),
    (&["android"], "MOBILE"),
    (&["swe"], "SWE"),
    (&["sde"], "SWE"),
    (&["software"], "SWE"),
];

const LEVEL_PHRASES: &[(&[&str], &str)] = &[
    (&["new", "grad"], "entry"),
    (&["new", "grads"], "entry"),
    (&["new", "graduate"], "entry"),
    (&["new", "graduates"], "entry"),
    (&["entry", "level"], "entry"),
    (&["early", "career"], "early"),
    (&["university", "grad"], "entry"),
    (&["college", "grad"], "entry"),
    (&["mid", "level"], "mid"),
    (&["junior"], "entry"),
    (&["entry"], "entry"),
    (&["graduate"], "entry"),
    (&["intermediate"], "mid"),
];

/// Places, as the board stores them ("Seattle, WA"): matched as a part of
/// the job's location, lower case. A state is matched by its code.
const PLACES: &[(&[&str], &str)] = &[
    (&["new", "york", "city"], "new york"),
    (&["new", "york"], "new york"),
    (&["san", "francisco"], "san francisco"),
    (&["los", "angeles"], "los angeles"),
    (&["san", "jose"], "san jose"),
    (&["san", "diego"], "san diego"),
    (&["mountain", "view"], "mountain view"),
    (&["palo", "alto"], "palo alto"),
    (&["menlo", "park"], "menlo park"),
    (&["salt", "lake", "city"], "salt lake city"),
    (&["washington", "dc"], "washington, dc"),
    (&["new", "jersey"], ", nj"),
    (&["north", "carolina"], ", nc"),
    (&["south", "carolina"], ", sc"),
    (&["nyc"], "new york"),
    (&["sf"], "san francisco"),
    (&["dc"], "washington, dc"),
    (&["seattle"], "seattle"),
    (&["boston"], "boston"),
    (&["austin"], "austin"),
    (&["chicago"], "chicago"),
    (&["denver"], "denver"),
    (&["atlanta"], "atlanta"),
    (&["sunnyvale"], "sunnyvale"),
    (&["redmond"], "redmond"),
    (&["bellevue"], "bellevue"),
    (&["portland"], "portland"),
    (&["miami"], "miami"),
    (&["dallas"], "dallas"),
    (&["houston"], "houston"),
    (&["pittsburgh"], "pittsburgh"),
    (&["philadelphia"], "philadelphia"),
    (&["raleigh"], "raleigh"),
    (&["phoenix"], "phoenix"),
    (&["minneapolis"], "minneapolis"),
    (&["detroit"], "detroit"),
    (&["nashville"], "nashville"),
    (&["cambridge"], "cambridge"),
    (&["remote"], "remote"),
    (&["california"], ", ca"),
    (&["texas"], ", tx"),
    (&["washington"], ", wa"),
    (&["massachusetts"], ", ma"),
    (&["virginia"], ", va"),
    (&["colorado"], ", co"),
    (&["georgia"], ", ga"),
    (&["illinois"], ", il"),
    (&["florida"], ", fl"),
    (&["oregon"], ", or"),
    (&["arizona"], ", az"),
    (&["utah"], ", ut"),
    (&["pennsylvania"], ", pa"),
    (&["ohio"], ", oh"),
    (&["michigan"], ", mi"),
    (&["minnesota"], ", mn"),
    (&["maryland"], ", md"),
];

/// Words that say nothing about which jobs: dropped from a search.
const FILLER: &[&str] = &[
    "a",
    "about",
    "added",
    "all",
    "also",
    "an",
    "and",
    "any",
    "anything",
    "are",
    "around",
    "at",
    "available",
    "be",
    "board",
    "but",
    "by",
    "came",
    "can",
    "check",
    "come",
    "could",
    "current",
    "currently",
    "do",
    "does",
    "every",
    "everything",
    "fetch",
    "find",
    "for",
    "fresh",
    "from",
    "get",
    "give",
    "got",
    "has",
    "have",
    "hey",
    "how",
    "i",
    "i'd",
    "im",
    "in",
    "is",
    "it",
    "its",
    "job",
    "jobs",
    "just",
    "latest",
    "let",
    "lets",
    "like",
    "list",
    "listing",
    "listings",
    "look",
    "looking",
    "many",
    "me",
    "most",
    "my",
    "near",
    "new",
    "newest",
    "now",
    "of",
    "ok",
    "okay",
    "on",
    "one",
    "ones",
    "only",
    "open",
    "opening",
    "openings",
    "or",
    "out",
    "please",
    "position",
    "positions",
    "post",
    "posted",
    "posting",
    "postings",
    "pull",
    "read",
    "recent",
    "recently",
    "role",
    "roles",
    "say",
    "search",
    "see",
    "show",
    "siri",
    "so",
    "some",
    "that",
    "the",
    "them",
    "there",
    "these",
    "this",
    "those",
    "to",
    "up",
    "us",
    "want",
    "we",
    "were",
    "what",
    "whats",
    "which",
    "who",
    "with",
    "would",
    "you",
    "your",
    "yo",
    "kindly",
    "tell",
    "go",
    "ahead",
    "really",
    "engineer",
    "engineers",
    "engineering",
    "developer",
    "developers",
    "opportunities",
    "opportunity",
    "work",
    "working",
    "where",
    "visa",
    "number",
    "numbers",
    "more",
    "maybe",
    "hello",
    "hi",
    "um",
    "uh",
    "sponsor",
    "sponsors",
    "sponsorship",
    "sponsoring",
    "sponsored",
    "offer",
    "offers",
    "h1b",
];

/// Spoken numbers, up to sixty.
fn number_word(w: &str) -> Option<i64> {
    let n = match w {
        "zero" => 0,
        "one" | "a" | "an" | "single" => 1,
        "two" | "couple" => 2,
        "three" | "few" => 3,
        "four" => 4,
        "five" => 5,
        "six" => 6,
        "seven" => 7,
        "eight" => 8,
        "nine" => 9,
        "ten" => 10,
        "eleven" => 11,
        "twelve" | "dozen" => 12,
        "thirteen" => 13,
        "fourteen" => 14,
        "fifteen" => 15,
        "sixteen" => 16,
        "seventeen" => 17,
        "eighteen" => 18,
        "nineteen" => 19,
        "twenty" => 20,
        "thirty" => 30,
        "forty" => 40,
        "fifty" => 50,
        "sixty" => 60,
        _ => return w.parse().ok().filter(|n: &i64| (0..=10_000).contains(n)),
    };
    Some(n)
}

/// A strict number: digits or a number word, never "a", "to" or "for".
fn plain_number(w: &str) -> Option<i64> {
    match w {
        "a" | "an" | "couple" | "few" | "dozen" | "single" => None,
        _ => number_word(w),
    }
}

fn ordinal(w: &str) -> Option<i64> {
    Some(match w {
        "first" => 1,
        "second" => 2,
        "third" => 3,
        "fourth" => 4,
        "fifth" => 5,
        "sixth" => 6,
        "seventh" => 7,
        "eighth" => 8,
        "ninth" => 9,
        "tenth" => 10,
        "last" => -1,
        _ => return None,
    })
}

/// How far back a sentence looks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Window {
    Minutes(i64),
    /// Since midnight where the speaker is.
    Today,
    /// Since the midnight before last, where the speaker is.
    Yesterday,
}

/// The longest window: the board shows 30 days.
pub const MAX_MINUTES: i64 = 30 * 24 * 60;

impl Window {
    /// "from the last hour", "from today", for a spoken answer.
    pub fn phrase(&self) -> String {
        match *self {
            Window::Today => "from today".into(),
            Window::Yesterday => "since yesterday".into(),
            Window::Minutes(m) => {
                let (n, unit) = if m % (7 * 24 * 60) == 0 {
                    (m / (7 * 24 * 60), "week")
                } else if m % (24 * 60) == 0 {
                    (m / (24 * 60), "day")
                } else if m % 60 == 0 {
                    (m / 60, "hour")
                } else {
                    (m, "minute")
                };
                if n == 1 {
                    format!("from the last {unit}")
                } else {
                    format!("from the last {n} {unit}s")
                }
            }
        }
    }
}

/// The jobs a sentence describes. Empty means "the newest".
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ask {
    pub window: Option<Window>,
    pub role: Option<&'static str>,
    pub level: Option<&'static str>,
    /// Parts of the location, any of which may match.
    pub places: Vec<String>,
    /// Every one must be in the title or company.
    pub words: Vec<String>,
    /// "without sponsorship", "any sponsorship": don't keep to sponsors.
    pub any_sponsorship: bool,
}

impl Ask {
    /// Nothing but a time window (or not even that): the user's own alerts
    /// decide which jobs, as they do for "/jobs" in Telegram.
    pub fn is_open(&self) -> bool {
        self.role.is_none()
            && self.level.is_none()
            && self.places.is_empty()
            && self.words.is_empty()
            && !self.any_sponsorship
    }

    /// "rust jobs in Seattle from the last hour", for a spoken answer.
    pub fn describe(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        if let Some(level) = self.level {
            parts.push(
                match level {
                    "entry" => "new grad",
                    "mid" => "mid level",
                    _ => "early career",
                }
                .into(),
            );
        }
        if !self.words.is_empty() {
            parts.push(self.words.join(" "));
        }
        if let Some(role) = self.role {
            parts.push(role_words(role).into());
        }
        parts.push("jobs".into());
        if !self.places.is_empty() {
            let shown: Vec<String> = self.places.iter().map(|p| place_words(p)).collect();
            parts.push(format!("in {}", shown.join(" or ")));
        }
        if let Some(w) = self.window {
            parts.push(w.phrase());
        }
        parts.join(" ")
    }
}

pub fn role_words(role: &str) -> &'static str {
    match role {
        "SWE" => "software engineering",
        "MLE" => "machine learning",
        "AI" => "AI",
        "DS" => "data science",
        "DATA_ENG" => "data engineering",
        "SRE" => "SRE and DevOps",
        "SECURITY" => "security",
        "MOBILE" => "mobile",
        _ => "",
    }
}

fn place_words(p: &str) -> String {
    if let Some(code) = p.strip_prefix(", ") {
        return PLACES
            .iter()
            .find(|(words, v)| *v == p && words.len() <= 2)
            .map(|(words, _)| words.join(" "))
            .unwrap_or_else(|| code.to_uppercase());
    }
    p.split(' ')
        .map(|w| {
            let mut c = w.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Which jobs a "queue" sentence means.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// By their numbers in the last list read out (1-based; -1 is the last).
    Numbers(Vec<i64>),
    /// "them", "all of them": the whole last list.
    Listed,
    /// "that one", "it": the job last talked about.
    That,
    /// Every job these words describe.
    Matching(Ask),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Intent {
    /// Opening the conversation (nothing said yet).
    Hello,
    Show(Ask),
    Queue(Target),
    /// "tell me about number 2"
    Details(Target),
    /// The next page of the last list.
    More,
    /// The apply queue, and what the agent did.
    Status,
    /// The questions the apply agent left for the user.
    Questions,
    Yes,
    No,
    Skip,
    PauseAlerts,
    ResumeAlerts,
    Help,
    Bye,
    /// A question about jobs in the last list ("does number 2 sponsor
    /// visas?"), answered from their postings. Only the voice AI
    /// (`voice_ai.rs`) asks it: these keyword rules never do.
    Ask {
        target: Target,
        question: String,
    },
    /// Nothing about the user's jobs, as the voice AI read it.
    Unclear,
}

/// Lower case words, punctuation gone, "1hr" split into "1 hr", "what's"
/// into "whats".
pub fn words(text: &str) -> Vec<String> {
    let mut clean = String::with_capacity(text.len() + 8);
    let mut prev: Option<char> = None;
    for c in text.chars() {
        let c = match c {
            '’' | '‘' | '\'' => {
                // "what's" → "whats"; a quote mark is no word boundary.
                prev = Some('\'');
                continue;
            }
            '#' => ' ',
            c if c.is_alphanumeric() || c == '+' => c.to_lowercase().next().unwrap_or(c),
            _ => ' ',
        };
        if let Some(p) = prev
            && ((p.is_ascii_digit() && c.is_alphabetic())
                || (p.is_alphabetic() && c.is_ascii_digit()))
        {
            clean.push(' ');
        }
        clean.push(c);
        prev = Some(c);
    }
    let mut out: Vec<String> = clean.split_whitespace().map(str::to_owned).collect();
    // "2 nd" (from "2nd") → "2".
    let mut i = 1;
    while i < out.len() {
        if ["st", "nd", "rd", "th"].contains(&out[i].as_str()) && out[i - 1].parse::<i64>().is_ok()
        {
            out.remove(i);
        } else {
            i += 1;
        }
    }
    out
}

fn starts(tokens: &[String], at: usize, phrase: &[&str]) -> bool {
    phrase.len() <= tokens.len().saturating_sub(at)
        && phrase.iter().enumerate().all(|(k, w)| tokens[at + k] == *w)
}

fn has(tokens: &[String], phrase: &[&str]) -> bool {
    (0..tokens.len()).any(|i| starts(tokens, i, phrase))
}

/// Takes the first phrase of `table` found anywhere, removing its words.
fn take_phrase<T: Copy>(tokens: &mut Vec<String>, table: &[(&[&str], T)]) -> Option<T> {
    for (phrase, value) in table {
        if let Some(i) = (0..tokens.len()).find(|&i| starts(tokens, i, phrase)) {
            tokens.drain(i..i + phrase.len());
            return Some(*value);
        }
    }
    None
}

fn unit_minutes(w: &str) -> Option<i64> {
    Some(match w {
        "minute" | "minutes" | "min" | "mins" | "m" => 1,
        "hour" | "hours" | "hr" | "hrs" | "h" | "our" | "ours" => 60,
        "day" | "days" => 24 * 60,
        "week" | "weeks" | "wk" | "wks" => 7 * 24 * 60,
        "month" | "months" => 30 * 24 * 60,
        _ => return None,
    })
}

/// Words that lead into a time window ("in the past", "from the last").
const TIME_LEAD: &[&str] = &[
    "past", "last", "previous", "the", "in", "from", "within", "over", "during", "since", "for",
    "of", "posted", "added",
];

/// Finds and removes a time window.
fn take_window(tokens: &mut Vec<String>) -> Option<Window> {
    for (phrase, w) in [
        (&["this", "morning"][..], Window::Today),
        (&["this", "afternoon"][..], Window::Today),
        (&["this", "evening"][..], Window::Today),
        (&["tonight"][..], Window::Today),
        (&["today"][..], Window::Today),
        (&["todays"][..], Window::Today),
        (&["yesterday"][..], Window::Yesterday),
        (&["yesterdays"][..], Window::Yesterday),
        (&["this", "week"][..], Window::Minutes(7 * 24 * 60)),
        (&["this", "month"][..], Window::Minutes(MAX_MINUTES)),
    ] {
        if let Some(i) = (0..tokens.len()).find(|&i| starts(tokens, i, phrase)) {
            let mut start = i;
            while start > 0
                && ["from", "since", "posted", "added", "for", "of"]
                    .contains(&tokens[start - 1].as_str())
            {
                start -= 1;
            }
            tokens.drain(start..i + phrase.len());
            return Some(w);
        }
    }
    // "<count> <unit>", "half an hour", "the past hour", "2 hours ago".
    for i in 0..tokens.len() {
        let Some(per) = unit_minutes(&tokens[i]) else {
            continue;
        };
        // "m" and "h" only straight after digits ("30m", "1h").
        let short = matches!(tokens[i].as_str(), "m" | "h" | "our" | "ours");
        let mut start = i;
        let mut count: Option<f64> = None;
        if i > 0 {
            let prev = tokens[i - 1].as_str();
            if short && prev.parse::<i64>().is_err() && !["an", "one", "a"].contains(&prev) {
                continue;
            }
            if let Some(n) = number_word(prev) {
                count = Some(n as f64);
                start = i - 1;
                // "twenty four hours"
                if start > 0
                    && let Some(tens) = plain_number(&tokens[start - 1])
                    && tens >= 20
                    && tens % 10 == 0
                    && n < 10
                {
                    count = Some((tens + n) as f64);
                    start -= 1;
                }
                // "a couple of hours", "a few days"
                if (prev == "couple" || prev == "few") && start > 0 && tokens[start - 1] == "a" {
                    start -= 1;
                }
            } else if prev == "of"
                && i >= 2
                && (tokens[i - 2] == "couple" || tokens[i - 2] == "few")
            {
                count = Some(if tokens[i - 2] == "couple" { 2.0 } else { 3.0 });
                start = i - 2;
                if start > 0 && tokens[start - 1] == "a" {
                    start -= 1;
                }
            }
            // "half an hour", "half hour"
            let half_at = if count == Some(1.0) && start > 0 {
                start - 1
            } else {
                i.saturating_sub(1)
            };
            if tokens.get(half_at).is_some_and(|w| w == "half") && half_at < i {
                count = Some(0.5);
                start = half_at;
            }
        } else if short {
            continue;
        }
        let led = start > 0 && TIME_LEAD.contains(&tokens[start - 1].as_str());
        let ago = tokens.get(i + 1).is_some_and(|w| w == "ago" || w == "old");
        if count.is_none() && !led {
            // A bare "hour" or "day" with nothing around it: not a window.
            continue;
        }
        let minutes = ((count.unwrap_or(1.0) * per as f64).round() as i64).clamp(1, MAX_MINUTES);
        while start > 0 && TIME_LEAD.contains(&tokens[start - 1].as_str()) {
            start -= 1;
        }
        let end = if ago { i + 2 } else { i + 1 };
        tokens.drain(start..end);
        return Some(Window::Minutes(minutes));
    }
    None
}

/// Finds and removes the places: "in Seattle", "remote", "in Texas or
/// California".
fn take_places(tokens: &mut Vec<String>) -> Vec<String> {
    let mut places: Vec<String> = Vec::new();
    while let Some(p) = take_phrase(tokens, PLACES) {
        if !places.contains(&p.to_owned()) {
            places.push(p.to_owned());
        }
    }
    // "in <somewhere else>", one to three words: an unknown city.
    if let Some(i) = tokens
        .iter()
        .position(|w| w == "in" || w == "near" || w == "around")
    {
        let stop =
            |w: &str| FILLER.contains(&w) || plain_number(w).is_some() || unit_minutes(w).is_some();
        let mut j = i + 1;
        while j < tokens.len() && j < i + 4 && !stop(&tokens[j]) {
            j += 1;
        }
        if j > i + 1 {
            let place = tokens[i + 1..j].join(" ");
            tokens.drain(i..j);
            if !places.contains(&place) {
                places.push(place);
            }
        }
    }
    places
}

/// Job numbers: "number 2 and 4", "the first three", "top 5", "1 to 3",
/// "the second one", "the last one".
fn numbers(tokens: &[String]) -> Vec<i64> {
    let mut out: Vec<i64> = Vec::new();
    let push = |out: &mut Vec<i64>, n: i64| {
        if (n == -1 || (1..=50).contains(&n)) && !out.contains(&n) {
            out.push(n);
        }
    };
    let mut i = 0;
    while i < tokens.len() {
        let w = tokens[i].as_str();
        // "first three", "top 5": a range from 1.
        if (w == "first" || w == "top")
            && let Some(n) = tokens.get(i + 1).and_then(|n| plain_number(n))
            && n > 1
        {
            for k in 1..=n.min(50) {
                push(&mut out, k);
            }
            i += 2;
            continue;
        }
        if let Some(n) = ordinal(w) {
            push(&mut out, n);
            i += 1;
            continue;
        }
        if let Some(n) = plain_number(w) {
            // "1 to 4", "one through four"
            if let (Some(link), Some(m)) = (
                tokens.get(i + 1),
                tokens.get(i + 2).and_then(|m| plain_number(m)),
            ) && ["to", "through", "thru", "till", "until"].contains(&link.as_str())
                && m > n
            {
                for k in n..=m.min(50) {
                    push(&mut out, k);
                }
                i += 3;
                continue;
            }
            // "one" in "the second one", "the 3rd one", "that one" is no
            // job number.
            let filler_one = w == "one"
                && i > 0
                && (ordinal(&tokens[i - 1]).is_some()
                    || plain_number(&tokens[i - 1]).is_some()
                    || ["that", "this", "the", "next", "other", "each", "it"]
                        .contains(&tokens[i - 1].as_str()));
            if !filler_one {
                push(&mut out, n);
            }
        }
        i += 1;
    }
    out
}

/// What's left of a search once filler is gone: at most six words.
pub fn search_words(tokens: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in tokens {
        if FILLER.contains(&w.as_str()) || plain_number(w).is_some() || w.chars().count() > 40 {
            continue;
        }
        if !out.contains(w) {
            out.push(w.clone());
        }
        if out.len() == 6 {
            break;
        }
    }
    out
}

/// The jobs these words describe (the words are consumed).
pub fn ask_of(mut tokens: Vec<String>) -> Ask {
    let window = take_window(&mut tokens);
    let any_sponsorship = has(&tokens, &["without", "sponsorship"])
        || has(&tokens, &["no", "sponsorship"])
        || has(&tokens, &["any", "sponsorship"])
        || has(&tokens, &["all", "sponsorship"])
        || has(&tokens, &["dont", "sponsor"])
        || has(&tokens, &["do", "not", "sponsor"])
        || has(&tokens, &["regardless", "of", "sponsorship"]);
    tokens
        .retain(|w| !["without", "regardless", "dont", "no", "not", "even"].contains(&w.as_str()));
    let level = take_phrase(&mut tokens, LEVEL_PHRASES);
    let role = take_phrase(&mut tokens, ROLE_PHRASES);
    let places = take_places(&mut tokens);
    Ask {
        window,
        role,
        level,
        places,
        words: search_words(&tokens),
        any_sponsorship,
    }
}

const QUEUE_VERBS: &[&str] = &[
    "queue", "q", "cue", "queued", "queueing", "kew", "apply", "applying", "add", "save", "put",
    "enqueue", "submit",
];
/// Words a request may start with before its verb ("can you please queue").
/// A turned-down offer counts too: "no, queue number 1 and 2" (after
/// "should I queue all 14?") queues those two.
const LEAD_IN: &[&str] = &[
    "please", "can", "could", "would", "will", "you", "go", "ahead", "and", "hey", "siri", "ok",
    "okay", "now", "i", "want", "wanna", "to", "like", "lets", "let", "us", "just", "also", "then",
    "yes", "yeah", "so", "id", "need", "do", "how", "about", "what", "maybe", "if", "um", "uh",
    "no", "nope", "nah", "actually", "instead", "only", "wait", "rather", "but", "well", "oh",
];

fn verb_at_start(tokens: &[String], verbs: &[&str]) -> Option<usize> {
    for (i, w) in tokens.iter().enumerate() {
        if verbs.contains(&w.as_str()) {
            return Some(i);
        }
        if !LEAD_IN.contains(&w.as_str()) || i >= 5 {
            return None;
        }
    }
    None
}

fn only(tokens: &[String], set: &[&str]) -> bool {
    !tokens.is_empty() && tokens.iter().all(|w| set.contains(&w.as_str()))
}

const YES: &[&str] = &[
    "yes",
    "yeah",
    "yep",
    "yup",
    "ya",
    "yea",
    "sure",
    "ok",
    "okay",
    "confirm",
    "confirmed",
    "correct",
    "absolutely",
    "definitely",
    "please",
    "do",
    "it",
    "go",
    "ahead",
    "sounds",
    "good",
    "great",
    "perfect",
    "right",
    "affirmative",
    "alright",
    "fine",
];
const NO: &[&str] = &[
    "no", "nope", "nah", "dont", "do", "not", "now", "dont", "wait", "hold", "on", "it",
];
const BYE: &[&[&str]] = &[
    &["stop"],
    &["cancel"],
    &["bye"],
    &["goodbye"],
    &["good", "bye"],
    &["exit"],
    &["quit"],
    &["thats", "all"],
    &["that", "is", "all"],
    &["thats", "it"],
    &["nothing"],
    &["nothing", "else"],
    &["never", "mind"],
    &["nevermind"],
    &["thanks"],
    &["thank", "you"],
    &["done"],
    &["im", "done"],
    &["i", "am", "done"],
    &["no", "thanks"],
    &["no", "thank", "you"],
    &["all", "done"],
    &["see", "you"],
];

fn is_bye(t: &[String]) -> bool {
    let mut core: Vec<&str> = t.iter().map(String::as_str).collect();
    while core.len() > 1 && ["ok", "okay", "alright", "all", "right"].contains(&core[0]) {
        core.remove(0);
    }
    while core.len() > 1
        && core
            .last()
            .is_some_and(|w| ["siri", "then", "now", "for", "please"].contains(w))
    {
        core.pop();
    }
    let said = core.join(" ");
    BYE.iter().any(|p| p.join(" ") == said)
        || (t.len() <= 4
            && (["thanks", "bye", "goodbye"]
                .iter()
                .any(|w| core.contains(w))
                || has(t, &["thank", "you"])))
}

/// Reads one spoken sentence.
pub fn parse(text: &str) -> Intent {
    let tokens = words(text);
    if tokens.is_empty() {
        return Intent::Hello;
    }
    // Leading wake words and politeness say nothing.
    let mut t: Vec<String> = tokens;
    while t.len() > 1 && ["hey", "siri", "please", "um", "uh", "so"].contains(&t[0].as_str()) {
        t.remove(0);
    }
    if is_bye(&t) {
        return Intent::Bye;
    }
    if only(&t, &["skip"])
        || has(&t, &["skip", "it"])
        || has(&t, &["skip", "this"])
        || has(&t, &["skip", "that"])
        || has(&t, &["next", "question"])
    {
        return Intent::Skip;
    }
    if t.len() <= 4
        && only(&t, NO)
        && ["no", "nope", "nah", "dont", "not", "wait", "hold"].contains(&t[0].as_str())
    {
        return Intent::No;
    }
    if t.len() <= 5
        && only(&t, YES)
        && [
            "yes",
            "yeah",
            "yep",
            "yup",
            "ya",
            "yea",
            "sure",
            "ok",
            "okay",
            "confirm",
            "confirmed",
            "correct",
            "absolutely",
            "definitely",
            "do",
            "go",
            "sounds",
            "affirmative",
            "alright",
            "fine",
            "please",
            "perfect",
            "great",
            "right",
        ]
        .contains(&t[0].as_str())
    {
        return Intent::Yes;
    }
    if (t.len() <= 3 && has(&t, &["help"]))
        || has(&t, &["what", "can", "you", "do"])
        || has(&t, &["what", "can", "i", "say"])
        || has(&t, &["how", "does", "this", "work"])
        || only(&t, &["commands"])
        || only(&t, &["options"])
    {
        return Intent::Help;
    }
    let alerts = has(&t, &["alert"]) || has(&t, &["alerts"]) || has(&t, &["notifications"]);
    if alerts
        && (has(&t, &["pause"])
            || has(&t, &["stop"])
            || has(&t, &["mute"])
            || has(&t, &["turn", "off"])
            || has(&t, &["silence"]))
    {
        return Intent::PauseAlerts;
    }
    if alerts
        && (has(&t, &["resume"])
            || has(&t, &["unpause"])
            || has(&t, &["unmute"])
            || has(&t, &["turn", "on"])
            || has(&t, &["restart"])
            || has(&t, &["start"]))
    {
        return Intent::ResumeAlerts;
    }
    if has(&t, &["question"])
        || has(&t, &["questions"])
        || has(&t, &["need", "me"])
        || has(&t, &["needs", "me"])
        || has(&t, &["need", "from", "me"])
        || has(&t, &["needs", "you"])
        || has(&t, &["what", "do", "you", "need"])
    {
        return Intent::Questions;
    }

    let verb = verb_at_start(&t, QUEUE_VERBS);
    // "queue status", "what's in my queue", "how's my queue": the queue
    // itself, not a request to add.
    let about_queue = has(&t, &["my", "queue"])
        || has(&t, &["queue", "status"])
        || (has(&t, &["the", "queue"]) && verb.is_none())
        || has(&t, &["status"])
        || has(&t, &["my", "applications"])
        || has(&t, &["my", "application"])
        || has(&t, &["how", "is", "it", "going"])
        || has(&t, &["hows", "it", "going"])
        || has(&t, &["progress"])
        || has(&t, &["what", "happened"])
        || has(&t, &["any", "updates"])
        || has(&t, &["what", "did", "you", "apply"])
        || has(&t, &["what", "got", "submitted"])
        || has(&t, &["did", "it", "apply"])
        || has(&t, &["have", "i", "applied"]);
    let adds_to_queue = verb.is_some_and(|v| t.get(v + 1).is_none_or(|w| w != "status"));
    if about_queue && !adds_to_queue {
        return Intent::Status;
    }
    if let Some(v) = verb.filter(|_| adds_to_queue) {
        let mut rest: Vec<String> = t[v + 1..].to_vec();
        for phrase in [
            &["to", "my", "queue"][..],
            &["into", "my", "queue"][..],
            &["in", "my", "queue"][..],
            &["on", "my", "queue"][..],
            &["to", "the", "queue"][..],
            &["to", "queue"][..],
            &["my", "queue"][..],
        ] {
            while let Some(i) = (0..rest.len()).find(|&i| starts(&rest, i, phrase)) {
                rest.drain(i..i + phrase.len());
            }
        }
        // "apply to …", "apply for …", "queue up …"
        if rest
            .first()
            .is_some_and(|w| w == "to" || w == "for" || w == "up")
        {
            rest.remove(0);
        }
        rest.retain(|w| !QUEUE_VERBS.contains(&w.as_str()));
        return Intent::Queue(target(rest));
    }

    let details = has(&t, &["tell", "me", "about"])
        || has(&t, &["tell", "me", "more", "about"])
        || has(&t, &["more", "about"])
        || has(&t, &["details"])
        || has(&t, &["detail"])
        || has(&t, &["describe"])
        || has(&t, &["what", "is", "number"])
        || has(&t, &["whats", "number"])
        || (t.first().is_some_and(|w| w == "open")
            && !has(&t, &["open", "jobs"])
            && !has(&t, &["open", "roles"])
            && !has(&t, &["open", "positions"]));
    if details {
        let n = numbers(&t);
        return Intent::Details(if n.is_empty() {
            Target::That
        } else {
            Target::Numbers(n)
        });
    }
    if t.len() <= 4
        && (only(
            &t,
            &[
                "more", "next", "keep", "going", "continue", "the", "rest", "page", "read",
                "please", "go", "on", "what", "else", "others", "show", "me",
            ],
        ) && (has(&t, &["more"])
            || has(&t, &["next"])
            || has(&t, &["continue"])
            || has(&t, &["keep", "going"])
            || has(&t, &["rest"])
            || has(&t, &["else"])
            || has(&t, &["go", "on"])
            || has(&t, &["others"])))
    {
        return Intent::More;
    }
    Intent::Show(ask_of(t))
}

/// What "queue …" points at.
fn target(rest: Vec<String>) -> Target {
    let picks = {
        // Numbers only count when nothing in the sentence is a time window.
        let mut probe = rest.clone();
        if take_window(&mut probe).is_some() {
            Vec::new()
        } else {
            numbers(&probe)
        }
    };
    let ask = ask_of(rest.clone());
    if !picks.is_empty() && ask.window.is_none() {
        return Target::Numbers(picks);
    }
    if ask.window.is_some() || !ask.is_open() {
        return Target::Matching(ask);
    }
    let that = rest.iter().any(|w| w == "it" || w == "that" || w == "this")
        && !rest
            .iter()
            .any(|w| ["them", "those", "these", "all", "everything", "ones"].contains(&w.as_str()));
    if that { Target::That } else { Target::Listed }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn show(text: &str) -> Ask {
        match parse(text) {
            Intent::Show(a) => a,
            other => panic!("{text:?} → {other:?}"),
        }
    }

    fn queue(text: &str) -> Target {
        match parse(text) {
            Intent::Queue(t) => t,
            other => panic!("{text:?} → {other:?}"),
        }
    }

    #[test]
    fn words_are_clean() {
        assert_eq!(
            words("Q the past 1hr jobs!"),
            vec!["q", "the", "past", "1", "hr", "jobs"]
        );
        assert_eq!(words("What's new?"), vec!["whats", "new"]);
        assert_eq!(words("the 2nd one"), vec!["the", "2", "one"]);
        assert_eq!(words("C++ and C# jobs"), vec!["c++", "and", "c", "jobs"]);
        assert_eq!(words("1-3"), vec!["1", "3"]);
        assert_eq!(words("30m"), vec!["30", "m"]);
    }

    #[test]
    fn opening_and_short_replies() {
        assert_eq!(parse(""), Intent::Hello);
        assert_eq!(parse("   "), Intent::Hello);
        assert_eq!(parse("Yes"), Intent::Yes);
        assert_eq!(parse("yeah do it"), Intent::Yes);
        assert_eq!(parse("Sure, go ahead"), Intent::Yes);
        assert_eq!(parse("ok queue them"), Intent::Queue(Target::Listed));
        assert_eq!(parse("that's all for now"), Intent::Bye);
        assert_eq!(parse("ok"), Intent::Yes);
        assert_eq!(parse("No"), Intent::No);
        assert_eq!(parse("nope not now"), Intent::No);
        assert_eq!(parse("That's all"), Intent::Bye);
        assert_eq!(parse("thank you"), Intent::Bye);
        assert_eq!(parse("Stop"), Intent::Bye);
        assert_eq!(parse("no thanks"), Intent::Bye);
        assert_eq!(parse("ok bye"), Intent::Bye);
        assert_eq!(parse("skip"), Intent::Skip);
        assert_eq!(parse("skip this one"), Intent::Skip);
        assert_eq!(parse("help"), Intent::Help);
        assert_eq!(parse("what can you do"), Intent::Help);
    }

    #[test]
    fn showing_jobs() {
        assert_eq!(show("show all the jobs"), Ask::default());
        assert_eq!(show("Hey Siri show me the jobs"), Ask::default());
        assert_eq!(show("what's new"), Ask::default());
        assert_eq!(show("any new jobs?"), Ask::default());
        let a = show("show jobs from the past hour");
        assert_eq!(a.window, Some(Window::Minutes(60)));
        assert!(a.is_open());
        assert_eq!(
            show("jobs posted in the last 30 minutes").window,
            Some(Window::Minutes(30))
        );
        assert_eq!(
            show("show me jobs from the last two hours").window,
            Some(Window::Minutes(120))
        );
        assert_eq!(
            show("jobs from the past 24 hours").window,
            Some(Window::Minutes(24 * 60))
        );
        assert_eq!(
            show("jobs from the past twenty four hours").window,
            Some(Window::Minutes(24 * 60))
        );
        assert_eq!(
            show("jobs in the last half hour").window,
            Some(Window::Minutes(30))
        );
        assert_eq!(
            show("jobs in the last half an hour").window,
            Some(Window::Minutes(30))
        );
        assert_eq!(
            show("jobs from a couple of hours ago").window,
            Some(Window::Minutes(120))
        );
        assert_eq!(
            show("jobs posted 3 hours ago").window,
            Some(Window::Minutes(180))
        );
        assert_eq!(show("what came out today").window, Some(Window::Today));
        assert_eq!(
            show("show me yesterday's jobs").window,
            Some(Window::Yesterday)
        );
        assert_eq!(
            show("jobs this week").window,
            Some(Window::Minutes(7 * 24 * 60))
        );
        assert_eq!(
            show("jobs from the last 90 days").window,
            Some(Window::Minutes(MAX_MINUTES)),
            "capped at the board's 30 days"
        );
        assert_eq!(
            show("jobs from the past 1h").window,
            Some(Window::Minutes(60))
        );
        assert_eq!(
            show("jobs from the last 45m").window,
            Some(Window::Minutes(45))
        );
        assert_eq!(
            show("jobs from the last day").window,
            Some(Window::Minutes(24 * 60))
        );
    }

    #[test]
    fn filters_from_speech() {
        let a = show("show me new grad machine learning jobs in Seattle from today");
        assert_eq!(a.level, Some("entry"));
        assert_eq!(a.role, Some("MLE"));
        assert_eq!(a.places, vec!["seattle"]);
        assert_eq!(a.window, Some(Window::Today));
        assert!(a.words.is_empty(), "{:?}", a.words);

        let a = show("find rust backend jobs at Stripe");
        assert_eq!(a.words, vec!["rust", "backend", "stripe"]);
        assert_eq!(a.role, None);

        let a = show("remote software engineer jobs in texas or new york");
        assert_eq!(a.role, Some("SWE"));
        assert_eq!(a.places, vec!["new york", "remote", ", tx"]);

        let a = show("jobs in Ann Arbor");
        assert_eq!(a.places, vec!["ann arbor"]);

        let a = show("data engineer jobs without sponsorship");
        assert_eq!(a.role, Some("DATA_ENG"));
        assert!(a.any_sponsorship);
        assert!(a.words.is_empty());

        assert_eq!(show("google jobs").words, vec!["google"]);
        assert_eq!(show("ios jobs").role, Some("MOBILE"));
        assert_eq!(show("show me ai roles").role, Some("AI"));
    }

    #[test]
    fn describing_an_ask() {
        assert_eq!(
            show("jobs from the past hour").describe(),
            "jobs from the last hour"
        );
        assert_eq!(
            show("new grad rust ML jobs in seattle in the last 3 hours").describe(),
            "new grad rust machine learning jobs in Seattle from the last 3 hours"
        );
        assert_eq!(
            show("jobs in texas today").describe(),
            "jobs in texas from today"
        );
        assert_eq!(Window::Minutes(7 * 24 * 60).phrase(), "from the last week");
        assert_eq!(
            Window::Minutes(2 * 24 * 60).phrase(),
            "from the last 2 days"
        );
        assert_eq!(Window::Minutes(45).phrase(), "from the last 45 minutes");
    }

    #[test]
    fn queueing_after_turning_down_an_offer() {
        // What Siri heard after "Should I queue all 14? Say yes or no."
        assert_eq!(
            queue("No queue number one number two"),
            Target::Numbers(vec![1, 2])
        );
        assert_eq!(
            queue("no, just queue number 3"),
            Target::Numbers(vec![3])
        );
        assert_eq!(
            queue("actually only queue the first two"),
            Target::Numbers(vec![1, 2])
        );
        assert_eq!(queue("nope, queue 2 and 4"), Target::Numbers(vec![2, 4]));
        // A plain no is still a no.
        assert_eq!(parse("no"), Intent::No);
        assert!(!matches!(parse("no don't queue them"), Intent::Queue(_)));
    }

    #[test]
    fn queueing_by_time_and_filters() {
        // The headline: what the user says to Siri.
        assert_eq!(
            queue("queue the past 1 hr jobs"),
            Target::Matching(Ask {
                window: Some(Window::Minutes(60)),
                ..Ask::default()
            })
        );
        assert_eq!(
            queue("Q the past one hour jobs"),
            Target::Matching(Ask {
                window: Some(Window::Minutes(60)),
                ..Ask::default()
            })
        );
        assert_eq!(
            queue("how about queue the past 1 hr jobs"),
            Target::Matching(Ask {
                window: Some(Window::Minutes(60)),
                ..Ask::default()
            }),
            "\"how about\" in front"
        );
        assert_eq!(
            queue("please queue all jobs from the last 3 hours"),
            Target::Matching(Ask {
                window: Some(Window::Minutes(180)),
                ..Ask::default()
            })
        );
        assert_eq!(
            queue("apply to all the jobs posted today"),
            Target::Matching(Ask {
                window: Some(Window::Today),
                ..Ask::default()
            })
        );
        let Target::Matching(a) =
            queue("queue every new grad SWE job in Boston from the past 2 days")
        else {
            panic!()
        };
        assert_eq!(
            (a.level, a.role, a.places.clone()),
            (Some("entry"), Some("SWE"), vec!["boston".to_owned()])
        );
        assert_eq!(a.window, Some(Window::Minutes(2 * 24 * 60)));
        let Target::Matching(a) = queue("add the rust jobs to my queue") else {
            panic!()
        };
        assert_eq!(a.words, vec!["rust"]);
    }

    #[test]
    fn queueing_from_the_list() {
        assert_eq!(queue("queue them"), Target::Listed);
        assert_eq!(queue("queue all of them"), Target::Listed);
        assert_eq!(queue("cue those"), Target::Listed);
        assert_eq!(queue("apply to all"), Target::Listed);
        assert_eq!(queue("queue"), Target::Listed);
        assert_eq!(queue("queue number 2"), Target::Numbers(vec![2]));
        assert_eq!(
            queue("queue number two and four"),
            Target::Numbers(vec![2, 4])
        );
        assert_eq!(queue("queue 1, 3 and 5"), Target::Numbers(vec![1, 3, 5]));
        assert_eq!(
            queue("queue the first three"),
            Target::Numbers(vec![1, 2, 3])
        );
        assert_eq!(
            queue("queue the top 5"),
            Target::Numbers(vec![1, 2, 3, 4, 5])
        );
        assert_eq!(queue("queue 2 through 4"), Target::Numbers(vec![2, 3, 4]));
        assert_eq!(queue("apply to the second one"), Target::Numbers(vec![2]));
        assert_eq!(queue("queue the 3rd one"), Target::Numbers(vec![3]));
        assert_eq!(queue("queue the last one"), Target::Numbers(vec![-1]));
        assert_eq!(queue("queue the first one"), Target::Numbers(vec![1]));
        assert_eq!(queue("queue it"), Target::That);
        assert_eq!(queue("add that one to my queue"), Target::That);
    }

    #[test]
    fn the_queue_itself() {
        assert_eq!(parse("what's in my queue"), Intent::Status);
        assert_eq!(parse("show my queue"), Intent::Status);
        assert_eq!(parse("queue status"), Intent::Status);
        assert_eq!(parse("how is it going"), Intent::Status);
        assert_eq!(parse("what did you apply to"), Intent::Status);
        assert_eq!(parse("status"), Intent::Status);
        assert_eq!(parse("any updates"), Intent::Status);
        assert_eq!(parse("what questions do you have"), Intent::Questions);
        assert_eq!(parse("what do you need from me"), Intent::Questions);
        assert_eq!(parse("pause my alerts"), Intent::PauseAlerts);
        assert_eq!(parse("turn on alerts"), Intent::ResumeAlerts);
    }

    #[test]
    fn details_and_paging() {
        assert_eq!(
            parse("tell me about number 2"),
            Intent::Details(Target::Numbers(vec![2]))
        );
        assert_eq!(
            parse("more about the first one"),
            Intent::Details(Target::Numbers(vec![1]))
        );
        assert_eq!(
            parse("open number three"),
            Intent::Details(Target::Numbers(vec![3]))
        );
        assert_eq!(parse("details"), Intent::Details(Target::That));
        assert_eq!(parse("more"), Intent::More);
        assert_eq!(parse("next"), Intent::More);
        assert_eq!(parse("keep going"), Intent::More);
        assert_eq!(parse("what else"), Intent::More);
        assert!(matches!(parse("show open roles"), Intent::Show(_)));
    }
}
