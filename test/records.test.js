// Run with: npm test
// Every generation leaves a complete record, every decision leaves an outcome, and the real rewrite
// rate can be read from plan versions and prompt edits. Runs against a throwaway film on its own PGlite instance.
import { film, shot } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emptyFrame, emptyClip, loadProject, saveFromPage, mutate } from "../server/services/projects.js";
import * as images from "../server/services/images.js";
import * as video from "../server/services/video.js";
import { applyPlanIfNew, planFile } from "../server/services/plans.js";
import { writeJsonFile } from "../server/lib/fsx.js";
import {
  listGenerations,
  listOutcomes,
  listPlanVersions,
  listPromptEdits,
  insertPromptEdit,
  EDIT_MERGE_MS,
} from "../server/store/records.js";
import { REJECT_TAGS } from "../shared/reject.js";

const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };
const fresh = () => film({ shots: [{ ...SHOT, frame: emptyFrame(), clip: emptyClip() }] });
const kinds = async id => (await listOutcomes(id)).map(o => o.kind);
async function finished(id) {
  while (video.listJobs(id).some(j => j.status === "running")) await new Promise(r => setImmediate(r));
}

// ---------- the funnel ----------
test("addSpend is private to projects.ts, so no generator can charge without leaving a record", () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = ["server", "mcp", "shared"].flatMap(function walk(d) {
    return fs
      .readdirSync(path.join(root, d), { withFileTypes: true })
      .flatMap(e =>
        e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".ts") ? [path.join(d, e.name)] : [],
      );
  });
  const using = files.filter(f => /\baddSpend\(/.test(fs.readFileSync(path.join(root, f), "utf8")));
  assert.deepEqual(using, [path.join("server", "services", "projects.ts")]);
  const exported = fs.readFileSync(path.join(root, "server/services/projects.ts"), "utf8");
  assert.doesNotMatch(exported, /export function addSpend/);
});

test("a new picture leaves a complete generation record", async () => {
  const id = await fresh();
  await images.generate(id, "kf", 1);
  const [g, ...more] = await listGenerations(id);
  assert.equal(more.length, 0);
  assert.equal(g.kind, "kf");
  assert.equal(g.item_id, "1");
  assert.equal(g.mode, "new");
  assert.match(g.prompt, /A room\./);
  assert.equal(g.provider, "gemini");
  assert.ok(g.model);
  assert.ok(g.params.aspect);
  assert.equal(g.mock, true);
  assert.equal(g.cost, 0); // test mode charges nothing
  assert.equal(g.output_file, (await shot(id)).frame.file);
  assert.match(g.output_sha256, /^[0-9a-f]{64}$/);
  assert.ok(g.seconds >= 0 && Date.parse(g.started) <= Date.parse(g.finished));
});

test("a small fix records the fix text and counts the earlier result as small-fixed", async () => {
  const id = await fresh();
  await images.generate(id, "kf", 1);
  const first = (await shot(id)).frame.file;
  await images.generate(id, "kf", 1, { mode: "edit", note: "brighter lamp" });
  const gens = await listGenerations(id);
  assert.deepEqual(
    gens.map(g => [g.mode, g.fix_text]),
    [
      ["new", null],
      ["edit", "brighter lamp"],
    ],
  );
  const o = (await listOutcomes(id)).find(x => x.kind === "small-fixed");
  assert.equal(o.file, first);
});

test("generating again over an unapproved result is an implicit reject (replaced)", async () => {
  const id = await fresh();
  await images.generate(id, "kf", 1);
  const first = (await shot(id)).frame.file;
  await images.generate(id, "kf", 1);
  const o = (await listOutcomes(id)).find(x => x.kind === "replaced");
  assert.equal(o.file, first);
  assert.equal(o.item_kind, "kf");
});

test("a sheet generation is recorded as a sheet", async () => {
  const id = await film({ character: { name: "Ren", sheetPrompt: "Ren, a pilot." } });
  await images.generateSheet(id, "sheet", "main");
  const [g] = await listGenerations(id);
  assert.equal(g.kind, "sheet");
  assert.equal(g.item_id, "main");
});

// ---------- failed generations ----------
test("a failed picture still leaves a generation row: no output, no charge, the error kept", async () => {
  const id = await film({
    shots: [{ ...SHOT, refs: [{ file: "refs/gone.png" }], frame: emptyFrame(), clip: emptyClip() }],
  });
  await assert.rejects(() => images.generate(id, "kf", 1));
  const [g, ...more] = await listGenerations(id);
  assert.equal(more.length, 0);
  assert.equal(g.kind, "kf");
  assert.equal(g.item_id, "1");
  assert.equal(g.cost, 0);
  assert.equal(g.output_file, null);
  assert.equal(g.output_sha256, null);
  assert.match(g.error, /missing/);
  assert.equal(g.provider, "gemini");
  assert.equal(g.request_id, null); // this failure never reached a provider, so none was given
});

