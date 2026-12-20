// Run with: npm test
// The engine snaps a cut to the item's own real source frame when it knows that
// item's fps (editor.ts's applyOps resolves it via ffprobe) - no MCP/API change yet, just the engine underneath.
// Undefined fps (the browser's own manual edits) keeps today's plain-seconds rounding exactly as it was; these
// tests prove both: the snap actually changes the result when fps is given, and leaves it alone when it isn't.
import { film, raw, writeRaw } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { assetPath, emptyFrame, emptyClip } from "../server/services/projects.js";
import * as editor from "../server/services/editor.js";
import { hasFfmpeg } from "../server/services/exporter.js";
import { splitItem, trimEdge, freezeAt, itemsOn, itemById } from "../shared/edit.js";

const noFfmpeg = !hasFfmpeg() && "needs ffmpeg";
const FPS = 24;

// Content doesn't matter for this file - only real frame timing does, so a cheap solid-color clip is enough.
function clipFile(out, secs, fps = FPS) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", `color=c=red:s=320x180:r=${fps}`,
    "-t", String(secs),
    "-pix_fmt", "yuv420p",
    out,
  ]); // prettier-ignore
}

async function clipFilm(secs = 4) {
  const id = await film({
    format: "16:9",
    title: "Frame-exact film",
    shots: [{ id: 1, label: "Shot 1", tier: "hero", dur: secs, frame: emptyFrame(), clip: emptyClip() }],
  });
  const p = await raw(id);
  const rel = "clips/1.mp4";
  clipFile(assetPath(id, rel), secs);
  p.shots[0].clip = { ...emptyClip(), file: rel, status: "approved" };
  await writeRaw(p);
  return id;
}

const isFrameExact = (seconds, fps) => Math.abs(seconds * fps - Math.round(seconds * fps)) < 0.01;

// ---------- the pure shared/edit.ts functions, fps passed directly (no film/DB needed) ----------

test("trimEdge snaps to an exact source frame when given fps, and leaves today's rounding alone without it", () => {
  const it = {
    id: "c1", track: "v1", type: "video", file: "x.mp4", name: "x",
    start: 0, in: 0, out: 4, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0,
    opacity: 1, scale: 1, x: 0, y: 0, srcDur: 4,
  }; // prettier-ignore
  const t = {
    version: 2,
    tracks: [{ id: "v1", kind: "video", name: "Main", main: true }],
    items: [it],
    media: [],
    settings: { snap: true },
  };

  // T = 0.43s: between source frame 10 (0.41667s) and frame 11 (0.45833s), closer to frame 10.
  trimEdge(t, it, "right", 0.43, FPS);
  assert.ok(isFrameExact(it.out, FPS), `${it.out} should land on an exact frame at ${FPS}fps`);
  assert.equal(Math.round(it.out * FPS), 10, "0.43s is closer to frame 10 than frame 11");

  // Without fps, the same T keeps today's plain r3 rounding - NOT frame 10's exact time (0.417s), proving this is
  // a real change, not a no-op.
  it.out = 4;
  trimEdge(t, it, "right", 0.43);
  assert.equal(it.out, 0.43);
  assert.notEqual(it.out, 0.417, "0.43s itself is not frame 10's exact source time");
});

test("trimEdge snaps correctly on a speed-changed clip (source time, not timeline time, is what's snapped)", () => {
  const it = {
    id: "c1", track: "v1", type: "video", file: "x.mp4", name: "x",
    start: 0, in: 0, out: 4, speed: 2, volume: 1, fadeIn: 0, fadeOut: 0,
    opacity: 1, scale: 1, x: 0, y: 0, srcDur: 4,
  }; // prettier-ignore
  const t = {
    version: 2,
    tracks: [{ id: "v1", kind: "video", name: "Main", main: true }],
    items: [it],
    media: [],
    settings: { snap: true },
  };

  // At speed 2, timeline T=0.215s maps to source src = 0 + 0.215*2 = 0.43s - the same frame-10-ish target as above.
  trimEdge(t, it, "right", 0.215, FPS);
  assert.equal(Math.round(it.out * FPS), 10);
  assert.ok(isFrameExact(it.out, FPS));

  // speed 2.05 (a real value from ground truth footage, a real clip) still snaps cleanly.
  it.out = 4;
  it.speed = 2.05;
  trimEdge(t, it, "right", 0.43 / 2.05, FPS);
  assert.ok(isFrameExact(it.out, FPS), `${it.out} should still land on an exact source frame at speed 2.05`);
});

