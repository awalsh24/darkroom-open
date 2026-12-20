// The copy of the final video that gets posted. The platforms show 1080p at most (TikTok and Instagram cap there),
// and the free video hosting Buffer posts from takes up to 100 MB, so a bigger file (a 4K CapCut export) is
// re-encoded once to 1080p, sized to fit. The original is never changed; the copy sits beside it and is reused.
import type { ProviderJson } from "../lib/types.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { CLOUDINARY } from "../config.js";
import { hasFfmpeg } from "./exporter.js";

const LIMIT = Math.floor(CLOUDINARY.maxBytes * 0.92); // leave room for the container's overhead
const MAX_SHORT = 1080; // 1080p: the short side is capped, the long side follows the shape

export function inspect(file: string) {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height", "-of", "json", file],
    { encoding: "utf8" },
  );
  if (r.status !== 0) return null;
  const j = JSON.parse(r.stdout),
    v = (j.streams || []).find((s: ProviderJson) => s.codec_type === "video") || {};
  return {
    seconds: parseFloat(j.format && j.format.duration) || 0,
    w: v.width || 0,
    h: v.height || 0,
    codec: v.codec_name,
    audio: (j.streams || []).some((s: ProviderJson) => s.codec_type === "audio"),
  };
}

interface VideoInfo {
  seconds: number;
  w: number;
  h: number;
  codec?: string;
  audio: boolean;
}

// Every post goes out as a clean copy, rebuilt from the picture and sound alone. A CapCut export carries something
// TikTok recognizes, and TikTok then puts a "CapCut · Editing made easy" ad on the video, for everyone. Nothing
// readable in the file showed it, but a re-encoded copy posted without the ad. The copy is also capped at 1080p, which
// is the most the platforms show, and sized to fit the free hosting's 100 MB. The original is never changed.
const CLEAN = [
  "-map_metadata", "-1", "-map_chapters", "-1",
  "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
]; // prettier-ignore

// The file to post: the clean copy, made now or reused from an earlier post of the same video.
export async function fileToPost(file: string, onStatus: (message: string) => void = () => {}) {
  if (!hasFfmpeg())
    throw new Error(
      "Posting needs ffmpeg to make a clean copy (otherwise TikTok shows a CapCut ad on the video). Install it with: brew install ffmpeg.",
    );
  const info = inspect(file);
  if (!info) throw new Error("Couldn't read the video to make its copy for posting.");
  const out = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}_post.mp4`);
  if (
    fs.existsSync(out) &&
    fs.statSync(out).mtimeMs >= fs.statSync(file).mtimeMs &&
    fs.statSync(out).size <= CLOUDINARY.maxBytes
  )
    return { file: out, copied: true };
  // Aim for 10 Mbps video (more than the platforms keep); lower it when the length needs it to fit.
  const audioKbps = info.audio ? 192 : 0;
  let kbps = Math.min(10000, Math.floor((LIMIT * 8) / 1000 / Math.max(1, info.seconds)) - audioKbps);
  for (let attempt = 0; attempt < 3; attempt++) {
    onStatus("Preparing a clean copy to post");
    await encode(file, out, info, kbps, audioKbps);
    if (fs.statSync(out).size <= CLOUDINARY.maxBytes) return { file: out, copied: true };
    kbps = Math.floor(kbps * 0.75);
  }
  throw new Error(
    "Couldn't make a copy small enough to post. Export from CapCut at 1080p with the bitrate on Recommended.",
  );
}

// Unique per call, never a fixed "<out>.part.mp4": two encodes of the same video (a race between a Post click and a
// platform Retry, or two Post clicks before the project's lock catches the second one) used to share that fixed path
// and overwrite each other's bytes mid-write, so ffmpeg's faststart pass ("shifting data") reopened a file the other
// process had already renamed away or truncated, failing with "Error writing trailer: No such file or directory" —
// and whichever process finished last would rename the corrupted result over `out`, so even later Posts kept reusing
// that broken copy. A random suffix makes that collision impossible regardless of what calls in at the same time.
const partPathFor = (out: string) => `${out}.${crypto.randomBytes(6).toString("hex")}.part.mp4`;

function encode(src: string, out: string, info: VideoInfo, kbps: number, audioKbps: number) {
  const vertical = info.h >= info.w;
  const scale = vertical ? `scale=w='min(${MAX_SHORT},iw)':h=-2` : `scale=w=-2:h='min(${MAX_SHORT},ih)'`;
  const part = partPathFor(out);
  const args = [
    "-y",
    "-loglevel",
    "error",
    "-i",
    src,
    "-map",
    "0:v:0",
    ...(audioKbps ? ["-map", "0:a:0"] : []),
    ...CLEAN,
    "-vf",
    scale,
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-b:v",
    `${kbps}k`,
    "-maxrate",
    `${Math.round(kbps * 1.2)}k`,
    "-bufsize",
    `${kbps * 2}k`,
    ...(audioKbps ? ["-c:a", "aac", "-b:a", `${audioKbps}k`] : ["-an"]),
    "-movflags",
    "+faststart",
    part,
  ];
  return new Promise<void>((resolve, reject) => {
    const p = spawn("ffmpeg", args);
    let err = "";
    p.stderr.on("data", d => (err += d));
    p.on("error", reject);
    p.on("close", code => {
      if (code === 0) {
        fs.renameSync(part, out);
        resolve();
      } else {
        fs.rmSync(part, { force: true });
        reject(new Error(`Couldn't make the copy to post: ${err.trim().slice(-300)}`));
      }
    });
  });
}

