// Run with: npm test
// A clip's resolution, chosen on Animate next to the tier. The model list says which models offer more than
// one and what each costs; the page saves his choice, the price and the request to fal follow it, and the next plan
// keeps it the way it keeps any shot field he changed.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject, saveFromPage, normalize } from "../server/services/projects.js";
import { applyPlan } from "../server/services/plans.js";
import { lintPlan } from "../server/services/planlint.js";
import { plan as clipPlan, buildInput } from "../server/services/video.js";
import { FAL } from "../server/config.js";
import { SHOT_EDITABLE, SHOT_FILLED, sameValue } from "../shared/plan-fields.js";

const ACTING = { id: 1, label: "a", tier: "acting", dur: 5, noChar: true, motion: "She smiles." };
const m = FAL.models.acting;
const local = () => normalize({ id: "t", title: "T", format: "16:9", locations: [], shots: [] });
const loaded = () => {
  const p = local();
  applyPlan(p, { version: "v1", shots: [{ ...ACTING }] });
  return p;
};

test("the acting model offers 720p and 1080p, at different prices", () => {
  assert.deepEqual(Object.keys(m.resolutions).sort(), ["1080p", "720p"]);
  assert.ok(m.resolutions["1080p"] > m.resolutions["720p"]);
});

test("a resolution chosen on the page is saved, and the price and the request to fal follow it", async () => {
  const id = await film({ shots: [ACTING] });
  const p = await loadProject(id);
  assert.equal(clipPlan(p.shots[0]).cost, 5 * m.resolutions[m.defaultRes]);
  p.shots[0].res = "1080p";
  await saveFromPage(id, p);
  const s = (await loadProject(id)).shots[0];
  assert.equal(s.res, "1080p");
  assert.equal(clipPlan(s).cost, Math.round(5 * m.resolutions["1080p"] * 1000) / 1000);
  assert.equal(buildInput(m, { prompt: "x", negative: "" }, 5, s).resolution, "1080p");
});

test("his resolution stays when the next plan leaves it out", () => {
  const p = loaded();
  p.shots[0].res = "1080p";
  applyPlan(p, { version: "v2", shots: [{ ...ACTING }] });
  assert.equal(p.shots[0].res, "1080p");
  applyPlan(p, { version: "v3", shots: [{ ...ACTING, motion: "She laughs." }] });
  assert.equal(p.shots[0].res, "1080p", "and the plan after that");
});

test("a plan that sets another resolution keeps his, and the check tells Claude", () => {
  const p = loaded();
  p.shots[0].res = "1080p";
  const next = { motionStyle: "x", locations: [], shots: [{ ...ACTING, res: "720p" }] };
  const said = lintPlan(next, p).filter(x => /The user changed this res/.test(x.msg));
  assert.equal(said.length, 1);
  assert.equal(said[0].level, "warn");
  assert.match(said[0].msg, /1080p/);
  applyPlan(p, { version: "v2", ...next });
  assert.equal(p.shots[0].res, "1080p");
});

test("a resolution he didn't touch still follows the plan", () => {
  const p = loaded();
  applyPlan(p, { version: "v2", shots: [{ ...ACTING, res: "1080p" }] });
  assert.equal(p.shots[0].res, "1080p");
  applyPlan(p, { version: "v3", shots: [{ ...ACTING }] });
  assert.equal(p.shots[0].res, undefined, "a full plan that leaves it out clears it");
});

// Review: a field the film fills in when a plan leaves it out (tier, dur, loc) read as his once the shot was
// loaded, so the next plan's value was held back.
const ROOMS = [
  { id: "hall", name: "Hall" },
  { id: "bridge", name: "Bridge" },
];
for (const [k, v] of [
  ["tier", "hero"],
  ["dur", 6],
  ["loc", "bridge"],
])
  test(`a ${k} the film filled in isn't his, so a later plan's ${k} applies`, () => {
    const shot = { id: 1, label: "a", tier: "standard", dur: 4, loc: "hall", motion: "x", noChar: true };
    delete shot[k];
    let p = normalize({ id: "t", title: "T", format: "16:9", locations: ROOMS, shots: [] });
    applyPlan(p, { version: "v1", shots: [shot] });
    p = normalize(JSON.parse(JSON.stringify(p))); // the page loads it, filling the field in
    const next = { motionStyle: "x", locations: ROOMS, shots: [{ ...shot, [k]: v }] };
    assert.ok(!lintPlan(next, p).some(x => /The user changed/.test(x.msg)));
    applyPlan(p, { version: "v2", ...next });
    assert.equal(p.shots[0][k], v);
  });

test("the fields a film fills in are exactly the ones planSaid skips", () => {
  const s = normalize({ id: "t", title: "T", locations: ROOMS, shots: [{ id: 1 }] }).shots[0];
  const filled = SHOT_EDITABLE.filter(k => !sameValue(s[k], null));
  assert.deepEqual(filled.sort(), [...SHOT_FILLED].sort());
});
