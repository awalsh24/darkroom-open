// Run with: npm test
// Every field a plan sets must reach the film and survive the page's autosave; anything else must stop the plan.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { normalize, mergeFromPage } from "../server/services/projects.js";
import { applyPlan, planDiff } from "../server/services/plans.js";
import { lintPlan } from "../server/services/planlint.js";
import { SHOT_PLAN_FIELDS, SHOT_DESIGN_FIELDS, CAST_DESIGN_FIELDS, PLAN_DESIGN_FIELDS } from "../shared/plan-fields.js";

const film = (over = {}) => normalize({ id: "t", title: "T", format: "16:9", locations: [], shots: [], ...over });
const errors = (plan, project = null) =>
  lintPlan(plan, project)
    .filter(x => x.level === "error")
    .map(x => `${x.where}: ${x.msg}`);
const SHOT = { id: 1, label: "a", tier: "still", dur: 2, noChar: true };
const DESIGN = {
  negative: "blur",
  styles: { burst: { image: "a full style", motion: "A short line." } },
  voices: { main: "v1" },
  plants: [{ what: "x", shot: 1, paidBy: 2 }],
  models: { acting: "hero" },
};
const SHOT_DESIGN = { beat: "turn", scene: "dinner", style: "burst", res: "1080p", matte: false };
const CAST_DESIGN = {
  voice: "v2",
  design: { color: "#00ff00" },
  matte: { key: "#00ff00", fill: "#000000", similarity: 0.1 },
  sheetRefs: ["look"],
  sheetLayout: "own",
};
const fullPlan = () => ({
  version: "v1",
  format: "9:16",
  ...DESIGN,
  shots: [{ ...SHOT, ...SHOT_DESIGN }],
  cast: [{ id: "eel", name: "Eel", ...CAST_DESIGN }],
});

// What the page does between Load and the next autosave: the project over JSON, sent back whole.
const throughPageSave = p => normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p))));

test("every new field loads and survives the page's save", () => {
  const p = film();
  applyPlan(p, fullPlan());
  const saved = throughPageSave(normalize(JSON.parse(JSON.stringify(p))));
  assert.equal(saved.format, "9:16");
  for (const [k, v] of Object.entries(DESIGN)) assert.deepEqual(saved[k], v, k);
  for (const [k, v] of Object.entries(SHOT_DESIGN)) assert.deepEqual(saved.shots[0][k], v, `shot ${k}`);
  for (const [k, v] of Object.entries(CAST_DESIGN)) assert.deepEqual(saved.cast[0][k], v, `cast ${k}`);
});

test("the test above covers every design field", () => {
  assert.deepEqual(Object.keys(DESIGN).sort(), [...PLAN_DESIGN_FIELDS].sort());
  assert.deepEqual(Object.keys(SHOT_DESIGN).sort(), [...SHOT_DESIGN_FIELDS].sort());
  assert.deepEqual(Object.keys(CAST_DESIGN).sort(), [...CAST_DESIGN_FIELDS].sort());
});

test("no field a plan can set is dropped by a page save", () => {
  const shot = Object.fromEntries(SHOT_PLAN_FIELDS.map(k => [k, k === "id" ? 1 : `value of ${k}`]));
  const kept = mergeFromPage(film({ shots: [{ id: 1 }] }), { shots: [shot] }).shots[0];
  for (const k of SHOT_PLAN_FIELDS) assert.notEqual(kept[k], undefined, k);
});

test("format: a plan sets it while the film has no pictures", () => {
  const p = film();
  assert.match(planDiff(p, { version: "v1", format: "9:16" }), /9:16/);
  applyPlan(p, { version: "v1", format: "9:16" });
  assert.equal(p.format, "9:16");
});

test("format: pictures already made keep the film's format, and the check says why", () => {
  const p = film({ shots: [{ ...SHOT, frame: { file: "keyframes/1.png" } }] });
  applyPlan(p, { version: "v1", format: "9:16" });
  assert.equal(p.format, "16:9");
  assert.match(errors({ format: "9:16", shots: [] }, p).join(), /already has 1 picture/);
  assert.match(planDiff(p, { version: "v2", format: "9:16" }), /notes and settings only/);
});

test("format: one the user changed in the app stays theirs", () => {
  const p = film();
  applyPlan(p, { version: "v1", format: "9:16" });
  p.format = "16:9"; // the Walkthrough's format switch
  assert.ok(
    lintPlan({ format: "9:16", shots: [] }, p).some(
      x => x.level === "warn" && /The user changed the format/.test(x.msg),
    ),
  );
  applyPlan(p, { version: "v2", format: "9:16" });
  assert.equal(p.format, "16:9");
});

