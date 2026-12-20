// Run with: npm test
// The code that spends money or holds finished work: pictures, clips and export, run for real against a throwaway
// folder with the providers in test mode. A failure must never charge, lose a picture or leave a job stuck.
import { film, ledger, shot, root } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PATHS, RATES } from "../server/config.js";
import { assetPath, emptyFrame, emptyClip, loadProject, mutate } from "../server/services/projects.js";
import * as images from "../server/services/images.js";
import * as video from "../server/services/video.js";
import { exportProject, hasFfmpeg } from "../server/services/exporter.js";
import { FalResult, FalStatus, FalSubmission, GeminiReply, outside } from "../server/lib/outside.js";
import { listGenerations } from "../server/store/records.js";
import { mockImage } from "../server/providers/mock.js";

const picture = (file, status = "approved") => ({ ...emptyFrame(), file, status, versions: [{ file }] });
const clipOf = (file, status = "review") => ({ ...emptyClip(), file, status, takes: [{ file, seconds: 3 }] });
const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };
const ready = async (extra = {}) =>
  await film({ shots: [{ ...SHOT, frame: picture("keyframes/1.png"), clip: emptyClip(), ...extra }] }, [
    "keyframes/1.png",
  ]);
const rejected = async (fn, status) =>
  assert.rejects(
    async () => fn(),
    e => e.status === status,
  );

// A clip job runs in the background: wait for it to finish rather than for a set time.
async function finished(id, shotId = 1) {
  while (video.listJobs(id).some(j => j.shotId === String(shotId) && j.status === "running"))
    await new Promise(r => setImmediate(r));
  return video.listJobs(id).find(j => j.shotId === String(shotId));
}

test("tests run in a throwaway folder, never the real films", () => {
  assert.equal(PATHS.projects, root);
  assert.ok(!root.includes("darkroom/projects"));
});

// ---------- pictures ----------
test("a new picture is saved, ready to review, and logged once", async () => {
  const id = await film({ shots: [{ ...SHOT, frame: emptyFrame(), clip: emptyClip() }] });
  await images.generate(id, "kf", 1);
  const s = await shot(id);
  assert.equal(s.frame.status, "review");
  assert.ok(fs.existsSync(assetPath(id, s.frame.file)));
  assert.equal((await ledger(id)).length, 1);
  assert.match((await ledger(id))[0].note, /image kf 1/);
});

// A previous pass concluded Gemini's REST shape gives Darkroom nothing to key a request on.
// Checked for real against the live API (body and headers both): every successful reply, even a blocked
// one with no image, carries a top-level responseId. Test mode stands in for the real id the same way fal's mock
// request id does.
test("a new picture's generation row carries Gemini's own request id", async () => {
  const id = await film({ shots: [{ ...SHOT, frame: emptyFrame(), clip: emptyClip() }] });
  await images.generate(id, "kf", 1);
  const [g] = await listGenerations(id);
  assert.equal(g.provider, "gemini");
  assert.equal(g.request_id, "mock-gemini-response-id");
});

test("over budget, a picture is refused before anything is sent", async () => {
  const id = await film({ budget: 1, spent: 1, shots: [{ ...SHOT, frame: emptyFrame(), clip: emptyClip() }] });
  await rejected(() => images.generate(id, "kf", 1), 402);
  assert.equal((await shot(id)).frame.status, "empty");
  assert.equal((await ledger(id)).length, 0);
  assert.ok(RATES.image > 0);
});

