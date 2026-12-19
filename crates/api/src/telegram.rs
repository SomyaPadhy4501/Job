//! The Telegram adapter for `chat.rs`: `POST /api/telegram/webhook`.
//!
//! Telegram calls it with every message to the bot and the secret given to
//! `setWebhook` in `X-Telegram-Bot-Api-Secret-Token`; anything without that
//! secret is refused. The reply goes back in the webhook's own response
//! (`{"method":"sendMessage",…}`), so answering needs no outgoing call.
//! Only private chats are answered: an account is linked to one person.
//!
//! Replies are HTML (`parse_mode`), with every piece of text escaped. A job
//! list gets a "Queue" button per job; a tap arrives as a `callback_query`
//! (so `setWebhook` must allow `message` and `callback_query`) and is
//! answered with a short notice, the same as sending `/apply <number>`.
//! Other taps ("More ▶", "Answer", "Skip", see `chat::TapData`) are
//! answered with a new message in the webhook's response, and the tap's
//! spinner is stopped with an outgoing `answerCallbackQuery`.
//!
//! Also the apply agent's messages ([`agent_update`], [`agent_note`]):
//! what it did with an application, and the questions it needs answered,
//! each with an "Answer" button.

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use serde_json::{Value, json};
use uuid::Uuid;

use accounts::crypto::Field;
use accounts::token::ct_eq;

use crate::AppState;
use crate::alerts::safe_url;
use crate::chat::{self, Button, Channel, Incoming, MENU, Menu, Reply, TapData, Tapped};
use crate::error::{ApiError, ApiResult};
use crate::notify::{self, Sent};
use crate::queue::Question;

pub const SECRET_HEADER: &str = "x-telegram-bot-api-secret-token";
/// `callback_data` of a job's "Queue" button: `queue:<job id>`.
pub const QUEUE_PREFIX: &str = "queue:";
/// Telegram's limit for a callback notice.
const NOTICE_CHARS: usize = 190;

pub async fn webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    let Some(secret) = state.config.notify.telegram_webhook_secret.as_deref() else {
        return Err(ApiError::NotFound);
    };
    let given = headers
        .get(SECRET_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !ct_eq(given.as_bytes(), secret.as_bytes()) {
        return Err(ApiError::Unauthorized);
    }
    // Anything unreadable is acknowledged and dropped: a non-2xx answer makes
    // Telegram retry the same update for hours.
    let update: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    if let Some(tap) = update.get("callback_query") {
        return Ok(Json(button_tap(&state, tap).await));
    }
    let message = update
        .get("message")
        .or_else(|| update.get("edited_message"));
    let Some(message) = message else {
        return Ok(Json(json!({})));
    };
    let chat = &message["chat"];
    let (Some(chat_id), Some(text)) = (chat["id"].as_i64(), message["text"].as_str()) else {
        return Ok(Json(json!({})));
    };
    if chat["type"].as_str() != Some("private") {
        return Ok(Json(json!({})));
    }
    let reply = answer(&state, chat_id, text).await;
    Ok(Json(send_message(&state, chat_id, &reply)))
}

/// The webhook response that sends `reply` to the chat.
fn send_message(state: &AppState, chat_id: i64, reply: &Reply) -> Value {
    let mut out = json!({
        "method": "sendMessage",
        "chat_id": chat_id,
        "text": html(reply),
        "parse_mode": "HTML",
        "disable_web_page_preview": true,
    });
    if let Some(markup) = markup(&state.config.notify.site_url, reply) {
        out["reply_markup"] = markup;
    }
    out
}

async fn answer(state: &AppState, chat_id: i64, text: &str) -> Reply {
    let address = chat_id.to_string();
    // Long enough for an answer to an application question.
    let incoming = Incoming {
        channel: Channel::Telegram,
        address: &address,
        text: accounts::truncate_chars(text, accounts::answers::MAX_ANSWER_CHARS),
    };
    match chat::handle(state, &incoming).await {
        Ok(reply) => reply,
        Err(ApiError::TooMany(why)) => why.into(),
        Err(e) => {
            tracing::error!("telegram: command failed: {e:?}");
            "Something went wrong. Try again in a minute.".into()
        }
    }
}

