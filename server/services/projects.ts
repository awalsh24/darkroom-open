// Project storage. Each film's state (shots, prompts, frames, clips) and its spend live in the database
// (server/store/; it was projects/<id>/project.json before). One folder per film holds its files:
//   projects/<id>/plan.json      shot list + prompts written by Claude (optional)
//   projects/<id>/assets/...     every image, clip and reference, never overwritten
//   projects/<id>/logs/...       one file per model call
//   projects/<id>/exports/...    folders ready to drag into CapCut
//
// Field ownership keeps the browser and the server from overwriting each other:
//   - The server owns everything that points at files (frames, clips, location stills and refs,
//     character sheet, song, style reference) and the spend ledger. It changes them only through
//     the API routes, never from a page save.
//   - The page owns text and choices (script, shot list, prompts, notes, start-from settings, UI).
import type {
  Character,
  Clip,
  Film,
  Frame,
  ItemId,
  Kind,
  Location,
  Picture,
  Plant,
  Prop,
  RefFile,
  SheetRef,
  Shot,
  Routes,
  Version,
  View,
} from "../../shared/types.js";
import type { ProviderJson } from "../lib/types.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PATHS, MOCK, FAL } from "../config.js";
import {
  routeNeedsLastFrame,
  routeNeedsMiddleFrames,
  routeProblems,
  isMidKind,
  midIndexOf,
  MAX_MID_FRAMES,
} from "../../shared/clips.js";
import { ensureDir, slug } from "../lib/fsx.js";
import {
  addSpendLine,
  filmExists,
  listFilmRows,
  readFilmDoc,
  saveFilmDoc,
  type FilmListing,
  type SpendLine,
} from "../store/films.js";
import { inTransaction } from "../store/db.js";
import { insertGeneration } from "../store/records.js";
import { saveWith, takeRecords } from "./save-with.js";
import { notePromptEdits } from "./records.js";
import { HttpError } from "../lib/http.js";
import { DEFAULT_FORMAT, formatOf } from "../../shared/format.js";
import { SHOT_DESIGN_FIELDS, FILM_EDITABLE, designRecord, picturesMade, sameDesign } from "../../shared/plan-fields.js";
import { charById, blankChar, castOf, nameOf, MAIN } from "../../shared/cast.js";
import { isStyleFrameGroup, type Styled } from "../../shared/frames.js";
import { cleanSheetRefs, filmPictures, pageMayAttach, sheetRefParts } from "../../shared/attach.js";
import { migrateUi, stepIndex, STEPS_VERSION } from "../../shared/steps.js";
import { imageSize } from "../lib/media.js";
import { ensureLocal, fileAssetLater } from "./assets.js";

export const projectDir = (id: string) => path.join(PATHS.projects, slug(id));
export const assetsDir = (id: string) => path.join(projectDir(id), "assets");
export const assetPath = (id: string, rel: string) => {
  const base = assetsDir(id),
    p = path.resolve(base, rel || "");
  if (!p.startsWith(base + path.sep)) throw new HttpError(400, "Bad asset path.");
  return p;
};
export const assetUrl = (id: string, rel: string) => (rel ? `/projects/${slug(id)}/assets/${rel}` : null);

export const emptyFrame = () => ({
  file: null,
  status: "empty",
  gen: 0,
  versions: [],
  lastChange: "",
  promptUsed: null,
  linked: null,
  error: null,
  rev: 0,
  matted: null,
});
export const emptyClip = () => ({
  file: null,
  status: "empty",
  takes: [],
  lastChange: "",
  error: null,
  suggestion: "",
  advice: "",
  notice: "",
  rev: 0,
  pending: null,
});

export function newProject(title: string) {
  const now = new Date().toISOString();
  return {
    id: slug(title),
    title,
    createdAt: now,
    updatedAt: now,
    script: "",
    format: DEFAULT_FORMAT,
    hasSource: false,
    style: "",
    motionStyle: "",
    sound: "",
    styleRef: null,
    budget: 15,
    planVersion: null,
    revision: 0,
    song: null,
    character: { name: "", desc: "", sheet: null, versions: [], locked: false, anchors: [], views: [] },
    cast: [],
    locations: [],
    shots: [],
    props: [],
    approvals: { beats: false, settings: false, keyframes: false },
    ui: { step: 0, max: 0, bibleOpen: false, stepsV: STEPS_VERSION },
    spent: 0,
  };
}

