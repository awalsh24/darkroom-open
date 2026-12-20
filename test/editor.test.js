// Run with: npm test
// The Edit step's server side (server/services/editor.ts): the first timeline, voiceover lines and test-mode speech,
// saving, and real renders with transitions checked frame by frame. Runs against a throwaway folder, nothing spent.
import { film, raw, writeRaw } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { assetPath, emptyFrame, emptyClip, loadProject, projectDir } from "../server/services/projects.js";
import * as editor from "../server/services/editor.js";
import { hasFfmpeg } from "../server/services/exporter.js";
import {
  itemsOn,
  setTransition,
  itemById,
  len,
  CAM_PRESETS,
  mainTrack,
  DEFAULT_VOLUME,
  FPS,
  secondsToFrames,
} from "../shared/edit.js";
import { insertGeneration, listGenerations, listOutcomes } from "../server/store/records.js";
import { listEditHistory, writeEditDoc, readEditDoc } from "../server/store/films.js";
import { attackOffset, capPeak, TAKE_PEAK_CEILING_DB } from "../server/lib/media.js";
import { sizeOf } from "../shared/format.js";

const noFfmpeg = !hasFfmpeg() && "needs ffmpeg";

// A solid-color clip of `secs` seconds, so a frame's brightness says which clip it came from.
function clipFile(id, rel, color, secs) {
  const out = assetPath(id, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${color}:s=320x180:r=30`,
    "-t",
    String(secs),
    "-pix_fmt",
    "yuv420p",
    out,
  ]);
  return rel;
}

// `leadSecs` of real digital silence, then a loud tone for `toneSecs` - a file with a real attack to measure.
function attackFile(leadSecs, toneSecs) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-attack-")), "a.wav");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `anullsrc=r=44100:cl=mono:d=${leadSecs}`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:sample_rate=44100:duration=${toneSecs}`,
    "-filter_complex",
    "[0:a][1:a]concat=n=2:v=0:a=1",
    out,
  ]);
  return out;
}

// A real sine-tone audio file at a known frequency/length, saved into the film's own assets at `rel` - for
// testing the render's actual audio mixing (ducking, loudnorm), not just that it doesn't crash.
function toneFile(id, rel, freq, secs) {
  const out = assetPath(id, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${freq}:sample_rate=44100:duration=${secs}`,
    out,
  ]);
  return rel;
}
// The mean volume (dB) of a file (or a time slice of it, with `extra` ffmpeg args before -i), after any given
// audio filters - volumedetect writes its answer to stderr, which spawnSync hands back directly.
function meanVolumeDb(file, extra = [], filters = []) {
  // volumedetect prints at info level: -v error (used everywhere else to keep test output quiet) would hide its
  // own answer, so this one call needs the default verbosity.
  const r = spawnSync("ffmpeg", [
    "-hide_banner",
    ...extra,
    "-i",
    file,
    "-af",
    [...filters, "volumedetect"].join(","),
    "-f",
    "null",
    "-",
  ]);
  const out = r.stderr.toString();
  const m = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(out);
  return m ? parseFloat(m[1]) : null;
}

async function cutFilm() {
  const shot = (n, extra) => ({
    id: n,
    label: `Shot ${n}`,
    tier: "hero",
    dur: 2,
    frame: emptyFrame(),
    clip: emptyClip(),
    ...extra,
  });
  const id = await film({
    format: "16:9",
    title: "Cut film",
    cast: [{ id: "emperor", name: "The Emperor" }],
    shots: [
      shot(1, { vo: 'EMPEROR: "Kneel."' }),
      shot(2, { vo: 'EMPEROR: "I can unmake you." / REN: "Then say it."' }),
      shot(3, { vo: "—" }),
    ],
  });
  const p = await raw(id);
  p.character = { ...p.character, name: "Ren" };
  p.shots[0].clip = { ...emptyClip(), file: clipFile(id, "clips/1.mp4", "red", 2), status: "approved" };
  p.shots[1].clip = { ...emptyClip(), file: clipFile(id, "clips/2.mp4", "blue", 2), status: "approved" };
  p.shots[2].clip = { ...emptyClip(), file: clipFile(id, "clips/3.mp4", "white", 2), status: "review" };
  await writeRaw(p);
  return id;
}
// The average brightness (0-255) of the frame at time T in a rendered video.
function brightness(file, T) {
  const raw = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-ss",
    String(T),
    "-i",
    file,
    "-frames:v",
    "1",
    "-vf",
    "scale=1:1,format=gray",
    "-f",
    "rawvideo",
    "-",
  ]);
  return raw[0];
}
// A solid-color PNG, as a data URL - standing in for what the browser canvas would draw for one caption segment
// (preview.ts's textImages draws real words; here only the segment mechanism itself is under test).
function pngDataUrl(color, w, h) {
  const out = path.join(os.tmpdir(), `darkroom-test-${color}-${Date.now()}.png`);
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${color}:s=${w}x${h}`, "-frames:v", "1", out,
  ]); // prettier-ignore
  const b64 = fs.readFileSync(out).toString("base64");
  fs.rmSync(out, { force: true });
  return `data:image/png;base64,${b64}`;
}
async function rendered(id) {
  for (let i = 0; i < 400; i++) {
    const r = editor.renderStatus(id);
    if (r && r.status !== "running") return r;
    await new Promise(res => setTimeout(res, 50));
  }
  throw new Error("render took too long");
}

test("the first timeline is every clip in shot order, whole and uncut", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  const t = (await editor.getEdit(id)).timeline;
  const main = itemsOn(t, "v1");
  assert.deepEqual(
    main.map(i => [i.file, i.in, i.out]),
    [
      ["clips/1.mp4", 0, 2],
      ["clips/2.mp4", 0, 2],
      ["clips/3.mp4", 0, 2],
    ],
  );
  // Free tracks, no role names: 2 picture tracks above Main, 3 sound tracks below.
  assert.deepEqual(
    t.tracks.map(x => x.name),
    ["Text", "Overlay 1", "Overlay 2", "Main", "Audio 1", "Audio 2", "Audio 3"],
  );
});

test("the voiceover lines come from the shots, with who says each one", async () => {
  const id = await cutFilm();
  const lines = await editor.voiceLines(id);
  assert.deepEqual(
    lines.map(l => [l.n, l.speaker, l.charId, l.text]),
    [
      [1, "EMPEROR", "emperor", "Kneel."],
      [2, "EMPEROR", "emperor", "I can unmake you."],
      [2, "REN", "main", "Then say it."],
    ],
  );
});

test("a voiceover line in test mode lands in the library without spending", async () => {
  const id = await cutFilm();
  const r = await editor.makeVoice(id, { text: "Kneel.", voice: "mock-deep", shotId: 1 });
  assert.equal(r.media.origin, "vo");
  assert.ok(fs.existsSync(assetPath(id, r.media.file)));
  assert.equal((await loadProject(id)).spent, 0);
});

// ---------- captions: auto-transcribed from a voiceover (or any audio in the library) ----------
test("captions can be transcribed from any audio file already in the film", async () => {
  const id = await cutFilm();
  const r = await editor.makeVoice(id, { text: "Kneel and say it now.", voice: "mock-deep", shotId: 1 });
  const t = await editor.transcribeCaptions(id, { file: r.media.file });
  assert.ok(Array.isArray(t.words) && t.words.length > 0);
  for (const w of t.words) {
    assert.ok(w.text.trim().length > 0);
    assert.ok(w.end > w.start);
  }
  await assert.rejects(
    async () => await editor.transcribeCaptions(id, { file: "audio/not-a-real-file.mp3" }),
    /doesn't have/,
  );
});

// ---------- get_edit's compact view, edit_timeline and fit_audio ----------
test("getEditForClaude's compact view numbers main-track clips the same way clipLabel does", async () => {
  const id = await cutFilm();
  const compact = await editor.getEditForClaude(id);
  assert.equal(typeof compact.rev, "number");
  assert.ok(compact.view.some(line => line.startsWith("clip 1 (id ")));
  assert.ok(compact.view.some(line => line.startsWith("clip 3 (id ")));
  assert.equal(compact.view.length, 3); // three shots, nothing else on the timeline yet
  const detail = await editor.getEditForClaude(id, { detail: true });
  assert.deepEqual(detail, await editor.getEdit(id));
});

test("editStatus/historyEntry round-trip, a labelled page save, and a conflict message naming what changed", async () => {
  const id = await cutFilm();
  const a = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];
  // A first real write, so there's an entry before the one under test.
  await editor.saveTimeline(id, (await editor.getEdit(id)).timeline, "first save");

  // A page save can carry its own label, same as Claude's edit_timeline.
  const t1 = (await editor.getEdit(id)).timeline;
  itemById(t1, a.id).volume = 0.5;
  const saved = await editor.saveTimeline(id, t1, "lowered clip 1's volume");

  const status = await editor.editStatus(id, 5);
  assert.equal(status.rev, saved.rev);
  assert.equal(status.history[0].by, "human");
  assert.equal(status.history[0].label, "lowered clip 1's volume");

  // Undo/Redo's own fetch: the entry before this one, by id, with its full content.
  const prev = await editor.historyEntry(id, status.history[1].id);
  assert.equal(itemById(prev.doc, a.id).volume, 1, "the entry before the volume change still has the old value");

  // A save based on a rev that's since moved on names what changed, not just the number.
  await assert.rejects(
    async () => await editor.applyOps(id, saved.rev - 1, [{ op: "set", id: a.id, fields: { volume: 1 } }], "x"),
    /You \(another tab\) changed the edit \("lowered clip 1's volume"\)/,
  );
});

