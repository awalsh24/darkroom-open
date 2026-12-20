// Darkroom's database: Neon Postgres (SQLite on the Mac before that). server/store/target.ts decides which
// branch a run may use: real Darkroom → production, everything in test mode → the dev branch, in its own schema.
// Everything else reaches the database through server/store/, never directly.
//
// Tables are always named with their schema (t("films")), so a test run's tables can't be mixed up with
// production's, and nothing depends on a session setting the connection pooler might not keep.
import { AsyncLocalStorage } from "node:async_hooks";
import pg from "pg";
import { CHECKOUT, MOCK, PATHS } from "../config.js";
import {
  databaseFor,
  DbTargetError,
  recordedProductionEndpoint,
  recordProductionEndpoint,
  type DbTarget,
} from "./target.js";

const POOL_MAX = 5;
const STALE_RUN_MS = 2 * 3600e3; // a unit-test schema older than this was left by a run that died: dropped

// Each step runs once, in order, recorded in schema_version. Never edit a step that has shipped: add a new one.
// `S` is the schema, quoted.
const MIGRATIONS: ((S: string) => string)[] = [
  S => `
    CREATE TABLE ${S}.films (
      id TEXT PRIMARY KEY,
      doc JSONB NOT NULL,          -- the whole film, the same shape project.json had
      rev INTEGER NOT NULL,        -- +1 on every write; a write from an older read is refused
      updated_at TEXT NOT NULL
    );
    CREATE TABLE ${S}.edits (
      film TEXT PRIMARY KEY,
      doc JSONB NOT NULL,          -- the Edit step's timeline, the shape edit.json had
      rev INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE ${S}.spend (
      id BIGSERIAL PRIMARY KEY,
      film TEXT NOT NULL,
      at TEXT NOT NULL,
      amount DOUBLE PRECISION NOT NULL,
      note TEXT NOT NULL
    );
    CREATE INDEX spend_film ON ${S}.spend (film, at);`,
  // Every model call: one index row here, the full request and reply in R2 (body_key). store/calls.ts.
  S => `
    CREATE TABLE ${S}.calls (
      id TEXT PRIMARY KEY,
      film TEXT,
      at TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      purpose TEXT NOT NULL,
      seconds DOUBLE PRECISION,
      error TEXT,
      body_key TEXT NOT NULL,
      body_bytes INTEGER NOT NULL
    );
    CREATE INDEX calls_film ON ${S}.calls (film, at);`,
  // Every picture, clip and file of a film: where its bytes are in R2 (by hash) and when it was last used, so the copy
  // on this Mac is only a cache. store/assets.ts.
  S => `
    CREATE TABLE ${S}.assets (
      film TEXT NOT NULL,
      path TEXT NOT NULL,          -- relative to the film's assets/ folder, as film documents name it
      sha256 TEXT NOT NULL,
      bytes BIGINT NOT NULL,
      mime TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL,
      in_r2 BOOLEAN NOT NULL,      -- confirmed in R2 at blobs/sha256/<sha256>
      PRIMARY KEY (film, path)
    );
    CREATE INDEX assets_waiting ON ${S}.assets (in_r2) WHERE NOT in_r2;
    CREATE INDEX assets_used ON ${S}.assets (last_used_at);`,
  // What was made and what was decided about it. store/records.ts.
  S => `
    CREATE TABLE ${S}.generations (
      id BIGSERIAL PRIMARY KEY,
      film TEXT NOT NULL,
      kind TEXT NOT NULL,          -- still, kf, end, sheet, prop, clip
      item_id TEXT NOT NULL,
      mode TEXT NOT NULL,          -- new, edit, zoom, copy, upload, gemini-app
      fix_text TEXT,
      prompt TEXT NOT NULL,        -- as sent
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      params JSONB NOT NULL,       -- duration, resolution, aspect
      inputs JSONB NOT NULL,       -- every attached picture: role, label, sha256
      plan_version TEXT,
      style TEXT,
      tier TEXT,
      cost DOUBLE PRECISION NOT NULL,
      started TEXT NOT NULL,
      finished TEXT NOT NULL,
      seconds DOUBLE PRECISION NOT NULL,
      request_id TEXT,
      error TEXT,
      output_file TEXT,
      output_sha256 TEXT,
      mock BOOLEAN NOT NULL        -- test mode: recorded, left out of every stat
    );
    CREATE INDEX generations_film ON ${S}.generations (film, finished);
    CREATE INDEX generations_output ON ${S}.generations (film, output_file);
    CREATE TABLE ${S}.outcomes (
      id BIGSERIAL PRIMARY KEY,
      generation_id BIGINT,        -- the generation that made this file, when known
      film TEXT NOT NULL,
      item_kind TEXT NOT NULL,
      item_id TEXT NOT NULL,
      file TEXT,
      kind TEXT NOT NULL,          -- approved, unapproved, rejected, replaced, small-fixed, restored, take-chosen, cleared
      reason TEXT,
      note TEXT,
      at TEXT NOT NULL,
      ms_since_ready BIGINT,
      mock BOOLEAN NOT NULL
    );
    CREATE INDEX outcomes_film ON ${S}.outcomes (film, at);
    CREATE TABLE ${S}.plan_versions (
      id BIGSERIAL PRIMARY KEY,
      film TEXT NOT NULL,
      version TEXT NOT NULL,
      at TEXT NOT NULL,
      source TEXT NOT NULL,        -- load
      plan JSONB NOT NULL
    );
    CREATE INDEX plan_versions_film ON ${S}.plan_versions (film, at);
    CREATE TABLE ${S}.prompt_edits (
      id BIGSERIAL PRIMARY KEY,
      film TEXT NOT NULL,
      item_kind TEXT NOT NULL,
      item_id TEXT NOT NULL,
      field TEXT NOT NULL,
      before TEXT NOT NULL,
      after TEXT NOT NULL,
      by TEXT NOT NULL,            -- human, plan
      at TEXT NOT NULL,            -- the last save merged into this edit
      first_at TEXT NOT NULL,
      had_result BOOLEAN NOT NULL, -- the item already had a generated or uploaded result
      plan_version TEXT
    );
    CREATE INDEX prompt_edits_film ON ${S}.prompt_edits (film, at);`,
  // Pictures made in the Gemini app: Copy prompt opens a row here, the next upload on the card closes it with
  // the generation it became. History brought in from old logs is marked backfilled, keyed so a second run adds nothing.
  S => `
    CREATE TABLE ${S}.outside_copies (
      id BIGSERIAL PRIMARY KEY,
      film TEXT NOT NULL,
      kind TEXT NOT NULL,
      item_id TEXT NOT NULL,
      fix_text TEXT,
      prompt TEXT NOT NULL,        -- exactly what was copied
      attach JSONB NOT NULL,       -- the pictures to attach: role, label, file, sha256
      at TEXT NOT NULL,
      generation_id BIGINT,        -- the upload that closed it; null while open
      mock BOOLEAN NOT NULL
    );
    CREATE INDEX outside_copies_card ON ${S}.outside_copies (film, kind, item_id, at);
    ALTER TABLE ${S}.generations ADD COLUMN backfilled BOOLEAN NOT NULL DEFAULT false, ADD COLUMN source_key TEXT;
    CREATE UNIQUE INDEX generations_source ON ${S}.generations (film, source_key) WHERE source_key IS NOT NULL;
    ALTER TABLE ${S}.outcomes ADD COLUMN backfilled BOOLEAN NOT NULL DEFAULT false, ADD COLUMN source_key TEXT;
    CREATE UNIQUE INDEX outcomes_source ON ${S}.outcomes (film, source_key) WHERE source_key IS NOT NULL;
    ALTER TABLE ${S}.plan_versions ADD COLUMN backfilled BOOLEAN NOT NULL DEFAULT false;
    CREATE UNIQUE INDEX plan_versions_git ON ${S}.plan_versions (film, version) WHERE backfilled;`,
  // Product events: what the page reports about how Darkroom is used. No typed text, ever.
  S => `
    CREATE TABLE ${S}.events (
      id BIGSERIAL PRIMARY KEY,
      session TEXT NOT NULL,       -- one page load
      at TEXT NOT NULL,            -- when it happened on the page
      name TEXT NOT NULL,          -- object_action
      film TEXT,
      step TEXT,
      shot TEXT,
      kind TEXT,
      label TEXT,                  -- a button's visible label, a shortcut, a toast's text
      data JSONB,
      build TEXT NOT NULL,
      mock BOOLEAN NOT NULL
    );
    CREATE INDEX events_film ON ${S}.events (film, at);
    CREATE INDEX events_name ON ${S}.events (name, at);`,
  // Making stats: a prompt edit made in test mode is flagged, so stats leave it out like every other row.
  S => `ALTER TABLE ${S}.prompt_edits ADD COLUMN mock BOOLEAN NOT NULL DEFAULT false;`,
  // The Edit step's history (Claude edits the cut on request): one row per write to `edits`, from the editor's
  // own autosave or Claude's edit_timeline, so Undo on the Edit page can walk both in order and Claude's entries
  // carry a label. `edits.doc` itself only ever holds the current timeline; this is what makes a past one
  // recoverable. server/services/editor.ts.
  S => `
    CREATE TABLE ${S}.edit_history (
      id BIGSERIAL PRIMARY KEY,
      film TEXT NOT NULL,
      rev INTEGER NOT NULL,        -- edits.doc's rev right after this write
      by TEXT NOT NULL,            -- human, claude
      label TEXT NOT NULL,         -- "cut clip 2's last 1s", "Edit" for the page's own autosave
      doc JSONB NOT NULL,          -- the full timeline right after this write, for Undo to restore
      at TEXT NOT NULL
    );
    CREATE INDEX edit_history_film ON ${S}.edit_history (film, rev);`,
  // Cached per-source-file results Claude's Edit tools compute once and reuse: analyze_clip's motion
  // analysis today (kind 'motion_analysis'), a future Gemini clip log alongside it (kind 'gemini_log') without a
  // second migration. Keyed by the clip's own file path, not an EditItem id, so a source split and used twice
  // (or re-added after a delete) shares one cached result. server/store/films.ts.
  S => `
    CREATE TABLE ${S}.clip_cache (
      film TEXT NOT NULL,
      file TEXT NOT NULL,
      kind TEXT NOT NULL,
      data JSONB NOT NULL,
      computed_at TEXT NOT NULL,
      PRIMARY KEY (film, file, kind)
    );`,
];
export const SCHEMA_VERSION = MIGRATIONS.length;

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

