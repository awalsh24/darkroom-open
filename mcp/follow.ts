// The draft follows what happens to the film's shots in Darkroom since the plan was last loaded, the way Load will
// (server/services/plans.ts): a deleted shot leaves the draft, an added shot joins it at its place with its fields,
// and the shots stand in the order Load will give them. So the draft numbers shots the way that timeline does, no plan
// undoes an add or delete, and the plan check has nothing about them to repeat. Each is said once, in the answer to the
// change that comes after it (Report.followed in mcp/draft.ts).
import { SHOT_PLAN_FIELDS, filmRecord, sameField, type FilmRecord } from "../shared/plan-fields.js";
import { hisOrder, loadOrder, plannedOrder } from "../server/services/plans.js";
import { settingPlace, shotName } from "../server/services/plan-checks/context.js";
import type { Film, ItemId, PlanJson, Shot } from "../shared/types.js";

type DraftShot = Record<string, unknown> & { id: ItemId };
type Records = Record<string, FilmRecord>;
const FIELDS = SHOT_PLAN_FIELDS.filter(k => k !== "id");
const isBlank = (v: unknown) => sameField(v, null);
const named = (shots: DraftShot[], id: unknown) => `${shotName(shots, id)} (id ${id})`;

// The shots added in Darkroom that no loaded plan has said. An older film whose record can't tell has none.
export function hisShots(p: Film): Set<string> {
  const planned = plannedOrder(p);
  return new Set(planned ? p.shots.map(s => String(s.id)).filter(id => !planned.includes(id)) : []);
}

// A shot of his as the draft takes it: every plan field he has filled.
const shotFrom = (id: ItemId, rec: FilmRecord): DraftShot => ({
  id,
  ...Object.fromEntries(Object.entries(rec).filter(([, v]) => !isBlank(v))),
});
const liveShot = (p: Film, id: unknown): Shot | undefined => p.shots.find(s => String(s.id) === String(id));

function dropDeleted(d: PlanJson, p: Film, notes: string[]) {
  const shots = new Set(((p.removed && p.removed.shots) || []).map(String)),
    locations = new Set((p.removed && p.removed.locations) || []);
  for (const s of d.shots as DraftShot[])
    if (shots.has(String(s.id))) notes.push(`The user deleted ${named(d.shots, s.id)} in Darkroom: it left the draft.`);
  d.shots = d.shots.filter((s: DraftShot) => !shots.has(String(s.id)));
  if (!d.locations) return;
  for (const l of d.locations as { id: string; name?: string }[])
    if (locations.has(l.id)) notes.push(`The user deleted ${settingPlace(l)} in Darkroom: it left the draft.`);
  d.locations = d.locations.filter((l: { id: string }) => !locations.has(l.id));
}

// An id no shot has used: past the film's shots, the ones he deleted and the draft's.
function freshId(d: PlanJson, p: Film): number {
  const used = [
    ...p.shots.map(s => s.id),
    ...((p.removed && p.removed.shots) || []),
    ...(d.shots as DraftShot[]).map(s => s.id),
  ].map(Number);
  return Math.max(0, ...used.filter(n => Number.isFinite(n))) + 1;
}

// Every place the draft names a shot by id: bases and continuity pictures (shot:<id>, shotEnd:<id>) and plants.
function renameShot(d: PlanJson, from: ItemId, to: ItemId) {
  const ref = (v: unknown) => (v === `shot:${from}` ? `shot:${to}` : v === `shotEnd:${from}` ? `shotEnd:${to}` : v);
  for (const s of d.shots as DraftShot[]) {
    if (String(s.id) === String(from)) s.id = to;
    for (const k of ["base", "contRef"]) if (s[k] !== undefined) s[k] = ref(s[k]);
  }
  for (const x of (d.plants || []) as Record<string, unknown>[])
    for (const k of ["shot", "paidBy"]) if (x[k] !== undefined && String(x[k]) === String(from)) x[k] = to;
}

