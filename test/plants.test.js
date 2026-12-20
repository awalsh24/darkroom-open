// Run with: npm test
// A film's plants: something shown early and the later shot that pays it off. Story edits them; the page saves
// them, and a later plan keeps what was changed, the way it keeps the design that was changed on the Look.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject, saveFromPage, normalize, mergeFromPage } from "../server/services/projects.js";
import { applyPlan } from "../server/services/plans.js";
import { lintPlan } from "../server/services/planlint.js";

const SHOTS = [1, 2, 3].map(id => ({ id, label: `s${id}`, tier: "still", dur: 2, noChar: true, beat: "b" }));
const PLANTS = [{ what: "the key", shot: 1, paidBy: 3 }];
const plan = (version, over = {}) => ({ version, shots: SHOTS, plants: PLANTS, ...over });
const local = () => normalize({ id: "t", title: "T", format: "16:9", locations: [], shots: [] });
const fromPage = (p, over) => normalize(mergeFromPage(p, { ...JSON.parse(JSON.stringify(p)), ...over }));

test("plants typed on the page are saved, and emptying them clears them", async () => {
  const id = await film({ shots: SHOTS });
  const p = await loadProject(id);
  await saveFromPage(id, { ...p, plants: [{ what: "a scar", shot: 1, paidBy: 2 }] });
  assert.deepEqual((await loadProject(id)).plants, [{ what: "a scar", shot: 1, paidBy: 2 }]);
  await saveFromPage(id, { ...(await loadProject(id)), plants: [] });
  assert.equal((await loadProject(id)).plants, undefined);
});

test("a page that doesn't send plants leaves them alone", async () => {
  const id = await film({ shots: SHOTS, plants: PLANTS });
  const { plants: _sent, ...rest } = await loadProject(id);
  await saveFromPage(id, rest);
  assert.deepEqual((await loadProject(id)).plants, PLANTS);
});

test("a plant with no payoff yet is kept without one, and only its three fields are kept", async () => {
  const id = await film({ shots: SHOTS });
  await saveFromPage(id, { ...(await loadProject(id)), plants: [{ what: "", shot: 2, paidBy: "", extra: 1 }] });
  assert.deepEqual((await loadProject(id)).plants, [{ what: "", shot: 2 }]);
});

test("plants that aren't a list of plants are refused", async () => {
  const id = await film({ shots: SHOTS });
  const p = await loadProject(id);
  await assert.rejects(saveFromPage(id, { ...p, plants: "the key" }), /Plants/);
  await assert.rejects(saveFromPage(id, { ...p, plants: [{ what: 3, shot: 1 }] }), /Plants/);
  await assert.rejects(saveFromPage(id, { ...p, plants: [null] }), /Plants/);
  assert.equal((await loadProject(id)).plants, undefined);
});

test("plants the user changed stay theirs when the next plan loads, and the plan check says so", () => {
  const p = local();
  applyPlan(p, plan("v1"));
  const mine = [{ what: "the key", shot: 2, paidBy: 3 }];
  const q = fromPage(p, { plants: mine });
  const next = plan("v2", { plants: [{ what: "a coin", shot: 1, paidBy: 2 }] });
  const warns = lintPlan(next, q).filter(x => x.level === "warn" && x.where === "plants");
  assert.match(warns.map(x => x.msg).join("\n"), /The user changed this plants in Darkroom; their change stays/);
  applyPlan(q, next);
  assert.deepEqual(q.plants, mine);
  applyPlan(q, plan("v3"));
  assert.deepEqual(q.plants, mine);
});

test("plants he didn't change still follow the plan", () => {
  const p = local();
  applyPlan(p, plan("v1"));
  const q = fromPage(p, { title: "Renamed" });
  applyPlan(q, plan("v2", { plants: [{ what: "a coin", shot: 1, paidBy: 2 }] }));
  assert.deepEqual(q.plants, [{ what: "a coin", shot: 1, paidBy: 2 }]);
});

test("a snapshot that recorded the design before plants could be edited: the first page save records them", () => {
  const p = local();
  applyPlan(p, plan("v1"));
  delete p.planSnapshot.design.plants; // a snapshot from the Look's first design editing
  const q = fromPage(p, { plants: [] });
  applyPlan(q, plan("v2"));
  assert.equal(q.plants, undefined);
});