interface Open {
  target: DbTarget;
  pool: pg.Pool;
  schema: string; // "public" on production
  ready: Promise<void>;
}
let open: Open | null = null;
// Set once a run's own schema has been dropped: from then on nothing may reconnect, or a late call that wasn't awaited
// would quietly re-create the schema (test schemas piled up on dev that way).
let removed: string | null = null;

export function target(): DbTarget {
  return databaseFor(process.env, CHECKOUT, process.pid, {
    productionEndpoint: recordedProductionEndpoint(),
    projectsDir: PATHS.projects,
  });
}

// Verify the server's certificate fully (pg warns that sslmode=require will mean less in its next version).
const strictSsl = (url: string) => {
  const u = new URL(url);
  if (u.searchParams.get("sslmode")) u.searchParams.set("sslmode", "verify-full");
  return u.toString();
};

function connect(): Open {
  if (open) return open;
  if (removed)
    throw new DbTargetError(
      `This run's database (${removed}) was already removed: something used it after its tests ended (an await is missing).`,
    );
  const t = target();
  if (MOCK !== (t.kind === "dev")) throw new DbTargetError("Test mode and the database it would use disagree.");
  const pool = new pg.Pool({ connectionString: strictSsl(t.url), max: POOL_MAX });
  pool.on("error", e => console.error("Database connection dropped:", e.message));
  const schema = t.schema || "public";
  const ready = prepare(pool, t, schema);
  const o: Open = { target: t, pool, schema, ready };
  open = o;
  // A first connection that failed (offline, Neon unreachable) isn't kept: the next call tries again.
  ready.catch(() => {
    if (open === o) open = null;
    o.pool.end().catch(() => {});
  });
  return o;
}

