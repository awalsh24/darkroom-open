// Run with: npm test
// A shot can have its own style in place of the film's. The style's name and text come from the film's plan.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { composeImage, composeZoom, composeEndFrame, composeMotion, refPlan } from "../server/prompts/compose.js";
import { lintPlan } from "../server/services/planlint.js";
import { normalize, emptyFrame } from "../server/services/projects.js";
import { shotStyle, motionLine } from "../shared/frames.js";

const BIBLE = "The main film bible.",
  MAIN_LINE = "The main style line.",
  OWN = "A wholly different style text.",
  OWN_LINE = "A different short line.";
const done = file => ({ ...emptyFrame(), file, status: "approved" });
const film = (over = {}) =>
  normalize({
    id: "t",
    title: "T",
    format: "9:16",
    style: BIBLE,
    motionStyle: MAIN_LINE,
    styleRef: "refs/style.png",
    styles: { dream: { image: OWN, motion: OWN_LINE } },
    character: { name: "Ana", sheet: "refs/ana.png" },
    locations: [{ id: "room", name: "Room", still: done("settings/room.png") }],
    shots: [
      {
        id: 1,
        label: "a",
        loc: "room",
        tier: "hero",
        dur: 3,
        base: "new",
        prompt: "A frame.",
        motion: "He looks up.",
        frame: done("keyframes/1.png"),
        end: done("keyframes/1-end.png"),
        endFrame: "own",
        endPrompt: "He stands.",
      },
      {
        id: 2,
        label: "b",
        loc: "room",
        tier: "hero",
        dur: 3,
        base: "new",
        prompt: "Another frame.",
        motion: "He looks up.",
        style: "dream",
        frame: done("keyframes/2.png"),
        end: done("keyframes/2-end.png"),
        endFrame: "own",
        endPrompt: "He stands.",
        look: "Red light.",
      },
    ],
    ...over,
  });
const [plain, styled] = film().shots;
const refs = (p, s) => refPlan(p, "kf", s);
const lint = s =>
  lintPlan({
    motionStyle: "Short.",
    styles: { dream: { image: OWN, motion: OWN_LINE } },
    shots: [{ id: 1, label: "a", noChar: true, tier: "still", dur: 3, ...s }],
  });
const has = (list, level, re) => list.some(x => x.level === level && re.test(x.msg));

test("a shot's style comes from the film, and a shot without one has none", () => {
  assert.deepEqual(shotStyle(film(), styled), { image: OWN, motion: OWN_LINE });
  assert.equal(shotStyle(film(), plain), null);
  assert.equal(shotStyle(film({ styles: undefined }), styled), null);
});

test("a styled shot's prompt has its own style and none of the main bible", () => {
  const { prompt } = composeImage(film(), "kf", styled);
  assert.match(prompt, /Style for this frame, follow exactly: A wholly different style text\./);
  assert.doesNotMatch(prompt, /The main film bible|Style bible/);
  assert.match(prompt, /This scene's look, on top of this frame's style: Red light\./);
});

test("a shot with no style is unchanged, before any style reference exists", () => {
  const { prompt } = composeImage(film({ styleRef: null }), "kf", plain);
  assert.match(prompt, /Style bible, follow exactly: The main film bible\./);
  assert.doesNotMatch(prompt, /Style for this frame|wholly different/);
});

