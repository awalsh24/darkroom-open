// Run with: npm test
// Bringing films from project.json files into the database: every film comes back exactly as it was on disk, with its
// Edit timeline and spend, or nothing moves at all. Then the old files leave the film's folder, and export puts them back.
import { root, raw } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importFilms, exportFilm } from "../server/services/film-import.js";
import { readEditDoc, spendLines, removeFilmRows } from "../server/store/films.js";
import { loadProject } from "../server/services/projects.js";

let n = 0;
// A film the way it sat on disk before the move: project.json, edit.json and ledger.jsonl in its folder.
function onDisk(extra = {}, { edit = { tracks: [{ clips: [1] }] }, spend = [0.04, 0.6] } = {}) {
  const id = `disk-${++n}`;
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  const p = { id, title: `On disk ${n}`, shots: [{ id: 1, prompt: "A room.", frame: { file: null } }], ...extra };
  fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify(p));
  if (edit) fs.writeFileSync(path.join(dir, "edit.json"), JSON.stringify(edit));
  if (spend)
    fs.writeFileSync(
      path.join(dir, "ledger.jsonl"),
      spend
        .map((amount, i) => JSON.stringify({ t: `2026-11-1${i}T00:00:00.000Z`, amount, note: `line ${i}` }))
        .join("\n") + "\n",
    );
  return { id, p, dir };
}
const clean = async ids => {
  for (const id of ids) await removeFilmRows(id);
};

test("each film comes in exactly as it was on disk, with its timeline and every spend line", async () => {
  const a = onDisk({ spent: 0.64 }),
    b = onDisk({}, { edit: null, spend: null });
  const r = await importFilms({ only: [a.id, b.id] });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.deepEqual(await raw(a.id), a.p);
  assert.deepEqual(await readEditDoc(a.id), { tracks: [{ clips: [1] }] });
  assert.deepEqual(
    (await spendLines(a.id)).map(l => l.amount),
    [0.04, 0.6],
  );
  assert.equal((await raw(b.id)).title, b.p.title);
  assert.equal(await readEditDoc(b.id), null);
  assert.equal((await loadProject(a.id)).title, a.p.title, "the app reads it from the database");
  assert.deepEqual(
    r.films.map(f => f.id),
    [a.id, b.id],
  );
  await clean([a.id, b.id]);
});

test("a film whose id doesn't match its folder stops the whole import, and nothing moves", async () => {
  const good = onDisk(),
    bad = onDisk();
  fs.writeFileSync(path.join(bad.dir, "project.json"), JSON.stringify({ ...bad.p, id: "someone-else" }));
  const r = await importFilms({ only: [good.id, bad.id] });
  assert.equal(r.ok, false);
  assert.match(r.problems.join(" "), /someone-else/);
  assert.equal(await raw(good.id), null, "the good film wasn't brought in either");
});

test("a film already in the database is never overwritten by an import", async () => {
  const a = onDisk();
  assert.equal((await importFilms({ only: [a.id] })).ok, true);
  const r = await importFilms({ only: [a.id] });
  assert.equal(r.ok, false);
  assert.match(r.problems.join(" "), /already in the database/);
  await clean([a.id]);
});

test("moving the old files out leaves them in the backup folder, byte for byte, and export puts them back", async () => {
  const a = onDisk();
  const before = Object.fromEntries(
    ["project.json", "edit.json", "ledger.jsonl"].map(f => [f, fs.readFileSync(path.join(a.dir, f))]),
  );
  const r = await importFilms({ only: [a.id], moveTo: "move-test" });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  for (const [f, bytes] of Object.entries(before)) {
    assert.equal(fs.existsSync(path.join(a.dir, f)), false, `${f} left the film's folder`);
    assert.deepEqual(fs.readFileSync(path.join(root, "_backups", "move-test", "moved", a.id, f)), bytes);
  }
  const out = path.join(root, "exported");
  await exportFilm(a.id, out);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, a.id, "project.json"), "utf8")), a.p);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, a.id, "edit.json"), "utf8")), {
    tracks: [{ clips: [1] }],
  });
  assert.equal(
    fs
      .readFileSync(path.join(out, a.id, "ledger.jsonl"), "utf8")
      .trim()
      .split("\n").length,
    2,
  );
  await clean([a.id]);
});
