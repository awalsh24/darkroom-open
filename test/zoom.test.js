// Run with: npm test
// Edit timeline zoom (web/js/editor/zoom.ts): ⌘ + a swipe either way zooms, the spot under the pointer stays put, and
// a burst of wheel events becomes one zoom per animation frame.
import test from "node:test";
import assert from "node:assert/strict";
import { ZMAX, ZMIN, anchorScroll, clampZoom, wheelDelta, zoomBatcher, zoomStep } from "../web/js/editor/zoom.ts";

test("the larger swipe direction wins, sideways or up and down", () => {
  assert.equal(wheelDelta({ deltaX: 40, deltaY: 2, deltaMode: 0 }), 40);
  assert.equal(wheelDelta({ deltaX: -40, deltaY: 2, deltaMode: 0 }), -40);
  assert.equal(wheelDelta({ deltaX: 3, deltaY: -25, deltaMode: 0 }), -25);
  assert.equal(wheelDelta({ deltaX: 0, deltaY: 0, deltaMode: 0 }), 0);
});

test("a mouse that scrolls by lines or pages zooms as much as one that scrolls by pixels", () => {
  assert.equal(wheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1 }), 48);
  assert.ok(wheelDelta({ deltaX: 0, deltaY: 1, deltaMode: 2 }) > 48);
});

test("scrolling down or right zooms out, up or left zooms in, and the way back lands where it started", () => {
  assert.ok(zoomStep(60, 50) < 60);
  assert.ok(zoomStep(60, -50) > 60);
  assert.ok(Math.abs(zoomStep(zoomStep(60, -80), 80) - 60) < 1e-9);
});

test("zoom stays between the limits", () => {
  assert.equal(clampZoom(1), ZMIN);
  assert.equal(clampZoom(1e6), ZMAX);
  assert.equal(zoomStep(ZMAX, -1000), ZMAX);
  assert.equal(zoomStep(ZMIN, 1000), ZMIN);
});

test("the time under the pointer stays under the pointer", () => {
  // Pointer 300px into a timeline scrolled 500px at 60 px/s: it is over 800/60 s.
  const pps0 = 60,
    left = 300,
    scroll0 = 500,
    T = (left + scroll0) / pps0;
  for (const pps1 of [90, 240, 600, 30]) {
    const scroll1 = anchorScroll(T, pps1, left);
    assert.ok(Math.abs((left + scroll1) / pps1 - T) < 1e-9, `at ${pps1} px/s`);
  }
  // It never scrolls past the start.
  assert.equal(anchorScroll(1, 8, 300), 0);
});

test("wheel events in one frame make one zoom, with every delta and the latest pointer", () => {
  const frames = [],
    applied = [];
  const push = zoomBatcher(
    (delta, x) => applied.push([delta, x]),
    f => frames.push(f),
  );
  push(10, 100);
  push(-4, 110);
  push(30, 120);
  assert.equal(frames.length, 1, "one frame asked for");
  assert.equal(applied.length, 0, "nothing applied before the frame");
  frames.shift()();
  assert.deepEqual(applied, [[36, 120]]);
  // The next burst starts fresh in its own frame.
  push(5, 50);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(applied, [
    [36, 120],
    [5, 50],
  ]);
});