test("a failed sheet still leaves a generation row", async () => {
  const id = await film({
    character: { name: "Ren", sheetPrompt: "Ren, a pilot.", sheetRefs: ["file:refs/gone.png"] },
  });
  await assert.rejects(() => images.generateSheet(id, "sheet", "main"));
  const [g] = await listGenerations(id);
  assert.equal(g.kind, "sheet");
  assert.equal(g.item_id, "main");
  assert.equal(g.cost, 0);
  assert.equal(g.output_file, null);
  assert.match(g.error, /missing/);
});

test("a failed clip still leaves a generation row and charges nothing", async () => {
  const id = await film({
    shots: [
      {
        ...SHOT,
        frame: {
          ...emptyFrame(),
          file: "keyframes/gone.png",
          status: "approved",
          versions: [{ file: "keyframes/gone.png" }],
        },
        clip: emptyClip(),
      },
    ],
  });
  await video.start(id, 1);
  await finished(id);
  const [g] = (await listGenerations(id)).filter(x => x.kind === "clip");
  assert.equal(g.item_id, "1");
  assert.equal(g.provider, "fal");
  assert.equal(g.cost, 0);
  assert.equal(g.output_file, null);
  assert.match(g.error, /first frame is missing/i);
});

test("a clip still running on fal leaves no failed row yet: it may still finish and bill", async () => {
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
  assert.equal((await listGenerations(id)).filter(x => x.kind === "clip").length, 0);
});

test("a clip generation records the model, frames and tier", async () => {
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
  const [g] = (await listGenerations(id)).filter(x => x.kind === "clip");
  assert.equal(g.item_id, "1");
  assert.equal(g.tier, "standard");
  assert.equal(g.provider, "fal");
  assert.ok(g.model);
  assert.equal(g.inputs[0].role, "first frame");
  assert.match(g.inputs[0].sha256, /^[0-9a-f]{64}$/);
  assert.ok(g.params.duration > 0);
  assert.equal(g.output_file, (await shot(id)).clip.file);
});

// ---------- outcomes ----------
test("approve, unapprove, restore and clear each leave an outcome with the decision time", async () => {
  const id = await fresh();
  await images.generate(id, "kf", 1);
  const file = (await shot(id)).frame.file;
  await images.action(id, "kf", 1, { action: "approve" });
  await images.action(id, "kf", 1, { action: "unapprove" });
  await images.action(id, "kf", 1, { action: "restore", file });
  await images.action(id, "kf", 1, { action: "clear" });
  assert.deepEqual(await kinds(id), ["approved", "unapproved", "restored", "cleared"]);
  const [approved] = await listOutcomes(id);
  const [g] = await listGenerations(id);
  assert.equal(String(approved.generation_id), String(g.id));
  assert.ok(Number(approved.ms_since_ready) >= 0);
});

test("Reject carries its reason in the same request; it's required, saved verbatim, and recorded at once", async () => {
  const id = await fresh();
  await images.generate(id, "kf", 1);
  const file = (await shot(id)).frame.file;
  await images.action(id, "kf", 1, { action: "approve" });
  await assert.rejects(images.action(id, "kf", 1, { action: "reject" }), /needs a reason/);
  await assert.rejects(images.action(id, "kf", 1, { action: "reject", reason: "   " }), /needs a reason/);
  // Refused without a reason: the picture is never left rejected with nothing said about why.
  assert.equal((await shot(id)).frame.rejected ?? null, null);
  await images.action(id, "kf", 1, { action: "reject", reason: "wrong camera, too close" });
  const s = await shot(id);
  assert.equal(s.frame.status, "review");
  assert.equal(s.frame.rejected, file);
  const r = (await listOutcomes(id)).find(o => o.kind === "rejected");
  assert.equal(r.reason, "wrong camera, too close");
  // A new result is no longer the rejected one.
  await images.generate(id, "kf", 1);
  await assert.rejects(images.action(id, "kf", 1, { action: "reject" }), /needs a reason/);
});

