// The film's finished video: rendered by the Edit step (adoptFinal), or uploaded as a raw file and kept with the project.
import type { IncomingMessage } from "node:http";
import type { Film } from "../../shared/types.js";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { HttpError } from "../lib/http.js";
import { fileAsset } from "./assets.js";
import { ensureDir, slug } from "../lib/fsx.js";
import { assetPath, mutate, loadProject } from "./projects.js";
import { PATHS } from "../config.js";
import { videoSeconds } from "../lib/media.js";

const MAX = 4 * 1024 ** 3; // TikTok's limit; Instagram and YouTube Shorts are smaller in practice

export async function receiveFinal(projectId: string, req: IncomingMessage) {
  await loadProject(projectId); // 404s on an unknown project
  const type = String(req.headers["content-type"] || "");
  if (!/^video\/(mp4|quicktime)/.test(type))
    throw new HttpError(400, "That isn't an MP4 or MOV video. Export from CapCut as MP4.");
  const size = Number(req.headers["content-length"] || 0);
  if (size > MAX) throw new HttpError(413, "That video is over 4 GB.");
  const original = decodeURIComponent(String(req.headers["x-filename"] || "final.mp4"));
  const rel = finalPath(projectId, original, type.includes("quicktime") ? ".mov" : ".mp4");
  await pipeline(req, fs.createWriteStream(assetPath(projectId, rel)));
  return setFinal(projectId, rel, original);
}

const VIDEO = /\.(mp4|mov)$/i;
function finalPath(projectId: string, original: string, ext: string) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const rel = `final/${slug(path.basename(original, path.extname(original)), 40) || "final"}_${stamp}${ext}`;
  ensureDir(path.dirname(assetPath(projectId, rel)));
  return rel;
}
// Every way a final video arrives ends here: recorded and sent to R2 (services/assets.ts), then set on the film.
const setFinal = async (projectId: string, rel: string, original: string) => {
  await fileAsset(projectId, rel);
  const bytes = fs.statSync(assetPath(projectId, rel)).size,
    seconds = videoSeconds(assetPath(projectId, rel));
  return mutate(projectId, (p: Film) => {
    p.final = { file: rel, name: original, bytes, seconds: seconds || 0, at: new Date().toISOString() };
  });
};

// A video Darkroom rendered itself (the Edit step): copied in as the film's final video, ready for Post.
export function adoptFinal(projectId: string, src: string, name: string) {
  const rel = finalPath(projectId, name, path.extname(src).toLowerCase());
  fs.copyFileSync(src, assetPath(projectId, rel));
  return setFinal(projectId, rel, name);
}

// ---------- the ready-to-post folder ----------
// CapCut's export location points at darkroom/ready-to-post. The Post step lists what's there, newest first,
// and "Use it" moves the file into the project, so the folder only ever holds videos not yet used.
// A file changed in the last few seconds is still being written by CapCut.
const SETTLE_MS = 5000;
export function readyList() {
  const dir = ensureDir(PATHS.readyToPost);
  const files = fs
    .readdirSync(dir)
    .filter(f => VIDEO.test(f) && !f.startsWith("."))
    .map(name => {
      const st = fs.statSync(path.join(dir, name));
      return { name, bytes: st.size, at: st.mtime.toISOString(), writing: Date.now() - st.mtimeMs < SETTLE_MS };
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  return { folder: dir, files };
}

export async function useReady(projectId: string, name: string) {
  await loadProject(projectId);
  const src = path.join(PATHS.readyToPost, path.basename(String(name || "")));
  if (!VIDEO.test(src) || !fs.existsSync(src))
    throw new HttpError(404, "That video isn't in the ready-to-post folder anymore.");
  if (Date.now() - fs.statSync(src).mtimeMs < SETTLE_MS)
    throw new HttpError(409, "CapCut is still writing that video. Try again when the export finishes.");
  if (fs.statSync(src).size > MAX) throw new HttpError(413, "That video is over 4 GB.");
  const rel = finalPath(projectId, path.basename(src), path.extname(src).toLowerCase());
  fs.renameSync(src, assetPath(projectId, rel)); // same disk: a move, not a copy
  return setFinal(projectId, rel, path.basename(src));
}
