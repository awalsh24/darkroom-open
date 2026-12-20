// Run with: npm test
// Settings are reference pictures. They get arranged to suit the work, and that never touches the film's shot order.
import test from "node:test";
import assert from "node:assert/strict";
import { settingsInOrder, moveSetting } from "../shared/frames.js";

const film = (order, shots = [{ loc: "a" }, { loc: "b" }, { loc: "c" }]) => ({
  locations: [{ id: "a" }, { id: "b" }, { id: "c" }],
  shots,
  ui: order ? { settingsOrder: order } : {},
});
const ids = p => settingsInOrder(p).map(l => l.id);

test("with no arrangement, settings follow the frames", () => assert.deepEqual(ids(film()), ["a", "b", "c"]));

test("an arrangement he made wins over frame order", () =>
  assert.deepEqual(ids(film(["c", "a", "b"])), ["c", "a", "b"]));

test("a setting added later joins after the ones he arranged", () => {
  assert.deepEqual(ids(film(["b", "a"])), ["b", "a", "c"]);
});

test("a setting that no longer exists is ignored", () =>
  assert.deepEqual(ids(film(["gone", "c", "a", "b"])), ["c", "a", "b"]));

test("dropping before or after a card places it there", () => {
  assert.deepEqual(moveSetting(["a", "b", "c"], "c", "a", false), ["c", "a", "b"]);
  assert.deepEqual(moveSetting(["a", "b", "c"], "a", "b", true), ["b", "a", "c"]);
});

test("moving a setting needs no frames and leaves the input alone", () => {
  const before = Object.freeze(["a", "b", "c"]);
  assert.deepEqual(moveSetting(before, "a", "c", true), ["b", "c", "a"]);
});
