// Run with: npm test
// Darkroom makes any kind of film, so three layers stay apart: the engine names no look, the film plan holds the creative
// choices, and the model list holds each model's rules. These tests fail if a film's decision hardens into the engine.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { FAL } from "../server/config.js";
import { composeMotion } from "../server/prompts/compose.js";
import { lintPlan } from "../server/services/planlint.js";
import { applyPlan } from "../server/services/plans.js";
import { plan as clipPlan } from "../server/services/video.js";
import { normalize, mergeFromPage, carryOver, canCopyLook, emptyFrame } from "../server/services/projects.js";
import { modelKey, DEFAULT_ROUTES } from "../shared/clips.js";

const film = (over = {}) => normalize({ id: "t", title: "T", format: "9:16", locations: [], shots: [], ...over });
const shot = (over = {}) => ({
  id: 1,
  label: "a",
  tier: "acting",
  dur: 3,
  endFrame: "none",
  noChar: true,
  motion: "Locked off. He smiles until the clip ends.",
  frame: emptyFrame(),
  end: emptyFrame(),
  ...over,
});
const issues = plan => lintPlan({ motionStyle: "Short.", ...plan });
const has = (list, level, re) => list.some(x => x.level === level && re.test(x.msg));

// ---------- engine: no look, film or story in shared code ----------
const LOOK_WORDS =
  /halftone|linework|\bcel\b|3D render|\bCGI\b|hyper-?color|hand-painted|god rays?|impact frame|space station|shroud|dead end|six am|other world|granite waves/i;
const code = t => t.replace(/(^|\s)\/\/.*$/gm, "$1"); // comments may record where a rule came from
const walk = d =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test("the guard catches a look word planted in code, and ignores comments", () => {
  assert.match(code(`const style = "hand-painted forms";`), LOOK_WORDS);
  assert.doesNotMatch(code(`// came from a design review\nconst a = 1;`), LOOK_WORDS);
});

test("shared code and templates name no look, story or film", () => {
  const files = ["server", "shared", "web/js", "prompts/image", "prompts/video"]
    .flatMap(walk)
    .filter(f => /\.(js|ts|tsx|md)$/.test(f));
  assert.ok(files.length > 50);
  for (const f of files) assert.doesNotMatch(code(fs.readFileSync(f, "utf8")), LOOK_WORDS, f);
});

test("the prompt builder and the plan check name no model", () => {
  for (const f of ["server/prompts/compose.ts", "server/services/planlint.ts"])
    assert.doesNotMatch(code(fs.readFileSync(f, "utf8")), /kling|seedance/i, f);
});

// ---------- film: new films start blank, and copying is a choice ----------
test("a new film copies nothing from the film you were on", () => {
  assert.doesNotMatch(fs.readFileSync("web/js/newfilm.ts", "utf8"), /carryFrom/);
});

test("copying a look brings the style and character from the chosen film", () => {
  const p = film(),
    src = film({ id: "s", style: "Bible", motionStyle: "Line", budget: 9, character: { name: "Ana", desc: "Tall" } });
  carryOver(p, src);
  assert.equal(p.style, "Bible");
  assert.equal(p.motionStyle, "Line");
  assert.equal(p.character.name, "Ana");
  assert.equal(p.carriedFrom, "s");
});

test("copying a look is refused once the film has a sheet or pictures", () => {
  assert.equal(canCopyLook(film()), true);
  assert.equal(canCopyLook(film({ character: { sheet: "refs/a.png" } })), false);
  assert.equal(canCopyLook(film({ cast: [{ id: "b", sheet: "refs/b.png" }] })), false);
  assert.equal(canCopyLook(film({ shots: [{ id: 1, frame: { file: "keyframes/1.png" } }] })), false);
  assert.equal(canCopyLook(film({ style: "Already set" })), false);
});

