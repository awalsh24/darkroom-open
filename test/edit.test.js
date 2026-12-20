// Run with: npm test
// The Edit step's timeline rules (shared/edit.ts): the magnetic main track, splits, trims, moves, paste, freeze,
// transitions and undo. Brought back with the editor.
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeEdit,
  len,
  end,
  duration,
  itemsOn,
  splitAt,
  splitItem,
  trimTo,
  trimEdge,
  removeItems,
  reorderMain,
  mainIndexAt,
  insertMain,
  paste,
  freezeAt,
  snap,
  editPoints,
  itemById,
  setTransition,
  transAlpha,
  whiteAt,
  History,
  camAt,
  CAM_PRESETS,
  activeWordIndex,
  captionSegments,
  windowTimeline,
  clipLabel,
  tieItem,
  untieItem,
} from "../shared/edit.js";

const clip = (id, start, out, extra = {}) => ({
  id,
  track: "v1",
  type: "video",
  file: `clips/${id}.mp4`,
  name: id,
  start,
  in: 0,
  out,
  speed: 1,
  srcDur: 4,
  ...extra,
});
function tl() {
  return normalizeEdit({
    tracks: [
      { id: "t1", kind: "text", name: "Text", keep: true },
      { id: "v1", kind: "video", name: "Main", main: true },
      { id: "a1", kind: "audio", name: "Music", keep: true },
    ],
    items: [
      clip("a", 0, 3),
      clip("b", 3, 2),
      clip("c", 5, 4),
      { id: "m", track: "a1", type: "audio", file: "audio/song.mp3", start: 0, in: 0, out: 9, srcDur: 120 },
    ],
  });
}
const mains = t => itemsOn(t, "v1").map(i => `${i.id}@${i.start}+${len(i)}`);

test("edit: the main track always sits end to end", () => {
  const t = tl();
  assert.deepEqual(mains(t), ["a@0+3", "b@3+2", "c@5+4"]);
  removeItems(t, ["b"]);
  assert.deepEqual(mains(t), ["a@0+3", "c@3+4"]);
  assert.equal(duration(t), 9); // the song is longer than the cut now
});

test("edit: split at the playhead (⌘B) keeps the source times continuous", () => {
  const t = tl();
  const made = splitAt(t, 1.5, ["a"]);
  assert.equal(made.length, 1);
  const right = itemById(t, made[0]),
    left = itemById(t, "a");
  assert.equal(left.out, 1.5);
  assert.equal(right.in, 1.5);
  assert.equal(right.start, 1.5);
  assert.deepEqual(mains(t), ["a@0+1.5", `${right.id}@1.5+1.5`, "b@3+2", "c@5+4"]);
  // Nothing selected under the playhead: every item under it is split (the song too).
  const t2 = tl();
  assert.equal(splitAt(t2, 4, []).length, 2);
});

test("edit: Q and W trim to the playhead; the main track closes the gap", () => {
  const t = tl();
  trimTo(t, 4, "left", ["b"]);
  assert.deepEqual(mains(t), ["a@0+3", "b@3+1", "c@4+4"]);
  assert.equal(itemById(t, "b").in, 1);
  trimTo(t, 1, "right", ["a"]);
  assert.deepEqual(mains(t), ["a@0+1", "b@1+1", "c@2+4"]);
});

test("edit: trims stay inside the source and never below the minimum length", () => {
  const t = tl(),
    c = itemById(t, "c");
  trimEdge(t, c, "right", 100);
  assert.equal(c.out, 4); // the clip is only 4 s long
  trimEdge(t, c, "left", 100);
  assert.ok(len(c) >= 0.1 - 1e-9); // can't trim past its own end
  const m = itemById(t, "m");
  trimEdge(t, m, "left", -5);
  assert.equal(m.in, 0);
  assert.equal(m.start, 0);
});

test("edit: reorder and insert on the main track", () => {
  const t = tl();
  reorderMain(t, ["c"], 0);
  assert.deepEqual(mains(t), ["c@0+4", "a@4+3", "b@7+2"]);
  assert.equal(mainIndexAt(t, 4.5), 1);
  assert.equal(mainIndexAt(t, 100), 3);
  insertMain(t, clip("d", 0, 1), 1);
  assert.deepEqual(mains(t), ["c@0+4", "d@4+1", "a@5+3", "b@8+2"]);
});

