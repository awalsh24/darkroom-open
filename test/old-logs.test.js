// Run with: npm test
// The old call logs come into the calls table and R2 once, each checked against its file: the body matches the file,
// pictures inside become hash references (the bytes in R2), and the file itself is left exactly where it was.
import { film, root } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as r2 from "../server/providers/r2.js";
import { importOldLogs } from "../server/services/old-logs.js";
import { readCallBody } from "../server/store/calls.js";
import { query, t } from "../server/store/db.js";

test("an old log is imported once, checks out against its file, keeps its picture by hash, and stays on disk", async () => {
  const id = await film();
  const pic = crypto.randomBytes(4000);
  const sha = crypto.createHash("sha256").update(pic).digest("hex");
  const dir = path.join(root, id, "logs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "2026-11-15T21-26-03-477Z_gemini_m.json");
  const log = {
    time: "2026-11-15T21:26:03.477Z",
    provider: "gemini",
    model: "gemini-nano-banana-2.1",
    purpose: "new kf 1",
    attempts: 1,
    sent: [{ text: "Draw the room." }, { media: "image/png", bytes: 1234 }],
    received: [{ inlineData: { mimeType: "image/png", data: pic.toString("base64") } }],
  };
  fs.writeFileSync(file, JSON.stringify(log, null, 2));
  const before = fs.readFileSync(file);

  // The repo's own logs/ is never read: the loose-logs folder is an empty temp folder.
  const noLoose = fs.mkdtempSync(path.join(os.tmpdir(), "no-loose-logs-"));
  const first = await importOldLogs([id], () => {}, noLoose);
  assert.deepEqual(first.problems, []);
  assert.equal(first.imported, 1);
  assert.equal(first.checked, 1);
  const { rows } = await query(`SELECT * FROM ${await t("calls")} WHERE film = $1`, [id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].purpose, "new kf 1");
  assert.equal(rows[0].at, "2026-11-15T21:26:03.477Z");
  const back = await readCallBody(rows[0].body_key);
  assert.deepEqual(back.body.received, [{ media: "image/png", sha256: sha, bytes: pic.length }]);
  assert.deepEqual(back.body.sent, log.sent);
  assert.equal(back.body.importedFrom.path.endsWith("2026-11-15T21-26-03-477Z_gemini_m.json"), true);
  assert.deepEqual(await r2.get(r2.blobKey(sha)), pic, "the picture itself, in R2");

  const again = await importOldLogs([id], () => {}, noLoose);
  assert.equal(again.imported, 0, "nothing twice");
  assert.equal(again.checked, 1);
  assert.deepEqual(fs.readFileSync(file), before, "the file is untouched");
});
