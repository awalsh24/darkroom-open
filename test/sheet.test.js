// Run with: npm test
// A character sheet is one more kind of picture on the same path as settings and frames, so every film gets its own look
// on it automatically. The layout is shared; who the character is comes from the plan.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { composeImage, refPlan } from "../server/prompts/compose.js";
import { lintPlan } from "../server/services/planlint.js";
import { applyPlan } from "../server/services/plans.js";
import { normalize, mergeFromPage, emptyFrame, findTarget } from "../server/services/projects.js";
import { charById } from "../shared/cast.js";

const done = file => ({ ...emptyFrame(), file, status: "approved" });
const film = (over = {}) =>
  normalize({
    id: "t",
    title: "T",
    format: "16:9",
    style: "THIS FILM'S BIBLE.",
    character: { name: "Hank", sheetPrompt: "Hank, tall and lean.", sheetRefs: ["look-two", "look-face"] },
    cast: [
      { id: "being", name: "Being", sheetPrompt: "OWN LAYOUT TEXT.", sheetLayout: "own" },
      { id: "plain", sheetPrompt: "A plain man." },
    ],
    locations: [
      { id: "look-face", name: "Face", anchor: true, still: done("look/face.png") },
      { id: "look-two", name: "Two", anchor: true, still: done("look/two.png") },
      { id: "room", name: "Room", still: emptyFrame() },
    ],
    shots: [],
    ...over,
  });
const sheet = (p, id) => composeImage(p, "sheet", charById(p, id));

