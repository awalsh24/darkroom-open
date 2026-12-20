// Usage: npm run films:export -- <out folder> [film id ...]
// Writes films from the database back out as project.json, edit.json and ledger.jsonl, one folder per film: a plain
// copy to read, and the way back to files. Every film unless ids are given. It never writes into projects/ itself.
import path from "node:path";
import { PATHS } from "../server/config.js";
import { listFilmRows } from "../server/store/films.js";
import { exportFilm } from "../server/services/film-import.js";

const [out, ...ids] = process.argv.slice(2);
if (!out) {
  console.error("usage: npm run films:export -- <out folder> [film id ...]");
  process.exit(2);
}
const to = path.resolve(out);
if (to === path.resolve(PATHS.projects) || to.startsWith(path.resolve(PATHS.projects) + path.sep)) {
  console.error("Export somewhere outside projects/, so a written-out copy can't be mistaken for a live film.");
  process.exit(2);
}
for (const id of ids.length ? ids : (await listFilmRows()).map(f => f.id)) console.log(`  ${await exportFilm(id, to)}`);
