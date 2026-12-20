// What can be attached to a picture's prompt, for every picture that sends one: a frame's references, a character
// sheet's attach list and a location's extra views all pick from this one list, so "attach a picture" works the same
// everywhere. A choice is named the way a sheet's attach list stores it: "sheet:<character id>" (that character's sheet),
// "loc:<location id>" (its picture; a plan writes the bare id) or "file:<picture>" (a frame, a last frame, a prop sheet
// or an upload).
import { castOf, nameOf } from "./cast.js";
import type { Film, Location, SheetRef } from "./types.js";
import { sameField } from "./plan-fields.js";
import { madeViews } from "./frames.js";

// The item a picture is attached to, so its own picture is never offered.
export interface AttachTarget {
  kind: "kf" | "loc" | "sheet" | "prop";
  id: string;
}
export interface AttachChoice {
  v: string;
  file: string;
  label: string;
}
export type AttachGroup = [string, AttachChoice[]];

const LOC = "loc:",
  SHEET = "sheet:",
  FILE = "file:";

// Every picture in the film, grouped as the picker shows them, minus the target's own and the ones already attached.
export function attachChoices(p: Film, target: AttachTarget, attached: string[] = []): AttachGroup[] {
  const own = (kind: AttachTarget["kind"], id: string) => target.kind === kind && target.id === id;
  const characters = castOf(p).flatMap(c =>
    c.sheet && !own("sheet", String(c.id))
      ? [{ v: `${SHEET}${c.id}`, file: c.sheet, label: `${nameOf(c)}'s sheet` }]
      : [],
  );
  const locations = (p.locations || []).flatMap(l =>
    l.still.file && !own("loc", l.id) ? [{ v: `${LOC}${l.id}`, file: l.still.file, label: l.name }] : [],
  );
  const frames = (p.shots || []).flatMap((s, i) => [
    ...(s.frame.file && !own("kf", String(s.id))
      ? [{ v: `${FILE}${s.frame.file}`, file: s.frame.file, label: `Shot ${i + 1}: ${s.label || "first frame"}` }]
      : []),
    ...(s.end.file ? [{ v: `${FILE}${s.end.file}`, file: s.end.file, label: `Shot ${i + 1}'s last frame` }] : []),
  ]);
  const props = (p.props || []).flatMap(x =>
    x.sheet && !own("prop", x.id) ? [{ v: `${FILE}${x.sheet}`, file: x.sheet, label: `${x.name} (prop)` }] : [],
  );
  const seen = new Set(attached);
  const fresh = (xs: AttachChoice[]) => xs.filter(x => !seen.has(x.file) && seen.add(x.file));
  return (
    [
      ["Characters", characters],
      ["Locations", locations],
      ["Frames", frames],
      ["Props", props],
    ] as AttachGroup[]
  )
    .map(([g, xs]): AttachGroup => [g, fresh(xs)])
    .filter(([, xs]) => xs.length);
}

// The "+" picker for a "reveal" shot's clipRefs: the same four groups attachChoices shows, but naming
// each choice with clipRefs' own char:/prop:/loc:/shot: tokens (shared/clips.ts resolveClipRef) instead of this
// file's sheet:/loc:/file: ones, since clipRefs needs to tell a prop from a character from a frame.
export function clipRefChoices(p: Film, attached: string[] = []): AttachGroup[] {
  const seen = new Set(attached);
  const characters = castOf(p).flatMap(c =>
    c.sheet && c.locked ? [{ v: `char:${c.id}`, file: c.sheet, label: `${nameOf(c)}'s sheet` }] : [],
  );
  const props = (p.props || []).flatMap(x =>
    x.sheet && x.locked ? [{ v: `prop:${x.id}`, file: x.sheet, label: `${x.name} (prop)` }] : [],
  );
  const locations = (p.locations || []).flatMap(l =>
    l.still.file && l.still.status === "approved" ? [{ v: `loc:${l.id}`, file: l.still.file, label: l.name }] : [],
  );
  const frames = (p.shots || []).flatMap((s, i) =>
    s.frame.file && s.frame.status === "approved"
      ? [{ v: `shot:${s.id}`, file: s.frame.file, label: `Shot ${i + 1}: ${s.label || "frame"}` }]
      : [],
  );
  return (
    [
      ["Characters", characters],
      ["Props", props],
      ["Locations", locations],
      ["Frames", frames],
    ] as AttachGroup[]
  )
    .map(([g, xs]): AttachGroup => [g, xs.filter(x => !seen.has(x.v))])
    .filter(([, xs]) => xs.length);
}