test("once a style reference exists, a plain shot gets styleLimits instead of the full bible", () => {
  const withoutLimits = composeImage(film(), "kf", plain).prompt;
  assert.doesNotMatch(withoutLimits, /The main film bible|Style bible/); // the picture carries it now
  const withLimits = composeImage(film({ styleLimits: "No mouths move." }), "kf", plain).prompt;
  assert.match(withLimits, /What the picture can't show, follow exactly: No mouths move\./);
  assert.doesNotMatch(withLimits, /The main film bible/);
});

test("last frames and zoom follow the shot's style; a plain shot still gets the style reference picture, not the bible once it exists", () => {
  const p = film();
  for (const c of [composeEndFrame(p, styled), composeZoom(p, styled)]) {
    assert.match(c.prompt, /wholly different style/);
    assert.doesNotMatch(c.prompt, /The main film bible/);
    assert.ok(!c.refs.some(r => r.file === "refs/style.png"));
  }
  const plainEnd = composeEndFrame(p, plain);
  assert.doesNotMatch(plainEnd.prompt, /The main film bible/);
  assert.ok(plainEnd.refs.some(r => r.file === "refs/style.png"));
});

test("attached pictures say to use the shot's style, not theirs", () => {
  const p = film(),
    r = refs(p, styled);
  assert.ok(!r.some(x => x.file === "refs/style.png"), "no style reference");
  const sheet = r.find(x => x.file === "refs/ana.png"),
    room = r.find(x => x.file === "settings/room.png");
  assert.match(sheet.role, /who this is/);
  assert.match(sheet.role, /this frame's style/);
  assert.doesNotMatch(sheet.role, /same face, scars/);
  assert.match(room.role, /this frame's style/);
  assert.doesNotMatch(room.role, /palette and lighting/);
});

test("a normal shot's attachments are unchanged", () => {
  const r = refs(film(), plain);
  assert.ok(r.some(x => x.file === "refs/style.png"));
  assert.match(r.find(x => x.file === "refs/ana.png").role, /same face, scars/);
  assert.match(r.find(x => x.file === "settings/room.png").role, /palette and lighting/);
});

test("a starting picture gives its content, not its look", () => {
  const p = film();
  const s = p.shots[1];
  s.base = "prev";
  const base = refs(p, s).find(x => x.file === "keyframes/1.png");
  assert.match(base.role, /this frame's style/);
  assert.doesNotMatch(base.role, /drawing style/);
});

test("a moving styled clip uses the style's short line, in each model's place", () => {
  const p = film();
  assert.equal(motionLine(p, styled), OWN_LINE);
  assert.equal(motionLine(p, plain), MAIN_LINE);
  assert.ok(composeMotion(p, styled).prompt.startsWith(`${OWN_LINE} He looks up.`));
  assert.ok(
    composeMotion(p, { ...styled, tier: "standard", endFrame: "none" }).prompt.endsWith(`He looks up. ${OWN_LINE}`),
  );
  assert.doesNotMatch(composeMotion(p, styled).prompt, /main style line/);
  assert.ok(composeMotion(p, plain).prompt.startsWith(MAIN_LINE));
});

test("the plan check stops a style that isn't complete", () => {
  assert.ok(has(lint({ style: "nope" }), "error", /style "nope"/));
  assert.ok(
    has(lintPlan({ styles: { dream: { motion: "x" } }, shots: [] }), "error", /style "dream" has no image text/),
  );
  const long = "one two three four five six seven eight nine ten eleven twelve thirteen";
  assert.ok(
    has(lintPlan({ styles: { dream: { image: "x", motion: long } }, shots: [] }), "error", /style "dream".*12 words/),
  );
  const moving = lintPlan({
    motionStyle: "Short.",
    styles: { dream: { image: "x" } },
    shots: [
      { id: 1, label: "a", noChar: true, tier: "hero", dur: 3, style: "dream", motion: "Locked off. 0-1s: he stops." },
    ],
  });
  assert.ok(has(moving, "error", /has no motion line/));
});

test("a still styled shot needs no motion line, and a clean styled shot passes", () => {
  const list = lintPlan({
    motionStyle: "Short.",
    styles: { dream: { image: "x" } },
    shots: [{ id: 1, label: "a", noChar: true, tier: "still", dur: 2, loc: null, base: "new", style: "dream" }],
  });
  assert.ok(!list.some(x => x.level === "error"));
  assert.ok(!has(list, "warn", /main look/));
});

test("the plan check warns, and lets the film decide, when a picture may pull a styled shot back", () => {
  assert.ok(has(lint({ style: "dream", loc: "room" }), "warn", /setting.*main look/));
  assert.ok(has(lint({ style: "dream", base: "prev" }), "warn", /starts from a picture.*main look/));
  assert.ok(has(lint({ style: "dream", contRef: "prev" }), "warn", /continuity reference.*main look/));
  assert.ok(!lint({ style: "dream", loc: "room" }).some(x => x.level === "error" && /main look/.test(x.msg)));
});
