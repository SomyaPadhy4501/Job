//! Chat commands, whatever the app: Telegram today, WhatsApp later.
//!
//! A channel adapter (see `telegram.rs`) does three things: checks that the
//! message really came from its platform, turns it into an [`Incoming`], and
//! delivers the reply text [`handle`] returns. Everything else, linking a
//! chat to an account, the commands, and finding the chat to send alerts to,
//! lives here and knows nothing about the platform.
//!
//! Adding WhatsApp (Cloud API) later: a `whatsapp.rs` adapter that verifies
//! Meta's `X-Hub-Signature-256` and sends replies through the Graph API, plus
//! `Channel::WhatsApp`. Replies inside 24 hours of the user's last message
//! are free there; alerts sent outside that window are paid template
//! messages, so that adapter would deliver alerts only on the user's request.
//!
//! Chat ids are personal: stored encrypted, found by a keyed hash.
//!
//! From a phone: browse and search the board (`/jobs`, `/search`, with
//! "More ▶" paging), queue a job with its "Queue" button, see the queue
//! (`/queue`), and answer the questions the apply agent left on an
//! application: an "Answer" tap remembers the question (`chat_pending`, 30
//! minutes), the next plain message is saved to the answer bank, and once
//! every required question is answered the item goes back to `queued` for
//! the agent.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Value, json};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use accounts::answers::{AnswerEntry, Scope};
use accounts::crypto::Field;
use accounts::token::{hex, hmac_sha256, random_bytes, sha256_parts};
use db::chat::Pending;

use crate::AppState;
use crate::alerts::{self, Filters, safe_url};
use crate::auth::{Signed, rate_limit};
use crate::error::{ApiError, ApiResult};
use crate::queue::{self, Actor};

pub const CODE_MINUTES: i64 = 15;
/// Jobs per page in a chat list.
pub const PAGE: i64 = 8;
/// How far "More ▶" pages go.
pub const MAX_OFFSET: i64 = 200;
/// How long an "Answer" or "Search" tap waits for the next message.
pub const PENDING_MINUTES: i64 = 30;
/// Telegram's limit for `callback_data`.
pub const TAP_DATA_BYTES: usize = 64;
/// Commands one chat may send a day.
pub const COMMANDS_PER_DAY: i64 = 300;
/// Wrong link codes one chat may send a day.
pub const LINK_TRIES_PER_DAY: i64 = 10;
// No 0/O, 1/I/L: the code is typed by hand on a phone.
const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LEN: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Telegram,
    /// Siri (Apple Shortcuts) and the board's "Talk to the board" box
    /// (`voice.rs`). Signed in with a token or a cookie, never linked.
    Voice,
}

impl Channel {
    pub fn as_str(self) -> &'static str {
        match self {
            Channel::Telegram => "telegram",
            Channel::Voice => "voice",
        }
    }

    /// For notes on the Queue page: "Answered in Telegram".
    pub fn place(self) -> &'static str {
        match self {
            Channel::Telegram => "in Telegram",
            Channel::Voice => "by voice",
        }
    }
}

/// A message from a chat app, already verified by its adapter.
pub struct Incoming<'a> {
    pub channel: Channel,
    /// The chat's id on that platform, as text.
    pub address: &'a str,
    pub text: &'a str,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    /// `/start CODE` (Telegram's deep link) or `/link CODE`.
    Link(String),
    Jobs,
    Alerts,
    Pause,
    Resume,
    Apply(String),
    /// `/search <words>` or `/jobs <words>`; empty asks for the words.
    Search(String),
    Queue,
    Unlink,
    Help,
}

// The menu under the message box (Telegram's reply keyboard). Pressing a
// button sends its label as a message, so `parse` reads the labels too.
pub const JOBS_BUTTON: &str = "🔎 New jobs";
pub const ALERTS_BUTTON: &str = "🔔 My alerts";
pub const PAUSE_BUTTON: &str = "⏸ Pause alerts";
pub const RESUME_BUTTON: &str = "▶️ Resume alerts";
pub const SEARCH_BUTTON: &str = "🔍 Search jobs";
pub const QUEUE_BUTTON: &str = "📋 My queue";
/// The menu, row by row.
pub const MENU: [[&str; 2]; 3] = [
    [JOBS_BUTTON, SEARCH_BUTTON],
    [QUEUE_BUTTON, ALERTS_BUTTON],
    [PAUSE_BUTTON, RESUME_BUTTON],
];

fn is_menu_label(text: &str) -> bool {
    MENU.iter().flatten().any(|label| *label == text)
}

/// An inline button under a reply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Button {
    /// Sends `data` back as a tap (see [`TapData`]).
    Tap {
        text: String,
        data: String,
    },
    Link {
        text: String,
        url: String,
    },
}

/// What a tapped button's `callback_data` asks for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TapData {
    /// `queue:<job id>`
    Queue(i32),
    /// `ans:<item id, 32 hex>:<question>`
    Answer(Uuid, i32),
    /// `skip`: don't answer the pending question now.
    Skip,
    /// `jobs:<offset>`: the next page of /jobs.
    Jobs(i64),
    /// `find:<offset>:<words>`: the next page of a search.
    Find(i64, String),
    /// `again:<item id, 32 hex>`: send an application that needs you (with
    /// no questions left) back to the agent.
    Retry(Uuid),
}

