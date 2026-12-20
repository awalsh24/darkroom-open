// Darkroom's own "are you sure?", in place of the browser's confirm box. Any code asks with
// `await askConfirm({...})` and gets true or false; one dialog, mounted once in App, shows the question. Cancel is
// focused first, so Enter never deletes by accident; Esc or a click outside cancels.
import { useEffect, useRef, useSyncExternalStore } from "react";

export interface ConfirmOptions {
  title: string; // the question, e.g. "Are you sure you want to delete this character?"
  body?: string; // what else happens, e.g. "They come off 3 shots."
  confirmLabel?: string; // the button that does it, e.g. "Delete"
  cancelLabel?: string;
  danger?: boolean; // the confirm button is red
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

let pending: Pending | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  pending?.resolve(false); // a second question replaces an unanswered one
  return new Promise(resolve => {
    pending = { ...options, resolve };
    notify();
  });
}

function answer(ok: boolean) {
  const p = pending;
  pending = null;
  notify();
  p?.resolve(ok);
}

export function ConfirmDialog() {
  const q = useSyncExternalStore(subscribe, () => pending),
    cancel = useRef<HTMLButtonElement>(null),
    box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!q) return;
    const back = document.activeElement as HTMLElement | null;
    cancel.current?.focus();
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        answer(false);
      } else if (e.key === "Tab") {
        // Keep focus on the two buttons.
        const btns = [...(box.current?.querySelectorAll("button") || [])],
          i = btns.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        btns[(i + (e.shiftKey ? btns.length - 1 : 1)) % btns.length]?.focus();
      }
    };
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("keydown", keys, true);
      back?.focus?.();
    };
  }, [q]);
  if (!q) return null;
  return (
    <div className="dr-confirm-scrim" onClick={() => answer(false)}>
      <div
        className="dr-confirm"
        ref={box}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="dr-confirm-title"
        aria-describedby={q.body ? "dr-confirm-body" : undefined}
        onClick={e => e.stopPropagation()}
      >
        <h2 id="dr-confirm-title">{q.title}</h2>
        {q.body && <p id="dr-confirm-body">{q.body}</p>}
        <div className="dr-confirm-actions">
          <button type="button" className="btn" ref={cancel} onClick={() => answer(false)}>
            {q.cancelLabel || "Cancel"}
          </button>
          <button type="button" className={`btn ${q.danger ? "destructive" : "primary"}`} onClick={() => answer(true)}>
            {q.confirmLabel || "OK"}
          </button>
        </div>
      </div>
    </div>
  );
}
