// Run with: npm test
// Returning characters and waiting frames: a character back in a set builds on where they already
// were, a frame can reference any earlier shot's picture, and a frame that depends on an unapproved picture waits.
import { film, shot as liveShot } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { dependsOn, missedReturn, setRoot, waitingOn } from "../shared/continuity.js";
import { contRef, locWaitingText, waitingText } from "../shared/frames.js";
import { refPlan, STATE_ROLE } from "../server/prompts/compose.js";
import { lintPlan } from "../server/services/planlint.js";
import { emptyClip, emptyFrame, loadProject, normalize } from "../server/services/projects.js";
import * as images from "../server/services/images.js";

const pic = (file, status = "approved") => ({ ...emptyFrame(), file, status, promptUsed: "" });
const SETS = [
  { id: "hall", name: "Hall", set: null },
  { id: "hall-low", name: "Hall: low", set: "hall" },
  { id: "hall-low-close", name: "Hall: low, closer", set: "hall-low" },
  { id: "yard", name: "Yard", set: null },
];

// ---------- what a frame depends on ----------
test("a frame depends on its base picture and its continuity reference, never on itself", () => {
  const shots = [
    { id: 1 },
    { id: 2, base: "prev" },
    { id: 3, base: "prevEnd" },
    { id: 4, base: "shot:1", contRef: "shot:1" },
    { id: 5, base: "shotEnd:5", contRef: "shot:2" },
    { id: 6, reuse: "previous" },
  ];
  assert.deepEqual(dependsOn(shots, 0), []);
  assert.deepEqual(dependsOn(shots, 1), [{ id: "1", end: false }]);
  assert.deepEqual(dependsOn(shots, 2), [{ id: "2", end: true }]);
  assert.deepEqual(dependsOn(shots, 3), [{ id: "1", end: false }], "the same picture counts once");
  assert.deepEqual(dependsOn(shots, 4), [{ id: "2", end: false }], "its own last frame isn't another shot");
  assert.deepEqual(dependsOn(shots, 5), [{ id: "5", end: false }], "old reuse hints count as their base");
});

test("an angle belongs to its main location's set, however deep", () => {
  assert.equal(setRoot(SETS, "hall-low-close"), "hall");
  assert.equal(setRoot(SETS, "yard"), "yard");
  assert.equal(setRoot(SETS, null), null);
  assert.equal(
    setRoot(
      [
        { id: "a", set: "b" },
        { id: "b", set: "a" },
      ],
      "a",
    ),
    "b",
    "a loop doesn't hang",
  );
});

// ---------- returning characters ----------
test("a character back in a set must build on or reference an earlier appearance there", () => {
  const shots = [
    { id: 8, loc: "hall", chars: ["main", "emperor"] },
    { id: 9, loc: "yard" },
    { id: 10, loc: "hall-low", chars: ["emperor"] },
    { id: 13, loc: "hall-low-close", base: "loc" },
  ];
  const miss = missedReturn(shots, 3, SETS, "main");
  assert.equal(miss.shot.id, 8, "the lead was last in the hall in shot 8");
  assert.deepEqual(miss.chars, ["main"]);
  assert.equal(missedReturn(shots, 2, SETS, "main").shot.id, 8, "the emperor too");
  assert.equal(missedReturn(shots, 1, SETS, "main"), null, "a new set");
  assert.equal(missedReturn(shots, 0, SETS, "main"), null, "a first appearance");
});

test("the returning-character rule only looks within the same scene", () => {
  const shots = [
    { id: 8, loc: "hall", chars: ["main"], scene: "arrival" },
    { id: 9, loc: "hall-low", chars: ["main"], scene: "arrival" },
    { id: 10, loc: "hall-low", chars: ["main"], scene: "goodbye" },
  ];
  assert.equal(missedReturn(shots, 1, SETS, "main").shot.id, 8, "same location, same scene: still an earlier return");
  assert.equal(missedReturn(shots, 2, SETS, "main"), null, "same location, a different scene: not the same return");
});

test("a shot with no scene is checked against the whole film, as before", () => {
  const noScene = [
    { id: 8, loc: "hall", chars: ["main"], scene: "arrival" },
    { id: 13, loc: "hall-low", chars: ["main"] }, // the shot being checked has no scene
  ];
  assert.equal(missedReturn(noScene, 1, SETS, "main").shot.id, 8, "no scene on this shot: today's behavior");
  const olderFilm = [
    { id: 8, loc: "hall", chars: ["main"] },
    { id: 13, loc: "hall-low", chars: ["main"] },
  ];
  assert.equal(missedReturn(olderFilm, 1, SETS, "main").shot.id, 8, "a film with no scene field at all is unaffected");
});

