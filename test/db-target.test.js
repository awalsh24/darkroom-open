// Run with: npm test
// Which database a run may use (only real Darkroom touches production). Test mode, every test and
// every worktree go to the Neon dev branch, each run in its own schema; a worktree never runs for real, even with the
// production URL copied into its .env by .worktreeinclude.
import test from "node:test";
import assert from "node:assert/strict";
import { databaseFor, endpointOf, isWorktree } from "../server/store/target.js";

const PROD = "postgresql://app:secret@ep-bold-dust-a1b2c3-pooler.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require";
const PROD_DIRECT = "postgresql://owner:secret@ep-bold-dust-a1b2c3.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require";
const DEV = "postgresql://app:secret@ep-purple-meadow-d4e5f6-pooler.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require";
const MAIN = { root: "/Users/a/darkroom", gitIsFile: false };
const WORKTREE = { root: "/Users/a/darkroom/.claude/worktrees/x", gitIsFile: true };
const OTHER_WORKTREE = { root: "/tmp/elsewhere", gitIsFile: true }; // a worktree outside .claude/worktrees
const both = { DATABASE_URL: PROD, DATABASE_URL_DEV: DEV };

test("real Darkroom in the main checkout uses production, with no run schema", () => {
  const t = databaseFor({ ...both }, MAIN, 4242);
  assert.equal(t.kind, "production");
  assert.equal(t.url, PROD);
  assert.equal(t.schema, null);
});

test("test mode uses dev, wherever it runs, and never production", () => {
  for (const checkout of [MAIN, WORKTREE, OTHER_WORKTREE]) {
    const t = databaseFor({ ...both, DARKROOM_MOCK: "1" }, checkout, 4242);
    assert.equal(t.kind, "dev", checkout.root);
    assert.equal(t.url, DEV);
  }
});

test("each unit-test process gets its own schema; two checkouts never share one", () => {
  const unit = { ...both, DARKROOM_MOCK: "1", NODE_TEST_CONTEXT: "child" };
  assert.match(databaseFor(unit, MAIN, 4242).schema, /^run_[0-9a-f]{8}_4242$/);
  assert.notEqual(databaseFor(unit, MAIN, 1).schema, databaseFor(unit, MAIN, 2).schema);
  assert.notEqual(databaseFor(unit, MAIN, 1).schema, databaseFor(unit, WORKTREE, 1).schema);
});

test("npm run mock keeps one schema per checkout and films folder, so a restart keeps its test films", () => {
  const mock = { ...both, DARKROOM_MOCK: "1" };
  const a = databaseFor(mock, WORKTREE, 1, { projectsDir: "/tmp/w" }).schema;
  assert.match(a, /^mock_[0-9a-f]{8}$/);
  assert.equal(databaseFor(mock, WORKTREE, 2, { projectsDir: "/tmp/w" }).schema, a, "same after a restart");
  assert.notEqual(databaseFor(mock, WORKTREE, 1, { projectsDir: "/tmp/other" }).schema, a);
});

test("the browser tests and their server share the schema they name; a bad name is refused", () => {
  const e2e = { ...both, DARKROOM_MOCK: "1", DARKROOM_DB_SCHEMA: "e2e_1a2b3c4d" };
  assert.equal(databaseFor(e2e, WORKTREE, 1).schema, "e2e_1a2b3c4d");
  for (const bad of ["public", "e2e_x; drop schema public", "E2E_ABC", "films"])
    assert.throws(() => databaseFor({ ...e2e, DARKROOM_DB_SCHEMA: bad }, WORKTREE, 1), /DARKROOM_DB_SCHEMA/);
  // only test mode may name a schema: real Darkroom always uses production's own
  assert.equal(databaseFor({ ...both, DARKROOM_DB_SCHEMA: "e2e_1a2b3c4d" }, MAIN, 1).schema, null);
});

test("a worktree never runs for real, even with the production URL copied into its .env", () => {
  for (const checkout of [WORKTREE, OTHER_WORKTREE])
    assert.throws(() => databaseFor({ ...both }, checkout, 1), /Worktrees run in test mode: npm run mock/);
});

test("test mode without a dev URL refuses rather than falling back to production", () => {
  assert.throws(() => databaseFor({ DATABASE_URL: PROD, DARKROOM_MOCK: "1" }, MAIN, 1), /DATABASE_URL_DEV/);
});

test("real mode without a production URL refuses", () => {
  assert.throws(() => databaseFor({ DATABASE_URL_DEV: DEV }, MAIN, 1), /DATABASE_URL\b/);
});

