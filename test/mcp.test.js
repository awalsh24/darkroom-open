// Run with: npm test
// The MCP is how Claude sets up a film without touching code: every change goes into a draft the plan check reviews at
// once, and only a draft with no errors becomes plan.json, ready to Load. Runs against a throwaway folder.
import { film, root } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { assetPath, emptyFrame, loadProject, projectDir } from "../server/services/projects.js";
import { mockImage } from "../server/providers/mock.js";
import * as draft from "../mcp/draft.js";
import { hasFfmpeg } from "../server/services/exporter.js";
import { loadTimeline } from "../server/services/editor.js";
import { listPlanVersions } from "../server/store/records.js";
import { execFileSync } from "node:child_process";
import { writeEditDoc } from "../server/store/films.js";
import { normalizeEdit, itemById } from "../shared/edit.js";

const DESIGN = { silhouette: "s", color: "#123456", asymmetry: "a", mark: "m", contrast: "c", prop: "p" };
const blank = async () => await film({ title: "Draft film" });

test("a new draft starts from the last published plan", async () => {
  const id = await blank();
  fs.writeFileSync(
    path.join(projectDir(id), "plan.json"),
    JSON.stringify({ version: "v1", shots: [{ id: 1, label: "a" }] }),
  );
  assert.equal((await draft.loadDraft(id)).shots[0].label, "a");
});

test("a field Darkroom doesn't know is refused, so nothing is lost on Load", async () => {
  const id = await blank();
  await assert.rejects(
    async () => await draft.upsertShot(id, 1, { label: "a", lens: "35mm" }),
    /Unknown shot field: lens/,
  );
  await assert.rejects(
    async () => await draft.setFilm(id, { shots: [] }),
    /Use the character, location and shot tools/,
  );
});

test("each change answers with what the plan check says about that item", async () => {
  const id = await blank();
  const r = await draft.upsertLocation(id, "room", { name: "Room", prompt: "A room." });
  assert.ok(
    r.issues.some(x => /camera position/.test(x.msg)),
    "the camera rule fires on this location",
  );
  assert.ok(r.errors > 0);
  const ok = await draft.upsertLocation(id, "room", {
    prompt: "A room. Camera 1.5 m above the floor, level, facing the far wall; a door on the left. No people.",
  });
  assert.ok(!ok.issues.some(x => x.level === "error"), JSON.stringify(ok.issues));
});

test("shots go where they're put, and a shot with pictures needs a yes to remove", async () => {
  const id = await film({
    shots: [{ id: 1, label: "a", frame: { ...emptyFrame(), file: "keyframes/1.png", status: "approved" } }],
    planSnapshot: { order: ["1"], shots: {}, locations: {} }, // a plan's shot: one added by hand can't be removed by a plan
  });
  await draft.upsertShot(id, 1, { label: "a" });
  await draft.upsertShot(id, 3, { label: "c" });
  await draft.upsertShot(id, 2, { label: "b" }, 1);
  await draft.upsertShot(id, 0, { label: "first" }, null);
  assert.deepEqual(
    (await draft.loadDraft(id)).shots.map(s => s.id),
    [0, 1, 2, 3],
  );
  await assert.rejects(async () => await draft.removeShot(id, 1), /Ask the user/);
  await draft.removeShot(id, 1, true);
  assert.ok(!(await draft.loadDraft(id)).shots.some(s => s.id === 1));
});

test("the lead is set through the same tool, and can't be removed", async () => {
  const id = await blank();
  await draft.upsertCharacter(id, "main", { name: "Ren", sheetPrompt: "He is Ren.", design: DESIGN });
  const d = await draft.loadDraft(id);
  assert.equal(d.characterName, "Ren");
  assert.equal(d.sheetPrompt, "He is Ren.");
  await assert.rejects(async () => await draft.removeCharacter(id, "main"), /lead/);
});

test("set_film saves the Sound field, and set_character refuses ttsVoice for the lead and other characters alike", async () => {
  const id = await blank();
  await draft.setFilm(id, { sound: "Intimate, full foley. Hear everything." });
  assert.equal((await draft.loadDraft(id)).sound, "Intimate, full foley. Hear everything.");

  // ttsVoice is set by hand alone, enforced in code the same way approve is: set_character refuses it
  // by name, for the lead and for the rest of the cast, instead of silently accepting it into the draft.
  const leadVoice = { id: "v1", name: "Deep" };
  await assert.rejects(async () => await draft.upsertCharacter(id, "main", { ttsVoice: leadVoice }), /lead takes/);
  assert.equal((await draft.loadDraft(id)).ttsVoice, undefined);

  const castVoice = { id: "v2", name: "Light" };
  await assert.rejects(
    async () => await draft.upsertCharacter(id, "emperor", { name: "The Emperor", ttsVoice: castVoice }),
    /Unknown cast field/,
  );
});

test("ttsVoice left on a draft from before the Voice-tab lock (feature 12/15) is dropped on read, not refused", async () => {
  const id = await blank();
  // Something the plan check can actually pass, so publish has a real chance to succeed.
  await draft.upsertLocation(id, "room", {
    name: "Room",
    prompt: "A room. Camera 1.5 m above the floor, level, facing the far wall; a door on the left. No people.",
  });
  // Simulate a draft written before the lock existed: ttsVoice sitting on the plan (the lead) and on a cast member,
  // bypassing upsertCharacter's own refusal by writing straight to the draft file, the way an old draft already has it.
  const draftPath = path.join(projectDir(id), "_work", "draft.json");
  const stale = JSON.parse(fs.readFileSync(draftPath, "utf8"));
  stale.ttsVoice = { id: "v1", name: "Deep" };
  stale.cast = [{ id: "rabbit", name: "Rabbit", ttsVoice: { id: "v2", name: "Light" } }];
  fs.writeFileSync(draftPath, JSON.stringify(stale));

  const loaded = await draft.loadDraft(id);
  assert.equal(loaded.ttsVoice, undefined);
  assert.equal(loaded.cast[0].ttsVoice, undefined);
  assert.equal(loaded.cast[0].name, "Rabbit"); // only ttsVoice is stripped, nothing else

  const issues = await draft.checkDraft(id);
  assert.ok(!issues.some(x => x.level === "error"), JSON.stringify(issues));

  const result = await draft.publish(id);
  assert.equal(result.published, true, JSON.stringify(result));

  // Must never touch the live film's own ttsVoice, set only through the Edit page's Voice tab.
  assert.equal((await loadProject(id)).character.ttsVoice, undefined);
});

