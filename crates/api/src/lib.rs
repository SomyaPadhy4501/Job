//! The `/api/*` HTTP surface, shared by the Vercel function (`api/server.rs`)
//! and the local dev server (`src/bin/dev.rs`).
//!
//! - `/api/auth/*`: Google sign-in and browser sessions (cookie).
//! - `/api/me/*`: the signed-in user's resumes, profile, answers, extension
//!   tokens, export and account deletion (cookie + CSRF check).
//! - `/api/autofill/*`: what the extension reads and writes (bearer token),
//!   including `/api/autofill/draft` (open questions drafted with Gemini).
//! - `/api/cron/*`, `/api/admin/*`: housekeeping, the alert run and the
//!   owner's usage page.
//! - `/api/me/connectors`, `/api/connectors/gmail/callback`,
//!   `/api/autofill/gmail/*`: the Gmail connector (OAuth code flow with PKCE
//!   and OIDC) and the codes the extension asks it for.
//! - `/api/me/alerts`, `/api/me/chat`, `/api/me/queue`: job alerts, the linked
//!   Telegram chat and the apply queue; `/api/telegram/webhook` takes the
//!   bot's messages, `/api/agent/*` is for an apply agent (bearer token,
//!   scope `agent`): the queue (list, add, move, the filled application
//!   for approval; sending only what the user approved) and match scores
//!   with the job's text and the picked resume's text
//!   (`GET /api/agent/jobs/{id}/match`); `POST /api/agent/notify` sends a
//!   short note to the user's linked Telegram chat (20 a day). The agent's
//!   installer gets its keys by pairing (`pairing.rs`): `POST /api/agent/pair`
//!   and `/api/agent/pair/claim` (no key yet), approved by the user with
//!   `POST /api/me/agent-pair`.
//! - `/api/me/tailor`, `/api/me/tailored`: resume tailoring (`tailor.rs`,
//!   docs/resume-tailoring.md): Honest or Aggressive rewrites of bullet and
//!   skills text, and the checked tailored resume saved to storage (one per
//!   company). `/api/autofill/tailored` and `/api/agent/tailored` give the
//!   extension and the apply agent the same list and files.
//! - `/api/voice` (bearer token, scope `voice`) and `/api/me/voice`
//!   (cookie): talking to the board, from Siri or the board's own box
//!   (`voice.rs`, read by `speech.rs`): list jobs, queue them by time window
//!   or number, hear the queue, answer the agent's questions.
//! - `/api/alexa` (the Alexa skill, signed by Amazon), `/api/alexa/token`
//!   and `/api/alexa/authorize` (account linking, OAuth 2.0), and
//!   `/api/me/alexa*` (the Alexa page): the same conversation from Alexa
//!   (`alexa.rs`, `alexa_verify.rs`).
//!
//! Every response is `Cache-Control: private, no-store`. The Node routes
//! (`/jobs`, `/companies`, …) are edge-cached for 30 s; nothing under `/api`
//! may ever be, because it serves one signed-in user's data.

pub mod account;
pub mod ai_scores;
pub mod alerts;
pub mod alexa;
pub mod alexa_verify;
pub mod answer_index;
pub mod answer_match;
pub mod answers;
pub mod assist;
pub mod auth;
pub mod autofill;
pub mod board_check;
pub mod capture;
pub mod chat;
pub mod connectors;
pub mod drafts;
pub mod error;
pub mod errors;
pub mod form_schema;
pub mod housekeeping;
pub mod http;
pub mod letters;
pub mod links;
pub mod matching;
pub mod notify;
pub mod pairing;
pub mod posting;
pub mod profile;
pub mod queue;
pub mod resumes;
pub mod roles;
pub mod semantic;
pub mod speech;
pub mod stack_scout;
pub mod story;
pub mod tailor;
pub mod telegram;
pub mod telemetry;
pub mod voice;
pub mod voice_ai;
pub mod workday_login;

use std::sync::Arc;
use std::time::Duration;

