// Run with: npm test
// What each clip sends is decided here, from the blind test in docs/north-star-brief.md (item 3a).
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { FAL } from "../server/config.js";
import { composeMotion } from "../server/prompts/compose.js";
import { template } from "../server/prompts/templates.js";
import { lintPlan } from "../server/services/planlint.js";
import { plan, buildInput } from "../server/services/video.js";
import { emptyFrame } from "../server/services/projects.js";
import {
  modelKey,
  billFor,
  cameraTravels,
  routeOf,
  hasMidFrames,
  resolveClipRef,
  stripTags,
  secondsNeeded,
  needsClipSheet,
} from "../shared/clips.js";
import { cameraToPrompt, FROZEN_SCENE_LINE } from "../server/prompts/camera-wording.js";
import { cameraPreset, H3MAX_MOVES } from "../server/services/camera-path.js";
import { stripAudio } from "../server/lib/media.js";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const frame = { ...emptyFrame(), file: "keyframes/1.png", status: "approved" };
const film = (over = {}) => ({ motionStyle: "Hand-painted 3D style throughout.", shots: [], locations: [], ...over });
const shot = (over = {}) => ({
  id: 1,
  label: "a",
  tier: "standard",
  dur: 3,
  endFrame: "none",
  motion: "He looks up.",
  frame,
  end: emptyFrame(),
  ...over,
});
const issues = (s, plan = {}) => lintPlan({ motionStyle: "Short.", shots: [{ noChar: true, ...s }], ...plan });
const has = (list, level, re) => list.some(x => x.level === level && re.test(x.msg));

test("each tier goes to its model; Hero stays Kling 3 Pro", () => {
  assert.equal(modelKey({ tier: "acting", endFrame: "none" }), "acting");
  assert.equal(modelKey({ tier: "acting", endFrame: "own" }), "acting");
  assert.equal(modelKey({ tier: "hero", endFrame: "none" }), "hero");
  assert.equal(modelKey({ tier: "standard", endFrame: "none" }), "fast");
  assert.equal(modelKey({ tier: "still" }), null);
  assert.match(FAL.models.hero.id, /kling-video\/v3\/pro/);
  assert.equal(FAL.models.acting.id, "kling/v4/image-to-video");
});

test("Acting bills 720p by default and 1080p when a shot asks for it", () => {
  assert.equal(plan({ tier: "acting", dur: 3 }).cost, 0.471);
  assert.equal(plan({ tier: "acting", dur: 3, res: "1080p" }).cost, 0.705);
  assert.equal(plan({ tier: "acting", dur: 2 }).billed, 3);
  assert.equal(billFor(FAL.models.hero, 3).cost, 0.336);
});

test("each model's request carries only what it accepts", () => {
  const req = { prompt: "P", negative: "N" };
  const acting = buildInput(FAL.models.acting, req, 3, shot({ tier: "acting" }));
  assert.deepEqual(acting, { prompt: "P", duration: 3, resolution: "720p" });
  assert.equal(buildInput(FAL.models.acting, req, 3, shot({ tier: "acting", res: "1080p" })).resolution, "1080p");
  assert.deepEqual(buildInput(FAL.models.hero, req, 3, shot({ tier: "hero" })), {
    prompt: "P",
    duration: "3",
    generate_audio: false,
    negative_prompt: "N",
  });
  const fast = buildInput(FAL.models.fast, req, 3, shot({ camLocked: true }));
  assert.equal(fast.camera_fixed, true);
  assert.equal(fast.negative_prompt, undefined);
  assert.equal(fast.duration, "3");
  assert.equal(FAL.models.acting.endParam, "end_image_url");
});

test("the style line goes first on Kling, last on Seedance, and only Kling 4 gets the silent line", () => {
  const p = film();
  for (const tier of ["hero", "acting"])
    assert.match(composeMotion(p, shot({ tier })).prompt, /^Hand-painted 3D style throughout\. He looks up\./);
  assert.match(composeMotion(p, shot({ tier: "acting" })).prompt, /Silent clip, no subtitles, no background music\.$/);
  assert.doesNotMatch(composeMotion(p, shot({ tier: "hero" })).prompt, /Silent clip/);
  assert.equal(composeMotion(p, shot()).prompt, "He looks up. Hand-painted 3D style throughout.");
});

test("a shot's own spoken line is added to its motion when the speaker is on screen", () => {
  const p = film({ character: { name: "Ren" }, cast: [{ id: "bear", name: "The Bear" }] });
  const line = composeMotion(p, shot({ vo: 'BEAR: "You must be the new one."', chars: ["bear"] })).prompt;
  assert.equal(line, 'He looks up. The Bear says: "You must be the new one." Hand-painted 3D style throughout.');
});

test('a line marked "(off)" is never added — the speaker isn\'t the one seen in this shot', () => {
  const p = film({ character: { name: "Ren" }, cast: [{ id: "bear", name: "The Bear" }] });
  const line = composeMotion(p, shot({ vo: 'BEAR (off): "Over here."', chars: ["bear"] })).prompt;
  assert.equal(line, "He looks up. Hand-painted 3D style throughout.");
});

test("a spoken line is only added when its speaker is actually in the shot's own chars", () => {
  const p = film({ character: { name: "Ren" }, cast: [{ id: "bear", name: "The Bear" }] });
  // The bear speaks, but this shot's chars is just the one character: the bear isn't on screen here.
  const line = composeMotion(p, shot({ vo: 'BEAR: "Over here."', chars: ["main"] })).prompt;
  assert.equal(line, "He looks up. Hand-painted 3D style throughout.");
});

