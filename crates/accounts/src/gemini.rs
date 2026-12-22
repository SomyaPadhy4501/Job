//! Google's Gemini API: `generateContent` for drafting application answers
//! (see [`crate::drafting`]) and the AI match review
//! ([`crate::match_review`]), and `batchEmbedContents` for the resume match's
//! embeddings ([`crate::matching::semantic`]). One server-side key; it goes in the
//! `x-goog-api-key` header, never in a URL, so it can't end up in a log line.
//! Only statuses and token counts are logged, never prompts or answers.
//!
//! Models are tried best first ([`GeminiClient::generate_first`]): a model
//! that's out of quota, overloaded, missing or slow hands over to the next
//! one, all within one time budget. On the free tier the Pro models answer
//! 429 at once (no quota) and Flash can queue for 30 s while Flash-Lite
//! answers in a second or two (measured 2026-12-05), so the chain ends with
//! a Lite model; with billing on, the first model answers.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

pub const DEFAULT_BASE: &str = "https://generativelanguage.googleapis.com";
/// Best first. `GEMINI_MODELS` (comma-separated) replaces the list.
pub const DEFAULT_MODELS: &[&str] = &[
    "gemini-3.1-pro-preview",
    "gemini-3.8-flash",
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
];
/// All attempts together, answers included. The Vercel function gets 30 s.
pub const BUDGET: Duration = Duration::from_secs(25);

/// Also what [`crate::cloudflare`] answers, so the wording names no
/// provider; log lines say which one.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum GeminiError {
    /// Rate limited or overloaded (429, 503, 504): try again shortly.
    #[error("the AI is busy (HTTP {0})")]
    Busy(u16),
    /// The request was refused (a bad key, a model that doesn't exist, …).
    #[error("the AI refused the request (HTTP {0})")]
    Refused(u16),
    /// The prompt or the answer was blocked by a safety filter.
    #[error("the AI blocked the request")]
    Blocked,
    /// The answer hit the output limit before it finished.
    #[error("the AI's answer was cut off")]
    Truncated,
    #[error("unexpected answer from the AI")]
    BadResponse,
    /// No answer within the time limit (the free tier queues at times).
    #[error("the AI took too long")]
    TimedOut,
    #[error("couldn't reach the AI: {0}")]
    Unavailable(String),
}

fn sent_error(e: reqwest::Error) -> GeminiError {
    if e.is_timeout() {
        GeminiError::TimedOut
    } else {
        GeminiError::Unavailable(e.without_url().to_string())
    }
}

#[derive(Clone)]
pub struct GeminiClient {
    base: String,
    key: String,
    http: reqwest::Client,
    /// Models that just failed, skipped until the time given (see `rest_for`),
    /// so a request doesn't wait out an overloaded model before reaching one
    /// that answers. Per server instance; the last model is always tried.
    resting: Arc<Mutex<HashMap<String, Instant>>>,
}

/// How long a model that failed this way is skipped.
fn rest_for(e: &GeminiError) -> Option<Duration> {
    match e {
        // Out of quota (the free tier's per-model daily or per-minute limit).
        GeminiError::Busy(429) => Some(Duration::from_secs(600)),
        GeminiError::Busy(_) | GeminiError::TimedOut => Some(Duration::from_secs(120)),
        GeminiError::Unavailable(_) => Some(Duration::from_secs(60)),
        // No such model for this key (retired, renamed or not offered).
        GeminiError::Refused(404) => Some(Duration::from_secs(3600)),
        GeminiError::Refused(_) => Some(Duration::from_secs(600)),
        GeminiError::Blocked | GeminiError::Truncated | GeminiError::BadResponse => None,
    }
}

/// Embeddings' 429 is the free tier's per-minute limit (about 100 texts) far
/// more often than the daily one, so it rests a minute, not ten.
fn embed_rest_for(e: &GeminiError) -> Option<Duration> {
    match e {
        GeminiError::Busy(429) => Some(Duration::from_secs(70)),
        e => rest_for(e),
    }
}

