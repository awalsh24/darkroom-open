// Usage: npm run restore:drill [-- <snapshot key>]
// Loads the latest snapshot (or the one named) into a scratch schema on the Neon dev branch, compares every film,
// timeline, spend line and call row with the live database exactly, then removes the scratch schema. Exits 1 if
// anything in the snapshot didn't restore exactly; rows written since the snapshot are listed, not counted as failures.
import { restoreDrill } from "../server/services/snapshot.js";
import { closeDb } from "../server/store/db.js";

const r = await restoreDrill(process.argv[2]);
const broken = r.differences.filter(d => d.includes("didn't restore exactly") || d.includes("gone from live"));
console.log(`Snapshot ${r.snapshot} (taken ${r.snapshotAt})`);
console.log(
  `Restored and compared: ${Object.entries(r.compared)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ")}`,
);
for (const d of r.differences) console.log(`  ${d}`);
console.log(
  broken.length
    ? `✗ ${broken.length} rows didn't restore exactly.`
    : `✓ Every row in the snapshot restored exactly${r.differences.length ? "; the rest changed after it" : ""}.`,
);
await closeDb();
process.exit(broken.length ? 1 : 0);
