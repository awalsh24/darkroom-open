// A character drawn in a flat key color comes out in an exact fill color, because image and video models won't hold one.
// The film's plan sets the colors per character (matte: { key, fill, similarity }). Originals are never changed: video
// models get the original, and everything shown or exported gets the swapped copy.
import type { Film, Shot } from "../../shared/types.js";
import fs from "node:fs";
import path from "node:path";
import { assetPath } from "./projects.js";
import { fileAssetLater } from "./assets.js";
import { applyMatte, sampleColors, measureColors, type Matte } from "../lib/media.js";
import { shotCharIds, charById } from "../../shared/cast.js";

// The mattes of the characters in a shot's first or last frame.
export function mattesFor(p: Film, shot: Shot) {
  if (shot.matte === false) return [];
  const ids = new Set([...shotCharIds(shot), ...shotCharIds(shot, { end: true })]);
  return [...ids].map(id => charById(p, id)?.matte).filter((m): m is Matte => !!(m && m.key && m.fill));
}

// How much key color the original had, and how much fill and leftover key the swapped copy has.
function measure(src: string, out: string, mattes: Matte[]) {
  const before = sampleColors(src),
    after = sampleColors(out);
  if (!before || !after) return null;
  const add = (buf: Uint8Array, field: "keyPct" | "fillPct") =>
    mattes.reduce((sum, m) => sum + measureColors(buf, m)[field], 0);
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    keyPct: round(add(before, "keyPct")),
    fillPct: round(add(after, "fillPct")),
    leftPct: round(add(after, "keyPct")),
  };
}

// Swap the colors in one asset. Returns the new asset and its check, or null if it can't be done. A picture is saved as a
// PNG, so the fill stays exact. Each swap is a new file: assets are never overwritten.
export function matteAsset(projectId: string, rel: string, mattes: Matte[]) {
  const src = assetPath(projectId, rel),
    video = rel.endsWith(".mp4");
  const { dir, name } = path.parse(rel);
  const file = path.join(dir, `${name}-matte-${Date.now()}${video ? ".mp4" : ".png"}`),
    out = assetPath(projectId, file);
  if (!fs.existsSync(src) || !applyMatte(src, out, mattes)) return null;
  fileAssetLater(projectId, file);
  return { file, check: measure(src, out, mattes) };
}

// A shot's first frame, once approved. The copy records which original it came from (shared/frames.js finalFile).
export function matteFrame(p: Film, shot: Shot) {
  const mattes = mattesFor(p, shot);
  if (!mattes.length || !shot.frame.file) {
    shot.frame.matted = null;
    return;
  }
  const done = matteAsset(p.id, shot.frame.file, mattes);
  shot.frame.matted = done ? { file: done.file, from: shot.frame.file, check: done.check } : null;
}

// A take that was just saved. Returns what to record on it.
export function matteTake(p: Film, shot: Shot, file: string) {
  const mattes = mattesFor(p, shot);
  if (!mattes.length) return { file };
  const done = matteAsset(p.id, file, mattes);
  return done ? { file: done.file, raw: file, matteCheck: done.check } : { file, matteFailed: true };
}

// After a plan changes the matte: do it again from the originals, for free. The clip goes back to review, since what
// you approved has changed.
export function rematte(p: Film, shot: Shot) {
  matteFrame(p, shot);
  const take = shot.clip.takes.find(t => t.file === shot.clip.file);
  if (!take) return;
  const raw = take.raw || take.file,
    wasApproved = shot.clip.status === "approved",
    next = matteTake(p, shot, raw);
  Object.assign(take, { raw: undefined, matteCheck: undefined, matteFailed: undefined }, next);
  shot.clip.file = take.file;
  if (wasApproved) shot.clip.status = "review";
}
