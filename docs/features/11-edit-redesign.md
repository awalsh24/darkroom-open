# Feature 11: Edit page redesign — the front end

Plan, Dec 2 2026. UI-only, on `feature/edit-ui` (worktree `.claude/worktrees/edit-ui`), against `design/edit-redesign/`
(copied from `exports/edit-redesign/`). No `shared/`, `server/`, `mcp/` or database changes — built against the
contract at the bottom of the brief, typed locally in `web/js/editor/contract.ts`.

## What's there today (read before changing it)

- `web/js/editor/model.ts` — `S` (the editor's whole state: timeline, library, lines, selection, tab, save/undo).
  `Tab` is `"media" | "audio" | "text" | "voice"` today; becomes `"media" | "sounds" | "voices" | "text"`.
- `web/js/editor/Library.tsx` — the four-tab left panel. `MediaTab` already groups shots with a frame-chain
  disclosure (`▸ N` / `▾ N`, `LibItem.part`) — screenshot 1's "▸ N" badge and strip already exist; the grid is
  currently however many fit a flex-wrap row, not a fixed 4-column grid.
- `web/js/editor/Voice.tsx` (`VoicePanel`) — cast list + voice picker + lines list already exist, but lines and
  casting are both in one tab (becomes Voices: cast at top, script below) and voice choice lives on
  `S.t.voices` (the Timeline), not on the cast member.
- `web/js/editor/Inspector.tsx` — the right panel, already exactly the sections the brief wants (Timing, Sound,
  Transition, Picture, Camera move), already one-row-per-setting. No "new take" swap, no sound-item fields
  (prompt/regenerate/untie), no resize handle.
- `web/js/editor/Timeline.tsx` + `shared/edit.ts` — tracks, multi-select, drag-to-move/reorder/new-track,
  transitions, undo. Feature 7 (bulk select, drag-above-for-new-track, panel resize) is already built: `tlSize.tsx`
  is the existing resize-the-whole-panel-height handle (`EditTlHandle`), `moveDrag`'s "main" plan already handles
  multiple selected main-track clips. What's missing for this brief: role-based coloring, `Tie`, track header icons
  only, orphan styling — no new drag mechanics needed.
- `web/js/editor/libSize.tsx` — the left panel's width-resize handle. Bug to fix at the source: `.ed-left` in
  `web/styles/edit.css:191-203` is both the scrolling element and the handle's positioning parent, so the handle
  (`.ed-left-handle`) scrolls away with the content. Fix: `.ed-left` becomes a non-scrolling outer box; a new inner
  element takes `overflow: auto`. Same fix shape for the new right-panel handle.
- Top bar: `web/js/App.tsx`'s `Topbar` has `Walkthrough` (opens `WalkthroughOverlay`, a shot-by-shot list, not a
  player) and `Film settings`. "▶ Play" is new and is not Walkthrough — a real playback modal.
- `Character.voice?: unknown` (`shared/types.ts:313`) exists but is read nowhere — not the field the brief's
  `ttsVoice` will become; `contract.ts` defines `ttsVoice` fresh and falls back to `Timeline.voices` until the
  server field exists, per the brief.

## `web/js/editor/contract.ts`

One file, every field optional, every reader given a sensible default (role from origin, etc.), so it can be
swapped for `shared/` types later with no call-site changes:

```ts
export type SoundStatus = "draft" | "approved" | "rejected";
export type SoundRole = "voice" | "effect" | "room" | "music";
export interface EditItemX {
  tie?: { to: string; offset: number } | null;
  orphan?: boolean;
  role?: SoundRole;
  status?: SoundStatus;
  flag?: string | null;
  prompt?: string;
}
export interface CastVoice { id: string; name: string; owner?: string }
export function roleOf(item: { role?: SoundRole; origin?: string }): SoundRole { /* role ?? derive from origin */ }
```

`roleOf` is the one place "derive from origin" lives (`vo`→voice, `sfx`→effect, room beds→room, `song`/upload→music),
called from the library groups, the timeline's clip coloring and the Sounds tab — never duplicated.

