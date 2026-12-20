// Run with: npm test
// Making stats, the read-only query_data, and the signals derived from product events (rage clicks,
// dead clicks, back-tracks, time to first action, common paths). Throwaway film, this file's own PGlite instance.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRouter } from "../server/lib/http.js";
import { register } from "../server/routes.js";
import { insertGeneration, insertOutcome, insertPromptEdit } from "../server/store/records.js";
import { insertEvents } from "../server/store/events.js";
import { makingStats, readOnlyQuery, MAX_ROWS } from "../server/store/making.js";
import { rageClicks, deadClicks, backTracks, timeToFirstAction, commonPaths } from "../shared/signals.js";

const T0 = Date.parse("2026-11-19T10:00:00.000Z");
const at = ms => new Date(T0 + ms).toISOString();
const ev = (ms, over = {}) => ({
  session: "s1",
  at: at(ms),
  name: "button_clicked",
  film: "f",
  step: "frames",
  shot: "1",
  label: "Generate",
  build: "b1",
  ...over,
});

// ---------- signals (pure) ----------
test("three clicks on one button within a second are one rage burst; a double click is not", () => {
  const rage = rageClicks([ev(0), ev(300), ev(800), ev(5000), ev(5200), ev(9000, { label: "Other" })]);
  assert.equal(rage.length, 1);
  assert.equal(rage[0].label, "Generate");
  assert.equal(rage[0].clicks, 3);
  assert.equal(rage[0].at, at(0));
});

test("rage clicks are counted per session and label", () => {
  const rage = rageClicks([ev(0), ev(100, { session: "s2" }), ev(200), ev(300, { session: "s2" }), ev(400)]);
  assert.equal(rage.length, 1);
  assert.equal(rage[0].session, "s1");
});

test("a click with nothing following in its session or in the film's records is a dead click", () => {
  const events = [
    ev(0, { label: "Dead" }),
    ev(10_000, { label: "Reacted" }),
    ev(10_500, { name: "toast_shown", label: "Saved" }),
    ev(20_000, { label: "Approve" }),
    ev(30_000, { label: "Last" }),
  ];
  const dead = deadClicks(events, [{ film: "f", at: at(20_900) }]);
  assert.deepEqual(
    dead.map(d => d.label),
    ["Dead", "Last"],
  );
});

test("moving from a later step back to an earlier one on the same shot is a back-track", () => {
  const view = (ms, step, shot) => ev(ms, { name: "step_viewed", step, shot, label: null });
  const back = backTracks([
    view(0, "frames", "2"),
    view(1000, "animate", "2"),
    view(2000, "frames", "2"),
    view(3000, "animate", "3"),
    view(4000, "frames", "4"),
    view(5000, "edit", null),
    view(6000, "frames", null),
  ]);
  assert.deepEqual(
    back.map(b => [b.from, b.to, b.shot]),
    [["animate", "frames", "2"]],
  );
});

test("time to first action counts from the step view to the first click, shot pick or shortcut", () => {
  const view = (ms, step) => ev(ms, { name: "step_viewed", step, label: null });
  const rows = timeToFirstAction([
    view(0, "frames"),
    ev(4000, { step: "frames" }),
    view(10_000, "frames"),
    ev(12_000, { name: "shot_selected", step: "frames", label: null }),
    view(20_000, "animate"),
    view(30_000, "edit"),
  ]);
  assert.deepEqual(rows, [{ step: "frames", n: 2, avgSeconds: 3 }]);
});

test("common paths count each step-to-step move once, most common first", () => {
  const view = (s, ms, step) => ev(ms, { session: s, name: "step_viewed", step, label: null });
  const paths = commonPaths([
    view("a", 0, "story"),
    view("a", 1, "frames"),
    view("a", 2, "animate"),
    view("b", 0, "story"),
    view("b", 1, "frames"),
  ]);
  assert.deepEqual(paths[0], { from: "story", to: "frames", count: 2 });
  assert.deepEqual(paths[1], { from: "frames", to: "animate", count: 1 });
});

// ---------- stats ----------
const gen = (id, over = {}) =>
  insertGeneration({
    film: id,
    kind: "kf",
    itemId: "1",
    mode: "new",
    prompt: "p",
    provider: "gemini",
    model: "m1",
    params: {},
    inputs: [],
    tier: "standard",
    cost: 0.1,
    started: at(0),
    finished: at(1000),
    seconds: 1,
    outputFile: `f-${Math.random()}.png`,
    outputSha256: "x",
    mock: true,
    ...over,
  });
