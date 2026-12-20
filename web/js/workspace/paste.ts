// Pasting a picture straight in: copy an image in the Gemini app (right-click, Copy image), then press Cmd+V or
// "Paste image". It goes wherever you're working: the side panel's picture, else the shot on Frames, else the item
// selected on Locations or Characters. Uploads go through the same routes as dropping a file.
import { stepKey } from "/shared/steps.js";
import { P, state } from "../store.js";
import { hideToast, toast } from "../util.js";
import { uploadInto } from "../components/frameActions.js";
import { uploadCharacter, uploadPropSheet } from "../steps/characters.js";
import { currentShot } from "./actions.js";
import { uploadView } from "../components/studio/viewActions.js";
import { endOpenShot, midOpenIndex, midOpenShot } from "../components/studio/models/frame.js";
import type { ViewOwner } from "../components/studio/models/view.js";
import type { MidKind } from "/shared/clips.js";

// A view's id is "<owner>:<owner id>:<view id>" (state.viewing).
export type PasteTarget = { kind: "kf" | "loc" | "end" | "char" | "prop" | "view" | MidKind; id: string };

export function pasteTarget(): PasteTarget | null {
  const end = endOpenShot(); // a shot's last frame open on Frames
  const mid = midOpenShot(); // one of a shot's middle frames open on Frames
  if (end && !state.panel) return { kind: "end", id: end };
  if (mid && !state.panel) return { kind: `mid${midOpenIndex(mid)}` as MidKind, id: mid };
  if (state.viewing && !end && !mid) return { kind: "view", id: state.viewing };
  if (state.panel) return state.panel;
  const p = P(),
    step = stepKey(p.ui.step);
  if (step === "frames") {
    const s = currentShot(p);
    return s ? { kind: "kf", id: String(s.id) } : null;
  }
  const pick = state.pick[step];
  if ((step === "locations" || step === "characters") && pick) {
    const [kind, id] = pick.split(/:(.*)/);
    return { kind: kind as PasteTarget["kind"], id };
  }
  return null;
}

// Clears a lingering clipboard error itself: nothing else does, since a plain upload is silent on success.
export async function uploadTo(t: PasteTarget, file: File) {
  let r;
  if (t.kind === "view") {
    const [owner, id, viewId] = t.id.split(":");
    r = await uploadView(owner as ViewOwner, id, file, viewId);
  } else if (t.kind === "char") r = await uploadCharacter(file, t.id);
  else if (t.kind === "prop") r = await uploadPropSheet(t.id, file);
  else r = await uploadInto(t.kind, t.id, file);
  if (r) hideToast();
  return r;
}

// The "Paste image" button: reads the clipboard (the browser asks the first time).
export async function pasteFromClipboard(t: PasteTarget) {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(x => x.startsWith("image/"));
      if (!type) continue;
      const blob = await item.getType(type);
      return uploadTo(t, new File([blob], `pasted.${type.split("/")[1] || "png"}`, { type }));
    }
    toast("There's no picture on the clipboard. Copy an image first (in Gemini: right-click it, Copy image).", {
      error: true,
    });
  } catch {
    toast("The browser didn't allow reading the clipboard. Press Cmd+V instead.", { error: true });
  }
}

// Cmd+V anywhere outside a text box.
export function bindPaste() {
  document.addEventListener("paste", e => {
    const el = document.activeElement as HTMLElement | null;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith("image/"));
    if (!file || !P()) return;
    const t = pasteTarget();
    if (!t) return toast("Open a picture first (a shot on Frames, or one in the side panel), then paste.");
    e.preventDefault();
    uploadTo(t, file);
  });
}
