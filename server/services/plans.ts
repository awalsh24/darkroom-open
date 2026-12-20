// Shot lists and prompts come only from Claude: plan.json in the project folder is the hand-off, applied when its
// version changes. Gemini never writes them (it only draws).
import type { ProviderJson } from "../lib/types.js";
import type { Film, Frame, ItemId, Location, PlanJson, SheetRef, Shot } from "../../shared/types.js";
import { MAX_MID_FRAMES } from "../../shared/clips.js";
import path from "node:path";
import { readJsonFile } from "../lib/fsx.js";
import { projectDir, mutate, loadProject, emptyFrame, emptyClip, bumpRevision } from "./projects.js";
import { saveWith } from "./save-with.js";
import { notePromptEdits } from "./records.js";
import { insertPlanVersion } from "../store/records.js";
import { blankChar, MAIN } from "../../shared/cast.js";
import { sheetRefsHis, type SheetSection } from "../../shared/attach.js";
import { planCheck } from "./plan-checks/context.js";
import { checkHisEdits } from "./plan-checks/edits.js";
import {
  SHOT_PLAN_FIELDS,
  SHOT_DESIGN_FIELDS,
  CAST_DESIGN_FIELDS,
  PROP_DESIGN_FIELDS,
  PLAN_DESIGN_FIELDS,
  SHOT_EDITABLE,
  planSaid,
  shotRecord,
  sameValue,
  sameField,
  formatChange,
  FILM_EDITABLE,
  designHis,
  designRecord,
  sameDesign,
  type FilmEditable,
} from "../../shared/plan-fields.js";

export const planFile = (id: string) => path.join(projectDir(id), "plan.json");
export const readPlan = (id: string) => readJsonFile(planFile(id));

// Is there a plan newer than the one this film has loaded? The page polls this and shows "Claude updated the plan"
// with a Load button; a plan never lands silently (stale prompts were once copied and approved three times in a row).
export async function planStatus(projectId: string) {
  return planStatusOf(await loadProject(projectId));
}

// The same for a film already in hand (every page response carries it: routes.ts withMeta).
export function planStatusOf(cur: Film) {
  const plan = readPlan(cur.id);
  if (!plan || !plan.version) return { ready: null };
  if (plan.version === cur.planVersion) return { ready: null };
  return { ready: plan.version, summary: planDiff(cur, plan), overrides: planOverrides(cur, plan) };
}

// What a plain Load would keep a person's version of (checkHisEdits' warn list — design fields, shot fields, sheetRefs):
// the plan banner's "Load and replace my edits" confirm names these before a person clicks it.
export function planOverrides(p: Film, plan: PlanJson): string[] {
  const out: string[] = [];
  checkHisEdits(planCheck(plan, p, (_where, level, msg) => level === "warn" && out.push(msg)));
  return out;
}

// What loading the plan would change, in words, for the banner.
export function planDiff(p: Film, plan: PlanJson) {
  const out = [],
    n = (k: ProviderJson, word: string) => (k ? `${k} ${word}${k === 1 ? "" : "s"}` : "");
  const cur = new Map<string, ProviderJson>(p.shots.map((s: Shot) => [String(s.id), s]));
  const next = plan.shots || null;
  if (next) {
    const ids = new Set(next.map((s: Shot) => String(s.id)));
    // A shot he added isn't in the last plan, and a plan keeps it, so it never counts as removed.
    const fromPlan = plannedOrder(p),
      gone = p.shots.filter((s: Shot) => !ids.has(String(s.id)) && (!fromPlan || fromPlan.includes(String(s.id))));
    out.push(n(next.filter((s: Shot) => !cur.has(String(s.id))).length, "new shot"), n(gone.length, "removed shot"));
    for (const [f, word] of [
      ["prompt", "frame prompt"],
      ["endPrompt", "last frame prompt"],
      ["motion", "motion prompt"],
    ])
      out.push(
        n(
          next.filter(
            (s: ProviderJson) =>
              cur.has(String(s.id)) && s[f] !== undefined && (s[f] || "") !== (cur.get(String(s.id))?.[f] || ""),
          ).length,
          `changed ${word}`,
        ),
      );
  }
  const locs = new Map(p.locations.map(l => [l.id, l]));
  out.push(
    n((plan.locations || []).filter((l: Location) => !locs.has(l.id)).length, "new setting"),
    n(
      (plan.locations || []).filter(
        (l: Location) => locs.has(l.id) && l.prompt !== undefined && l.prompt !== locs.get(l.id)?.prompt,
      ).length,
      "changed setting prompt",
    ),
    n((plan.removeLocations || []).filter((id: string) => locs.has(id)).length, "removed setting"),
    formatChange(p, plan) === "apply" ? `frame format ${plan.format}` : "",
  );
  const said = out.filter(Boolean);
  return said.length ? said.join(", ") : "notes and settings only";
}