**Routes this UI calls directly, no fallback** (decided Dec 2 — a separate server branch adds these and merges
first, so they exist by the time this merges; until then a call just 404s/errors normally):
- `POST /api/projects/:id/edit/items/:itemId/status` — body `{ status: "approved" | "rejected", reason?: string }`.
- `POST /api/projects/:id/cast/:charId/voice` — body `{ id, name, owner? }`. The brief's fallback to the existing
  `POST /edit/voices` is dropped; this is the only call the Voices tab's "Use" button makes.
- `POST /api/projects/:id/edit/sfx` — body `{ text: string, kind: "effect" | "room", at: number, tieTo?: string }`,
  returns the placed audio item. Backs "Describe a sound" (Enter submits, a spinner shows in the box while it
  works, success selects the new item, failure is the normal error toast). This route isn't in the original brief;
  the user specified its shape when asked what the box should do.

## Section by section

1. **Top bar / Edit bar.** Add a `▶ Play` `tool-btn` next to Walkthrough in `Topbar` (all pages, not just Edit).
   Edit's own bar (`web/js/steps/edit.tsx` or wherever the bar lives today — check before assuming) keeps title,
   save state, History, Export; move Shortcuts / "Start over from the shots" / CapCut folder into a new `⋯` menu
   (a small popover, same pattern as `FilmSettings`'s dialog or a plain `role="menu"` button group — pick whichever
   existing popover primitive `web/js/ui/` already has before building a new one).
2. **Proportions.** Shrink the preview column, grow the timeline's default height — a CSS/number change in
   `edit.css` and `tlSize.tsx`'s default, not new mechanics.
3. **Media tab.** Force the 4-column grid (`grid-template-columns: repeat(4, 1fr)` in place of the current
   flex-wrap) — `Library.tsx`'s `Group`/`ed-libgrid`. Badge and strip already work; verify drag-a-still-onto-timeline
   from inside the open strip (`LibCard` for a `part` item already renders with the same `useLibDrag`, so this may
   already work — confirm by testing, don't assume).
4. **Sounds tab** (new, replaces Audio tab name and reshapes it). "Describe a sound" box: calls `POST .../edit/sfx`
   on Enter (see contract above), spinner while it works, selects the new item on success, error toast on failure.
   Rows: role dot (`roleOf`), name, length, ✓/✗ calling `POST .../edit/items/:itemId/status` directly (no local
   state, no feature detection — a failing call just shows the error toast and leaves status unchanged), flag hover
   tooltip.
5. **Voices tab.** Split today's `Voice.tsx` into cast-at-top ("Use" calls `POST /api/projects/:id/cast/:charId/voice`
   directly, not the existing `POST /edit/voices` — `VoicePicker`'s `pick`/`chooseVoice` path changes to this one
   call, no fallback) and script-below, grouped by
   `scene` (`Shot.scene`, already on the type), each line editable in place (saves to `Shot.vo` — needs a save path;
   today Voice.tsx only reads `s.lines`, never writes a shot field, so this is new: likely the same per-film save
   `web/js/store.ts` uses elsewhere, not the Edit timeline's own debounced save). A dot per line for "has audio"
   reuses `takeFor` from `Voice.tsx`.
6. **Right panel follows selection.** Extend `Inspector.tsx`'s `ItemFields` with the new-take compare (needs: find
   the shot's current approved clip file from the library/film data — `LibItem.shotId` plus the shot's clip, cross-
   checked against `it.file`; "Swap in" keeps `in`/`out` clamped to the new file's `srcDur`, same id). Add a `Sound`
   branch (name, prompt from `EditItemX.prompt` falling back to the media entry's `text`, ↻ regenerate, length/volume/
   fades already exist as `Num` rows, tied-clip chip + Untie). Add a `Character` branch reusing `VoicePicker`. Keep
   "nothing selected" empty exactly as now.
7. **Both panels resize from the whole edge.** Fix `libSize.tsx`/`edit.css` per above; add a mirror `insSize.tsx`
   (or extend `libSize.tsx` to take a side param — prefer one small shared module over two near-duplicates, per
   DRY) for `.ed-right`, persisted the same way (`darkroom.editInsW`).
8. **Timeline re-skin.** `TrackHead` (`Timeline.tsx:287`): icon-only (eye / speaker) in place of the name, keep the
   mute/hide toggle. Default tracks (corrected Dec 2): the server branch creates real empty tracks on new timelines
   (2 picture above Main, 3 sound below) and migrates old films, so the UI never pads on top of real tracks — it
   only tops up to a minimum, counting real tracks first: if a timeline already has 2+ picture tracks, render none
   extra; if it has 1, render 1 placeholder; if 0, render 2. Same rule for sound, minimum 3. Placeholder rows aren't
   real `Track` entries and nothing is written to them. Color `Item` (`Timeline.tsx:240`) by `roleOf` for audio
   items. `Tie`: a toolbar button + key `T`, sets `EditItemX.tie` on the selected sound item when exactly one sound
   + one main-track clip are selected; link icon on tied items. Orphan (corrected Dec 2): styled straight from
   `EditItemX.orphan` (the server sets it and clears `tie` when the tied clip is deleted) — never computed
   client-side from `tie.to` failing to resolve, since by the time a tie is broken `tie` is already null.
9. **Frames page.** Wrap the picture + prompt in one card (CSS/layout only). Add the line row under the picture: ▶
   (disabled unless a timeline/library item with `origin: "vo"` for this shot exists), speaker, text with `[...]`
   stripped for display. Reuses the Edit module's audio playback primitives if that module is already loaded (see
   Play, below) or a plain `<audio>` element otherwise — simplest to just use a plain `Audio()` play like
   `Voice.tsx`'s preview button does, not the canvas-based `preview.ts` pipeline, since Frames has no timeline open.