test("a sheet's prompt has the shared layout, the character, the film's whole style bible and the format", () => {
  const { prompt } = sheet(film(), "main");
  assert.match(prompt, /four large full-body turnaround views/);
  assert.match(prompt, /six large face close-ups/);
  assert.match(prompt, /silhouette/);
  assert.match(prompt, /Hank, tall and lean\./);
  assert.match(prompt, /Style bible, follow exactly: THIS FILM'S BIBLE\./);
  assert.match(prompt, /Format: 16:9/);
});

test("once a style reference exists, a sheet attaches it too (December: it used to attach to no sheet at all)", () => {
  const p = film({ styleRef: "refs/style.png", styleLimits: "No mouths move." });
  const { prompt, refs } = sheet(p, "main");
  assert.ok(refs.some(r => r.file === "refs/style.png"));
  assert.match(
    prompt,
    /the style reference\. Match its rendering, textures, materials, light and color grading exactly, but not its subject, layout, camera or composition/,
  );
  assert.match(prompt, /What the picture can't show, follow exactly: No mouths move\./);
  assert.doesNotMatch(prompt, /Style bible, follow exactly/);
  // A sheet already attaching the same file some other way (sheetRefs) is never attached twice.
  const dup = film({ character: { name: "Hank", sheetPrompt: "Hank.", sheetRefs: ["file:refs/style.png"] } });
  dup.styleRef = "refs/style.png";
  assert.equal(sheet(dup, "main").refs.filter(r => r.file === "refs/style.png").length, 1);
});

test("a sheet is always 16:9, even in a vertical film", () => {
  const { prompt } = sheet(film({ format: "9:16" }), "main");
  assert.match(prompt, /Format: 16:9 widescreen landscape frame\./);
  assert.doesNotMatch(prompt, /9:16/);
});

test("a sheet's background and colors can't drift to the film's palette", () => {
  const { prompt } = sheet(film(), "main");
  assert.match(prompt, /flat, plain light-grey background behind everything, color #c4c4c4/);
  assert.match(prompt, /not its scenes, light direction, depth layers or color palette/);
  assert.match(prompt, /colors come only from the words above and the attached picture/);
});

test("two films get the same layout and their own look", () => {
  const a = sheet(film(), "main").prompt,
    b = sheet(film({ style: "ANOTHER BIBLE." }), "main").prompt;
  assert.match(b, /ANOTHER BIBLE/);
  assert.doesNotMatch(b, /THIS FILM'S BIBLE/);
  assert.equal(a.replace("THIS FILM'S BIBLE.", ""), b.replace("ANOTHER BIBLE.", ""));
});

test("a sheet attaches the pictures its plan names, in order, through the usual attach list", () => {
  const p = film(),
    c = sheet(p, "main");
  assert.deepEqual(
    c.refs.map(r => r.file),
    ["look/two.png", "look/face.png"],
  );
  assert.match(c.prompt, /^Reference images, in the order attached/);
  assert.deepEqual(refPlan(p, "sheet", charById(p, "plain")), []);
});

test("a named picture that doesn't exist yet attaches nothing", () => {
  const p = film({ character: { sheetPrompt: "x", sheetRefs: ["room"] } });
  assert.deepEqual(sheet(p, "main").refs, []);
});

test("a character with its own layout keeps it and still gets the film's look", () => {
  const { prompt } = sheet(film(), "being");
  assert.match(prompt, /OWN LAYOUT TEXT\./);
  assert.doesNotMatch(prompt, /turnaround views/);
  assert.match(prompt, /THIS FILM'S BIBLE/);
  assert.match(prompt, /Format: 16:9/);
});

test("the Copy prompt path finds a character like any other picture", () => {
  const p = film();
  assert.equal(findTarget(p, "sheet", "main").item.name, "Hank");
  assert.equal(findTarget(p, "sheet", "being").item.name, "Being");
  assert.throws(() => findTarget(p, "sheet", "nobody"), /No such character/);
});

const DESIGN = { silhouette: "s", color: "#123456", asymmetry: "a", mark: "m", contrast: "c", prop: "p" };
const plan = over => ({
  motionStyle: "Short.",
  design: DESIGN,
  shots: [{ id: 1, label: "a", tier: "still", dur: 2, beat: "x" }],
  ...over,
});
const errs = p =>
  lintPlan(p)
    .filter(x => x.level === "error")
    .map(x => x.msg)
    .join(" | ");

test("the template covers the views, so only an own layout is checked for them", () => {
  assert.doesNotMatch(errs(plan({ sheetPrompt: "Hank, tall and lean." })), /view/);
  assert.match(errs(plan({ sheetPrompt: "Hank, tall and lean.", sheetLayout: "own" })), /no front view/);
});

test("a sheet can't name a picture that isn't in the film", () => {
  assert.match(errs(plan({ sheetPrompt: "x", sheetRefs: ["nope"] })), /sheetRefs "nope"/);
  assert.doesNotMatch(
    errs(
      plan({
        sheetPrompt: "x",
        sheetRefs: ["look"],
        locations: [{ id: "look", name: "L", anchor: true, prompt: "Camera at 2 meters, level, a door on the left." }],
      }),
    ),
    /sheetRefs/,
  );
});

test("sheet choices load and survive the page's save, for the lead and the cast", () => {
  const p = normalize({ id: "t", title: "T", locations: [], shots: [] });
  applyPlan(p, {
    version: "v1",
    sheetPrompt: "x",
    sheetRefs: ["a"],
    cast: [{ id: "b", sheetPrompt: "y", sheetRefs: ["c"], sheetLayout: "own" }],
    shots: [{ id: 1, label: "a" }],
  });
  const saved = normalize(mergeFromPage(p, JSON.parse(JSON.stringify(p))));
  assert.deepEqual(saved.character.sheetRefs, ["a"]);
  assert.deepEqual(saved.cast[0].sheetRefs, ["c"]);
  assert.equal(saved.cast[0].sheetLayout, "own");
});

// A sheet can attach another character's finished sheet (the clones are unpainted copies of the same character), and each
// attached picture can say what it's for (an armor reference is not the character).
test("a sheet can attach another character's finished sheet, and a picture can say what it's for", () => {
  const p = film({
    character: { name: "Ren", sheet: "refs/ren.png", sheetPrompt: "Ren." },
    cast: [
      {
        id: "clone",
        name: "Clone",
        sheetPrompt: "A clone.",
        sheetRefs: [
          { id: "sheet:main", role: "the same man, unpainted" },
          { id: "look-two", role: "armor shape only" },
          "look-face",
        ],
      },
    ],
  });
  const refs = refPlan(p, "sheet", charById(p, "clone"));
  assert.deepEqual(
    refs.map(r => r.file),
    ["refs/ren.png", "look/two.png", "look/face.png"],
  );
  assert.equal(refs[0].role, "the same man, unpainted");
  assert.equal(refs[1].role, "armor shape only");
  assert.match(refs[2].role, /a picture of this character/);
});

test("a sheet named before it's made attaches nothing yet", () => {
  const p = film({ cast: [{ id: "clone", sheetPrompt: "A clone.", sheetRefs: ["sheet:main"] }] });
  assert.deepEqual(refPlan(p, "sheet", charById(p, "clone")), []);
});

test("the plan check knows a character's sheet from a picture that isn't there", () => {
  const cast = refs => [{ id: "clone", name: "C", sheetPrompt: "x", design: DESIGN, sheetRefs: refs }];
  const shots = [{ id: 1, label: "a", tier: "still", dur: 2, beat: "x", chars: ["main", "clone"] }];
  assert.doesNotMatch(errs(plan({ sheetPrompt: "x", cast: cast(["sheet:main"]), shots })), /sheetRefs/);
  assert.doesNotMatch(
    errs(plan({ sheetPrompt: "x", cast: cast([{ id: "sheet:main", role: "r" }]), shots })),
    /sheetRefs/,
  );
  assert.match(errs(plan({ sheetPrompt: "x", cast: cast(["sheet:nobody"]), shots })), /sheetRefs "sheet:nobody"/);
});

// Gemini knows only the words and the attached pictures. A sheet prompt that leans on another character
// ("built exactly like another character") must attach that character's sheet, or it has to be found and attached by hand.
test("a sheet prompt that names another character must attach that character's sheet", () => {
  const cast = refs => [
    { id: "clone", name: "Clone", sheetPrompt: "Built exactly like Ren.", design: DESIGN, sheetRefs: refs },
  ];
  const shots = [{ id: 1, label: "a", tier: "still", dur: 2, beat: "x", chars: ["main", "clone"] }];
  const base = { sheetPrompt: "Ren.", characterName: "Ren", shots };
  assert.match(errs(plan({ ...base, cast: cast([]) })), /names Ren, but Ren's sheet isn't attached/);
  assert.doesNotMatch(errs(plan({ ...base, cast: cast(["sheet:main"]) })), /isn't attached/);
});

test("a plan can remove a character no shot shows, never one a shot still shows", async () => {
  const p = normalize({
    id: "t",
    title: "T",
    cast: [
      { id: "old", name: "Old" },
      { id: "kept", name: "Kept" },
    ],
    shots: [],
  });
  applyPlan(p, { version: "v2", removeCast: ["old"], shots: [{ id: 1, label: "a" }] });
  assert.deepEqual(
    p.cast.map(c => c.id),
    ["kept"],
  );
  const used = [{ id: 1, label: "a", tier: "still", dur: 2, beat: "x", chars: ["old"] }];
  assert.match(errs(plan({ sheetPrompt: "x", removeCast: ["old"], cast: [], shots: used })), /removeCast "old"/);
});
