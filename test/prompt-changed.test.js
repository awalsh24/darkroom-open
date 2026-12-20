// Run with: npm test
// Papercut: an approved picture, sheet or clip whose prompt has moved on since stays approved; the ✕ on its
// "Prompt changed" banner records the current prompt as the approved one, so it's never stuck that way.
import { film, raw, writeRaw, shot } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { emptyFrame, emptyClip } from "../server/services/projects.js";
import { promptChanged } from "../shared/frames.js";
import { motionChanged } from "../shared/clips.js";
import * as images from "../server/services/images.js";
import * as video from "../server/services/video.js";

const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };
async function finished(id) {
  while (video.listJobs(id).some(j => j.status === "running")) await new Promise(r => setImmediate(r));
}

// ---------- a frame ----------
test("editing an approved frame's prompt flags it, and keep stamps the new prompt without touching the picture", async () => {
  const id = await film({
    shots: [{ ...SHOT, frame: { ...emptyFrame(), file: "keyframes/1.png" }, clip: emptyClip() }],
  });
  await images.action(id, "kf", 1, { action: "approve" });
  let s = await shot(id);
  assert.equal(s.frame.status, "approved");
  assert.equal(promptChanged(s, s.frame, "kf"), false);

  const p = await raw(id);
  p.shots[0].prompt = "A room, now with a window.";
  await writeRaw(p);
  s = await shot(id);
  assert.equal(promptChanged(s, s.frame, "kf"), true, "the prompt moved on since the frame was approved");
  assert.equal(s.frame.status, "approved", "still approved: nothing has judged it yet");

  await images.action(id, "kf", 1, { action: "keep" });
  s = await shot(id);
  assert.equal(s.frame.status, "approved");
  assert.equal(s.frame.file, "keyframes/1.png", "the picture itself is untouched");
  assert.equal(promptChanged(s, s.frame, "kf"), false, "keep records the current prompt as the approved one");
});

test("keep is refused on a frame that was never approved", async () => {
  const id = await film({
    shots: [{ ...SHOT, frame: { ...emptyFrame(), file: "keyframes/1.png" }, clip: emptyClip() }],
  });
  await assert.rejects(images.action(id, "kf", 1, { action: "keep" }), /isn't approved yet/);
});

// ---------- a character sheet ----------
test("editing a locked sheet's prompt flags it, and keep stamps the new prompt without touching the sheet", async () => {
  const id = await film({ character: { name: "Ren", sheetPrompt: "Ren, tall.", sheet: "refs/character.png" } });
  const p = await raw(id);
  p.character.versions = [{ file: "refs/character.png", prompt: "Ren, tall." }];
  p.character.locked = true;
  await writeRaw(p);

  const p2 = await raw(id);
  p2.character.sheetPrompt = "Ren, tall, in a long coat.";
  await writeRaw(p2);
  let c = (await raw(id)).character;
  assert.equal(c.locked, true);

  await images.sheetAction(id, "sheet", "main", { action: "keep" });
  c = (await raw(id)).character;
  assert.equal(c.locked, true);
  assert.equal(c.sheet, "refs/character.png", "the sheet itself is untouched");
  assert.equal(c.versions[0].prompt, "Ren, tall, in a long coat.");
});

test("keep is refused on a sheet that isn't locked", async () => {
  const id = await film({ character: { name: "Ren", sheetPrompt: "Ren, tall.", sheet: "refs/character.png" } });
  const p = await raw(id);
  p.character.versions = [{ file: "refs/character.png", prompt: "Ren, tall." }];
  await writeRaw(p);
  await assert.rejects(images.sheetAction(id, "sheet", "main", { action: "keep" }), /isn't approved yet/);
});

// ---------- a clip ----------
test("editing an approved clip's motion prompt flags it, and keep stamps it without touching the take", async () => {
  const id = await film(
    {
      shots: [
        {
          ...SHOT,
          frame: {
            ...emptyFrame(),
            file: "keyframes/1.png",
            status: "approved",
            versions: [{ file: "keyframes/1.png" }],
          },
          clip: emptyClip(),
        },
      ],
    },
    ["keyframes/1.png"],
  );
  await video.start(id, 1);
  await finished(id);
  await video.action(id, 1, { action: "approve" });
  let s = await shot(id);
  assert.equal(s.clip.status, "approved");
  assert.equal(motionChanged(s), false);
  const take = s.clip.file;

  const p = await raw(id);
  p.shots[0].motion = "He turns and walks away.";
  await writeRaw(p);
  s = await shot(id);
  assert.equal(motionChanged(s), true, "the motion prompt moved on since the clip was approved");
  assert.equal(s.clip.status, "approved", "still approved: nothing has judged it yet");

  await video.action(id, 1, { action: "keep" });
  s = await shot(id);
  assert.equal(s.clip.status, "approved");
  assert.equal(s.clip.file, take, "the take itself is untouched");
  assert.equal(motionChanged(s), false, "keep records the current motion prompt as the approved one");
});

test("keep is refused on a clip that was never approved", async () => {
  const id = await film(
    {
      shots: [
        {
          ...SHOT,
          frame: {
            ...emptyFrame(),
            file: "keyframes/1.png",
            status: "approved",
            versions: [{ file: "keyframes/1.png" }],
          },
          clip: emptyClip(),
        },
      ],
    },
    ["keyframes/1.png"],
  );
  await video.start(id, 1);
  await finished(id);
  await assert.rejects(video.action(id, 1, { action: "keep" }), /isn't approved yet/);
});
