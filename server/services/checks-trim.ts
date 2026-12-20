// Automatic removal of Claude's render-check scratch files (render_clip's output on disk; render_frame
// and render_frames clean up their own temp files immediately and never leave anything behind). These live at
// assets/edit/.checks/ in every film, dot-prefixed so adoptLooseFiles (server/services/editor.ts) never mistakes
// one for new media, and are only ever a "let me look at this before I touch it" aid of Claude's — never a Final,
// never part of an export, never meant to be kept.
//
// Off by default, like the Mac's media cache (cache.ts) and the old per-call logs (logs-trim.ts): set
// DARKROOM_CHECKS_TRIM=on in .env. Until then the hourly check only reports what it would remove.
import fs from "node:fs";
import path from "node:path";
import { assetsDir } from "./projects.js";
import { listFilmRows } from "../store/films.js";

export const TRIM_AFTER_HOURS = 24;
const HOUR_MS = 36e5;

export interface ChecksTrimReport {
  at: string;
  applied: boolean;
  files: { film: string; file: string; bytes: number }[];
  bytes: number;
  why: string;
}

let last: ChecksTrimReport | null = null;
export const lastChecksTrim = () => last;

export async function trimRenderChecks({
  apply = process.env.DARKROOM_CHECKS_TRIM === "on",
  now = new Date(),
  trimAfterHours = TRIM_AFTER_HOURS,
}: { apply?: boolean; now?: Date; trimAfterHours?: number } = {}): Promise<ChecksTrimReport> {
  const cutoff = now.getTime() - trimAfterHours * HOUR_MS;
  const films = (await listFilmRows()).map(f => f.id);
  const report: ChecksTrimReport = { at: now.toISOString(), applied: apply, files: [], bytes: 0, why: "" };
  for (const film of films) {
    const dir = path.join(assetsDir(film), "edit", ".checks");
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      const st = fs.statSync(file);
      if (!st.isFile() || st.mtimeMs > cutoff) continue;
      if (apply) fs.rmSync(file);
      report.files.push({ film, file: path.relative(assetsDir(film), file), bytes: st.size });
      report.bytes += st.size;
    }
  }
  const mb = (n: number) => (n / 1024 ** 2).toFixed(1);
  report.why =
    `${report.files.length} render-check file(s) (${mb(report.bytes)} MB) ${trimAfterHours}+ hours old ` +
    `${apply ? "were removed" : "could be removed (trimming is off)"}.`;
  return (last = report);
}
