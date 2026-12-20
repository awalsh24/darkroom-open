// Run with: npm test
// Views of a character or a location: "+" adds an empty one, which is then uploaded, chosen from the film, or
// drawn from the sheet or the location's picture and a few words. Both owners work the same way; an empty view is
// never sent with a shot.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { composeImage, composeView } from "../server/prompts/compose.js";
import { addView, chooseView, generateView, removeView, uploadView, useViewVersion } from "../server/services/views.js";
import { loadProject, mergeFromPage, mutate, normalize } from "../server/services/projects.js";
import { listGenerations } from "../server/store/records.js";

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const BIBLE = "The main film bible.";

const withSheet = () =>
  film({
    style: BIBLE,
    character: { name: "Ren", sheetPrompt: "Ren.", sheet: "settings/room.png" },
    locations: [
      { id: "room", name: "Room", prompt: "A room.", still: { file: "settings/room.png", status: "approved" } },
    ],
  });

// Like withSheet(), but the sheet it's drawn from really exists on disk — needed to generate for real (every other
// test here only composes, uploads or is refused before needMedia ever looks for the file).
const withSheetOnDisk = () =>
  film(
    {
      style: BIBLE,
      character: { name: "Ren", sheetPrompt: "Ren.", sheet: "settings/room.png" },
      locations: [
        { id: "room", name: "Room", prompt: "A room.", still: { file: "settings/room.png", status: "approved" } },
      ],
    },
    ["settings/room.png"],
  );

test("older views get an id from their file, the same on every load", () => {
  const p = normalize({
    id: "t",
    title: "T",
    character: { name: "Ren", views: [{ file: "refs/a.png", caption: "side" }] },
  });
  const again = normalize(structuredClone(p));
  assert.match(p.character.views[0].id, /^v-[0-9a-f]{10}$/);
  assert.equal(again.character.views[0].id, p.character.views[0].id);
});

