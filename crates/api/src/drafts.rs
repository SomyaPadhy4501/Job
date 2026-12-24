//! `POST /api/autofill/draft`: drafts answers to an application's open-ended
//! questions ("Why do you want to work here?", "Describe a project…") from
//! the job, the user's resume and their own story documents (Profile page,
//! `crate::story`). The extension types them in, flagged for review;
//! nothing is ever submitted.
//!
//! - Groq first when `GROQ_API_KEY` is set (`GROQ_MODEL`, default Qwen 3.8
//!   27B), then Gemini (`GEMINI_API_KEY`) with the time left; with neither
//!   the route answers 503.
//! - A draft naming a number none of the materials mention is kept, with a
//!   `note` saying which number to check.
//! - One request per form (all of its questions), sent to the best model
//!   that answers: `GEMINI_MODELS` (best first; default Pro, then Flash,
//!   then Flash-Lite) are tried in turn within one 25 s budget, so a model
//!   that's out of quota, overloaded or slow hands over to the next.
//! - A daily cap per user (owners exempt) and one for the whole server keep
//!   the key's quota from running out.
//! - Questions only the user can answer are refused here, whatever the
//!   extension sends, and never reach the model (`accounts::drafting`).
//! - The job comes from the board when the page's address is a board job,
//!   else from the page's own text. The resume is the one the extension
//!   picked (it must be the caller's), else the default.
//! - For "why us" questions the company is looked up first, so drafts can
//!   say what it does even when the job description doesn't: its own careers
//!   board's description (known job boards only, no quota), else a Google
//!   Search grounded call (only the company's name, careers site and the job
//!   title are sent). Cached a day per company; `DRAFTS_WEB_RESEARCH=false`
//!   turns both off.

use std::collections::HashMap;
use std::fmt;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use accounts::answers::Scope;
use accounts::crypto::Field;
use accounts::drafting::{self, Job, Kind, Materials, Question, SavedIn};
use accounts::gemini::{self, GeminiClient, GeminiError};
use accounts::groq::{self, GroqClient};
use accounts::parser::ParsedResume;

use crate::AppState;
use crate::autofill::TokenUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{JsonBody, today};
use crate::roles::Role;

/// Page text the extension may send, in characters.
const MAX_PAGE_TEXT: usize = 30_000;
/// Models a chain may list.
const MAX_MODELS: usize = 6;

/// Settings read once at start-up.
#[derive(Clone)]
pub struct Settings {
    pub api_key: Option<String>,
    /// Tried in order until one answers: the best first, a fast one last.
    pub models: Vec<String>,
    /// Google's API, without a trailing slash. Tests point it at a fake.
    pub base: String,
    /// All the models' attempts together (the Vercel function gets 30 s).
    pub budget: Duration,
    /// Draft requests per user per day (owners aren't counted).
    pub per_user_per_day: i64,
    /// Draft requests per day for the whole server: keep it under the key's
    /// own daily limit (Google AI Studio shows it).
    pub per_day: i64,
    /// Look the company up on the web for "why us" questions.
    pub research: bool,
    /// Read the employer's own careers board first (known job boards only).
    /// Tests turn it off so they never reach the internet.
    pub board_pages: bool,
    /// Groq (OpenAI-compatible), tried before Gemini when a key is set.
    pub groq_key: Option<String>,
    pub groq_model: String,
    /// Groq's API, without a trailing slash. Tests point it at a fake.
    pub groq_base: String,
    /// Resume tailoring's own model on Groq ([`groq::TAILOR_MODEL`], or
    /// `TAILOR_MODEL`): reserved, so drafts, the match review and the board
    /// check never use it.
    pub tailor_model: String,
    /// Aggressive tailoring reads the company's public GitHub
    /// (`crate::stack_scout`). `TAILOR_STACK_SCOUT=false` turns it off;
    /// tests turn it off so they never reach the internet.
    pub stack_scout: bool,
}

