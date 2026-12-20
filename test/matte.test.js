// Run with: npm test
// A character drawn in a key color comes out in an exact fill color. The originals are always kept.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { matteFilter, applyMatte, sampleColors, measureColors } from "../server/lib/media.js";
import { mattesFor } from "../server/services/matte.js";
import { applyPlan } from "../server/services/plans.js";
import { lintPlan } from "../server/services/planlint.js";
import { normalize, mergeFromPage } from "../server/services/projects.js";
import { finalFile, rawClip, matteWarning } from "../shared/frames.js";

const GREEN = { key: "#00ff00", fill: "#000000", similarity: 0.2 };
const film = (over = {}) =>
  normalize({
    id: "t",
    title: "T",
    format: "9:16",
    locations: [],
    shots: [],
    cast: [{ id: "eel", matte: GREEN }, { id: "ana" }],
    ...over,
  });
const noFfmpeg = spawnSync("ffmpeg", ["-version"]).status !== 0;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-matte-"));
const pixel = (file, x, y) => {
  // the RGB of one pixel, read back from the finished file
  const r = spawnSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    file,
    "-vf",
    `crop=2:2:${x}:${y}`,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  return [...r.stdout].slice(0, 3);
};
const SOURCE = [
  "-f",
  "lavfi",
  "-i",
  "color=c=0xc03020:s=64x64:r=24:d=0.5",
  "-vf",
  "drawbox=x=8:y=8:w=24:h=24:color=0x00ff00:t=fill",
];

test("a shot gets the mattes of the characters in its first or last frame", () => {
  const p = film();
  assert.deepEqual(mattesFor(p, { chars: ["eel"] }), [GREEN]);
  assert.deepEqual(mattesFor(p, { chars: ["ana"], endChars: ["eel"] }), [GREEN]);
  assert.deepEqual(mattesFor(p, { chars: ["ana"] }), []);
  assert.deepEqual(mattesFor(p, { chars: ["eel"], noChar: true }), []);
  assert.deepEqual(mattesFor(p, { chars: ["eel"], matte: false }), [], "a shot can opt out");
});

test("the lead can have a matte too", () => {
  const p = film({ character: { matte: GREEN } });
  assert.deepEqual(mattesFor(p, {}), [GREEN]);
});

test("a film with no matte gets none", () => {
  assert.deepEqual(mattesFor(normalize({ id: "t", title: "T", locations: [], shots: [] }), { chars: [] }), []);
});

test("the filter swaps each key color for its fill, one after another", () => {
  const f = matteFilter({ w: 64, h: 48, rate: "24/1" }, [GREEN, { key: "#ff00ff", fill: "#ffffff", similarity: 0.1 }]);
  assert.match(f, /colorkey=0x00ff00:0\.2/);
  assert.match(f, /color=c=0x000000:s=64x48:r=24\/1/);
  assert.match(f, /colorkey=0xff00ff:0\.1/);
  assert.match(f, /color=c=0xffffff/);
  assert.match(f, /\[out\]$/);
});

test("measuring counts exact fill and leftover key color", () => {
  const rgb = Buffer.from([0, 0, 0, 0, 0, 0, 0, 255, 0, 200, 40, 30]);
  assert.deepEqual(measureColors(rgb, { key: "#00ff00", fill: "#000000" }), { fillPct: 50, keyPct: 25 });
});