test("+ adds an empty view that no shot is sent", async () => {
  const id = await withSheet();
  let p = await addView(id, "char", "main", "view-1");
  assert.deepEqual(
    p.character.views.map(v => [v.id, v.file]),
    [["view-1", null]],
  );
  await assert.rejects(addView(id, "char", "main", "view-1"), /already a view/);
  await assert.rejects(addView(id, "char", "main", "bad id!"), /isn't a view id/);
  p = await addView(id, "loc", "room", "view-2");
  assert.equal(p.locations[0].refs.length, 1);
  // A shot in the room with a character: neither empty view goes with it.
  const q = normalize({ ...p, shots: [{ id: 1, label: "A", loc: "room", prompt: "Ren stands." }] });
  const files = composeImage(q, "kf", q.shots[0]).refs.map(r => r.file);
  assert.ok(files.every(Boolean), "no empty picture is attached");
});

test("a view is uploaded into, chosen from the film, or dropped in as a new one", async () => {
  const id = await withSheet();
  await addView(id, "char", "main", "view-1");
  let p = await uploadView(id, "char", "main", PNG, "view-1");
  const up = p.character.views[0].file;
  assert.match(up, /^refs\/character-view/);
  p = await chooseView(id, "char", "main", "view-1", "settings/room.png");
  assert.equal(p.character.views[0].file, "settings/room.png");
  assert.deepEqual(
    p.character.views[0].versions.map(v => v.file),
    [up, "settings/room.png"],
  );
  p = await useViewVersion(id, "char", "main", "view-1", up);
  assert.equal(p.character.views[0].file, up);
  await assert.rejects(chooseView(id, "char", "main", "view-1", "refs/nope.png"), /isn't in this film/);
  // Dropped on the row: a new view.
  p = await uploadView(id, "loc", "room", PNG);
  assert.equal(p.locations[0].refs.length, 1);
  assert.ok(p.locations[0].refs[0].file);
  p = await removeView(id, "loc", "room", p.locations[0].refs[0].id);
  assert.deepEqual(p.locations[0].refs, []);
});

test("a view is drawn from its sheet and its words, in the character's style", async () => {
  const id = await withSheet();
  await addView(id, "char", "main", "view-1");
  await assert.rejects(generateView(id, "char", "main", "view-1"), /Write what this view shows first/);
  let p = await loadProject(id);
  const v = { ...p.character.views[0], prompt: "back view" };
  const c = composeView(p, "char", p.character, v);
  assert.deepEqual(
    c.refs.map(r => r.file),
    ["settings/room.png"],
  );
  assert.match(c.prompt, /One picture of Ren: back view/);
  assert.match(c.prompt, /Style bible, follow exactly: The main film bible\./);
  const own = composeView(p, "char", { ...p.character, ownStyle: "Grainy." }, v);
  assert.match(own.prompt, /Style for this picture, follow exactly: Grainy\./);

  // The page writes its words; the mock model draws it.
  const page = structuredClone(p);
  page.character.views[0].prompt = "back view";
  page.character.views[0].caption = "Back";
  page.character.views.push({ id: "sneaky", file: "settings/room.png" }); // the page can't add one
  const saved = mergeFromPage(p, page);
  assert.deepEqual(
    saved.character.views.map(x => [x.id, x.caption, x.prompt]),
    [["view-1", "Back", "back view"]],
  );
});

// This gap meant frames, sheets and clips all got a failed-generation row, but views never did —
// a generated view's success was recorded, but a failed one vanished, same as pictures did before this fix.
// This closes both the row-on-failure gap and the request-id capture in one pass.
test("a drawn view leaves a generations row carrying Gemini's own request id", async () => {
  const id = await withSheetOnDisk();
  await addView(id, "char", "main", "view-1");
  await mutate(id, q => {
    q.character.views[0].prompt = "back view";
  });
  await generateView(id, "char", "main", "view-1");
  const [g] = await listGenerations(id);
  assert.equal(g.kind, "charview");
  assert.equal(g.item_id, "char:main:view-1");
  assert.equal(g.provider, "gemini");
  assert.equal(g.request_id, "mock-gemini-response-id");
});

test("a view that fails to draw leaves a generations row, which views never had before", async () => {
  const id = await withSheetOnDisk();
  await addView(id, "char", "main", "view-no-image-test");
  await mutate(id, q => {
    q.character.views[0].prompt = "back view";
  });
  await assert.rejects(generateView(id, "char", "main", "view-no-image-test"), /Gemini returned no image/);
  const [g] = await listGenerations(id);
  assert.equal(g.kind, "charview");
  assert.match(g.error, /Gemini returned no image/);
  assert.equal(g.output_file, null);
  assert.equal(g.cost, 0);
  // Even a blocked reply (no image) carries the real API's responseId; test mode's stand-in for that case proves
  // the failure path captures it instead of defaulting to null just because the call "failed".
  assert.equal(g.request_id, "mock-blocked-response-id");
  const p = await loadProject(id);
  assert.match(p.character.views[0].error, /Gemini returned no image/);
});

test("drawing a view needs its sheet or location picture, and keeps why it failed", async () => {
  const id = await film({ character: { name: "Ren" }, locations: [{ id: "room", name: "Room", prompt: "A room." }] });
  await addView(id, "char", "main", "view-1");
  await assert.rejects(generateView(id, "char", "main", "view-1"), /Make the sheet first/);
  await addView(id, "loc", "room", "view-2");
  await assert.rejects(generateView(id, "loc", "room", "view-2"), /location's picture first/);
});

test("a location view is drawn from its picture, the same place from another camera", async () => {
  const id = await withSheet();
  const p = await addView(id, "loc", "room", "view-1");
  const c = composeView(p, "loc", p.locations[0], { ...p.locations[0].refs[0], prompt: "the reverse angle" });
  assert.deepEqual(
    c.refs.map(r => r.file),
    ["settings/room.png"],
  );
  assert.match(c.prompt, /Room, seen again: the reverse angle/);
  const fix = composeView(p, "loc", p.locations[0], { id: "x", file: "settings/room.png" }, { note: "darker" });
  assert.match(fix.prompt, /Change only this: darker/);
  assert.equal(fix.refs[0].file, "settings/room.png");
});
