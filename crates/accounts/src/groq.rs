//! Groq's OpenAI-compatible chat API, for drafting application answers with
//! an open model (Qwen by default). Tried before Gemini when `GROQ_API_KEY`
//! is set (`crates/api/src/drafts.rs`); any failure hands over to Gemini.
//!
//! Like [`crate::gemini`]: one server-side key, sent in the `Authorization`
//! header (never a URL), no redirects, and only statuses and token counts
//! logged, never prompts or answers. Errors use [`GeminiError`]'s kinds so
//! both providers are handled the same way.

use std::fmt;
use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde_json::Value;

use crate::gemini::GeminiError;

pub const DEFAULT_BASE: &str = "https://api.groq.com/openai/v1";
/// Qwen 3.8 27B on Groq: supports strict JSON schema output.
pub const DEFAULT_MODEL: &str = "qwen/qwen3.8-27b";
/// The strongest model we have on Groq, reserved for resume tailoring
/// (`crates/api/src/tailor.rs`): no other job (drafts, the match review, the
/// board check) may use it, so its free quota is all tailoring's.
/// `TAILOR_MODEL` replaces it.
pub const TAILOR_MODEL: &str = "openai/gpt-oss-120b";

/// GPT-OSS on Groq refuses `reasoning_format`; it takes `include_reasoning`
/// and `reasoning_effort` instead.
pub fn is_gpt_oss(model: &str) -> bool {
    model.to_ascii_lowercase().contains("gpt-oss")
}

#[derive(Clone)]
pub struct GroqClient {
    base: String,
    key: String,
    http: reqwest::Client,
}

impl fmt::Debug for GroqClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GroqClient")
            .field("base", &self.base)
            .field("key", &"<hidden>")
            .finish()
    }
}

/// A Groq model id (`qwen/qwen3.8-27b`, `openai/gpt-oss-120b`): nothing that
/// could break out of the JSON body or look like a path.
pub fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 100
        && !model.starts_with('/')
        && !model.contains("..")
        && model.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'_' | b'/')
        })
}

fn sent_error(e: reqwest::Error) -> GeminiError {
    if e.is_timeout() {
        GeminiError::TimedOut
    } else {
        GeminiError::Unavailable(e.without_url().to_string())
    }
}

impl GroqClient {
    pub fn new(base: impl Into<String>, key: impl Into<String>) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("a TLS client");
        Self {
            base: base.into().trim_end_matches('/').to_owned(),
            key: key.into(),
            http,
        }
    }

    /// Sends one chat completion (`body` already names the model) and
    /// returns the answer's text, its reasoning removed.
    pub async fn chat(&self, body: &Value, timeout: Duration) -> Result<String, GeminiError> {
        let model = body.get("model").and_then(Value::as_str).unwrap_or("?");
        let res = self
            .http
            .post(format!("{}/chat/completions", self.base))
            .timeout(timeout)
            .bearer_auth(&self.key)
            .json(body)
            .send()
            .await
            .map_err(sent_error)?;
        let status = res.status().as_u16();
        if status != 200 {
            // The error's type/code ("rate_limit_exceeded") only: its message
            // can quote the request.
            let code = res
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| {
                    let e = v.get("error")?;
                    e.get("code")
                        .or_else(|| e.get("type"))?
                        .as_str()
                        .map(short_code)
                })
                .unwrap_or_default();
            tracing::warn!("groq: {model}: HTTP {status} {code}");
            return Err(match status {
                429 | 503 | 504 => GeminiError::Busy(status),
                s if s >= 500 => GeminiError::Unavailable(format!("HTTP {s}")),
                s => GeminiError::Refused(s),
            });
        }
        let reply: Value = res.json().await.map_err(|e| {
            if e.is_timeout() {
                GeminiError::TimedOut
            } else {
                GeminiError::BadResponse
            }
        })?;
        if let Some(usage) = reply.get("usage") {
            let n = |k: &str| usage.get(k).and_then(Value::as_u64).unwrap_or(0);
            tracing::info!(
                "groq: {model}: ok, {} in, {} out",
                n("prompt_tokens"),
                n("completion_tokens")
            );
        }
        parse_reply(&reply)
    }
}

static THINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<think>.*?</think>").expect("think pattern"));

/// The answer's text from a chat completion: the first choice's content,
/// without any `<think>…</think>` reasoning a model printed inline.
pub fn parse_reply(reply: &Value) -> Result<String, GeminiError> {
    let choice = reply
        .pointer("/choices/0")
        .ok_or(GeminiError::BadResponse)?;
    match choice
        .get("finish_reason")
        .and_then(Value::as_str)
        .unwrap_or("stop")
    {
        "stop" => {}
        "length" => return Err(GeminiError::Truncated),
        "content_filter" => return Err(GeminiError::Blocked),
        _ => return Err(GeminiError::BadResponse),
    }
    let content = choice
        .pointer("/message/content")
        .and_then(Value::as_str)
        .ok_or(GeminiError::BadResponse)?;
    let text = THINK.replace_all(content, "");
    let text = text.trim();
    if text.is_empty() {
        return Err(GeminiError::BadResponse);
    }
    Ok(text.to_owned())
}

/// A machine code from Groq, cut and limited to safe characters.
fn short_code(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(40)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_content_without_reasoning() {
        let reply = json!({ "choices": [{
            "finish_reason": "stop",
            "message": { "content": "<think>plan the answer</think>\n{\"answers\":[]}" },
        }]});
        assert_eq!(parse_reply(&reply).unwrap(), "{\"answers\":[]}");
    }

    #[test]
    fn cut_off_filtered_and_empty_answers_are_errors() {
        let finished = |reason: &str, content: &str| {
            parse_reply(
                &json!({ "choices": [{ "finish_reason": reason, "message": { "content": content } }] }),
            )
        };
        assert_eq!(finished("length", "x"), Err(GeminiError::Truncated));
        assert_eq!(finished("content_filter", "x"), Err(GeminiError::Blocked));
        assert_eq!(
            finished("stop", "<think>only thoughts</think>"),
            Err(GeminiError::BadResponse)
        );
        assert_eq!(parse_reply(&json!({})), Err(GeminiError::BadResponse));
    }

    #[test]
    fn model_ids_stay_model_ids() {
        assert!(valid_model("qwen/qwen3.8-27b") && valid_model("openai/gpt-oss-120b"));
        assert!(
            !valid_model("")
                && !valid_model("/x")
                && !valid_model("a/../b")
                && !valid_model("Qwen")
        );
    }

    #[test]
    fn debug_hides_the_key() {
        let c = GroqClient::new(DEFAULT_BASE, "gsk_secret_123");
        assert!(!format!("{c:?}").contains("gsk_secret_123"));
    }
}
