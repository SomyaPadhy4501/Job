//! AI cover letters (owner's call, 2026-12-24): when an application has a
//! place for one, the extension asks for it here, types it into the text box
//! or attaches the PDF made from it, and the user reads it on the Queue page
//! before anything is sent (R-A1).
//!
//! - `POST /api/autofill/cover`: writes one for a job from one of the user's
//!   resumes, or answers the one written before for the same job and resume.
//!   The AI gets what drafts get (`crate::drafts::gather`: no contact details)
//!   and writes the body only; `accounts::drafting` checks it (no placeholder,
//!   link or invented claim; a number that's in none of the materials comes
//!   back as a note to check), and `accounts::cover` puts the greeting, the
//!   name and the contact line around it.
//! - The text is stored encrypted (`cover_letters`, migration 031), the PDF in
//!   the bucket the resumes are in. Letters never change: a new writing
//!   ("New AI answers", `supersede`) is a new letter, so the one an approved
//!   application names is the one sent.

use std::time::Instant;

use axum::Json;
use axum::extract::{Path, State};
use axum::response::Response;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use accounts::cover::{self, Letter, Sender};
use accounts::crypto::Field;
use accounts::drafting::{self, Question};
use accounts::gemini::GeminiError;

use crate::AppState;
use crate::auth::Signed;
use crate::autofill::TokenUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{JsonBody, parse_id, today};
use crate::roles::Role;

/// Letters written per user per day (owners aren't counted).
pub const LETTERS_PER_DAY: i64 = 40;
/// Letters kept per user; the oldest go first, with their files.
pub const MAX_LETTERS: i64 = 200;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteBody {
    /// The application page, its job and its own text, as for a draft.
    #[serde(default)]
    url: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    company: String,
    #[serde(default)]
    text: String,
    /// The resume going with it: an id, or `local:<company key>` for the
    /// company's tailored one. None: the default.
    #[serde(default)]
    resume_id: Option<String>,
}

/// What's encrypted in `letter_data`.
#[derive(Serialize, Deserialize)]
struct Stored {
    text: String,
    body: String,
    #[serde(default)]
    note: Option<String>,
}

fn stored(state: &AppState, user_id: Uuid, l: &db::letters::Letter) -> ApiResult<Stored> {
    Ok(state
        .keyring()?
        .decrypt_json(Field::CoverLetter, &user_id, &l.letter_data)?)
}

fn view(l: &db::letters::Letter, s: &Stored) -> Value {
    json!({
        "id": l.id,
        "company": l.company,
        "title": l.title,
        "text": s.text,
        "note": s.note,
        "fileName": l.file_name,
        "resumeId": l.resume_id,
    })
}

/// The same job on another page: company and role, letters and digits only.
fn job_key(company: &str, title: &str) -> String {
    let plain = |s: &str| -> String {
        s.to_lowercase()
            .chars()
            .filter(|c| c.is_alphanumeric())
            .take(120)
            .collect()
    };
    let company = match crate::tailor::company_key(company) {
        k if k.is_empty() => plain(company),
        k => k,
    };
    format!("{company}|{}", plain(title))
}

/// The resume the letter is written from; someone else's is a 404.
async fn resume_for(
    state: &AppState,
    user_id: Uuid,
    wanted: Option<&str>,
) -> ApiResult<db::Resume> {
    let pool = state.pool()?;
    let id = match wanted.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => match id.strip_prefix("local:") {
            Some(key) => {
                db::tailored::for_company(pool, user_id, key)
                    .await?
                    .ok_or(ApiError::NotFound)?
                    .resume_id
            }
            None => Uuid::parse_str(id).map_err(|_| ApiError::NotFound)?,
        },
        None => {
            // Default first, then newest.
            return db::list_resumes(pool, user_id)
                .await?
                .into_iter()
                .next()
                .ok_or_else(|| {
                    ApiError::bad("Upload a resume first: cover letters are written from it.")
                });
        }
    };
    db::get_resume(pool, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)
}

