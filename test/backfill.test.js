// Run with: npm test
// History brought in from the old call logs, the spend lines, the film's current
// approvals and the git history of plan.json. Every row is marked backfilled; running again adds nothing; what could not
// be matched is counted and reported.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { emptyClip, emptyFrame } from "../server/services/projects.js";
import { mockImage } from "../server/providers/mock.js";
import { writeCall } from "../server/store/calls.js";
import { recordAsset } from "../server/store/assets.js";
import { addSpendLine } from "../server/store/films.js";
import { listGenerations, listOutcomes, listPlanVersions } from "../server/store/records.js";
import { backfillHistory } from "../server/services/backfill.js";

const sha = b => crypto.createHash("sha256").update(b).digest("hex");
const T0 = Date.parse("2026-11-10T10:00:00.000Z");
const iso = ms => new Date(T0 + ms).toISOString();

async function setup() {
  const pic = Buffer.concat([mockImage(), Buffer.from("one")]),
    pic2 = Buffer.concat([mockImage(), Buffer.from("two")]);
  const id = await film({
    shots: [
      {
        id: 1,
        label: "One",
        prompt: "A room.",
        motion: "He turns.",
        tier: "standard",
        dur: 3,
        noChar: true,
        frame: {
          ...emptyFrame(),
          file: "keyframes/shot-1.png",
          status: "approved",
          lastChange: iso(60000),
          versions: [{ file: "keyframes/shot-1.png", at: iso(5000) }],
        },
        clip: {
          ...emptyClip(),
          file: "clips/shot-1.mp4",
          status: "approved",
          takes: [{ file: "clips/shot-1.mp4", at: iso(120000), model: "kling" }],
        },
      },
      {
        id: 2,
        label: "Two",
        prompt: "A hall.",
        motion: "",
        tier: "standard",
        dur: 3,
        noChar: true,
        frame: {
          ...emptyFrame(),
          file: "keyframes/shot-2.png",
          status: "review",
          versions: [{ file: "keyframes/shot-2.png", at: iso(200000) }],
        },
        clip: emptyClip(),
      },
    ],
  });
  await recordAsset({
    film: id,
    path: "keyframes/shot-1.png",
    sha256: sha(pic),
    bytes: pic.length,
    mime: "image/png",
    created_at: iso(0),
  });
  // a call that made shot 1's picture: matched by the hash of what came back
  await writeCall(
    {
      film: id,
      at: iso(4000),
      provider: "gemini",
      model: "nano",
      purpose: "new kf 1",
      seconds: 3.5,
      body: {
        sent: [
          { text: "Draw the room." },
          { text: "Style rules." },
          { inlineData: { mimeType: "image/png", data: pic2.toString("base64") } },
        ],
        received: [{ inlineData: { mimeType: "image/png", data: pic.toString("base64") } }],
      },
    },
    `${id}-c-hash`,
  );
  // an older call with no picture in the log: matched by the time of shot 2's version
  await writeCall(
    {
      film: id,
      at: iso(199000),
      provider: "gemini",
      model: "nano",
      purpose: "edit kf 2",
      body: { sent: [{ text: "Brighter." }], received: [] },
    },
    `${id}-c-time`,
  );
  // a failed call
  await writeCall(
    {
      film: id,
      at: iso(300000),
      provider: "gemini",
      model: "nano",
      purpose: "new kf 2",
      error: "Gemini 402: out",
      body: { sent: [{ text: "x" }] },
    },
    `${id}-c-fail`,
  );
  // a clip call, matched to the take by time
  await writeCall(
    {
      film: id,
      at: iso(119000),
      provider: "fal",
      model: "kling",
      purpose: "clip shot 1",
      body: { input: "prompt..." },
    },
    `${id}-c-clip`,
  );
  // calls that are not generations
  await writeCall(
    { film: id, at: iso(1000), provider: "gemini", model: "m", purpose: "describe character", body: {} },
    `${id}-c-other`,
  );
  await writeCall(
    { film: id, at: iso(2000), provider: "buffer", model: "g", purpose: "post stats", body: {} },
    `${id}-c-post`,
  );
  await addSpendLine(id, { t: iso(4200), amount: 0.04, note: "new image kf 1" });
  await addSpendLine(id, { t: iso(119500), amount: 0.6, note: "clip shot 1 (5s kling)" });
  await addSpendLine(id, { t: iso(900000), amount: 9, note: "voiceover" });
  return { id, pic };
}

