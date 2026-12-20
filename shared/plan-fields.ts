// Everything a plan may contain, in one place. A field reaches a film only if it's listed here: plans.js loads these,
// projects.js keeps them through the page's autosave, and the plan check refuses anything else, so a field can't
// vanish silently (a past bug: a test load lost 24 fields, and a 9:16 plan came out 16:9).
import { FORMATS } from "./format.js";
import type { Film } from "./types.js";

// Film design set only by the plan. Leaving one out of a full plan clears it, so a removed effect can't linger.
export const PLAN_DESIGN_FIELDS = ["negative", "styles", "voices", "models", "plants"];
export const SHOT_DESIGN_FIELDS = ["beat", "scene", "style", "res", "matte"];
export const CAST_DESIGN_FIELDS = ["voice", "design", "matte", "sheetRefs", "sheetLayout"];
export const PROP_DESIGN_FIELDS = ["sheetRefs"];
export const LOC_DESIGN_FIELDS = ["sheetRefs"];
// The film design that can be changed on the Look page, and the plants on Story. One changed that way stays as set
// when a plan loads, as a shot field does.
export const FILM_EDITABLE = ["negative", "styles", "models", "plants"] as const;
export type FilmEditable = (typeof FILM_EDITABLE)[number];

export const SHOT_PLAN_FIELDS = [
  "id",
  "label",
  "vo",
  "action",
  "cam",
  "tier",
  "dur",
  "loc",
  "prompt",
  "motion",
  "base",
  "endFrame",
  "endPrompt",
  "camLocked",
  "camera",
  "mapCam",
  "mapSubj",
  "props",
  "locUse",
  "contRef",
  "insert",
  "noChar",
  "look",
  "chars",
  "endChars",
  "ends",
  "refs",
  "clipRefs",
  "clipSheet",
  "touchUp",
  ...SHOT_DESIGN_FIELDS,
];

// "mid" (a shot's middle frames, each { prompt }) is file-backed like frame/end, so it's recognized here but kept out
// of SHOT_PLAN_FIELDS: plans.ts merges it field by field (mergeMidFromPlan), never by the blind pick() every other
// plan field goes through, so an approved middle frame's picture can never be overwritten by a plan.
const SHOT_KEYS = [...SHOT_PLAN_FIELDS, "redo", "mid"]; // redo only tells the plan check a prompt may change
export const KNOWN = {
  plan: new Set([
    "version",
    "author",
    "note",
    "title",
    "format",
    "style",
    "styleLimits",
    "motionStyle",
    "sound",
    "character",
    "characterName",
    "anchors",
    "sheetPrompt",
    "cast",
    "locations",
    "shots",
    "props",
    "seen",
    "shotUpdates",
    "removeLocations",
    "removeCast",
    "fromFilm",
    "matte",
    "design",
    "sheetRefs",
    "sheetLayout",
    ...PLAN_DESIGN_FIELDS,
  ]),
  shot: new Set(SHOT_KEYS),
  location: new Set([
    "id",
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
    "redo",
    "ambience",
    "sceneAmbience",
    ...LOC_DESIGN_FIELDS,
  ]),
  // ttsVoice is deliberately NOT here: a character's real ElevenLabs voice is a person's call alone,
  // set only through the Edit page's Voice tab (POST /cast/:charId/voice), never a plan field set_character can
  // write - the same enforcement class as "approve." It used to be listed here and applied on Load
  // (server/services/plans.ts), silently contradicting this file's own Character.ttsVoice comment; found and
  // closed together.
  cast: new Set(["id", "name", "character", "anchors", "sheetPrompt", ...CAST_DESIGN_FIELDS]),
  prop: new Set(["id", "name", "desc", "sheetPrompt", ...PROP_DESIGN_FIELDS]),
};

// What can be changed on the page (the Walkthrough, and a clip's res on Animate). If one is changed there, a later plan
// keeps that version.
export const SHOT_EDITABLE = ["action", "vo", "cam", "ends", "beat", "scene", "tier", "dur", "loc", "res"];
// What the last plan said for one of those fields, from its snapshot of the shot (planSnapshot.shots[id]): the value it
// gave, or null when it said nothing there (its field record has the field blank). Undefined when an older snapshot
// can't tell, so nothing counts as a page change. Without the null, a res set on the page where the plan gave none was never counted, and a
// full plan that left res out cleared it.
// The fields a film fills in when a plan leaves them out (normalize in server/services/projects.ts: standard, 4 s, the
// first setting) never count from a null: that filled-in value wasn't a page change, and a later plan that sets one must apply.
export const SHOT_FILLED = ["tier", "dur", "loc"];
export function planSaid(
  was: { fields?: Record<string, unknown>; [k: string]: unknown } | undefined,
  k: string,
): unknown {
  if (!was) return undefined;
  if (was[k] !== undefined) return was[k];
  return was.fields && was.fields[k] === null && !SHOT_FILLED.includes(k) ? null : undefined;
}
export const sameValue = (a: unknown, b: unknown): boolean => String(a ?? "") === String(b ?? "");