// Apply plan.json if it is newer than what the project last loaded. Frames are kept by shot id.
// replace: the plan banner's "Load and replace my edits" — take the plan's wording even over fields Load would
// normally keep his for (planOverrides tells the page which, before it asks to confirm this).
export async function applyPlanIfNew(projectId: string, { force = false, replace = false } = {}) {
  const plan = readPlan(projectId);
  if (!plan) return { applied: false };
  const cur = await loadProject(projectId);
  if (!force && plan.version && plan.version === cur.planVersion) return { applied: false };
  await mutate(projectId, (p: Film) => {
    const before = structuredClone(p);
    applyPlan(p, plan, replace);
    // Every Load keeps the whole plan, and each prompt it changed is a "plan" edit (the real rewrite rate).
    saveWith(p, () => insertPlanVersion(p.id, String(p.planVersion), plan));
    notePromptEdits(p, before, "plan", String(p.planVersion));
    bumpRevision(p); // a real conflict for a page's autosave (staleBase): it touches the same shots/locations/text
  });
  return { applied: true, version: plan.version };
}

// What a person changed in the app, which a plan has to respect while it applies.
interface PlanState {
  full: boolean;
  snap: PlanJson;
  removed: { locations: Set<string>; shots: Set<string> };
  // Per shot, the plan's older text for each Walkthrough field he changed, so it still reads as his next time.
  heldBack: Record<string, Record<string, unknown>>;
  // Per shot, what the plans have said for each plan field (null: nothing), saved in the snapshot as `fields`.
  said: Record<string, Record<string, unknown>>;
  // Per character, per prop and per location, what this plan said for its sheet's attach list, saved in the snapshot
  // as `cast`, `props` and `locations`.
  saidCast: Record<string, { sheetRefs: unknown }>;
  saidProps: Record<string, { sheetRefs: unknown }>;
  saidLocations: Record<string, { sheetRefs: unknown }>;
  renamed: (kind: string, id: ItemId, live: ProviderJson) => boolean;
  // What this plan said for the film design, his older values kept; saved in the snapshot as `design`.
  design?: Record<string, unknown>;
  // "Load and replace my edits" (the plan banner's second button): take the plan's wording even over a field Load
  // would normally keep his for (checkHisEdits' warn list — design fields, shot fields, sheetRefs). Never affects
  // label-rename or his own-last-frame toggle, which stay protected either way.
  replace: boolean;
}

// A full plan owns the design fields, so one it leaves out is cleared. A patch changes only what it lists.
const designOf = (full: boolean, o: ProviderJson, keys: string[]) => (full ? own(o, keys) : pick(o, keys));

function planState(p: Film, plan: PlanJson, replace = false): PlanState {
  const snap: PlanJson = p.planSnapshot || {};
  return {
    replace,
    full: !!(plan.shots && plan.shots.length),
    snap,
    // A person's own changes win: what they deleted stays deleted, and a name they changed in the app is kept.
    removed: {
      locations: new Set((p.removed && p.removed.locations) || []),
      shots: new Set(((p.removed && p.removed.shots) || []).map(String)),
    },
    heldBack: {},
    said: {},
    saidCast: {},
    saidProps: {},
    saidLocations: {},
    renamed: (kind, id, live) => {
      const was = snap[kind] && snap[kind][String(id)];
      return !!(was && was.name !== undefined && live !== was.name);
    },
  };
}

