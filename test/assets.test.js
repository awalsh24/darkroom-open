// Run with: npm test
// Media lives in R2 first: a save is recorded and sent to R2 by hash before it returns; the Mac's copy is a
// cache that refills from R2; an upload that fails waits and is sent later; a file written behind Darkroom's back is
// caught; trimming only ever touches files safe in R2 and unused for a week, and removes nothing unless switched on.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as r2 from "../server/providers/r2.js";
import { assetPath, loadProject } from "../server/services/projects.js";
import {
  ensureFilmLocal,
  filesNamedIn,
  indexUnrecorded,
  localCopy,
  readAsset,
  retryUploads,
  saveAsset,
  testHooks,
} from "../server/services/assets.js";
import { countWaiting, getAsset, touchAssets } from "../server/store/assets.js";
import { trimCache } from "../server/services/cache.js";

const sha = buf => crypto.createHash("sha256").update(buf).digest("hex");
const png = n => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), crypto.randomBytes(n)]);
const GB = 1024 ** 3;

test("a save is recorded and in R2, byte for byte, before it returns", async () => {
  const id = await film();
  const buf = png(5000);
  const rel = await saveAsset(id, "keyframes", "shot-1", { buffer: buf, mime: "image/png" });
  const a = await getAsset(id, rel);
  assert.equal(a.sha256, sha(buf));
  assert.equal(a.bytes, buf.length);
  assert.equal(a.in_r2, true);
  assert.deepEqual(await r2.get(r2.blobKey(sha(buf))), buf);
});

test("a file gone from the Mac comes back from R2 on first use, exactly, and is marked used", async () => {
  const id = await film();
  const buf = png(4000);
  const rel = await saveAsset(id, "settings", "room", { buffer: buf, mime: "image/png" });
  await touchAssets(id, [rel], "2026-01-01T00:00:00.000Z");
  fs.rmSync(assetPath(id, rel)); // the cache let it go
  const back = await readAsset(id, rel);
  assert.deepEqual(back.buffer, buf);
  assert.deepEqual(fs.readFileSync(assetPath(id, rel)), buf, "kept in the cache again");
  assert.notEqual((await getAsset(id, rel)).last_used_at, "2026-01-01T00:00:00.000Z");
  await assert.rejects(localCopy(id, "settings/never-made.png"), e => e.status === 404);
});

// Fix: the assets table can say in_r2 while the object itself is actually gone from R2 (a reset test
// store, or a real blob somehow lost) - that's the same "can't get it" outcome as never having been uploaded, not
// a crash. Found via a real e2e failure: Frames' new per-line "play this take" check calls get_edit
// far more eagerly than before, and the Edit library's own probing of every named file surfaced a stale row.
test("a file the assets table says is in R2, but R2 doesn't have, degrades like a never-made file instead of crashing", async () => {
  const id = await film();
  const buf = png(4000);
  const rel = await saveAsset(id, "settings", "ghost", { buffer: buf, mime: "image/png" });
  fs.rmSync(assetPath(id, rel)); // the cache let it go
  await r2.remove(r2.blobKey(sha(buf))); // R2 itself loses the blob too, though the assets row still says in_r2
  await assert.rejects(r2.get(r2.blobKey(sha(buf)))); // confirm the blob is really gone before trusting the rest
  await assert.rejects(localCopy(id, rel), e => e.status === 404);
  // ensureFilmLocal (what library()/getEdit actually call) must swallow this, not propagate it.
  await ensureFilmLocal(id, { shots: [{ frame: { file: rel } }] });
});

test("when R2 is out of reach the save still works, the file waits, and the retry sends it", async () => {
  const id = await film();
  const buf = png(3000);
  testHooks.failUploads = true;
  let rel;
  try {
    rel = await saveAsset(id, "keyframes", "offline", { buffer: buf, mime: "image/png" });
  } finally {
    delete testHooks.failUploads;
  }
  assert.equal((await getAsset(id, rel)).in_r2, false);
  assert.ok((await countWaiting()) >= 1);
  await retryUploads();
  assert.equal((await getAsset(id, rel)).in_r2, true);
  assert.deepEqual(await r2.get(r2.blobKey(sha(buf))), buf);
});

test("a file written straight into a film's folder is caught, recorded and sent", async () => {
  const id = await film();
  const buf = png(2000);
  fs.mkdirSync(path.dirname(assetPath(id, "refs/dropped.png")), { recursive: true });
  fs.writeFileSync(assetPath(id, "refs/dropped.png"), buf);
  assert.equal(await indexUnrecorded([id]), 1);
  assert.equal((await getAsset(id, "refs/dropped.png")).in_r2, true);
  assert.equal(await indexUnrecorded([id]), 0, "only once");
});

test("everything a film names is fetched back before work that reads plain paths", async () => {
  const a = png(1000),
    b = png(1000);
  const id = await film();
  const fa = await saveAsset(id, "keyframes", "a", { buffer: a, mime: "image/png" });
  const fb = await saveAsset(id, "clips", "b", { buffer: b, mime: "video/mp4" });
  fs.rmSync(assetPath(id, fa));
  fs.rmSync(assetPath(id, fb));
  const doc = { shots: [{ frame: { file: fa }, clip: { file: fb, takes: [{ file: fb }] } }], title: "Not/a file" };
  assert.deepEqual([...filesNamedIn(doc)].sort(), [fa, fb].sort());
  await ensureFilmLocal(id, doc);
  assert.deepEqual(fs.readFileSync(assetPath(id, fa)), a);
  assert.deepEqual(fs.readFileSync(assetPath(id, fb)), b);
  assert.ok(await loadProject(id));
});

test("trimming: with room to spare it does nothing; short of room it lists only safe, week-old files", async () => {
  const id = await film();
  const old = await saveAsset(id, "keyframes", "old", { buffer: png(6000), mime: "image/png" });
  const recent = await saveAsset(id, "keyframes", "recent", { buffer: png(6000), mime: "image/png" });
  testHooks.failUploads = true;
  let unsent;
  try {
    unsent = await saveAsset(id, "keyframes", "unsent", { buffer: png(6000), mime: "image/png" });
  } finally {
    delete testHooks.failUploads;
  }
  const now = new Date("2027-01-01T00:00:00.000Z");
  await touchAssets(id, [old, unsent], "2026-12-01T00:00:00.000Z"); // a month before "now"
  await touchAssets(id, [recent], "2026-12-30T00:00:00.000Z"); // two days before

  assert.deepEqual((await trimCache({ free: 20 * GB, now, apply: true })).files, []);

  const report = await trimCache({ free: 1 * GB, now, apply: false });
  const listed = report.files.filter(f => f.film === id).map(f => f.path);
  assert.deepEqual(listed, [old], "not the recent one, not the one that isn't in R2 yet");
  assert.ok(fs.existsSync(assetPath(id, old)), "off by default: nothing is removed");
  assert.match(report.why, /trimming is off/);

  const applied = await trimCache({ free: 1 * GB, now, apply: true });
  assert.ok(applied.files.some(f => f.path === old));
  assert.equal(fs.existsSync(assetPath(id, old)), false, "removed from this Mac once switched on");
  assert.ok(fs.existsSync(assetPath(id, recent)) && fs.existsSync(assetPath(id, unsent)));
  assert.ok((await readAsset(id, old)).buffer.length > 0, "and still there in R2");
});
