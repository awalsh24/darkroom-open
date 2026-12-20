// Run with: npm test
// The dataset export. Approved pictures with their prompts as captions, a manifest line each, and a
// trainable flag taken from the model list (config.ts), so the terms live with the model and not in the engine.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { insertGeneration, insertOutcome } from "../server/store/records.js";
import { buildDataset } from "../server/services/dataset.js";
import { trainability } from "../server/lib/terms.js";
import { FAL } from "../server/config.js";

const out = () => fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-dataset-"));
const gen = (id, over = {}) =>
  insertGeneration({
    film: id,
    kind: "kf",
    itemId: "1",
    mode: "new",
    prompt: "a prompt",
    provider: "gemini",
    model: "gemini-x",
    params: {},
    inputs: [],
    planVersion: "v1",
    style: "looky",
    cost: 0.1,
    started: "2026-11-19T10:00:00.000Z",
    finished: "2026-11-19T10:00:01.000Z",
    seconds: 1,
    outputFile: "frames/a.png",
    outputSha256: "abc",
    mock: true,
    ...over,
  });
const approve = (id, file, over = {}) =>
  insertOutcome({ film: id, itemKind: "kf", itemId: "1", file, kind: "approved", mock: true, ...over });
const lines = dir =>
  fs
    .readFileSync(path.join(dir, "manifest.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(l => JSON.parse(l));

test("terms: each provider carries its flag, Kling is no, Seedance is check, uploads are check", () => {
  assert.equal(trainability("gemini-app", "gemini-app").trainable, "no");
  assert.equal(trainability("gemini", "x").trainable, "check");
  assert.equal(trainability("upload", "unknown").trainable, "check");
  assert.equal(trainability("fal", FAL.models.hero.id).trainable, "no");
  assert.equal(trainability("fal", FAL.models.fast.id).trainable, "check");
  assert.equal(trainability("somebody-new", "m").trainable, "check");
  assert.ok(trainability("fal", FAL.models.hero.id).note);
});

test("an approved picture is written with its caption and a manifest line", async () => {
  const id = await film({}, ["frames/a.png", "frames/b.png"]);
  await gen(id);
  await gen(id, { itemId: "2", outputFile: "frames/b.png", prompt: "never approved" });
  await approve(id, "frames/a.png");
  const r = await buildDataset({ film: id, name: "t1", outRoot: out(), includeMock: true });
  assert.equal(r.images, 1);
  const rows = lines(r.dir);
  assert.equal(rows.length, 1);
  const m = rows[0];
  assert.equal(m.model, "gemini-x");
  assert.equal(m.style, "looky");
  assert.equal(m.plan_version, "v1");
  assert.equal(m.trainable, "check");
  assert.equal(m.approvals, 1);
  assert.match(m.sha256, /^[0-9a-f]{64}$/);
  assert.equal(fs.readFileSync(path.join(r.dir, m.caption), "utf8"), "a prompt");
  assert.ok(fs.existsSync(path.join(r.dir, m.image)));
});

test("an approval he undid, a clip, and a test-mode row (unless asked for) are left out", async () => {
  const id = await film({}, ["frames/a.png", "frames/c.png", "clips/x.mp4"]);
  await gen(id);
  await approve(id, "frames/a.png", { at: "2026-11-19T10:01:00.000Z" });
  await insertOutcome({
    film: id,
    itemKind: "kf",
    itemId: "1",
    file: "frames/a.png",
    kind: "unapproved",
    mock: true,
    at: "2026-11-19T10:02:00.000Z",
  });
  await gen(id, { kind: "clip", outputFile: "clips/x.mp4" });
  await approve(id, "clips/x.mp4");
  await gen(id, { itemId: "3", outputFile: "frames/c.png" });
  await approve(id, "frames/c.png");
  const r1 = await buildDataset({ film: id, name: "t2", outRoot: out(), includeMock: true });
  assert.deepEqual(
    lines(r1.dir).map(m => m.file),
    ["frames/c.png"],
  );
  const r2 = await buildDataset({ film: id, name: "t3", outRoot: out(), includeMock: false });
  assert.equal(r2.images, 0);
});

test("by style it spans films; Gemini-app pictures are not trainable", async () => {
  const a = await film({}, ["frames/a.png"]);
  const b = await film({}, ["frames/a.png"]);
  await gen(a, { style: "shared" });
  await approve(a, "frames/a.png");
  await gen(b, { style: "shared", mode: "gemini-app", provider: "gemini-app", model: "gemini-app" });
  await approve(b, "frames/a.png");
  await gen(b, { style: "other", itemId: "9", outputFile: "frames/z.png" });
  const r = await buildDataset({ style: "shared", name: "t4", outRoot: out(), includeMock: true });
  const rows = lines(r.dir);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(m => m.trainable).sort(), ["check", "no"]);
  assert.equal(new Set(rows.map(m => m.image)).size, 2);
});

test("it needs a film or a style, and never writes into a folder that has files", async () => {
  await assert.rejects(buildDataset({ name: "x", outRoot: out() }), /--film|--style/);
  const id = await film({}, ["frames/a.png"]);
  const root = out();
  fs.mkdirSync(path.join(root, "dataset-t5"));
  fs.writeFileSync(path.join(root, "dataset-t5", "keep.txt"), "mine");
  await assert.rejects(buildDataset({ film: id, name: "t5", outRoot: root, includeMock: true }), /already has files/);
  assert.equal(fs.readFileSync(path.join(root, "dataset-t5", "keep.txt"), "utf8"), "mine");
});
