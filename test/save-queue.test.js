// Run with: npm test
// The page's saves go out one at a time: never two in flight, so an older save can't arrive after a
// newer one and put back text that was already changed. A burst of typing while one save is out becomes one save carrying
// the newest text, sent once the first has answered.
import test from "node:test";
import assert from "node:assert/strict";
import { saveQueue } from "../web/js/saveQueue.js";

// A fake server: each save waits until the test lets it answer, and records what arrived while what was in flight.
function fakeServer() {
  const arrived = [],
    waiting = [];
  let inFlight = 0,
    most = 0;
  const send = text =>
    new Promise(resolve => {
      inFlight++;
      most = Math.max(most, inFlight);
      arrived.push(text);
      waiting.push(() => {
        inFlight--;
        resolve();
      });
    });
  const answerNext = async () => {
    waiting.shift()();
    await new Promise(r => setImmediate(r));
  };
  return { send, arrived, answerNext, most: () => most, pending: () => waiting.length };
}

test("three edits while the first save is slow: two saves, in order, the second carrying the newest text", async () => {
  const server = fakeServer();
  let text = "a";
  const flush = saveQueue(() => server.send(text));
  const first = flush();
  text = "ab";
  const second = flush();
  text = "abc";
  const third = flush();
  assert.equal(second, third, "a save already waiting takes the later edits; no third save is queued");
  assert.deepEqual(server.arrived, ["a"], "nothing else goes out while the first is in flight");
  await server.answerNext();
  assert.deepEqual(server.arrived, ["a", "abc"], "the waiting save reads the newest text when it starts");
  await server.answerNext();
  await Promise.all([first, second, third]);
  assert.equal(server.most(), 1, "never two saves in flight");
});

test("an edit after the queue drains starts a fresh save", async () => {
  const server = fakeServer();
  let text = "x";
  const flush = saveQueue(() => server.send(text));
  const a = flush();
  await server.answerNext();
  await a;
  text = "xy";
  const b = flush();
  await server.answerNext();
  await b;
  assert.deepEqual(server.arrived, ["x", "xy"]);
});

test("a failed save doesn't stop the next one, and the failure reaches its caller", async () => {
  let n = 0;
  const flush = saveQueue(async () => {
    if (++n === 1) throw new Error("offline");
  });
  await assert.rejects(flush(), /offline/);
  await flush();
  assert.equal(n, 2);
});

test("the queue says when a save is still to come, so an earlier save's answer can't overwrite newer typing", async () => {
  const server = fakeServer();
  const q = saveQueue(() => server.send("t"));
  assert.equal(q.hasWaiting(), false);
  void q(); // left in flight on purpose: the test answers it below
  assert.equal(q.hasWaiting(), false, "one in flight and nothing behind it");
  void q();
  assert.equal(q.hasWaiting(), true, "newer text is waiting to go");
  await server.answerNext();
  assert.equal(q.hasWaiting(), false, "the waiting save has started");
  await server.answerNext();
});