// Bring a schema's tables up to date, one step at a time, under a lock so two processes can't both run a step.
// create: make the schema first if it's missing (dev only), stamping when it was made so a left-over one can be swept.
export async function migrateSchema(pool: pg.Pool, schema: string, { create = false } = {}) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`darkroom:${schema}`]);
    if (create) {
      const fresh = (await c.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [schema])).rowCount === 0;
      await c.query(`CREATE SCHEMA IF NOT EXISTS ${quote(schema)}`);
      if (fresh) await c.query(`COMMENT ON SCHEMA ${quote(schema)} IS ${pgLiteral(new Date().toISOString())}`);
    }
    const S = quote(schema);
    await c.query(`CREATE TABLE IF NOT EXISTS ${S}.schema_version (version INTEGER NOT NULL)`);
    const { rows } = await c.query(`SELECT version FROM ${S}.schema_version`);
    const at = rows.length ? Number(rows[0].version) : 0;
    for (let i = at; i < MIGRATIONS.length; i++) await c.query(MIGRATIONS[i](S));
    if (!rows.length) await c.query(`INSERT INTO ${S}.schema_version (version) VALUES ($1)`, [MIGRATIONS.length]);
    else if (at < MIGRATIONS.length) await c.query(`UPDATE ${S}.schema_version SET version = $1`, [MIGRATIONS.length]);
    await c.query("COMMIT");
    return { from: at, to: MIGRATIONS.length };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// Production is only checked here: Darkroom connects as darkroom_app, which can't change tables. The owner brings them
