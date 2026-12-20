// Run with: npm test
// A prop sheet attaches reference pictures the way a character sheet does: a toy soldier prop attaches another character's
// sheet ("the toy is a small figure of this character"), so it doesn't have to match them by words alone. The list is
// kept through a page save (only pictures the film has), a plan keeps the list, and the plan check knows it.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { attachChoices } from "../shared/attach.js";
import { refPlan } from "../server/prompts/compose.js";
import { lintPlan } from "../server/services/planlint.js";
import { applyPlan } from "../server/services/plans.js";
import { addPropSheetRef, preview } from "../server/services/images.js";
import { emptyFrame, loadProject, mergeFromPage, normalize, saveFromPage } from "../server/services/projects.js";

const done = file => ({ ...emptyFrame(), file, status: "approved" });
const FIGURE = { id: "sheet:main", role: "the toy is a small figure of this character" };
const sample = (refs = []) =>
  normalize({
    id: "t",
    title: "T",
    character: { name: "Ren", sheet: "refs/character.png", sheetPrompt: "Ren." },
    locations: [{ id: "room", name: "Room", still: done("settings/room.png") }],
    props: [{ id: "toy", name: "Toy soldier", sheetPrompt: "A small toy soldier.", sheetRefs: refs }],
    shots: [{ id: 1, label: "Wide", loc: "room", frame: done("keyframes/1.png") }],
  });

test("a prop sheet sends the pictures it attaches, each with its role", () => {
  const p = sample([FIGURE, "room", "file:keyframes/1.png"]);
  const refs = refPlan(p, "prop", p.props[0]);
  assert.deepEqual(
    refs.map(r => r.file),
    ["refs/character.png", "settings/room.png", "keyframes/1.png"],
  );
  assert.equal(refs[0].role, FIGURE.role);
  assert.match(refs[1].role, /this prop/, "a default role that speaks of the prop, not a character");
  assert.match(refs[2].role, /reference picture/);
});

test("once a style reference exists, a prop sheet attaches it too, last and once (December)", () => {
  const p = sample([FIGURE, "room"]);
  p.styleRef = "refs/style.png";
  const refs = refPlan(p, "prop", p.props[0]);
  assert.deepEqual(refs.at(-1), {
    file: "refs/style.png",
    role: "the style reference. Match its rendering, textures, materials, light and color grading exactly, but not its subject, layout, camera or composition",
    label: "the style reference image",
  });
  assert.equal(refs.filter(r => r.file === "refs/style.png").length, 1);
});

test("Copy prompt lists the prop's attached pictures and names their roles", async () => {
  const id = await film({
    character: { name: "Ren", sheet: "refs/character.png", sheetPrompt: "Ren." },
    props: [{ id: "toy", name: "Toy soldier", sheetPrompt: "A small toy soldier.", sheetRefs: [FIGURE] }],
  });
  const r = await preview(id, "prop", "toy");
  assert.deepEqual(r.files, [{ label: "Ren's sheet", file: "refs/character.png", role: FIGURE.role }]);
  assert.match(r.prompt, /small figure of this character/);
});

test("the prop picker offers Ren's sheet but never the prop's own sheet", () => {
  const p = normalize({ ...sample(), props: [{ id: "toy", name: "Toy soldier", sheet: "refs/prop_toy.png" }] });
  const all = attachChoices(p, { kind: "prop", id: "toy" }).flatMap(([, xs]) => xs.map(x => x.file));
  assert.ok(all.includes("refs/character.png"));
  assert.ok(!all.includes("refs/prop_toy.png"));
});

test("a prop's attach list set on the page is saved; a picture the film doesn't have is dropped", async () => {
  const id = await film({
    character: { name: "Ren", sheet: "refs/character.png" },
    props: [{ id: "toy", name: "Toy soldier" }],
  });
  const p = await loadProject(id);
  p.props[0].sheetRefs = [FIGURE, "file:../../secret.png"];
  await saveFromPage(id, p);
  assert.deepEqual((await loadProject(id)).props[0].sheetRefs, [FIGURE]);
});

