// One status per frame, per clip and per sheet, the same everywhere it shows (the timeline dots, the bin, the
// editor, the review count). Colors live in the stylesheet; this only decides which state applies.
import { changeReasons, promptChanged } from "/shared/frames.js";
import { motionChanged } from "/shared/clips.js";
import { locById, P, shotById, state } from "../store.js";
import type { Status } from "../ui/Media.js";
import type { Character, Frame, Kind, Picture, Prop, Shot } from "../../../shared/types.js";
import { batchLabel } from "./progress.js";
import { sheetPromptChanged } from "../components/studio/models/sheet.js";

interface Job {
  shotId: string;
  status: string;
}

export function pictureStatus(kind: Kind, item: Picture, frame: Frame): Status {
  if (state.busy.has(`${kind}:${item.id}`) || frame.status === "working") return "working";
  if (frame.error && !frame.file) return "failed";
  // An edit after approval stays approved: yellow, not the orange "out of date" every other change gets.
  if (frame.file && frame.status === "approved" && promptChanged(item, frame, kind)) return "changed";
  if (frame.file && changeReasons(P(), kind, item, frame).length) return "stale";
  if (frame.file && frame.rejected === frame.file) return "rejected";
  return frame.status;
}

export function clipStatus(s: Shot): Status {
  // A still has no clip to make, but still needs a look before the film counts as done: approved is green,
  // anything else is review, same as a real clip.
  if (s.tier === "still") return s.clip.status === "approved" ? "approved" : "review";
  const running = (state.jobs as Job[]).some(j => String(j.shotId) === String(s.id) && j.status === "running");
  if (running || s.clip.status === "working" || state.busy.has(`clip:${s.id}`)) return "working";
  if (s.clip.error && !s.clip.file) return "failed";
  if (s.clip.status === "approved" && motionChanged(s)) return "changed";
  if (s.clip.file && s.clip.rejected === s.clip.file) return "rejected";
  return s.clip.status;
}

// Whether one job of a "do them all" run is working: a setting or first frame being drawn, or a clip being made.
// An item removed while the run goes is simply not working.
export const frameWorking = (kind: "loc" | "kf") => (id: string) => {
  const item = kind === "loc" ? locById(id) : shotById(id);
  if (!item) return false;
  return pictureStatus(kind, item, kind === "loc" ? locById(id).still : shotById(id).frame) === "working";
};

export function clipWorking(id: string) {
  const s = shotById(id);
  return !!s && clipStatus(s) === "working";
}

// A character or prop sheet's status: no "working"/"failed" (a sheet draws like any other picture, through the same
// busy/error fields, but nothing here currently shows it mid-draw) — just empty, needs review, approved, or changed
// since it was approved. Pulled out of Characters' inline ternary so the review count reads the same rule.
export function sheetStatus(x: Character | Prop): Status {
  if (!x.sheet) return "empty";
  if (!x.locked) return "review";
  return sheetPromptChanged(x) ? "changed" : "approved";
}

// What a run's button says ("Starting 3 of 12…", "Making 12…"), or null once the run is over; a finished run is
// forgotten here, so the next click starts a fresh one.
export function batchText(key: string, isWorking: (id: string) => boolean): string | null {
  const b = state.batches[key],
    label = batchLabel(b, isWorking);
  if (b && !label) state.batches = Object.fromEntries(Object.entries(state.batches).filter(([k]) => k !== key));
  return label;
}