/// `POST /api/autofill/cover` -> `{ id, text, note, fileName, … }`
pub async fn write(
    State(state): State<AppState>,
    who: TokenUser,
    JsonBody(b): JsonBody<WriteBody>,
) -> ApiResult<Json<Value>> {
    if state.gemini.is_none() && state.groq.is_none() {
        return Err(ApiError::Unavailable(
            "AI cover letters aren't set up on this server.".into(),
        ));
    }
    let started = Instant::now();
    let settings = &state.config.drafts;
    let user_id = who.user.id;
    let pool = state.pool()?;
    let resume = resume_for(&state, user_id, b.resume_id.as_deref()).await?;
    let job = crate::drafts::job_of(&state, &b.url, &b.company, &b.title, &b.text).await?;
    if job.title.trim().is_empty() {
        return Err(ApiError::bad("Send the job's title."));
    }
    let (company, title) = (
        accounts::clean_line(accounts::truncate_chars(&job.company, 200)),
        accounts::clean_line(accounts::truncate_chars(&job.title, 300)),
    );
    let key = job_key(&company, &title);
    let before = db::letters::latest(pool, user_id, &key, resume.id).await?;
    let before = match &before {
        Some(l) => Some((l, stored(&state, user_id, l)?)),
        None => None,
    };
    if let Some((l, s)) = &before
        && !l.superseded
    {
        return Ok(Json(view(l, s)));
    }

    if Role::of(&state.config, &who.user) != Role::Owner {
        crate::auth::rate_limit(
            &state,
            &format!("user:{user_id}"),
            "cover",
            LETTERS_PER_DAY,
            &format!(
                "You can have {LETTERS_PER_DAY} cover letters written a day. Try again tomorrow."
            ),
        )
        .await?;
    }
    if db::bump_counter(pool, "global", "draft", &today(), 1).await? > settings.per_day {
        return Err(ApiError::Unavailable(
            "AI drafts are paused for today. Try again tomorrow.".into(),
        ));
    }
    let profile = crate::profile::load(&state, user_id).await?.profile;
    let sender = Sender::of(&profile);
    if sender.name.is_empty() {
        return Err(ApiError::bad(
            "Add your name on the Profile page first: the letter is signed with it.",
        ));
    }
    let asked = [Question::letter(
        before.as_ref().map(|(_, s)| s.body.as_str()),
    )];
    let materials =
        crate::drafts::gather(&state, user_id, &profile, &resume, job, &b.url, &asked).await?;
    let (model, raw) = crate::drafts::generate(&state, settings, &materials, &asked, started)
        .await
        .map_err(|e| {
            tracing::warn!("cover letter: {e}");
            ApiError::Unavailable(
                match e {
                    GeminiError::Busy(_) | GeminiError::TimedOut => {
                        "The AI is busy. Try again in a minute."
                    }
                    _ => "The AI couldn't write a cover letter this time.",
                }
                .into(),
            )
        })?;
    let mut accepted = drafting::accept(&raw, &asked, &materials);
    let Some((_, body)) = accepted.drafts.pop() else {
        let why = accepted.skipped.pop().map(|(_, w)| w).unwrap_or_default();
        return Err(ApiError::Unavailable(format!(
            "The AI's cover letter couldn't be used. {why}"
        )));
    };
    let note = accepted.notes.pop().map(|(_, n)| n);

    let date = time::OffsetDateTime::now_utc()
        .format(time::macros::format_description!(
            "[month repr:long] [day padding:none], [year]"
        ))
        .map_err(|_| ApiError::Internal)?;
    let letter = Letter {
        sender: &sender,
        company: &company,
        date: &date,
        body: &body,
    };
    let saved = Stored {
        text: letter.text(),
        body: body.clone(),
        note,
    };
    let pdf = letter.pdf();
    let file_name = cover::file_name(&sender.name, &company);
    let size = i32::try_from(pdf.len()).map_err(|_| ApiError::Internal)?;
    // The bucket the resumes use, main or fallback; reserved first, so a save
    // that fails half-way leaves no file behind (the daily cleanup takes it).
    let object_key = {
        let mut conn = pool.acquire().await.map_err(db::DbError::from)?;
        crate::resumes::new_object_key(&state, &mut conn, user_id, i64::from(size), None).await?
    }
    .ok_or_else(|| ApiError::Unavailable("Uploads are paused for now. Try again later.".into()))?;
    db::reserve_object(pool, &object_key).await?;
    state
        .storage
        .put(&object_key, pdf, "application/pdf")
        .await?;
    let enc = state
        .keyring()?
        .encrypt_json(Field::CoverLetter, &user_id, &saved);
    let id = db::letters::insert(
        pool,
        &db::letters::NewLetter {
            user_id,
            job_key: &key,
            company: &company,
            title: &title,
            resume_id: resume.id,
            letter_data: &enc,
            file_name: &file_name,
            object_key: &object_key,
            size_bytes: size,
        },
    )
    .await?;
    db::deletion_done(pool, &object_key).await?;
    db::letters::prune(pool, user_id, MAX_LETTERS).await.ok();
    db::audit(pool, Some(user_id), "cover_letter").await.ok();
    let l = db::letters::get(pool, user_id, id)
        .await?
        .ok_or(ApiError::Internal)?;
    let mut out = view(&l, &saved);
    out["model"] = json!(model);
    Ok(Json(out))
}