test("a page save that leaves a prop's list out keeps it, and only well-formed entries are kept", () => {
  const p = sample([FIGURE]);
  const page = JSON.parse(JSON.stringify(p));
  delete page.props[0].sheetRefs;
  assert.deepEqual(normalize(mergeFromPage(p, page)).props[0].sheetRefs, [FIGURE]);
  assert.deepEqual(
    normalize({ ...p, props: [{ id: "toy", sheetRefs: ["room", 3, { role: "x" }] }] }).props[0].sheetRefs,
    ["room"],
  );
});

test("an uploaded picture joins the prop's attach list and survives the next page save", async () => {
  const id = await film({ props: [{ id: "toy", name: "Toy soldier" }] });
  const png = `data:image/png;base64,${Buffer.from("x").toString("base64")}`;
  const p = await addPropSheetRef(id, "toy", png);
  const refs = p.props[0].sheetRefs;
  assert.equal(refs.length, 1);
  assert.match(refs[0].id, /^file:refs\/prop.toy.ref/);
  await saveFromPage(id, await loadProject(id));
  assert.deepEqual((await loadProject(id)).props[0].sheetRefs, refs);
});

const plan = (version, refs) => ({
  version,
  props: [{ id: "toy", name: "Toy soldier", sheetPrompt: "A small toy soldier.", sheetRefs: refs }],
  shots: [{ id: 1, label: "Wide", loc: "room" }],
});

test("a plan sets a prop's attach list, and the list the user changed on the page stays theirs", () => {
  const p = sample();
  applyPlan(p, plan("v1", ["sheet:main"]));
  assert.deepEqual(p.props[0].sheetRefs, ["sheet:main"]);
  p.props[0].sheetRefs = [FIGURE];
  applyPlan(p, plan("v2", ["room"]));
  assert.deepEqual(p.props[0].sheetRefs, [FIGURE]);
  applyPlan(p, plan("v3", ["room"]));
  assert.deepEqual(p.props[0].sheetRefs, [FIGURE], "and the one after");
});

test("a prop list the user didn't touch follows the plan", () => {
  const p = sample();
  applyPlan(p, plan("v1", ["sheet:main"]));
  applyPlan(p, plan("v2", ["room"]));
  assert.deepEqual(p.props[0].sheetRefs, ["room"]);
});

test("the plan check knows a prop's attach list and says when the user's stays", () => {
  const p = sample();
  const errs = refs =>
    lintPlan({ ...plan("v1", refs), motionStyle: "S." }, p)
      .filter(x => x.level === "error" && /sheetRefs/.test(x.msg))
      .map(x => x.msg)
      .join(" | ");
  assert.equal(errs(["sheet:main", "room", "file:keyframes/1.png"]), "");
  assert.match(errs(["file:nowhere.png"]), /prop "toy".*sheetRefs "file:nowhere.png"|sheetRefs "file:nowhere.png"/);
  applyPlan(p, plan("v1", ["sheet:main"]));
  p.props[0].sheetRefs = [FIGURE];
  const warns = refs =>
    lintPlan({ ...plan("v2", refs), motionStyle: "S." }, p)
      .filter(x => x.level === "warn" && /sheetRefs/.test(x.msg))
      .map(x => `${x.where}: ${x.msg}`);
  assert.match(
    warns(["room"]).join(" | "),
    /prop "toy": The user changed this sheetRefs in Darkroom; their change stays/,
  );
  assert.deepEqual(warns([FIGURE]), []);
});

test("a prop list the user set before any plan said one stays theirs: no plan could set a prop's list before the check existed", () => {
  const p = sample([FIGURE]);
  applyPlan(p, { ...plan("v1", undefined), props: [{ id: "toy", name: "Toy soldier" }] });
  assert.deepEqual(p.props[0].sheetRefs, [FIGURE]);
  const warns = lintPlan({ ...plan("v2", ["room"]), motionStyle: "S." }, sample([FIGURE])).filter(
    x => x.level === "warn" && /their change stays/.test(x.msg),
  );
  assert.equal(warns.length, 1);
});

test("a full plan that leaves out a prop's list clears one only a plan set", () => {
  const p = sample();
  applyPlan(p, plan("v1", ["sheet:main"]));
  applyPlan(p, { ...plan("v2", undefined), props: [{ id: "toy", name: "Toy soldier" }] });
  assert.equal(p.props[0].sheetRefs, undefined);
});
