// A location's helpers: when the settings are done, the pictures its prompt box sends, and changes from the page. Its
// views have their own actions (components/studio/viewActions.ts). The studio lays them out (components/studio/models/location.tsx).
import { realSettings } from "/shared/frames.js";
import { readFile, toast } from "../../util.js";
import { act, edit, P, projectPost } from "../../store.js";
import type { Film, Location } from "../../../../shared/types.js";

export const settingsDone = (p: Film) =>
  realSettings(p).length > 0 && realSettings(p).every(l => l.still.status === "approved");

// A picture uploaded for a location's prompt box to send, on its attach list with no role yet.
export async function uploadLocSheetRef(locId: string, file?: File) {
  if (!file || !file.type.startsWith("image/")) return toast("That file is not an image.", { error: true });
  const image = await readFile(file);
  return act(`locref:${locId}`, () => projectPost(`/locations/${encodeURIComponent(locId)}/sheet-refs`, { image }));
}

// A change to a location from the page (its name, notes, style, attach list…).
export function setLoc(locId: string, change: Partial<Location>) {
  edit(
    () => {
      const it = P().locations.find(x => x.id === locId);
      if (it) Object.assign(it, change);
    },
    { rerender: true },
  );
}