function applyFilm(p: Film, plan: PlanJson, st: PlanState) {
  if (plan.title) p.title = plan.title;
  if (plan.style) p.style = plan.style;
  if (plan.styleLimits) p.styleLimits = plan.styleLimits;
  if (plan.motionStyle) p.motionStyle = plan.motionStyle;
  if (plan.sound) p.sound = plan.sound;
  if (formatChange(p, plan) === "apply") p.format = plan.format;
  // The design he changed on the Look stays his, and the snapshot keeps the plan's older value, so it still
  // reads as his next time. A plan that says what he has makes it the plan's again.
  const his = FILM_EDITABLE.filter(
    k => !st.replace && designHis(st.snap, p, k) && !(plan[k] !== undefined && sameDesign(p[k], plan[k])),
  );
  const design = designOf(
    st.full,
    plan,
    PLAN_DESIGN_FIELDS.filter(k => !his.includes(k as FilmEditable)),
  );
  Object.assign(p, design);
  st.design = { ...designRecord(p), ...Object.fromEntries(his.map(k => [k, st.snap.design[k]])) };
}

// A sheet's attach list changed on the page since the last plan said it stays as it was set, the way a shot's
// fields do. A film whose snapshot has no record yet can't tell, so the plan applies. Both lists are compared as a page
// save writes them, so a save that only tidies the plan's entries ({ role: "" }) isn't a change like that.
// A prop sheet's list follows the same rule, recorded under `props`, except that one with no record is treated as changed: no
// plan could set it before (sheetRefsHis). A location's attach list follows the prop's rule too, recorded under
// `locations` - its sheetRefs already existed before a plan could set one.
function sheetRefsKeys(
  st: PlanState,
  id: string,
  live: { sheetRefs?: SheetRef[] },
  x: ProviderJson,
  keys: string[],
  section: SheetSection = "cast",
): string[] {
  const his = !st.replace && sheetRefsHis(st.snap, id, live, section);
  const said = section === "cast" ? st.saidCast : section === "props" ? st.saidProps : st.saidLocations;
  if (st.full || x.sheetRefs !== undefined) said[id] = { sheetRefs: x.sheetRefs ?? null };
  return his ? keys.filter(k => k !== "sheetRefs") : keys;
}

function applyCharacters(p: Film, plan: PlanJson, st: PlanState) {
  const full = st.full;
  const design = (o: ProviderJson, keys: string[]) => designOf(full, o, keys);
  // The character belongs to the person once they start on it: a plan only fills a blank description.
  const charEmpty = !(p.character.desc || "").trim() && !p.character.sheet;
  if (plan.character && charEmpty) p.character.desc = plan.character;
  if (plan.anchors && charEmpty) p.character.anchors = plan.anchors;
  if (plan.sheetPrompt) p.character.sheetPrompt = plan.sheetPrompt;
  // ttsVoice is never applied from a plan - it's set only through the Edit page's
  // Voice tab (setVoice writes character.ttsVoice directly). A plan that still carries one from before this fix
  // is simply ignored here, not applied.
  Object.assign(
    p.character,
    design(plan, sheetRefsKeys(st, MAIN, p.character, plan, ["matte", "design", "sheetRefs", "sheetLayout"])),
  );
  if (plan.characterName && !(p.character.name || "").trim()) p.character.name = plan.characterName;
  // The rest of the cast, by id, with the same rule: a plan only fills a blank description, and never touches files.
  for (const x of plan.cast || []) {
    let c = (p.cast = p.cast || []).find(y => y.id === x.id);
    if (!c) {
      c = { ...blankChar(), id: x.id };
      p.cast.push(c);
    }
    const empty = !(c.desc || "").trim() && !c.sheet;
    if (x.name) c.name = x.name;
    if (x.character && empty) c.desc = x.character;
    if (x.anchors && empty) c.anchors = x.anchors;
    if (x.sheetPrompt) c.sheetPrompt = x.sheetPrompt;
    // x.ttsVoice is never applied - same reasoning as the lead's, above.
    Object.assign(c, design(x, sheetRefsKeys(st, String(c.id), c, x, CAST_DESIGN_FIELDS)));
  }
}

