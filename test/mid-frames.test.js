// Middle keyframes: a shot's chain can hold up to 3 extra frames between its start and its last frame.
// Run with: npm test
import { film as filmProject, shot as loadShot } from "./support/sandbox.js";
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { FAL } from "../server/config.js";
import { composeMotion } from "../server/prompts/compose.js";
import { buildInput } from "../server/services/video.js";
import * as images from "../server/services/images.js";
import {
  normalize,
  emptyFrame,
  mergeFromPage,
  deleteMidFrame,
  deleteEndFrame,
  duplicateShot,
  deleteShotForReal,
  restoreShot,
  useFollowingFrameAsLastFrame,
} from "../server/services/projects.js";
import { applyPlan } from "../server/services/plans.js";
import { lintPlan } from "../server/services/planlint.js";
import {
  MAX_MID_FRAMES,
  isMidKind,
  midIndexOf,
  hasMidFrames,
  linkedMid,
  midPredecessor,
  routeNeedsMiddleFrames,
} from "../shared/clips.js";

const approvedFrame = file => ({ ...emptyFrame(), file, status: "approved" });
const film = (over = {}) => ({ motionStyle: "Style.", shots: [], locations: [], ...over });
const shot = (over = {}) => ({
  id: 1,
  label: "a",
  tier: "acting",
  dur: 6,
  endFrame: "none",
  motion: "She crosses the room.",
  frame: approvedFrame("keyframes/1.png"),
  end: emptyFrame(),
  mid: [],
  ...over,
});

test("Kling 4's model entry carries its middle-frame capability", () => {
  assert.equal(FAL.models.acting.middleParam, "middle_image_urls");
  assert.equal(FAL.models.acting.maxMiddle, 8);
  assert.equal(FAL.models.acting.id, "kling/v4/image-to-video");
  assert.equal(FAL.models.fast.middleParam, null);
  assert.equal(FAL.models.fast.maxMiddle, 0);
  assert.equal(FAL.models.hero.middleParam, null);
  assert.equal(FAL.models.endframe.middleParam, null);
});

test("MAX_MID_FRAMES is 3, Darkroom's own ceiling, not the model's", () => {
  assert.equal(MAX_MID_FRAMES, 3);
  assert.ok(MAX_MID_FRAMES < FAL.models.acting.maxMiddle);
});

test("isMidKind/midIndexOf name the three middle-frame kinds", () => {
  assert.equal(isMidKind("mid0"), true);
  assert.equal(isMidKind("mid2"), true);
  assert.equal(isMidKind("end"), false);
  assert.equal(isMidKind("kf"), false);
  assert.equal(midIndexOf("mid0"), 0);
  assert.equal(midIndexOf("mid2"), 2);
});

test("hasMidFrames and linkedMid read the chain", () => {
  assert.equal(hasMidFrames(shot()), false);
  const s = shot({
    mid: [
      approvedFrame("keyframes/m0.png"),
      { ...approvedFrame("keyframes/m1.png"), chainLinked: false },
      approvedFrame("keyframes/m2.png"),
    ],
  });
  assert.equal(hasMidFrames(s), true);
  // The middle one is unlinked: it's skipped, but the other two still send, in order (no prefix cut).
  assert.deepEqual(
    linkedMid(s).map(f => f.file),
    ["keyframes/m0.png", "keyframes/m2.png"],
  );
});

test("midPredecessor is the start frame for mid0, the frame before for the rest", () => {
  const s = shot({ mid: [approvedFrame("keyframes/m0.png"), approvedFrame("keyframes/m1.png")] });
  assert.equal(midPredecessor(s, 0), s.frame);
  assert.equal(midPredecessor(s, 1), s.mid[0]);
});

test("routeNeedsMiddleFrames is true for any route a middle-framed shot runs on", () => {
  assert.equal(routeNeedsMiddleFrames("acting", [shot({ mid: [approvedFrame("x")] })]), true);
  assert.equal(routeNeedsMiddleFrames("acting", [shot()]), false);
});

test("composeMotion sends only the linked middle frames, in order, with no timing field", () => {
  const p = film();
  const s = shot({
    mid: [
      approvedFrame("keyframes/m0.png"),
      { ...approvedFrame("keyframes/m1.png"), chainLinked: false },
      approvedFrame("keyframes/m2.png"),
    ],
  });
  const req = composeMotion(p, s);
  assert.deepEqual(req.mid, ["keyframes/m0.png", "keyframes/m2.png"]);
  assert.equal(req.end, null);
});

