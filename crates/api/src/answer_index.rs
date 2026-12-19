//! Keeps the Pinecone answer index ([`accounts::pinecone`]) in step with the
//! answer bank, and asks it which saved questions mean the same as a form's.
//!
//! The index is a helper, never a source of truth: every call is best-effort,
//! a failure is logged (status only) and matching falls back to word overlap.
//! Without `PINECONE_INDEX_HOST`/`PINECONE_API_KEY` nothing here runs.
//!
//! In step: a saved answer is added at once, a deleted one removed. What the
//! index should hold is a fingerprint (sum of per-answer hashes) kept in
//! `usage_counters` (`user:<id>` / `answer_index` / `v1`, a period the daily
//! sweep never deletes). Before a search the stored sum is compared with the
//! bank's; if they differ (first use, a missed add, a failed delete) all the
//! user's questions are written again under a new mark and the rest deleted.
//!
//! Starter plan: 1M read units, 2M write units and 5M embedding tokens a
//! month. Every document written and every question searched counts against
//! `Config::answer_index_ops_per_day` (global, default 5,000, about 150,000
//! a month); past it, matching uses word overlap until tomorrow.

use std::time::Duration;

use uuid::Uuid;

use accounts::answers::context_free;
use accounts::pinecone::{Indexed, PineconeClient, fingerprint, item_sum, owner_tag};

use crate::AppState;
use crate::answers::AnswerView;
use crate::http::today;

const BUCKET: &str = "answer_index";
/// The fingerprint's period: not a date, so the daily sweep keeps it.
const FINGERPRINT_PERIOD: &str = "v1";
/// The mark on documents added one at a time (rebuilds use their own).
const ADDED: &str = "a";
const QUICK: Duration = Duration::from_secs(3);
const REBUILD: Duration = Duration::from_secs(8);

fn subject(user_id: Uuid) -> String {
    format!("user:{user_id}")
}

/// Takes `n` of today's operations; false (nothing taken) past the cap or
/// without a database.
async fn take(state: &AppState, n: usize) -> bool {
    let Ok(pool) = state.pool() else { return false };
    let n = i64::try_from(n).unwrap_or(i64::MAX);
    let cap = state.config.answer_index_ops_per_day;
    let day = today();
    match db::get_counter(pool, "global", BUCKET, &day).await {
        Ok(used) if used + n <= cap => db::bump_counter(pool, "global", BUCKET, &day, n)
            .await
            .is_ok(),
        Ok(_) => false,
        Err(e) => {
            tracing::warn!("answer index: counter: {e}");
            false
        }
    }
}

async fn shift(state: &AppState, user_id: Uuid, by: i64) {
    if by == 0 {
        return;
    }
    if let Ok(pool) = state.pool()
        && let Err(e) =
            db::bump_counter(pool, &subject(user_id), BUCKET, FINGERPRINT_PERIOD, by).await
    {
        tracing::warn!("answer index: fingerprint: {e}");
    }
}

/// The saved answers the index holds: all but bare choices and follow-ups.
pub fn indexable(saved: &[AnswerView]) -> Vec<Indexed> {
    saved
        .iter()
        .filter(|a| !context_free(&a.question, &a.answer))
        .map(|a| Indexed {
            id: a.id,
            question: a.question.clone(),
        })
        .collect()
}

fn client(state: &AppState) -> Option<&PineconeClient> {
    state.answer_index.as_ref()
}

/// Newly saved answers (already validated, so none is a bare choice): added
/// to the index, and to its fingerprint once Pinecone took them.
pub async fn added(state: &AppState, user_id: Uuid, items: &[Indexed]) {
    let Some(index) = client(state) else { return };
    if items.is_empty() || !take(state, items.len()).await {
        return;
    }
    if index
        .upsert(&owner_tag(&user_id), ADDED, items, QUICK)
        .await
        .is_ok()
    {
        shift(state, user_id, fingerprint(items)).await;
    }
}

/// A deleted answer: removed from the index and its fingerprint. If Pinecone
/// refuses, the fingerprint stays off and the next search rebuilds.
pub async fn removed(state: &AppState, user_id: Uuid, item: &Indexed) {
    let Some(index) = client(state) else { return };
    if index.delete(&[item.id], QUICK).await.is_ok() {
        shift(state, user_id, -item_sum(&item.id, &item.question)).await;
    }
}

/// An account deleted: every vector of theirs goes.
pub async fn forget_user(state: &AppState, user_id: Uuid) {
    if let Some(index) = client(state) {
        let _ = index.forget(&owner_tag(&user_id), REBUILD).await;
    }
}

/// Makes the index hold exactly `items` for the user, rebuilding it when the
/// stored fingerprint differs. False when it couldn't (then don't search).
async fn in_step(
    state: &AppState,
    index: &PineconeClient,
    user_id: Uuid,
    items: &[Indexed],
) -> bool {
    let Ok(pool) = state.pool() else { return false };
    let stored = match db::get_counter(pool, &subject(user_id), BUCKET, FINGERPRINT_PERIOD).await {
        Ok(n) => n,
        Err(e) => {
            tracing::warn!("answer index: fingerprint: {e}");
            return false;
        }
    };
    let want = fingerprint(items);
    if stored == want {
        return true;
    }
    // Every document written plus one delete.
    if !take(state, items.len() + 1).await {
        return false;
    }
    // Write everything under this rebuild's mark first, then drop whatever
    // else is there. If that delete fails, the leftovers are answers since
    // deleted: their ids match nothing in the bank, so they're never used.
    let owner = owner_tag(&user_id);
    let gen_tag = format!("r{want:x}");
    if index
        .upsert(&owner, &gen_tag, items, REBUILD)
        .await
        .is_err()
    {
        return false;
    }
    let _ = index.forget_except(&owner, &gen_tag, QUICK).await;
    shift(state, user_id, want - stored).await;
    true
}

/// The saved answers (ids from `all`) whose questions the index finds
/// nearest to any of `questions`, best first, each once. Empty without the
/// index, past the day's cap, or on any failure.
pub async fn nearest(
    state: &AppState,
    user_id: Uuid,
    all: &[AnswerView],
    questions: &[String],
) -> Vec<Uuid> {
    let Some(index) = client(state) else {
        return Vec::new();
    };
    let items = indexable(all);
    if items.is_empty() || questions.is_empty() || !in_step(state, index, user_id, &items).await {
        return Vec::new();
    }
    let asked = questions.len().min(accounts::pinecone::MAX_QUERIES);
    if !take(state, asked).await {
        return Vec::new();
    }
    let Ok(lists) = index.search(&owner_tag(&user_id), questions, QUICK).await else {
        return Vec::new();
    };
    let mut hits: Vec<_> = lists.into_iter().flatten().collect();
    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut out: Vec<Uuid> = Vec::new();
    for hit in hits {
        if !out.contains(&hit.id) {
            out.push(hit.id);
        }
    }
    out
}