use accounts::crypto::{CryptoError, Keyring};
use accounts::gemini::GeminiClient;
use accounts::gmail::GmailClient;
use accounts::google::GoogleVerifier;
use accounts::groq::GroqClient;
use accounts::pinecone::PineconeClient;
use accounts::storage::Storage;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router, middleware};
use serde_json::{Value, json};
use sqlx::postgres::{PgPool, PgPoolOptions};
use tower_http::catch_panic::CatchPanicLayer;
use tower_http::set_header::SetResponseHeaderLayer;

use crate::error::ApiError;

/// JSON bodies are small; only the upload route takes more.
pub const MAX_JSON_BODY: usize = 256 * 1024;
/// A 4 MB file plus the multipart framing. Vercel refuses bodies over 4.5 MB
/// before the function runs.
pub const MAX_UPLOAD_BODY: usize = accounts::upload::MAX_FILE_BYTES + 64 * 1024;

/// Settings read once at start-up.
#[derive(Debug, Clone)]
pub struct Config {
    /// New accounts may be created. Existing accounts can always sign in.
    pub signups_open: bool,
    /// Google `sub`s that may create an account while sign-ups are closed.
    pub signup_allowlist: Vec<String>,
    /// Google `sub`s that see the usage page.
    pub owner_subs: Vec<String>,
    /// Refuse new accounts past this many users.
    pub max_users: Option<i64>,
    /// `Secure` cookies with the `__Host-` prefix. On whenever `VERCEL` is set.
    pub secure_cookies: bool,
    /// `POST /api/auth/dev-login`: email-only sign-in to a separate `dev:`
    /// account. On in the local dev binary and on read-only Vercel deploys (the
    /// test site); never on production. A server without it refuses sessions
    /// of `dev:` accounts, so one made on the test site can't be used on the
    /// real site (they share the database).
    pub dev_login: bool,
    /// Vercel Cron sends `Authorization: Bearer $CRON_SECRET`.
    pub cron_secret: Option<String>,
    /// Refuse every request that could change data, except signing in and
    /// out (`http::read_only`). On by default on Vercel builds that aren't
    /// production: the test site shares production's database but has its
    /// own `DATA_KEYS` and storage (docs/environments.md). `READ_ONLY=0|1`
    /// overrides.
    pub read_only: bool,
    pub max_resumes: i64,
    pub max_user_bytes: i64,
    pub uploads_per_day: i64,
    /// Saves from the LaTeX editor that replace a resume's file, per user per day.
    pub replaces_per_day: i64,
    pub uploads_per_month_global: i64,
    /// Total resume bytes across all users in the main bucket
    /// (`R2_MAX_BYTES`). Past it, new files go to the fallback bucket when
    /// there is one, else uploads are refused.
    pub max_storage_bytes: i64,
    /// The same budget for the fallback bucket (`FALLBACK_MAX_BYTES`,
    /// `STORAGE_FALLBACK_DRIVER`): another account's own free allowance.
    pub max_fallback_bytes: i64,
    /// Active tokens per user, every kind together (extension, agent, voice,
    /// Alexa): one for each browser, device and runner someone sets up.
    pub max_tokens: i64,
    pub signins_per_ip_per_day: i64,
    /// Users may share the listings their extension sees ("Share job
    /// listings I browse"). Needs `ingest_url` and `collect_token` too.
    pub sharing_open: bool,
    /// The Node backend's ingest route, e.g. `https://<site>/admin/ingest`.
    pub ingest_url: Option<String>,
    /// The owner's `COLLECT_TOKEN`; used only server to server.
    pub collect_token: Option<String>,
    pub shares_per_day: i64,
    /// Workday rows a user's extension may send per day, counted apart: the
    /// owner's Workday collection reads ~256 employers every 6 hours.
    pub workday_shares_per_day: i64,
    /// Telegram settings for alerts and chat.
    pub notify: notify::Settings,
    /// Drafting answers with Gemini (`POST /api/autofill/draft`).
    pub drafts: drafts::Settings,
    /// The AI resume match's embeddings (Cloudflare, else Gemini).
    pub embed: semantic::Settings,
    /// Jobs a user may start auto-applying to per day (owners aren't counted).
    pub auto_apply_per_day: i64,
    /// Jobs a user may get AI resume scores for per day (owners aren't
    /// counted; a job already scored and unchanged isn't asked again).
    pub ai_scores_per_day: i64,
    /// Name a pasted job link from its posting's public API (Greenhouse,
    /// Lever, Ashby). Off: from the link alone (tests).
    pub look_up_links: bool,
    /// The Alexa skill: its account-linking client and skill id.
    pub alexa: alexa::Settings,
    /// Pinecone answer-index operations per day, all users together
    /// (`ANSWER_INDEX_OPS_PER_DAY`): each document written and each question
    /// searched is one. 5,000 a day keeps a month inside Pinecone Starter's
    /// free read/write units and embedding tokens.
    pub answer_index_ops_per_day: i64,
    /// Idle apply agents ask for their queue at shared moments, every this
    /// many minutes (`AGENT_POLL_SLOT_MINUTES`, 1 to 1440): one wake of the
    /// database then serves every user's runner (`queue::next_poll_at`).
    pub agent_poll_slot_minutes: i64,
    /// Error rows one function instance keeps per minute for the owner's
    /// error page (`errors.rs`); the rest are dropped. Not from the
    /// environment: tests raise it so a busy suite can't crowd out a check.
    pub error_rows_per_minute: u32,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            signups_open: false,
            signup_allowlist: Vec::new(),
            owner_subs: Vec::new(),
            max_users: Some(500),
            secure_cookies: false,
            dev_login: false,
            cron_secret: None,
            read_only: false,
            max_resumes: 10,
            max_user_bytes: 12 * 1024 * 1024,
            uploads_per_day: 5,
            replaces_per_day: 50,
            uploads_per_month_global: 3000,
            max_storage_bytes: 9 * 1024 * 1024 * 1024,
            max_fallback_bytes: 9 * 1024 * 1024 * 1024,
            max_tokens: 25,
            signins_per_ip_per_day: 40,
            sharing_open: true,
            ingest_url: None,
            collect_token: None,
            shares_per_day: 3000,
            workday_shares_per_day: 20_000,
            notify: notify::Settings::default(),
            drafts: drafts::Settings::default(),
            embed: semantic::Settings::default(),
            auto_apply_per_day: 20,
            look_up_links: true,
            ai_scores_per_day: 60,
            alexa: alexa::Settings::default(),
            answer_index_ops_per_day: 5000,
            agent_poll_slot_minutes: 60,
            error_rows_per_minute: 120,
        }
    }
}