test("edit: reordering several main-track clips at once moves them as one block, in their own order", () => {
  // A bulk-selected drag that includes more than one main-track clip (Edit upgrades) reorders the whole
  // selection together: reorderMain already sorts the moving ids by their own start, so passing them in selection
  // order rather than timeline order still lands them in timeline order.
  const t = tl();
  reorderMain(t, ["c", "a"], 1);
  assert.deepEqual(mains(t), ["b@0+2", "a@2+3", "c@5+4"]);
});

test("edit: a Claude's-draft item keeps its flag through normalize, and stays off the main track", () => {
  const t = tl();
  t.items.push({
    id: "d",
    track: "a1",
    type: "audio",
    file: "edit/sfx.mp3",
    start: 20,
    in: 0,
    out: 2,
    srcDur: 2,
    claudeDraft: true,
  });
  normalizeEdit(t);
  const d = itemById(t, "d");
  assert.equal(d.claudeDraft, true);
  assert.equal(t.tracks.find(tr => tr.id === d.track).main, undefined);
});

test("edit: role, status, flag and prompt only mean something on an audio item", () => {
  const t = tl();
  t.items.push({
    id: "d",
    track: "a1",
    type: "audio",
    file: "edit/sfx.mp3",
    start: 20,
    in: 0,
    out: 2,
    srcDur: 2,
    role: "effect",
    status: "draft",
    flag: "not sure this is metal",
    prompt: "a tiny hobby saw, one scrape",
  });
  normalizeEdit(t);
  const d = itemById(t, "d");
  assert.equal(d.role, "effect");
  assert.equal(d.status, "draft");
  assert.equal(d.flag, "not sure this is metal");
  assert.equal(d.prompt, "a tiny hobby saw, one scrape");
  // An invalid role/status is dropped, not kept as garbage.
  d.role = "garbage";
  d.status = "garbage";
  normalizeEdit(t);
  assert.equal(itemById(t, "d").role, undefined);
  assert.equal(itemById(t, "d").status, undefined);
  // None of these mean anything on a video item.
  const c = itemById(t, "c");
  c.role = "effect";
  c.prompt = "x";
  normalizeEdit(t);
  assert.equal(itemById(t, "c").role, undefined);
  assert.equal(itemById(t, "c").prompt, undefined);
});

test("edit: a tie only survives while it names a real main-track item", () => {
  const t = tl();
  t.items.push({
    id: "d",
    track: "a1",
    type: "audio",
    file: "edit/sfx.mp3",
    start: 5.5,
    in: 0,
    out: 1,
    srcDur: 1,
    tie: { to: "c", offset: 0.5 },
  });
  normalizeEdit(t);
  assert.deepEqual(itemById(t, "d").tie, { to: "c", offset: 0.5 });
  // Naming an item that isn't on the main track (or doesn't exist) clears the tie, not just leaves it dangling.
  itemById(t, "d").tie = { to: "m", offset: 0 };
  normalizeEdit(t);
  assert.equal(itemById(t, "d").tie, null);
  itemById(t, "d").tie = { to: "nope", offset: 0 };
  normalizeEdit(t);
  assert.equal(itemById(t, "d").tie, null);
});

test("edit: moving a main-track clip drags everything tied to it by the same delta", () => {
  const t = tl();
  t.items.push({
    id: "d",
    track: "a1",
    type: "audio",
    file: "edit/sfx.mp3",
    start: 3.5,
    in: 0,
    out: 1,
    srcDur: 1,
    tie: { to: "b", offset: 0.5 }, // "b" starts at 3, so this sits 0.5s into it
  });
  normalizeEdit(t);
  assert.equal(itemById(t, "d").start, 3.5);
  // Swap "a" and "b": "b" now starts at 0 instead of 3, a delta of -3 - the tied item follows by exactly that.
  reorderMain(t, ["b"], 0);
  assert.equal(itemById(t, "b").start, 0);
  assert.equal(itemById(t, "d").start, 0.5);
  assert.deepEqual(itemById(t, "d").tie, { to: "b", offset: 0.5 }); // the relationship itself never changes
});

test("edit: removing a main-track clip orphans whatever was tied to it, never deletes it", () => {
  const t = tl();
  t.items.push({
    id: "d",
    track: "a1",
    type: "audio",
    file: "edit/sfx.mp3",
    start: 3.5,
    in: 0,
    out: 1,
    srcDur: 1,
    tie: { to: "b", offset: 0.5 },
  });
  normalizeEdit(t);
  removeItems(t, ["b"]);
  const d = itemById(t, "d");
  assert.ok(d, "the sound itself is never deleted");
  assert.equal(d.tie, null);
  assert.equal(d.orphan, true);
});