/// "New AI answers" on the Queue page: the letters this summary names are
/// written again by the next fill.
pub(crate) async fn supersede(state: &AppState, user_id: Uuid, summary: &Value) -> ApiResult<()> {
    let ids = summary["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| f["letter"].as_str())
        .filter_map(|id| Uuid::parse_str(id).ok());
    for id in ids.take(5) {
        db::letters::supersede(state.pool()?, user_id, id).await?;
    }
    Ok(())
}

async fn owned(state: &AppState, user_id: Uuid, id: &str) -> ApiResult<db::letters::Letter> {
    let id = parse_id(id)?;
    db::letters::get(state.pool()?, user_id, id)
        .await?
        .ok_or(ApiError::NotFound)
}

async fn pdf_of(state: &AppState, user_id: Uuid, id: &str) -> ApiResult<Response> {
    let l = owned(state, user_id, id).await?;
    crate::resumes::stored_file(state, &l.object_key, "application/pdf", &l.file_name).await
}

/// `GET /api/autofill/cover/{id}/file`: the PDF the extension attaches.
pub async fn autofill_file(
    State(state): State<AppState>,
    who: TokenUser,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    pdf_of(&state, who.user.id, &id).await
}

/// `GET /api/me/cover/{id}`: the letter, for the Queue page.
pub async fn show(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let l = owned(&state, signed.user.id, &id).await?;
    let s = stored(&state, signed.user.id, &l)?;
    Ok(Json(view(&l, &s)))
}

/// `GET /api/me/cover/{id}/file`
pub async fn file(
    State(state): State<AppState>,
    signed: Signed,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    pdf_of(&state, signed.user.id, &id).await
}

/// For the account export.
pub async fn export_json(state: &AppState, user_id: Uuid) -> ApiResult<Value> {
    // None yet, or the table isn't there yet: an empty list.
    let rows = db::letters::all(state.pool()?, user_id)
        .await
        .unwrap_or_default();
    rows.iter()
        .map(|l| Ok(view(l, &stored(state, user_id, l)?)))
        .collect::<ApiResult<Vec<_>>>()
        .map(Value::Array)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_job_is_the_same_however_it_is_spelled() {
        assert_eq!(
            job_key(
                "Tailscale, Inc.",
                "Software Engineer, Infrastructure & Tooling"
            ),
            job_key("tailscale", "Software Engineer - Infrastructure & Tooling")
        );
        assert_ne!(
            job_key("Acme", "Backend Engineer"),
            job_key("Acme", "Frontend Engineer")
        );
    }
}