test("a line the motion prompt already quotes isn't added twice", () => {
  const p = film({ character: { name: "Ren" }, cast: [{ id: "bear", name: "The Bear" }] });
  const line = composeMotion(
    p,
    shot({
      motion: 'He turns and says, "You must be the new one." Locked off.',
      vo: 'BEAR: "You must be the new one."',
      chars: ["bear"],
    }),
  ).prompt;
  assert.equal(line, 'He turns and says, "You must be the new one." Locked off. Hand-painted 3D style throughout.');
});

// ---------- ElevenLabs v3 bracket tags, stripped everywhere but the dialogue call itself ----------

test("a bracket tag in vo is sent to ElevenLabs as written, but never reaches the motion prompt", () => {
  const p = film({ character: { name: "Ren" }, cast: [{ id: "bear", name: "The Bear" }] });
  const line = composeMotion(p, shot({ vo: "BEAR: [quietly] Up you get.", chars: ["bear"] })).prompt;
  assert.equal(line, 'He looks up. The Bear says: "Up you get." Hand-painted 3D style throughout.');
  assert.doesNotMatch(line, /\[quietly\]/);
});

test("a motion that already quotes the stripped line isn't duplicated just because vo still has the tag", () => {
  const p = film({ character: { name: "Ren" }, cast: [{ id: "bear", name: "The Bear" }] });
  const line = composeMotion(
    p,
    shot({
      motion: 'He turns and says, "Up you get." Locked off.',
      vo: "BEAR: [quietly] Up you get.",
      chars: ["bear"],
    }),
  ).prompt;
  assert.equal(line, 'He turns and says, "Up you get." Locked off. Hand-painted 3D style throughout.');
});

test("two bracket tags, or one with nothing after it, strip cleanly", () => {
  assert.equal(stripTags("[quietly] [sighs] Up you get."), "Up you get.");
  assert.equal(stripTags("Up you get. [trails off]"), "Up you get.");
  assert.equal(stripTags("No tags here."), "No tags here.");
});

test("secondsNeeded counts only the spoken words, not a bracket tag's own words", () => {
  assert.equal(secondsNeeded("[quietly] Up you get."), secondsNeeded("Up you get."));
  assert.ok(secondsNeeded("[speaking very slowly and carefully] Go.") < secondsNeeded("Go. Go. Go. Go."));
});

test("two spoken lines in one shot both reach the clip when both speakers are on screen", () => {
  const p = film({
    character: { name: "Ren" },
    cast: [
      { id: "bear", name: "The Bear" },
      { id: "fox", name: "Fox" },
    ],
  });
  const line = composeMotion(p, shot({ vo: 'BEAR: "Sit." / FOX: "No."', chars: ["bear", "fox"] })).prompt;
  assert.equal(line, 'He looks up. The Bear says: "Sit." Fox says: "No." Hand-painted 3D style throughout.');
});

test(
  "a clip's sound is stripped and its picture kept",
  { skip: spawnSync("ffmpeg", ["-version"]).status !== 0 },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-test-")),
      src = path.join(dir, "s.mp4"),
      out = path.join(dir, "o.mp4");
    spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=black:s=64x64:d=0.2",
      "-f",
      "lavfi",
      "-i",
      "anullsrc",
      "-t",
      "0.2",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      src,
    ]);
    fs.writeFileSync(out, stripAudio(fs.readFileSync(src)));
    const streams = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", out], {
      encoding: "utf8",
    }).stdout.trim();
    assert.equal(streams, "video");
    assert.equal(stripAudio(Buffer.from("not a video")), null);
  },
);

test("a film's own avoid list replaces the default", () => {
  assert.equal(composeMotion(film(), shot({ tier: "hero" })).negative, template("video/negative.md"));
  assert.equal(composeMotion(film({ negative: "photorealistic" }), shot({ tier: "hero" })).negative, "photorealistic");
});

test("no shared text names one look", () => {
  const shared = [
    ...fs.readdirSync("prompts/image").map(f => `prompts/image/${f}`),
    "prompts/video/negative.md",
    "server/prompts/compose.ts",
    "server/services/planlint.ts",
  ];
  for (const f of shared)
    assert.doesNotMatch(fs.readFileSync(f, "utf8"), /halftone|linework|\bcel\b|3D render|\bCGI\b/i, f);
  assert.doesNotMatch(template("video/negative.md"), /\bblur\b|photorealistic/i);
});

test("the plan check holds prompts to the tested lengths", () => {
  const words = n => `Locked off. ${"word ".repeat(n)}until it ends.`;
  assert.ok(has(issues({ tier: "standard", dur: 3, motion: words(50) }), "error", /over 50 words for Seedance/));
  assert.ok(!has(issues({ tier: "standard", dur: 3, motion: words(40) }), "error", /over 50 words/));
  assert.ok(has(issues({ tier: "hero", dur: 3, motion: words(100) }), "error", /over 100 words/));
  assert.ok(has(issues({ tier: "acting", dur: 3, motion: words(100) }), "error", /over 100 words/));
  assert.ok(!has(issues({ tier: "hero", dur: 3, motion: words(80) }), "error", /over 100 words/));
  const long = "one two three four five six seven eight nine ten eleven twelve thirteen";
  assert.ok(has(lintPlan({ motionStyle: long, shots: [] }), "error", /motionStyle.*12 words/));
  assert.ok(!has(lintPlan({ motionStyle: "one two three", shots: [] }), "error", /12 words/));
});

test("a finished film's approved clips aren't held to the new lengths", () => {
  const motion = `Locked off. ${"word ".repeat(60)}until it ends.`;
  const project = { shots: [{ id: 1, tier: "standard", motion, clip: { status: "approved" } }], locations: [] };
  const list = lintPlan(
    {
      motionStyle: "one two three four five six seven eight nine ten eleven twelve thirteen",
      shots: [{ id: 1, label: "a", noChar: true, tier: "standard", dur: 3, motion }],
    },
    project,
  );
  assert.ok(!has(list, "error", /over 50 words|12 words/));
});