// YouTube through Buffer only takes Shorts, and a Short must be vertical. A wide film gets a 1080x1920 copy: the whole
// film in the middle, with a blurred, darkened copy of it filling above and below, so nothing is cut off (a 16:9 post
// once failed on YouTube for exactly this reason). Returns null when the film is already vertical or square.
export const SHORTS_FILTER =
  "[0:v]split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=40:6," +
  "eq=brightness=-0.18:saturation=0.85[bg];[b]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p[v]";

export async function verticalForShorts(file: string, onStatus: (message: string) => void = () => {}) {
  if (!hasFfmpeg())
    throw new Error("A wide film needs a vertical copy for YouTube Shorts, which needs ffmpeg (brew install ffmpeg).");
  const info = inspect(file);
  if (!info) throw new Error("Couldn't read the video to make its vertical copy for YouTube.");
  if (info.h >= info.w) return null;
  const out = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}_shorts.mp4`);
  if (
    fs.existsSync(out) &&
    fs.statSync(out).mtimeMs >= fs.statSync(file).mtimeMs &&
    fs.statSync(out).size <= CLOUDINARY.maxBytes
  )
    return out;
  onStatus("Making a vertical copy for YouTube Shorts");
  const audioKbps = info.audio ? 192 : 0,
    kbps = Math.min(10000, Math.floor((LIMIT * 8) / 1000 / Math.max(1, info.seconds)) - audioKbps);
  const part = partPathFor(out);
  try {
    await ffmpeg([
      "-y", "-loglevel", "error", "-i", file,
      "-filter_complex", SHORTS_FILTER, "-map", "[v]", ...(info.audio ? ["-map", "0:a:0"] : []), ...CLEAN,
      "-c:v", "libx264", "-preset", "medium", "-b:v", `${kbps}k`, "-maxrate", `${Math.round(kbps * 1.2)}k`, "-bufsize", `${kbps * 2}k`,
      ...(audioKbps ? ["-c:a", "aac", "-b:a", `${audioKbps}k`] : ["-an"]),
      "-movflags", "+faststart", part,
    ]); // prettier-ignore
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
  fs.renameSync(part, out);
  return out;
}

function ffmpeg(args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const p = spawn("ffmpeg", args);
    let err = "";
    p.stderr.on("data", d => (err += d));
    p.on("error", reject);
    p.on("close", code =>
      code === 0 ? resolve() : reject(new Error(`Couldn't make the video copy: ${err.trim().slice(-300)}`)),
    );
  });
}
