// The studio for whatever is picked: each kind's model, laid out by the one Studio, or the view open on it. A
// kind that moves onto the studio adds its model here and nowhere else.
import { useFilm, useStore } from "../../react/useFilm.js";
import { isMidKind, midIndexOf } from "/shared/clips.js";
import { Studio } from "./Studio.js";
import { locationModel, locRow } from "./models/location.js";
import { charRow, sheetModel } from "./models/sheet.js";
import { openViewOf, viewModel } from "./models/view.js";
import { endOpen, frameModel, midOpenIndex } from "./models/frame.js";
import { endModel } from "./models/end.js";
import { midModel } from "./models/mid.js";
import type { Kind } from "../../../../shared/types.js";

const GONE = {
  loc: "location",
  char: "character",
  prop: "prop",
  kf: "shot",
  end: "shot",
  mid0: "shot",
  mid1: "shot",
  mid2: "shot",
} as const;

export interface StudioTarget {
  kind: "loc" | "char" | "prop" | "kf" | "end" | Extract<Kind, "mid0" | "mid1" | "mid2">;
  id: string;
}

// A shot's start frame, its last frame, or one of its middle frames — whichever is open from the row under the
// picture, or named directly (Animate's side panel passes "end"/"mid0"/"mid1"/"mid2" straight through).
function frameStudio(p: Parameters<typeof frameModel>[0], busy: Set<string>, target: StudioTarget, inPanel?: boolean) {
  const mi = isMidKind(target.kind) ? midIndexOf(target.kind) : midOpenIndex(target.id);
  if (mi !== null) return midModel(p, busy, target.id, mi, { inPanel });
  if (target.kind === "end" || endOpen(target.id)) return endModel(p, busy, target.id, { inPanel });
  return frameModel(p, busy, target.id);
}

export function StudioFor({ target, inPanel }: { target: StudioTarget; inPanel?: boolean }) {
  const p = useFilm(),
    { busy } = useStore();
  // A view open on this character or location takes the studio; its row still shows the rest.
  const owner = target.kind === "loc" ? "loc" : target.kind === "char" ? "char" : null,
    view = owner ? openViewOf(owner, target.id) : null,
    loc = p.locations.find(l => l.id === target.id);
  const m =
    target.kind === "kf" || target.kind === "end" || isMidKind(target.kind)
      ? frameStudio(p, busy, target, inPanel)
      : owner && view
        ? viewModel(p, busy, owner, target.id, view, open =>
            owner === "loc" && loc ? locRow(p, loc, !!inPanel, open) : charRow(p, target.id, open),
          )
        : target.kind === "loc"
          ? locationModel(p, busy, target.id, { inPanel })
          : sheetModel(p, busy, target.kind === "char" ? "sheet" : "prop", target.id);
  if (!m) return <p className="note">That {GONE[target.kind]} is gone.</p>;
  return <Studio key={m.id} model={m} inPanel={inPanel} />;
}