impl TapData {
    pub fn parse(data: &str) -> Option<TapData> {
        if data == "skip" {
            return Some(TapData::Skip);
        }
        let (kind, rest) = data.split_once(':')?;
        match kind {
            "queue" => rest.parse().ok().map(TapData::Queue),
            "ans" => {
                let (item, n) = rest.split_once(':')?;
                let item = Uuid::try_parse(item).ok()?;
                let n: i32 = n.parse().ok()?;
                (0..queue::MAX_QUESTIONS as i32)
                    .contains(&n)
                    .then_some(TapData::Answer(item, n))
            }
            "jobs" => rest
                .parse()
                .ok()
                .filter(|o| (0..=MAX_OFFSET).contains(o))
                .map(TapData::Jobs),
            "find" => {
                let (offset, words) = rest.split_once(':')?;
                let offset: i64 = offset
                    .parse()
                    .ok()
                    .filter(|o| (0..=MAX_OFFSET).contains(o))?;
                Some(TapData::Find(offset, words.to_owned()))
            }
            "again" => Uuid::try_parse(rest).ok().map(TapData::Retry),
            _ => None,
        }
    }

    /// The `callback_data`; `None` when it won't fit Telegram's 64 bytes.
    pub fn data(&self) -> Option<String> {
        let data = match self {
            TapData::Queue(id) => format!("queue:{id}"),
            TapData::Answer(item, n) => format!("ans:{}:{n}", item.simple()),
            TapData::Skip => "skip".into(),
            TapData::Jobs(offset) => format!("jobs:{offset}"),
            TapData::Find(offset, words) => format!("find:{offset}:{words}"),
            TapData::Retry(item) => format!("again:{}", item.simple()),
        };
        (data.len() <= TAP_DATA_BYTES).then_some(data)
    }
}

/// The words of a search: at most 6, lower case, punctuation trimmed, and
/// only as many as fit a "More ▶" button's `callback_data`.
pub fn search_words(raw: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for w in raw.split_whitespace() {
        let w: String = w
            .trim_matches(|c: char| !c.is_alphanumeric() && !"+#".contains(c))
            .to_lowercase();
        if w.is_empty() || w.chars().count() > 40 || words.contains(&w) {
            continue;
        }
        let mut joined = words.join(" ");
        if !joined.is_empty() {
            joined.push(' ');
        }
        joined.push_str(&w);
        if TapData::Find(MAX_OFFSET, joined).data().is_none() {
            break;
        }
        words.push(w);
        if words.len() == 6 {
            break;
        }
    }
    words
}

/// One job in a reply, for apps that can show it richer than plain text.
#[derive(Debug, Clone)]
pub struct JobCard {
    pub id: i32,
    pub company: String,
    pub title: String,
    pub place: Option<String>,
    /// http(s) only (see `safe_url`).
    pub url: String,
}

/// An answer to one message: `head`, then `jobs` (if any), then `foot`.
/// [`Reply::plain`] is the whole answer as plain text, for any chat app; an
/// adapter that can show formatting and buttons uses the parts.
#[derive(Debug, Clone, Default)]
pub struct Reply {
    pub head: String,
    pub jobs: Vec<JobCard>,
    pub foot: String,
    /// Rows of inline buttons, after the jobs' own "Queue" buttons.
    pub buttons: Vec<Vec<Button>>,
    /// What happens to the menu ([`MENU`]) under the message box.
    pub menu: Menu,
}

/// What a button tap gets back: a short notice over the chat, or a message.
pub enum Tapped {
    Notice(String),
    Reply(Reply),
}

/// The menu stays once shown, so a reply shows it, hides it, or leaves it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Menu {
    #[default]
    Leave,
    Show,
    /// The chat was unlinked: the menu's commands no longer work.
    Hide,
}

impl Reply {
    pub fn plain(&self) -> String {
        let mut text = self.head.clone();
        for job in &self.jobs {
            let place = job
                .place
                .as_deref()
                .map(|l| format!(" · {l}"))
                .unwrap_or_default();
            text.push_str(&format!(
                "\n#{} {} — {}{place}\n{}\n",
                job.id, job.company, job.title, job.url
            ));
        }
        if !self.foot.is_empty() {
            text.push('\n');
            text.push_str(&self.foot);
        }
        text
    }

    fn with_menu(mut self, menu: Menu) -> Self {
        self.menu = menu;
        self
    }
}

impl From<String> for Reply {
    fn from(head: String) -> Self {
        Reply {
            head,
            ..Reply::default()
        }
    }
}

impl From<&str> for Reply {
    fn from(head: &str) -> Self {
        head.to_owned().into()
    }
}

