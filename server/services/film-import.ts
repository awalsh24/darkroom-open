// Bringing films from their old files (project.json, edit.json, ledger.jsonl) into the database, checked film by film,
// and writing them back out (the way back, and a plain copy to read).
// All films come in, in one transaction, or none do: a film that doesn't read back exactly as it was on disk stops it.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { PATHS } from "../config.js";
import { ensureDir } from "../lib/fsx.js";
import { inTransaction } from "../store/db.js";
import {
  addSpendLine,
  filmExists,
  readEditDoc,
  readFilmDoc,
  replaceEditDoc,
  replaceFilmDoc,
  spendLines,
  type SpendLine,
} from "../store/films.js";
import { normalize } from "./projects.js";

const OLD_FILES = ["project.json", "edit.json", "ledger.jsonl"];

interface OnDisk {
  id: string;
  dir: string;
  film: { id: string; [k: string]: unknown };
  edit: unknown;
  spend: SpendLine[];
  bytes: Record<string, Buffer>; // each old file as read, to check the moved copy against
}

export interface ImportedFilm {
  id: string;
  title: string;
  shots: number;
  edit: boolean;
  spendLines: number;
  spendTotal: number;
}

export interface ImportResult {
  ok: boolean;
  films: ImportedFilm[];
  problems: string[];
}

const clone = <T>(x: T): T => structuredClone(x);

async function readOld(id: string, problems: string[]): Promise<OnDisk | null> {
  const dir = path.join(PATHS.projects, id);
  const bytes: Record<string, Buffer> = {};
  for (const f of OLD_FILES) if (fs.existsSync(path.join(dir, f))) bytes[f] = fs.readFileSync(path.join(dir, f));
  try {
    const film = JSON.parse(bytes["project.json"].toString("utf8"));
    if (film.id !== id) problems.push(`${id}: its project.json says it's "${film.id}"`);
    if (await filmExists(id)) problems.push(`${id}: already in the database`);
    const edit = bytes["edit.json"] ? JSON.parse(bytes["edit.json"].toString("utf8")) : null;
    const spend = (bytes["ledger.jsonl"]?.toString("utf8") || "")
      .split("\n")
      .filter(l => l.trim())
      .map(l => {
        const x = JSON.parse(l);
        return { t: String(x.t), amount: Number(x.amount), note: String(x.note ?? "") };
      });
    return { id, dir, film, edit, spend, bytes };
  } catch (e) {
    problems.push(`${id}: couldn't be read (${e instanceof Error ? e.message : e})`);
    return null;
  }
}

// What differs between a film on disk and the same film read back from the database ("" when nothing does).
async function differences(x: OnDisk): Promise<string[]> {
  const out: string[] = [];
  const back = await readFilmDoc(x.id);
  if (!isDeepStrictEqual(back, x.film)) out.push(`${x.id}: the film read back differs from its project.json`);
  else if (!isDeepStrictEqual(normalize(clone(back) as never), normalize(clone(x.film) as never)))
    out.push(`${x.id}: the film as Darkroom opens it differs`);
  if (!isDeepStrictEqual(await readEditDoc(x.id), x.edit)) out.push(`${x.id}: the Edit timeline read back differs`);
  if (!isDeepStrictEqual(await spendLines(x.id), x.spend)) out.push(`${x.id}: the spend lines read back differ`);
  return out;
}

class Rollback extends Error {}

// only: these films (default: every folder with a project.json). moveTo: once all are in and checked, move each film's
// old files to projects/_backups/<moveTo>/moved/<film>/, so nothing can read stale state.
export async function importFilms({ only, moveTo }: { only?: string[]; moveTo?: string } = {}): Promise<ImportResult> {
  const ids = (only || fs.readdirSync(PATHS.projects).filter(d => !d.startsWith("_"))).filter(d =>
    fs.existsSync(path.join(PATHS.projects, d, "project.json")),
  );
  const problems: string[] = [];
  const old: OnDisk[] = [];
  for (const id of ids) {
    const x = await readOld(id, problems);
    if (x) old.push(x);
  }
  if (problems.length) return { ok: false, films: [], problems };
  try {
    await inTransaction(async () => {
      for (const x of old) {
        await replaceFilmDoc(clone(x.film));
        if (x.edit !== null) await replaceEditDoc(x.id, clone(x.edit));
        for (const line of x.spend) await addSpendLine(x.id, line);
      }
      for (const x of old) problems.push(...(await differences(x)));
      if (problems.length) throw new Rollback();
    });
  } catch (e) {
    if (e instanceof Rollback) return { ok: false, films: [], problems };
    throw e;
  }
  if (moveTo) moveOldFiles(old, moveTo, problems);
  return {
    ok: !problems.length,
    problems,
    films: old.map(x => ({
      id: x.id,
      title: String(x.film.title ?? ""),
      shots: Array.isArray(x.film.shots) ? x.film.shots.length : 0,
      edit: x.edit !== null,
      spendLines: x.spend.length,
      spendTotal: Math.round(x.spend.reduce((a, l) => a + l.amount, 0) * 1000) / 1000,
    })),
  };
}

function moveOldFiles(old: OnDisk[], name: string, problems: string[]) {
  for (const x of old) {
    const to = ensureDir(path.join(PATHS.projects, "_backups", name, "moved", x.id));
    for (const [f, bytes] of Object.entries(x.bytes)) {
      const dest = path.join(to, f);
      if (fs.existsSync(dest)) {
        problems.push(`${x.id}: ${dest} already exists, so ${f} was left in place`);
        continue;
      }
      fs.renameSync(path.join(x.dir, f), dest);
      if (!fs.readFileSync(dest).equals(bytes)) problems.push(`${x.id}: ${f} changed after it was brought in`);
    }
  }
}

// The film, its timeline and its spend, as the old files, into <outDir>/<film>/.
export async function exportFilm(id: string, outDir: string) {
  const film = await readFilmDoc(id);
  if (!film) throw new Error(`No film called "${id}".`);
  const dir = ensureDir(path.join(outDir, id));
  fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify(film, null, 1));
  const edit = await readEditDoc(id);
  if (edit !== null) fs.writeFileSync(path.join(dir, "edit.json"), JSON.stringify(edit, null, 1));
  const lines = await spendLines(id);
  if (lines.length)
    fs.writeFileSync(path.join(dir, "ledger.jsonl"), lines.map(l => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}
