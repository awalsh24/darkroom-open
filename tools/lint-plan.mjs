// Usage: npx tsx tools/lint-plan.mjs <plan.json> [film id | project.json]   Exit 1 if the plan has errors.
// Films live in the database from Nov 16: a film id, or a project.json path that's no longer there (its folder names
// the film), is read from it; an exported project.json still works.
import fs from "node:fs";
import path from "node:path";
import { lintPlan } from "../server/services/planlint.js";
import { readFilmDoc } from "../server/store/films.js";
const [file, film] = process.argv.slice(2);
if (!file) {
  console.error("usage: npx tsx tools/lint-plan.mjs <plan.json> [film id | project.json]");
  process.exit(2);
}
async function projectOf(arg) {
  if (!arg) return null;
  if (fs.existsSync(arg)) return JSON.parse(fs.readFileSync(arg, "utf8"));
  const id = arg.endsWith("project.json") ? path.basename(path.dirname(path.resolve(arg))) : arg;
  const p = await readFilmDoc(id);
  if (!p) {
    console.error(`No film called "${id}", so the plan can't be checked against it.`);
    process.exit(2);
  }
  return p;
}
const project = await projectOf(film);
const issues = lintPlan(JSON.parse(fs.readFileSync(file, "utf8")), project);
for (const x of issues) console.log(`${x.level === "error" ? "ERROR" : "warn "}  ${x.where}: ${x.msg}`);
const errors = issues.filter(x => x.level === "error").length;
console.log(
  errors
    ? `\n${errors} error(s): fix the prompts; plan not loaded.`
    : `\nPlan check passed${issues.length ? ` (${issues.length} warning(s))` : ""}.`,
);
process.exit(errors ? 1 : 0);