/// Reads a command. `/jobs@SomeBot` (groups) counts as `/jobs`.
pub fn parse(text: &str) -> Command {
    let text = text.trim();
    match text {
        JOBS_BUTTON => return Command::Jobs,
        ALERTS_BUTTON => return Command::Alerts,
        PAUSE_BUTTON => return Command::Pause,
        RESUME_BUTTON => return Command::Resume,
        SEARCH_BUTTON => return Command::Search(String::new()),
        QUEUE_BUTTON => return Command::Queue,
        _ => {}
    }
    let (head, rest) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
    let name = head.split('@').next().unwrap_or("").to_ascii_lowercase();
    let arg = rest.trim().to_owned();
    match name.as_str() {
        "/start" | "/link" if !arg.is_empty() => Command::Link(arg),
        "/jobs" if !arg.is_empty() => Command::Search(arg),
        "/jobs" => Command::Jobs,
        "/alerts" => Command::Alerts,
        "/pause" | "/stop" => Command::Pause,
        "/resume" => Command::Resume,
        "/apply" => Command::Apply(arg),
        "/search" | "/find" => Command::Search(arg),
        "/queue" => Command::Queue,
        "/unlink" => Command::Unlink,
        _ => Command::Help,
    }
}

/// Upper case, no spaces or dashes: `ab3k-9xq2m` and `AB3K9XQ2M` are the same.
pub fn normalize_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

pub fn new_code() -> String {
    random_bytes::<CODE_LEN>()
        .iter()
        .map(|b| CODE_ALPHABET[*b as usize % CODE_ALPHABET.len()] as char)
        .collect()
}

fn code_hash(code: &str) -> [u8; 32] {
    sha256_parts(&[b"chat-link-code/v1", code.as_bytes()])
}

fn address_hash(state: &AppState, channel: Channel, address: &str) -> ApiResult<[u8; 32]> {
    let key = state.keyring()?.derive("chat-address/v1");
    Ok(hmac_sha256(
        &key,
        format!("{}:{address}", channel.as_str()).as_bytes(),
    ))
}

/// The chat id to send to, if the user linked one on `channel`.
pub async fn address_of(
    state: &AppState,
    user_id: Uuid,
    channel: &str,
) -> ApiResult<Option<String>> {
    let Some(link) = db::chat::chat_link(state.pool()?, user_id, channel).await? else {
        return Ok(None);
    };
    let raw = state
        .keyring()?
        .decrypt(Field::ChatAddress, &user_id, &link.address)?;
    Ok(String::from_utf8(raw).ok())
}

const HELP: &str = "Use the buttons below, or these commands:\n\
/jobs – the newest jobs for your alerts\n\
/search <words> – search every job on the board\n\
/apply <number> – add a job to your apply queue (or tap “Queue” under it)\n\
/queue – your apply queue, and the questions the apply agent has for you\n\
/alerts – your alerts\n\
/pause – stop all alerts (/resume to restart)\n\
/unlink – disconnect this chat";

const NOT_LINKED: &str = "This chat isn’t linked to an account yet. On the job board, open Alerts, \
press “Link Telegram”, and send the code here.";

/// Counts the message against the chat's daily limit; the chat's hash and
/// rate-limit subject.
async fn counted(
    state: &AppState,
    channel: Channel,
    address: &str,
) -> ApiResult<([u8; 32], String)> {
    let hash = address_hash(state, channel, address)?;
    let subject = format!("chat:{}", hex(&hash[..12]));
    rate_limit(
        state,
        &subject,
        "chat_cmd",
        COMMANDS_PER_DAY,
        "Too many messages today.",
    )
    .await?;
    Ok((hash, subject))
}

