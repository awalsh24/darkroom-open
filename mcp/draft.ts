// The film plan Claude builds through the MCP: one draft per film (projects/<film>/_work/draft.json), changed one item at
// a time, checked after every change by the same plan check Darkroom uses, and published as plan.json only with zero
// errors. It's still loaded from the banner by hand. Nothing here touches the live film, its pictures, or any code.
import fs from "node:fs";
import path from "node:path";
import { KNOWN, picturesMade } from "../shared/plan-fields.js";
import { lintPlan } from "../server/services/planlint.js";
import { assetPath, loadProject, projectDir } from "../server/services/projects.js";
import { assetPaths } from "../server/store/assets.js";
import { readFilmDoc } from "../server/store/films.js";
import { readJsonFile, writeJsonFile } from "../server/lib/fsx.js";
import type { Film, PlanJson } from "../shared/types.js";
import { hisOrder } from "../server/services/plans.js";
import { insertPlanVersion } from "../server/store/records.js";
import {
  castPlace,
  propPlace,
  removedSettingPlace,
  settingPlace,
  shotName,
  type Issue,
} from "../server/services/plan-checks/context.js";
import { followFilm, hisShots } from "./follow.js";
export type { Issue };
export interface Report {
  done: string;
  followed?: string[]; // what the draft just took from Darkroom: shots added, deleted or moved by hand (mcp/follow.ts)
  issues: Issue[]; // every issue about the item just changed
  otherErrors: Issue[]; // errors elsewhere in the draft: they block publishing, so they're shown, not just counted
  errors: number; // across the whole draft
  warnings: number; // across the whole draft; check_draft lists them
}

export class DraftError extends Error {}

const draftFile = (film: string) => path.join(projectDir(film), "_work", "draft.json");
const planFile = (film: string) => path.join(projectDir(film), "plan.json");
// The film as stored, before Darkroom fills in defaults: what the plan check compares a plan against.
const rawProject = async (film: string) => (await readFilmDoc(film)) as Film | null;

// Fields a draft or plan.json may still carry from before they were retired as plan fields - dropped on every read,
// the same read-time translation normalize() in server/services/projects.ts gives a film's own stored fields, so
// stale data never reaches the plan check as an "unknown field" error.
// ttsVoice: a character's real ElevenLabs voice became a person's call alone, set only through the Edit
// page's Voice tab - plan.ts's own KNOWN no longer lists it, but a draft or plan.json written before that lock still
// has it on the lead (plan-level) and on cast members. It must never touch the live film's own ttsVoice (setVoice
// writes that straight to the Edit document; this only ever touches the draft/plan JSON).
function stripRetiredFields(d: PlanJson): void {
  delete d.ttsVoice;
  for (const c of d.cast || []) delete c.ttsVoice;
}

// The draft, or a new one from the film's current plan (so work continues from what was last published), following
// what was added, deleted or reordered in Darkroom since (mcp/follow.ts). What it followed is saved at once, so it's
// said once: `followed`.
export async function openDraft(film: string): Promise<{ d: PlanJson; followed: string[] }> {
  const p = await loadProject(film); // throws a clear error for a film that doesn't exist
  const d = readJsonFile(draftFile(film)) ||
    readJsonFile(planFile(film)) || {
      version: `${film}-0`,
      author: "Claude",
      shots: [],
      locations: [],
      cast: [],
      props: [],
    };
  const before = JSON.stringify(d);
  stripRetiredFields(d);
  const followed = followFilm(d, p);
  if (JSON.stringify(d) !== before) saveDraft(film, d);
  return { d, followed };
}
export const loadDraft = async (film: string): Promise<PlanJson> => (await openDraft(film)).d;

export function saveDraft(film: string, d: PlanJson) {
  writeJsonFile(draftFile(film), d);
}

export const checkDraft = async (film: string, given?: PlanJson): Promise<Issue[]> =>
  lintPlan(given ?? (await loadDraft(film)), await rawProject(film));

// Which plan-check issues are about the item a change touched. Places are matched whole, so location "room" never picks
// up shot 3 "Back to the room", and shot 1 never picks up shot 10. Other items' reminders stay in check_draft.
type About = (x: Issue) => boolean;
const at =
  (...places: string[]): About =>
  x =>
    places.includes(x.where);

async function report(film: string, d: PlanJson, done: string, about: About, followed: string[] = []): Promise<Report> {
  const all = await checkDraft(film, d);
  return {
    done,
    ...(followed.length ? { followed } : {}),
    issues: all.filter(about),
    otherErrors: all.filter(x => x.level === "error" && !about(x)),
    errors: all.filter(x => x.level === "error").length,
    warnings: all.filter(x => x.level === "warn").length,
  };
}