test("edit_timeline applies a batch atomically, refuses a stale baseRev, and labels the history", async () => {
  const id = await cutFilm();
  const before = await editor.getEditForClaude(id);
  const a = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];
  const r = await editor.applyOps(
    id,
    before.rev,
    [{ op: "trim", id: a.id, edge: "right", srcFrame: secondsToFrames(a.start + 1, FPS) }], // a frame of a's own 30fps source
    "cut clip 1's last 1s",
  );
  assert.equal(r.rev, before.rev + 1);
  const after = (await editor.getEdit(id)).timeline;
  assert.equal(len(itemById(after, a.id)), 1);

  // Stale base: refused, not silently applied against the newer revision, naming what changed.
  await assert.rejects(
    async () => await editor.applyOps(id, before.rev, [{ op: "set", id: a.id, fields: { volume: 0.5 } }], "x"),
    /Claude changed the edit \("cut clip 1's last 1s"\)/,
  );

  // A batch with one bad id is refused whole: nothing from it applies.
  await assert.rejects(
    async () =>
      await editor.applyOps(
        id,
        r.rev,
        [
          { op: "set", id: a.id, fields: { volume: 0.5 } },
          { op: "remove", id: "not-a-real-id" },
        ],
        "x",
      ),
    /No item/,
  );
  assert.equal(itemById((await editor.getEdit(id)).timeline, a.id).volume, 1, "the volume set never landed");

  const history = await listEditHistory(id, 5);
  assert.equal(history[0].by, "claude");
  assert.equal(history[0].label, "cut clip 1's last 1s");
});

test("edit_timeline's tie and untie ops, and reordering the tied clip through the same batch", async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
  const sfx = await editor.addSfx(id, { text: "x", kind: "effect", at: clip1.start });
  // untie, then tie again at a new offset, in one batch.
  let r = await editor.applyOps(
    id,
    sfx.rev,
    [
      { op: "untie", id: sfx.item.id },
      { op: "tie", id: sfx.item.id, to: clip1.id, offsetTlFrames: secondsToFrames(1, FPS) }, // 1s, as timeline frames
    ],
    "retie",
  );
  let t = itemById((await editor.getEdit(id)).timeline, sfx.item.id);
  assert.deepEqual(t.tie, { to: clip1.id, offset: 1 });
  assert.equal(t.start, clip1.start + 1);

  // tie refuses a non-audio id, or a target that isn't really a main-track item.
  await assert.rejects(
    editor.applyOps(id, r.rev, [{ op: "tie", id: clip1.id, to: clip1.id, offsetTlFrames: 0 }], "x"),
    /Can't tie/,
  );
  await assert.rejects(
    editor.applyOps(id, r.rev, [{ op: "tie", id: sfx.item.id, to: "ghost", offsetTlFrames: 0 }], "x"),
    /Can't tie/,
  );

  // Moving the tied clip itself (reorder) drags it along, through the same op set the page's own drag uses.
  r = await editor.applyOps(id, r.rev, [{ op: "reorder", ids: [clip1.id], index: 1 }], "move clip 1 after clip 2");
  const after = (await editor.getEdit(id)).timeline;
  const movedClip1 = itemById(after, clip1.id);
  t = itemById(after, sfx.item.id);
  assert.deepEqual(t.tie, { to: clip1.id, offset: 1 }, "the relationship itself is unchanged");
  assert.equal(t.start, movedClip1.start + 1, "but it followed the clip to its new place");
});

test("edit_timeline's move op on a tied item updates its offset instead of snapping back", async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
  const sfx = await editor.addSfx(id, { text: "x", kind: "effect", at: clip1.start, tieTo: clip1.id });
  await editor.applyOps(
    id,
    sfx.rev,
    [{ op: "move", id: sfx.item.id, tlFrame: secondsToFrames(clip1.start + 1.2, FPS) }],
    "nudge the sfx later",
  );
  const t = itemById((await editor.getEdit(id)).timeline, sfx.item.id);
  assert.equal(t.start, clip1.start + 1.2);
  assert.deepEqual(t.tie, { to: clip1.id, offset: 1.2 }, "the move updated the offset rather than reverting it");
});

test("fit_audio stretches, trims silence, splits and can slow the clip it's lining up with, in one write", async () => {
  const id = await cutFilm();
  const draft = await editor.makeAudioDraft(id, {
    text: "Kneel and say it now.",
    voice: "mock-deep",
    shotId: 1,
  });
  const base = (await editor.getEdit(id)).timeline.rev;
  const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];

  const r = await editor.fitAudio(
    id,
    base,
    draft.item.id,
    { stretch: 1.1, trimSilence: { start: 0.2 }, clipSpeed: { id: clip.id, speed: 0.9 } },
    "fit VO to shot 1",
  );
  const t = (await editor.getEdit(id)).timeline;
  assert.equal(itemById(t, draft.item.id).speed, 1.1);
  assert.equal(itemById(t, clip.id).speed, 0.9);
  assert.equal(r.rev, base + 1);

  // splitAt, separately: a second piece appears, keeping its own position.
  const vo = itemById(t, draft.item.id);
  const split = await editor.fitAudio(id, r.rev, draft.item.id, { splitAt: [vo.start + 0.5] }, "split VO");
  assert.equal(split.newItems.length, 1);
  const after = (await editor.getEdit(id)).timeline;
  assert.ok(itemById(after, draft.item.id));
  assert.ok(itemById(after, split.newItems[0]));

  // No fix at all, or fitting a non-audio item, is refused.
  await assert.rejects(
    async () => await editor.fitAudio(id, split.rev, draft.item.id, {}, "x"),
    /Give at least one fix/,
  );
  await assert.rejects(
    async () => await editor.fitAudio(id, split.rev, clip.id, { stretch: 1.1 }, "x"),
    /isn't an audio item/,
  );
});

// ---------- fit_audio's clipSpeed: real in-between frames below 0.9x ----------

test("fit_audio interpolates a clip slowed past 0.9x, keeping the original and recording a generation", async () => {
  const id = await cutFilm();
  const draft = await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-deep", shotId: 1 });
  const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];
  const originalFile = clip.file;

  const r = await editor.fitAudio(
    id,
    (await editor.getEdit(id)).timeline.rev,
    draft.item.id,
    { clipSpeed: { id: clip.id, speed: 0.7 } },
    "slow shot 1 for a long line",
  );
  assert.equal(r.interpolationError, undefined);
  const after = itemById((await editor.getEdit(id)).timeline, clip.id);
  assert.equal(after.speed, 0.7);
  assert.ok(after.interpolated, "a derived interpolated asset was recorded");
  assert.equal(after.interpolated.from, originalFile, "points back at the real original");
  assert.equal(after.interpolated.speed, 0.7);
  assert.notEqual(after.interpolated.file, originalFile, "a new file, never overwriting the original");
  assert.ok(fs.existsSync(assetPath(id, originalFile)), "the original is untouched");
  assert.ok(fs.existsSync(assetPath(id, after.interpolated.file)), "the derived asset was actually saved");

  const [g] = (await listGenerations(id)).filter(x => x.kind === "interpolate");
  assert.equal(g.provider, "fal");
  assert.equal(g.item_id, clip.id);
});

test("fit_audio never interpolates at 0.9x or above - only genuinely below the threshold", async () => {
  const id = await cutFilm();
  const draft = await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-deep", shotId: 1 });
  const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];
  await editor.fitAudio(
    id,
    (await editor.getEdit(id)).timeline.rev,
    draft.item.id,
    { clipSpeed: { id: clip.id, speed: 0.9 } },
    "x",
  );
  const after = itemById((await editor.getEdit(id)).timeline, clip.id);
  assert.equal(after.interpolated, undefined);
  assert.equal((await listGenerations(id)).filter(x => x.kind === "interpolate").length, 0);
});

test("fit_audio's speed change still applies even when interpolation itself can't afford to run", async () => {
  const id = await cutFilm();
  const p = await raw(id);
  p.budget = 0.01;
  p.spent = 1; // already well over, so any further spend is refused
  await writeRaw(p);
  const draft = await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-deep", shotId: 1 });
  const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];

  const r = await editor.fitAudio(
    id,
    (await editor.getEdit(id)).timeline.rev,
    draft.item.id,
    { clipSpeed: { id: clip.id, speed: 0.7 } },
    "slow shot 1",
  );
  assert.match(r.interpolationError, /budget/i);
  // The one thing this fix must never lose: the speed change itself still applied.
  const after = itemById((await editor.getEdit(id)).timeline, clip.id);
  assert.equal(after.speed, 0.7);
  assert.equal(after.interpolated, undefined);
});

test("normalizeEdit clears a stale interpolated asset the moment the speed it was made for changes", async () => {
  const id = await cutFilm();
  const draft = await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-deep", shotId: 1 });
  const clip = itemsOn((await editor.getEdit(id)).timeline, "v1")[0];
  await editor.fitAudio(
    id,
    (await editor.getEdit(id)).timeline.rev,
    draft.item.id,
    { clipSpeed: { id: clip.id, speed: 0.7 } },
    "slow it",
  );
  assert.ok(itemById((await editor.getEdit(id)).timeline, clip.id).interpolated);
  // An unrelated field change leaves it alone (still correctly matches its own file and speed).
  await editor.applyOps(
    id,
    (await editor.getEdit(id)).timeline.rev,
    [{ op: "set", id: clip.id, fields: { x: 0.1 } }],
    "nudge x",
  );
  assert.ok(itemById((await editor.getEdit(id)).timeline, clip.id).interpolated, "untouched by an unrelated field");
  // Changing the speed directly, bypassing fit_audio's own interpolation path, leaves the derived asset stale -
  // normalizeEdit (run by this very save) clears it rather than render against the wrong file.
  await editor.applyOps(
    id,
    (await editor.getEdit(id)).timeline.rev,
    [{ op: "set", id: clip.id, fields: { speed: 0.95 } }],
    "change speed directly",
  );
  assert.equal(itemById((await editor.getEdit(id)).timeline, clip.id).interpolated, null);
});

