// What the buttons on an image card do. Every action goes to the server; the server returns the project.
import {
  baseOf,
  isCopy,
  dependsOnPrevious,
  baseMissing,
  locWaitingText,
  needsPrompt,
  realSettings,
  styleFrameLocs,
  waitingText,
} from "/shared/frames.js";
import { isMidKind, midIndexOf } from "/shared/clips.js";
import { sizeOf } from "/shared/format.js";
import { get, post } from "../api.js";
import { copyWhenReady, readFile, toast } from "../util.js";
import { confirmDelete } from "../ui/confirmDelete.js";
import { track } from "../events.js";
import { act, assetUrl, edit, flush, locById, P, projectPost, render, shotById, state, target } from "../store.js";
import type { Film, ItemId, Kind, Location, Shot } from "../../../shared/types.js";
import { cropDataUrl } from "./ZoomPicker.js";
import { cropToFrame, pickClipBox } from "./crop.js";
import { openMoveTool, type MoveSegment } from "./MoveTool.js";
import { allLaunched, beginJob, newBatch, type Batch } from "../workspace/progress.js";
import { batchText, frameWorking } from "../workspace/status.js";
import { selectShot } from "../navigate.js";

const path = (kind: string, id: ItemId, what: string) => `/frames/${kind}/${encodeURIComponent(id)}/${what}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// What Copy for Gemini shows (components/studio/CopySheet.tsx): the prompt, whether it reached the clipboard, and the
// pictures to attach in order.
export interface GeminiKit {
  key: string;
  prompt: string;
  copied: boolean;
  files: { label: string; file: string | null }[];
}

export async function makeFrame(kind: Kind, id: ItemId) {
  const body: { mode: string; crop?: string } = { mode: "new" };
  if (kind === "kf" && baseOf(shotById(id)) === "zoom") {
    try {
      body.crop = await cropDataUrl(shotById(id));
    } catch (e) {
      toast(message(e), { error: true });
      return;
    }
  }
  return act(`${kind}:${id}`, () => projectPost(path(kind, id, "generate"), body));
}

// Returns true when the fix ran, so the box can be emptied; a failed fix keeps its text to try again.
export async function fixFrame(kind: Kind, id: ItemId, note: string) {
  if (!note.trim()) {
    toast("Type what should change, then click Apply fix.");
    return false;
  }
  return !!(await act(`${kind}:${id}`, () => projectPost(path(kind, id, "generate"), { mode: "edit", note })));
}

// The outcome of approve/unapprove/reject/unreject is already known from here - the server can't disagree, short of
// a race it reports as an error (which reload() in act()'s catch puts right) - so the button flips the moment it's
// clicked instead of waiting out the round trip (slower still when it's queued behind another action's own flush:
// "Approve stalls while something else is generating"). Re-reads target(kind, id) at call time, not before,
// since by the time this runs (after act()'s own await flush()) a concurrent action may have replaced the whole
// project object (store.ts mergeServer) and an earlier-captured frame reference would be stale.
const OPTIMISTIC_STATUS: Record<string, "approved" | "review"> = { approve: "approved", unapprove: "review" };
function actionOptimistic(kind: Kind, id: ItemId, action: string): (() => void) | undefined {
  if (action in OPTIMISTIC_STATUS) return () => (target(kind, id).frame.status = OPTIMISTIC_STATUS[action]);
  if (action === "unreject")
    return () => {
      const { frame } = target(kind, id);
      frame.rejected = null;
      frame.rejectReason = null;
    };
  return undefined;
}
export const frameAct = (kind: Kind, id: ItemId, action: string, file?: string) =>
  act(`${kind}:${id}`, () => projectPost(path(kind, id, "action"), { action, file }), {
    optimistic: actionOptimistic(kind, id, action),
  });

// Reject carries its reason in the same request (December): the server refuses an empty one, so there's never a
// state where something is rejected with no record of why.
export const rejectFrame = (kind: Kind, id: ItemId, reason: string) =>
  act(`${kind}:${id}`, () => projectPost(path(kind, id, "action"), { action: "reject", reason }), {
    optimistic: () => {
      const { frame } = target(kind, id);
      frame.status = "review";
      frame.rejected = frame.file;
      frame.rejectReason = { reason };
    },
  });

export const setStyleRef = (kind: Kind, id: ItemId) =>
  act("styleRef", () => projectPost("/style-ref", { kind, itemId: id })).then(() =>
    toast(P().styleRef ? "New images will match this one's style and color grading." : "Style reference cleared."),
  );

// Turn a shot's own last frame on or off (the image itself is kept in history).
export const setEndFrame = (id: ItemId, v: Shot["endFrame"]) =>
  edit(
    () => {
      const s = shotById(id);
      s.endFrame = v;
      s.endSource = v;
    },
    { rerender: true },
  );

export function revertPrompt(kind: Kind, id: ItemId) {
  const { item, frame } = target(kind, id);
  edit(
    () => {
      if (kind === "end") (item as Shot).endPrompt = frame.promptUsed || "";
      else if (isMidKind(kind)) (item as Shot).mid[midIndexOf(kind)].prompt = frame.promptUsed || "";
      else item.prompt = frame.promptUsed || "";
    },
    { rerender: true },
  );
}

// The ✕ on "Prompt changed" after approval: stays approved, the current prompt is now the approved one.
export const keepPrompt = (kind: Kind, id: ItemId) => frameAct(kind, id, "keep");

// Copy the exact prompt Generate would send, and open Copy for Gemini over the page with the pictures to attach.
// The copy worked: tell the server, which keeps an open record the next upload on this card closes. A slow or failed
// note never touches the copy itself.
function noteCopied(kind: Kind | "sheet" | "prop", id: ItemId, note = "") {
  track("prompt_copied", { kind, data: { itemId: String(id), fix: !!note } });
  post(`/api/projects/${P().id}${path(kind, id, "copied")}`, note ? { note } : {}).catch(e =>
    console.warn("Couldn't note the copy:", message(e)),
  );
}

// Resolves true when the prompt is on the clipboard, so a copy button can show ✓.
export async function copyPrompt(kind: Kind | "sheet" | "prop", id: ItemId): Promise<boolean> {
  try {
    // A frame that is a copy of its setting (or of the previous frame) has nothing to make in Gemini.
    if (kind === "kf" && isCopy(baseOf(shotById(id)))) {
      toast(
        shotById(id).noChar
          ? "Nothing to make in Gemini: this frame is the setting picture itself, with nobody added. Click Generate here (free)."
          : "Nothing to make in Gemini: this frame copies an earlier picture. Click Generate here (free).",
      );
      return false;
    }
    // The server builds the prompt from the saved film: save what was just typed first. The clipboard is claimed now,
    // inside the click, and filled when the prompt arrives (util.ts copyWhenReady).
    const fetched = flush().then(() => get(`/api/projects/${P().id}${path(kind, id, "prompt")}`));
    const copied = copyWhenReady(fetched.then(r => r.prompt));
    const r = await fetched;
    const ok = await copied;
    if (ok) noteCopied(kind, id);
    state.geminiKit = { key: `${kind}:${id}`, prompt: r.prompt, copied: ok, files: r.files || [] };
    render();
    return ok;
  } catch (e) {
    toast(message(e), { error: true });
    return false;
  }
}

// A fix for Gemini: this picture plus the short instruction typed in the Small fix box, with no style rules.
export async function copyFix(kind: Kind | "sheet" | "prop", id: ItemId, typed: string): Promise<boolean> {
  const note = typed.trim();
  if (!note) {
    toast("Type what should change first.");
    return false;
  }
  try {
    const fetched = flush().then(() =>
      get(`/api/projects/${P().id}${path(kind, id, "prompt")}?note=${encodeURIComponent(note)}`),
    );
    const copied = copyWhenReady(fetched.then(r => r.prompt));
    const r = await fetched;
    const ok = await copied;
    if (ok) noteCopied(kind, id, note);
    state.geminiKit = { key: `fix:${kind}:${id}`, prompt: r.prompt, copied: ok, files: r.files || [] };
    render();
    return ok;
  } catch (e) {
    toast(message(e), { error: true });
    return false;
  }
}

export function closeKit() {
  state.geminiKit = null;
  render();
}

// "set:<id>" moves the frame into that setting and starts from its picture; anything else is the base itself.
export function pickBase(id: ItemId, v: string) {
  edit(
    () => {
      const s = shotById(id);
      if (v.startsWith("set:")) {
        s.loc = v.slice(4);
        s.base = "loc";
      } else s.base = v;
    },
    { rerender: true },
  );
}

// A frame's continuity picture: "none", "prev" (the shot before) or "shot:<id>" (an earlier shot).
export const setContRef = (id: ItemId, v: string) =>
  edit(
    () => {
      shotById(id).contRef = v;
    },
    { rerender: true },
  );

export function addShotRef(id: ItemId, file: string) {
  state.refPicker = null;
  edit(
    () => {
      const s = shotById(id);
      s.refs = [...(s.refs || []), { file, caption: "" }];
    },
    { rerender: true },
  );
}

export const removeShotRef = (id: ItemId, file: string) =>
  edit(
    () => {
      const s = shotById(id);
      s.refs = (s.refs || []).filter(r => r.file !== file);
    },
    { rerender: true },
  );

export function setShotRefCaption(id: ItemId, file: string, caption: string) {
  const r = (shotById(id).refs || []).find(x => x.file === file);
  if (r)
    edit(
      () => {
        r.caption = caption;
      },
      { rerender: true },
    );
}

export async function uploadShotRef(id: ItemId, f?: File) {
  if (!f || !f.type.startsWith("image/")) return;
  const image = await readFile(f);
  return act(`kf:${id}`, () => projectPost(`/shots/${encodeURIComponent(id)}/refs`, { image }));
}

// Crop to the film's exact frame shape; saved as a new version, the old picture stays in Earlier versions.
export async function cropFrame(kind: Kind, id: ItemId) {
  const { frame } = target(kind, id),
    f = sizeOf(P());
  // A picture that is itself a crop opens on its original, with the box where it was, so the crop can be redone.
  const again = frame.crop && frame.crop.file === frame.file ? frame.crop : null;
  const from = again ? again.from : frame.file || "";
  let out;
  try {
    out = await cropToFrame(assetUrl(from), f, (again?.box as never) || null);
  } catch (e) {
    return toast(message(e), { error: true });
  }
  if (!out) return;
  const { image, box } = out;
  return act(`${kind}:${id}`, () =>
    projectPost(path(kind, id, "upload"), { image, label: "Cropped", crop: { from, box } }),
  );
}

// Crop a clip to the film's exact frame shape, the same idea as cropFrame but ffmpeg's doing the actual crop,
// server-side, on the whole clip - saved as a new take, the old clip stays in Earlier versions (the clip strip's
// ‹ › stepper).
export async function cropClip(id: ItemId) {
  const { clip } = shotById(id),
    f = sizeOf(P());
  // A clip that is itself a crop opens on its original, with the box where it was, so the crop can be redone.
  const again = clip.crop && clip.crop.file === clip.file ? clip.crop : null;
  const from = again ? again.from : clip.file || "";
  let box;
  try {
    box = await pickClipBox(assetUrl(from), f, (again?.box as never) || null);
  } catch (e) {
    return toast(message(e), { error: true });
  }
  if (!box) return;
  return act(`clip:${id}`, () => projectPost(`/clips/${id}/crop`, { from, box }));
}

// Move something inside a picture: direct manipulation on the picture itself, like Crop. Finding the
// thing (Segment) is cheap and doesn't touch the frame, so it runs outside act()/busy; only the final Apply (the
// paid erase + place + optional blend) goes through act(), the same as every other change to this card.
async function previewMove(
  kind: Kind,
  id: ItemId,
  sel: { point?: { x: number; y: number }; word?: string },
): Promise<MoveSegment | null> {
  const r = await projectPost(path(kind, id, "segment"), sel);
  return { maskFile: r.maskFile, maskUrl: assetUrl(r.maskFile), box: r.box };
}

export async function moveFrame(kind: Kind, id: ItemId) {
  const { frame } = target(kind, id);
  if (!frame.file) return toast("There is no picture to move anything on yet.");
  const expectedFile = frame.file,
    expectedRev = frame.rev;
  let out;
  try {
    out = await openMoveTool(assetUrl(frame.file), sel => previewMove(kind, id, sel));
  } catch (e) {
    return toast(message(e), { error: true });
  }
  if (!out) return;
  return act(`${kind}:${id}`, () => projectPost(path(kind, id, "move"), { ...out, expectedFile, expectedRev }));
}

export async function uploadInto(kind: Kind, id: ItemId, file?: File) {
  if (!file || !file.type.startsWith("image/")) return toast("That file is not an image.", { error: true });
  const image = await readFile(file);
  return act(`${kind}:${id}`, () => projectPost(path(kind, id, "upload"), { image }));
}

// A shot's last frame, from the Animate step or the frame that waits on it.
export async function endFrameAct(id: ItemId, what: string, file?: string) {
  const before = shotById(id).end.file;
  const r = await act(`end:${id}`, () => projectPost(`/clips/${id}/end-frame`, { action: what, image: file }));
  if (r && what === "clear" && before)
    toast("Last frame removed.", {
      undo: () => act(`end:${id}`, () => projectPost(`/clips/${id}/end-frame`, { action: "use", image: before })),
    });
}

export const setPromptText = (kind: Kind, id: ItemId, value: string) =>
  edit(
    () => {
      if (kind === "loc") locById(id).prompt = value;
      else if (kind === "end") shotById(id).endPrompt = value;
      else if (isMidKind(kind)) shotById(id).mid[midIndexOf(kind)].prompt = value;
      else shotById(id).prompt = value;
    },
    { rerender: true },
  );

// Add a new, empty middle frame at `at` in the chain; the server allocates it (projects.ts addMidFrame),
// since the page save never writes a middle frame's file-backed content.
export const addMidFrame = (id: ItemId, at: number) => act(`shot:${id}`, () => projectPost(`/shots/${id}/mid`, { at }));

// The chain icon: link or unlink one middle frame. Unlinking only skips it for Animate — the picture and
// every other linked frame stay exactly as they are.
export const setMidLinked = (id: ItemId, index: number, linked: boolean) =>
  edit(
    () => {
      shotById(id).mid[index].chainLinked = linked;
    },
    { rerender: true },
  );

// The tile's own ✕: a real delete, unlike the chain-link's unlink above. The array entry and its
// pictures go for good; the server allocates this too, since a page save never shrinks shot.mid (projects.ts
// deleteMidFrame).
export async function deleteMidFrame(id: ItemId, index: number) {
  const f = shotById(id).mid[index];
  if (f?.file && !(await confirmDelete("middle frame"))) return;
  return act(`shot:${id}`, () => projectPost(`/shots/${encodeURIComponent(id)}/mid/${index}/delete`));
}

// A shot's own last frame, deleted for real: unlike unlinking it (the chain-link icon, which keeps the
// picture to link back in), this can't be undone the same way - a new one has to be drawn or added again.
export async function deleteEndFrame(id: ItemId) {
  const s = shotById(id);
  if (s.end.file && !(await confirmDelete("last frame"))) return;
  return act(`shot:${id}`, () => projectPost(`/shots/${encodeURIComponent(id)}/end/delete`));
}

// The chain-link control between two adjacent shots in the strip: the later shot's already-built frame becomes the
// earlier shot's last frame - reassigned, not copied, so the later shot goes back to empty (it needs a new first
// frame of its own, the same as any other empty frame; nothing redraws it automatically).
export async function useFollowingAsEnd(id: ItemId, followingId: ItemId) {
  return act(`shot:${id}`, () =>
    projectPost(`/shots/${encodeURIComponent(id)}/use-following-as-end`, { following: followingId }),
  );
}

// A full copy of a shot right after it, picture included (server-trusted, same as above: a page save can't carry a
// new shot's file-backed fields). Opens the copy once it's back - its position is deterministic (right after the
// original), so no extra round trip is needed to find it.
export async function duplicateShot(id: ItemId) {
  const i = P().shots.findIndex(s => String(s.id) === String(id));
  const r = await act(`shot:${id}`, () => projectPost(`/shots/${encodeURIComponent(id)}/duplicate`));
  const copy = r && i >= 0 ? P().shots[i + 1] : null;
  if (copy) selectShot(copy.id);
}

// A "do them all" run, shown on its button from the click on (workspace/progress.ts). `run` calls begin(id) as each
// job starts. A click while the same run is still going does nothing.
export async function runBatch(
  key: string,
  total: number,
  isWorking: (id: string) => boolean,
  run: (begin: (id: ItemId) => void) => Promise<void>,
): Promise<boolean> {
  if (batchText(key, isWorking)) return false;
  const put = (b: Batch) => {
    state.batches = { ...state.batches, [key]: b };
    render();
  };
  put(newBatch(total));
  try {
    await run(id => put(beginJob(state.batches[key] || newBatch(total), id)));
  } finally {
    // Every job may already be done and the run forgotten (batchText): then there is nothing left to mark.
    const b = state.batches[key];
    if (b) put(allLaunched(b));
  }
  return true;
}

// Fill every empty frame: independent ones three at a time, then the ones that build on an earlier frame, in order.
export async function fillAll(kind: "kf") {
  const p = P(),
    key = `fill:${kind}`,
    isWorking = frameWorking(kind);
  const ids = p.shots.filter(s => s.frame.status === "empty" && !needsPrompt("kf", s)).map(s => s.id);
  const indep = ids.filter(id => !dependsOnPrevious(baseOf(shotById(id))) && !waitingText(p, shotById(id)));
  const dep = ids.filter(id => !indep.includes(id));
  const ran = await runBatch(key, ids.length, isWorking, async begin => {
    await pool(indep, id => {
      begin(id);
      return makeFrame("kf", id);
    });
    for (const id of dep) {
      if (!shotById(id) || baseMissing(P(), shotById(id)) || waitingText(P(), shotById(id))) continue;
      begin(id);
      await makeFrame("kf", id);
    }
  });
  if (!ran) return;
  const left = P().shots.filter(s => s.frame.status === "empty").length;
  toast(
    left
      ? `${left} shot${left === 1 ? "" : "s"} still empty: they wait on an earlier frame's approval or hit an error.`
      : "Every shot has a frame. Review and approve.",
  );
}

