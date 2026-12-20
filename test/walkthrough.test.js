// Run with: npm test
// Edits made by hand in the Walkthrough survive Claude's next plan, the same way manual renames and frame order do.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { applyPlan, planDiff } from "../server/services/plans.js";
import { lintPlan } from "../server/services/planlint.js";
import { normalize } from "../server/services/projects.js";
import { SHOT_EDITABLE } from "../shared/plan-fields.js";

const SHOT = {
  id: 1,
  label: "a",
  action: "Plan action",
  vo: "Plan line",
  cam: "Plan camera",
  ends: "Plan ending",
  beat: "setup",
  tier: "standard",
  dur: 3,
  loc: "room",
};
const ROOMS = [
  { id: "room", name: "Room" },
  { id: "hall", name: "Hall" },
];
const loaded = () => {
  const p = normalize({ id: "t", title: "T", locations: [], shots: [] });
  applyPlan(p, { version: "v1", locations: ROOMS, shots: [{ ...SHOT }, { id: 2, label: "b", action: "Two" }] });
  return p;
};
const MINE = {
  action: "My action",
  vo: "My line",
  cam: "My camera",
  ends: "My ending",
  beat: "the turn",
  scene: "act2-party",
  tier: "acting",
  dur: 5,
  loc: "hall",
  res: "1080p", // set on Animate; the plan leaves it out, as plans usually do
};

test("every Walkthrough field is covered", () => assert.deepEqual([...SHOT_EDITABLE].sort(), Object.keys(MINE).sort()));

test("a plan keeps every field the user changed", () => {
  const p = loaded();
  Object.assign(p.shots[0], MINE);
  applyPlan(p, {
    version: "v2",
    shots: [
      { ...SHOT, action: "Newer plan action", dur: 2 },
      { id: 2, label: "b", action: "Two" },
    ],
  });
  for (const [k, v] of Object.entries(MINE)) assert.equal(p.shots[0][k], v, k);
});

test("a field he didn't touch still updates", () => {
  const p = loaded();
  p.shots[0].action = "My action";
  applyPlan(p, { version: "v2", shots: [{ ...SHOT, cam: "Newer camera" }] });
  assert.equal(p.shots[0].cam, "Newer camera");
  assert.equal(p.shots[0].action, "My action");
});

test("his change holds through the plan after that too", () => {
  const p = loaded();
  p.shots[0].action = "My action";
  applyPlan(p, { version: "v2", shots: [{ ...SHOT }] });
  applyPlan(p, { version: "v3", shots: [{ ...SHOT, action: "Yet another" }] });
  assert.equal(p.shots[0].action, "My action");
});

test("the plan check tells Claude, quoting him, and doesn't stop the plan", () => {
  const p = loaded();
  p.shots[0].action = "My action";
  const list = lintPlan({ motionStyle: "x", locations: ROOMS, shots: [{ ...SHOT, noChar: true }] }, p).filter(x =>
    /The user changed/.test(x.msg),
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].level, "warn");
  assert.match(list[0].msg, /action/);
  assert.match(list[0].msg, /My action/);
});

test("no message once the plan carries his wording", () => {
  const p = loaded();
  p.shots[0].action = "My action";
  const list = lintPlan(
    { motionStyle: "x", locations: ROOMS, shots: [{ ...SHOT, action: "My action", noChar: true }] },
    p,
  );
  assert.ok(!list.some(x => /The user changed/.test(x.msg)));
});

test("a film loaded before this has no record, so nothing counts as his edit", () => {
  const p = loaded();
  for (const s of Object.values(p.planSnapshot.shots)) for (const k of SHOT_EDITABLE) delete s[k];
  p.shots[0].action = "Older text";
  applyPlan(p, { version: "v2", shots: [{ ...SHOT }] });
  assert.equal(p.shots[0].action, "Plan action");
});

test("a shot he added between two others keeps its place through a plan", () => {
  const p = loaded();
  p.shots.splice(1, 0, { id: 7, label: "Mine", frame: {}, clip: {} });
  applyPlan(p, { version: "v2", shots: [{ ...SHOT }, { id: 2, label: "b" }] });
  assert.deepEqual(
    p.shots.map(s => s.id),
    [1, 7, 2],
  );
});

test("a change the plan made itself is never counted as his", () => {
  const p = loaded();
  applyPlan(p, { version: "v2", shots: [{ ...SHOT, cam: "Second camera" }] });
  applyPlan(p, { version: "v3", shots: [{ ...SHOT, cam: "Third camera" }] });
  assert.equal(p.shots[0].cam, "Third camera");
});

test("the Load banner doesn't call a shot he added a removed shot", () => {
  const p = loaded();
  p.shots.splice(1, 0, { id: 7, label: "Mine", frame: {}, clip: {} });
  assert.doesNotMatch(planDiff(p, { shots: [{ ...SHOT }, { id: 2, label: "b" }] }), /removed shot/);
  assert.match(planDiff(p, { shots: [{ ...SHOT }] }), /1 removed shot/);
});

test("a shot he added survives every plan after it, not just the next one", () => {
  const p = loaded();
  p.shots.splice(1, 0, { id: 7, label: "Mine", frame: {}, clip: {} });
  for (const version of ["v2", "v3", "v4"]) applyPlan(p, { version, shots: [{ ...SHOT }, { id: 2, label: "b" }] });
  assert.deepEqual(
    p.shots.map(s => s.id),
    [1, 7, 2],
  );
  assert.doesNotMatch(planDiff(p, { shots: [{ ...SHOT }, { id: 2, label: "b" }] }), /removed shot/);
});

test("a shot a plan dropped on purpose still goes", () => {
  const p = loaded();
  applyPlan(p, { version: "v2", shots: [{ ...SHOT }] });
  assert.deepEqual(
    p.shots.map(s => s.id),
    [1],
  );
});

test("his own order holds through later plans", () => {
  const p = loaded();
  p.shots.reverse();
  for (const version of ["v2", "v3"]) applyPlan(p, { version, shots: [{ ...SHOT }, { id: 2, label: "b" }] });
  assert.deepEqual(
    p.shots.map(s => s.id),
    [2, 1],
  );
});

test("redo can't overwrite a prompt he edited in the app", () => {
  const p = loaded();
  applyPlan(p, { version: "v2", shots: [{ ...SHOT, prompt: "Plan prompt." }] });
  // "edited it" is a recorded event (editedAt), not a diff against the snapshot (projects.ts markEditedFields) —
  // stamped a tick after the Load above so it reads as after planSnapshot.at even in the same millisecond.
  p.shots[0].prompt = "My prompt.";
  p.shots[0].editedAt = { prompt: new Date(Date.now() + 1000).toISOString() };
  const list = lintPlan(
    {
      motionStyle: "x",
      locations: ROOMS,
      shots: [{ ...SHOT, noChar: true, touchUp: true, redo: true, prompt: "Newer prompt." }],
    },
    p,
  );
  assert.ok(
    list.some(x => x.level === "error" && /edited/.test(x.msg)),
    JSON.stringify(list),
  );
});

test("a frame with no prompt yet is reported once", () => {
  const list = lintPlan({ motionStyle: "x", locations: ROOMS, shots: [{ ...SHOT, noChar: true, prompt: "" }] });
  assert.equal(list.filter(x => /prompt pending/.test(x.msg)).length, 1);
});