const out = (id, kind, over = {}) =>
  insertOutcome({ film: id, itemKind: "kf", itemId: "1", file: null, kind, mock: true, ...over });

test("approval rate counts what Darkroom made, by model, tier and kind, and leaves uploads out", async () => {
  const id = await film({});
  const a = `${id}-a.png`,
    b = `${id}-b.png`;
  await gen(id, { outputFile: a });
  await gen(id, { outputFile: b, itemId: "2" });
  await gen(id, { mode: "upload", provider: "upload", model: "upload" });
  await out(id, "approved", { file: a });
  const s = await makingStats({ film: id, includeMock: true });
  const row = s.approval.find(r => r.model === "m1" && r.kind === "kf");
  assert.equal(row.made, 2);
  assert.equal(row.approved, 1);
  assert.equal(row.rate, 0.5);
  assert.ok(!s.approval.some(r => r.model === "upload"));
});

test("an approval that was later undone is not counted", async () => {
  const id = await film({});
  const a = `${id}-a.png`;
  await gen(id, { outputFile: a });
  await out(id, "approved", { file: a, at: at(2000) });
  await out(id, "unapproved", { file: a, at: at(3000) });
  const s = await makingStats({ film: id, includeMock: true });
  assert.equal(s.approval[0].approved, 0);
});

test("takes per approved shot, cost per approved second, and the gemini-app share", async () => {
  const id = await film({});
  const a = `${id}-a.mp4`;
  await gen(id, { kind: "clip", itemId: "1", cost: 1, params: { duration: 4 }, outputFile: `${id}-x.mp4` });
  await gen(id, { kind: "clip", itemId: "1", cost: 1, params: { duration: 4 }, outputFile: a });
  await insertOutcome({ film: id, itemKind: "clip", itemId: "1", file: a, kind: "approved", mock: true });
  await gen(id, { mode: "gemini-app", provider: "gemini-app", model: "gemini-app" });
  const s = await makingStats({ film: id, includeMock: true });
  const takes = s.takes.find(r => r.kind === "clip");
  assert.equal(takes.shots, 1);
  assert.equal(takes.takesPerShot, 2);
  assert.equal(s.costPerApprovedSecond, 0.5);
  assert.deepEqual(s.sources, [
    { source: "gemini-app", n: 1 },
    { source: "in-app", n: 2 },
  ]);
});

test("cost per second that survived the cut: kept clips over the exported film's own length", async () => {
  const id = await film({ final: { file: "final/f.mp4", name: "f.mp4", bytes: 1, seconds: 4, at: at(9000) } });
  const kept = `${id}-kept.mp4`,
    cut = `${id}-cut.mp4`;
  await gen(id, { kind: "clip", itemId: "1", cost: 1, params: { duration: 2 }, outputFile: kept });
  await gen(id, { kind: "clip", itemId: "2", cost: 1, params: { duration: 2 }, outputFile: cut });
  await insertOutcome({ film: id, itemKind: "clip", itemId: "1", file: kept, kind: "kept", mock: true });
  await insertOutcome({ film: id, itemKind: "clip", itemId: "2", file: cut, kind: "cut", mock: true });
  const s = await makingStats({ film: id, includeMock: true });
  assert.equal(s.costPerSurvivingSecond, 0.25); // $1 of kept clips over the 4s export, not the 2+2s generated
});

test("a clip kept on one render and cut on the next counts by the latest render only", async () => {
  const id = await film({ final: { file: "final/f.mp4", name: "f.mp4", bytes: 1, seconds: 2, at: at(9000) } });
  const a = `${id}-a.mp4`;
  await gen(id, { kind: "clip", itemId: "1", cost: 1, params: { duration: 2 }, outputFile: a });
  await insertOutcome({ film: id, itemKind: "clip", itemId: "1", file: a, kind: "kept", at: at(1000), mock: true });
  await insertOutcome({ film: id, itemKind: "clip", itemId: "1", file: a, kind: "cut", at: at(2000), mock: true });
  const s = await makingStats({ film: id, includeMock: true });
  assert.equal(s.costPerSurvivingSecond, 0); // nothing kept on the latest render, so nothing of its cost survived
});

