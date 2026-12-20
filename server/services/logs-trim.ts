// Automatic removal of old call-log files: the one-JSON-file-per-call logs that predate the records tables
// (projects/<film>/logs/ and the global logs/), once `npm run logs:import` has brought a file into the database and
// confirmed, byte for byte, that what's in R2 still matches it (services/old-logs.ts: logFileVerified).
//
// A file is only ever removed when BOTH hold:
//   - it is verified: a calls row exists for it and R2's copy of its body matches the file exactly, right now
//   - it is at least TRIM_AFTER_DAYS old (by its own mtime, not when it was imported)
// A file that logs:import hasn't verified yet is never touched, no matter its age — logFileVerified is read-only and
// re-checked live every run, so a file is never trusted just because it was removable last time.
//
// Off by default, like the Mac's media cache (cache.ts): set DARKROOM_LOGS_TRIM=on in .env. Until then the daily
// check only reports what it would remove and why (health shows it, same shape as cache.ts's report).
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";
import { logFiles, logFileVerified } from "./old-logs.js";
import { listFilmRows } from "../store/films.js";

export const TRIM_AFTER_DAYS = 30;
const DAY_MS = 864e5;

export interface LogsTrimReport {
  at: string;
  applied: boolean;
  files: { film: string | null; file: string; bytes: number }[];
  bytes: number;
  skipped: number; // old enough, but not (yet) verified in the database
  why: string;
}

let last: LogsTrimReport | null = null;
export const lastLogsTrim = () => last;

export async function trimOldLogs({
  apply = process.env.DARKROOM_LOGS_TRIM === "on",
  now = new Date(),
  trimAfterDays = TRIM_AFTER_DAYS,
  globalLogs = path.join(ROOT, "logs"),
}: {
  apply?: boolean;
  now?: Date;
  trimAfterDays?: number;
  globalLogs?: string;
} = {}): Promise<LogsTrimReport> {
  const cutoff = now.getTime() - trimAfterDays * DAY_MS;
  const films = (await listFilmRows()).map(f => f.id);
  const report: LogsTrimReport = { at: now.toISOString(), applied: apply, files: [], bytes: 0, skipped: 0, why: "" };
  for (const { film, file } of logFiles(films, globalLogs)) {
    if (!fs.existsSync(file)) continue; // gone already, or mid-write
    const st = fs.statSync(file);
    if (st.mtimeMs > cutoff) continue; // too young regardless of import status
    if (!(await logFileVerified(file))) {
      report.skipped++;
      continue;
    }
    if (apply) fs.rmSync(file);
    report.files.push({ film, file: path.relative(ROOT, file), bytes: st.size });
    report.bytes += st.size;
  }
  const gb = (n: number) => (n / 1024 ** 3).toFixed(2);
  report.why =
    `${report.files.length} old, already-imported log file(s) (${gb(report.bytes)} GB) ` +
    `${trimAfterDays}+ days old ${apply ? "were removed" : "could be removed (trimming is off)"}` +
    (report.skipped
      ? `; ${report.skipped} more are old enough but not yet verified in the database, so left alone.`
      : ".");
  return (last = report);
}
