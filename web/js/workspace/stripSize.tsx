// The bottom strip's height: drag its top edge to make it taller and its tiles bigger; double-click the edge to
// put it back. The height is --timeline-h, which every workspace already subtracts, so the page above fits whatever
// the strip's size. Remembered in this browser.
//
// Collapsing: dragging (or arrow-stepping) below MIN snaps straight to COLLAPSED, a slim bar with no
// thumbnails, rather than leaving it at some in-between height where tiles would render squished. Dragging back past
// MIN, or one ArrowUp from collapsed, snaps straight back out.
import type { KeyboardEvent, PointerEvent } from "react";

const KEY = "darkroom.stripH",
  MIN = 118, // the strip's own size (tokens.css): the smallest height that still shows real tiles
  COLLAPSED = 32, // a slim bar with just the "show" affordance, no tiles
  STEP = 16;
const maxH = () => Math.round(window.innerHeight * 0.5);
const clampOpen = (h: number) => Math.max(MIN, Math.min(maxH(), Math.round(h)));
// Anything below MIN is either collapsed already or just crossed into it: snap to COLLAPSED, never a squished height.
const clampH = (h: number) => (h < MIN ? COLLAPSED : clampOpen(h));

// h === null is the explicit reset (double-click): back to the default height, uncollapsed. Any other h, however
// small, goes through clampH so a drag or an arrow step collapses it cleanly instead of leaving it squished.
function setH(h: number | null) {
  const root = document.documentElement;
  keepScrollBefore();
  if (h == null) {
    root.style.removeProperty("--timeline-h");
    root.classList.remove("strip-collapsed");
    try {
      localStorage.removeItem(KEY);
    } catch {}
    keepScrollAfter();
    return;
  }
  const next = clampH(h);
  root.style.setProperty("--timeline-h", `${next}px`);
  root.classList.toggle("strip-collapsed", next === COLLAPSED);
  try {
    localStorage.setItem(KEY, String(next));
  } catch {}
  keepScrollAfter();
}

const currentH = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--timeline-h")) || MIN;

// Every page's strip scroller (Frames, Animate, Locations, Characters): shrinking the strip shrinks its tiles, so the
// browser clamps each one's scrollLeft as its row runs out of room to scroll, and never gives it back on its own when
// the row grows again. Remembered here, across any number of setH calls, until a call needs no clamping to honor it.
let desiredScroll: Map<HTMLElement, number> | null = null;
const rows = () => Array.from(document.querySelectorAll<HTMLElement>(".tl-row"));
// Before a height change: note each row's place, unless a still-clamped one from an earlier change is already held.
function keepScrollBefore() {
  if (!desiredScroll) desiredScroll = new Map(rows().map(r => [r, r.scrollLeft]));
}
// After: put each row back. Only once every row actually accepted it (nothing still clamped) is it safe to let go,
// so a later change starts from this restored place, not from wherever a still-shrunk row was clamped to meanwhile.
function keepScrollAfter() {
  if (!desiredScroll) return;
  let caughtUp = true;
  desiredScroll.forEach((left, r) => {
    r.scrollLeft = left;
    if (r.scrollLeft !== left) caughtUp = false;
  });
  if (caughtUp) desiredScroll = null;
}

// On load: the height (or collapsed state) this browser left the strip at.
export function applySavedStripHeight() {
  try {
    const h = Number(localStorage.getItem(KEY));
    if (h > MIN || h === COLLAPSED) setH(h);
  } catch {}
}

export function StripHandle() {
  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const from = e.clientY,
      start = currentH(),
      el = e.currentTarget;
    let moved = false;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add("is-resizing-strip");
    const move = (ev: globalThis.PointerEvent) => {
      if (Math.abs(ev.clientY - from) > 4) moved = true;
      setH(start + (from - ev.clientY));
    };
    const up = () => {
      // A click, not a drag, while collapsed: the same "show it again" as dragging the thin bar up.
      if (!moved && start === COLLAPSED) setH(MIN);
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
    // One ArrowUp out of collapsed goes straight to MIN; STEP math from there on behaves as it always has.
    if (e.key === "ArrowUp") setH(currentH() < MIN ? MIN : currentH() + STEP);
    else if (e.key === "ArrowDown") setH(currentH() - STEP);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      className="strip-handle"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Drag to resize the strip, or drag it all the way down to collapse it"
      title="Drag to resize · drag all the way down to collapse · double-click to reset"
      tabIndex={0}
      onPointerDown={down}
      onDoubleClick={() => setH(null)}
      onKeyDown={keys}
    />
  );
}