test("a voiceover draft keeps ElevenLabs' own word timing on the item, through normalizeEdit", async () => {
  const id = await cutFilm();
  const r = await editor.makeAudioDraft(id, {
    kind: "voiceover",
    text: "Kneel and say it now.",
    voice: "mock-deep",
    shotId: 1,
  });
  assert.deepEqual(
    r.item.words.map(w => w.text),
    ["Kneel", "and", "say", "it", "now."],
  );
  for (const w of r.item.words) assert.ok(w.end > w.start);
  // Still there after a full read-back through normalizeEdit (getEdit), not just on the fresh item.
  const t = (await editor.getEdit(id)).timeline;
  assert.deepEqual(itemById(t, r.item.id).words, r.item.words);
  // A sound effect never gets word timing (there are no words to time) - addSfx, not makeAudioDraft, generates
  // these now (the two kinds unified into one implementation).
  const sfx = await editor.addSfx(id, { text: "a door slam", kind: "effect", at: 0 });
  assert.equal(sfx.item.words, undefined);
});

// ---------- Claude's audio drafts ----------
test("a voiceover draft lands on a free audio track, role voice, lined up under its shot, never spending", async () => {
  const id = await cutFilm();
  const r = await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-deep", shotId: 1 });
  assert.equal(r.media.origin, "vo");
  assert.equal(r.item.claudeDraft, true);
  assert.equal(r.item.type, "audio");
  const t = (await editor.getEdit(id)).timeline;
  const tr = itemById(t, r.item.id);
  assert.equal(tr.claudeDraft, true);
  assert.equal(tr.role, "voice");
  const track = t.tracks.find(x => x.id === tr.track);
  assert.ok(!track.main, "never the main track");
  // Shot 1 sits at the start of the main track, so the draft lines up with it.
  assert.equal(tr.start, 0);
  assert.equal((await loadProject(id)).spent, 0);
});

test("two audio drafts under the same shot don't overlap: the second lands on a different track", async () => {
  const id = await cutFilm();
  const a = await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-deep", shotId: 1 });
  const b = await editor.makeAudioDraft(id, { text: "Again.", voice: "mock-deep", shotId: 1 });
  assert.notEqual(a.item.track, b.item.track);
  const t = (await editor.getEdit(id)).timeline;
  assert.equal(t.tracks.find(x => x.id === b.item.track).kind, "audio");
});

test("a voiceover draft needs its text and a voice", async () => {
  const id = await cutFilm();
  await assert.rejects(async () => await editor.makeAudioDraft(id, { text: "" }), /Type the line to say first/);
  await assert.rejects(async () => await editor.makeAudioDraft(id, { text: "Kneel." }), /Pick a voice/);
});

test("a voiceover draft whose generated file has no readable length is refused, not placed as a 1s guess", async () => {
  const id = await cutFilm();
  const oldPath = process.env.PATH;
  process.env.PATH = ""; // probe()'s ffprobe spawn can't be found, so it returns { dur: null }, as it does for a
  // corrupt or empty real ElevenLabs reply — this must never be papered over with a guessed length.
  try {
    await assert.rejects(
      async () => await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-deep" }),
      /couldn't read the generated audio's length/i,
    );
  } finally {
    process.env.PATH = oldPath;
  }
  // Nothing was placed: no claudeDraft item exists.
  const t = (await editor.getEdit(id)).timeline;
  assert.equal(t.items.filter(i => i.claudeDraft).length, 0);
});

test("addSfx's generated file is held to the same no-readable-length guard as a voiceover draft", async () => {
  const id = await cutFilm();
  const oldPath = process.env.PATH;
  process.env.PATH = "";
  try {
    await assert.rejects(
      async () => await editor.addSfx(id, { text: "a door slam", kind: "effect", at: 0 }),
      /couldn't read the generated audio's length/i,
    );
  } finally {
    process.env.PATH = oldPath;
  }
});

// ---------- ElevenLabs calls never left a generations row at all; this closes that gap ----------
test("a voiceover draft leaves a generations row with ElevenLabs' own request id", async () => {
  const id = await cutFilm();
  const r = await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-deep", shotId: 1 });
  const gens = await listGenerations(id);
  assert.equal(gens.length, 1);
  const [g] = gens;
  assert.equal(g.kind, "voiceover");
  assert.equal(g.provider, "elevenlabs");
  assert.equal(g.mode, "new");
  assert.equal(g.prompt, "Kneel.");
  assert.equal(g.cost, 0, "ElevenLabs spend is tracked by its own usage guard, not the dollar ledger");
  assert.equal(g.error, null);
  assert.equal(g.output_file, r.media.file);
  assert.match(g.output_sha256, /^[0-9a-f]{64}$/);
  // Checked for real against the live /v1/text-to-speech endpoint: it hands back a request-id header.
  // Test mode stands in for that with a fixed id, the same convention fal's mock request id uses.
  assert.equal(g.request_id, "mock");
});

test("a sound-effect draft leaves a generations row with no request id, because ElevenLabs genuinely gives none", async () => {
  const id = await cutFilm();
  await editor.addSfx(id, { text: "a heavy door slamming", kind: "effect", at: 0 });
  const [g] = await listGenerations(id);
  assert.equal(g.kind, "effect");
  assert.equal(g.provider, "elevenlabs");
  assert.equal(g.model, "eleven_text_to_sound_v3");
  // Checked for real against the live /v1/sound-generation endpoint: no request-id, history-item-id or any
  // other call-identifying header comes back (only character-cost is exposed) — null here is the honest answer,
  // not a guess, same as Gemini's request_id when its own reply never carried one.
  assert.equal(g.request_id, null);
});

test("a voiceover draft that fails leaves a generations row with the error and no draft placed", async () => {
  const id = await cutFilm();
  await assert.rejects(
    async () => await editor.makeAudioDraft(id, { text: "Kneel.", voice: "mock-fail", shotId: 1 }),
    /refused the key/,
  );
  const [g] = await listGenerations(id);
  assert.equal(g.kind, "voiceover");
  assert.equal(g.provider, "elevenlabs");
  assert.equal(g.cost, 0);
  assert.match(g.error, /refused the key/);
  assert.equal(g.output_file, null);
  // This ProviderError carries no request id (it's a plain refusal, not a reply ElevenLabs sent back), so null is
  // correct, not a gap.
  assert.equal(g.request_id, null);
  const t = (await editor.getEdit(id)).timeline;
  assert.equal(t.items.filter(i => i.claudeDraft).length, 0, "nothing was placed");
});

test("a sound-effect draft that fails also leaves a generations row", async () => {
  const id = await cutFilm();
  await assert.rejects(
    async () => await editor.addSfx(id, { text: "mock-fail-test a slam", kind: "effect", at: 0 }),
    /too small to be real audio/,
  );
  const [g] = await listGenerations(id);
  assert.equal(g.kind, "effect");
  assert.equal(g.provider, "elevenlabs");
  assert.match(g.error, /too small to be real audio/);
  assert.equal(g.output_file, null);
});

// ---------- voices belong to the character ----------

test("setVoice writes the lead's or a cast member's own ttsVoice, read back through getEdit", async () => {
  const id = await film({ cast: [{ id: "eel", name: "Eel" }] });
  await editor.setVoice(id, "main", { id: "v1", name: "Deep" });
  await editor.setVoice(id, "eel", { id: "v2", name: "Light" });
  const live = await loadProject(id);
  assert.deepEqual(live.character.ttsVoice, { id: "v1", name: "Deep" });
  assert.deepEqual(live.cast[0].ttsVoice, { id: "v2", name: "Light" });
  const t = (await editor.getEdit(id)).timeline;
  assert.deepEqual(t.voices.main, { id: "v1", name: "Deep" });
  assert.deepEqual(t.voices.eel, { id: "v2", name: "Light" });
});

// A charId matching no real character is a legacy speaker (the Voice tab's row for a vo line the cast has no
// match for, e.g. a narrator) - found via a real e2e failure: the Edit redesign's Voice tab keys these by
// "name:<speaker>", which setVoice used to refuse outright, leaving the tab's "Make" button stuck forever.
test("setVoice for an unmatched speaker stores a legacy voice on the film, never on a character", async () => {
  const id = await film({ cast: [{ id: "eel", name: "Eel" }] });
  const r = await editor.setVoice(id, "name:Narrator", { id: "v1", name: "Gravelly" });
  assert.deepEqual(r.voices["name:Narrator"], { id: "v1", name: "Gravelly" });
  const live = await loadProject(id);
  assert.deepEqual(live.legacyVoices, { "name:Narrator": { id: "v1", name: "Gravelly" } });
  assert.equal(live.character.ttsVoice, undefined);
  assert.equal(live.cast[0].ttsVoice, undefined);
  // Alongside a real character's own voice, both read back through the one map getEdit/the Voice tab shares.
  await editor.setVoice(id, "eel", { id: "v2", name: "Light" });
  const t = (await editor.getEdit(id)).timeline;
  assert.deepEqual(t.voices["name:Narrator"], { id: "v1", name: "Gravelly" });
  assert.deepEqual(t.voices.eel, { id: "v2", name: "Light" });
});

