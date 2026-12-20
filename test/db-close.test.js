// Run with: npm test
// Once a test run's schema is dropped, nothing can bring it back (a call that wasn't awaited landed after the
// drop, opened a fresh connection and quietly re-created the schema, so test schemas piled up on dev). A late call now
// fails loudly, naming the cause, and the schema stays gone.
// The one test (of all of test/) that runs against real Postgres (the Neon dev branch) rather than PGlite: a smoke
// test that the real thing still behaves the way PGlite stands in for it.
import "./support/sandbox-realdb.js";
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { closeDb, whichDatabase } from "../server/store/db.js";
import { readFilmDoc, saveFilmDoc } from "../server/store/films.js";

const schemaExists = async name => {
  const c = new pg.Client({
    connectionString: process.env.DATABASE_URL_DEV.replace("sslmode=require", "sslmode=verify-full"),
  });
  await c.connect();
  try {
    return (await c.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [name])).rowCount === 1;
  } finally {
    await c.end();
  }
};

test("after the run's schema is dropped, a late call fails loudly and the schema stays gone", async () => {
  await saveFilmDoc({ id: "late", title: "Late" });
  const { schema } = whichDatabase();
  assert.equal(await schemaExists(schema), true);
  await closeDb({ drop: true });
  await assert.rejects(readFilmDoc("late"), /already removed.*after its tests ended/);
  assert.equal(await schemaExists(schema), false, "not re-created by the late call");
});