test("the plan check refuses tiers and resolutions Darkroom doesn't have", () => {
  assert.ok(has(issues({ tier: "acter", dur: 3 }), "error", /tier "acter"/));
  assert.ok(has(issues({ tier: "hero", dur: 3, res: "1080p" }), "error", /takes no res/));
  assert.ok(has(issues({ tier: "acting", dur: 3, res: "4k" }), "error", /res "4k"/));
  assert.ok(!issues({ tier: "acting", dur: 3, res: "1080p" }).some(x => /\bres\b/.test(x.msg)));
});

test("the plan check warns when a shot is on a model the test showed is wrong for it", () => {
  const hands = "Locked off. His hand slides the card forward until the clip ends.",
    smile = "Locked off. He looks up and smiles until the clip ends.";
  assert.ok(has(issues({ tier: "standard", dur: 3, motion: hands }), "warn", /Seedance.*hands/));
  assert.ok(!has(issues({ tier: "hero", dur: 3, motion: hands }), "warn", /Seedance/));
  assert.ok(has(issues({ tier: "hero", dur: 3, motion: smile }), "warn", /weak at faces/));
  assert.ok(has(issues({ tier: "standard", dur: 3, motion: smile }), "warn", /weak at faces/));
  assert.ok(!has(issues({ tier: "acting", dur: 3, motion: smile }), "warn", /weak at faces/));
  assert.ok(
    has(
      issues({ tier: "acting", dur: 3, motion: "Locked off. He nods once and holds until the clip ends." }),
      "warn",
      /without a timeline/,
    ),
  );
});

test('Hero with multi-beat contact action and no motion reference suggests "Act it out" (playbook 6.1)', () => {
  const contact = "Locked off. 0-1s: he grips the bar. 1-3s: he pulls himself up and holds.";
  assert.ok(has(issues({ tier: "hero", dur: 3, motion: contact }), "warn", /Act it out/));
  assert.ok(
    !has(
      issues({ tier: "hero", dur: 3, motion: contact, reference: { file: "refs/take.mp4", seconds: 3 } }),
      "warn",
      /Act it out/,
    ),
  );
  // One beat, no contact word: not what the suggestion is for.
  assert.ok(
    !has(
      issues({ tier: "hero", dur: 3, motion: "Locked off. He looks up until the clip ends." }),
      "warn",
      /Act it out/,
    ),
  );
  // Not Hero: the suggestion is only for Hero's own fallback case.
  assert.ok(!has(issues({ tier: "acting", dur: 3, motion: contact }), "warn", /Act it out/));
});

// ---------- playbook 12 / 6.2: camera variety across the film ----------

test("plan check warns when more than a third of a film's shots are eye-level and locked off, naming them", () => {
  const levelLocked = n => ({
    id: n,
    label: `s${n}`,
    noChar: true,
    tier: "standard",
    dur: 2,
    prompt: "Camera at eye level, him in the middle of the frame, level with the top of the doorway beside him.",
    motion: "Locked off. He blinks until the clip ends.",
  });
  const varied = n => ({
    id: n,
    label: `s${n}`,
    noChar: true,
    tier: "standard",
    dur: 2,
    prompt:
      "Camera low, looking up at him, a few cm off the ground, in the middle of the frame, the height of the doorway beside him.",
    motion: "The camera pushes in slowly. He blinks until the clip ends.",
  });
  // 2 of 4 moving shots (50%) are eye-level and locked off: over a third, so it warns and names them.
  const over = lintPlan({ motionStyle: "Short.", shots: [levelLocked(1), levelLocked(2), varied(3), varied(4)] });
  assert.ok(has(over, "warn", /2 of 4 shots are eye-level and locked off/));
  assert.ok(has(over, "warn", /shot 1 "s1".*shot 2 "s2"/));
  // 1 of 4 (25%) stays under a third: no warning.
  const under = lintPlan({ motionStyle: "Short.", shots: [levelLocked(1), varied(2), varied(3), varied(4)] });
  assert.ok(!has(under, "warn", /eye-level and locked off/));
  // Stills are never counted: there's no camera move to lock or level in the first place.
  assert.ok(
    !has(
      lintPlan({ motionStyle: "Short.", shots: [{ ...levelLocked(1), tier: "still" }] }),
      "warn",
      /eye-level and locked off/,
    ),
  );
});

// ---------- the camera field, cameraToPrompt, and the plan checks on it ----------

test("cameraToPrompt: geometry-only wording per move, distance/speed/easing/hold folded in, an override wins outright", () => {
  assert.equal(cameraToPrompt(null), "Locked off.");
  assert.equal(cameraToPrompt({ type: "locked" }), "Locked off.");
  assert.equal(
    cameraToPrompt({ type: "push", distance: "small", speed: "slow" }),
    "The camera pushes in, a small amount, slowly.",
  );
  assert.equal(cameraToPrompt({ type: "pull", distanceM: 2 }), "The camera pulls back, 2m.");
  assert.equal(
    cameraToPrompt({ type: "pan", direction: "left", speed: "fast" }),
    "The camera pans to the left, quickly.",
  );
  assert.equal(
    cameraToPrompt({ type: "orbit", direction: "right", hold: true }),
    "The camera orbits to the right around the subject, then holds.",
  );
  assert.match(cameraToPrompt({ type: "crane" }), /^The camera cranes up/);
  assert.match(cameraToPrompt({ type: "handheld" }), /^Handheld camera/);
  assert.equal(cameraToPrompt({ type: "pan", easing: "ease-out" }), "The camera pans, starting fast and slowing down.");
  // No look, story or film word anywhere it can render: geometry only (the one rule).
  for (const type of ["push", "pull", "pan", "tilt", "truck", "pedestal", "orbit", "crane", "roll", "handheld"])
    assert.doesNotMatch(
      cameraToPrompt({ type, direction: "left", distance: "large", speed: "fast" }),
      /style|look|film/i,
    );
  // An override replaces the rendered wording outright, whatever the structured fields say.
  assert.equal(cameraToPrompt({ type: "orbit", override: "Custom wording." }), "Custom wording.");
  assert.equal(cameraToPrompt({ type: "locked", override: "" }), "Locked off."); // a blank override doesn't count
});

