// When the apply agent's runner looks at the queue (agent/lib/poll.js): idle
// runners ask at the board's shared times, busy ones every 30 s, never in
// quiet hours, and a scheduled run (--window) stops when nothing moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JITTER_MS, MAX_IDLE_MS, isBusy, minuteOfDay, nextPoll, parseQuietHours, quietLeft, windowDone } from '../agent/lib/poll.js';

const MINUTE = 60_000;
const config = {
  watchIntervalMs: 120_000,
  busyIntervalMs: 30_000,
  approvalWatchMs: 10 * MINUTE,
  followBoardSlots: true,
  quietHours: '',
  timeZone: 'UTC',
};
const at = (iso) => Date.parse(iso);
const noJitter = () => 0;

test('quiet hours are read as minutes after midnight, wrapping past it', () => {
  assert.deepEqual(parseQuietHours('00:00-07:00'), { from: 0, to: 420 });
  assert.deepEqual(parseQuietHours(' 23:30 – 6:15 '), { from: 1410, to: 375 });
  assert.deepEqual(parseQuietHours('22:00-24:00'), { from: 1320, to: 0 });
  for (const bad of ['', null, undefined, '7-9', '25:00-07:00', '07:60-08:00', '24:30-01:00', 'night']) {
    assert.equal(parseQuietHours(bad), null, String(bad));
  }
  assert.equal(parseQuietHours('07:00-07:00'), null, 'no span');
});

test('the local minute follows the time zone it is given', () => {
  const t = at('2026-12-21T05:30:15Z');
  assert.equal(minuteOfDay(t, 'UTC'), 5 * 60 + 30);
  assert.equal(minuteOfDay(t, 'America/New_York'), 0 * 60 + 30, 'UTC-5 in December');
  assert.equal(minuteOfDay(t, 'Europe/Berlin'), 6 * 60 + 30, 'UTC+1 in December');
});

test('how long until quiet hours are over, also across midnight', () => {
  const night = parseQuietHours('23:00-07:00');
  assert.equal(quietLeft(at('2026-12-21T12:00:00Z'), night, 'UTC'), 0, 'midday is not quiet');
  assert.equal(quietLeft(at('2026-12-21T23:30:00Z'), night, 'UTC'), 7.5 * 60 * MINUTE);
  assert.equal(quietLeft(at('2026-12-21T06:59:30Z'), night, 'UTC'), 30_000, 'seconds count');
  assert.equal(quietLeft(at('2026-12-21T07:00:00Z'), night, 'UTC'), 0, 'over at 07:00');
  assert.equal(quietLeft(at('2026-12-21T03:00:00Z'), null, 'UTC'), 0, 'none set');
});

test('busy means auto-apply moving or an application waiting for you since less than the watch', () => {
  const now = at('2026-12-21T12:00:00Z');
  const item = (status, minutesAgo) => ({ status, updatedAt: new Date(now - minutesAgo * MINUTE).toISOString() });
  assert.equal(isBusy({ items: [], autoApply: { moving: 1 } }, now, 10 * MINUTE), true);
  assert.equal(isBusy({ items: [item('prepared', 3)] }, now, 10 * MINUTE), true);
  assert.equal(isBusy({ items: [item('needs_you', 9)] }, now, 10 * MINUTE), true);
  assert.equal(isBusy({ items: [item('prepared', 11)] }, now, 10 * MINUTE), false, 'past the watch');
  assert.equal(isBusy({ items: [item('queued', 0), item('approved', 0)] }, now, 10 * MINUTE), false, 'its own work, not waiting on you');
  assert.equal(isBusy({}, now, 10 * MINUTE), false);
});

test('a busy runner looks every 30 s', () => {
  const now = at('2026-12-21T12:00:00Z');
  const hint = { pollAfterSec: 3000, at: now };
  assert.deepEqual(nextPoll({ now, busy: true, hint, config, random: noJitter }), { delayMs: 30_000, why: 'busy' });
  assert.equal(nextPoll({ now, busy: true, hint, config: { ...config, busyIntervalMs: 200_000 } }).delayMs, 120_000, 'never slower than idle');
});