// A shot added in the app that no loaded plan has said yet: when the draft takes it in (mcp/draft.ts), the plan
// records what it took, per field (null: blank), under `fromFilm`. Until a plan with it loads, that record stands in for
// the snapshot, so a later change to that shot reads as a page change on Load and in the plan check, like any other shot's.
export type FilmRecord = Record<string, unknown>;
export const filmRecord = (s: Record<string, unknown>): FilmRecord =>
  Object.fromEntries(SHOT_PLAN_FIELDS.filter(k => k !== "id").map(k => [k, s[k] ?? null]));
const followedShot = (rec: FilmRecord) => ({
  ...rec,
  prompt: rec.prompt ?? "",
  motion: rec.motion ?? "",
  endPrompt: rec.endPrompt ?? "",
  name: rec.label ?? "",
  endFrame: rec.endFrame || "none",
  fields: rec,
});
// What the plans have said about a shot: what this plan took from the film for a shot of his (newer than any snapshot,
// which may hold his shot only as it was at the last Load), else the last loaded plan's snapshot of it.
export function shotRecord(
  snap: { shots?: Record<string, ShotRecord> } | null | undefined,
  plan: { fromFilm?: Record<string, FilmRecord> } | null | undefined,
  id: unknown,
): ShotRecord | undefined {
  const rec = plan && plan.fromFilm && plan.fromFilm[String(id)];
  if (rec) return followedShot(rec);
  return (snap && snap.shots && snap.shots[String(id)]) || undefined;
}
export type ShotRecord = { fields?: Record<string, unknown>; [k: string]: unknown };
// Any shot field, lists and objects too. Blank ones (none, "", false, []) all count as the same.
const blank = (v: unknown) => v == null || v === "" || v === false || (Array.isArray(v) && !v.length);
export const sameField = (a: unknown, b: unknown): boolean =>
  (blank(a) && blank(b)) || JSON.stringify(a) === JSON.stringify(b);

// Film design, compared as a page save writes it: none, "", [] and {} all count as the same.
const blankDesign = (v: unknown) =>
  v == null || v === "" || (typeof v === "object" && !Object.keys(v as object).length);
export const sameDesign = (a: unknown, b: unknown): boolean =>
  (blankDesign(a) && blankDesign(b)) || JSON.stringify(a) === JSON.stringify(b);
// What a film's design says, as the plan snapshot records it (`design`).
export const designRecord = (p: Pick<Film, FilmEditable>): Record<FilmEditable, unknown> =>
  Object.fromEntries(FILM_EDITABLE.map(k => [k, p[k] ?? null])) as Record<FilmEditable, unknown>;
// A design field changed on the page since the last plan said it. A snapshot with no record can't tell, so the plan applies.
export const designHis = (
  snap: { design?: Record<string, unknown> } | null | undefined,
  p: Pick<Film, FilmEditable>,
  k: FilmEditable,
): boolean => !!(snap && snap.design && k in snap.design && !sameDesign(p[k], snap.design[k]));

// Pictures that were drawn at the film's current frame shape.
export const picturesMade = (p: Pick<Film, "shots" | "locations">): number =>
  (p.shots || []).filter(s => s.frame && s.frame.file).length +
  (p.locations || []).filter(l => l.still && l.still.file).length;

// What a plan's format does to a film: "none" (nothing to change), "apply", "pictures" (kept, because the pictures already
// made have the film's current shape) or "edited" (kept, because it was changed in the app since the last plan).
export function formatChange(p: Film, plan: { format?: string }): "none" | "apply" | "pictures" | "edited" {
  if (!plan.format || !FORMATS[plan.format] || plan.format === p.format) return "none";
  if (picturesMade(p)) return "pictures";
  const was = p.planSnapshot && p.planSnapshot.format;
  return was !== undefined && was !== p.format ? "edited" : "apply";
}