// Fill in anything older files lack, so every reader can rely on the shape.
export function normalize(raw: ProviderJson): Film {
  const p = raw;
  p.character = {
    name: "",
    desc: "",
    sheet: null,
    locked: false,
    anchors: [],
    views: [],
    sheetPrompt: "",
    ...(p.character || {}),
  };
  p.character.versions = sheetVersions(p.character);
  p.character.views = normViews(p.character.views);
  // Everyone besides the lead, each with their own sheet (shared/cast.js). Ids are unique and never "main".
  const ids = new Set<string>([MAIN]);
  p.cast = (p.cast || [])
    .filter((c: Character) => c && c.id && !ids.has(String(c.id)) && ids.add(String(c.id)))
    .map((c: Character) => ({
      ...blankChar(),
      ...c,
      id: String(c.id),
      views: normViews(c.views),
      anchors: c.anchors || [],
      versions: sheetVersions(c),
    }));
  p.locations = (p.locations || []).map((l: ProviderJson) => ({
    id: l.id,
    name: l.name || l.id,
    desc: l.desc || "",
    prompt: l.prompt || "",
    touchUp: !!l.touchUp,
    promptAt: l.promptAt || null,
    still: framed(l.still),
    refs: normViews(l.refs),
    map: normMap(l.map),
    set: l.set || null,
    anchor: !!l.anchor,
    ...(l.styleFrame ? { styleFrame: true } : {}), // a style frame (December, playbook 4.6/12)
    // Style frame only: which real location, characters and props this reference picture attaches (December v2).
    ...(l.loc !== undefined ? { loc: l.loc || null } : {}),
    ...(l.chars !== undefined ? { chars: Array.isArray(l.chars) ? l.chars.map(String) : [] } : {}),
    ...(l.noChar ? { noChar: true } : {}),
    ...(l.props !== undefined ? { props: Array.isArray(l.props) ? l.props.map(String) : [] } : {}),
    ...(l.sheetRefs !== undefined ? { sheetRefs: cleanSheetRefs(l.sheetRefs) } : {}), // what draws it
    ...(l.ambience !== undefined ? { ambience: l.ambience } : {}), // room tone / background bed
    ...(l.sceneAmbience !== undefined ? { sceneAmbience: l.sceneAmbience } : {}), // override, keyed by shot.scene
    ...pick(l, STYLE_FIELDS),
  }));
  p.shots = (p.shots || []).map((s: ProviderJson) => ({
    label: "",
    vo: "",
    action: "",
    cam: "",
    tier: "standard",
    dur: 4,
    loc: p.locations.find((l: Location) => !l.anchor && !isStyleFrameGroup(p, l))?.id || "",
    prompt: "",
    motion: "",
    base: null,
    zoom: null,
    zoomNote: "",
    endFrame: "none",
    endPrompt: "",
    camLocked: false,
    camera: null,
    mapCam: null,
    mapSubj: null,
    locUse: "layout",
    contRef: "none",
    insert: false,
    noChar: false,
    look: "",
    ends: "",
    ...s,
    props: Array.isArray(s.props) ? s.props.map(String) : [],
    chars: Array.isArray(s.chars) ? s.chars.map(String) : [],
    endChars: Array.isArray(s.endChars) ? s.endChars.map(String) : [],
    // "reveal" tier's reference pictures; plain tokens, no file object to normalize unlike refs below.
    clipRefs: Array.isArray(s.clipRefs) ? s.clipRefs.map(String) : [],
    refs: Array.isArray(s.refs)
      ? s.refs.filter((r: RefFile) => r && r.file).map((r: RefFile) => ({ file: r.file, caption: r.caption || "" }))
      : [],
    frame: framed(s.frame),
    clip: { ...emptyClip(), ...(s.clip || {}) },
    end: endOf(s),
    mid: (Array.isArray(s.mid) ? s.mid : []).slice(0, MAX_MID_FRAMES).map((f: ProviderJson) => framed(f)),
    // "Act it out": file-backed like frame/clip/end, set only through its own route (routes.ts), never
    // trusted from a page save (mergeFromPage, below).
    reference: s.reference || null,
  }));
  for (const s of p.shots) {
    delete s.endImage;
    delete s.endImageHistory;
  }
  // One-time migration: "endFrame: next" named the shot right after this one by its position in the array,
  // resolved fresh every time it was used - so deleting or reordering a DIFFERENT shot silently changed which
  // shot's picture this clip landed on. Pin it to the shot it actually meant, by id, in the same "shot:<id>" syntax
  // a frame's own base already uses to point at another shot (shared/frames.ts refOf).
  p.shots.forEach((s: ProviderJson, i: number) => {
    const link = p.shots[i + 1] ? `shot:${p.shots[i + 1].id}` : "none";
    if (s.endFrame === "next") s.endFrame = link;
    // endSource (web/js/steps/animate.tsx) is only ever a remembered choice restored onto endFrame later, but it
    // carries the same old "next" string, so it needs the same fix or switching modes could resurrect it.
    if (s.endSource === "next") s.endSource = link;
  });
  // An image with no record of its prompt (made before that was tracked) is assumed to match the current prompt,
  // so editing the prompt afterwards still offers "Update image".
  for (const [item, f] of [
    ...p.locations.map((l: Location) => [l, l.still]),
    ...p.shots.map((s: ProviderJson) => [s, s.frame]),
  ])
    if (f.file && f.promptUsed == null) f.promptUsed = item.prompt || "";
  // Props: recurring objects (a weapon, a bag) with their own reference sheet, sent with the shots that list them.
  p.props = (p.props || [])
    .filter((x: ProviderJson) => x && x.id)
    .map((x: ProviderJson) => ({
      id: String(x.id),
      name: x.name || x.id,
      desc: x.desc || "",
      sheetPrompt: x.sheetPrompt || "",
      sheet: x.sheet || null,
      versions: sheetVersions(x),
      locked: !!x.locked,
      ...(x.sheetRefs !== undefined ? { sheetRefs: cleanSheetRefs(x.sheetRefs) } : {}), // as a character sheet's
      ...pick(x, STYLE_FIELDS), // its own style, from its prompt box
      ...pick(x, SHEET_REVIEW_FIELDS),
    }));
  p.approvals = { beats: false, settings: false, keyframes: false, ...(p.approvals || {}) };
  p.ui = migrateUi({ step: 0, max: 0, bibleOpen: false, ...(p.ui || {}) });
  p.spent = Number(p.spent || 0);
  p.revision = Number(p.revision) || 0;
  p.format = formatOf(p);
  return p;
}

// A shot's own last frame, a full frame like the first. Older files kept only endImage + endImageHistory: those become
// s.end, approved if the clip that used it was already approved (that take was accepted), else waiting for review.
function endOf(s: ProviderJson) {
  if (s.end) return framed(s.end);
  const f = { ...emptyFrame(), history: (s.endImageHistory || []).filter((x: string) => x && x !== s.endImage) };
  if (s.endImage)
    Object.assign(f, {
      file: s.endImage,
      gen: 1,
      status: s.clip && s.clip.status === "approved" ? "approved" : "review",
      promptUsed: s.endPrompt || "",
      lastChange: "Last frame",
    });
  return framed(f);
}

// A shot's middle frames: file-backed like any picture, so the page save never trusts it for them. The page
// may only move chainLinked and at (its own small "add middle frame" route is the one trusted way to grow the list).
function mergeMid(old: Frame[] | undefined, incoming: unknown): Frame[] {
  const base = old || [];
  const inc = Array.isArray(incoming) ? incoming : [];
  return base.map((f, i) => {
    const sent = inc[i] as ProviderJson | undefined;
    if (!sent || typeof sent !== "object") return f;
    return {
      ...f,
      ...(sent.at !== undefined ? { at: sent.at } : {}),
      ...(sent.chainLinked !== undefined ? { chainLinked: !!sent.chainLinked } : {}),
    };
  });
}

// A picture with every version it ever had. Older films kept a bare list of older files ("history") and
// the current file apart from it: those become versions, oldest first, with the current picture last.
function framed(raw: ProviderJson): Frame {
  const f = { ...emptyFrame(), ...(raw || {}) };
  if (!Array.isArray(f.versions) || raw?.history) {
    const older: string[] = [...new Set<string>((f.history || []).filter(Boolean))];
    const versions: Version[] = older.map(file => ({ file, how: "Earlier" }));
    if (f.file && !older.includes(f.file))
      versions.push({ file: f.file, how: "Earlier", prompt: f.promptUsed ?? null });
    f.versions = versions;
  }
  delete f.history;
  return f;
}

// A sheet's versions. In older films a new sheet replaced the old one in the film, though the file stayed on disk:
// loadProject finds those (sheetsOnDisk) before this runs, so here only the sheet in use needs adding.
function sheetVersions(c: ProviderJson): Version[] {
  const versions: Version[] = Array.isArray(c.versions) ? c.versions : [];
  return c.sheet && !versions.some(v => v.file === c.sheet)
    ? [...versions, { file: c.sheet, how: "Earlier" }]
    : versions;
}