// Only fields the plan check and Darkroom know: an unknown one would be lost on Load.
function onlyKnown(kind: keyof typeof KNOWN, fields: Record<string, unknown>, also: string[] = []) {
  const allowed = new Set([...KNOWN[kind], ...also]);
  const bad = Object.keys(fields).filter(k => !allowed.has(k));
  if (bad.length)
    throw new DraftError(
      `Unknown ${kind} field${bad.length > 1 ? "s" : ""}: ${bad.join(", ")}. Allowed: ${[...allowed].join(", ")}.`,
    );
}

async function change(film: string, fn: (d: PlanJson) => { done: string; about: About }): Promise<Report> {
  const { d, followed } = await openDraft(film),
    { done, about } = fn(d);
  saveDraft(film, d);
  return await report(film, d, done, about, followed);
}

// ---------- the film ----------
const FILM_KEYS = [
  "title",
  "format",
  "style",
  "styleLimits",
  "motionStyle",
  "sound",
  "negative",
  "models",
  "styles",
  "voices",
  "note",
  "plants",
];
// Where the plan check puts film-wide issues: the plan's own fields, format, models, plants, styles, look lines and
// the design changed on the Look (negative, styles).
const FILM_PLACES = [
  "plan",
  "format",
  "models",
  "plants",
  "motionStyle",
  "style bible",
  "styleLimits",
  "negative",
  "styles",
];
const filmWide: About = x => FILM_PLACES.includes(x.where) || x.where.startsWith('style "');
export async function setFilm(film: string, fields: Record<string, unknown>) {
  const bad = Object.keys(fields).filter(k => !FILM_KEYS.includes(k));
  if (bad.length) throw new DraftError(`Use the character, location and shot tools for ${bad.join(", ")}.`);
  return await change(film, d => {
    Object.assign(d, fields);
    return { done: `Set ${Object.keys(fields).join(", ")}.`, about: filmWide };
  });
}

// ---------- characters ("main" is the lead) ----------
// ttsVoice is deliberately not here: a character's voice is a person's call alone, set only on the Edit
// page's Voice tab, never through set_character - see shared/plan-fields.ts's own comment on KNOWN.cast.
const LEAD: Record<string, string> = {
  name: "characterName",
  character: "character",
  sheetPrompt: "sheetPrompt",
  design: "design",
  sheetRefs: "sheetRefs",
  sheetLayout: "sheetLayout",
  anchors: "anchors",
  matte: "matte",
};
export function upsertCharacter(film: string, id: string, fields: Record<string, unknown>) {
  return change(film, d => {
    if (id === "main") {
      const bad = Object.keys(fields).filter(k => !LEAD[k]);
      if (bad.length) throw new DraftError(`The lead takes: ${Object.keys(LEAD).join(", ")}.`);
      for (const [k, v] of Object.entries(fields)) d[LEAD[k]] = v;
      return { done: "Updated the lead.", about: at("sheetPrompt", "design", "plan") }; // the lead's matte is checked as "plan"
    }
    onlyKnown("cast", fields);
    d.cast = d.cast || [];
    const c = d.cast.find((x: { id: string }) => x.id === id);
    if (c) Object.assign(c, fields);
    else d.cast.push({ id, ...fields });
    d.removeCast = (d.removeCast || []).filter((x: string) => x !== id);
    return { done: `${c ? "Updated" : "Added"} character "${id}".`, about: at(castPlace(id)) };
  });
}
export async function removeCharacter(film: string, id: string) {
  if (id === "main") throw new DraftError("The lead can't be removed.");
  return await change(film, d => {
    d.cast = (d.cast || []).filter((x: { id: string }) => x.id !== id);
    d.removeCast = [...new Set([...(d.removeCast || []), id])];
    return {
      done: `Removed character "${id}" (refused on publish if a shot still shows them).`,
      about: at(castPlace(id)),
    };
  });
}

