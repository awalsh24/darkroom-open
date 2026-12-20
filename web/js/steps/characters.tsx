// What a character and a prop are made of on the Characters step, and the actions on them: approve, upload, generate,
// views and references. The editor that lays them out is sheetStudio.tsx.
import { castOf, MAIN } from "/shared/cast.js";
import { stepIndex } from "/shared/steps.js";
import { readFile, toast } from "../util.js";
import { act, edit, projectPost, state } from "../store.js";
import { confirmDelete } from "../ui/confirmDelete.js";
import type { Character, Film, Prop } from "../../../shared/types.js";

// Done when every character's sheet (the lead and the rest of the cast) and every prop's sheet, the step's other half,
// is approved. A character's or a prop's approval is stored as "locked", the field it always had; on the page it
// works exactly like a picture's Approve.
export const charactersDone = (p: Film) => castOf(p).every(c => c.locked) && (p.props || []).every(x => x.locked);

export const busyKey = (id: string) => (id === MAIN ? "character" : `character:${id}`);

// The character a control belongs to, as the page's own copy (edits go through edit()).
const liveChar = (p: Film, id: string) => (id === MAIN ? p.character : (p.cast || []).find(c => c.id === id));

export function setChar(id: string, change: Partial<Character>) {
  edit(
    p => {
      const c = liveChar(p, id);
      if (c) Object.assign(c, change);
    },
    { rerender: true },
  );
}

export function lockChar(id: string, locked: boolean) {
  edit(
    p => {
      const c = liveChar(p, id);
      if (!c) return;
      c.locked = locked;
      if (charactersDone(p)) p.ui.max = Math.max(p.ui.max, stepIndex("locations"));
    },
    { rerender: true },
  );
}

export async function uploadCharacter(file?: File, char = MAIN) {
  if (!file || !file.type.startsWith("image/")) return;
  const image = await readFile(file);
  return act(busyKey(char), () => projectPost("/character", { image, char }));
}

export const sheetGenKey = (kind: "sheet" | "prop", id: string) => `sheetgen:${kind}:${id}`;
// note: an update to the sheet as it is (the current sheet is sent as the picture to change).
export function generateSheet(kind: "sheet" | "prop", id: string, note?: string) {
  const url = kind === "prop" ? `/props/${encodeURIComponent(id)}/sheet/generate` : "/character/generate";
  const body = { ...(kind === "prop" ? {} : { char: id }), ...(note ? { note } : {}) };
  return act(sheetGenKey(kind, id), () => projectPost(url, body));
}

// Reject and Undo reject on a sheet, as on a picture.
const sheetActionUrl = (kind: "sheet" | "prop", id: string) => `/sheets/${kind}/${encodeURIComponent(id)}/action`;
export const sheetAct = (kind: "sheet" | "prop", id: string, action: "unreject" | "keep") =>
  act(null, () => projectPost(sheetActionUrl(kind, id), { action }));
// Reject carries its reason in the same request (December): the server refuses an empty one, so there's never a
// state where something is rejected with no record of why.
export const rejectSheet = (kind: "sheet" | "prop", id: string, reason: string) =>
  act(null, () => projectPost(sheetActionUrl(kind, id), { action: "reject", reason }));

// A picture uploaded for a sheet to attach: saved by the server, then on the list with no role yet.
export async function uploadSheetRef(file?: File, char = MAIN) {
  if (!file || !file.type.startsWith("image/")) return toast("That file is not an image.", { error: true });
  const image = await readFile(file);
  return act(`sheetref:${char}`, () => projectPost("/character/refs", { image, char }));
}

// A picture uploaded for a prop sheet to attach, the same way.
export async function uploadPropSheetRef(propId: string, file?: File) {
  if (!file || !file.type.startsWith("image/")) return toast("That file is not an image.", { error: true });
  const image = await readFile(file);
  return act(`propref:${propId}`, () => projectPost(`/props/${encodeURIComponent(propId)}/refs`, { image }));
}

// Props: objects that recur across shots (a weapon, a bag). Each has its own sheet, sent only with the shots
// ticked below, so the object keeps its design without leaking into shots it isn't in.
export async function uploadPropSheet(propId: string, file?: File) {
  if (!file || !file.type.startsWith("image/")) return toast("That file is not an image.", { error: true });
  const image = await readFile(file);
  const r = await act(`prop:${propId}`, () => projectPost(`/props/${encodeURIComponent(propId)}/sheet`, { image }));
  if (r) toast("Prop sheet added. Tick the shots it appears in.");
}

export function setProp(id: string, change: Partial<Prop>) {
  edit(
    p => {
      const x = (p.props || []).find(y => y.id === id);
      if (x) Object.assign(x, change);
    },
    { rerender: true },
  );
}

function removeProp(id: string) {
  state.confirm = null;
  edit(
    p => {
      p.props = (p.props || []).filter(x => x.id !== id);
      p.shots.forEach(s => {
        s.props = (s.props || []).filter(y => y !== id);
      });
    },
    { rerender: true },
  );
}

// How many shots a deletion takes something off, said under the question.
const offShots = (n: number, who: "It" | "They") =>
  n ? `${who} come${who === "It" ? "s" : ""} off ${n} shot${n === 1 ? "" : "s"}.` : undefined;

// Deleting a prop asks first (Darkroom's own dialog), saying how many shots it comes off.
export async function confirmRemoveProp(p: Film, x: Prop) {
  const used = p.shots.filter(s => (s.props || []).includes(x.id)).length;
  const ok = await confirmDelete("prop", offShots(used, "It"));
  if (ok) removeProp(x.id);
}

// Take a character out of the film: off every shot too. Their sheets stay on disk. The lead can't be deleted: every
// shot that lists no one shows the lead.
export async function confirmRemoveCharacter(p: Film, id: string) {
  if (id === MAIN) return;
  const shots = p.shots.filter(s => (s.chars || []).includes(id) || (s.endChars || []).includes(id)).length;
  const ok = await confirmDelete("character", offShots(shots, "They"));
  if (!ok) return;
  edit(
    q => {
      q.cast = (q.cast || []).filter(c => String(c.id) !== id);
      for (const s of q.shots) {
        s.chars = (s.chars || []).filter(x => x !== id);
        s.endChars = (s.endChars || []).filter(x => x !== id);
      }
    },
    { rerender: true },
  );
}