test("referencing or building on any earlier appearance in the set satisfies it", () => {
  const at = extra => [
    { id: 8, loc: "hall" },
    { id: 9, loc: "hall-low" },
    { id: 13, loc: "hall-low", ...extra },
  ];
  assert.equal(missedReturn(at({ contRef: "shot:8" }), 2, SETS, "main"), null);
  assert.equal(missedReturn(at({ base: "shot:8" }), 2, SETS, "main"), null);
  assert.equal(missedReturn(at({ base: "prev" }), 2, SETS, "main"), null);
  assert.equal(missedReturn(at({ contRef: "prev" }), 2, SETS, "main"), null);
  assert.equal(missedReturn(at({ base: "loc" }), 2, SETS, "main").shot.id, 9, "the latest appearance is named");
});

test("inserts, empty shots, other characters and loose face close-ups are exempt", () => {
  const after = extra => [
    { id: 8, loc: "hall", chars: ["main"] },
    { id: 13, loc: "hall-low", ...extra },
  ];
  assert.equal(missedReturn(after({ insert: true }), 1, SETS, "main"), null);
  assert.equal(missedReturn(after({ noChar: true }), 1, SETS, "main"), null);
  assert.equal(missedReturn(after({ chars: ["emperor"] }), 1, SETS, "main"), null);
  const face = [
    { id: 8, loc: "hall" },
    { id: 13, loc: null, prompt: "Close-up of his face, eyes wet." },
  ];
  assert.equal(missedReturn(face, 1, SETS, "main"), null);
});

test("the plan check names the shot to build on by its number and name, and spares approved frames", () => {
  const plan = {
    characterName: "Ren",
    locations: SETS,
    shots: [
      { id: 8, label: "He kneels", loc: "hall", tier: "still", dur: 2 },
      { id: 13, label: "Then say it", loc: "hall-low", base: "loc", tier: "still", dur: 2 },
    ],
  };
  const err = lintPlan(plan).find(x => /already in/.test(x.msg));
  assert.equal(err.level, "error");
  assert.match(err.msg, /^Ren already in Hall: low in shot 1 "He kneels": build on its frame \(base shot:8\)/);
  assert.match(err.msg, /contRef shot:8/);
  // An approved picture, unchanged, stands: no error asking for it to be redone.
  const project = normalize({
    locations: SETS.map(l => ({ ...l, still: pic(`settings/${l.id}.png`) })),
    shots: plan.shots.map(s => ({ ...s, prompt: "", frame: pic(`keyframes/${s.id}.png`), clip: emptyClip() })),
  });
  assert.ok(!lintPlan(plan, project).some(x => /already in/.test(x.msg)));
});

test("the plan check only raises the returning-character error within the same scene", () => {
  const plan = {
    characterName: "Ren",
    locations: SETS,
    shots: [
      { id: 8, label: "He kneels", loc: "hall", scene: "arrival", tier: "still", dur: 2 },
      { id: 13, label: "Then say it", loc: "hall-low", scene: "arrival", base: "loc", tier: "still", dur: 2 },
    ],
  };
  assert.ok(
    lintPlan(plan).some(x => /already in/.test(x.msg)),
    "same scene: still an error",
  );
  plan.shots[1].scene = "goodbye";
  assert.ok(!lintPlan(plan).some(x => /already in/.test(x.msg)), "a different scene: no error");
});

// ---------- contRef "shot:<id>" ----------
function returning(source = {}) {
  return normalize({
    character: { sheet: "refs/ren.png" },
    locations: [
      { id: "hall", name: "Hall", prompt: "A hall.", still: pic("settings/hall.png") },
      { id: "hall-low", name: "Hall: low", set: "hall", prompt: "Low.", still: pic("settings/hall-low.png") },
    ],
    shots: [
      { id: 8, label: "He kneels", loc: "hall", prompt: "Wide.", frame: pic("keyframes/8.png"), ...source },
      { id: 9, label: "Away", loc: null, noChar: true, prompt: "Sky.", frame: pic("keyframes/9.png") },
      {
        id: 13,
        label: "Then say it",
        loc: "hall-low",
        base: "loc",
        contRef: "shot:8",
        prompt: "Low angle.",
        frame: emptyFrame(),
      },
    ],
  });
}