10. **▶ Play.** New modal, open from the top bar on any page, via `import()` (decided Dec 2: lazy-load, not a
    normal top-level import) so pages that never open Play don't pull `editor/preview.ts`'s canvas pipeline into
    their bundle. When a film has an Edit timeline, playing it loads `editor/model.ts` + `editor/preview.ts` outside
    the Edit step (both are already timeline-shaped, not Edit-step-specific — reuse, not a new renderer). When it
    doesn't, a small new helper synthesizes a throwaway `Timeline` from `Film.shots` (each shot's clip, or its
    approved frame held for the shot's planned `dur`, plus `vo` lines) and feeds the same pipeline — this synthesis
    is new code, lives in `web/js/editor/` next to `model.ts` (not `shared/`, which is server-shared), and is the
    same "does this shot have audio" logic Frames' line-play button needs — one helper, not two. Segmented progress
    bar = one segment per shot (main-track clip count, or shot count when synthesized). ◀/▶ step by shot, Space
    pause, Esc close — standard key handling, same shape as `Timeline`'s existing key handling in `editor/` (check
    where those live before adding a second keydown listener).

## Non-changes

Nothing here touches generation, paste, export, posting, or what's sent to any provider. `shared/edit.ts`'s
`EditItem`/`Track`/rules are unchanged; everything new is additive and optional. `AssetEditor`, Story, Characters,
Locations, Post are untouched.

## Tested (Dec 2)

- `npm run check`'s pieces (prettier, tsc, eslint) are clean across every file this feature touched.
- `npm test`: one pre-existing failure, `sheet-generate.test.js`'s vertical-film sheet size — entirely
  server-side (`server/services/images.ts`, `server/prompts/compose.ts`), nothing this branch touched. Confirmed
  unrelated by reading the test; not investigated further since server/ is out of scope here.