impl fmt::Debug for Settings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Settings")
            .field("api_key", &self.api_key.as_ref().map(|_| "<hidden>"))
            .field("models", &self.models)
            .field("base", &self.base)
            .field("budget", &self.budget)
            .field("per_user_per_day", &self.per_user_per_day)
            .field("per_day", &self.per_day)
            .field("research", &self.research)
            .field("board_pages", &self.board_pages)
            .field("groq_key", &self.groq_key.as_ref().map(|_| "<hidden>"))
            .field("groq_model", &self.groq_model)
            .field("groq_base", &self.groq_base)
            .field("tailor_model", &self.tailor_model)
            .field("stack_scout", &self.stack_scout)
            .finish()
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            api_key: None,
            models: gemini::DEFAULT_MODELS
                .iter()
                .map(|m| (*m).to_owned())
                .collect(),
            base: gemini::DEFAULT_BASE.into(),
            budget: gemini::BUDGET,
            per_user_per_day: 40,
            per_day: 200,
            research: true,
            board_pages: true,
            groq_key: None,
            groq_model: groq::DEFAULT_MODEL.into(),
            groq_base: groq::DEFAULT_BASE.into(),
            tailor_model: groq::TAILOR_MODEL.into(),
            stack_scout: true,
        }
    }
}

/// A comma-separated list of model ids, without bad or repeated ones.
fn model_list(value: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for m in value.split(',').map(str::trim).filter(|m| !m.is_empty()) {
        if !gemini::valid_model(m) {
            tracing::warn!("drafts: {m:?} isn't a model id; skipped");
        } else if !out.iter().any(|o| o == m) && out.len() < MAX_MODELS {
            out.push(m.to_owned());
        }
    }
    out
}

