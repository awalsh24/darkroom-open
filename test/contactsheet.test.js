// Run with: npm test
// One small tiled picture of many pictures, each labelled, so Claude can see a whole film at once.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { contactSheet, paintLabel, sheetLayout } from "../server/lib/contactsheet.js";
import { hasFfmpeg } from "../server/services/exporter.js";
import { imageSize } from "../server/lib/media.js";
import { mockImage } from "../server/providers/mock.js";

const noFfmpeg = !hasFfmpeg() && "needs ffmpeg";

test("tiles are about 240 px on their long side, in the film's shape, laid out near square", () => {
  assert.deepEqual(sheetLayout(40, 16 / 9), { cols: 5, rows: 8, tileW: 240, tileH: 136 });
  assert.deepEqual(sheetLayout(40, 9 / 16), { cols: 9, rows: 5, tileW: 136, tileH: 240 });
  assert.deepEqual(sheetLayout(1, 16 / 9), { cols: 1, rows: 1, tileW: 240, tileH: 136 });
  assert.ok(sheetLayout(300, 9 / 16).cols <= 12, "never too wide to read");
});

test("a label is light text on a dark box in the tile's top-left corner", () => {
  const w = 60,
    h = 40,
    rgb = Buffer.alloc(w * h * 3, 128);
  paintLabel(rgb, w, h, "17");
  const px = (x, y) => [...rgb.subarray((y * w + x) * 3, (y * w + x) * 3 + 3)];
  const box = [];
  for (let y = 0; y < 20; y++) for (let x = 0; x < 30; x++) box.push(px(x, y));
  assert.ok(
    box.some(c => c.every(v => v > 220)),
    "text",
  );
  assert.ok(
    box.some(c => c.every(v => v < 40)),
    "box",
  );
  assert.deepEqual(px(w - 1, h - 1), [128, 128, 128], "the rest of the picture is untouched");
  assert.throws(() => paintLabel(rgb, w, h, "x!"), /can't draw/);
});

test("the sheet tiles every picture, labelled, and marks a missing one", { skip: noFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-sheet-test-"));
  try {
    const files = [1, 2, 3].map(n => {
      const f = path.join(dir, `${n}.png`);
      fs.writeFileSync(f, mockImage(320, 180));
      return f;
    });
    const tiles = [
      ...files.map((file, i) => ({ label: String(i + 1), file })),
      { label: "4", file: null },
      { label: "5", file: path.join(dir, "gone.png") },
    ];
    const jpg = await contactSheet(tiles, 16 / 9);
    assert.ok(jpg && jpg[0] === 0xff && jpg[1] === 0xd8, "a JPEG");
    const { cols, rows, tileW, tileH } = sheetLayout(5, 16 / 9);
    assert.deepEqual(imageSize(jpg), { w: cols * tileW, h: rows * tileH });
    assert.ok(jpg.length < 200_000, `small: ${jpg.length}`);
    // Decode it back: the first tile's corner holds its label.
    const W = cols * tileW,
      r = spawnSync("ffmpeg", ["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {
        input: jpg,
        maxBuffer: 1 << 26,
      });
    const px = (x, y) => [...r.stdout.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)];
    const corner = [];
    for (let y = 0; y < 22; y++) for (let x = 0; x < 30; x++) corner.push(px(x, y));
    assert.ok(
      corner.some(c => c.every(v => v > 200)),
      "label text",
    );
    assert.ok(
      corner.some(c => c.every(v => v < 50)),
      "label box",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no pictures, no sheet", async () => {
  await assert.rejects(contactSheet([], 16 / 9), /No pictures/);
});

test("making a sheet leaves the server free to answer meanwhile", { skip: noFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-sheet-test-"));
  try {
    const file = path.join(dir, "1.png");
    fs.writeFileSync(file, mockImage(320, 180));
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    try {
      await contactSheet(
        Array.from({ length: 8 }, (_, i) => ({ label: String(i + 1), file })),
        16 / 9,
      );
    } finally {
      clearInterval(timer);
    }
    assert.ok(ticks > 0, "the event loop ran while ffmpeg worked");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