test("edit: splitting a tied clip keeps the tie with whichever piece now contains the sound", () => {
  const t = tl(); // "c" spans [5, 9)
  t.items.push({
    id: "d",
    track: "a1",
    type: "audio",
    file: "edit/sfx.mp3",
    start: 7.5,
    in: 0,
    out: 1,
    srcDur: 1,
    tie: { to: "c", offset: 2.5 }, // 7.5 = 5 + 2.5
  });
  normalizeEdit(t);
  const right = splitItem(t, itemById(t, "c"), 7); // splits [5,9) into [5,7) and [7,9)
  assert.ok(right);
  assert.equal(itemById(t, "d").tie.to, right.id, "7.5 falls in the right-hand piece, not the original left one");
});

test("edit: tieItem and untieItem, the pure functions edit_timeline's tie/untie ops use", () => {
  const t = tl();
  t.items.push({ id: "d", track: "a1", type: "audio", file: "edit/sfx.mp3", start: 0, in: 0, out: 1, srcDur: 1 });
  assert.equal(tieItem(t, "d", "c", 1.5), true);
  assert.deepEqual(itemById(t, "d").tie, { to: "c", offset: 1.5 });
  assert.equal(itemById(t, "d").start, 6.5, 'placed at the offset, not just labelled - "c" starts at 5');
  // Refuses rather than writing a tie normalizeEdit would just strip: a non-audio item, or a target that isn't
  // really a main-track item.
  assert.equal(tieItem(t, "a", "c", 0), false); // "a" is a video item, not audio
  assert.equal(tieItem(t, "d", "m", 0), false); // "m" is audio, not on the main track
  assert.equal(tieItem(t, "d", "ghost", 0), false);
  assert.equal(untieItem(t, "d"), true);
  assert.equal(itemById(t, "d").tie, null);
  assert.equal(untieItem(t, "ghost"), false);
});

test("edit: overlapping items off the main track move to a new track", () => {
  const t = tl();
  t.items.push({ id: "x", track: "a1", type: "audio", file: "edit/vo.mp3", start: 2, in: 0, out: 2, srcDur: 2 });
  normalizeEdit(t);
  const x = itemById(t, "x");
  assert.notEqual(x.track, "a1");
  assert.equal(t.tracks.find(tr => tr.id === x.track).kind, "audio");
  // Picture tracks sit above the main track, audio below it.
  assert.deepEqual(
    t.tracks.map(tr => tr.kind),
    ["text", "video", "audio", "audio"],
  );
});

test("edit: copy and paste lands at the playhead; main-track clips are inserted", () => {
  const t = tl();
  const ids = paste(
    t,
    [
      { ...itemById(t, "b"), fromMain: true },
      { ...itemById(t, "m"), start: 3 },
    ],
    3,
  );
  assert.equal(ids.length, 2);
  assert.deepEqual(
    mains(t).map(s => s.split("@")[0]),
    ["a", ids[0], "b", "c"],
  );
  const song = itemById(t, ids[1]);
  assert.equal(song.start, 3);
  assert.notEqual(song.track, "a1"); // the music track is taken there
});

test("edit: freeze frame inserts a held still and pushes the rest", () => {
  const t = tl();
  const id = freezeAt(t, itemById(t, "b"), 4, 2);
  const f = itemById(t, id);
  assert.equal(f.freeze, 1);
  assert.equal(len(f), 2);
  assert.equal(end(itemsOn(t, "v1").at(-1)), 11);
});

test("edit: snapping and edit points", () => {
  assert.equal(snap(2.97, [0, 3, 5], 0.1), 3);
  assert.equal(snap(2.5, [0, 3, 5], 0.1), 2.5);
  assert.deepEqual(editPoints(tl()), [0, 3, 5, 9]);
});

// ---------- transitions ----------
test("edit: a transition overlaps the clip before it, like CapCut, and the film gets shorter", () => {
  const t = tl();
  assert.ok(setTransition(t, itemById(t, "b"), { type: "dissolve", dur: 0.5 }));
  assert.deepEqual(mains(t), ["a@0+3", "b@2.5+2", "c@4.5+4"]);
  assert.equal(end(itemById(t, "c")), 8.5);
});

test("edit: the first clip can't have a transition, and one can't be longer than half of either clip", () => {
  const t = tl();
  assert.equal(setTransition(t, itemById(t, "a"), { type: "dissolve", dur: 1 }), false);
  setTransition(t, itemById(t, "b"), { type: "black", dur: 5 });
  assert.equal(itemById(t, "b").trans.dur, 1); // b is 2 s long
  removeItems(t, ["a"]);
  assert.equal(itemById(t, "b").trans, null, "b is first now");
});

