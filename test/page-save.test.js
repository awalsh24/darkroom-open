// Run with: npm test
// Things set by hand on the page that the server must keep (UI restructure): which location an angle
// belongs to, and a character's sheet prompt.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject, saveFromPage } from "../server/services/projects.js";

const locs = [
  { id: "station", name: "The station" },
  { id: "far", name: "Station: far" },
];

test("an angle moved into a location's group on the page stays there", async () => {
  const id = await film({ locations: locs });
  const p = await loadProject(id);
  p.locations[1].set = "station";
  await saveFromPage(id, p);
  assert.equal((await loadProject(id)).locations[1].set, "station");
  const q = await loadProject(id);
  q.locations[1].set = null;
  await saveFromPage(id, q);
  assert.equal((await loadProject(id)).locations[1].set, null, "and can be made its own location again");
});

test("a page that doesn't send the group leaves it alone", async () => {
  const id = await film({ locations: [locs[0], { ...locs[1], set: "station" }] });
  const p = await loadProject(id);
  await saveFromPage(id, { ...p, locations: p.locations.map(({ set, ...rest }) => rest) });
  assert.equal((await loadProject(id)).locations[1].set, "station");
});

test("a sheet prompt typed on the page is saved, for the lead and the cast", async () => {
  const id = await film({ cast: [{ id: "theo", name: "Theo" }] });
  const p = await loadProject(id);
  p.character.sheetPrompt = "Hank, front and side.";
  p.cast[0].sheetPrompt = "Theo, front and side.";
  await saveFromPage(id, p);
  const q = await loadProject(id);
  assert.equal(q.character.sheetPrompt, "Hank, front and side.");
  assert.equal(q.cast[0].sheetPrompt, "Theo, front and side.");
});