test("splitItem snaps the cut point to an exact source frame when given fps", () => {
  const it = {
    id: "c1", track: "v1", type: "video", file: "x.mp4", name: "x",
    start: 0, in: 0, out: 4, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0,
    opacity: 1, scale: 1, x: 0, y: 0, srcDur: 4,
  }; // prettier-ignore
  const t = {
    version: 2,
    tracks: [{ id: "v1", kind: "video", name: "Main", main: true }],
    items: [it],
    media: [],
    settings: { snap: true },
  };

  const right = splitItem(t, it, 0.43, FPS);
  assert.ok(right);
  assert.ok(isFrameExact(it.out, FPS), "the left piece's new out should land on an exact frame");
  assert.ok(isFrameExact(right.in, FPS), "the right piece's new in should land on the same exact frame");
  assert.equal(it.out, right.in, "the two pieces meet at exactly the same point");
});

test("freezeAt holds an exact source frame when given fps", () => {
  const it = {
    id: "c1", track: "v1", type: "video", file: "x.mp4", name: "x",
    start: 0, in: 0, out: 4, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0,
    opacity: 1, scale: 1, x: 0, y: 0, srcDur: 4,
  }; // prettier-ignore
  const t = {
    version: 2,
    tracks: [{ id: "v1", kind: "video", name: "Main", main: true }],
    items: [it],
    media: [],
    settings: { snap: true },
  };

  const stillId = freezeAt(t, it, 0.43, 1, FPS);
  assert.ok(stillId);
  const still = itemById(t, stillId);
  assert.ok(isFrameExact(still.freeze, FPS), `the held frame ${still.freeze} should be an exact source frame`);
  assert.equal(Math.round(still.freeze * FPS), 10);
});

// ---------- through the real MCP path (editor.applyOps), frame args end to end ----------
// edit_timeline's at is now the SOURCE frame directly (an integer - Claude never sends a sub-frame second value
// at all), resolved against the real item's ffprobed fps automatically.

test(
  "edit_timeline's trim op takes a source frame directly and lands exactly there, via the real item's ffprobed fps",
  { skip: noFfmpeg },
  async () => {
    const id = await clipFilm(4);
    const before = await editor.getEditForClaude(id);
    const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];

    const r = await editor.applyOps(
      id,
      before.rev,
      [{ op: "trim", id: clip.id, edge: "right", srcFrame: 10 }],
      "trim test",
    );
    const after = itemById((await editor.getEdit(id)).timeline, clip.id);
    assert.ok(isFrameExact(after.out, FPS), `${after.out} should land on an exact source frame`);
    assert.equal(Math.round(after.out * FPS), 10, "frame 10 was asked for directly - no seconds involved at all");
    assert.equal(r.rev, before.rev + 1);
  },
);

test("edit_timeline's split op takes a source frame directly too", { skip: noFfmpeg }, async () => {
  const id = await clipFilm(4);
  const before = await editor.getEditForClaude(id);
  const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];

  await editor.applyOps(id, before.rev, [{ op: "split", id: clip.id, srcFrame: 10 }], "split test");
  const t = (await editor.getEdit(id)).timeline;
  const main = itemsOn(t, "v1");
  assert.equal(main.length, 2);
  assert.ok(isFrameExact(main[0].out, FPS));
  assert.ok(isFrameExact(main[1].in, FPS));
  assert.equal(Math.round(main[0].out * FPS), 10);
});
