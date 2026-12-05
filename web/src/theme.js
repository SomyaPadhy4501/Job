import { useEffect, useSyncExternalStore } from 'react';

// Light / dark / system, per browser (never the account). <html> carries
// `data-appearance` = the one actually painted; public/theme-boot.js sets it
// before the app loads.

const KEY = 'jb-appearance';
const MODES = ['light', 'dark', 'system'];
export const MODE_LABEL = { light: 'Light', dark: 'Dark', system: 'Match the system' };
export const MODE_ICON = { light: '◐', dark: '◑', system: '◒' };

const listeners = new Set();
const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : null;

function readMode() {
  try {
    const v = localStorage.getItem(KEY);
    return MODES.includes(v) ? v : 'system';
  } catch {
    return 'system';
  }
}

let mode = readMode();

function resolved() {
  if (mode !== 'system') return mode;
  return media?.matches ? 'dark' : 'light';
}

function paint() {
  const r = resolved();
  document.documentElement.setAttribute('data-appearance', r);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', r === 'dark' ? '#1e1c17' : '#fcfbf7');
}

media?.addEventListener?.('change', () => {
  if (mode === 'system') {
    paint();
    listeners.forEach((fn) => fn());
  }
});

function setMode(next) {
  mode = next;
  try {
    if (next === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    // Private mode: it holds for this visit.
  }
  paint();
  listeners.forEach((fn) => fn());
}

export function useAppearance() {
  const current = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => `${mode}|${resolved()}`,
  );
  useEffect(paint, []);
  const [m, r] = current.split('|');
  return {
    mode: m,
    resolved: r,
    setMode,
    cycle: () => setMode(MODES[(MODES.indexOf(m) + 1) % MODES.length]),
  };
}
