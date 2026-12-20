// Run with: npm test
// Shots get added and deleted in Darkroom while Claude works on the film's draft through the MCP. The draft follows
// what happened, the way Load will: a shot that was deleted leaves the draft, a shot that was added joins it at its
// place with its fields, and no plan undoes either. Runs against a throwaway folder.
import { film, raw, writeRaw } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import { applyPlanIfNew } from "../server/services/plans.js";
import { loadProject, saveFromPage } from "../server/services/projects.js";
import * as draft from "../mcp/draft.js";

const DESIGN = { silhouette: "s", color: "#123456", asymmetry: "a", mark: "m", contrast: "c", prop: "p" };
const ids = list => list.map(s => String(s.id));

// A film whose plan Claude published and that was then loaded: shots 1, 2, 3.
async function planned() {
  const id = await film({ title: "Followed film" });
  await draft.upsertCharacter(id, "main", { name: "Ren", sheetPrompt: "He is Ren.", design: DESIGN });
  await draft.upsertShots(
    id,
    [1, 2, 3].map(n => ({ key: n, fields: { label: `Shot ${n}`, action: `Ren does thing ${n}.` } })),
  );
  assert.equal((await draft.publish(id)).published, true);
  await applyPlanIfNew(id, { force: true }); // two plans can share a minute, and so a version
  // An approved style frame (December, playbook 4.6/12), so a later frame prompt in these tests isn't itself what's
  // under test here, it's just allowed to exist. Written straight to the raw doc: approving a picture is the
  // server's own job (images.ts), not something a page save can fabricate.
  const doc = await raw(id);
  doc.locations.push({
    id: "style1",
    name: "Style",
    styleFrame: true,
    still: { status: "approved", file: "style/1.png" },
  });
  await writeRaw(doc);
  return id;
}

// What happens on the page: the page sends the whole film back.
async function page(id, fn) {
  const p = await loadProject(id);
  fn(p);
  await saveFromPage(id, p);
}
const addShot = (p, after, fields) => {
  const shot = { id: Math.max(...p.shots.map(s => Number(s.id))) + 1, label: "New shot", ...fields };
  p.shots.splice(p.shots.findIndex(s => String(s.id) === String(after)) + 1, 0, shot);
  return shot.id;
};

const followWords = /make_plan|deleted this|added this|reordered or added/;

test("a shot the user deleted leaves the draft once, and no warning about it repeats", async () => {
  const id = await planned();
  await page(id, p => (p.shots = p.shots.filter(s => s.id !== 2)));
  const r = await draft.upsertShot(id, 1, { vo: "Hello." });
  assert.deepEqual(ids((await draft.loadDraft(id)).shots), ["1", "3"]);
  assert.ok(
    r.followed.some(x => /deleted shot 2 "Shot 2" \(id 2\)/.test(x)),
    JSON.stringify(r),
  );
  assert.ok(
    !(await draft.checkDraft(id)).some(x => followWords.test(x.msg)),
    JSON.stringify(await draft.checkDraft(id)),
  );
  assert.equal((await draft.upsertShot(id, 1, { vo: "Hi." })).followed, undefined, "said once, not on every change");
  // Numbers match his timeline again: shot 2 is the one he sees as 2.
  assert.match((await draft.upsertShot(id, { n: 2 }, { vo: "Bye." })).done, /shot 2 "Shot 3" \(id 3\)/);
});

test("a deleted id can't come back through the draft", async () => {
  const id = await planned();
  await page(id, p => (p.shots = p.shots.filter(s => s.id !== 3)));
  await assert.rejects(
    async () => await draft.upsertShot(id, 3, { label: "Again" }),
    /The user deleted the shot with id 3/,
  );
  assert.ok(!ids((await draft.loadDraft(id)).shots).includes("3"));
});

