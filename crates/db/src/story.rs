//! "Your story" (`migrations/014_user_stories.sql`): the documents a user
//! writes about themselves for AI drafts. Stored encrypted; only the date it
//! was saved is in the clear.

use sqlx::FromRow;
use sqlx::postgres::PgExecutor;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Result;

#[derive(Debug, Clone, FromRow)]
pub struct UserStory {
    pub user_id: Uuid,
    /// Encrypted: `{user, soul, stories, notes}`.
    pub story_data: Vec<u8>,
    pub updated_at: OffsetDateTime,
}

pub async fn story(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<Option<UserStory>> {
    Ok(sqlx::query_as(
        "SELECT user_id, story_data, updated_at FROM user_stories WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?)
}

/// Saves the story, replacing any earlier one. Returns the saved row.
pub async fn put_story(
    db: impl PgExecutor<'_>,
    user_id: Uuid,
    story_data: &[u8],
) -> Result<UserStory> {
    Ok(sqlx::query_as(
        "INSERT INTO user_stories (user_id, story_data) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET story_data = EXCLUDED.story_data, updated_at = now()
         RETURNING user_id, story_data, updated_at",
    )
    .bind(user_id)
    .bind(story_data)
    .fetch_one(db)
    .await?)
}

/// Removes the story. Returns whether there was one.
pub async fn delete_story(db: impl PgExecutor<'_>, user_id: Uuid) -> Result<bool> {
    Ok(sqlx::query("DELETE FROM user_stories WHERE user_id = $1")
        .bind(user_id)
        .execute(db)
        .await?
        .rows_affected()
        > 0)
}
