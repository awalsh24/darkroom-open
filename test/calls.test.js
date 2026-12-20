// Run with: npm test
// Model-call logs: complete (request and reply, pictures stored once by hash in R2), indexed in Postgres, and
// never in the way of a film save: with R2 and the index both stuck, saves still finish, and the log arrives once they
// recover. A log that can't be written is set aside and sent at the next start.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as r2 from "../server/providers/r2.js";
import { mutate, loadProject } from "../server/services/projects.js";
import { query, t } from "../server/store/db.js";
import {
  callsSettled,
  enqueueCall,
  pendingDir,
  readCallBody,
  sendPendingCalls,
  testHooks,
  writeCall,
} from "../server/store/calls.js";
import { logCall } from "../server/lib/log.js";

const png = Buffer.from("not really a png, but bytes");
const b64 = png.toString("base64");
const sha = crypto.createHash("sha256").update(png).digest("hex");
const call = (film, extra = {}) => ({
  film,
  at: new Date().toISOString(),
  provider: "gemini",
  model: "m",
  purpose: "new kf 1",
  body: {
    sent: [{ text: "Draw the room." }, { inline_data: { mime_type: "image/png", data: b64 } }],
    received: [{ inlineData: { mimeType: "image/png", data: b64 } }],
  },
  ...extra,
});
const rows = async filmId => (await query(`SELECT * FROM ${await t("calls")} WHERE film = $1`, [filmId])).rows;

test("a call is kept whole: its text exactly, each picture once by hash, and one index row", async () => {
  const id = await film();
  const callId = await writeCall(call(id));
  const [row] = await rows(id);
  assert.equal(row.id, callId);
  assert.equal(row.purpose, "new kf 1");
  const back = await readCallBody(row.body_key);
  assert.deepEqual(back.body.sent[0], { text: "Draw the room." });
  assert.deepEqual(back.body.sent[1], { media: "image/png", sha256: sha, bytes: png.length });
  assert.deepEqual(back.body.received[0], { media: "image/png", sha256: sha, bytes: png.length });
  assert.deepEqual(await r2.get(r2.blobKey(sha)), png, "the picture itself, byte for byte");
});

test("with R2 and the index both stuck, a film save still finishes, and the log arrives once they recover", async () => {
  const id = await film({ title: "Busy" });
  let releaseUpload, releaseInsert;
  const uploadStuck = new Promise(r => (releaseUpload = r)),
    insertStuck = new Promise(r => (releaseInsert = r));
  testHooks.beforeUpload = () => uploadStuck;
  testHooks.beforeInsert = () => insertStuck;
  try {
    for (let i = 0; i < 5; i++) logCall(id, { provider: "gemini", model: "m", purpose: `stuck ${i}` });
    const started = Date.now();
    await mutate(id, p => {
      p.title = "Saved while logs were stuck";
    });
    assert.ok(Date.now() - started < 5000, "the save didn't wait for the logs");
    assert.equal((await loadProject(id)).title, "Saved while logs were stuck");
    assert.equal((await rows(id)).length, 0, "nothing logged yet: still stuck");
    releaseUpload();
    releaseInsert();
    await callsSettled();
  } finally {
    delete testHooks.beforeUpload;
    delete testHooks.beforeInsert;
  }
  const logged = (await rows(id)).map(r => r.purpose).sort();
  assert.deepEqual(logged, ["stuck 0", "stuck 1", "stuck 2", "stuck 3", "stuck 4"], "each one, exactly once");
});

test("a log that keeps failing is set aside, then sent at the next start", { timeout: 30000 }, async () => {
  const id = await film({ title: "Offline" });
  testHooks.beforeUpload = async () => {
    throw new Error("R2 unreachable");
  };
  try {
    enqueueCall(call(id, { purpose: "set aside" }));
    await callsSettled();
  } finally {
    delete testHooks.beforeUpload;
  }
  const kept = fs.readdirSync(pendingDir()).filter(f => f.endsWith(".json"));
  assert.equal(kept.length, 1);
  assert.equal((await rows(id)).length, 0);
  assert.deepEqual(await sendPendingCalls(), { sent: 1, left: 0 });
  assert.deepEqual(
    (await rows(id)).map(r => r.purpose),
    ["set aside"],
  );
  assert.equal(fs.existsSync(path.join(pendingDir(), kept[0])), false, "the hand-off copy goes once it's written");
});
