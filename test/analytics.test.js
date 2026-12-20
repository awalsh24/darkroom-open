// Run with: npm test
// What looks across every film: Films' sort order depends on updatedAt meaning "edited", not "a background job
// touched this row".
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject } from "../server/services/projects.js";
import { refreshMetrics } from "../server/services/analytics.js";

const OLD = "2020-01-01T00:00:00.000Z";

async function postedFilm() {
  return film({
    updatedAt: OLD,
    posts: [
      {
        id: "post-1",
        at: new Date().toISOString(),
        file: "final/film.mp4",
        status: "done",
        platforms: ["tiktok"],
        captions: {},
        results: { tiktok: { state: "done", bufferId: "buf-1" } },
      },
    ],
  });
}

test("refreshing Buffer stats pulls metrics but never moves updatedAt", async () => {
  const id = await postedFilm();
  const r = await refreshMetrics({ force: true });
  assert.equal(r.updated, 1);
  const p = await loadProject(id);
  assert.equal(p.updatedAt, OLD, "a stats refresh isn't an edit");
  assert.ok(p.posts[0].results.tiktok.metrics, "the metrics still landed");
  assert.ok(p.posts[0].results.tiktok.metricsCheckedAt);
});
