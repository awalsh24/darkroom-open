// Run with: npm test
// Prop sheet prompts: stored with the prop, kept through a page save, set by a plan, and copied for Gemini with
// the prop-sheet layout and the film's look, like a character sheet.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject, normalize, saveFromPage } from "../server/services/projects.js";
import { applyPlan } from "../server/services/plans.js";
import { preview } from "../server/services/images.js";

const TOY = { id: "toy", name: "The toy soldier", desc: "", sheetPrompt: "A small hand-painted toy soldier." };

test("a prop's sheet prompt survives a page save", async () => {
  const id = await film({ props: [TOY] });
  const p = await loadProject(id);
  p.props[0].sheetPrompt = "A 10 cm toy soldier, chipped red, white and blue paint.";
  await saveFromPage(id, p);
  assert.equal((await loadProject(id)).props[0].sheetPrompt, "A 10 cm toy soldier, chipped red, white and blue paint.");
});

test("a plan sets a prop's sheet prompt", () => {
  const p = normalize({ id: "x", title: "X", props: [{ ...TOY, sheetPrompt: "" }] });
  applyPlan(p, { version: "v1", props: [{ id: "toy", sheetPrompt: "From the plan." }], shots: [] });
  assert.equal(p.props[0].sheetPrompt, "From the plan.");
});

test("Copy prompt gives the prop-sheet layout, the object and the film's look, with nothing attached", async () => {
  const id = await film({ style: "Flat ink drawing.", props: [TOY] });
  const r = await preview(id, "prop", "toy");
  assert.match(r.prompt, /Prop reference sheet of one object/);
  assert.match(r.prompt, /hand-painted toy soldier/);
  assert.match(r.prompt, /Flat ink drawing/);
  assert.deepEqual(r.files, []);
});
