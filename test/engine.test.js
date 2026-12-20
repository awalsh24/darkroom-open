// Run with: npm test
// Covers the rules that decide what gets sent (and paid for): start-from options, reference order,
// prompt assembly, billed clip lengths, templates and project loading. No network, no files written.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { baseOf, baseFile, baseMissing, baseOptions, needsPrompt, promptChanged, isCopy } from "../shared/frames.js";
import { refPlan, composeImage, composeZoom, composeMotion } from "../server/prompts/compose.js";
import { template } from "../server/prompts/templates.js";
import { plan } from "../server/services/video.js";
import { normalize, emptyFrame, emptyClip } from "../server/services/projects.js";
import { modelKey, cameraOnly, needsDestination } from "../shared/clips.js";

// A small two-location, three-shot project.
function fixture() {
  const frame = (file, extra = {}) => ({
    ...emptyFrame(),
    file,
    status: file ? "approved" : "empty",
    promptUsed: "",
    ...extra,
  });
  return normalize({
    id: "t",
    title: "Test",
    style: "Ink and halftone.",
    styleRef: "settings/style.png",
    character: { sheet: "refs/character.png" },
    locations: [
      {
        id: "gym",
        name: "Gym",
        prompt: "A gym.",
        still: frame("settings/gym.png"),
        refs: [{ file: "settings/gym_ref.png", caption: "from the door" }],
      },
      { id: "street", name: "Street", prompt: "", still: frame(null), refs: [] },
    ],
    shots: [
      {
        id: 1,
        label: "Wide",
        loc: "gym",
        prompt: "Wide shot of the gym.",
        motion: "Slow push in.",
        tier: "standard",
        dur: 4,
        frame: frame("keyframes/1.png"),
        clip: emptyClip(),
      },
      {
        id: 2,
        label: "Closer",
        loc: "gym",
        prompt: "Medium shot. Compared with the previous shot: the camera moved closer.",
        motion: "He punches.",
        tier: "hero",
        dur: 3,
        base: "prev",
        endFrame: "next",
        frame: frame(null),
        clip: emptyClip(),
      },
      {
        id: 3,
        label: "Outside",
        loc: "street",
        prompt: "",
        motion: "",
        tier: "still",
        dur: 2,
        frame: frame("keyframes/3.png"),
        clip: emptyClip(),
      },
    ],
  });
}

test("start-from: reuse hints map to bases, explicit base wins", () => {
  assert.equal(baseOf({ reuse: "location" }), "copyLoc");
  assert.equal(baseOf({ reuse: "zoom" }), "zoom");
  assert.equal(baseOf({ reuse: "previous" }), "prev");
  assert.equal(baseOf({}), "new");
  assert.equal(baseOf({ reuse: "zoom", base: "new" }), "new");
  assert.ok(isCopy("copyPrev") && isCopy("copyLoc") && !isCopy("prev"));
});

