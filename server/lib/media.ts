// Reading facts about media files with ffprobe (installed with ffmpeg). Returns null when it isn't available.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// A video without its sound, picture untouched (no re-encode). null when ffmpeg isn't available or fails.
export function stripAudio(buffer: Buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-"));
  try {
    const src = path.join(dir, "in.mp4"),
      out = path.join(dir, "out.mp4");
    fs.writeFileSync(src, buffer);
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-map", "0:v", "-c", "copy", out]);
    return r.status === 0 ? fs.readFileSync(out) : null;
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The inverse of stripAudio: a video's own audio track, pulled out and re-encoded to mp3 - MMAudio
// mixes its generated sound back into a video container instead of returning a separate audio file. null when
// ffmpeg isn't available, the file has no audio stream, or anything about the extraction fails.
export function extractAudio(buffer: Buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-"));
  try {
    const src = path.join(dir, "in.mp4"),
      out = path.join(dir, "out.mp3");
    fs.writeFileSync(src, buffer);
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-vn", "-c:a", "libmp3lame", "-q:a", "2", out]);
    return r.status === 0 ? fs.readFileSync(out) : null;
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const hex = (c: string) => `0x${String(c).replace("#", "").toLowerCase()}`;

// Swap each matte's key color for its fill: key the color out, then lay the rest over a solid fill.
export interface Matte {
  key: string;
  fill: string;
  similarity?: number;
  blend?: number;
}

export function matteFilter({ w, h, rate }: { w: number; h: number; rate: string }, mattes: Matte[]) {
  let from = "0:v";
  const steps = mattes.map((m, i) => {
    const step =
      `[${from}]format=rgba,colorkey=${hex(m.key)}:${m.similarity ?? 0.2}:${m.blend ?? 0.02}[k${i}];` +
      `color=c=${hex(m.fill)}:s=${w}x${h}:r=${rate}[f${i}];[f${i}][k${i}]overlay=shortest=1:format=rgb[o${i}]`;
    from = `o${i}`;
    return step;
  });
  return `${steps.join(";")};[${from}]format=rgb24[out]`;
}

function streamInfo(file: string) {
  const r = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,r_frame_rate",
      "-of",
      "csv=p=0",
      file,
    ],
    { encoding: "utf8" },
  );
  const [w, h, rate] = String(r.stdout || "")
    .trim()
    .split(",");
  return r.status === 0 && Number(w) > 0 ? { w: Number(w), h: Number(h), rate } : null;
}

// Write a copy of a picture or clip with its mattes applied. false when ffmpeg isn't available or fails. Clips get a
// near-lossless encode, and no sound.
export function applyMatte(src: string, out: string, mattes: Matte[]) {
  try {
    const info = streamInfo(src);
    if (!info) return false;
    const video = out.endsWith(".mp4");
    const encode = video
      ? ["-c:v", "libx264", "-crf", "12", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-an"]
      : ["-frames:v", "1"];
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      src,
      "-filter_complex",
      matteFilter(info, mattes),
      "-map",
      "[out]",
      ...encode,
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// Crop a clip to a region of itself (box: fractions of its own pixels, the same convention Move's box uses),
// scaled to the film's frame size - the clip-card equivalent of Frames' Crop (web/js/components/crop.ts), ffmpeg's
// instead of a canvas's. `-c:a copy` carries the clip's own audio through untouched (there usually isn't any this
// early - stripAudio above already removed the model's own track); only the picture is re-encoded. false when
// ffmpeg isn't available, the source has no video stream, or the encode fails.
export function cropVideo(
  src: string,
  box: { x: number; y: number; w: number; h: number },
  target: { w: number; h: number },
  out: string,
): boolean {
  try {
    const info = streamInfo(src);
    if (!info) return false;
    const x = Math.max(0, Math.min(info.w - 1, Math.round(box.x * info.w))),
      y = Math.max(0, Math.min(info.h - 1, Math.round(box.y * info.h))),
      w = Math.max(2, Math.min(info.w - x, Math.round(box.w * info.w))),
      h = Math.max(2, Math.min(info.h - y, Math.round(box.h * info.h)));
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      src,
      "-vf",
      `crop=${w}:${h}:${x}:${y},scale=${target.w}:${target.h}:flags=lanczos`,
      "-c:v",
      "libx264",
      "-crf",
      "12",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "copy",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// Raw RGB pixels sampled from a picture or clip, small enough to count quickly. null when ffmpeg can't read it.
export function sampleColors(file: string) {
  // Clips are sampled twice a second. A picture has one frame, which a frame-rate filter would drop.
  const scale = "scale=160:-2:flags=neighbor",
    vf = file.endsWith(".mp4") ? `fps=2,${scale}` : scale;
  const r = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-vf", vf, "-frames:v", "8", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { maxBuffer: 1 << 26 },
  );
  return r.status === 0 && r.stdout.length ? r.stdout : null;
}

// What share of the pixels is the exact fill, and what share is still close to the key color. Percentages.
const FILL_TOLERANCE = 3,
  KEY_TOLERANCE = 40;
export function measureColors(rgb: Uint8Array, { key, fill }: { key: string; fill: string }) {
  const color = (c: string) => {
    const n = parseInt(String(c).replace("#", ""), 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  };
  const near = (i: number, c: number[], tol: number) =>
    Math.abs(rgb[i] - c[0]) <= tol && Math.abs(rgb[i + 1] - c[1]) <= tol && Math.abs(rgb[i + 2] - c[2]) <= tol;
  const k = color(key),
    f = color(fill),
    total = Math.floor(rgb.length / 3);
  let fillN = 0,
    keyN = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    if (near(i, f, FILL_TOLERANCE)) fillN++;
    if (near(i, k, KEY_TOLERANCE)) keyN++;
  }
  return { fillPct: total ? (fillN / total) * 100 : 0, keyPct: total ? (keyN / total) * 100 : 0 };
}

export function videoSeconds(file: string) {
  try {
    const r = spawnSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
      { encoding: "utf8" },
    );
    const s = parseFloat(r.stdout);
    return r.status === 0 && s > 0 ? Math.round(s * 10) / 10 : null;
  } catch {
    return null;
  }
}

// ---------- clip motion analysis (analyze_clip) ----------
// Free, local, ffmpeg-only (no OpenCV): signalstats' YDIF (luma difference from the previous frame) is Darkroom's
// motion curve, and YAVG (average luma) catches a flash frame. Both come from one ffmpeg pass, the same
// "spawnSync ffmpeg, parse its printed output" shape as attackOffset/levelOf below.
// Every frame number here is a SOURCE frame of this file's own real fps,
// named accordingly (srcFrame/srcFrames) so it's never mistaken for a timeline frame (the engine's separate,
// fixed 30fps render-output grid) by a caller that forwards one of these values into a timeline-frame argument.
export interface ClipAnalysis {
  fps: number;
  srcFrames: number; // total frame count of the source file
  motion: number[]; // per-frame YDIF (0-255ish), index 0 is always 0 - there's no frame before it
  settleSrcFrame: number | null; // the first frame after which motion stays under the threshold to the end
  settleAt: number | null; // settleSrcFrame / fps - seconds into THIS FILE's own frame grid, not the engine's FPS=30
  playsSlow: boolean;
  playsSlowConfidence: number;
  hardCutSrcFrames: number[];
  flashSrcFrames: number[];
}

// "24/1" -> 24, "24000/1001" -> ~23.976. null if ffprobe's r_frame_rate doesn't parse as a fraction. Exported so
// editor.ts's probe() can fold fps/frames into its own single ffprobe call instead of a second child process.
export function parseFrameRate(s: string): number | null {
  const m = /^(\d+)(?:\/(\d+))?$/.exec(String(s || "").trim());
  if (!m) return null;
  const num = Number(m[1]),
    den = m[2] ? Number(m[2]) : 1;
  return den > 0 ? num / den : null;
}

// A source file's REAL fps and frame count - never the engine's global FPS=30 (shared/edit.ts), which is only the
// render-output grid and has no relationship to a source clip's own native rate (most of Darkroom's generated
// clips are 24fps, confirmed against real films). nb_frames is sometimes missing/0 on a container that
// doesn't store a frame count; duration*fps is the fallback, same as ffprobe's own documented behavior.
export function videoFpsAndFrames(file: string): { fps: number; frames: number } | null {
  try {
    const r = spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=r_frame_rate,nb_frames",
        "-of",
        "default=nw=1:nk=1",
        file,
      ],
      { encoding: "utf8" },
    );
    if (r.status !== 0) return null;
    const lines = String(r.stdout || "")
      .trim()
      .split("\n");
    const fps = parseFrameRate(lines[0]);
    if (!fps) return null;
    let frames = parseInt(lines[1], 10);
    if (!Number.isFinite(frames) || frames <= 0) {
      const d = videoSeconds(file);
      frames = d ? Math.round(d * fps) : 0;
    }
    return frames > 0 ? { fps: Math.round(fps * 1000) / 1000, frames } : null;
  } catch {
    return null;
  }
}

// signalstats' per-frame YDIF/YAVG, printed to stdout by metadata=print:file=- (ffmpeg's own normal logging still
// goes to stderr, untouched). One block per frame: a "frame:N ..." line, then one "lavfi.signalstats.KEY=VALUE"
// line per stat.
function parseSignalStats(output: string): { ydif: number[]; yavg: number[] } {
  const ydif: number[] = [],
    yavg: number[] = [];
  let cur = -1;
  for (const line of output.split("\n")) {
    const fm = /^frame:(\d+)/.exec(line.trim());
    if (fm) {
      cur = Number(fm[1]);
      continue;
    }
    if (cur < 0) continue;
    // A very small YDIF (an all-but-frozen frame) prints in scientific notation (e.g. "1.73611e-05") - the
    // exponent must be captured too, or a near-zero value parses as its mantissa alone (~1.7) and crosses the
    // settle threshold by mistake (found tuning this against a real clip, not a theoretical worry).
    const num = /(-?\d+(?:\.\d+)?(?:e-?\d+)?)/i;
    const d = new RegExp(`lavfi\\.signalstats\\.YDIF=${num.source}`, "i").exec(line);
    if (d) {
      ydif[cur] = parseFloat(d[1]);
      continue;
    }
    const a = new RegExp(`lavfi\\.signalstats\\.YAVG=${num.source}`, "i").exec(line);
    if (a) yavg[cur] = parseFloat(a[1]);
  }
  return { ydif, yavg };
}

// Tuned against real motion patterns in finished films' source clips (visual still checks at the
// detected settle frame - the real DB comparison against actual trim points is still owed, see the feature
// doc). SETTLE_TAIL_FRAMES isn't used as a rolling window here - detectSettle already requires every later frame
// to be quiet, which is the stricter version of "a sustained quiet run."
const SETTLE_YDIF = 1.2; // below this, call the frame "not really moving"
const HARD_CUT_YDIF = 20; // a frame-to-frame jump far bigger than ordinary motion
const FLASH_YAVG = 235; // near-white average luma (0-255)
const PLAYS_SLOW_FRACTION = 0.6; // settling before this fraction of the clip suggests the action was stretched

// The last frame still "awake," plus one - i.e. the first frame of a sustained quiet tail. null if motion never
// quiets down before the end (nothing dead to trim) or the clip never really moves at all (nothing to measure).
function detectSettle(ydif: number[], frames: number, threshold: number): number | null {
  let lastAwake = -1;
  for (let i = 1; i < frames; i++) if ((ydif[i] ?? 0) >= threshold) lastAwake = i;
  if (lastAwake < 0 || lastAwake >= frames - 1) return null;
  return lastAwake + 1;
}

// Per-source-file motion analysis (Phase 1): a motion curve, where it settles, a rough "plays slow" flag, and any
// hard cuts/flashes. null if ffmpeg/ffprobe aren't available or the file can't be read - callers surface that as
// a refusal, never a silently-wrong result.
export function analyzeClip(file: string): ClipAnalysis | null {
  const meta = videoFpsAndFrames(file);
  if (!meta) return null;
  const { fps, frames } = meta;
  try {
    const r = spawnSync("ffmpeg", ["-i", file, "-vf", "signalstats,metadata=print:file=-", "-f", "null", "-"], {
      encoding: "utf8",
      maxBuffer: 1 << 26,
    });
    const { ydif, yavg } = parseSignalStats(r.stdout || "");
    const motion = Array.from({ length: frames }, (_, i) => (i === 0 ? 0 : Math.round((ydif[i] ?? 0) * 1000) / 1000));
    const settleFrame = detectSettle(ydif, frames, SETTLE_YDIF);
    const settleAt = settleFrame != null ? Math.round((settleFrame / fps) * 1000) / 1000 : null;
    const playsSlow = settleFrame != null && settleFrame / frames < PLAYS_SLOW_FRACTION;
    const playsSlowConfidence = playsSlow ? Math.round((1 - settleFrame! / frames) * 100) / 100 : 0;
    const hardCuts: number[] = [];
    const flashFrames: number[] = [];
    for (let i = 1; i < frames; i++) {
      if ((ydif[i] ?? 0) >= HARD_CUT_YDIF) hardCuts.push(i);
      if ((yavg[i] ?? 0) >= FLASH_YAVG) flashFrames.push(i);
    }
    return {
      fps,
      srcFrames: frames,
      motion,
      settleSrcFrame: settleFrame,
      settleAt,
      playsSlow,
      playsSlowConfidence,
      hardCutSrcFrames: hardCuts,
      flashSrcFrames: flashFrames,
    };
  } catch {
    return null;
  }
}

// Where a sound effect's attack actually lands: how far into the file it first gets loud, relative to its own
// peak ("place by frame" - Claude never hand-calculates a start time for this). 0 when ffmpeg is
// missing, the file has no quiet lead-in to skip, or anything about the measurement fails - placing it at the
// file's own start is always a safe fallback, never a crash.
const ATTACK_THRESHOLD_DB = 12; // how far below the file's peak still counts as "quiet lead-in"
const MIN_SILENCE_SECONDS = 0.02; // ffmpeg's silencedetect minimum duration, short enough to catch a fast attack
export function attackOffset(file: string): number {
  try {
    const peak = spawnSync("ffmpeg", ["-hide_banner", "-i", file, "-af", "volumedetect", "-f", "null", "-"], {
      encoding: "utf8",
    });
    const maxVolume = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(peak.stderr || "");
    if (!maxVolume) return 0;
    const threshold = parseFloat(maxVolume[1]) - ATTACK_THRESHOLD_DB;
    const silence = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-i",
        file,
        "-af",
        `silencedetect=noise=${threshold}dB:d=${MIN_SILENCE_SECONDS}`,
        "-f",
        "null",
        "-",
      ],
      { encoding: "utf8" },
    );
    const out = silence.stderr || "";
    const starts = [...out.matchAll(/silence_start:\s*(-?\d+(?:\.\d+)?)/g)].map(m => parseFloat(m[1]));
    const ends = [...out.matchAll(/silence_end:\s*(-?\d+(?:\.\d+)?)/g)].map(m => parseFloat(m[1]));
    // Only a lead-in that starts right at the top of the file is a quiet lead-in to skip; silence found later is
    // a gap inside the sound, not an attack offset.
    return starts.length && starts[0] <= MIN_SILENCE_SECONDS && ends.length ? Math.max(0, ends[0]) : 0;
  } catch {
    return 0;
  }
}

// How loud a slice of a file actually plays, at a given item volume (check_sound: "an effect that's
// far too loud" should show up as a number next to dialogue's number, not as a guess). Reads the item's own
// source file directly, never a mixed render - there's no way to pull one item's level back out of an already-
// mixed file, and this is cheap enough to run per item. null on any failure (missing ffmpeg, a bad range).
export function levelOf(
  file: string,
  startSeconds: number,
  endSeconds: number,
  volume: number,
): { meanDb: number; peakDb: number } | null {
  if (!(endSeconds > startSeconds)) return null;
  try {
    const r = spawnSync("ffmpeg", [
      "-hide_banner",
      "-ss",
      String(Math.max(0, startSeconds)),
      "-t",
      String(endSeconds - startSeconds),
      "-i",
      file,
      "-af",
      `volume=${volume},volumedetect`,
      "-f",
      "null",
      "-",
    ]);
    const out = r.stderr.toString();
    const mean = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(out),
      peak = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(out);
    return mean && peak ? { meanDb: parseFloat(mean[1]), peakDb: parseFloat(peak[1]) } : null;
  } catch {
    return null;
  }
}

// A fresh foley take or sound-effect one-shot can come back with a transient almost as loud as dialogue itself
// (a bug seen in practice: foley takes landing around -6dB peak, as hot as a dialogue line's own ~-3dB peaks) - way
// louder than a supporting layer should sit. -18dBFS: comfortably under even a quiet dialogue line's peak, with
// headroom left for foley's spiky transients without the take sounding crushed.
export const TAKE_PEAK_CEILING_DB = -18;

// Measures `buffer`'s own peak and, only if it's over `ceilingDb`, re-encodes it with just enough gain
// reduction to bring that peak down to the ceiling - done once here, at the source, right after generation, so
// a later volume change on the placed item can never push the same hot file back up (a cap applied at mix time
// instead would be undone the moment someone turns the item up). Returns `buffer` unchanged if it's already
// under the ceiling, ffmpeg is missing, or the peak couldn't be read - never guesses a gain from a measurement
// it doesn't have.
export function capPeak(buffer: Buffer, ext: "wav" | "mp3", ceilingDb: number = TAKE_PEAK_CEILING_DB): Buffer {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-peak-"));
  try {
    const src = path.join(dir, `in.${ext}`);
    fs.writeFileSync(src, buffer);
    const measured = spawnSync("ffmpeg", ["-hide_banner", "-i", src, "-af", "volumedetect", "-f", "null", "-"]);
    const m = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec((measured.stderr || "").toString());
    if (!m) return buffer;
    const over = parseFloat(m[1]) - ceilingDb;
    if (over <= 0) return buffer; // already under the ceiling
    const out = path.join(dir, `out.${ext}`);
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-af", `volume=-${over}dB`, out]);
    return r.status === 0 ? fs.readFileSync(out) : buffer;
  } catch {
    return buffer;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Cuts one line's own audio out of a scene's combined dialogue file: output seeking (decodes
// up to `start`, slower than a keyframe-based input seek but exact, and these clips are short), re-encoded rather
// than stream-copied so an arbitrary cut point never lands on a bad MP3 frame boundary. false on any failure
// (missing ffmpeg, a bad time range) - the caller never gets a silently-wrong file.
export function trimAudioFile(src: string, startSeconds: number, endSeconds: number, out: string): boolean {
  const dur = endSeconds - startSeconds;
  if (!(dur > 0)) return false;
  try {
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      src,
      "-ss",
      String(Math.max(0, startSeconds)),
      "-t",
      String(dur),
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      out,
    ]);
    return r.status === 0;
  } catch {
    return false;
  }
}

// Width and height of a PNG, JPEG or WebP from its bytes, without decoding it. null when the format isn't recognised.
export function imageSize(buf?: Buffer | null) {
  if (!buf || buf.length < 32) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; // PNG IHDR
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    // JPEG: find the SOF marker
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const m = buf[i + 1],
        len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m))
        return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      i += 2 + len;
    }
    return null;
  }
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const kind = buf.toString("ascii", 12, 16);
    if (kind === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
    if (kind === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    if (kind === "VP8L") {
      const b = buf.readUInt32LE(21);
      return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) };
    }
  }
  return null;
}

