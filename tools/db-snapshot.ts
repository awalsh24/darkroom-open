// Usage: npm run db:snapshot
// Takes a snapshot of every table now (the server also takes one each night), to R2 at backups/db/<time>.json.gz.
import { takeSnapshot } from "../server/services/snapshot.js";
import { closeDb } from "../server/store/db.js";

const s = await takeSnapshot();
console.log(
  `✓ ${s.key} (${(s.bytes / 1024).toFixed(0)} KB): ${Object.entries(s.rows)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ")}`,
);
await closeDb();
