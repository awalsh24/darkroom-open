// Product events: the page tells the server what happens, in plain object_action names, so Claude
// can read it later. Nothing typed is ever captured. A slow or lost batch never delays the page. This file imports
// nothing from the page's state: main.tsx hands it the context.
import { EVENT_LIMITS, type EventData, type EventName, type PageEvent } from "../../shared/events.js";

export interface EventContext {
  film: string | null;
  step: string | null;
  shot: string | null;
}
interface Extra {
  kind?: string | null;
  label?: string | null;
  data?: EventData;
}

const FLUSH_MS = 5000,
  QUEUE_MAX = 500,
  LABEL_MAX = 80,
  ENDPOINT = "/api/events";

let build = "",
  context: () => EventContext = () => ({ film: null, step: null, shot: null }),
  queue: PageEvent[] = [];
const session = crypto.randomUUID();

export function track(name: EventName, extra: Extra = {}) {
  const c = context();
  const clip = (s?: string | null) => (s ? s.slice(0, EVENT_LIMITS.text) : null);
  const event: PageEvent = {
    session,
    at: new Date().toISOString(),
    name,
    film: c.film,
    step: c.step,
    shot: c.shot,
    kind: clip(extra.kind),
    label: clip(extra.label),
    build,
    ...(extra.data ? { data: extra.data } : {}),
  };
  queue = [...queue, event].slice(-QUEUE_MAX);
}

// Send what's waiting. On page hide a beacon goes out, because a normal request may be cancelled.
export function flushEvents({ beacon = false } = {}) {
  if (!queue.length) return;
  const batch = queue.slice(0, EVENT_LIMITS.batch);
  queue = queue.slice(batch.length);
  const body = JSON.stringify({ events: batch });
  if (beacon && navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: "application/json" }))) return;
  fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })
    .then(r => {
      if (!r.ok) throw new Error(String(r.status));
    })
    .catch(() => {
      queue = [...batch, ...queue].slice(-QUEUE_MAX); // try again with the next batch
    });
}

// ---------- time on a step ----------
// Counts only while the tab is showing.
let at: { film: string | null; step: string | null; shot: string | null } | null = null,
  visibleMs = 0,
  since: number | null = null;
const now = () => Date.now();
const pause = () => {
  if (since !== null) visibleMs += now() - since;
  since = null;
};

// Called after every render: notices a new step (or film) and a new shot.
export function watchPlace() {
  const c = context();
  if (!c.film) return;
  if (!at || at.film !== c.film || at.step !== c.step) {
    if (at) {
      pause();
      track("step_left", { data: { seconds: Math.round(visibleMs / 100) / 10 } });
    }
    at = c;
    visibleMs = 0;
    since = document.hidden ? null : now();
    track("step_viewed");
    return;
  }
  if (at.shot !== c.shot) {
    at = c;
    if (c.shot) track("shot_selected");
  }
}

// ---------- what he presses ----------
const CLICKABLE = "button, a[href], [role=button], summary";
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// A button's visible label: what he reads, so it matches what the tests already pin.
export function labelOf(el: Element): string {
  const text = squash(el.getAttribute("aria-label") || el.textContent || "");
  return (text || squash(el.getAttribute("title") || "") || "(no label)").slice(0, LABEL_MAX);
}

// Plain keys the Edit step answers to, as a fixed list: any other key may be typing and is never recorded.
const EDIT_KEYS = new Set([" ", "q", "w", "n", "z", "backspace", "delete", "escape", "arrowleft", "arrowright"]);
EDIT_KEYS.add("arrowup").add("arrowdown").add("home").add("end");
const typing = (el: Element | null) =>
  !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);

function onKey(e: KeyboardEvent) {
  if (context().step !== "edit" || typing(document.activeElement)) return;
  const key = e.key.toLowerCase(),
    mod = e.metaKey || e.ctrlKey;
  if (!mod && !EDIT_KEYS.has(key)) return;
  if (mod && key.length > 1) return;
  track("shortcut_pressed", {
    label: `${mod ? "Cmd+" : ""}${e.shiftKey ? "Shift+" : ""}${key === " " ? "Space" : key}`,
  });
}

export function startEvents(opts: { build: string; context: () => EventContext }) {
  build = opts.build;
  context = opts.context;
  document.addEventListener(
    "click",
    e => {
      const el = (e.target as Element | null)?.closest?.(CLICKABLE);
      if (el) track("button_clicked", { label: labelOf(el) });
    },
    true,
  );
  document.addEventListener("keydown", onKey, true);
  setInterval(() => flushEvents(), FLUSH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      pause();
      track("page_hidden");
      flushEvents({ beacon: true });
    } else if (at) since = now();
  });
  window.addEventListener("pagehide", () => flushEvents({ beacon: true }));
}
