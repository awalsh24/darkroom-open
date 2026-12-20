# Feature 6: "N to review" on the bottom strip

Plan, Nov 24, 2026. Small, web-only (`web/js/`, `web/styles/app.css`); no server or schema change.

## Approval status already in the data model

Nothing new is invented. Darkroom already marks every made thing as reviewed or not:

- A `Frame` (a location's still, a shot's start frame, its middle frames, its last frame) and a `Clip` each carry
  `status: "empty" | "working" | "review" | "approved"` (`shared/types.ts`). `"review"` is "made, not yet approved" —
  exactly what the spec calls unapproved.
- A character or prop sheet has no `status` field; it uses `sheet: string | null` (has one made) and
  `locked: boolean` (approved). `look.tsx` already computes this inline as a ternary
  (`!sheet ? "empty" : !locked ? "review" : ... "changed" : "approved"`).
- `web/js/workspace/status.ts` turns the raw field into the `Status` the dots show (`pictureStatus`, `clipStatus`),
  layering in "working"/"failed"/"stale"/"changed" for display. Its own header comment: "the same everywhere it
  shows." The count in this feature reuses these functions rather than re-reading the raw fields, so "N to review"
  always matches the yellow "Needs review" dots already on screen, including a frame that's also gone stale.
- `p.approvals` (`beats`/`settings`/`keyframes`) is a different, unrelated concept: a one-time whole-stage gate
  ("Frames approved, go to Animate"), not a per-item status. Not used here.

## What changes

- **`web/js/workspace/status.ts`**: pull `look.tsx`'s inline sheet ternary out into one exported `sheetStatus()`,
  so the count (and `look.tsx`) read the same place instead of two copies of the same rule.
- **`web/js/workspace/review.ts`** (new): `reviewCount(film)` — walks every shot's frame, middle frames, last frame
  and clip, every location's still, and every character/prop sheet, counting how many compute to `"review"`.
  `shotNeedsReview(shot)` — true if any part of that shot does (one shot = one tile in `ShotTimeline`, so filtering
  is at that granularity). Also the one `state.reviewFilter` boolean and its toggle.
- **`web/js/workspace/ReviewBadge.tsx`** (new): the "N to review" button. Hidden at zero — the same rule
  `BulkBar` already uses for its own "Approve N in review" ("Approve 3 in review" style action vanishes at zero;
  nothing sits around saying "0 of 0") — except it stays visible while the filter is on, so turning it back off is
  never a dead end.
- **`web/js/workspace/ShotTimeline.tsx`** and **`web/js/workspace/AssetStrip.tsx`**: render `<ReviewBadge />` in the
  header, and when `state.reviewFilter` is on, show only the tiles whose status is `"review"` (`shotNeedsReview` for
  shots; `item.mark.status === "review"` for `AssetStrip`'s tiles, including dropping an empty group's "+" add
  tile — adding isn't part of "show only unapproved items").
- **`web/js/store.ts`**: add the one `reviewFilter: boolean` field next to the rest of this tab's view-only state
  (`panel`, `pick`, …) — never saved to the film.
- Touch `web/js/steps/look.tsx` only to swap its two inline ternaries for `sheetStatus()` (no behavior change).

## Not doing

No new settings, no per-type breakdown, no second control — the header count is the entire surface. No server
route: the film is already loaded client-side, so the count is computed in the browser. No migration: nothing here
needs a column: review status already lives in fields `normalize()` already fills in.