test("reject reasons by kind, and the rewrite rate for the user and for the plan", async () => {
  const id = await film({});
  await gen(id, { itemId: "1" });
  await gen(id, { itemId: "2" });
  await out(id, "rejected", { reason: "Style" });
  await out(id, "rejected", { reason: "Style", itemId: "2" });
  await out(id, "rejected", { reason: null, itemId: "2" });
  const edit = (itemId, by, hadResult) =>
    insertPromptEdit({ film: id, itemKind: "kf", itemId, field: "prompt", before: "a", after: "b", by, hadResult });
  await edit("1", "human", true);
  await edit("2", "plan", false);
  const s = await makingStats({ film: id, includeMock: true });
  assert.deepEqual(s.rejectReasons[0], { kind: "kf", reason: "Style", n: 2 });
  assert.ok(s.rejectReasons.some(r => r.reason === "(none given)" && r.n === 1));
  const rw = Object.fromEntries(s.rewrite.map(r => [r.by, r]));
  assert.equal(rw.human.edited, 1);
  assert.equal(rw.human.withResult, 2);
  assert.equal(rw.plan.edited, 0);
});

test("test-mode rows stay out of the stats unless asked for", async () => {
  const id = await film({});
  await gen(id);
  assert.equal((await makingStats({ film: id })).approval.length, 0);
  assert.equal((await makingStats({ film: id, includeMock: true })).approval.length, 1);
});

test("time per step and the derived signals come from the film's events", async () => {
  const id = await film({});
  const e = (ms, over) => ev(ms, { film: id, ...over });
  await insertEvents(
    [
      e(0, { name: "step_viewed", step: "frames", label: null }),
      e(1000, { name: "step_left", step: "frames", label: null, data: { seconds: 30 } }),
      e(2000, { name: "step_viewed", step: "animate", label: null }),
      e(3000, { name: "step_viewed", step: "frames", label: null }),
      e(4000, { label: "Zap" }),
      e(4200, { label: "Zap" }),
      e(4400, { label: "Zap" }),
    ],
    true,
  );
  const s = await makingStats({ film: id, includeMock: true });
  assert.deepEqual(
    s.timePerStep.find(r => r.step === "frames"),
    { step: "frames", seconds: 30, views: 2 },
  );
  assert.equal(s.signals.rageClicks[0].label, "Zap");
  assert.equal(s.signals.backTracks[0].to, "frames");
  assert.ok(s.signals.paths.some(p => p.from === "frames" && p.to === "animate"));
});

// ---------- read-only SQL ----------
test("query_data runs a SELECT and returns rows", async () => {
  const id = await film({});
  await gen(id);
  const r = await readOnlyQuery(
    `SELECT model, count(*)::int AS n FROM generations WHERE film = '${id}' GROUP BY model`,
  );
  assert.deepEqual(r.rows, [{ model: "m1", n: 1 }]);
  assert.equal(r.truncated, false);
});

test("query_data refuses anything that isn't one SELECT", async () => {
  const id = await film({});
  await gen(id);
  for (const sql of [
    "DELETE FROM generations",
    "SELECT 1; DELETE FROM generations",
    "WITH d AS (DELETE FROM generations RETURNING *) SELECT * FROM d",
    "UPDATE generations SET cost = 0",
    "DROP TABLE films",
    "",
  ])
    await assert.rejects(readOnlyQuery(sql), undefined, sql);
  const r = await readOnlyQuery(`SELECT count(*)::int AS n FROM generations WHERE film = '${id}'`);
  assert.equal(r.rows[0].n, 1);
});

test("query_data caps the rows it returns and says so", async () => {
  const r = await readOnlyQuery(`SELECT g FROM generate_series(1, ${MAX_ROWS + 5}) g`);
  assert.equal(r.rows.length, MAX_ROWS);
  assert.equal(r.truncated, true);
});

// ---------- route ----------
test("GET /api/making returns the stats", async () => {
  const router = createRouter();
  register(router);
  const m = router.match("GET", "/api/making");
  assert.ok(m, "no route for GET /api/making");
  const s = await m.handler(m.params, { days: "30" });
  assert.ok(Array.isArray(s.approval));
  assert.ok(s.signals);
});
