// Film settings hold every change in a draft until "Apply changes". This is the draft: what it holds, how it
// compares with the film (switching a setting and back again isn't a change), which page each change is on, and
// applying it.
import { DEFAULT_ROUTES } from "/shared/clips.js";
import { formatOf } from "/shared/format.js";
import { edit, setFilmField } from "../../store.js";
import { toast } from "../../util.js";
import type { Film, Routes, ShotStyle } from "../../../../shared/types.js";

export type Route = keyof Routes;
export const ROUTES: [Route, string][] = [
  ["standard", "Standard"],
  ["standardEnd", "Standard to last frame"],
  ["hero", "Hero"],
  ["acting", "Acting"],
];

// A named shot style as the page edits it. `key` stays put while the name is typed, so the row keeps its place.
export interface StyleRow extends ShotStyle {
  key: string;
  name: string;
}

export interface Draft {
  title: string;
  format: string;
  style: string;
  styleLimits: string;
  motionStyle: string;
  sound: string;
  styles: StyleRow[];
  models: Routes; // every tier, defaults included
  negative: string;
  budget: string; // as typed (digits only); applied as whole dollars, at least $1
}

export type PageKey = "general" | "style" | "models" | "budget";
export const PAGES: { key: PageKey; name: string }[] = [
  { key: "general", name: "General" },
  { key: "style", name: "Style" },
  { key: "models", name: "Models" },
  { key: "budget", name: "Budget" },
];

const MIN_CAP = 1;
export const capOf = (typed: string) => Math.max(MIN_CAP, Math.round(Number(typed)) || MIN_CAP);
// An untitled film shows an empty name box.
const UNTITLED = /^Untitled film( \d+)?$/;

export const draftOf = (p: Film): Draft => ({
  title: UNTITLED.test(p.title) ? "" : p.title,
  format: formatOf(p),
  style: p.style || "",
  styleLimits: p.styleLimits || "",
  motionStyle: p.motionStyle || "",
  sound: p.sound || "",
  styles: Object.entries(p.styles || {}).map(([name, st]) => ({
    key: name,
    name,
    image: st.image || "",
    motion: st.motion || "",
  })),
  models: { ...DEFAULT_ROUTES, ...(p.models || {}) },
  negative: p.negative || "",
  budget: String(p.budget),
});

const stylesText = (rows: StyleRow[]) => JSON.stringify(rows.map(r => [r.name.trim(), r.image, r.motion]));

// Which pages have a change, so the page list can mark them.
export function changedPages(a: Draft, b: Draft): Set<PageKey> {
  const out = new Set<PageKey>();
  if (a.title.trim() !== b.title.trim() || a.format !== b.format) out.add("general");
  if (
    a.style !== b.style ||
    a.styleLimits !== b.styleLimits ||
    a.motionStyle !== b.motionStyle ||
    a.sound !== b.sound ||
    stylesText(a.styles) !== stylesText(b.styles)
  )
    out.add("style");
  if (a.negative !== b.negative || ROUTES.some(([r]) => a.models[r] !== b.models[r])) out.add("models");
  if (capOf(a.budget) !== capOf(b.budget)) out.add("budget");
  return out;
}

// Only the tiers off their default are stored, as before.
const storedModels = (m: Routes): Partial<Routes> =>
  Object.fromEntries(ROUTES.flatMap(([r]) => (m[r] === DEFAULT_ROUTES[r] ? [] : [[r, m[r]]])));

export function apply(draft: Draft, saved: Draft) {
  // The name also renames the film on Films; an emptied name makes it untitled again.
  if (draft.title.trim() !== saved.title.trim()) setFilmField("title", draft.title.trim());
  edit(
    p => {
      p.format = draft.format;
      p.style = draft.style;
      p.styleLimits = draft.styleLimits;
      p.motionStyle = draft.motionStyle;
      p.sound = draft.sound;
      p.styles = Object.fromEntries(
        draft.styles.map(r => [r.name.trim(), { image: r.image || "", motion: r.motion || "" }]),
      );
      p.models = storedModels(draft.models);
      p.negative = draft.negative;
      p.budget = capOf(draft.budget);
    },
    { rerender: true },
  );
  toast("Film settings saved.");
}

// A name a new style can take: "style 2", "style 3"…
export function newStyleName(rows: StyleRow[]) {
  const taken = new Set(rows.map(r => r.name.trim()));
  let n = rows.length + 1;
  while (taken.has(`style ${n}`)) n++;
  return `style ${n}`;
}

// What every page gets: the draft and a way to change it.
export interface PageProps {
  draft: Draft;
  change: (d: Partial<Draft>) => void;
}