// ---------- locations ----------
export async function upsertLocation(film: string, id: string, fields: Record<string, unknown>) {
  onlyKnown("location", fields);
  if ((((await loadProject(film)).removed || {}).locations || []).includes(id))
    throw new DraftError(
      `The user deleted the setting with id "${id}" in Darkroom; it stays deleted. Give a new one a new id.`,
    );
  return await change(film, d => {
    d.locations = d.locations || [];
    const l = d.locations.find((x: { id: string }) => x.id === id);
    if (l) Object.assign(l, fields);
    else d.locations.push({ id, ...fields });
    d.removeLocations = (d.removeLocations || []).filter((x: string) => x !== id);
    const name = String((l || fields).name || id);
    return {
      done: `${l ? "Updated" : "Added"} location "${name}".`,
      about: at(settingPlace({ id, name }), removedSettingPlace(id)),
    };
  });
}
export async function removeLocation(film: string, id: string) {
  return await change(film, d => {
    d.locations = (d.locations || []).filter((x: { id: string }) => x.id !== id);
    d.removeLocations = [...new Set([...(d.removeLocations || []), id])];
    return {
      done: `Removed location "${id}" (refused on publish if a shot or angle still uses it).`,
      about: at(removedSettingPlace(id)),
    };
  });
}

// ---------- shots ----------
// A shot is named the way it's referred to: by its number in the draft ({ n: 17 }), or by its id.
export type ShotKey = number | string | { n: number };
type PlanShot = { id: number | string; label?: string };

// The id a key names. A number must be a shot the draft has; an id may be new (set_shot adds it).
function idOf(shots: PlanShot[], key: ShotKey): number | string {
  if (typeof key !== "object") return key;
  const s = shots[key.n - 1];
  if (!Number.isInteger(key.n) || !s) throw new DraftError(`No shot ${key.n}: the draft has ${shots.length} shots.`);
  return s.id;
}
const named = (shots: PlanShot[], id: unknown) => `${shotName(shots, id)} (id ${id})`;

export function upsertShot(film: string, key: ShotKey, fields: Record<string, unknown>, after?: ShotKey | null) {
  return upsertShots(film, [{ key, fields, after }]);
}

// One shot change in a group: numbers (n, after) name shots as the draft stands when this change is made.
export interface ShotChange {
  key: ShotKey;
  fields: Record<string, unknown>;
  after?: ShotKey | null;
}

// A group of shot changes, made in order and answered with one report: every change is checked the way a single one
// is, and if any is refused the whole group is, before anything is written.
export async function upsertShots(film: string, changes: ShotChange[]) {
  if (!changes.length) throw new DraftError("Give at least one shot change.");
  const refuse = (i: number, e: unknown): never => {
    if (!(e instanceof DraftError)) throw e;
    throw new DraftError(
      changes.length > 1
        ? `Change ${i + 1}: ${e.message} Nothing was changed; fix it and send the group again.`
        : e.message,
    );
  };
  changes.forEach((c, i) => {
    try {
      onlyKnown("shot", c.fields);
    } catch (e) {
      refuse(i, e);
    }
  });
  const live = await loadProject(film);
  return await change(film, d => {
    d.shots = d.shots || [];
    const made = changes.map((c, i) => {
      try {
        return applyShot(d, c, live);
      } catch (e) {
        return refuse(i, e);
      }
    });
    // Named once all are made, so each answer and issue uses the number the shot ends up with.
    const ids = [...new Set(made.map(m => String(m.id)))];
    return {
      done: made.map(m => `${m.added ? "Added" : "Updated"} ${named(d.shots, m.id)}.`).join(" "),
      about: at(...ids.map(x => shotName(d.shots, x))),
    };
  });
}
function applyShot(d: PlanJson, { key, fields, after }: ShotChange, live: Film) {
  const id = idOf(d.shots, key),
    afterId = after === undefined || after === null ? after : idOf(d.shots, after);
  const i = d.shots.findIndex((x: PlanShot) => String(x.id) === String(id));
  if (i < 0 && ((live.removed || {}).shots || []).map(String).includes(String(id)))
    throw new DraftError(
      `The user deleted the shot with id ${id} in Darkroom; it stays deleted. Give a new shot a new id.`,
    );
  if (i < 0) {
    place(d, { id, ...fields }, afterId);
    return { id, added: true };
  }
  const s = Object.assign(d.shots[i], fields);
  if (afterId === undefined) return { id, added: false };
  const before = i ? d.shots[i - 1].id : null;
  d.shots.splice(i, 1);
  place(d, s, afterId);
  const j = d.shots.indexOf(s);
  // Load keeps his order while it stands, so a move made here would silently not happen.
  if ((j ? d.shots[j - 1].id : null) !== before && hisOrder(live))
    throw new DraftError(
      `The user changed the shot order in Darkroom since the plan they last loaded, and Load keeps their order, so this move wouldn't happen. Ask them to move ${named(d.shots, id)} there, or publish so they can load the plan; then move it.`,
    );
  return { id, added: false };
}
function place(d: PlanJson, s: PlanJson, after: number | string | null | undefined) {
  if (after === undefined) return d.shots.push(s);
  if (after === null) return d.shots.unshift(s);
  const j = d.shots.findIndex((x: PlanShot) => String(x.id) === String(after));
  if (j < 0) throw new DraftError(`No shot with id ${after} to put it after.`);
  d.shots.splice(j + 1, 0, s);
}