test("what a picture shows can only be recorded for a picture the film has", async () => {
  const id = await film({}, ["settings/room.png"]);
  await assert.rejects(async () => await draft.recordSeen(id, "settings/nope.png", "x"), /No picture/);
  await draft.recordSeen(id, "settings/room.png", "door on the left, window on the right");
  assert.match((await draft.loadDraft(id)).seen["settings/room.png"], /door on the left/);
});

test("publish writes plan.json only when the plan check finds no errors", async () => {
  const id = await blank();
  await draft.upsertLocation(id, "room", { name: "Room", prompt: "A room." });
  const no = await draft.publish(id);
  assert.equal(no.published, false);
  assert.ok(!fs.existsSync(path.join(projectDir(id), "plan.json")));
  await draft.upsertLocation(id, "room", {
    prompt: "A room. Camera 1.5 m above the floor, level, facing the far wall; a door on the left. No people.",
  });
  const yes = await draft.publish(id, "first plan");
  assert.equal(yes.published, true, JSON.stringify(yes));
  const plan = JSON.parse(fs.readFileSync(path.join(projectDir(id), "plan.json"), "utf8"));
  assert.equal(plan.version, yes.version);
  assert.equal(plan.locations[0].id, "room");
  // Every publish is saved as its own plan version, not only the ones that go on to be loaded.
  const versions = await listPlanVersions(id);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].source, "publish");
  assert.equal(versions[0].version, yes.version);
  assert.equal(versions[0].plan.locations[0].id, "room");
});

test("two publishes without a Load between them each leave their own plan version", async () => {
  const id = await blank();
  await draft.upsertLocation(id, "room", {
    name: "Room",
    prompt: "A room. Camera 1.5 m above the floor, level, facing the far wall; a door on the left. No people.",
  });
  const first = await draft.publish(id);
  assert.equal(first.published, true, JSON.stringify(first));
  await draft.upsertLocation(id, "room", { prompt: `${(await draft.loadDraft(id)).locations[0].prompt} Daytime.` });
  const second = await draft.publish(id);
  assert.equal(second.published, true, JSON.stringify(second));
  const versions = await listPlanVersions(id);
  assert.equal(versions.length, 2);
  assert.deepEqual(
    versions.map(v => v.source),
    ["publish", "publish"],
  );
  assert.notEqual(versions[0].plan.locations[0].prompt, versions[1].plan.locations[0].prompt);
});

// ---------- the real server, the way Claude Desktop starts it ----------
test("the MCP server lists its tools, reads a film and shows a picture", async () => {
  const id = await film({ title: "Seen film", character: { sheet: "refs/lead.png" } }, ["settings/room.png"]);
  fs.writeFileSync(assetPath(id, "settings/room.png"), mockImage());
  fs.mkdirSync(path.dirname(assetPath(id, "refs/lead.png")), { recursive: true });
  fs.writeFileSync(assetPath(id, "refs/lead.png"), mockImage());
  const here = path.dirname(fileURLToPath(import.meta.url));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", path.join(here, "..", "mcp", "server.ts")],
    env: { ...process.env, DARKROOM_PROJECTS: root, DARKROOM_MOCK: "1" },
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    const names = (await client.listTools()).tools.map(t => t.name);
    for (const n of [
      "read_rules",
      "list_films",
      "create_film",
      "get_film",
      "list_shots",
      "view_picture",
      "set_shot",
      "publish_plan",
      "query_data",
      "generate_voiceover_draft",
      "generate_sound_effect_draft",
      "generate_foley_draft",
      "generate_dialogue_draft",
      "get_sound",
      "run_sound_pass",
      "place_sound_at_frame",
      "set_sound_status",
      "check_sound",
    ])
      assert.ok(names.includes(n), n);
    // The exception: these audio-draft tools (plus run_sound_pass, which just calls some of them) can generate and
    // spend, but only onto the film's own audio tracks, always as a labelled draft. Nothing else reaches code,
    // deletes a picture or generates a picture/clip. generate_foley_draft spends from the fal dollar budget
    // (assertBudget), not the ElevenLabs character plan the other three draw from - a different ledger, the
    // same "always a labelled draft, never the main track" rule.
    const AUDIO_DRAFT_TOOLS = new Set([
      "generate_voiceover_draft",
      "generate_sound_effect_draft",
      "generate_foley_draft",
      "generate_dialogue_draft",
      "run_sound_pass",
    ]);
    assert.ok(
      !names.some(
        n =>
          /code|file_write|delete_picture/.test(n) || (/generate|run_sound_pass/.test(n) && !AUDIO_DRAFT_TOOLS.has(n)),
      ),
      "no tool reaches code or spends money, other than the audio drafts and the sound pass (feature 8/10)",
    );
    const list = JSON.parse((await client.callTool({ name: "list_films", arguments: {} })).content[0].text);
    assert.ok(list.some(f => f.id === id));
    const pic = await client.callTool({ name: "view_picture", arguments: { film: id, file: "settings/room.png" } });
    assert.equal(pic.content[0].type, "image");
    const bad = await client.callTool({ name: "set_shot", arguments: { film: id, id: 1, fields: { lens: "x" } } });
    assert.equal(bad.isError, true);
    const set = args => client.callTool({ name: "set_shot", arguments: { film: id, ...args } });
    await set({ id: 4, fields: { label: "a" } });
    const byN = await set({ n: 1, fields: { action: "He sits." } });
    assert.match(byN.content[0].text, /Updated shot 1 \\"a\\" \(id 4\)/);
    assert.equal((await set({ id: 4, n: 1, fields: {} })).isError, true, "one of id or n, not both");
    assert.equal((await set({ fields: {} })).isError, true, "a shot needs naming");
    // create_film: the same route the UI's "+ New film" button calls - never a plan, open on the live film at once.
    const made = JSON.parse((await client.callTool({ name: "create_film", arguments: {} })).content[0].text);
    assert.match(made.title, /^Untitled film/);
    const sibling = JSON.parse(
      (await client.callTool({ name: "create_film", arguments: { title: "Sibling", carryFrom: id } })).content[0].text,
    );
    assert.equal(sibling.title, "Sibling");
    const sib = await loadProject(sibling.id);
    const base = await loadProject(id);
    assert.equal(sib.character.sheet, base.character.sheet, "the lead's sheet carried over from carryFrom");
  } finally {
    await client.close();
  }
});