// Every sheet file a character or prop ever had, oldest first. Files are named by saveAsset as
// "<character|character-<id>|prop-<id>>_<14-digit stamp>.<ext>" in refs/; a view ("...-view_") doesn't match.
function sheetsOnDisk(files: string[], base: string): Version[] {
  const re = new RegExp(`^${base}_\\d{14}\\.[a-z0-9]+$`);
  return files
    .filter(f => re.test(f))
    .sort()
    .map(f => ({ file: `refs/${f}`, how: "Earlier" }));
}

// Older films: give each character and prop without versions the sheets it had on disk.
function recoverSheets(id: string, raw: ProviderJson) {
  const dir = path.join(assetsDir(id), "refs");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const fill = (x: ProviderJson, base: string) => {
    if (x && !Array.isArray(x.versions)) x.versions = sheetsOnDisk(files, base);
  };
  fill(raw.character, "character");
  for (const c of raw.cast || []) if (c && c.id) fill(c, slug(`character_${c.id}`, 50));
  for (const x of raw.props || []) if (x && x.id) fill(x, slug(`prop_${x.id}`, 50));
}

// A set map: landmarks with a name and a position on a 0..100 floor plan.
const clamp = (n: number) => Math.max(0, Math.min(100, Number(n) || 0));
function normMap(m: ProviderJson) {
  const landmarks = ((m && m.landmarks) || [])
    .filter((x: ProviderJson) => x && x.id)
    .map((x: ProviderJson) => ({ id: String(x.id), name: String(x.name || ""), x: clamp(x.x), y: clamp(x.y) }));
  return { landmarks };
}

// ---------- read / write, one writer at a time per project ----------
const locks = new Map<string, Promise<unknown>>();
async function locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) || Promise.resolve();
  let release = () => {};
  const next = new Promise<void>(r => (release = r));
  locks.set(
    id,
    prev.then(() => next),
  );
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export const listProjects = (): Promise<FilmListing[]> => listFilmRows();

export async function loadProject(id: string): Promise<Film> {
  const p = await readFilmDoc(id);
  if (!p) throw new HttpError(404, `No project called "${id}".`);
  recoverSheets(id, p);
  return normalize(p);
}

// Spend lines added to a film while it's being changed (addSpend), saved with the film in the same transaction.
const unsavedSpend = new WeakMap<Film, SpendLine[]>();

// basedOn: the film as read, when `p` is a new document built from it (a page save), so a save from an older read is
// refused instead of overwriting a newer one. The film and its new spend lines are saved together, or neither is.
// touch: false for a save that isn't an edit (a background stats refresh) — updatedAt stays what it was.
async function write(p: Film, basedOn: Film = p, touch = true): Promise<Film> {
  if (touch) p.updatedAt = new Date().toISOString();
  const spend = unsavedSpend.get(p) || [];
  const records = takeRecords(p);
  await inTransaction(async () => {
    await saveFilmDoc(p as unknown as Parameters<typeof saveFilmDoc>[0], basedOn);
    for (const line of spend) await addSpendLine(p.id, line);
    for (const record of records) await record();
  });
  unsavedSpend.delete(p);
  return p;
}

// No title: "Untitled film", "Untitled film 2", ... so a new film is one click; it's named on the Idea step.
export async function createProject(title = "", { carryFrom = null }: { carryFrom?: string | null } = {}) {
  if (!(title || "").trim()) {
    title = "Untitled film";
    for (let n = 2; await filmExists(slug(title)); n++) title = `Untitled film ${n}`;
  }
  const p: Film = normalize(newProject(title.trim()));
  if (await filmExists(p.id)) throw new HttpError(409, `A project called "${p.title}" already exists.`);
  ensureDir(assetsDir(p.id));
  if (carryFrom) {
    const src = await loadProject(carryFrom);
    await ensureLocal(src.id, lookFiles(src));
    carryOver(p, src);
  }
  return write(normalize(p));
}

// The files carryOver copies, fetched back to this Mac first if the cache let them go.
const lookFiles = (src: Film) => [src.styleRef, src.character.sheet, ...(src.character.views || []).map(v => v.file)];

// A film that takes its look from a chosen film (a sequel, a series): the style bible and style reference, the character
// (description, sheet, extra views). The files are copied, so each film stands alone. New films start blank.
export function carryOver(p: Film, src: Film) {
  const copy = (rel: string | null): string | null => {
    if (!rel) return null;
    const from = assetPath(src.id, rel);
    if (!fs.existsSync(from)) return null;
    const to = assetPath(p.id, rel);
    ensureDir(path.dirname(to));
    fs.copyFileSync(from, to);
    fileAssetLater(p.id, rel);
    return rel;
  };
  p.style = src.style;
  p.motionStyle = src.motionStyle || "";
  p.sound = src.sound || "";
  p.budget = src.budget; // the frame format stays the new-film default (vertical)
  p.styleRef = copy(src.styleRef);
  const c = src.character;
  p.character = {
    ...p.character,
    name: c.name,
    desc: c.desc,
    anchors: c.anchors || [],
    fromImage: c.fromImage,
    sheet: copy(c.sheet),
    versions: [],
    views: (c.views || []).flatMap(v => {
      const file = copy(v.file);
      return file ? [{ ...v, file }] : [];
    }),
  };
  p.character.locked = !!(c.locked && p.character.sheet);
  if (p.character.locked) p.ui.max = stepIndex("locations");
  p.carriedFrom = src.id;
}

// A film can take another's look only while it has none of its own, so copying can't overwrite work.
export const canCopyLook = (p: Film) =>
  !(p.style || "").trim() && !p.character.sheet && !(p.cast || []).some(c => c.sheet) && !picturesMade(p);

export async function copyLookFrom(id: string, from: string) {
  const src = await loadProject(from); // read before taking this film's lock
  await ensureLocal(src.id, lookFiles(src));
  return mutate(id, (p: Film) => {
    if (!canCopyLook(p))
      throw new HttpError(409, "This film already has its own look or pictures, so nothing was copied.");
    carryOver(p, src);
  });
}

// "Start without them": drop the carried-over character and look, back to a blank film.
export function dropCarried(id: string) {
  return mutate(id, (p: Film) => {
    p.style = "";
    p.styleRef = null;
    p.carriedFrom = null;
    p.character = blankChar();
    p.ui.max = Math.min(p.ui.max, stepIndex("characters"));
  });
}

// Server-side change: fn(project) mutates in place. Returns the saved project.
// touch: false for a save that isn't an edit (a background stats refresh) — updatedAt stays what it was.
export function mutate(id: string, fn: (p: Film) => void | Promise<void>, opts?: { touch?: boolean }): Promise<Film>;
export function mutate<T>(id: string, fn: (p: Film) => T | Promise<T>, opts?: { touch?: boolean }): Promise<T>;
export function mutate<T>(id: string, fn: (p: Film) => T | Promise<T>, opts: { touch?: boolean } = {}) {
  return locked(id, async () => {
    const p = await loadProject(id);
    const r = await fn(p);
    syncLinkedFrames(p);
    await write(p, p, opts.touch ?? true);
    return r === undefined ? p : r;
  });
}

