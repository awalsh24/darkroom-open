// Run with: npm test
// analyze_clip's motion analysis (server/lib/media.ts) and suggest_cuts (server/services/
// editor.ts), built and tuned against real motion in some of the film's own source clips (visual still
// checks, not a database comparison). Real ffmpeg-generated fixtures throughout: a solid color can't move, so these use ffmpeg's own
// `mandelbrot` source (continuous motion), held still for a tail with `tpad`, the same shape a dead-tail generated
// clip has.
import { film, raw, writeRaw } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { assetPath, emptyFrame, emptyClip } from "../server/services/projects.js";
import * as editor from "../server/services/editor.js";
import { hasFfmpeg } from "../server/services/exporter.js";
import { analyzeClip } from "../server/lib/media.js";
import { itemsOn, itemById, end, framesToSeconds } from "../shared/edit.js";
import { readClipCache } from "../server/store/films.js";

const noFfmpeg = !hasFfmpeg() && "needs ffmpeg";

// A real moving test pattern for `moveSecs`, then its own last frame held still for `holdSecs` (tpad's clone mode)
// - the same shape a generated clip has when the model's real action finishes early and the rest is a dead hold.
// mandelbrot (a continuously zooming fractal) rather than testsrc: testsrc's own running clock digit is nearly
// the only thing that changes frame to frame, so most of its "motion" reads near zero with one artificial spike
// per second when the digit ticks over - exactly the false settle point this was first tuned against and fixed.
function motionClipFile(out, moveSecs, holdSecs, fps = 24) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-t", String(moveSecs), "-i", `mandelbrot=size=320x180:rate=${fps}`,
    "-vf", `tpad=stop_mode=clone:stop_duration=${holdSecs}`,
    "-pix_fmt", "yuv420p",
    out,
  ]); // prettier-ignore
}

// A real moving test pattern for its whole length - no dead tail at all.
function movingClipFile(out, secs, fps = 24) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-t", String(secs), "-i", `mandelbrot=size=320x180:rate=${fps}`,
    "-pix_fmt", "yuv420p",
    out,
  ]); // prettier-ignore
}

// ---------- analyzeClip itself (server/lib/media.ts), no film/DB involved ----------

test("analyzeClip finds the settle frame where real motion freezes into a dead tail", { skip: noFfmpeg }, () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-clip-")), "settle.mp4");
  motionClipFile(out, 2, 1, 24); // 2s moving + 1s frozen @24fps = 72 frames, settle expected ~frame 48
  const a = analyzeClip(out);
  assert.ok(a, "analyzeClip should succeed with ffmpeg available");
  assert.equal(a.fps, 24);
  assert.equal(a.srcFrames, 72);
  assert.ok(a.settleSrcFrame != null, "a clip with a real dead tail should report a settle frame");
  assert.ok(Math.abs(a.settleSrcFrame - 48) <= 3, `settleFrame ${a.settleSrcFrame} should land near frame 48 (±3)`);
  assert.equal(a.motion.length, 72);
  assert.equal(a.motion[0], 0, "frame 0 has no previous frame to diff against");
  // Every frame from the settle point to the end should be part of the detected quiet tail.
  for (let i = a.settleSrcFrame; i < 72; i++) assert.ok(a.motion[i] < 1.2, `frame ${i} should read as quiet`);
});

test("analyzeClip reports no settle frame when motion runs to the very end", { skip: noFfmpeg }, () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-clip-")), "moving.mp4");
  movingClipFile(out, 2, 24);
  const a = analyzeClip(out);
  assert.ok(a);
  assert.equal(a.settleSrcFrame, null, "nothing dead to trim, so there's nothing to report");
  assert.equal(a.settleAt, null);
  assert.equal(a.playsSlow, false);
});

test("analyzeClip flags playsSlow only when the settle point is well before the clip ends", { skip: noFfmpeg }, () => {
  const settledEarly = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-clip-")), "early.mp4");
  motionClipFile(settledEarly, 1, 1, 24); // settles halfway through (ratio 0.5 < 0.6)
  const a = analyzeClip(settledEarly);
  assert.ok(a.playsSlow, "settling at the midpoint should read as a stretched/slow clip");
  assert.ok(a.playsSlowConfidence > 0);

  const settledLate = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-clip-")), "late.mp4");
  motionClipFile(settledLate, 2, 0.3, 24); // settles at ~87% through - a normal dead-tail trim, not "plays slow"
  const b = analyzeClip(settledLate);
  assert.ok(b.settleSrcFrame != null);
  assert.equal(b.playsSlow, false, "settling near the end is an ordinary tail trim, not a slow-played clip");
});

// ---------- editor.analyzeClipForClaude: caching ----------

async function motionFilm(moveSecs, holdSecs, dur) {
  const id = await film({
    format: "16:9",
    title: "Motion film",
    shots: [{ id: 1, label: "Shot 1", tier: "hero", dur, frame: emptyFrame(), clip: emptyClip() }],
  });
  const p = await raw(id);
  const rel = "clips/1.mp4";
  motionClipFile(assetPath(id, rel), moveSecs, holdSecs, 24);
  p.shots[0].clip = { ...emptyClip(), file: rel, status: "approved" };
  await writeRaw(p);
  return id;
}

