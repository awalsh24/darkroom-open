// The nightly snapshot and the restore drill.
//   snapshot: every table as JSON, gzipped, to R2 at backups/db/<time>.json.gz; one a day, kept 30 days.
//   drill:    load the latest snapshot into a scratch schema on the Neon dev branch, then compare every film, timeline,
//             spend line and call row with the live database, exactly. It proves the snapshot restores, not just that
//             it exists. The scratch schema is removed afterwards; nothing live is written.
import zlib from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import * as r2 from "../providers/r2.js";
import { dumpTables, openScratch, TABLES } from "../store/db.js";

const PREFIX = "backups/db/";
const DAY_MS = 864e5;
const KEEP_DAYS = 30;
const DUE_MS = 23 * 3600e3; // "nightly": a new one once the newest is this old

type Dump = Record<string, Record<string, unknown>[]>;

export async function takeSnapshot(now = new Date()) {
  const dump = await dumpTables();
  const gz = zlib.gzipSync(JSON.stringify({ at: now.toISOString(), tables: dump }));
  const key = `${PREFIX}${now.toISOString().replace(/[:.]/g, "-")}.json.gz`;
  await r2.put(key, gz, "application/gzip");
  const rows = Object.fromEntries(Object.entries(dump).map(([k, v]) => [k, v.length]));
  return { key, bytes: gz.length, rows };
}

const snapshotTime = (key: string) =>
  Date.parse(key.slice(PREFIX.length, -".json.gz".length).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, "T$1:$2:$3.$4Z"));

async function snapshotKeys(): Promise<string[]> {
  const keys: string[] = [];
  for await (const x of r2.list(PREFIX)) if (x.key.endsWith(".json.gz")) keys.push(x.key);
  return keys.sort();
}

// Called hourly by the server: takes a snapshot when the newest is a day old, and lets ones past 30 days go.
export async function snapshotIfDue(now = new Date()) {
  const keys = await snapshotKeys();
  const newest = keys.length ? snapshotTime(keys[keys.length - 1]) : 0;
  const taken = now.getTime() - newest >= DUE_MS ? await takeSnapshot(now) : null;
  for (const k of keys) if (now.getTime() - snapshotTime(k) > KEEP_DAYS * DAY_MS) await r2.remove(k);
  return taken;
}

export async function readSnapshot(key: string): Promise<{ at: string; tables: Dump }> {
  return JSON.parse(zlib.gunzipSync(await r2.get(key)).toString("utf8"));
}

// What makes a row the same row in each table.
const KEY: Record<string, (r: Record<string, unknown>) => string> = {
  films: r => String(r.id),
  edits: r => String(r.film),
  spend: r => String(r.id),
  calls: r => String(r.id),
  assets: r => `${r.film}/${r.path}`,
  generations: r => String(r.id),
  outcomes: r => String(r.id),
  plan_versions: r => String(r.id),
  prompt_edits: r => String(r.id),
};

export interface DrillResult {
  snapshot: string;
  snapshotAt: string;
  compared: Record<string, number>;
  differences: string[];
}

export async function restoreDrill(key?: string): Promise<DrillResult> {
  const snapshot = key || (await snapshotKeys()).pop();
  if (!snapshot) throw new Error("There's no snapshot in R2 yet to restore.");
  const { at, tables } = await readSnapshot(snapshot);
  const live = await dumpTables();
  const scratch = await openScratch(`drill_${Date.now().toString(36)}`);
  const differences: string[] = [];
  const compared: Record<string, number> = {};
  try {
    for (const table of TABLES) await scratch.load(table, tables[table] || []);
    const restored = await scratch.dump();
    for (const table of TABLES) {
      const k = KEY[table];
      const back = new Map((restored[table] || []).map(r => [k(r), r]));
      const now = new Map((live[table] || []).map(r => [k(r), r]));
      compared[table] = back.size;
      for (const r of tables[table] || [])
        if (!isDeepStrictEqual(back.get(k(r)), r))
          differences.push(`${table} ${k(r)}: didn't restore exactly from the snapshot`);
      for (const [id, r] of now)
        if (!back.has(id)) differences.push(`${table} ${id}: live but not in the snapshot (written after ${at}?)`);
        else if (!isDeepStrictEqual(back.get(id), r))
          differences.push(`${table} ${id}: differs from live (changed after ${at}?)`);
      for (const id of back.keys())
        if (!now.has(id)) differences.push(`${table} ${id}: in the snapshot, gone from live`);
    }
  } finally {
    await scratch.drop();
  }
  return { snapshot, snapshotAt: at, compared, differences };
}