// Removing a shot drops it and its pictures on Load, so one with any picture or clip needs confirm: true.
export async function removeShot(film: string, key: ShotKey, confirm = false) {
  const shots: PlanShot[] = (await loadDraft(film)).shots || [],
    id = idOf(shots, key),
    name = named(shots, id);
  const p = await loadProject(film),
    live = p.shots.find(s => String(s.id) === String(id));
  // Load keeps a shot he added whatever the plan says, so a plan never removes it: he deletes it on its card.
  if (hisShots(p).has(String(id)))
    throw new DraftError(
      `${name} is a shot the user added in Darkroom, and Load keeps it whatever the plan says. Ask them to delete it there (the ✕ on its card).`,
    );
  if (live && (live.frame.file || live.clip.file || live.end.file) && !confirm)
    throw new DraftError(
      `${name} has pictures or a clip in Darkroom; loading a plan without it drops them. Ask the user, then call again with confirm: true.`,
    );
  return await change(film, d => {
    d.shots = (d.shots || []).filter((x: PlanShot) => String(x.id) !== String(id));
    // A removed shot has no issues of its own; its old name now belongs to the next shot (same label, same number).
    return { done: `Removed ${name}.`, about: () => false };
  });
}

// ---------- props ----------
export async function upsertProp(film: string, id: string, fields: Record<string, unknown>) {
  onlyKnown("prop", fields);
  return await change(film, d => {
    d.props = d.props || [];
    const x = d.props.find((y: { id: string }) => y.id === id);
    if (x) Object.assign(x, fields);
    else d.props.push({ id, ...fields });
    return { done: `${x ? "Updated" : "Added"} prop "${id}".`, about: at(propPlace(id)) };
  });
}

// ---------- what Claude has looked at ----------
export function recordSeen(film: string, file: string, note: string) {
  return recordSeenMany(film, [{ file, note }]);
}

// What several pictures show, in one call: every one is checked first, and one bad picture refuses them all.
export async function recordSeenMany(film: string, pictures: { file: string; note: string }[]) {
  if (!pictures.length) throw new DraftError("Give at least one picture and what it shows.");
  const known = new Set(await assetPaths(film));
  pictures.forEach(({ file, note }, i) => {
    const why = !(fs.existsSync(assetPath(film, file)) || known.has(file))
      ? `No picture ${file} in this film.`
      : !String(note).trim()
        ? "Say what's where in the picture: left/right of every landmark."
        : "";
    if (why)
      throw new DraftError(
        pictures.length > 1 ? `Picture ${i + 1}: ${why} Nothing was changed; fix it and send the list again.` : why,
      );
  });
  const files = pictures.map(x => x.file);
  return await change(film, d => {
    d.seen = { ...(d.seen || {}), ...Object.fromEntries(pictures.map(x => [x.file, x.note])) };
    return {
      done: `Recorded what ${files.join(", ")} ${files.length > 1 ? "show" : "shows"}.`,
      about: x => x.where === "plan.seen" && files.some(f => x.msg.includes(f)),
    };
  });
}

// ---------- publish ----------
// Writes plan.json ready to Load, only with zero errors. The draft stays as the base for the next change.
export async function publish(film: string, note = "") {
  const d = await loadDraft(film),
    issues = await checkDraft(film, d),
    errors = issues.filter(x => x.level === "error");
  // Frames written ahead of a picture they build on: Claude reports each one and what it waits for.
  const waiting = issues
    .filter(x => x.level === "warn" && x.msg.startsWith("waiting on"))
    .map(x => `${x.where}: ${x.msg}`);
  if (errors.length) return { published: false, errors, warnings: issues.length - errors.length, waiting };
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
  const out = { ...d, version: `${film}-${stamp}`, author: "Claude", ...(note ? { note } : {}) };
  writeJsonFile(planFile(film), out);
  saveDraft(film, out);
  // Every publish is kept, not only the ones later loaded, so the real rewrite rate and "what did Claude
  // send" can be read later even for a plan that was never loaded.
  await insertPlanVersion(film, out.version, out, "publish");
  return {
    published: true,
    version: out.version,
    warnings: issues.length,
    waiting,
    pictures: picturesMade(await loadProject(film)),
  };
}