test("a film's old tl.voices migrates onto the cast for real, once, and leaves no voices key behind", async () => {
  const id = await film({ cast: [{ id: "eel", name: "Eel" }] });
  // Simulate a film from before voices moved onto the character: the Edit document's own voices map, set the old
  // way, with nothing on either character yet.
  const base = await editor.loadTimeline(id);
  await writeEditDoc(
    id,
    { ...base, voices: { main: { id: "old-main", name: "Old main" }, eel: { id: "old-eel", name: "Old eel" } } },
    { baseRev: base.rev ?? 0, by: "human", label: "legacy voices" },
  );
  const beforeRev = (await readEditDoc(id)).rev;

  // A real write happens, exactly once: the migration moves both entries onto the matching character and the
  // stored document's own voices key is gone afterward, not just empty.
  let t = (await editor.getEdit(id)).timeline;
  assert.deepEqual(t.voices, { main: { id: "old-main", name: "Old main" }, eel: { id: "old-eel", name: "Old eel" } });
  let live = await loadProject(id);
  assert.deepEqual(live.character.ttsVoice, { id: "old-main", name: "Old main" });
  assert.deepEqual(live.cast[0].ttsVoice, { id: "old-eel", name: "Old eel" });
  let stored = await readEditDoc(id);
  assert.equal(stored.voices, undefined);
  assert.equal(stored.rev, beforeRev + 1, "exactly one write happened");

  // The second read is a genuine no-op: nothing left to migrate, so no further write, same revision, same result.
  t = (await editor.getEdit(id)).timeline;
  assert.deepEqual(t.voices, { main: { id: "old-main", name: "Old main" }, eel: { id: "old-eel", name: "Old eel" } });
  stored = await readEditDoc(id);
  assert.equal(stored.voices, undefined);
  assert.equal(stored.rev, beforeRev + 1, "no second write");

  // Setting it again for real still works, straight onto the character, same as any film that was never legacy.
  await editor.setVoice(id, "eel", { id: "new-eel", name: "New eel" });
  live = await loadProject(id);
  assert.deepEqual(live.cast[0].ttsVoice, { id: "new-eel", name: "New eel" });
});

test("reset migrates legacy voices before discarding the Edit document that held them", async () => {
  const id = await film({ cast: [{ id: "eel", name: "Eel" }] });
  const base = await editor.loadTimeline(id);
  await writeEditDoc(
    id,
    { ...base, voices: { eel: { id: "old-eel", name: "Old eel" } } },
    {
      baseRev: base.rev ?? 0,
      by: "human",
      label: "legacy voice",
    },
  );
  // Reset without ever having called getEdit/loadTimeline for this film since the legacy write above.
  const r = await editor.reset(id);
  assert.deepEqual((await loadProject(id)).cast[0].ttsVoice, { id: "old-eel", name: "Old eel" });
  assert.deepEqual(r.timeline.voices.eel, { id: "old-eel", name: "Old eel" });
  assert.equal((await readEditDoc(id)).voices, undefined);
});

test("saveTimeline never persists a voices key, even if the page's own save carries one", async () => {
  const id = await film({ cast: [{ id: "eel", name: "Eel" }] });
  await editor.setVoice(id, "eel", { id: "v1", name: "Light" });
  const { timeline } = await editor.getEdit(id); // carries a freshly derived voices map, like the page would hold
  assert.ok(timeline.voices.eel);
  await editor.saveTimeline(id, timeline);
  assert.equal((await readEditDoc(id)).voices, undefined);
});

test("a film's legacy named audio tracks migrate roles onto their items, once, and get generic names", async () => {
  const id = await cutFilm();
  const base = await editor.loadTimeline(id); // the real shape to build a "legacy" doc from
  const legacyDoc = {
    ...base,
    tracks: base.tracks.map(tr =>
      tr.id === "a1"
        ? { ...tr, name: "Voiceover" }
        : tr.id === "a2"
          ? { ...tr, name: "Music" }
          : tr.id === "a3"
            ? { ...tr, name: "Sound effects" }
            : tr,
    ),
    items: [
      ...base.items,
      {
        id: "legacy-vo",
        track: "a1",
        type: "audio",
        file: "edit/vo.mp3",
        name: "x",
        start: 0,
        in: 0,
        out: 1,
        srcDur: 1,
      },
      {
        id: "legacy-role-stays",
        track: "a3", // "Sound effects" would map to "effect" by default
        type: "audio",
        file: "edit/sfx.mp3",
        name: "x",
        start: 0,
        in: 0,
        out: 1,
        srcDur: 1,
        role: "music", // already set: must never be overwritten by the track's own mapped role
      },
    ],
  };
  await writeEditDoc(id, legacyDoc, { baseRev: base.rev ?? 0, by: "human", label: "legacy tracks" });
  const beforeRev = (await readEditDoc(id)).rev;

  const t1 = (await editor.getEdit(id)).timeline;
  assert.equal(itemById(t1, "legacy-vo").role, "voice");
  assert.equal(itemById(t1, "legacy-role-stays").role, "music");
  assert.ok(!t1.tracks.some(tr => ["Voiceover", "Music", "Sound effects"].includes(tr.name)));
  let stored = await readEditDoc(id);
  assert.equal(stored.rev, beforeRev + 1, "exactly one write happened");

  // Second read: a genuine no-op - no track is named any of the three anymore, so there's nothing left to migrate.
  await editor.getEdit(id);
  stored = await readEditDoc(id);
  assert.equal(stored.rev, beforeRev + 1, "no second write");
});

// ---------- addSfx: hand-authored sound-effect/room-bed generation ----------

test("attackOffset: how far a real attack sits past a silent lead-in", { skip: noFfmpeg }, () => {
  // A measurement, not exact science: silencedetect's own boundary lands a few ms either side of the real cut.
  assert.ok(Math.abs(attackOffset(attackFile(2, 1)) - 2) < 0.05);
  // No lead-in at all: nothing to skip.
  assert.equal(attackOffset(attackFile(0, 1)), 0);
});

// Peaks of a buffer, measured the same way `capPeak` itself does (volumedetect needs a real file, not a pipe).
function peakOf(buffer) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-peak-test-")), "a.wav");
  fs.writeFileSync(tmp, buffer);
  const out = spawnSync("ffmpeg", ["-hide_banner", "-i", tmp, "-af", "volumedetect", "-f", "null", "-"]);
  const m = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(out.stderr.toString());
  return m ? parseFloat(m[1]) : null;
}

test(
  "capPeak brings a hot take down to the ceiling but leaves a quiet one alone (feature 12 bug fix)",
  { skip: noFfmpeg },
  () => {
    // sine's own default amplitude peaks around -18dB; +15dB on top puts it clearly over the ceiling.
    const hot = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=44100:duration=1",
      "-af",
      "volume=15dB",
      "-f",
      "wav",
      "-",
    ]);
    const capped = capPeak(hot, "wav");
    assert.notDeepEqual(capped, hot, "a take over the ceiling is re-encoded");
    const peak = peakOf(capped);
    assert.ok(
      peak !== null && peak <= TAKE_PEAK_CEILING_DB + 0.2,
      `capped peak ${peak}dB should be at or under the ceiling`,
    );

    // Already quiet (room-bed ballpark, well under the ceiling) - left untouched, byte for byte.
    const quiet = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=44100:duration=1",
      "-af",
      "volume=-40dB",
      "-f",
      "wav",
      "-",
    ]);
    assert.deepEqual(capPeak(quiet, "wav"), quiet);
  },
);

test("addSfx places an effect at its frame, tied to nothing, role and status set, never claudeDraft", async () => {
  const id = await cutFilm();
  const r = await editor.addSfx(id, { text: "a tiny metal clink", kind: "effect", at: 4 });
  assert.equal(r.item.role, "effect");
  assert.equal(r.item.status, "draft");
  assert.equal(r.item.prompt, "a tiny metal clink");
  assert.equal(r.item.claudeDraft, undefined);
  // The mock provider's audio is real digital silence, so the measured attack offset is 0: start lands exactly at.
  assert.equal(r.item.start, 4);
  const t = (await editor.getEdit(id)).timeline;
  const track = t.tracks.find(x => x.id === r.item.track);
  assert.equal(track.kind, "audio");
  assert.ok(!track.main, "never the main track");
});

test("addSfx ties a sound to a main-track clip, offset from its start", async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
  const r = await editor.addSfx(id, { text: "a door closes", kind: "effect", at: clip1.start + 1.5, tieTo: clip1.id });
  assert.deepEqual(r.item.tie, { to: clip1.id, offset: 1.5 });
});

test("addSfx refuses to tie to an item that isn't really there", async () => {
  const id = await cutFilm();
  await assert.rejects(editor.addSfx(id, { text: "x", kind: "effect", at: 0, tieTo: "ghost" }), /Can't tie/);
});

test("addSfx refuses an effect that comes back longer than the clip it's tied to, unless designed", async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0]; // cutFilm's shots are 2s long
  // Mock mode's silence() ignores durationSeconds and just sizes the file off the text's own length (~15
  // chars/second) - a long description is how a test actually gets a longer-than-the-clip result here.
  const longText = "a very long continuous mechanical droning clinking metallic sound";
  await assert.rejects(
    editor.addSfx(id, { text: longText, kind: "effect", at: clip1.start, tieTo: clip1.id }),
    /longer than the 2\.0s clip/,
  );
  // Nothing placed; the attempt still left a record.
  const t = (await editor.getEdit(id)).timeline;
  assert.equal(t.items.filter(i => i.role === "effect").length, 0);
  const [g] = await listGenerations(id);
  assert.match(g.error, /longer than the 2\.0s clip/);
  // designed: true is exactly for this - a sound meant to span clips.
  const r = await editor.addSfx(id, {
    text: longText,
    kind: "effect",
    at: clip1.start,
    tieTo: clip1.id,
    designed: true,
  });
  assert.equal(r.item.role, "effect");
});

test("addSfx never refuses a room bed for outlasting the clip it's tied to - the rule is effect-only", async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0]; // 2s long
  const r = await editor.addSfx(id, {
    text: "a long ambient hum",
    kind: "room",
    at: clip1.start,
    tieTo: clip1.id,
    durationSeconds: 30,
  });
  assert.equal(r.item.role, "room");
});

