// Run with: npm test
// A button wired by name fails silently when the handler moves: the click just does nothing. Direct handlers fail the type check instead.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const walk = d =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap(e =>
      e.isDirectory() ? walk(path.join(d, e.name)) : /\.[jt]sx?$/.test(e.name) ? [path.join(d, e.name)] : [],
    );
const code = walk("web/js")
  .map(f => fs.readFileSync(f, "utf8"))
  .join("\n");

test("every button is wired directly, not through a name looked up at click time", () =>
  assert.doesNotMatch(code, /data-(action|input|change)=/));
