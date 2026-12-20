// The Walkthrough's held edits: every change on its cards goes into a draft (walkDraft.ts) kept in
// state.walkDraft, apart from the film. Autosave and server replies only ever touch state.project, so they can't send or
// drop a held edit; Save lays the draft over the film as it is then and saves it once. Story keeps saving as you type.
import { edit, flush, P, render, state, syncUrl } from "../store.js";
import { confirmDeleteShot, shotInPlaceOf } from "../components/CardHead.js";
import { toast } from "../util.js";
import type { ItemId, Shot } from "../../../shared/types.js";
import {
  isDirty,
  merged,
  startDraft,
  withAdded,
  withArrivals,
  withChange,
  withMoved,
  withoutShot,
  type Draft,
} from "./walkDraft.js";

// Drafts of other films, set aside when the film changed under an open Walkthrough (browser Back to another film), so
// going back to that film brings its held edits back instead of dropping them. Only in this tab, like every held edit.
const setAside = new Map<string, Draft>();

// The draft for the open film, with any shot that arrived in the film since (another tab, a plan Load, a server push)
// taken in, so it edits like the rest. A draft never mixes two films' shots.
export function draft(): Draft {
  const p = P();
  let d = state.walkDraft;
  if (d && d.film !== p.id) {
    setAside.set(d.film, d);
    d = null;
  }
  if (!d) {
    d = setAside.get(p.id) || startDraft(p);
    setAside.delete(p.id);
  }
  state.walkDraft = withArrivals(d, p.shots);
  return state.walkDraft;
}
// The shot list the Walkthrough shows: the film as it is now, with the held edits over it.
export const heldShots = () => merged(P().shots, draft());
// Through draft(), so a draft set aside for this film is back (and arrivals taken in) before it's asked.
export const hasUnsaved = () => !!state.walkDraft && !!P() && isDirty(P().shots, draft());

const hold = (next: Draft) => {
  state.walkDraft = next;
  render();
};
export const holdChange = (id: ItemId, change: Partial<Shot>) => hold(withChange(draft(), id, change));
export const holdAdd = (after: ItemId, shot: Shot) => {
  hold(withAdded(draft(), after, shot));
  const n = heldShots().findIndex(s => String(s.id) === String(shot.id)) + 1;
  if (!n) return toast("That shot isn't in the list any more, so nothing was added.");
  toast(`Added shot ${n}. The shots after it move down one number. Save to keep it.`);
};
export const holdMove = (id: ItemId, target: ItemId, after: boolean) => hold(withMoved(draft(), id, target, after));
export async function holdDelete(it: Shot) {
  const n = heldShots().findIndex(s => String(s.id) === String(it.id)) + 1;
  if (!(await confirmDeleteShot(it, n))) return;
  hold(withoutShot(draft(), it.id));
}

export function openWalkthrough() {
  state.walkthrough = true;
  state.walkAsk = false;
  // Edits held on this film before it was left for another one come back.
  state.walkDraft = setAside.get(P().id) || startDraft(P());
  setAside.delete(P().id);
  render();
}

function close() {
  state.walkthrough = false;
  state.walkAsk = false;
  state.walkDraft = null;
  render();
}

// Write the held edits into the film and save now. The Walkthrough stays open on a fresh draft.
export async function saveWalkthrough() {
  const d = draft(),
    before = P().shots,
    next = merged(before, d),
    sel = state.shot,
    selAt = before.findIndex(s => String(s.id) === sel);
  edit(p => {
    p.shots = next;
  });
  // Frames and Animate show the selected shot; if it was removed here, the one in its place is selected instead.
  if (sel && !next.some(s => String(s.id) === sel)) {
    state.shot = shotInPlaceOf(Math.max(0, selAt), next);
    syncUrl("replace");
  }
  state.walkDraft = startDraft(P());
  render();
  await flush();
}

// What runs once the Walkthrough closes (✕ and Esc: nothing; a click on a shot's picture: opening it on Frames).
let afterClose: (() => void) | null = null;

// ✕, Esc, or leaving for another page. With nothing held it closes at once; otherwise it asks first.
export function requestClose(then?: () => void) {
  if (!hasUnsaved()) {
    close();
    then?.();
    return;
  }
  afterClose = then || null;
  state.walkAsk = true;
  render();
}

export async function answerClose(choice: "save" | "discard" | "cancel") {
  const then = afterClose;
  afterClose = null;
  if (choice === "cancel") {
    state.walkAsk = false;
    render();
    return;
  }
  if (choice === "save") await saveWalkthrough();
  close();
  then?.();
}