// ---------- pixel work for moving things inside a picture ----------
// No new dependency: every pixel op below is an ffmpeg filter, run with spawnSync exactly like applyMatte above.
// All of it works on file paths (ffmpeg's own unit) and fails soft (false/null), never throwing: moves.ts turns a
// false into a plain refusal instead of a crash.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

// A box grown by `px` on every side and clamped to the picture, so a feather or a grow never reaches past the edge.
export function padBox(b: Box, px: number, bounds: { w: number; h: number }): Box {
  const x = Math.max(0, Math.round(b.x - px)),
    y = Math.max(0, Math.round(b.y - px));
  const x2 = Math.min(bounds.w, Math.round(b.x + b.w + px)),
    y2 = Math.min(bounds.h, Math.round(b.y + b.h + px));
  return { x, y, w: Math.max(1, x2 - x), h: Math.max(1, y2 - y) };
}

// A picture's own pixel size, read from its bytes (no ffmpeg needed).
export function imageDims(file: string) {
  try {
    return imageSize(fs.readFileSync(file));
  } catch {
    return null;
  }
}

// Every pixel of a picture, decoded once, for an exact comparison (unchangedOutside) or a bounding-box scan
// (maskBBox). rgba so a cut-out's own alpha can be read the same way.
function rawRGBA(file: string): { w: number; h: number; data: Buffer } | null {
  const dims = imageDims(file);
  if (!dims) return null;
  const r = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgba", "-frames:v", "1", "-"],
    {
      maxBuffer: 1 << 28,
    },
  );
  return r.status === 0 && r.stdout.length === dims.w * dims.h * 4 ? { ...dims, data: r.stdout } : null;
}

