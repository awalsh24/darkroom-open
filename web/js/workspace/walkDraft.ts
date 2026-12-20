// The Walkthrough's held edits: it works on a copy of the shot list and writes it back only on Save. Pure, so
// the page and the unit tests share it (test/walk-draft.test.ts).
//
// A draft keeps the shot list as it was when the Walkthrough opened (base) and as it's been changed since (shots). Saving
// lays only what changed over the film as it is now, so anything that arrived meanwhile stays: a clip that
// finished, a reload, a plan, or a shot another tab added.
import type { Film, ItemId, Shot } from "../../../shared/types.js";

export interface Draft {
  film: string; // the film it belongs to; a draft never crosses films
  base: Shot[];
  shots: Shot[];
}

// What the Walkthrough's cards edit.
export const WALK_FIELDS = ["label", "action", "vo", "cam", "ends", "beat", "scene", "tier", "dur", "loc"] as const;
type WalkField = (typeof WALK_FIELDS)[number];

const key = (id: ItemId) => String(id);
const ids = (shots: Shot[]) => shots.map(s => key(s.id));
const byId = (shots: Shot[]) => new Map(shots.map(s => [key(s.id), s]));

// Copies, so nothing the page changes in place on the film reaches the draft.
export const startDraft = (p: Film): Draft => ({
  film: p.id,
  base: p.shots.map(s => ({ ...s })),
  shots: p.shots.map(s => ({ ...s })),
});

export const withChange = (d: Draft, id: ItemId, change: Partial<Shot>): Draft => ({
  ...d,
  shots: d.shots.map(s => (key(s.id) === key(id) ? { ...s, ...change } : s)),
});

// A new shot right after `after` ("" puts it first).
export function withAdded(d: Draft, after: ItemId, shot: Shot): Draft {
  const at = after === "" ? 0 : d.shots.findIndex(s => key(s.id) === key(after)) + 1;
  if (after !== "" && at === 0) return d;
  return { ...d, shots: [...d.shots.slice(0, at), shot, ...d.shots.slice(at)] };
}

export const withoutShot = (d: Draft, id: ItemId): Draft => ({
  ...d,
  shots: d.shots.filter(s => key(s.id) !== key(id)),
});

// The shots `moving` (kept in their order) just before, or after, the shot `target`. Null when that isn't a move.
export function moveIds(shots: Shot[], moving: ItemId[], target: ItemId, after: boolean): Shot[] | null {
  const set = new Set(moving.map(key));
  if (set.has(key(target))) return null;
  const picked = shots.filter(s => set.has(key(s.id))),
    rest = shots.filter(s => !set.has(key(s.id)));
  const at = rest.findIndex(s => key(s.id) === key(target));
  if (at < 0) return null;
  const to = after ? at + 1 : at;
  return [...rest.slice(0, to), ...picked, ...rest.slice(to)];
}

export function withMoved(d: Draft, id: ItemId, target: ItemId, after: boolean): Draft {
  const shots = moveIds(d.shots, [id], target, after);
  return shots ? { ...d, shots } : d;
}

// The fields changed on one shot, against how it was when the Walkthrough opened.
function changed(base: Shot, mine: Shot): Partial<Shot> {
  const out: Partial<Record<WalkField, unknown>> = {};
  for (const f of WALK_FIELDS) if (base[f] !== mine[f]) out[f] = mine[f];
  return out as Partial<Shot>;
}

// Put each shot of `order` that passes `keep` back after the shot it followed in `order` (or first), keeping `list`'s own order.
function insertMissing(list: Shot[], order: Shot[], keep: (s: Shot) => boolean): Shot[] {
  const out = [...list];
  order.forEach((s, i) => {
    if (!keep(s)) return;
    const prev = order
      .slice(0, i)
      .reverse()
      .find(x => out.some(y => key(y.id) === key(x.id)));
    const at = prev ? out.findIndex(y => key(y.id) === key(prev.id)) + 1 : 0;
    out.splice(at, 0, s);
  });
  return out;
}

// Take in shots that arrived in the film since the Walkthrough opened (another tab, a plan Load, a server push): each
// goes into both base and shots after the shot it follows in the film, so it can be edited, removed, moved and added
// under like any other, and Save still writes only what changed. A shot removed here stays in base, so it never
// comes back; a shot added here isn't in the film yet, so it's never taken for an arrival.
export function withArrivals(d: Draft, current: Shot[]): Draft {
  const known = new Set([...ids(d.base), ...ids(d.shots)]),
    arrived = (s: Shot) => !known.has(key(s.id));
  if (!current.some(arrived)) return d;
  const copy = (s: Shot) => ({ ...s });
  return {
    ...d,
    base: insertMissing(d.base, current.map(copy), arrived),
    shots: insertMissing(d.shots, current.map(copy), arrived),
  };
}

// The shot list with the draft laid over the film's shots as they are now.
export function merged(current: Shot[], d: Draft): Shot[] {
  const base = byId(d.base),
    now = byId(current),
    mine = byId(d.shots);
  const over = (s: Shot): Shot | null => {
    const b = base.get(key(s.id));
    if (!b) return s; // added in the Walkthrough
    const c = now.get(key(s.id));
    return c ? { ...c, ...changed(b, s) } : null; // null: gone from the film since it opened
  };
  const kept = new Set(ids(d.base).filter(id => mine.has(id))),
    myOrder = ids(d.shots).filter(id => kept.has(id)),
    baseOrder = ids(d.base).filter(id => kept.has(id)),
    reordered = myOrder.join() !== baseOrder.join();
  if (reordered) {
    // His order wins; shots that arrived from elsewhere go back after the shot they follow.
    const list = d.shots.map(over).filter((s): s is Shot => !!s);
    return insertMissing(list, current, s => !base.has(key(s.id)));
  }
  // The film's order wins; his removals come out and his new shots go in after the shot they follow.
  const list = current.flatMap(c => {
    if (!base.has(key(c.id))) return [c];
    const m = mine.get(key(c.id));
    return m ? [over(m) as Shot] : [];
  });
  return insertMissing(list, d.shots, s => !base.has(key(s.id)));
}

const sameShot = (a: Shot, b: Shot) => WALK_FIELDS.every(f => a[f] === b[f]);

// Anything to save: typing a word back to how it was leaves nothing to save.
export function isDirty(current: Shot[], d: Draft): boolean {
  const next = merged(current, d);
  if (ids(next).join() !== ids(current).join()) return true;
  return next.some((s, i) => !sameShot(s, current[i]));
}
