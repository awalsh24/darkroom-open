// Run with: npm test
// Move something inside a picture. The pixel math (server/lib/media.ts) is tested directly against small
// synthetic pictures; the pipeline (server/services/moves.ts) is tested end to end against a sandbox film, in test
// mode, the same way money-paths.test.js tests images.generate.
import { film, shot } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  padBox,
  imageDims,
  maskBBox,
  growMask,
  featherMask,
  cutoutImage,
  pasteBack,
  pasteRegion,
  unchangedOutside,
} from "../server/lib/media.js";
import { mockMask, mockFlat } from "../server/providers/mock.js";
import { assetPath, emptyFrame, emptyClip } from "../server/services/projects.js";
import * as moves from "../server/services/moves.js";
import { listGenerations } from "../server/store/records.js";

const noFfmpeg = spawnSync("ffmpeg", ["-version"]).status !== 0;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-moves-test-"));
const write = (dir, name, buf) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, buf);
  return file;
};
// Raw RGB of one pixel, read back from a finished file (same technique test/matte.test.js already uses).
const pixel = file => {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return [r.stdout[0], r.stdout[1], r.stdout[2]];
};

// ---------- pure geometry ----------
test("padBox grows a box but never past the picture's edge", () => {
  assert.deepEqual(padBox({ x: 10, y: 10, w: 5, h: 5 }, 3, { w: 100, h: 100 }), { x: 7, y: 7, w: 11, h: 11 });
  assert.deepEqual(padBox({ x: 1, y: 1, w: 2, h: 2 }, 10, { w: 20, h: 20 }), { x: 0, y: 0, w: 13, h: 13 });
});

