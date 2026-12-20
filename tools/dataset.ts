// Usage: npm run dataset -- --film <id> | --style <name> [--name <folder name>] [--test-mode]
// Writes the approved pictures of a film or style, each with its prompt as a .txt caption and a manifest.jsonl line
// (source, model, style, plan version, sha256, approvals, trainable), to exports/dataset-<name>/ . It only reads the
// database; the folder must be new or empty. "trainable" is no / check / yes from the model list, not a verdict.
import path from "node:path";
import { buildDataset } from "../server/services/dataset.js";
import { closeDb } from "../server/store/db.js";

const args = process.argv.slice(2);
const flag = (n: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
try {
  const r = await buildDataset({
    film: flag("film"),
    style: flag("style"),
    name: flag("name"),
    outRoot: path.resolve("exports"),
    includeMock: args.includes("--test-mode"),
  });
  console.log(
    `${r.images} pictures written to ${r.dir} (trainable: ${r.trainable.yes} yes, ${r.trainable.check} check, ${r.trainable.no} no)`,
  );
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  await closeDb();
}
