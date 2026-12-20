// The dialog a Reject click opens everywhere (Frames, Locations, Characters, Animate; December). A rejection always
// needs a typed reason now: the old click-only options were skipped so often that only 6 rejections in the whole
// database ever got one. One dialog, mounted once in App (as ConfirmDialog and Lightbox are); `askReject()` opens it
// from anywhere and resolves to the typed text, or null if it was cancelled. Esc or a click outside cancels, same as
// ConfirmDialog, and never rejects anything - the item stays exactly as it was.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { REJECT_TAGS } from "/shared/reject.js";

let pending: ((text: string | null) => void) | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function askReject(): Promise<string | null> {
  pending?.(null); // a second question replaces an unanswered one
  return new Promise(resolve => {
    pending = resolve;
    notify();
  });
}

function answer(text: string | null) {
  const resolve = pending;
  pending = null;
  notify();
  resolve?.(text);
}

// Opens the dialog and, only on Submit, calls onReject with the typed text - one request that rejects and saves
// the reason together. Cancel or Esc calls nothing, and the item stays exactly as it was.
export async function rejectWithReason(onReject: (reason: string) => Promise<unknown>) {
  const text = await askReject();
  if (text == null) return;
  await onReject(text);
}

export function RejectDialog() {
  const open = useSyncExternalStore(subscribe, () => !!pending),
    [text, setText] = useState(""),
    cancelRef = useRef<HTMLButtonElement>(null),
    boxRef = useRef<HTMLTextAreaElement>(null),
    panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    setText("");
    const back = document.activeElement as HTMLElement | null;
    boxRef.current?.focus();
    const keys = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      answer(null);
    };
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("keydown", keys, true);
      back?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  const insertTag = (tag: string) => {
    setText(t => (t.trim() ? `${t.replace(/\s+$/, "")} ${tag}` : tag));
    boxRef.current?.focus();
  };
  const submit = () => {
    const t = text.trim();
    if (t) answer(t);
  };
  return (
    <div className="dr-confirm-scrim" data-modal onClick={() => answer(null)}>
      <div
        className="dr-confirm dr-reject"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dr-reject-title"
        onClick={e => e.stopPropagation()}
      >
        <h2 id="dr-reject-title">Why is this rejected?</h2>
        <div className="dr-reject-tags" role="group" aria-label="Quick tags (click to add to the box)">
          {REJECT_TAGS.map(tag => (
            <button key={tag} type="button" className="btn sm ghost reason-chip" onClick={() => insertTag(tag)}>
              {tag}
            </button>
          ))}
        </div>
        <textarea
          className="inp dr-reject-text"
          ref={boxRef}
          rows={3}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="What's wrong with it?"
          aria-label="Why it was rejected"
        />
        <div className="dr-confirm-actions">
          <button type="button" className="btn" ref={cancelRef} onClick={() => answer(null)}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!text.trim()} onClick={submit}>
            Submit
          </button>
        </div>
      </div>
    </div>
  );
}