// Page save: take the page's text and choices, keep the server's file-backed fields.
// A page that loaded an older plan would write its old shots over the new plan: refuse by comparing planVersion
// directly (not `&&`-guarded on both sides being set — the first Load a film ever gets moves planVersion from null
// to a real id, and a tab open since before that Load still has it null, so an `&&` on both sides never catches it).
export const stalePlan = (cur: Film, incoming: ProviderJson) =>
  (incoming.planVersion ?? null) !== (cur.planVersion ?? null);
// The general case: refuse any save whose base revision isn't the film's current one, whatever moved it on (a plan
// Load, a second tab, the phone) — the same protection as stalePlan, but for any page-text conflict, not only a plan.
// revision is bumped only here and by a plan Load (bumpRevision), never by the many unrelated server-owned writes
// (a clip rendering, a frame approval, spend...) a tab's own other requests cause while an edit is mid-flight: those
// touch fields a page save never carries anyway (SHOT_FIELDS keeps frame/clip/end/reference from `old`, never the
// page), so they must never be able to make an otherwise-current tab look stale. Never trusted from the page either
// way (SERVER_FIELDS).
export const staleBase = (cur: Film, incoming: ProviderJson) => (incoming.revision ?? null) !== (cur.revision ?? null);
export function bumpRevision(p: Film) {
  p.revision = (p.revision || 0) + 1;
}

export function saveFromPage(id: string, incoming: ProviderJson) {
  return locked(id, async () => {
    const cur = await loadProject(id);
    if (stalePlan(cur, incoming))
      throw new HttpError(
        409,
        "Claude updated this film's plan. Refresh this page (Cmd+R) to load it; your last change was not saved.",
      );
    if (staleBase(cur, incoming))
      throw new HttpError(
        409,
        "This film changed in another tab. Refresh this page (Cmd+R); your last change was not saved.",
      );
    const next = normalize(mergeFromPage(cur, incoming));
    markEditedFields(next, cur);
    notePromptEdits(next, cur, "human");
    bumpRevision(next);
    return write(next, cur);
  });
}

// A real edit event (checkHisShots/checkHisSettings read it, not a diff against the plan snapshot): stamped only
// when this save actually changes a field relative to the server's own last-known value, so a stale/reverted save
// (refused above before it ever gets here) can never be mistaken for a person typing something.
function markEditedFields(next: Film, cur: Film) {
  const now = new Date().toISOString();
  for (const s of next.shots) {
    const old = cur.shots.find(o => String(o.id) === String(s.id));
    if (!old) continue;
    for (const f of ["prompt", "motion", "endPrompt"] as const)
      if ((s[f] || "") !== (old[f] || "")) s.editedAt = { ...s.editedAt, [f]: now };
  }
  for (const l of next.locations) {
    const old = cur.locations.find(o => o.id === l.id);
    if (old && (l.prompt || "") !== (old.prompt || "")) l.editedAt = { ...l.editedAt, prompt: now };
  }
}