function applyLocations(p: Film, plan: PlanJson, st: PlanState) {
  const { removed, renamed } = st;
  for (const x of plan.locations || []) {
    if (removed.locations.has(x.id)) continue;
    let l: ProviderJson = p.locations.find(y => y.id === x.id);
    if (!l) {
      l = { id: x.id, name: x.name || x.id, desc: "", prompt: "", still: emptyFrame(), refs: [] };
      p.locations.push(l);
    }
    const keys = [
      "name",
      "desc",
      "prompt",
      "map",
      "set",
      "anchor",
      "styleFrame",
      "loc",
      "chars",
      "noChar",
      "props",
      "touchUp",
      "ambience",
      "sceneAmbience",
      "sheetRefs",
    ].filter(k => !(k === "name" && renamed("locations", l.id, l.name)));
    Object.assign(l, pick(x, sheetRefsKeys(st, l.id, l, x, keys, "locations")), { promptAt: Date.now() });
  }
  // Settings the plan drops (removeLocations: ids). One a shot still uses stays; the plan check reports it.
  const drop = new Set((plan.removeLocations || []).map(String));
  const inUse = new Set(
    [
      ...(plan.shots || p.shots).map((s: Shot) => s.loc),
      ...p.locations.filter(l => !drop.has(l.id)).map(l => l.set),
    ].filter(Boolean),
  );
  if (drop.size) p.locations = p.locations.filter(l => !drop.has(l.id) || inUse.has(l.id));
}

// Characters the plan drops (removeCast: ids). One a shot still shows stays; the plan check reports it. Sheets stay on disk.
function applyCastRemovals(p: Film, plan: PlanJson) {
  const drop = new Set((plan.removeCast || []).map(String));
  if (!drop.size) return;
  const shown = new Set(
    (plan.shots || p.shots).flatMap((s: Shot) => [...(s.chars || []), ...(s.endChars || [])].map(String)),
  );
  p.cast = (p.cast || []).filter(c => !drop.has(String(c.id)) || shown.has(String(c.id)));
}

function applyProps(p: Film, plan: PlanJson, st: PlanState) {
  // Props: add or rename by id; a sheet you already uploaded is kept. Its attach list works like a character sheet's.
  for (const x of plan.props || []) {
    let pr = (p.props = p.props || []).find(y => y.id === x.id);
    if (!pr) {
      pr = { id: x.id, name: x.name || x.id, desc: "", sheet: null, versions: [] };
      p.props.push(pr);
    }
    Object.assign(
      pr,
      pick(x, ["name", "desc", "sheetPrompt"]),
      designOf(st.full, x, sheetRefsKeys(st, pr.id, pr, x, PROP_DESIGN_FIELDS, "props")),
    );
  }
}

// The shots the loaded plans have said, in their order (planSnapshot.order). A film that never loaded a plan has none, so
// every shot it has belongs to a person's edits. null: an older film whose record can't tell, so the plan's order stands.
export function plannedOrder(p: Film): string[] | null {
  const snap = p.planSnapshot;
  if (snap && snap.order) return snap.order.map(String);
  return !snap && !p.planVersion ? [] : null;
}

// Frames reordered or added by hand in the app since the last plan was loaded: Load keeps that order.
export function hisOrder(p: Film): boolean {
  const live = p.shots.map((s: Shot) => String(s.id)),
    was = plannedOrder(p);
  return !!was && (live.join() !== was.join() || live.some(id => !was.includes(id)));
}

// The order: the plan's, unless frames were reordered or added by hand in the app. Then that order stands, those frames
// stay, and the plan's new frames slot in after the frame that comes before them in the plan.
function shotOrder(p: Film, plan: PlanJson, { removed }: PlanState): string[] {
  const live = p.shots.map((s: Shot) => String(s.id)),
    was = plannedOrder(p) || [];
  const planIds = plan.shots.map((x: ProviderJson) => String(x.id)).filter((id: string) => !removed.shots.has(id));
  if (!hisOrder(p)) return planIds;
  const inPlan = new Set(planIds);
  const order = live.filter((id: string) => inPlan.has(id) || !was.includes(id)); // drop what the plan dropped; keep his additions
  planIds.forEach((id: string, i: number) => {
    if (order.includes(id)) return;
    const before = planIds
      .slice(0, i)
      .reverse()
      .find((x: ProviderJson) => order.includes(x));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  });
  return order;
}
// The shot order Load would give the film with this plan, for the MCP draft to follow.
export const loadOrder = (p: Film, plan: PlanJson): string[] => shotOrder(p, plan, planState(p, plan));