pub(crate) fn env_list(name: &str) -> Vec<String> {
    std::env::var(name)
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

/// `READ_ONLY` if set, else true on any Vercel deployment that isn't
/// production (`VERCEL_ENV` is `preview` or `development`).
fn read_only_from_env() -> bool {
    match std::env::var("READ_ONLY").ok().as_deref().map(str::trim) {
        Some("1" | "true" | "yes" | "on") => true,
        Some("0" | "false" | "no" | "off") => false,
        _ => std::env::var("VERCEL_ENV").is_ok_and(|env| !env.is_empty() && env != "production"),
    }
}

fn env_int(name: &str, default: i64) -> i64 {
    std::env::var(name)
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(default)
}

fn env_flag(name: &str) -> bool {
    matches!(
        std::env::var(name).ok().as_deref().map(str::trim),
        Some("1" | "true" | "yes" | "on")
    )
}

impl Config {
    pub fn from_env() -> Self {
        let d = Config::default();
        let on_vercel = std::env::var_os("VERCEL").is_some();
        let max_users = env_int("MAX_USERS", d.max_users.unwrap_or(0));
        let read_only = read_only_from_env();
        Self {
            signups_open: env_flag("SIGNUPS_OPEN"),
            signup_allowlist: env_list("SIGNUP_ALLOWLIST"),
            owner_subs: env_list("OWNER_SUBS"),
            max_users: (max_users > 0).then_some(max_users),
            secure_cookies: on_vercel || env_flag("COOKIE_SECURE"),
            dev_login: read_only,
            cron_secret: std::env::var("CRON_SECRET")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| s.len() >= 16),
            read_only,
            max_resumes: env_int("MAX_RESUMES", d.max_resumes),
            max_user_bytes: env_int("MAX_USER_BYTES", d.max_user_bytes),
            uploads_per_day: env_int("UPLOADS_PER_DAY", d.uploads_per_day),
            replaces_per_day: env_int("REPLACES_PER_DAY", d.replaces_per_day),
            uploads_per_month_global: env_int("UPLOADS_PER_MONTH", d.uploads_per_month_global),
            max_storage_bytes: env_int("R2_MAX_BYTES", d.max_storage_bytes),
            max_fallback_bytes: env_int("FALLBACK_MAX_BYTES", d.max_fallback_bytes),
            max_tokens: env_int("MAX_TOKENS", d.max_tokens).max(1),
            signins_per_ip_per_day: env_int("SIGNINS_PER_IP_PER_DAY", d.signins_per_ip_per_day),
            sharing_open: std::env::var("SHARING_OPEN")
                .map_or(true, |v| !matches!(v.trim(), "0" | "false" | "no" | "off")),
            ingest_url: std::env::var("INGEST_URL")
                .ok()
                .filter(|u| u.starts_with("https://") || u.starts_with("http://")),
            collect_token: std::env::var("COLLECT_TOKEN")
                .ok()
                .filter(|t| !t.trim().is_empty()),
            shares_per_day: env_int("SHARES_PER_USER_PER_DAY", d.shares_per_day),
            workday_shares_per_day: env_int(
                "WORKDAY_SHARES_PER_USER_PER_DAY",
                d.workday_shares_per_day,
            ),
            notify: notify::Settings::from_env(),
            drafts: drafts::Settings::from_env(),
            embed: semantic::Settings::from_env(),
            auto_apply_per_day: env_int("AUTOAPPLY_PER_DAY", d.auto_apply_per_day),
            look_up_links: d.look_up_links,
            ai_scores_per_day: env_int("AI_SCORES_PER_DAY", d.ai_scores_per_day),
            alexa: alexa::Settings::from_env(),
            answer_index_ops_per_day: env_int(
                "ANSWER_INDEX_OPS_PER_DAY",
                d.answer_index_ops_per_day,
            ),
            agent_poll_slot_minutes: env_int("AGENT_POLL_SLOT_MINUTES", d.agent_poll_slot_minutes)
                .clamp(1, 24 * 60),
            error_rows_per_minute: d.error_rows_per_minute,
        }
    }

    pub fn session_cookie(&self) -> &'static str {
        if self.secure_cookies {
            "__Host-jb_sid"
        } else {
            "jb_sid"
        }
    }

    pub fn nonce_cookie(&self) -> &'static str {
        if self.secure_cookies {
            "__Host-jb_nonce"
        } else {
            "jb_nonce"
        }
    }
}