/// Answers one message.
pub async fn handle(state: &AppState, msg: &Incoming<'_>) -> ApiResult<Reply> {
    let pool = state.pool()?;
    let (hash, subject) = counted(state, msg.channel, msg.address).await?;

    let command = parse(msg.text);
    if let Command::Link(code) = &command {
        return link(state, msg, &hash, &subject, code).await;
    }
    let Some(user) = db::chat::chat_user(pool, msg.channel.as_str(), &hash).await? else {
        return Ok(NOT_LINKED.into());
    };
    // A plain message after "Answer" or "Search": that's what it is for.
    let text = msg.text.trim();
    if !text.starts_with('/')
        && !is_menu_label(text)
        && let Some(pending) = db::chat::take_pending(pool, user.id, msg.channel.as_str()).await?
    {
        return match pending {
            Pending::Search => search_reply(state, text, 0).await,
            Pending::Answer { item_id, question } => {
                save_answer(state, user.id, msg.channel, item_id, question, text).await
            }
        };
    }
    let site = &state.config.notify.site_url;
    Ok(match command {
        Command::Link(_) => unreachable!("handled above"),
        Command::Help => Reply::from(HELP).with_menu(Menu::Show),
        Command::Jobs => jobs_reply(state, user.id, 0).await?,
        Command::Search(words) if search_words(&words).is_empty() => {
            db::chat::put_pending(
                pool,
                user.id,
                msg.channel.as_str(),
                &Pending::Search,
                OffsetDateTime::now_utc() + Duration::minutes(PENDING_MINUTES),
            )
            .await?;
            "What are you looking for? Send a few words, like: backend new grad".into()
        }
        Command::Search(words) => search_reply(state, &words, 0).await?,
        Command::Queue => queue_reply(state, user.id).await?,
        Command::Alerts => alerts_reply(state, user.id).await?.into(),
        Command::Pause => {
            let n = db::alerts::set_all_paused(pool, user.id, true).await?;
            format!("Paused {n} alert(s). Send /resume to turn them back on.").into()
        }
        Command::Resume => {
            let n = db::alerts::set_all_paused(pool, user.id, false).await?;
            format!("Turned {n} alert(s) back on.").into()
        }
        Command::Apply(arg) if arg.is_empty() => {
            "Send /apply and a job number from /jobs, like /apply 1234.".into()
        }
        Command::Apply(arg) => match queue::find_job(state, &arg).await? {
            None => "I can’t find that job. Use a number from /jobs.".into(),
            Some(job) => {
                let (item, added) =
                    queue::add(state, user.id, &job, Actor::Chat(msg.channel)).await?;
                let first = if added {
                    "Added to your apply queue"
                } else {
                    "Already in your apply queue"
                };
                format!(
                    "{first}: {} — {}.\nStatus: {}. The apply agent picks it up when it runs on \
                     your computer; without it, apply from your queue: {site}/queue",
                    item.company, item.title, item.status
                )
                .into()
            }
        },
        Command::Unlink => {
            db::chat::unlink_chat(pool, user.id, msg.channel.as_str()).await?;
            db::audit(pool, Some(user.id), "chat_unlink").await?;
            Reply::from("This chat is disconnected. Link it again from the Alerts page.")
                .with_menu(Menu::Hide)
        }
    })
}

async fn link(
    state: &AppState,
    msg: &Incoming<'_>,
    hash: &[u8; 32],
    subject: &str,
    code: &str,
) -> ApiResult<Reply> {
    let pool = state.pool()?;
    let code = normalize_code(code);
    let user_id = if code.len() == CODE_LEN {
        db::chat::take_link_code(pool, msg.channel.as_str(), &code_hash(&code)).await?
    } else {
        None
    };
    let Some(user_id) = user_id else {
        rate_limit(
            state,
            subject,
            "chat_link_fail",
            LINK_TRIES_PER_DAY,
            "Too many wrong codes today. Try again tomorrow.",
        )
        .await?;
        return Ok(
            "That code didn’t work. Codes last 15 minutes: get a new one on the Alerts page."
                .into(),
        );
    };
    let address = state
        .keyring()?
        .encrypt(Field::ChatAddress, &user_id, msg.address.as_bytes());
    let mut tx = pool.begin().await.map_err(db::DbError::from)?;
    db::chat::link_chat(&mut tx, user_id, msg.channel.as_str(), hash, &address).await?;
    tx.commit().await.map_err(db::DbError::from)?;
    db::audit(pool, Some(user_id), "chat_link").await?;
    Ok(Reply::from(format!(
        "Linked. Alerts set to Telegram will arrive here.\n\n{HELP}"
    ))
    .with_menu(Menu::Show))
}

/// A job as a chat card.
pub fn card(job: &db::alerts::JobRow, site: &str) -> JobCard {
    JobCard {
        id: job.id,
        company: job.company_name.clone(),
        title: job.job_title.clone(),
        place: job
            .location
            .as_deref()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_owned),
        url: safe_url(&job.apply_url, site).to_owned(),
    }
}

pub const QUEUE_HINT: &str =
    "Tap “Queue” under a job, or send /apply <number>, to add it to your apply queue.";

fn more_button(next: TapData) -> Vec<Vec<Button>> {
    next.data()
        .map(|data| {
            vec![vec![Button::Tap {
                text: "More ▶".into(),
                data,
            }]]
        })
        .unwrap_or_default()
}

/// The newest jobs for the user's alerts (the board's defaults without
/// any), a page at a time.
pub async fn jobs_reply(state: &AppState, user_id: Uuid, offset: i64) -> ApiResult<Reply> {
    let offset = offset.clamp(0, MAX_OFFSET);
    let site = state.config.notify.site_url.clone();
    let rows = db::alerts::list_alerts(state.pool()?, user_id).await?;
    let mut filters: Vec<Filters> = Vec::new();
    for row in &rows {
        filters.push(alerts::spec_of(state, row)?.filters);
    }
    if filters.is_empty() {
        filters.push(Filters::board_default());
    }
    let mut jobs = Vec::new();
    for f in filters.iter().take(5) {
        for job in alerts::newest_page(state, f, offset + PAGE + 1, 0).await? {
            if !jobs.iter().any(|j: &db::alerts::JobRow| j.id == job.id) {
                jobs.push(job);
            }
        }
    }
    jobs.sort_by(|a, b| (&b.first_seen_at, b.id).cmp(&(&a.first_seen_at, a.id)));
    let mut page: Vec<_> = jobs.into_iter().skip(offset as usize).collect();
    let more = page.len() as i64 > PAGE;
    page.truncate(PAGE as usize);
    if page.is_empty() {
        return Ok(if offset > 0 {
            format!("That’s all for now. Browse the board: {site}/").into()
        } else {
            format!("Nothing new matches your alerts this week. Browse the board: {site}/").into()
        });
    }
    let head = if offset > 0 {
        "More jobs for your alerts:\n"
    } else if rows.is_empty() {
        "Newest jobs (you have no alerts yet, so these are the board’s defaults):\n"
    } else {
        "Newest jobs for your alerts:\n"
    };
    Ok(Reply {
        head: head.into(),
        jobs: page.iter().map(|j| card(j, &site)).collect(),
        foot: QUEUE_HINT.into(),
        buttons: if more {
            more_button(TapData::Jobs(offset + PAGE))
        } else {
            Vec::new()
        },
        menu: Menu::Leave,
    })
}

