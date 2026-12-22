'use strict';

// Repost tracking, shared by the Postgres and SQLite stores (migration 012).
//
// job_history keeps one row per role (the jobs dedupe_key) for 120 days after
// it was last seen, so a role deleted as closed or aged out is still known
// when it comes back. Each upsert of a job also upserts its history row and
// counts a repost when
//   - the role comes back as a new row after being gone for a day or more
//     (closed or deleted, then listed again), or
//   - the posting is dated within the last 3 days while the board has known
//     the role for over a week and its last date was over a week old (the
//     employer re-dated it to look new).
// A changed link alone is not counted: some sources rotate links run to run.
// Workday's "Posted 30+ Days Ago" moves a day forward every day but never
// claims to be recent, so it doesn't trip the second rule.
//
// Times are ISO strings from toISOString(), so they compare as text in both
// databases.

const HISTORY_DAYS = 120;
const DAY = 86_400_000;

// The bound values the history upsert compares against, as of `now`.
function windows(now = Date.now()) {
  const iso = (ms) => new Date(ms).toISOString();
  return { now: iso(now), dayAgo: iso(now - DAY), recent: iso(now - 3 * DAY), weekAgo: iso(now - 7 * DAY) };
}

function historyCutoff(now = Date.now()) {
  return new Date(now - HISTORY_DAYS * DAY).toISOString();
}

// Whether an undated posting is past retention by the role's first sighting
// (job_history), not its row's: a still-listed undated role deleted at the end
// of the window would otherwise be stored again as new on the next collect.
function pastRetention(firstSeen, days, now = Date.now()) {
  if (!firstSeen || !days || days <= 0) return false;
  return new Date(firstSeen).getTime() < now - days * DAY;
}

module.exports = { windows, historyCutoff, pastRetention, HISTORY_DAYS };
