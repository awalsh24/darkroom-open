// File helpers: safe names, atomic JSON writes, data-URL decoding.
import type { Media, ProviderJson } from "./types.js";
import fs from "node:fs";
import path from "node:path";

export const slug = (s: string, max = 60) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, max) || "item";

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJsonFile(file: string, fallback: ProviderJson = null): ProviderJson {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

// Write to a temp file then rename, so a crash never leaves half a project file.
export function writeJsonFile(file: string, data: unknown) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

export function parseDataUrl(s: unknown): Media | null {
  const m = /^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/s.exec(String(s || ""));
  return m ? { mime: m[1], buffer: Buffer.from(m[2], "base64") } : null;
}

export const extFor = (mime: string) =>
  mime.includes("jpeg") || mime.includes("jpg")
    ? ".jpg"
    : mime.includes("webp")
      ? ".webp"
      : mime.includes("png")
        ? ".png"
        : mime.includes("mp4")
          ? ".mp4"
          : mime.includes("webm")
            ? ".webm"
            : mime.includes("pdf")
              ? ".pdf"
              : mime.includes("mpeg")
                ? ".mp3"
                : mime.includes("wav")
                  ? ".wav"
                  : mime.includes("m4a") || mime.includes("mp4a")
                    ? ".m4a"
                    : ".bin";

export const mimeFor = (file: string) =>
  ({
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".pdf": "application/pdf",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
  })[path.extname(file).toLowerCase()] || "application/octet-stream";
