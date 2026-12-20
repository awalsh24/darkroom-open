// Run with: npm test
// Nothing is ever deleted: every picture and sheet keeps all its versions, each saying when and how it was made, and
// older films come forward without losing any. (UI restructure, Phase 1.)
import { film, shot, raw as rawDoc, writeRaw } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { assetPath, loadProject, normalize } from "../server/services/projects.js";
import * as images from "../server/services/images.js";
import { mockImage } from "../server/providers/mock.js";

const PNG = `data:image/png;base64,${mockImage().toString("base64")}`;
const files = list => list.map(v => v.file);
const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };

// ---------- older films come forward ----------
test("an older picture's history becomes its versions, with the current picture last", () => {
  const p = normalize({
    id: "old",
    shots: [{ ...SHOT, frame: { file: "k/3.png", history: ["k/1.png", "k/2.png"], promptUsed: "A room." } }],
  });
  const f = p.shots[0].frame;
  assert.deepEqual(files(f.versions), ["k/1.png", "k/2.png", "k/3.png"]);
  assert.equal(f.versions[2].prompt, "A room.");
  assert.equal(f.history, undefined, "the old list is gone, so nothing reads two places");
});

test("a removed picture from an older film is still a version", () => {
  const p = normalize({ id: "old", locations: [{ id: "room", still: { file: null, history: ["s/1.png"] } }] });
  assert.deepEqual(files(p.locations[0].still.versions), ["s/1.png"]);
});

test("an older film's last-frame history comes forward too", () => {
  const p = normalize({ id: "old", shots: [{ ...SHOT, endImage: "e/2.png", endImageHistory: ["e/1.png"] }] });
  assert.deepEqual(files(p.shots[0].end.versions), ["e/1.png", "e/2.png"]);
});

test("a film already on versions is left as it is", () => {
  const versions = [{ file: "k/1.png", at: "2026-11-01T00:00:00Z", how: "Generated", prompt: "x" }];
  const p = normalize({ id: "new", shots: [{ ...SHOT, frame: { file: "k/1.png", versions } }] });
  assert.deepEqual(p.shots[0].frame.versions, versions);
});

test("sheets replaced before versions existed are found on disk and come back as versions", async () => {
  const id = await film({ cast: [{ id: "theo", name: "Theo", sheet: "refs/character-theo_20261105134337.jpg" }] });
  const p = await loadProject(id);
  for (const f of [
    "character_20261105132147.jpg",
    "character_20261105133737.jpg",
    "character-view_20261105130000.jpg", // a view, not a sheet
    "character-theo_20261105132212.jpg",
    "character-theo_20261105134337.jpg",
  ]) {
    fs.mkdirSync(assetPath(id, "refs"), { recursive: true });
    fs.writeFileSync(assetPath(id, `refs/${f}`), "x");
  }
  const raw = await rawDoc(id);
  raw.character = { ...raw.character, sheet: "refs/character_20261105133737.jpg" };
  for (const c of [raw.character, ...raw.cast]) delete c.versions;
  await writeRaw(raw);
  const q = await loadProject(id);
  assert.deepEqual(files(q.character.versions), [
    "refs/character_20261105132147.jpg",
    "refs/character_20261105133737.jpg",
  ]);
  assert.deepEqual(files(q.cast[0].versions), [
    "refs/character-theo_20261105132212.jpg",
    "refs/character-theo_20261105134337.jpg",
  ]);
  assert.equal(q.character.sheet, "refs/character_20261105133737.jpg", "the sheet in use doesn't change");
  assert.ok(p, "the film loads");
});

// ---------- every new picture is a version ----------
test("a pasted picture becomes a version that says how and when it was made", async () => {
  const id = await film({ shots: [SHOT] });
  await images.upload(id, "kf", 1, PNG);
  const v = (await shot(id)).frame.versions;
  assert.equal(v.length, 1);
  assert.equal(v[0].file, (await shot(id)).frame.file);
  assert.equal(v[0].how, "Uploaded");
  assert.ok(v[0].at);
});