// The white area of a mask PNG (SAM 3's own output, or one grown/feathered from it), in the picture's own pixels.
// null when nothing in it is above the threshold (an empty mask, or a mask that didn't decode).
export function maskBBox(maskFile: string, threshold = 128): Box | null {
  const dims = imageDims(maskFile);
  if (!dims) return null;
  const r = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", maskFile, "-f", "rawvideo", "-pix_fmt", "gray", "-frames:v", "1", "-"],
    {
      maxBuffer: 1 << 26,
    },
  );
  if (r.status !== 0 || r.stdout.length !== dims.w * dims.h) return null;
  const px = r.stdout;
  let minX = dims.w,
    minY = dims.h,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < dims.h; y++)
    for (let x = 0; x < dims.w; x++)
      if (px[y * dims.w + x] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

// Grow a mask by `px` on every side (morphological dilation, run `px` times): the erase mask is grown a few pixels
// past the thing itself, so the model fills a hole a little bigger than the object, not its exact silhouette (the
// doc's "hole quality" risk: an exact-edge hole tends to leave a thin halo of the old thing behind).
export function growMask(src: string, out: string, px: number): boolean {
  try {
    const n = Math.max(0, Math.round(px));
    const vf = Array.from({ length: n }, () => "dilation").join(",") || "null";
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-vf", vf, "-frames:v", "1", out]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// Soften a mask's edge with a blur, so a cut-out or a hole fades in rather than stopping on a hard pixel line
// (the doc's "mask edges" risk: a hard edge on hair or a soft edge leaves a visible halo).
export function featherMask(src: string, out: string, px: number): boolean {
  try {
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      src,
      "-vf",
      `gblur=sigma=${Math.max(0.1, px)}`,
      "-frames:v",
      "1",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// Lift the masked thing out of a picture into its own RGBA file, cropped to `box`: the mask's luma becomes the
// cut-out's alpha (ffmpeg's alphamerge), so a soft (feathered) mask gives a soft edge, not a jagged one.
export function cutoutImage(imageFile: string, maskFile: string, box: Box, out: string): boolean {
  try {
    const vf =
      `[1:v]format=gray[a];[0:v]format=rgba[img];[img][a]alphamerge[m];` +
      `[m]crop=${box.w}:${box.h}:${box.x}:${box.y}`;
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      imageFile,
      "-i",
      maskFile,
      "-filter_complex",
      vf,
      "-frames:v",
      "1",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// Composite a cut-out onto a base picture at `place` (its new position and size): the cut-out's own alpha blends it
// in, so only the pixels it actually covers change. format=rgba on both sides first, same as matte.ts's overlay,
// so the blend happens in real color, not whatever pixel format ffmpeg guessed; format=rgb on the way out, since the
// base (and the final picture) are never meant to carry an alpha channel.
export function pasteBack(baseFile: string, cutoutFile: string, place: Box, out: string): boolean {
  try {
    const vf =
      `[0:v]format=rgba[base];[1:v]scale=${place.w}:${place.h}[c0];[c0]format=rgba[c];` +
      `[base][c]overlay=${place.x}:${place.y}:format=rgb`;
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      baseFile,
      "-i",
      cutoutFile,
      "-filter_complex",
      vf,
      "-frames:v",
      "1",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// Paste only a rectangle (`region`) of `overlayFile` onto `baseFile`, scaling the overlay to match the base's own
// size first (Gemini's aspect config is a ratio, not exact pixels, so its reply is rarely the same w x h as what was
// sent). Used for the optional "Match light" pass: Gemini's output may touch the whole picture, but only the thin
// band this crops out is ever kept — everything outside `region` is byte-identical to `baseFile`, by construction.
export function pasteRegion(
  baseFile: string,
  overlayFile: string,
  region: Box,
  out: string,
  baseDims: { w: number; h: number },
): boolean {
  try {
    const vf =
      `[1:v]scale=${baseDims.w}:${baseDims.h}[full];[full]format=rgba[f];` +
      `[f]crop=${region.w}:${region.h}:${region.x}:${region.y}[r];` +
      `[0:v]format=rgba[base];[base][r]overlay=${region.x}:${region.y}:format=rgb`;
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      baseFile,
      "-i",
      overlayFile,
      "-filter_complex",
      vf,
      "-frames:v",
      "1",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// The paste-back guard: true when every pixel outside `keepOut` is identical between the two pictures. This is what
// makes "unchanged to the eye" a fact instead of a hope (the doc's key design point) — checked on every real move,
// not just in a test.
export function unchangedOutside(beforeFile: string, afterFile: string, keepOut: Box[]): boolean {
  const a = rawRGBA(beforeFile),
    b = rawRGBA(afterFile);
  if (!a || !b || a.w !== b.w || a.h !== b.h) return false;
  const inBox = (x: number, y: number) => keepOut.some(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
  for (let y = 0; y < a.h; y++)
    for (let x = 0; x < a.w; x++) {
      if (inBox(x, y)) continue;
      const i = (y * a.w + x) * 4;
      if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) return false;
    }
  return true;
}

// ---------- pixel work for masked regions (naming things to mask part of a picture, not a click) ----------
// Combining and showing SAM 3 masks, each already its own file (one per word regions.ts asked for) - the engine's
// own generic capability, never a film's. Same ffmpeg-filter, fails-soft style as the move pipeline above.

// Every include word's mask, unioned into one (the brightest pixel wins at each point, so a soft/feathered edge
// from one still shows through rather than being overwritten by a harder edge from another). One file is just
// copied; two or more are combined pairwise with ffmpeg's own "lighten" blend, chained the same way applyMatte
// chains its mattes above.
export function unionMasks(files: string[], out: string): boolean {
  if (!files.length) return false;
  if (files.length === 1) {
    try {
      fs.copyFileSync(files[0], out);
      return true;
    } catch {
      return false;
    }
  }
  try {
    let from = "0:v";
    const steps = files.slice(1).map((_, i) => {
      const to = i === files.length - 2 ? "out" : `u${i}`;
      const step = `[${from}][${i + 1}:v]blend=all_mode=lighten[${to}]`;
      from = to;
      return step;
    });
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      ...files.flatMap(f => ["-i", f]),
      "-filter_complex",
      steps.join(";"),
      "-map",
      "[out]",
      "-frames:v",
      "1",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// What's white in `includeFile` but not in `excludeFile`: the exclude mask is inverted, then the two are combined
// with ffmpeg's "darken" blend (the darker pixel wins), which zeroes out anywhere the exclude mask was white and
// leaves the include mask's own value everywhere else - exact on hard edges, a reasonable approximation on a
// soft (grown/feathered) one.
export function subtractMask(includeFile: string, excludeFile: string, out: string): boolean {
  try {
    const vf = "[1:v]negate[inv];[0:v][inv]blend=all_mode=darken";
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      includeFile,
      "-i",
      excludeFile,
      "-filter_complex",
      vf,
      "-frames:v",
      "1",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}

// A picture with its mask tinted over it (default magenta, half opacity) - what make_mask hands back for Claude
// to check with view_picture before anything is regenerated. dims is the picture's own size (the mask file may be
// a different size if it was grown/feathered through a filter that pads its canvas, so this always scales to match).
export function maskOverlay(
  imageFile: string,
  maskFile: string,
  out: string,
  dims: { w: number; h: number },
  opts: { color?: string; alpha?: number } = {},
): boolean {
  try {
    const color = opts.color ?? "0xff00ff",
      alpha = Math.max(0, Math.min(1, opts.alpha ?? 0.5));
    const vf =
      `[1:v]scale=${dims.w}:${dims.h},format=gray,lut=y='val*${alpha}'[a];` +
      `color=c=${color}:s=${dims.w}x${dims.h}[tint];` +
      `[tint]format=rgba[t2];` +
      `[t2][a]alphamerge[ov];` +
      `[0:v]format=rgba[base];` +
      `[base][ov]overlay=format=rgb`;
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      imageFile,
      "-i",
      maskFile,
      "-filter_complex",
      vf,
      "-frames:v",
      "1",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out);
  } catch {
    return false;
  }
}