test("edit: how a cross dissolve and a dip look at each moment", () => {
  const t = tl();
  setTransition(t, itemById(t, "b"), { type: "dissolve", dur: 1 });
  const a = itemById(t, "a"),
    b = itemById(t, "b");
  assert.equal(transAlpha(t, b, b.start + 0.5), 0.5, "halfway through a dissolve the new clip is half in");
  assert.equal(transAlpha(t, a, b.start + 0.5), 1, "the old clip stays under it");
  setTransition(t, b, { type: "black", dur: 1 });
  assert.equal(transAlpha(t, a, b.start + 0.25), 0.5, "a dip fades the old clip out over the first half");
  assert.equal(transAlpha(t, b, b.start + 0.25), 0, "and the new one isn't in yet");
  assert.equal(transAlpha(t, b, b.start + 0.75), 0.5);
  setTransition(t, b, { type: "white", dur: 1 });
  assert.equal(whiteAt(t, b.start + 0.5), 1, "a dip to white is fully white at the cut");
  assert.equal(whiteAt(t, b.start + 2), 0);
});

test("edit: splitting a clip keeps its transition on the left piece only", () => {
  const t = tl();
  setTransition(t, itemById(t, "b"), { type: "dissolve", dur: 0.5 });
  const [right] = splitAt(t, 3.5, ["b"]);
  assert.ok(itemById(t, "b").trans);
  assert.equal(itemById(t, right).trans, null);
});

// ---------- undo ----------
test("edit: undo and redo step through changes, and a new change clears redo", () => {
  const h = new History(),
    t = tl();
  h.record(t);
  removeItems(t, ["b"]);
  const back = h.undo(t);
  assert.deepEqual(
    itemsOn(back, "v1").map(i => i.id),
    ["a", "b", "c"],
  );
  const again = h.redo(back);
  assert.deepEqual(
    itemsOn(again, "v1").map(i => i.id),
    ["a", "c"],
  );
  h.record(again);
  assert.equal(h.canRedo, false);
});

test("edit: a camera move eases from its start to its end, and a split keeps the camera where it was", () => {
  const t = tl();
  const push = CAM_PRESETS.find(p => p[0] === "push")[2];
  itemById(t, "a").move = push;
  normalizeEdit(t);
  assert.deepEqual(camAt(push, 0), push.from);
  assert.deepEqual(camAt(push, 1), push.to);
  assert.ok(camAt(push, 0.1).zoom - 1 < 0.2 * 0.1, "eased: slower than steady at the start");
  const [id] = splitAt(t, 1, ["a"]);
  const left = itemById(t, "a"),
    right = itemById(t, id);
  assert.deepEqual(left.move.to, right.move.from);
  assert.ok(right.move.from.zoom > 1 && right.move.from.zoom < 1.2);
  assert.deepEqual(right.move.to, push.to);
});

test("edit: a freeze of a moving shot holds the camera where it was; bad moves are made safe", () => {
  const t = tl();
  itemById(t, "a").move = { from: { zoom: 1, x: 0, y: 0 }, to: { zoom: 2, x: 0, y: 0 }, ease: false };
  const id = freezeAt(t, itemById(t, "a"), 1.5);
  const still = itemById(t, id);
  assert.equal(still.move.from.zoom, 1.5);
  assert.deepEqual(still.move.from, still.move.to);
  const m = itemById(t, "m");
  m.move = { from: { zoom: 2 }, to: { zoom: 2 } };
  const b = itemById(t, "b");
  b.move = { from: { zoom: 9, x: 4 }, to: { zoom: 0 } };
  normalizeEdit(t);
  assert.equal(itemById(t, "m").move, undefined, "audio has no camera");
  assert.deepEqual(itemById(t, "b").move.from, { zoom: 3, x: 1, y: 0 });
  assert.deepEqual(itemById(t, "b").move.to, { zoom: 1, x: 0, y: 0 });
});

// ---------- captions (word timing) ----------
const caption = (words, out = 4) =>
  normalizeEdit({
    tracks: [{ id: "t1", kind: "text", name: "Text", main: false }],
    items: [
      {
        id: "c",
        track: "t1",
        type: "text",
        file: null,
        name: "Caption",
        start: 0,
        in: 0,
        out,
        speed: 1,
        srcDur: null,
        words,
      },
    ],
  });