pub struct Inner {
    /// `None` when `DATABASE_URL` is unset.
    pub db: Option<PgPool>,
    /// `Err` when `DATA_KEYS` is missing or malformed: account data routes 503.
    pub keys: Result<Keyring, CryptoError>,
    pub storage: Storage,
    pub google: GoogleVerifier,
    /// The Gmail connector's OAuth client; `None` when it isn't configured.
    pub gmail: Option<GmailClient>,
    /// Checks the ID tokens of Gmail connects (audience: the Gmail client).
    pub gmail_ids: GoogleVerifier,
    pub config: Config,
    /// For server-to-server calls (forwarding shared listings to ingest).
    pub http: reqwest::Client,
    /// Drafts application answers; `None` without `GEMINI_API_KEY`.
    pub gemini: Option<GeminiClient>,
    /// Drafts first, before Gemini; `None` without `GROQ_API_KEY`.
    pub groq: Option<GroqClient>,
    /// The AI resume match's embeddings; `None` with neither a Cloudflare
    /// token nor a Gemini key.
    pub embedder: Option<semantic::Embedder>,
    /// Finds saved answers asked in other words (Pinecone); `None`
    /// without `PINECONE_INDEX_HOST`/`PINECONE_API_KEY`: word overlap only.
    pub answer_index: Option<PineconeClient>,
}

#[derive(Clone)]
pub struct AppState(pub Arc<Inner>);

