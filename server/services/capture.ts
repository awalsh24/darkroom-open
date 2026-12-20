// "Act it out": a person acts a shot out (laptop webcam, phone, or an uploaded file) and the take becomes
// the shot's motion reference. Every take is normalised the same way regardless of where it came from: H.264 MP4,
// no audio, a hard 10s cap, 720p max. Nothing here calls a model: that's server/services/video.ts's job once the
// shot has a reference attached.
//
// Uploads arrive as a data URL (parseDataUrl), the same way a picture upload does (images.ts), not as a raw byte
// stream: the existing JSON route size limit (60MB, server/lib/http.ts) comfortably covers a 10s 720p take, so this
// feature needs no new raw-upload wiring in server/index.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import type { Film, ItemId, Shot } from "../../shared/types.js";
import type { Media } from "../lib/types.js";
import { HttpError } from "../lib/http.js";
import { videoSeconds } from "../lib/media.js";
import { saveAsset, ensureLocal } from "./assets.js";
import { assetPath } from "./projects.js";
import { loadProject, mutate } from "./projects.js";

// Darkroom's own ceiling (a decision already made): a hard cap, not a suggestion. Longer footage is cut, not refused.
export const MAX_SECONDS = 10;

const VIDEO_MIME = /^video\//i;

function find(p: Film, id: ItemId): Shot {
  const s = p.shots.find(x => String(x.id) === String(id));
  if (!s) throw new HttpError(404, "No such shot.");
  return s;
}

// A take, from whichever of the three entry points produced it, normalised the same way: re-encoded (never just
// container-copied, since phones can hand ffmpeg H.265/VFR that only a re-encode fixes reliably), audio dropped,
// capped at MAX_SECONDS, scaled so the long edge is never over 1280 (720p).
function normalize(srcBuffer: Buffer): { buffer: Buffer; seconds: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-ref-"));
  try {
    const src = path.join(dir, "in"),
      out = path.join(dir, "out.mp4");
    fs.writeFileSync(src, srcBuffer);
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      src,
      "-t",
      String(MAX_SECONDS),
      "-an",
      "-vf",
      "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      out,
    ]);
    if (r.status !== 0 || !fs.existsSync(out))
      throw new HttpError(422, "Darkroom couldn't read that video. Try again, or use a plain MP4 or MOV.");
    const buffer = fs.readFileSync(out);
    const seconds = videoSeconds(out) || MAX_SECONDS;
    return { buffer, seconds };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// One still from the clip, for the trim preview's thumbnail. null (never thrown) when ffmpeg can't manage it:
// the reference still works without a poster, just with a blank thumbnail.
function poster(buffer: Buffer, atSeconds: number): Buffer | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-ref-"));
  try {
    const src = path.join(dir, "in.mp4"),
      out = path.join(dir, "poster.jpg");
    fs.writeFileSync(src, buffer);
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-ss",
      String(Math.max(0, atSeconds)),
      "-i",
      src,
      "-frames:v",
      "1",
      out,
    ]);
    return r.status === 0 && fs.existsSync(out) ? fs.readFileSync(out) : null;
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function attach(projectId: string, shotId: ItemId, buffer: Buffer, source: "laptop" | "phone" | "upload") {
  const { buffer: normalized, seconds } = normalize(buffer);
  const raw = await saveAsset(projectId, "refs", `shot-${shotId}-ref-raw`, {
    buffer: normalized,
    mime: "video/mp4",
  });
  const posterBuf = poster(normalized, 0);
  const posterRel = posterBuf
    ? await saveAsset(projectId, "refs", `shot-${shotId}-ref-poster`, { buffer: posterBuf, mime: "image/jpeg" })
    : null;
  return mutate(projectId, (q: Film) => {
    const s = find(q, shotId);
    s.reference = {
      asset: raw,
      raw,
      trimStart: 0,
      trimEnd: seconds,
      seconds,
      source,
      poster: posterRel,
      capturedAt: new Date().toISOString(),
      warning: null,
    };
  });
}

// POST /api/projects/:id/shots/:shot/reference — body is a data URL (schema.Reference), the way a picture upload is.
export async function receiveUpload(
  projectId: string,
  shotId: ItemId,
  media: Media,
  source: "laptop" | "phone" | "upload",
) {
  const p = await loadProject(projectId);
  find(p, shotId); // 404s on an unknown shot before any work is done
  if (!VIDEO_MIME.test(media.mime))
    throw new HttpError(400, "That isn't a video. Record a take, or pick an MP4 or MOV file.");
  if (!media.buffer.length) throw new HttpError(400, "No video arrived.");
  return attach(projectId, shotId, media.buffer, source);
}