/// A tap on an inline button. "Queue" is answered with a short notice over
/// the chat (`answerCallbackQuery`), so the job list stays as it was; the
/// other buttons get a message.
async fn button_tap(state: &AppState, tap: &Value) -> Value {
    let Some(tap_id) = tap["id"].as_str() else {
        return json!({});
    };
    let notice = |text: &str| {
        json!({
            "method": "answerCallbackQuery",
            "callback_query_id": tap_id,
            "text": accounts::truncate_chars(text, NOTICE_CHARS),
        })
    };
    let chat = &tap["message"]["chat"];
    let data = tap["data"].as_str().and_then(TapData::parse);
    let (Some(chat_id), Some("private"), Some(data)) =
        (chat["id"].as_i64(), chat["type"].as_str(), data)
    else {
        return notice("");
    };
    if let TapData::Queue(job) = data {
        let reply = answer(state, chat_id, &format!("/apply {job}")).await;
        let first = reply.plain();
        return notice(first.lines().next().unwrap_or(""));
    }
    let address = chat_id.to_string();
    match chat::tap(state, Channel::Telegram, &address, data).await {
        Ok(Tapped::Notice(text)) => notice(&text),
        Ok(Tapped::Reply(reply)) => {
            // Stop the button's spinner; the message goes in the response.
            let _ = notify::answer_callback(state, tap_id, "").await;
            send_message(state, chat_id, &reply)
        }
        Err(ApiError::TooMany(why)) => notice(&why),
        Err(e) => {
            tracing::error!("telegram: tap failed: {e:?}");
            notice("Something went wrong. Try again in a minute.")
        }
    }
}

/// Text for Telegram's HTML mode: only `&`, `<` and `>` need escaping (and
/// `"` inside an attribute).
pub fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The reply as Telegram HTML: a job is the company in bold, the title, and
/// where it is, with its number and a link to the posting.
pub fn html(reply: &Reply) -> String {
    let mut text = escape(&reply.head);
    for job in &reply.jobs {
        let place = job
            .place
            .as_deref()
            .map(|l| format!("📍 {} · ", escape(l)))
            .unwrap_or_default();
        text.push_str(&format!(
            "\n<b>{}</b> — {}\n{place}<a href=\"{}\">Open posting</a> · #{}\n",
            escape(&job.company),
            escape(&job.title),
            escape(&job.url),
            job.id
        ));
    }
    if !reply.foot.is_empty() {
        text.push('\n');
        text.push_str(&escape(&reply.foot));
    }
    text
}

fn button_json(button: &Button) -> Value {
    match button {
        Button::Tap { text, data } => json!({ "text": text, "callback_data": data }),
        Button::Link { text, url } => json!({ "text": text, "url": url }),
    }
}

/// Buttons: a "Queue" button per listed job (two per row), the reply's own
/// buttons, and, under a job list, links to the queue and the board;
/// otherwise the menu, when the reply asks for it.
pub fn markup(site: &str, reply: &Reply) -> Option<Value> {
    let mut rows: Vec<Value> = reply
        .jobs
        .chunks(2)
        .map(|pair| {
            json!(
                pair.iter()
                    .map(|job| json!({
                        "text": format!("➕ Queue #{}", job.id),
                        "callback_data": format!("{QUEUE_PREFIX}{}", job.id),
                    }))
                    .collect::<Vec<_>>()
            )
        })
        .collect();
    rows.extend(
        reply
            .buttons
            .iter()
            .filter(|row| !row.is_empty())
            .map(|row| json!(row.iter().map(button_json).collect::<Vec<_>>())),
    );
    let site = site.trim_end_matches('/');
    if !reply.jobs.is_empty() && site.starts_with("https://") {
        rows.push(json!([
            { "text": "📋 My queue", "url": format!("{site}/queue") },
            { "text": "🌐 Job board", "url": format!("{site}/") },
        ]));
    }
    if !rows.is_empty() {
        return Some(json!({ "inline_keyboard": rows }));
    }
    match reply.menu {
        Menu::Leave => None,
        Menu::Hide => Some(json!({ "remove_keyboard": true })),
        Menu::Show => Some(json!({
            "keyboard": MENU
                .iter()
                .map(|row| row.iter().map(|label| json!({ "text": label })).collect::<Vec<_>>())
                .collect::<Vec<_>>(),
            "resize_keyboard": true,
            "is_persistent": true,
        })),
    }
}