// A shot's middle frames: file-backed like frame/end, so never in SHOT_PLAN_FIELDS and never blind-
// overwritten by pick(). Claude's plan may only write each slot's prompt; a plan that says nothing about mid leaves
// it exactly as it is, and one with fewer entries than exist never shrinks it (the same "approved stays" rule every
// other picture gets, not a special case here).
function mergeMidFromPlan(old: Frame[] | undefined, planMid: unknown): Frame[] {
  const base = old || [];
  if (planMid === undefined) return base;
  const inc = (Array.isArray(planMid) ? planMid : []).slice(0, MAX_MID_FRAMES) as ProviderJson[];
  return Array.from({ length: Math.max(base.length, inc.length) }, (_, i) => {
    const prev = base[i] || (emptyFrame() as Frame),
      sent = inc[i];
    return sent && typeof sent === "object" && sent.prompt !== undefined ? { ...prev, prompt: sent.prompt } : prev;
  });
}

// One shot from the plan, keeping what was made a person's own.
function mergeShot(old: Shot | undefined, x: ProviderJson, id: string, plan: PlanJson, st: PlanState): Shot {
  const { snap, heldBack } = st;
  // A last frame he switched on or off in the app stays that way (plans used to reset his own last frames to none).
  // A shot of his that no loaded plan has said is judged against what this plan took from the film (fromFilm).
  const wasShot = old && shotRecord(snap, plan, old.id);
  const renamed = !!(wasShot && wasShot.name !== undefined && old.label !== wasShot.name);
  const ownEnd = !!(wasShot && wasShot.endFrame !== undefined && old.endFrame !== wasShot.endFrame);
  // What he changed on the page stays his, across this plan and later ones.
  const his = (k: string) =>
    !st.replace &&
    SHOT_EDITABLE.includes(k) &&
    planSaid(wasShot, k) !== undefined &&
    !sameValue((old as ProviderJson)[k], planSaid(wasShot, k));
  const keys = SHOT_PLAN_FIELDS.filter(
    k => !(k === "label" && renamed) && !(ownEnd && (k === "endFrame" || k === "endPrompt")) && !his(k),
  );
  const kept = Object.fromEntries(SHOT_EDITABLE.filter(his).map(k => [k, planSaid(wasShot, k)]));
  heldBack[id] = kept;
  // A full plan's shot is the whole shot: a field it leaves out is cleared, unless it was changed since the last plan
  // said it, or the snapshot is older than this record and can't tell (a real frame once kept an old design's endChars).
  const record: Record<string, unknown> = (wasShot && wasShot.fields) || {};
  const mayBeHis = (k: string) => !(k in record) || !sameField((old as ProviderJson)[k], record[k]);
  const clear = new Set(
    keys.filter(k => x[k] === undefined && (!old || SHOT_DESIGN_FIELDS.includes(k) || !mayBeHis(k))),
  );
  st.said[id] = Object.fromEntries(
    SHOT_PLAN_FIELDS.filter(k => k !== "id")
      .map(k => [k, clear.has(k) ? null : keys.includes(k) && x[k] !== undefined ? x[k] : record[k]])
      .filter(([, v]) => v !== undefined),
  );
  const base: ProviderJson = old || { frame: emptyFrame(), clip: emptyClip(), mid: [] };
  const merged: ProviderJson = {
    ...Object.fromEntries(Object.entries(base).filter(([k]) => !clear.has(k))),
    ...pick(x, keys),
    mid: mergeMidFromPlan((old as Shot | undefined)?.mid, x.mid),
    promptAt: Date.now(),
    author: plan.author || "plan",
    reuse: null,
    reuseWhy: "",
  };
  return merged;
}

function applyShots(p: Film, plan: PlanJson, st: PlanState) {
  if (!st.full) return;
  const byId = new Map<string, ProviderJson>(plan.shots.map((x: ProviderJson) => [String(x.id), x]));
  p.shots = shotOrder(p, plan, st).map((id: string) => {
    const x = byId.get(id),
      old = p.shots.find((s: Shot) => String(s.id) === id) as Shot;
    return x ? mergeShot(old, x, id, plan, st) : old;
  });
}