// ---------- audio drafts, through a real MCP client ----------
test("generate_voiceover_draft, generate_sound_effect_draft and list_voices place labelled drafts on audio tracks", async () => {
  const ok = file => ({ ...emptyFrame(), file, status: "approved" });
  const id = await film({
    title: "Audio film",
    shots: [
      // Still shots with an approved frame: buildDefault puts these on the main track, so a draft lined up under
      // one has a real position to land on.
      { id: "s1", label: "Shot one", tier: "still", dur: 2, frame: ok("keyframes/s1.png") },
      { id: "s2", label: "Shot two", tier: "still", dur: 2, frame: ok("keyframes/s2.png") },
      // No frame at all: never makes it into the cut, so a draft asked to line up under it must be refused rather
      // than placed somewhere unrelated.
      { id: "s3", label: "Shot three", tier: "still", dur: 2 },
    ],
  });
  const here = path.dirname(fileURLToPath(import.meta.url));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", path.join(here, "..", "mcp", "server.ts")],
    env: { ...process.env, DARKROOM_PROJECTS: root, DARKROOM_MOCK: "1" },
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    const voices = JSON.parse((await client.callTool({ name: "list_voices", arguments: {} })).content[0].text);
    assert.ok(voices.mine.some(v => v.id === "mock-deep"));

    // Shot named by n (its number in the live film, 1-based — same numbering as list_shots/get_film).
    const voByN = await client.callTool({
      name: "generate_voiceover_draft",
      arguments: { film: id, text: "Kneel.", voice: "mock-deep", n: 1 },
    });
    assert.equal(voByN.isError, undefined, voByN.content?.[0]?.text);
    const voByNResult = JSON.parse(voByN.content[0].text);
    assert.equal(voByNResult.item.claudeDraft, true);
    assert.equal(voByNResult.item.type, "audio");
    assert.equal(voByNResult.item.shotId, "s1"); // n: 1 resolved to the live film's shot "s1"
    assert.match(voByNResult.position, /under clip 1\)$/); // lined up under shot s1's real place on the main track

    // Shot named by id directly.
    const voById = await client.callTool({
      name: "generate_voiceover_draft",
      arguments: { film: id, text: "Again.", voice: "mock-deep", id: "s2" },
    });
    assert.equal(voById.isError, undefined, voById.content?.[0]?.text);
    assert.equal(JSON.parse(voById.content[0].text).item.shotId, "s2");

    // id and n together, or neither resolving, are refused.
    const both = await client.callTool({
      name: "generate_voiceover_draft",
      arguments: { film: id, text: "x", voice: "mock-deep", id: "s2", n: 1 },
    });
    assert.equal(both.isError, true);
    assert.match(both.content[0].text, /not both/);
    const badN = await client.callTool({
      name: "generate_voiceover_draft",
      arguments: { film: id, text: "x", voice: "mock-deep", n: 99 },
    });
    assert.equal(badN.isError, true);
    assert.match(badN.content[0].text, /No shot 99/);

    // An effect needs a real shot to tie to (this is the fix for a real film's shotId: null effects
    // - the tool refuses rather than letting one drift unlinked).
    const noShot = await client.callTool({
      name: "generate_sound_effect_draft",
      arguments: { film: id, text: "a heavy door slamming shut", kind: "effect" },
    });
    assert.equal(noShot.isError, true);
    assert.match(noShot.content[0].text, /needs a shot/);

    const sfx = await client.callTool({
      name: "generate_sound_effect_draft",
      arguments: { film: id, text: "a heavy door slamming shut", kind: "effect", n: 1 },
    });
    assert.equal(sfx.isError, undefined, sfx.content?.[0]?.text);
    const sfxResult = JSON.parse(sfx.content[0].text);
    assert.equal(sfxResult.item.claudeDraft, true);
    assert.equal(sfxResult.item.shotId, "s1");
    const main1 = (await loadTimeline(id)).items.find(i => i.type !== "audio" && i.shotId === "s1");
    assert.deepEqual(sfxResult.item.tie, { to: main1.id, offset: 0 });

    // A room bed isn't tied to one clip, so it's fine with just an explicit start - no shot needed.
    const room = await client.callTool({
      name: "generate_sound_effect_draft",
      arguments: { film: id, text: "a quiet night hum", kind: "room", start: 0 },
    });
    assert.equal(room.isError, undefined, room.content?.[0]?.text);
    assert.equal(JSON.parse(room.content[0].text).item.role, "room");

    // A shot that exists in the film but isn't in the cut right now (no frame, never made it onto the main
    // track): refused rather than placed somewhere unrelated to the shot it was asked to go under.
    const notInCut = await client.callTool({
      name: "generate_sound_effect_draft",
      arguments: { film: id, text: "a distant siren", kind: "effect", id: "s3" },
    });
    assert.equal(notInCut.isError, true);
    assert.match(notInCut.content[0].text, /isn't on the main track/);

    // Confirmed from the live timeline too: every draft is on an audio track, never Main.
    const t = await loadTimeline(id);
    const main = t.tracks.find(tr => tr.main);
    const drafts = t.items.filter(i => i.claudeDraft);
    assert.equal(drafts.length, 4);
    assert.ok(drafts.every(i => i.track !== main.id && t.tracks.find(tr => tr.id === i.track).kind === "audio"));

    // set_sound_status: the schema itself only ever offers "rejected" - approving is reserved for a person.
    const rej = await client.callTool({
      name: "set_sound_status",
      arguments: { film: id, itemId: sfxResult.item.id, status: "rejected", reason: "wrong material" },
    });
    assert.equal(rej.isError, undefined, rej.content?.[0]?.text);
    assert.equal(JSON.parse(rej.content[0].text).item.status, "rejected");
    const approve = await client.callTool({
      name: "set_sound_status",
      arguments: { film: id, itemId: sfxResult.item.id, status: "approved" },
    });
    assert.equal(approve.isError, true);
  } finally {
    await client.close();
  }
});