test("addSfx: a room bed loops, an effect doesn't, and each leaves a generation row of its own kind", async () => {
  const id = await cutFilm();
  await editor.addSfx(id, { text: "a quiet night hum", kind: "room", at: 0 });
  await editor.addSfx(id, { text: "a metal clink", kind: "effect", at: 0 });
  const gens = await listGenerations(id);
  assert.deepEqual(gens.map(g => g.kind).sort(), ["effect", "room"]);
  for (const g of gens) {
    assert.equal(g.provider, "elevenlabs");
    assert.equal(g.model, "eleven_text_to_sound_v3");
    assert.equal(g.cost, 0);
  }
});

test("addSfx needs real text and a real kind", async () => {
  const id = await cutFilm();
  await assert.rejects(editor.addSfx(id, { text: "  ", kind: "effect", at: 0 }), /Describe the sound/);
  await assert.rejects(editor.addSfx(id, { text: "x", kind: "music", at: 0 }), /kind must be/);
});

// ---------- addFoley: video-conditioned foley, one call per clip ----------

test("addFoley places one muted, tied foley take at the clip's own kept length", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
  const r = await editor.addFoley(id, clip1.id, { materialHint: "wood, metal" });
  assert.equal(r.items.length, 1);
  const it = r.items[0];
  assert.equal(it.role, "foley");
  assert.equal(it.status, "draft");
  assert.equal(it.muted, true, "starts muted so the user auditions it");
  assert.equal(it.claudeDraft, undefined, "not called as Claude's draft here");
  assert.equal(it.volume, DEFAULT_VOLUME.foley);
  assert.deepEqual(it.tie, { to: clip1.id, offset: 0 });
  assert.equal(it.start, clip1.start);
  assert.ok(Math.abs(len(it) - len(clip1)) < 0.05, `foley take should be ~${len(clip1)}s, got ${len(it)}s`);
  assert.ok(r.cost > 0);
  const [g] = (await listGenerations(id)).filter(x => x.kind === "foley");
  assert.equal(g.provider, "fal");
});

test(
  "addFoley handles a sub-1s trim: sends the clip's full source, places only the kept range",
  { skip: noFfmpeg },
  async () => {
    const id = await cutFilm();
    const t0 = (await editor.getEdit(id)).timeline;
    const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
    // Trim clip 1 (2s, speed 1, 30fps) down to a 0.3s sliver: [0.2, 0.5) of its own source. `at` is now the
    // target SOURCE FRAME directly, not a timeline-relative offset: f6 = 0.2s, f15 = 0.5s.
    await editor.applyOps(
      id,
      t0.rev ?? 0,
      [
        { op: "trim", id: clip1.id, edge: "left", srcFrame: secondsToFrames(0.2, FPS) },
        { op: "trim", id: clip1.id, edge: "right", srcFrame: secondsToFrames(0.5, FPS) },
      ],
      "trim clip 1 to a sliver",
    );
    const t1 = (await editor.getEdit(id)).timeline;
    const trimmed = itemById(t1, clip1.id);
    assert.ok(Math.abs(len(trimmed) - 0.3) < 0.01, `expected a ~0.3s kept clip, got ${len(trimmed)}s`);

    const r = await editor.addFoley(id, trimmed.id, { materialHint: "wood" });
    assert.equal(r.items.length, 1);
    const it = r.items[0];
    // The sent video was the clip's FULL 2s source, not the 0.3s trim - but the placed take is still exactly the
    // kept length, never the full source length.
    assert.ok(Math.abs(len(it) - 0.3) < 0.05, `expected a ~0.3s placed take, got ${len(it)}s`);
    assert.deepEqual(it.tie, { to: trimmed.id, offset: 0 });
  },
);

test("addFoley's numSamples places that many takes, each muted, on different tracks", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
  const r = await editor.addFoley(id, clip1.id, { numSamples: 3 });
  assert.equal(r.items.length, 3);
  assert.ok(r.items.every(it => it.muted === true));
  const tracks = new Set(r.items.map(it => it.track));
  assert.equal(tracks.size, 3, "each sample lands on its own free track");
  assert.ok(r.cost > 0, "the one real spend for the whole call, not per sample");
  const rows = (await listGenerations(id)).filter(x => x.kind === "foley");
  assert.equal(rows.length, 3, "one generation row per placed item, for traceability");
});

test("addFoley refuses a clip that isn't really on the main track", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  await assert.rejects(editor.addFoley(id, "not-a-real-id", {}), /isn't a clip on the main track/);
});

test("addFoley is refused over budget, before anything is sent or recorded", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  const p = await raw(id);
  p.budget = 0.01;
  p.spent = 1; // already well over, so any further spend is refused
  await writeRaw(p);
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
  await assert.rejects(editor.addFoley(id, clip1.id, {}), /budget/i);
  assert.equal((await listGenerations(id)).filter(x => x.kind === "foley").length, 0);
});

test("addFoley refuses MMAudio on a clip whose full source is over its 30s cap", async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemById(t0, itemsOn(t0, mainTrack(t0).id)[0].id);
  // A real 40s source isn't needed to prove this refusal: it's pure arithmetic on srcDur/speed, checked before
  // the clip is ever read or rendered - so srcDur is set directly, the same trust normalizeEdit already gives it.
  clip1.srcDur = 40;
  await writeEditDoc(id, t0, { baseRev: t0.rev ?? 0, by: "human", label: "test: set srcDur" });
  await assert.rejects(editor.addFoley(id, clip1.id, { model: "mmaudio" }), /MMAudio's 30s cap/);
});

// ---------- generateDialogueDraft: one scene, split by speaker ----------

test("chunkDialogue: groups stay under the real character and voice-id caps", () => {
  const line = (text, voiceId) => ({ text, voiceId });
  // Three lines, same voice, each under the cap alone but over it together.
  const long = editor.chunkDialogue([line("a".repeat(1200), "v1"), line("b".repeat(1200), "v1")]);
  assert.equal(long.length, 2);
  assert.ok(long.every(c => c.reduce((n, x) => n + x.text.length, 0) <= 2000));
  // 11 distinct voices: must split once the 11th would exceed the 10-voice cap, even though chars are tiny.
  const manyVoices = editor.chunkDialogue(Array.from({ length: 11 }, (_, i) => line("hi", `v${i}`)));
  assert.equal(manyVoices.length, 2);
  assert.equal(manyVoices[0].length, 10);
  assert.equal(manyVoices[1].length, 1);
  // Comfortably under both caps: stays in one call.
  assert.equal(editor.chunkDialogue([line("hi", "v1"), line("there", "v2")]).length, 1);
});

async function dialogueScene() {
  const id = await cutFilm();
  const p = await raw(id);
  p.shots[0].scene = "throne";
  p.shots[1].scene = "throne";
  await writeRaw(p);
  await editor.setVoice(id, "main", { id: "ren-voice", name: "Ren" });
  await editor.setVoice(id, "emperor", { id: "emperor-voice", name: "Emperor" });
  return id;
}

test("generateDialogueDraft places one tied, voiced draft per line, keeping word timing", async () => {
  const id = await dialogueScene();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id).find(i => String(i.shotId) === "1");
  const r = await editor.generateDialogueDraft(id, { scene: "throne" });
  // Shot 1 has one line, shot 2 has two (two different speakers): three lines placed in all.
  assert.equal(r.placed.length, 3);
  assert.deepEqual(r.skipped, []);
  const [first] = r.placed;
  assert.equal(first.speaker, "EMPEROR");
  assert.equal(first.item.role, "voice");
  assert.equal(first.item.status, "draft");
  assert.equal(first.item.prompt, "Kneel.");
  assert.deepEqual(first.item.tie, { to: clip1.id, offset: 0 });
  assert.equal(first.item.start, clip1.start);
  assert.ok(Array.isArray(first.item.words) && first.item.words.length > 0);
  assert.equal(first.item.claudeDraft, undefined);
  const t = (await editor.getEdit(id)).timeline;
  for (const { item } of r.placed) {
    const track = t.tracks.find(x => x.id === item.track);
    assert.ok(!track.main, "never the main track");
  }
  // Two lines under shot 2 land on different tracks, since both tie to the same clip's start.
  const underShot2 = r.placed.filter(x => String(x.shotId) === "2");
  assert.equal(underShot2.length, 2);
  assert.notEqual(underShot2[0].item.track, underShot2[1].item.track);
});

test("generateDialogueDraft skips a scene shot that's been cut from the edit, instead of refusing the whole scene", async () => {
  const id = await dialogueScene();
  const p = await raw(id);
  p.shots[1].scene = "elsewhere"; // only shot 1 carries "throne" now
  p.shots.push({
    id: 99,
    label: "Not in the cut",
    tier: "hero",
    dur: 2,
    scene: "throne",
    vo: 'EMPEROR: "Rise."',
    frame: p.shots[0].frame,
    clip: { file: null, status: "review" },
  });
  await writeRaw(p);
  const r = await editor.generateDialogueDraft(id, { scene: "throne" });
  // Shot 1's own "throne" line still generates; shot 99's is skipped and reported, never refuses the scene.
  assert.equal(r.placed.length, 1);
  assert.equal(r.placed[0].speaker, "EMPEROR");
  assert.equal(r.placed[0].item.prompt, "Kneel.");
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].shotId, 99);
  assert.equal(r.skipped[0].text, "Rise.");
  assert.match(r.skipped[0].reason, /cut from the edit/);
});

test("generateDialogueDraft refuses by name when a matched speaker has no voice set", async () => {
  const id = await cutFilm(); // no setVoice calls at all
  const p = await raw(id);
  p.shots[0].scene = "throne";
  await writeRaw(p);
  await assert.rejects(editor.generateDialogueDraft(id, { scene: "throne" }), /Emperor has no voice set yet/);
});

