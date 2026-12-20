// Usage: npm run db:migrate [-- --roles]
// Brings production's tables up to date, signed in as the owner (tools/as-owner.ts), over the direct connection Neon
// advises for schema changes. --roles also sets up darkroom_app and darkroom_read (server/store/roles.ts):
//   - makes each role if it's missing and grants what it may do;
//   - the first time: copies .env to ~/.config/darkroom/env.before-roles, writes the owner's addresses to
//     ~/.config/darkroom/owner.env, points .env's DATABASE_URL at darkroom_app, adds DATABASE_URL_READ for darkroom_read,
//     and takes the owner's direct address (DATABASE_URL_UNPOOLED) out of .env. Every other line of .env stays.
// Real mode in the main checkout only (server/config.ts stops a worktree).
import { appUrl, OWNER_FILE, owner, readEnvFile } from "./as-owner.js";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { ROOT } from "../server/config.js";
import { migrateSchema } from "../server/store/db.js";
import { APP_ROLE, READ_ROLE, ensureRole, grantRoles, urlAs } from "../server/store/roles.js";

const strict = (url: string) => {
  const u = new URL(url);
  if (u.searchParams.get("sslmode")) u.searchParams.set("sslmode", "verify-full");
  return u.toString();
};

function writePrivate(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

// Replace or add KEY=value lines in .env, and drop the given keys; every other line stays as it is.
function editEnv(file: string, set: Record<string, string>, drop: string[]) {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const done = new Set<string>();
  const out = lines
    .filter(l => !drop.some(k => l.startsWith(`${k}=`)))
    .map(l => {
      const k = Object.keys(set).find(key => l.startsWith(`${key}=`));
      if (!k) return l;
      done.add(k);
      return `${k}=${set[k]}`;
    });
  for (const [k, v] of Object.entries(set)) if (!done.has(k)) out.push(`${k}=${v}`);
  fs.writeFileSync(file, out.join("\n"));
}

async function main() {
  const roles = process.argv.includes("--roles");
  const pool = new pg.Pool({ connectionString: strict(owner!.direct), max: 1 });
  try {
    const { from, to } = await migrateSchema(pool, "public");
    console.log(from === to ? `✓ Tables already up to date (version ${to}).` : `✓ Tables updated: ${from} → ${to}.`);
    if (!roles) return;
    const c = await pool.connect();
    try {
      const appPw = await ensureRole(c, APP_ROLE),
        readPw = await ensureRole(c, READ_ROLE);
      await grantRoles(c, "public");
      console.log(`✓ ${APP_ROLE}: read, add, update. ${READ_ROLE}: read only. Grants applied.`);
      if (!appPw && !readPw) {
        console.log("Both roles were already there; .env is unchanged.");
        return;
      }
      if (!appPw || !readPw)
        throw new Error("Only one role was new, so .env can't be finished safely. Nothing in .env was changed.");
      const envFile = path.join(ROOT, ".env");
      const backup = path.join(path.dirname(OWNER_FILE), "env.before-roles");
      if (!fs.existsSync(backup)) writePrivate(backup, fs.readFileSync(envFile, "utf8"));
      const saved = readEnvFile(OWNER_FILE);
      if (!saved.DATABASE_URL_OWNER)
        writePrivate(
          OWNER_FILE,
          `# Neon production, as its owner (neondb_owner): only npm run db:migrate and npm run db:move use it.\n` +
            `DATABASE_URL_OWNER=${owner!.pooled}\nDATABASE_URL_OWNER_UNPOOLED=${owner!.direct}\n`,
        );
      editEnv(
        envFile,
        { DATABASE_URL: urlAs(appUrl, APP_ROLE, appPw), DATABASE_URL_READ: urlAs(appUrl, READ_ROLE, readPw) },
        ["DATABASE_URL_UNPOOLED"],
      );
      console.log(`✓ .env now signs Darkroom in as ${APP_ROLE}; the owner's addresses are in ${OWNER_FILE}.`);
      console.log(`  (.env as it was is kept at ${backup}.)`);
    } finally {
      c.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch(e => {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