// up to date with npm run db:migrate (tools/db-migrate.ts). Test-mode schemas are set up on the spot.
async function prepare(pool: pg.Pool, t: DbTarget, schema: string) {
  if (t.kind === "production") {
    const { rows } = await pool
      .query(`SELECT version FROM ${quote(schema)}.schema_version`)
      .catch(() => ({ rows: [] as { version: number }[] }));
    const at = rows.length ? Number(rows[0].version) : 0;
    if (at !== MIGRATIONS.length)
      throw new DbTargetError(
        `Production's tables are at version ${at}; this Darkroom needs ${MIGRATIONS.length}. Run npm run db:migrate.`,
      );
    recordProductionEndpoint(t.url);
    return;
  }
  await migrateSchema(pool, schema, { create: true });
  await dropStaleRuns(pool);
}

const pgLiteral = (s: string) => `'${s.replace(/'/g, "''")}'`;

// Unit-test schemas a run left behind (it crashed before it could drop its own).
async function dropStaleRuns(pool: pg.Pool) {
  const { rows } = await pool.query(
    `SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS made
     FROM pg_namespace n WHERE n.nspname LIKE 'run\\_%'`,
  );
  for (const r of rows) {
    const made = Date.parse(r.made || "");
    if (!Number.isNaN(made) && Date.now() - made > STALE_RUN_MS)
      await pool.query(`DROP SCHEMA IF EXISTS ${quote(r.name)} CASCADE`).catch(() => {});
  }
}

// A table's full name, schema included.
export async function t(table: string): Promise<string> {
  const o = connect();
  await o.ready;
  return `${quote(o.schema)}.${quote(table)}`;
}

// ---------- running queries ----------
type Runner = Pick<pg.PoolClient, "query">;
const inTx = new AsyncLocalStorage<Runner>();

// A query, inside the current transaction if there is one.
export async function query<R extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<R>> {
  const o = connect();
  await o.ready;
  const runner = inTx.getStore() || o.pool;
  return runner.query<R>(sql, params);
}

