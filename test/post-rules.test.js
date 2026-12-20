// Run with: npm test
// The Post button says why it can't be clicked, in order, so the first thing to fix is the thing shown.
import test from "node:test";
import assert from "node:assert/strict";
import { whyNotPost } from "../web/js/steps/post/shared.ts";

const NOW = new Date("2026-11-05T12:00:00");
const film = extra => ({ final: { file: "a.mp4" }, posts: [], ...extra });
const ready = { youtubeTitle: "T" };

test("nothing to post comes first", () => assert.match(whyNotPost({ posts: [] }, ready, true, NOW), /final video/));
test("no platform picked", () => assert.match(whyNotPost(film(), { platforms: [] }, true, NOW), /at least one/));
test("YouTube needs a title only when it's picked", () => {
  assert.match(whyNotPost(film(), {}, true, NOW), /title/);
  assert.equal(whyNotPost(film(), { platforms: ["tiktok"] }, true, NOW), "");
});
test("a schedule needs a time, in the future", () => {
  assert.match(whyNotPost(film(), { ...ready, when: "schedule" }, true, NOW), /Pick a time to post/);
  const past = { ...ready, when: "schedule", scheduleLocal: "2026-11-05T11:00" };
  assert.match(whyNotPost(film(), past, true, NOW), /in the future/);
  assert.equal(whyNotPost(film(), { ...past, scheduleLocal: "2026-11-05T13:00" }, true, NOW), "");
});
test("the same video can't go out twice", () => {
  const p = film({ posts: [{ file: "a.mp4", status: "done" }] });
  assert.match(whyNotPost(p, ready, true, NOW), /already posted/);
  assert.equal(whyNotPost({ ...p, final: { file: "b.mp4" } }, ready, true, NOW), "");
});
test("one post at a time", () => {
  const p = film({ posts: [{ file: "z.mp4", status: "posting" }] });
  assert.match(whyNotPost(p, ready, true, NOW), /still going out/);
});
test("posting isn't set up", () => assert.match(whyNotPost(film(), ready, false, NOW), /one-time setup/));