// ---------- film: choosing models ----------
test("with no choice from the film, every shot keeps today's model", () => {
  assert.deepEqual(DEFAULT_ROUTES, {
    standard: "fast",
    standardEnd: "endframe",
    hero: "hero",
    acting: "acting",
    camera: "camera",
    move: "move",
    reveal: "reveal",
  });
  assert.equal(modelKey({ tier: "hero", endFrame: "none" }), "hero");
  assert.equal(modelKey({ tier: "standard", endFrame: "own" }), "endframe");
});

test("a film can send a tier to another model, and price and prompt follow", () => {
  const routes = { acting: "hero", standard: "acting" };
  assert.equal(modelKey({ tier: "acting", endFrame: "none" }, routes), "hero");
  assert.equal(modelKey({ tier: "standard", endFrame: "none" }, routes), "acting");
  assert.equal(modelKey({ tier: "standard", endFrame: "own" }, routes), "endframe");
  assert.equal(clipPlan({ tier: "acting", dur: 3 }, routes).cost, 0.336);
  assert.equal(clipPlan({ tier: "acting", dur: 3 }).cost, 0.471);
  const p = film({ motionStyle: "Line.", models: routes });
  assert.doesNotMatch(composeMotion(p, shot()).prompt, /Silent clip/);
  assert.match(composeMotion(film({ motionStyle: "Line." }), shot()).prompt, /Silent clip/);
});

test("a film's model choices load, survive the page's save, and clear when left out", () => {
  const p = film();
  applyPlan(p, { version: "v1", models: { acting: "hero" }, shots: [{ id: 1, label: "a" }] });
  assert.deepEqual(normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p)))).models, { acting: "hero" });
  applyPlan(p, { version: "v2", shots: [{ id: 1, label: "a" }] });
  assert.equal(p.models, undefined);
});

test("the plan check stops routes that can't work", () => {
  assert.ok(has(issues({ models: { acting: "nope" }, shots: [] }), "error", /model "nope"/));
  assert.ok(has(issues({ models: { closeup: "hero" }, shots: [] }), "error", /tier "closeup"/));
  assert.ok(
    has(
      issues({ models: { standardEnd: "fast" }, shots: [shot({ tier: "standard", endFrame: "own" })] }),
      "error",
      /can't take a last frame/,
    ),
  );
  assert.ok(
    !issues({ models: { acting: "hero" }, shots: [shot()] }).some(
      x => x.level === "error" && /model|last frame/.test(x.msg),
    ),
  );
});

// ---------- model list: each model carries its own rules ----------
test("every model states its limits and what it's weak at", () => {
  for (const [key, m] of Object.entries(FAL.models)) {
    assert.ok(m.maxWords > 0, key);
    assert.ok(Array.isArray(m.weakAt), key);
    assert.ok(Array.isArray(m.strongAt), key);
    assert.ok(m.hint, key);
  }
});

test("the plan check's limits and warnings follow the model a shot really uses", () => {
  const long = `Locked off. ${"word ".repeat(70)}until it ends.`;
  assert.ok(has(issues({ shots: [shot({ tier: "standard", motion: long })] }), "error", /over 50 words/));
  assert.ok(
    !has(
      issues({ models: { standard: "hero" }, shots: [shot({ tier: "standard", motion: long })] }),
      "error",
      /over 50 words/,
    ),
  );
  assert.ok(!has(issues({ shots: [shot()] }), "warn", /weak at faces/));
  assert.ok(
    has(issues({ models: { acting: "hero" }, shots: [shot()] }), "warn", /Kling 3 Pro is weak at faces; try: Kling 4/),
  );
});

test("res follows the model, not the tier", () => {
  assert.ok(has(issues({ shots: [shot({ tier: "hero", res: "1080p" })] }), "error", /takes no res/));
  assert.ok(
    !has(
      issues({ models: { hero: "acting" }, shots: [shot({ tier: "hero", res: "1080p" })] }),
      "error",
      /takes no res/,
    ),
  );
  assert.ok(has(issues({ shots: [shot({ res: "4k" })] }), "error", /res "4k"/));
});