/// Every job on the board whose title or company has all the words (the
/// board's default view: confirmed sponsors, barred roles hidden), newest
/// first, a page at a time.
pub async fn search_reply(state: &AppState, raw: &str, offset: i64) -> ApiResult<Reply> {
    let offset = offset.clamp(0, MAX_OFFSET);
    let site = state.config.notify.site_url.clone();
    let words = search_words(raw);
    if words.is_empty() {
        return Ok("Send a few words to search, like /search backend new grad".into());
    }
    let shown = words.join(" ");
    let mut jobs = alerts::search(state, words, PAGE + 1, offset).await?;
    let more = jobs.len() as i64 > PAGE;
    jobs.truncate(PAGE as usize);
    if jobs.is_empty() {
        return Ok(if offset > 0 {
            format!("That’s every job matching “{shown}”.").into()
        } else {
            format!("No jobs on the board match “{shown}”. Try fewer or other words.").into()
        });
    }
    Ok(Reply {
        head: format!("Jobs matching “{shown}”:\n"),
        jobs: jobs.iter().map(|j| card(j, &site)).collect(),
        foot: QUEUE_HINT.into(),
        buttons: if more {
            more_button(TapData::Find(offset + PAGE, shown))
        } else {
            Vec::new()
        },
        menu: Menu::Leave,
    })
}

pub(crate) fn status_words(status: &str) -> &'static str {
    match status {
        "queued" => "waiting for the apply agent",
        "filling" => "being filled in your browser",
        "prepared" => "filled, waiting for your Submit",
        "approved" => "approved, about to be sent",
        "submitting" => "being sent from your browser",
        "submitted" => "submitted",
        "needs_you" => "needs you",
        "submitted_by_agent" => "submitted by the agent",
        "submitted_by_you" => "submitted",
        "skipped" => "skipped",
        _ => "in your queue",
    }
}

/// At most `max` characters, with "…" when cut.
pub fn short(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_owned()
    } else {
        format!(
            "{}…",
            accounts::truncate_chars(text, max.saturating_sub(1)).trim_end()
        )
    }
}

/// The open part of the apply queue, with an "Answer" button for each
/// application whose questions wait for the user.
pub async fn queue_reply(state: &AppState, user_id: Uuid) -> ApiResult<Reply> {
    let site = state.config.notify.site_url.clone();
    let open: Vec<String> = queue::AGENT_OPEN.iter().map(|s| s.to_string()).collect();
    let rows = db::queue::list_queue(state.pool()?, user_id, Some(&open), 20).await?;
    if rows.is_empty() {
        return Ok(
            "Your apply queue is empty. Tap “Queue” under a job in /jobs or /search to add one."
                .into(),
        );
    }
    let mut head = String::from("Your apply queue:\n");
    let mut buttons: Vec<Vec<Button>> = Vec::new();
    for row in rows.iter().take(12) {
        let questions = queue::questions_of(state, user_id, row)?;
        let open_questions = questions.iter().filter(|q| !q.answered).count();
        let extra = if row.status == "needs_you" && open_questions > 0 {
            format!(
                " ({open_questions} question{})",
                if open_questions == 1 { "" } else { "s" }
            )
        } else {
            String::new()
        };
        head.push_str(&format!(
            "\n• {} — {}: {}{extra}",
            row.company,
            row.title,
            status_words(&row.status)
        ));
        if row.status == "needs_you"
            && buttons.len() < 6
            && let Some(n) = queue::next_question(&questions)
            && let Some(data) = TapData::Answer(row.id, n as i32).data()
        {
            buttons.push(vec![Button::Tap {
                text: format!("✍️ Answer: {}", short(&row.company, 28)),
                data,
            }]);
        }
    }
    if site.starts_with("https://") {
        buttons.push(vec![Button::Link {
            text: "📋 Open the queue".into(),
            url: format!("{site}/queue"),
        }]);
    }
    Ok(Reply {
        head,
        buttons,
        ..Reply::default()
    })
}