test("two quick Generates on one picture pay once: the second is refused as already being made", async () => {
  const id = await film({ shots: [{ ...SHOT, frame: emptyFrame(), clip: emptyClip() }] });
  const [a, b] = await Promise.allSettled([images.generate(id, "kf", 1), images.generate(id, "kf", 1)]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.equal(b.reason.status, 409);
  assert.match(b.reason.message, /already being made/);
  assert.equal((await shot(id)).frame.status, "review");
  assert.equal((await ledger(id)).length, 1);
});

test("a failed picture charges nothing, says why and doesn't stay stuck on working", async () => {
  const id = await film({
    shots: [{ ...SHOT, refs: [{ file: "refs/gone.png" }], frame: emptyFrame(), clip: emptyClip() }],
  });
  await assert.rejects(() => images.generate(id, "kf", 1));
  const s = await shot(id);
  assert.equal(s.frame.status, "empty");
  assert.match(s.frame.error, /missing/);
  assert.equal((await ledger(id)).length, 0);
});

test("a failed fix leaves the picture that was already there", async () => {
  const id = await film(
    {
      shots: [
        {
          ...SHOT,
          refs: [{ file: "refs/gone.png" }],
          touchUp: true,
          frame: picture("keyframes/1.png"),
          clip: emptyClip(),
        },
      ],
    },
    ["keyframes/1.png"],
  );
  await assert.rejects(() => images.generate(id, "kf", 1, { mode: "new" }));
  assert.equal((await shot(id)).frame.file, "keyframes/1.png");
  assert.equal((await shot(id)).frame.status, "review");
});

test("a fix with nothing typed asks for the note and spends nothing", async () => {
  const id = await ready();
  await rejected(() => images.generate(id, "kf", 1, { mode: "edit", note: " " }), 400);
  assert.equal((await ledger(id)).length, 0);
});

test("removing a picture keeps it in Earlier versions, so it can come back", async () => {
  const id = await ready();
  await images.action(id, "kf", 1, { action: "clear" });
  assert.equal((await shot(id)).frame.file, null);
  assert.ok((await shot(id)).frame.versions.some(v => v.file === "keyframes/1.png"));
  await images.action(id, "kf", 1, { action: "restore", file: "keyframes/1.png" });
  assert.equal((await shot(id)).frame.file, "keyframes/1.png");
});

test("nothing to approve, or a version it never had, is refused", async () => {
  const id = await film({ shots: [{ ...SHOT, frame: emptyFrame(), clip: emptyClip() }] });
  await rejected(() => images.action(id, "kf", 1, { action: "approve" }), 409);
  await rejected(() => images.action(id, "kf", 1, { action: "restore", file: "keyframes/other.png" }), 404);
});

test("an upload that isn't a picture is refused", async () => {
  const id = await ready();
  await rejected(() => images.upload(id, "kf", 1, "data:application/pdf;base64,AAAA"), 400);
  await rejected(() => images.upload(id, "kf", 1, "not a file"), 400);
  assert.equal((await shot(id)).frame.file, "keyframes/1.png");
});

// ---------- clips ----------
test("a clip is saved as a take to review and logged once", async () => {
  const id = await ready();
  await video.start(id, 1);
  assert.equal((await finished(id)).status, "done");
  const s = await shot(id);
  assert.equal(s.clip.status, "review");
  assert.equal(s.clip.takes.length, 1);
  assert.equal(s.clip.pending, null);
  assert.ok(fs.existsSync(assetPath(id, s.clip.file)));
  assert.equal((await ledger(id)).length, 1);
});

test("a second click while a clip is being made doesn't make or charge another", async () => {
  const id = await ready();
  await video.start(id, 1);
  await assert.rejects(
    async () => await video.start(id, 1),
    e => e.status === 409,
  );
  await finished(id);
  assert.equal((await ledger(id)).length, 1);
  assert.equal((await shot(id)).clip.takes.length, 1);
});

test("a clip that can't be made is refused before anything is sent", async () => {
  const cases = [
    await ready({ tier: "still" }),
    await ready({ clip: clipOf("clips/a.mp4", "approved") }),
    await ready({ frame: emptyFrame() }),
    await ready({ motion: "" }),
    await ready({ endFrame: "own" }),
    await ready({ endFrame: "own", end: picture("keyframes/1.png", "review") }),
  ];
  for (const id of cases) {
    await assert.rejects(
      async () => await video.start(id, 1),
      e => e.status === 409,
      id,
    );
    assert.equal((await ledger(id)).length, 0);
  }
});

test("over budget, a clip is refused", async () => {
  const id = await film(
    { budget: 1, spent: 1, shots: [{ ...SHOT, frame: picture("keyframes/1.png"), clip: emptyClip() }] },
    ["keyframes/1.png"],
  );
  await assert.rejects(
    async () => await video.start(id, 1),
    e => e.status === 402,
  );
});

test("a failed clip charges nothing, says why and keeps the last good take", async () => {
  const id = await film({ shots: [{ ...SHOT, frame: picture("keyframes/gone.png"), clip: clipOf("clips/a.mp4") }] });
  await video.start(id, 1);
  assert.equal((await finished(id)).status, "failed");
  const s = await shot(id);
  assert.equal(s.clip.status, "review");
  assert.equal(s.clip.file, "clips/a.mp4");
  assert.ok(s.clip.error);
  assert.equal(s.clip.pending, null);
  assert.equal((await ledger(id)).length, 0);
});

test("a clip caught by a restart resumes and charges what was sent, not today's settings", async () => {
  const id = await ready();
  await mutate(id, q => {
    q.shots[0].dur = 15;
    q.shots[0].clip.pending = {
      sub: { request_id: "r" },
      modelId: "m",
      key: "fast",
      billed: 3,
      cost: 0.15,
      req: { prompt: "Sent.", start: "keyframes/1.png" },
    };
  });
  await video.resumePending();
  await finished(id);
  const s = await shot(id);
  assert.equal(s.clip.takes[0].seconds, 3);
  assert.equal(s.clip.takes[0].cost, 0.15);
  assert.equal(s.clip.takes[0].prompt, "Sent.");
  assert.equal(s.clip.pending, null);
});

test("a resumed clip is kept even if its model has since left the list", async () => {
  const id = await ready();
  await mutate(id, q => {
    q.shots[0].clip.pending = {
      sub: { request_id: "r" },
      modelId: "old/model",
      key: "retired",
      billed: 3,
      cost: 0.15,
      req: { prompt: "Sent.", start: "keyframes/1.png" },
    };
  });
  await video.resumePending();
  assert.equal((await finished(id)).status, "done");
  assert.equal((await shot(id)).clip.takes[0].model, "old/model");
});

test("a missing first frame stops the clip with a plain message", async () => {
  const id = await film({ shots: [{ ...SHOT, frame: picture("keyframes/gone.png"), clip: emptyClip() }] });
  await video.start(id, 1);
  await finished(id);
  assert.match((await shot(id)).clip.error, /first frame is missing/i);
});

test("a frame too small for the model fails fast with a plain message, not fal's raw error", async () => {
  const id = await ready();
  fs.writeFileSync(assetPath(id, "keyframes/1.png"), mockImage(100, 150)); // below MIN_CLIP_FRAME_PX on both sides
  await video.start(id, 1);
  await finished(id);
  assert.match((await shot(id)).clip.error, /only 100×150px, needs at least 300×300/);
});

test("using an earlier take needs a take that exists", async () => {
  const id = await ready({ clip: clipOf("clips/a.mp4") });
  await assert.rejects(video.action(id, 1, { action: "use", file: "clips/other.mp4" }), e => e.status === 404);
  await video.action(id, 1, { action: "approve" });
  assert.equal((await shot(id)).clip.status, "approved");
});

// ---------- export ----------
const exportFilm = async (extra = {}) =>
  await film(
    {
      shots: [
        {
          ...SHOT,
          label: "The deal",
          vo: "HANK: Deal.",
          frame: picture("keyframes/1.png"),
          clip: clipOf("clips/a.mp4"),
        },
        { ...SHOT, id: 2, label: "No clip", frame: picture("keyframes/2.png"), clip: emptyClip() },
        { ...SHOT, id: 3, label: "Nothing", frame: emptyFrame(), clip: emptyClip() },
      ],
      ...extra,
    },
    ["clips/a.mp4", "keyframes/1.png", "keyframes/2.png"],
  );

test("export numbers files in cut order and copies a clip exactly as generated", async () => {
  const id = await exportFilm(),
    r = await exportProject(id);
  assert.ok(r.files.includes("01_the-deal.mp4"), r.files.join());
  assert.deepEqual(
    fs.readFileSync(path.join(r.folder, "01_the-deal.mp4")),
    fs.readFileSync(assetPath(id, "clips/a.mp4")),
  );
  assert.equal((await loadProject(id)).lastExport.folder, r.folder);
});

test("export says which shots are placeholders or missing instead of hiding them", async () => {
  const r = await exportProject(await exportFilm());
  assert.deepEqual(r.placeholders, [2]);
  assert.deepEqual(r.missing, [3]);
  const list = fs.readFileSync(path.join(r.folder, "shot_list.txt"), "utf8");
  assert.match(list, /PLACEHOLDER/);
  assert.match(list, /MISSING/);
});

test("the shot list carries each voiceover line", async () => {
  const r = await exportProject(await exportFilm());
  assert.match(fs.readFileSync(path.join(r.folder, "shot_list.txt"), "utf8"), /VO: HANK: Deal\./);
});

test("the song goes first", async () => {
  const id = await film({ song: { file: "song.mp3" }, shots: [] }, ["song.mp3"]);
  assert.ok((await exportProject(id)).files.includes("00_song.mp3"));
});

test("a still is a clip with ffmpeg and the picture without it", { skip: !hasFfmpeg() && "needs ffmpeg" }, async () => {
  const id = await film({ shots: [{ ...SHOT, tier: "still", frame: picture("keyframes/1.png"), clip: emptyClip() }] }, [
    "keyframes/1.png",
  ]);
  const r = await exportProject(id);
  assert.ok(r.files.includes("01_one.mp4"), r.files.join());
  assert.ok(fs.statSync(path.join(r.folder, "01_one.mp4")).size > 0);
  assert.deepEqual(r.placeholders, []);
});

test("exporting twice never overwrites the first folder's clips", async () => {
  const id = await exportFilm(),
    first = await exportProject(id);
  const before = fs.readFileSync(path.join(first.folder, "01_the-deal.mp4"));
  await exportProject(id);
  assert.deepEqual(fs.readFileSync(path.join(first.folder, "01_the-deal.mp4")), before);
});

// ---------- what the services send back ----------
test("a reply with no video stops with a plain message", () => {
  assert.throws(
    () => outside(FalResult, { images: [] }, "fal", "a result with no video"),
    e => e.provider === "fal" && /no video/.test(e.message),
  );
  assert.equal(outside(FalResult, { video: { url: "https://x" } }, "fal", "x").video.url, "https://x");
});

test("a job with no number can't be picked up after a restart, so it stops", () =>
  assert.throws(() => outside(FalSubmission, {}, "fal", "a job number"), /job number/));

// Verified against the live generateContent API rather than trusting an earlier "nothing to key a call on"
// finding — the reply really does carry a responseId, on a blocked reply (no image, no error) too.
test("Gemini's real reply shape: responseId comes through even with no image", () => {
  const blocked = outside(
    GeminiReply,
    { promptFeedback: { blockReason: "SAFETY" }, responseId: "r-1" },
    "Gemini",
    "a reply",
  );
  assert.equal(blocked.responseId, "r-1");
  assert.equal(blocked.candidates, undefined);
  const withImage = outside(
    GeminiReply,
    {
      candidates: [{ content: { parts: [{ inlineData: { data: "AA==", mimeType: "image/png" } }] } }],
      responseId: "r-2",
    },
    "Gemini",
    "a reply",
  );
  assert.equal(withImage.responseId, "r-2");
});

// fal's status reply has no "error" field unless something went wrong. Requiring it made every real reply
// unreadable, so every clip was dropped while fal finished and billed it. These are fal's real replies from that night.
test("fal's real status replies are read: queued, in progress and done", () => {
  for (const reply of [
    { status: "IN_QUEUE", request_id: "r", logs: null, metrics: {}, queue_position: 0, user_queue_position: 0 },
    { status: "IN_PROGRESS", request_id: "r", logs: null, metrics: {} },
    { status: "COMPLETED", request_id: "r", logs: null, metrics: { inference_time: 118.6 } },
  ])
    assert.equal(outside(FalStatus, reply, "fal", "a status").status, reply.status);
});

test("a shot whose take is still on fal can't be sent again, so it isn't paid for twice", async () => {
  const id = await film(
    {
      shots: [
        {
          id: 1,
          label: "Walk",
          tier: "hero",
          dur: 3,
          motion: "He walks.",
          frame: { ...emptyFrame(), file: "keyframes/1.png", status: "approved" },
          clip: emptyClip(),
        },
      ],
    },
    ["keyframes/1.png"],
  );
  await mutate(id, p => {
    p.shots[0].clip.pending = {
      sub: { request_id: "r" },
      modelId: "m",
      key: "hero",
      billed: 3,
      cost: 0.34,
      req: {},
      at: new Date().toISOString(),
    };
  });
  await assert.rejects(async () => await video.start(id, 1), /still on fal/);
});
