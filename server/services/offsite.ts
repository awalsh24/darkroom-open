// The offsite copy of everything under projects/ (Cloudflare R2), confirmed file by file.
//   1. Copy each film's state into projects/_backups/<name>/ (playbook §9): every database table as JSON
//      (database.json), and any state files still beside a film (plan.json; project.json before the move).
//   2. Hash every file under projects/ into a manifest: path, sha256, bytes.
//   3. Upload each hash R2 doesn't have yet (blobs/sha256/<hash>), plus the manifest under backups/<name>/.
//   4. List R2 and check every hash in the manifest is there at the right size.
// A file is read once, hashed and uploaded from the same bytes, so one that changes mid-backup can't be recorded wrong.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PATHS } from "../config.js";
import { ensureDir } from "../lib/fsx.js";
import * as r2 from "../providers/r2.js";
import { DatabaseSync } from "node:sqlite";
import { dumpTables } from "../store/db.js";

function dumpSqlite(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const out: Record<string, unknown[]> = {};
    for (const table of ["films", "edits", "spend"])
      out[table] = db
        .prepare(`SELECT * FROM ${table} ORDER BY 1`)
        .all()
        .map(r => ({ ...r }));
    return out;
  } finally {
    db.close();
  }
}

// State files beside a film. Media is listed in the manifest and goes to R2.
const STATE_FILES = ["project.json", "edit.json", "ledger.jsonl", "plan.json"];
// Never backed up: test mode's stand-in store, unfinished writes. The SQLite folder (_data) is: it holds every
// film until they move to Postgres.
const SKIP_DIRS = new Set(["_r2-test"]);
const SKIP_FILE = (name: string) => name === ".DS_Store" || name.endsWith(".tmp");
const WORKERS = 4;

export interface ManifestFile {
  path: string; // relative to projects/, with forward slashes
  sha256: string;
  bytes: number;
}
export interface Manifest {
  name: string;
  at: string;
  files: ManifestFile[];
}
export interface Verify {
  ok: boolean;
  checked: number;
  missing: ManifestFile[];
  wrongSize: ManifestFile[];
}

async function snapshotState(name: string) {
  const out = path.join(PATHS.projects, "_backups", name);
  if (fs.existsSync(out)) throw new Error(`A backup called "${name}" already exists.`);
  ensureDir(out);
  // Every table, as JSON: the films, timelines and spend as they stand right now.
  fs.writeFileSync(path.join(out, "database.json"), JSON.stringify(await dumpTables()));
  // The SQLite file, while it's still there: its tables too, read in one consistent pass.
  const sqlite = path.join(PATHS.projects, "_data", "darkroom.db");
  if (fs.existsSync(sqlite))
    fs.writeFileSync(path.join(out, "sqlite-database.json"), JSON.stringify(dumpSqlite(sqlite)));
  for (const d of fs.readdirSync(PATHS.projects, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith("_")) continue;
    for (const f of STATE_FILES) {
      const src = path.join(PATHS.projects, d.name, f);
      if (!fs.existsSync(src)) continue;
      ensureDir(path.join(out, d.name));
      fs.copyFileSync(src, path.join(out, d.name, f));
    }
  }
}

function* filesUnder(dir: string, rel = ""): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!rel && SKIP_DIRS.has(e.name)) continue;
      yield* filesUnder(path.join(dir, e.name), r);
    } else if (e.isFile() && !SKIP_FILE(e.name)) yield r;
  }
}

async function inR2(): Promise<Map<string, number>> {
  const have = new Map<string, number>();
  for await (const x of r2.list("blobs/sha256/")) have.set(x.key.slice("blobs/sha256/".length), x.size);
  return have;
}

// Run `fn` over `items`, a few at a time.
async function pool<T>(items: T[], fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(WORKERS, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

export async function backUpOffsite(name: string, onProgress: (done: number, total: number) => void = () => {}) {
  await snapshotState(name);
  const have = await inR2();
  const paths = [...filesUnder(PATHS.projects)].sort();
  const files: ManifestFile[] = [];
  let uploaded = 0,
    done = 0;
  await pool(paths, async rel => {
    const buf = fs.readFileSync(path.join(PATHS.projects, rel));
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    files.push({ path: rel, sha256, bytes: buf.length });
    if (have.get(sha256) !== buf.length) {
      have.set(sha256, buf.length); // a second file with the same bytes doesn't upload again
      await r2.put(r2.blobKey(sha256), buf);
      uploaded++;
    }
    onProgress(++done, paths.length);
  });
  const manifest: Manifest = {
    name,
    at: new Date().toISOString(),
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
  };
  const body = Buffer.from(JSON.stringify(manifest));
  await r2.put(`backups/${name}/manifest.json`, body, "application/json");
  return { manifest, uploaded, verify: await verifyOffsite(manifest) };
}

// Every hash in the manifest, listed in R2 at its size. Listing is what R2 reports holding, not what we sent.
export async function verifyOffsite(manifest: Manifest): Promise<Verify> {
  const have = await inR2();
  const missing = manifest.files.filter(f => !have.has(f.sha256));
  const wrongSize = manifest.files.filter(f => have.has(f.sha256) && have.get(f.sha256) !== f.bytes);
  return { ok: !missing.length && !wrongSize.length, checked: manifest.files.length, missing, wrongSize };
}