/// "Answer" tapped: the next message answers this question.
async fn answer_prompt(
    state: &AppState,
    user_id: Uuid,
    channel: Channel,
    item_id: Uuid,
    n: i32,
) -> ApiResult<Tapped> {
    let pool = state.pool()?;
    let Some(item) = db::queue::get_item(pool, user_id, item_id).await? else {
        return Ok(Tapped::Notice(
            "That application isn’t in your queue any more.".into(),
        ));
    };
    if item.status != "needs_you" {
        return Ok(Tapped::Notice(
            "That application doesn’t need you any more.".into(),
        ));
    }
    let questions = queue::questions_of(state, user_id, &item)?;
    let Some(q) = questions.get(n as usize) else {
        return Ok(Tapped::Notice(
            "That question has changed. Send /queue to see the new ones.".into(),
        ));
    };
    db::chat::put_pending(
        pool,
        user_id,
        channel.as_str(),
        &Pending::Answer {
            item_id,
            question: n,
        },
        OffsetDateTime::now_utc() + Duration::minutes(PENDING_MINUTES),
    )
    .await?;
    Ok(Tapped::Reply(prompt(&item, q)))
}

fn prompt(item: &db::queue::QueueRow, q: &queue::Question) -> Reply {
    let again = if q.answered {
        "\n(You answered it already; a new answer replaces it.)"
    } else {
        ""
    };
    Reply {
        head: format!(
            "Reply with your answer to:\n\n{}\n\n{} — {}{}{again}",
            q.label,
            item.company,
            item.title,
            if q.required { " (required)" } else { "" }
        ),
        buttons: vec![vec![Button::Tap {
            text: "⏭ Skip".into(),
            data: "skip".into(),
        }]],
        ..Reply::default()
    }
}

/// The user's answer to a pending question: into the answer bank, then the
/// next question, or the item back to the agent once every required one is
/// answered.
async fn save_answer(
    state: &AppState,
    user_id: Uuid,
    channel: Channel,
    item_id: Uuid,
    n: i32,
    text: &str,
) -> ApiResult<Reply> {
    let pool = state.pool()?;
    let Some(item) = db::queue::get_item(pool, user_id, item_id).await? else {
        return Ok("That application isn’t in your queue any more, so nothing was saved.".into());
    };
    if item.status != "needs_you" {
        return Ok("That application doesn’t need you any more, so nothing was saved.".into());
    }
    let mut questions = queue::questions_of(state, user_id, &item)?;
    let Some(q) = questions.get_mut(n as usize) else {
        return Ok(
            "That question has changed, so nothing was saved. Send /queue to see the new ones."
                .into(),
        );
    };
    // Global, like the extension's own saves: the extension finds it by the
    // question's text on any application.
    let entry = AnswerEntry {
        // The answer bank matches the prompt, without the queue's menu.
        question: q
            .label
            .split(" [options: ")
            .next()
            .unwrap_or(&q.label)
            .split(" [suggestions: ")
            .next()
            .unwrap_or(&q.label)
            .to_owned(),
        answer: text.to_owned(),
        company: String::new(),
    };
    if let Err(err) = crate::answers::upsert(state, user_id, Scope::Global, entry).await {
        let why = match err {
            ApiError::BadRequest(why) | ApiError::Forbidden(why) => why,
            other => return Err(other),
        };
        // Ask again.
        db::chat::put_pending(
            pool,
            user_id,
            channel.as_str(),
            &Pending::Answer {
                item_id,
                question: n,
            },
            OffsetDateTime::now_utc() + Duration::minutes(PENDING_MINUTES),
        )
        .await?;
        return Ok(format!("Not saved: {why}").into());
    }
    q.answered = true;
    if queue::questions_done(&questions) {
        return back_to_agent(state, user_id, channel, &item, "Saved.").await;
    }
    queue::save_questions(state, user_id, item_id, &questions).await?;
    let next = queue::next_question(&questions).unwrap_or(0);
    db::chat::put_pending(
        pool,
        user_id,
        channel.as_str(),
        &Pending::Answer {
            item_id,
            question: next as i32,
        },
        OffsetDateTime::now_utc() + Duration::minutes(PENDING_MINUTES),
    )
    .await?;
    let mut reply = prompt(&item, &questions[next]);
    reply.head = format!("Saved to your answers. Next question.\n\n{}", reply.head);
    Ok(reply)
}

pub(crate) async fn back_to_agent(
    state: &AppState,
    user_id: Uuid,
    channel: Channel,
    item: &db::queue::QueueRow,
    first: &str,
) -> ApiResult<Reply> {
    queue::change(
        state,
        user_id,
        item.id,
        Actor::Chat(channel),
        Some("queued"),
        Some(&format!("Answered {}", channel.place())),
        None,
    )
    .await?;
    Ok(format!(
        "{first} Every question for {} — {} is answered and saved to your answers. \
         The apply agent picks it up again the next time it runs.",
        item.company, item.title
    )
    .into())
}

