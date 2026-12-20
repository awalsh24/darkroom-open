// Run with: npm test
// Production's roles, proved on the dev branch with throwaway roles: the app role reads, adds and updates, and is
// refused when it deletes, empties, drops, alters or makes a table; the read role only reads.
// Needs real Postgres: PGlite's socket adapter multiplexes every connection onto one real connection, so a second
// role connecting separately doesn't get its own enforced privileges the way a real backend process would.
import { film } from "./support/sandbox-realdb.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import { ensureRole, grantRoles, urlAs } from "../server/store/roles.js";
import { whichDatabase } from "../server/store/db.js";

const DEV = process.env.DATABASE_URL_DEV.replace("sslmode=require", "sslmode=verify-full");
const tag = crypto.randomBytes(3).toString("hex");
const app = `t_app_${tag}`,
  read = `t_read_${tag}`;

async function as(url, fn) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const refused = (p, why) => assert.rejects(p, e => /permission denied|must be owner/.test(e.message), why);

// An interrupted run (crash, timeout, Ctrl+C) never reaches its own cleanup below, leaving its throwaway
// t_app_*/t_read_* roles behind forever - enough of them exhausts the account's role quota and blocks every
// future run. Sweep anything matching this test's own naming pattern before making this run's roles.
async function sweepStaleRoles(c) {
  const stale = await c.query("SELECT rolname FROM pg_roles WHERE rolname ~ '^t_(app|read)_[0-9a-f]{6}$'");
  for (const { rolname } of stale.rows) {
    await c.query(`DROP OWNED BY "${rolname}"`).catch(() => {});
    await c.query(`DROP ROLE IF EXISTS "${rolname}"`).catch(() => {});
  }
}

test("the app role reads, adds and updates, and can't delete, empty, drop, alter or make tables", async () => {
  await film({ title: "Guarded" }); // sets this run's schema up
  const { schema } = whichDatabase();
  const owner = new pg.Client({ connectionString: DEV });
  await owner.connect();
  try {
    await sweepStaleRoles(owner);
    const appPw = await ensureRole(owner, app),
      readPw = await ensureRole(owner, read);
    assert.ok(appPw && readPw, "made just now");
    assert.equal(await ensureRole(owner, app), null, "made only once");
    await grantRoles(owner, schema, { app, read });
    const films = `"${schema}".films`;

    await as(urlAs(DEV, app, appPw), async c => {
      await c.query(`INSERT INTO ${films} (id, doc, rev, updated_at) VALUES ('r1', '{"id":"r1"}', 1, 'now')`);
      await c.query(`UPDATE ${films} SET rev = 2 WHERE id = 'r1'`);
      assert.equal((await c.query(`SELECT rev FROM ${films} WHERE id = 'r1'`)).rows[0].rev, 2);
      await c.query(`INSERT INTO "${schema}".spend (film, at, amount, note) VALUES ('r1', 'now', 1, 'x')`);
      await refused(c.query(`DELETE FROM ${films} WHERE id = 'r1'`), "delete");
      await refused(c.query(`TRUNCATE ${films}`), "empty");
      await refused(c.query(`DROP TABLE ${films}`), "drop");
      await refused(c.query(`ALTER TABLE ${films} ADD COLUMN x INT`), "alter");
      await refused(c.query(`CREATE TABLE "${schema}".sneaky (x INT)`), "make a table");
    });
    await as(urlAs(DEV, read, readPw), async c => {
      assert.equal((await c.query(`SELECT count(*) FROM ${films}`)).rows[0].count >= 1, true);
      await refused(c.query(`INSERT INTO ${films} (id, doc, rev, updated_at) VALUES ('r2', '{}', 1, 'now')`), "add");
      await refused(c.query(`UPDATE ${films} SET rev = 3`), "update");
    });
  } finally {
    for (const r of [app, read]) {
      await owner.query(`DROP OWNED BY "${r}"`).catch(() => {});
      await owner.query(`DROP ROLE IF EXISTS "${r}"`).catch(() => {});
    }
    await owner.end();
  }
});