test("composeMotion sends no mid list when the shot has no middle frames", () => {
  assert.deepEqual(composeMotion(film(), shot()).mid, []);
});

test("buildInput never touches middle frames: they're uploaded in video.ts, like the end frame", () => {
  const req = { prompt: "P" };
  const input = buildInput(FAL.models.acting, req, 6, shot());
  assert.equal(input.middle_image_urls, undefined);
});

test("normalize defaults a shot's mid to [], and reads what a plan gives it", () => {
  const p = normalize({ id: "t", title: "T", shots: [{ id: 1 }] });
  assert.deepEqual(p.shots[0].mid, []);
  const p2 = normalize({ id: "t", title: "T", shots: [{ id: 1, mid: [{ file: "keyframes/m0.png" }] }] });
  assert.equal(p2.shots[0].mid.length, 1);
  assert.equal(p2.shots[0].mid[0].file, "keyframes/m0.png");
  assert.equal(p2.shots[0].mid[0].status, "empty"); // framed() fills in the rest like any other picture
});

test("normalize caps a shot's mid at MAX_MID_FRAMES: it never silently grows past the product limit", () => {
  const p = normalize({
    id: "t",
    title: "T",
    shots: [{ id: 1, mid: [{ file: "a" }, { file: "b" }, { file: "c" }, { file: "d" }] }],
  });
  assert.equal(p.shots[0].mid.length, MAX_MID_FRAMES);
});

test("a page save keeps the server's file-backed mid fields, but takes chainLinked and at from the page", () => {
  const cur = normalize({ id: "t", title: "T", shots: [{ id: 1, mid: [{ file: "keyframes/m0.png" }] }] });
  cur.shots[0].mid[0].status = "approved";
  const incoming = {
    ...cur,
    shots: [{ ...cur.shots[0], mid: [{ ...cur.shots[0].mid[0], chainLinked: false, at: 2, file: "hacked.png" }] }],
  };
  const merged = mergeFromPage(cur, incoming);
  assert.equal(merged.shots[0].mid[0].chainLinked, false);
  assert.equal(merged.shots[0].mid[0].at, 2);
  assert.equal(merged.shots[0].mid[0].file, "keyframes/m0.png"); // the page can't smuggle in a different picture
  assert.equal(merged.shots[0].mid[0].status, "approved");
});

test("a page save can't grow or shrink a shot's mid array: only the add route does that", () => {
  const cur = normalize({ id: "t", title: "T", shots: [{ id: 1 }] });
  const incoming = { ...cur, shots: [{ ...cur.shots[0], mid: [{ file: "sneaked-in.png" }] }] };
  assert.deepEqual(mergeFromPage(cur, incoming).shots[0].mid, []);
});

test("a plan can author a middle frame's prompt without touching its picture: a full plan", () => {
  const p = normalize({ id: "t", title: "T", shots: [{ id: 1 }] });
  p.shots[0].mid = [{ ...emptyFrame(), file: "keyframes/m0.png", status: "approved", promptUsed: "old" }];
  applyPlan(p, { version: "v1", shots: [{ id: 1, label: "a", mid: [{ prompt: "new text" }] }] });
  assert.equal(p.shots[0].mid[0].prompt, "new text");
  assert.equal(p.shots[0].mid[0].file, "keyframes/m0.png"); // the picture survives a prompt-only plan edit
  assert.equal(p.shots[0].mid[0].status, "approved");
});

test("a plan growing mid beyond what exists only adds empty slots, never shrinks it", () => {
  const p = normalize({ id: "t", title: "T", shots: [{ id: 1 }] });
  p.shots[0].mid = [{ ...emptyFrame(), file: "keyframes/m0.png", status: "approved" }];
  applyPlan(p, {
    version: "v1",
    shots: [{ id: 1, label: "a", mid: [{ prompt: "p0" }, { prompt: "p1" }] }],
  });
  assert.equal(p.shots[0].mid.length, 2);
  assert.equal(p.shots[0].mid[0].file, "keyframes/m0.png");
  assert.equal(p.shots[0].mid[1].file, null);
  // A later plan that drops back to one entry still leaves the second slot's picture alone.
  applyPlan(p, { version: "v2", shots: [{ id: 1, label: "a" }] });
  assert.equal(p.shots[0].mid.length, 2);
});

