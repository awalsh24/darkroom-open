// Cloudinary: a public, stable link for the finished video while Buffer posts it.
// Buffer fetches the file when each post publishes (which can be days later for a scheduled post), so the
// link has to last until then. Upload and delete are signed with the API secret (SHA-1 of the sorted params).
// Docs: https://cloudinary.com/documentation/image_upload_api_reference
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CLOUDINARY, MOCK } from "../config.js";
import { ProviderError } from "../lib/retry.js";
import { logCall } from "../lib/log.js";
import { errorName, errorText } from "../lib/errors.js";
import { CloudinaryUpload, outside } from "../lib/outside.js";
import type { ProviderJson } from "../lib/types.js";

export const ready = () => MOCK || !!(CLOUDINARY.cloud && CLOUDINARY.key && CLOUDINARY.secret);

function sign(params: Record<string, string | number>) {
  const base = Object.keys(params)
    .sort()
    .map(k => `${k}=${params[k]}`)
    .join("&");
  return crypto
    .createHash("sha1")
    .update(base + CLOUDINARY.secret)
    .digest("hex");
}

async function call(action: string, form: FormData, projectId: string, shown: unknown) {
  let r, j: ProviderJson;
  try {
    r = await fetch(`${CLOUDINARY.api}/${encodeURIComponent(CLOUDINARY.cloud)}/video/${action}`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(15 * 60 * 1000),
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    logCall(projectId, {
      provider: "cloudinary",
      model: action,
      purpose: "host video",
      input: shown,
      error: errorText(e),
    });
    throw new ProviderError(
      errorName(e) === "TimeoutError"
        ? "Cloudinary didn't finish receiving the video in time."
        : `Couldn't reach Cloudinary: ${errorText(e)}`,
      { provider: "cloudinary" },
    );
  }
  logCall(projectId, {
    provider: "cloudinary",
    model: action,
    purpose: "host video",
    input: shown,
    status: r.status,
    received: j,
  });
  if (!r.ok || j.error) {
    const msg = (j.error && j.error.message) || r.statusText;
    const why =
      r.status === 401
        ? "Cloudinary refused the key. Check CLOUDINARY_URL in .env."
        : r.status === 403
          ? "Cloudinary accepted the key but it isn't allowed to upload. Use the Root key: in Cloudinary, Settings → API Keys, copy the API environment variable of the key marked Root into CLOUDINARY_URL, then restart."
          : `Cloudinary ${r.status}: ${msg}`;
    throw new ProviderError(why, { status: r.status, provider: "cloudinary" });
  }
  return j;
}

// Upload the file; returns { url, publicId, bytes }.
export async function upload(projectId: string, file: string) {
  const bytes = fs.statSync(file).size;
  if (bytes > CLOUDINARY.maxBytes)
    throw new ProviderError(
      `The video is ${(bytes / 1e6).toFixed(0)} MB; the free hosting takes up to 100 MB, and Darkroom's 1080p copy didn't get it under. Export from CapCut at 1080p with the bitrate on Recommended (a minute is usually 30 to 60 MB).`,
      { provider: "cloudinary" },
    );
  const publicId = `darkroom/${crypto.randomUUID()}`;
  if (MOCK) return { url: `https://res.cloudinary.com/mock/video/upload/${publicId}.mp4`, publicId, bytes };
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { public_id: publicId, timestamp };
  const form = new FormData();
  form.append(
    "file",
    new Blob([fs.readFileSync(file)], { type: file.endsWith(".mov") ? "video/quicktime" : "video/mp4" }),
    path.basename(file),
  );
  form.append("api_key", CLOUDINARY.key);
  form.append("timestamp", String(timestamp));
  form.append("public_id", publicId);
  form.append("signature", sign(params));
  const j = await call("upload", form, projectId, { file: path.basename(file), bytes, publicId });
  const up = outside(CloudinaryUpload, j, "Cloudinary", "an upload with no link");
  return { url: up.secure_url, publicId: up.public_id || publicId, bytes: up.bytes || bytes };
}

// Remove the file once every platform has it (keeps the free plan's storage and bandwidth low).
export async function destroy(projectId: string, publicId?: string | null) {
  if (MOCK || !publicId) return { result: "ok" };
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { invalidate: "true", public_id: publicId, timestamp };
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, String(v));
  form.append("api_key", CLOUDINARY.key);
  form.append("signature", sign(params));
  return call("destroy", form, projectId, { publicId });
}