fn env_opt(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

fn env_int(name: &str, default: i64) -> i64 {
    env_opt(name)
        .and_then(|v| v.parse().ok())
        .filter(|&n: &i64| n >= 0)
        .unwrap_or(default)
}

impl Settings {
    /// `GEMINI_MODELS` (best first) wins; `GEMINI_MODEL` alone names a single
    /// model with no fallback; with neither, the default chain.
    pub fn from_env() -> Self {
        let d = Settings::default();
        let tailor_model = match env_opt("TAILOR_MODEL") {
            Some(m) if groq::valid_model(&m) => m,
            _ => d.tailor_model.clone(),
        };
        let models = env_opt("GEMINI_MODELS")
            .or_else(|| env_opt("GEMINI_MODEL"))
            .map(|v| model_list(&v))
            .filter(|list| !list.is_empty())
            .unwrap_or(d.models);
        Self {
            api_key: env_opt("GEMINI_API_KEY"),
            models,
            base: d.base,
            budget: d.budget,
            per_user_per_day: env_int("DRAFTS_PER_USER_PER_DAY", d.per_user_per_day),
            per_day: env_int("DRAFTS_PER_DAY", d.per_day),
            research: env_opt("DRAFTS_WEB_RESEARCH")
                .is_none_or(|v| !matches!(v.as_str(), "0" | "false" | "no" | "off")),
            board_pages: true,
            groq_key: env_opt("GROQ_API_KEY"),
            groq_model: match env_opt("GROQ_MODEL") {
                Some(m) if groq::valid_model(&m) && m != tailor_model => m,
                Some(m) if m == tailor_model => {
                    tracing::warn!(
                        "drafts: GROQ_MODEL {m:?} is reserved for resume tailoring; using {}",
                        d.groq_model
                    );
                    d.groq_model
                }
                Some(m) => {
                    tracing::warn!(
                        "drafts: GROQ_MODEL {m:?} isn't a model id; using {}",
                        d.groq_model
                    );
                    d.groq_model
                }
                None => d.groq_model,
            },
            groq_base: d.groq_base,
            tailor_model,
            stack_scout: env_opt("TAILOR_STACK_SCOUT")
                .is_none_or(|v| !matches!(v.as_str(), "0" | "false" | "no" | "off")),
        }
    }

    /// The Gemini client, when a key is set.
    pub fn client(&self) -> Option<GeminiClient> {
        let key = self.api_key.as_deref()?;
        Some(GeminiClient::new(&self.base, key))
    }

    /// The Groq client, when a key is set.
    pub fn groq_client(&self) -> Option<GroqClient> {
        let key = self.groq_key.as_deref()?;
        Some(GroqClient::new(&self.groq_base, key))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftBody {
    /// The page's address (the extension sends its tab's own, never one the
    /// page names).
    #[serde(default)]
    url: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    company: String,
    /// The posting's text read from the page, when the board doesn't have it.
    #[serde(default)]
    text: String,
    #[serde(default)]
    resume_id: Option<String>,
    #[serde(default)]
    questions: Vec<QuestionBody>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionBody {
    #[serde(default)]
    id: String,
    #[serde(default)]
    label: String,
    /// "short" (a text box), "long" (a text area) or "choice" (a Yes/No or
    /// dropdown, with `options`).
    #[serde(default)]
    kind: String,
    /// A choice question's options, as the form lists them.
    #[serde(default)]
    options: Vec<String>,
    /// The field's `maxlength`, in UTF-16 units.
    #[serde(default)]
    max_chars: Option<usize>,
    /// The draft being replaced (Redraft).
    #[serde(default)]
    previous: Option<String>,
}

/// Asks Groq first (when set up), then the Gemini chain with the time left.
/// A Groq failure, or a Groq answer that isn't the JSON asked for, hands
/// over to Gemini; without Gemini its error is the answer. Returns which
/// model answered and its text.
///
/// A request with choice questions goes to Gemini first and Groq only if
/// Gemini fails: picking an option has to be right, and Groq's model said
/// "has a bachelor's degree" and "highest education: high school" in one
/// answer (seen live 2026-12-05), where Gemini picked all of them right.
pub(crate) async fn generate(
    state: &AppState,
    settings: &Settings,
    materials: &Materials,
    asked: &[Question],
    started: Instant,
) -> Result<(String, String), GeminiError> {
    let choices = asked.iter().any(|q| q.kind == Kind::Choice);
    if choices && let Some(gemini) = &state.gemini {
        let left = settings.budget.saturating_sub(started.elapsed());
        // Leave Groq room to answer when Gemini can't.
        let time = if state.groq.is_some() {
            left.mul_f32(0.7)
        } else {
            left
        };
        match gemini
            .generate_first("draft", &settings.models, time, |model| {
                drafting::request_body(model, materials, asked)
            })
            .await
        {
            Ok(done) => return Ok(done),
            Err(e) if state.groq.is_none() => return Err(e),
            Err(e) => tracing::warn!("draft: gemini: {e}; trying Groq for the choices"),
        }
        if let Some(groq) = &state.groq {
            let body = drafting::chat_body(&settings.groq_model, materials, asked);
            let left = settings.budget.saturating_sub(started.elapsed());
            let raw = groq.chat(&body, left).await?;
            return Ok((format!("groq:{}", settings.groq_model), raw));
        }
    }
    if let Some(groq) = &state.groq {
        let left = settings.budget.saturating_sub(started.elapsed());
        // Leave Gemini room to answer when Groq can't.
        let time = if state.gemini.is_some() {
            left.mul_f32(0.55).min(Duration::from_secs(15))
        } else {
            left
        };
        let body = drafting::chat_body(&settings.groq_model, materials, asked);
        match groq.chat(&body, time).await {
            Ok(raw) if drafting::readable(&raw) || state.gemini.is_none() => {
                return Ok((format!("groq:{}", settings.groq_model), raw));
            }
            Ok(_) => tracing::warn!("draft: groq: answer wasn't the JSON asked for; trying Gemini"),
            Err(e) if state.gemini.is_none() => return Err(e),
            Err(e) => tracing::warn!("draft: groq: {e}; trying Gemini"),
        }
    }
    let gemini = state
        .gemini
        .as_ref()
        .ok_or_else(|| GeminiError::Unavailable("no AI provider".into()))?;
    gemini
        .generate_first(
            "draft",
            &settings.models,
            settings.budget.saturating_sub(started.elapsed()),
            |model| drafting::request_body(model, materials, asked),
        )
        .await
}

/// The job an application page is for: the board's own posting when the page's
/// address is one, else what the page said.
pub(crate) async fn job_of(
    state: &AppState,
    url: &str,
    company: &str,
    title: &str,
    text: &str,
) -> ApiResult<Job> {
    Ok(match crate::matching::board_job(state, url).await? {
        Some(j) => Job {
            company: j.company_name,
            title: j.job_title,
            description: j
                .description
                .as_deref()
                .map(crate::matching::plain_text)
                .unwrap_or_default(),
        },
        None => Job {
            company: company.to_owned(),
            title: title.to_owned(),
            description: accounts::truncate_chars(text, MAX_PAGE_TEXT).to_owned(),
        },
    })
}

/// What the AI may write from: the job, the resume's own text, the profile's
/// history, the saved answers that fit, notes about the company when it's
/// asked about, and the user's story. Contact details are taken out
/// ([`Materials::new`]).
pub(crate) async fn gather(
    state: &AppState,
    user_id: Uuid,
    profile: &accounts::profile::Profile,
    resume: &db::Resume,
    job: Job,
    url: &str,
    asked: &[Question],
) -> ApiResult<Materials> {
    let settings = &state.config.drafts;
    let pool = state.pool()?;
    let keys = state.keyring()?;
    let resume_text = db::matching::resume_text(pool, user_id, resume.id)
        .await?
        .and_then(|t| keys.decrypt(Field::ResumeText, &user_id, &t).ok())
        .and_then(|b| String::from_utf8(b).ok())
        .or_else(|| {
            crate::resumes::parsed_of(state, user_id, resume)
                .ok()
                .flatten()
                .map(|p| parsed_text(&p))
        })
        .unwrap_or_default();
    let answers = crate::answers::all(state, user_id).await?;
    let bank: Vec<SavedIn<'_>> = answers
        .iter()
        .map(|a| SavedIn {
            question: &a.question,
            answer: &a.answer,
            global: a.scope == Scope::Global,
            company: &a.company,
        })
        .collect();
    let saved = drafting::pick_saved(&bank, &job.company, asked);
    let research = if settings.research && drafting::wants_company(asked) {
        let budget = (settings.budget / 3).min(Duration::from_secs(9));
        research_company(state.gemini.as_ref(), settings, &job, url, budget).await
    } else {
        None
    };
    // The user's own story (Profile page): the parts that fit and relate
    // most to these questions.
    let labels: Vec<&str> = asked.iter().map(|q| q.label.as_str()).collect();
    let story = crate::story::for_drafts(state, user_id)
        .await
        .map(|s| s.for_questions(&labels, drafting::STORY_BUDGET));
    Ok(Materials::new(job, &resume_text, profile, saved)
        .with_research(research)
        .with_story(story))
}

/// `POST /api/autofill/draft`
pub async fn draft(
    State(state): State<AppState>,
    who: TokenUser,
    JsonBody(b): JsonBody<DraftBody>,
) -> ApiResult<Json<Value>> {
    if state.gemini.is_none() && state.groq.is_none() {
        return Err(ApiError::Unavailable(
            "AI drafts aren't set up on this server.".into(),
        ));
    }
    let started = Instant::now();
    let settings = &state.config.drafts;
    let user_id = who.user.id;
    let pool = state.pool()?;

    if b.questions.is_empty() {
        return Err(ApiError::bad("Send at least one question."));
    }
    if b.questions.len() > drafting::MAX_QUESTIONS {
        return Err(ApiError::bad(format!(
            "Send at most {} questions at a time.",
            drafting::MAX_QUESTIONS
        )));
    }
    let mut seen = std::collections::HashSet::new();
    let mut skipped: Vec<Value> = Vec::new();
    let mut asked: Vec<Question> = Vec::new();
    // Your profile: what a field lookup may name, and whether "How did you
    // hear about us?" has an answer in it.
    let profile = crate::profile::load(&state, user_id).await?.profile;
    let heard = !profile.misc.how_did_you_hear.trim().is_empty();
    for q in &b.questions {
        if !drafting::valid_id(&q.id) || !seen.insert(q.id.clone()) {
            return Err(ApiError::bad("Each question needs its own id (q0, q1, …)."));
        }
        let kind = Kind::parse(&q.kind);
        let built = if kind == Kind::Choice {
            drafting::choosable(&q.label)
                .and_then(|()| {
                    if drafting::heard_question(&q.label) && !heard {
                        Err("Add your usual answer to “How did you hear about us?” on the Profile page to fill this.")
                    } else {
                        Ok(())
                    }
                })
                .and_then(|()| Question::choice(&q.id, &q.label, &q.options))
        } else if kind == Kind::Field {
            drafting::lookupable(&q.label).map(|()| Question::field(&q.id, &q.label))
        } else {
            drafting::draftable(&q.label).and_then(|()| {
                Question::new(
                    &q.id,
                    &q.label,
                    Kind::parse(&q.kind),
                    q.max_chars,
                    q.previous.as_deref(),
                )
            })
        };
        match built {
            Ok(question) => asked.push(question),
            Err(reason) => skipped.push(json!({ "id": q.id, "reason": reason })),
        }
    }

    // The resume before anything is counted: someone else's is a 404.
    let resume = match b.resume_id.as_deref().filter(|s| !s.is_empty()) {
        Some(id) => {
            let id = Uuid::parse_str(id).map_err(|_| ApiError::NotFound)?;
            db::get_resume(pool, user_id, id)
                .await?
                .ok_or(ApiError::NotFound)?
        }
        // Default first, then newest.
        None => db::list_resumes(pool, user_id)
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| ApiError::bad("Upload a resume first: answers are drafted from it."))?,
    };

    if asked.is_empty() {
        return Ok(Json(
            json!({ "drafts": [], "skipped": skipped, "resumeId": resume.id }),
        ));
    }

    if Role::of(&state.config, &who.user) != Role::Owner {
        crate::auth::rate_limit(
            &state,
            &format!("user:{user_id}"),
            "draft",
            settings.per_user_per_day,
            &format!(
                "You can draft answers {} times a day. Try again tomorrow.",
                settings.per_user_per_day
            ),
        )
        .await?;
    }
    if db::bump_counter(pool, "global", "draft", &today(), 1).await? > settings.per_day {
        return Err(ApiError::Unavailable(
            "AI drafts are paused for today. Try again tomorrow.".into(),
        ));
    }

    let job = job_of(&state, &b.url, &b.company, &b.title, &b.text).await?;
    if job.title.trim().is_empty() && job.description.trim().is_empty() {
        return Err(ApiError::bad("Send the job's title or text."));
    }

    let mut materials = gather(&state, user_id, &profile, &resume, job, &b.url, &asked).await?;
    // Work preferences and the home city go only with a choice question;
    // the names of your profile's fields only with a field lookup.
    if asked.iter().any(|q| q.kind == Kind::Choice) {
        materials = materials.with_preferences(&profile);
    }
    if asked.iter().any(|q| q.kind == Kind::Field) {
        materials = materials.with_profile_fields(&profile);
    }

    let answered = generate(&state, settings, &materials, &asked, started).await;
    let mut model = None;
    let accepted = match answered {
        Ok((by, raw)) => {
            model = Some(by);
            drafting::accept(&raw, &asked, &materials)
        }
        Err(GeminiError::Blocked | GeminiError::Truncated) => drafting::Accepted {
            drafts: Vec::new(),
            skipped: asked
                .iter()
                .map(|q| (q.id.clone(), "The AI couldn't draft this one.".into()))
                .collect(),
            notes: Vec::new(),
        },
        Err(GeminiError::Busy(_)) => {
            return Err(ApiError::Unavailable(
                "The AI is busy. Try Redraft in a minute.".into(),
            ));
        }
        Err(GeminiError::TimedOut) => {
            tracing::warn!("draft: Gemini took too long");
            return Err(ApiError::Unavailable(
                "The AI took too long this time. Try again in a minute.".into(),
            ));
        }
        Err(err) => {
            tracing::error!("draft: {err}");
            return Err(ApiError::Unavailable(
                "AI drafts aren't working right now. Try again later.".into(),
            ));
        }
    };
    db::audit(pool, Some(user_id), "answers_draft").await.ok();

    skipped.extend(
        accepted
            .skipped
            .into_iter()
            .map(|(id, reason)| json!({ "id": id, "reason": reason })),
    );
    let notes: HashMap<String, String> = accepted.notes.into_iter().collect();
    let drafts: Vec<Value> = accepted
        .drafts
        .into_iter()
        .map(|(id, answer)| match notes.get(&id) {
            // Something in it to check ("Check the number 87…").
            Some(note) => json!({ "id": id, "answer": answer, "note": note }),
            None => json!({ "id": id, "answer": answer }),
        })
        .collect();
    Ok(Json(json!({
        "drafts": drafts,
        "skipped": skipped,
        "resumeId": resume.id,
        // Which model wrote them (the first in the chain that answered).
        "model": model,
    })))
}

/// Company notes from a web search, by company and careers site: found ones
/// for a day, "couldn't tell" for an hour. Per server instance.
type ResearchCache = Mutex<HashMap<String, (Instant, Option<String>)>>;
static RESEARCH: LazyLock<ResearchCache> = LazyLock::new(Default::default);
const RESEARCH_FOUND_FOR: Duration = Duration::from_secs(24 * 3600);
const RESEARCH_MISSING_FOR: Duration = Duration::from_secs(3600);
const RESEARCH_ENTRIES: usize = 500;

/// Where the job is posted, as a hint for the search: the host and the first
/// path segment (`ats.rippling.com/neosigma`), never the query.
fn site_hint(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let mut parts = rest.split(['/', '?', '#']);
    let host = parts.next().unwrap_or("");
    match parts.next().filter(|s| !s.is_empty()) {
        Some(first) => format!("{host}/{first}"),
        None => host.to_owned(),
    }
}

/// Facts about the company from a grounded Gemini call, within `budget`.
/// Only the company's name, its careers site and the job title are sent.
/// Any failure means no notes, never a failed draft.
pub(crate) async fn research_company(
    gemini: Option<&GeminiClient>,
    settings: &Settings,
    job: &Job,
    url: &str,
    budget: Duration,
) -> Option<String> {
    let company = accounts::clean_line(&job.company);
    let site = site_hint(accounts::truncate_chars(url, 2000));
    if company.is_empty() && site.is_empty() {
        return None;
    }
    let key = format!("{}|{}", company.to_lowercase(), site.to_lowercase());
    {
        let cache = RESEARCH.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((until, notes)) = cache.get(&key)
            && *until > Instant::now()
        {
            return notes.clone();
        }
    }
    let from_board = if settings.board_pages {
        board_notes(url, &company).await
    } else {
        None
    };
    if let Some(notes) = from_board {
        tracing::info!("draft: company notes from its careers board");
        remember(key, Some(notes.clone()));
        return Some(notes);
    }
    // A web search needs Gemini (Google Search grounding).
    let gemini = gemini?;
    let notes = match gemini
        .generate_first("search", &settings.models, budget, |model| {
            drafting::research_body(model, &company, &site, &job.title)
        })
        .await
    {
        Ok((model, raw)) => {
            let notes = drafting::research_notes(&raw);
            tracing::info!(
                "draft: company research by {model}: {}",
                if notes.is_some() {
                    "found"
                } else {
                    "not identified"
                }
            );
            notes
        }
        Err(e) => {
            // Out of quota or overloaded: don't ask again for every draft.
            tracing::warn!("draft: company research failed: {e}; not asking again for 10 minutes");
            remember_for(key, None, RESEARCH_FAILED_FOR);
            return None;
        }
    };
    remember(key, notes.clone());
    notes
}

/// A failed lookup (Gemini busy or out of quota) is retried after this.
const RESEARCH_FAILED_FOR: Duration = Duration::from_secs(600);

fn remember(key: String, notes: Option<String>) {
    let keep = if notes.is_some() {
        RESEARCH_FOUND_FOR
    } else {
        RESEARCH_MISSING_FOR
    };
    remember_for(key, notes, keep);
}

fn remember_for(key: String, notes: Option<String>, keep: Duration) {
    let mut cache = RESEARCH.lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() >= RESEARCH_ENTRIES {
        cache.clear();
    }
    cache.insert(key, (Instant::now() + keep, notes));
}

/// For reading careers boards: short limits, and redirects only within the
/// same host, so a known board host can't send the server somewhere else.
static BOARD_HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .connect_timeout(Duration::from_secs(3))
        // Same-host redirects only (Rippling sends /neosigma to /neosigma/jobs).
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let same_host = attempt
                .previous()
                .first()
                .is_some_and(|first| first.host_str() == attempt.url().host_str())
                && attempt.url().scheme() == "https";
            if same_host && attempt.previous().len() <= 3 {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .user_agent("Mozilla/5.0 (compatible; JobBoardDrafts/1.0)")
        .build()
        .unwrap_or_default()
});
const BOARD_MAX_BYTES: usize = 3_000_000;

/// The employer's description from its own careers board, for a job page on
/// a known job board (`drafting::board_page`). Public pages only; nothing
/// about the user is sent.
async fn board_notes(url: &str, company: &str) -> Option<String> {
    let page = drafting::board_page(accounts::truncate_chars(url, 2000))?;
    let res = BOARD_HTTP.get(&page).send().await.ok()?;
    if !res.status().is_success()
        || res
            .content_length()
            .is_some_and(|n| n > BOARD_MAX_BYTES as u64)
    {
        return None;
    }
    let bytes = res.bytes().await.ok()?;
    if bytes.len() > BOARD_MAX_BYTES {
        return None;
    }
    drafting::board_description(&String::from_utf8_lossy(&bytes), company)
}

/// A resume parsed before its text was stored: its parsed history as text.
pub(crate) fn parsed_text(p: &ParsedResume) -> String {
    let mut out = Vec::new();
    for e in &p.experience {
        out.push(format!(
            "{} at {} ({} to {})\n{}",
            e.title, e.company, e.start_date, e.end_date, e.description
        ));
    }
    for e in &p.education {
        out.push(format!(
            "{} {} at {} ({} to {})",
            e.degree, e.field, e.school, e.start_date, e.end_date
        ));
    }
    if !p.skills.is_empty() {
        out.push(format!("Skills: {}", p.skills.join(", ")));
    }
    out.join("\n\n")
}