// ---------------------------------------------------------------------------
// The apply agent's messages

/// One application the agent moved, as the user's chat shows it.
pub struct AgentUpdate<'a> {
    pub item_id: Uuid,
    pub company: &'a str,
    pub title: &'a str,
    pub apply_url: &'a str,
    pub status: &'a str,
    pub note: Option<&'a str>,
    pub questions: &'a [Question],
}

const SUBMITTED_LINE: &str = "✅ Sent: the application you approved was submitted.";
const PREPARED_LINE: &str = "📝 Filled and waiting for your approval: read the whole \
                             application on the Queue page, change anything you like, then \
                             press Submit there.";
const NEEDS_YOU_LINE: &str = "✋ The apply agent needs you.";
const ANSWER_HINT: &str = "Tap a question to answer it here. Your answers are saved to your \
                           answer bank, and the agent tries again once the required ones are in.";

/// The message (HTML) and its buttons: an "Answer" button per open
/// question, then the queue and the application.
pub fn agent_message(site: &str, u: &AgentUpdate<'_>) -> (String, Value) {
    let headline = match u.status {
        crate::queue::AGENT_SUBMITTED | "submitted" => SUBMITTED_LINE,
        "prepared" => PREPARED_LINE,
        _ => NEEDS_YOU_LINE,
    };
    let mut text = format!(
        "🤖 <b>{}</b> — {}\n{headline}",
        escape(u.company),
        escape(u.title)
    );
    if let Some(note) = u.note.map(str::trim).filter(|n| !n.is_empty()) {
        text.push_str(&format!("\n\n{}", escape(&chat::short(note, 500))));
    }
    let open: Vec<(usize, &Question)> = u
        .questions
        .iter()
        .enumerate()
        .filter(|(_, q)| !q.answered)
        .collect();
    let mut rows: Vec<Value> = Vec::new();
    if u.status == "needs_you" && !open.is_empty() {
        text.push_str("\n\n<b>Questions for you:</b>");
        for (n, (_, q)) in open.iter().enumerate() {
            text.push_str(&format!(
                "\n{}. {}{}",
                n + 1,
                escape(&chat::short(&q.label, 200)),
                if q.required { " <i>(required)</i>" } else { "" }
            ));
        }
        text.push_str("\n\n");
        text.push_str(ANSWER_HINT);
        for (i, q) in &open {
            if let Some(data) = TapData::Answer(u.item_id, *i as i32).data() {
                rows.push(json!([{
                    "text": format!("✍️ Answer: {}", chat::short(&q.label, 32)),
                    "callback_data": data,
                }]));
            }
        }
    } else if u.status == "needs_you"
        && let Some(data) = TapData::Retry(u.item_id).data()
    {
        // Nothing to answer here (an error, a sign-in that didn't finish):
        // one tap sends it back to the agent.
        rows.push(json!([{ "text": "🔁 Try again", "callback_data": data }]));
    }
    let site = site.trim_end_matches('/');
    let mut links: Vec<Value> = Vec::new();
    if site.starts_with("https://") {
        links.push(json!({ "text": "📋 My queue", "url": format!("{site}/queue") }));
    }
    let url = safe_url(u.apply_url, "");
    if url.starts_with("https://") {
        links.push(json!({ "text": "🔗 Open application", "url": url }));
    }
    if !links.is_empty() {
        rows.push(Value::from(links));
    }
    (text, json!({ "inline_keyboard": rows }))
}