test("cameraTravels reads the camera field first; push/pull are a scale change, not travel, same as the old regex rule", () => {
  assert.equal(cameraTravels({ camera: { type: "orbit" } }), true);
  assert.equal(cameraTravels({ camera: { type: "handheld" } }), true);
  assert.equal(cameraTravels({ camera: { type: "push" } }), false);
  assert.equal(cameraTravels({ camera: { type: "pull" } }), false);
  assert.equal(cameraTravels({ camera: { type: "locked" } }), false);
  // No camera field: the old regex-over-motion fallback still runs (engine.test.js covers it in full).
  assert.equal(cameraTravels({ camera: null, motion: "The camera orbits slowly left around him." }), true);
});

test("composeMotion splices the camera field's wording in camera-first for Kling, camera-last for Seedance", () => {
  const p = film();
  const hero = composeMotion(p, shot({ tier: "hero", camera: { type: "push", distance: "small" } })).prompt;
  assert.equal(hero, "Hand-painted 3D style throughout. The camera pushes in, a small amount. He looks up.");
  const fast = composeMotion(p, shot({ camera: { type: "push", distance: "small" } })).prompt;
  assert.equal(fast, "He looks up. The camera pushes in, a small amount. Hand-painted 3D style throughout.");
  // No camera field: unchanged from before this feature.
  assert.equal(composeMotion(p, shot({ tier: "hero" })).prompt, "Hand-painted 3D style throughout. He looks up.");
});

test("plan check: an unknown camera.type is refused, naming the ones Darkroom has", () => {
  assert.ok(has(issues({ tier: "standard", dur: 3, camera: { type: "swoop" } }), "error", /camera\.type "swoop"/));
  assert.ok(has(issues({ tier: "standard", dur: 3, camera: "orbit" }), "error", /camera must be an object/));
});

test("plan check: a travelling camera can't have a drawn last frame, or text/camLocked that contradicts it", () => {
  assert.ok(
    has(
      issues({
        tier: "standard",
        dur: 5,
        endFrame: "own",
        camera: { type: "orbit" },
        motion: "He holds still until the clip ends.",
      }),
      "error",
      /camera travels/,
    ),
  );
  // Push/pull are a scale change, not travel: they CAN land on a drawn last frame.
  assert.ok(
    !has(
      issues({
        tier: "standard",
        dur: 5,
        endFrame: "own",
        camera: { type: "push" },
        motion: "He holds still until the clip ends.",
      }),
      "error",
      /camera travels/,
    ),
  );
  assert.ok(
    has(
      issues({
        tier: "standard",
        dur: 3,
        camera: { type: "pan" },
        motion: "Locked off. He holds still until the clip ends.",
      }),
      "error",
      /moves but the motion text says "locked off"/,
    ),
  );
  assert.ok(
    has(
      issues({
        tier: "standard",
        dur: 3,
        camera: { type: "pan" },
        camLocked: true,
        motion: "He holds still until the clip ends.",
      }),
      "error",
      /moves but camLocked is true/,
    ),
  );
  assert.ok(
    has(
      issues({
        tier: "standard",
        dur: 3,
        camera: { type: "orbit" },
        motion: "He reaches for the switch and flips it up until the clip ends.",
      }),
      "warn",
      /never combine a camera move with a complex body action/,
    ),
  );
});

test("plan check: the camera field satisfies 'what the camera does' on its own, without repeating it in the motion text", () => {
  assert.ok(
    has(
      issues({ tier: "standard", dur: 3, motion: "He holds still until the clip ends." }),
      "error",
      /motion doesn't say what the camera does/,
    ),
  );
  assert.ok(
    !has(
      issues({ tier: "standard", dur: 3, camera: { type: "push" }, motion: "He holds still until the clip ends." }),
      "error",
      /motion doesn't say what the camera does/,
    ),
  );
});

// ---------- the camera tier (H3 Max), gated to explicit use only ----------

test("no camera move type, on any other tier, ever routes to the camera tier/model by itself", () => {
  const MOVES = ["locked", "push", "pull", "pan", "tilt", "truck", "pedestal", "orbit", "crane", "roll", "handheld"];
  for (const tier of ["standard", "hero", "acting"])
    for (const type of MOVES) {
      const s = { tier, endFrame: "none", camera: { type, direction: "left" } };
      assert.notEqual(routeOf(s), "camera", `${tier}/${type} must not route to "camera"`);
      assert.notEqual(modelKey(s), "camera", `${tier}/${type} must not pick the "camera" model key`);
    }
  // Even a still shot (no video at all) stays untouched by the move type.
  assert.equal(routeOf({ tier: "still", camera: { type: "orbit" } }), null);
});

test('tier: "camera" is the only way in, set explicitly (a plan field or the user\'s own switch), and it resolves to H3 Max', () => {
  const s = { tier: "camera", endFrame: "none" };
  assert.equal(routeOf(s), "camera");
  assert.equal(modelKey(s), "camera");
  assert.equal(FAL.models.camera.label, "MiniMax H3 Max Camera Controls");
  assert.equal(FAL.models.camera.cameraControl, "path");
  assert.equal(FAL.models.camera.stillScene, true);
  // Nothing about endFrame or any other field changes that: tier alone decides it.
  assert.equal(routeOf({ tier: "camera", endFrame: "own" }), "camera");
});

