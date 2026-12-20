// Run with: npm test
// The Settings list and its counter read the same settings, so a card can't be counted and missing.
import test from "node:test";
import assert from "node:assert/strict";
import { realSettings, settingsInOrder } from "../shared/frames.js";

const film = (locations, shots = []) => ({ locations, shots });
const ids = p => settingsInOrder(p).map(l => l.id);

test("a camera plate of a camera plate is listed", () => {
  const p = film([{ id: "a" }, { id: "b", set: "a" }, { id: "c", set: "b" }]);
  assert.deepEqual(ids(p), ["a", "b", "c"]);
});

test("every setting the counter sees is on the list", () => {
  const p = film([
    { id: "look", anchor: true },
    { id: "a", set: "look" },
    { id: "b", set: "a" },
    { id: "c", set: "b" },
    { id: "d" },
  ]);
  assert.deepEqual(
    [...ids(p)].sort(),
    realSettings(p)
      .map(l => l.id)
      .sort(),
  );
});

test("sets follow the frames that use them, and an unused plate stays with its set", () => {
  const p = film([{ id: "late" }, { id: "early" }, { id: "plate", set: "early" }], [{ loc: "early" }, { loc: "late" }]);
  assert.deepEqual(ids(p), ["early", "plate", "late"]);
});

test("a plate sits beside the frame that uses it", () => {
  const p = film([{ id: "set" }, { id: "plate", set: "set" }], [{ loc: "plate" }, { loc: "set" }]);
  assert.deepEqual(ids(p), ["plate", "set"]);
});