/// Tells the user's linked Telegram chat what the agent did with an
/// application. Nothing happens without a linked chat or a bot; a failure
/// is logged and never reaches the agent's call.
pub async fn agent_update(state: &AppState, user_id: Uuid, row: &db::queue::QueueRow) {
    if !state.config.notify.telegram_ready() {
        return;
    }
    let chat_id = match chat::address_of(state, user_id, "telegram").await {
        Ok(Some(id)) => id,
        Ok(None) => return,
        Err(e) => {
            tracing::warn!("telegram: agent update skipped: {e:?}");
            return;
        }
    };
    let Ok((note, questions)) = readable(state, user_id, row) else {
        tracing::warn!("telegram: agent update for item {} unreadable", row.id);
        return;
    };
    let (text, markup) = agent_message(
        &state.config.notify.site_url,
        &AgentUpdate {
            item_id: row.id,
            company: &row.company,
            title: &row.title,
            apply_url: &row.apply_url,
            status: &row.status,
            note: note.as_deref(),
            questions: &questions,
        },
    );
    if notify::send_telegram_html(state, &chat_id, &text, Some(markup)).await == Sent::Failed {
        tracing::warn!("telegram: agent update for item {} not sent", row.id);
    }
}

/// An item's note and questions, decrypted.
fn readable(
    state: &AppState,
    user_id: Uuid,
    row: &db::queue::QueueRow,
) -> ApiResult<(Option<String>, Vec<Question>)> {
    let note = match &row.note {
        Some(enc) => {
            let raw = state.keyring()?.decrypt(Field::QueueNote, &user_id, enc)?;
            String::from_utf8(raw).ok()
        }
        None => None,
    };
    Ok((note, crate::queue::questions_of(state, user_id, row)?))
}