// Run fn in one transaction: all of it is saved, or none. Queries fn makes through query() join it.
export async function inTransaction<T>(fn: () => Promise<T>): Promise<T> {
  if (inTx.getStore()) return fn(); // already inside one
  const o = connect();
  await o.ready;
  const c = await o.pool.connect();
  try {
    await c.query("BEGIN");
    const r = await inTx.run(c, fn);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// Claude's read-only questions: the SQL runs in a read-only transaction that is always rolled back,
// with a time limit, and table names resolve in this run's schema. The database itself refuses any write.
export async function readOnlyRows(sql: string, limit: number): Promise<{ rows: Row[]; truncated: boolean }> {
  const o = connect();
  await o.ready;
  const c = await o.pool.connect();
  try {
    await c.query("BEGIN READ ONLY");
    await c.query("SET LOCAL statement_timeout = 10000");
    await c.query(`SET LOCAL search_path = ${quote(o.schema)}, pg_catalog`);
    const r = await c.query(`SELECT * FROM (${sql}) AS q LIMIT ${Math.floor(limit) + 1}`);
    return { rows: r.rows.slice(0, limit), truncated: r.rows.length > limit };
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
}

export const whichDatabase = () => {
  const o = connect();
  return { kind: o.target.kind, schema: o.schema };
};

// Every row of every table, for backups and the restore drill: { films: [...], edits: [...], ..., assets: [...] }.
export const TABLES = [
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
] as const;
type Row = Record<string, unknown>;
const dumpWith = async (run: (sql: string) => Promise<{ rows: Row[] }>, name: (table: string) => string) => {
  const out: Record<string, Row[]> = {};
  for (const table of TABLES) out[table] = (await run(`SELECT * FROM ${name(table)} ORDER BY 1`)).rows;
  return out;
};
export async function dumpTables(): Promise<Record<string, Row[]>> {
  const o = connect();
  await o.ready;
  return dumpWith(
    sql => query(sql),
    table => `${quote(o.schema)}.${quote(table)}`,
  );
}

// ---------- call logs get their own connection ----------
// One connection for the call-log queue (store/calls.ts), apart from the pool film saves use, so a slow or stuck log
// can never take a connection a save is waiting for.
let logPool: pg.Pool | null = null;
export async function logQuery(sql: string, params: unknown[] = []) {
  const o = connect();
  await o.ready;
  logPool ??= new pg.Pool({ connectionString: strictSsl(o.target.url), max: 1 });
  return logPool.query(sql, params);
}

// ---------- scratch schemas (the restore drill) ----------
// A throwaway schema on the dev branch, whatever this run's own database is: the drill restores a snapshot into one,
// compares, and drops it. Production is never written.
export async function openScratch(schema: string) {
  if (!/^drill_[a-z0-9]{1,30}$/.test(schema)) throw new DbTargetError(`"${schema}" isn't a scratch schema name.`);
  const url = process.env.DATABASE_URL_DEV;
  if (!url) throw new DbTargetError("The restore drill needs DATABASE_URL_DEV (the Neon dev branch) in .env.");
  const pool = new pg.Pool({ connectionString: strictSsl(url), max: 2 });
  await migrateSchema(pool, schema, { create: true });
  const name = (table: string) => `${quote(schema)}.${quote(table)}`;
  const placeholders = (n: number) => Array.from({ length: n }, (_, i) => "$" + (i + 1)).join(", ");
  return {
    // Put rows back exactly as dumped: every column, objects (jsonb) as JSON text.
    async load(table: string, rows: Row[]) {
      for (const r of rows) {
        const cols = Object.keys(r);
        await pool.query(
          `INSERT INTO ${name(table)} (${cols.map(quote).join(", ")}) VALUES (${placeholders(cols.length)})`,
          cols.map(c => (r[c] !== null && typeof r[c] === "object" ? JSON.stringify(r[c]) : r[c])),
        );
      }
    },
    dump: () => dumpWith(sql => pool.query(sql), name),
    async drop() {
      try {
        await pool.query(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
      } finally {
        await pool.end();
      }
    },
  };
}

// Close the pools. drop: also remove this run's own schema (unit tests; never production, never a named one).
export async function closeDb({ drop = false }: { drop?: boolean } = {}) {
  const lp = logPool;
  logPool = null;
  await lp?.end();
  if (!open) return;
  const o = open;
  open = null;
  try {
    await o.ready;
    if (drop && o.target.kind === "dev" && o.schema.startsWith("run_")) {
      removed = o.schema;
      await o.pool.query(`DROP SCHEMA IF EXISTS ${quote(o.schema)} CASCADE`);
    }
  } finally {
    await o.pool.end();
  }
}
