// Run with: npm test
// A long timeline renders: ffmpeg's threads are capped per input, or a film with many shots runs the Mac out of threads
// and the render fails before its first frame (Untitled Film 2: 106 inputs).
import test from "node:test";
import assert from "node:assert/strict";
import { capThreads } from "../server/services/editor.js";

test("every input gets one decoding thread, and the filters are capped", () => {
  const out = capThreads(["-y", "-i", "a.mp4", "-i", "b.mp4", "-c:v", "libx264", "out.mp4"]);
  assert.deepEqual(out.slice(0, 4), ["-filter_threads", "1", "-filter_complex_threads", "4"]);
  assert.deepEqual(out.slice(4), [
    "-y",
    "-threads",
    "1",
    "-i",
    "a.mp4",
    "-threads",
    "1",
    "-i",
    "b.mp4",
    "-c:v",
    "libx264",
    "out.mp4",
  ]);
});
