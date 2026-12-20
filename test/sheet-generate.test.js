// Run with: npm test
// A character or prop sheet can be generated in Darkroom, like a frame: from the prompt Copy prompt gives, saved
// as a new version that waits for review.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { generateSheet, removeCharacterSheet } from "../server/services/images.js";
import { composeImage } from "../server/prompts/compose.js";
import { loadProject } from "../server/services/projects.js";
import { listGenerations } from "../server/store/records.js";

const cast = async () =>
  await film({
    character: { name: "Ren", sheetPrompt: "Ren, a tall pilot." },
    cast: [{ id: "kid", name: "Kid", sheetPrompt: "A small kid.", locked: true }],
    props: [{ id: "toy", name: "Toy soldier", sheetPrompt: "A tin soldier." }],
  });

test("generating the lead's sheet saves it as a version waiting for review", async () => {
  const id = await cast();
  const p = await generateSheet(id, "sheet", "main");
  assert.match(p.character.sheet, /^refs\/character/);
  assert.equal(p.character.locked, false);
  assert.deepEqual(
    p.character.versions.map(v => [v.how, v.prompt]),
    [["Generated from the prompt", "Ren, a tall pilot."]],
  );
  assert.equal((await loadProject(id)).character.sheet, p.character.sheet);
});

test("generating again keeps the earlier sheet as a version and unapproves", async () => {
  const id = await cast();
  const first = (await generateSheet(id, "sheet", "kid")).cast[0].sheet;
  const p = await generateSheet(id, "sheet", "kid");
  const kid = p.cast[0];
  assert.notEqual(kid.sheet, first);
  assert.match(kid.sheet, /^refs\/character-kid/);
  assert.equal(kid.locked, false);
  assert.deepEqual(
    kid.versions.map(v => v.how),
    ["Generated from the prompt", "New sheet from the prompt"],
  );
});

test("a sheet generates as 16:9 even in a vertical film, and keeps its own size", async () => {
  const id = await film({
    format: "9:16",
    character: { name: "Ren", sheetPrompt: "Ren, a tall pilot." },
  });
  const p = await generateSheet(id, "sheet", "main");
  assert.deepEqual(p.character.sheetDims, { w: 640, h: 360 });
});

test("generating a sheet leaves a generations row carrying Gemini's own request id", async () => {
  const id = await cast();
  await generateSheet(id, "sheet", "main");
  const [g] = await listGenerations(id);
  assert.equal(g.kind, "sheet");
  assert.equal(g.item_id, "main");
  assert.equal(g.provider, "gemini");
  assert.equal(g.request_id, "mock-gemini-response-id");
});

test("a prop sheet generates the same way", async () => {
  const id = await cast();
  const p = await generateSheet(id, "prop", "toy");
  assert.match(p.props[0].sheet, /^refs\/prop-toy/);
  assert.equal(p.props[0].versions.length, 1);
});

test("a sheet with no prompt, or no such character, is refused", async () => {
  const id = await film({ character: { name: "Ren" } });
  await assert.rejects(generateSheet(id, "sheet", "main"), /no sheet prompt yet/);
  await assert.rejects(generateSheet(id, "sheet", "nobody"), /No such character/);
  await assert.rejects(generateSheet(id, "prop", "nothing"), /No such prop/);
});

test("a small fix changes the sheet as it is, saved as a version that says the fix", async () => {
  const id = await cast();
  await assert.rejects(generateSheet(id, "sheet", "main", "darker jacket"), /no sheet to fix yet/);
  await generateSheet(id, "sheet", "main");
  const p = await generateSheet(id, "sheet", "main", "darker jacket");
  assert.equal(p.character.versions.at(-1).how, "Fix: darker jacket");
  assert.equal(p.character.sheet, p.character.versions.at(-1).file);
});

test("the fix prompt sends the sheet itself as the picture to edit", async () => {
  const p = await loadProject(await cast());
  p.character.sheet = "refs/character.png";
  const c = composeImage(p, "sheet", p.character, { mode: "edit", note: "darker jacket" });
  assert.equal(c.refs[0].file, "refs/character.png");
  assert.match(c.prompt, /darker jacket/);
});

test("removing a sheet keeps it in the versions and unapproves", async () => {
  const id = await cast();
  const made = (await generateSheet(id, "sheet", "kid")).cast[0].sheet;
  const p = await removeCharacterSheet(id, "kid");
  assert.equal(p.cast[0].sheet, null);
  assert.equal(p.cast[0].locked, false);
  assert.ok(p.cast[0].versions.some(v => v.file === made));
});