test("analyzeClipForClaude caches its result and only recomputes when forced", { skip: noFfmpeg }, async () => {
  const id = await motionFilm(2, 1, 3);
  const a = await editor.analyzeClipForClaude(id, "clips/1.mp4");
  assert.ok(Math.abs(a.settleSrcFrame - 48) <= 3);

  const b = await editor.analyzeClipForClaude(id, "clips/1.mp4");
  assert.deepEqual(b, a, "an unchanged file should return the exact cached result, not a recomputed one");

  const c = await editor.analyzeClipForClaude(id, "clips/1.mp4", true);
  assert.notEqual(c.computedAt, a.computedAt, "force: true should recompute, even though the file hasn't changed");
  assert.equal(c.settleSrcFrame, a.settleSrcFrame, "recomputing an unchanged file should find the same settle point");

  const cached = await readClipCache(id, "clips/1.mp4", "motion_analysis");
  assert.equal(cached.data.computedAt, c.computedAt, "the DB cache should hold the most recent computation");
});

test("analyzeClipForClaude refuses a file that isn't really in the film", async () => {
  const id = await motionFilm(2, 1, 3);
  await assert.rejects(() => editor.analyzeClipForClaude(id, "clips/not-there.mp4"), /No media file/);
});

// ---------- editor.suggestCuts: previews by default, trims vs speed changes, undoable ----------

test(
  "suggestCuts previews a tail trim by default and only applies it with dryRun: false",
  { skip: noFfmpeg },
  async () => {
    const id = await motionFilm(2, 0.3, 3); // settles at ~87% through - a trim candidate, not a slow-play candidate
    const before = await editor.getEditForClaude(id);
    const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];
    const originalEnd = end(clip);

    const preview = await editor.suggestCuts(id, { baseRev: before.rev });
    assert.equal(preview.trims.length, 1);
    assert.equal(preview.trims[0].id, clip.id);
    assert.equal(preview.trims[0].applied, false);
    assert.equal(preview.speedChanges.length, 0, "an ordinary tail trim shouldn't also read as a slow-played clip");
    assert.equal(
      end(itemById((await editor.getEdit(id)).timeline, clip.id)),
      originalEnd,
      "nothing applied on preview",
    );
    assert.equal(preview.rev, before.rev, "a dry run never writes, so the revision doesn't move");

    const applied = await editor.suggestCuts(id, { baseRev: before.rev, dryRun: false, label: "Suggested cuts" });
    assert.equal(applied.trims[0].applied, true);
    const after = itemById((await editor.getEdit(id)).timeline, clip.id);
    assert.ok(end(after) < originalEnd, "the tail trim was actually applied");
    assert.ok(Math.abs(end(after) - framesToSeconds(applied.trims[0].toSrcFrame, 24)) < 1e-3); // fixtures are 24fps

    const history = (await editor.editStatus(id, 1)).history;
    assert.equal(history[0].by, "claude", "Claude's own history entry, same as edit_timeline's");
    assert.equal(history[0].label, "Suggested cuts");
  },
);

test(
  "suggestCuts lists a speed change but only applies it when applySpeedChanges is also asked for",
  { skip: noFfmpeg },
  async () => {
    const id = await motionFilm(1, 1, 2); // settles at the midpoint - reads as played slow
    const before = await editor.getEditForClaude(id);
    const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];

    const withoutAsk = await editor.suggestCuts(id, { baseRev: before.rev, dryRun: false });
    assert.equal(withoutAsk.speedChanges.length, 1);
    assert.equal(withoutAsk.speedChanges[0].applied, false, "a speed-up never happens without an explicit ask");
    assert.equal(itemById((await editor.getEdit(id)).timeline, clip.id).speed, 1);

    const afterAsk = await editor.suggestCuts(id, {
      baseRev: withoutAsk.rev,
      dryRun: false,
      applySpeedChanges: true,
      label: "Suggested cuts (speed)",
    });
    assert.equal(afterAsk.speedChanges[0].applied, true);
    const sped = itemById((await editor.getEdit(id)).timeline, clip.id);
    assert.ok(sped.speed > 1, "the speed-up was actually applied once explicitly asked for");
  },
);

test("suggestCuts is a no-op write when nothing needs cutting, and never touches ops it has no reason to", async () => {
  // No video item at all on the main track yet: nothing to analyze, nothing applied, no history entry added.
  const id = await film({ format: "16:9", title: "Empty film", shots: [] });
  const before = await editor.getEditForClaude(id);
  const r = await editor.suggestCuts(id, { baseRev: before.rev, dryRun: false });
  assert.equal(r.trims.length, 0);
  assert.equal(r.speedChanges.length, 0);
  assert.equal(r.rev, before.rev, "nothing to apply, so no new revision was written");
});