// The film after a page save: the page's text and choices over the server's files and plan fields. Writes nothing.
export function mergeFromPage(cur: Film, incoming: ProviderJson): Film {
  const next: ProviderJson = normalize({ ...cur, ...pick(incoming, PAGE_FIELDS) });
  const known = filmPictures(cur);
  next.character = {
    ...cur.character,
    ...pick(incoming.character || {}, ["name", "desc", "locked", "anchors", "sheetPrompt", ...STYLE_FIELDS]),
    ...pageSheetRefs(known, cur.character, incoming.character),
  };
  // Views are the server's (their routes add, fill and remove them); the page writes their names and prompts.
  next.character.views = pageViews(cur.character.views, (incoming.character || {}).views);
  // The rest of the cast, the same split: the page owns names, descriptions and locks; sheets and views are files.
  next.cast = (incoming.cast || cur.cast || []).map((x: ProviderJson) => {
    const old = (cur.cast || []).find(o => o.id === x.id) || blankChar();
    return {
      ...old,
      ...pick(x, ["id", "name", "desc", "locked", "anchors", "sheetPrompt", ...STYLE_FIELDS]),
      ...pageSheetRefs(known, old, x),
      views: pageViews(old.views, x.views),
    };
  });
  next.locations = (incoming.locations || cur.locations).map((l: ProviderJson) => {
    const old = cur.locations.find(o => o.id === l.id);
    const refs = old ? pageViews(old.refs, l.refs) : [];
    return {
      ...(old && old.sheetRefs !== undefined ? { sheetRefs: old.sheetRefs } : {}),
      // No page component edits these yet: keep the server's own value unless the page actually sent one.
      ...(old && old.ambience !== undefined ? { ambience: old.ambience } : {}),
      ...(old && old.sceneAmbience !== undefined ? { sceneAmbience: old.sceneAmbience } : {}),
      ...pick(l, ["id", "name", "desc", "prompt", "promptAt", "map", "ambience", "sceneAmbience", ...STYLE_FIELDS]),
      ...pageSheetRefs(known, old, l),
      still: old ? old.still : emptyFrame(),
      refs,
      set: l.set !== undefined ? l.set || null : old ? old.set : null, // "angle of", set on the page or by a plan
      anchor: old ? old.anchor : !!l.anchor,
      // The style frame, and which real location/characters/props it attaches (December v2, playbook 4.6/12): a
      // plan sets these, the page has no control for them, so an ordinary autosave just carries the existing
      // value through rather than silently dropping it.
      styleFrame: old ? old.styleFrame : !!l.styleFrame,
      loc: old ? old.loc : l.loc || null,
      chars: old ? old.chars : l.chars || [],
      noChar: old ? old.noChar : !!l.noChar,
      props: old ? old.props : l.props || [],
      touchUp: old ? old.touchUp : !!l.touchUp,
      editedAt: old?.editedAt, // server-owned (markEditedFields), never the page's say
    }; // a setting added on the page (+) brings its set
  });
  next.shots = (incoming.shots || cur.shots).map((s: Shot) => {
    const old = cur.shots.find(o => o.id === s.id);
    return {
      ...pick(s, SHOT_FIELDS),
      frame: old ? old.frame : emptyFrame(),
      clip: old ? old.clip : emptyClip(),
      end: old ? old.end : emptyFrame(),
      mid: mergeMid(old?.mid, s.mid),
      reference: old ? old.reference : null, // file-backed: the page never sets this
      editedAt: old?.editedAt, // server-owned (markEditedFields), never the page's say
    };
  });
  // Props: the page owns the list, names and descriptions; the sheet is a file, so it stays the server's. Its attach
  // list follows the same rule as a character sheet's.
  next.props = (incoming.props || cur.props || []).map((x: ProviderJson) => {
    const old = (cur.props || []).find(o => o.id === x.id);
    return {
      ...(old && old.sheetRefs !== undefined ? { sheetRefs: old.sheetRefs } : {}),
      ...pick(x, ["id", "name", "desc", "locked", "sheetPrompt", ...STYLE_FIELDS]),
      ...pageSheetRefs(known, old, x),
      sheet: old ? old.sheet : null,
      versions: old ? old.versions : [],
      ...(old ? pick(old, SHEET_REVIEW_FIELDS) : {}), // the server's: set by its routes, never the page
    };
  });
  for (const k of SERVER_FIELDS) next[k] = (cur as ProviderJson)[k];
  Object.assign(next, pageDesign(cur, incoming, next.shots));
  checkSheetStyles(next);
  // A snapshot from before the page could change a design field (the Look's, then plants on Story): what the
  // film has now is what the plans said, so record it before his first change, and a later plan can tell his change apart.
  const recorded = cur.planSnapshot && cur.planSnapshot.design,
    unrecorded = FILM_EDITABLE.filter(k => !(recorded && k in recorded));
  if (cur.planSnapshot && unrecorded.length) {
    const now = designRecord(cur);
    next.planSnapshot = {
      ...cur.planSnapshot,
      design: { ...recorded, ...Object.fromEntries(unrecorded.map(k => [k, now[k]])) },
    };
  }
  // Settings and frames deleted on the page (the ✕ on a card) stay deleted: a later plan never brings them back.
  const gone = (was: { id: ItemId }[], now: { id: ItemId }[]) =>
    was.filter(x => !now.some(y => String(y.id) === String(x.id))).map(x => String(x.id));
  const was = cur.removed || {};
  next.removed = {
    locations: [...new Set([...(was.locations || []), ...gone(cur.locations, next.locations)])],
    shots: [...new Set([...(was.shots || []), ...gone(cur.shots, next.shots)])],
  };
  if (next.song && incoming.song && incoming.song.bpm)
    next.song = { ...next.song, bpm: Number(incoming.song.bpm) || next.song.bpm };
  syncLinkedFrames(next);
  return next;
}
// A sheet's attach list from the page: characters and locations by id, and pictures the film already has or
// that were attached before (an upload). Left alone when the page doesn't send one.
function pageSheetRefs(
  known: Set<string>,
  old: { sheetRefs?: SheetRef[] } | undefined,
  page: ProviderJson,
): { sheetRefs?: SheetRef[] } {
  if (!page || page.sheetRefs === undefined) return {};
  const before = new Set((old?.sheetRefs || []).map(r => sheetRefParts(r).id));
  return {
    sheetRefs: cleanSheetRefs(page.sheetRefs).filter(r => before.has(sheetRefParts(r).id) || pageMayAttach(known, r)),
  };
}
// The film's design from the Look: the clip avoid list, named shot styles and the model per tier. Only what the
// page changed is checked, so an older film's design never blocks a save; a blank one is cleared.
function pageDesign(cur: Film, incoming: ProviderJson, shots: Shot[]): Partial<Film> {
  const out: ProviderJson = {};
  for (const k of FILM_EDITABLE) {
    const v = incoming[k];
    if (v === undefined || sameDesign(v, cur[k])) continue;
    out[k] = sameDesign(v, null) ? undefined : v;
  }
  if ("negative" in out && out.negative !== undefined && typeof out.negative !== "string")
    throw new HttpError(400, "The avoid list must be text.");
  if ("models" in out) checkPageModels(cur, out.models, shots);
  if ("styles" in out) checkPageStyles(cur, out.styles || {}, shots);
  if (out.plants) out.plants = pagePlants(out.plants);
  return out;
}
// Plants from Story: each is what's planted, the shot that plants it and the later shot that pays it off. One still
// being written can have no shot yet; the plan check names those gaps.
function pagePlants(plants: unknown): Plant[] {
  const bad = () => new HttpError(400, "Plants must be a list, each with its words and shots.");
  if (!Array.isArray(plants)) throw bad();
  const isId = (v: unknown): v is ItemId => typeof v === "number" || (typeof v === "string" && v !== "");
  return plants.map((x: unknown) => {
    if (!x || typeof x !== "object" || Array.isArray(x)) throw bad();
    const { what, shot, paidBy } = x as ProviderJson;
    if (what !== undefined && typeof what !== "string") throw bad();
    return { what: what || "", ...(isId(shot) ? { shot } : {}), ...(isId(paidBy) ? { paidBy } : {}) };
  });
}
// Only the tiers the page changed: a model an older film already routes to never blocks saving another tier.
function checkPageModels(cur: Film, models: unknown, shots: Shot[]) {
  const was: ProviderJson = cur.models || {};
  const changed =
    models && typeof models === "object" && !Array.isArray(models)
      ? Object.fromEntries(Object.entries(models).filter(([tier, key]) => was[tier] !== key))
      : models;
  const bad = routeProblems(changed, Object.keys(FAL.models));
  if (bad.length) throw new HttpError(400, `Models: ${bad.join("; ")}.`);
  for (const [tier, key] of Object.entries<string>((changed || {}) as ProviderJson)) {
    const m = FAL.models[key];
    if (!m.endParam && routeNeedsLastFrame(tier as keyof Routes, shots))
      throw new HttpError(400, `${m.label} can't take a last frame, and ${tier} shots land on one.`);
    if (!m.middleParam && routeNeedsMiddleFrames(tier as keyof Routes, shots))
      throw new HttpError(400, `${m.label} can't take middle frames, and ${tier} shots carry some.`);
  }
}
function checkPageStyles(cur: Film, styles: ProviderJson, shots: Shot[]) {
  if (typeof styles !== "object" || Array.isArray(styles)) throw new HttpError(400, "Styles must be named.");
  // Only the styles the page changed: an older film's style never blocks a save.
  const was: ProviderJson = cur.styles || {};
  for (const [name, st] of Object.entries<ProviderJson>(styles)) {
    if (name in was && JSON.stringify(st) === JSON.stringify(was[name])) continue;
    const text = (x: unknown) => x === undefined || typeof x === "string";
    if (!name.trim() || !st || typeof st !== "object" || !text(st.image) || !text(st.motion))
      throw new HttpError(400, `Style "${name}" must be a name with picture and clip text.`);
  }
  // A style a shot uses can't go: the shot would quietly fall back to the style bible.
  for (const name of Object.keys(cur.styles || {})) {
    const using = shots.filter(s => s.style === name);
    if (!(name in styles) && using.length)
      throw new HttpError(400, `Style "${name}" is used by shot ${using.map(s => s.id).join(", ")}, so it stays.`);
  }
}
// A sheet's style from its prompt box: its own text, or a style the film has. Deleting a style one uses is
// refused, as for a shot, so the sheet never quietly falls back to the style bible.
const STYLE_FIELDS = ["style", "ownStyle"];

