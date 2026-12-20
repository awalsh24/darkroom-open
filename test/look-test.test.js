// Run with: npm test
// The look is set first, on its own step. Look cards are made from the style bible alone and are never attached to
// anything: attached pictures pull their people and places into the result.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { composeImage, composeEndFrame, composeZoom, refPlan } from "../server/prompts/compose.js";
import { lintPlan } from "../server/services/planlint.js";
import { applyPlan } from "../server/services/plans.js";
import { normalize, mergeFromPage, emptyFrame } from "../server/services/projects.js";
import { STEP_KEYS, STEPS_VERSION, migrateUi, stepIndex } from "../shared/steps.js";
import { lookCards, lookDone, realSettings, mainSettings, styleFrameLocs, styleFrameDone } from "../shared/frames.js";

const done = file => ({ ...emptyFrame(), file, status: "approved" });
const film = (over = {}) =>
  normalize({
    id: "t",
    title: "T",
    format: "9:16",
    style: "THE BIBLE.",
    styleRef: "refs/style.png",
    locations: [
      { id: "look1", name: "Look wide", anchor: true, prompt: "A look picture.", still: done("look/1.png") },
      { id: "room", name: "Room", prompt: "A room.", still: done("settings/room.png") },
    ],
    shots: [
      {
        id: 1,
        label: "a",
        loc: "room",
        base: "new",
        prompt: "A frame.",
        frame: done("keyframes/1.png"),
        end: done("keyframes/1e.png"),
        endFrame: "own",
        noChar: true,
      },
    ],
    ...over,
  });
const has = (list, level, re) => list.some(x => x.level === level && re.test(x.msg));
const allRefs = c => c.refs.map(r => r.file);

// Where a v6 page (before the UI restructure) lands now. The old Export page and the old Edit page are both Edit now.
const V7 = { idea: "story", walkthrough: "story", look: "characters", character: "characters", export: "edit" };
const now = key => V7[key] || key;

test("the steps are Story, Characters, Locations, Style Frame, Frames, Animate, Edit, Post", () => {
  assert.deepEqual(STEP_KEYS, ["story", "characters", "locations", "style", "frames", "animate", "edit", "post"]);
});

test("a film left on any v6 step lands on the page that holds it now", () => {
  ["idea", "walkthrough", "look", "frames", "animate", "export", "post"].forEach((key, n) => {
    const ui = migrateUi({ step: n, max: n, stepsV: 6 });
    assert.equal(STEP_KEYS[ui.step], now(key), key);
    assert.deepEqual(migrateUi(ui), ui, "moving it twice changes nothing");
  });
});

test("an existing film stays on the same page", () => {
  const before = ["idea", "walkthrough", "character", "frames", "animate", "export", "edit", "post"];
  before.forEach((key, n) => {
    const ui = migrateUi({ step: n, max: n, stepsV: 3 });
    assert.equal(STEP_KEYS[ui.step], now(key));
    assert.equal(STEP_KEYS[ui.max], now(key));
    assert.equal(ui.stepsV, STEPS_VERSION);
    assert.deepEqual(migrateUi(ui), ui, "moving it twice changes nothing");
  });
  assert.equal(stepIndex("frames"), 4);
  const fromV4 = ["idea", "walkthrough", "look", "character", "frames", "animate", "export", "edit", "post"];
  fromV4.forEach((key, n) => assert.equal(STEP_KEYS[migrateUi({ step: n, max: n, stepsV: 4 }).step], now(key)));
});

test("a film left on the old Edit or Export lands on Edit, and Post stays Post", () => {
  const fromV5 = ["idea", "walkthrough", "look", "frames", "animate", "export", "edit", "post"];
  fromV5.forEach((key, n) => assert.equal(STEP_KEYS[migrateUi({ step: n, max: n, stepsV: 5 }).step], now(key)));
  assert.equal(migrateUi({ step: 7, max: 7, stepsV: 5 }).stepsV, STEPS_VERSION);
});

