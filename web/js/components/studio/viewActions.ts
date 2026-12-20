// What a view's buttons do, the same for a character's views and a location's: "+" adds an empty view and opens
// it in the studio; it is then uploaded, pasted, chosen from the film, or drawn from the sheet or the location's picture.
import { get, post } from "../../api.js";
import { act, flush, P, projectPost, render, state } from "../../store.js";
import { copyText, readFile, toast } from "../../util.js";
import type { ViewOwner } from "./models/view.js";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const viewBase = (owner: ViewOwner, id: string) => `/views/${owner}/${encodeURIComponent(id)}`;
const one = (owner: ViewOwner, id: string, viewId: string, what: string) =>
  `${viewBase(owner, id)}/${encodeURIComponent(viewId)}/${what}`;
export const viewKey = (owner: ViewOwner, id: string, viewId: string) => `${owner}:${id}:${viewId}`;
// Its busy key while it's being made or a picture goes in.
export const viewBusy = (owner: ViewOwner, id: string, viewId: string) => `view:${viewKey(owner, id, viewId)}`;

export function openView(owner: ViewOwner, id: string, viewId: string | null) {
  state.viewing = viewId ? viewKey(owner, id, viewId) : null;
  render();
}

// "+": a new, empty view, open at once.
export async function addView(owner: ViewOwner, id: string) {
  const viewId = `view-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  if (await act(`viewadd:${owner}:${id}`, () => projectPost(`${viewBase(owner, id)}/add`, { view: viewId })))
    openView(owner, id, viewId);
}

// A picture into a view, or (no view named: a file dropped on the row) as a new one.
export async function uploadView(owner: ViewOwner, id: string, file?: File, viewId?: string) {
  if (!file || !file.type.startsWith("image/")) return toast("That file is not an image.", { error: true });
  const image = await readFile(file);
  const key = viewId ? viewBusy(owner, id, viewId) : `viewadd:${owner}:${id}`;
  return act(key, () => projectPost(`${viewBase(owner, id)}/upload`, viewId ? { image, view: viewId } : { image }));
}

export const chooseView = (owner: ViewOwner, id: string, viewId: string, file: string) =>
  act(viewBusy(owner, id, viewId), () => projectPost(one(owner, id, viewId, "choose"), { file }));
export const useViewVersion = (owner: ViewOwner, id: string, viewId: string, file: string) =>
  act(viewBusy(owner, id, viewId), () => projectPost(one(owner, id, viewId, "use"), { file }));
export async function removeView(owner: ViewOwner, id: string, viewId: string) {
  if (state.viewing === viewKey(owner, id, viewId)) state.viewing = null;
  return act(viewBusy(owner, id, viewId), () => projectPost(one(owner, id, viewId, "remove"), {}));
}
// note: a change to the view as it is.
export const generateView = (owner: ViewOwner, id: string, viewId: string, note?: string) =>
  act(viewBusy(owner, id, viewId), () => projectPost(one(owner, id, viewId, "generate"), note ? { note } : {}));

// Copy for Gemini on a view: the prompt on the clipboard, the kit open with the pictures to attach.
export async function copyView(owner: ViewOwner, id: string, viewId: string, note = ""): Promise<boolean> {
  try {
    await flush(); // the server builds the prompt from the saved film
    const q = note.trim() ? `?note=${encodeURIComponent(note.trim())}` : "";
    const r = await get(`/api/projects/${P().id}${one(owner, id, viewId, "prompt")}${q}`);
    const ok = await copyText(r.prompt);
    if (ok)
      post(
        `/api/projects/${P().id}${one(owner, id, viewId, "copied")}`,
        note.trim() ? { note: note.trim() } : {},
      ).catch(e => console.warn("Couldn't note the copy:", message(e)));
    state.geminiKit = {
      key: `${note.trim() ? "fix:" : ""}view:${viewKey(owner, id, viewId)}`,
      prompt: r.prompt,
      copied: ok,
      files: r.files || [],
    };
    render();
    return ok;
  } catch (e) {
    toast(message(e), { error: true });
    return false;
  }
}
