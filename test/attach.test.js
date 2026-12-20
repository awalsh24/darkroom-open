// Run with: npm test
// One "attach a picture" control for every picture sent with a prompt: a frame's references, a character
// sheet's attach list and a location's extra views all pick from the same list (another character's sheet, a location,
// any frame, a prop sheet) or take an upload, each with a role. What's attached on the page stays: a page save keeps
// it, and a later plan doesn't overwrite it.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { attachChoices, attachFile, attachName, cleanSheetRefs, filmPictures } from "../shared/attach.js";
import { refPlan } from "../server/prompts/compose.js";
import { lintPlan } from "../server/services/planlint.js";
import { applyPlan } from "../server/services/plans.js";
import { addSheetRef } from "../server/services/images.js";
import { emptyFrame, loadProject, mergeFromPage, normalize, saveFromPage } from "../server/services/projects.js";
import { charById } from "../shared/cast.js";

const done = file => ({ ...emptyFrame(), file, status: "approved" });
const sample = (over = {}) =>
  normalize({
    id: "t",
    title: "T",
    character: { name: "Ren", sheet: "refs/character.png", sheetPrompt: "Ren." },
    cast: [{ id: "kid", name: "Kid", sheet: "refs/character_kid.png", sheetPrompt: "Kid." }],
    locations: [
      { id: "room", name: "Room", still: done("settings/room.png") },
      { id: "hall", name: "Hall", still: done("settings/hall.png") },
    ],
    props: [{ id: "toy", name: "Toy soldier", sheet: "refs/prop_toy.png" }],
    shots: [
      { id: 1, label: "Wide", loc: "room", frame: done("keyframes/1.png") },
      { id: 2, label: "Close", loc: "room", frame: done("keyframes/2.png"), end: done("keyframes/2_end.png") },
    ],
    ...over,
  });
const files = groups => groups.flatMap(([, xs]) => xs.map(x => x.file));
const group = (groups, name) => (groups.find(([g]) => g === name) || [name, []])[1];

test("every picture in the film is offered, grouped, except the item's own picture", () => {
  const p = sample();
  const forRen = attachChoices(p, { kind: "sheet", id: "main" });
  assert.deepEqual(
    forRen.map(([g]) => g),
    ["Characters", "Locations", "Frames", "Props"],
  );
  assert.deepEqual(
    group(forRen, "Characters").map(x => x.v),
    ["sheet:kid"],
    "another character's sheet, never Ren's own",
  );
  assert.deepEqual(
    group(forRen, "Locations").map(x => x.v),
    ["loc:room", "loc:hall"],
  );
  assert.deepEqual(files(forRen).slice(3), [
    "keyframes/1.png",
    "keyframes/2.png",
    "keyframes/2_end.png",
    "refs/prop_toy.png",
  ]);
  assert.ok(!files(attachChoices(p, { kind: "kf", id: "1" })).includes("keyframes/1.png"), "not a frame's own");
  assert.ok(
    !files(attachChoices(p, { kind: "loc", id: "hall" })).includes("settings/hall.png"),
    "not a location's own",
  );
});

test("a picture already attached isn't offered twice", () => {
  const p = sample();
  const left = files(attachChoices(p, { kind: "kf", id: "1" }, ["settings/hall.png", "refs/character_kid.png"]));
  assert.ok(!left.includes("settings/hall.png"));
  assert.ok(!left.includes("refs/character_kid.png"));
});

test("a choice turns into the picture it stands for", () => {
  const p = sample();
  assert.equal(attachFile(p, "sheet:kid"), "refs/character_kid.png");
  assert.equal(attachFile(p, "loc:hall"), "settings/hall.png");
  assert.equal(attachFile(p, "hall"), "settings/hall.png", "a plan's bare location id");
  assert.equal(attachFile(p, "file:keyframes/2.png"), "keyframes/2.png");
  assert.equal(attachFile(p, "sheet:nobody"), null);
});

test("a character sheet sends any picture in the film it attaches, with its role", () => {
  const p = sample({
    character: {
      name: "Ren",
      sheetPrompt: "Ren.",
      sheetRefs: [{ id: "file:keyframes/2.png", role: "the coat he wears here" }, "file:refs/prop_toy.png"],
    },
  });
  const refs = refPlan(p, "sheet", charById(p, "main"));
  assert.deepEqual(
    refs.map(r => r.file),
    ["keyframes/2.png", "refs/prop_toy.png"],
  );
  assert.equal(refs[0].role, "the coat he wears here");
  assert.match(refs[1].role, /reference picture/);
});

test("only well-formed attach entries are kept", () => {
  assert.deepEqual(cleanSheetRefs(["room", "", 3, { id: "sheet:kid", role: "uniform" }, { role: "x" }, null]), [
    "room",
    { id: "sheet:kid", role: "uniform" },
  ]);
});

