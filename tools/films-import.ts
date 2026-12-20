// Usage: npm run films:import -- <backup name> [--move]
// Brings every film's project.json, edit.json and ledger.jsonl into the database, all in one go or not at all, and
// checks each film reads back exactly as it was on disk. Refuses to start unless the offsite backup <backup name>
// passed (projects/_backups/<name>/offsite-check.json, from npm run backup:offsite). With --move, the old files then
// move into that backup's folder (moved/<film>/), so nothing reads stale state. Darkroom must be stopped while it runs.
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../server/config.js";
import { importFilms } from "../server/services/film-import.js";

const [name, ...flags] = process.argv.slice(2);
if (!name) {
  console.error("usage: npm run films:import -- <backup name> [--move]");
  process.exit(2);
}
const checkFile = path.join(PATHS.projects, "_backups", name, "offsite-check.json");
const check = fs.existsSync(checkFile) ? JSON.parse(fs.readFileSync(checkFile, "utf8")) : null;
if (!check || check.ok !== true) {
  console.error(
    `The offsite backup "${name}" hasn't passed (${checkFile}). Run npm run backup:offsite -- ${name} first.`,
  );
  process.exit(1);
}
const r = await importFilms({ moveTo: flags.includes("--move") ? name : undefined });
for (const f of r.films)
  console.log(
    `  ${f.id.padEnd(30)} ${String(f.shots).padStart(3)} shots  ${f.edit ? "timeline" : "no timeline"}  ` +
      `${f.spendLines} spend lines ($${f.spendTotal})`,
  );
for (const p of r.problems) console.error(`✗ ${p}`);
console.log(
  r.ok
    ? `✓ ${r.films.length} films in the database, each read back exactly as it was on disk.`
    : "✗ Nothing was brought in.",
);
process.exit(r.ok ? 0 : 1);