/// A message from the agent about itself (`/api/agent/notify`). True when
/// Telegram took it.
pub async fn agent_note(state: &AppState, user_id: Uuid, text: &str) -> bool {
    if !state.config.notify.telegram_ready() {
        return false;
    }
    let Ok(Some(chat_id)) = chat::address_of(state, user_id, "telegram").await else {
        return false;
    };
    let site = state.config.notify.site_url.trim_end_matches('/');
    let markup = if site.starts_with("https://") {
        let queue = json!({ "text": "📋 My queue", "url": format!("{site}/queue") });
        Some(json!({ "inline_keyboard": [[queue]] }))
    } else {
        None
    };
    let html = format!("🤖 <b>Apply agent</b>\n{}", escape(text));
    notify::send_telegram_html(state, &chat_id, &html, markup).await == Sent::Yes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::JobCard;

    fn q(label: &str, required: bool, answered: bool) -> Question {
        Question {
            label: label.into(),
            required,
            answered,
        }
    }

    #[test]
    fn an_agent_message_lists_open_questions_with_answer_buttons() {
        let item = Uuid::new_v4();
        let questions = [
            q("How did you hear about us? <b>", true, false),
            q("Already answered", false, true),
            q(&"Desired salary range ".repeat(20), false, false),
        ];
        let (text, markup) = agent_message(
            "https://site.example/",
            &AgentUpdate {
                item_id: item,
                company: "R&D Co",
                title: "Engineer <II>",
                apply_url: "https://jobs.example/apply?a=1&b=2",
                status: "needs_you",
                note: Some("Stuck on 2 questions."),
                questions: &questions,
            },
        );
        assert!(
            text.starts_with("🤖 <b>R&amp;D Co</b> — Engineer &lt;II&gt;\n✋"),
            "{text}"
        );
        assert!(
            text.contains("1. How did you hear about us? &lt;b&gt; <i>(required)</i>"),
            "{text}"
        );
        assert!(
            !text.contains("Already answered"),
            "answered ones aren't asked again"
        );
        assert!(text.contains("Stuck on 2 questions."));
        assert!(text.chars().count() < 4096);
        let rows = markup["inline_keyboard"].as_array().unwrap();
        assert_eq!(
            rows.len(),
            3,
            "two Answer buttons, then the links: {markup}"
        );
        assert_eq!(
            rows[0][0]["callback_data"],
            format!("ans:{}:0", item.simple())
        );
        assert_eq!(
            rows[1][0]["callback_data"],
            format!("ans:{}:2", item.simple())
        );
        assert!(rows[1][0]["text"].as_str().unwrap().chars().count() <= 45);
        for row in rows {
            for b in row.as_array().unwrap() {
                if let Some(d) = b["callback_data"].as_str() {
                    assert!(d.len() <= chat::TAP_DATA_BYTES);
                }
            }
        }
        assert_eq!(rows[2][0]["url"], "https://site.example/queue");
        assert_eq!(rows[2][1]["url"], "https://jobs.example/apply?a=1&b=2");
    }

    #[test]
    fn a_needs_you_message_without_questions_offers_try_again() {
        let item = Uuid::new_v4();
        let (text, markup) = agent_message(
            "https://site.example",
            &AgentUpdate {
                item_id: item,
                company: "HPE",
                title: "Cloud Engineer",
                apply_url: "https://jobs.example/a",
                status: "needs_you",
                note: Some("The sign-in step didn't finish."),
                questions: &[q("done already", true, true)],
            },
        );
        assert!(!text.contains("Questions"), "{text}");
        let rows = markup["inline_keyboard"].as_array().unwrap();
        assert_eq!(rows[0][0]["text"], "🔁 Try again");
        assert_eq!(
            rows[0][0]["callback_data"],
            format!("again:{}", item.simple())
        );
        assert_eq!(rows[1][0]["url"], "https://site.example/queue");
    }

    #[test]
    fn submitted_and_prepared_messages_have_no_questions() {
        let item = Uuid::new_v4();
        for status in ["submitted_by_agent", "prepared"] {
            let (text, markup) = agent_message(
                "https://site.example",
                &AgentUpdate {
                    item_id: item,
                    company: "Acme",
                    title: "SWE",
                    apply_url: "javascript:alert(1)",
                    status,
                    note: None,
                    questions: &[q("left over", true, false)],
                },
            );
            assert!(!text.contains("Questions"), "{text}");
            let rows = markup["inline_keyboard"].as_array().unwrap();
            assert_eq!(rows.len(), 1);
            assert_eq!(
                rows[0].as_array().unwrap().len(),
                1,
                "no unsafe application link"
            );
        }
    }

    #[test]
    fn reply_buttons_follow_the_job_buttons() {
        let reply = Reply {
            head: "Jobs:\n".into(),
            jobs: vec![JobCard {
                id: 3,
                company: "A".into(),
                title: "B".into(),
                place: None,
                url: "https://x.example".into(),
            }],
            buttons: vec![vec![Button::Tap {
                text: "More ▶".into(),
                data: "jobs:8".into(),
            }]],
            ..Reply::default()
        };
        let m = markup("https://site.example", &reply).unwrap();
        let rows = m["inline_keyboard"].as_array().unwrap();
        assert_eq!(rows[0][0]["callback_data"], "queue:3");
        assert_eq!(rows[1][0]["callback_data"], "jobs:8");
        assert_eq!(rows[2][0]["url"], "https://site.example/queue");
        let only = Reply {
            head: "Reply:".into(),
            buttons: vec![vec![Button::Tap {
                text: "⏭ Skip".into(),
                data: "skip".into(),
            }]],
            ..Reply::default()
        };
        let m = markup("https://site.example", &only).unwrap();
        assert_eq!(
            m["inline_keyboard"].as_array().unwrap().len(),
            1,
            "no board links without jobs"
        );
        assert!(markup("https://site.example", &Reply::from("hi")).is_none());
    }

    #[test]
    fn job_lists_are_escaped_html() {
        let reply = Reply {
            head: "Newest <jobs>:\n".into(),
            jobs: vec![JobCard {
                id: 9,
                company: "R&D Co".into(),
                title: "Engineer <II>".into(),
                place: None,
                url: "https://x.example/?a=1&b=\"2\"".into(),
            }],
            foot: String::new(),
            ..Reply::default()
        };
        assert_eq!(
            html(&reply),
            "Newest &lt;jobs&gt;:\n\n<b>R&amp;D Co</b> — Engineer &lt;II&gt;\n\
             <a href=\"https://x.example/?a=1&amp;b=&quot;2&quot;\">Open posting</a> · #9\n"
        );
    }
}