test("edit: a caption's word timing is sorted, clamped inside the item, and never overlaps", () => {
  const t = caption([
    { text: "there", start: 1, end: 1.5 },
    { text: "Hi", start: 0, end: 1.2 }, // runs into "there": "there" is pushed to start where "Hi" actually ends
    { text: "late", start: 100, end: 101 }, // past the item: dropped
    { text: "  ", start: 2, end: 2.5 }, // blank: dropped
  ]);
  const c = itemById(t, "c");
  assert.deepEqual(
    c.words.map(w => [w.text, w.start, w.end]),
    [
      ["Hi", 0, 1.2],
      ["there", 1.2, 1.5],
    ],
  );
});

test("edit: words don't survive on anything but a text item", () => {
  const t = normalizeEdit({
    tracks: [{ id: "v1", kind: "video", name: "Main", main: true }],
    items: [
      {
        id: "a",
        track: "v1",
        type: "video",
        file: "clips/a.mp4",
        start: 0,
        in: 0,
        out: 2,
        speed: 1,
        srcDur: 4,
        words: [{ text: "x", start: 0, end: 1 }],
      },
    ],
  });
  assert.equal(itemById(t, "a").words, undefined);
});

test("edit: a word is active only inside its own span; between words, and with no words, nothing is", () => {
  const t = caption([
    { text: "Hi", start: 0, end: 1 },
    { text: "there", start: 1.5, end: 2 },
  ]);
  const c = itemById(t, "c");
  assert.equal(activeWordIndex(c.words, 0.5), 0);
  assert.equal(activeWordIndex(c.words, 1.2), null); // the gap between words
  assert.equal(activeWordIndex(c.words, 1.6), 1);
  assert.equal(activeWordIndex(c.words, 10), null);
  assert.equal(activeWordIndex(undefined, 0.5), null);
});

test("edit: a caption's segments cover its whole length, gaps included, each knowing its active word", () => {
  const t = caption([
    { text: "Hi", start: 0, end: 1 },
    { text: "there", start: 1.5, end: 2 },
  ]);
  const c = itemById(t, "c");
  const segs = captionSegments(c.words, len(c));
  assert.deepEqual(segs, [
    { start: 0, dur: 1, word: 0 },
    { start: 1, dur: 0.5, word: null },
    { start: 1.5, dur: 0.5, word: 1 },
    { start: 2, dur: 2, word: null },
  ]);
  assert.equal(
    segs.reduce((sum, s) => sum + s.dur, 0),
    len(c),
  );
});

test("edit: a caption with no words (or a plain text item) is one segment, the render's old one-picture behavior", () => {
  assert.deepEqual(captionSegments(undefined, 3), [{ start: 0, dur: 3, word: null }]);
  assert.deepEqual(captionSegments([], 3), [{ start: 0, dur: 3, word: null }]);
});

test("edit: windowTimeline crops to a range and shifts it to start at 0, cropped ends losing their fades", () => {
  const t = tl();
  itemById(t, "a").fadeIn = 1;
  itemById(t, "b").fadeOut = 1;
  const w = windowTimeline(t, 1, 4);
  assert.deepEqual(
    itemsOn(w, "v1").map(i => `${i.id}@${i.start}+${len(i)}`),
    ["a@0+2", "b@2+1"],
  ); // c starts at 5, outside [1,4)
  assert.equal(duration(w), 3); // to - from
  const a = itemById(w, "a");
  assert.equal(a.in, 1, "cropped on the left: in moves forward by what's cropped off");
  assert.equal(a.fadeIn, 0, "a fade that reached in from before the window no longer makes sense cropped");
  const b = itemById(w, "b");
  assert.equal(b.in, 0, "not cropped on the left: in is unchanged");
  assert.equal(b.out, 1, "cropped on the right: out moves back by what's cropped off");
  assert.equal(b.fadeOut, 0, "a fade reaching past the window is dropped the same way");
  // Off the main track too: the song started before the window and runs past it.
  const song = itemById(w, "m");
  assert.equal(song.start, 0);
  assert.equal(len(song), 3);
});

test("edit: clipLabel numbers main-track clips by position; everything else names its track and nearest clip", () => {
  const t = tl();
  itemById(t, "m").name = "Song";
  assert.equal(clipLabel(t, itemById(t, "a")), "clip 1");
  assert.equal(clipLabel(t, itemById(t, "c")), "clip 3");
  assert.equal(clipLabel(t, itemById(t, "m")), 'Music: "Song" (under clip 1)'); // m starts at 0, same as clip 1
});
