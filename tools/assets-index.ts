// Usage: npm run assets:index -- <backup name>
// Fills the assets table for files that existed before R2-first saves, from that offsite backup's manifest
// (backups/<name>/manifest.json in R2): every projects/<film>/assets/... file with its sha256 and size, confirmed in R2
// by listing. Nothing is uploaded or changed on disk. A file whose size no longer matches the manifest is hashed again
// and recorded as it is now (services/assets.ts fileAsset). Running it twice is harmless.
import fs from "node:fs";
import { mimeFor } from "../server/lib/fsx.js";
import * as r2 from "../server/providers/r2.js";
import { assetPath } from "../server/services/projects.js";
import { fileAsset } from "../server/services/assets.js";
import { getAsset, recordAsset } from "../server/store/assets.js";
import { listFilmRows } from "../server/store/films.js";
import { closeDb } from "../server/store/db.js";

interface Entry {
  path: string;
  sha256: string;
  bytes: number;
}

async function main() {
  const name = process.argv[2];
  if (!name) throw new Error("usage: npm run assets:index -- <backup name>");
  const manifest = JSON.parse((await r2.get(`backups/${name}/manifest.json`)).toString("utf8")) as {
    at: string;
    files: Entry[];
  };
  const films = new Set((await listFilmRows()).map(f => f.id));
  const inR2 = new Map<string, number>();
  for await (const x of r2.list("blobs/sha256/")) inR2.set(x.key.slice("blobs/sha256/".length), x.size);

  let recorded = 0,
    rehashed = 0,
    already = 0,
    gone = 0;
  const notInR2: string[] = [];
  for (const f of manifest.files) {
    const m = /^([^/_][^/]*)\/assets\/(.+)$/.exec(f.path);
    if (!m || !films.has(m[1])) continue; // backups, deleted films, folders outside assets/
    const [, film, rel] = m;
    if (await getAsset(film, rel)) {
      already++;
      continue;
    }
    const file = assetPath(film, rel);
    if (fs.existsSync(file) && fs.statSync(file).size !== f.bytes) {
      await fileAsset(film, rel); // changed since the backup: record it as it is now
      rehashed++;
      continue;
    }
    if (!fs.existsSync(file)) gone++;
    const ok = inR2.get(f.sha256) === f.bytes;
    if (!ok) notInR2.push(f.path);
    const at = fs.existsSync(file) ? fs.statSync(file).mtime.toISOString() : manifest.at;
    await recordAsset({
      film,
      path: rel,
      sha256: f.sha256,
      bytes: f.bytes,
      mime: mimeFor(rel),
      created_at: at,
      in_r2: ok,
    });
    recorded++;
  }
  console.log(
    `✓ ${recorded} files recorded from ${name}, ${rehashed} hashed again (changed since), ${already} already recorded` +
      `${gone ? `, ${gone} no longer on this Mac (kept in R2)` : ""}.`,
  );
  if (notInR2.length) {
    console.error(`✗ ${notInR2.length} not found in R2 at their size; they wait for upload:`);
    for (const p of notInR2.slice(0, 20)) console.error(`  ${p}`);
  }
  await closeDb();
  process.exit(notInR2.length ? 1 : 0);
}

main().catch(e => {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
