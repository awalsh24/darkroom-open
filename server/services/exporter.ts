// Export: one folder with every shot in cut order, ready to drag into CapCut.
// Clips are copied whole, exactly as generated (re-encoded only for "on twos"). With ffmpeg installed,
// Still shots become short clips of the picture held perfectly still (any camera move is added in CapCut);
// without ffmpeg they are exported as the image itself.
import type { Film, Shot } from "../../shared/types.js";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { projectDir, assetPath, loadProject, mutate } from "./projects.js";
import { ensureDir, slug } from "../lib/fsx.js";
import { ensureFilmLocal } from "./assets.js";
import { HttpError } from "../lib/http.js";
import { sizeOf } from "../../shared/format.js";
import { finalFile } from "../../shared/frames.js";

// Where a URL under /projects/<id>/exports/<rel> resolves to on disk, or null if <rel> would escape that folder
// (the Export step's Download button, and the old CapCut folder's per-shot files).
export function exportFilePath(projectId: string, rel: string): string | null {
  const dir = path.resolve(path.join(projectDir(projectId), "exports"));
  const file = path.resolve(path.join(dir, rel));
  return file === dir || file.startsWith(dir + path.sep) ? file : null;
}

export const hasFfmpeg = () => {
  try {
    return spawnSync("ffmpeg", ["-version"]).status === 0;
  } catch {
    return false;
  }
};
const pad = (n: number) => String(n).padStart(2, "0");

