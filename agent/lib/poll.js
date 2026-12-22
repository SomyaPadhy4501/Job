// When the background runner next looks at the queue. Pure: the clock and the
// dice come in as arguments (test/agent-poll.test.mjs).
//
// Every look reaches the board's database, and the free database stays awake
// for five minutes after each one. So an idle runner asks at the board's
// shared moments (`pollAfterSec` with each queue read: the next slot, every
// AGENT_POLL_SLOT_MINUTES on the server, an hour by default). Every user's
// runner asks at the same moments, and one wake of the database serves them
// all. While something is on the move it looks every `busyIntervalMs`:
// auto-apply jobs under way, or an application that started waiting for your
// approval or answer less than `approvalWatchMs` ago (the Telegram ping brings
// you, and what you approve is sent at once). A board that sends no slot, or
// `followBoardSlots: false`: every `watchIntervalMs`, as before.
// `quietHours` ("00:00-07:00", in `timeZone` or this computer's zone) skips
// idle looks.

const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;
// Runners spread over a few seconds instead of arriving in the same one.
export const JITTER_MS = 20_000;
// The longest an idle runner sleeps, whatever it was told.
export const MAX_IDLE_MS = 3 * 60 * MINUTE;

// "00:00-07:00" -> { from: 0, to: 420 } (minutes after midnight); null when
// empty, unreadable or a zero-length span.
export function parseQuietHours(text) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*[-\u2013]\s*(\d{1,2}):(\d{2})\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  const [h1, m1, h2, m2] = m.slice(1).map(Number);
  if (h1 > 23 || h2 > 24 || m1 > 59 || m2 > 59 || (h2 === 24 && m2 > 0)) return null;
  const from = h1 * 60 + m1;
  const to = (h2 * 60 + m2) % DAY_MINUTES;
  return from === to ? null : { from, to };
}

// Minutes after midnight at `ms`, in `timeZone` ('' = this computer's).
export function minuteOfDay(ms, timeZone = '') {
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(new Date(ms));
  const part = (type) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return part('hour') * 60 + part('minute');
}

// How long from `ms` until the quiet hours it falls in are over; 0 outside
// them. (Time zones move in whole minutes, so the seconds are the same
// everywhere.)
export function quietLeft(ms, quiet, timeZone = '') {
  if (!quiet) return 0;
  const now = minuteOfDay(ms, timeZone);
  const inside = quiet.from < quiet.to ? now >= quiet.from && now < quiet.to : now >= quiet.from || now < quiet.to;
  if (!inside) return 0;
  const minutes = (quiet.to - now + DAY_MINUTES) % DAY_MINUTES || DAY_MINUTES;
  return minutes * MINUTE - (ms % MINUTE);
}

// Is the runner busy: auto-apply jobs moving in its browser, or one of its
// applications waiting for you since less than `watchMs`?
export function isBusy({ items = [], autoApply = {} } = {}, now, watchMs) {
  if (Number(autoApply.moving) > 0) return true;
  return items.some((i) => ['prepared', 'needs_you'].includes(i.status) && now - Date.parse(i.updatedAt) < watchMs);
}

// { delayMs, why } until the next look. `hint` is what the board said with
// the last queue read: { pollAfterSec, at } (at: when it was read, on this
// computer's clock: the delay counts from then, so a clock that's off
// doesn't move the runner off the slot). why: busy | slot | interval | quiet.
export function nextPoll({ now, busy, hint, config, random = Math.random }) {
  const busyMs = Math.max(1000, Math.min(config.watchIntervalMs, config.busyIntervalMs));
  if (busy) return { delayMs: busyMs, why: 'busy' };
  const after = Number(hint?.pollAfterSec);
  let delayMs;
  let why;
  if (config.followBoardSlots !== false && hint && Number.isFinite(after) && after >= 0) {
    const elapsed = Math.max(0, now - (Number.isFinite(hint.at) ? hint.at : now));
    delayMs = after * 1000 - elapsed + Math.floor(random() * JITTER_MS);
    why = 'slot';
  } else {
    delayMs = config.watchIntervalMs;
    why = 'interval';
  }
  delayMs = Math.min(Math.max(delayMs, busyMs), config.maxIdleMs || MAX_IDLE_MS);
  const left = quietLeft(now + delayMs, parseQuietHours(config.quietHours), config.timeZone || '');
  if (left > 0) return { delayMs: delayMs + left + Math.floor(random() * JITTER_MS), why: 'quiet' };
  return { delayMs, why };
}

// `--window <minutes>` (a platform that starts the runner on a schedule):
// stop once a pass found nothing to do and nothing is on the move, or when
// the window is up. A pass that worked is followed by another (its jobs come
// back as waiting for approval, which the runner then watches).
export function windowDone({ now, deadline, busy, worked }) {
  return now >= deadline || (!busy && !worked);
}