test("generateDialogueDraft skips a line with no matching cast member, and reports it", async () => {
  const id = await dialogueScene();
  const p = await raw(id);
  p.shots[0].vo = 'STRANGER: "Who goes there?"'; // no cast member named Stranger
  await writeRaw(p);
  const r = await editor.generateDialogueDraft(id, { scene: "throne" });
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].speaker, "STRANGER");
  // Only shot 2's two lines actually generated.
  assert.equal(r.placed.length, 2);
});

test("generateDialogueDraft needs a real scene", async () => {
  const id = await dialogueScene();
  await assert.rejects(editor.generateDialogueDraft(id, { scene: "" }), /Give a scene/);
  await assert.rejects(editor.generateDialogueDraft(id, { scene: "no-such-scene" }), /No shot has the scene/);
});

// ---------- get_sound / run_sound_pass / place_sound_at_frame ----------

async function soundPassFilm() {
  const shot = (n, extra) => ({
    id: n,
    label: `Shot ${n}`,
    tier: "hero",
    dur: 2,
    loc: "room",
    scene: "s1",
    frame: emptyFrame(),
    clip: emptyClip(),
    ...extra,
  });
  const id = await film({
    format: "16:9",
    title: "Sound pass film",
    locations: [
      {
        id: "room",
        name: "Room",
        desc: "",
        prompt: "",
        ambience: "a quiet hum",
        sceneAmbience: { s2: "a tense silence" },
      },
    ],
    cast: [{ id: "emperor", name: "The Emperor" }],
    shots: [
      shot(1, { vo: 'EMPEROR: "Kneel."' }),
      shot(2, { vo: 'EMPEROR: "I can unmake you." / REN: "Then say it."' }),
      shot(3, { scene: "s2", vo: "" }),
    ],
  });
  const p = await raw(id);
  p.character = { ...p.character, name: "Ren" };
  p.shots[0].clip = { ...emptyClip(), file: clipFile(id, "clips/1.mp4", "red", 2), status: "approved" };
  p.shots[1].clip = { ...emptyClip(), file: clipFile(id, "clips/2.mp4", "blue", 2), status: "approved" };
  p.shots[2].clip = { ...emptyClip(), file: clipFile(id, "clips/3.mp4", "green", 2), status: "approved" };
  await writeRaw(p);
  await editor.setVoice(id, "main", { id: "ren-voice", name: "Ren" });
  await editor.setVoice(id, "emperor", { id: "emperor-voice", name: "Emperor" });
  return id;
}

test("getSound groups the cut into scenes with resolved ambience, lines and existing sounds", async () => {
  const id = await soundPassFilm();
  const r = await editor.getSound(id);
  assert.equal(r.sound, "");
  assert.equal(r.scenes.length, 2);
  const [scene1, scene2] = r.scenes;
  assert.equal(scene1.scene, "s1");
  assert.equal(scene1.ambience, "a quiet hum");
  assert.equal(scene1.clips.length, 2);
  assert.equal(scene1.clips[0].lines.length, 1);
  assert.equal(scene1.clips[0].lines[0].speaker, "EMPEROR");
  assert.equal(scene1.clips[1].lines.length, 2);
  assert.deepEqual(scene1.clips[0].sounds, []);
  assert.equal(scene2.scene, "s2");
  assert.equal(scene2.ambience, "a tense silence", "the scene-level override wins over the location's default");
  assert.equal(scene2.clips.length, 1);
  assert.deepEqual(r.orphaned, []);
});

test("getSound groups shots across different camera angles of the same main location into one scene", async () => {
  // Mirrors a real film's shape: several angles of "room" (each its own location id, `set: "room"`), a
  // location-less shot that normalizes to "room" (the first non-anchor location, same as the film's own
  // default), then a second scene in a different main location reached through a two-step `set` chain
  // (an angle of "room-morning" that is itself an angle of nothing else).
  const shot = (n, extra) => ({
    id: n,
    label: `Shot ${n}`,
    tier: "hero",
    dur: 2,
    scene: "night",
    frame: emptyFrame(),
    clip: emptyClip(),
    ...extra,
  });
  const id = await film({
    format: "16:9",
    title: "Multi-angle sound film",
    locations: [
      { id: "room", name: "Room", desc: "", prompt: "", ambience: "wood creaks, cloth" },
      { id: "angle-a", name: "Angle A", desc: "", prompt: "", set: "room" },
      { id: "angle-b", name: "Angle B", desc: "", prompt: "", set: "room" },
      { id: "room-morning", name: "Room, morning", desc: "", prompt: "", ambience: "birdsong" },
    ],
    shots: [
      shot(1, { loc: "angle-a" }),
      shot(2, { loc: "angle-b" }),
      shot(3, { loc: undefined }), // normalizes to "room", the first non-anchor location
      shot(4, { loc: "angle-a" }),
      shot(5, { loc: "room-morning", scene: "morning" }),
    ],
  });
  const p = await raw(id);
  for (const [i, color] of [
    [0, "red"],
    [1, "blue"],
    [2, "green"],
    [3, "yellow"],
    [4, "white"],
  ])
    p.shots[i].clip = { ...emptyClip(), file: clipFile(id, `clips/${i + 1}.mp4`, color, 2), status: "approved" };
  await writeRaw(p);

  const r = await editor.getSound(id);
  assert.equal(
    r.scenes.length,
    2,
    "every angle of room stays one scene; only the main-location change starts a new one",
  );
  const [night, morning] = r.scenes;
  assert.equal(night.location, "room");
  assert.equal(night.ambience, "wood creaks, cloth");
  assert.equal(night.clips.length, 4);
  assert.equal(morning.location, "room-morning");
  assert.equal(morning.ambience, "birdsong");
  assert.equal(morning.clips.length, 1);
});

test("runSoundPass refuses with no Sound field set, then places one room per scene and every scene's dialogue, idempotently", async () => {
  const id = await soundPassFilm();
  await assert.rejects(editor.runSoundPass(id), /Set the film's Sound field/);
  const p = await raw(id);
  p.sound = "Intimate, full foley.";
  await writeRaw(p);

  const r = await editor.runSoundPass(id);
  assert.equal(r.rooms.length, 2, "one room bed per scene (s1 and s2)");
  assert.deepEqual(r.rooms.map(x => x.item.prompt).sort(), ["a quiet hum", "a tense silence"]);
  assert.equal(r.dialogue.length, 3, "shot 1's one line plus shot 2's two lines; s2 has no lines");
  assert.equal(r.dialogueIssues.length, 0);
  assert.equal(r.skippedDialogue.length, 0);
  assert.equal(r.sound.scenes[0].clips[0].sounds.length, 2, "shot 1 now carries its room and its own line");

  // Idempotent: nothing left to do, so a second run generates nothing new.
  const r2 = await editor.runSoundPass(id);
  assert.equal(r2.rooms.length, 0);
  assert.equal(r2.dialogue.length, 0);
});

test("runSoundPass reports lines it can't generate dialogue for (no scene tag) without failing the pass", async () => {
  const id = await soundPassFilm();
  const p = await raw(id);
  p.sound = "x";
  p.shots[2].scene = null; // s2's shot now has no scene tag at all
  p.shots[2].vo = 'EMPEROR: "Rise."';
  await writeRaw(p);
  const r = await editor.runSoundPass(id);
  assert.equal(r.skippedDialogue.length, 1);
  assert.match(r.skippedDialogue[0].reason, /no scene tag/);
});

test("placeSoundAtFrame repositions a sound using its own measured attack offset, keeping its tie current", async () => {
  const id = await cutFilm();
  const t0 = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
  const sfx = await editor.addSfx(id, { text: "x", kind: "effect", at: 0, tieTo: clip1.id });
  // Mock audio is real digital silence, so the measured attack offset is 0: placing it at frame 30 (1s @ 30fps)
  // lands exactly there.
  await editor.placeSoundAtFrame(id, { itemId: sfx.item.id, tlFrame: secondsToFrames(1, FPS), baseRev: sfx.rev });
  const t = itemById((await editor.getEdit(id)).timeline, sfx.item.id);
  assert.equal(t.start, 1);
  assert.deepEqual(t.tie, { to: clip1.id, offset: 1 });
});

test("placeSoundAtFrame refuses an unknown item", async () => {
  const id = await cutFilm();
  await assert.rejects(editor.placeSoundAtFrame(id, { itemId: "ghost", tlFrame: 1, baseRev: 0 }), /No item/);
});

// ---------- approval, rejection and flags ----------

test("setSoundStatus: Claude can reject with a reason, recorded as an outcome, but never approve", async () => {
  const id = await cutFilm();
  const sfx = await editor.addSfx(id, { text: "x", kind: "effect", at: 0 });
  await assert.rejects(
    editor.setSoundStatus(id, { itemId: sfx.item.id, status: "approved", by: "claude" }),
    /only the user can approve/,
  );
  // Nothing changed: still a draft.
  assert.equal(itemById((await editor.getEdit(id)).timeline, sfx.item.id).status, "draft");

  const r = await editor.setSoundStatus(id, {
    itemId: sfx.item.id,
    status: "rejected",
    reason: "wrong material",
    by: "claude",
  });
  assert.equal(r.item.status, "rejected");
  const outcomes = await listOutcomes(id);
  const rej = outcomes.find(o => o.item_id === sfx.item.id);
  assert.equal(rej.kind, "rejected");
  assert.equal(rej.item_kind, "sound");
  assert.equal(rej.reason, "wrong material");
});

test("setSoundStatus: the user can approve", async () => {
  const id = await cutFilm();
  const sfx = await editor.addSfx(id, { text: "x", kind: "effect", at: 0 });
  const r = await editor.setSoundStatus(id, { itemId: sfx.item.id, status: "approved", by: "human" });
  assert.equal(r.item.status, "approved");
});

test("setSoundStatus refuses a non-audio item", async () => {
  const id = await cutFilm();
  const t = (await editor.getEdit(id)).timeline;
  const clip1 = itemsOn(t, mainTrack(t).id)[0];
  await assert.rejects(
    editor.setSoundStatus(id, { itemId: clip1.id, status: "rejected", by: "claude" }),
    /isn't a sound/,
  );
});

test("edit_timeline's set op can flag or re-role a sound, but never its status", async () => {
  const id = await cutFilm();
  const sfx = await editor.addSfx(id, { text: "x", kind: "effect", at: 0 });
  await editor.applyOps(
    id,
    sfx.rev,
    [{ op: "set", id: sfx.item.id, fields: { flag: "not sure this is metal", role: "room" } }],
    "flag it",
  );
  const t = itemById((await editor.getEdit(id)).timeline, sfx.item.id);
  assert.equal(t.flag, "not sure this is metal");
  assert.equal(t.role, "room");
});

test("a saved timeline can only point at files the film has", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  const t = (await editor.getEdit(id)).timeline;
  t.items[0].file = "../../etc/passwd";
  await assert.rejects(async () => await editor.saveTimeline(id, t), /doesn't have/);
});

for (const [type, check] of [
  ["dissolve", b => b > 40 && b < 200], // red and blue mixed: neither the red nor the blue alone
  ["black", b => b < 20],
  ["white", b => b > 200],
]) {
  test(`a ${type} transition renders the way the preview draws it`, { skip: noFfmpeg }, async () => {
    const id = await cutFilm();
    const t = (await editor.getEdit(id)).timeline;
    setTransition(t, itemById(t, itemsOn(t, "v1")[1].id), { type, dur: 1 });
    await editor.saveTimeline(id, t);
    const cut = itemsOn((await editor.getEdit(id)).timeline, "v1")[1].start;
    await editor.startRender(id);
    const r = await rendered(id);
    assert.equal(r.status, "done", r.message);
    const out = path.join(projectDir(id), r.file);
    assert.ok(Math.abs(r.seconds - 5) < 0.05, `three 2 s clips with a 1 s overlap are 5 s, got ${r.seconds}`);
    const mid = brightness(out, cut + 0.5);
    assert.ok(check(mid), `${type}: the middle of the transition was ${mid}`);
    assert.ok(brightness(out, 0.5) > 20, "the first clip shows before the transition");
    assert.ok((await loadProject(id)).final, "the render becomes the film's final video, for Post");
  });
}

test("a clip cut with ⌘B renders exactly to its new length", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  const t = (await editor.getEdit(id)).timeline;
  const first = itemsOn(t, "v1")[0];
  first.out = 1;
  await editor.saveTimeline(id, t);
  assert.equal(len(itemsOn((await editor.getEdit(id)).timeline, "v1")[0]), 1);
  await editor.startRender(id);
  const r = await rendered(id);
  assert.ok(Math.abs(r.seconds - 5) < 0.05);
});