test("camera-path.cameraPreset sends only the moves the paid spike verified, and refuses the rest by name", () => {
  assert.equal(cameraPreset({ type: "push" }), "dolly_in");
  assert.equal(cameraPreset({ type: "pull" }), "dolly_out");
  assert.equal(cameraPreset({ type: "pan", direction: "left" }), "pan_left");
  assert.equal(cameraPreset({ type: "tilt", direction: "down" }), "tilt_down");
  assert.equal(cameraPreset({ type: "truck", direction: "right" }), "truck_right");
  assert.equal(cameraPreset({ type: "pedestal", direction: "up" }), "pedestal_up");
  assert.equal(cameraPreset({ type: "roll", direction: "left" }), "roll_left");
  for (const type of ["orbit", "crane", "handheld", "locked"])
    assert.throws(
      () => cameraPreset({ type }),
      e => e.status === 409 && /can't send/.test(e.message),
    );
  // A direction-taking move with no direction is refused too, not guessed.
  assert.throws(
    () => cameraPreset({ type: "pan" }),
    e => e.status === 409,
  );
  assert.deepEqual([...H3MAX_MOVES].sort(), ["pan", "pedestal", "pull", "push", "roll", "tilt", "truck"].sort());
});

test("buildInput sends H3 Max's preset param only from the shot's own camera field, and refuses a shot with none", () => {
  const req = { prompt: "P", negative: "N" };
  const withMove = buildInput(FAL.models.camera, req, 5, shot({ tier: "camera", camera: { type: "push" } }));
  assert.equal(withMove.free_camera_preset, "dolly_in");
  assert.equal(withMove.resolution, "768p");
  assert.throws(
    () => buildInput(FAL.models.camera, req, 5, shot({ tier: "camera", camera: null })),
    e => e.status === 409,
  );
  assert.throws(
    () => buildInput(FAL.models.camera, req, 5, shot({ tier: "camera", camera: { type: "locked" } })),
    e => e.status === 409,
  );
  // A model with cameraControl "prompt" (every other model) is untouched by any of this.
  assert.equal(buildInput(FAL.models.fast, req, 5, shot({ camera: { type: "push" } })).free_camera_preset, undefined);
});