// The picture a choice or an attach entry stands for, or null when it has none (yet).
export function attachFile(p: Film, v: string): string | null {
  if (v.startsWith(FILE)) return v.slice(FILE.length) || null;
  if (v.startsWith(SHEET)) return castOf(p).find(c => String(c.id) === v.slice(SHEET.length))?.sheet || null;
  const id = v.startsWith(LOC) ? v.slice(LOC.length) : v;
  return (p.locations || []).find(l => l.id === id)?.still.file || null;
}

// What an attached picture is called on the page: the name the picker gave it, or "Uploaded picture".
export function attachName(p: Film, v: string): string {
  if (v.startsWith(SHEET)) {
    const c = castOf(p).find(x => String(x.id) === v.slice(SHEET.length));
    return c ? `${nameOf(c)}'s sheet` : "A character who's gone";
  }
  if (!v.startsWith(FILE)) {
    const id = v.startsWith(LOC) ? v.slice(LOC.length) : v;
    return (p.locations || []).find(l => l.id === id)?.name || "A location that's gone";
  }
  const file = v.slice(FILE.length),
    all = attachChoices(p, { kind: "prop", id: "" }).flatMap(([, xs]) => xs);
  return all.find(x => x.file === file)?.label || "Uploaded picture";
}

// How a choice is stored in a sheet's attach list: a location by its bare id, as plans write it.
export const sheetRefId = (v: string): string => (v.startsWith(LOC) ? v.slice(LOC.length) : v);
export const sheetRefParts = (ref: SheetRef): { id: string; role: string } =>
  typeof ref === "string" ? { id: ref, role: "" } : { id: ref.id, role: ref.role || "" };

// What a location's prompt box sends: its own list, or on an older film without one, its views, as they were
// sent before (their captions become the roles).
export const locSheetRefs = (l: Location): SheetRef[] =>
  l.sheetRefs !== undefined
    ? l.sheetRefs
    : madeViews(l.refs).map(r => (r.caption ? { id: `${FILE}${r.file}`, role: r.caption } : `${FILE}${r.file}`));

// Every picture file the film already has. A page save may attach only these (or what was attached before).
export function filmPictures(p: Film): Set<string> {
  const out = new Set<string>();
  const add = (f: string | null | undefined) => f && out.add(f);
  for (const c of castOf(p)) {
    add(c.sheet);
    (c.versions || []).forEach(v => add(v.file));
    (c.views || []).forEach(v => add(v.file));
  }
  for (const l of p.locations || []) {
    add(l.still.file);
    (l.still.versions || []).forEach(v => add(v.file));
    (l.refs || []).forEach(r => add(r.file));
  }
  for (const s of p.shots || []) {
    for (const f of [s.frame, s.end]) {
      add(f?.file);
      (f?.versions || []).forEach(v => add(v.file));
    }
    (s.refs || []).forEach(r => add(r.file));
  }
  for (const x of p.props || []) {
    add(x.sheet);
    (x.versions || []).forEach(v => add(v.file));
  }
  return out;
}

// A sheet's attach list as the page or a file holds it, keeping only well-formed entries.
export function cleanSheetRefs(list: unknown): SheetRef[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((r): SheetRef[] => {
    if (typeof r === "string") return r ? [r] : [];
    if (!r || typeof r !== "object" || typeof (r as { id?: unknown }).id !== "string" || !(r as { id: string }).id)
      return [];
    const { id, role } = r as { id: string; role?: unknown };
    return [typeof role === "string" && role ? { id, role } : { id }];
  });
}

// May a page attach this entry? Characters and locations by id, pictures only when the film has them already.
export const pageMayAttach = (known: Set<string>, ref: SheetRef): boolean => {
  const { id } = sheetRefParts(ref);
  return id.startsWith(FILE) ? known.has(id.slice(FILE.length)) : true;
};

// Was this sheet's attach list changed on the page since the last plan said it? A character's record is in planSnapshot.cast
// (no record: no, since older plans set the list without one). A prop's is in planSnapshot.props; no plan could set a
// prop's list before sheetRefs existed, so one with no record came from the page. A location's follows the prop's rule
// (recorded under planSnapshot.locations): its sheetRefs already existed before a plan could set one, so one
// with no record came from the page too.
export type SheetSection = "cast" | "props" | "locations";
export function sheetRefsHis(
  snap: Partial<Record<SheetSection, Record<string, { sheetRefs?: unknown }>>> | null | undefined,
  id: string,
  live: { sheetRefs?: SheetRef[] },
  section: SheetSection = "cast",
): boolean {
  const rec = snap && snap[section] && snap[section][id];
  if (section !== "cast" && !(rec && "sheetRefs" in rec)) return cleanSheetRefs(live.sheetRefs).length > 0;
  return !!rec && "sheetRefs" in rec && !sameField(cleanSheetRefs(live.sheetRefs), cleanSheetRefs(rec.sheetRefs));
}