test("start-from: base files and what is missing", () => {
  const p = fixture();
  assert.equal(baseFile(p, p.shots[1], "prev"), "keyframes/1.png");
  assert.equal(baseFile(p, p.shots[1], "loc"), "settings/gym.png");
  assert.equal(baseMissing(p, p.shots[1], "prev"), "");
  assert.match(baseMissing(p, p.shots[2], "prev"), /Frame 2 needs a picture first/);
  assert.match(baseMissing(p, p.shots[2], "copyLoc"), /Street still isn't set/);
});

test("start-from: the first shot has no previous-frame options", () => {
  const p = fixture();
  const first = baseOptions(p, p.shots[0]);
  assert.deepEqual(
    first.filter(o => o.group === "Start").map(o => o.v),
    ["new", "loc", "copyLoc"],
  );
  assert.ok(!first.some(o => ["prev", "prevEnd", "zoom", "copyPrev"].includes(o.v)));
  // Any other frame (or setting) can be the start, wherever it is in the film.
  assert.ok(first.filter(o => o.group === "Frames").every(o => /^shot(End)?:/.test(o.v)));
  const second = baseOptions(p, p.shots[1]).map(o => o.v);
  assert.ok(second.includes("zoom") && second.includes("copyPrev"));
  assert.ok(
    baseOptions(p, p.shots[1])
      .filter(o => o.free)
      .every(o => isCopy(o.v)),
  );
});

test("a frame drawn from a prompt needs one; copies and noted zooms do not", () => {
  const p = fixture();
  assert.equal(needsPrompt("kf", p.shots[0]), false);
  assert.equal(needsPrompt("kf", p.shots[2]), true);
  assert.equal(needsPrompt("kf", p.shots[2], "copyPrev"), false);
  assert.equal(needsPrompt("kf", { ...p.shots[2], zoomNote: "his eyes" }, "zoom"), false);
  assert.equal(needsPrompt("loc", p.locations[1]), true);
});

test("prompt changed is only flagged for unlinked images with a recorded prompt", () => {
  assert.equal(promptChanged({ prompt: "b" }, { file: "x", promptUsed: "a" }), true);
  assert.equal(promptChanged({ prompt: "a" }, { file: "x", promptUsed: "a" }), false);
  assert.equal(promptChanged({ prompt: "b" }, { file: "x", promptUsed: "a", linked: "prev" }), false);
  assert.equal(promptChanged({ prompt: "b" }, { file: null, promptUsed: "a" }), false);
});

test("loading fills in a missing prompt record so later edits are noticed", () => {
  const p = normalize({
    locations: [{ id: "a", prompt: "Original.", still: { file: "s.png", promptUsed: null } }],
    shots: [],
  });
  assert.equal(p.locations[0].still.promptUsed, "Original.");
});

test("references: base image first, then character, location, extra views, style; no duplicates", () => {
  const p = fixture();
  const refs = refPlan(p, "kf", p.shots[1]);
  assert.deepEqual(
    refs.map(r => r.file),
    ["keyframes/1.png", "refs/character.png", "settings/gym.png", "settings/gym_ref.png", "settings/style.png"],
  );
  assert.match(refs[0].role, /BASE IMAGE/);
  assert.match(refs[1].role, /identity only/); // continuing: the sheet must not override the base image's rendering
  const fresh = refPlan(p, "kf", p.shots[0]);
  assert.equal(fresh[0].file, "refs/character.png");
  assert.match(fresh[0].role, /exact character/);
});

test("references: another camera on a set gets the main setting's picture, for the look only", () => {
  const p = {
    locations: [
      { id: "room", still: { file: "settings/room.png" }, refs: [] },
      { id: "room-wall", set: "room", still: { file: null }, refs: [] },
    ],
    shots: [],
  };
  const refs = refPlan(p, "loc", p.locations[1]);
  assert.deepEqual(
    refs.map(r => r.file),
    ["settings/room.png"],
  );
  assert.match(refs[0].role, /Do NOT copy its camera/);
  assert.deepEqual(
    refPlan(p, "loc", p.locations[0]).map(r => r.file),
    [],
  );
});

test("references: an image is never its own style reference", () => {
  const p = fixture();
  p.styleRef = "keyframes/1.png";
  assert.ok(!refPlan(p, "kf", p.shots[0]).some(r => r.file === "keyframes/1.png"));
});

test("image prompt: roles, body, style bible and 16:9 appear once each", () => {
  const p = fixture();
  p.styleRef = null; // no style frame yet in this fixture: still the full bible, not styleLimits
  const { prompt } = composeImage(p, "kf", p.shots[0]);
  assert.ok(prompt.startsWith("Reference images, in the order attached: (1)"));
  assert.ok(prompt.includes("Wide shot of the gym."));
  assert.equal(prompt.split("Ink and halftone.").length - 1, 1);
  assert.ok(prompt.trimEnd().endsWith("Format: 16:9 widescreen landscape frame."));
});

test("image prompt: continuing from the previous frame uses the continuation template and splits out the change", () => {
  const p = fixture();
  const { prompt } = composeImage(p, "kf", p.shots[1]);
  assert.match(prompt, /next moment of the same continuous shot/);
  assert.match(prompt, /What changes: the camera moved closer\./);
  // The target frame's own full description is never restated (December): the base image already shows it.
  assert.doesNotMatch(prompt, /Target frame, for reference/);
});

test("image prompt: a small fix sends the current image first and only the note", () => {
  const p = fixture();
  const { prompt, refs } = composeImage(p, "kf", p.shots[0], { mode: "edit", note: "brighter ring light" });
  assert.equal(refs[0].file, "keyframes/1.png");
  assert.match(prompt, /brighter ring light/);
  assert.ok(!prompt.includes("Wide shot of the gym."));
});

test("zoom: the browser crop is image 1 and the prompt still applies", () => {
  const p = fixture();
  const { prompt, refs } = composeZoom(p, { ...p.shots[1], zoomNote: "on his gloves" });
  assert.equal(refs[0].file, null);
  assert.match(refs[0].role, /enlarged crop/);
  assert.match(prompt, /on his gloves/);
});

test('end frame: an old film\'s position-based "next" is pinned to the shot it actually meant, by id', () => {
  // fixture()'s shot 2 is saved with the old endFrame: "next"; normalize() (inside fixture) migrates it once, to
  // "shot:3" - shot 3's id, not "next", so it keeps meaning shot 3 even if a shot is later inserted between them.
  const p = fixture();
  assert.equal(p.shots[1].endFrame, "shot:3");
  // A migrated (or plan-set) link to a shot that no longer exists just has no end frame, the same as a dangling base.
  const dangling = { ...p.shots[1], endFrame: "shot:missing" };
  assert.equal(composeMotion(p, dangling).end, null);
});

test("motion: end frame noted, a retry replaces the prompt instead of appending", () => {
  const p = fixture();
  p.shots[2].frame.file = "keyframes/3.png";
  const m = composeMotion(p, p.shots[1]);
  assert.equal(m.end, "keyframes/3.png");
  assert.match(m.prompt, /ends exactly on the end frame/);
  assert.equal(composeMotion(p, p.shots[0], { override: "Camera tracks left." }).prompt, "Camera tracks left.");
  assert.match(m.negative, /warped hands/);
  assert.equal(composeMotion(p, p.shots[0]).end, null);
  assert.equal(
    composeMotion(p, { ...p.shots[0], endFrame: "own", end: { ...emptyFrame(), file: "keyframes/1-end.png" } }).end,
    "keyframes/1-end.png",
  );
});

test("model per shot: cheap by default, Kling when it must land on an end frame, strongest for hero", () => {
  assert.equal(modelKey({ tier: "still" }), null);
  assert.equal(modelKey({ tier: "standard", endFrame: "none" }), "fast");
  assert.equal(modelKey({ tier: "standard", endFrame: "own" }), "endframe");
  assert.equal(modelKey({ tier: "standard", endFrame: "shot:2" }), "endframe");
  assert.equal(modelKey({ tier: "hero", endFrame: "none" }), "hero");
});

test("clips bill the length the model actually charges for", () => {
  // Seedance Fast bills the real length; Kling 2.5 (end frames) rounds up to 5 or 10; Kling 3 has a 3s minimum.
  assert.deepEqual(
    [2, 4, 6, 12, 14].map(dur => plan({ tier: "standard", dur }).billed),
    [2, 4, 6, 12, 12],
  );
  assert.deepEqual(
    [4, 6].map(dur => plan({ tier: "standard", dur, endFrame: "own" }).billed),
    [5, 10],
  );
  assert.deepEqual(
    [2, 3, 7, 16].map(dur => plan({ tier: "hero", dur }).billed),
    [3, 3, 7, 15],
  );
  assert.equal(plan({ tier: "standard", dur: 5 }).cost.toFixed(3), "0.243"); // fal's own example: 1080p, 5s
  assert.equal(plan({ tier: "standard", dur: 4, endFrame: "own" }).cost.toFixed(2), "0.35");
  assert.equal(plan({ tier: "still", dur: 4 }).cost, 0);
});

// The motion prompts that failed on the first film.
const SHOT2 =
  "Start: the man stands motionless in silhouette at the railing, the eclipse on the horizon behind him. Over 4 seconds the camera pushes in slowly and steadily along the same line of sight, ending with him filling about a third of the frame height, still centered. He does not move at all. The water shimmers and the corona's flares flicker faintly.";
const SHOT3 =
  "Start: he stands still at the railing, eyes closed, the eclipse haloing his head. Hold for one second. Then his eyes snap open and stay open, glaring straight into the lens.";
const SHOT4 =
  "Start: seen from behind, he walks away from the camera along the terrace, bearing right. Over 4 seconds he keeps a steady, unhurried pace, passes the sun loungers on his right, and reaches the foot of the straight staircase on the right side of the frame.";

test("warnings: camera-only shots and shots that must arrive somewhere", () => {
  assert.equal(cameraOnly(SHOT2), true);
  assert.equal(cameraOnly(SHOT3), false);
  assert.equal(cameraOnly(SHOT4), false);
  assert.equal(cameraOnly("The camera orbits slowly left around him. He holds still, looking out."), false); // needs real 3D
  assert.equal(cameraOnly("Slow push in. He stays still."), true);
  assert.equal(needsDestination(SHOT4), true);
  assert.equal(needsDestination(SHOT3), false);
  assert.equal(needsDestination(SHOT2), false);
  assert.equal(
    needsDestination("Camera tracks behind him. He walks right, around the loungers, to the bottom step and stops."),
    true,
  );
});

test("templates: variables and optional blocks", () => {
  const withChange = template("image/continuation.md", { from: "shot 1's frame", change: "he stands", target: "T" });
  assert.match(withChange, /What changes: he stands/);
  const without = template("image/continuation.md", { from: "shot 1's frame", change: "", target: "T" });
  assert.ok(!without.includes("What changes"));
  assert.ok(!/\{\{/.test(without));
});

// ---------- set maps, pose to pose, character views ----------
import { bearing, side, layoutLine, flips } from "../shared/layout.js";
import { hasAction } from "../shared/clips.js";
import { composeEndFrame } from "../server/prompts/compose.js";

test("set map: bearings put things on the correct side of the frame", () => {
  const cam = { x: 50, y: 90, dir: 0 }; // bottom middle, looking up the map
  assert.equal(side(bearing(cam, { x: 50, y: 20 })), "center");
  assert.equal(side(bearing(cam, { x: 25, y: 30 })), "left");
  assert.equal(side(bearing(cam, { x: 80, y: 40 })), "right");
  assert.equal(side(bearing(cam, { x: 50, y: 99 })), "behind");
  const rev = { x: 50, y: 10, dir: 180 }; // the reverse angle: left and right swap
  assert.equal(side(bearing(rev, { x: 25, y: 70 })), "right");
});

test("set map: layout sentence goes into the key frame prompt, not the last frame's 'he'", () => {
  const p = fixture();
  p.locations[0].map = {
    landmarks: [
      { id: "a", name: "stairs", x: 25, y: 30 },
      { id: "b", name: "pool", x: 80, y: 40 },
      { id: "c", name: "door", x: 50, y: 99 },
    ],
  };
  p.shots[0].mapCam = { x: 50, y: 90, dir: 0 };
  p.shots[0].mapSubj = { x: 50, y: 50 };
  const line = layoutLine(p.locations[0], p.shots[0]);
  assert.match(line, /stairs are on the left side of the frame/);
  assert.match(line, /pool is on the right side of the frame/);
  assert.match(line, /The character is in the center of the frame/);
  assert.match(line, /Behind the camera, so not in the picture: the door/);
  assert.ok(composeImage(p, "kf", p.shots[0]).prompt.includes("stairs are on the left side"));
  p.shots[0].endPrompt = "He stands at the stairs.";
  const end = composeEndFrame(p, p.shots[0]).prompt;
  assert.ok(end.includes("stairs are on the left side") && !end.includes("The character is in the center"));
  assert.equal(layoutLine(p.locations[1], p.shots[2]), ""); // no camera placed: nothing added
});

test("set map: a landmark switching sides between consecutive shots is flagged", () => {
  const p = fixture();
  p.locations[0].map = { landmarks: [{ id: "a", name: "stairs", x: 30, y: 50 }] };
  p.shots[0].mapCam = { x: 50, y: 90, dir: 0 };
  p.shots[1].mapCam = { x: 50, y: 10, dir: 180 };
  const f = flips(p);
  assert.equal(f.length, 1);
  assert.deepEqual([f[0].from, f[0].to, f[0].was, f[0].now], [1, 2, "left", "right"]);
});

test("pose to pose: body actions need an end pose, small moves don't", () => {
  assert.ok(hasAction("His hand reaches for the light switch and flips it up."));
  assert.ok(hasAction("He punches the bag twice, then steps back."));
  assert.ok(!hasAction("He blinks slowly."));
  assert.ok(!hasAction("Hair moves in the wind."));
  assert.ok(!hasAction("Slow push in. He stands still."));
});

test("character views are sent with key frames for identity only", () => {
  const p = fixture();
  p.character.views = [{ file: "refs/side.png", caption: "side view" }];
  const refs = refPlan(p, "kf", p.shots[0]);
  const v = refs.find(r => r.file === "refs/side.png");
  assert.ok(v && /identity only/.test(v.role) && /side view/.test(v.role));
  assert.ok(refs.findIndex(r => r.file === "refs/character.png") < refs.indexOf(v));
});

test("props: a prop's sheet goes only to the shots that list it, after the character, for its design only", () => {
  const p = fixture();
  p.props = [
    { id: "rifle", name: "battle rifle", desc: "", sheet: "refs/prop_rifle.png" },
    { id: "bag", name: "duffel bag", desc: "", sheet: null },
  ];
  p.shots[0].props = ["rifle", "bag"];
  const refs = refPlan(p, "kf", p.shots[0]);
  const r = refs.find(x => x.file === "refs/prop_rifle.png");
  assert.ok(r && /battle rifle/.test(r.role) && /design only/.test(r.role));
  assert.ok(refs.findIndex(x => x.file === "refs/character.png") < refs.indexOf(r));
  assert.equal(refs.filter(x => /prop sheet/.test(x.label)).length, 1); // no sheet yet: nothing sent
  assert.ok(!refPlan(p, "kf", p.shots[2]).some(x => x.file === "refs/prop_rifle.png"));
});

test("props: plans add props and shot lists without dropping an uploaded sheet; prompts never say 'man'", async () => {
  const { applyPlan } = await import("../server/services/plans.js");
  const p = fixture();
  p.props = [{ id: "rifle", name: "rifle", desc: "old", sheet: "refs/prop_rifle.png" }];
  applyPlan(p, {
    version: "t1",
    props: [
      { id: "rifle", name: "battle rifle", desc: "new" },
      { id: "bag", name: "duffel" },
    ],
    shotUpdates: [{ id: 1, props: ["rifle"] }],
  });
  assert.deepEqual(
    p.props.map(x => [x.id, x.name, x.sheet]),
    [
      ["rifle", "battle rifle", "refs/prop_rifle.png"],
      ["bag", "duffel", null],
    ],
  );
  assert.deepEqual(p.shots[0].props, ["rifle"]);
  assert.deepEqual(normalize({ ...p, shots: [{ id: 9 }] }).shots[0].props, []);
  const { prompt } = composeImage(p, "kf", p.shots[0]);
  assert.ok(!/\b(man|him|his)\b/.test(prompt.split("Style bible")[0].replace(/Wide shot of the gym\./, "")));
});

test("a shot built on an empty location still gets the full character instruction, not 'as the base image does'", () => {
  const p = fixture();
  p.locations[0].still.file = "settings/loc.png";
  const s = {
    ...p.shots[0],
    loc: p.locations[0].id,
    base: "loc",
    prompt: "Wide. Compared with the location still: add him.",
  };
  const role = refPlan(p, "kf", s).find(r => r.file === p.character.sheet).role;
  assert.match(role, /exact character/);
  assert.doesNotMatch(role, /the way the base image does/);
});

test("prevEnd: a shot can start from the previous shot's own last frame, with the cut template and a base-relative character role", async () => {
  const { baseOptions, baseMissing, baseChanged } = await import("../shared/frames.js");
  const p = fixture();
  const [a, b] = p.shots;
  a.endFrame = "none";
  assert.ok(!baseOptions(p, b).some(o => o.v === "prevEnd")); // offered only when the previous shot has its own last frame
  a.endFrame = "own";
  b.base = "prevEnd";
  assert.ok(baseOptions(p, b).some(o => o.v === "prevEnd"));
  assert.match(baseMissing(p, b), /needs its last frame first/);
  a.end = { ...emptyFrame(), file: "keyframes/end_a.png" };
  b.prompt =
    "Close-up behind the dumpster. Compared with the previous shot's last frame: the camera is now close on her hands.";
  const c = composeImage(p, "kf", b);
  assert.equal(c.refs[0].file, "keyframes/end_a.png");
  assert.match(c.refs[0].label, /last frame/);
  assert.match(c.prompt, /picks up exactly where the previous clip ended/);
  assert.match(c.prompt, /What changes: the camera is now close on her hands/);
  assert.match(c.refs.find(r => r.file === p.character.sheet).role, /the way the base image does/);
  b.frame = { ...b.frame, file: "keyframes/b.png", base: "prevEnd", baseUsed: "keyframes/end_a.png" };
  assert.equal(baseChanged(p, b), false);
  a.end = { ...emptyFrame(), file: "keyframes/end_a2.png" };
  assert.equal(baseChanged(p, b), true);
});

test("locUse look: close-ups take the location still for its look only, in key frames and end frames", () => {
  const p = fixture();
  const s = p.shots.find(x => x.loc && p.locations.find(l => l.id === x.loc && l.still.file)) || p.shots[0];
  const loc = p.locations.find(l => l.id === s.loc) || p.locations[0];
  s.loc = loc.id;
  loc.still.file = loc.still.file || "settings/loc.png";
  s.base = "new";
  assert.match(refPlan(p, "kf", s).find(r => r.file === loc.still.file).role, /Keep its architecture, layout/);
  s.locUse = "look";
  const role = refPlan(p, "kf", s).find(r => r.file === loc.still.file).role;
  assert.match(role, /look only/);
  assert.doesNotMatch(role, /Keep its architecture/);
  assert.equal(normalize({ ...p, shots: [{ id: 7 }] }).shots[0].locUse, "layout");
});

test("continuity reference: best picture of the previous moment, attached for state only, never with a base image", async () => {
  const { contRef, contChanged } = await import("../shared/frames.js");
  const p = fixture();
  const [a, b] = p.shots;
  b.base = "new";
  b.contRef = "none";
  assert.equal(contRef(p, b), null);
  b.contRef = "prev";
  a.frame = { ...a.frame, file: "keyframes/a.png" };
  assert.equal(contRef(p, b).kind, "first");
  a.endFrame = "own";
  a.end = { ...emptyFrame(), file: "keyframes/a_end.png" };
  assert.equal(contRef(p, b).kind, "end");
  a.clip = { ...a.clip, file: "clips/a.mp4", lastFrame: { file: "keyframes/a_clip.jpg", from: "clips/a.mp4" } };
  assert.deepEqual([contRef(p, b).kind, contRef(p, b).file], ["clip", "keyframes/a_clip.jpg"]);
  a.clip.file = "clips/a_take2.mp4"; // a new take: the cached frame no longer counts
  assert.equal(contRef(p, b).kind, "end");
  const r = refPlan(p, "kf", b).find(x => x.file === "keyframes/a_end.png");
  assert.match(r.role, /CONTINUITY reference/);
  assert.match(r.role, /Do NOT copy its camera/);
  b.frame = { ...b.frame, file: "keyframes/b.png", contUsed: "keyframes/a_end.png", contKind: "end" };
  assert.equal(contChanged(p, b), true); // a clip exists now
  b.base = "prev";
  assert.ok(!refPlan(p, "kf", b).some(x => /CONTINUITY/.test(x.role)));
});

test("camera travel: swoops, orbits and tracking count; push-ins, locked-off shots and body words don't; the end-frame template keeps the camera", async () => {
  const { cameraTravels } = await import("../shared/clips.js");
  assert.equal(cameraTravels({ motion: "Camera swoops down and forward to just above her head." }), true);
  assert.equal(cameraTravels({ motion: "The camera orbits slowly left around him." }), true);
  assert.equal(cameraTravels({ motion: "Camera pushes in slowly. She lifts the rifle." }), false);
  assert.equal(cameraTravels({ motion: "Locked off. His chest rises and he lifts off the grass." }), false);
  assert.equal(cameraTravels({ motion: "Camera tracks behind him.", camLocked: true }), false);
  const t = template("image/end-frame.md", { end: "x", motion: "y" });
  assert.match(t, /The camera stays where it is/);
  assert.doesNotMatch(t, /show the scene from where the camera ends up/);
});

test("changeReasons names what changed: the prompt, the setting picture, the previous shot", async () => {
  const { changeReasons } = await import("../shared/frames.js");
  const p = fixture();
  const [a, b] = p.shots;
  const loc = p.locations[0];
  loc.still.file = "settings/new.png";
  b.loc = loc.id;
  b.base = "loc";
  b.prompt = "v2";
  b.frame = { ...b.frame, file: "keyframes/b.png", promptUsed: "v2", base: "loc", baseUsed: "settings/new.png" };
  assert.deepEqual(changeReasons(p, "kf", b, b.frame), []);
  b.prompt = "v3";
  loc.still.file = "settings/newer.png";
  assert.deepEqual(changeReasons(p, "kf", b, b.frame), [
    "The prompt was changed",
    `The "${loc.name}" setting picture was changed`,
  ]);
  b.prompt = "v2";
  b.base = "new";
  b.frame.base = "new";
  b.contRef = "prev";
  a.frame = { ...a.frame, file: "keyframes/a.png" };
  b.frame.contUsed = "keyframes/a.png";
  b.frame.contKind = "first";
  a.clip = { ...a.clip, file: "clips/a.mp4" };
  assert.match(changeReasons(p, "kf", b, b.frame)[0], /Clip 1 now exists/);
  // Once approved, a later clip giving a better continuity reference isn't a reason to flag THIS frame (a past
  // bug: it was unapproving frames the moment an earlier shot's clip finished rendering).
  b.frame.status = "approved";
  assert.deepEqual(changeReasons(p, "kf", b, b.frame), []);
});

test("shot refs: start from an earlier shot's picture or this shot's own last frame, same-camera template", async () => {
  const { baseOptions, baseFile, baseMissing, changeReasons } = await import("../shared/frames.js");
  const p = fixture();
  const [a, b, c] = p.shots;
  b.loc = c.loc = a.loc = p.locations[0].id;
  a.frame = { ...a.frame, file: "keyframes/a.png" };
  a.endFrame = "own";
  a.end = { ...emptyFrame(), file: "keyframes/a_end.png" };
  assert.ok(baseOptions(p, c).some(o => o.v === `shotEnd:${a.id}`)); // back to shot 1's camera
  assert.ok(!baseOptions(p, b).some(o => o.v === `shot:${a.id}`)); // the previous shot has its own options
  c.endFrame = "own";
  assert.ok(baseOptions(p, c).some(o => o.v === `shotEnd:${c.id}`)); // its own last frame
  c.base = `shotEnd:${c.id}`;
  assert.match(baseMissing(p, c), /This frame's last frame doesn't exist yet/);
  c.end = { ...emptyFrame(), file: "keyframes/c_end.png" };
  assert.equal(baseFile(p, c), "keyframes/c_end.png");
  c.prompt =
    "Close to camera. Compared with this shot's last frame: she is right under the camera, running away from it.";
  const out = composeImage(p, "kf", c);
  assert.equal(out.refs[0].file, "keyframes/c_end.png");
  assert.match(out.prompt, /Same camera, same set, a different moment/);
  assert.match(out.prompt, /What changes: she is right under the camera/);
  c.base = `shotEnd:${a.id}`;
  c.frame = {
    ...c.frame,
    file: "keyframes/c.png",
    base: c.base,
    baseUsed: "keyframes/a_end.png",
    promptUsed: c.prompt,
  };
  a.end = { ...emptyFrame(), file: "keyframes/a_end2.png" };
  assert.deepEqual(changeReasons(p, "kf", c, c.frame), ["Frame 1's last frame was changed"]);
});

test("inserts: the sheet is for clothing only, and no full-body pictures are attached", () => {
  const p = fixture();
  const [a, b] = p.shots;
  p.character.views = [{ file: "refs/side.png", caption: "side" }];
  a.frame = { ...a.frame, file: "keyframes/a.png" };
  b.base = "new";
  b.contRef = "prev";
  b.insert = true;
  const refs = refPlan(p, "kf", b);
  assert.match(refs.find(r => r.file === p.character.sheet).role, /ONLY for what the character/);
  assert.ok(!refs.some(r => r.file === "refs/side.png"));
  assert.ok(!refs.some(r => r.file === "keyframes/a.png"));
  b.insert = false;
  assert.ok(refPlan(p, "kf", b).some(r => r.file === "refs/side.png"));
});

// ---------- posting ----------
import { _fit } from "../server/providers/buffer.js";
test("Buffer metadata: only fields Buffer has are sent, enums matched to Buffer's spelling", () => {
  const spec = {
    title: { kind: "SCALAR", name: "String" },
    privacy: { kind: "ENUM", values: ["PUBLIC", "PRIVATE"] },
    categoryId: { kind: "SCALAR", name: "Int" },
  };
  assert.deepEqual(_fit(spec, { title: "T", privacy: "public", categoryId: "1", madeForKids: false }), {
    title: "T",
    privacy: "PUBLIC",
    categoryId: 1,
  });
  assert.equal(_fit(null, { title: "T" }), null);
});

// ---------- frame format ----------
import { newProject } from "../server/services/projects.js";
import { formatLine } from "../server/prompts/compose.js";
test("new films are vertical; older projects stay widescreen; the prompt says which", () => {
  assert.equal(normalize(newProject("x")).format, "9:16");
  const old = fixture();
  delete old.format;
  assert.equal(normalize(old).format, "16:9");
  assert.match(formatLine({ format: "9:16" }), /9:16 vertical/);
  assert.match(composeImage({ ...fixture(), format: "9:16" }, "kf", fixture().shots[0]).prompt, /9:16 vertical/);
});

test("a page holding an older plan can't save over a newer one, including the very first Load", async () => {
  const { stalePlan, staleBase } = await import("../server/services/projects.js");
  assert.equal(stalePlan({ planVersion: "claude-v2" }, { planVersion: "claude-v1" }), true);
  assert.equal(stalePlan({ planVersion: "claude-v2" }, { planVersion: "claude-v2" }), false);
  // The bug: a tab open since before the film's very first Load still has planVersion null while the film has
  // moved on to a real one. The old `&&`-guarded check required both sides truthy and missed exactly this.
  assert.equal(stalePlan({ planVersion: "claude-v1" }, { planVersion: null }), true);
  assert.equal(stalePlan({ planVersion: null }, { planVersion: null }), false);
  // The general case: any save whose base revision isn't the film's current one, whatever caused that.
  assert.equal(staleBase({ revision: 3 }, { revision: 2 }), true);
  assert.equal(staleBase({ revision: 3 }, { revision: 3 }), false);
  assert.equal(staleBase({ revision: 1 }, { revision: undefined }), true);
});

test("noChar: a shot with nobody in it gets no character pictures", () => {
  const p = fixture();
  const s = { ...p.shots[0], base: "new", noChar: true };
  p.character.views = [{ file: "refs/side.png", caption: "side" }];
  const refs = refPlan(p, "kf", s);
  assert.ok(!refs.some(r => r.file === p.character.sheet || r.file === "refs/side.png"));
});

test("plan check: flags the omissions that made frames fail, passes a complete frame", async () => {
  const { lintPlan } = await import("../server/services/planlint.js");
  const bad = {
    shots: [
      {
        id: 1,
        label: "switch",
        insert: true,
        tier: "hero",
        dur: 3,
        prompt: "Extreme close-up of a light switch, his finger on it.",
        motion: "He presses it. 0-5s: light floods.",
      },
    ],
  };
  const msgs = lintPlan(bad)
    .filter(x => x.level === "error")
    .map(x => x.msg)
    .join(" | ");
  for (const re of [/camera position/, /angle/, /placement/, /out of frame/, /on or off/, /camera does/, /runs to 5s/])
    assert.match(msgs, re);
  const good = {
    motionStyle: "Keep the drawn style.",
    sheetPrompt: "Front, profile, back and face close-up views.",
    design: { silhouette: "s", color: "#123456", asymmetry: "a", mark: "m", contrast: "c", prop: "p" },
    shots: [
      {
        id: 1,
        label: "switch",
        insert: true,
        tier: "hero",
        dur: 3,
        prompt:
          "Extreme close-up, camera 20 centimeters from the wall at the height of the switch, level. In the middle of the frame a white switch in the OFF position. Only his hand is in the frame.",
        motion: "Locked off. 0-1s: he presses it. 1-3s: light floods in and his hand lowers out of the frame.",
      },
    ],
  };
  assert.deepEqual(
    lintPlan(good).filter(x => x.level === "error"),
    [],
  );
});

test("plan check: a base that keeps the camera doesn't need camera position/angle restated; loc still needs the character it adds placed and sized", async () => {
  const { lintPlan } = await import("../server/services/planlint.js");
  const errors = shot =>
    lintPlan({ shots: [{ id: 1, label: "a", tier: "still", dur: 2, ...shot }] })
      .filter(x => x.level === "error")
      .map(x => x.msg)
      .join(" | ");
  // base "new" (the default): nothing fixes the camera yet, so it's still asked for everything.
  const fresh = errors({ prompt: "He stands in the room. Compared with the previous shot: he sat down." });
  for (const re of [/camera position/, /camera angle/, /left\/right/, /fraction of the frame/, /scale against/])
    assert.match(fresh, re, "base: new");
  // base "prev": same camera, the scene already fixes where he is and how big — only what changed needs saying.
  const prev = errors({
    base: "prev",
    prompt: "He now holds the cup in his right hand. Compared with the previous shot: he picks up the cup.",
  });
  for (const re of [/camera position/, /camera angle/, /left\/right/, /fraction of the frame/, /scale against/])
    assert.doesNotMatch(prev, re, "base: prev");
  // base "loc": the camera plate fixes the camera, but the character is newly added to an empty picture, so
  // placement and size still need stating even though the camera doesn't.
  const loc = errors({
    base: "loc",
    prompt: "He stands in the room. Compared with the location still: he has entered.",
  });
  assert.doesNotMatch(loc, /camera position/, "base: loc, camera");
  assert.doesNotMatch(loc, /camera angle/, "base: loc, camera");
  assert.match(loc, /left\/right/, "base: loc, placement");
  assert.match(loc, /fraction of the frame/, "base: loc, size");
  assert.match(loc, /scale against/, "base: loc, scale object");
});

test("banner: says when a picture's reference pictures were added or removed", async () => {
  const { changeReasons } = await import("../shared/frames.js");
  const p = fixture();
  const s = { ...p.shots[0], base: "new", prompt: "P" };
  s.frame = {
    ...emptyFrame(),
    file: "keyframes/a.png",
    promptUsed: "P",
    refsUsed: [
      { file: "settings/x.png", label: "the X setting picture" },
      { file: "refs/sheet.png", label: "your character sheet" },
    ],
  };
  p.meta = { refsNow: { [`kf:${s.id}`]: [{ file: "refs/sheet.png", label: "your character sheet" }] } };
  assert.deepEqual(changeReasons(p, "kf", s, s.frame), [
    "Reference pictures changed (no longer sent: the X setting picture)",
  ]);
  p.meta.refsNow[`kf:${s.id}`] = s.frame.refsUsed;
  assert.deepEqual(changeReasons(p, "kf", s, s.frame), []);
  delete s.frame.refsUsed; // made before refs were recorded: no claim either way
  p.meta.refsNow[`kf:${s.id}`] = [];
  assert.deepEqual(changeReasons(p, "kf", s, s.frame), []);
});

test("plan check: seen pictures, face close-ups, partial bodies, travelling last frames, paper borders", async () => {
  const { lintPlan } = await import("../server/services/planlint.js");
  const project = {
    character: { sheet: "refs/sheet.png" },
    locations: [
      { id: "room", name: "Room", still: { status: "approved", file: "settings/room.png", promptUsed: "R" } },
      { id: "style1", name: "Style", styleFrame: true, still: { status: "approved", file: "style/1.png" } },
    ],
    shots: [],
  };
  const shot = {
    id: 1,
    label: "x",
    loc: "room",
    tier: "still",
    dur: 2,
    prompt: "Close-up, camera 1 meter away at eye level, level. Her face fills the upper half of the frame.",
  };
  const plan = { style: "Watercolor washes.", locations: [{ id: "room", prompt: "R" }], shots: [shot] };
  const msgs = lintPlan(plan, project)
    .filter(x => x.level === "error")
    .map(x => x.msg)
    .join(" | ");
  for (const re of [
    /paper border/,
    /character sheet .* hasn't been looked at/,
    /"Room" setting picture .* hasn't been looked at/,
    /face close-up/,
  ])
    assert.match(msgs, re);
  plan.seen = { "refs/sheet.png": "white tee", "settings/room.png": "bed on the right" };
  plan.style = "Watercolor washes, full-bleed, edge to edge.";
  shot.loc = null;
  assert.deepEqual(
    lintPlan(plan, project).filter(x => x.level === "error"),
    [],
  );
  const legs = {
    id: 2,
    label: "legs",
    tier: "still",
    dur: 2,
    prompt: "Low shot, camera 30 cm up, level. Only his legs are in the middle of the frame.",
  };
  assert.match(
    lintPlan({ shots: [legs] })
      .map(x => x.msg)
      .join(),
    /isn't insert: true/,
  );
  const swoop = {
    id: 3,
    label: "s",
    tier: "standard",
    dur: 4,
    endFrame: "own",
    prompt: legs.prompt,
    insert: true,
    motion: "The camera swoops down to her. She stays still until the clip ends.",
  };
  assert.match(
    lintPlan({ shots: [swoop] })
      .map(x => x.msg)
      .join(),
    /camera travels/,
  );
});

test("playbook: every button label it tells Claude to use exists in the page code", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const md = fs.readFileSync("docs/claude-playbook.md", "utf8");
  const block = md.slice(
    md.indexOf("- Button labels the user sees"),
    md.indexOf("\n- ", md.indexOf("- Button labels the user sees") + 5),
  );
  const labels = [...block.matchAll(/`([^`]+)`/g)].map(m => m[1]).filter(l => !l.includes("/"));
  assert.ok(labels.length > 10);
  const walk = d =>
    fs
      .readdirSync(d, { withFileTypes: true })
      .flatMap(e =>
        e.isDirectory()
          ? walk(path.join(d, e.name))
          : /\.[jt]sx?$/.test(e.name)
            ? [fs.readFileSync(path.join(d, e.name), "utf8")]
            : [],
      );
  const code = walk("web/js").join("\n");
  for (const l of labels) assert.ok(code.includes(l), `playbook names a button that doesn't exist: ${l}`);
});

test("plan check: prompts wait for their setting; frames that build on a frame are marked waiting; motion waits for its frame", async () => {
  const { lintPlan } = await import("../server/services/planlint.js");
  const project = {
    locations: [{ id: "room", name: "Room", still: { status: "review", file: "settings/room.png" } }],
    shots: [
      { id: 1, frame: { status: "review" } },
      { id: 2, frame: { status: "empty" } },
    ],
  };
  const prompt =
    "Close-up, camera 30 cm away at countertop height, level. In the middle of the frame a mug. Only his hand is in the frame.";
  const plan = {
    seen: { "settings/room.png": "x" },
    shots: [
      {
        id: 1,
        loc: "room",
        insert: true,
        tier: "standard",
        dur: 3,
        prompt,
        motion: "Locked off. He lifts the mug until the clip ends.",
      },
      {
        id: 2,
        loc: null,
        base: "prev",
        insert: true,
        tier: "standard",
        dur: 3,
        prompt: prompt + " Compared with the previous shot: the mug is full.",
      },
    ],
  };
  const msgs = lintPlan(plan, project)
    .filter(x => x.level === "error")
    .map(x => x.msg)
    .join(" | ");
  assert.match(msgs, /before the "room" setting is approved/);
  assert.match(msgs, /motion written before this frame's picture is approved/);
  // Building on an unapproved frame is written now and waits for it: a warning, not an error.
  assert.doesNotMatch(msgs, /frame 1/);
  assert.ok(lintPlan(plan, project).some(x => x.level === "warn" && /^waiting on shot 1 "1"'s approval/.test(x.msg)));
  // Left out: only "pending" warnings.
  const pending = {
    sheetPrompt: "Front, profile, back and face close-up views.",
    design: { silhouette: "s", color: "#123456", asymmetry: "a", mark: "m", contrast: "c", prop: "p" },
    shots: plan.shots.map(s => ({ ...s, prompt: undefined, motion: undefined })),
  };
  assert.deepEqual(
    lintPlan(pending, project).filter(x => x.level === "error"),
    [],
  );
});

test("clips: the film's look line goes on every motion prompt; the plan check requires it and styled entrances", async () => {
  const { composeMotion } = await import("../server/prompts/compose.js");
  const { lintPlan } = await import("../server/services/planlint.js");
  const p = fixture();
  p.motionStyle = "Keep the hand-drawn 2D style.";
  const s = { ...p.shots[0], motion: "Locked off. He nods until the clip ends." };
  assert.match(composeMotion(p, s).prompt, /He nods until the clip ends\. Keep the hand-drawn 2D style\.$/);
  const shot = {
    id: 1,
    label: "x",
    tier: "standard",
    dur: 3,
    noChar: true,
    motion: "Locked off. A hand swings in and taps the clock, then pulls out of the frame until the clip ends.",
  };
  const msgs = lintPlan({ shots: [shot] })
    .map(x => x.msg)
    .join(" | ");
  assert.match(msgs, /no motionStyle/);
  assert.match(msgs, /brings something into the frame/);
  shot.motion =
    "Locked off. A hand drawn in the same style swings in and taps the clock, then pulls out of the frame until the clip ends.";
  assert.deepEqual(
    lintPlan({ motionStyle: "Keep the style.", shots: [shot] }).filter(x => x.level === "error"),
    [],
  );
});

test("plates, character sheet views, handheld cameras and scene looks", async () => {
  const { lintPlan } = await import("../server/services/planlint.js");
  const { composeImage } = await import("../server/prompts/compose.js");
  const base =
    "Wide shot, camera at eye level, level, in the middle of the frame he stands about half the frame's height, as tall as the door.";
  const plan = {
    motionStyle: "x",
    shots: [{ id: 1, label: "a", loc: "hall", tier: "still", dur: 2, prompt: base }],
    locations: [{ id: "hall-cam1", set: "nope", prompt: "x" }],
  };
  const msgs = lintPlan(plan)
    .filter(x => x.level === "error")
    .map(x => x.msg)
    .join(" | ");
  assert.match(msgs, /new camera: make a camera plate/);
  assert.match(msgs, /isn't a setting/);
  assert.match(msgs, /no sheetPrompt/);
  plan.sheetPrompt = "Front, three-quarter and back views.";
  plan.sheetLayout = "own";
  assert.match(
    lintPlan(plan)
      .map(x => x.msg)
      .join(),
    /no profile\/side view/,
  );
  const shake = {
    id: 2,
    label: "run",
    insert: true,
    tier: "standard",
    dur: 2,
    camLocked: true,
    prompt:
      "Close, camera 1 meter away at knee height, level, his legs in the middle of the frame. Only his legs are in the frame.",
    motion: "Handheld: the camera shakes hard as he runs until the clip ends.",
  };
  assert.match(
    lintPlan({ motionStyle: "x", shots: [shake] })
      .map(x => x.msg)
      .join(),
    /handheld\/shaking camera but the shot is locked off/,
  );
  const p = fixture();
  const s = { ...p.shots[0], base: "new", prompt: "A room.", look: "Deep red light." };
  assert.match(composeImage(p, "kf", s).prompt, /This scene's look, on top of the style bible: Deep red light\./);
});

test("cast: each shot gets only its own characters' sheets; the end frame can show someone else", async () => {
  const { lintPlan } = await import("../server/services/planlint.js");
  const { applyPlan } = await import("../server/services/plans.js");
  const p = fixture();
  p.character = { ...p.character, name: "Boy", views: [{ file: "refs/boy_back.png", caption: "back" }] };
  p.cast = [{ id: "man", name: "Man", sheet: "refs/man.png", views: [{ file: "refs/man_back.png", caption: "back" }] }];
  normalize(p);
  const boy = { ...p.shots[0], base: "new" },
    man = { ...p.shots[0], base: "new", chars: ["man"] };
  const files = s => refPlan(p, "kf", s).map(r => r.file);
  assert.ok(
    files(boy).includes("refs/character.png") &&
      files(boy).includes("refs/boy_back.png") &&
      !files(boy).includes("refs/man.png"),
  );
  assert.ok(
    files(man).includes("refs/man.png") &&
      files(man).includes("refs/man_back.png") &&
      !files(man).includes("refs/character.png"),
  );
  assert.match(
    refPlan(p, "kf", man).find(r => r.file === "refs/man.png").role,
    /character sheet for Man\. Draw this exact character/,
  );
  // The transformation: the boy starts the shot, the man ends it. The end frame gets the man and drops the boy's design.
  const grow = { ...p.shots[0], endFrame: "own", endPrompt: "He is now the man.", endChars: ["man"] };
  const end = composeEndFrame(p, grow);
  assert.ok(end.refs.some(r => r.file === "refs/man.png") && !end.refs.some(r => r.file === "refs/character.png"));
  assert.match(end.refs[0].role, /The character changes/);
  assert.ok(!/The character changes/.test(composeEndFrame(p, { ...grow, endChars: [] }).refs[0].role));
  // Plans add cast members without touching an uploaded sheet; shots keep their chars.
  const q = normalize({ id: "q", title: "Q", cast: [{ id: "man", name: "Man", sheet: "refs/man.png", desc: "Kept" }] });
  applyPlan(q, {
    version: "v1",
    cast: [
      { id: "man", name: "The man", character: "New", sheetPrompt: "S" },
      { id: "dog", name: "Dog", character: "A dog" },
    ],
    shots: [{ id: 1, label: "a", chars: ["man"], endChars: [] }],
  });
  assert.deepEqual(
    q.cast.map(c => [c.id, c.name, c.desc, c.sheet, c.sheetPrompt]),
    [
      ["man", "The man", "Kept", "refs/man.png", "S"],
      ["dog", "Dog", "A dog", null, ""],
    ],
  );
  assert.deepEqual(normalize(q).shots[0].chars, ["man"]);
  // Plan check: every character the shots show needs a sheet prompt with all views, or an uploaded sheet.
  const shots = [
    { id: 1, label: "a", tier: "still", dur: 2 },
    { id: 2, label: "b", tier: "still", dur: 2, chars: ["man"] },
    { id: 3, label: "c", tier: "still", dur: 2, endChars: ["ghost"] },
  ];
  const SP = "Front, three-quarter, profile, back and face close-up views.";
  const msgs = lintPlan({
    sheetPrompt: SP,
    cast: [{ id: "man", sheetPrompt: "Front and back.", sheetLayout: "own" }],
    shots,
  })
    .map(x => x.msg)
    .join(" | ");
  assert.match(msgs, /for "man" has no profile\/side view/);
  assert.match(msgs, /shots show "ghost", who isn't in plan.cast/);
  const live = normalize({
    id: "l",
    title: "L",
    character: { sheet: "refs/boy.png" },
    cast: [{ id: "man", sheet: "refs/man.png" }],
  });
  const ok = lintPlan({ cast: [{ id: "man" }], shots: shots.slice(0, 2) }, live)
    .filter(x => x.level === "error")
    .map(x => x.msg);
  assert.deepEqual(ok, []);
  // A written prompt that shows the man needs his sheet looked at.
  live.locations = [];
  const seenMsgs = lintPlan(
    {
      cast: [{ id: "man" }],
      motionStyle: "x",
      shots: [
        {
          id: 2,
          label: "b",
          tier: "still",
          dur: 2,
          chars: ["man"],
          prompt: "Close-up, camera at eye level, level, his face in the middle of the frame.",
        },
      ],
    },
    live,
  )
    .map(x => x.msg)
    .join(" | ");
  assert.match(seenMsgs, /Man's character sheet|man's character sheet/i);
});

test("approving a picture clears its 'prompt changed' and 'references changed' banners", async () => {
  const { acceptAsIs } = await import("../server/services/images.js");
  const { changeReasons } = await import("../shared/frames.js");
  const p = normalize({
    id: "a",
    title: "A",
    character: { sheet: "refs/c.png" },
    locations: [
      {
        id: "room",
        name: "Room",
        prompt: "new prompt",
        still: {
          ...emptyFrame(),
          file: "settings/room.jpg",
          status: "approved",
          promptUsed: "old prompt",
          refsUsed: [],
        },
        refs: [{ file: "settings/ref.png", caption: "" }],
      },
    ],
    shots: [],
  });
  p.meta = { refsNow: { "loc:room": [{ file: "settings/ref.png", label: "Room reference 1" }] } };
  const l = p.locations[0];
  assert.deepEqual(changeReasons(p, "loc", l, l.still), ["The prompt was changed"]); // approved: a change in what Darkroom attaches is never flagged
  acceptAsIs(p, "loc", l, l.still);
  assert.deepEqual(changeReasons(p, "loc", l, l.still), []);
});

test("steps: old saved step positions move to the merged Settings & frames layout once", async () => {
  const { migrateUi, stepIndex, STEP_KEYS } = await import("../shared/steps.js");
  assert.deepEqual(STEP_KEYS, ["story", "characters", "locations", "style", "frames", "animate", "edit", "post"]);
  // v1 (separate Settings and Key frames): Post was 7, through to 6 once Edit was gone, then down one more (7) for
  // Style Frame landing before Characters (December) - unaffected by Style Frame later moving again (v9), since
  // these old positions all land at "frames" or later, which the v9 reorder never touches.
  assert.deepEqual(
    [3, 4, 5, 7].map(n => migrateUi({ step: n, max: n }).step),
    [4, 4, 5, 7],
  );
  // v2 (before Edit was added): Export 5 and Post 6 ended up where they started through v7, then both move down one
  // more for Style Frame.
  assert.deepEqual(
    [5, 6].map(n => migrateUi({ step: n, max: n, stepsV: 2 }).step),
    [6, 7],
  );
  const once = migrateUi({ step: 5, max: 7 });
  assert.deepEqual(migrateUi(once), once);
  assert.equal(normalize({ id: "x", title: "X", ui: { step: 7, max: 7 } }).ui.step, 7);
  assert.equal(stepIndex("animate"), 5);
  assert.equal(stepIndex("3"), 3);
});

test("plans can remove a setting nobody uses; the check refuses one in use", async () => {
  const { applyPlan } = await import("../server/services/plans.js");
  const { lintPlan } = await import("../server/services/planlint.js");
  const p = normalize({
    id: "r",
    title: "R",
    locations: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
      { id: "c", name: "C" },
    ],
    shots: [{ id: 1, loc: "a" }],
  });
  applyPlan(p, { version: "v2", removeLocations: ["b", "a"] });
  assert.deepEqual(
    p.locations.map(l => l.id),
    ["a", "c"],
  ); // "a" is used by shot 1, so it stays
  const msgs = lintPlan({ removeLocations: ["a"], shots: [{ id: 1, label: "x", loc: "a", tier: "still", dur: 1 }] })
    .map(x => x.msg)
    .join();
  assert.match(msgs, /still used by shot 1 "x"/);
});

test("plan check: grass swaying near the word camera is not a handheld camera", async () => {
  const { lintPlan } = await import("../server/services/planlint.js");
  const shot = m => ({ id: 1, label: "w", noChar: true, tier: "standard", dur: 4, camLocked: true, motion: m });
  const msgs = m =>
    lintPlan({ motionStyle: "x", shots: [shot(m)] })
      .map(x => x.msg)
      .join();
  assert.ok(
    !/handheld/.test(
      msgs("Locked off. He stands, back to the camera. The grass sways in the wind to the end of the clip."),
    ),
  );
  assert.match(msgs("The camera bobs gently as he walks, to the end of the clip."), /handheld/);
});

test("last frames are full frames: migrated, fixable, approvable, and clips wait for approval", async () => {
  const { changeReasons, endFile } = await import("../shared/frames.js");
  const { acceptAsIs } = await import("../server/services/images.js");
  const { lintPlan } = await import("../server/services/planlint.js");
  // Old files: endImage + endImageHistory become shot.end; approved when its clip was approved.
  const old = normalize({
    id: "m",
    title: "M",
    shots: [
      {
        id: 1,
        endFrame: "own",
        endPrompt: "E",
        endImage: "keyframes/e2.png",
        endImageHistory: ["keyframes/e1.png"],
        clip: { status: "approved", file: "c.mp4" },
      },
      { id: 2, endFrame: "own", endPrompt: "F", endImage: "keyframes/f.png" },
    ],
  });
  assert.deepEqual(
    [old.shots[0].end.file, old.shots[0].end.status, old.shots[0].end.versions.map(v => v.file)],
    ["keyframes/e2.png", "approved", ["keyframes/e1.png", "keyframes/e2.png"]],
  );
  assert.equal(old.shots[1].end.status, "review");
  assert.ok(!("endImage" in old.shots[0]) && endFile(old.shots[0]) === "keyframes/e2.png");
  // A small fix edits the last frame itself, with the shot's references.
  const p = fixture();
  const s = p.shots[0];
  s.endFrame = "own";
  s.endPrompt = "He stands at the door.";
  s.end = { ...emptyFrame(), file: "keyframes/1-end.png", status: "review", promptUsed: "old" };
  const fix = composeImage(p, "end", s, { mode: "edit", note: "darker" });
  assert.equal(fix.refs[0].file, "keyframes/1-end.png");
  assert.ok(fix.refs.some(r => r.file === "keyframes/1.png")); // its first frame comes along as a reference
  // Prompt changes show the banner until approved.
  assert.deepEqual(changeReasons(p, "end", s, s.end), ["The prompt was changed"]);
  acceptAsIs(p, "end", s, s.end);
  s.end.status = "approved";
  assert.deepEqual(changeReasons(p, "end", s, s.end), []);
  // The plan check guards an approved last frame's wording.
  const msgs = lintPlan(
    { motionStyle: "x", shots: [{ id: 1, label: "a", tier: "still", dur: 1, endFrame: "own", endPrompt: "Changed." }] },
    p,
  )
    .map(x => x.msg)
    .join();
  assert.match(msgs, /approved last frame/);
});

test("plans: Load shows what changes; the check protects the user's edits and keeps Claude's jargon out of prompts", async () => {
  const { planDiff, applyPlan } = await import("../server/services/plans.js");
  const { lintPlan } = await import("../server/services/planlint.js");
  const p = normalize({
    id: "d",
    title: "D",
    locations: [{ id: "room", name: "Room", prompt: "R" }],
    shots: [{ id: 1, label: "a", prompt: "P", motion: "M" }],
  });
  applyPlan(p, { version: "v1", shots: [{ id: 1, label: "a", prompt: "P", motion: "M" }] });
  assert.match(
    planDiff(p, {
      version: "v2",
      shots: [
        { id: 1, motion: "M2" },
        { id: 2, label: "b" },
      ],
      locations: [{ id: "room", prompt: "R2" }],
    }),
    /1 new shot.*1 changed motion prompt.*1 changed setting prompt/,
  );
  // The motion is edited by hand in the app; a plan that still says the old text is refused, one that carries the edit is fine.
  // "edited it" is a recorded event (editedAt), not a diff against the snapshot (projects.ts markEditedFields) —
  // stamped a tick after the Load above so it reads as after planSnapshot.at even if both ran in the same millisecond.
  p.shots[0].motion = "The user's motion.";
  p.shots[0].editedAt = { motion: new Date(Date.now() + 1000).toISOString() };
  const plan = m => ({
    version: "v2",
    motionStyle: "x",
    shots: [{ id: 1, label: "a", tier: "standard", dur: 3, motion: m }],
  });
  assert.match(
    lintPlan(plan("Locked off. Something until the clip ends."), p)
      .map(x => x.msg)
      .join(),
    /The user edited this motion in Darkroom/,
  );
  assert.ok(!lintPlan(plan("The user's motion."), p).some(x => /The user edited/.test(x.msg)));
  // Internal terms never reach Gemini.
  const jar = lintPlan({
    locations: [
      {
        id: "x",
        name: "X",
        prompt: "Camera plate drawn from words only: a room, camera at eye level, level, door on the left. No people.",
      },
    ],
  });
  assert.match(jar.map(x => x.msg).join(), /internal term "Camera plate"/);
});

test("uploads: picture size is read from the file and a wrong shape is described", async () => {
  const { imageSize } = await import("../server/lib/media.js");
  const { shapeMismatch } = await import("../shared/format.js");
  const png = Buffer.alloc(33);
  png.writeUInt32BE(0x89504e47, 0);
  png.writeUInt32BE(1408, 16);
  png.writeUInt32BE(768, 20);
  assert.deepEqual(imageSize(png), { w: 1408, h: 768 });
  const film = { format: "9:16" };
  assert.equal(shapeMismatch(film, { w: 1408, h: 768 }), "1408×768 (landscape)");
  assert.equal(shapeMismatch(film, { w: 768, h: 1376 }), "");
  assert.equal(shapeMismatch(film, null), "");
});

test("the page and the server carry the same build, or every save is refused", async () => {
  const fs = await import("node:fs");
  const pick = f =>
    (fs.readFileSync(new URL(f, import.meta.url), "utf8").match(/export const BUILD = "([^"]+)"/) || [])[1];
  assert.equal(pick("../web/js/api.ts"), pick("../server/config.ts"));
});

test("plans keep what the user deleted deleted, and the names they changed in the app", async () => {
  const { applyPlan } = await import("../server/services/plans.js");
  const p = normalize({
    id: "d",
    title: "D",
    locations: [{ id: "a", name: "A" }],
    shots: [{ id: 1, label: "One", loc: "a" }],
  });
  applyPlan(p, {
    version: "v1",
    locations: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
    shots: [
      { id: 1, label: "One", loc: "a" },
      { id: 2, label: "Two", loc: "b" },
    ],
  });
  p.locations.find(l => l.id === "a").name = "My name for A"; // renamed in the app
  p.shots[0].label = "My first shot";
  p.removed = { locations: ["b"], shots: ["2"] }; // deleted with the ✕
  p.locations = p.locations.filter(l => l.id !== "b");
  p.shots = p.shots.filter(s => s.id !== 2);
  applyPlan(p, {
    version: "v2",
    locations: [
      { id: "a", name: "A again" },
      { id: "b", name: "B" },
    ],
    shots: [
      { id: 1, label: "One again", loc: "a" },
      { id: 2, label: "Two", loc: "b" },
    ],
  });
  assert.deepEqual(
    p.locations.map(l => [l.id, l.name]),
    [["a", "My name for A"]],
  );
  assert.deepEqual(
    p.shots.map(s => [s.id, s.label]),
    [[1, "My first shot"]],
  );
});

test("plans keep the frame order the user set and the frames they added; new plan frames slot in", async () => {
  const { applyPlan } = await import("../server/services/plans.js");
  const p = normalize({ id: "o", title: "O", locations: [{ id: "a", name: "A" }], shots: [] });
  applyPlan(p, {
    version: "v1",
    shots: [
      { id: 1, label: "1", loc: "a" },
      { id: 2, label: "2", loc: "a" },
      { id: 3, label: "3", loc: "a" },
    ],
  });
  p.shots = [p.shots[1], p.shots[0], p.shots[2]]; // dragged 2 before 1
  p.shots.splice(2, 0, normalize({ shots: [{ id: 9, label: "mine", loc: "a" }], locations: [] }).shots[0]); // added with +
  applyPlan(p, {
    version: "v2",
    shots: [
      { id: 1, label: "1", loc: "a" },
      { id: 2, label: "2", loc: "a" },
      { id: 4, label: "4", loc: "a" },
      { id: 3, label: "3", loc: "a" },
    ],
  });
  assert.deepEqual(
    p.shots.map(s => String(s.id)),
    ["2", "4", "1", "9", "3"],
  ); // 4 follows 2, its predecessor in the plan
});

test("references: a frame's own reference pictures are sent, each with what to take from it", () => {
  const p = fixture();
  p.shots[0].refs = [{ file: "keyframes/9.png", caption: "the photo on the board and where it is pinned" }];
  const refs = refPlan(p, "kf", p.shots[0]);
  const r = refs.find(x => x.file === "keyframes/9.png");
  assert.ok(
    r && /photo on the board/.test(r.role) && /camera, framing and everything else from the prompt/.test(r.role),
  );
});

test("plans keep a last frame the user switched on in the app", async () => {
  const { applyPlan } = await import("../server/services/plans.js");
  const p = normalize({ id: "e", title: "E", locations: [{ id: "a", name: "A" }], shots: [] });
  applyPlan(p, { version: "v1", shots: [{ id: 1, label: "1", loc: "a", endFrame: "none" }] });
  p.shots[0].endFrame = "own";
  p.shots[0].endPrompt = "his own last frame";
  applyPlan(p, { version: "v2", shots: [{ id: 1, label: "1", loc: "a", endFrame: "none" }] });
  assert.equal(p.shots[0].endFrame, "own");
  assert.equal(p.shots[0].endPrompt, "his own last frame");
});
