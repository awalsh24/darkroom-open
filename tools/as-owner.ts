// Import this first in a tool that changes production's tables (db:migrate, db:move): from here on, its database
// connections sign in as the owner instead of darkroom_app. The owner's address lives in ~/.config/darkroom/owner.env,
// outside every checkout, so a worktree never has it; it must point at the same production database as .env.
// Before the roles exist (the first db:migrate), .env's own address is still the owner's, and that is used.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const OWNER_FILE = path.join(os.homedir(), ".config", "darkroom", "owner.env");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function readEnvFile(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

const endpoint = (url: string) => new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");

const env = readEnvFile(path.join(ROOT, ".env"));
const saved = readEnvFile(OWNER_FILE);
const production = process.env.DATABASE_URL || env.DATABASE_URL;
if (!production) throw new Error("No DATABASE_URL in .env: there's no production database to work on.");

export const owner = saved.DATABASE_URL_OWNER
  ? { pooled: saved.DATABASE_URL_OWNER, direct: saved.DATABASE_URL_OWNER_UNPOOLED || saved.DATABASE_URL_OWNER }
  : decodeURIComponent(new URL(production).username) === "neondb_owner"
    ? { pooled: production, direct: process.env.DATABASE_URL_UNPOOLED || env.DATABASE_URL_UNPOOLED || production }
    : null;
if (!owner)
  throw new Error(`The owner's address isn't in ${OWNER_FILE}, and .env's is darkroom_app's. Restore owner.env first.`);
if (endpoint(owner.pooled) !== endpoint(production))
  throw new Error("owner.env points at a different database from .env's DATABASE_URL. Nothing was changed.");

export const appUrl = production;
process.env.DATABASE_URL = owner.pooled;