- `npx playwright test` against the real app in Chrome (`npm run mock`, pointed at the e2e fixture film so there
  was real shot/clip/dialogue data to click through): `edit.spec.ts` (4/4), `frames-story.spec.ts` +
  `story-label.spec.ts` + `walkthrough-over.spec.ts` (12/12), `smoke.spec.ts` + `phone-width.spec.ts` +
  `frames-row-placement.spec.ts` + `route.spec.ts` (13/14), `app.spec.ts` (22/26). Every failure in the last two
  files is the same pre-existing issue: mock clip generation never resolves past "Making…" in this sandbox (an
  `ENOENT` in `server/providers/r2.ts`'s local blob cache, visible in the server logs), which also breaks
  `smoke.spec.ts`'s own core-flow test — a test this branch never touched and that doesn't go anywhere near Edit.
  Not a regression from this work.
- A fresh `test-film` build (e2e's own fixture) clicked through by hand in Chrome, screen by screen: both panels'
  resize handles work mid-scroll (the actual bug being fixed); the ⋯ menu; Picture/Camera move collapsed by
  default; the Sounds tab's "Describe a sound" fails with the normal error toast against the not-yet-real route,
  exactly as decided, rather than silently doing nothing or crashing; the Voices tab's Cast list correctly splits
  a matched character ("Main character") from an unmatched speaker ("HERO") into separate rows; Frames' card and
  line row render (scrolled below the fold on a 900px-tall window — true of the page before this redesign too);
  ▶ Play opens, plays, steps, pauses and closes with Escape, from both an ordinary page and from the Edit step
  itself, correctly restoring Edit's own live preview afterward (the one real conflict this branch anticipated).
- Not checked by hand: a true 9:16 film's Media/Sounds grids (the fixture film is 16:9; the 4-column grid's cards
  were visibly short and cramped at that aspect ratio with an uploaded extra file, since `.ed-lib-pic`'s existing
  `aspect-ratio: var(--ar, 16/9)` wasn't changed — likely fine on the vertical films Darkroom mostly makes, but
  worth a look on a real one).
- `e2e/edit-redesign.spec.ts` (new, 6 specs, all passing): tab switching, both panels resizing while scrolled, the
  right panel following the selection, Swap in (clamped to the new file's recorded take length), Tie/Untie, and
  ▶ Play opening/stepping/closing — sidesteps the mock-generation issue above by seeding fixture data directly
  (an uploaded wav for Tie; a second clip file plus a film-doc edit for Swap-in) rather than generating anything
  live. Writing these surfaced three real bugs, now fixed: clicking an already-multi-selected item doesn't narrow
  the selection to one (by design, matching drag) — Untie needs a clean single selection first; the Edit document
  isn't actually persisted until something real is saved to it, so the Swap-in fixture has to force one save
  before changing the film, or the next load just rebuilds a fresh cut from the (already updated) shots and never
  shows a mismatch; and reads of the saved document need to wait for "All changes saved" first, same as
  `edit.spec.ts` already does elsewhere.

## Testing

Playwright additions to `e2e/edit.spec.ts`'s existing patterns (read it before writing new specs, not assumed):
tab switching across the renamed tabs, opening a shot's frame strip and dragging a still onto the timeline, right
panel content following selection (clip / sound / character / none), panel resize surviving a scroll, Swap-in
keeping trim, Tie setting `EditItemX.tie` and clearing it as Untie, Play opening/stepping/closing on both a film
with and without an Edit timeline. `npm run check` before every commit; a full click-through against the six
screenshots before calling any section done, per the brief.

## Decisions (the user, Dec 2)

1. **No fallbacks, no local-only state for the three new routes.** `✓`/`✗` status and "Use" a voice call the
   contract routes directly (`/edit/items/:itemId/status`, `/cast/:charId/voice`); the brief's fallback to the
   existing `POST /edit/voices` is dropped entirely. A call made before the server branch merges just fails with
   the normal error toast — no feature detection, no hiding the buttons. Tests mock these three routes with
   Playwright's `page.route`, matching the contract shapes, so the UI is fully covered without the server branch
   landing first. (The server branch is expected to merge before this one.)
2. **Default tracks come from the server** (corrected Dec 2) — the server branch creates real empty tracks on new
   timelines and migrates old films; the UI only tops up to a minimum, counting real tracks first — see section 8.
3. **"Describe a sound" has a real contract now**: `POST /api/projects/:id/edit/sfx`, `{ text, kind, at, tieTo? }`
   — see the contract section above and section 4. This route is new (not in the original brief); the user specified
   it when asked.
4. **Play's renderer is `editor/preview.ts`, lazy-loaded** via `import()` when Play opens, not a top-level import —
   see section 10.
5. **Orphan is a server-set field** (corrected Dec 2), styled as-is, never computed client-side — see section 8.
6. **Editing a line on Voices saves to `Shot.vo` through the film's own save in `store.ts`** — a different document
   from the Edit timeline's debounced save (`model.ts`'s `queueSave`); shot text is page-owned.
7. **One small `Menu` primitive** goes in `web/js/ui/` for the `⋯` menu, reused rather than one-off; "Describe a
   sound" is a plain `<input>`, the same shape as Voices' voice search.
8. **Frames' line display strips `[...]` direction tags with one helper in `contract.ts`** (not inlined in the
   Frames component), so it's a single swap-out once the server branch adds the shared version.
