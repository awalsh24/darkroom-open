// The Edit timeline's height: drag its top edge to make it taller or shorter, double-click the edge to put it back.
// Mirrors the bottom strip's own resize-by-dragging-an-edge (workspace/stripSize.tsx) for consistency, down to the
// CSS var + localStorage + pointer-capture shape; it just reads the panel's live height instead of the var's text,
// since --ed-tl-h's own default (edit.css) is a responsive clamp(), not a plain px value to parse back out.
import type { KeyboardEvent, PointerEvent } from "react";

const KEY = "darkroom.editTlH",
  VAR = "--ed-tl-h",
  MIN = 160, // the toolbar, the ruler and one real row of clips
  STEP = 16;
const maxH = () => Math.max(MIN, window.innerHeight - 260); // leave room for the stage and inspector above it
const clampH = (h: number) => Math.max(MIN, Math.min(maxH(), Math.round(h)));

function setH(h: number | null) {
  const root = document.documentElement;
  if (h == null) {
    root.style.removeProperty(VAR);
    try {
      localStorage.removeItem(KEY);
    } catch {}
    return;
  }
  const next = clampH(h);
  root.style.setProperty(VAR, `${next}px`);
  try {
    localStorage.setItem(KEY, String(next));
  } catch {}
}

const currentH = () => document.querySelector(".ed-tl")?.getBoundingClientRect().height || MIN;

// On load: the height this browser left the Edit timeline at.
export function applySavedEditTlHeight() {
  try {
    const h = Number(localStorage.getItem(KEY));
    if (h >= MIN) setH(h);
  } catch {}
}

export function EditTlHandle() {
  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const from = e.clientY,
      start = currentH(),
      el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add("is-resizing-strip");
    const move = (ev: globalThis.PointerEvent) => setH(start + (from - ev.clientY));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.classList.remove("is-resizing-strip");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowUp") setH(currentH() + STEP);
    else if (e.key === "ArrowDown") setH(currentH() - STEP);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      className="ed-tl-handle"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Drag to resize the timeline"
      title="Drag to resize · double-click to reset"
      tabIndex={0}
      onPointerDown={down}
      onDoubleClick={() => setH(null)}
      onKeyDown={keys}
    />
  );
}