test("a patch (shotUpdates) can also set a middle frame's prompt, the same way", () => {
  const p = normalize({ id: "t", title: "T", shots: [{ id: 1 }] });
  applyPlan(p, { version: "v1", shotUpdates: [{ id: 1, mid: [{ prompt: "from a patch" }] }] });
  assert.equal(p.shots[0].mid[0].prompt, "from a patch");
});

test("the plan check recognizes mid as a known shot field", () => {
  const issues = lintPlan({ motionStyle: "Short.", shots: [{ id: 1, noChar: true, mid: [{ prompt: "p" }] }] });
  assert.ok(!issues.some(x => /unknown field "mid"/.test(x.msg)), JSON.stringify(issues));
});

test("generating a middle frame is refused until the frame before it is approved", async () => {
  const p = {
    ...film(),
    shots: [shot({ frame: { ...emptyFrame(), file: "keyframes/1.png", status: "review" }, mid: [emptyFrame()] })],
  };
  const [refused] = images.refusals(p, "mid0", 1);
  assert.match(refused.message, /approve.*first frame/i);
});

test("a middle frame can generate once the frame before it is approved", () => {
  const p = { ...film(), shots: [shot({ mid: [emptyFrame()] })] };
  const refused = images.refusals(p, "mid0", 1);
  assert.deepEqual(refused, []);
});

test("the second middle frame waits on the first, not the start frame", () => {
  const p = {
    ...film(),
    shots: [shot({ mid: [{ ...emptyFrame(), file: "keyframes/m0.png", status: "review" }, emptyFrame()] })],
  };
  const [refused] = images.refusals(p, "mid1", 1);
  assert.match(refused.message, /approve middle frame 1/i);
});

// ---------- plan check ----------

