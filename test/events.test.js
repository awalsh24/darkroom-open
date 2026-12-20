// Run with: npm test
// Product events. The page sends batches to POST /api/events; each event is stored plain and
// self-describing, test mode is flagged, and a bad batch is refused whole. Throwaway film, this file's own PGlite instance.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createRouter } from "../server/lib/http.js";
import { register } from "../server/routes.js";
import { listEvents, MAX_BATCH } from "../server/store/events.js";
import { EVENT_NAMES, isEventName } from "../shared/events.js";

const router = createRouter();
register(router);
const send = body => {
  const m = router.match("POST", "/api/events");
  assert.ok(m, "no route for POST /api/events");
  return m.handler(m.params, body);
};
const ev = (over = {}) => ({
  session: "s1",
  at: "2026-11-19T10:00:00.000Z",
  name: "button_clicked",
  film: "f",
  step: "frames",
  shot: "2",
  kind: null,
  label: "Generate",
  build: "b1",
  ...over,
});

test("a batch is stored with its context, in order, and flagged as test mode", async () => {
  const id = await film({});
  await send({
    events: [
      ev({ film: id, at: "2026-11-19T10:00:01.000Z", name: "step_viewed", label: null }),
      ev({ film: id, at: "2026-11-19T10:00:02.000Z", data: { seconds: 4 }, name: "step_left", label: null }),
      ev({ film: id, at: "2026-11-19T10:00:03.000Z" }),
    ],
  });
  const rows = await listEvents(id);
  assert.deepEqual(
    rows.map(r => r.name),
    ["step_viewed", "step_left", "button_clicked"],
  );
  const click = rows[2];
  assert.equal(click.session, "s1");
  assert.equal(click.step, "frames");
  assert.equal(click.shot, "2");
  assert.equal(click.label, "Generate");
  assert.equal(click.build, "b1");
  assert.equal(click.mock, true);
  assert.deepEqual(rows[1].data, { seconds: 4 });
});

test("an event with no film (a page that hasn't opened one) is kept", async () => {
  await send({ events: [ev({ film: null, step: null, shot: null, session: "no-film" })] });
  const rows = await listEvents(null);
  assert.ok(rows.some(r => r.session === "no-film"));
});

test("every event name is object_action, and a name outside the list is refused", async () => {
  for (const n of EVENT_NAMES) assert.match(n, /^[a-z]+(_[a-z]+)+$/, n);
  assert.equal(isEventName("button_clicked"), true);
  assert.equal(isEventName("whatever"), false);
  const id = await film({});
  await assert.rejects(
    async () => send({ events: [ev({ film: id }), ev({ film: id, name: "typed_text" })] }),
    e => e.status === 400,
  );
  assert.deepEqual(await listEvents(id), [], "a refused batch stores none of its events");
});

test("a batch that is too big, an empty one, or a label that is an essay is refused", async () => {
  const bad = e =>
    assert.rejects(
      async () => send(e),
      err => err.status === 400,
    );
  await bad({ events: [] });
  await bad({ events: Array.from({ length: MAX_BATCH + 1 }, () => ev()) });
  await bad({ events: [ev({ label: "x".repeat(500) })] });
  await bad({ events: [ev({ at: "yesterday" })] });
});

test("data holds small plain values only", async () => {
  const id = await film({});
  await send({ events: [ev({ film: id, data: { ok: true, ms: 12, note: "x" } })] });
  const [row] = await listEvents(id);
  assert.deepEqual(row.data, { ok: true, ms: 12, note: "x" });
  await assert.rejects(
    async () => send({ events: [ev({ film: id, data: { big: "y".repeat(5000) } })] }),
    e => e.status === 400,
  );
  await assert.rejects(
    async () => send({ events: [ev({ film: id, data: { nested: { a: 1 } } })] }),
    e => e.status === 400,
  );
});
