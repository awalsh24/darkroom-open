// Production's roles. Darkroom connects as darkroom_app: it reads, adds and updates rows, and can't
// delete, empty, drop or change a table, so no bug in Darkroom can remove a film. darkroom_read only reads (Claude's
// queries). The owner (neondb_owner) is used only by npm run db:migrate and the film move, from a file worktrees never
// get (~/.config/darkroom/owner.env).
import crypto from "node:crypto";
import type pg from "pg";

export const APP_ROLE = "darkroom_app";
export const READ_ROLE = "darkroom_read";

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]{0,40}$/.test(s)) throw new Error(`"${s}" isn't a role or schema name Darkroom uses.`);
  return `"${s}"`;
};

type Runner = Pick<pg.PoolClient, "query">;

// Make the role if it isn't there. Returns its new password when it was just made (shown once, never stored here).
export async function ensureRole(c: Runner, name: string): Promise<string | null> {
  if ((await c.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name])).rowCount) return null;
  const password = crypto.randomBytes(24).toString("base64url");
  await c.query(`CREATE ROLE ${ident(name)} LOGIN PASSWORD '${password}'`);
  return password;
}

// What each role may do in the schema, now and for tables added later by the owner.
export async function grantRoles(c: Runner, schema: string, { app = APP_ROLE, read = READ_ROLE } = {}) {
  const S = ident(schema),
    A = ident(app),
    R = ident(read);
  for (const sql of [
    `GRANT USAGE ON SCHEMA ${S} TO ${A}, ${R}`,
    `REVOKE CREATE ON SCHEMA ${S} FROM ${A}, ${R}`,
    `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ${S} TO ${A}`,
    `REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA ${S} FROM ${A}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${S} TO ${A}`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA ${S} TO ${R}`,
    `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA ${S} FROM ${R}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${S} GRANT SELECT, INSERT, UPDATE ON TABLES TO ${A}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${S} GRANT USAGE, SELECT ON SEQUENCES TO ${A}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA ${S} GRANT SELECT ON TABLES TO ${R}`,
  ])
    await c.query(sql);
}

// The same connection string, signed in as another role.
export function urlAs(url: string, role: string, password: string): string {
  const u = new URL(url);
  u.username = role;
  u.password = password;
  return u.toString();
}