test("generations come from the call logs, joined to pictures and costs, and marked backfilled", async () => {
  const { id, pic } = await setup();
  const r = await backfillHistory(id, { gitRoot: null });
  const gens = await listGenerations(id);
  const by = k => gens.find(g => g.source_key === k);
  assert.equal(gens.length, 4, "describe character and post stats are not generations");
  assert.ok(gens.every(g => g.backfilled === true && g.mock === false));

  const a = by(`call:${id}-c-hash`);
  assert.equal(a.kind, "kf");
  assert.equal(a.item_id, "1");
  assert.equal(a.mode, "new");
  assert.equal(a.prompt, "Draw the room.\nStyle rules.");
  assert.equal(a.provider, "gemini");
  assert.equal(a.output_file, "keyframes/shot-1.png");
  assert.equal(a.output_sha256, sha(pic));
  assert.equal(a.inputs.length, 1);
  assert.match(a.inputs[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(a.cost, 0.04, "its spend line");
  assert.equal(a.seconds, 3.5);
  assert.equal(a.error, null);

  const b = by(`call:${id}-c-time`);
  assert.equal(b.mode, "edit");
  assert.equal(b.output_file, "keyframes/shot-2.png", "by the time of the version");
  assert.equal(b.cost, 0, "no spend line near it");

  const c = by(`call:${id}-c-fail`);
  assert.match(c.error, /402/);
  assert.equal(c.output_file, null);

  const d = by(`call:${id}-c-clip`);
  assert.equal(d.kind, "clip");
  assert.equal(d.item_id, "1");
  assert.equal(d.output_file, "clips/shot-1.mp4", "by the time of the take");
  assert.equal(d.cost, 0.6);

  assert.equal(r.generations, 4);
  assert.equal(r.withPicture, 3);
  assert.equal(r.withCost, 2);
  assert.deepEqual(
    r.unmatchedSpend.map(s => s.note),
    ["voiceover"],
  );
  assert.deepEqual(r.unmatchedCalls, [`call:${id}-c-fail`], "a failed call made no picture, listed so it can be seen");
});

test("approvals come from what is approved now, once", async () => {
  const { id } = await setup();
  const r = await backfillHistory(id, { gitRoot: null });
  const outs = (await listOutcomes(id)).filter(o => o.backfilled);
  assert.deepEqual(outs.map(o => [o.item_kind, o.item_id, o.kind, o.file]).sort(), [
    ["clip", "1", "approved", "clips/shot-1.mp4"],
    ["kf", "1", "approved", "keyframes/shot-1.png"],
  ]);
  assert.equal(r.approvals, 2);
  const kf = outs.find(o => o.item_kind === "kf");
  assert.ok(kf.generation_id, "joined to the generation that made the picture");
  assert.equal(kf.at, iso(60000));
});

test("running it again adds nothing", async () => {
  const { id } = await setup();
  await backfillHistory(id, { gitRoot: null });
  const before = [(await listGenerations(id)).length, (await listOutcomes(id)).length];
  const r = await backfillHistory(id, { gitRoot: null });
  assert.deepEqual([(await listGenerations(id)).length, (await listOutcomes(id)).length], before);
  assert.equal(r.generations, 0);
  assert.equal(r.approvals, 0);
});

test("a picture Darkroom recorded itself is not counted again from its log", async () => {
  const { id } = await setup();
  const { insertGeneration } = await import("../server/store/records.js");
  await insertGeneration({
    film: id,
    kind: "kf",
    itemId: "1",
    mode: "new",
    prompt: "live",
    provider: "gemini",
    model: "nano",
    params: {},
    inputs: [],
    cost: 0.04,
    started: iso(1000),
    finished: iso(4000),
    seconds: 3,
    outputFile: "keyframes/shot-1.png",
    outputSha256: "x",
    mock: false,
  });
  await backfillHistory(id, { gitRoot: null });
  const kf1 = (await listGenerations(id)).filter(g => g.kind === "kf" && g.item_id === "1");
  assert.equal(kf1.length, 1);
  assert.equal(kf1[0].backfilled, false);
});

test("plan versions come from the git history of plan.json", async () => {
  const id = await film({});
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-git-"));
  const git = (...a) =>
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: repo }).toString();
  git("init", "-q");
  fs.mkdirSync(path.join(repo, "projects", id), { recursive: true });
  const file = path.join(repo, "projects", id, "plan.json");
  fs.writeFileSync(file, JSON.stringify({ title: "v1" }));
  git("add", ".");
  git("commit", "-q", "-m", "one", "--date=2026-11-01T10:00:00Z");
  fs.writeFileSync(file, JSON.stringify({ title: "v2" }));
  git("commit", "-q", "-am", "two", "--date=2026-11-02T10:00:00Z");
  const r = await backfillHistory(id, { gitRoot: repo });
  assert.equal(r.planVersions, 2);
  const rows = await listPlanVersions(id);
  assert.deepEqual(
    rows.map(x => x.plan.title),
    ["v1", "v2"],
    "oldest first",
  );
  assert.ok(rows.every(x => x.backfilled && x.source === "git"));
  assert.ok(rows[0].at < rows[1].at);
  const again = await backfillHistory(id, { gitRoot: repo });
  assert.equal(again.planVersions, 0);
  assert.equal((await listPlanVersions(id)).length, 2);
  fs.rmSync(repo, { recursive: true, force: true });
});