impl fmt::Debug for GeminiClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GeminiClient")
            .field("base", &self.base)
            .field("key", &"<hidden>")
            .finish()
    }
}

/// A model id as Google spells them (`gemini-3.8-flash`): nothing that could
/// change the request path.
pub fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 100
        && model
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-'))
}

/// How long one attempt may take, given what's left of the budget: an
/// attempt that isn't the last leaves room for the last model, and none takes
/// more than half the budget. `None`: too little time to be worth asking.
fn attempt_time(budget: Duration, left: Duration, last: bool) -> Option<Duration> {
    let time = if last {
        left
    } else {
        left.saturating_sub(budget / 5).min(budget / 2)
    };
    (time >= budget / 12).then_some(time)
}

impl GeminiClient {
    pub fn new(base: impl Into<String>, key: impl Into<String>) -> Self {
        let http = reqwest::Client::builder()
            .timeout(BUDGET)
            .connect_timeout(Duration::from_secs(5))
            // Google's answers are never redirects; following one could send
            // the key somewhere else.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("a TLS client");
        Self {
            base: base.into().trim_end_matches('/').to_owned(),
            key: key.into(),
            http,
            resting: Arc::default(),
        }
    }

    /// `purpose` keeps quotas apart: a model out of search quota may still
    /// draft.
    fn is_resting(&self, purpose: &str, model: &str) -> bool {
        let mut resting = self.resting.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        resting.retain(|_, until| *until > now);
        resting.contains_key(&format!("{purpose}:{model}"))
    }

    fn rest(&self, purpose: &str, model: &str, e: &GeminiError) {
        let time = if purpose == "embed" {
            embed_rest_for(e)
        } else {
            rest_for(e)
        };
        if let Some(time) = time {
            self.resting
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(format!("{purpose}:{model}"), Instant::now() + time);
        }
    }