test(
  "a push-in renders: a white square in the middle fills more of the frame by the end",
  { skip: noFfmpeg },
  async () => {
    const id = await cutFilm();
    const out = assetPath(id, "clips/1.mp4");
    execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=320x180:r=30", "-t", "2",
    "-vf", "drawbox=x=130:y=60:w=60:h=60:color=white:t=fill", "-pix_fmt", "yuv420p", out,
  ]); // prettier-ignore
    const t = (await editor.getEdit(id)).timeline;
    itemsOn(t, "v1")[0].move = { ...CAM_PRESETS.find(p => p[0] === "push")[2], to: { zoom: 2, x: 0, y: 0 } };
    await editor.saveTimeline(id, t);
    await editor.startRender(id);
    const r = await rendered(id);
    assert.equal(r.status, "done", r.message);
    const file = path.join(projectDir(id), r.file);
    const start = brightness(file, 0.05),
      late = brightness(file, 1.9);
    assert.ok(late > start * 2.5, `the square should fill about 4× the frame by the end: ${start} then ${late}`);
  },
);

// ---------- Claude's render checks ----------
test("render_frame returns one JPEG still of the cut at a timeline time", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  const r = await editor.renderFrame(id, 2.5); // inside shot 2 (blue, 2-4s)
  assert.equal(r.at, 2.5);
  assert.ok(r.image.length > 100);
  assert.deepEqual(r.image.subarray(0, 2), Buffer.from([0xff, 0xd8])); // a JPEG
  // Nothing left behind: the checks directory holds no leftover temp files.
  const dir = assetPath(id, "edit/.checks");
  assert.equal(fs.existsSync(dir) ? fs.readdirSync(dir).length : 0, 0);
});

test(
  "render_frames samples a range into one labelled contact sheet, capped by frame count",
  { skip: noFfmpeg },
  async () => {
    const id = await cutFilm();
    const r = await editor.renderFrames(id, 0, 2, 4); // shot 1, 4fps over 2s = 8 frames
    assert.equal(r.frames, 8);
    assert.equal(r.fps, 4);
    assert.deepEqual(r.image.subarray(0, 2), Buffer.from([0xff, 0xd8]));
    await assert.rejects(
      () => editor.renderFrames(id, 0, 30, 12), // 30 * 12 = 360 frames, far over the limit
      /over the 60-frame limit/,
    );
    const dir = assetPath(id, "edit/.checks");
    assert.equal(fs.existsSync(dir) ? fs.readdirSync(dir).length : 0, 0); // sampled frames are cleaned up after tiling
  },
);

test(
  "render_frames allows up to 24fps for an exact contact frame over a short window, 12fps over a longer one",
  { skip: noFfmpeg },
  async () => {
    const id = await cutFilm();
    const r = await editor.renderFrames(id, 0, 2, 24); // 2s window: the short-range cap applies
    assert.equal(r.fps, 24);
    assert.equal(r.frames, 48);
    const longer = await editor.renderFrames(id, 0, 3, 24); // >2.5s: falls back to the 12fps cap
    assert.equal(longer.fps, 12);
  },
);

test(
  "check_sound returns one image and a level per overlapping audio item (feature 12)",
  { skip: noFfmpeg },
  async () => {
    const id = await cutFilm();
    const t0 = (await editor.getEdit(id)).timeline;
    const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
    await editor.addSfx(id, { text: "a door closes", kind: "effect", at: clip1.start, tieTo: clip1.id });
    const r = await editor.checkSound(id, 0, 2);
    assert.deepEqual(r.image.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])); // PNG
    assert.equal(r.levels.length, 1);
    const [lv] = r.levels;
    assert.equal(lv.role, "effect");
    assert.deepEqual(lv.tie, { to: clip1.id, offset: 0 });
    assert.equal(typeof lv.meanDb, "number");
    assert.equal(typeof lv.peakDb, "number");
    await assert.rejects(editor.checkSound(id, 0, 30), /20s or less/);
  },
);

// Decodes a check_sound PNG to raw RGBA bytes - ffmpeg needs a real file, not a pipe, to read one back.
function decodeRgba(png, w, h) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-wave-")), "check.png");
  fs.writeFileSync(tmp, png);
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", tmp, "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
  assert.equal(raw.length, w * h * 4);
  return raw;
}
// How many rows of the wave strip (the image's bottom WAVE_HEIGHT rows) have at least one pixel that visibly
// contrasts with the strip's own background - the waveform's own drawn height, not just "something is here".
function waveRowSpan(raw, w) {
  const [bgR, bgG, bgB] = editor.WAVE_BG;
  const top = raw.length / 4 / w - editor.WAVE_HEIGHT;
  let rows = 0;
  for (let y = top; y < top + editor.WAVE_HEIGHT; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (Math.abs(raw[i] - bgR) + Math.abs(raw[i + 1] - bgG) + Math.abs(raw[i + 2] - bgB) > 30) {
        rows++;
        break;
      }
    }
  }
  return rows;
}

test(
  "check_sound's waveform is opaque with a contrasting line, and draws a louder take taller than a quiet one (feature 12 bug fix)",
  { skip: noFfmpeg },
  async () => {
    const id = await cutFilm();
    const t0 = (await editor.getEdit(id)).timeline;
    const clip1 = itemsOn(t0, mainTrack(t0).id)[0];
    const sfx = await editor.addSfx(id, { text: "room tone", kind: "effect", at: clip1.start, tieTo: clip1.id });
    // addSfx's mock generation is always digital silence - overwrite it with a real tone at a known level each
    // time, same length, so the waveform has something real to draw without touching the item's own in/out.
    const file = assetPath(id, sfx.item.file);
    // ffmpeg's sine source already peaks around -18dB on its own (checked directly), so `gainDb` is relative to
    // that, not an absolute target - -34dB and 12dB land the file's own peak at about -52dB and -6dB respectively.
    const setTone = gainDb =>
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=220:sample_rate=8000:duration=1",
        "-af",
        `volume=${gainDb}dB`,
        file,
      ]);
    const n = 4, // same n the 2s window below gets inside checkSound
      w = n * 160,
      h = 90 + editor.WAVE_HEIGHT;

    // A quiet bed, about -52dB - the same ballpark as a real room bed.
    setTone(-34);
    const quiet = await editor.checkSound(id, clip1.start, clip1.start + 2);
    const quietRaw = decodeRgba(quiet.image, w, h);
    for (let i = 3; i < quietRaw.length; i += 4)
      assert.equal(quietRaw[i], 255, "the strip must be fully opaque, never showwavespic's own transparent background");
    const quietRows = waveRowSpan(quietRaw, w);
    assert.ok(quietRows >= 1, "a quiet bed should still draw a visibly contrasting line, not vanish entirely");
    // A scale that saturates (e.g. log) draws a quiet bed almost as tall as the strip itself - caught here
    // directly, rather than only by comparing it to the loud take below.
    assert.ok(
      quietRows < editor.WAVE_HEIGHT * 0.2,
      `a quiet bed drew ${quietRows} of ${editor.WAVE_HEIGHT} rows tall - too saturated to read as quiet`,
    );

    // A loud transient, about -6dB - the same ballpark as a hot foley take.
    setTone(12);
    const loud = await editor.checkSound(id, clip1.start, clip1.start + 2);
    const loudRows = waveRowSpan(decodeRgba(loud.image, w, h), w);
    assert.ok(
      loudRows > quietRows * 4,
      `a loud take (${loudRows} rows tall) should read clearly taller than a quiet one (${quietRows} rows tall)`,
    );
  },
);