// ---------- Claude Desktop's way in: the bridge to the running Darkroom ----------
// Desktop can't read Downloads, so it runs mcp/bridge.mjs, which passes messages to Darkroom's /mcp.
async function withMcpRoute(fn) {
  const http = await import("node:http");
  const { serveMcp } = await import("../mcp/http.js");
  const server = http.createServer((req, res) =>
    serveMcp(req, res).catch(e => {
      res.writeHead(e.status || 500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }),
  );
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(server.address().port);
  } finally {
    server.close();
  }
}
function bridgeClient(port) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return new StdioClientTransport({
    command: process.execPath,
    args: [path.join(here, "..", "mcp", "bridge.mjs")],
    env: { ...process.env, DARKROOM_PORT: String(port) },
    stderr: "ignore",
  });
}

test("through the bridge, Claude Desktop gets the same tools from the running Darkroom", async () => {
  const id = await film({ title: "Bridged film" });
  await withMcpRoute(async port => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(bridgeClient(port));
    try {
      const names = (await client.listTools()).tools.map(t => t.name);
      assert.ok(names.includes("publish_plan"));
      const list = JSON.parse((await client.callTool({ name: "list_films", arguments: {} })).content[0].text);
      assert.ok(list.some(f => f.id === id));
    } finally {
      await client.close();
    }
  });
});

