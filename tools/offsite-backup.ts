// Usage: npm run backup:offsite -- <name>
// Copies each film's state into projects/_backups/<name>/, uploads everything under projects/ that R2 doesn't have,
// and confirms every file's hash is in R2. Writes the result beside the backup (offsite-check.json); exits 1 unless
// every hash is there. Films move into the database only after this passes.
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../server/config.js";
import * as r2 from "../server/providers/r2.js";
import { backUpOffsite } from "../server/services/offsite.js";

const PROGRESS_EVERY = 250;
const gb = (n: number) => (n / 1024 ** 3).toFixed(2);

async function main() {
  const name = process.argv[2];
  if (!name || !/^[\w.-]+$/.test(name)) {
    console.error("usage: npm run backup:offsite -- <name>   (letters, digits, dot, dash, underscore)");
    process.exit(1);
  }
  if (!r2.ready()) {
    console.error("R2 isn't set up: add R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET to .env.");
    process.exit(1);
  }
  console.log(`Backing up ${PATHS.projects} as "${name}"`);
  const t = Date.now();
  const { manifest, uploaded, verify } = await backUpOffsite(name, (done, total) => {
    if (done % PROGRESS_EVERY === 0 || done === total) console.log(`  ${done} / ${total} files`);
  });
  const bytes = manifest.files.reduce((a, f) => a + f.bytes, 0);
  const report = {
    name,
    at: manifest.at,
    minutes: Math.round((Date.now() - t) / 600) / 100,
    files: manifest.files.length,
    gb: Number(gb(bytes)),
    uploaded,
    ok: verify.ok,
    missing: verify.missing,
    wrongSize: verify.wrongSize,
  };
  fs.writeFileSync(path.join(PATHS.projects, "_backups", name, "offsite-check.json"), JSON.stringify(report, null, 1));
  console.log(
    `${verify.ok ? "✓" : "✗"} ${verify.checked} files (${gb(bytes)} GB), ${uploaded} uploaded this run, ` +
      `${verify.missing.length} missing, ${verify.wrongSize.length} wrong size, ${report.minutes} min`,
  );
  if (!verify.ok) process.exit(1);
}

main().catch(e => {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
