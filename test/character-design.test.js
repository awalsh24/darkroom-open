// Run with: npm test
// Every main character gets a short written design before its sheet is made. The check only catches what's missing:
// whether a design is any good is a person's call.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { lintPlan } from "../server/services/planlint.js";
import { applyPlan } from "../server/services/plans.js";
import { normalize, mergeFromPage } from "../server/services/projects.js";

const SP = "Character sheet: front, side, back views and a face close-up, six expressions, in color #1f6fd6.";
const DESIGN = {
  silhouette: "an inverted triangle",
  color: "#1f6fd6",
  asymmetry: "one mechanical arm",
  mark: "dried blood on the collar",
  contrast: "scars against sleepy eyes",
  prop: "an old knife",
};
const shot = chars => ({ id: 1, label: "a", tier: "still", dur: 2, chars });
const lead = (over = {}) => ({ motionStyle: "Short.", sheetPrompt: SP, design: DESIGN, shots: [shot([])], ...over });
const errs = plan =>
  lintPlan(plan)
    .filter(x => x.level === "error")
    .map(x => x.msg);
const warns = plan =>
  lintPlan(plan)
    .filter(x => x.level === "warn")
    .map(x => x.msg)
    .join(" | ");

test("a complete design passes", () => assert.deepEqual(errs(lead()), []));

test("a missing design stops the plan", () => {
  assert.match(errs(lead({ design: undefined })).join(), /no design/);
});

test("each blank item stops the plan, by name", () => {
  for (const k of Object.keys(DESIGN))
    assert.match(errs(lead({ design: { ...DESIGN, [k]: " " } })).join(), new RegExp(`design has no ${k}`), k);
});

test("an item that doesn't apply just says so", () => {
  assert.deepEqual(
    errs(lead({ design: { ...DESIGN, mark: "none, it has no clothing", contrast: "none, it has no face" } })),
    [],
  );
});

test("the signature color must be a real color nobody else has", () => {
  assert.match(errs(lead({ design: { ...DESIGN, color: "blue" } })).join(), /"blue"/);
  const cast = [{ id: "b", sheetPrompt: SP, design: { ...DESIGN, color: "#1F6FD6" } }];
  assert.match(errs(lead({ cast, shots: [shot(["main", "b"])] })).join(), /already/);
  const key = [
    { id: "b", sheetPrompt: SP, matte: { key: "#1f6fd6", fill: "#000000" }, design: { ...DESIGN, color: "#000000" } },
  ];
  assert.match(errs(lead({ cast: key, shots: [shot(["main", "b"])] })).join(), /matte key/);
});

test("sheet prompt gaps are advice, never a stop", () => {
  const bare = lead({ sheetPrompt: "Front, side, back views and a face close-up.", sheetLayout: "own" });
  assert.deepEqual(errs(bare), []);
  const w = warns(bare);
  for (const word of ["#1f6fd6", "expressions"]) assert.match(w, new RegExp(word), word);
  assert.doesNotMatch(warns(lead()), /sheet prompt/);
});

test("a sheet is who someone is: hands and props aren't asked of it", () => {
  assert.doesNotMatch(
    warns(lead({ sheetPrompt: "Front, side, back views, a face close-up and six expressions, in color #1f6fd6." })),
    /sheet prompt/,
  );
});

test("a background character needs only a silhouette and a prop", () => {
  const extra = { id: "b", sheetPrompt: SP, design: { role: "extra", silhouette: "tall and thin", prop: "a lantern" } };
  assert.deepEqual(errs(lead({ cast: [extra], shots: [shot(["main", "b"])] })), []);
  assert.match(
    errs(lead({ cast: [{ ...extra, design: { role: "extra", prop: "a lantern" } }], shots: [shot(["b"])] })).join(),
    /no silhouette/,
  );
});

test("a flag is advice and never stops a plan", () => {
  assert.deepEqual(errs(lead({ design: { ...DESIGN, flag: "This may read as generic against the grey set." } })), []);
});

test("a character with an uploaded sheet isn't checked, so existing films stay valid", () => {
  assert.deepEqual(errs({ motionStyle: "Short.", shots: [shot([])] }).filter(m => /design/.test(m)).length, 1);
  const project = { character: { sheet: "refs/a.png" }, shots: [], locations: [] };
  assert.deepEqual(
    lintPlan({ motionStyle: "Short.", seen: { "refs/a.png": "seen" }, shots: [shot([])] }, project).filter(x =>
      /design/.test(x.msg),
    ),
    [],
  );
});

test("a design and its flag load and survive the page's save, for the lead and the cast", () => {
  const p = normalize({ id: "t", title: "T", locations: [], shots: [] });
  const withFlag = { ...DESIGN, flag: "A concern." };
  applyPlan(p, {
    version: "v1",
    design: withFlag,
    cast: [{ id: "b", design: withFlag }],
    shots: [{ id: 1, label: "a" }],
  });
  const saved = normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p))));
  assert.deepEqual(saved.character.design, withFlag);
  assert.deepEqual(saved.cast[0].design, withFlag);
  applyPlan(p, { version: "v2", shots: [{ id: 1, label: "a" }] });
  assert.equal(p.character.design, undefined);
});