test("the tools refuse web pages, and the bridge says when Darkroom is off", async () => {
  await withMcpRoute(async port => {
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://example.com" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(r.status, 403);
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(bridgeClient(1)); // nothing listens on port 1
  try {
    await assert.rejects(client.listTools(), /Darkroom isn't running/);
  } finally {
    await client.close();
  }
});

// ---------- shots by number and name: referred to as "shot 17", not "id 13" ----------
test("changes name the shot by its number and label, and take a shot number as well as an id", async () => {
  const id = await blank();
  await draft.upsertShot(id, 11, { label: "Ren wakes" });
  await draft.upsertShot(id, 13, { label: "Ren falls" });
  const r = await draft.upsertShot(id, { n: 2 }, { action: "He falls." });
  assert.match(r.done, /^Updated shot 2 "Ren falls" \(id 13\)/);
  assert.equal((await draft.loadDraft(id)).shots[1].action, "He falls.");
  assert.ok(r.issues.length, "the plan check has something to say about a shot with no prompt");
  for (const x of r.issues) assert.ok(x.where.startsWith('shot 2 "Ren falls"'), x.where);
  const put = await draft.upsertShot(id, 12, { label: "Ren stands" }, { n: 1 });
  assert.match(put.done, /^Added shot 2 "Ren stands" \(id 12\)/);
  await assert.rejects(
    async () => await draft.upsertShot(id, { n: 9 }, { label: "x" }),
    /No shot 9: the draft has 3 shots/,
  );
  await assert.rejects(async () => await draft.upsertShot(id, 14, { label: "x" }, { n: 9 }), /No shot 9/);
  assert.match((await draft.removeShot(id, { n: 3 })).done, /^Removed shot 3 "Ren falls" \(id 13\)/);
  assert.deepEqual(
    (await draft.loadDraft(id)).shots.map(s => s.id),
    [11, 12],
  );
});

test("the plan check blocks a duration outside what Darkroom allows, and an end-frame link that isn't the next shot", async () => {
  const id = await blank();
  await draft.upsertShot(id, 1, { label: "a" });
  await draft.upsertShot(id, 2, { label: "b" });
  const tooLong = await draft.upsertShot(id, 1, { dur: 100 });
  assert.ok(
    tooLong.issues.some(x => x.level === "error" && /dur 100s/.test(x.msg)),
    JSON.stringify(tooLong.issues),
  );
  const badLink = await draft.upsertShot(id, 1, { dur: 4, endFrame: "shot:999" });
  assert.ok(
    badLink.issues.some(x => x.level === "error" && /must name the shot right after/.test(x.msg)),
    JSON.stringify(badLink.issues),
  );
  const goodLink = await draft.upsertShot(id, 1, { endFrame: "shot:2" });
  assert.ok(!goodLink.issues.some(x => /\bdur\b|endFrame/.test(x.msg)), JSON.stringify(goodLink.issues));
});

test("plan-check messages name shots by number and label, never a bare id", async () => {
  const id = await film({
    shots: [{ id: 7, label: "His own" }],
    removed: { shots: ["9"] },
    planSnapshot: { order: [], shots: {}, locations: {} },
  });
  const issues = await draft.checkDraft(id, {
    version: "v",
    shots: [
      { id: 9, label: "Gone" },
      { id: 5, label: "Planted", fgg: 1 },
    ],
    locations: [],
    removeLocations: ["room"],
    plants: [{ what: "key", shot: 5, paidBy: 9 }],
  });
  const about = issues.filter(x => /^(shot|frame)\b/.test(x.where));
  assert.ok(about.length, JSON.stringify(issues));
  for (const x of about) assert.match(x.where, /^shot \d+ "[^"]+"/, x.where);
  assert.ok(issues.some(x => x.where === 'shot 1 "Gone"' && /deleted/.test(x.msg)));
  assert.ok(issues.some(x => x.where.startsWith('shot 2 "Planted"') && /unknown field "fgg"/.test(x.msg)));
  assert.ok(issues.some(x => /^shot 1 "His own"/.test(x.where) && /added this frame/.test(x.msg)));
  assert.ok(issues.some(x => /plant "key" is paid by shot 1 "Gone", before shot 2 "Planted"/.test(x.msg)));
});

// ---------- the short shot list: order and status without the whole film ----------
test("the short shot list gives one row per shot: number, label, place, who's in it, what's approved", async () => {
  const { shotList } = await import("../mcp/tools.js");
  const ok = file => ({ ...emptyFrame(), file, status: "approved" });
  const id = await film({
    character: { name: "Ren" },
    cast: [{ id: "mara", name: "Mara" }],
    locations: [
      { id: "bridge", name: "The Bridge" },
      { id: "attic", name: "Attic" },
    ],
    shots: [
      { id: 13, label: "Ren falls", loc: "bridge", chars: ["main", "mara"], frame: ok("keyframes/13.png") },
      {
        id: 4,
        label: "Empty deck",
        loc: "bridge",
        noChar: true,
        endFrame: "own",
        frame: ok("keyframes/4.png"),
        end: ok("keyframes/4-end.png"),
        clip: { file: "clips/4.mp4", status: "approved" },
      },
      { id: 7, label: "Up top", loc: "attic" },
    ],
  });
  const rows = (await shotList(id)).split("\n");
  assert.equal(rows.length, 3, rows.join("\n"));
  assert.equal(rows[0], '1 "Ren falls" (id 13) · The Bridge · Ren, Mara · approved: frame');
  assert.equal(rows[1], '2 "Empty deck" (id 4) · The Bridge · nobody · approved: frame, last frame, clip');
  assert.equal(rows[2], '3 "Up top" (id 7) · Attic · Ren · approved: nothing');
});

// ---------- a change answers with errors and the touched item, not every reminder ----------
test("a change answers with every error and the touched item's issues, not other items' reminders", async () => {
  const id = await blank();
  for (let n = 1; n <= 12; n++) await draft.upsertShot(id, n, { label: `Shot ${n}` }); // twelve "prompt pending" reminders
  await draft.upsertLocation(id, "room", { name: "Room", prompt: "A room." }); // errors on the setting
  const r = await draft.upsertShot(id, 1, { action: "He sits." });
  assert.ok(r.issues.length, "the touched shot has something to say");
  for (const x of r.issues) assert.equal(x.where, 'shot 1 "Shot 1"', "only the touched shot");
  assert.ok(r.otherErrors.length, "errors elsewhere are shown, not just counted");
  for (const x of r.otherErrors) assert.equal(x.level, "error");
  assert.ok(
    r.otherErrors.some(x => x.where === 'setting "Room"'),
    JSON.stringify(r.otherErrors),
  );
  assert.ok(!r.otherErrors.some(x => x.where.startsWith("shot ")), "no other shot's issues");
  assert.equal(r.errors, r.otherErrors.length + r.issues.filter(x => x.level === "error").length);
  assert.ok(r.warnings >= 11, "the rest is only counted; check_draft lists it");
  assert.ok(JSON.stringify(r).length < 1500, `the answer stays short: ${JSON.stringify(r).length}`);
});

test("a location whose id is in a shot's label answers only with its own setting issues", async () => {
  const id = await blank();
  await draft.upsertShot(id, 1, { label: "Back to the room" });
  const r = await draft.upsertLocation(id, "room", { name: "Room", prompt: "A room." });
  assert.ok(r.issues.length);
  for (const x of r.issues) assert.equal(x.where, 'setting "Room"');
  assert.ok(!r.otherErrors.some(x => x.where === 'setting "Room"'), "not listed twice");
});

test("set_film answers with film-wide issues, not each shot's reminders", async () => {
  const id = await blank();
  await draft.upsertShot(id, 1, { label: "Motion test", tier: "acting" });
  const r = await draft.setFilm(id, { format: "4:3", motionStyle: "slow" });
  assert.ok(
    r.issues.some(x => x.where === "format"),
    JSON.stringify(r.issues),
  );
  assert.ok(!r.issues.some(x => x.where.startsWith("shot ")), JSON.stringify(r.issues));
});

test("removing a shot doesn't answer with the shot that takes its number", async () => {
  const id = await blank();
  await draft.upsertShot(id, 1, { label: "Reaction" });
  await draft.upsertShot(id, 2, { label: "Reaction" });
  const r = await draft.removeShot(id, { n: 1 }, true);
  assert.deepEqual(r.issues, [], 'the new shot 1 "Reaction" is another shot');
});

test("a character change answers with that character's issues only", async () => {
  const id = await blank();
  await draft.upsertShot(id, 1, { label: "Both", chars: ["main", "mara"] });
  const r = await draft.upsertCharacter(id, "mara", { name: "Mara", sheetPrompt: "x" });
  assert.ok(r.issues.length, JSON.stringify(r));
  for (const x of r.issues) assert.equal(x.where, 'cast "mara"');
  const lead = await draft.upsertCharacter(id, "main", { name: "Ren" });
  assert.ok(lead.issues.length, JSON.stringify(lead));
  for (const x of lead.issues) assert.ok(["sheetPrompt", "design", "plan"].includes(x.where), x.where);
});

// The MCP server over stdio, the way Claude Desktop starts it, for one test's calls.
async function withServer(fn, env = {}) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", path.join(here, "..", "mcp", "server.ts")],
    env: { ...process.env, DARKROOM_PROJECTS: root, DARKROOM_MOCK: "1", ...env },
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

// ---------- batch changes: twenty last frames in one call, many seen pictures at once ----------
test("a group of shot changes goes in one call and answers with one short report", async () => {
  const id = await blank();
  await draft.upsertShot(id, 1, { label: "Ren wakes" });
  for (let n = 2; n <= 12; n++) await draft.upsertShot(id, n, { label: `Other ${n}` }); // other shots' reminders
  await draft.upsertLocation(id, "room", { name: "Room", prompt: "A room." }); // an error elsewhere
  const r = await draft.upsertShots(id, [
    { key: 1, fields: { action: "He wakes." } },
    { key: { n: 2 }, fields: { action: "He sits." } },
    { key: 20, fields: { label: "Ren stands" }, after: { n: 1 } },
  ]);
  assert.deepEqual(
    (await draft.loadDraft(id)).shots.slice(0, 3).map(s => s.id),
    [1, 20, 2],
    "applied in order: the new shot sits after shot 1",
  );
  assert.equal((await draft.loadDraft(id)).shots[2].action, "He sits.");
  assert.match(r.done, /Updated shot 1 "Ren wakes" \(id 1\)/);
  assert.match(r.done, /Updated shot 3 "Other 2" \(id 2\)/, "named by where it ends up");
  assert.match(r.done, /Added shot 2 "Ren stands" \(id 20\)/);
  const touched = ['shot 1 "Ren wakes"', 'shot 2 "Ren stands"', 'shot 3 "Other 2"'];
  assert.ok(r.issues.length);
  for (const x of r.issues) assert.ok(touched.includes(x.where), x.where);
  assert.ok(
    r.otherErrors.some(x => x.where === 'setting "Room"'),
    "every error is still shown",
  );
  assert.ok(!r.otherErrors.some(x => x.where.startsWith("shot ")), "no untouched shot's issues");
});

test("a batch with one bad change is refused whole, and says which change", async () => {
  const id = await blank();
  await draft.upsertShot(id, 1, { label: "a" });
  const before = JSON.stringify(await draft.loadDraft(id));
  await assert.rejects(
    async () =>
      await draft.upsertShots(id, [
        { key: 1, fields: { action: "x" } },
        { key: 2, fields: { lens: "35mm" } },
      ]),
    /Change 2.*Unknown shot field: lens.*Nothing was changed/s,
  );
  await assert.rejects(
    async () =>
      await draft.upsertShots(id, [
        { key: 1, fields: { action: "x" } },
        { key: { n: 7 }, fields: { action: "y" } },
      ]),
    /Change 2.*No shot 7.*Nothing was changed/s,
  );
  await assert.rejects(async () => await draft.upsertShots(id, []), /at least one/);
  assert.equal(JSON.stringify(await draft.loadDraft(id)), before, "the draft is untouched");
});

test("what many pictures show is recorded in one call, or not at all", async () => {
  const id = await film({}, ["settings/room.png", "keyframes/1.png"]);
  await assert.rejects(
    async () =>
      await draft.recordSeenMany(id, [
        { file: "settings/room.png", note: "door left" },
        { file: "keyframes/nope.png", note: "x" },
      ]),
    /Picture 2.*No picture keyframes\/nope\.png.*Nothing was changed/s,
  );
  assert.equal((await draft.loadDraft(id)).seen, undefined, "nothing recorded");
  const r = await draft.recordSeenMany(id, [
    { file: "settings/room.png", note: "door on the left" },
    { file: "keyframes/1.png", note: "Ren at the window, right" },
  ]);
  assert.match(r.done, /settings\/room\.png/);
  assert.match(r.done, /keyframes\/1\.png/);
  const seen = (await draft.loadDraft(id)).seen;
  assert.match(seen["settings/room.png"], /door on the left/);
  assert.match(seen["keyframes/1.png"], /window/);
});

test("the MCP takes a batch of shots and of seen pictures", async () => {
  const id = await film({ title: "Batch film" }, ["settings/room.png"]);
  await withServer(async client => {
    const call = (name, args) => client.callTool({ name, arguments: { film: id, ...args } });
    const r = await call("set_shots", {
      shots: [
        { id: 1, fields: { label: "a" } },
        { id: 2, fields: { label: "b" }, afterN: 1 },
        { n: 1, fields: { action: "He sits." } },
      ],
    });
    assert.ok(!r.isError, r.content[0].text);
    assert.match(r.content[0].text, /Added shot 2 \\"b\\" \(id 2\)/);
    assert.deepEqual(
      (await draft.loadDraft(id)).shots.map(s => s.id),
      [1, 2],
    );
    assert.equal((await call("set_shots", { shots: [{ id: 1, n: 1, fields: {} }] })).isError, true);
    const seen = await call("record_seen", { seen: [{ file: "settings/room.png", note: "door left" }] });
    assert.ok(!seen.isError, seen.content[0].text);
    assert.equal(
      (await call("record_seen", { file: "settings/room.png", note: "x", seen: [] })).isError,
      true,
      "one picture or a list, not both",
    );
  });
});

// ---------- what a frame will send: the prompt and its pictures, in order, before paying ----------
const sendingFilm = async () =>
  await film(
    {
      character: { name: "Ren", sheet: "sheets/ren.png", locked: true },
      locations: [
        {
          id: "room",
          name: "Room",
          prompt: "A room.",
          still: { ...emptyFrame(), file: "settings/room.png", status: "approved" },
        },
      ],
      shots: [
        {
          id: 4,
          label: "Ren sits",
          loc: "room",
          prompt: "Ren sits on the bed, facing the window.",
          frame: { ...emptyFrame(), file: "keyframes/4.png", status: "approved" },
          endFrame: "own",
          endPrompt: "Ren stands at the window.",
        },
        { id: 5, label: "Copy", loc: "room", base: "copyPrev", prompt: "" },
        { id: 6, label: "Later", loc: "room", base: "prevEnd", prompt: "Ren turns." },
      ],
    },
    ["sheets/ren.png", "settings/room.png", "keyframes/4.png"],
  );

test("a frame's preview is exactly what Generate sends: the prompt, then each picture with its label, file and role", async () => {
  const { framePreview } = await import("../mcp/tools.js");
  const { preview } = await import("../server/services/images.js");
  const { refPlan } = await import("../server/prompts/compose.js");
  const { loadProject } = await import("../server/services/projects.js");
  const id = await sendingFilm();
  const r = await framePreview(id, { n: 1 });
  const same = await preview(id, "kf", 4);
  assert.equal(r.prompt, same.prompt);
  assert.match(r.frame, /^shot 1 "Ren sits" \(id 4\), first frame/);
  const p = await loadProject(id),
    refs = refPlan(p, "kf", p.shots[0]);
  assert.ok(refs.length >= 2, JSON.stringify(refs));
  assert.deepEqual(
    r.pictures,
    refs.map((x, i) => ({ n: i + 1, label: x.label, file: x.file, role: x.role })),
  );
  assert.ok(r.pictures.some(x => x.file === "sheets/ren.png"));
  assert.ok(r.pictures.some(x => x.file === "settings/room.png"));
  assert.equal((await framePreview(id, 4)).prompt, r.prompt, "by id too");
});

test("the last frame's preview, and a frame Generate copies or can't make yet, say so", async () => {
  const { framePreview } = await import("../mcp/tools.js");
  const { preview } = await import("../server/services/images.js");
  const id = await sendingFilm();
  const end = await framePreview(id, { n: 1 }, true);
  assert.equal(end.prompt, (await preview(id, "end", 4)).prompt);
  assert.match(end.frame, /last frame/);
  assert.equal(end.pictures[0].file, "keyframes/4.png", "drawn from the shot's first frame");
  assert.match(end.pictures[0].role, /START frame/);
  const copy = await framePreview(id, { n: 2 });
  assert.match(copy.note, /copies keyframes\/4\.png/);
  assert.deepEqual(copy.pictures, [], "nothing is sent");
  assert.equal(copy.prompt, "");
  const later = await framePreview(id, { n: 3 });
  assert.match(later.blocked, /.+/, "its last frame isn't made yet");
  await assert.rejects(async () => await framePreview(id, { n: 2 }, true), /no last frame of its own/);
  await assert.rejects(async () => await framePreview(id, { n: 9 }), /No shot 9: the film has 3 shots/);
});

test("a frame's preview reports every reason Generate would refuse, in Generate's own words", async () => {
  const { framePreview } = await import("../mcp/tools.js");
  const images = await import("../server/services/images.js");
  const { mutate } = await import("../server/services/projects.js");
  const id = await sendingFilm();
  assert.equal((await framePreview(id, { n: 1 })).blocked, undefined, "nothing in the way yet");
  // Over the budget, and the frame is already being made: both would stop Generate.
  await mutate(id, p => {
    p.budget = 1;
    p.spent = 1;
    p.shots[0].frame.status = "working";
  });
  const r = await framePreview(id, { n: 1 });
  assert.match(r.blocked, /already being made/);
  assert.match(r.blocked, /over your \$1 budget/);
  // Generate refuses with the first of them, word for word.
  await assert.rejects(images.generate(id, "kf", 4), e => r.blocked.startsWith(e.message));
  await mutate(id, p => {
    p.shots[0].frame.status = "approved";
  });
  const budgetOnly = await framePreview(id, { n: 1 });
  assert.doesNotMatch(budgetOnly.blocked, /already being made/);
  await assert.rejects(images.generate(id, "kf", 4), e => e.message === budgetOnly.blocked);
  // The last frame too.
  assert.match((await framePreview(id, { n: 1 }, true)).blocked, /over your \$1 budget/);
  // A copy costs nothing, so the budget never stops it; being made still does.
  assert.equal((await framePreview(id, { n: 2 })).blocked, undefined);
  await mutate(id, p => {
    p.shots[1].frame.status = "working";
  });
  assert.match((await framePreview(id, { n: 2 })).blocked, /already being made/);
});

test("the MCP shows what a frame will send", async () => {
  const id = await sendingFilm();
  await withServer(async client => {
    const r = await client.callTool({ name: "frame_preview", arguments: { film: id, n: 1 } });
    assert.ok(!r.isError, r.content[0].text);
    const out = JSON.parse(r.content[0].text);
    assert.match(out.prompt, /Ren sits on the bed/);
    assert.ok(out.pictures.length >= 2);
    const last = await client.callTool({ name: "frame_preview", arguments: { film: id, id: 4, last: true } });
    assert.match(JSON.parse(last.content[0].text).frame, /last frame/);
  });
});

// ---------- a contact sheet of every frame: the whole film in one small picture ----------
const noFfmpeg = !hasFfmpeg() && "needs ffmpeg";
const sheetFilm = async () =>
  await film(
    {
      format: "16:9",
      shots: [
        { id: 7, label: "a", frame: { ...emptyFrame(), file: "keyframes/7.png", status: "approved" } },
        {
          id: 3,
          label: "b",
          frame: { ...emptyFrame(), file: "keyframes/3.png", status: "review" },
          endFrame: "own",
          end: { ...emptyFrame(), file: "keyframes/3-end.png", status: "review" },
        },
        { id: 9, label: "c" },
      ],
    },
    ["keyframes/7.png", "keyframes/3.png", "keyframes/3-end.png"],
  );

test(
  "the contact sheet tiles every frame by timeline number, and says which have no picture",
  { skip: noFfmpeg },
  async () => {
    const { contactSheetOf } = await import("../mcp/tools.js");
    const { imageSize } = await import("../server/lib/media.js");
    const { sheetLayout } = await import("../server/lib/contactsheet.js");
    const id = await sheetFilm();
    const r = await contactSheetOf(id);
    const { cols, rows, tileW, tileH } = sheetLayout(3, 16 / 9);
    assert.deepEqual(imageSize(r.image), { w: cols * tileW, h: rows * tileH }, "one tile per shot");
    assert.match(r.text, /3 frames/);
    assert.match(r.text, /no picture yet: 3/i);
    const withLast = await contactSheetOf(id, true);
    assert.deepEqual(imageSize(withLast.image).w, sheetLayout(4, 16 / 9).cols * tileW, "the own last frame too");
    assert.match(withLast.text, /2 END/);
    assert.ok(!fs.readdirSync(projectDir(id)).some(f => /sheet|contact/i.test(f)), "nothing written into the film");
  },
);

test("the MCP shows the contact sheet, and says plainly when ffmpeg is missing", async t => {
  const id = await sheetFilm();
  if (!noFfmpeg)
    await withServer(async client => {
      const r = await client.callTool({ name: "contact_sheet", arguments: { film: id } });
      assert.ok(!r.isError, JSON.stringify(r.content).slice(0, 300));
      assert.equal(r.content[0].type, "image");
      assert.equal(r.content[0].mimeType, "image/jpeg");
      assert.match(r.content[1].text, /no picture yet: 3/i);
    });
  else t.diagnostic("ffmpeg missing: only the missing-ffmpeg answer is tested");
  await withServer(
    async client => {
      const r = await client.callTool({ name: "contact_sheet", arguments: { film: id } });
      assert.equal(r.isError, true);
      assert.match(r.content[0].text, /needs ffmpeg.*brew install ffmpeg/);
    },
    { PATH: "/nonexistent" },
  );
});

// ---------- frame-unit contract across every converted tool ----------
// Every time field on these tools is now an integer frame, in one of two grids. The contract: a plain seconds
// value (a fraction, since frames are integers) is refused outright by the real server, through the real MCP
// path - never silently landing on the wrong frame - and a real integer frame round-trips to the exact position
// asked for. This is deliberately the server's own Zod schemas, not editor.ts directly, since that's where the
// contract actually lives.
function contractClip(id, rel, secs, fps) {
  const out = assetPath(id, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", `color=c=blue:s=320x180:r=${fps}`,
    "-t", String(secs),
    "-pix_fmt", "yuv420p",
    out,
  ]); // prettier-ignore
}

// A real 24fps source clip (deliberately not FPS=30, the render grid) plus a tied audio item, built directly
// (the edit timeline isn't reachable through the draft/plan tools these other fixtures use).
async function contractFilm() {
  const id = await film({ format: "16:9", title: "Contract film", shots: [] });
  const rel = "clips/1.mp4";
  contractClip(id, rel, 4, 24);
  const t = {
    version: 2,
    tracks: [
      { id: "v1", kind: "video", name: "Main", main: true },
      { id: "a1", kind: "audio", name: "Audio 1" },
    ],
    items: [
      {
        id: "c1",
        track: "v1",
        type: "video",
        file: rel,
        name: "clip",
        start: 0,
        in: 0,
        out: 4,
        speed: 1,
        volume: 1,
        fadeIn: 0,
        fadeOut: 0,
        opacity: 1,
        scale: 1,
        x: 0,
        y: 0,
        srcDur: 4,
      },
    ],
    media: [],
    settings: { snap: true },
  };
  normalizeEdit(t);
  // writeEditDoc, not replaceEditDoc: it embeds the real rev in the stored doc, so get_edit's own rev field (read
  // straight back off this doc) is trustworthy for a baseRev - replaceEditDoc is a bulk-import helper that
  // doesn't make that promise.
  await writeEditDoc(id, t, { baseRev: 0, by: "human", label: "contract fixture" });
  return id;
}

const FRACTION_REJECTS = {
  edit_timeline: {
    baseRev: 0,
    ops: [{ op: "trim", id: "c1", edge: "right", srcFrame: 0.43 }],
    label: "x",
  },
  render_frame: { tlFrame: 0.43 },
  render_frames: { fromTlFrame: 0.43, toTlFrame: 1 },
  render_clip: { fromTlFrame: 0.43, toTlFrame: 1 },
  check_sound: { fromTlFrame: 0.43, toTlFrame: 1 },
  place_sound_at_frame: { itemId: "c1", tlFrame: 0.43, baseRev: 0 },
  fit_audio: { baseRev: 0, item: "c1", trimSilence: { startTlFrames: 0.43 }, label: "x" },
};

test("every frame-unit tool refuses a plain seconds value (a fraction) outright, through the real server", async () => {
  const id = await contractFilm();
  await withServer(async client => {
    for (const [name, badArgs] of Object.entries(FRACTION_REJECTS)) {
      const r = await client.callTool({ name, arguments: { film: id, ...badArgs } });
      assert.ok(r.isError, `${name} should refuse a fractional frame value, got: ${JSON.stringify(r.content)}`);
    }
  });
});

// ---------- the grid-naming addition: wrong grid for an op is a schema-level impossibility, not a value mistake ----------
const WRONG_GRID_OPS = [
  // trim/split/freeze take srcFrame, never tlFrame - the "wrong grid" field doesn't exist on these op shapes at all.
  { op: "trim", id: "c1", edge: "right", tlFrame: 10 },
  { op: "split", id: "c1", tlFrame: 10 },
  { op: "freeze", id: "c1", tlFrame: 10 },
  // move takes tlFrame, never srcFrame.
  { op: "move", id: "c1", srcFrame: 10 },
  // tie takes offsetTlFrames, never offset or srcFrame.
  { op: "tie", id: "c1", to: "c1", srcFrame: 10 },
];

test("a timeline frame where a source frame is expected (or the reverse) is impossible by name, through the real server", async () => {
  const id = await contractFilm();
  await withServer(async client => {
    for (const op of WRONG_GRID_OPS) {
      const r = await client.callTool({
        name: "edit_timeline",
        arguments: { film: id, baseRev: 0, ops: [op], label: "x" },
      });
      assert.ok(r.isError, `${JSON.stringify(op)} should be refused - wrong grid for this op`);
      assert.match(
        r.content[0].text,
        /Unrecognized key|Invalid input|expected number/,
        `should be a schema-level refusal, not a business-logic error: ${r.content[0].text}`,
      );
    }
  });
});

test(
  "edit_timeline and render_frame round-trip a real integer frame to the exact position asked for",
  { skip: noFfmpeg },
  async () => {
    const id = await contractFilm();
    await withServer(async client => {
      const before = JSON.parse((await client.callTool({ name: "get_edit", arguments: { film: id } })).content[0].text);
      // frame 10 of a 24fps source = source second 10/24 - ask for exactly that frame, nothing else.
      const r = await client.callTool({
        name: "edit_timeline",
        arguments: {
          film: id,
          baseRev: before.rev,
          ops: [{ op: "trim", id: "c1", edge: "right", srcFrame: 10 }],
          label: "x",
        },
      });
      assert.ok(!r.isError, JSON.stringify(r.content));
      const t = await loadTimeline(id);
      const after = itemById(t, "c1");
      // Within r3's 3-decimal rounding of a 1/24s fraction, not bit-exact float equality (frame 10 of 24fps is
      // 0.41666...7s, stored as 0.417 - the same tolerance frame-exact-cuts.test.js's isFrameExact uses).
      assert.equal(Math.round(after.out * 24), 10, `expected source frame 10, got ${after.out * 24}`);

      // render_frame takes a TIMELINE frame at the fixed 30fps render grid - frame 5 (0.167s) is well inside the
      // clip's own now-trimmed 0.417s.
      const frame = await client.callTool({ name: "render_frame", arguments: { film: id, tlFrame: 5 } });
      assert.ok(!frame.isError, JSON.stringify(frame.content));
      assert.match(frame.content[1].text, /frame 5/);
    });
  },
);

// ---------- set_film's styleRef: the one field that takes effect on the live film at once, not through the draft ----------
test("set_film's styleRef points the live film at an approved style frame's picture, and get_film shows it", async () => {
  const id = await film({
    locations: [
      {
        id: "sf",
        name: "Style Frame: Main",
        prompt: "The lead by the window.",
        still: emptyFrame(),
        styleFrame: true,
        refs: [],
      },
    ],
  });
  const images = await import("../server/services/images.js");
  const PNG = `data:image/png;base64,${mockImage().toString("base64")}`;
  await images.upload(id, "loc", "sf", PNG);
  const file = (await loadProject(id)).locations[0].still.file;
  await images.action(id, "loc", "sf", { action: "approve" });

  await withServer(async client => {
    const call = (name, args) => client.callTool({ name, arguments: { film: id, ...args } });
    const before = JSON.parse((await call("get_film", {})).content[0].text);
    assert.equal(before.styleRef, file, "the fix already set it on approval");

    const bad = await call("set_film", { fields: { styleRef: "settings/not-a-real-file.png" } });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /isn't an approved style frame/);

    const ok = await call("set_film", { fields: { styleRef: file } });
    assert.ok(!ok.isError, ok.content[0].text);
    const after = JSON.parse((await call("get_film", {})).content[0].text);
    assert.equal(after.styleRef, file);

    const cleared = await call("set_film", { fields: { styleRef: null } });
    assert.ok(!cleared.isError, cleared.content[0].text);
    assert.equal(JSON.parse((await call("get_film", {})).content[0].text).styleRef, undefined);
  });
});
