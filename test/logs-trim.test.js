// Run with: npm test
// Feature 1 follow-up: old call-log files are only ever removed once they're verified in the database (byte for byte,
// right now) AND at least 30 days old. A file nothing has imported yet must never be removed, no matter its age —
// this is the one test file where that "never" is checked directly, since the trim is destructive and irreversible.
import { film, root } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importOldLogs } from "../server/services/old-logs.js";
import { trimOldLogs } from "../server/services/logs-trim.js";

const DAY_MS = 864e5;
const noLoose = () => fs.mkdtempSync(path.join(os.tmpdir(), "no-loose-logs-"));

async function oneLog(id, { ageDays = 0, purpose = "new kf 1" } = {}) {
  const dir = path.join(root, id, "logs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `log-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ time: new Date().toISOString(), provider: "gemini", model: "m", purpose, sent: [], received: [] }),
  );
  const old = Date.now() - ageDays * DAY_MS;
  fs.utimesSync(file, old / 1000, old / 1000);
  return file;
}

test("a verified, 30+ day old log is only removed when trimming is switched on", async () => {
  const id = await film();
  const file = await oneLog(id, { ageDays: 31 });
  await importOldLogs([id], () => {}, noLoose());

  const dryRun = await trimOldLogs({ apply: false, globalLogs: noLoose() });
  assert.equal(dryRun.applied, false);
  assert.equal(dryRun.files.length, 1);
  assert.ok(fs.existsSync(file), "a dry run never deletes anything");

  const real = await trimOldLogs({ apply: true, globalLogs: noLoose() });
  assert.equal(real.files.length, 1);
  assert.equal(real.files[0].film, id);
  assert.ok(!fs.existsSync(file), "once applied, the verified old file is gone");
});

test("a verified log under 30 days old is left alone even with trimming on", async () => {
  const id = await film();
  const file = await oneLog(id, { ageDays: 10 });
  await importOldLogs([id], () => {}, noLoose());
  const r = await trimOldLogs({ apply: true, globalLogs: noLoose() });
  assert.equal(r.files.length, 0);
  assert.ok(fs.existsSync(file));
});

test("a log nothing has imported yet is never removed, no matter how old", async () => {
  const id = await film();
  const file = await oneLog(id, { ageDays: 400 }); // old enough many times over
  // No importOldLogs call at all: this file was never brought into the database.
  const r = await trimOldLogs({ apply: true, globalLogs: noLoose() });
  assert.ok(!r.files.some(f => f.film === id));
  assert.ok(r.skipped >= 1); // other tests in this file may leave their own skipped files on disk too
  assert.ok(fs.existsSync(file), "an unimported file is never touched, regardless of age");
});

test("a log that was imported but whose file has since changed is treated as unverified, not removed", async () => {
  const id = await film();
  const file = await oneLog(id, { ageDays: 40 });
  await importOldLogs([id], () => {}, noLoose());
  // The file on disk no longer matches what was imported (edited by hand, or corrupted).
  fs.writeFileSync(
    file,
    JSON.stringify({ time: new Date().toISOString(), provider: "gemini", model: "m", purpose: "changed" }),
  );
  const old = Date.now() - 40 * DAY_MS;
  fs.utimesSync(file, old / 1000, old / 1000);
  const r = await trimOldLogs({ apply: true, globalLogs: noLoose() });
  assert.ok(!r.files.some(f => f.film === id));
  assert.ok(r.skipped >= 1);
  assert.ok(fs.existsSync(file));
});
