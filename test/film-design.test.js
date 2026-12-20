// Run with: npm test
// The film's design on the Look: the clip avoid list (`negative`), named per-shot styles (`styles`) and which
// model each tier uses (`models`). The page saves them, and a later plan keeps what was changed, the way it keeps a
// shot field that was changed.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject, saveFromPage, normalize, mergeFromPage } from "../server/services/projects.js";
import { applyPlan } from "../server/services/plans.js";
import { lintPlan } from "../server/services/planlint.js";

const SHOT = { id: 1, label: "a", tier: "still", dur: 2, noChar: true };
const DESIGN = {
  negative: "blur",
  styles: { burst: { image: "a full style", motion: "A short line." } },
  models: { acting: "hero" },
};
const plan = (version, over = {}) => ({ version, shots: [SHOT], ...DESIGN, ...over });
const local = (over = {}) => normalize({ id: "t", title: "T", format: "16:9", locations: [], shots: [], ...over });
const warns = (pl, p) =>
  lintPlan(pl, p)
    .filter(x => x.level === "warn")
    .map(x => `${x.where}: ${x.msg}`);

test("the avoid list, styles and tier models typed on the page are saved", async () => {
  const id = await film();
  const p = await loadProject(id);
  p.negative = "flicker, text";
  p.styles = { dream: { image: "soft pastel wash", motion: "Soft pastel wash." } };
  p.models = { standard: "hero" };
  await saveFromPage(id, p);
  const q = await loadProject(id);
  assert.equal(q.negative, "flicker, text");
  assert.deepEqual(q.styles, { dream: { image: "soft pastel wash", motion: "Soft pastel wash." } });
  assert.deepEqual(q.models, { standard: "hero" });
});

test("emptying them on the page clears them", async () => {
  const id = await film(DESIGN);
  const p = await loadProject(id);
  await saveFromPage(id, { ...p, negative: "", styles: {}, models: {} });
  const q = await loadProject(id);
  assert.equal(q.negative || "", "");
  assert.deepEqual(q.styles || {}, {});
  assert.deepEqual(q.models || {}, {});
});

test("a page that doesn't send them leaves them alone", async () => {
  const id = await film(DESIGN);
  const { negative, styles, models, ...rest } = await loadProject(id);
  await saveFromPage(id, rest);
  const q = await loadProject(id);
  assert.equal(q.negative, DESIGN.negative);
  assert.deepEqual(q.styles, DESIGN.styles);
  assert.deepEqual(q.models, DESIGN.models);
});

