// Run with: npm test
// Film.styleRef (the file every other prompt attaches as "the style reference image", server/prompts/compose.ts)
// must follow a style frame through its later approved versions, never just the first one - and set_film's own
// styleRef field is the one way the MCP can point it at a specific approved style frame picture directly.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { emptyFrame, loadProject } from "../server/services/projects.js";
import { mockImage } from "../server/providers/mock.js";
import * as images from "../server/services/images.js";

const PNG = `data:image/png;base64,${mockImage().toString("base64")}`;
const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };
const styleFrameFilm = (extraShots = []) =>
  film({
    locations: [
      {
        id: "sf",
        name: "Style Frame: Main",
        prompt: "The lead by the window.",
        still: emptyFrame(),
        styleFrame: true,
        refs: [],
      },
    ],
    shots: extraShots,
  });

test("approving a style frame's picture sets styleRef the first time", async () => {
  const id = await styleFrameFilm();
  await images.upload(id, "loc", "sf", PNG);
  const fileA = (await loadProject(id)).locations[0].still.file;
  await images.action(id, "loc", "sf", { action: "approve" });
  assert.equal((await loadProject(id)).styleRef, fileA);
});

test("approving a new version of the same style frame moves styleRef along with it", async () => {
  const id = await styleFrameFilm();
  await images.upload(id, "loc", "sf", PNG);
  const fileA = (await loadProject(id)).locations[0].still.file;
  await images.action(id, "loc", "sf", { action: "approve" });
  assert.equal((await loadProject(id)).styleRef, fileA);

  await images.upload(id, "loc", "sf", PNG);
  const fileB = (await loadProject(id)).locations[0].still.file;
  assert.notEqual(fileB, fileA, "a fresh upload is a new file");
  await images.action(id, "loc", "sf", { action: "approve" });
  assert.equal((await loadProject(id)).styleRef, fileB, "styleRef follows the style frame's newly approved version");
});

test("approving a new version of a style frame leaves a styleRef promoted elsewhere alone", async () => {
  const id = await styleFrameFilm([{ ...SHOT }]);
  await images.upload(id, "loc", "sf", PNG);
  await images.action(id, "loc", "sf", { action: "approve" });

  // A different, unrelated approved picture gets promoted to style reference on purpose.
  await images.upload(id, "kf", 1, PNG);
  await images.action(id, "kf", 1, { action: "approve" });
  const fileC = (await loadProject(id)).shots[0].frame.file;
  await images.setStyleRef(id, "kf", 1);
  assert.equal((await loadProject(id)).styleRef, fileC);

  // A later version of the style frame itself must not steal styleRef back.
  await images.upload(id, "loc", "sf", PNG);
  await images.action(id, "loc", "sf", { action: "approve" });
  assert.equal(
    (await loadProject(id)).styleRef,
    fileC,
    "styleRef set on purpose elsewhere is never swapped automatically",
  );
});

test("setStyleRefToFile points styleRef at an approved style frame's picture", async () => {
  const id = await styleFrameFilm();
  await images.upload(id, "loc", "sf", PNG);
  const fileA = (await loadProject(id)).locations[0].still.file;
  await images.action(id, "loc", "sf", { action: "approve" });
  assert.equal(
    (await loadProject(id)).styleRef,
    fileA,
    "the fix already set it, but set_film can also say so directly",
  );

  await images.setStyleRef(id, "loc", "sf"); // clears it (toggle), as if something else had been promoted meanwhile
  assert.equal((await loadProject(id)).styleRef, null);

  await images.setStyleRefToFile(id, fileA);
  assert.equal((await loadProject(id)).styleRef, fileA);
});

test("setStyleRefToFile refuses a file that isn't an approved style frame's current picture", async () => {
  const id = await styleFrameFilm([{ ...SHOT }]);
  await images.upload(id, "loc", "sf", PNG);
  const notApproved = (await loadProject(id)).locations[0].still.file;
  await assert.rejects(images.setStyleRefToFile(id, notApproved), /isn't an approved style frame/);

  await images.upload(id, "kf", 1, PNG);
  await images.action(id, "kf", 1, { action: "approve" });
  const notAStyleFrame = (await loadProject(id)).shots[0].frame.file;
  await assert.rejects(images.setStyleRefToFile(id, notAStyleFrame), /isn't an approved style frame/);
});