test("a clear swap gets no warning; a missed key or leftover color does", () => {
  assert.equal(matteWarning({ keyPct: 4, fillPct: 4, leftPct: 0 }), "");
  assert.match(matteWarning({ keyPct: 0, fillPct: 0, leftPct: 0 }), /key color wasn't found/);
  assert.match(matteWarning({ keyPct: 4, fillPct: 3, leftPct: 2 }), /left/);
  assert.equal(matteWarning(null), "");
});

test("a real picture comes out exact black where the key was, other colors untouched", { skip: noFfmpeg }, () => {
  const d = tmp(),
    src = path.join(d, "s.png"),
    out = path.join(d, "o.png");
  spawnSync("ffmpeg", ["-v", "error", "-y", ...SOURCE, "-frames:v", "1", src]);
  assert.equal(applyMatte(src, out, [GREEN]), true);
  assert.deepEqual(pixel(out, 16, 16), [0, 0, 0]);
  const other = pixel(out, 50, 50);
  assert.ok(Math.abs(other[0] - 0xc0) < 4 && Math.abs(other[1] - 0x30) < 4, `kept ${other}`);
  const before = measureColors(sampleColors(src), GREEN),
    after = measureColors(sampleColors(out), GREEN);
  assert.ok(before.keyPct > 10);
  assert.equal(after.keyPct, 0);
  assert.ok(after.fillPct > 10);
});

test("a real clip comes out exact black where the key was", { skip: noFfmpeg }, () => {
  const d = tmp(),
    src = path.join(d, "s.mp4"),
    out = path.join(d, "o.mp4");
  spawnSync("ffmpeg", ["-v", "error", "-y", ...SOURCE, "-c:v", "libx264", "-pix_fmt", "yuv420p", src]);
  assert.equal(applyMatte(src, out, [GREEN]), true);
  assert.deepEqual(pixel(out, 16, 16), [0, 0, 0]);
  const dur = f =>
    parseFloat(
      spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f], {
        encoding: "utf8",
      }).stdout,
    );
  assert.ok(Math.abs(dur(out) - dur(src)) < 0.1);
});

test("a failed swap reports false rather than leaving a broken file", { skip: noFfmpeg }, () => {
  const d = tmp(),
    bad = path.join(d, "bad.png");
  fs.writeFileSync(bad, "not a picture");
  assert.equal(applyMatte(bad, path.join(d, "o.png"), [GREEN]), false);
});

test("the finished picture is the swapped copy only while it matches the original", () => {
  assert.equal(finalFile({ file: "a.png" }), "a.png");
  assert.equal(finalFile({ file: "a.png", matted: { file: "a-matte.png", from: "a.png" } }), "a-matte.png");
  assert.equal(
    finalFile({ file: "b.png", matted: { file: "a-matte.png", from: "a.png" } }),
    "b.png",
    "a new picture never shows the old copy",
  );
  assert.equal(finalFile(null), null);
});

test("a clip's original stays findable", () => {
  const clip = { file: "c-matte.mp4", takes: [{ file: "c-matte.mp4", raw: "c.mp4" }, { file: "d.mp4" }] };
  assert.equal(rawClip(clip), "c.mp4");
  assert.equal(rawClip({ ...clip, file: "d.mp4" }), "d.mp4");
});

test("mattes and a shot's opt-out load and survive the page's save", () => {
  const p = film();
  applyPlan(p, {
    version: "v1",
    matte: GREEN,
    cast: [{ id: "eel", matte: { ...GREEN, similarity: 0.3 } }],
    shots: [{ id: 1, label: "a", matte: false }],
  });
  const saved = normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p))));
  assert.deepEqual(saved.character.matte, GREEN);
  assert.equal(saved.cast.find(c => c.id === "eel").matte.similarity, 0.3);
  assert.equal(saved.shots[0].matte, false);
});

test("the plan check stops a matte that can't work", () => {
  const errs = matte =>
    lintPlan({ cast: [{ id: "eel", matte }], shots: [] })
      .filter(x => x.level === "error")
      .map(x => x.msg)
      .join();
  assert.match(errs({ fill: "#000000" }), /no key/);
  assert.match(errs({ key: "#00ff00" }), /no fill/);
  assert.match(errs({ key: "green", fill: "#000000" }), /"green"/);
  assert.match(errs({ key: "#000000", fill: "#000000" }), /same/);
  assert.match(errs({ ...GREEN, similarity: 2 }), /similarity/);
  assert.equal(errs(GREEN), "");
  assert.match(
    lintPlan({ matte: { fill: "#000000" }, shots: [] })
      .map(x => x.msg)
      .join(),
    /no key/,
  );
});

test("the plan check reminds a moving matted character to stay flat", () => {
  const shot = motion => ({ id: 1, label: "a", tier: "hero", dur: 3, chars: ["eel"], motion });
  const warned = motion =>
    lintPlan({ motionStyle: "Short.", cast: [{ id: "eel", matte: GREEN }], shots: [shot(motion)] }).some(
      x => x.level === "warn" && /flat/.test(x.msg),
    );
  assert.ok(warned("Locked off. 0-3s: it lunges until the clip ends."));
  assert.ok(!warned("Locked off. 0-3s: the flat green shape lunges until the clip ends."));
});
