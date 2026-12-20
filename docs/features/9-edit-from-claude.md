# Feature 9: Claude edits the cut on request

Built Dec 1, 2026, on `feature/edit-mcp`. Migration: one new table, `edit_history` (schema version bump in
`server/store/db.ts`; production needs `npm run db:migrate` before this ships).

## What this is

Until now Claude's MCP tools could place a first audio draft on its own tracks (feature 8), but couldn't read or
change the Edit timeline itself. This gives Claude real read and write access to the cut — `get_edit`,
`edit_timeline`, `fit_audio`, and three render-check tools — but only when the user asks, exactly as asked, checking
the result with a render before and after. It doesn't decide a cut on its own initiative, only carries out the
one it's told. `docs/claude-playbook.md` section 1 and its headline rule were updated to say so; the old audio-only
exception (feature 8) now reads as the narrower case of this one.

## Design

**Storage** (`server/store/films.ts`, `server/store/db.ts`): the Edit timeline lived in a single JSONB row per
film with no history and no real concurrency check — `saveTimeline` always accepted whatever the client sent and
blindly bumped `rev`. Two things needed building, not just wiring:

- **A real revision check.** `writeEditDoc` now locks the row (`SELECT ... FOR UPDATE`) inside a transaction,
  compares the caller's `baseRev` against what's actually there, and refuses (`EditConflictError`, HTTP 409)
  naming the real current revision if they don't match — the same guarantee `saveFilmDoc` already gave the film
  document itself. `baseRev` is always a number, never null: a film with no Edit timeline row yet reports `rev: 0`
  (real rows start at 1, so 0 unambiguously means "nothing written"), and every caller — the page's own save,
  `edit_timeline`, `fit_audio`, and the lower-level helpers (`receiveMedia`, `setVoice`, `makeVoice`,
  `makeAudioDraft`) — passes what it just read.
- **A real, persisted history.** `edit_history(film, rev, by, label, doc, at)` gets one row per write, inside the
  same transaction as the write itself, labeled and attributed (`aidan` | `claude`). `writeEditDoc` sets the doc's
  own `rev` field before it's ever stringified — the old code stringified first and set `rev` after, so the stored
  document always reported the revision it started from, not the one the write became; a real bug, not just a
  gap, caught by a test that writes twice and reads back.

Found along the way and fixed as part of this: `buildDefault`'s brand-new timeline hard-coded `rev: 0`, which
`?? null`-style checks read as "revision 0 exists" rather than "nothing's been written" — the actual source of a
flaky-looking conflict on a film's very first write. Dropping the field (leaving it `undefined` until a real
write happens) was the fix; `0` is now exclusively the external "nothing yet" sentinel, never a stored value.

**`shared/edit.ts`** gained three pure functions used across the rest of the feature:
- `clipLabel(t, item)`: the position the way a human reads the timeline — `"clip N"` for a main-track item,
  numbered 1..N by position (the Edit page shows no numbers today, so this defines the scheme, consistently with
  how shots are already numbered elsewhere); anything else is named by its track and its own name, with the
  nearest main-track clip it sits under.
- `timelineView(t)`: the compact, one-line-per-item form `get_edit` returns by default.
- `windowTimeline(t, from, to)`: crops a timeline to `[from, to)` and shifts it to start at 0 — how the three
  render-check tools reuse `buildRenderArgs` (the same filter-graph construction every export already goes
  through) for an arbitrary stretch instead of a second render path. A transition or fade reaching in from
  outside the cropped window is dropped rather than rendered half-finished.

**`get_edit` / `edit_timeline`** (`server/services/editor.ts`, `mcp/tools.ts`): `get_edit` wraps the existing
`getEdit()` but defaults to the compact view (`timelineView` plus `rev`, tracks and recent history); `detail: true`
returns the same full payload the page itself loads. `edit_timeline` (`applyOps`) dispatches a batch of ops
straight onto the pure functions `shared/edit.ts` already had — `splitItem`, `trimEdge`, `removeItems`,
`reorderMain`, `setTransition`, `freezeAt`, plain field sets — the same ones the page's own mouse and keyboard
shortcuts call, so there's no second editing implementation to keep in sync. One batch, one revision, one labeled
history row; a bad id anywhere in the batch refuses the whole thing.

