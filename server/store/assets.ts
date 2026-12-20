// The assets table: every file of every film, where its bytes are in R2 (blobs/sha256/<hash>) and when it was
// last used. The copy under projects/<film>/assets/ is a cache: services/assets.ts fetches a missing one back from R2.
import { query, t } from "./db.js";

export interface AssetRow {
  film: string;
  path: string;
  sha256: string;
  bytes: number;
  mime: string;
  created_at: string;
  last_used_at: string;
  in_r2: boolean;
}

const fix = (r: AssetRow): AssetRow => ({ ...r, bytes: Number(r.bytes) });

// Record a file (or its new bytes, if the path was written again). in_r2 starts false until the upload is confirmed.
export async function recordAsset(a: Omit<AssetRow, "last_used_at" | "in_r2"> & { in_r2?: boolean }) {
  await query(
    `INSERT INTO ${await t("assets")} (film, path, sha256, bytes, mime, created_at, last_used_at, in_r2)
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7)
     ON CONFLICT (film, path) DO UPDATE SET sha256 = excluded.sha256, bytes = excluded.bytes, mime = excluded.mime,
       last_used_at = excluded.last_used_at,
       in_r2 = CASE WHEN ${await t("assets")}.sha256 = excluded.sha256 THEN ${await t("assets")}.in_r2 OR excluded.in_r2
                    ELSE excluded.in_r2 END`,
    [a.film, a.path, a.sha256, a.bytes, a.mime, a.created_at, a.in_r2 ?? false],
  );
}

export async function markInR2(film: string, path: string, sha256: string) {
  await query(`UPDATE ${await t("assets")} SET in_r2 = TRUE WHERE film = $1 AND path = $2 AND sha256 = $3`, [
    film,
    path,
    sha256,
  ]);
}

export async function getAsset(film: string, path: string): Promise<AssetRow | null> {
  const { rows } = await query<AssetRow>(`SELECT * FROM ${await t("assets")} WHERE film = $1 AND path = $2`, [
    film,
    path,
  ]);
  return rows.length ? fix(rows[0]) : null;
}

export async function assetPaths(film: string): Promise<string[]> {
  const { rows } = await query<{ path: string }>(`SELECT path FROM ${await t("assets")} WHERE film = $1`, [film]);
  return rows.map(r => r.path);
}

export async function touchAssets(film: string, paths: string[], at = new Date().toISOString()) {
  if (!paths.length) return;
  await query(`UPDATE ${await t("assets")} SET last_used_at = $3 WHERE film = $1 AND path = ANY($2)`, [
    film,
    paths,
    at,
  ]);
}

export async function waitingForR2(limit = 100): Promise<AssetRow[]> {
  const { rows } = await query<AssetRow>(
    `SELECT * FROM ${await t("assets")} WHERE NOT in_r2 ORDER BY created_at LIMIT $1`,
    [limit],
  );
  return rows.map(fix);
}

export async function countWaiting(): Promise<number> {
  const { rows } = await query<{ n: string }>(`SELECT count(*) AS n FROM ${await t("assets")} WHERE NOT in_r2`);
  return Number(rows[0].n);
}

// Files safe to drop from this Mac's cache: confirmed in R2 and not used since `before`, least recently used first.
export async function trimCandidates(before: string, limit = 5000): Promise<AssetRow[]> {
  const { rows } = await query<AssetRow>(
    `SELECT * FROM ${await t("assets")} WHERE in_r2 AND last_used_at < $1 ORDER BY last_used_at LIMIT $2`,
    [before, limit],
  );
  return rows.map(fix);
}
