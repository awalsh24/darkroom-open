// Run with: npm test
// A touch-up card improves the picture already on it: Copy prompt gives a short instruction and that picture, with
// none of the film's style rules, which can fight the change.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { composeImage, composeEndFrame, refPlan } from "../server/prompts/compose.js";
import { lintPlan } from "../server/services/planlint.js";
import { applyPlan } from "../server/services/plans.js";
import { normalize, mergeFromPage, emptyFrame } from "../server/services/projects.js";

const card = (over = {}) => ({
  id: "a",
  name: "A",
  prompt: "Improve the quality of this image.",
  touchUp: true,
  still: { ...emptyFrame(), file: "settings/a.jpg", status: "approved" },
  ...over,
});
const film = over =>
  normalize({ id: "t", title: "T", format: "16:9", style: "THE FILM'S BIBLE.", locations: [card(over)], shots: [] });
const made = (p = film()) => composeImage(p, "loc", p.locations[0]);

test("the copied prompt is the instruction and the format, nothing else", () => {
  assert.equal(made().prompt, "Improve the quality of this image.\n\nFormat: 16:9 widescreen landscape frame.");
});

test("it attaches the card's own current picture", () => {
  const p = film();
  assert.deepEqual(
    refPlan(p, "loc", p.locations[0]).map(r => r.file),
    ["settings/a.jpg"],
  );
});

test("a card with no picture yet attaches nothing", () => {
  const p = film({ still: emptyFrame() });
  assert.deepEqual(refPlan(p, "loc", p.locations[0]), []);
});

test("an ordinary card still gets the film's style rules", () => {
  assert.match(made(film({ touchUp: false })).prompt, /THE FILM'S BIBLE/);
});

test("the plan check doesn't ask a touch-up for camera details", () => {
  const list = lintPlan({
    motionStyle: "x",
    locations: [{ id: "a", name: "A", prompt: "Improve the quality of this image.", touchUp: true }],
    shots: [{ id: 1, label: "a", tier: "still", dur: 2, beat: "x", noChar: true }],
  });
  assert.ok(!list.some(x => x.level === "error"), JSON.stringify(list));
});

test("touchUp loads from a plan and survives the page's save", () => {
  const p = normalize({ id: "t", title: "T", locations: [], shots: [] });
  applyPlan(p, {
    version: "v1",
    locations: [{ id: "a", name: "A", prompt: "x", touchUp: true }],
    shots: [{ id: 1, label: "a" }],
  });
  const saved = normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p))));
  assert.equal(saved.locations[0].touchUp, true);
});

const shotFilm = () =>
  normalize({
    id: "t",
    title: "T",
    format: "16:9",
    style: "THE FILM'S BIBLE.",
    character: { name: "H", sheet: "refs/h.jpg" },
    locations: [card({ id: "room", touchUp: false })],
    shots: [
      {
        id: 1,
        label: "s",
        base: "loc",
        loc: "room",
        touchUp: true,
        chars: ["main"],
        prompt: "Add him on the left. Keep the rest the same.",
      },
    ],
  });

test("a touch-up frame is only its instruction, and still attaches the picture it edits first", () => {
  const p = shotFilm(),
    c = composeImage(p, "kf", p.shots[0]);
  assert.equal(c.prompt, "Add him on the left. Keep the rest the same.\n\nFormat: 16:9 widescreen landscape frame.");
  assert.equal(c.refs[0].file, "settings/a.jpg");
  assert.equal(c.refs[1].file, "refs/h.jpg");
});

test("the plan check doesn't ask a touch-up frame for camera details or a Compared line", () => {
  const list = lintPlan({
    motionStyle: "x",
    locations: [{ id: "room", name: "R", prompt: "x", touchUp: true }],
    shots: [
      {
        id: 1,
        label: "s",
        beat: "x",
        tier: "still",
        dur: 2,
        base: "loc",
        loc: "room",
        noChar: true,
        touchUp: true,
        prompt: "Make the sky darker.",
      },
    ],
  });
  assert.ok(!list.some(x => x.level === "error"), JSON.stringify(list));
});

test("a touch-up frame survives the page's save", () => {
  const p = normalize({ id: "t", title: "T", locations: [], shots: [] });
  applyPlan(p, { version: "v1", shots: [{ id: 1, label: "a", touchUp: true }] });
  assert.equal(normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p)))).shots[0].touchUp, true);
});

test("a touch-up frame with its own pictures attaches only those, in order", () => {
  const p = normalize({
    id: "t",
    title: "T",
    format: "16:9",
    character: { name: "H", sheet: "refs/h.jpg" },
    locations: [card({ id: "room", touchUp: false })],
    shots: [
      {
        id: 1,
        label: "s",
        loc: "room",
        touchUp: true,
        chars: ["main"],
        prompt: "Swap the cards.",
        refs: [
          { file: "a.jpg", caption: "the picture to edit" },
          { file: "b.jpg", caption: "the cards to copy" },
        ],
      },
    ],
  });
  const c = composeImage(p, "kf", p.shots[0]);
  assert.deepEqual(
    c.refs.map(r => r.file),
    ["a.jpg", "b.jpg"],
  );
  assert.deepEqual(
    c.refs.map(r => r.label),
    ["the picture to edit", "the cards to copy"],
  );
  assert.equal(c.prompt, "Swap the cards.\n\nFormat: 16:9 widescreen landscape frame.");
});

test("a touch-up frame's last frame is its short instruction and its own picture", () => {
  const p = normalize({
    id: "t",
    title: "T",
    format: "16:9",
    style: "THE FILM'S BIBLE.",
    character: { name: "H", sheet: "refs/h.jpg" },
    locations: [],
    shots: [
      {
        id: 1,
        label: "s",
        touchUp: true,
        endFrame: "own",
        endPrompt: "Close his mouth.",
        frame: { ...emptyFrame(), file: "keyframes/a.jpg", status: "approved" },
      },
    ],
  });
  const c = composeEndFrame(p, p.shots[0]);
  assert.equal(c.prompt, "Close his mouth.\n\nFormat: 16:9 widescreen landscape frame.");
  assert.deepEqual(
    c.refs.map(r => r.file),
    ["keyframes/a.jpg"],
  );
});