test("a shot the user added joins the draft at their place with their fields, and Load keeps it", async () => {
  const id = await planned();
  let mine;
  await page(id, p => (mine = addShot(p, 1, { action: "He waves.", vo: "Look." })));
  const d = await draft.loadDraft(id);
  assert.deepEqual(ids(d.shots), ["1", String(mine), "2", "3"]);
  const his = d.shots[1];
  assert.equal(his.action, "He waves.");
  assert.equal(his.vo, "Look.");
  const issues = await draft.checkDraft(id);
  assert.ok(!issues.some(x => followWords.test(x.msg)), JSON.stringify(issues));
  // Claude numbers it the way the page does.
  const r = await draft.upsertShot(id, { n: 2 }, { cam: "Low, close." });
  assert.match(r.done, new RegExp(`shot 2 "New shot" \\(id ${mine}\\)`));
  assert.equal((await draft.publish(id)).published, true);
  await applyPlanIfNew(id, { force: true }); // two plans can share a minute, and so a version
  const p = await loadProject(id);
  assert.deepEqual(ids(p.shots), ["1", String(mine), "2", "3"]);
  const s = p.shots[1];
  assert.equal(s.action, "He waves.");
  assert.equal(s.vo, "Look.");
  assert.equal(s.cam, "Low, close.");
  // Loaded, it's the plan's now: the draft keeps no record of where it came from.
  await draft.upsertShot(id, 1, { vo: "Hey." });
  assert.equal((await draft.loadDraft(id)).fromFilm, undefined);
});

test("his later edits to his added shot reach the draft, and Load keeps the ones made after publishing", async () => {
  const id = await planned();
  let mine;
  await page(id, p => (mine = addShot(p, 3, { action: "He sits." })));
  await draft.loadDraft(id); // the draft took his shot
  await page(id, p => (p.shots.find(s => s.id === mine).action = "He kneels."));
  await draft.upsertShot(id, mine, { cam: "Low, close." });
  assert.equal(
    (await draft.loadDraft(id)).shots.find(s => s.id === mine).action,
    "He kneels.",
    "the draft follows his edit",
  );
  assert.equal((await draft.publish(id)).published, true);
  await page(id, p => (p.shots.find(s => s.id === mine).action = "He lies down.")); // after publishing, before Load
  await applyPlanIfNew(id, { force: true }); // two plans can share a minute, and so a version
  const s = (await loadProject(id)).shots.find(x => x.id === mine);
  assert.equal(s.action, "He lies down.", "Load never undoes his edit");
  assert.equal(s.cam, "Low, close.", "Claude's change to his shot loads");
});

test("a prompt the user typed on their added shot can't be overwritten by the draft", async () => {
  const id = await planned();
  let mine;
  await page(id, p => (mine = addShot(p, 3, { prompt: "His words." })));
  await draft.upsertShot(id, mine, { action: "He stands." }); // the draft takes his shot and its prompt
  assert.equal((await draft.loadDraft(id)).shots.find(s => s.id === mine).prompt, "His words.");
  await draft.upsertShot(id, mine, { prompt: "Claude's words." });
  await page(id, p => (p.shots.find(s => s.id === mine).prompt = "His newer words."));
  const r = await draft.upsertShot(id, mine, { vo: "x" });
  assert.ok(
    r.issues.some(
      x => x.level === "error" && /The user edited this prompt/.test(x.msg) && /His newer words/.test(x.msg),
    ),
    JSON.stringify(r.issues),
  );
  assert.ok(!r.issues.some(x => /make_plan/.test(x.msg)));
});

test("a plan can't remove a shot the user added; they delete it in Darkroom", async () => {
  const id = await planned();
  let mine;
  await page(id, p => (mine = addShot(p, 1, {})));
  await assert.rejects(async () => await draft.removeShot(id, mine, true), /the user added/);
  assert.ok(ids((await draft.loadDraft(id)).shots).includes(String(mine)));
});

