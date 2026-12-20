// Run with: npm test
// The Walkthrough holds its edits until Save. What it saves is only what was changed, laid over the film as it
// is by then, so a clip that finished or a shot another tab added while it was open is never lost.
import test from "node:test";
import assert from "node:assert/strict";
import {
  isDirty,
  merged,
  moveIds,
  startDraft,
  withAdded,
  withArrivals,
  withChange,
  withMoved,
  withoutShot,
} from "../web/js/workspace/walkDraft.js";
import type { Film, Shot } from "../shared/types.js";

const shot = (id: number, extra: Partial<Shot> = {}) =>
  ({
    id,
    label: `Shot ${id}`,
    vo: "",
    action: "",
    tier: "hero",
    dur: 3,
    loc: "room",
    clip: { file: null },
    ...extra,
  }) as unknown as Shot;
const film = (shots: Shot[]) => ({ id: "f", shots }) as unknown as Film;
const order = (shots: Shot[]) => shots.map(s => s.id).join(",");

test("a fresh draft has nothing to save", () => {
  const p = film([shot(1), shot(2)]);
  assert.equal(isDirty(p.shots, startDraft(p)), false);
});

test("a typed line is held in the draft, not the film, until it is merged", () => {
  const p = film([shot(1), shot(2)]),
    d = withChange(startDraft(p), 2, { vo: "A new line." });
  assert.equal(p.shots[1].vo, "");
  assert.equal(isDirty(p.shots, d), true);
  assert.equal(merged(p.shots, d)[1].vo, "A new line.");
});

test("typing a word back to how it was leaves nothing to save", () => {
  const p = film([shot(1)]),
    d = withChange(withChange(startDraft(p), 1, { label: "Other" }), 1, { label: "Shot 1" });
  assert.equal(isDirty(p.shots, d), false);
});

test("what arrived while it was open stays: a finished clip and another field changed elsewhere", () => {
  const p = film([shot(1), shot(2)]),
    d = withChange(startDraft(p), 1, { vo: "Mine." });
  const now = [shot(1, { clip: { file: "clips/1.mp4" } as Shot["clip"], action: "From a plan" }), shot(2)];
  const out = merged(now, d);
  assert.equal(out[0].vo, "Mine.");
  assert.equal(out[0].action, "From a plan"); // he didn't touch it, so the newer value stays
  assert.equal(out[0].clip.file, "clips/1.mp4");
});

test("a shot added and one removed in the Walkthrough", () => {
  const p = film([shot(1), shot(2), shot(3)]),
    d = withoutShot(withAdded(startDraft(p), 1, shot(9)), 3);
  assert.equal(order(merged(p.shots, d)), "1,9,2");
  assert.equal(order(merged(p.shots, withAdded(startDraft(p), "", shot(9)))), "9,1,2,3");
});

test("a shot added elsewhere while it was open keeps its place, with or without a move here", () => {
  const p = film([shot(1), shot(2), shot(3)]),
    now = [shot(1), shot(5), shot(2), shot(3)];
  assert.equal(order(merged(now, withChange(startDraft(p), 2, { vo: "x" }))), "1,5,2,3");
  assert.equal(order(merged(now, withMoved(startDraft(p), 3, 1, false))), "3,1,5,2");
});

test("a shot gone from the film since it opened stays gone", () => {
  const p = film([shot(1), shot(2)]),
    d = withChange(startDraft(p), 2, { vo: "x" });
  assert.equal(order(merged([shot(1)], d)), "1");
});

test("moving shots, and what isn't a move", () => {
  const list = [shot(1), shot(2), shot(3)];
  assert.equal(order(moveIds(list, [3], 1, false) as Shot[]), "3,1,2");
  assert.equal(order(moveIds(list, [1], 3, true) as Shot[]), "2,3,1");
  assert.equal(moveIds(list, [1], 1, true), null);
  assert.equal(moveIds(list, [1], 7, true), null);
});

// A shot that arrives from elsewhere while the Walkthrough is open (another tab, a plan Load, a server push) is taken
// into the draft, so it is a normal shot there.
const opened = () => {
  const p = film([shot(1), shot(2), shot(3)]),
    now = [shot(1), shot(5), shot(2), shot(3)];
  return { p, now, d: withArrivals(startDraft(p), now) };
};

test("a shot that arrived while it was open can be edited there", () => {
  const { now, d } = opened(),
    out = merged(now, withChange(d, 5, { vo: "Typed on the new shot." }));
  assert.equal(order(out), "1,5,2,3");
  assert.equal(out[1].vo, "Typed on the new shot.");
});

test("a shot that arrived while it was open can be removed there, and stays removed", () => {
  const { now, d } = opened(),
    gone = withoutShot(d, 5);
  assert.equal(order(merged(now, gone)), "1,2,3");
  assert.equal(order(merged(now, withArrivals(gone, now))), "1,2,3"); // taking arrivals in again doesn't bring it back
  assert.equal(isDirty(now, gone), true);
});

test("a shot that arrived while it was open is a move target, and can be moved", () => {
  const { now, d } = opened();
  assert.equal(order(merged(now, withMoved(d, 3, 5, false))), "1,3,5,2");
  assert.equal(order(merged(now, withMoved(d, 5, 3, true))), "1,2,3,5");
});

test("+ Add a shot here under a shot that arrived puts the new shot right after it", () => {
  const { now, d } = opened(),
    out = merged(now, withAdded(d, 5, shot(9)));
  assert.equal(order(out), "1,5,9,2,3");
  assert.equal(out.findIndex(s => s.id === 9) + 1, 3); // the toast's number
});

test("taking in arrivals alone leaves nothing to save, and Save keeps what changed elsewhere after it arrived", () => {
  const { now, d } = opened();
  assert.equal(isDirty(now, d), false);
  const later = [shot(1), shot(5, { action: "From the other tab" }), shot(2), shot(3)],
    out = merged(later, withChange(d, 5, { vo: "Mine." }));
  assert.equal(out[1].vo, "Mine.");
  assert.equal(out[1].action, "From the other tab");
});

test("a shot added here is not taken for an arrival, and arrivals land after the shot they follow", () => {
  const p = film([shot(1), shot(2)]),
    mine = withAdded(startDraft(p), 1, shot(9)),
    now = [shot(1), shot(2), shot(6), shot(7)],
    d = withArrivals(mine, now);
  assert.equal(order(d.shots), "1,9,2,6,7");
  assert.equal(order(d.base), "1,2,6,7");
  assert.equal(order(merged(now, d)), "1,9,2,6,7");
  assert.equal(withArrivals(d, now), d); // nothing new: the same draft
});

test("a story label (beat) typed on the Walkthrough is held until Save", () => {
  const p = film([shot(1), shot(2)]),
    d = withChange(startDraft(p), 2, { beat: "the turn" });
  assert.equal(p.shots[1].beat, undefined);
  assert.equal(isDirty(p.shots, d), true);
  assert.equal(merged(p.shots, d)[1].beat, "the turn");
});

test("a scene typed on the Walkthrough is held until Save", () => {
  const p = film([shot(1), shot(2)]),
    d = withChange(startDraft(p), 2, { scene: "dinner" });
  assert.equal(p.shots[1].scene, undefined);
  assert.equal(isDirty(p.shots, d), true);
  assert.equal(merged(p.shots, d)[1].scene, "dinner");
});