test("a sheet's attach list set on the page is saved, for the lead and the cast", async () => {
  const id = await film({
    cast: [{ id: "kid", name: "Kid" }],
    locations: [{ id: "room", name: "Room", still: done("settings/room.png") }],
  });
  const p = await loadProject(id);
  p.character.sheetRefs = ["room", { id: "sheet:kid", role: "same uniform" }];
  p.cast[0].sheetRefs = [{ id: "sheet:main", role: "built like Ren" }];
  await saveFromPage(id, p);
  const q = await loadProject(id);
  assert.deepEqual(q.character.sheetRefs, ["room", { id: "sheet:kid", role: "same uniform" }]);
  assert.deepEqual(q.cast[0].sheetRefs, [{ id: "sheet:main", role: "built like Ren" }]);
});

test("a page can only attach pictures that are in the film, and never adds a view itself", () => {
  const p = sample();
  const page = JSON.parse(JSON.stringify(p));
  page.character.sheetRefs = ["file:keyframes/1.png", "file:../../secret.png"];
  // A view is added by its route ("+", then a picture chosen from the film: services/views.ts), never by a save.
  page.locations[1].refs = [{ id: "x", file: "keyframes/2.png", caption: "the hall from the door" }];
  const saved = normalize(mergeFromPage(p, page));
  assert.deepEqual(saved.character.sheetRefs, ["file:keyframes/1.png"]);
  assert.deepEqual(saved.locations[1].refs, []);
});

test("a location keeps its uploaded references when a page save leaves them out", () => {
  const p = sample();
  p.locations[0].refs = [{ file: "settings/room_ref.png", caption: "door" }];
  const page = JSON.parse(JSON.stringify(p));
  page.locations[0].refs = [];
  assert.deepEqual(
    normalize(mergeFromPage(p, page)).locations[0].refs.map(r => [r.file, r.caption]),
    [["settings/room_ref.png", "door"]],
  );
  assert.ok(filmPictures(p).has("settings/room_ref.png"));
});

const plan = (version, over = {}) => ({
  version,
  sheetPrompt: "Ren.",
  sheetRefs: ["room"],
  cast: [{ id: "kid", sheetPrompt: "Kid.", sheetRefs: ["sheet:main"] }],
  shots: [{ id: 1, label: "Wide", loc: "room" }],
  ...over,
});

test("a sheet's attach list the user changed on the page survives the next plan", () => {
  const p = sample();
  applyPlan(p, plan("v1"));
  assert.deepEqual(p.character.sheetRefs, ["room"]);
  p.character.sheetRefs = ["room", { id: "file:keyframes/2.png", role: "his coat" }];
  applyPlan(p, plan("v2", { sheetRefs: ["hall"] }));
  assert.deepEqual(p.character.sheetRefs, ["room", { id: "file:keyframes/2.png", role: "his coat" }]);
  assert.deepEqual(p.cast[0].sheetRefs, ["sheet:main"]);
  applyPlan(p, plan("v3", { sheetRefs: ["hall"] }));
  assert.deepEqual(
    p.character.sheetRefs,
    ["room", { id: "file:keyframes/2.png", role: "his coat" }],
    "and the one after",
  );
});

test("a list he didn't touch still follows the plan, and a full plan that drops it clears it", () => {
  const p = sample();
  applyPlan(p, plan("v1"));
  applyPlan(p, plan("v2", { cast: [{ id: "kid", sheetPrompt: "Kid.", sheetRefs: ["hall"] }] }));
  assert.deepEqual(p.cast[0].sheetRefs, ["hall"]);
  const { sheetRefs, ...noRefs } = plan("v3");
  applyPlan(p, { ...noRefs, version: "v3", cast: [{ id: "kid", sheetPrompt: "Kid." }] });
  assert.equal(sheetRefs.length, 1);
  assert.equal(p.character.sheetRefs, undefined);
  assert.equal(p.cast[0].sheetRefs, undefined);
});

test("the plan check knows a picture the film attaches by its file", () => {
  const project = sample({ character: { name: "Ren", sheetPrompt: "x", sheetRefs: ["file:keyframes/2.png"] } });
  const msgs = (refs, proj) =>
    lintPlan({ motionStyle: "S.", sheetPrompt: "x", sheetRefs: refs, shots: [{ id: 1, label: "a" }] }, proj)
      .filter(x => x.level === "error")
      .map(x => x.msg)
      .join(" | ");
  assert.doesNotMatch(msgs(["file:keyframes/2.png"], project), /sheetRefs/);
  assert.match(msgs(["file:nowhere.png"], project), /sheetRefs "file:nowhere.png"/);
});