**Render checks** (`editor.renderFrame`/`renderFrames`/`renderClip`): Claude can only view images, not video, so
`render_frame` is a single still and `render_frames` tiles frames sampled across a range into one contact sheet
(reusing `lib/contactsheet.ts`, the same tiling `contact_sheet` already uses), each tile labelled with its real
timeline time — added a `.` glyph to the contact sheet's tiny built-in font, which only had digits and a handful
of letters before. `render_clip` makes a short low-res file for the user to actually watch, for when a frame-by-frame
check isn't enough. All three are capped (60 frames, 20 seconds) and saved at `assets/edit/.checks/` — dot-prefixed
so `adoptLooseFiles` never mistakes one for new media, never a Final, never exported — and swept by
`checks-trim.ts` on the same off-by-default, report-first schedule as the media cache and old call logs.

**`fit_audio`**: a dumb executor, not a decision-maker. Darkroom has no frame-accurate record of when a clip
actually speaks a line — only `shared/clips.ts`'s words-per-second feasibility estimate, used by the plan check,
nothing closer. A fixed time window doesn't hold up either: a video model can say a line fast, slow, or right at
the end of a clip. So `fit_audio` only ever applies the exact fix it's given — stretch (0.8–1.25x, pitch kept by
`speed` at render), trim silence off either end, split into pieces (each then movable with `edit_timeline`), or
slow the clip itself, any combination in one write — and Claude is expected to look first, with `render_frame` or
`render_frames`, and decide the fix itself.

**The two audio-draft tools** (feature 8) got two fixes that were really about this feature's own guarantees:
`makeAudioDraft` now refuses (409) rather than silently appending at the end of the track when the shot it's
asked to line up under isn't currently on the main track — appending it "somewhere" would have detached it from
the shot it was meant to go under with nothing saying so. And the MCP tools' reply is trimmed to
`{ item, position, rev, usage }` — the service function (`editor.makeAudioDraft`) still returns the full detail
(`media`, `library`) for any other caller, trimmed only at the `mcp/tools.ts` boundary, since the whole media
library running to thousands of tokens was the actual complaint, not the service's own contract.

**Word timing** (`server/providers/elevenlabs.ts`): `generate_voiceover_draft` now calls ElevenLabs'
`/v1/text-to-speech/{voice}/with-timestamps` instead of the plain endpoint — same cost, same character count,
alignment data instead of raw bytes — and groups the character-level alignment it returns into words, kept on the
item as `words` (the same field a caption already uses). `normalizeEdit` used to strip `words` from anything but a
`text` item; it now keeps them on `audio` items too, since they mean something real there now. A sound effect
never gets word timing (there's nothing to time).

## Testing

Unit and integration tests (server/shared logic, MCP tool wiring):
- `shared/edit.ts`: `windowTimeline` crops and shifts correctly, drops a fade/transition reaching in from outside
  the window; `clipLabel` numbers main-track clips and names everything else.
- `server/store/films.ts` (`test/store.test.js`): revision check, history row, the `edit_history` table in a full
  dump.
- `server/services/editor.ts` (`test/editor.test.js`): `get_edit`'s compact view matches the Edit page's own
  numbering; `edit_timeline` applies atomically, refuses a stale `baseRev`, refuses a batch with one bad id whole;
  `fit_audio` stretches/trims/splits/slows a clip in one write, refuses with no fix given or a non-audio item;
  `render_frame`/`render_frames`/`render_clip` produce real output, clean up their own temp files, are never
  adopted as library media, and are capped; a voiceover draft keeps real word timing through a full read-back;
  `editStatus`/`historyEntry` round-trip and a conflict names what changed, not just the revision number.
- `test/mcp.test.js`: the audio-draft tools' refuse-if-not-in-cut behavior and trimmed reply, through a real MCP
  client.

The Edit page itself: the existing `e2e/edit.spec.ts` suite (not new tests — this feature changes shared save/
undo plumbing underneath an existing, broad test, which is exactly what caught bug 3 above) passes in full:
the CapCut-equivalence test (split/undo/drag-reorder/music/voiceover/transition in one session), captions,
volume, and zoom. `npm run e2e` run in full before merge, per the usual rule.

Real ElevenLabs call: **not run.** Same as feature 8 before it — `ELEVENLABS_API_KEY` is blank in both this
worktree's `.env` and the main checkout's. The with-timestamps endpoint's response shape and cost (identical to
plain text-to-speech) are documented behavior, not independently verified against a real key; worth one real call
before relying on it live, the same way feature 8 flagged.

