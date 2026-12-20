// Run with: npm test
// The address bar holds the film, step, selected shot and the way back, so browser Back and a reload land you in the
// same place. (UI restructure, Phase 1.)
import test from "node:test";
import assert from "node:assert/strict";
import { formatHome, formatRoute, parseHome, parseRoute } from "../shared/route.js";

test("a step and shot round-trip through the address", () => {
  const r = { film: "last-hand", step: "frames", shot: "4", back: null };
  assert.equal(formatRoute(r), "#/last-hand/frames?shot=4");
  assert.deepEqual(parseRoute(formatRoute(r)), r);
});

test("the way back round-trips too", () => {
  const r = { film: "last-hand", step: "characters", shot: null, back: { step: "frames", shot: "4" } };
  assert.equal(formatRoute(r), "#/last-hand/characters?back=frames:4");
  assert.deepEqual(parseRoute(formatRoute(r)), r);
});

test("a shot id that isn't a number survives", () => {
  const r = { film: "six-am", step: "animate", shot: "s-12b", back: null };
  assert.deepEqual(parseRoute(formatRoute(r)), r);
});

test("an address that isn't a Darkroom place is ignored", () => {
  for (const h of ["", "#", "#/last-hand", "#/last-hand/nowhere", "#kf-3"]) assert.equal(parseRoute(h), null, h);
});

test("a way back to a step that doesn't exist is dropped, not followed", () => {
  assert.equal(parseRoute("#/last-hand/characters?back=nowhere:4").back, null);
});

test("only the steps that show one shot write it in the address", () => {
  assert.equal(formatRoute({ film: "f", step: "export", shot: "3", back: null }), "#/f/export");
});

test("Home pages have their own addresses, apart from a film's", () => {
  for (const v of ["films", "schedule", "analytics", "settings"]) {
    assert.equal(formatHome(v), `#/${v}`);
    assert.equal(parseHome(formatHome(v)), v);
    assert.equal(parseRoute(formatHome(v)), null, v);
  }
});

test("an address that isn't a Home page isn't one", () => {
  for (const h of ["", "#", "#/", "#/nowhere", "#/test-film/story", "#kf-3"]) assert.equal(parseHome(h), null, h);
});
