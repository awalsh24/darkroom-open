// Run with: npm test
// The nightly snapshot and the restore drill. A snapshot restores into a scratch schema on the dev branch and
// matches the live database exactly; a change made after it is reported, not hidden; one a day is taken and ones past
// 30 days go; the scratch schema never outlives the drill.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import * as r2 from "../server/providers/r2.js";
import { mutate } from "../server/services/projects.js";
import { restoreDrill, snapshotIfDue, takeSnapshot } from "../server/services/snapshot.js";

const drillSchemas = async () => {
  const c = new pg.Client({
    connectionString: process.env.DATABASE_URL_DEV.replace("sslmode=require", "sslmode=verify-full"),
  });
  await c.connect();
  try {
    return (await c.query("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'drill\\_%'")).rows.length;
  } finally {
    await c.end();
  }
};

test("a snapshot restores into a scratch schema and matches the live database exactly", async () => {
  const id = await film({ title: "Kept", shots: [{ id: 1, prompt: "A room." }] });
  await mutate(id, p => {
    p.spent = 1.5;
  });
  const before = await drillSchemas();
  const snap = await takeSnapshot();
  assert.ok(snap.rows.films >= 1);
  const r = await restoreDrill(snap.key);
  assert.deepEqual(r.differences, []);
  assert.ok(r.compared.films >= 1);
  assert.equal(await drillSchemas(), before, "the scratch schema is gone");
});

test("a change made after the snapshot is reported by name", async () => {
  const id = await film({ title: "Before" });
  const snap = await takeSnapshot();
  await mutate(id, p => {
    p.title = "After";
  });
  const r = await restoreDrill(snap.key);
  assert.ok(
    r.differences.some(d => d.startsWith(`films ${id}: differs from live`)),
    r.differences.join("\n"),
  );
});

test("one snapshot a day is taken, and ones past 30 days are let go", async () => {
  const old = "backups/db/2026-01-01T03-00-00-000Z.json.gz";
  await r2.put(old, Buffer.from("old"));
  const noon = new Date("2027-03-10T12:00:00.000Z");
  const first = await snapshotIfDue(noon);
  assert.ok(first, "none from today yet: one is taken");
  assert.equal(await snapshotIfDue(new Date("2027-03-10T20:00:00.000Z")), null, "eight hours later: not due");
  assert.ok(await snapshotIfDue(new Date("2027-03-11T12:00:00.000Z")), "a day later: due again");
  const left = [];
  for await (const x of r2.list("backups/db/")) left.push(x.key);
  assert.ok(!left.includes(old), "the January one is past 30 days");
  assert.ok(left.includes(first.key));
});
