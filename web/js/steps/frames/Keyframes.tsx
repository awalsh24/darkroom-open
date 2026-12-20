// Key frames: when the Frames step is done.
import type { Film } from "../../../../shared/types.js";

// Every first frame approved, and every last frame a clip lands on.
export const keyframesDone = (p: Film) =>
  p.shots.length > 0 &&
  p.shots.every(s => s.frame.status === "approved" && (s.endFrame !== "own" || s.end.status === "approved"));