test("composeMotion sends H3 Max the frozen-scene convention, not cameraToPrompt's move wording, unless the user overrides it", () => {
  const p = film();
  const req = composeMotion(p, shot({ tier: "camera", camera: { type: "push" } }));
  assert.match(req.prompt, new RegExp(FROZEN_SCENE_LINE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(req.prompt, /pushes in/);
  const overridden = composeMotion(
    p,
    shot({ tier: "camera", camera: { type: "push", override: "Custom H3 Max wording." } }),
  );
  assert.match(overridden.prompt, /Custom H3 Max wording\./);
});

test("plan check: the camera tier is a frozen scene — a body action is an error here, only a warning everywhere else", () => {
  const action = "He reaches for the switch and flips it up until the clip ends.";
  assert.ok(
    has(
      issues({ tier: "camera", dur: 3, camera: { type: "push" }, motion: action }),
      "error",
      /freezes the whole scene/,
    ),
  );
  // Standard tier, same action and move: the existing generic rule still only warns (unchanged by this feature).
  assert.ok(
    !has(
      issues({ tier: "standard", dur: 3, camera: { type: "orbit" }, motion: action }),
      "error",
      /freezes the whole scene/,
    ),
  );
  assert.ok(
    has(
      issues({ tier: "standard", dur: 3, camera: { type: "orbit" }, motion: action }),
      "warn",
      /never combine a camera move/,
    ),
  );
});

test("plan check: the camera tier only takes the moves it's actually wired for, and names them when it refuses one", () => {
  assert.ok(
    has(
      issues({ tier: "camera", dur: 3, camera: { type: "orbit" }, motion: "He holds still until the clip ends." }),
      "error",
      /isn't wired for MiniMax H3 Max Camera Controls's path control/,
    ),
  );
  assert.ok(
    !has(
      issues({ tier: "camera", dur: 3, camera: { type: "push" }, motion: "He holds still until the clip ends." }),
      "error",
      /isn't wired for/,
    ),
  );
});

// ---------- the move/reveal tiers, per-route camera wording, clipRefs ----------

test('"move" and "reveal" resolve like "camera": explicit tier only, never inferred from a camera move type', () => {
  const MOVES = ["locked", "push", "pull", "pan", "tilt", "truck", "pedestal", "orbit", "crane", "roll", "handheld"];
  for (const tier of ["standard", "hero", "acting"])
    for (const type of MOVES) {
      const s = { tier, endFrame: "none", camera: { type, direction: "left" } };
      assert.notEqual(routeOf(s), "move");
      assert.notEqual(routeOf(s), "reveal");
    }
  assert.equal(routeOf({ tier: "move", endFrame: "none" }), "move");
  assert.equal(modelKey({ tier: "move", endFrame: "none" }), "move");
  assert.equal(routeOf({ tier: "reveal", endFrame: "none" }), "reveal");
  assert.equal(modelKey({ tier: "reveal", endFrame: "none" }), "reveal");
  assert.equal(FAL.models.move.id, "minimax/h3-max/image-to-video");
  assert.equal(FAL.models.move.stillScene, undefined); // unlike "camera", a body action is fine here
  assert.equal(FAL.models.reveal.id, "kling/v4/reference-to-video");
  assert.equal(FAL.models.reveal.refsParam, "image_urls");
});

test("a shot with middle frames resolves to the acting route's model whatever its tier, but routeOf still reports the real tier", () => {
  for (const tier of ["standard", "hero", "move", "reveal"]) {
    assert.equal(routeOf({ tier, endFrame: "none", mid: [{}] }), tier); // unchanged: the UI still needs the real tier
    assert.equal(modelKey({ tier, endFrame: "none", mid: [{}] }), "acting");
  }
  // No mid frames: every tier picks its own model again.
  assert.equal(modelKey({ tier: "move", endFrame: "none", mid: [] }), "move");
  assert.ok(hasMidFrames({ mid: [{ file: "x" }] }));
  assert.ok(!hasMidFrames({ mid: [] }));
});

test("cameraToPrompt styles the same sentence per model: plain unchanged, bracket for Move, timeline for Reveal", () => {
  const camera = { type: "pan", direction: "right", distance: "medium", speed: "medium" };
  assert.equal(cameraToPrompt(camera), "The camera pans to the right, a medium amount, at a steady pace.");
  assert.equal(cameraToPrompt(camera, "plain"), cameraToPrompt(camera)); // the default, unchanged by this feature
  assert.equal(
    cameraToPrompt(camera, "bracket"),
    "[Pan right] The camera pans to the right, a medium amount, at a steady pace.",
  );
  assert.equal(
    cameraToPrompt(camera, "timeline", 5),
    "0-5s: the camera pans to the right, a medium amount, at a steady pace.",
  );
  assert.equal(cameraToPrompt(camera, "timeline"), cameraToPrompt(camera, "timeline", 5)); // 5s default, no duration given
  // locked and an override both skip the style entirely, same as before this feature.
  assert.equal(cameraToPrompt({ type: "locked" }, "bracket"), "Locked off.");
  assert.equal(cameraToPrompt({ type: "pan", override: "Custom." }, "timeline", 5), "Custom.");
  // handheld has no bracket command (no steady direction to name): falls back to the plain sentence.
  assert.equal(cameraToPrompt({ type: "handheld" }, "bracket"), cameraToPrompt({ type: "handheld" }, "plain"));
});

test("buildInput sends Move's and Reveal's own fields, left out of every other model", () => {
  const req = { prompt: "P", negative: "N" };
  const move = buildInput(FAL.models.move, req, 5, shot({ tier: "move" }));
  assert.equal(move.prompt_expansion_mode, "disabled");
  assert.equal(move.resolution, "768P");
  assert.equal(move.free_camera_preset, undefined); // "prompt" cameraControl, not "path"
  const reveal = buildInput(FAL.models.reveal, req, 5, shot({ tier: "reveal" }));
  assert.equal(reveal.aspect_ratio, "auto");
  assert.equal(reveal.resolution, "720p");
});

test("composeMotion resolves clipRefs into the prompt's own @ImageN preamble, for Reveal only", () => {
  const p = film({
    cast: [{ id: "bear", name: "Bear", sheet: "refs/bear.png", locked: true }],
    shots: [{ id: 9, label: "earlier", frame: { file: "keyframes/9.png" } }],
  });
  const req = composeMotion(p, shot({ tier: "reveal", clipRefs: ["char:bear", "shot:9"] }));
  assert.match(
    req.prompt,
    /Reference pictures: @Image1 is Bear's sheet\. @Image2 is shot 1's frame \(may copy its pose and props\)\./,
  );
  assert.deepEqual(
    req.refs?.map(r => r.file),
    ["refs/bear.png", "keyframes/9.png"],
  );
  // No clipRefs, or not on Reveal: no preamble, unchanged from before this feature.
  assert.doesNotMatch(composeMotion(p, shot({ tier: "hero" })).prompt, /Reference pictures/);
});

test("resolveClipRef: char/prop/loc/shot tokens, a shot: reference carries the pose/props warning", () => {
  const p = {
    cast: [{ id: "bear", name: "Bear", sheet: "refs/bear.png" }],
    props: [{ id: "needle", name: "the needle", sheet: "refs/needle.png" }],
    locations: [{ id: "den", name: "The Den", still: { file: "settings/den.png" } }],
    shots: [{ id: 9, label: "a", frame: { file: "keyframes/9.png" } }],
  };
  assert.deepEqual(resolveClipRef(p, "char:bear"), { file: "refs/bear.png", label: "Bear's sheet" });
  assert.deepEqual(resolveClipRef(p, "prop:needle"), { file: "refs/needle.png", label: "the needle (prop)" });
  assert.deepEqual(resolveClipRef(p, "loc:den"), { file: "settings/den.png", label: "The Den" });
  assert.deepEqual(resolveClipRef(p, "shot:9"), {
    file: "keyframes/9.png",
    label: "shot 1's frame",
    warn: "may copy its pose and props",
  });
  assert.equal(resolveClipRef(p, "char:gone"), null);
  assert.equal(resolveClipRef(p, "not-a-real-token"), null);
});

test("plan check: clipRefs only means something on Reveal, must be real tokens, and must already be approved", () => {
  assert.ok(has(issues({ tier: "reveal", dur: 3, clipRefs: "not-a-list" }), "error", /clipRefs must be a list/));
  assert.ok(
    has(
      issues({ tier: "reveal", dur: 3, clipRefs: ["nonsense"] }),
      "error",
      /clipRefs "nonsense" isn't one Darkroom has/,
    ),
  );
  assert.ok(
    has(
      issues({ tier: "hero", dur: 3, clipRefs: ["char:main"] }),
      "error",
      /clipRefs is only sent to a model that takes reference pictures/,
    ),
  );
  assert.ok(
    has(issues({ tier: "reveal", dur: 3, clipRefs: ["shot:9"] }), "warn", /may copy that shot's pose and props/),
  );
  // Nothing live to check approval against (no project passed to lintPlan here): format/tier checks still run, but
  // the approval check is silently skipped rather than guessed — covered on its own below with a real project.
});

test("plan check: clipRefs must resolve to an approved picture, checked against the live film", () => {
  const draftPlan = {
    motionStyle: "x",
    shots: [{ id: 1, label: "a", tier: "reveal", dur: 3, clipRefs: ["char:bear"] }],
  };
  const unapproved = { cast: [{ id: "bear", name: "Bear", sheet: "refs/bear.png", locked: false }], shots: [] };
  const approved = { cast: [{ id: "bear", name: "Bear", sheet: "refs/bear.png", locked: true }], shots: [] };
  assert.ok(has(lintPlan(draftPlan, unapproved), "error", /doesn't resolve to an approved picture yet/));
  assert.ok(!has(lintPlan(draftPlan, approved), "error", /doesn't resolve to an approved picture yet/));
});

// ---------- clipSheet, Kling 3 Pro's own elements / Kling 4 Reference as Acting's fallback ----------

test("clipSheet reroutes Acting to Reveal (same price); Hero stays Hero (its own elements param)", () => {
  assert.equal(modelKey({ tier: "acting", endFrame: "none", clipSheet: true }), "reveal");
  assert.equal(modelKey({ tier: "acting", endFrame: "none", clipSheet: false }), "acting");
  assert.equal(modelKey({ tier: "acting", endFrame: "none" }), "acting");
  assert.equal(modelKey({ tier: "hero", endFrame: "none", clipSheet: true }), "hero");
  // Mid frames still win over clipSheet (the acting model is the only one wired for them).
  assert.equal(modelKey({ tier: "acting", endFrame: "none", clipSheet: true, mid: [{}] }), "acting");
  assert.equal(FAL.models.hero.elementsParam, "elements");
  assert.equal(FAL.models.acting.elementsParam, undefined);
  assert.equal(FAL.models.acting.perSecond, FAL.models.reveal.perSecond); // the reroute costs nothing extra
  assert.equal(FAL.models.acting.resolutions["720p"], FAL.models.reveal.resolutions["720p"]);
  assert.equal(FAL.models.acting.resolutions["1080p"], FAL.models.reveal.resolutions["1080p"]);
});

test("needsClipSheet: a turn, an entrance/reappearance, or a face closing in on camera; never noChar/insert/still", () => {
  for (const m of [
    "He turns to face the camera.",
    "She rolls her head around to look back.",
    "He enters from behind the crate.",
    "She reappears from the doorway.",
    "He walks toward the camera until his face fills the frame.",
    "The camera pushes in on her.",
  ])
    assert.ok(needsClipSheet({ motion: m, tier: "hero" }), m);
  for (const m of ["He looks up.", "He waves.", "Nothing moves."])
    assert.ok(!needsClipSheet({ motion: m, tier: "hero" }), m);
  assert.ok(!needsClipSheet({ motion: "He turns to face the camera.", tier: "hero", noChar: true }));
  assert.ok(!needsClipSheet({ motion: "He turns to face the camera.", tier: "hero", insert: true }));
  assert.ok(!needsClipSheet({ motion: "He turns to face the camera.", tier: "still" }));
});

test("composeMotion: Hero's clipSheet sends @ElementN, rerouted Acting sends @ImageN, neither without clipSheet", () => {
  const p = film({ cast: [{ id: "bear", name: "Bear", sheet: "refs/bear.png" }] });
  const hero = composeMotion(p, shot({ tier: "hero", clipSheet: true, chars: ["bear"] }));
  assert.match(hero.prompt, /Character\/prop references: @Element1 is Bear's character sheet\./);
  assert.deepEqual(hero.elements, [
    {
      frontal: { file: "refs/bear.png", label: "Bear's character sheet" },
      refs: [{ file: "refs/bear.png", label: "Bear's character sheet" }],
    },
  ]);
  assert.equal(hero.refs, undefined);
  const acting = composeMotion(p, shot({ tier: "acting", clipSheet: true, chars: ["bear"] }));
  assert.match(acting.prompt, /Reference pictures: @Image1 is Bear's character sheet\./);
  assert.deepEqual(acting.refs, [{ file: "refs/bear.png", label: "Bear's character sheet" }]);
  assert.equal(acting.elements, undefined);
  assert.doesNotMatch(composeMotion(p, shot({ tier: "hero", chars: ["bear"] })).prompt, /Element|Reference pictures/);
});

test("composeMotion: clipSheet prefers a character's own views over the one sheet, front as the anchor", () => {
  const p = film({
    cast: [
      {
        id: "bear",
        name: "Bear",
        sheet: "refs/bear-sheet.png",
        views: [
          { id: "v1", file: "refs/bear-side.png", caption: "side view" },
          { id: "v2", file: "refs/bear-front.png", caption: "front view" },
          { id: "v3", file: "refs/bear-back.png", caption: "back view" },
        ],
      },
    ],
  });
  const hero = composeMotion(p, shot({ tier: "hero", clipSheet: true, chars: ["bear"] }));
  assert.deepEqual(hero.elements, [
    {
      frontal: { file: "refs/bear-front.png", label: "Bear's character sheet (front view)" },
      refs: [
        { file: "refs/bear-side.png", label: "Bear's character sheet (side view)" },
        { file: "refs/bear-back.png", label: "Bear's character sheet (back view)" },
      ],
    },
  ]);
  // Reveal (Acting's reroute) takes a flat list - every made view, not just one copy of the sheet.
  const acting = composeMotion(p, shot({ tier: "acting", clipSheet: true, chars: ["bear"] }));
  assert.deepEqual(acting.refs, [
    { file: "refs/bear-front.png", label: "Bear's character sheet (front view)" },
    { file: "refs/bear-side.png", label: "Bear's character sheet (side view)" },
    { file: "refs/bear-back.png", label: "Bear's character sheet (back view)" },
  ]);
});

test("plan check: clipSheet falling back to the one sheet (no views yet) is a warning, checked against the live film", () => {
  const draftPlan = {
    motionStyle: "x",
    shots: [{ id: 1, label: "a", tier: "hero", dur: 3, clipSheet: true, chars: ["bear"] }],
  };
  const noViews = { cast: [{ id: "bear", name: "Bear", sheet: "refs/bear.png", views: [] }], shots: [] };
  const withViews = {
    cast: [
      {
        id: "bear",
        name: "Bear",
        sheet: "refs/bear.png",
        views: [{ id: "v1", file: "refs/bear-front.png", caption: "front view" }],
      },
    ],
    shots: [],
  };
  assert.ok(has(lintPlan(draftPlan, noViews), "warn", /has no separate views yet/));
  assert.ok(!has(lintPlan(draftPlan, withViews), "warn", /has no separate views yet/));
  // No live project: nothing to check the fallback against, so it's silently skipped, not guessed.
  assert.ok(!has(lintPlan(draftPlan), "warn", /has no separate views yet/));
});

test("plan check: a style reference set directly (Use as style reference) also clears the frame-prompt gate", () => {
  const plan = {
    style: "x",
    locations: [{ id: "room", prompt: "R" }],
    shots: [
      {
        id: 1,
        label: "x",
        loc: "room",
        tier: "still",
        dur: 2,
        prompt: "Camera 1 meter away at eye level, looking level, subject on the left, full figure, half the frame.",
      },
    ],
  };
  const noRef = {
    locations: [
      { id: "room", name: "Room", still: { status: "approved", file: "settings/room.png", promptUsed: "R" } },
    ],
    shots: [],
  };
  const withRef = { ...noRef, styleRef: "settings/style.png" };
  assert.ok(has(lintPlan(plan, noRef), "error", /style frame is approved/));
  assert.ok(!has(lintPlan(plan, withRef), "error", /style frame is approved/));
});

test("plan check: a style reference with no styleLimits warns that prompts would carry no style text", () => {
  const plan = { motionStyle: "x", shots: [] };
  assert.ok(
    has(lintPlan(plan, { styleRef: "settings/style.png", styleLimits: "", shots: [] }), "warn", /styleLimits is empty/),
  );
  assert.ok(
    !has(
      lintPlan(plan, { styleRef: "settings/style.png", styleLimits: "No mouths move.", shots: [] }),
      "warn",
      /styleLimits is empty/,
    ),
  );
  assert.ok(!has(lintPlan(plan, { styleRef: null, styleLimits: "", shots: [] }), "warn", /styleLimits is empty/));
  // The plan's own styleLimits, not just the live one, counts - a draft that fills it in isn't flagged either.
  assert.ok(
    !has(
      lintPlan({ ...plan, styleLimits: "No mouths move." }, { styleRef: "settings/style.png", shots: [] }),
      "warn",
      /styleLimits is empty/,
    ),
  );
});

test("plan check: a shot that turns/enters/closes in without clipSheet is a warning, on Hero/Acting only", () => {
  const turning = { tier: "hero", dur: 3, motion: "He turns to face the camera." };
  assert.ok(has(issues({ ...turning, noChar: false }), "warn", /set clipSheet: true/));
  assert.ok(!has(issues({ ...turning, noChar: false, clipSheet: true }), "warn", /set clipSheet: true/));
  assert.ok(!has(issues({ ...turning, noChar: false, tier: "standard" }), "warn", /set clipSheet: true/));
  assert.ok(!has(issues({ ...turning, noChar: true }), "warn", /set clipSheet: true/));
  assert.ok(!has(issues({ ...turning, noChar: false, insert: true }), "warn", /set clipSheet: true/));
  assert.ok(
    !has(issues({ tier: "hero", dur: 3, motion: "He looks up.", noChar: false }), "warn", /set clipSheet: true/),
  );
});

test("plan check: clipSheet only means something on Hero or Acting", () => {
  assert.ok(
    has(issues({ tier: "standard", dur: 3, clipSheet: true }), "error", /clipSheet is only sent on Hero or Acting/),
  );
  assert.ok(!has(issues({ tier: "hero", dur: 3, clipSheet: true }), "error", /clipSheet is only sent/));
  assert.ok(!has(issues({ tier: "acting", dur: 3, clipSheet: true }), "error", /clipSheet is only sent/));
});

test("plan check: a spoken line the clip's own length can't fit, at about 2.5 words/second", () => {
  const bearLine = (dur, vo) => ({
    motionStyle: "x",
    shots: [{ id: 1, label: "a", tier: "hero", dur, motion: "He turns.", vo, chars: ["bear"] }],
  });
  const project = { cast: [{ id: "bear", name: "Bear" }], shots: [] };
  const long = bearLine(2, 'BEAR: "You must be the new one here, and I was not expecting you at all tonight."');
  assert.ok(
    has(
      lintPlan(long, project),
      "warn",
      /BEAR's line \("You must be the new one here.*"\) needs about 6\.4s to say at a normal pace; this clip is 2s — make it at least 6\.5s/,
    ),
  );
  // Fits the clip's own length: no warning.
  assert.ok(!has(lintPlan(bearLine(2, 'BEAR: "Wait."'), project), "warn", /needs about/));
  // Nothing live to resolve the speaker against (no project passed): silently skipped, same as clipRefs' own
  // approval check above.
  assert.ok(!has(lintPlan(long), "warn", /needs about/));
});

test("plan check: the same warning quotes the line without its bracket tags and times it on the spoken words alone", () => {
  const project = { cast: [{ id: "bear", name: "Bear" }], shots: [] };
  const plan = {
    motionStyle: "x",
    shots: [
      {
        id: 1,
        label: "a",
        tier: "hero",
        dur: 2,
        motion: "He turns.",
        vo: "BEAR: [quietly, trailing off] You must be the new one here, and I was not expecting you tonight.",
        chars: ["bear"],
      },
    ],
  };
  const msgs = lintPlan(plan, project)
    .filter(x => x.level === "warn" && /needs about/.test(x.msg))
    .map(x => x.msg);
  assert.equal(msgs.length, 1);
  assert.doesNotMatch(msgs[0], /\[quietly/);
  assert.match(msgs[0], /BEAR's line \("You must be the new one here/);
});
