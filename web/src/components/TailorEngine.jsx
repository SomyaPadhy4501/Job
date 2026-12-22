import { useEffect, useRef, useState } from 'react';
import { FORMAT_KEYS } from '../latex/formats.js';

// The tailoring engine's progress, inside the tailor panel (no window): the
// steps as a row (the sub-agents included), what the current one is doing
// and for how long, and the keyword score moving from before to after. The
// changes themselves land in the LaTeX editor beside it, marked as they come
// (pages/LatexEditor.jsx). TailorPanel runs the work; this only shows it.

const TEMPLATE_KEY = 'tailor-template';
const FIT_KEY = 'tailor-fit';

const read = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
};

/** The last choice: { template: a format key ('jake', 'modern', ...) or
 * 'own', fit: bool }. */
export function savedChoice() {
  const t = read(TEMPLATE_KEY);
  const template = t === 'own' || FORMAT_KEYS.includes(t) ? t : 'jake';
  return { template, fit: read(FIT_KEY) !== '0' };
}

export function saveChoice({ template, fit }) {
  write(TEMPLATE_KEY, template);
  write(FIT_KEY, fit ? '1' : '0');
}

/** " · 12 s" once something has taken a few seconds; ticks while shown. */
export function Elapsed({ since }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  const s = since ? Math.floor((now - since) / 1000) : 0;
  if (s < 3) return null;
  return <span className="engine-elapsed">{s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`}</span>;
}

function ScoreRing({ before, after, label }) {
  const target = after ?? before ?? 0;
  const [shown, setShown] = useState(before ?? 0);
  const from = useRef(before ?? 0);
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      from.current = target;
      setShown(target);
      return undefined;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    // The score moves with each change; a new target starts from where it is.
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 1200);
      const eased = 1 - (1 - t) ** 3;
      const v = Math.round(a + (target - a) * eased);
      from.current = v;
      setShown(v);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  const r = 34;
  const c = 2 * Math.PI * r;
  const gain = after != null && before != null ? after - before : null;
  return (
    <div className="engine-score" aria-label={`${label}: ${shown}%`}>
      <svg viewBox="0 0 80 80" aria-hidden="true">
        <circle className="engine-score-track" cx="40" cy="40" r={r} />
        {before != null && after != null && (
          <circle className="engine-score-before" cx="40" cy="40" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - before / 100)} />
        )}
        <circle className="engine-score-fill" cx="40" cy="40" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - shown / 100)} />
      </svg>
      <div className="engine-score-text">
        <strong>{before == null && after == null ? '–' : `${shown}%`}</strong>
        <span>{label}</span>
        {gain != null && gain !== 0 && <em className={gain > 0 ? 'is-up' : 'is-down'}>{gain > 0 ? `+${gain}` : gain}</em>}
      </div>
    </div>
  );
}

const STEP_MARK = { done: '✓', fail: '!', skip: '–' };

/**
 * `engine`: { phase: 'running'|'done'|'error', steps: [{ key, label, short,
 * agent, status: 'wait'|'now'|'done'|'skip'|'fail', detail, at }], before,
 * after, stackMap, model, message, summary }.
 */
export default function TailorEngine({ engine, job, modeLabel }) {
  const now = engine.steps.find((s) => s.status === 'now');
  const last = [...engine.steps].reverse().find((s) => s.status !== 'wait');
  const shown = now || last;
  return (
    <section className={`engine-strip is-${engine.phase}`} aria-label={`Tailoring for ${job.company}, ${modeLabel}`}>
      <ScoreRing before={engine.before} after={engine.after} label={engine.after != null ? 'job keywords after' : 'job keywords now'} />
      <div className="engine-strip-main">
        <ol className="engine-steps">
          {engine.steps.map((s) => (
            <li key={s.key} className={`engine-step is-${s.status}${s.agent ? ' is-agent' : ''}`} title={s.detail ? `${s.label}: ${s.detail}` : s.label}>
              <span className="engine-step-mark" aria-hidden="true">
                {STEP_MARK[s.status] || ''}
              </span>
              <span className="engine-step-label">{s.short}</span>
              <span className="sr-only">
                {` ${s.status === 'now' ? 'working' : s.status === 'wait' ? 'waiting' : s.status}`}
                {s.detail ? `: ${s.detail}` : ''}
              </span>
            </li>
          ))}
        </ol>
        {engine.phase === 'running' && shown && (
          <p className="engine-now" role="status">
            {shown.agent && <span className="engine-agent-tag">sub-agent</span>}
            <strong>{shown.label}</strong>
            {shown.detail ? <span>{shown.detail}</span> : null}
            {shown.status === 'now' && <Elapsed since={shown.at} />}
          </p>
        )}
        {engine.phase === 'done' && engine.summary && (
          <p className="engine-now" role="status">
            {engine.summary}
          </p>
        )}
        {engine.phase === 'error' && <p className="error small">{engine.message}</p>}
        {(engine.model || engine.stackMap?.length > 0) && (
          <div className="engine-meta small">
            {engine.model && <span className="muted">Writer: {engine.model}</span>}
            {engine.stackMap?.length > 0 && (
              <ul className="engine-stackmap" aria-label={`Stack moved to ${job.company}’s`}>
                {engine.stackMap.map((m) => (
                  <li key={m.from} title={m.why}>
                    <span>{m.from}</span> <span aria-hidden="true">→</span> <strong>{m.to}</strong>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
