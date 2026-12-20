// Which earlier pictures a frame depends on, so the page, the server and the plan check agree on when a frame waits
// and when a returning character must build on where they already were. Pure functions; no I/O.
import type { Film, Shot } from "./types.js";

// The fields these rules read, so they work on a live shot and on a plan's shot alike.
export interface ShotLike {
  id: number | string;
  base?: string | null;
  reuse?: string;
  contRef?: string;
  loc?: string | null;
  scene?: string;
  chars?: string[];
  noChar?: boolean;
  insert?: boolean;
  prompt?: string;
}
export interface SetLike {
  id: string;
  set?: string | null;
}
// One picture a frame depends on: a shot's first frame, or its own last frame when `end`.
export interface Dep {
  id: string;
  end: boolean;
}

const REUSE: Record<string, string> = { location: "copyLoc", zoom: "zoom", previous: "prev" };
const baseOfLike = (s: ShotLike): string => s.base || REUSE[s.reuse || ""] || "new";
const SHOT_REF = /^(shot|shotEnd):(.+)$/;

// The shot a continuity reference points at: "prev" is the shot before, "shot:<id>" any other. null for none.
export function contSourceId(shots: ShotLike[], i: number): string | null {
  const v = shots[i]?.contRef || "";
  if (v === "prev") return i > 0 ? String(shots[i - 1].id) : null;
  const m = /^shot:(.+)$/.exec(v);
  return m ? m[1] : null;
}

// The other shot's picture this frame's base is (none for a fresh drawing, a setting, or its own last frame).
export function baseDep(shots: ShotLike[], i: number): Dep | null {
  const s = shots[i];
  if (!s) return null;
  const base = baseOfLike(s),
    prev = i > 0 ? String(shots[i - 1].id) : null,
    m = SHOT_REF.exec(base);
  const d: Dep | null =
    prev && ["prev", "copyPrev", "zoom"].includes(base)
      ? { id: prev, end: false }
      : prev && base === "prevEnd"
        ? { id: prev, end: true }
        : m
          ? { id: m[2], end: m[1] === "shotEnd" }
          : null;
  return d && d.id !== String(s.id) ? d : null;
}

// Every other shot's picture this frame builds on or references: its base, then its continuity reference.
export function dependsOn(shots: ShotLike[], i: number): Dep[] {
  const b = baseDep(shots, i),
    c = contSourceId(shots, i),
    out: Dep[] = b ? [b] : [];
  if (c && c !== String(shots[i].id) && !out.some(d => d.id === c && !d.end)) out.push({ id: c, end: false });
  return out;
}

// The first picture this frame waits on: one it depends on that isn't approved yet. null when it can be made.
export function waitingOn(p: Film, shot: Shot): { shot: Shot; end: boolean } | null {
  const i = p.shots.findIndex(s => String(s.id) === String(shot.id));
  for (const d of dependsOn(p.shots, i)) {
    const s = p.shots.find(x => String(x.id) === d.id);
    if (!s) continue;
    const pic = d.end ? s.end : s.frame;
    if (!pic || pic.status !== "approved") return { shot: s, end: d.end };
  }
  return null;
}

// A setting's main location: an angle's `set` chain followed to its end, so every angle of a room is the same set.
export function setRoot(locations: SetLike[], id?: string | null): string | null {
  if (!id) return null;
  const seen = new Set<string>();
  let cur = id;
  for (;;) {
    const l = locations.find(x => x.id === cur);
    if (!l || !l.set || seen.has(l.set)) return cur;
    seen.add(cur);
    cur = l.set;
  }
}

// Characters drawn in full in a shot: nobody for noChar or an insert, the lead when the shot names no one.
export function drawnChars(s: ShotLike, main: string): string[] {
  if (s.noChar || s.insert) return [];
  return s.chars && s.chars.length ? s.chars : [main];
}

// A face close-up with no setting is drawn on its own: it never needs to build on where the character stood.
const isLooseCloseUp = (s: ShotLike) =>
  !s.loc && /close-up/i.test(s.prompt || "") && /\b(face|eyes)\b/i.test(s.prompt || "");

// For a returning character: earlier shots in the same set, in the same scene, with a character in common. A shot
// with no scene isn't scoped to one, so it still counts a character's whole set history, as before (a film made
// before `scene` existed never has one, so nothing about it changes). When this shot builds on or references none
// of the earlier ones, the latest one is returned (the one to use); otherwise null.
export function missedReturn(
  shots: ShotLike[],
  i: number,
  locations: SetLike[],
  main: string,
): { shot: ShotLike; chars: string[] } | null {
  const s = shots[i];
  if (!s || isLooseCloseUp(s)) return null;
  const mine = drawnChars(s, main),
    root = setRoot(locations, s.loc);
  if (!mine.length || !root) return null;
  const earlier = shots
    .slice(0, i)
    .filter(e => setRoot(locations, e.loc) === root && (!s.scene || e.scene === s.scene))
    .map(e => ({ shot: e, chars: drawnChars(e, main).filter(c => mine.includes(c)) }))
    .filter(e => e.chars.length);
  if (!earlier.length) return null;
  const used = new Set(dependsOn(shots, i).map(d => d.id));
  return earlier.some(e => used.has(String(e.shot.id))) ? null : earlier[earlier.length - 1];
}
