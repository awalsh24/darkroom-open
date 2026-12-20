// Run with: npm test
// clearStaleWork runs on every server start (server/index.ts) to flip clips/frames left "working" by a crash back to
// a settled status. A film it finds nothing wrong with must come back untouched, "updatedAt" included, so a restart
// never reshuffles the films page's order on its own.
import { film, raw } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { clearStaleWork, emptyClip, emptyFrame } from "../server/services/projects.js";

const OLD = "2026-01-01T00:00:00.000Z";
const SHOT = { id: 1, label: "One", prompt: "A room.", tier: "standard", dur: 3, noChar: true };

test("a film with nothing stale keeps its updatedAt across clearStaleWork", async () => {
  const id = await film({
    updatedAt: OLD,
    shots: [{ ...SHOT, frame: { ...emptyFrame(), status: "approved" }, clip: emptyClip() }],
  });
  await clearStaleWork();
  assert.equal((await raw(id)).updatedAt, OLD);
});

test('a clip left "working" by a crash is settled, and that film\'s updatedAt moves', async () => {
  const id = await film({
    updatedAt: OLD,
    shots: [{ ...SHOT, frame: { ...emptyFrame(), status: "approved" }, clip: { ...emptyClip(), status: "working" } }],
  });
  await clearStaleWork();
  const p = await raw(id);
  assert.equal(p.shots[0].clip.status, "empty");
  assert.notEqual(p.updatedAt, OLD);
});

test('a frame left "working" with a file already on it settles to review, not empty', async () => {
  const id = await film({
    updatedAt: OLD,
    shots: [{ ...SHOT, frame: { ...emptyFrame(), file: "keyframes/1.png", status: "working" }, clip: emptyClip() }],
  });
  await clearStaleWork();
  const p = await raw(id);
  assert.equal(p.shots[0].frame.status, "review");
  assert.notEqual(p.updatedAt, OLD);
});
