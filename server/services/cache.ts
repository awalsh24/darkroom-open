// Keeping the Mac's copy of film media small. The real copy of every file is in R2; the one under
// projects/<film>/assets/ is a cache (services/assets.ts fetches a missing file back on first use).
//
// When the Mac has under 15 GB free, the least recently used files go first, but only files confirmed in R2 (checked
// again with R2 just before), and never one used in the last 7 days. Removal is OFF until explicitly turned on: set
// DARKROOM_CACHE_TRIM=on in .env. Until then the hourly check only reports what it would remove and why (health shows it).
import fs from "node:fs";
import { PATHS } from "../config.js";
import * as r2 from "../providers/r2.js";
import { trimCandidates, type AssetRow } from "../store/assets.js";
import { assetPath } from "./projects.js";

export const KEEP_FREE_BYTES = 15 * 1024 ** 3;
export const UNUSED_DAYS = 7;
const DAY_MS = 864e5;

export const freeBytes = () => {
  const s = fs.statfsSync(PATHS.projects);
  return s.bavail * s.bsize;
};

export interface TrimReport {
  at: string;
  applied: boolean;
  free: number;
  needed: number; // bytes to free to get back to KEEP_FREE_BYTES
  files: { film: string; path: string; bytes: number; lastUsed: string }[];
  bytes: number;
  why: string;
}

let last: TrimReport | null = null;
export const lastTrim = () => last;

export async function trimCache({
  apply = process.env.DARKROOM_CACHE_TRIM === "on",
  free = freeBytes(),
  now = new Date(),
  keep = KEEP_FREE_BYTES,
}: { apply?: boolean; free?: number; now?: Date; keep?: number } = {}): Promise<TrimReport> {
  const report: TrimReport = { at: now.toISOString(), applied: apply, free, needed: 0, files: [], bytes: 0, why: "" };
  if (free >= keep) {
    report.why = `${(free / 1024 ** 3).toFixed(1)} GB free: nothing to trim.`;
    return (last = report);
  }
  report.needed = keep - free;
  const before = new Date(now.getTime() - UNUSED_DAYS * DAY_MS).toISOString();
  for (const a of await trimCandidates(before)) {
    if (report.bytes >= report.needed) break;
    const file = assetPath(a.film, a.path);
    if (!fs.existsSync(file) || !(await stillInR2(a))) continue;
    if (apply) fs.rmSync(file);
    report.files.push({ film: a.film, path: a.path, bytes: a.bytes, lastUsed: a.last_used_at });
    report.bytes += a.bytes;
  }
  const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
  report.why =
    `${gb(free)} GB free, under ${gb(keep)} GB: ${report.files.length} files (${gb(report.bytes)} GB) unused for ` +
    `${UNUSED_DAYS}+ days and safe in R2 ${apply ? "were removed from this Mac" : "could be removed (trimming is off)"}.`;
  return (last = report);
}

const stillInR2 = async (a: AssetRow) => (await r2.head(r2.blobKey(a.sha256))) === a.bytes;