test("a film left on v7 (before Style Frame existed) stays on Story, and moves down one everywhere else", () => {
  const fromV7 = ["story", "characters", "locations", "frames", "animate", "edit", "post"];
  fromV7.forEach((key, n) => {
    const ui = migrateUi({ step: n, max: n, stepsV: 7 });
    assert.equal(STEP_KEYS[ui.step], n === 0 ? "story" : key);
    assert.equal(ui.stepsV, STEPS_VERSION);
    assert.deepEqual(migrateUi(ui), ui, "moving it twice changes nothing");
  });
});

test("a film left on v8's Style Frame (before Characters) lands on the new Style Frame position (after Locations)", () => {
  const fromV8 = ["story", "style", "characters", "locations", "frames", "animate", "edit", "post"];
  fromV8.forEach((key, n) => {
    const ui = migrateUi({ step: n, max: n, stepsV: 8 });
    assert.equal(STEP_KEYS[ui.step], key, `v8 position ${n} ("${key}") should still read as "${key}" after moving`);
    assert.equal(ui.stepsV, STEPS_VERSION);
    assert.deepEqual(migrateUi(ui), ui, "moving it twice changes nothing");
  });
  assert.equal(stepIndex("style"), 3, "Style Frame is now position 4 (index 3), after Locations");
});

test("a look card's prompt carries the style bible and attaches nothing", () => {
  const p = film({ styleRef: null }), // no style frame yet: this card still gets the full bible, not styleLimits
    card = p.locations[0],
    { prompt, refs } = composeImage(p, "loc", card);
  assert.match(prompt, /THE BIBLE\./);
  assert.deepEqual(refs, []);
  assert.doesNotMatch(prompt, /Reference images/);
});

test("no other prompt attaches a look card", () => {
  const p = film({ styleRef: null }),
    [, room] = p.locations,
    [shot] = p.shots;
  for (const c of [
    composeImage(p, "loc", room),
    composeImage(p, "kf", shot),
    composeEndFrame(p, shot),
    composeZoom(p, shot),
  ])
    assert.ok(!allRefs(c).includes("look/1.png"));
});

test("a real setting's attachments are unchanged", () => {
  const p = film();
  assert.deepEqual(
    refPlan(p, "loc", p.locations[1]).map(r => r.file),
    ["refs/style.png"],
  );
});

// December v2: the style frame moved after Locations so it can attach the real character sheet, prop sheet and
// location still it's picked - the fix for the bug it used to have (redescribing them in words instead).
test("a style frame attaches the real character sheet, prop sheet and location still - not words alone", () => {
  const p = film({
    character: { sheet: "refs/main.png" },
    props: [{ id: "sword", name: "Sword", sheet: "refs/sword.png" }],
    locations: [
      { id: "room", name: "Room", prompt: "A room.", still: done("settings/room.png") },
      {
        id: "style1",
        name: "Style Frame: Main",
        styleFrame: true,
        loc: "room",
        chars: ["main"],
        props: ["sword"],
        prompt: "He reaches for it.",
      },
    ],
  });
  const files = refPlan(
    p,
    "loc",
    p.locations.find(l => l.id === "style1"),
  ).map(r => r.file);
  assert.ok(files.includes("refs/main.png"), "attaches the lead's sheet");
  assert.ok(files.includes("refs/sword.png"), "attaches the prop sheet");
  assert.ok(files.includes("settings/room.png"), "attaches the real location's still");
  assert.ok(!files.includes("refs/style.png"), "never attaches itself as the style reference");
});

test("a style frame with no chars picked defaults to the lead, like a shot", () => {
  const p = film({
    character: { sheet: "refs/main.png" },
    locations: [
      { id: "room", name: "Room", prompt: "A room.", still: done("settings/room.png") },
      { id: "style1", name: "Style Frame: Main", styleFrame: true, loc: "room", prompt: "He stands there." },
    ],
  });
  const files = refPlan(
    p,
    "loc",
    p.locations.find(l => l.id === "style1"),
  ).map(r => r.file);
  assert.ok(files.includes("refs/main.png"));
});