/// "Skip": the pending question stays open; an application whose required
/// questions are all answered goes back to the agent anyway.
async fn skip(state: &AppState, user_id: Uuid, channel: Channel) -> ApiResult<Tapped> {
    let pool = state.pool()?;
    let Some(Pending::Answer { item_id, .. }) =
        db::chat::take_pending(pool, user_id, channel.as_str()).await?
    else {
        return Ok(Tapped::Notice("Nothing to skip.".into()));
    };
    let Some(item) = db::queue::get_item(pool, user_id, item_id).await? else {
        return Ok(Tapped::Notice("Skipped.".into()));
    };
    let questions = queue::questions_of(state, user_id, &item)?;
    if item.status == "needs_you" && questions.iter().all(|q| !q.required || q.answered) {
        let reply = back_to_agent(state, user_id, channel, &item, "Skipped.").await?;
        return Ok(Tapped::Reply(reply));
    }
    Ok(Tapped::Notice(
        "Skipped. It’s still needed: answer it later from /queue.".into(),
    ))
}

/// A button tap other than "Queue" (which runs `/apply`).
pub async fn tap(
    state: &AppState,
    channel: Channel,
    address: &str,
    data: TapData,
) -> ApiResult<Tapped> {
    let pool = state.pool()?;
    let (hash, _) = counted(state, channel, address).await?;
    let Some(user) = db::chat::chat_user(pool, channel.as_str(), &hash).await? else {
        return Ok(Tapped::Notice(
            accounts::truncate_chars(NOT_LINKED, 180).to_owned(),
        ));
    };
    Ok(match data {
        TapData::Jobs(offset) => Tapped::Reply(jobs_reply(state, user.id, offset).await?),
        TapData::Find(offset, words) => Tapped::Reply(search_reply(state, &words, offset).await?),
        TapData::Answer(item, n) => answer_prompt(state, user.id, channel, item, n).await?,
        TapData::Skip => skip(state, user.id, channel).await?,
        TapData::Retry(item) => retry(state, user.id, channel, item).await?,
        TapData::Queue(_) => Tapped::Notice(String::new()),
    })
}

/// "Try again": the application goes back to the agent's queue.
async fn retry(
    state: &AppState,
    user_id: Uuid,
    channel: Channel,
    item_id: Uuid,
) -> ApiResult<Tapped> {
    let Some(item) = db::queue::get_item(state.pool()?, user_id, item_id).await? else {
        return Ok(Tapped::Notice(
            "That application isn’t in your queue any more.".into(),
        ));
    };
    if item.status != "needs_you" {
        return Ok(Tapped::Notice(
            "That application doesn’t need you any more.".into(),
        ));
    }
    queue::change(
        state,
        user_id,
        item.id,
        Actor::Chat(channel),
        Some("queued"),
        Some(&format!("Sent back to the agent {}", channel.place())),
        None,
    )
    .await?;
    Ok(Tapped::Notice(
        accounts::truncate_chars(
            &format!(
                "Sent back to the agent: it tries {} again on its next pass.",
                item.company
            ),
            180,
        )
        .to_owned(),
    ))
}

async fn alerts_reply(state: &AppState, user_id: Uuid) -> ApiResult<String> {
    let site = &state.config.notify.site_url;
    let rows = db::alerts::list_alerts(state.pool()?, user_id).await?;
    if rows.is_empty() {
        return Ok(format!("You have no alerts. Make one at {site}/alerts"));
    }
    let mut text = String::from("Your alerts:\n");
    for (i, row) in rows.iter().enumerate() {
        let spec = alerts::spec_of(state, row)?;
        let to = if row.channels.is_empty() {
            "nowhere".to_owned()
        } else {
            row.channels.join(" + ")
        };
        let paused = if row.paused { " (paused)" } else { "" };
        text.push_str(&format!(
            "\n{}. {} — {}, {to}{paused}",
            i + 1,
            spec.name,
            row.frequency
        ));
    }
    text.push_str(&format!("\n\nChange them at {site}/alerts"));
    Ok(text)
}

// ---------------------------------------------------------------------------
// The web page's side: link status, codes, unlink (cookie routes)

pub async fn status(State(state): State<AppState>, signed: Signed) -> ApiResult<Json<Value>> {
    let link = db::chat::chat_link(state.pool()?, signed.user.id, "telegram").await?;
    let n = &state.config.notify;
    Ok(Json(json!({
        "telegram": {
            "ready": n.telegram_ready() && n.telegram_webhook_secret.is_some(),
            "linked": link.is_some(),
            "botUsername": n.telegram_bot_username,
        }
    })))
}

/// A new one-time code for linking Telegram. Replaces any older code.
pub async fn new_telegram_code(
    State(state): State<AppState>,
    signed: Signed,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let pool = state.pool()?;
    let user_id = signed.user.id;
    rate_limit(
        &state,
        &user_id.to_string(),
        "chat_code",
        20,
        "Too many codes today. Try again tomorrow.",
    )
    .await?;
    let code = new_code();
    let expires = OffsetDateTime::now_utc() + Duration::minutes(CODE_MINUTES);
    db::chat::put_link_code(pool, user_id, "telegram", &code_hash(&code), expires).await?;
    let link = state
        .config
        .notify
        .telegram_bot_username
        .as_ref()
        .map(|bot| format!("https://t.me/{bot}?start={code}"));
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "code": format!("{}-{}", &code[..5], &code[5..]),
            "minutes": CODE_MINUTES,
            "link": link,
        })),
    ))
}

