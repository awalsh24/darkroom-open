# Feature 7: Edit step upgrades — bulk select, a track above Main, timeline resize

Plan only, Nov 24, 2026. Editor-UI-only; no server, no migration.

## What changes

Three small additions to the Edit step's timeline, all editing/arrangement tooling (never an edit decision):

1. Shift-click, Cmd-click and drag-a-box all multi-select clips, and dragging any one of a multi-selection moves the
   whole selection together.
2. A clip dragged above every track becomes its own new track directly above Main, and plays/exports from there.
3. The timeline panel's top edge can be dragged (and double-clicked to reset) to resize the panel, the same way the
   bottom strip's edge already does for its own height.

## Where this lives today

- `web/js/editor/Timeline.tsx` owns clip rendering, the ruler, track rows, and every pointer interaction: `onDown`
  dispatches to `scrub` (ruler), `boxSelect` (drag-select), `trimDrag` (clip edges) or `moveDrag` (drag to move).
  `moveDrag`'s `Plan` union (`"main" | "newTrack" | "move"`) decides, per pointer-move frame, whether a drop lands in
  the Main track's order, becomes a new track (via `edgeAt`, "above every row" or "below every row"), or is a free
  move; the commit happens in `change()` at pointer-up.
- `shared/edit.ts` holds the pure timeline rules used by the page, the server and the tests: `Track`, `EditItem`
  (already has `track: string`, no new field needed), `reorderMain`, `mainIndexAt`, `addTrack`, `freeTrack`,
  `itemsOn`. A picture track added by `addTrack` already sits above Main (`normalizeEdit`'s track order is
  `[...picture tracks, main, ...audio tracks]`), and both the live preview (`preview.ts`'s `drawOrder`) and the
  server's export (`server/services/editor.ts`, ffmpeg `overlay` filter, same bottom-up order) already composite
  every video track generically — not just Main.
- `web/js/workspace/stripSize.tsx` is the existing drag-an-edge-to-resize pattern: a CSS var on `:root`
  (`--timeline-h`), set from a pointer handle's `pointermove`, clamped, persisted to `localStorage`, restored once at
  startup (`applySavedStripHeight()` in `main.tsx`), reset on double-click. `.strip-handle` in `web/styles/app.css`
  is its look.

## Approach, per behavior

1. **Bulk select already mostly works** — `boxSelect` and the shift/cmd branch in `onDown` already build `S.sel`,
   and `moveDrag` already shifts every selected item by the same `dt`. The gap: `moveDrag`'s commit skips any
   selected item that's on Main entirely when the selection has more than one item (an `ids.length === 1` guard
   meant for the single-clip case), so a multi-select drag silently leaves a Main clip behind while the rest of the
   selection moves. Fix: generalize the existing "a Main clip dragged sideways reorders it" branch (it already calls
   `reorderMain`/`mainIndexAt`, which already accept multiple ids) to run for any number of selected Main clips, not
   just one, using the earliest-selected Main clip as the anchor for where the block lands. No new concept, no
   server change — just removing an arbitrary restriction on logic that already exists and is already covered by
   `reorderMain`/`mainIndexAt`'s existing tests in `test/edit.test.js`.
2. **Already works end to end** for a single dragged clip: `edgeAt` + the `"newTrack"` plan already calls
   `addTrack`, and both preview and export already render/composite any video track above Main. Verified by reading
   `preview.ts` and `server/services/editor.ts`; no code change needed here, just confirmation (see report).
3. **New code**: a small sibling module next to `stripSize.tsx` (same shape: a handle component, a clamp, a
   `localStorage` key, an `applySaved...` call from `main.tsx`) driving a new CSS var that `--ed-tl-h` becomes,
   rendered as a handle on `.ed-tl`'s top edge in `Timeline.tsx`. Mirrors the strip's pattern exactly (pointer
   capture, drag-to-resize, double-click to reset) rather than inventing a second resize interaction; skips the
   strip's collapse-to-a-bar behavior since nothing in the spec asks for collapsing the timeline.

## Non-changes

No `shared/types.ts` field, no SQL migration (`EditItem.track` already exists and already supports this), no
`server/` edits, no new engine concept — the engine still never names a look, story or film, and nothing here makes
an edit decision for the user.
