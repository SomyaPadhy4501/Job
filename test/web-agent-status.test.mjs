// What the Queue and Auto-apply pages say about the apply agent
// (web/src/agent-status.js): on, when it checks next, or not seen since.
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentLine, agentStatus } from '../web/src/agent-status.js';

const MINUTE = 60_000;
const now = Date.parse('2026-12-21T12:30:00Z');
const iso = (ms) => new Date(ms).toISOString();
const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const day = (ms) => new Date(ms).toISOString().slice(5, 10);
// In UTC, so the test reads the same in every time zone.
const sameDay = (a, b) => day(a) === day(b);
const fmt = { now, clock, day, sameDay };

test('no agent ever connected: nothing is said', () => {
  assert.deepEqual(agentStatus(undefined, now), { state: 'never' });
  assert.deepEqual(agentStatus({ seenAt: null, slotMinutes: 60 }, now), { state: 'never' });
  assert.equal(agentLine(agentStatus(null, now), fmt), '');
});

test('seen a moment ago: on, without promising when it looks next (it may be working)', () => {
  const status = agentStatus({ seenAt: iso(now - 2 * MINUTE), nextPollAt: '2026-12-21T13:00:00Z', slotMinutes: 60 }, now);
  assert.equal(status.state, 'recent');
  assert.equal(agentLine(status, fmt), 'Apply agent: on, checked a moment ago.');
});

test('idle between shared times: on, with the last and the next check', () => {
  const status = agentStatus({ seenAt: '2026-12-21T12:00:12Z', nextPollAt: '2026-12-21T13:00:00Z', slotMinutes: 60 }, now);
  assert.equal(status.state, 'on');
  assert.equal(agentLine(status, fmt), 'Apply agent: on, last checked 12:00. Next check about 13:00.');
  // A next time already gone (an old page) isn't promised.
  const stale = agentStatus({ seenAt: '2026-12-21T12:00:12Z', nextPollAt: '2026-12-21T12:00:00Z', slotMinutes: 60 }, now);
  assert.equal(agentLine(stale, fmt), 'Apply agent: on, last checked 12:00.');
});

test('a whole slot and a margin without it: not seen since, and its jobs wait', () => {
  const late = agentStatus({ seenAt: '2026-12-21T11:15:00Z', nextPollAt: '2026-12-21T13:00:00Z', slotMinutes: 60 }, now);
  assert.equal(late.state, 'off');
  assert.equal(agentLine(late, fmt), 'Apply agent: not seen since 11:15. Its jobs wait until it’s back.');
  // Within the slot and its margin it still counts as on.
  assert.equal(agentStatus({ seenAt: '2026-12-21T11:25:00Z', slotMinutes: 60 }, now).state, 'on');
  // Another day: the date too.
  const old = agentStatus({ seenAt: '2026-12-19T09:05:00Z', slotMinutes: 60 }, now);
  assert.equal(agentLine(old, fmt), 'Apply agent: not seen since 12-19, 09:05. Its jobs wait until it’s back.');
});

test('a shorter slot on the server means an agent counts as gone sooner', () => {
  const seen = { seenAt: iso(now - 25 * MINUTE), nextPollAt: iso(now + 5 * MINUTE) };
  assert.equal(agentStatus({ ...seen, slotMinutes: 60 }, now).state, 'on');
  assert.equal(agentStatus({ ...seen, slotMinutes: 10 }, now).state, 'off');
  assert.equal(agentStatus({ ...seen, slotMinutes: 'x' }, now).state, 'on', 'unreadable: an hour');
});

test('version info shows running and latest versions when available', () => {
  const recent = agentStatus({ seenAt: iso(now - 2 * MINUTE), slotMinutes: 60, version: '1.9.10' }, now);
  assert.equal(agentLine(recent, { ...fmt, latest: '1.9.10' }), 'Apply agent: on, checked a moment ago. Running v1.9.10 (up to date).');
  const old = agentStatus({ seenAt: iso(now - 2 * MINUTE), slotMinutes: 60, version: '1.9.9' }, now);
  assert.equal(
    agentLine(old, { ...fmt, latest: '1.9.10' }),
    'Apply agent: on, checked a moment ago. Running v1.9.9 · latest v1.9.10 (updates automatically).'
  );
  const unknown = agentStatus({ seenAt: iso(now - 2 * MINUTE), slotMinutes: 60 }, now);
  assert.equal(agentLine(unknown, { ...fmt, latest: '1.9.10' }), 'Apply agent: on, checked a moment ago. Latest v1.9.10.');
});