// A shot the draft added that has the id a newly added shot took on the page (the page numbers past the film's shots, not
// the draft's). The new shot keeps its id; the draft's moves to a new one. One with that shot's label is that shot, taken in
// before the draft followed by itself.
function moveClashing(d: PlanJson, p: Film, his: Set<string>, rec: Records, notes: string[]) {
  for (const s of d.shots as DraftShot[]) {
    const id = String(s.id),
      live = liveShot(p, id);
    if (!his.has(id) || rec[id] || !live) continue;
    if (sameField(s.label, live.label)) {
      rec[id] = filmRecord(live as unknown as Record<string, unknown>);
      continue;
    }
    const to = freshId(d, p);
    renameShot(d, s.id, to);
    notes.push(
      `The user added their own shot with id ${id} in Darkroom, so the draft's new shot "${s.label || id}" moved to id ${to} (shots and plants that named it follow).`,
    );
  }
}

// His new shots join the draft after the shot before them on his timeline (first, when none is in the draft).
function addHis(d: PlanJson, p: Film, his: Set<string>, rec: Records): string[] {
  const added: string[] = [];
  p.shots.forEach((live, i) => {
    const id = String(live.id);
    if (!his.has(id) || d.shots.some((s: DraftShot) => String(s.id) === id)) return;
    rec[id] = filmRecord(live as unknown as Record<string, unknown>);
    const before = p.shots
      .slice(0, i)
      .reverse()
      .find(x => d.shots.some((s: DraftShot) => String(s.id) === String(x.id)));
    const at = before ? d.shots.findIndex((s: DraftShot) => String(s.id) === String(before.id)) + 1 : 0;
    d.shots.splice(at, 0, shotFrom(live.id, rec[id]));
    added.push(id);
  });
  return added;
}

// What he changed on a shot of his since the draft took it reaches the draft, unless the draft changed that field too;
// then the plan check says so (and Load keeps his, through the record). A record ends once a loaded plan has the shot.
function refreshHis(d: PlanJson, p: Film, his: Set<string>, rec: Records, notes: string[]) {
  for (const id of Object.keys(rec)) {
    const live = liveShot(p, id) as unknown as Record<string, unknown> | undefined,
      s = (d.shots as DraftShot[]).find(x => String(x.id) === id);
    if (!his.has(id) || !live || !s) {
      delete rec[id];
      continue;
    }
    const changed = FIELDS.filter(k => {
      const now = live[k] ?? null,
        was = rec[id][k];
      if (sameField(now, was)) return false;
      const ours = !sameField(s[k], was);
      rec[id] = { ...rec[id], [k]: ours && !sameField(s[k], now) ? was : now };
      if (ours) return false;
      if (isBlank(now)) delete s[k];
      else s[k] = now;
      return true;
    });
    if (changed.length)
      notes.push(`The user changed ${changed.join(", ")} of ${named(d.shots, id)} in Darkroom: the draft follows.`);
  }
}

// While his order stands (he reordered or added shots since the plan he loaded), the draft's shots take the order Load
// will give them.
function followOrder(d: PlanJson, p: Film, notes: string[]) {
  if (!hisOrder(p)) return;
  const order = loadOrder(p, d),
    now = (d.shots as DraftShot[]).map(s => String(s.id));
  const next = [...order.filter(id => now.includes(id)), ...now.filter(id => !order.includes(id))];
  if (next.join() === now.join()) return;
  d.shots = next.map(id => d.shots.find((s: DraftShot) => String(s.id) === id));
  notes.push("The user's shot order in Darkroom stands until they load a plan: the draft's shots follow it.");
}

// Makes the draft follow the film; answers with what it changed, in words.
export function followFilm(d: PlanJson, p: Film): string[] {
  const notes: string[] = [];
  d.shots = d.shots || [];
  dropDeleted(d, p, notes);
  const his = hisShots(p),
    rec: Records = { ...(d.fromFilm || {}) };
  moveClashing(d, p, his, rec, notes);
  const added = addHis(d, p, his, rec);
  refreshHis(d, p, his, rec, notes);
  if (Object.keys(rec).length) d.fromFilm = rec;
  else delete d.fromFilm;
  followOrder(d, p, notes);
  for (const id of added)
    notes.push(
      `The user added ${named(d.shots, id)} in Darkroom: it's in the draft with their fields, at their place.`,
    );
  return notes;
}