// ---------- pixel math (needs ffmpeg) ----------
test("maskBBox finds exactly the white rectangle mockMask drew", { skip: noFfmpeg }, () => {
  const dir = tmp();
  try {
    const mask = write(dir, "mask.png", mockMask(160, 90, 40, 30, 30, 20));
    assert.deepEqual(maskBBox(mask), { x: 25, y: 20, w: 30, h: 20 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("growMask makes the white area bigger on every side", { skip: noFfmpeg }, () => {
  const dir = tmp();
  try {
    const mask = write(dir, "mask.png", mockMask(160, 90, 80, 45, 30, 20));
    const grown = path.join(dir, "grown.png");
    assert.ok(growMask(mask, grown, 4));
    const before = maskBBox(mask),
      after = maskBBox(grown);
    assert.ok(after.w > before.w && after.h > before.h);
    assert.ok(after.x < before.x && after.y < before.y);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("featherMask still decodes to the same picture size", { skip: noFfmpeg }, () => {
  const dir = tmp();
  try {
    const mask = write(dir, "mask.png", mockMask(160, 90, 80, 45, 30, 20));
    const soft = path.join(dir, "soft.png");
    assert.ok(featherMask(mask, soft, 3));
    assert.deepEqual(imageDims(soft), { w: 160, h: 90 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cutoutImage lifts exactly the masked rectangle, cropped to its box", { skip: noFfmpeg }, () => {
  const dir = tmp();
  try {
    // The same rectangle in both: the picture (a white thing on black) and the mask that selects it.
    const base = write(dir, "base.png", mockMask(160, 90, 40, 30, 30, 20));
    const mask = base;
    const box = maskBBox(mask);
    const cut = path.join(dir, "cut.png");
    assert.ok(cutoutImage(base, mask, box, cut));
    assert.deepEqual(imageDims(cut), { w: box.w, h: box.h });
    assert.deepEqual(pixel(cut), [255, 255, 255]); // the rectangle was white, fully inside its own box
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "pasteBack: paste-back guard — pixels outside the hole and the new spot are byte-identical",
  { skip: noFfmpeg },
  () => {
    const dir = tmp();
    try {
      const W = 160,
        H = 90;
      const base = write(dir, "base.png", mockMask(W, H, 40, 30, 30, 20)); // a white thing at (25,20,30,20)
      const origBox = maskBBox(base);
      const erasedBg = write(dir, "erased.png", mockFlat(W, H, [0, 0, 0])); // stands in for the filled hole: flat black
      const cut = path.join(dir, "cut.png");
      assert.ok(cutoutImage(base, base, origBox, cut));

      const place = { x: 100, y: 50, w: origBox.w, h: origBox.h };
      const out = path.join(dir, "out.png");
      assert.ok(pasteBack(erasedBg, cut, place, out));

      // The thing landed at its new spot...
      const newSpotCrop = path.join(dir, "new-spot.png");
      spawnSync("ffmpeg", [
        "-v",
        "error",
        "-y",
        "-i",
        out,
        "-vf",
        `crop=2:2:${place.x + 5}:${place.y + 5}`,
        "-frames:v",
        "1",
        newSpotCrop,
      ]);
      assert.deepEqual(pixel(newSpotCrop), [255, 255, 255]);

      // ...and everywhere outside the old hole and the new spot, out.png is exactly erasedBg: the paste-back guard.
      assert.equal(unchangedOutside(erasedBg, out, [place]), true);
      // A too-small allowed region (missing the actual paste) must be caught, not waved through.
      assert.equal(unchangedOutside(erasedBg, out, [{ x: 0, y: 0, w: 1, h: 1 }]), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "pasteRegion only ever changes the one band it's given, even from a differently-sized overlay",
  { skip: noFfmpeg },
  () => {
    const dir = tmp();
    try {
      const base = write(dir, "base.png", mockFlat(160, 90, [10, 10, 10]));
      const overlay = write(dir, "overlay.png", mockFlat(40, 22, [250, 250, 250])); // a different size, like Gemini's reply
      const region = { x: 20, y: 20, w: 30, h: 15 };
      const out = path.join(dir, "out.png");
      assert.ok(pasteRegion(base, overlay, region, out, { w: 160, h: 90 }));
      assert.equal(unchangedOutside(base, out, [region]), true);
      const inBand = path.join(dir, "in-band.png");
      spawnSync("ffmpeg", [
        "-v",
        "error",
        "-y",
        "-i",
        out,
        "-vf",
        `crop=2:2:${region.x + 5}:${region.y + 5}`,
        "-frames:v",
        "1",
        inBand,
      ]);
      assert.deepEqual(pixel(inBand), [250, 250, 250]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

// ---------- the pipeline, end to end, in test mode ----------
const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };
const picture = file => ({ ...emptyFrame(), file, status: "approved", versions: [{ file }] });
function writeTestFrame(id, file) {
  fs.mkdirSync(path.dirname(assetPath(id, file)), { recursive: true });
  fs.writeFileSync(assetPath(id, file), mockMask(320, 180));
}

test("move doesn't work on a kind with no Frame (sheets, props)", { skip: noFfmpeg }, async () => {
  await assert.rejects(
    () => moves.previewSegment("nope", "sheet", "main", { word: "x" }),
    e => e.status === 400,
  );
});

test("over budget, finding a thing to move is refused before anything is sent", { skip: noFfmpeg }, async () => {
  const id = await film({
    budget: 1,
    spent: 1,
    shots: [{ ...SHOT, frame: picture("keyframes/1.png"), clip: emptyClip() }],
  });
  writeTestFrame(id, "keyframes/1.png");
  await assert.rejects(
    () => moves.previewSegment(id, "kf", 1, { point: { x: 0.5, y: 0.5 } }),
    e => e.status === 402,
  );
  assert.equal((await listGenerations(id)).length, 0);
});

test(
  "segment finds a mask and logs it as its own generation, even before anything is moved",
  { skip: noFfmpeg },
  async () => {
    const id = await film({ shots: [{ ...SHOT, frame: picture("keyframes/2.png"), clip: emptyClip() }] });
    writeTestFrame(id, "keyframes/2.png");
    const seg = await moves.previewSegment(id, "kf", 1, { point: { x: 0.5, y: 0.5 } });
    assert.ok(seg.maskFile);
    assert.ok(seg.box.w > 0 && seg.box.h > 0 && seg.box.w <= 1 && seg.box.h <= 1);
    const [g] = await listGenerations(id);
    assert.equal(g.mode, "move-segment");
    assert.equal(g.kind, "kf");
    assert.equal(Number(g.cost), 0); // test mode never charges
  },
);

// The page always sends what it last saw on the picture (expectedFile/expectedRev), captured when Move was opened —
// before Segment even ran. These helpers stand in for that.
const expectedOf = frame => ({ expectedFile: frame.file, expectedRev: frame.rev });
const frameOf = async id => (await shot(id)).frame;

test(
  "move saves a new 'Moved' version, logs one generation, and defaults Match light on",
  { skip: noFfmpeg },
  async () => {
    const id = await film({ shots: [{ ...SHOT, frame: picture("keyframes/3.png"), clip: emptyClip() }] });
    writeTestFrame(id, "keyframes/3.png");
    const before = await frameOf(id);
    const seg = await moves.previewSegment(id, "kf", 1, { point: { x: 0.5, y: 0.5 } });

    const project = await moves.move(id, "kf", 1, {
      maskFile: seg.maskFile,
      place: { x: 0.02, y: 0.02, scale: 1 },
      ...expectedOf(before),
    });
    const after = project.shots.find(s => s.id === 1).frame;

    assert.equal(after.status, "review"); // a move always waits for review, like any other change
    assert.equal(after.lastChange, "Moved");
    assert.notEqual(after.file, before.file);
    assert.ok(after.versions.some(v => v.how === "Moved"));
    assert.ok(after.versions.some(v => v.file === before.file)); // the old picture is kept, in Earlier versions

    const gens = await listGenerations(id);
    const moveRow = gens.find(g => g.mode === "move");
    assert.ok(moveRow, "expected a 'move' generation record");
    assert.equal(moveRow.params.blend, true);
    assert.equal(moveRow.params.outsideUnchanged, true);
    assert.ok(Number(moveRow.cost) >= 0);
  },
);

test("Match light can be turned off", { skip: noFfmpeg }, async () => {
  const id = await film({ shots: [{ ...SHOT, frame: picture("keyframes/4.png"), clip: emptyClip() }] });
  writeTestFrame(id, "keyframes/4.png");
  const before = await frameOf(id);
  const seg = await moves.previewSegment(id, "kf", 1, { point: { x: 0.5, y: 0.5 } });
  await moves.move(id, "kf", 1, {
    maskFile: seg.maskFile,
    place: { x: 0.02, y: 0.02, scale: 1 },
    blend: false,
    ...expectedOf(before),
  });
  const [, moveRow] = await listGenerations(id);
  assert.equal(moveRow.params.blend, false);
  assert.equal(moveRow.provider, "fal");
});

test(
  "two quick Moves on one picture apply once: the second is refused as already being made",
  { skip: noFfmpeg },
  async () => {
    const id = await film({ shots: [{ ...SHOT, frame: picture("keyframes/5.png"), clip: emptyClip() }] });
    writeTestFrame(id, "keyframes/5.png");
    const before = await frameOf(id);
    const seg = await moves.previewSegment(id, "kf", 1, { point: { x: 0.5, y: 0.5 } });
    const body = { maskFile: seg.maskFile, place: { x: 0.02, y: 0.02, scale: 1 }, ...expectedOf(before) };
    const [a, b] = await Promise.allSettled([moves.move(id, "kf", 1, body), moves.move(id, "kf", 1, body)]);
    const fulfilled = [a, b].filter(x => x.status === "fulfilled");
    const rejected = [a, b].find(x => x.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.reason.status, 409);
  },
);

test(
  "a picture that moved on since Move was opened (an upload got there first) refuses the stale move",
  { skip: noFfmpeg },
  async () => {
    const id = await film({ shots: [{ ...SHOT, frame: picture("keyframes/6.png"), clip: emptyClip() }] });
    writeTestFrame(id, "keyframes/6.png");
    const before = await frameOf(id); // what the page saw when Move was opened
    const seg = await moves.previewSegment(id, "kf", 1, { point: { x: 0.5, y: 0.5 } });
    const images = await import("../server/services/images.js");
    await images.upload(id, "kf", 1, `data:image/png;base64,${mockMask(320, 180).toString("base64")}`); // lands first
    await assert.rejects(
      () =>
        moves.move(id, "kf", 1, {
          maskFile: seg.maskFile,
          place: { x: 0.02, y: 0.02, scale: 1 },
          ...expectedOf(before),
        }),
      e => e.status === 409,
    );
  },
);
