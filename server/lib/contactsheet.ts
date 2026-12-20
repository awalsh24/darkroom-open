// A contact sheet: many pictures tiled into one small JPEG, each labelled in its top-left corner, so a whole film fits
// in one look. ffmpeg reads and scales each picture and tiles them (its tile filter); the labels are drawn here from a
// tiny built-in font, because Homebrew's ffmpeg has no drawtext. Nothing is written to disk: pictures go in and the
// JPEG comes out through pipes. Knows nothing about films: it takes labels and files. Callers check for ffmpeg first
// (hasFfmpeg) so they can say how to install it. ffmpeg runs asynchronously, a few at a time, each with a time limit:
// the MCP is served from Darkroom's own server, which must keep answering the page while a sheet is made.
import { spawn } from "node:child_process";

export interface SheetTile {
  label: string;
  file: string | null; // null: no picture yet (a blank tile with its label)
}
export interface SheetLayout {
  cols: number;
  rows: number;
  tileW: number;
  tileH: number;
}

const LONG_SIDE = 240,
  MAX_COLS = 12,
  BLANK = 0x1a, // a tile with no picture
  MISSING = 0x55, // a picture that couldn't be read
  JPEG_QUALITY = "4", // ffmpeg's -q:v, 2 (best) to 31
  MAX_BYTES = 1 << 28,
  TILE_TIMEOUT_MS = 20_000, // reading and scaling one picture
  SHEET_TIMEOUT_MS = 60_000, // tiling and encoding the sheet
  PARALLEL = 4;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

// Tiles in the pictures' shape (aspect = width / height), about `longSide` px on the long side (default 240,
// LONG_SIDE), in a grid near square. A caller with a zoomed-in crop (render_frames' zoom) passes a
// bigger longSide, since a crop already spends its tile budget on the subject rather than the whole frame.
export function sheetLayout(count: number, aspect: number, longSide: number = LONG_SIDE): SheetLayout {
  const tileW = aspect >= 1 ? longSide : even(longSide * aspect),
    tileH = aspect >= 1 ? even(longSide / aspect) : longSide,
    cols = Math.min(MAX_COLS, Math.max(1, Math.min(count, Math.ceil(Math.sqrt((count * tileH) / tileW)))));
  return { cols, rows: Math.max(1, Math.ceil(count / cols)), tileW, tileH };
}

// A 5 × 7 pixel font: each glyph is seven rows of five bits.
const FONT: Record<string, number[]> = {
  "0": [14, 17, 19, 21, 25, 17, 14],
  "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 2, 4, 8, 31],
  "3": [31, 2, 4, 2, 1, 17, 14],
  "4": [2, 6, 10, 18, 31, 2, 2],
  "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14],
  "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
  " ": [0, 0, 0, 0, 0, 0, 0],
  "-": [0, 0, 0, 31, 0, 0, 0],
  ".": [0, 0, 0, 0, 0, 0, 4],
  "?": [14, 17, 1, 2, 4, 0, 4],
  E: [31, 16, 16, 30, 16, 16, 31],
  N: [17, 25, 21, 19, 17, 17, 17],
  D: [28, 18, 17, 17, 17, 18, 28],
};
const SCALE = 2,
  GAP = 1,
  PAD = 3;

// Draw a label (digits, space, "-", ".", "?", E, N, D) as light text on a dark box at the top-left of an RGB picture.
export function paintLabel(rgb: Buffer, w: number, h: number, text: string) {
  const bad = [...text].filter(ch => !FONT[ch]);
  if (bad.length) throw new Error(`The contact sheet can't draw "${bad.join("")}" in a label.`);
  const cell = (5 + GAP) * SCALE,
    boxW = Math.min(w, PAD * 2 + text.length * cell - GAP * SCALE),
    boxH = Math.min(h, PAD * 2 + 7 * SCALE);
  const set = (x: number, y: number, v: number) => {
    if (x < w && y < h) rgb.fill(v, (y * w + x) * 3, (y * w + x) * 3 + 3);
  };
  for (let y = 0; y < boxH; y++) for (let x = 0; x < boxW; x++) set(x, y, 0);
  [...text].forEach((ch, i) =>
    FONT[ch].forEach((bits, row) => {
      for (let col = 0; col < 5; col++)
        if (bits & (16 >> col))
          for (let dy = 0; dy < SCALE; dy++)
            for (let dx = 0; dx < SCALE; dx++) set(PAD + i * cell + col * SCALE + dx, PAD + row * SCALE + dy, 255);
    }),
  );
}