impl std::ops::Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl AppState {
    pub fn new(
        db: Option<PgPool>,
        keys: Result<Keyring, CryptoError>,
        storage: Storage,
        google: GoogleVerifier,
        config: Config,
    ) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap_or_default();
        let gemini = config.drafts.client();
        let groq = config.drafts.groq_client();
        let embedder = config.embed.embedder(gemini.as_ref());
        AppState(Arc::new(Inner {
            db,
            keys,
            storage,
            google,
            gmail: None,
            gmail_ids: GoogleVerifier::new(None),
            config,
            http,
            gemini,
            groq,
            embedder,
            answer_index: None,
        }))
    }

    /// Turns on the Pinecone answer index. Call before the state is shared.
    pub fn with_answer_index(mut self, client: PineconeClient) -> Self {
        let inner =
            Arc::get_mut(&mut self.0).expect("with_answer_index before the state is shared");
        inner.answer_index = Some(client);
        self
    }

    /// Turns on the Gmail connector. Call before the state is shared.
    pub fn with_gmail(mut self, client: GmailClient, ids: GoogleVerifier) -> Self {
        let inner = Arc::get_mut(&mut self.0).expect("with_gmail before the state is shared");
        inner.gmail = Some(client);
        inner.gmail_ids = ids;
        self
    }

    /// Lazy pool: no connection is opened until a handler needs one, so a cold
    /// start that only serves `/api/health` never waits on Neon.
    pub fn from_env() -> Self {
        Self::from_env_with(Config::from_env())
    }

    pub fn from_env_with(config: Config) -> Self {
        let db = std::env::var("DATABASE_URL").ok().and_then(|url| {
            PgPoolOptions::new()
                .max_connections(5)
                .acquire_timeout(Duration::from_secs(10))
                .connect_lazy(&url)
                .ok()
        });
        let keys = Keyring::from_env();
        if let Err(e) = &keys {
            tracing::error!("DATA_KEYS: {e}; account data routes will answer 503");
        }
        let google = GoogleVerifier::new(std::env::var("GOOGLE_CLIENT_ID").ok());
        let gmail = GmailClient::from_env(&config.notify.site_url);
        let mut state = Self::new(db, keys, Storage::from_env(), google, config);
        if let Some(index) = PineconeClient::from_env() {
            state = state.with_answer_index(index);
        }
        match gmail {
            Some(client) => {
                let ids = GoogleVerifier::new(Some(client.client_id().to_owned()));
                state.with_gmail(client, ids)
            }
            None => state,
        }
    }

    pub fn pool(&self) -> Result<&PgPool, ApiError> {
        self.db
            .as_ref()
            .ok_or_else(|| ApiError::Unavailable("The database isn't configured.".into()))
    }

    pub fn keyring(&self) -> Result<&Keyring, ApiError> {
        self.keys.as_ref().map_err(|e| e.clone().into())
    }
}