test("a style frame with noChar shows nobody", () => {
  const p = film({
    character: { sheet: "refs/main.png" },
    locations: [
      { id: "room", name: "Room", prompt: "A room.", still: done("settings/room.png") },
      {
        id: "style1",
        name: "Style Frame: Empty street",
        styleFrame: true,
        loc: "room",
        noChar: true,
        prompt: "An empty street.",
      },
    ],
  });
  const files = refPlan(
    p,
    "loc",
    p.locations.find(l => l.id === "style1"),
  ).map(r => r.file);
  assert.ok(!files.includes("refs/main.png"));
  assert.ok(files.includes("settings/room.png"));
});

test("more than one style frame is allowed", async () => {
  const { lintPlan } = await import("../server/services/planlint.js");
  const plan = {
    locations: [
      { id: "s1", name: "Style Frame: Claymation", styleFrame: true, prompt: "P1" },
      { id: "s2", name: "Style Frame: Live-action insert", styleFrame: true, prompt: "P2" },
    ],
    shots: [],
  };
  const msgs = lintPlan(plan, null)
    .map(x => x.msg)
    .join(" | ");
  assert.doesNotMatch(msgs, /only one per film|more than one location/);
});

test("a style frame's angles never show on Locations, and real locations never show on Style Frame", () => {
  const p = film({
    locations: [
      { id: "room", name: "Room", prompt: "A room.", still: done("settings/room.png") },
      { id: "s1", name: "Style Frame: Main", styleFrame: true, prompt: "P1", still: done("style/1.png") },
      { id: "s1b", name: "Style Frame: Main angle", set: "s1", prompt: "P1b", still: done("style/1b.png") },
    ],
  });
  assert.deepEqual(
    realSettings(p).map(l => l.id),
    ["room"],
  );
  assert.deepEqual(
    styleFrameLocs(p)
      .map(l => l.id)
      .sort(),
    ["s1", "s1b"],
  );
});

test("the Style Frame step is done once at least one style frame is approved", () => {
  const p = film({
    locations: [
      { id: "s1", name: "Style Frame: Main", styleFrame: true, prompt: "P1", still: done("style/1.png") },
      {
        id: "s2",
        name: "Style Frame: Other",
        styleFrame: true,
        prompt: "P2",
        still: { ...emptyFrame(), file: "style/2.png", status: "review" },
      },
    ],
  });
  assert.equal(styleFrameDone(p), true);
});

test("a setting based on a look picture still shows in the Settings list", () => {
  const p = film({
    locations: [
      { id: "look1", name: "Look", anchor: true, still: done("look/1.png") },
      { id: "station", name: "Station", set: "look1" },
      { id: "room", name: "Room" },
      { id: "room-b", name: "Room plate", set: "room" },
    ],
  });
  assert.deepEqual(
    mainSettings(p).map(l => l.id),
    ["station", "room"],
  );
  assert.deepEqual(
    realSettings(p)
      .filter(l => !mainSettings(p).includes(l))
      .map(l => l.id),
    ["room-b"],
    "a plate stays with its setting",
  );
});

test("look cards are found, and the step is done when they're all approved", () => {
  const p = film();
  assert.deepEqual(
    lookCards(p).map(l => l.id),
    ["look1"],
  );
  assert.equal(lookDone(p), true);
  p.locations[0].still.status = "review";
  assert.equal(lookDone(p), false);
});

test("a film with no look cards passes the step and behaves as today", () => {
  const p = film({ locations: [{ id: "room", name: "Room", prompt: "A room.", still: done("settings/room.png") }] });
  assert.deepEqual(lookCards(p), []);
  assert.equal(lookDone(p), true);
});

const projectWith = status => ({
  character: {},
  shots: [],
  locations: [{ id: "look1", anchor: true, still: { status, file: status === "approved" ? "look/1.png" : null } }],
});
const LOOK = { id: "look1", name: "Look", anchor: true, prompt: "Camera at 2 meters, level, the left of the frame." };
const ROOM = { id: "room", name: "Room", prompt: "Camera at 2 meters, level, a door on the left. No people." };