test("a new draft shot that took the id the user's new shot now has moves to a new id, and both stay", async () => {
  const id = await planned();
  await draft.upsertShot(id, 4, { label: "Claude's", action: "Ren leaves." }, 3);
  await draft.upsertShot(id, 5, { label: "After", base: "shot:4", contRef: "shot:4" }, 4);
  let mine;
  await page(id, p => (mine = addShot(p, 3, { label: "His", action: "He waits." })));
  assert.equal(mine, 4, "the page numbers his shot after the film's, not the draft's");
  const r = await draft.upsertShot(id, 1, { vo: "x" });
  const d = await draft.loadDraft(id),
    claudes = d.shots.find(s => s.label === "Claude's");
  assert.ok(claudes && claudes.id !== 4 && ![1, 2, 3, 4, 5].includes(Number(claudes.id)), JSON.stringify(d.shots));
  assert.equal(d.shots.find(s => s.id === 4).label, "His");
  const after = d.shots.find(s => s.id === 5);
  assert.equal(after.base, `shot:${claudes.id}`);
  assert.equal(after.contRef, `shot:${claudes.id}`);
  assert.ok(
    r.followed.some(x => /moved to id/.test(x)),
    JSON.stringify(r),
  );
});

test("while his order stands, moving a shot in the draft is refused rather than ignored on Load", async () => {
  const id = await planned();
  await page(id, p => (p.shots = [p.shots[2], p.shots[0], p.shots[1]]));
  assert.deepEqual(ids((await draft.loadDraft(id)).shots), ["3", "1", "2"], "the draft follows his order");
  await assert.rejects(async () => await draft.upsertShot(id, 3, {}, 2), /order/);
  await draft.upsertShot(id, 9, { label: "New" }, 1); // a new shot still goes where it's put
  assert.deepEqual(ids((await draft.loadDraft(id)).shots), ["3", "1", "9", "2"]);
});

test("a film that never loaded a plan keeps the shots the user made, and the draft starts with them", async () => {
  const id = await film({ title: "His film", shots: [{ id: 1, label: "His first", action: "He sits." }] });
  await draft.upsertCharacter(id, "main", { name: "Ren", sheetPrompt: "He is Ren.", design: DESIGN });
  assert.deepEqual(ids((await draft.loadDraft(id)).shots), ["1"]);
  await draft.upsertShot(id, 2, { label: "Claude's", action: "He stands." });
  assert.equal((await draft.publish(id)).published, true);
  await applyPlanIfNew(id, { force: true }); // two plans can share a minute, and so a version
  const p = await loadProject(id);
  assert.deepEqual(ids(p.shots), ["1", "2"]);
  assert.equal(p.shots[0].action, "He sits.");
});

test("no plan-check message points at make_plan.py", async () => {
  const id = await planned();
  await page(id, p => {
    p.shots[0].action = "His action.";
    p.shots[0].prompt = "His prompt.";
    p.format = "16:9";
  });
  const issues = await draft.checkDraft(id, {
    ...(await draft.loadDraft(id)),
    format: "9:16",
    shots: (await draft.loadDraft(id)).shots.map(s => (s.id === 1 ? { ...s, action: "x", prompt: "y" } : s)),
  });
  assert.ok(
    issues.some(x => /The user/.test(x.msg)),
    JSON.stringify(issues),
  );
  for (const x of issues) assert.doesNotMatch(x.msg, /make_plan/);
});

test("a page based on an older revision can't undo a plan Load (a stale tab's autosave)", async () => {
  const id = await planned();
  // A tab opened right after the film's own creation, before this Load ever happened — holding the exact state a
  // stale browser tab would still have.
  const stale = await loadProject(id);
  const fixedPrompt =
    "Extreme close-up, camera 20 centimeters from the wall at the height of the switch, level. In the middle of " +
    "the frame a white switch in the OFF position. Only his hand is in the frame.";
  await draft.upsertShot(id, 1, { insert: true, prompt: fixedPrompt });
  assert.equal((await draft.publish(id)).published, true);
  await applyPlanIfNew(id, { force: true }); // two plans can share a minute, and so a version
  // The stale tab's autosave must be refused outright, not merged over the Load (stalePlan catches this specific
  // case; staleBase, tested on its own in engine.test.js, is the general form for staleness a plan didn't cause).
  await assert.rejects(() => saveFromPage(id, stale), /Refresh this page/);
  const after = await loadProject(id);
  assert.equal(after.shots.find(s => s.id === 1).prompt, fixedPrompt, "the plan's prompt survives");
});