test("a model or tier that isn't on the model list is refused, so no shot is left with nothing to run on", async () => {
  const id = await film();
  const p = await loadProject(id);
  await assert.rejects(saveFromPage(id, { ...p, models: { standard: "nope" } }), /isn't in the model list/);
  await assert.rejects(saveFromPage(id, { ...p, models: { epic: "hero" } }), /isn't one a film can route/);
  await assert.rejects(saveFromPage(id, { ...p, styles: { dream: "soft" } }), /Style "dream"/);
  assert.equal((await loadProject(id)).models, undefined);
});

test("only what the page changed is checked: an older film's model or style never blocks a save", async () => {
  const id = await film({ models: { acting: "gone" }, styles: { old: { image: ["not", "text"] } } });
  const p = await loadProject(id);
  await saveFromPage(id, { ...p, models: { acting: "gone", hero: "acting" } });
  assert.deepEqual((await loadProject(id)).models, { acting: "gone", hero: "acting" });
  await saveFromPage(id, { ...(await loadProject(id)), styles: { ...p.styles, dream: { image: "soft pastel wash" } } });
  assert.deepEqual(Object.keys((await loadProject(id)).styles), ["old", "dream"]);
});

test("a model that can't take a last frame is refused where shots land on one", async () => {
  const id = await film();
  const p = await loadProject(id);
  await assert.rejects(saveFromPage(id, { ...p, models: { standardEnd: "fast" } }), /can't take a last frame/);
  await saveFromPage(id, { ...p, models: { standardEnd: "hero" } });
  assert.deepEqual((await loadProject(id)).models, { standardEnd: "hero" });
});

test("a model that can't take middle frames is refused where shots carry them", async () => {
  const id = await film({ shots: [{ ...SHOT, tier: "acting", mid: [{ prompt: "p" }] }] });
  const p = await loadProject(id);
  await assert.rejects(saveFromPage(id, { ...p, models: { acting: "hero" } }), /can't take middle frames/);
  await saveFromPage(id, { ...p, models: { acting: "acting" } }); // the one it's already on, still fine
  assert.equal((await loadProject(id)).shots[0].mid[0].prompt, "p");
});

test("a design field the user changed on the page stays theirs when the next plan loads, and the check says so", () => {
  const p = local();
  applyPlan(p, plan("v1"));
  const mine = { negative: "my list", styles: { mine: { image: "ink" } }, models: { acting: "acting", hero: "fast" } };
  const q = normalize(mergeFromPage(p, { ...JSON.parse(JSON.stringify(p)), ...mine }));
  const next = plan("v2", { negative: "plan list", styles: { other: { image: "oil" } }, models: { acting: "hero" } });
  const said = warns(next, q).join("\n");
  for (const k of Object.keys(mine))
    assert.match(said, new RegExp(`The user changed this ${k} in Darkroom; their change stays`));
  applyPlan(q, next);
  for (const [k, v] of Object.entries(mine)) assert.deepEqual(q[k], v, k);
  // And the next plan after that still treats them as his.
  applyPlan(q, plan("v3", { negative: "plan list 2" }));
  assert.equal(q.negative, "my list");
});

test("a design field he didn't change still follows the plan, and a full plan that leaves it out clears it", () => {
  const p = local();
  applyPlan(p, plan("v1"));
  const q = normalize(mergeFromPage(p, { ...JSON.parse(JSON.stringify(p)), negative: "my list" }));
  applyPlan(q, { version: "v2", shots: [SHOT], models: { hero: "acting" } });
  assert.equal(q.negative, "my list");
  assert.deepEqual(q.models, { hero: "acting" });
  assert.equal(q.styles, undefined);
});

test("a plan that agrees with his change makes it the plan's again", () => {
  const p = local();
  applyPlan(p, plan("v1"));
  const q = normalize(mergeFromPage(p, { ...JSON.parse(JSON.stringify(p)), negative: "my list" }));
  applyPlan(q, plan("v2", { negative: "my list" }));
  applyPlan(q, plan("v3", { negative: "newer" }));
  assert.equal(q.negative, "newer");
});

test("an avoid list he emptied stays empty through a patch and the full plan after it", () => {
  const p = local();
  applyPlan(p, plan("v1"));
  const q = normalize(mergeFromPage(p, { ...JSON.parse(JSON.stringify(p)), negative: "" }));
  applyPlan(q, { version: "v2", shotUpdates: [{ id: 1, beat: "x" }] });
  applyPlan(q, plan("v3", { negative: "plan list" }));
  assert.equal(q.negative || "", "");
});

test("a film loaded before plans recorded the design: its first page save records what the plan said", () => {
  const p = local();
  applyPlan(p, plan("v1"));
  delete p.planSnapshot.design; // a snapshot from before design was tracked
  const q = normalize(mergeFromPage(p, { ...JSON.parse(JSON.stringify(p)), negative: "my list" }));
  applyPlan(q, plan("v2", { negative: "plan list", models: { acting: "fast" } }));
  assert.equal(q.negative, "my list");
  assert.deepEqual(q.models, { acting: "fast" });
});

test("a film with no plan yet takes the first plan's design", () => {
  const p = local({ negative: "typed before any plan" });
  applyPlan(p, plan("v1"));
  assert.equal(p.negative, DESIGN.negative);
});
