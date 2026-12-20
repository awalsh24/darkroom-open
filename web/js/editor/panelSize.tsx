// Both Edit side panels resize from their whole edge: the library widens from its right edge, the
// inspector from its left — the same CSS var + localStorage + pointer-capture shape as the timeline's own resize
// (tlSize.tsx), and as each other, built once here and parameterized by side instead of duplicated.
import type { KeyboardEvent, PointerEvent } from "react";

const STAGE_MIN = 420; // leave room for the preview between the two panels, however wide each one gets
const STEP = 16;

interface ResizeOpts {
  key: string;
  cssVar: string;
  min: number;
  selector: string; // this panel's own element, to read its current width
  otherSelector: string; // the opposite panel, so widening one leaves room for the other
  sign: 1 | -1; // 1: the handle is this panel's right edge, dragging right widens. -1: its left edge, dragging left widens.
}

function makeResizer({ key, cssVar, min, selector, otherSelector, sign }: ResizeOpts) {
  const otherW = () => document.querySelector(otherSelector)?.getBoundingClientRect().width || 0;
  const maxW = () => Math.max(min, window.innerWidth - otherW() - STAGE_MIN);
  const clampW = (w: number) => Math.max(min, Math.min(maxW(), Math.round(w)));
  const currentW = () => document.querySelector(selector)?.getBoundingClientRect().width || min;

  function setW(w: number | null) {
    const root = document.documentElement;
    if (w == null) {
      root.style.removeProperty(cssVar);
      try {
        localStorage.removeItem(key);
      } catch {}
      return;
    }
    const next = clampW(w);
    root.style.setProperty(cssVar, `${next}px`);
    try {
      localStorage.setItem(key, String(next));
    } catch {}
  }

  // On load: the width this browser left this panel at.
  function applySaved() {
    try {
      const w = Number(localStorage.getItem(key));
      if (w >= min) setW(w);
    } catch {}
  }

  function Handle({ className, label }: { className: string; label: string }) {
    const down = (e: PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const from = e.clientX,
        start = currentW(),
        el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      document.body.classList.add("is-resizing-panel");
      const move = (ev: globalThis.PointerEvent) => setW(start + sign * (ev.clientX - from));
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        document.body.classList.remove("is-resizing-panel");
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    };
    const keys = (e: KeyboardEvent<HTMLDivElement>) => {
      const widen = e.key === (sign === 1 ? "ArrowRight" : "ArrowLeft"),
        narrow = e.key === (sign === 1 ? "ArrowLeft" : "ArrowRight");
      if (widen) setW(currentW() + STEP);
      else if (narrow) setW(currentW() - STEP);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    return (
      <div
        className={className}
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        title="Drag to resize · double-click to reset"
        tabIndex={0}
        onPointerDown={down}
        onDoubleClick={() => setW(null)}
        onKeyDown={keys}
      />
    );
  }

  return { applySaved, Handle };
}

const lib = makeResizer({
  key: "darkroom.editLibW",
  cssVar: "--ed-lib-w",
  min: 220, // still fits the 4-column grid of cards
  selector: ".ed-left",
  otherSelector: ".ed-right",
  sign: 1,
});
export const applySavedEditLibWidth = lib.applySaved;
export const EditLibHandle = () => <lib.Handle className="ed-left-handle" label="Drag to resize the library" />;

const ins = makeResizer({
  key: "darkroom.editInsW",
  cssVar: "--ed-insp-w",
  min: 260, // still fits one row of inspector fields
  selector: ".ed-right",
  otherSelector: ".ed-left",
  sign: -1,
});
export const applySavedEditInsWidth = ins.applySaved;
export const EditInsHandle = () => <ins.Handle className="ed-right-handle" label="Drag to resize the inspector" />;
