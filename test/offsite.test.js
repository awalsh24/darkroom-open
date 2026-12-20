// Run with: npm test
// The offsite copy that must be confirmed before films move into the database: copy the state files, hash everything
// under projects/, upload what R2 lacks, then check every hash is really there. Runs against test mode's stand-in.
import { film, root } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as r2 from "../server/providers/r2.js";
import { backUpOffsite, verifyOffsite } from "../server/services/offsite.js";

const sha = buf => crypto.createHash("sha256").update(buf).digest("hex");

test("a backup copies each film's state, uploads every file once by hash, and confirms each one", async () => {
  const id = await film({ title: "Offsite" }, ["keyframes/1.png", "settings/room.png"]);
  fs.writeFileSync(path.join(root, id, "plan.json"), '{"version":"p1"}');
  fs.writeFileSync(path.join(root, id, "project.json"), '{"id":"before the move"}'); // a film not moved in yet
  const first = await backUpOffsite("t1");

  const out = path.join(root, "_backups", "t1");
  for (const f of ["plan.json", "project.json"])
    assert.deepEqual(fs.readFileSync(path.join(out, id, f)), fs.readFileSync(path.join(root, id, f)));
  const dump = JSON.parse(fs.readFileSync(path.join(out, "database.json"), "utf8"));
  assert.equal(dump.films.find(f => f.id === id).doc.title, "Offsite");

  const m = first.manifest;
  const png = m.files.find(f => f.path === `${id}/assets/keyframes/1.png`);
  assert.equal(png.sha256, sha(fs.readFileSync(path.join(root, id, "assets/keyframes/1.png"))));
  assert.ok(
    m.files.some(f => f.path === "_backups/t1/database.json"),
    "the backup folder is in the manifest",
  );
  assert.ok(!m.files.some(f => f.path.startsWith("_r2-test/")), "the stand-in store is never backed up into itself");
  assert.deepEqual(first.verify.missing, []);
  assert.equal(first.verify.checked, m.files.length);
  assert.ok(first.uploaded > 0);

  // The manifest itself is in R2, under the backup's name and by hash.
  const named = JSON.parse((await r2.get("backups/t1/manifest.json")).toString());
  assert.deepEqual(named, m);

  // Nothing changed: only the new database dump can differ, so at most that one file uploads again.
  const second = await backUpOffsite("t2");
  assert.ok(second.uploaded <= 1, `uploaded ${second.uploaded}`);
  assert.deepEqual(second.verify.missing, []);
});

test("a hash missing from R2, or there at the wrong size, is reported and fails the check", async () => {
  await film({ title: "Gap" }, ["keyframes/2.png"]);
  const { manifest } = await backUpOffsite("t3");
  const victim = manifest.files.find(f => f.path.endsWith("keyframes/2.png"));
  fs.rmSync(path.join(root, "_r2-test", r2.blobKey(victim.sha256)));
  const other = manifest.files.find(f => f.path.endsWith("database.json"));
  fs.writeFileSync(path.join(root, "_r2-test", r2.blobKey(other.sha256)), "short");

  const v = await verifyOffsite(manifest);
  assert.equal(v.ok, false);
  assert.deepEqual(
    v.missing.map(x => x.path),
    [victim.path],
  );
  assert.deepEqual(
    v.wrongSize.map(x => x.path),
    manifest.files.filter(f => f.sha256 === other.sha256).map(f => f.path),
  );
});

test("slice 1's SQLite file goes into the backup, file and tables, until films move to Postgres", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  fs.mkdirSync(path.join(root, "_data"), { recursive: true });
  const db = new DatabaseSync(path.join(root, "_data", "darkroom.db"));
  db.exec(`CREATE TABLE films (id TEXT PRIMARY KEY, doc TEXT, rev INTEGER, updated_at TEXT);
           CREATE TABLE edits (film TEXT PRIMARY KEY, doc TEXT, rev INTEGER, updated_at TEXT);
           CREATE TABLE spend (id INTEGER PRIMARY KEY, film TEXT, at TEXT, amount REAL, note TEXT);
           INSERT INTO films VALUES ('old-film', '{"id":"old-film","title":"Old"}', 3, '2026-11-17');`);
  db.close();
  const { manifest } = await backUpOffsite("t4");
  const dump = JSON.parse(fs.readFileSync(path.join(root, "_backups", "t4", "sqlite-database.json"), "utf8"));
  assert.equal(JSON.parse(dump.films[0].doc).title, "Old");
  assert.ok(manifest.files.some(f => f.path === "_data/darkroom.db"));
});
