// Run with: npm test
// "Act it out": a take becomes a shot's motion reference, which the engine routes to the one model built
// to take one, whatever the shot's quality tier. Nothing here names a film or a look.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { FAL } from "../server/config.js";
import { plan, buildInput } from "../server/services/video.js";
import * as capture from "../server/services/capture.js";
import { emptyFrame } from "../server/services/projects.js";

const noFfmpeg = spawnSync("ffmpeg", ["-version"]).status !== 0;

const approvedFrame = file => ({ ...emptyFrame(), file, status: "approved" });
const baseShot = (over = {}) => ({
  id: 1,
  label: "a",
  tier: "standard",
  dur: 4,
  endFrame: "none",
  motion: "She turns to face the window.",
  frame: approvedFrame("keyframes/1.png"),
  end: emptyFrame(),
  mid: [],
  reference: null,
  ...over,
});

// A tiny real clip (lavfi, a couple of seconds, no audio), so normalize()/setTrim() run ffmpeg for real rather than
// mocking it away: the whole point of this feature is that a phone's odd container/codec comes out playable.
function tinyClip(seconds = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-reftest-"));
  const file = path.join(dir, "in.mp4");
  spawnSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `testsrc=duration=${seconds}:size=320x240:rate=10`,
    "-pix_fmt",
    "yuv420p",
    file,
  ]);
  return fs.readFileSync(file);
}

// ---------- config: the model list's own capability field (pattern from the middleParam/maxMiddle approach) ----------
test("only the motion model takes a reference; every other model's motionRef is null", () => {
  assert.ok(FAL.models.motion.motionRef);
  assert.equal(typeof FAL.models.motion.motionRef.param, "string");
  assert.equal(FAL.models.fast.motionRef, null);
  assert.equal(FAL.models.endframe.motionRef, null);
  assert.equal(FAL.models.hero.motionRef, null);
  assert.equal(FAL.models.acting.motionRef, null);
});

// ---------- routing: a reference overrides the tier, whatever tier the shot is set to ----------
test("plan() routes a shot with a reference to the motion model regardless of its quality tier", () => {
  for (const tier of ["standard", "hero", "acting"]) {
    const s = baseShot({ tier, reference: { seconds: 5, trimStart: 0, trimEnd: 5 } });
    const p = plan(s);
    assert.equal(p.key, "motion");
    assert.equal(p.model.id, FAL.models.motion.id);
  }
});

test("plan() ignores a reference on a still shot (no model animates a still)", () => {
  const s = baseShot({ tier: "still", reference: { seconds: 5, trimStart: 0, trimEnd: 5 } });
  assert.equal(plan(s).key, null);
});

test("plan() falls back to the normal tier routing with no reference attached", () => {
  const s = baseShot({ tier: "hero" });
  assert.equal(plan(s).key, "hero");
});

test("the motion model's price includes its flat identity-boost fee on top of the per-second rate", () => {
  const s = baseShot({ reference: { seconds: 5, trimStart: 0, trimEnd: 5 } });
  const p = plan(s);
  const expected = Math.round((5 * FAL.models.motion.perSecond + FAL.models.motion.extraFlat) * 1000) / 1000;
  assert.equal(p.cost, expected);
});

// ---------- buildInput: a model with no motionRef never gets asked to take one ----------
test("buildInput never sets a motion-reference param on a model that doesn't take one", () => {
  const s = baseShot();
  const input = buildInput(FAL.models.fast, { prompt: "x", start: "keyframes/1.png" }, 4, s);
  assert.equal("video_url" in input, false);
});

// ---------- capture.ts: normalize, trim, attach, detach (real ffmpeg) ----------
test("attach, trim and remove: the shot's reference round-trips through real ffmpeg", { skip: noFfmpeg }, async () => {
  const id = await film({ shots: [baseShot()] });
  const buffer = tinyClip(4);
  let p = await capture.receiveUpload(id, 1, { buffer, mime: "video/mp4" }, "upload");
  let s = p.shots.find(x => x.id === 1);
  assert.ok(s.reference, "a reference is attached");
  assert.equal(s.reference.source, "upload");
  assert.ok(s.reference.seconds > 0 && s.reference.seconds <= capture.MAX_SECONDS);
  assert.equal(s.reference.trimStart, 0);
  assert.ok(s.reference.asset.startsWith("refs/"));
  const rawFile = s.reference.raw;

  p = await capture.setTrim(id, 1, 0.5, Math.min(1.5, s.reference.seconds));
  s = p.shots.find(x => x.id === 1);
  assert.equal(s.reference.raw, rawFile, "re-trimming never replaces the original capture");
  assert.ok(Math.abs(s.reference.seconds - 1) < 0.3, "the trimmed length matches the handles");

  p = await capture.remove(id, 1);
  s = p.shots.find(x => x.id === 1);
  assert.equal(s.reference, null, "detaching reverts the shot to normal");
});

test("a take longer than the hard cap is cut, not refused", { skip: noFfmpeg }, async () => {
  const id = await film({ shots: [baseShot({ id: 2 })] });
  const buffer = tinyClip(capture.MAX_SECONDS + 5);
  const p = await capture.receiveUpload(id, 2, { buffer, mime: "video/mp4" }, "laptop");
  const s = p.shots.find(x => x.id === 2);
  assert.ok(s.reference.seconds <= capture.MAX_SECONDS + 0.5);
});

test("an upload that isn't a video is refused", async () => {
  const id = await film({ shots: [baseShot({ id: 3 })] });
  await assert.rejects(
    () => capture.receiveUpload(id, 3, { buffer: Buffer.from("not a video"), mime: "image/png" }, "upload"),
    /isn't a video/,
  );
});

// ---------- phone capture tokens: scoped, one shot, one hour, one use ----------
test("a capture token names exactly the shot it was issued for, and only while unused", () => {
  const { token } = capture.issueToken("film-x", 7);
  assert.deepEqual(capture.tokenShot(token), { film: "film-x", shot: 7 });
  capture.consumeToken(token);
  assert.equal(capture.tokenShot(token), null, "a used token reads the same as an unknown one");
});

test("an unknown token is refused the same way an expired one would be", () => {
  assert.equal(capture.tokenShot("not-a-real-token"), null);
});
