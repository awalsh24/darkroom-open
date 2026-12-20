// Run with: npm test
// A "do them all" button says what it's doing from the click on: "Starting 3 of 12…", then "Making 12…".
import test from "node:test";
import assert from "node:assert/strict";
import { allLaunched, batchLabel, beginJob, newBatch } from "../web/js/workspace/progress.ts";

const none = () => false,
  every = () => true;

test("no run, no label", () => assert.equal(batchLabel(null, every), null));

test("right after the click, before the first job is sent, it says it's starting the first", () =>
  assert.equal(batchLabel(newBatch(12), none), "Starting 1 of 12…"));

test("counts each job as it starts", () => {
  let b = newBatch(12);
  for (const id of [1, 2, 3]) b = beginJob(b, id);
  assert.equal(batchLabel(b, every), "Starting 3 of 12…");
  assert.deepEqual(b.started, ["1", "2", "3"]);
});

test("once every job has started it says how many are still being made", () => {
  let b = newBatch(3);
  for (const id of [1, 2, 3]) b = beginJob(b, id);
  assert.equal(b.launched, true);
  assert.equal(batchLabel(b, every), "Making 3…");
  assert.equal(
    batchLabel(b, id => id !== "2"),
    "Making 2…",
  );
});

test("a run that skips some jobs is over when its starts are done and nothing is working", () => {
  const b = allLaunched(beginJob(newBatch(5), 4));
  assert.equal(batchLabel(b, every), "Making 1…");
  assert.equal(batchLabel(b, none), null);
});

test("a run with nothing to do is over at once", () => assert.equal(batchLabel(newBatch(0), every), null));

test("starting a job doesn't change the run it came from", () => {
  const b = newBatch(2);
  beginJob(b, 1);
  assert.deepEqual(b.started, []);
});
