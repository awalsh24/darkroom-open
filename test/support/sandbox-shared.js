// The parts test/support/sandbox.js and test/support/sandbox-realdb.js share: a throwaway projects folder and the
// film/ledger helpers every unit test uses. The two differ only in where DATABASE_URL_DEV points.
//
// prepareEnv() must run synchronously, with nothing awaited before it in its caller: a test file can static-import
// another module (server/config.js among its dependencies) alongside sandbox.js, and that sibling is free to start
// evaluating before sandbox.js's own async tail resumes. Setting DARKROOM_PROJECTS before the first await in this
// file's caller keeps it set before config.js ever reads it, no matter what else the test file imports.
import { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let root;

export function prepareEnv() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-test-"));
  process.env.DARKROOM_MOCK = "1";
  process.env.DARKROOM_PROJECTS = root;
  // Every existing test expects today's fully-featured Darkroom (both add-ons on); a test of the switches
  // themselves sets these to "0" before importing this file (or a sibling that does), so this never overrides it.
  process.env.DARKROOM_PUBLISHING ??= "1";
  process.env.DARKROOM_DATA_COLLECTION ??= "1";
  // This file's own schema on whichever database it ends up on, named here so a process the test starts (the MCP
  // server) shares it.
  process.env.DARKROOM_DB_SCHEMA = `run_${process.pid}_${Date.now().toString(36)}`;
  process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

export async function setupSandbox() {
  let count = 0;
  const { normalize, projectDir, assetPath, loadProject } = await import("../../server/services/projects.js");
  const { readFilmDoc, replaceFilmDoc, spendLines } = await import("../../server/store/films.js");
  const { closeDb } = await import("../../server/store/db.js");
  const { callsSettled } = await import("../../server/store/calls.js");
  // Each test file runs in its own process with its own schema (server/store/target.ts), dropped when the file's
  // tests end, so nothing piles up. Queued call logs are written first: they belong to this run.
  after(async () => {
    await callsSettled();
    await closeDb({ drop: true });
  });
  const { ensureDir } = await import("../../server/lib/fsx.js");
  const { mockImage } = await import("../../server/providers/mock.js");

  // A film in the test database, its pictures on disk. Pictures named in `files` really exist, so the code that reads
  // them runs for real.
  async function film(fields = {}, files = []) {
    const id = `film-${++count}`;
    ensureDir(projectDir(id));
    const p = normalize({ id, title: "Test film", ...fields });
    await replaceFilmDoc(p);
    for (const f of files) {
      ensureDir(path.dirname(assetPath(id, f)));
      fs.writeFileSync(assetPath(id, f), mockImage());
    }
    return id;
  }

  return {
    root,
    film,
    ledger: id => spendLines(id),
    // A film's document exactly as stored, and a way to put one back: for tests of films saved in an older shape.
    raw: id => readFilmDoc(id),
    writeRaw: doc => replaceFilmDoc(doc),
    shot: async (id, shotId = 1) => (await loadProject(id)).shots.find(s => s.id === shotId),
  };
}