test("a dev URL that points at production's endpoint is refused, pooled or direct", () => {
  for (const wrong of [PROD, PROD_DIRECT])
    assert.throws(
      () => databaseFor({ DATABASE_URL: PROD, DATABASE_URL_DEV: wrong, DARKROOM_MOCK: "1" }, WORKTREE, 1),
      /points at production/,
    );
  // ...also when production's endpoint is only known from the record real Darkroom left, not from this .env.
  assert.throws(
    () =>
      databaseFor({ DATABASE_URL_DEV: PROD, DARKROOM_MOCK: "1" }, WORKTREE, 1, {
        productionEndpoint: "ep-bold-dust-a1b2c3",
      }),
    /points at production/,
  );
});

test("an endpoint is named the same whether the URL is pooled or direct", () => {
  assert.equal(endpointOf(PROD), "ep-bold-dust-a1b2c3");
  assert.equal(endpointOf(PROD_DIRECT), "ep-bold-dust-a1b2c3");
  assert.equal(endpointOf(DEV), "ep-purple-meadow-d4e5f6");
});

test("a worktree is known by its .git file or by living under .claude/worktrees", () => {
  assert.equal(isWorktree(MAIN), false);
  assert.equal(isWorktree(WORKTREE), true);
  assert.equal(isWorktree(OTHER_WORKTREE), true);
  assert.equal(isWorktree({ root: "/x/.claude/worktrees/y", gitIsFile: false }), true);
});

// The rule applied to this very checkout: loading Darkroom's config for real stops in a worktree and runs in the
// main checkout; in test mode it always loads.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { thisCheckout } from "../server/store/target.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = env =>
  spawnSync(process.execPath, ["--import", "tsx", "-e", 'await import("./server/config.ts"); console.log("loaded")'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    encoding: "utf8",
  });

test("this checkout: a real run stops in a worktree and starts in the main checkout; test mode always starts", () => {
  const real = load({});
  if (isWorktree(thisCheckout(ROOT))) {
    assert.notEqual(real.status, 0);
    assert.match(real.stderr, /Worktrees run in test mode: npm run mock/);
  } else assert.match(real.stdout, /loaded/);
  assert.match(load({ DARKROOM_MOCK: "1" }).stdout, /loaded/);
});

// DARKROOM_REAL_PROVIDER_VERIFY: a provider-only escape hatch for proving a real key/call works from test
// mode (server/providers/elevenlabs.ts). databaseFor() must never look at it, so test mode still always lands on
// the dev branch, in its own schema, whether or not it's set — this is the root-cause guarantee that makes it
// structurally impossible for the verify flag to ever point real calls at production.
test("DARKROOM_REAL_PROVIDER_VERIFY changes nothing about which database test mode uses", () => {
  const mock = { ...both, DARKROOM_MOCK: "1" };
  const verify = { ...mock, DARKROOM_REAL_PROVIDER_VERIFY: "1" };
  for (const checkout of [MAIN, WORKTREE, OTHER_WORKTREE]) {
    const plain = databaseFor(mock, checkout, 4242);
    const withVerify = databaseFor(verify, checkout, 4242);
    assert.deepEqual(withVerify, plain, checkout.root);
    assert.equal(withVerify.kind, "dev");
    assert.equal(withVerify.url, DEV);
  }
  // Setting it WITHOUT test mode doesn't unlock production either: a worktree still refuses, exactly as before.
  assert.throws(
    () => databaseFor({ ...both, DARKROOM_REAL_PROVIDER_VERIFY: "1" }, WORKTREE, 1),
    /Worktrees run in test mode: npm run mock/,
  );
});

// The same guarantee, through the real module loader (not just the pure function above): server/store/db.ts's
// `MOCK !== (t.kind === "dev")` check reads only DARKROOM_MOCK from server/config.ts, never the verify flag, so it
// still holds with the verify flag set. Exercised the way real Darkroom loads config, inside this checkout.
test("the verify flag doesn't change what DARKROOM_MOCK itself resolves to in config.ts", () => {
  const read = (env, varName) =>
    spawnSync(
      process.execPath,
      ["--import", "tsx", "-e", `const c = await import("./server/config.ts"); console.log(c.${varName});`],
      { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: "utf8" },
    );
  assert.match(read({ DARKROOM_MOCK: "1" }, "MOCK").stdout, /^true/m);
  assert.match(read({ DARKROOM_MOCK: "1", DARKROOM_REAL_PROVIDER_VERIFY: "1" }, "MOCK").stdout, /^true/m);
  assert.match(
    read({ DARKROOM_MOCK: "1", DARKROOM_REAL_PROVIDER_VERIFY: "1" }, "REAL_PROVIDER_VERIFY").stdout,
    /^true/m,
  );
  // Without test mode, the verify flag alone changes nothing for MOCK either.
  const noMock = read({ DARKROOM_REAL_PROVIDER_VERIFY: "1" }, "MOCK");
  if (isWorktree(thisCheckout(ROOT)))
    assert.notEqual(noMock.status, 0); // still stops: real mode in a worktree
  else assert.match(noMock.stdout, /^false/m);
});
