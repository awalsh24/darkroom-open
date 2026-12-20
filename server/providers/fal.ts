// fal.ai: upload a frame, submit an image-to-video job to the queue, wait, download the clip. Also every image-
// editing job the move feature uses: segment, erase, fill — the queue is the same, only what comes back differs.
// Test mode (MOCK) never calls fal, except DARKROOM_REAL_PROVIDER_VERIFY=1 (server/config.ts): a narrow, opt-in
// escape hatch for proving a real key/call works from test mode without touching production - the same pattern
// server/providers/elevenlabs.ts already uses. FAKE, not MOCK, is what upload() and videoToAudio() check (the foley
// work's own real-call verification needed it); every other function here still checks MOCK directly, unchanged.
import type { z } from "zod";
import { FAL, LAYER_MODELS, INTERPOLATION, FOLEY, MOCK, REAL_PROVIDER_VERIFY } from "../config.js";
import { ProviderError, isRetryableStatus, withRetry } from "../lib/retry.js";
import { logCall } from "../lib/log.js";
import { errorText } from "../lib/errors.js";
import {
  FalEraseResult,
  FalFillResult,
  FalFoleyResult,
  FalResult,
  FalSegmentResult,
  FalStatus,
  FalSubmission,
  FalUpload,
  outside,
} from "../lib/outside.js";
import type { Media, ProviderJson } from "../lib/types.js";
import { extractAudio, imageSize, videoSeconds } from "../lib/media.js";
import { mockMask } from "./mock.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FAKE = MOCK && !REAL_PROVIDER_VERIFY;
const QUEUE = "https://queue.fal.run";
const UPLOAD = "https://rest.alpha.fal.ai/storage/upload/initiate";

// A motion reference is already capped at 10s/720p by capture.ts before it ever reaches here; these are
// a second, provider-level backstop against sending fal something far outside what any motion-reference model expects.
const VIDEO_MAX_BYTES = 60 * 1024 * 1024;
const VIDEO_MAX_SECONDS = 30;

interface FalRequest extends RequestInit {
  timeoutMs?: number;
}

