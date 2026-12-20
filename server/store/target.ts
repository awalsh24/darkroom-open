// Which database a run may use (only real Darkroom touches production).
//   real Darkroom, main checkout → production (DATABASE_URL)
//   test mode (unit tests, npm run mock, browser tests), anywhere → the Neon dev branch (DATABASE_URL_DEV), each run in
//     its own schema, dropped when it ends
//   a worktree → test mode only: .worktreeinclude copies .env, production URL included, so the checkout decides, not
//     what the .env happens to hold
// A dev URL that reaches production's endpoint is refused too, whether production is known from this .env or from the
// endpoint real Darkroom recorded the first time it connected.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Checkout {
  root: string;
  gitIsFile: boolean; // a worktree's .git is a file pointing at the main repository
}

export interface DbTarget {
  kind: "production" | "dev";
  url: string;
  schema: string | null; // dev only: this run's own schema
}

export type Env = Record<string, string | undefined>;

export class DbTargetError extends Error {}

export const isWorktree = (c: Checkout) =>
  c.gitIsFile || c.root.split(path.sep).join("/").includes("/.claude/worktrees/");

// Neon names a compute endpoint ep-<words>-<id>; the pooled host adds -pooler.
export function endpointOf(url: string): string {
  const host = new URL(url).hostname;
  return host.split(".")[0].replace(/-pooler$/, "");
}

const checkoutTag = (root: string) => crypto.createHash("sha1").update(root).digest("hex").slice(0, 8);

export function databaseFor(
  env: Env,
  checkout: Checkout,
  pid: number,
  { productionEndpoint = null, projectsDir = "" }: { productionEndpoint?: string | null; projectsDir?: string } = {},
): DbTarget {
  const testMode = env.DARKROOM_MOCK === "1";
  if (!testMode && isWorktree(checkout))
    throw new DbTargetError("Worktrees run in test mode: npm run mock. Real Darkroom runs from the main checkout.");
  if (!testMode) {
    if (!env.DATABASE_URL) throw new DbTargetError("Real Darkroom needs DATABASE_URL (the production branch) in .env.");
    return { kind: "production", url: env.DATABASE_URL, schema: null };
  }
  const dev = env.DATABASE_URL_DEV;
  if (!dev)
    throw new DbTargetError(
      "Test mode needs DATABASE_URL_DEV (the Neon dev branch) in .env; it never uses production.",
    );
  const production = [env.DATABASE_URL, env.DATABASE_URL_UNPOOLED]
    .filter((u): u is string => !!u)
    .map(endpointOf)
    .concat(productionEndpoint ? [productionEndpoint] : []);
  if (production.includes(endpointOf(dev)))
    throw new DbTargetError("DATABASE_URL_DEV points at production. Test mode refuses to start.");
  return { kind: "dev", url: dev, schema: devSchema(env, checkout, pid, projectsDir) };
}

// Where a test-mode run keeps its tables on dev:
//   DARKROOM_DB_SCHEMA  named by the caller: the browser tests and their server share one (e2e_<checkout>)
//   unit tests          run_<checkout>_<pid>: each test file's process alone, dropped when it ends
//   npm run mock        mock_<checkout + films folder>: the same after a restart, like the films folder it goes with
const NAMED_SCHEMA = /^(e2e|mock|run)_[a-z0-9_]{1,40}$/;
function devSchema(env: Env, checkout: Checkout, pid: number, projectsDir: string): string {
  const named = env.DARKROOM_DB_SCHEMA;
  if (named !== undefined) {
    if (!NAMED_SCHEMA.test(named))
      throw new DbTargetError(`DARKROOM_DB_SCHEMA "${named}" isn't a test schema (e2e_…, mock_… or run_…).`);
    return named;
  }
  if (env.NODE_TEST_CONTEXT) return `run_${checkoutTag(checkout.root)}_${pid}`;
  return `mock_${checkoutTag(`${checkout.root}\n${projectsDir}`)}`;
}

export const e2eSchema = (root: string) => `e2e_${checkoutTag(root)}`;

// ---------- this process ----------
export function thisCheckout(root: string): Checkout {
  const git = path.join(root, ".git");
  return { root, gitIsFile: fs.existsSync(git) && fs.statSync(git).isFile() };
}

// Where real Darkroom records production's endpoint, outside every checkout, so a worktree whose .env lacks the
// production URL still recognizes it.
export const productionRecord = () => path.join(os.homedir(), ".config", "darkroom", "production-endpoint");

export function recordedProductionEndpoint(): string | null {
  try {
    return fs.readFileSync(productionRecord(), "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function recordProductionEndpoint(url: string) {
  fs.mkdirSync(path.dirname(productionRecord()), { recursive: true });
  fs.writeFileSync(productionRecord(), endpointOf(url) + "\n");
}
