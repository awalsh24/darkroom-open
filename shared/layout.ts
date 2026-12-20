// Set maps: a top-down floor plan of each location (studios call this layout). You place the landmarks
// (pool, stairs, door) and, per shot, where the camera stands, which way it looks and where he is.
// From that the app writes plain sentences for the image prompts, so screen-left and screen-right
// can't flip between shots. Shared by the server (prompts) and the page (map editor, preview).
//
// Coordinates: 0..100 on both axes, y grows downward (the top of the map is "north").
// Camera direction: degrees, 0 = looking toward the top of the map, clockwise.

import type { Film, Location, MapCamera, Point, Shot } from "./types.js";

export const FOV = 60; // horizontal field of view of a normal lens, in degrees

const round = (n: number) => Math.round(n * 10) / 10;
export const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

// Where a point sits relative to the camera's line of sight: -180..180, negative = to the camera's left.
export function bearing(cam: MapCamera, pt: Point): number {
  const ang = (Math.atan2(pt.x - cam.x, -(pt.y - cam.y)) * 180) / Math.PI;
  return ((((ang - (cam.dir || 0)) % 360) + 540) % 360) - 180;
}

// Which part of the picture a bearing lands in.
export function side(a: number): string {
  const x = Math.abs(a);
  if (x <= 8) return "center";
  if (x <= FOV / 2 + 3) return a < 0 ? "left" : "right";
  if (x <= 100) return a < 0 ? "offLeft" : "offRight";
  return "behind";
}
export const inFrame = (s: string): boolean => s === "center" || s === "left" || s === "right";

const WHERE: Record<string, string> = {
  center: "in the center of the frame",
  left: "on the left side of the frame",
  right: "on the right side of the frame",
};
const depth = (d: number) =>
  d < 20 ? "close to the camera" : d < 55 ? "in the middle distance" : "far in the background";
// "the stairs are", "the pool is"
const is = (name: string) => (/[^s]s$/i.test(name.trim()) ? "are" : "is");
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]);

interface Sighted {
  a: number;
  side: string;
  d: number;
}
export interface Sightlines {
  items: (Sighted & { id: string; name: string })[];
  him: Sighted | null;
}

// What the camera sees from this shot's position: landmarks in frame (left to right), him, and what is behind.
export function sightlines(loc?: Location | null, shot?: Shot | null): Sightlines | null {
  const cam = shot && shot.mapCam;
  if (!cam || !loc || !loc.map) return null;
  const items = (loc.map.landmarks || [])
    .filter(l => (l.name || "").trim())
    .map(l => {
      const a = bearing(cam, l);
      return { id: l.id, name: (l.name || "").trim(), a: round(a), side: side(a), d: round(dist(cam, l)) };
    });
  let him = null;
  if (shot.mapSubj) {
    const a = bearing(cam, shot.mapSubj);
    him = { a: round(a), side: side(a), d: round(dist(cam, shot.mapSubj)) };
  }
  return { items, him };
}

// The sentence added to a key frame's (and last frame's) image prompt. A last frame leaves out where he
// stands: he has moved by then, and the end state says where. Empty when the shot has no camera on the map.
export function layoutLine(
  loc: Location | null | undefined,
  shot: Shot,
  { him = true }: { him?: boolean } = {},
): string {
  const v = sightlines(loc, shot);
  if (!v) return "";
  const seen = v.items.filter(i => inFrame(i.side)).sort((a, b) => a.a - b.a);
  const behind = v.items.filter(i => i.side === "behind").map(i => `the ${i.name}`);
  const parts = [];
  if (seen.length)
    parts.push(
      "From this camera position, " +
        seen.map(i => `the ${i.name} ${is(i.name)} ${WHERE[i.side]}, ${depth(i.d)}`).join("; ") +
        ".",
    );
  if (him && v.him)
    parts.push(
      inFrame(v.him.side)
        ? `The character is ${WHERE[v.him.side]}, ${depth(v.him.d)}.`
        : "The character is not in this frame.",
    );
  if (behind.length) parts.push(`Behind the camera, so not in the picture: ${list(behind)}.`);
  if (!parts.length) return "";
  return "Layout (from the set map, keep it exactly): " + parts.join(" ");
}

// Screen direction between consecutive shots at the same location: a landmark that is on the left in one
// shot and on the right in the next means the camera crossed the line. Fine on purpose, a mistake otherwise.
export function flips(p: Film) {
  const out: { from: number; to: number; name: string; was: string; now: string }[] = [];
  for (let i = 1; i < p.shots.length; i++) {
    const a = p.shots[i - 1],
      b = p.shots[i];
    if (a.loc !== b.loc || !a.mapCam || !b.mapCam) continue;
    const loc = p.locations.find(l => l.id === a.loc);
    const va = sightlines(loc, a),
      vb = sightlines(loc, b);
    if (!va || !vb) continue;
    for (const x of va.items) {
      const y = vb.items.find(z => z.id === x.id);
      if (!y) continue;
      const lr = (s: string) =>
        s === "left" || s === "offLeft" ? "left" : s === "right" || s === "offRight" ? "right" : null;
      const was = lr(x.side),
        now = lr(y.side);
      if (inFrame(x.side) && inFrame(y.side) && was && now && was !== now)
        out.push({ from: i, to: i + 1, name: x.name, was, now });
    }
  }
  return out;
}

// A camera dropped onto a map for the first time: where the previous shot's camera was, or the bottom middle looking up.
export function defaultCam(p: Film, shot: Shot): MapCamera {
  const i = p.shots.indexOf(shot);
  for (let k = i - 1; k >= 0; k--) {
    const s = p.shots[k];
    if (s.loc === shot.loc && s.mapCam) return { ...s.mapCam };
  }
  return { x: 50, y: 88, dir: 0 };
}