test("render_frames' zoom crops to a region and tiles it bigger (feature 12)", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  const plain = await editor.renderFrames(id, 0, 2, 4);
  const zoomed = await editor.renderFrames(id, 0, 2, 4, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  assert.equal(zoomed.frames, plain.frames);
  assert.equal(zoomed.zoomed, true);
  assert.equal(plain.zoomed, false);
  assert.deepEqual(zoomed.image.subarray(0, 2), Buffer.from([0xff, 0xd8]));
  // A zoomed sheet tiles each frame bigger (ZOOM_LONG_SIDE > LONG_SIDE), so its bytes differ meaningfully from
  // the unzoomed sheet's even though both sample the same range.
  assert.notEqual(zoomed.image.length, plain.image.length);
});

test(
  "render_clip writes a short file next to the edit's media, never adopted as library media",
  { skip: noFfmpeg },
  async () => {
    const id = await cutFilm();
    const r = await editor.renderClip(id, 1, 3);
    assert.equal(r.seconds, 2);
    const file = assetPath(id, r.file);
    assert.ok(fs.existsSync(file));
    assert.ok(Math.abs((editor.probe(file).dur || 0) - 2) < 0.2);
    // assets/edit/.checks is never scanned for new media: a loaded timeline must not gain a media entry for it.
    const lib = await editor.library(id);
    assert.ok(!lib.some(m => m.file === r.file));
    await assert.rejects(() => editor.renderClip(id, 0, 25), /20s or less/);
  },
);

// A bare clip generation row, enough to test kept/cut against.
const clipGeneration = (film, itemId, outputFile) =>
  insertGeneration({
    film,
    kind: "clip",
    itemId: String(itemId),
    mode: "new",
    prompt: "A shot.",
    provider: "fal",
    model: "test-model",
    params: {},
    inputs: [],
    cost: 0.1,
    started: new Date().toISOString(),
    finished: new Date().toISOString(),
    seconds: 1,
    outputFile,
    outputSha256: "a".repeat(64),
    mock: true,
  });

test("a render says which generated clips survived the cut and which didn't", { skip: noFfmpeg }, async () => {
  const id = await cutFilm();
  await clipGeneration(id, 1, "clips/1.mp4");
  await clipGeneration(id, 2, "clips/2.mp4");
  await clipGeneration(id, 3, "clips/3.mp4"); // on the timeline, but about to be cut
  await clipGeneration(id, 3, "clips/an-earlier-take.mp4"); // replaced before it ever reached the timeline
  const t = (await editor.getEdit(id)).timeline;
  t.items = t.items.filter(i => i.file !== "clips/3.mp4"); // shot 3 is removed from the cut
  await editor.saveTimeline(id, t);
  await editor.startRender(id);
  const r = await rendered(id);
  assert.equal(r.status, "done", r.message);
  const outcomes = await listOutcomes(id);
  const of = file => outcomes.filter(o => o.file === file).map(o => o.kind);
  assert.deepEqual(of("clips/1.mp4"), ["kept"]);
  assert.deepEqual(of("clips/2.mp4"), ["kept"]);
  assert.deepEqual(of("clips/3.mp4"), ["cut"]);
  assert.deepEqual(of("clips/an-earlier-take.mp4"), ["cut"]);
  const kept1 = outcomes.find(o => o.file === "clips/1.mp4");
  assert.match(kept1.note, /2s used in the final cut/);
});

// A caption's word-by-word highlight (feature: captions): one text item sent as several render segments
// (startRender's `texts`), each its own picture with its own real duration - stand-ins for what preview.ts's
// textImages actually draws (real words, highlight color), since that needs a browser canvas this test doesn't
// have. What's under test here is the render's own mechanism: that distinct segment pictures actually show at the
// right moments in the exported video, not any particular font or color.
test("a caption's word-by-word segments each show at their own moment in the render", { skip: noFfmpeg }, async () => {
  const id = await film({ format: "16:9", title: "Captioned film" });
  const t = (await editor.getEdit(id)).timeline;
  t.tracks.push({ id: "t1", kind: "text", name: "Text" });
  t.items.push({
    id: "cap",
    track: "t1",
    type: "text",
    file: null,
    name: "Caption",
    start: 0,
    in: 0,
    out: 3,
    speed: 1,
    srcDur: null,
    text: { content: "Hi there", highlight: "#ff0" },
    words: [
      { text: "Hi", start: 0, end: 1 },
      { text: "there", start: 2, end: 3 },
    ],
  });
  await editor.saveTimeline(id, t);
  const { w, h } = sizeOf({ format: "16:9" });
  const dark = pngDataUrl("black", w, h),
    bright = pngDataUrl("yellow", w, h);
  await editor.startRender(id, {
    texts: [
      {
        id: "cap",
        frames: [
          { image: bright, dur: 1 }, // "Hi" highlighted
          { image: dark, dur: 1 }, // the gap between words
          { image: bright, dur: 1 }, // "there" highlighted
        ],
      },
    ],
  });
  const r = await rendered(id);
  assert.equal(r.status, "done", r.message);
  const out = path.join(projectDir(id), r.file);
  assert.ok(Math.abs(r.seconds - 3) < 0.05);
  assert.ok(brightness(out, 0.5) > 150, "the first segment (highlighted) should be bright");
  assert.ok(brightness(out, 1.5) < 50, "the middle segment (the gap) should be dark");
  assert.ok(brightness(out, 2.5) > 150, "the last segment (highlighted) should be bright");
});

// ---------- export mixing: music ducks under voice, the mix is loudness-normalized ----------
test("export ducks music under voice, and leaves the mix near -14 LUFS", { skip: noFfmpeg }, async () => {
  const MUSIC_FREQ = 200,
    VOICE_FREQ = 2000;
  async function renderWith(withVoice) {
    const id = await film({ format: "16:9", title: "Mix test" });
    clipFile(id, "clips/1.mp4", "black", 6);
    toneFile(id, "edit/music.wav", MUSIC_FREQ, 6);
    if (withVoice) toneFile(id, "edit/voice.wav", VOICE_FREQ, 2);
    const t = await editor.loadTimeline(id); // no shots, so just the free default tracks, nothing on main yet
    const musicTrack = t.tracks.find(tr => tr.kind === "audio").id;
    const base = {
      speed: 1,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
      opacity: 1,
      scale: 1,
      x: 0,
      y: 0,
    };
    t.items.push({
      id: "m1",
      track: mainTrack(t).id,
      type: "video",
      file: "clips/1.mp4",
      name: "x",
      start: 0,
      in: 0,
      out: 6,
      srcDur: 6,
      hasAudio: false,
      ...base,
    });
    t.items.push({
      id: "mus",
      track: musicTrack,
      type: "audio",
      file: "edit/music.wav",
      name: "music",
      start: 0,
      in: 0,
      out: 6,
      srcDur: 6,
      hasAudio: true,
      role: "music",
      ...base,
    });
    if (withVoice)
      t.items.push({
        id: "voc",
        track: musicTrack,
        type: "audio",
        file: "edit/voice.wav",
        name: "voice",
        start: 2,
        in: 0,
        out: 2,
        srcDur: 2,
        hasAudio: true,
        role: "voice",
        ...base,
      });
    await editor.saveTimeline(id, t);
    const saved = (await editor.getEdit(id)).timeline;
    const out = assetPath(id, "edit/.checks/out.mp4");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const { args } = await editor.buildRenderArgs(id, saved, {}, out);
    execFileSync("ffmpeg", args);
    return out;
  }

  const withVoice = await renderWith(true);

  // Ducking, checked within one render (comparing two renders would also mix in loudnorm's own per-file
  // normalization, which legitimately differs once the overall loudness profile differs - not what's under
  // test here): isolate the music's own band (well below the voice tone's frequency) during the 2-4s overlap,
  // where the sidechain compressor should be pulling it down, versus 4-6s, where nothing is ducking it.
  const musicBand = startAt => meanVolumeDb(withVoice, ["-ss", String(startAt), "-t", "2"], ["lowpass=f=600"]);
  const musicDucked = musicBand(2),
    musicUnducked = musicBand(4);
  assert.ok(musicDucked != null && musicUnducked != null, "volumedetect should report a mean volume for both");
  assert.ok(
    musicDucked < musicUnducked - 3,
    `music should read noticeably quieter while voice plays: ${musicDucked} vs ${musicUnducked}`,
  );

  // loudnorm: the already-rendered mix should measure near -14 LUFS integrated.
  const measured = spawnSync("ffmpeg", ["-i", withVoice, "-af", "loudnorm=I=-14:print_format=json", "-f", "null", "-"]);
  const json = JSON.parse(/\{[\s\S]*\}/.exec(measured.stderr.toString())[0]);
  assert.ok(
    Math.abs(parseFloat(json.input_i) - -14) < 2,
    `the render's own integrated loudness should already be near -14 LUFS: ${json.input_i}`,
  );
});