test("settings and sheets written before the look is approved get a reminder", () => {
  const plan = {
    locations: [LOOK, ROOM],
    shots: [{ id: 1, label: "a", tier: "still", dur: 2, sheetPrompt: undefined }],
    sheetPrompt: "Front, side, back and a close-up.",
  };
  const waiting = lintPlan(plan, projectWith("review"));
  // Allowed ahead of the look when asked for, with a reminder to reread them.
  assert.ok(has(waiting, "warn", /setting prompt written before the look/));
  assert.ok(has(waiting, "warn", /sheet prompt written before the look/));
  const ready = lintPlan(plan, projectWith("approved"));
  assert.ok(!has(ready, "error", /before the look/));
});

test("while the look waits, a character with no sheet prompt yet is pending, not an error", () => {
  const plan = { locations: [LOOK], shots: [{ id: 1, label: "a", tier: "still", dur: 2 }] };
  const waiting = lintPlan(plan, projectWith("review"));
  assert.ok(!has(waiting, "error", /no sheetPrompt/));
  assert.ok(has(waiting, "warn", /sheet prompt pending/));
  assert.ok(
    has(lintPlan(plan, projectWith("approved")), "error", /no sheetPrompt/),
    "once the look is approved it's due",
  );
});

test("a look card's own prompt doesn't wait for itself, and needs no 'No people'", () => {
  const list = lintPlan({ locations: [LOOK], shots: [] }, projectWith("review"));
  assert.ok(!has(list, "error", /before the look/));
  assert.ok(!list.some(x => /No people/.test(x.msg)));
});

test("a shot can't use a look card as its setting", () => {
  assert.ok(
    has(
      lintPlan({
        locations: [LOOK],
        shots: [{ id: 1, label: "a", tier: "still", dur: 2, loc: "look1", noChar: true }],
      }),
      "error",
      /look card/,
    ),
  );
});

test("a plan can promote an approved look card into a real setting a shot can use", () => {
  const project = {
    character: {},
    shots: [],
    locations: [{ id: "look1", anchor: true, still: { status: "approved", file: "look/1.png" } }],
  };
  const shot = { id: 1, label: "a", tier: "still", dur: 2, loc: "look1", noChar: true, beat: "x" };
  assert.ok(has(lintPlan({ shots: [shot] }, project), "error", /look card/));
  assert.ok(!has(lintPlan({ locations: [{ ...LOOK, anchor: false }], shots: [shot] }, project), "error", /look card/));
});

test("a look card loads and survives the page's save", () => {
  const p = film({ locations: [], shots: [] });
  applyPlan(p, { version: "v1", locations: [LOOK] });
  const saved = normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p))));
  assert.equal(saved.locations[0].anchor, true);
});

test("camera distances in meters and kilometers pass", () => {
  const prompt = d =>
    lintPlan({
      locations: [
        { id: "x", name: "X", prompt: `Camera ${d} from the station, level, the station on the left. No people.` },
      ],
      shots: [],
    })
      .map(x => x.msg)
      .join();
  for (const d of ["200 m", "3 km", "1.5 km", "120 meters"]) assert.doesNotMatch(prompt(d), /no camera position/, d);
  assert.match(prompt("far away"), /no camera position/);
});

test("a location drawn from a reference card takes its layout, not its light or people", () => {
  const p = normalize({
    id: "t",
    title: "T",
    locations: [
      { id: "ref", name: "Ref", anchor: true, still: { ...emptyFrame(), file: "refs/hall.png", status: "approved" } },
      { id: "hall", name: "Hall", set: "ref", prompt: "The hall." },
    ],
    shots: [],
  });
  const refs = refPlan(p, "loc", p.locations[1]);
  assert.equal(refs[0].file, "refs/hall.png");
  assert.match(refs[0].role, /layout/);
  assert.match(refs[0].role, /the prompt decides the light/);
});

test("a reference card with no prompt is a pasted picture: no camera to check", () => {
  const list = lintPlan({ locations: [{ id: "ref", name: "Ref", anchor: true, prompt: "" }], shots: [] });
  assert.ok(!list.some(x => x.level === "error" && /Ref/.test(x.where || "")));
});
