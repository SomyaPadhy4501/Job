//! `POST /api/autofill/match-answers` (extension token): the questions a fill
//! couldn't answer, matched to the user's own saved answers under other
//! wording, to their work history, or (a list that doesn't offer the user's
//! answer as worded) to the choice that means it. See
//! [`accounts::answer_match`]: the model only matches, it never writes an
//! answer.
//!
//! Muse's `answer_fields` uses [`match_for`] too, so every worker reuses the
//! same answers.
//!
//! Groq first, then Gemini, within the drafts' time budget. Without either
//! (or with `ai: false`, the extension's "Draft open questions with AI" off)
//! only the work-history rule and the plain choice match run. A day's limit
//! per user keeps the keys' quota for drafts.

use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use accounts::answer_match::{
    self, Matched, Question, SavedAnswer, candidates, clean_questions, pick_option, worked_there,
};
use accounts::answers::Scope;

use crate::AppState;
use crate::autofill::TokenUser;
use crate::error::ApiResult;
use crate::http::JsonBody;

/// Matching requests per user per day.
pub const MATCHES_PER_DAY: i64 = 300;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchBody {
    #[serde(default)]
    company: String,
    #[serde(default)]
    questions: Vec<Question>,
    /// The model may be asked (the extension's AI setting).
    #[serde(default = "yes")]
    ai: bool,
}

fn yes() -> bool {
    true
}

pub async fn match_answers(
    State(state): State<AppState>,
    who: TokenUser,
    JsonBody(body): JsonBody<MatchBody>,
) -> ApiResult<Json<Value>> {
    let questions = clean_questions(body.questions);
    let answers = match_for(&state, who.user.id, &body.company, questions, body.ai).await?;
    Ok(Json(json!({ "answers": answers })))
}

fn squash(s: &str) -> String {
    s.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// Answers for the questions, from the user's saved answers, work history and
/// the lists' own choices. Never more than one per question; a question
/// nothing fits is left out.
pub async fn match_for(
    state: &AppState,
    user_id: Uuid,
    company: &str,
    questions: Vec<Question>,
    ai: bool,
) -> ApiResult<Vec<Matched>> {
    if questions.is_empty() {
        return Ok(Vec::new());
    }
    let profile = crate::profile::load(state, user_id).await?.profile;
    let employers: Vec<String> = profile
        .experience
        .iter()
        .map(|e| e.company.clone())
        .collect();
    let mut out: Vec<Matched> = Vec::new();
    let mut left: Vec<Question> = Vec::new();
    for q in questions {
        if !q.intended.is_empty() {
            if let Some(choice) = pick_option(&q.intended, &q.options) {
                out.push(Matched {
                    id: q.id.clone(),
                    value: choice,
                    how: "option",
                    note: format!(
                        "The choice that means your answer “{}”: check it",
                        q.intended
                    ),
                });
                continue;
            }
        } else if let Some((value, note)) = worked_there(&q.label, company, &employers) {
            let value = if q.options.is_empty() {
                Some(value)
            } else {
                pick_option(&value, &q.options)
            };
            if let Some(value) = value {
                out.push(Matched {
                    id: q.id.clone(),
                    value,
                    how: "history",
                    note,
                });
                continue;
            }
        }
        left.push(q);
    }
    if left.is_empty() || !ai || (state.groq.is_none() && state.gemini.is_none()) {
        return Ok(out);
    }
    // The user's answers for every company, and this one's.
    let here = squash(company);
    let saved: Vec<SavedAnswer> = crate::answers::all(state, user_id)
        .await?
        .into_iter()
        .filter(|a| {
            a.scope != Scope::Company || {
                let theirs = squash(&a.company);
                !theirs.is_empty()
                    && !here.is_empty()
                    && (theirs == here || theirs.contains(&here) || here.contains(&theirs))
            }
        })
        .map(|a| SavedAnswer {
            question: a.question,
            answer: a.answer,
        })
        .collect();
    let answered = candidates(&saved, &left);
    if answered.is_empty() && left.iter().all(|q| q.intended.is_empty()) {
        return Ok(out);
    }
    if crate::auth::rate_limit(
        state,
        &format!("user:{user_id}"),
        "answer_match",
        MATCHES_PER_DAY,
        "Today's matching is used up.",
    )
    .await
    .is_err()
    {
        return Ok(out);
    }
    if let Some(found) = ask(state, &left, &answered).await {
        out.extend(found);
    }
    Ok(out)
}

/// The model's matches: Groq first (a reply that isn't the JSON asked for
/// hands over), then Gemini. None when neither answered usefully: the fill
/// goes on without them.
async fn ask(
    state: &AppState,
    questions: &[Question],
    answered: &[SavedAnswer],
) -> Option<Vec<Matched>> {
    let settings = &state.config.drafts;
    let started = Instant::now();
    let ids: Vec<String> = questions.iter().map(|q| q.id.clone()).collect();
    let prompt = answer_match::prompt(questions, answered);
    if let Some(groq) = &state.groq {
        let time = if state.gemini.is_some() {
            settings.budget.mul_f32(0.5).min(Duration::from_secs(12))
        } else {
            settings.budget
        };
        match groq
            .chat(
                &answer_match::chat_body(&settings.groq_model, &prompt, &ids),
                time,
            )
            .await
        {
            Ok(raw) => match answer_match::parse(&raw, questions, answered) {
                Some(list) => return Some(list),
                None => eprintln!("answer match: groq: the reply wasn't the JSON asked for"),
            },
            Err(e) => eprintln!("answer match: groq: {e}"),
        }
    }
    let gemini = state.gemini.as_ref()?;
    let left = settings.budget.saturating_sub(started.elapsed());
    match gemini
        .generate_first("match", &settings.models, left, |m| {
            answer_match::gemini_body(m, &prompt, &ids)
        })
        .await
    {
        Ok((_, raw)) => answer_match::parse(&raw, questions, answered),
        Err(e) => {
            eprintln!("answer match: gemini: {e}");
            None
        }
    }
}