9. **Scope cut, section 6 (Dec 2):** "A character (from Voices): the voice picker" in the right panel isn't built as
   a literal Inspector branch — the picker already renders inline right under the Cast list in `Voice.tsx`, fully
   working, and routing it through `S.sel`/`Inspector.tsx` instead would mean lifting `mine`/`usage` (the account's
   ElevenLabs voices and usage) out of `VoicePanel`'s local state into shared editor state so both components could
   read them, plus a second selection concept parallel to `S.sel` (timeline items) for "a cast row is selected" —
   a real architecture change for a mostly cosmetic difference (inline vs. right panel) when the picker already
   works where it is. Flag if this one matters enough to revisit.
10. **Regenerating a sound (Inspector) adds a new item rather than replacing in place**, and no "earlier versions"
    list is shown — there's no versions field for sounds in the contract or anywhere else yet, so "more than one
    exists" can't be detected. The old take stays on the timeline (nothing here deletes a placed sound); flag if a
    real versions field is coming so this isn't done twice.
11. **Frames' card wraps the whole `Studio` (picture + prompt + every field), and the line sits below both of its
    columns**, not strictly under only the picture — `Studio.tsx` (shared with Locations, Characters and every
    other editor) lays out picture and prompt as a two-column grid with nothing to inject a third element "under
    the picture" specifically without changing that shared component for every page that uses it. Wrapping
    `StudioFor` in a new `.frames-card` and putting the line after it, inside the same card, keeps `Studio.tsx`
    untouched — matches the brief's "don't copy their structure," but flag if it has to sit exactly under the
    picture.
12. **The line's "has audio" check does its own small `GET /edit` fetch** rather than loading the whole Edit
    module (`editor/model.ts`'s `S`) onto the Frames page — that module's polling, revision tracking and undo
    history don't belong on a page that never opens the Edit step. One extra request per shot shown, accepted as
    the cost of not coupling the two.
13. **Play never needed a "no cut yet" synthesis path after all.** `editor.ts`'s own comment confirms it: the
    server lays every shot out, whole and in order, the first time a film's Edit document is read, and keeps that
    until the user cuts it themselves — so `GET /edit` always returns a real, playable timeline, even for a film that's
    never opened the Edit step. Play (`web/js/workspace/Play.tsx`) just loads `editor/model.ts` + `editor/preview.ts`
    (lazily, via `import()`, wired from `App.tsx`'s new `LazyPlay`) and plays `S.t` directly; the brief's "otherwise
    the shots in order" branch turned out to already be the server's job, not a second renderer to build here.
    One real wrinkle, handled: opening Play while already on the Edit step would otherwise steal the one shared
    canvas from the Edit page's own live preview (`preview.ts` has exactly one mount target) and leave it blank
    after closing — Play's cleanup re-mounts onto `.ed-canvas`/`.ed-media` if they're still in the DOM. Play's
    dialog also carries `data-modal` (the same attribute `WalkthroughOverlay` uses), which is what already makes
    the Edit step's own global keydown handler step aside — without it, a Space or arrow key while Play is open
    over the Edit step would be handled twice (Play's own handler and the Edit page's).