test("an uploaded picture joins the sheet's attach list", async () => {
  const id = await film({ cast: [{ id: "kid", name: "Kid" }] });
  const png = `data:image/png;base64,${Buffer.from("x").toString("base64")}`;
  const p = await addSheetRef(id, png, "kid");
  const refs = p.cast[0].sheetRefs;
  assert.equal(refs.length, 1);
  assert.match(refs[0].id, /^file:refs\/character.kid.ref/);
  assert.deepEqual((await loadProject(id)).cast[0].sheetRefs, refs);
});

test("an attached picture is called what the picker called it", () => {
  const p = sample();
  assert.equal(attachName(p, "sheet:kid"), "Kid's sheet");
  assert.equal(attachName(p, "hall"), "Hall");
  assert.equal(attachName(p, "file:keyframes/2_end.png"), "Shot 2's last frame");
  assert.equal(attachName(p, "file:refs/character_ref_1.png"), "Uploaded picture");
});

test("a page save that only tidies the plan's list doesn't make it his", () => {
  const p = sample();
  applyPlan(p, plan("v1", { sheetRefs: [{ id: "room", role: "" }] }));
  const saved = normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p))));
  assert.deepEqual(saved.character.sheetRefs, [{ id: "room" }]);
  applyPlan(saved, plan("v2", { sheetRefs: ["hall"] }));
  assert.deepEqual(saved.character.sheetRefs, ["hall"]);
});

test("the plan check says when a plan's sheet list gives way to the user's", () => {
  const p = sample();
  applyPlan(p, plan("v1"));
  p.character.sheetRefs = ["hall"];
  const warns = refs =>
    lintPlan({ ...plan("v2"), motionStyle: "S.", sheetRefs: refs }, p)
      .filter(x => x.level === "warn" && /sheetRefs/.test(x.msg))
      .map(x => x.msg);
  assert.match(warns(["room"]).join(" | "), /The user changed this sheetRefs in Darkroom; their change stays/);
  assert.deepEqual(warns(["hall"]), []);
});

// A location's prompt attaches reference pictures the same way a character or prop sheet's does: same
// attach list, same "his edits stay" rule, same unknown-id check.
const locPlan = (version, over = {}) => ({
  version,
  shots: [{ id: 1, label: "Wide", loc: "room" }],
  locations: [{ id: "room", name: "Room", prompt: "A grimy kitchen.", sheetRefs: ["hall"] }],
  ...over,
});

test("a location's prompt attaches a reference picture the same way a sheet's does", () => {
  const p = sample();
  applyPlan(p, locPlan("v1"));
  assert.deepEqual(p.locations.find(l => l.id === "room").sheetRefs, ["hall"]);
});

test("a location's attach list the user changed on the page survives the next plan", () => {
  const p = sample();
  applyPlan(p, locPlan("v1"));
  p.locations.find(l => l.id === "room").sheetRefs = ["hall", { id: "file:refs/prop_toy.png", role: "the same toy" }];
  applyPlan(
    p,
    locPlan("v2", {
      locations: [{ id: "room", name: "Room", prompt: "A grimy kitchen.", sheetRefs: ["file:keyframes/1.png"] }],
    }),
  );
  assert.deepEqual(p.locations.find(l => l.id === "room").sheetRefs, [
    "hall",
    { id: "file:refs/prop_toy.png", role: "the same toy" },
  ]);
});

test("the plan check says when a plan's location attach list gives way to the user's", () => {
  const p = sample();
  applyPlan(p, locPlan("v1")); // sets room.sheetRefs to ["hall"]
  p.locations.find(l => l.id === "room").sheetRefs = ["file:refs/prop_toy.png"]; // his real change
  const warns = refs =>
    lintPlan(
      locPlan("v2", { locations: [{ id: "room", name: "Room", prompt: "A grimy kitchen.", sheetRefs: refs }] }),
      p,
    )
      .filter(x => x.level === "warn" && /sheetRefs/.test(x.msg))
      .map(x => x.msg);
  assert.match(
    warns(["file:keyframes/1.png"]).join(" | "),
    /The user changed this sheetRefs in Darkroom; their change stays/,
  );
  assert.deepEqual(warns(["file:refs/prop_toy.png"]), []);
});

test("the plan check knows a location's attach list ids too", () => {
  const msgs = lintPlan(
    locPlan("v1", { locations: [{ id: "room", name: "Room", prompt: "x", sheetRefs: ["file:nowhere.png"] }] }),
    sample(),
  )
    .filter(x => x.level === "error")
    .map(x => x.msg)
    .join(" | ");
  assert.match(msgs, /sheetRefs "file:nowhere.png"/);
});
