// Where you are, written into the address bar: the film, the step, the selected shot, and where "Back" returns to.
// Frames and Animate share one selected shot, and browser Back walks through the steps you visited.
//   #/my-film/frames?shot=4
//   #/my-film/locations?back=frames:4  (came from Frames, shot 4; the page offers "← Back to Frames · Shot 4")
import { STEP_KEYS } from "./steps.js";

// The steps that show one selected shot. Elsewhere the shot is still remembered, just not written in the address.
export const SHOT_STEPS = ["frames", "animate"];

export interface Place {
  step: string;
  shot: string | null;
}
export interface Route extends Place {
  film: string;
  back: Place | null;
}

const placeOf = (s: string | null): Place | null => {
  if (!s) return null;
  const [step, shot] = s.split(":");
  return STEP_KEYS.includes(step) ? { step, shot: shot || null } : null;
};

// null when the address isn't a Darkroom place (empty, or a step that doesn't exist).
export function parseRoute(hash: string): Route | null {
  const m = /^#?\/([^/?]+)\/([^/?]+)(?:\?(.*))?$/.exec(hash || "");
  if (!m || !STEP_KEYS.includes(m[2])) return null;
  const q = new URLSearchParams(m[3] || "");
  return { film: decodeURIComponent(m[1]), step: m[2], shot: q.get("shot") || null, back: placeOf(q.get("back")) };
}

export function formatRoute({ film, step, shot, back }: Route): string {
  const q = new URLSearchParams();
  if (shot && SHOT_STEPS.includes(step)) q.set("shot", shot);
  if (back) q.set("back", back.shot ? `${back.step}:${back.shot}` : back.step);
  const qs = q.toString().replace(/%3A/g, ":");
  return `#/${encodeURIComponent(film)}/${step}${qs ? `?${qs}` : ""}`;
}

// Home: the pages that look across all films (Darkroom opens on Films; a film opens in the Studio).
//   #/films   #/schedule   #/analytics   #/making   #/settings
export const HOME_PAGES = ["films", "schedule", "analytics", "making", "settings"] as const;
export type HomePage = (typeof HOME_PAGES)[number];

export const formatHome = (page: HomePage): string => `#/${page}`;

// null when the address isn't a Home page (empty, a film's place, or anything else).
export function parseHome(hash: string): HomePage | null {
  const m = /^#?\/([^/?]+)$/.exec(hash || "");
  return m && (HOME_PAGES as readonly string[]).includes(m[1]) ? (m[1] as HomePage) : null;
}
