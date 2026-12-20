// Run with: npm test
// The database that holds every film (Postgres; this file's own schema on its own PGlite instance): a film comes back
// exactly as saved, a save from an older read never overwrites a newer one, and a dump holds every row.
import "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { closeDb, dumpTables, inTransaction, query, t, whichDatabase } from "../server/store/db.js";
import {
  addSpendLine,
  filmExists,
  listFilmRows,
  readEditDoc,
  readFilmDoc,
  replaceFilmDoc,
  saveFilmDoc,
  spendLines,
  writeEditDoc,
} from "../server/store/films.js";

const doc = (id, extra = {}) => ({
  id,
  title: `Film ${id}`,
  updatedAt: "2026-11-16T10:00:00.000Z",
  shots: [],
  ...extra,
});

test("tests run on the dev branch, in this file's own schema", () => {
  const w = whichDatabase();
  assert.equal(w.kind, "dev");
  assert.match(w.schema, /^run_/);
});

test("a film comes back exactly as it was saved, nested fields, numbers and unicode included", async () => {
  const f = doc("round", {
    spent: 0.1 + 0.2,
    note: "é — “quotes” 🎬",
    shots: [{ id: 1, frame: { file: "keyframes/1.png", versions: [{ file: "a.png" }], dims: null } }],
  });
  await saveFilmDoc(f);
  assert.deepEqual(await readFilmDoc("round"), f);
  assert.equal(await filmExists("round"), true);
  assert.equal(await readFilmDoc("nobody"), null);
});

test("a new film with a taken id is refused", async () => {
  await saveFilmDoc(doc("taken"));
  await assert.rejects(saveFilmDoc(doc("taken")), e => e.status === 409);
});

test("a save from an older read is refused, so it can't overwrite a newer save", async () => {
  await saveFilmDoc(doc("race"));
  const a = await readFilmDoc("race"),
    b = await readFilmDoc("race");
  a.title = "First";
  await saveFilmDoc(a);
  b.title = "Second";
  await assert.rejects(saveFilmDoc(b), e => e.status === 409 && /changed somewhere else/.test(e.message));
  assert.equal((await readFilmDoc("race")).title, "First");
  a.title = "First again"; // the same reader can keep saving: it saw its own write
  await saveFilmDoc(a);
  assert.equal((await readFilmDoc("race")).title, "First again");
});

test("two saves from the same read racing each other: exactly one lands", async () => {
  await saveFilmDoc(doc("both"));
  const a = await readFilmDoc("both"),
    b = await readFilmDoc("both");
  a.title = "A";
  b.title = "B";
  const results = await Promise.allSettled([saveFilmDoc(a), saveFilmDoc(b)]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.ok(["A", "B"].includes((await readFilmDoc("both")).title));
});

test("a new document built from a read saves as that read, and the old read can't save over it", async () => {
  await saveFilmDoc(doc("merge"));
  const cur = await readFilmDoc("merge");
  const next = { ...cur, title: "Merged" };
  await saveFilmDoc(next, cur);
  assert.equal((await readFilmDoc("merge")).title, "Merged");
  await saveFilmDoc({ ...next, title: "Again" }, next);
  assert.equal((await readFilmDoc("merge")).title, "Again");
  await assert.rejects(saveFilmDoc(cur), e => e.status === 409);
});

test("bringing a film in replaces what's there and bumps its revision", async () => {
  await saveFilmDoc(doc("swap"));
  const before = await readFilmDoc("swap");
  await replaceFilmDoc(doc("swap", { title: "Imported" }));
  assert.equal((await readFilmDoc("swap")).title, "Imported");
  await assert.rejects(saveFilmDoc(before), e => e.status === 409);
});

test("the films list is newest first, with titles and shot counts", async () => {
  await saveFilmDoc(doc("old", { updatedAt: "2026-01-01T00:00:00.000Z", shots: [{ id: 1 }, { id: 2 }] }));
  await saveFilmDoc(doc("new", { updatedAt: "2027-01-01T00:00:00.000Z" }));
  const rows = await listFilmRows();
  assert.deepEqual(rows[0], { id: "new", title: "Film new", updatedAt: "2027-01-01T00:00:00.000Z", shots: 0 });
  assert.deepEqual(
    rows.find(r => r.id === "old"),
    { id: "old", title: "Film old", updatedAt: "2026-01-01T00:00:00.000Z", shots: 2 },
  );
});

test("an Edit timeline and the spend lines are kept per film, in order", async () => {
  assert.equal(await readEditDoc("tl"), null);
  await writeEditDoc("tl", { tracks: [1] }, { baseRev: 0, by: "human", label: "first" });
  await writeEditDoc("tl", { tracks: [1, 2] }, { baseRev: 1, by: "human", label: "second" });
  assert.deepEqual(await readEditDoc("tl"), { tracks: [1, 2], rev: 2 });
  await addSpendLine("tl", { t: "2026-11-16T01:00:00.000Z", amount: 0.04, note: "new image kf 1" });
  await addSpendLine("tl", { t: "2026-11-16T02:00:00.000Z", amount: 0.6, note: "clip shot 1" });
  await addSpendLine("other", { t: "2026-11-16T03:00:00.000Z", amount: 1, note: "x" });
  assert.deepEqual(await spendLines("tl"), [
    { t: "2026-11-16T01:00:00.000Z", amount: 0.04, note: "new image kf 1" },
    { t: "2026-11-16T02:00:00.000Z", amount: 0.6, note: "clip shot 1" },
  ]);
});

test("a transaction keeps all of its writes or none of them", async () => {
  await assert.rejects(
    inTransaction(async () => {
      await saveFilmDoc(doc("half"));
      await addSpendLine("half", { t: "2026-11-18T00:00:00.000Z", amount: 1, note: "x" });
      throw new Error("stop");
    }),
    /stop/,
  );
  assert.equal(await readFilmDoc("half"), null);
  assert.deepEqual(await spendLines("half"), []);
});

test("reconnecting keeps every film and doesn't set the tables up twice", async () => {
  await saveFilmDoc(doc("kept"));
  const version = (await query(`SELECT version FROM ${await t("schema_version")}`)).rows;
  await closeDb();
  assert.equal((await readFilmDoc("kept")).title, "Film kept");
  assert.deepEqual((await query(`SELECT version FROM ${await t("schema_version")}`)).rows, version);
});

test("a dump holds every row of every table", async () => {
  await saveFilmDoc(doc("dumped"));
  await addSpendLine("dumped", { t: "2026-11-18T00:00:00.000Z", amount: 0.5, note: "y" });
  const d = await dumpTables();
  assert.deepEqual(Object.keys(d), [
    "films",
    "edits",
    "edit_history",
    "spend",
    "calls",
    "assets",
    "generations",
    "outcomes",
    "plan_versions",
    "prompt_edits",
    "outside_copies",
    "events",
    "clip_cache",
  ]);
  assert.equal(d.films.find(r => r.id === "dumped").doc.title, "Film dumped");
  assert.ok(d.spend.some(r => r.film === "dumped" && r.note === "y"));
});