// Run ffmpeg with optional stdin, collecting stdout. Killed after `timeout` ms or past MAX_BYTES of output.
function ffmpeg(args: string[], timeout: number, input?: Buffer): Promise<{ ok: boolean; out: Buffer; why: string }> {
  return new Promise(resolve => {
    const child = spawn("ffmpeg", args, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    const out: Buffer[] = [],
      err: Buffer[] = [];
    let size = 0,
      why = "",
      settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, out: Buffer.concat(out), why: why || Buffer.concat(err).toString().trim() });
    };
    const timer = setTimeout(() => {
      why = `ffmpeg took longer than ${timeout / 1000} s`;
      child.kill("SIGKILL");
    }, timeout);
    child.stdout?.on("data", (b: Buffer) => {
      size += b.length;
      if (size > MAX_BYTES) {
        why = "ffmpeg's output was too large";
        child.kill("SIGKILL");
      } else out.push(b);
    });
    child.stderr?.on("data", (b: Buffer) => err.push(b));
    child.on("error", e => {
      why = why || e.message;
      finish(false);
    });
    child.on("close", code => finish(code === 0 && !why));
    if (input && child.stdin) {
      child.stdin.on("error", () => {}); // ffmpeg quit early; its exit code and stderr say why
      child.stdin.end(input);
    }
  });
}

// One picture as raw RGB at the tile's size, letterboxed to keep its shape. null when ffmpeg can't read it.
async function tilePixels(file: string, { tileW, tileH }: SheetLayout): Promise<Buffer | null> {
  const vf =
    `scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,` +
    `pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2:color=black`;
  const r = await ffmpeg(
    ["-v", "error", "-i", file, "-vf", vf, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    TILE_TIMEOUT_MS,
  );
  return r.ok && r.out.length === tileW * tileH * 3 ? r.out : null;
}

// fn over items, at most `n` at once, results in the items' order.
async function inBatches<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += n) out.push(...(await Promise.all(items.slice(i, i + n).map(fn))));
  return out;
}

// The sheet as JPEG bytes, tiles left to right, top to bottom.
export async function contactSheet(tiles: SheetTile[], aspect: number, longSide?: number): Promise<Buffer> {
  if (!tiles.length) throw new Error("No pictures to put on a contact sheet.");
  const layout = sheetLayout(tiles.length, aspect, longSide),
    { cols, rows, tileW, tileH } = layout,
    size = tileW * tileH * 3;
  const frames = await inBatches(tiles, PARALLEL, async t => {
    const px = t.file ? await tilePixels(t.file, layout) : null,
      rgb = px ?? Buffer.alloc(size, t.file ? MISSING : BLANK);
    paintLabel(rgb, tileW, tileH, px || !t.file ? t.label : `${t.label} ?`);
    return rgb;
  });
  // The grid's empty places after the last tile.
  const fill = Array.from({ length: cols * rows - tiles.length }, () => Buffer.alloc(size, BLANK));
  const r = await ffmpeg(
    [
      "-v",
      "error",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-s",
      `${tileW}x${tileH}`,
      "-i",
      "-",
      "-vf",
      `tile=${cols}x${rows},format=yuvj420p`,
      "-frames:v",
      "1",
      "-q:v",
      JPEG_QUALITY,
      "-f",
      "image2pipe",
      "-c:v",
      "mjpeg",
      "-",
    ],
    SHEET_TIMEOUT_MS,
    Buffer.concat([...frames, ...fill]),
  );
  if (!r.ok || !r.out.length) throw new Error(`ffmpeg couldn't make the contact sheet: ${r.why || "no output"}`);
  return r.out;
}