test("format: a value Darkroom doesn't have stops the plan", () => {
  assert.match(errors({ format: "4:3", shots: [] }).join(), /format "4:3"/);
});

test("a design field a full plan leaves out is cleared; a patch clears nothing", () => {
  const p = film();
  applyPlan(p, fullPlan());
  applyPlan(p, { version: "v2", shotUpdates: [{ id: 1, beat: "new" }] });
  assert.equal(p.shots[0].style, SHOT_DESIGN.style);
  assert.equal(p.negative, DESIGN.negative);
  assert.equal(p.shots[0].beat, "new");
  applyPlan(p, { version: "v3", shots: [SHOT], cast: [{ id: "eel", name: "Eel" }] });
  const saved = JSON.parse(JSON.stringify(p));
  assert.equal(saved.shots[0].beat, undefined);
  assert.equal(saved.negative, undefined);
  assert.equal(saved.cast[0].matte, undefined);
});

test("the plan check stops a field it doesn't know, wherever it is", () => {
  const cases = [
    [{ trimin: 1, shots: [] }, /plan: unknown field "trimin"/],
    [{ shots: [{ ...SHOT, fgg: "x" }] }, /shot 1 "a": unknown field "fgg"/],
    [{ shotUpdates: [{ id: 1, motio: "x" }] }, /shotUpdates 1: unknown field "motio"/],
    [{ locations: [{ id: "r", name: "Room", prompt: "x", mapp: {} }] }, /setting "Room": unknown field "mapp"/],
    [{ cast: [{ id: "eel", sheet: "x" }] }, /cast "eel": unknown field "sheet"/],
    [{ props: [{ id: "ace", sheet: "x" }] }, /prop "ace": unknown field "sheet"/],
  ];
  for (const [plan, re] of cases) assert.match(errors(plan).join(" | "), re);
});

test("a plan can't set edit decisions: the cut is the user's", () => {
  for (const field of ["fx", "trimIn"])
    assert.match(errors({ shots: [{ ...SHOT, [field]: 1 }] }).join(), new RegExp(`unknown field "${field}"`));
});

test("the plan check accepts every field a plan may use", () => {
  const known = errors({
    ...fullPlan(),
    note: "n",
    author: "c",
    seen: {},
    title: "T",
    style: "x",
    motionStyle: "m",
    sound: "s",
    character: "c",
    characterName: "n",
    anchors: [],
    sheetPrompt: "",
    props: [{ id: "ace", name: "Ace", desc: "d" }],
    removeLocations: [],
    shotUpdates: [{ id: 1, redo: true }],
    locations: [
      {
        id: "r",
        name: "R",
        desc: "",
        prompt: "",
        map: {},
        set: null,
        redo: true,
        ambience: "a quiet hum",
        sceneAmbience: { dinner: "clinking plates" },
        styleFrame: false,
        loc: null,
        chars: [],
        noChar: false,
        props: [],
        sheetRefs: [],
      },
    ],
  }).filter(e => /unknown field/.test(e));
  assert.deepEqual(known, []);
});

test("sound: a plan sets the film-level field, like style and motionStyle", () => {
  const p = film();
  applyPlan(p, { version: "v1", sound: "Intimate, full foley." });
  assert.equal(p.sound, "Intimate, full foley.");
  // Truthy-check behavior (matches style/motionStyle): a later plan that omits it never clears it.
  applyPlan(p, { version: "v2" });
  assert.equal(p.sound, "Intimate, full foley.");
  const saved = throughPageSave(normalize(JSON.parse(JSON.stringify(p))));
  assert.equal(saved.sound, "Intimate, full foley.");
});

test("ambience: set on a location, with a scene override falling back to it", () => {
  const p = film({ locations: [{ id: "bedroom", name: "Bedroom", desc: "", prompt: "" }] });
  applyPlan(p, {
    version: "v1",
    locations: [
      {
        id: "bedroom",
        name: "Bedroom",
        desc: "",
        prompt: "",
        ambience: "night crickets",
        sceneAmbience: { morning: "birds" },
      },
    ],
  });
  const loc = p.locations.find(l => l.id === "bedroom");
  assert.equal(loc.ambience, "night crickets");
  assert.deepEqual(loc.sceneAmbience, { morning: "birds" });
  const saved = throughPageSave(normalize(JSON.parse(JSON.stringify(p))));
  const savedLoc = saved.locations.find(l => l.id === "bedroom");
  assert.equal(savedLoc.ambience, "night crickets");
  assert.deepEqual(savedLoc.sceneAmbience, { morning: "birds" });
});

