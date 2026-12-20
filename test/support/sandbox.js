// Import this first in any test that writes to disk. It points Darkroom at a throwaway projects folder in test mode,
// and its database at a fresh in-process Postgres (PGlite) of its own — never the Neon dev branch, so tests can never
// touch a real film, spend money, or leave this machine. test/support/sandbox-realdb.js is the one exception: tests
// that need the dev branch itself.
//
// Nothing here is awaited before prepareEnv(): a test file can static-import another module alongside this one (one
// that reaches server/config.js), and that sibling is free to evaluate before this file's own await resumes. Setting
// DARKROOM_PROJECTS before the first await keeps it set before config.js ever reads it, no matter what else the test
// file imports (an earlier version awaited PGlite's own start-up first, and config.js read DARKROOM_PROJECTS
// before it was ever set, landing test films and R2 fixtures in the real projects/ folder instead of a throwaway one).
import { after } from "node:test";
import { prepareEnv, setupSandbox } from "./sandbox-shared.js";
import { startPglite } from "./pglite-target.js";

prepareEnv();

const pglite = await startPglite();
process.env.DATABASE_URL_DEV = pglite.url;
const api = await setupSandbox();
// Registered after setupSandbox's own closeDb hook, so it runs after it: the schema is dropped before PGlite stops.
after(pglite.stop);

export const { root, film, ledger, raw, writeRaw, shot } = api;