// Views with an id each. An older one is named by its file, so its id is the same on every load.
function normViews(list: unknown): View[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  return list.flatMap((v: ProviderJson): View[] => {
    if (!v || typeof v !== "object") return [];
    const file = typeof v.file === "string" && v.file ? v.file : null;
    const id =
      typeof v.id === "string" && v.id
        ? v.id
        : file
          ? `v-${crypto.createHash("sha1").update(file).digest("hex").slice(0, 10)}`
          : "";
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [{ ...v, id, file, versions: Array.isArray(v.versions) ? v.versions : [] }];
  });
}
// A page save: each view keeps its picture and versions; only its name and prompt come from the page.
function pageViews(old: View[] | undefined, page: unknown): View[] {
  const mine = Array.isArray(page) ? page : [];
  return (old || []).map(v => {
    const x = mine.find((y: ProviderJson) => y && y.id === v.id);
    if (!x) return v;
    return {
      ...v,
      ...(typeof x.caption === "string" ? { caption: x.caption } : {}),
      ...(typeof x.prompt === "string" ? { prompt: x.prompt } : {}),
    };
  });
}
// A sheet's review and making, kept by the server's routes: the page never writes them.
const SHEET_REVIEW_FIELDS = ["rejected", "rejectReason", "sheetError", "refsUsed"];
function checkSheetStyles(next: Film) {
  const sheets: { name: string; x: Styled }[] = [
    ...castOf(next).map(c => ({ name: `${nameOf(c)}'s sheet`, x: c })),
    ...(next.props || []).map(x => ({ name: `the ${x.name} sheet`, x })),
    ...(next.locations || []).map(l => ({ name: `the ${l.name} picture`, x: l })),
  ];
  const text = (v: unknown) => v == null || typeof v === "string";
  for (const { name, x } of sheets) {
    if (!text(x.style) || !text(x.ownStyle)) throw new HttpError(400, `The style of ${name} must be text.`);
    if (x.style && !(next.styles && x.style in next.styles))
      throw new HttpError(400, `Style "${x.style}" is used by ${name}, so it stays.`);
  }
}
const PAGE_FIELDS = [
  "title",
  "script",
  "format",
  "style",
  "styleLimits",
  "motionStyle",
  "sound",
  "budget",
  "approvals",
  "ui",
  "exportOptions",
  "captions",
];
const SERVER_FIELDS = [
  "id",
  "createdAt",
  "carriedFrom",
  "hasSource",
  "sourceFile",
  "styleRef",
  "song",
  "spent",
  "planVersion",
  "revision",
  "migratedFrom",
  "lastExport",
  "final",
  "posts",
  "fromIdea",
  "planSnapshot",
  "recentlyDeleted",
];
const SHOT_FIELDS = [
  "id",
  "label",
  "touchUp",
  "vo",
  "action",
  "cam",
  "tier",
  "dur",
  "loc",
  "prompt",
  "motion",
  "promptAt",
  "author",
  "base",
  "zoom",
  "zoomNote",
  "endFrame",
  "endSource",
  "lastTier",
  "endPrompt",
  "camLocked",
  "camera",
  "reuse",
  "reuseWhy",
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
  ...SHOT_DESIGN_FIELDS,
];
const pick = (o: ProviderJson, keys: string[]) =>
  Object.fromEntries(keys.filter(k => o && o[k] !== undefined).map(k => [k, o[k]]));

// ---------- frame helpers shared by the image and video services ----------
export function findTarget(p: Film, kind: "sheet", itemId: ItemId): { item: Character; frame: null; kind: "sheet" };
export function findTarget(p: Film, kind: "prop", itemId: ItemId): { item: Prop; frame: null; kind: "prop" };
export function findTarget(p: Film, kind: Kind, itemId: ItemId): { item: Picture; frame: Frame; kind: Kind };
export function findTarget(p: Film, kind: Kind | "sheet" | "prop", itemId: ItemId): unknown {
  if (kind === "prop") {
    const x = (p.props || []).find(y => y.id === String(itemId));
    if (!x) throw new HttpError(404, "No such prop.");
    return { item: x, frame: null, kind };
  }
  if (kind === "sheet") {
    const c = charById(p, String(itemId));
    if (!c) throw new HttpError(404, "No such character.");
    return { item: c, frame: null, kind };
  }
  if (kind === "loc") {
    const l = p.locations.find(x => x.id === itemId);
    if (!l) throw new HttpError(404, "No such location.");
    return { item: l, frame: l.still, kind };
  }
  const s = p.shots.find(x => String(x.id) === String(itemId));
  if (!s) throw new HttpError(404, "No such shot.");
  if (kind === "end") return { item: s, frame: s.end, kind: "end" }; // the shot's own last frame
  if (isMidKind(kind)) {
    const frame = s.mid[midIndexOf(kind)];
    if (!frame) throw new HttpError(404, "No such middle frame.");
    return { item: s, frame, kind };
  }
  return { item: s, frame: s.frame, kind: "kf" };
}

// Insert a new, empty middle frame at `at` in the chain: the one trusted way to grow shot.mid, since the
// page save never writes its file-backed content (mergeMid above). Switches the shot to the only model that can
// take middle frames today — like "+ Last frame" already switches endFrame, not a plan-only field.
export function addMidFrame(projectId: string, shotId: ItemId, at: number) {
  return mutate(projectId, (q: Film) => {
    const s = q.shots.find(x => String(x.id) === String(shotId));
    if (!s) throw new HttpError(404, "No such shot.");
    if (s.tier === "still") throw new HttpError(409, "Still shots need no clip, so no middle frames.");
    if (s.mid.length >= MAX_MID_FRAMES)
      throw new HttpError(409, `A shot can have at most ${MAX_MID_FRAMES} middle frames.`);
    const i = Math.max(0, Math.min(Math.trunc(at) || 0, s.mid.length));
    s.mid.splice(i, 0, emptyFrame() as Frame);
    s.tier = "acting";
  });
}

// Permanently remove one middle frame: the array entry and its pictures go with it. The
// chain-link's unlink only turns a middle frame off for Animate and keeps everything, so a real delete needs its
// own trusted route, the same way adding one does (mergeMid never shrinks shot.mid from a page save).
export function deleteMidFrame(projectId: string, shotId: ItemId, index: number) {
  return mutate(projectId, (q: Film) => {
    const s = q.shots.find(x => String(x.id) === String(shotId));
    if (!s) throw new HttpError(404, "No such shot.");
    const f = s.mid[index];
    if (!f) throw new HttpError(404, "No such middle frame.");
    if (q.styleRef && f.file && q.styleRef === f.file) q.styleRef = null;
    s.mid.splice(index, 1);
  });
}

