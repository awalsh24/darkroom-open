// Run with: npm test
// Fixing a picture in Gemini is the picture itself plus one short instruction. The film's style rules stay out of it,
// because they ask for things a fix may be removing (e.g. a dark foreground).
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { composeImage } from "../server/prompts/compose.js";
import { normalize, emptyFrame } from "../server/services/projects.js";

const p = normalize({
  id: "t",
  title: "T",
  format: "16:9",
  style: "THE FILM'S BIBLE.",
  locations: [
    {
      id: "a",
      name: "A",
      prompt: "The long card prompt.",
      still: { ...emptyFrame(), file: "settings/a.jpg", status: "approved" },
    },
  ],
  shots: [],
});
const fix = composeImage(p, "loc", p.locations[0], { mode: "edit", note: "Remove the number." });

test("the fix attaches the card's current picture first", () => assert.equal(fix.refs[0].file, "settings/a.jpg"));
test("the fix says what to change", () => assert.match(fix.prompt, /Remove the number\./));
test("the film's style rules and the card's prompt stay out of it", () => {
  assert.doesNotMatch(fix.prompt, /THE FILM'S BIBLE/);
  assert.doesNotMatch(fix.prompt, /long card prompt/);
});
test("the fix keeps the frame format", () => assert.match(fix.prompt, /Format: 16:9/));
