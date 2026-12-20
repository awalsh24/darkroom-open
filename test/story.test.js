// Run with: npm test
// Story labels and plants let a person see a film's story before paying for it. The check only catches a plant that can't pay
// off; whether the story is good is a judgment call.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { lintPlan } from "../server/services/planlint.js";
import { applyPlan } from "../server/services/plans.js";
import { normalize, mergeFromPage } from "../server/services/projects.js";

const shot = (id, over = {}) => ({ id, label: `s${id}`, tier: "still", dur: 2, noChar: true, beat: "setup", ...over });
const plan = (plants, over = {}) => ({ motionStyle: "Short.", plants, shots: [shot(1), shot(2), shot(3)], ...over });
const errs = p =>
  lintPlan(p)
    .filter(x => x.level === "error")
    .map(x => x.msg)
    .join(" | ");

test("a plant paid off by a later shot passes", () => {
  assert.equal(errs(plan([{ what: "two lights blink", shot: 1, paidBy: 3 }])), "");
});

test("a plant must name real shots", () => {
  assert.match(errs(plan([{ what: "x", shot: 9, paidBy: 3 }])), /plant "x".*shot 9/);
  assert.match(errs(plan([{ what: "x", shot: 1, paidBy: 9 }])), /plant "x".*shot 9/);
  assert.match(errs(plan([{ what: "x", shot: 1 }])), /plant "x" has no payoff/);
});

test("a payoff must come after its plant, in film order", () => {
  assert.match(errs(plan([{ what: "x", shot: 3, paidBy: 1 }])), /plant "x".*later/);
  assert.match(errs(plan([{ what: "x", shot: 2, paidBy: 2 }])), /plant "x".*later/);
  assert.equal(
    errs(plan([{ what: "x", shot: 7, paidBy: 2 }], { shots: [shot(7), shot(2)] })),
    "",
    "order is the film's, not the ids'",
  );
});

test("a missing story label is a reminder, never a stop", () => {
  const list = lintPlan({ motionStyle: "Short.", shots: [shot(1, { beat: "" })] });
  assert.ok(list.some(x => x.level === "warn" && /story label/.test(x.msg)));
  assert.ok(!list.some(x => x.level === "error"));
});

test("any word works as a story label", () => {
  assert.ok(
    !lintPlan({ motionStyle: "Short.", shots: [shot(1, { beat: "the quiet before" })] }).some(x =>
      /story label/.test(x.msg),
    ),
  );
});

test("a plan can't set the dropped pacing fields", () => {
  for (const f of ["fg", "hold", "mirrors"])
    assert.match(errs({ shots: [shot(1, { [f]: "x" })] }), new RegExp(`unknown field "${f}"`));
});

test("plants and story labels load, survive the page's save, and clear if left out", () => {
  const p = normalize({ id: "t", title: "T", locations: [], shots: [] }),
    plants = [{ what: "x", shot: 1, paidBy: 2 }];
  applyPlan(p, {
    version: "v1",
    plants,
    shots: [
      { id: 1, label: "a", beat: "setup" },
      { id: 2, label: "b" },
    ],
  });
  const saved = normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p))));
  assert.deepEqual(saved.plants, plants);
  assert.equal(saved.shots[0].beat, "setup");
  applyPlan(p, { version: "v2", shots: [{ id: 1, label: "a" }] });
  assert.equal(p.plants, undefined);
});