// Permanently remove a shot's own last frame and its pictures. Unlinking (the chain-link icon) only turns it off and
// keeps the picture to link back in; a real delete can't be undone that way, so it needs its own route too (a page
// save never resets shot.end - mergeFromPage above always keeps the old one).
export function deleteEndFrame(projectId: string, shotId: ItemId) {
  return mutate(projectId, (q: Film) => {
    const s = q.shots.find(x => String(x.id) === String(shotId));
    if (!s) throw new HttpError(404, "No such shot.");
    if (q.styleRef && s.end.file && q.styleRef === s.end.file) q.styleRef = null;
    s.endFrame = "none";
    s.endSource = "none";
    s.end = emptyFrame() as Frame;
  });
}
// A full copy of a shot, right after it (its ⋯ menu's "Duplicate"): prompt, references, tier, base/continuity
// settings, and the picture itself (file, status, versions) - everything, the same way a page save can't be trusted
// with file-backed fields for a shot it doesn't already know (mergeFromPage below), so this needs its own route too.
// The clip doesn't come along: Animate's generated video is tied to its own take history, not meaningful to clone
// onto a shot nothing has been animated for yet.
export function duplicateShot(projectId: string, shotId: ItemId) {
  return mutate(projectId, (q: Film) => {
    const i = q.shots.findIndex(x => String(x.id) === String(shotId));
    if (i < 0) throw new HttpError(404, "No such shot.");
    const nextId =
      Math.max(
        0,
        ...q.shots.map(s => Number(s.id) || 0),
        ...((q.removed && q.removed.shots) || []).map(Number).filter(Boolean),
      ) + 1;
    const copy = { ...structuredClone(q.shots[i]), id: nextId, clip: emptyClip() } as Shot;
    q.shots.splice(i + 1, 0, copy);
  });
}

// A deleted shot had no way back: a page save only ever removes a shot from the page's own list, never
// trusted to carry its file-backed fields either way, so nothing of it survived past the save that dropped it. A
// real delete keeps the whole thing for RECENTLY_DELETED_DAYS, the one place "undo a delete" can read it back from.
const RECENTLY_DELETED_DAYS = 6;
function pruneRecentlyDeleted(q: Film) {
  const cutoff = Date.now() - RECENTLY_DELETED_DAYS * 24 * 60 * 60 * 1000;
  q.recentlyDeleted = (q.recentlyDeleted || []).filter(x => new Date(x.deletedAt).getTime() >= cutoff);
}
export function deleteShotForReal(projectId: string, shotId: ItemId) {
  return mutate(projectId, (q: Film) => {
    const i = q.shots.findIndex(x => String(x.id) === String(shotId));
    if (i < 0) throw new HttpError(404, "No such shot.");
    pruneRecentlyDeleted(q);
    q.recentlyDeleted = [
      ...(q.recentlyDeleted || []),
      { shot: structuredClone(q.shots[i]), deletedAt: new Date().toISOString() },
    ];
    q.shots.splice(i, 1);
    q.removed = { ...q.removed, shots: [...new Set([...(q.removed?.shots || []), String(shotId)])] };
  });
}
// Back into the shot list (at the end - exactly where it was isn't tracked, and isn't worth the complexity of
// tracking just for this). Removed from `removed.shots` too, so a plan can reference it again if it ever needs to.
export function restoreShot(projectId: string, shotId: ItemId) {
  return mutate(projectId, (q: Film) => {
    pruneRecentlyDeleted(q);
    const i = (q.recentlyDeleted || []).findIndex(x => String(x.shot.id) === String(shotId));
    if (i < 0) throw new HttpError(404, "That shot isn't in Recently Deleted (or it's aged out).");
    const [entry] = (q.recentlyDeleted as NonNullable<typeof q.recentlyDeleted>).splice(i, 1);
    q.shots.push(entry.shot);
    if (q.removed?.shots) q.removed.shots = q.removed.shots.filter(x => x !== String(shotId));
  });
}

// Insert a shot before one that's already built, click the chain between them, and the existing frame becomes the
// new shot's last frame - no redraw, no copy. A declaration, not a data transplant: the picture (the whole
// Frame - file, status, versions, prompt) moves from the later shot's own first frame to the earlier shot's `end`,
// and the later shot goes back to empty. That's expected, not a loss: it just means the later shot needs its own new
// first frame drawn, the same as any other empty frame - nothing here tries to be clever and conjure one.
export function useFollowingFrameAsLastFrame(projectId: string, shotId: ItemId, followingId: ItemId) {
  return mutate(projectId, (q: Film) => {
    const s = q.shots.find(x => String(x.id) === String(shotId));
    if (!s) throw new HttpError(404, "No such shot.");
    const next = q.shots.find(x => String(x.id) === String(followingId));
    if (!next) throw new HttpError(404, "No such shot.");
    if (!next.frame.file) throw new HttpError(409, "That shot has no picture yet.");
    if (s.endFrame === "own") throw new HttpError(409, "This shot already has a last frame.");
    if (q.styleRef && q.styleRef === s.end.file) q.styleRef = null;
    s.end = structuredClone(next.frame);
    s.endFrame = "own";
    s.endSource = "own";
    next.frame = emptyFrame() as Frame;
  });
}
export const shotIndex = (p: Film, id: ItemId) => p.shots.findIndex((s: Shot) => String(s.id) === String(id));
export const shotById = (p: Film, id: ItemId) => p.shots.find((s: Shot) => String(s.id) === String(id)) || null;
export const prevShot = (p: Film, id: ItemId) => {
  const i = shotIndex(p, id);
  return i > 0 ? p.shots[i - 1] : null;
};
export const nextShot = (p: Film, id: ItemId) => {
  const i = shotIndex(p, id);
  return i >= 0 && i < p.shots.length - 1 ? p.shots[i + 1] : null;
};

// Add a version unless that file already is one (bringing an old version back doesn't copy it).
export function addVersion(versions: Version[], file: string, how: string, prompt?: string | null) {
  if (!versions.some(v => v.file === file))
    versions.push({ file, at: new Date().toISOString(), how, ...(prompt != null ? { prompt } : {}) });
}

export function setFrameFile(frame: Frame, file: string, change: string, extra: Partial<Frame> = {}) {
  if (frame.file) addVersion(frame.versions, frame.file, "Earlier"); // a picture copied in by a link
  addVersion(frame.versions, file, change, extra.promptUsed ?? frame.promptUsed);
  frame.file = file;
  frame.gen = (frame.gen || 0) + 1;
  frame.status = "review";
  frame.lastChange = change;
  frame.error = null;
  frame.rev = (frame.rev || 0) + 1;
  Object.assign(frame, extra);
}

