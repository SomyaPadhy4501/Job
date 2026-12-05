import { useSyncExternalStore } from 'react';

// A small toast stack, bottom right (bottom centre on a phone). Success and
// undo toasts leave after 5 s; errors stay until closed.
let toasts = [];
let nextId = 1;
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());

export function dismissToast(id) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function toast({ msg, kind = 'success', action, onAction }) {
  const id = nextId++;
  toasts = [...toasts.slice(-3), { id, msg, kind, action, onAction }];
  emit();
  if (kind !== 'error') setTimeout(() => dismissToast(id), 5000);
  return id;
}

export default function Toasts() {
  const list = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => toasts,
  );
  if (!list.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <span className="toast-msg">{t.msg}</span>
          {t.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                dismissToast(t.id);
                t.onAction?.();
              }}
            >
              {t.action}
            </button>
          )}
          <button type="button" className="toast-close" onClick={() => dismissToast(t.id)} aria-label="Close">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
