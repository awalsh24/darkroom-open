// Run with: npm test
// Copy prompt opens an "outside generation" (section F), the next upload on the same card closes it
// as a Gemini-app picture, and an upload with no copy before it is a plain upload.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { assetPath, emptyClip, emptyFrame } from "../server/services/projects.js";
import { mockImage } from "../server/providers/mock.js";
import * as images from "../server/services/images.js";
import { createRouter } from "../server/lib/http.js";
import { register } from "../server/routes.js";
import { listGenerations, listOutcomes, listOutsideCopies, insertOutsideCopy } from "../server/store/records.js";

const PNG = `data:image/png;base64,${mockImage().toString("base64")}`;
const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };
const fresh = () => film({ shots: [{ ...SHOT, frame: emptyFrame(), clip: emptyClip() }] });

const router = createRouter();
register(router);
const call = (method, path, body = {}) => {
  const m = router.match(method, path);
  assert.ok(m, `no route for ${method} ${path}`);
  return m.handler(m.params, body);
};

test("Copy prompt then an upload on the same card is one gemini-app picture, with the time between", async () => {
  const id = await fresh();
  await images.recordCopy(id, "kf", 1);
  const [open] = await listOutsideCopies(id);
  assert.match(open.prompt, /A room\./);
  assert.equal(open.generation_id, null, "open until an upload closes it");
  await new Promise(r => setTimeout(r, 30));
  await images.upload(id, "kf", 1, PNG);

  const gens = await listGenerations(id);
  assert.equal(gens.length, 1);
  const [g] = gens;
  assert.equal(g.mode, "gemini-app");
  assert.equal(g.provider, "gemini-app");
  assert.equal(g.kind, "kf");
  assert.equal(g.item_id, "1");
  assert.equal(g.prompt, open.prompt, "the exact prompt that was copied");
  assert.equal(g.cost, 0);
  assert.equal(g.mock, true);
  assert.equal(g.params.takesKnown, false, "his takes inside Gemini are unknown, and the record says so");
  assert.match(g.output_sha256, /^[0-9a-f]{64}$/);
  assert.ok(g.output_file);
  assert.equal(g.started, open.at);
  assert.ok(g.seconds > 0, "the time between the copy and the upload");
  assert.equal((await listOutsideCopies(id))[0].generation_id, g.id, "the copy is closed by that generation");
});

test("an upload with no copy before it is mode upload", async () => {
  const id = await fresh();
  await images.upload(id, "kf", 1, PNG);
  const [g] = await listGenerations(id);
  assert.equal(g.mode, "upload");
  assert.equal(g.provider, "upload");
  assert.equal(g.seconds, 0);
  assert.equal(g.params.takesKnown, false);
});

test("a copy of another card, or older than 24 hours, stays open and the upload is a plain upload", async () => {
  const id = await fresh();
  await images.recordCopy(id, "end", 1);
  const old = new Date(Date.now() - 25 * 3600e3).toISOString();
  await insertOutsideCopy({ film: id, kind: "kf", itemId: "1", prompt: "old", attach: [], mock: true, at: old });
  await images.upload(id, "kf", 1, PNG);
  const [g] = await listGenerations(id);
  assert.equal(g.mode, "upload");
  assert.equal((await listOutsideCopies(id)).filter(c => c.generation_id === null).length, 2);
});

test("copying twice before one upload closes both with the one picture, using the last prompt", async () => {
  const id = await fresh();
  await images.recordCopy(id, "kf", 1);
  await images.recordCopy(id, "kf", 1);
  await images.upload(id, "kf", 1, PNG);
  const gens = await listGenerations(id);
  assert.equal(gens.length, 1);
  assert.deepEqual(
    (await listOutsideCopies(id)).map(c => c.generation_id),
    [gens[0].id, gens[0].id],
  );
});

test("a small-fix copy keeps the fix text, and the picture it closes with is a gemini-app one", async () => {
  const id = await fresh();
  await images.upload(id, "kf", 1, PNG);
  await images.recordCopy(id, "kf", 1, { mode: "edit", note: "brighter lamp" });
  await images.upload(id, "kf", 1, PNG);
  const gens = await listGenerations(id);
  assert.deepEqual(
    gens.map(g => [g.mode, g.fix_text]),
    [
      ["upload", null],
      ["gemini-app", "brighter lamp"],
    ],
  );
});

test("a crop made in the app is not an outside generation", async () => {
  const id = await fresh();
  await images.upload(id, "kf", 1, PNG);
  await images.upload(id, "kf", 1, PNG, "Cropped", { from: "keyframes/x.png", box: {} });
  assert.equal((await listGenerations(id)).length, 1);
});

test("the copy records the pictures to attach, with the hash of each", async () => {
  const id = await film(
    {
      shots: [{ ...SHOT, noChar: false, frame: emptyFrame(), clip: emptyClip() }],
      character: { name: "Ren", sheet: "refs/character.png" },
    },
    ["refs/character.png"],
  );
  await images.recordCopy(id, "kf", 1);
  const [c] = await listOutsideCopies(id);
  assert.ok(c.attach.length >= 1);
  assert.ok(c.attach.every(a => typeof a.label === "string" && "role" in a));
  const onDisk = crypto
    .createHash("sha256")
    .update(fs.readFileSync(assetPath(id, "refs/character.png")))
    .digest("hex");
  assert.ok(c.attach.some(a => a.file === "refs/character.png" && a.sha256 === onDisk));
});

test("a character sheet and a prop sheet link the same way", async () => {
  const id = await film({
    character: { name: "Ren", sheetPrompt: "Ren, a pilot." },
    props: [{ id: "toy", name: "Toy", sheetPrompt: "A tin soldier." }],
  });
  await images.recordCopy(id, "sheet", "main");
  await images.setCharacterSheet(id, PNG);
  await images.recordCopy(id, "prop", "toy");
  await images.setPropSheet(id, "toy", PNG);
  await images.setCharacterSheet(id, PNG);
  assert.deepEqual(
    (await listGenerations(id)).map(g => [g.kind, g.item_id, g.mode]),
    [
      ["sheet", "main", "gemini-app"],
      ["prop", "toy", "gemini-app"],
      ["sheet", "main", "upload"],
    ],
  );
});

test("the page's POST .../copied records the copy; reading the prompt records nothing", async () => {
  const id = await fresh();
  await call("GET", `/api/projects/${id}/frames/kf/1/prompt`);
  assert.equal((await listOutsideCopies(id)).length, 0);
  await call("POST", `/api/projects/${id}/frames/kf/1/copied`, {});
  await call("POST", `/api/projects/${id}/frames/kf/1/copied`, { note: "fix it" });
  assert.deepEqual(
    (await listOutsideCopies(id)).map(c => c.fix_text),
    [null, "fix it"],
  );
  await assert.rejects(async () => call("POST", `/api/projects/${id}/frames/nope/1/copied`, {}));
});

test("an approval after a gemini-app upload carries the decision time", async () => {
  const id = await fresh();
  await images.recordCopy(id, "kf", 1);
  await images.upload(id, "kf", 1, PNG);
  await images.action(id, "kf", 1, { action: "approve" });
  const o = (await listOutcomes(id)).find(x => x.kind === "approved");
  assert.ok(o.generation_id, "joined to the uploaded picture's record");
  assert.ok(o.ms_since_ready >= 0);
});