// Shots set to an unchanged copy follow their source (in shot order, so chains update too).
export function syncLinkedFrames(p: Film) {
  for (const s of p.shots) {
    const f = s.frame;
    if (!f || !f.linked || !f.file) continue;
    const src = f.linked === "prev" ? prevShot(p, s.id)?.frame : p.locations.find(l => l.id === s.loc)?.still;
    if (src && src.file && src.file !== f.file) {
      f.file = src.file;
      f.lastChange =
        f.linked === "prev" ? `Updated to match shot ${shotIndex(p, s.id)}` : "Updated to match the location still";
      f.rev++;
    }
  }
}

function addSpend(p: Film, amount: number, note: string) {
  if (MOCK) {
    amount = 0;
    note = `${note} (test mode, not charged)`;
  }
  p.spent = Math.round((Number(p.spent || 0) + amount) * 1000) / 1000;
  // Saved with the film when it's written (write), in the same transaction.
  unsavedSpend.set(p, [...(unsavedSpend.get(p) || []), { t: new Date().toISOString(), amount, note }]);
}

// What one model call made. The only way to spend money (addSpend is private): a spend line and a generation record
// are saved together with the film, so a generator can't charge without leaving a record. A test checks this.
export interface GenerationInfo {
  kind: string;
  itemId: string | number;
  mode: string;
  fixText?: string;
  prompt: string;
  provider: string;
  model: string;
  params: Record<string, unknown>;
  refs: { role?: string; label?: string; buffer: Buffer }[];
  tier?: string | null;
  cost: number;
  note: string; // the spend line's text
  started: number; // Date.now() when the call began
  output: { file: string; buffer: Buffer };
  requestId?: string | null; // the provider's own id for this call, when it gave one
}

export function recordGeneration(p: Film, g: GenerationInfo) {
  const charged = MOCK ? 0 : g.cost;
  addSpend(p, g.cost, g.note);
  const finished = Date.now();
  const row = {
    film: p.id,
    kind: g.kind,
    itemId: String(g.itemId),
    mode: g.mode,
    fixText: g.fixText || null,
    prompt: g.prompt,
    provider: g.provider,
    model: g.model,
    params: g.params,
    inputs: g.refs.map(r => ({
      role: r.role || "",
      label: r.label || "",
      sha256: crypto.createHash("sha256").update(r.buffer).digest("hex"),
    })),
    planVersion: p.planVersion || null,
    style: p.style || null,
    tier: g.tier ?? null,
    cost: charged,
    started: new Date(g.started).toISOString(),
    finished: new Date(finished).toISOString(),
    seconds: (finished - g.started) / 1000,
    outputFile: g.output.file,
    outputSha256: crypto.createHash("sha256").update(g.output.buffer).digest("hex"),
    requestId: g.requestId ?? null,
    mock: MOCK,
  };
  saveWith(p, async () => void (await insertGeneration(row)));
}

// A call that paid nothing and made nothing still gets its own row: the prompt, the provider, what it was for, the
// error, and the provider's request id when it gave one. This originally only ever recorded a success; failed
// calls vanished into a toast. This is the same funnel as recordGeneration (one insertGeneration, saved with the
// film), just with no spend line and no output.
export interface FailedGenerationInfo {
  kind: string;
  itemId: string | number;
  mode: string;
  fixText?: string;
  prompt: string;
  provider: string;
  model: string;
  params: Record<string, unknown>;
  refs?: { role?: string; label?: string; buffer: Buffer }[];
  tier?: string | null;
  started: number; // Date.now() when the call began
  error: string;
  requestId?: string | null;
}

export function recordFailedGeneration(p: Film, g: FailedGenerationInfo) {
  const finished = Date.now();
  const row = {
    film: p.id,
    kind: g.kind,
    itemId: String(g.itemId),
    mode: g.mode,
    fixText: g.fixText || null,
    prompt: g.prompt,
    provider: g.provider,
    model: g.model,
    params: g.params,
    inputs: (g.refs || []).map(r => ({
      role: r.role || "",
      label: r.label || "",
      sha256: crypto.createHash("sha256").update(r.buffer).digest("hex"),
    })),
    planVersion: p.planVersion || null,
    style: p.style || null,
    tier: g.tier ?? null,
    cost: 0, // nothing was made, so nothing is charged
    started: new Date(g.started).toISOString(),
    finished: new Date(finished).toISOString(),
    seconds: (finished - g.started) / 1000,
    outputFile: null,
    outputSha256: null,
    requestId: g.requestId ?? null,
    error: g.error,
    mock: MOCK,
  };
  saveWith(p, async () => void (await insertGeneration(row)));
}

// Why spending `cost` now would go over the film's budget cap, or "" when it fits. assertBudget refuses with it;
// frame_preview reports it without spending anything.
export function overBudget(p: Film, cost: number, what: string): string {
  if (!p.budget || p.spent + cost <= p.budget + 1e-9) return "";
  return `${what} would cost about $${cost.toFixed(2)} and put you over your $${p.budget} budget ($${p.spent.toFixed(2)} spent). Raise the budget cap in the top bar to continue.`;
}

export function assertBudget(p: Film, cost: number, what: string) {
  const why = overBudget(p, cost, what);
  if (why) throw new HttpError(402, why);
}

// Jobs live in memory, so after a restart nothing is still working. Put anything left "working" back.
export async function clearStaleWork() {
  for (const { id } of await listProjects()) {
    const film = await loadProject(id);
    const stillsAndFrames = [...film.locations.map(l => l.still), ...film.shots.flatMap((s: Shot) => [s.frame, s.end])];
    await ensureLocal(
      id,
      stillsAndFrames.filter(f => f && f.file && f.dims === undefined).map(f => f.file),
    );
    const isStale = (f: Frame | Clip) => f.status === "working";
    // Nothing to fix: leave the film untouched, so a restart never moves its "last edited" date on its own.
    const needsFix =
      film.locations.some(l => isStale(l.still)) ||
      film.shots.some((s: Shot) => isStale(s.frame) || isStale(s.clip) || isStale(s.end)) ||
      stillsAndFrames.some(f => f.file && f.dims === undefined);
    if (!needsFix) continue;
    await mutate(id, (p: Film) => {
      const idle = (f: Frame | Clip) => {
        if (f.status === "working") f.status = f.file ? "review" : "empty";
      };
      p.locations.forEach(l => idle(l.still));
      p.shots.forEach((s: Shot) => {
        idle(s.frame);
        idle(s.clip);
        idle(s.end);
      });
      // Pictures uploaded before sizes were recorded: read their size once, so a wrong shape is flagged on the card.
      for (const f of [...p.locations.map(l => l.still), ...p.shots.flatMap((s: Shot) => [s.frame, s.end])])
        if (f.file && f.dims === undefined) {
          try {
            f.dims = imageSize(fs.readFileSync(assetPath(p.id, f.file)));
          } catch {
            f.dims = null;
          }
        }
    });
  }
}
