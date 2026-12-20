// Run with: npm test
// Every API route checks what it's sent. These go through the real router, so a page request the checks wrongly refuse
// fails here rather than as a dead button.
import { film, shot } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { emptyClip, emptyFrame } from "../server/services/projects.js";
import { createRouter } from "../server/lib/http.js";
import { register } from "../server/routes.js";

const router = createRouter();
register(router);
const call = (method, path, body = {}) => {
  const m = router.match(method, path);
  assert.ok(m, `no route for ${method} ${path}`);
  return m.handler(m.params, body);
};
const refused = (fn, status = 400) =>
  assert.rejects(
    async () => fn(),
    e => e.status === status,
  );
const picture = file => ({ ...emptyFrame(), file, status: "review", versions: [{ file }] });
const SHOT = { id: 1, label: "One", prompt: "A room.", motion: "He turns.", tier: "standard", dur: 3, noChar: true };
const made = async () =>
  await film({ shots: [{ ...SHOT, frame: picture("keyframes/1.png"), clip: emptyClip() }] }, ["keyframes/1.png"]);

test("a frame action the page sends goes through", async () => {
  const id = await made();
  await call("POST", `/api/projects/${id}/frames/kf/1/action`, { action: "approve" });
  assert.equal((await shot(id)).frame.status, "approved");
});

test("an action Darkroom doesn't have is refused plainly", async () => {
  const id = await made();
  await refused(() => call("POST", `/api/projects/${id}/frames/kf/1/action`, { action: "explode" }));
  await refused(() => call("POST", `/api/projects/${id}/clips/1/action`, { action: "explode" }));
  assert.equal((await shot(id)).frame.status, "review");
});

test("a picture kind that doesn't exist is refused", async () => {
  const id = await made();
  await refused(() => call("POST", `/api/projects/${id}/frames/nonsense/1/action`, { action: "approve" }));
  await refused(() => call("POST", `/api/projects/${id}/frames/nonsense/1/generate`, {}));
});

test("generating with no mode uses the normal path", async () => {
  const id = await made();
  const r = await call("POST", `/api/projects/${id}/frames/kf/1/generate`, {});
  assert.equal(r.project.shots[0].frame.status, "review");
});

test("a request missing what it needs says which field", async () => {
  const id = await made();
  await assert.rejects(
    async () => call("POST", `/api/projects/${id}/copy-look`, {}),
    e => e.status === 400 && /from/.test(e.message),
  );
});

test("a page save with a broken shot list is refused and changes nothing", async () => {
  const id = await made();
  await refused(() => call("PUT", `/api/projects/${id}`, { shots: "not a list" }));
  assert.equal((await shot(id)).label, "One");
});

test("a normal page save still works", async () => {
  const id = await made();
  const { project } = await call("GET", `/api/projects/${id}`);
  project.shots[0].label = "Renamed";
  await call("PUT", `/api/projects/${id}`, project);
  assert.equal((await shot(id)).label, "Renamed");
});

test("the Copy prompt route works for a character sheet", async () => {
  const id = await film({ character: { sheetPrompt: "Who it is." }, shots: [] });
  const r = await call("GET", `/api/projects/${id}/frames/sheet/main/prompt`, {});
  assert.ok(r.prompt);
});

test("the Films page renames a film by its id, and refuses a blank name", async () => {
  const id = await made();
  const r = await call("POST", `/api/projects/${id}/rename`, { title: "  The Long Night  " });
  assert.equal(r.project.title, "The Long Night");
  await refused(() => call("POST", `/api/projects/${id}/rename`, { title: "   " }));
  await refused(() => call("POST", `/api/projects/${id}/rename`, {}));
  assert.equal((await call("GET", `/api/projects/${id}`)).project.title, "The Long Night");
});