test("contRef shot:N sends that shot's best picture as a state reference", () => {
  let p = returning();
  assert.deepEqual(contRef(p, p.shots[2]), { file: "keyframes/8.png", kind: "first", label: "frame 1's picture" });
  const ref = refPlan(p, "kf", p.shots[2]).find(r => r.file === "keyframes/8.png");
  assert.ok(ref, "it goes with the prompt");
  assert.match(ref.role, /STATE reference/);
  assert.equal(STATE_ROLE.includes("Do NOT copy its camera"), true);
  // A clip's real last frame beats the drawn pictures.
  p = returning({
    clip: { ...emptyClip(), file: "clips/8.mp4", lastFrame: { file: "keyframes/8-last.jpg", from: "clips/8.mp4" } },
  });
  assert.equal(contRef(p, p.shots[2]).file, "keyframes/8-last.jpg");
});

test("contRef shot:N isn't sent twice when the base already is that picture", () => {
  const p = returning();
  p.shots[2].base = "shot:8";
  assert.equal(refPlan(p, "kf", p.shots[2]).filter(r => r.file === "keyframes/8.png").length, 1);
});

// ---------- waiting ----------
test("a frame waits while a picture it builds on or references isn't approved", () => {
  const p = returning({ frame: pic("keyframes/8.png", "review") });
  assert.equal(waitingOn(p, p.shots[2]).shot.id, 8);
  assert.equal(waitingText(p, p.shots[2]), "Waiting on shot 1");
  p.shots[2].contRef = "none";
  p.shots[2].base = "prev";
  assert.equal(waitingText(p, p.shots[2]), "", "shot 9 is approved");
  p.shots[2].base = "copyPrev";
  p.shots[1].frame.status = "review";
  assert.equal(waitingText(p, p.shots[2]), "", "a copy never waits: it stays linked");
  p.shots[2].base = "shotEnd:8";
  p.shots[0].end = pic("keyframes/8-end.png", "review");
  assert.equal(waitingText(p, p.shots[2]), "Waiting on shot 1's last frame");
});

test("an angle waits while its main setting's picture isn't approved", () => {
  const p = returning();
  const [hall, hallLow] = p.locations;
  hall.still.status = "review";
  assert.equal(locWaitingText(p, hallLow), 'Waiting on "Hall"');
  hall.still.status = "approved";
  assert.equal(locWaitingText(p, hallLow), "");
  assert.equal(locWaitingText(p, hall), "", "a main setting never waits on itself");
});

test("Darkroom won't make a waiting location, and makes it once its main setting is approved", async () => {
  const unmade = hallStatus => {
    const p = returning();
    p.locations[0].still.status = hallStatus;
    p.locations[1].still = emptyFrame();
    return p;
  };
  const files = ["settings/hall.png"];
  const id = await film(unmade("review"), files);
  await assert.rejects(
    () => images.generate(id, "loc", "hall-low"),
    e => e.status === 409 && /^Waiting on "Hall": approve its picture first/.test(e.message),
  );
  assert.equal((await loadProject(id)).locations.find(l => l.id === "hall-low").still.status, "empty");
  const ok = await film(unmade("approved"), files);
  await images.generate(ok, "loc", "hall-low");
  assert.equal((await loadProject(ok)).locations.find(l => l.id === "hall-low").still.status, "review");
});

test("Darkroom won't make a waiting frame, and makes it once the picture is approved", async () => {
  const files = ["settings/hall.png", "settings/hall-low.png", "keyframes/8.png", "keyframes/9.png", "refs/ren.png"];
  const p = returning({ frame: pic("keyframes/8.png", "review") });
  const id = await film(p, files);
  await assert.rejects(
    () => images.generate(id, "kf", 13),
    e => e.status === 409 && /^Waiting on shot 1: approve its picture first/.test(e.message),
  );
  assert.equal((await liveShot(id, 13)).frame.status, "empty", "nothing was made or charged");
  const ok = await film(returning(), files);
  await images.generate(ok, "kf", 13);
  assert.equal((await liveShot(ok, 13)).frame.status, "review");
  assert.equal((await liveShot(ok, 13)).frame.contUsed, "keyframes/8.png");
});

test("contRef must name an earlier shot", () => {
  const plan = {
    shots: [
      { id: 1, label: "A", tier: "still", dur: 2, contRef: "shot:2" },
      { id: 2, label: "B", tier: "still", dur: 2, contRef: "earlier" },
      { id: 3, label: "C", tier: "still", dur: 2, contRef: "shot:1" },
    ],
  };
  const errs = lintPlan(plan).filter(x => /contRef/.test(x.msg));
  assert.deepEqual(
    errs.map(x => x.msg),
    [
      'contRef "shot:2" doesn\'t name an earlier shot',
      'contRef "earlier" isn\'t one Darkroom has: use "prev" or "shot:<id>"',
    ],
  );
});
