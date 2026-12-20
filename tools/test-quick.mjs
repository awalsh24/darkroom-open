// npm run test:quick -- <files>   (see README.md "Tests")
//
// Always passes an explicit file list to node's test runner — never falls through to its own default discovery.
// That default matches *any* .js/.mjs/.cjs file under a directory literally named test/, not just *.test.js files,
// so a bare `node --test` (no glob, no files) used to sweep up test/support/sandbox.js, sandbox-shared.js,
// sandbox-realdb.js and pglite-target.js as if each were its own test file. Each one starts a PGlite instance with
// a listening TCP socket (pglite-socket) and registers a node:test after() hook, but since the file defines no
// test() of its own, nothing ever drives that hook: the open socket is a live libuv handle, so the process never
// exits. No test runs inside it either, so --test-timeout never arms. The result: a node process at 0% CPU,
// hanging forever (Nov 24: traced a recurring multi-hour hang in npm run test:quick to exactly this — confirmed by
// reproducing it directly: a bare run spawned a child whose full command line was
// `node --import tsx test/support/sandbox.js`, sitting idle with a LISTENing socket, never returning).
//
// Fix: test:quick only ever runs with an explicit glob (no args: the same safe file list npm test uses) or the
// exact files given after `--`. It can never reach node's own default discovery.
import { spawnSync } from "node:child_process";

const files = process.argv.slice(2);
const targets = files.length ? files : ["test/**/*.test.{js,ts}"];

const r = spawnSync(
  process.execPath,
  ["--import", "tsx", "--test", "--test-reporter=dot", "--test-timeout=180000", ...targets],
  { stdio: "inherit", env: { ...process.env, DARKROOM_MOCK: "1" } },
);
process.exit(r.status ?? 1);