test('an idle runner waits for the board’s shared time, counted from when the board said it', () => {
  const now = at('2026-12-21T12:00:00Z');
  const fresh = nextPoll({ now, busy: false, hint: { pollAfterSec: 1800, at: now }, config, random: noJitter });
  assert.deepEqual(fresh, { delayMs: 1800_000, why: 'slot' });
  // The answer came a minute ago (a long pass): a minute less to wait.
  const later = nextPoll({ now, busy: false, hint: { pollAfterSec: 1800, at: now - MINUTE }, config, random: noJitter });
  assert.equal(later.delayMs, 1740_000);
  // A few seconds of spread, so runners don't arrive in the same second.
  const spread = nextPoll({ now, busy: false, hint: { pollAfterSec: 1800, at: now }, config, random: () => 0.5 });
  assert.equal(spread.delayMs, 1800_000 + JITTER_MS / 2);
  // Never sooner than a busy look, never longer than the cap.
  assert.equal(nextPoll({ now, busy: false, hint: { pollAfterSec: 0, at: now - 5 * MINUTE }, config, random: noJitter }).delayMs, 30_000);
  assert.equal(nextPoll({ now, busy: false, hint: { pollAfterSec: 86_400, at: now }, config, random: noJitter }).delayMs, MAX_IDLE_MS);
  assert.equal(nextPoll({ now, busy: false, hint: { pollAfterSec: 86_400, at: now }, config: { ...config, maxIdleMs: 5 * MINUTE }, random: noJitter }).delayMs, 5 * MINUTE);
});

test('a board without shared times, or followBoardSlots off, keeps the old interval', () => {
  const now = at('2026-12-21T12:00:00Z');
  assert.deepEqual(nextPoll({ now, busy: false, hint: null, config, random: noJitter }), { delayMs: 120_000, why: 'interval' });
  assert.deepEqual(nextPoll({ now, busy: false, hint: { pollAfterSec: undefined, at: now }, config, random: noJitter }), { delayMs: 120_000, why: 'interval' });
  assert.deepEqual(
    nextPoll({ now, busy: false, hint: { pollAfterSec: 1800, at: now }, config: { ...config, followBoardSlots: false }, random: noJitter }),
    { delayMs: 120_000, why: 'interval' }
  );
});

test('quiet hours push an idle look to their end; busy work carries on', () => {
  const quiet = { ...config, quietHours: '00:00-07:00' };
  // 23:30, next slot at 00:00: inside quiet hours, so 07:00 instead.
  const now = at('2026-12-21T23:30:00Z');
  const next = nextPoll({ now, busy: false, hint: { pollAfterSec: 1800, at: now }, config: quiet, random: noJitter });
  assert.equal(next.why, 'quiet');
  assert.equal(now + next.delayMs, at('2026-12-22T07:00:00Z'));
  // Busy in quiet hours: still every 30 s.
  assert.equal(nextPoll({ now: at('2026-12-22T03:00:00Z'), busy: true, hint: null, config: quiet }).why, 'busy');
  // Outside them: the slot as usual.
  const day = at('2026-12-22T09:10:00Z');
  assert.equal(nextPoll({ now: day, busy: false, hint: { pollAfterSec: 3000, at: day }, config: quiet, random: noJitter }).why, 'slot');
});

test('a scheduled run stops when nothing moves or its window is up', () => {
  const now = at('2026-12-21T12:00:00Z');
  const deadline = now + 15 * MINUTE;
  assert.equal(windowDone({ now, deadline, busy: false, worked: 0 }), true, 'nothing to do');
  assert.equal(windowDone({ now, deadline, busy: false, worked: 2 }), false, 'it just worked: watch what it filled');
  assert.equal(windowDone({ now, deadline, busy: true, worked: 0 }), false, 'waiting for an approval');
  assert.equal(windowDone({ now: deadline, deadline, busy: true, worked: 0 }), true, 'out of time');
});

test('the runner follows the poll plan: a pass that worked is watched, --window stops in time', () => {
  const src = readFileSync(new URL('../agent/run.js', import.meta.url), 'utf8');
  assert.match(src, /busy: busy \|\| worked > 0/, 'what a pass set going is watched');
  assert.match(src, /windowDone\(\{ now: Date\.now\(\), deadline, busy, worked \}\)/);
  assert.match(src, /hint = Number\.isFinite\(q\.pollAfterSec\)/, 'the board’s shared time is kept');
  assert.match(src, /hint = null;\s*const q = await portal\.queue\(\);/, 'a board that didn’t answer: the old interval, not a 30 s retry');
  assert.doesNotMatch(src, /RECENT_MS/, 'the old half-hour watch is gone');
});
