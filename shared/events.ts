// Product events: what the page tells the server about how Darkroom is used, so Claude can read
// it later. Names are object_action. Nothing here names a look, a story or a film, and no typed text is ever sent.
export const EVENT_NAMES = [
  "step_viewed",
  "step_left",
  "shot_selected",
  "button_clicked",
  "shortcut_pressed",
  "toast_shown",
  "generation_started",
  "generation_finished",
  "prompt_copied",
  "page_hidden",
] as const;
export type EventName = (typeof EVENT_NAMES)[number];
export const isEventName = (n: string): n is EventName => (EVENT_NAMES as readonly string[]).includes(n);

export type EventData = Record<string, string | number | boolean | null>;

// One event as the page sends it: the same context on every one (session, film, step, shot, kind, build).
export interface PageEvent {
  session: string;
  at: string;
  name: EventName;
  film: string | null;
  step: string | null;
  shot: string | null;
  kind: string | null;
  label: string | null;
  build: string;
  data?: EventData;
}

export const EVENT_LIMITS = { batch: 100, text: 200, data: 1000 } as const;