    /// Posts `body` to `models/{model}:{method}` and returns Google's JSON.
    async fn call(
        &self,
        model: &str,
        method: &str,
        body: &Value,
        timeout: Duration,
    ) -> Result<Value, GeminiError> {
        let url = format!("{}/v1beta/models/{model}:{method}", self.base);
        let res = self
            .http
            .post(url)
            .timeout(timeout)
            .header("x-goog-api-key", &self.key)
            .json(body)
            .send()
            .await
            .map_err(sent_error)?;
        let status = res.status().as_u16();
        if status != 200 {
            // Google's error body names a status like RESOURCE_EXHAUSTED; its
            // message can quote the request, so only the status is logged.
            let google = res
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v.pointer("/error/status")?.as_str().map(short_code))
                .unwrap_or_default();
            tracing::warn!("gemini: {model}: HTTP {status} {google}");
            return Err(match status {
                429 | 503 | 504 => GeminiError::Busy(status),
                s if s >= 500 => GeminiError::Unavailable(format!("HTTP {s}")),
                s => GeminiError::Refused(s),
            });
        }
        res.json().await.map_err(|e| {
            if e.is_timeout() {
                GeminiError::TimedOut
            } else {
                GeminiError::BadResponse
            }
        })
    }

    /// The Live API's WebSocket address for this client. The key goes in the
    /// query (the Live API takes it no other way): never logged.
    fn live_url(&self) -> String {
        let base = self
            .base
            .replacen("https://", "wss://", 1)
            .replacen("http://", "ws://", 1);
        format!("{base}{LIVE_PATH}?key={}", self.key)
    }

    /// One short Live session (crate::assist): the setup with `tools`, one
    /// JPEG frame and one text, then the arguments of the first call of
    /// `function`. Live models answer in audio; their function calls come
    /// back as JSON, which is what's wanted here.
    #[allow(clippy::too_many_arguments)]
    pub async fn live_function_call(
        &self,
        model: &str,
        system: &str,
        tools: &Value,
        jpeg_b64: &str,
        text: &str,
        function: &str,
        timeout: Duration,
    ) -> Result<Value, GeminiError> {
        let session = self.live_session(model, system, tools, jpeg_b64, text, function);
        let out = tokio::time::timeout(timeout, session)
            .await
            .unwrap_or(Err(GeminiError::TimedOut));
        match &out {
            Ok(_) => tracing::info!("gemini live: {model}: ok"),
            Err(e) => tracing::warn!("gemini live: {model}: {e}"),
        }
        out
    }

    async fn live_session(
        &self,
        model: &str,
        system: &str,
        tools: &Value,
        jpeg_b64: &str,
        text: &str,
        function: &str,
    ) -> Result<Value, GeminiError> {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;

        let (mut ws, _) = tokio_tungstenite::connect_async(self.live_url())
            .await
            .map_err(|e| live_error(&e))?;
        let send = |v: Value| Message::Text(v.to_string().into());
        ws.send(send(live_setup(model, system, tools)))
            .await
            .map_err(|e| live_error(&e))?;
        let mut asked = false;
        while let Some(msg) = ws.next().await {
            let raw = match msg.map_err(|e| live_error(&e))? {
                Message::Text(t) => t.to_string(),
                Message::Binary(b) => String::from_utf8_lossy(&b).into_owned(),
                Message::Close(frame) => return Err(live_closed(frame.map(|f| u16::from(f.code)))),
                _ => continue,
            };
            match live_event(&raw, function) {
                LiveEvent::SetupComplete if !asked => {
                    ws.send(send(live_frame(jpeg_b64)))
                        .await
                        .map_err(|e| live_error(&e))?;
                    ws.send(send(live_text(text)))
                        .await
                        .map_err(|e| live_error(&e))?;
                    asked = true;
                }
                LiveEvent::Call(args) => {
                    let _ = ws.close(None).await;
                    return Ok(args);
                }
                // It answered without calling the function.
                LiveEvent::TurnComplete if asked => {
                    let _ = ws.close(None).await;
                    return Err(GeminiError::BadResponse);
                }
                LiveEvent::GoAway => return Err(GeminiError::Busy(503)),
                _ => {}
            }
        }
        Err(GeminiError::BadResponse)
    }

    /// Sends one `generateContent` request to `model` and returns the
    /// answer's text.
    pub async fn generate(
        &self,
        model: &str,
        body: &Value,
        timeout: Duration,
    ) -> Result<String, GeminiError> {
        let reply = self.call(model, "generateContent", body, timeout).await?;
        if let Some(usage) = reply.get("usageMetadata") {
            let n = |k: &str| usage.get(k).and_then(Value::as_u64).unwrap_or(0);
            tracing::info!(
                "gemini: {model}: ok, {} in, {} out, {} thinking",
                n("promptTokenCount"),
                n("candidatesTokenCount"),
                n("thoughtsTokenCount")
            );
        }
        parse_reply(&reply)
    }

    /// Tries `models` best first within `budget`, each with the request
    /// `body_for` builds for it (thinking settings differ by model family).
    /// Returns the model that answered and its text. A blocked request isn't
    /// retried (another model gets the same prompt); anything else moves on
    /// to the next model, and the last failure is returned. Models that just
    /// failed are skipped for a while, except the last one, which is always
    /// asked.
    pub async fn generate_first(
        &self,
        purpose: &str,
        models: &[String],
        budget: Duration,
        body_for: impl Fn(&str) -> Value,
    ) -> Result<(String, String), GeminiError> {
        let deadline = Instant::now() + budget;
        let mut last_error = GeminiError::TimedOut;
        let ready: Vec<&String> = {
            let (last, rest) = models
                .split_last()
                .map_or((None, &[][..]), |(l, r)| (Some(l), r));
            rest.iter()
                .filter(|m| !self.is_resting(purpose, m))
                .chain(last)
                .collect()
        };
        for (i, model) in ready.iter().enumerate() {
            let left = deadline.saturating_duration_since(Instant::now());
            let Some(time) = attempt_time(budget, left, i + 1 == ready.len()) else {
                continue;
            };
            match self.generate(model, &body_for(model), time).await {
                Ok(text) => return Ok(((*model).clone(), text)),
                Err(GeminiError::Blocked) => return Err(GeminiError::Blocked),
                Err(e) => {
                    tracing::warn!("gemini: {model}: {e}; trying the next model");
                    self.rest(purpose, model, &e);
                    last_error = e;
                }
            }
        }
        Err(last_error)
    }
}

