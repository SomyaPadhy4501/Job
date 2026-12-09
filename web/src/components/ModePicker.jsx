import { useEffect, useId, useRef, useState } from 'react';
import { MODES } from '../latex/tailor.js';

// A dropdown of modes (Honest, Aggressive, ...). Each one has an ⓘ: hovering
// it (or moving to the option with the keyboard) says what the mode does.

// Tips open toward the side of the screen with room for them.
const TIP_ROOM = 300;

/** An ⓘ that shows `text` on hover or keyboard focus. */
export function InfoTip({ text, label, focusable = true, id }) {
  const [start, setStart] = useState(false);
  const place = (e) => setStart(e.currentTarget.getBoundingClientRect().left < TIP_ROOM);
  return (
    <span
      className={`info-tip${start ? ' tip-start' : ''}`}
      tabIndex={focusable ? 0 : undefined}
      aria-label={focusable ? label : undefined}
      aria-hidden={focusable ? undefined : true}
      onPointerEnter={place}
      onFocus={place}
    >
      <span className="info-tip-i" aria-hidden="true">i</span>
      <span className="info-tip-text" role="tooltip" id={id}>
        {text}
      </span>
    </span>
  );
}

export const TAILOR_OPTIONS = Object.entries(MODES).map(([key, m]) => ({ key, label: m.label, tip: m.tip }));

// The board remembers the last mode picked for "Tailor resume".
const KEY = 'tailor-mode';
export function useTailorMode() {
  const [mode, setMode] = useState(() => {
    try {
      const v = localStorage.getItem(KEY);
      return MODES[v] ? v : 'honest';
    } catch {
      return 'honest';
    }
  });
  const set = (v) => {
    setMode(v);
    try {
      localStorage.setItem(KEY, v);
    } catch {
      // Storage blocked: the choice lasts for this page only.
    }
  };
  return [mode, set];
}

export default function ModePicker({ options, value, onChange, disabled = false, label = 'Mode' }) {
  const [open, setOpen] = useState(false);
  // Inside the menu, tips sit beside it so they never cover another option.
  const [tipsRight, setTipsRight] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const items = useRef([]);
  const id = useId();
  const current = options.find((o) => o.key === value) || options[0];

  // A click anywhere else closes it.
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (!root.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  // Opening moves focus to the chosen option.
  useEffect(() => {
    if (open) items.current[Math.max(0, options.indexOf(current))]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function onMenuKey(e) {
    const enabled = items.current.filter((el, i) => el && !options[i]?.disabled);
    const at = enabled.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      enabled[(at + step + enabled.length) % enabled.length]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  }

  function pick(o) {
    if (o.disabled) return;
    onChange(o.key);
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div className="mode-picker" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="mode-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={() => {
          setTipsRight((root.current?.getBoundingClientRect().left ?? 0) < TIP_ROOM);
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setTipsRight((root.current?.getBoundingClientRect().left ?? 0) < TIP_ROOM);
            setOpen(true);
          }
        }}
      >
        <span className="mode-trigger-label">{label}:</span> <strong>{current.label}</strong>
        <span className="mode-caret" aria-hidden="true">▾</span>
      </button>
      <InfoTip text={current.tip} label={`What ${current.label} does: ${current.tip}`} />
      {open && (
        <div className={`mode-menu${tipsRight ? ' tips-right' : ''}`} role="menu" id={id} aria-label={label} onKeyDown={onMenuKey}>
          {options.map((o, i) => (
            <button
              key={o.key}
              ref={(el) => {
                items.current[i] = el;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={o.key === current.key}
              aria-disabled={o.disabled || undefined}
              aria-describedby={`${id}-${o.key}`}
              className={`mode-option${o.key === current.key ? ' is-on' : ''}${o.disabled ? ' is-disabled' : ''}`}
              onClick={() => pick(o)}
            >
              <span className="mode-check" aria-hidden="true">
                {o.key === current.key ? '✓' : ''}
              </span>
              <span className="mode-option-label">
                {o.label}
                {o.disabled && o.why ? <span className="muted small"> · {o.why}</span> : null}
              </span>
              <InfoTip text={o.tip} focusable={false} id={`${id}-${o.key}`} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