function applyPatch(p: Film, plan: PlanJson, st: PlanState) {
  // A patch: change only the listed fields of the listed shots, keep the order and everything else.
  for (const x of plan.shotUpdates || []) {
    const s = p.shots.find(y => String(y.id) === String(x.id));
    if (!s) continue;
    const id = String(s.id),
      fields = SHOT_PLAN_FIELDS.filter(k => k !== "id");
    st.said[id] = {
      ...(st.said[id] || (st.snap.shots && st.snap.shots[id] && st.snap.shots[id].fields)),
      ...pick(x, fields),
    };
    Object.assign(
      s,
      pick(x, SHOT_PLAN_FIELDS),
      x.motion || x.prompt ? { promptAt: Date.now(), author: plan.author || "plan" } : {},
    );
    if (x.mid !== undefined) s.mid = mergeMidFromPlan(s.mid, x.mid);
  }
}

function snapshotPlan(
  p: Film,
  plan: PlanJson,
  { snap, heldBack, said, saidCast, saidProps, saidLocations, design }: PlanState,
) {
  // What this plan said, field by field: anything that differs later was changed by hand in the app, and the plan
  // check refuses a new plan that would overwrite it (planlint, "edited in Darkroom").
  // A field he changed keeps the plan's older text here, so it still reads as his on the next plan.
  const editable = (s: ProviderJson) =>
    Object.fromEntries(SHOT_EDITABLE.filter(k => s[k] !== undefined).map(k => [k, s[k]]));
  p.planSnapshot = {
    at: new Date().toISOString(), // the baseline edits.ts compares a field's editedAt event against
    format: p.format,
    shots: Object.fromEntries(
      p.shots.map((s: ProviderJson) => {
        const id = String(s.id),
          held = heldBack[id] || {};
        const mine = Object.fromEntries(
          SHOT_EDITABLE.filter(k => held[k] !== undefined && !sameValue(s[k], held[k])).map(k => [k, held[k]]),
        );
        const fields = said[id] || (snap.shots && snap.shots[id] && snap.shots[id].fields); // shots this plan didn't touch keep theirs
        return [
          id,
          {
            prompt: s.prompt || "",
            motion: s.motion || "",
            endPrompt: s.endPrompt || "",
            name: s.label || "",
            endFrame: s.endFrame || "none",
            ...editable(s),
            ...mine,
            ...(fields ? { fields } : {}),
          },
        ];
      }),
    ),
    order:
      plan.shots && plan.shots.length
        ? plan.shots.map((s: Shot) => String(s.id))
        : snap.order || p.shots.map((s: Shot) => String(s.id)), // the plan's shots only, so one he added stays his
    locations: (() => {
      const sheetRefsSaid = { ...(snap.locations || {}), ...saidLocations };
      return Object.fromEntries(
        p.locations.map(l => [l.id, { ...(sheetRefsSaid[l.id] || {}), prompt: l.prompt || "", name: l.name || "" }]),
      );
    })(),
    cast: { ...(snap.cast || {}), ...saidCast },
    props: { ...(snap.props || {}), ...saidProps },
    design,
  };
}

export function applyPlan(p: Film, plan: PlanJson, replace = false) {
  const st = planState(p, plan, replace);
  applyFilm(p, plan, st);
  applyCharacters(p, plan, st);
  applyCastRemovals(p, plan);
  applyLocations(p, plan, st);
  applyProps(p, plan, st);
  applyShots(p, plan, st);
  applyPatch(p, plan, st);
  p.planVersion = plan.version || new Date().toISOString();
  snapshotPlan(p, plan, st);
}
const pick = (o: ProviderJson, keys: ProviderJson) =>
  Object.fromEntries(keys.filter((k: ProviderJson) => o[k] !== undefined).map((k: ProviderJson) => [k, o[k]]));
const own = (o: ProviderJson, keys: ProviderJson) => Object.fromEntries(keys.map((k: ProviderJson) => [k, o[k]]));