// Fill every empty location in a list: independent ones (and angles whose main is already approved) three at a
// time, then the angles still waiting on their main's approval, in order - the same shape as fillAll's shot chain.
// Settings and style frames each call this with their own list and batch key, so one's run never also fires the
// other's pictures.
async function fillSettings(list: (p: Film) => Location[], key: string, noun: string) {
  const p = P(),
    isWorking = frameWorking("loc");
  const ids = list(p)
    .filter(l => l.still.status === "empty" && !needsPrompt("loc", l))
    .map(l => l.id);
  const indep = ids.filter(id => !locWaitingText(p, locById(id)));
  const dep = ids.filter(id => !indep.includes(id));
  const ran = await runBatch(key, ids.length, isWorking, async begin => {
    await pool(indep, id => {
      begin(id);
      return makeFrame("loc", id);
    });
    for (const id of dep) {
      const l = locById(id);
      if (!l || locWaitingText(P(), l)) continue;
      begin(id);
      await makeFrame("loc", id);
    }
  });
  if (!ran) return;
  const left = list(P()).filter(l => l.still.status === "empty").length;
  toast(
    left
      ? `${left} ${noun}${left === 1 ? "" : "s"} still empty: they wait on their main setting's approval or hit an error.`
      : `Every ${noun} has a picture. Review and approve.`,
  );
}
export const fillLocations = () => fillSettings(realSettings, "fill:loc", "location");
export const fillStyleFrames = () => fillSettings(styleFrameLocs, "fill:style", "style frame");

// Run fn over ids, n at a time.
export async function pool<T>(ids: T[], fn: (id: T) => Promise<unknown>, n = 3) {
  const queue = [...ids];
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (queue.length) await fn(queue.shift() as T);
    }),
  );
}

export function approveAll() {
  // Key frames include each shot's own last frame.
  const list: [Kind, ItemId, string][] = P().shots.flatMap(s => [
    ["kf", s.id, s.frame.status] as [Kind, ItemId, string],
    ...(s.endFrame === "own" ? [["end", s.id, s.end.status] as [Kind, ItemId, string]] : []),
  ]);
  return Promise.all(
    list
      .filter(([, , status]) => status === "review")
      .map(([k, id]) => act(null, () => projectPost(path(k, id, "action"), { action: "approve" }))),
  );
}

// Fill-all cost: only frames that will be generated, not free copies.
export function fillCost() {
  const r = state.health?.rates.image || 0.034,
    p = P();
  const empty = p.shots.filter(s => s.frame.status === "empty" && !needsPrompt("kf", s));
  const paid = empty.filter(s => !isCopy(baseOf(s))).length;
  return { n: empty.length, paid, cost: paid * r };
}