// A location acts just like a character or prop sheet for image generation: its prompt attaches reference
// pictures the same way, and a style frame's loc/chars/props/noChar (feature "style frame") actually reach the film
// from the plan - both used to be dropped silently by applyLocations's own hardcoded field list.
test("sheetRefs, and a style frame's loc/chars/props, reach a location from the plan like a sheet's do", () => {
  const p = film({
    locations: [
      { id: "bedroom", name: "Bedroom", desc: "", prompt: "" },
      { id: "hall", name: "Hall", desc: "", prompt: "" },
    ],
  });
  applyPlan(p, {
    version: "v1",
    locations: [
      { id: "bedroom", name: "Bedroom", desc: "", prompt: "A grimy room.", sheetRefs: ["hall"] },
      {
        id: "style",
        name: "Style Frame: Main",
        desc: "",
        prompt: "",
        styleFrame: true,
        loc: "bedroom",
        chars: ["eel"],
        noChar: false,
        props: ["ace"],
      },
    ],
  });
  const bedroom = p.locations.find(l => l.id === "bedroom");
  assert.deepEqual(bedroom.sheetRefs, ["hall"]);
  const style = p.locations.find(l => l.id === "style");
  assert.equal(style.styleFrame, true);
  assert.equal(style.loc, "bedroom");
  assert.deepEqual(style.chars, ["eel"]);
  assert.deepEqual(style.props, ["ace"]);
  const saved = throughPageSave(normalize(JSON.parse(JSON.stringify(p))));
  assert.deepEqual(saved.locations.find(l => l.id === "bedroom").sheetRefs, ["hall"]);
});

// Load a plan the way the server does: apply it, write the film, read it back (which fills every blank field).
const load = (p, plan) => {
  applyPlan(p, plan);
  return normalize(JSON.parse(JSON.stringify(p)));
};

test("a shot field a full plan leaves out is cleared", () => {
  let p = load(film(), {
    version: "v1",
    shots: [{ ...SHOT, endChars: ["eel"], camLocked: true, endPrompt: "old end" }],
  });
  p = load(p, { version: "v2", shots: [SHOT] });
  const s = p.shots[0];
  assert.deepEqual([s.endChars, s.camLocked, s.endPrompt, s.label], [[], false, "", SHOT.label]);
});

test("a field a patch set is cleared when a later full plan leaves it out", () => {
  let p = load(film(), { version: "v1", shots: [SHOT] });
  p = load(p, { version: "v2", shotUpdates: [{ id: 1, endChars: ["eel"] }] });
  assert.deepEqual(p.shots[0].endChars, ["eel"]);
  p = load(p, { version: "v3", shots: [SHOT] });
  assert.deepEqual(p.shots[0].endChars, []);
});

test("a shot field the user set in the app stays when a full plan leaves it out", () => {
  let p = load(film(), { version: "v1", shots: [{ ...SHOT, prompt: "plan words", chars: ["eel"] }] });
  const refs = [{ file: "settings/upload.png", caption: "" }];
  Object.assign(p.shots[0], { refs, prompt: "his words", chars: ["eel", "ren"], camLocked: true });
  for (const version of ["v2", "v3"]) {
    p = load(p, { version, shots: [SHOT] }); // and still his on the plan after
    const s = p.shots[0];
    assert.deepEqual([s.refs, s.prompt, s.chars, s.camLocked], [refs, "his words", ["eel", "ren"], true], version);
  }
});

test("a film loaded before plans recorded every field keeps what it can't tell apart", () => {
  let p = film({ shots: [{ ...SHOT, endChars: ["eel"], refs: [{ file: "a.png", caption: "" }] }] });
  p.planSnapshot = {
    shots: { 1: { prompt: "", motion: "", endPrompt: "", name: "a", endFrame: "none" } },
    order: ["1"],
  };
  p = load(p, { version: "v2", shots: [SHOT] });
  assert.deepEqual(p.shots[0].endChars, ["eel"]);
  assert.equal(p.shots[0].refs.length, 1);
  p = load(p, { version: "v3", shots: [{ ...SHOT, endChars: [] }] }); // a plan clears it by saying so
  assert.deepEqual(p.shots[0].endChars, []);
});