test("a generated picture keeps the prompt it was made from", async () => {
  const id = await film({ shots: [SHOT] });
  await images.generate(id, "kf", 1, { mode: "new" });
  const v = (await shot(id)).frame.versions.at(-1);
  assert.equal(v.file, (await shot(id)).frame.file);
  assert.match(v.prompt || "", /A room\./);
});

test("removing a picture keeps every version, and any one can come back", async () => {
  const id = await film({ shots: [SHOT] });
  await images.upload(id, "kf", 1, PNG);
  await images.upload(id, "kf", 1, PNG);
  const [first, second] = files((await shot(id)).frame.versions);
  await images.action(id, "kf", 1, { action: "clear" });
  assert.equal((await shot(id)).frame.file, null);
  assert.deepEqual(files((await shot(id)).frame.versions), [first, second]);
  await images.action(id, "kf", 1, { action: "restore", file: first });
  assert.equal((await shot(id)).frame.file, first);
  assert.equal((await shot(id)).frame.versions.length, 2, "bringing one back doesn't add a copy");
});

test("a new character sheet keeps the old one as a version", async () => {
  const id = await film();
  await images.setCharacterSheet(id, PNG);
  await images.setCharacterSheet(id, PNG);
  const c = (await loadProject(id)).character;
  assert.equal(c.versions.length, 2);
  assert.equal(c.versions[1].file, c.sheet);
});

test("a prop sheet keeps its versions, even after it's removed", async () => {
  const id = await film({ props: [{ id: "bag", name: "Bag" }] });
  await images.setPropSheet(id, "bag", PNG);
  await images.removePropSheet(id, "bag");
  const x = (await loadProject(id)).props[0];
  assert.equal(x.sheet, null);
  assert.equal(x.versions.length, 1);
});

test("saving the page never drops a sheet's versions", async () => {
  const { saveFromPage } = await import("../server/services/projects.js");
  const id = await film({ props: [{ id: "bag", name: "Bag" }] });
  await images.setPropSheet(id, "bag", PNG);
  await images.setPropSheet(id, "bag", PNG);
  await images.setCharacterSheet(id, PNG);
  await images.setCharacterSheet(id, PNG);
  const page = await loadProject(id);
  await saveFromPage(id, { ...page, props: page.props.map(x => ({ id: x.id, name: x.name, desc: "" })) });
  const q = await loadProject(id);
  assert.equal(q.props[0].versions.length, 2);
  assert.equal(q.character.versions.length, 2);
});

test("an earlier sheet version can be put back in use, and only one of its own", async () => {
  const id = await film({ props: [{ id: "bag", name: "Bag" }] });
  await images.setCharacterSheet(id, PNG);
  await images.setCharacterSheet(id, PNG);
  const first = (await loadProject(id)).character.versions[0].file;
  await images.useCharacterSheet(id, first);
  assert.equal((await loadProject(id)).character.sheet, first);
  await images.setPropSheet(id, "bag", PNG);
  await assert.rejects(images.usePropSheet(id, "bag", "refs/elsewhere.png"), e => e.status === 404);
});

test("a character sheet works like any picture: a new one or another version waits for review", async () => {
  const id = await film();
  await images.setCharacterSheet(id, PNG);
  const { mutate } = await import("../server/services/projects.js");
  await mutate(id, p => {
    p.character.locked = true;
  });
  await images.setCharacterSheet(id, PNG);
  assert.equal((await loadProject(id)).character.locked, false, "a new sheet needs approving");
  await mutate(id, p => {
    p.character.locked = true;
  });
  await images.useCharacterSheet(id, (await loadProject(id)).character.versions[0].file);
  assert.equal((await loadProject(id)).character.locked, false, "so does putting an earlier one back");
});

test("a prop sheet is approved like any picture, and a new one waits for review", async () => {
  const { mutate, saveFromPage } = await import("../server/services/projects.js");
  const id = await film({ props: [{ id: "bag", name: "Bag" }] });
  await images.setPropSheet(id, "bag", PNG);
  const page = await loadProject(id);
  page.props[0].locked = true;
  await saveFromPage(id, page);
  assert.equal((await loadProject(id)).props[0].locked, true, "approving on the page is saved");
  await images.setPropSheet(id, "bag", PNG);
  assert.equal((await loadProject(id)).props[0].locked, false);
  await mutate(id, () => {});
});
