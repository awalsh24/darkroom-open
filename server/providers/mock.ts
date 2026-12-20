// Test-mode media, so the whole pipeline can run with DARKROOM_MOCK=1 and spend nothing.
import zlib from "node:zlib";

function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function crc32(buf: Buffer) {
  let c,
    crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return crc ^ 0xffffffff;
}

// An 8-bit RGB PNG, w x h, every pixel from `pixel(x, y)`. Shared by every mock image below, so a mask, a flat fill
// and a random picture are all read back by the same code that reads a real one.
function pngFromPixels(w: number, h: number, pixel: (x: number, y: number) => [number, number, number]) {
  const row = (y: number) => {
    const r = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) r.set(pixel(x, y), 1 + x * 3);
    return r;
  };
  const raw = Buffer.concat(Array.from({ length: h }, (_, y) => row(y)));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// A flat-color PNG in a random color (640x360 by default; 360x640 for vertical films). Big enough on both sides to
// clear a real video model's minimum frame size (server/services/video.ts MIN_CLIP_FRAME_PX), so a mock-made frame
// can stand in for a clip's start/end frame in a test without tripping that check the way the old 320x180 did.
export function mockImage(w = 640, h = 360) {
  const [r, g, b] = [80 + Math.random() * 150, 40 + Math.random() * 120, 60 + Math.random() * 150].map(Math.round) as [
    number,
    number,
    number,
  ];
  return pngFromPixels(w, h, () => [r, g, b]);
}

// A deterministic rectangular mask (white = selected, black = everything else) standing in for SAM 3 in test mode:
// a fixed-size box centered on the click (or the picture's middle, for a word prompt), so route tests and the move
// pipeline run free and land on the exact same pixels every time.
export function mockMask(
  w: number,
  h: number,
  cx = w / 2,
  cy = h / 2,
  bw = Math.max(8, Math.round(w * 0.2)),
  bh = Math.max(8, Math.round(h * 0.2)),
) {
  const x0 = Math.max(0, Math.min(w - bw, Math.round(cx - bw / 2))),
    y0 = Math.max(0, Math.min(h - bh, Math.round(cy - bh / 2)));
  return pngFromPixels(w, h, (x, y) =>
    x >= x0 && x < x0 + bw && y >= y0 && y < y0 + bh ? [255, 255, 255] : [0, 0, 0],
  );
}

// A flat fill standing in for an erased hole or a filled picture in test mode: the same picture every time (not
// random), so a paste-back guard test sees identical bytes outside the edit on a repeat run.
export function mockFlat(w = 320, h = 180, rgb: [number, number, number] = [120, 110, 130]) {
  return pngFromPixels(w, h, () => rgb);
}
