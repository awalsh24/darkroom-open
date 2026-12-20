// Signals derived from product events. Nothing is stored: these read the events when asked, so a rule
// can change without touching old data. No look, story or film is named here.
import type { EventName } from "./events.js";

export interface SignalEvent {
  session: string;
  at: string;
  name: EventName | string;
  film: string | null;
  step: string | null;
  shot: string | null;
  label: string | null;
}

// Where in the making a step sits; moving to a lower one is a step back.
export const STEP_ORDER = ["story", "characters", "locations", "frames", "animate", "edit", "post"] as const;
const rank = (step: string | null) => (step ? (STEP_ORDER as readonly string[]).indexOf(step) : -1);

export const RAGE_CLICKS = 3; // this many clicks on one button...
export const RAGE_WINDOW_MS = 1000; // ...inside this long
export const DEAD_WINDOW_MS = 2000; // a click with no sign of an effect for this long is dead

const ms = (e: SignalEvent) => Date.parse(e.at);
const byTime = (events: SignalEvent[]) => [...events].sort((a, b) => ms(a) - ms(b));
const bySession = (events: SignalEvent[]) => {
  const m = new Map<string, SignalEvent[]>();
  for (const e of byTime(events)) m.set(e.session, [...(m.get(e.session) ?? []), e]);
  return [...m.values()];
};

export interface RageBurst {
  session: string;
  film: string | null;
  step: string | null;
  label: string;
  at: string;
  clicks: number;
}

// Repeated clicks on one button within a second.
export function rageClicks(events: SignalEvent[]): RageBurst[] {
  const groups = new Map<string, SignalEvent[]>();
  for (const e of byTime(events)) {
    if (e.name !== "button_clicked" || !e.label) continue;
    const key = `${e.session}\u0000${e.label}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const out: RageBurst[] = [];
  for (const clicks of groups.values()) {
    for (let i = 0; i < clicks.length;) {
      let j = i;
      while (j + 1 < clicks.length && ms(clicks[j + 1]) - ms(clicks[i]) <= RAGE_WINDOW_MS) j++;
      if (j - i + 1 >= RAGE_CLICKS) {
        const c = clicks[i];
        out.push({ session: c.session, film: c.film, step: c.step, label: c.label!, at: c.at, clicks: j - i + 1 });
        i = j + 1;
      } else i++;
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export interface DeadClick {
  session: string;
  film: string | null;
  step: string | null;
  label: string;
  at: string;
}

// Page events that are not an effect of a click: other clicks, and the page going away.
const NOT_A_RESPONSE = new Set(["button_clicked", "step_left", "page_hidden"]);

// A click that shows no effect within two seconds: no later event from that page (a step, a toast, a generation...) and no
// record written for its film (an approval, a rejection...). Some buttons only change the film, so this is "no recorded
// effect", a list to look at, not a verdict.
export function deadClicks(events: SignalEvent[], records: { film: string | null; at: string }[]): DeadClick[] {
  const out: DeadClick[] = [];
  for (const list of bySession(events)) {
    list.forEach((c, i) => {
      if (c.name !== "button_clicked" || !c.label) return;
      const from = ms(c),
        to = from + DEAD_WINDOW_MS;
      const reacted = list.slice(i + 1).some(e => !NOT_A_RESPONSE.has(e.name) && ms(e) >= from && ms(e) <= to);
      const recorded = records.some(r => r.film === c.film && Date.parse(r.at) >= from && Date.parse(r.at) <= to);
      if (!reacted && !recorded) out.push({ session: c.session, film: c.film, step: c.step, label: c.label, at: c.at });
    });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export interface BackTrack {
  session: string;
  film: string | null;
  shot: string;
  from: string;
  to: string;
  at: string;
}

// Going from a later step to an earlier one for the same shot (Animate -> Frames).
export function backTracks(events: SignalEvent[]): BackTrack[] {
  const out: BackTrack[] = [];
  for (const list of bySession(events)) {
    const views = list.filter(e => e.name === "step_viewed");
    for (let i = 1; i < views.length; i++) {
      const a = views[i - 1],
        b = views[i];
      if (!a.shot || a.shot !== b.shot || !a.step || !b.step) continue;
      if (rank(a.step) >= 0 && rank(b.step) >= 0 && rank(b.step) < rank(a.step))
        out.push({ session: b.session, film: b.film, shot: b.shot!, from: a.step, to: b.step, at: b.at });
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const ACTIONS = new Set(["button_clicked", "shot_selected", "shortcut_pressed"]);

// From opening a step to the first thing done on it (a step left with nothing done isn't counted).
export function timeToFirstAction(events: SignalEvent[]): { step: string; n: number; avgSeconds: number }[] {
  const seconds = new Map<string, number[]>();
  for (const list of bySession(events)) {
    list.forEach((v, i) => {
      if (v.name !== "step_viewed" || !v.step) return;
      for (const e of list.slice(i + 1)) {
        if (e.name === "step_viewed") break;
        if (ACTIONS.has(e.name) && e.step === v.step) {
          seconds.set(v.step, [...(seconds.get(v.step) ?? []), (ms(e) - ms(v)) / 1000]);
          break;
        }
      }
    });
  }
  return [...seconds].map(([step, xs]) => ({
    step,
    n: xs.length,
    avgSeconds: Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10,
  }));
}

// Step-to-step moves, the most common first.
export function commonPaths(events: SignalEvent[], limit = 10): { from: string; to: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const list of bySession(events)) {
    const views = list.filter(e => e.name === "step_viewed" && e.step);
    for (let i = 1; i < views.length; i++) {
      if (views[i - 1].step === views[i].step) continue;
      const key = `${views[i - 1].step}\u0000${views[i].step}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([k, count]) => {
      const [from, to] = k.split("\u0000");
      return { from, to, count };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}