## The Edit page itself (`web/js/editor/`)

- **Short polling.** Every 3s while the page is open, it checks `/edit/status` (rev + the last 10 history
  entries) — cheap enough to poll, since it never carries the timeline or library.
- **The conflict banner.** If the poll sees a newer revision than this page knows, with nothing of the user's
  pending, it shows "Claude changed the edit ('\<label>'). Reload to see it, or keep what you have." The same
  banner comes from a save that gets refused (409) — the server's own message already names who and what, so it
  becomes the banner instead of a toast they could miss. Neither case ever overwrites silently; "Reload" drops this
  page's picture for the server's, "Keep mine" re-bases this page's content onto the current revision and saves
  it, discarding the other change on purpose instead of by accident.
- **Undo/Redo** now walk `edit_history`, so Claude's edits are reachable the same way the user's own are. But
  waiting on a network round trip to undo the thing just typed would be a real regression (saves are debounced
  500ms, so the most recent change may not even be on the server yet) — so the single most recent local change
  still has an instant, in-memory fast path, exactly like before this feature; only stepping back further than
  that reaches the server, one entry at a time. Pressing Undo twice right away undoes the Undo itself unless a
  real edit happens in between; a deeper multi-step walk through server history is a reasonable follow-up, not
  something this needed to solve.
- **The history panel** (a "History" button beside Shortcuts) lists the last 10 entries, labelled and attributed,
  with "Show all" for more.

## Three real bugs found building this, not just gaps

Revision-checking turns a stale write from something silently accepted into something refused — which is the
point, but it meant three pre-existing races that used to resolve silently (and sometimes wrongly) now surfaced
as visible failures, and needed fixing at the cause rather than papered over:

1. **`writeEditDoc` stringified the doc before knowing its own new revision** — covered above, the doc read back
   always reported the revision it started from, not the one the write became.
2. **`adoptLooseFiles` racing a deliberate upload.** `receiveMedia` (and `makeVoice`, `makeAudioDraft`'s
   voiceover/sfx takes) write their file to `assets/edit/` before registering it; `loadTimeline`'s loose-file
   scan, running moments later inside the same call, can see that same brand-new file and adopt it under a
   generic guess — `origin: "upload"`, no caption text, no shot — before the real registration runs. The explicit
   registration then either added a second, duplicate media entry for one file, or (after a first pass at fixing
   that) silently returned the generic guess instead of the real metadata, which is why a voiceover take stopped
   showing its own "+Add" button in testing. Fixed with `addMedia`: if adoptLooseFiles already beat it to the
   exact file, overwrite that entry's metadata with the real story instead of leaving the guess or adding a
   second entry.
3. **The short poll racing an in-flight write of its own.** An upload or a voiceover take has real latency (file
   I/O, probing, a provider call) between the server committing it and the response reaching the page to sync
   `S.t.rev` — and `dirty` (what the poll checked to avoid interrupting an edit) is only ever set for the
   debounced timeline save, not for these. A poll landing in that gap read the page's own not-yet-synced state as
   "someone else changed this." Fixed with `writesInFlight`, a counter `uploadFiles`/`chooseVoice`/`speakLine`/
   `resetTimeline` hold for as long as their own request is on the wire; the poll defers to it the same way it
   already deferred to `dirty` and a live drag. Caught by the existing `e2e/edit.spec.ts` suite, not a new test —
   this is exactly the kind of interaction a broad existing test catches and a narrow new one would have missed.
