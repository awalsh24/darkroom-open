// "Save all, in order" on the Gemini kit: every picture to attach, saved one after another and named so a
// Downloads folder sorted by name lists them in the order Gemini needs them. Nothing to drag between tabs.
import { useState } from "react";
import { toast } from "../util.js";
import { assetUrl } from "../store.js";
import { kitFileName, type KitPicture } from "./kitFiles.js";

// A pause between saves, so the browser keeps them in order and doesn't drop any as a burst.
const SAVE_GAP_MS = 250;
// How long a saved picture's blob link is kept, so the browser has read it before it's freed.
const REVOKE_AFTER_MS = 10000;
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

// Saves one picture under the given name. Fetched first, so the name holds whatever the server sends.
async function savePicture(url: string, name: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const href = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), REVOKE_AFTER_MS);
}

// Returns how many were saved; stops at the first that fails and says which.
async function saveAll(kitKey: string, pics: KitPicture[], onProgress: (n: number) => void) {
  for (const [i, f] of pics.entries()) {
    onProgress(i + 1);
    try {
      await savePicture(assetUrl(f.file), kitFileName(kitKey, i, pics.length, f));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      toast(`Couldn't save picture ${i + 1} (${f.label}): ${why}. The ones before it are saved.`, { error: true });
      return i;
    }
    if (i < pics.length - 1) await pause(SAVE_GAP_MS);
  }
  return pics.length;
}

export function KitSaveAll({ kitKey, pics }: { kitKey: string; pics: KitPicture[] }) {
  const [saving, setSaving] = useState(0);
  const run = async () => {
    const done = await saveAll(kitKey, pics, setSaving);
    setSaving(0);
    if (done === pics.length) toast(`Saved ${done} pictures, numbered in the order to attach.`);
  };
  return (
    <button
      className="btn sm"
      onClick={run}
      disabled={saving > 0}
      title="Save every picture, numbered so they sort in the order to attach"
    >
      {saving ? `Saving ${saving} of ${pics.length}…` : "Save all, in order"}
    </button>
  );
}
