// Run with: npm test
// DARKROOM_REAL_PROVIDER_VERIFY (server/config.ts): a narrow, opt-in escape hatch so a provider can be
// proven against a real key/call from test mode, without a throwaway local patch and without ever touching
// production. These tests only check the gate itself (ready(), and which branch each call would take) — never a
// real network call, so npm test still never spends money or needs a real key. The safety guarantee that this
// flag can never redirect the database (test mode always lands on the Neon dev branch, whatever this flag is set
// to) is proven separately in test/db-target.test.js, against databaseFor() and against server/config.ts's own
// MOCK export.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { isWorktree, thisCheckout } from "../server/store/target.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNNING_IN_WORKTREE = isWorktree(thisCheckout(ROOT));

// Runs a one-liner in a fresh process with the given env, so each case gets its own module load of config.ts and
// elevenlabs.ts (both read their flags once, at import time). ELEVENLABS_API_KEY="" (defined but empty) stops
// config.ts's .env loader from filling it in from this checkout's real .env, so "no key" cases are really keyless.
function ready(env) {
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "-e", 'const e = await import("./server/providers/elevenlabs.ts"); console.log(e.ready());'],
    {
      cwd: ROOT,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ELEVENLABS_API_KEY: "", ...env },
      encoding: "utf8",
    },
  );
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`);
  return r.stdout.trim();
}

test("test mode alone (no verify flag): ready() is true with no key — the fake path, same as always", () => {
  assert.equal(ready({ DARKROOM_MOCK: "1" }), "true");
});

test("test mode + verify flag, but no real key: ready() is false — the fake path is off, and there's no key to call with", () => {
  assert.equal(ready({ DARKROOM_MOCK: "1", DARKROOM_REAL_PROVIDER_VERIFY: "1" }), "false");
});

test("test mode + verify flag + a key: ready() is true — the real-call path, gated on having a real key", () => {
  assert.equal(
    ready({ DARKROOM_MOCK: "1", DARKROOM_REAL_PROVIDER_VERIFY: "1", ELEVENLABS_API_KEY: "test-key-not-real" }),
    "true",
  );
});

test("the verify flag alone (no test mode) changes nothing: ready() still just needs a real key, same as real Darkroom always did", () => {
  // In a worktree, real mode (no DARKROOM_MOCK) never starts at all — config.ts stops it before provider code runs
  // (server/config.ts, "Worktrees run in test mode"), whether or not the verify flag is set. Only the main
  // checkout can reach this case; there, the verify flag alone is a no-op, exactly as server/config.ts documents.
  if (RUNNING_IN_WORKTREE) return;
  assert.equal(ready({ DARKROOM_REAL_PROVIDER_VERIFY: "1" }), "false");
  assert.equal(ready({ DARKROOM_REAL_PROVIDER_VERIFY: "1", ELEVENLABS_API_KEY: "test-key-not-real" }), "true");
});