test("a shot with middle frames always resolves to the acting route's model, whatever its own tier (feature 6)", () => {
  const msgs = lintPlan({
    motionStyle: "x",
    shots: [{ id: 1, label: "a", tier: "hero", dur: 6, mid: [{ prompt: "p" }] }],
  })
    .map(x => x.msg)
    .join();
  assert.doesNotMatch(msgs, /can't take middle frames/);
});

test("the plan check still refuses middle frames if the film's own acting route can't take them", () => {
  const msgs = lintPlan({
    motionStyle: "x",
    models: { acting: "fast" },
    shots: [{ id: 1, label: "a", tier: "hero", dur: 6, mid: [{ prompt: "p" }] }],
  })
    .map(x => x.msg)
    .join();
  assert.match(msgs, /Seedance Fast.*can't take middle frames/);
});

test("the plan check refuses more than MAX_MID_FRAMES middle frames", () => {
  const msgs = lintPlan({
    motionStyle: "x",
    shots: [
      {
        id: 1,
        label: "a",
        tier: "acting",
        dur: 6,
        mid: [{ prompt: "a" }, { prompt: "b" }, { prompt: "c" }, { prompt: "d" }],
      },
    ],
  })
    .map(x => x.msg)
    .join();
  assert.match(msgs, /4 middle frames, more than the 3 Darkroom allows/);
});

test("the plan check warns, without blocking, on a long shot with no middle frames", () => {
  const issues = lintPlan({ motionStyle: "x", shots: [{ id: 1, label: "a", tier: "acting", dur: 6, noChar: true }] });
  assert.ok(issues.some(x => x.level === "warn" && /4s or longer with no middle frame/.test(x.msg)));
  assert.ok(!issues.some(x => x.level === "error" && /middle frame/.test(x.msg)));
});

test("the plan check says nothing about middle frames for a short shot, or one that already has one", () => {
  const short = lintPlan({ motionStyle: "x", shots: [{ id: 1, label: "a", tier: "acting", dur: 3, noChar: true }] });
  assert.ok(!short.some(x => /middle frame/.test(x.msg)));
  const covered = lintPlan({
    motionStyle: "x",
    shots: [{ id: 1, label: "a", tier: "acting", dur: 6, noChar: true, mid: [{ prompt: "p" }] }],
  });
  assert.ok(!covered.some(x => /longer with no middle frame/.test(x.msg)));
});

test("the plan check guards an approved middle frame's prompt, the way it guards an approved last frame", () => {
  const p = normalize({ id: "t", title: "T", shots: [{ id: 1 }] });
  p.shots[0].mid = [{ ...emptyFrame(), file: "keyframes/m0.png", status: "approved", promptUsed: "Original." }];
  const msgs = lintPlan(
    { motionStyle: "x", shots: [{ id: 1, label: "a", tier: "acting", dur: 6, mid: [{ prompt: "Changed." }] }] },
    p,
  )
    .map(x => x.msg)
    .join();
  assert.match(msgs, /approved middle frame 1/);
  // redo: true lets it through, the same escape hatch as frame/end.
  const ok = lintPlan(
    {
      motionStyle: "x",
      shots: [{ id: 1, label: "a", tier: "acting", dur: 6, mid: [{ prompt: "Changed." }], redo: true }],
    },
    p,
  )
    .map(x => x.msg)
    .join();
  assert.doesNotMatch(ok, /approved middle frame/);
});

// ---------- deleting a frame tile for real ----------
// Unlike the chain-link's unlink (chainLinked: false, or endFrame: "none"), which only skips a frame for Animate and
// keeps everything, these remove the frame itself - the array entry or s.end, and its pictures.

test("deleteMidFrame removes just that entry and its picture, leaving the others and their order", async () => {
  const id = await filmProject({
    shots: [
      {
        id: 1,
        label: "a",
        tier: "acting",
        mid: [{ file: "keyframes/m0.png" }, { file: "keyframes/m1.png" }, { file: "keyframes/m2.png" }],
      },
    ],
  });
  await deleteMidFrame(id, 1, 1);
  const s = await loadShot(id, 1);
  assert.deepEqual(
    s.mid.map(f => f.file),
    ["keyframes/m0.png", "keyframes/m2.png"],
  );
});

test("deleteMidFrame clears the style reference when it pointed at that frame's picture", async () => {
  const id = await filmProject({
    styleRef: "keyframes/m0.png",
    shots: [{ id: 1, label: "a", tier: "acting", mid: [{ file: "keyframes/m0.png" }] }],
  });
  const p = await deleteMidFrame(id, 1, 0);
  assert.equal(p.styleRef, null);
});

test("deleteMidFrame refuses an unknown shot or an out-of-range index", async () => {
  const id = await filmProject({ shots: [{ id: 1, label: "a", tier: "acting", mid: [{ file: "keyframes/m0.png" }] }] });
  await assert.rejects(deleteMidFrame(id, 99, 0), /No such shot/);
  await assert.rejects(deleteMidFrame(id, 1, 5), /No such middle frame/);
});

test("deleteEndFrame turns the last frame off and wipes its picture and history for good", async () => {
  const id = await filmProject({
    shots: [
      {
        id: 1,
        label: "a",
        tier: "hero",
        endFrame: "own",
        end: { file: "keyframes/e0.png", versions: [{ file: "keyframes/e0.png", how: "Earlier" }] },
      },
    ],
  });
  await deleteEndFrame(id, 1);
  const s = await loadShot(id, 1);
  assert.equal(s.endFrame, "none");
  assert.equal(s.end.file, null);
  assert.deepEqual(s.end.versions, []);
});

test("deleteEndFrame clears the style reference when it pointed at the last frame's picture", async () => {
  const id = await filmProject({
    styleRef: "keyframes/e0.png",
    shots: [{ id: 1, label: "a", tier: "hero", endFrame: "own", end: { file: "keyframes/e0.png" } }],
  });
  const p = await deleteEndFrame(id, 1);
  assert.equal(p.styleRef, null);
});

test("deleteEndFrame refuses an unknown shot", async () => {
  const id = await filmProject({ shots: [{ id: 1, label: "a", tier: "hero" }] });
  await assert.rejects(deleteEndFrame(id, 99), /No such shot/);
});

// ---------- duplicating a shot for real ----------
// A page save can't carry a new shot's file-backed fields (mergeFromPage: frame/clip/end come from `old`, which a
// brand new shot never has), so a full copy - picture included - needs its own trusted route, the same as the
// deletes above.

test("duplicateShot copies everything but the clip, right after the original", async () => {
  const id = await filmProject({
    shots: [
      {
        id: 1,
        label: "Original",
        prompt: "A room.",
        tier: "hero",
        frame: { file: "keyframes/1.png", status: "approved", versions: [{ file: "keyframes/1.png" }] },
        clip: { file: "clips/a.mp4", status: "approved", takes: [{ file: "clips/a.mp4" }] },
      },
      { id: 2, label: "Next" },
    ],
  });
  const p = await duplicateShot(id, 1);
  assert.equal(p.shots.length, 3);
  const [original, copy, next] = p.shots;
  assert.equal(original.id, 1);
  assert.equal(copy.id, 3); // next free id, not reusing 2
  assert.equal(copy.label, "Original");
  assert.equal(copy.prompt, "A room.");
  assert.equal(copy.tier, "hero");
  assert.equal(copy.frame.file, "keyframes/1.png");
  assert.equal(copy.frame.status, "approved");
  assert.equal(copy.clip.file, null);
  assert.equal(copy.clip.status, "empty");
  assert.equal(next.id, 2);
});

test("duplicateShot refuses an unknown shot", async () => {
  const id = await filmProject({ shots: [{ id: 1, label: "a" }] });
  await assert.rejects(duplicateShot(id, 99), /No such shot/);
});

// ---------- Recently Deleted ----------
// A page save's own filtering of p.shots never kept what it dropped (frame/clip/end are server-owned, so a page
// save can't carry them for a shot it doesn't already have) - these are the two routes that actually keep one.

test("deleteShotForReal keeps the shot (picture included) and marks it removed", async () => {
  const id = await filmProject({
    shots: [
      { id: 1, label: "Gone", frame: { file: "keyframes/1.png", status: "approved", versions: [] } },
      { id: 2, label: "Stays" },
    ],
  });
  const p = await deleteShotForReal(id, 1);
  assert.deepEqual(
    p.shots.map(s => s.id),
    [2],
  );
  assert.equal(p.recentlyDeleted.length, 1);
  assert.equal(p.recentlyDeleted[0].shot.label, "Gone");
  assert.equal(p.recentlyDeleted[0].shot.frame.file, "keyframes/1.png");
  assert.ok(p.recentlyDeleted[0].deletedAt);
  assert.ok(p.removed.shots.includes("1"));
});

test("restoreShot puts the shot back and clears it from Recently Deleted and removed", async () => {
  const id = await filmProject({
    shots: [{ id: 1, label: "Gone", frame: { file: "keyframes/1.png", status: "approved", versions: [] } }],
  });
  await deleteShotForReal(id, 1);
  const p = await restoreShot(id, 1);
  assert.deepEqual(
    p.shots.map(s => s.id),
    [1],
  );
  assert.equal(p.shots[0].frame.file, "keyframes/1.png");
  assert.equal(p.recentlyDeleted.length, 0);
  assert.ok(!p.removed.shots.includes("1"));
});

test("restoreShot refuses an id that was never deleted", async () => {
  const id = await filmProject({ shots: [{ id: 1, label: "a" }] });
  await assert.rejects(restoreShot(id, 99), /isn't in Recently Deleted/);
});

test("restoreShot refuses a shot that's aged out past the retention window", async () => {
  const old = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const id = await filmProject({
    shots: [{ id: 2, label: "b" }],
    recentlyDeleted: [{ shot: { id: 1, label: "Too old" }, deletedAt: old }],
  });
  await assert.rejects(restoreShot(id, 1), /isn't in Recently Deleted/);
});

// ---------- an already-built frame becomes an earlier shot's last frame ----------

test("useFollowingFrameAsLastFrame reassigns the picture: no copy, the later shot goes back to empty", async () => {
  const id = await filmProject({
    shots: [
      { id: 1, label: "New shot" },
      {
        id: 2,
        label: "Built",
        frame: { file: "keyframes/2.png", status: "approved", versions: [{ file: "keyframes/2.png" }] },
      },
    ],
  });
  const p = await useFollowingFrameAsLastFrame(id, 1, 2);
  const [a, b] = p.shots;
  assert.equal(a.endFrame, "own");
  assert.equal(a.endSource, "own");
  assert.equal(a.end.file, "keyframes/2.png");
  assert.equal(a.end.status, "approved");
  assert.equal(b.frame.file, null);
  assert.equal(b.frame.status, "empty");
});

test("useFollowingFrameAsLastFrame refuses when the later shot has no picture yet", async () => {
  const id = await filmProject({
    shots: [
      { id: 1, label: "a" },
      { id: 2, label: "b" },
    ],
  });
  await assert.rejects(useFollowingFrameAsLastFrame(id, 1, 2), /no picture yet/);
});

test("useFollowingFrameAsLastFrame refuses when the earlier shot already has a last frame", async () => {
  const id = await filmProject({
    shots: [
      { id: 1, label: "a", endFrame: "own", end: { file: "keyframes/e.png" } },
      { id: 2, label: "b", frame: { file: "keyframes/2.png", status: "approved" } },
    ],
  });
  await assert.rejects(useFollowingFrameAsLastFrame(id, 1, 2), /already has a last frame/);
});