export async function exportProject(projectId: string) {
  const p = await loadProject(projectId);
  await ensureFilmLocal(projectId, p);
  const ff = hasFfmpeg();
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 15);
  const out = ensureDir(path.join(projectDir(projectId), "exports", `${slug(p.title)}_${stamp}`));
  const lines = [
    `${p.title}`,
    `Exported ${new Date().toLocaleString()}${p.exportOptions && p.exportOptions.onTwos ? " · on twos (12 fps)" : ""}`,
    "",
  ];
  const files = [],
    missing = [],
    placeholders = [];
  // "On twos": each drawing held for two frames (12 fps in a 24 fps file), the Spider-Verse look. It also hides small motion glitches.
  const twos = !!(p.exportOptions && p.exportOptions.onTwos);
  const look = twos ? ["-vf", "fps=12", "-r", "24"] : [];
  const { w: W, h: H } = sizeOf(p);
  // A still is held exactly as drawn: filled to the film's frame size, no zoom or drift (moves are added by hand in CapCut).
  const hold = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30`;

  for (const [i, s] of p.shots.entries()) {
    const n = pad(i + 1),
      name = `${n}_${slug(s.label, 40)}`;
    const dur = Math.max(1, Number(s.dur) || 3);
    let note;
    if (s.tier !== "still" && s.clip.file) {
      // Clips are exported whole, exactly as generated. Cutting is done in CapCut.
      const src = assetPath(projectId, s.clip.file),
        take = s.clip.takes.find(t => t.file === s.clip.file);
      const dest = path.join(out, `${name}${path.extname(src)}`);
      if (ff && twos && src.endsWith(".mp4"))
        await run(["-y", "-i", src, "-an", ...look, "-c:v", "libx264", "-pix_fmt", "yuv420p", dest]);
      else fs.copyFileSync(src, dest);
      files.push(path.basename(dest));
      note = `full clip, ${take?.seconds || "?"}s (shot planned at ${dur}s; cut it in the edit)${twos ? ", on twos" : ""}`;
    } else if (s.frame.file) {
      const src = assetPath(projectId, finalFile(s.frame) || "");
      if (ff) {
        const dest = path.join(out, `${name}.mp4`);
        await run([
          "-y",
          "-loop",
          "1",
          "-i",
          src,
          "-vf",
          hold,
          "-t",
          String(dur),
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          dest,
        ]);
        files.push(path.basename(dest));
        note = `still picture, held ${dur}s (no camera move; add one in CapCut if you want it)`;
        if (s.tier !== "still") {
          placeholders.push(i + 1);
          note = `PLACEHOLDER: no clip yet, so this is the key frame held still (${dur}s)`;
        }
      } else {
        const dest = path.join(out, `${name}${path.extname(src)}`);
        fs.copyFileSync(src, dest);
        files.push(path.basename(dest));
        note = `still image, hold it ${dur}s`;
        if (s.tier !== "still") {
          placeholders.push(i + 1);
          note = `PLACEHOLDER: no clip yet, ${note}`;
        }
      }
    } else {
      missing.push(i + 1);
      note = "MISSING: no frame or clip yet";
    }
    lines.push(
      `${n}  ${s.label}  (${dur}s, ${s.tier})`,
      `    ${note}`,
      s.vo ? `    VO: ${s.vo}` : "    VO: none",
      s.tier === "still" ? `    Camera: ${s.cam}` : "",
      "",
    );
  }

  if (p.song && p.song.file) {
    const src = assetPath(projectId, p.song.file);
    const dest = path.join(out, `00_song${path.extname(src)}`);
    fs.copyFileSync(src, dest);
    files.push(path.basename(dest));
  }
  fs.writeFileSync(
    path.join(out, "shot_list.txt"),
    lines
      .filter(l => l !== "")
      .join("\n")
      .replace(/\n(\d\d {2})/g, "\n\n$1") + "\n",
  );
  files.push("shot_list.txt");
  await mutate(projectId, (q: Film) => {
    q.lastExport = { folder: out, at: new Date().toISOString() };
  });
  return { folder: out, files, missing, placeholders, ffmpeg: ff };
}

// Animatic: every shot's key frame held for its planned length, in order, over the song, as one MP4.
// Approved clips replace their key frames (trimmed to the planned length), so it turns into a rough cut
// as you go. Shots with nothing yet are black. Costs nothing: it only uses what is already made.
export async function exportAnimatic(projectId: string) {
  if (!hasFfmpeg())
    throw new HttpError(
      409,
      "The animatic file needs ffmpeg. Install it with: brew install ffmpeg. (Play animatic works without it.)",
    );
  const p = await loadProject(projectId);
  if (!p.shots.length) throw new HttpError(409, "No shots yet.");
  await ensureFilmLocal(projectId, p);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 15);
  const dir = ensureDir(path.join(projectDir(projectId), "exports"));
  const out = path.join(dir, `${slug(p.title)}_animatic_${stamp}.mp4`);
  const args = ["-y"],
    chains: string[] = [],
    { w: W, h: H } = sizeOf(p);
  let total = 0,
    clips = 0,
    frames = 0,
    blank = 0;
  p.shots.forEach((s: Shot, i: number) => {
    const dur = Math.max(1, Number(s.dur) || 3);
    total += dur;
    const clip = s.tier !== "still" && s.clip.status === "approved" && s.clip.file && s.clip.file.endsWith(".mp4");
    if (clip) {
      args.push("-t", String(dur), "-i", assetPath(projectId, s.clip.file || ""));
      clips++;
    } else if (s.frame.file) {
      args.push("-loop", "1", "-t", String(dur), "-i", assetPath(projectId, finalFile(s.frame) || ""));
      frames++;
    } else {
      args.push("-f", "lavfi", "-t", String(dur), "-i", `color=c=black:s=${W}x${H}:r=24`);
      blank++;
    }
    chains.push(
      `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p,trim=duration=${dur},setpts=PTS-STARTPTS[v${i}]`,
    );
  });
  const n = p.shots.length;
  const filter =
    chains.join(";") + ";" + p.shots.map((_, i: number) => `[v${i}]`).join("") + `concat=n=${n}:v=1:a=0[v]`;
  const song = p.song && p.song.file ? assetPath(projectId, p.song.file) : null;
  if (song) args.push("-i", song);
  args.push("-filter_complex", filter, "-map", "[v]");
  if (song) args.push("-map", `${n}:a`, "-c:a", "aac", "-b:a", "192k");
  args.push(
    "-t",
    String(total),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    out,
  );
  await run(args);
  return { file: out, seconds: total, clips, frames, blank, song: !!song };
}

// Async so the server keeps answering (job progress, other pages) while ffmpeg works.
function run(args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const proc = spawn("ffmpeg", ["-loglevel", "error", ...args]);
    let err = "";
    proc.stderr.on("data", d => (err += d));
    proc.on("error", reject);
    proc.on("close", code => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${err.slice(0, 300)}`))));
  });
}