async function req(url: string, opts: FalRequest = {}): Promise<ProviderJson> {
  return withRetry(async () => {
    const r = await fetch(url, {
      signal: AbortSignal.timeout(opts.timeoutMs || 60000),
      ...opts,
      headers: { Authorization: `Key ${FAL.key}`, "Content-Type": "application/json", ...(opts.headers || {}) },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok)
      throw new ProviderError(`fal ${r.status}: ${j.detail ? JSON.stringify(j.detail) : r.statusText}`, {
        status: r.status,
        retryable: isRetryableStatus(r.status),
        provider: "fal",
      });
    return j;
  });
}

// A video reference is checked before it ever leaves this Mac: oversized or overlong files are refused
// here rather than billed by fal. Pictures are unaffected (frames and last frames stay as they were). maxSeconds
// defaults to the motion-reference cap every existing caller expects; the foley source upload passes its
// own, larger cap (Mirelo's own 1-600s range) rather than being held to a limit meant for a different use.
function checkVideo(buffer: Buffer, mime: string, maxSeconds = VIDEO_MAX_SECONDS) {
  if (!mime.startsWith("video/")) return;
  if (buffer.length > VIDEO_MAX_BYTES)
    throw new ProviderError(`That take is too large to send (over ${VIDEO_MAX_BYTES / 1024 / 1024}MB).`, {
      provider: "fal",
    });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-fal-"));
  try {
    const file = path.join(dir, "in.mp4"); // every video reference reaching here was already normalized to mp4
    fs.writeFileSync(file, buffer);
    const seconds = videoSeconds(file);
    if (seconds != null && seconds > maxSeconds)
      throw new ProviderError(`That take is ${seconds}s, over the ${maxSeconds}s this can send.`, {
        provider: "fal",
      });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Put a local file on fal's CDN and return its URL. Falls back to a data URL if upload is refused.
export async function upload({ buffer, mime, name }: Media & { name: string }, opts: { maxSeconds?: number } = {}) {
  if (FAKE) return `mock://${name}`;
  checkVideo(buffer, mime, opts.maxSeconds);
  try {
    const init = outside(
      FalUpload,
      await req(UPLOAD, { method: "POST", body: JSON.stringify({ content_type: mime, file_name: name }) }),
      "fal",
      "an upload address",
    );
    const put = await fetch(init.upload_url, {
      signal: AbortSignal.timeout(120000),
      method: "PUT",
      headers: { "Content-Type": mime },
      body: new Uint8Array(buffer),
    });
    if (!put.ok) throw new Error(`upload ${put.status}`);
    return init.file_url;
  } catch (e) {
    return `data:${mime};base64,${buffer.toString("base64")}`;
  }
}

// Run one job to completion. onStatus gets "In queue (position 3)" style messages.
// onSubmit(sub) is called as soon as fal accepts the job, so the caller can save the request and pick it up again
// after a restart; resume = that saved request, to wait for a job already submitted instead of sending a new one.
export interface FalSubmission {
  request_id: string;
  status_url?: string;
  response_url?: string;
}
interface RunOptions {
  modelId: string;
  input?: Record<string, unknown>;
  projectId: string;
  purpose: string;
  onStatus?: (message: string) => void;
  onSubmit?: (sub: FalSubmission) => unknown;
  resume?: FalSubmission;
  timeoutMs?: number;
}
export interface VideoResult extends Media {
  mock?: boolean;
}

export async function run({
  modelId,
  input,
  projectId,
  purpose,
  onStatus,
  onSubmit,
  resume,
  timeoutMs = 15 * 60 * 1000,
}: RunOptions): Promise<VideoResult> {
  if (MOCK) return mockRun({ onStatus, onSubmit });
  if (!FAL.key)
    throw new ProviderError("No fal key. Add FAL_KEY to the .env file, then restart the server.", { provider: "fal" });
  const started = Date.now();
  const shown = { ...input };
  for (const k of Object.keys(shown))
    if (typeof shown[k] === "string" && shown[k].startsWith("data:")) shown[k] = "(inline image)";
  try {
    const sub =
      resume ||
      outside(
        FalSubmission,
        await req(`${QUEUE}/${modelId}`, { method: "POST", body: JSON.stringify(input) }),
        "fal",
        "a job number",
      );
    if (!resume && onSubmit)
      await onSubmit({ request_id: sub.request_id, status_url: sub.status_url, response_url: sub.response_url });
    let status: z.infer<typeof FalStatus> | undefined,
      noted = false;
    while (true) {
      // A sent job is never dropped: fal finishes and bills it whether or not Darkroom is watching. Running out of time
      // keeps it pending, so Darkroom checks on it again (video.ts) instead of letting it be paid for twice.
      if (Date.now() - started > timeoutMs)
        throw new ProviderError("fal is taking a long time with this clip. Darkroom keeps checking on it.", {
          provider: "fal",
          stillRunning: true,
          requestId: sub.request_id,
        });
      await new Promise(r => setTimeout(r, 4000));
      // Status checks are free: a check that fails or can't be read just means asking again.
      let raw: unknown;
      try {
        raw = await req(sub.status_url || `${QUEUE}/${modelId}/requests/${sub.request_id}/status`);
        status = outside(FalStatus, raw, "fal", "a status");
      } catch (e) {
        if (!noted) {
          noted = true; // once per clip, with what fal actually sent, so a change on fal's side shows in the log
          logCall(projectId, {
            provider: "fal",
            model: modelId,
            purpose: `${purpose}: status check`,
            requestId: sub.request_id,
            received: raw === undefined ? undefined : JSON.stringify(raw).slice(0, 2000),
            error: errorText(e),
          });
        }
        onStatus && onStatus("Waiting for fal to answer");
        continue;
      }
      if (status.status === "IN_QUEUE")
        onStatus && onStatus(`In queue${status.queue_position != null ? ` (position ${status.queue_position})` : ""}`);
      else if (status.status === "IN_PROGRESS") onStatus && onStatus("Generating");
      else if (status.status === "COMPLETED") break;
    }
    if (status?.error)
      throw new ProviderError(`fal: ${String(status.error)}`, { provider: "fal", requestId: sub.request_id });
    const resultRaw = await req(sub.response_url || `${QUEUE}/${modelId}/requests/${sub.request_id}`);
    const url = outside(FalResult, resultRaw, "fal", "a result with no video").video.url;
    // clipSheet was documented as "no extra cost" (Hero's own elements param, fal's docs) but
    // never confirmed against a real bill - log fal's own completion payload on every real clip that sends one, so
    // that claim can be checked against what fal actually returns instead of only its docs.
    if (input?.elements)
      logCall(projectId, {
        provider: "fal",
        model: modelId,
        purpose: `${purpose}: clipSheet cost check`,
        requestId: sub.request_id,
        received: JSON.stringify(resultRaw).slice(0, 2000),
      });
    const dl = await fetch(url, { signal: AbortSignal.timeout(300000) });
    if (!dl.ok)
      throw new ProviderError(`Could not download the clip (${dl.status}).`, {
        provider: "fal",
        requestId: sub.request_id,
      });
    const buffer = Buffer.from(await dl.arrayBuffer());
    logCall(projectId, {
      provider: "fal",
      model: modelId,
      purpose,
      input: shown,
      requestId: sub.request_id,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    return { buffer, mime: "video/mp4" };
  } catch (e) {
    logCall(projectId, {
      provider: "fal",
      model: modelId,
      purpose,
      input: shown,
      requestId: resume?.request_id,
      error: errorText(e),
    });
    throw e;
  }
}

export const ready = () => MOCK || !!FAL.key;

async function mockRun({ onStatus, onSubmit }: Pick<RunOptions, "onStatus" | "onSubmit">): Promise<VideoResult> {
  if (onSubmit) await onSubmit({ request_id: "mock" });
  onStatus && onStatus("In queue (test mode)");
  await new Promise(r => setTimeout(r, 400));
  onStatus && onStatus("Generating (test mode)");
  await new Promise(r => setTimeout(r, 600));
  return { buffer: Buffer.from("mock video"), mime: "video/mp4", mock: true };
}

export interface InterpolateInput {
  video: Media;
  numFrames?: number; // 1-4: how many real frames to generate between each pair of input frames (default 1)
  projectId: string;
  purpose: string;
}

// Real in-between frames for a clip already made, slowed past the point where ffmpeg just repeating frames would
// show as stutter - never another FAL.models tier (those are wired into shared/clips.ts's
// routeOf; this is a post-process on an existing clip, not a generation route). fal-ai/rife/video takes a
// video_url and an optional num_frames, and its result is a video - the exact shape run() already returns -
// confirmed against the live API, so this just composes upload() with run() rather than a second
// submit-and-wait implementation.
export async function interpolate({ video, numFrames, projectId, purpose }: InterpolateInput): Promise<VideoResult> {
  const videoUrl = await upload({ ...video, name: "interpolate-source.mp4" });
  return run({
    modelId: INTERPOLATION.rife.id,
    input: { video_url: videoUrl, num_frames: numFrames ?? 1 },
    projectId,
    purpose,
  });
}

// A silent WAV of an exact length, built by hand (no ffmpeg) - mirrors server/providers/elevenlabs.ts's silence(),
// parameterized by seconds instead of text length, so a mock foley sample is exactly as long as the video it was
// "generated" against, the same way a real video-conditioned model's reply would be.
function silentWav(seconds: number): Buffer {
  const rate = 8000,
    n = Math.max(1, Math.round(seconds * rate));
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

export interface FoleyInput {
  video: Media; // already speed-adjusted and audio-stripped (editor.ts's renderFoleySource)
  model: "mirelo" | "mmaudio";
  textPrompt?: string; // a short material hint, optional
  numSamples?: number; // mirelo only, 1-4; mmaudio always returns exactly one
  durationSeconds: number; // the video's own real length, so mmaudio's duration param (which doesn't auto-clamp
  // to the input like Mirelo's does) matches what was actually sent, and so the mock branch below can return a
  // sample of a realistic length.
  projectId: string;
  purpose: string;
}
export interface FoleyResult {
  samples: Media[];
}

// Video-conditioned foley: the model watches the clip itself and times its own output, instead of
// Claude guessing from a few frames. Mirelo (mirelo-ai/sfx2.0/video-to-audio) returns one or more separate audio
// files, `preserve_speech` on by default so it never generates new dialogue over a line already in the clip.
// MMAudio (fal-ai/mmaudio-v2) returns exactly one sample, muxed back into a video container - extractAudio pulls
// the sound back out - and has no speech protection at all, so it's a fallback only, never the default. Both
// schemas read against each model's own live fal page.
export async function videoToAudio({
  video,
  model,
  textPrompt,
  numSamples,
  durationSeconds,
  projectId,
  purpose,
}: FoleyInput): Promise<FoleyResult> {
  const cfg = model === "mirelo" ? FOLEY.mirelo : FOLEY.mmaudio;
  if (FAKE) {
    const n = model === "mirelo" ? Math.max(1, Math.min(4, Math.round(numSamples ?? 1))) : 1;
    return { samples: Array.from({ length: n }, () => ({ buffer: silentWav(durationSeconds), mime: "audio/wav" })) };
  }
  if (!FAL.key)
    throw new ProviderError("No fal key. Add FAL_KEY to the .env file, then restart the server.", { provider: "fal" });
  const started = Date.now();
  // Mirelo clamps its own duration to the video's length and accepts up to 600s; MMAudio has no such clamp (it
  // defaults to 8s regardless of input length) and tops out at 30s - each model's own real limit, not one shared
  // guess.
  const videoUrl = await upload({ ...video, name: "foley-source.mp4" }, { maxSeconds: model === "mirelo" ? 600 : 30 });
  const input: Record<string, unknown> =
    model === "mirelo"
      ? {
          video_url: videoUrl,
          ...(textPrompt ? { text_prompt: textPrompt } : {}),
          preserve_speech: true,
          num_samples: Math.max(1, Math.min(4, Math.round(numSamples ?? 1))),
        }
      : {
          video_url: videoUrl,
          prompt: textPrompt || "foley sound effects matching the motion and materials in the video",
          duration: Math.max(1, Math.min(30, Math.round(durationSeconds))),
        };
  const shown = { ...input };
  try {
    const sub = await submitJob(cfg.id, input);
    const result = await waitForJob(cfg.id, sub, 3 * 60 * 1000);
    let samples: Media[];
    if (model === "mirelo") {
      const parsed = outside(FalFoleyResult, result, "fal", "a foley result");
      samples = await Promise.all(
        parsed.audio.map(async a => ({ buffer: await fetchBytes(a.url), mime: "audio/wav" })),
      );
    } else {
      const parsed = outside(FalResult, result, "fal", "a foley result");
      const muxed = await fetchBytes(parsed.video.url);
      const audio = extractAudio(muxed);
      if (!audio) throw new ProviderError("Couldn't pull the audio out of MMAudio's reply.", { provider: "fal" });
      samples = [{ buffer: audio, mime: "audio/mpeg" }];
    }
    logCall(projectId, {
      provider: "fal",
      model: cfg.id,
      purpose,
      input: shown,
      requestId: sub.request_id,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    return { samples };
  } catch (e) {
    logCall(projectId, { provider: "fal", model: cfg.id, purpose, input: shown, error: errorText(e) });
    throw e;
  }
}

// ---------- image-editing jobs (move things inside a picture) ----------
// Same queue as run() above, but these come back with an image (or several), not a video, so they share a smaller,
// generic submit-and-wait instead of reusing run()'s video-shaped one.
async function submitJob(modelId: string, input: Record<string, unknown>): Promise<FalSubmission> {
  return outside(
    FalSubmission,
    await req(`${QUEUE}/${modelId}`, { method: "POST", body: JSON.stringify(input) }),
    "fal",
    "a job number",
  );
}

async function waitForJob(modelId: string, sub: FalSubmission, timeoutMs: number): Promise<ProviderJson> {
  const started = Date.now();
  while (true) {
    if (Date.now() - started > timeoutMs)
      throw new ProviderError("fal is taking a long time with this picture edit.", {
        provider: "fal",
        stillRunning: true,
      });
    await new Promise(r => setTimeout(r, 1500));
    let status: z.infer<typeof FalStatus>;
    try {
      status = outside(
        FalStatus,
        await req(sub.status_url || `${QUEUE}/${modelId}/requests/${sub.request_id}/status`),
        "fal",
        "a status",
      );
    } catch {
      continue; // a status check that fails or can't be read just means asking again
    }
    if (status.error) throw new ProviderError(`fal: ${String(status.error)}`, { provider: "fal" });
    if (status.status === "COMPLETED") break;
  }
  return req(sub.response_url || `${QUEUE}/${modelId}/requests/${sub.request_id}`);
}

async function fetchBytes(url: string): Promise<Buffer> {
  const dl = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!dl.ok) throw new ProviderError(`Could not download the result (${dl.status}).`, { provider: "fal" });
  return Buffer.from(await dl.arrayBuffer());
}

export interface PixelBox {
  x_min: number;
  y_min: number;
  x_max: number;
  y_max: number;
}
export interface SegmentInput {
  image: Media;
  // A rough box in picture pixels (the caller turns a click into one — see moves.ts) or a word, or both.
  box?: PixelBox | null;
  word?: string | null;
  projectId: string;
  purpose: string;
}

// Click a thing (as a rough box around the click — see below) or type a word for it: SAM 3 finds it and sends back
// one mask PNG, the same size as the picture it was given. $0.005 a call (LAYER_MODELS.segment), so it's fine to run
// on every click.
//
// Real-world finding from earlier testing: fal's SAM 3 endpoint returns
// zero masks for a bare point_prompts click, every time, on every picture tried — only a box or a word ever found
// anything. So a click is never sent as a point; moves.ts turns it into a small box around the clicked point
// first, and SAM 3 refines that into the thing's real edges.
export async function segment({ image, box, word, projectId, purpose }: SegmentInput): Promise<Media> {
  if (MOCK) {
    const dims = imageSize(image.buffer) || { w: 320, h: 180 };
    const cx = box ? (box.x_min + box.x_max) / 2 : dims.w / 2,
      cy = box ? (box.y_min + box.y_max) / 2 : dims.h / 2,
      bw = box ? box.x_max - box.x_min : undefined,
      bh = box ? box.y_max - box.y_min : undefined;
    return { buffer: mockMask(dims.w, dims.h, cx, cy, bw, bh), mime: "image/png" };
  }
  if (!FAL.key)
    throw new ProviderError("No fal key. Add FAL_KEY to the .env file, then restart the server.", { provider: "fal" });
  const modelId = LAYER_MODELS.segment.id;
  const input: Record<string, unknown> = { output_format: "png", max_masks: 1 };
  if (word) input.prompt = word;
  if (box)
    input.box_prompts = [
      {
        x_min: Math.round(box.x_min),
        y_min: Math.round(box.y_min),
        x_max: Math.round(box.x_max),
        y_max: Math.round(box.y_max),
      },
    ];
  const started = Date.now();
  const shown = { ...input };
  try {
    input.image_url = await upload({ ...image, name: "segment-source.png" });
    const sub = await submitJob(modelId, input);
    const result = outside(FalSegmentResult, await waitForJob(modelId, sub, 2 * 60 * 1000), "fal", "a mask");
    const buffer = await fetchBytes(result.masks[0].url);
    logCall(projectId, {
      provider: "fal",
      model: modelId,
      purpose,
      input: shown,
      requestId: sub.request_id,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    return { buffer, mime: "image/png" };
  } catch (e) {
    logCall(projectId, { provider: "fal", model: modelId, purpose, input: shown, error: errorText(e) });
    throw e;
  }
}

export interface EraseInput {
  image: Media;
  mask: Media;
  projectId: string;
  purpose: string;
}

// Fill the hole a masked thing leaves behind, reading from the picture around it (Bria Eraser). The mask marks only
// the hole; everything else in the reply is meant to be the same picture, though moves.ts never trusts that and
// checks it (server/lib/media.ts unchangedOutside).
export async function erase({ image, mask, projectId, purpose }: EraseInput): Promise<Media> {
  if (MOCK) return { buffer: image.buffer, mime: "image/png" }; // test mode: the "erased" picture is the original
  if (!FAL.key)
    throw new ProviderError("No fal key. Add FAL_KEY to the .env file, then restart the server.", { provider: "fal" });
  const modelId = LAYER_MODELS.erase.id;
  const input: Record<string, unknown> = { mask_type: "automatic" }; // the mask is SAM 3's, not hand-drawn
  const started = Date.now();
  const shown = { ...input };
  try {
    input.image_url = await upload({ ...image, name: "erase-image.png" });
    input.mask_url = await upload({ ...mask, name: "erase-mask.png" });
    const sub = await submitJob(modelId, input);
    const result = outside(FalEraseResult, await waitForJob(modelId, sub, 3 * 60 * 1000), "fal", "an erased picture");
    const buffer = await fetchBytes(result.image.url);
    logCall(projectId, {
      provider: "fal",
      model: modelId,
      purpose,
      input: shown,
      requestId: sub.request_id,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    return { buffer, mime: "image/png" };
  } catch (e) {
    logCall(projectId, { provider: "fal", model: modelId, purpose, input: shown, error: errorText(e) });
    throw e;
  }
}

export interface FillInput {
  image: Media;
  mask: Media;
  prompt: string;
  projectId: string;
  purpose: string;
}

// An alternative to erase(): FLUX Fill, given a procedural prompt ("continue the surrounding floor
// and wall exactly" — never a look word; Claude writes this, Gemini never touches fill or erase).
export async function fill({ image, mask, prompt, projectId, purpose }: FillInput): Promise<Media> {
  if (MOCK) return { buffer: image.buffer, mime: "image/png" };
  if (!FAL.key)
    throw new ProviderError("No fal key. Add FAL_KEY to the .env file, then restart the server.", { provider: "fal" });
  const modelId = LAYER_MODELS.fill.id;
  const input: Record<string, unknown> = { prompt, output_format: "png" };
  const started = Date.now();
  const shown = { ...input };
  try {
    input.image_url = await upload({ ...image, name: "fill-image.png" });
    input.mask_url = await upload({ ...mask, name: "fill-mask.png" });
    const sub = await submitJob(modelId, input);
    const result = outside(FalFillResult, await waitForJob(modelId, sub, 3 * 60 * 1000), "fal", "a filled picture");
    const buffer = await fetchBytes(result.images[0].url);
    logCall(projectId, {
      provider: "fal",
      model: modelId,
      purpose,
      input: shown,
      requestId: sub.request_id,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    return { buffer, mime: "image/png" };
  } catch (e) {
    logCall(projectId, { provider: "fal", model: modelId, purpose, input: shown, error: errorText(e) });
    throw e;
  }
}