impl GeminiClient {
    /// Embeds `inputs` in one `batchEmbedContents` request, each vector
    /// `dims` long and scaled to length 1, in the order given. A model that
    /// just failed (out of quota, say) isn't asked again for a while: the
    /// match is scored without embeddings meanwhile, at once.
    pub async fn embed(
        &self,
        model: &str,
        inputs: &[EmbedInput],
        dims: usize,
        timeout: Duration,
    ) -> Result<Vec<Vec<f32>>, GeminiError> {
        if inputs.is_empty() {
            return Ok(Vec::new());
        }
        if self.is_resting("embed", model) {
            return Err(GeminiError::Busy(429));
        }
        let body = embed_body(model, inputs, dims);
        let got = self
            .call(model, "batchEmbedContents", &body, timeout)
            .await
            .and_then(|reply| parse_embeddings(&reply, inputs.len(), dims));
        match got {
            Ok(vectors) => {
                tracing::info!("gemini: {model}: embedded {}", vectors.len());
                Ok(vectors)
            }
            Err(e) => {
                tracing::warn!("gemini: {model}: embed: {e}");
                self.rest("embed", model, &e);
                Err(e)
            }
        }
    }
}

/// The most texts one `batchEmbedContents` request takes.
pub const MAX_EMBED_BATCH: usize = 100;

/// One text to embed, with the `taskType` older models take.
#[derive(Debug, Clone, PartialEq)]
pub struct EmbedInput {
    pub text: String,
    pub task: Option<&'static str>,
}

pub fn embed_body(model: &str, inputs: &[EmbedInput], dims: usize) -> Value {
    let requests: Vec<Value> = inputs
        .iter()
        .map(|i| {
            let mut r = serde_json::json!({
                "model": format!("models/{model}"),
                "content": { "parts": [{ "text": i.text }] },
                "outputDimensionality": dims,
            });
            if let Some(task) = i.task {
                r["taskType"] = Value::from(task);
            }
            r
        })
        .collect();
    serde_json::json!({ "requests": requests })
}

/// The vectors of a `batchEmbedContents` reply: exactly `n`, each `dims`
/// long, finite, and scaled to length 1.
pub fn parse_embeddings(
    reply: &Value,
    n: usize,
    dims: usize,
) -> Result<Vec<Vec<f32>>, GeminiError> {
    let list = reply
        .get("embeddings")
        .and_then(Value::as_array)
        .ok_or(GeminiError::BadResponse)?;
    if list.len() != n {
        return Err(GeminiError::BadResponse);
    }
    list.iter()
        .map(|e| {
            let mut v: Vec<f32> = e
                .get("values")
                .and_then(Value::as_array)
                .ok_or(GeminiError::BadResponse)?
                .iter()
                .map(|x| x.as_f64().map(|x| x as f32).filter(|x| x.is_finite()))
                .collect::<Option<_>>()
                .ok_or(GeminiError::BadResponse)?;
            if v.len() != dims {
                return Err(GeminiError::BadResponse);
            }
            crate::matching::semantic::normalize(&mut v);
            Ok(v)
        })
        .collect()
}

