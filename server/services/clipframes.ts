// The real last frame of a generated clip, pulled out with ffmpeg so the next shot can use it as its
// continuity reference. Nothing in it is invented by an image model. Extracted on demand and cached on the
// clip with the clip file it came from, so a new take is extracted again.
import type { Film, Shot } from "../../shared/types.js";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { hasFfmpeg } from "./exporter.js";
import { assetPath, mutate } from "./projects.js";
import { ensureLocal, saveAsset } from "./assets.js";
import { rawClip } from "../../shared/frames.js";

function lastFrameJpeg(input: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Seek near the end and keep overwriting one image: what remains is the final decoded frame.
    const out = `${input}.last.jpg`;
    const proc = spawn("ffmpeg", [
      "-loglevel",
      "error",
      "-y",
      "-sseof",
      "-1",
      "-i",
      input,
      "-update",
      "1",
      "-q:v",
      "2",
      out,
    ]);
    let err = "";
    proc.stderr.on("data", d => (err += d));
    proc.on("error", reject);
    proc.on("close", code => {
      if (code !== 0 || !fs.existsSync(out))
        return reject(new Error(`ffmpeg could not read the clip's last frame: ${err.slice(0, 200)}`));
      const buffer = fs.readFileSync(out);
      fs.unlinkSync(out);
      resolve(buffer);
    });
  });
}

// Returns the project after making sure shot `prevId`'s current clip has its last frame on file (when possible).
export async function ensureClipLastFrame(projectId: string, p: Film, prev: Shot | null) {
  const c = prev && prev.clip;
  if (!c || !c.file || (c.lastFrame && c.lastFrame.from === c.file) || !hasFfmpeg()) return p;
  await ensureLocal(projectId, [rawClip(c)]);
  const input = assetPath(projectId, rawClip(c) || ""); // the original: a colour-swapped copy would teach the next frame the wrong colour
  if (!fs.existsSync(input)) return p;
  const buffer = await lastFrameJpeg(input);
  const file = await saveAsset(projectId, "keyframes", `shot-${prev.id}-clip-last`, { buffer, mime: "image/jpeg" });
  return mutate(projectId, (q: Film) => {
    const s = q.shots.find(x => String(x.id) === String(prev.id));
    if (s && s.clip.file === c.file) s.clip.lastFrame = { file, from: c.file || "" };
  });
}