test("a reason is saved on the picture itself, and Undo reject clears the mark", async () => {
  const id = await fresh();
  await images.generate(id, "kf", 1);
  const file = (await shot(id)).frame.file;
  await images.action(id, "kf", 1, { action: "reject", reason: "face/identity off-model" });
  assert.deepEqual((await shot(id)).frame.rejectReason, { reason: "face/identity off-model" });
  assert.equal((await shot(id)).frame.rejected, file);
  await images.action(id, "kf", 1, { action: "unreject" });
  const f = (await shot(id)).frame;
  assert.equal(f.rejected, null);
  assert.equal(f.rejectReason, null);
  assert.ok((await kinds(id)).includes("unrejected"));
  await assert.rejects(images.action(id, "kf", 1, { action: "unreject" }), /isn't rejected/);
});

test("a clip keeps its reject reason too", async () => {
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
  await assert.rejects(video.action(id, 1, { action: "reject" }), /needs a reason/);
  await video.action(id, 1, { action: "reject", reason: "motion/physics, stiff" });
  assert.deepEqual((await shot(id)).clip.rejectReason, { reason: "motion/physics, stiff" });
  await video.action(id, 1, { action: "unreject" });
  assert.equal((await shot(id)).clip.rejected, null);
  assert.equal((await shot(id)).clip.rejectReason, null);
});

test("Reject needs a picture; the quick tags are generic words, not saved values by themselves", async () => {
  const id = await fresh();
  await assert.rejects(images.action(id, "kf", 1, { action: "reject", reason: "style" }), /Nothing to reject/);
  assert.ok(REJECT_TAGS.length >= 5);
  assert.ok(REJECT_TAGS.every(t => typeof t === "string" && t.trim()));
});

test("a clip can be approved, rejected with a reason, and a take chosen", async () => {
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
  const clip = (await shot(id)).clip.file;
  await video.action(id, 1, { action: "approve" });
  await video.action(id, 1, { action: "reject", reason: "motion/physics, stiff" });
  assert.equal((await shot(id)).clip.rejected, clip);
  await video.action(id, 1, { action: "use", file: clip });
  assert.deepEqual(await kinds(id), ["approved", "rejected", "take-chosen"]);
  const r = (await listOutcomes(id)).find(o => o.kind === "rejected");
  assert.equal(r.reason, "motion/physics, stiff");
});

// ---------- prompt edits and plan versions ----------
const edit = (id, text) =>
  loadProject(id).then(p => {
    p.shots[0].prompt = text;
    return saveFromPage(id, p);
  });

test("typing in the prompt box saves one merged edit, and an unchanged save saves none", async () => {
  const id = await fresh();
  await images.generate(id, "kf", 1);
  await loadProject(id).then(p => saveFromPage(id, p)); // nothing typed
  await edit(id, "A room, bigger");
  await edit(id, "A room, bigger and darker");
  const edits = await listPromptEdits(id);
  assert.equal(edits.length, 1);
  assert.deepEqual([edits[0].before, edits[0].after, edits[0].by], ["A room.", "A room, bigger and darker", "human"]);
  assert.equal(edits[0].had_result, true);
  assert.equal(edits[0].field, "prompt");
});

test("an unrelated background change (a clip approval, generation...) never makes a same-tab autosave look stale", async () => {
  const id = await fresh();
  const mine = await loadProject(id); // what the page is about to save, read before the background action below
  mine.shots[0].prompt = "A room, bigger.";
  // Something else entirely happens in the same tab while that edit is in flight: a clip finishes and gets approved.
  // It bumps updatedAt and touches file-backed fields a page save never carries, but must not look like a conflict.
  await mutate(id, p => {
    p.shots[0].clip = { ...emptyClip(), file: "clips/1.mp4", status: "review" };
  });
  await saveFromPage(id, mine); // must not be refused as stale
  assert.equal((await loadProject(id)).shots[0].prompt, "A room, bigger.");
});

test("an edit a long while after the last one is its own edit", async () => {
  const row = {
    film: "x",
    itemKind: "kf",
    itemId: "1",
    field: "prompt",
    before: "a",
    after: "b",
    by: "human",
    hadResult: false,
  };
  const id = await fresh();
  const t0 = new Date("2026-11-19T10:00:00Z");
  await insertPromptEdit({ ...row, film: id }, t0);
  await insertPromptEdit({ ...row, film: id, after: "c" }, new Date(t0.getTime() + EDIT_MERGE_MS - 1000));
  await insertPromptEdit({ ...row, film: id, after: "d" }, new Date(t0.getTime() + 3 * EDIT_MERGE_MS));
  assert.equal((await listPromptEdits(id)).length, 2);
});

// Claude's plan, written straight to the film's plan file (the MCP's checks are tested elsewhere).
const publishPlan = (id, version, prompt) =>
  writeJsonFile(planFile(id), {
    version,
    author: "Claude",
    shots: [
      { id: 1, label: "One", action: "A room.", prompt, motion: "He turns.", tier: "standard", dur: 3, noChar: true },
    ],
  });

test("every Load stores the plan, and a prompt it changed after a result is a plan edit", async () => {
  const id = await film({ title: "Planned" });
  publishPlan(id, "v1", "First prompt.");
  await applyPlanIfNew(id, { force: true });
  assert.equal((await listPlanVersions(id)).length, 1);
  assert.equal((await listPromptEdits(id)).length, 0); // a first plan has nothing before it
  await images.generate(id, "kf", 1);
  publishPlan(id, "v2", "Second prompt.");
  await applyPlanIfNew(id, { force: true });
  const versions = await listPlanVersions(id);
  assert.equal(versions.length, 2);
  assert.equal(versions[1].plan.shots[0].prompt, "Second prompt.");
  const [e] = await listPromptEdits(id);
  assert.deepEqual(
    [e.by, e.before, e.after, e.had_result, e.plan_version],
    ["plan", "First prompt.", "Second prompt.", true, "v2"],
  );
});