/// The answer's text from a `generateContent` reply: the first candidate's
/// parts that aren't thoughts.
pub fn parse_reply(reply: &Value) -> Result<String, GeminiError> {
    if reply.pointer("/promptFeedback/blockReason").is_some() {
        return Err(GeminiError::Blocked);
    }
    let candidate = reply
        .pointer("/candidates/0")
        .ok_or(GeminiError::BadResponse)?;
    match candidate
        .get("finishReason")
        .and_then(Value::as_str)
        .unwrap_or("STOP")
    {
        "STOP" => {}
        "MAX_TOKENS" => return Err(GeminiError::Truncated),
        "SAFETY" | "RECITATION" | "BLOCKLIST" | "PROHIBITED_CONTENT" | "SPII" => {
            return Err(GeminiError::Blocked);
        }
        _ => return Err(GeminiError::BadResponse),
    }
    let text: String = candidate
        .pointer("/content/parts")
        .and_then(Value::as_array)
        .ok_or(GeminiError::BadResponse)?
        .iter()
        .filter(|p| !p.get("thought").and_then(Value::as_bool).unwrap_or(false))
        .filter_map(|p| p.get("text").and_then(Value::as_str))
        .collect();
    if text.trim().is_empty() {
        return Err(GeminiError::BadResponse);
    }
    Ok(text)
}

/// A machine code from Google, cut and limited to safe characters.
fn short_code(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(40)
        .collect()
}

// ---------------------------------------------------------------------------
// The Live API (one short session per question; see live_function_call)

pub const LIVE_PATH: &str =
    "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

/// The first message: the model, audio answers (all Live models give), the
/// rules and the tools.
pub fn live_setup(model: &str, system: &str, tools: &Value) -> Value {
    serde_json::json!({
        "setup": {
            "model": format!("models/{model}"),
            "generationConfig": { "responseModalities": ["AUDIO"] },
            "systemInstruction": { "parts": [{ "text": system }] },
            "tools": tools,
        }
    })
}

/// One video frame: the screenshot.
pub fn live_frame(jpeg_b64: &str) -> Value {
    serde_json::json!({ "realtimeInput": { "video": { "data": jpeg_b64, "mimeType": "image/jpeg" } } })
}

pub fn live_text(text: &str) -> Value {
    serde_json::json!({ "realtimeInput": { "text": text } })
}

#[derive(Debug, PartialEq)]
pub enum LiveEvent {
    SetupComplete,
    /// The arguments of the function asked for.
    Call(Value),
    TurnComplete,
    GoAway,
    Other,
}

/// What one server message says.
pub fn live_event(raw: &str, function: &str) -> LiveEvent {
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return LiveEvent::Other;
    };
    if v.get("setupComplete").is_some() {
        return LiveEvent::SetupComplete;
    }
    if let Some(calls) = v
        .pointer("/toolCall/functionCalls")
        .and_then(Value::as_array)
        && let Some(call) = calls
            .iter()
            .find(|c| c.get("name").and_then(Value::as_str) == Some(function))
    {
        return LiveEvent::Call(call.get("args").cloned().unwrap_or(Value::Null));
    }
    if v.get("goAway").is_some() {
        return LiveEvent::GoAway;
    }
    if v.pointer("/serverContent/turnComplete")
        .and_then(Value::as_bool)
        == Some(true)
    {
        return LiveEvent::TurnComplete;
    }
    LiveEvent::Other
}

/// A connection error, without the address (it holds the key).
fn live_error(e: &tokio_tungstenite::tungstenite::Error) -> GeminiError {
    use tokio_tungstenite::tungstenite::Error;
    match e {
        Error::Http(res) => match res.status().as_u16() {
            code @ (429 | 503 | 504) => GeminiError::Busy(code),
            code => GeminiError::Refused(code),
        },
        Error::ConnectionClosed | Error::AlreadyClosed => GeminiError::BadResponse,
        _ => GeminiError::Unavailable("the live connection failed".into()),
    }
}

