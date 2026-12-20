// Run with: npm test
// The publishing and data-collection switches (DARKROOM_PUBLISHING, DARKROOM_DATA_COLLECTION): off removes the Post
// step, the Schedule/Analytics tabs, their routes, the publishing part of /api/health, the Making tab and the
// query_data MCP tool; the core pipeline, ending at a plain Export step, works exactly the same either way. Every
// other test file runs with both switches on (test/support/sandbox-shared.js), so that side is already covered.
//
// This file sets the switches to "0" before anything that reaches server/config.js is imported. A plain assignment
// above a static import would run too late: import declarations are hoisted and evaluate before any other top-level
// code in the file, in declaration order, no matter where they're written - so every module below that touches
// server/config.js (directly or through server/, mcp/) has to be a dynamic import instead, after the assignment.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

process.env.DARKROOM_PUBLISHING = "0";
process.env.DARKROOM_DATA_COLLECTION = "0";
const { film, root } = await import("./support/sandbox.js");
const { createRouter } = await import("../server/lib/http.js");
const { register } = await import("../server/routes.js");
const { emptyFrame, emptyClip } = await import("../server/services/projects.js");
const { exportFilePath, hasFfmpeg } = await import("../server/services/exporter.js");

const router = createRouter();
register(router);
const call = (method, p, body = {}) => {
  const m = router.match(method, p);
  return m ? m.handler(m.params, body) : null;
};
const gone = (method, p) => assert.equal(router.match(method, p), null, `${method} ${p} should not be registered`);

const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };
const noFfmpeg = !hasFfmpeg() && "needs ffmpeg";

test("with both switches off, the publishing and data-collection routes don't exist", () => {
  gone("GET", "/api/schedule");
  gone("GET", "/api/analytics");
  gone("POST", "/api/analytics/refresh");
  gone("GET", "/api/ready-to-post");
  gone("GET", "/api/posting/accounts");
  gone("POST", "/api/projects/x/final/from-ready");
  gone("POST", "/api/projects/x/captions/draft");
  gone("POST", "/api/projects/x/publish");
  gone("GET", "/api/making");
});

test("with both switches off, core routes still work", async () => {
  const r = await call("GET", "/api/films");
  assert.ok(r.films !== undefined);
});

test("with both switches off, /api/health says so and drops the publishing fields", async () => {
  const h = await call("GET", "/api/health");
  assert.equal(h.publishing, false);
  assert.equal(h.dataCollection, false);
  assert.ok(!("posting" in h));
  assert.ok(!("postingSetup" in h));
});

test("the Export step still renders and downloads the cut with both switches off", { skip: noFfmpeg }, async () => {
  const id = await film(
    {
      shots: [{ ...SHOT, frame: { ...emptyFrame(), file: "keyframes/1.png", status: "approved" }, clip: emptyClip() }],
    },
    ["keyframes/1.png"],
  );
  const r = await call("POST", `/api/projects/${id}/animatic`);
  assert.ok(r.url.startsWith(`/projects/${id}/exports/`));
  const rel = r.url.split("/exports/")[1];
  const resolved = exportFilePath(id, rel);
  assert.ok(resolved && fs.existsSync(resolved), "the file the Download button would fetch must exist");
});

test("exportFilePath refuses a path that would escape the exports folder", async () => {
  const id = await film({
    shots: [{ ...SHOT, frame: { ...emptyFrame(), file: "keyframes/1.png" }, clip: emptyClip() }],
  });
  assert.equal(exportFilePath(id, "../../etc/passwd"), null);
  assert.ok(exportFilePath(id, "clip.mp4"));
});

test("with data collection off, the MCP server never registers query_data", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", path.join(here, "..", "mcp", "server.ts")],
    env: { ...process.env, DARKROOM_PROJECTS: root, DARKROOM_MOCK: "1", DARKROOM_DATA_COLLECTION: "0" },
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    const names = (await client.listTools()).tools.map(t => t.name);
    assert.ok(!names.includes("query_data"), "query_data must not be registered with data collection off");
    assert.ok(names.includes("list_films"), "core tools must still be there");
  } finally {
    await client.close();
  }
});
