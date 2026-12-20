// "N to review" in every bottom strip's header, scoped per page: the count and the filter
// now look only at what the current page's strip actually shows — a shot's frame chain on Frames, its clip on
// Animate — never the whole film's total. Locations and Characters compute their own count straight from the
// items their AssetStrip is already showing (see AssetStrip.tsx), so this file only covers ShotTimeline's shots.
import { midKindAt } from "/shared/clips.js";
import type { Film, Shot } from "../../../shared/types.js";
import { clipStatus, pictureStatus } from "./status.js";
import { render, state } from "../store.js";

// What ShotTimeline's strip is reviewing: the shot's frame chain (Frames) or its clip (Animate). Never both — a
// clip waiting on review has nothing to do with the "N to review" shown on Frames, and vice versa.
export type ShotReviewScope = "picture" | "clip";

// One shot is one tile in ShotTimeline, so filtering there is at this granularity: true if the part of the shot
// this strip is responsible for — its frame chain, or its clip — still needs review.
export function shotNeedsReview(scope: ShotReviewScope, s: Shot): boolean {
  if (scope === "clip") return clipStatus(s) === "review";
  if (pictureStatus("kf", s, s.frame) === "review") return true;
  if (s.mid.some((f, i) => pictureStatus(midKindAt(i), s, f) === "review")) return true;
  return s.endFrame === "own" && pictureStatus("end", s, s.end) === "review";
}

export function shotReviewCount(p: Film, scope: ShotReviewScope): number {
  if (scope === "clip") return p.shots.filter(s => clipStatus(s) === "review").length;
  let n = 0;
  for (const s of p.shots) {
    if (pictureStatus("kf", s, s.frame) === "review") n++;
    s.mid.forEach((f, i) => {
      if (pictureStatus(midKindAt(i), s, f) === "review") n++;
    });
    if (s.endFrame === "own" && pictureStatus("end", s, s.end) === "review") n++;
  }
  return n;
}

export const reviewFilterOn = () => !!state.reviewFilter;
export function toggleReviewFilter() {
  state.reviewFilter = !state.reviewFilter;
  render();
}