pub fn router(state: AppState) -> Router {
    // Cookie routes: CSRF check first, then the session lookup.
    let cookie_routes = Router::new()
        .route("/api/auth/config", get(auth::config))
        .route("/api/auth/google", post(auth::google_sign_in))
        .route("/api/auth/dev-login", post(auth::dev_login))
        .route("/api/auth/me", get(auth::me))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/auth/logout-all", post(auth::logout_all))
        .route(
            "/api/me/resumes",
            get(resumes::list)
                .post(resumes::upload)
                .layer(DefaultBodyLimit::max(MAX_UPLOAD_BODY)),
        )
        .route(
            "/api/me/resumes/{id}",
            get(resumes::show)
                .patch(resumes::update)
                .delete(resumes::remove),
        )
        .route("/api/me/resumes/{id}/file", get(resumes::file))
        .route("/api/me/resumes/{id}/reparse", post(resumes::reparse))
        .route("/api/me/resumes/{id}/history", put(resumes::put_history))
        .route(
            "/api/me/resumes/{id}/latex",
            put(resumes::save_latex).layer(DefaultBodyLimit::max(MAX_UPLOAD_BODY)),
        )
        .route(
            "/api/me/resumes/{id}/source",
            get(resumes::get_source).put(resumes::put_source),
        )
        // Resume tailoring (tailor.rs): the AI's rewrite, the evidence for the
        // page's check, and the stored tailored resumes (one per company).
        .route("/api/me/tailor", post(tailor::tailor))
        .route("/api/me/tailor/evidence", get(tailor::evidence))
        .route(
            "/api/me/tailored",
            get(tailor::list)
                .post(tailor::save)
                .layer(DefaultBodyLimit::max(MAX_UPLOAD_BODY)),
        )
        .route("/api/me/cover/{id}", get(letters::show))
        .route("/api/me/cover/{id}/file", get(letters::file))
        .route("/api/me/profile", get(profile::show).put(profile::save))
        .route("/api/me/profile/import/{resume_id}", post(profile::import))
        .route("/api/me/answers", get(answers::list).put(answers::save))
        .route("/api/me/answers/{id}", delete(answers::remove))
        .route(
            "/api/me/tokens",
            get(account::list_tokens).post(account::create_token),
        )
        .route("/api/me/tokens/{id}", delete(account::revoke_token))
        .route("/api/me/export", get(account::export))
        .route("/api/me", delete(account::delete_account))
        .route("/api/admin/usage", get(housekeeping::usage))
        .route("/api/admin/errors", get(errors::list))
        .route("/api/me/alerts", get(alerts::list).post(alerts::create))
        .route(
            "/api/me/alerts/{id}",
            put(alerts::update).delete(alerts::remove),
        )
        .route("/api/me/alerts/{id}/preview", get(alerts::preview))
        .route("/api/me/chat", get(chat::status))
        .route(
            "/api/me/chat/telegram",
            post(chat::new_telegram_code).delete(chat::unlink_telegram),
        )
        .route("/api/me/jobs/{id}/match", get(matching::for_board))
        .route("/api/me/jobs/{id}/match/review", post(semantic::review))
        .route("/api/me/jobs/fit", get(semantic::fit_for_list))
        .route("/api/me/resumes/{id}/jobs", get(semantic::jobs_for_resume))
        .route(
            "/api/me/jobs/{id}/ai-scores",
            get(ai_scores::show).post(ai_scores::rescore),
        )
        .route(
            "/api/me/jobs/{id}/match/choice",
            post(matching::choose_on_board),
        )
        .route("/api/me/queue", get(queue::list).post(queue::add_web))
        .route(
            "/api/me/queue/{id}",
            patch(queue::update).delete(queue::remove),
        )
        .route("/api/me/queue/look", post(queue::look))
        .route("/api/me/queue/{id}/match", get(queue::match_link))
        .route("/api/me/queue/{id}/events", get(queue::events))
        .route("/api/me/queue/{id}/auto", post(queue::auto_web))
        .route("/api/me/queue/{id}/summary", get(queue::summary))
        .route("/api/me/queue/{id}/approve", post(queue::approve))
        .route("/api/me/agent-tokens", post(queue::create_agent_token))
        // Approving an agent installer's pairing code (migration 027).
        .route("/api/me/agent-pair", post(pairing::approve))
        .route("/api/me/voice", post(voice::web))
        .route("/api/me/voice-tokens", post(voice::create_token))
        // Alexa: the page's settings and links, and allowing a link.
        .route("/api/me/alexa", get(alexa::show))
        .route("/api/me/alexa/link-code", post(alexa::link_code))
        .route("/api/me/alexa/authorize", post(alexa::authorize))
        .route("/api/me/alexa/links/{id}", delete(alexa::unlink))
        .route(
            "/api/me/workday-login",
            get(workday_login::show)
                .put(workday_login::save)
                .delete(workday_login::remove),
        )
        .route(
            "/api/me/story",
            get(story::show).put(story::save).delete(story::remove),
        )
        .route("/api/me/connectors", get(connectors::list))
        .route(
            "/api/me/connectors/gmail/start",
            post(connectors::gmail_start),
        )
        .route(
            "/api/me/connectors/gmail",
            delete(connectors::gmail_disconnect),
        )
        .route(
            "/api/me/connectors/gmail/{id}",
            delete(connectors::gmail_disconnect_one),
        )
        .route(
            "/api/connectors/gmail/callback",
            get(connectors::gmail_callback),
        )
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth::session_layer,
        ))
        .layer(middleware::from_fn(http::csrf));

    // Bearer routes: the extension. No cookies are read, so no CSRF check.
    let token_routes = Router::new()
        .route("/api/autofill/profile", get(autofill::profile))
        .route("/api/autofill/resumes", get(autofill::resumes))
        .route("/api/autofill/match", post(matching::for_extension))
        .route(
            "/api/autofill/match/choice",
            post(matching::choose_in_extension),
        )
        .route(
            "/api/autofill/resumes/{id}/file",
            get(autofill::resume_file),
        )
        .route("/api/autofill/tailored", get(tailor::autofill_list))
        .route(
            "/api/autofill/tailored/{key}/file",
            get(tailor::autofill_file),
        )
        .route("/api/autofill/answers", post(autofill::save_answers))
        .route("/api/autofill/draft", post(drafts::draft))
        .route("/api/autofill/cover", post(letters::write))
        .route("/api/autofill/cover/{id}/file", get(letters::autofill_file))
        .route(
            "/api/autofill/match-answers",
            post(answer_match::match_answers),
        )
        .route("/api/autofill/form-schema", get(form_schema::form_schema))
        .route("/api/capture/jobs", post(capture::share))
        .route(
            "/api/autofill/queue",
            get(queue::for_extension).post(queue::add_extension),
        )
        .route("/api/autofill/autoapply/next", post(queue::auto_next))
        .route(
            "/api/autofill/queue/{id}/approved",
            get(queue::approved_for_extension),
        )
        .route("/api/autofill/autoapply/{id}", get(queue::auto_item))
        .route(
            "/api/autofill/autoapply/{id}/summary",
            put(queue::auto_summary),
        )
        .route(
            "/api/autofill/autoapply/{id}/result",
            post(queue::auto_result),
        )
        .route(
            "/api/autofill/workday-login",
            get(workday_login::for_extension),
        )
        .route("/api/autofill/gmail", get(connectors::ext_status))
        .route("/api/autofill/gmail/code", post(connectors::ext_code))
        .route(
            "/api/autofill/gmail/verify-link",
            post(connectors::ext_verify_link),
        )
        .route(
            "/api/agent/queue",
            get(queue::agent_list).post(queue::agent_add),
        )
        .route("/api/agent/jobs/{id}/match", get(matching::for_agent))
        .route("/api/agent/queue/{id}", post(queue::agent_set))
        .route("/api/agent/queue/{id}/claim", post(queue::agent_claim))
        .route(
            "/api/agent/assist",
            post(assist::assist).layer(DefaultBodyLimit::max(assist::MAX_BODY)),
        )
        .route("/api/agent/queue/{id}/summary", put(queue::agent_summary))
        .route("/api/agent/notify", post(queue::agent_notify))
        .route("/api/agent/tailored", get(tailor::agent_list))
        .route("/api/agent/tailored/{key}/file", get(tailor::agent_file))
        // The agent installer pairing: no key yet, its own secret (pairing.rs).
        .route("/api/agent/pair", post(pairing::start))
        .route("/api/agent/pair/claim", post(pairing::claim))
        // Siri (an Apple Shortcut): a voice token.
        .route("/api/voice", post(voice::siri))
        // Alexa: the skill (signed by Amazon), and account linking (OAuth).
        .route("/api/alexa", post(alexa::skill))
        .route("/api/alexa/token", post(alexa::token))
        .route("/api/alexa/authorize", post(alexa::authorize_with_code))
        // Telegram and the alert run: their own secrets, no cookies.
        .route("/api/telegram/webhook", post(telegram::webhook))
        .route("/api/cron/alerts", post(alerts::run))
        .route("/api/cron/embed", post(semantic::cron))
        .route("/api/cron/board-check", post(board_check::cron));

    Router::new()
        .route("/api/health", get(health))
        .route("/api/health/db", get(health_db))
        .route("/api/cron/cleanup", get(housekeeping::cleanup))
        // The web app's error reports (public: errors happen signed out too).
        .route(
            "/api/telemetry/browser",
            post(telemetry::browser).layer(DefaultBodyLimit::max(telemetry::MAX_BROWSER_BODY)),
        )
        .merge(cookie_routes)
        .merge(token_routes)
        .fallback(not_found)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            http::read_only,
        ))
        .layer(DefaultBodyLimit::max(MAX_JSON_BODY))
        // A panic answers 500 (and is logged with its location) instead of
        // dropping the connection; then every request becomes a trace.
        .layer(CatchPanicLayer::custom(telemetry::panic_response))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            telemetry::trace_request,
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .with_state(state)
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    // Which providers drafts can use, first choice first.
    let providers: Vec<&str> = [
        state.groq.as_ref().map(|_| "groq"),
        state.gemini.as_ref().map(|_| "gemini"),
    ]
    .into_iter()
    .flatten()
    .collect();
    Json(json!({
        "ok": true,
        "runtime": "rust",
        "version": env!("CARGO_PKG_VERSION"),
        "database": state.db.is_some(),
        "readOnly": state.config.read_only,
        "encryption": state.keys.is_ok(),
        "storage": state.storage.driver(),
        "fallbackStorage": state.storage.fallback_driver(),
        "googleSignIn": state.google.client_id().is_some(),
        "gmailConnector": state.gmail.is_some(),
        "draftAnswers": !providers.is_empty(),
        "draftProviders": providers,
        "aiMatch": state.embedder.as_ref().map(|e| e.provider()),
        "reviewProviders": semantic::review_providers(&state),
        "answerIndex": state.answer_index.is_some(),
        "alexa": {
            "verifiesRequests": state.config.alexa.verify_requests,
            "skillIdSet": state.config.alexa.skill_id.is_some(),
        },
    }))
}

