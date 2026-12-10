import { useEffect, useMemo, useRef, useState } from 'react';
import { units } from '../latex/tailor.js';

// The tailoring engine's window: the choice of template and page fit, then
// the work as it happens: a preview of the resume whose bullets are read,
// rewritten, checked and squeezed onto a page, the agent's steps (its
// sub-agents included), and the keyword score moving from before to after.
// TailorPanel runs the work; this only shows it.

const TEMPLATE_KEY = 'tailor-template';
const FIT_KEY = 'tailor-fit';
const REMEMBER_KEY = 'tailor-remember';

const read = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key, value) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice is asked again next time.
  }
};

/** The remembered choice: { template: 'jake'|'own', fit: bool, remembered }. */
export function savedChoice() {
  const template = read(TEMPLATE_KEY) === 'own' ? 'own' : 'jake';
  const fit = read(FIT_KEY) !== '0';
  return { template, fit, remembered: read(REMEMBER_KEY) === '1' };
}

export function saveChoice({ template, fit, remember }) {
  write(TEMPLATE_KEY, template);
  write(FIT_KEY, fit ? '1' : '0');
  write(REMEMBER_KEY, remember ? '1' : null);
}

export function forgetChoice() {
  write(REMEMBER_KEY, null);
}

// ---------------------------------------------------------------------------

/** The resume's lists for the preview: [{ list, section, kind, items: [{
 * before, after, state: 'same'|'changed'|'dropped' }] }]. */
export function previewLists(base, tailored) {
  const group = (us) => {
    const m = new Map();
    for (const u of us) {
      if (!m.has(u.list)) m.set(u.list, []);
      m.get(u.list).push(u);
    }
    return [...m.values()];
  };
  const bl = group(units(base || ''));
  const tl = tailored ? group(units(tailored)) : null;
  const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  return bl.map((l, i) => ({
    list: l[0].list,
    section: l[0].section,
    kind: l[0].kind,
    items: l.map((u, k) => {
      if (!tl) return { before: u.text, after: u.text, state: 'same' };
      const t = tl[i]?.[k];
      if (!t) return { before: u.text, after: '', state: 'dropped' };
      return { before: u.text, after: t.text, state: norm(t.text) === norm(u.text) ? 'same' : 'changed' };
    }),
  }));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

// A bullet's text with the job's keywords marked.
function Marked({ text, keywords }) {
  const parts = useMemo(() => {
    const names = (keywords || []).filter((k) => k && k.length > 1).sort((a, b) => b.length - a.length);
    if (!names.length) return [text];
    const re = new RegExp(`(?<![A-Za-z0-9])(${names.map(escapeRe).join('|')})(?![A-Za-z0-9+#])`, 'gi');
    return String(text).split(re);
  }, [text, keywords]);
  return parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>));
}