pub async fn unlink_telegram(
    State(state): State<AppState>,
    signed: Signed,
) -> ApiResult<StatusCode> {
    let pool = state.pool()?;
    if !db::chat::unlink_chat(pool, signed.user.id, "telegram").await? {
        return Err(ApiError::NotFound);
    }
    db::audit(pool, Some(signed.user.id), "chat_unlink").await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_commands() {
        assert_eq!(parse("/jobs"), Command::Jobs);
        assert_eq!(parse("/jobs@JobBoardBot"), Command::Jobs);
        assert_eq!(parse("  /ALERTS "), Command::Alerts);
        assert_eq!(
            parse("/start AB3K9XQ2MN"),
            Command::Link("AB3K9XQ2MN".into())
        );
        assert_eq!(parse("/start"), Command::Help, "a bare /start gets help");
        assert_eq!(parse("/apply  #1234 "), Command::Apply("#1234".into()));
        assert_eq!(parse("/pause"), Command::Pause);
        assert_eq!(parse("hello"), Command::Help);
        assert_eq!(
            parse(JOBS_BUTTON),
            Command::Jobs,
            "menu buttons send their label"
        );
        assert_eq!(parse(ALERTS_BUTTON), Command::Alerts);
        assert_eq!(parse(PAUSE_BUTTON), Command::Pause);
        assert_eq!(parse(RESUME_BUTTON), Command::Resume);
        assert_eq!(
            parse("/search backend  intern"),
            Command::Search("backend  intern".into())
        );
        assert_eq!(parse("/jobs rust"), Command::Search("rust".into()));
        assert_eq!(parse("/search"), Command::Search(String::new()));
        assert_eq!(parse(SEARCH_BUTTON), Command::Search(String::new()));
        assert_eq!(parse("/queue"), Command::Queue);
        assert_eq!(parse(QUEUE_BUTTON), Command::Queue);
        assert!(MENU.iter().flatten().all(|l| is_menu_label(l)));
        assert!(!is_menu_label("Referral from a friend"));
    }

    #[test]
    fn tap_data_round_trips_and_fits_telegram() {
        let item = Uuid::new_v4();
        for t in [
            TapData::Queue(42),
            TapData::Answer(item, 9),
            TapData::Skip,
            TapData::Jobs(16),
            TapData::Find(8, "backend new grad".into()),
            TapData::Retry(item),
        ] {
            let data = t.data().expect("fits");
            assert!(data.len() <= TAP_DATA_BYTES, "{data}");
            assert_eq!(TapData::parse(&data), Some(t));
        }
        assert_eq!(TapData::parse("ans:nope:1"), None);
        assert_eq!(
            TapData::parse(&format!("ans:{}:10", item.simple())),
            None,
            "at most 10 questions"
        );
        assert_eq!(TapData::parse("jobs:-8"), None);
        assert_eq!(TapData::parse("jobs:9999"), None);
        assert_eq!(TapData::parse("find:8"), None);
        assert_eq!(TapData::parse("other:1"), None);
        assert_eq!(TapData::parse("again:nope"), None);
        assert!(TapData::Find(0, "x".repeat(80)).data().is_none());
    }

    #[test]
    fn search_words_are_few_clean_and_fit_a_button() {
        assert_eq!(
            search_words("  Backend, NEW-grad!! c++ C# "),
            vec!["backend", "new-grad", "c++", "c#"]
        );
        assert_eq!(search_words("a b c d e f g h").len(), 6);
        assert!(search_words("!!! ...").is_empty());
        assert_eq!(
            search_words(&"abcdefghij ".repeat(10)),
            vec!["abcdefghij"],
            "repeats dropped"
        );
        let many: String = (0..6).map(|i| format!("word{i}xxxxxxxxx ")).collect();
        let w = search_words(&many);
        assert!(TapData::Find(MAX_OFFSET, w.join(" ")).data().is_some());
        assert!(w.len() < 6, "only as many as fit: {w:?}");
        assert_eq!(short("Hewlett Packard Enterprise", 10), "Hewlett P…");
        assert_eq!(short("HPE", 10), "HPE");
    }

    #[test]
    fn a_reply_reads_as_plain_text_too() {
        let reply = Reply {
            head: "Newest jobs:\n".into(),
            jobs: vec![JobCard {
                id: 7,
                company: "Acme".into(),
                title: "Engineer".into(),
                place: Some("Austin, TX".into()),
                url: "https://acme.example/7".into(),
            }],
            foot: "Bye.".into(),
            ..Reply::default()
        };
        assert_eq!(
            reply.plain(),
            "Newest jobs:\n\n#7 Acme — Engineer · Austin, TX\nhttps://acme.example/7\n\nBye."
        );
    }

    #[test]
    fn codes_are_typeable() {
        let c = new_code();
        assert_eq!(c.len(), CODE_LEN);
        assert!(c.bytes().all(|b| CODE_ALPHABET.contains(&b)));
        assert_eq!(normalize_code("ab3k9-xq2mn"), "AB3K9XQ2MN");
    }
}