/// One query against the jobs table: proves the function reaches Neon over TLS.
async fn health_db(State(state): State<AppState>) -> (StatusCode, Json<Value>) {
    let Some(pool) = &state.db else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "ok": false, "error": "DATABASE_URL is not set" })),
        );
    };
    match sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM jobs")
        .fetch_one(pool)
        .await
    {
        Ok(jobs) => (StatusCode::OK, Json(json!({ "ok": true, "jobs": jobs }))),
        Err(err) => {
            tracing::error!("health_db: {err}");
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "ok": false, "error": "database unavailable" })),
            )
        }
    }
}

/// The path is echoed so a deploy can confirm what the function receives
/// through the vercel.json rewrite.
async fn not_found(uri: Uri) -> (StatusCode, Json<Value>) {
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "error": "Not found", "code": "not_found", "path": uri.path() })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, to_bytes};
    use axum::http::Request;
    use tower::ServiceExt;

    fn bare_state() -> AppState {
        AppState::new(
            None,
            Err(CryptoError::Missing),
            Storage::Disabled("tests".into()),
            GoogleVerifier::new(None),
            Config::default(),
        )
    }

    async fn get_json(path: &str) -> (StatusCode, Option<String>, Value) {
        let res = router(bare_state())
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let cache = res
            .headers()
            .get(header::CACHE_CONTROL)
            .map(|v| v.to_str().unwrap().to_owned());
        let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
        (status, cache, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn health_answers_and_is_never_cached() {
        let (status, cache, body) = get_json("/api/health").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["runtime"], "rust");
        assert_eq!(body["storage"], "disabled");
        assert_eq!(cache.as_deref(), Some("private, no-store"));
    }

    #[tokio::test]
    async fn db_health_without_a_database_is_503() {
        let (status, _, body) = get_json("/api/health/db").await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body["ok"], false);
    }

    #[tokio::test]
    async fn unknown_paths_are_json_404s_that_echo_the_path() {
        let (status, cache, body) = get_json("/api/nope").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["path"], "/api/nope");
        assert_eq!(cache.as_deref(), Some("private, no-store"));
    }

    #[tokio::test]
    async fn signed_out_me_is_200_with_no_user() {
        let (status, _, body) = get_json("/api/auth/me").await;
        assert_eq!(status, StatusCode::OK);
        assert!(body["user"].is_null());
    }

    #[tokio::test]
    async fn private_routes_need_a_session() {
        let (status, _, body) = get_json("/api/me/resumes").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "unauthorized");
        let (status, _, _) = get_json("/api/autofill/profile").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
}