/// The server closed the session: 1011 is a quota or internal limit, 1008 a
/// refused credential or policy, 1007 a message it didn't take.
fn live_closed(code: Option<u16>) -> GeminiError {
    match code {
        Some(1011) => GeminiError::Busy(429),
        Some(1008) => GeminiError::Refused(403),
        Some(1007) => GeminiError::Refused(400),
        _ => GeminiError::BadResponse,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_answer_text_and_skips_thoughts() {
        let reply = json!({ "candidates": [{
            "finishReason": "STOP",
            "content": { "parts": [
                { "text": "thinking…", "thought": true },
                { "text": "{\"answers\":" },
                { "text": "[]}" },
            ]},
        }]});
        assert_eq!(parse_reply(&reply).unwrap(), "{\"answers\":[]}");
    }

    #[test]
    fn blocked_cut_off_and_empty_answers_are_errors() {
        assert_eq!(
            parse_reply(&json!({ "promptFeedback": { "blockReason": "SAFETY" } })),
            Err(GeminiError::Blocked)
        );
        let finished = |reason: &str| {
            parse_reply(&json!({ "candidates": [{
                "finishReason": reason,
                "content": { "parts": [{ "text": "x" }] },
            }]}))
        };
        assert_eq!(finished("MAX_TOKENS"), Err(GeminiError::Truncated));
        assert_eq!(finished("SAFETY"), Err(GeminiError::Blocked));
        assert_eq!(finished("OTHER"), Err(GeminiError::BadResponse));
        assert_eq!(parse_reply(&json!({})), Err(GeminiError::BadResponse));
        assert_eq!(
            parse_reply(&json!({ "candidates": [{ "content": { "parts": [{ "text": "  " }] } }] })),
            Err(GeminiError::BadResponse)
        );
    }

    #[test]
    fn model_ids_cant_change_the_path() {
        assert!(valid_model("gemini-3.8-flash") && valid_model("gemini-2.5-flash-lite"));
        assert!(
            !valid_model("") && !valid_model("../x") && !valid_model("a:b") && !valid_model("A")
        );
        assert!(DEFAULT_MODELS.iter().all(|m| valid_model(m)));
    }

    #[test]
    fn each_attempt_leaves_room_for_the_last_model() {
        let b = Duration::from_secs(25);
        // The first model gets at most half the budget, the next ones leave a
        // fifth for the last, and the last gets whatever is left.
        assert_eq!(
            attempt_time(b, b, false),
            Some(Duration::from_millis(12_500))
        );
        assert_eq!(
            attempt_time(b, Duration::from_secs(12), false),
            Some(Duration::from_secs(7))
        );
        assert_eq!(attempt_time(b, Duration::from_secs(6), false), None);
        assert_eq!(
            attempt_time(b, Duration::from_secs(6), true),
            Some(Duration::from_secs(6))
        );
        assert_eq!(attempt_time(b, Duration::from_secs(1), true), None);
    }

    /// A fake Gemini: each model's path answers per `script`, (status, delay).
    async fn fake(script: Vec<(&'static str, u16, u64)>) -> String {
        fake_logged(script).await.0
    }

    /// Like `fake`, with the models it was asked, in order.
    async fn fake_logged(
        script: Vec<(&'static str, u16, u64)>,
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let log = asked.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let script = script.clone();
                let log = log.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 16 * 1024];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let head = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let hit = script
                        .iter()
                        .find(|(m, _, _)| head.contains(&format!("/models/{m}:")));
                    if let Some((m, _, _)) = hit {
                        log.lock().unwrap().push((*m).to_owned());
                    }
                    let (status, delay) = hit.map(|&(_, s, d)| (s, d)).unwrap_or((404, 0));
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    let body = if status == 200 {
                        json!({ "candidates": [{ "finishReason": "STOP",
                            "content": { "parts": [{ "text": "{\"answers\":[]}" }] } }] })
                    } else {
                        json!({ "error": { "status": "X" } })
                    }
                    .to_string();
                    let reply = format!(
                        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    socket.write_all(reply.as_bytes()).await.ok();
                });
            }
        });
        (format!("http://{addr}"), asked)
    }

    fn chain(models: &[&str]) -> Vec<String> {
        models.iter().map(|m| (*m).to_owned()).collect()
    }

    #[tokio::test]
    async fn the_first_model_that_answers_wins() {
        let base = fake(vec![
            ("pro", 429, 0),
            ("missing", 404, 0),
            ("slow", 200, 5_000),
            ("lite", 200, 0),
        ])
        .await;
        let client = GeminiClient::new(base, "k");
        let models = chain(&["pro", "missing", "slow", "lite"]);
        let (model, text) = client
            .generate_first("draft", &models, Duration::from_secs(2), |_| json!({}))
            .await
            .unwrap();
        assert_eq!(model, "lite", "a 429, a 404 and a timeout hand over");
        assert_eq!(text, "{\"answers\":[]}");
    }

    #[tokio::test]
    async fn a_model_that_just_failed_is_skipped_but_the_last_is_always_asked() {
        let (base, asked) =
            fake_logged(vec![("pro", 429, 0), ("flash", 503, 0), ("lite", 200, 0)]).await;
        let client = GeminiClient::new(base, "k");
        let models = chain(&["pro", "flash", "lite"]);
        for _ in 0..2 {
            let (model, _) = client
                .generate_first("draft", &models, Duration::from_secs(2), |_| json!({}))
                .await
                .unwrap();
            assert_eq!(model, "lite");
        }
        // The second request went straight to the model that answered.
        assert_eq!(*asked.lock().unwrap(), ["pro", "flash", "lite", "lite"]);

        // A last model that failed is still asked: there's nothing after it.
        let (base, asked) = fake_logged(vec![("only", 503, 0)]).await;
        let client = GeminiClient::new(base, "k");
        for _ in 0..2 {
            let got = client
                .generate_first("draft", &chain(&["only"]), Duration::from_secs(2), |_| {
                    json!({})
                })
                .await;
            assert_eq!(got, Err(GeminiError::Busy(503)));
        }
        assert_eq!(asked.lock().unwrap().len(), 2);
    }

    #[test]
    fn rests_match_the_failure() {
        assert_eq!(
            rest_for(&GeminiError::Busy(429)),
            Some(Duration::from_secs(600))
        );
        assert_eq!(
            rest_for(&GeminiError::TimedOut),
            Some(Duration::from_secs(120))
        );
        assert_eq!(
            rest_for(&GeminiError::Refused(404)),
            Some(Duration::from_secs(3600))
        );
        assert_eq!(rest_for(&GeminiError::Blocked), None);
        assert_eq!(
            embed_rest_for(&GeminiError::Busy(429)),
            Some(Duration::from_secs(70))
        );
        assert_eq!(
            embed_rest_for(&GeminiError::TimedOut),
            Some(Duration::from_secs(120))
        );
    }

    #[tokio::test]
    async fn the_last_failure_is_returned() {
        let base = fake(vec![("a", 503, 0), ("b", 429, 0)]).await;
        let client = GeminiClient::new(base, "k");
        assert_eq!(
            client
                .generate_first(
                    "draft",
                    &chain(&["a", "b"]),
                    Duration::from_secs(2),
                    |_| json!({})
                )
                .await,
            Err(GeminiError::Busy(429))
        );
    }

    #[tokio::test]
    async fn a_slow_answer_times_out() {
        let base = fake(vec![("slow", 200, 5_000)]).await;
        let client = GeminiClient::new(base, "k");
        assert_eq!(
            client
                .generate("slow", &json!({}), Duration::from_millis(300))
                .await,
            Err(GeminiError::TimedOut)
        );
    }

    #[test]
    fn embed_requests_and_replies() {
        let inputs = [
            EmbedInput {
                text: "title: SWE | text: Go".into(),
                task: None,
            },
            EmbedInput {
                text: "x".into(),
                task: Some("RETRIEVAL_QUERY"),
            },
        ];
        let body = embed_body("gemini-embedding-2", &inputs, 3);
        assert_eq!(body["requests"][0]["model"], "models/gemini-embedding-2");
        assert_eq!(
            body["requests"][0]["content"]["parts"][0]["text"],
            "title: SWE | text: Go"
        );
        assert_eq!(body["requests"][0]["outputDimensionality"], 3);
        assert!(body["requests"][0].get("taskType").is_none());
        assert_eq!(body["requests"][1]["taskType"], "RETRIEVAL_QUERY");

        let reply =
            json!({ "embeddings": [{ "values": [3.0, 4.0, 0.0] }, { "values": [0.0, 0.0, 2.0] }] });
        let v = parse_embeddings(&reply, 2, 3).unwrap();
        assert!((v[0][0] - 0.6).abs() < 1e-6 && (v[1][2] - 1.0).abs() < 1e-6);
        // Wrong count, wrong size, or no numbers: refused.
        assert_eq!(
            parse_embeddings(&reply, 3, 3),
            Err(GeminiError::BadResponse)
        );
        assert_eq!(
            parse_embeddings(&reply, 2, 4),
            Err(GeminiError::BadResponse)
        );
        assert_eq!(
            parse_embeddings(&json!({ "embeddings": [{ "values": ["a"] }] }), 1, 1),
            Err(GeminiError::BadResponse)
        );
        assert_eq!(
            parse_embeddings(&json!({}), 1, 1),
            Err(GeminiError::BadResponse)
        );
    }

    #[tokio::test]
    async fn an_embed_that_fails_rests_the_model() {
        let (base, asked) = fake_logged(vec![("emb", 429, 0)]).await;
        let client = GeminiClient::new(base, "k");
        let one = [EmbedInput {
            text: "x".into(),
            task: None,
        }];
        for _ in 0..2 {
            let got = client.embed("emb", &one, 3, Duration::from_secs(2)).await;
            assert_eq!(got, Err(GeminiError::Busy(429)));
        }
        // The second call didn't reach Google.
        assert_eq!(asked.lock().unwrap().len(), 1);
        assert_eq!(
            client.embed("emb", &[], 3, Duration::from_secs(2)).await,
            Ok(Vec::new())
        );
    }

    #[test]
    fn live_messages_are_built_and_read() {
        let c = GeminiClient::new(DEFAULT_BASE, "k1");
        assert!(
            c.live_url()
                .starts_with("wss://generativelanguage.googleapis.com/ws/")
        );
        let s = live_setup("gemini-4-live", "rules", &serde_json::json!([]));
        assert_eq!(s["setup"]["model"], "models/gemini-4-live");
        assert_eq!(
            live_frame("AAA")["realtimeInput"]["video"]["mimeType"],
            "image/jpeg"
        );
        assert_eq!(
            live_event(r#"{"setupComplete":{}}"#, "f"),
            LiveEvent::SetupComplete
        );
        assert_eq!(
            live_event(
                r#"{"toolCall":{"functionCalls":[{"id":"1","name":"f","args":{"type":"give_up"}}]}}"#,
                "f"
            ),
            LiveEvent::Call(serde_json::json!({"type":"give_up"}))
        );
        assert_eq!(
            live_event(r#"{"toolCall":{"functionCalls":[{"name":"other"}]}}"#, "f"),
            LiveEvent::Other
        );
        assert_eq!(
            live_event(r#"{"serverContent":{"turnComplete":true}}"#, "f"),
            LiveEvent::TurnComplete
        );
        assert_eq!(
            live_event(r#"{"goAway":{"timeLeft":"1s"}}"#, "f"),
            LiveEvent::GoAway
        );
        assert_eq!(live_closed(Some(1011)), GeminiError::Busy(429));
    }

    #[test]
    fn debug_hides_the_key() {
        let c = GeminiClient::new(DEFAULT_BASE, "secret-key-123");
        assert!(!format!("{c:?}").contains("secret-key-123"));
    }
}