function ScoreRing({ before, after, label }) {
  const target = after ?? before ?? 0;
  const [shown, setShown] = useState(before ?? 0);
  const from = useRef(before ?? 0);
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setShown(target);
      return undefined;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 1200);
      const eased = 1 - (1 - t) ** 3;
      setShown(Math.round(a + (target - a) * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
      else from.current = target;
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

function Step({ step }) {
  return (
    <li className={`engine-step is-${step.status}${step.agent ? ' is-agent' : ''}`}>
      <span className="engine-step-mark" aria-hidden="true">
        {step.status === 'done' ? '✓' : step.status === 'fail' ? '!' : step.status === 'skip' ? '–' : ''}
      </span>
      <div>
        <p className="engine-step-label">
          {step.agent && <span className="engine-agent-tag">sub-agent</span>}
          {step.label}
        </p>
        {step.detail && <p className="engine-step-detail">{step.detail}</p>}
      </div>
    </li>
  );
}

function Paper({ lists, phase, keywords, pages, title }) {
  const box = useRef(null);
  const changed = lists.some((l) => l.items.some((i) => i.state !== 'same'));
  // Scroll the page slowly while it's being read, so every part is seen.
  useEffect(() => {
    const el = box.current;
    if (!el || phase !== 'running' || changed) return undefined;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return undefined;
    let dir = 1;
    const t = setInterval(() => {
      if (el.scrollHeight <= el.clientHeight) return;
      el.scrollTop += dir * 2;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) dir = -1;
      else if (el.scrollTop <= 0) dir = 1;
    }, 40);
    return () => clearInterval(t);
  }, [phase, changed]);
  let delay = 0;
  return (
    <div className={`engine-paper-wrap${pages?.squeezing ? ' is-squeezing' : ''}`}>
      <div className={`engine-paper is-${phase}${changed ? ' is-rewritten' : ''}`} ref={box}>
        {phase === 'running' && !changed && <div className="engine-beam" aria-hidden="true" />}
        <div className="engine-paper-head">
          <span className="engine-paper-name" aria-hidden="true" />
          <span className="engine-paper-contact" aria-hidden="true" />
          {title && <p className="engine-paper-title">{title}</p>}
        </div>
        {lists.map((l, n) => (
          <div key={l.list} className="engine-list">
            {(n === 0 || lists[n - 1].section !== l.section) && <p className="engine-list-head">{l.kind === 'skills' ? 'Skills' : l.section}</p>}
            <ul>
              {l.items.map((item, k) => {
                const d = item.state === 'same' ? 0 : (delay += 0.12);
                return (
                  <li key={k} className={`engine-item is-${item.state}`} style={{ '--d': `${d}s`, '--i': k }}>
                    {item.state === 'changed' && <span className="engine-old">{item.before}</span>}
                    {item.state === 'dropped' ? (
                      <span className="engine-old">{item.before}</span>
                    ) : (
                      <span className="engine-new">
                        <Marked text={item.after} keywords={keywords} />
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {pages && pages.now != null && (
        <div className={`engine-pages${pages.now === 1 ? ' is-one' : ''}`} role="status">
          {pages.now === 1 ? '1 page' : `${pages.now} pages`}
          {pages.note ? ` · ${pages.note}` : ''}
        </div>
      )}
    </div>
  );
}

/**
 * `engine`: { phase: 'choose'|'running'|'done'|'error', steps, lists,
 * keywords, before, after, stackMap, stack, pages, model, message,
 * summary }. `choice`: { template, fit, remember }. `jakeNote`: why Jake's
 * template may not apply.
 */
export default function TailorEngine({ engine, job, modeLabel, choice, onChoice, onStart, onClose, onHide }) {
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current?.focus();
  }, [engine.phase]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') (engine.phase === 'running' ? onHide : onClose)?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [engine.phase, onClose, onHide]);

  const title = `${job.company}: ${job.title}`;
  return (
    <div className="engine-backdrop" onMouseDown={(e) => e.target === e.currentTarget && engine.phase !== 'running' && onClose?.()}>
      <div className="engine" role="dialog" aria-modal="true" aria-label={`Tailoring for ${title}`} tabIndex={-1} ref={dialog}>
        <header className="engine-top">
          <div>
            <p className="engine-kicker">Tailor engine · {modeLabel}</p>
            <h3>{title}</h3>
          </div>
          {engine.phase === 'running' ? (
            <button className="btn btn-small btn-ghost" onClick={onHide}>Hide (keeps working)</button>
          ) : (
            <button className="btn btn-small btn-ghost" onClick={onClose} aria-label="Close">Close</button>
          )}
        </header>

        {engine.phase === 'choose' ? (
          <div className="engine-choose">
            <fieldset>
              <legend>Which LaTeX should the agent tailor?</legend>
              <label className={`engine-option${choice.template === 'jake' ? ' is-on' : ''}`}>
                <input type="radio" name="tpl" checked={choice.template === 'jake'} onChange={() => onChoice({ ...choice, template: 'jake' })} />
                <span>
                  <strong>Jake’s Resume template</strong> (default)
                  <small>The one-page template recruiters know. Your content moves into it word for word; if it can’t be read for sure, your own LaTeX is used.</small>
                </span>
              </label>
              <label className={`engine-option${choice.template === 'own' ? ' is-on' : ''}`}>
                <input type="radio" name="tpl" checked={choice.template === 'own'} onChange={() => onChoice({ ...choice, template: 'own' })} />
                <span>
                  <strong>My resume’s own LaTeX</strong>
                  <small>Your layout as it is; only bullet and skills text change.</small>
                </span>
              </label>
            </fieldset>
            <fieldset>
              <legend>Length</legend>
              <label className={`engine-option${choice.fit ? ' is-on' : ''}`}>
                <input type="radio" name="fit" checked={choice.fit} onChange={() => onChoice({ ...choice, fit: true })} />
                <span>
                  <strong>Fit to one page</strong>
                  <small>The agent makes it fit: tighter layout, then shorter bullets, then drops the bullets least relevant to this job.</small>
                </span>
              </label>
              <label className={`engine-option${!choice.fit ? ' is-on' : ''}`}>
                <input type="radio" name="fit" checked={!choice.fit} onChange={() => onChoice({ ...choice, fit: false })} />
                <span>
                  <strong>Let it run over</strong>
                  <small>Nothing is cut; the PDF may be longer than a page.</small>
                </span>
              </label>
            </fieldset>
            <label className="engine-remember">
              <input type="checkbox" checked={choice.remember} onChange={(e) => onChoice({ ...choice, remember: e.target.checked })} />
              Always use these choices (change them later under the Tailor button)
            </label>
            <div className="row-actions">
              <button className="btn" onClick={onStart}>Start tailoring</button>
              <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="engine-body">
            <Paper lists={engine.lists} phase={engine.phase} keywords={engine.keywords} pages={engine.pages} title={title} />
            <div className="engine-side">
              <div className="engine-scores">
                <ScoreRing before={engine.before} after={engine.after} label={engine.after != null ? 'job keywords after' : 'job keywords now'} />
                {engine.model && <p className="engine-model small">Writer: {engine.model}</p>}
              </div>
              <ol className="engine-steps">
                {engine.steps.map((s) => (
                  <Step key={s.key} step={s} />
                ))}
              </ol>
              {engine.stackMap?.length > 0 && (
                <div className="engine-stackmap">
                  <p className="small"><strong>Stack moved to {job.company}’s</strong></p>
                  <ul>
                    {engine.stackMap.map((m) => (
                      <li key={m.from} title={m.why}>
                        <span>{m.from}</span> <span aria-hidden="true">→</span> <strong>{m.to}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {engine.phase === 'error' && <p className="error">{engine.message}</p>}
              {engine.phase === 'done' && (
                <div className="engine-done">
                  {engine.summary && <p className="small">{engine.summary}</p>}
                  <button className="btn" onClick={onClose}>See the tailored resume</button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
