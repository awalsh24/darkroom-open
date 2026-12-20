// The film's people. `character` is the lead, the one a new film carries over; `cast` holds everyone else
// (a second character, or the same person at another age). Each has its own sheet, views and sheet prompt.
// A shot lists who is in its first frame (`chars`) and, when it differs, who is in its last frame (`endChars`):
// only those characters' pictures are sent, so the boy's sheet never pulls the man's shot toward a child.
import type { Character, Film, Shot } from "./types.js";

export const MAIN = "main";

export const blankChar = (): Character => ({
  name: "",
  desc: "",
  sheet: null,
  versions: [],
  locked: false,
  anchors: [],
  views: [],
  sheetPrompt: "",
});

export const castOf = (p: Film): Character[] => [{ ...p.character, id: MAIN }, ...(p.cast || [])];
// What to call a character on screen when it has no name yet.
export const nameOf = (c: Character): string =>
  (c.name || "").trim() || (c.id === MAIN ? "Main character" : String(c.id));
export const charById = (p: Film, id?: string | null): Character | null =>
  castOf(p).find(c => c.id === (id || MAIN)) || null;
export const hasCast = (p: Film): boolean => (p.cast || []).length > 0;

// Anything with a shot's own "who's in it" fields: a real shot, or a style frame location (which reuses this same
// picker - shared/types.ts's Location.chars/noChar - to attach real character sheets instead of describing them).
export interface CharPick {
  chars?: string[];
  noChar?: boolean;
  endChars?: string[];
}

// Ids of the characters a shot (or a style frame) shows, first frame or last frame. Nobody when noChar.
export function shotCharIds(shot: CharPick, { end = false }: { end?: boolean } = {}): string[] {
  if (shot.noChar) return [];
  const first = shot.chars && shot.chars.length ? shot.chars : [MAIN];
  return end && shot.endChars && shot.endChars.length ? shot.endChars : first;
}
export const shotChars = (p: Film, shot: CharPick, opts?: { end?: boolean }): Character[] =>
  shotCharIds(shot, opts)
    .map(id => charById(p, id))
    .filter((c): c is Character => !!c);

// Every character a list of shots shows, first or last frame, in cast order.
export function usedCharIds(shots: Shot[]): string[] {
  const ids = new Set<string>();
  for (const s of shots || []) for (const end of [false, true]) shotCharIds(s, { end }).forEach(id => ids.add(id));
  return [...ids];
}

// How a character is named in reference roles and labels. A film with one character keeps the old wording.
export const charLabel = (p: Film, c: Character): string =>
  hasCast(p) ? `${nameOf(c)}'s character sheet` : "your character sheet";
export const charWho = (p: Film, c: Character): string => (hasCast(p) ? ` for ${nameOf(c)}` : "");