// Move the two trim handles: always re-cuts from the original capture (s.reference.raw), never from an
// already-trimmed copy, so trimming back and forth never compounds quality loss. trimStart/trimEnd stay seconds
// into that same original every time, so the UI's handles always read against one fixed timeline.
export async function setTrim(projectId: string, shotId: ItemId, trimStart: number, trimEnd: number) {
  const p = await loadProject(projectId),
    s = find(p, shotId);
  if (!s.reference) throw new HttpError(409, "This shot has no take to trim.");
  const start = Math.max(0, Number(trimStart) || 0),
    end = Math.min(MAX_SECONDS, Number(trimEnd) || 0);
  if (!(end > start)) throw new HttpError(400, "The trim handles don't leave anything between them.");
  await ensureLocal(projectId, [s.reference.raw]);
  const full = fs.readFileSync(assetPath(projectId, s.reference.raw));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-ref-"));
  try {
    const src = path.join(dir, "in.mp4"),
      out = path.join(dir, "out.mp4");
    fs.writeFileSync(src, full);
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-ss",
      String(start),
      "-to",
      String(end),
      "-i",
      src,
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      out,
    ]);
    if (r.status !== 0 || !fs.existsSync(out)) throw new HttpError(422, "Couldn't trim that take. Try again.");
    const trimmed = fs.readFileSync(out);
    const seconds = videoSeconds(out) || end - start;
    const rel = await saveAsset(projectId, "refs", `shot-${shotId}-ref-trim`, {
      buffer: trimmed,
      mime: "video/mp4",
    });
    const posterBuf = poster(trimmed, 0);
    const posterRel = posterBuf
      ? await saveAsset(projectId, "refs", `shot-${shotId}-ref-poster`, { buffer: posterBuf, mime: "image/jpeg" })
      : s.reference.poster;
    return mutate(projectId, (q: Film) => {
      const t = find(q, shotId);
      if (!t.reference) return;
      // trimStart/trimEnd stay offsets into raw (unchanged by trimming), so the next trim's handles are shown
      // against the same original range every time, not a shrinking one.
      t.reference = { ...t.reference, asset: rel, trimStart: start, trimEnd: end, seconds, poster: posterRel };
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Detach: the shot reverts to normal (no reference, the full model list back). The files themselves are kept, like
// any other version — nothing a shot ever had is deleted.
export async function remove(projectId: string, shotId: ItemId) {
  return mutate(projectId, (q: Film) => {
    find(q, shotId).reference = null;
  });
}

// ---------- phone capture tokens (scoped: one shot, one hour or one upload) ----------
const TOKEN_TTL_MS = 60 * 60 * 1000;
interface CaptureToken {
  film: string;
  shot: ItemId;
  expires: number;
  used: boolean;
}
const tokens = new Map<string, CaptureToken>();

function sweepExpired() {
  const now = Date.now();
  for (const [t, v] of tokens) if (v.expires < now) tokens.delete(t);
}

// GET /api/projects/:id/shots/:shot/capture-link — a fresh link for the QR code, scoped to this one shot.
export function issueToken(projectId: string, shotId: ItemId) {
  sweepExpired();
  const token = crypto.randomBytes(12).toString("base64url");
  tokens.set(token, { film: projectId, shot: shotId, expires: Date.now() + TOKEN_TTL_MS, used: false });
  return { token, expiresInMs: TOKEN_TTL_MS };
}

// What the capture page (GET /capture/:token) and its upload may do with this token: which shot, and whether it's
// still good. Expired or already-used tokens read the same as unknown ones; capture.ts never says which.
export function tokenShot(token: string): { film: string; shot: ItemId } | null {
  sweepExpired();
  const t = tokens.get(token);
  return t && !t.used ? { film: t.film, shot: t.shot } : null;
}

// One upload per token: used the moment it's accepted, even if the normalize step then fails, so a dropped
// connection can't be replayed against someone else's Wi-Fi guess at the token.
export function consumeToken(token: string) {
  const t = tokens.get(token);
  if (t) t.used = true;
}
