// What the Queue and Auto-apply pages say about the apply agent, from the
// queue read's `agent: { seenAt, nextPollAt, slotMinutes }`
// (crates/api/src/queue.rs `list`). Pure: the clock and the formatting come in
// as arguments (test/web-agent-status.test.mjs).
//
// An idle agent asks for its queue at the board's shared times (every
// `slotMinutes`), so it counts as on until a slot and a margin have gone by
// without it. The server marks its key used at most every five minutes.

const MINUTE = 60_000;
// A slot's spread, the five-minute marking and a job under way at the slot.
const MARGIN_MS = 10 * MINUTE;
// Seen this recently: it may be working, so no "next check" is promised.
const RECENT_MS = 6 * MINUTE;

// { state: never | recent | on | off, seenAt?, nextAt?, version? }
export function agentStatus(agent, now = Date.now()) {
  const seenAt = Date.parse(agent?.seenAt ?? '');
  if (!Number.isFinite(seenAt)) return { state: 'never' };
  const version = typeof agent?.version === 'string' && agent.version ? agent.version : null;
  const slotMs = Math.max(1, Number(agent.slotMinutes) || 60) * MINUTE;
  if (now - seenAt > slotMs + MARGIN_MS) return { state: 'off', seenAt, ...(version ? { version } : {}) };
  if (now - seenAt < RECENT_MS) return { state: 'recent', seenAt, ...(version ? { version } : {}) };
  const nextAt = Date.parse(agent.nextPollAt ?? '');
  return {
    state: 'on',
    seenAt,
    nextAt: Number.isFinite(nextAt) && nextAt > now ? nextAt : null,
    ...(version ? { version } : {}),
  };
}

function older(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const p = x[i] || 0;
    const q = y[i] || 0;
    if (p !== q) return p < q;
  }
  return false;
}

function versionNote(have, latest) {
  if (!have && !latest) return '';
  if (have && latest) {
    return older(have, latest)
      ? ` Running v${have} · latest v${latest} (updates automatically).`
      : ` Running v${have} (up to date).`;
  }
  if (have) return ` Running v${have}.`;
  return ` Latest v${latest}.`;
}

const clockOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayOf = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const sameDayOf = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

// The line for a status ('' when no agent was ever connected).
export function agentLine(status, { now = Date.now(), clock = clockOf, day = dayOf, sameDay = sameDayOf, latest = null } = {}) {
  const ver = versionNote(status.version, latest);
  switch (status.state) {
    case 'recent':
      return `Apply agent: on, checked a moment ago.${ver}`;
    case 'on':
      return `Apply agent: on, last checked ${clock(status.seenAt)}.${status.nextAt ? ` Next check about ${clock(status.nextAt)}.` : ''}${ver}`;
    case 'off': {
      const when = sameDay(status.seenAt, now) ? clock(status.seenAt) : `${day(status.seenAt)}, ${clock(status.seenAt)}`;
      return `Apply agent: not seen since ${when}. Its jobs wait until it’s back.${ver}`;
    }
    default:
      return '';
  }
}
