// Run with: npm test
// Locations and sheets are made the same way: a location has its own style and its own attach list like a
// sheet, and a sheet has Reject, a kept failure and the pictures it was made with like a location.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { composeImage, refPlan } from "../server/prompts/compose.js";
import { generateSheet, sheetAction, useCharacterSheet } from "../server/services/images.js";
import { loadProject, mergeFromPage, normalize } from "../server/services/projects.js";
import { locSheetRefs } from "../shared/attach.js";

const BIBLE = "The main film bible.";
const place = (loc = {}, over = {}) =>
  normalize({
    id: "t",
    title: "T",
    format: "9:16",
    style: BIBLE,
    styles: { dream: { image: "A dream style text.", motion: "" } },
    character: { name: "Ana" },
    locations: [
      {
        id: "kitchen",
        name: "Kitchen",
        prompt: "A kitchen.",
        refs: [{ file: "settings/kitchen_ref.png", caption: "the stove" }],
        ...loc,
      },
    ],
    ...over,
  });
const locPrompt = p => composeImage(p, "loc", p.locations[0]).prompt;
const locRefs = p => refPlan(p, "loc", p.locations[0]);

test("a location follows the style bible, or its own style from its prompt box", () => {
  assert.match(locPrompt(place()), /Style bible, follow exactly: The main film bible\./);
  const own = locPrompt(place({ ownStyle: "Grainy 16mm." }));
  assert.match(own, /Style for this picture, follow exactly: Grainy 16mm\./);
  assert.doesNotMatch(own, /main film bible/);
  assert.match(locPrompt(place({ style: "dream" })), /A dream style text\./);
});

test("a location in its own style is not sent the film's style reference picture", () => {
  const ref = { styleRef: "keyframes/shot-1.png" };
  assert.ok(locRefs(place({}, ref)).some(r => r.file === "keyframes/shot-1.png"));
  assert.ok(!locRefs(place({ ownStyle: "Grainy." }, ref)).some(r => r.file === "keyframes/shot-1.png"));
});

test("an older location sends its views as before; its own list replaces them once it has one", () => {
  assert.deepEqual(
    locRefs(place()).map(r => r.file),
    ["settings/kitchen_ref.png"],
  );
  assert.match(locRefs(place())[0].role, /existing view of this same location: the stove/);
  const own = locRefs(place({ sheetRefs: [{ id: "file:refs/up.png", role: "the tiles" }] }));
  assert.deepEqual(
    own.map(r => [r.file, r.role]),
    [["refs/up.png", "the tiles"]],
  );
  assert.deepEqual(locRefs(place({ sheetRefs: [] })), []);
  // The page's starting list is what was sent before.
  assert.deepEqual(locSheetRefs(place().locations[0]), [{ id: "file:settings/kitchen_ref.png", role: "the stove" }]);
});

test("the page saves a location's style and attach list, and only pictures the film has", () => {
  const cur = place();
  const page = structuredClone(cur);
  Object.assign(page.locations[0], {
    style: "dream",
    sheetRefs: ["file:settings/kitchen_ref.png", "file:refs/not-in-the-film.png"],
  });
  const next = mergeFromPage(cur, page);
  assert.equal(next.locations[0].style, "dream");
  assert.deepEqual(next.locations[0].sheetRefs, ["file:settings/kitchen_ref.png"]);
  // Left out by the page: kept.
  const again = mergeFromPage(next, {
    ...structuredClone(next),
    locations: [{ ...next.locations[0], sheetRefs: undefined }],
  });
  assert.deepEqual(again.locations[0].sheetRefs, ["file:settings/kitchen_ref.png"]);
  assert.throws(
    () => mergeFromPage(cur, { ...page, locations: [{ ...page.locations[0], style: "nope" }] }),
    /Style "nope" is used by the Kitchen picture/,
  );
});

test("the page never writes a sheet's review: its reject mark and error are the server's", () => {
  const cur = normalize({
    id: "t",
    title: "T",
    character: { name: "Ana" },
    props: [{ id: "cup", name: "Cup", sheet: "refs/cup.png", rejected: "refs/cup.png", sheetError: "boom" }],
  });
  const page = structuredClone(cur);
  Object.assign(page.props[0], { rejected: null, sheetError: null, refsUsed: [] });
  const next = mergeFromPage(cur, page);
  assert.equal(next.props[0].rejected, "refs/cup.png");
  assert.equal(next.props[0].sheetError, "boom");
});

test("a sheet can be rejected with a reason and the reject undone, like a picture", async () => {
  const id = await film({
    character: { name: "Ren", sheetPrompt: "Ren." },
    props: [{ id: "toy", name: "Toy", sheetPrompt: "A toy." }],
  });
  await assert.rejects(sheetAction(id, "sheet", "main", { action: "reject", reason: "style" }), /Nothing to reject/);
  let p = await generateSheet(id, "sheet", "main");
  const made = p.character.sheet;
  await assert.rejects(sheetAction(id, "sheet", "main", { action: "reject" }), /needs a reason/);
  p = await sheetAction(id, "sheet", "main", { action: "reject", reason: "style off" });
  assert.equal(p.character.rejected, made);
  assert.equal(p.character.locked, false);
  assert.deepEqual(p.character.rejectReason, { reason: "style off" });
  p = await sheetAction(id, "sheet", "main", { action: "unreject" });
  assert.equal(p.character.rejected, null);
  await assert.rejects(sheetAction(id, "sheet", "main", { action: "unreject" }), /isn't rejected/);
  // A prop's the same way.
  await generateSheet(id, "prop", "toy");
  p = await sheetAction(id, "prop", "toy", { action: "reject", reason: "style" });
  assert.equal(p.props[0].rejected, p.props[0].sheet);
});

test("a new sheet records the pictures it was made with; a picked version doesn't know them", async () => {
  const id = await film({ character: { name: "Ren", sheetPrompt: "Ren." } });
  const first = (await generateSheet(id, "sheet", "main")).character.sheet;
  let p = await generateSheet(id, "sheet", "main");
  assert.ok(Array.isArray(p.character.refsUsed));
  p = await useCharacterSheet(id, first);
  assert.equal(p.character.refsUsed, null);
});

test("a failed sheet keeps why, under the picture after the toast has gone", async () => {
  const id = await film({
    character: { name: "Ren", sheetPrompt: "Ren.", sheetRefs: ["file:refs/missing.png"] },
  });
  await assert.rejects(generateSheet(id, "sheet", "main"));
  const p = await loadProject(id);
  assert.ok(p.character.sheetError, "the failure is kept on the sheet");
});
