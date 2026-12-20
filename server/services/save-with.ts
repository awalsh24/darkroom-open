// Records (generations, outcomes, prompt edits) made while a film is being changed. They wait here and are saved in the
// same transaction as the film (projects.ts write), so a record and the change it describes are saved together or not at all.
import type { Film } from "../../shared/types.js";

const unsaved = new WeakMap<Film, (() => Promise<void>)[]>();

export function saveWith(p: Film, record: () => Promise<void>) {
  unsaved.set(p, [...(unsaved.get(p) || []), record]);
}

export function takeRecords(p: Film): (() => Promise<void>)[] {
  const list = unsaved.get(p) || [];
  unsaved.delete(p);
  return list;
}
