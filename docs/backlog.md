# Backlog

Open items only. Finished items are removed (git history keeps them). Each item has a title (what `/ship-item` takes),
the files it will probably touch, what it depends on, and its wave. Items in the same wave share no files or area, so
they can run in parallel. **Ask the user first** means a UX or storage decision is theirs before any code.

## Plans and the Darkroom MCP

### Hand an edited prompt back to Claude
A plan can't replace a prompt the user edited (right: their wording is protected), but nothing lets them say "rewrite it".
When a plan has a different prompt for a field they edited, offer "Use Claude's version" with the two side by side.
Nothing new on screen the rest of the time. Claude should also see their wording before writing (`get_film`).
- Files: `server/services/plans.ts`, `server/services/plan-checks/edits.ts`, `web/js/components/PlanBanner.tsx`, `web/js/components/GenBar.tsx`, `mcp/draft.ts`
- Depends on: nothing
- Ask the user first: banner only, or also a link by Undo prompt changes
- Wave: 4

### One page of current rules
The playbook has grown so long with its history that Claude stopped rereading it. One page of the rules as they stand,
history moved to its own file. Also: `prompts/guide.md` examples say "they", not "he".
- Files: `docs/claude-playbook.md`, new `docs/playbook-history.md`, `prompts/guide.md`, `mcp/tools.ts` (`RULES`)
- Depends on: every item that changes a rule (do it last)
- Wave: last

### Measurement checks that pad prompts
The plan check makes Claude pad prompts with measurements Gemini mostly ignores (camera height in cm, size as a
fraction of the frame, a known-size object). Find which ones change the picture, with real Gemini results, and drop
the rest.
- Files: `server/services/plan-checks/shots.ts`, `rules.ts`, playbook 5.2
- Depends on: a real test on a film first
- Wave: later

### The user reads the planning docs
The user reads every document the MCP serves or points to (`docs/claude-playbook.md`, `prompts/guide.md`,
`docs/story-rules.md`, `docs/mcp.md`) and cuts what has piled up.
- Depends on: One page of current rules
- The user's

## Frames and Animate

### Clicking a bin picture shows it large
Today a click in the bin attaches the picture to the shot (`BinItem` in `workspace/AssetBin.tsx`), and the thumbnails are
too small to tell what a location shows. A click should show it large over the shot with its prompt, plus "Use on this
shot" (or "Stop using it") and "Edit". Esc or clicking away goes back.
- Files: `web/js/workspace/AssetBin.tsx`, `FramesCenter.tsx`, `Workspace.tsx`, `web/styles/app.css`
- Depends on: nothing
- Ask the user first: what a click, a double-click and a drag each do
- Wave: 2

### Reuse a frame's picture by dragging
Drag a frame's picture (or an earlier version) onto another frame to use it there, including a frame with no picture
yet. A location can already be added from the bin; a frame's picture can't.
- Files: `web/js/workspace/AssetBin.tsx`, `FramesCenter.tsx`, `web/js/components/frameActions.ts`
- Depends on: Clicking a bin picture shows it large
- Wave: 3

### Last frame gets its own tile on the strip (shipped; see below for the rest)
Done: a last (and middle) frame gets its own tile on the shot strip, with a chain link, a delete ✕ of its own, and
arrow-key stepping that includes it (Nov 26-28; the ← / → fix itself shipped Nov 28 — `ShotTimeline`'s key list now
walks the full tile sequence per shot, start → mid 0-2 → last, covered by a new `e2e/strip-keys.spec.ts` test). What's
still open is making an already-built frame reusable as another shot's last frame — see next.

### A built frame can become another shot's last frame (shipped Nov 29)
Done: a new ⛓ control sits in the gap between two adjacent shot tiles, shown whenever the earlier shot has no last
frame yet and the later shot has a picture. Clicking it reassigns (not copies) the later shot's whole frame to the
earlier shot's `end`/`endFrame: "own"`, and clears the later shot's own frame back to empty - the user's call: "nothing
needs to be copied, changed, etc.; I will generate the images, if they're empty it won't be able to be generated."
New route `POST /shots/:shot/use-following-as-end`, service `useFollowingFrameAsLastFrame` (`projects.ts`), client
`useFollowingAsEnd` (`frameActions.ts`). Covered by 3 unit tests (`mid-frames.test.js`) and an e2e test
(`e2e/use-next-as-end.spec.ts`).

### Remove a shot from the middle of a sequence (confirm already covers this)
"There's no way to remove a frame from the middle of a sequence" - `ShotTimeline`'s per-tile ✕ (`deleteShot`,
`CardHead.tsx`) already does this for a whole shot. If this is about something narrower (a step in a continuous
action, not a whole shot), say more about what's missing.
- Ask the user first: confirm what's still missing, if anything
- Wave: n/a until confirmed

### Generate All queues frames that are waiting, instead of skipping them
Generate All skips a frame whose base/continuity picture isn't approved yet. Instead, queue it: when the picture it
depends on gets approved, start that frame automatically, without another click on Generate All.
- Files: `web/js/workspace/progress.ts` (`runBatch`), `shared/continuity.ts` (`waitingOn`), the approve action that
  flips a frame to `approved`
- Depends on: nothing
- Wave: 3

### Generate independent frames in parallel
Frames generate one at a time. Run independent frames (no base/continuity dependency between them) concurrently,
capped to whatever Gemini's rate limit allows; frames that depend on each other still wait their turn.
- Files: `web/js/workspace/progress.ts` (`runBatch`), `server/services/images.ts`
- Depends on: nothing
- Wave: 3

### A new shot's implied lead-character reference should show instantly, not pop in late
Confirmed live (Nov 28, Alien Field Scene, shot 24): a few seconds after "+ Add a shot", the lead's character sheet
appears in the prompt box with nothing typed and nothing dragged in. Root cause: `shot.chars` is `[]` on a new shot,
and both `shared/cast.ts` and `shared/continuity.ts` treat an empty array like an unset one - `shot.chars &&
shot.chars.length ? shot.chars : [main]` - falling back to the lead, same as playbook 3's documented "unset = the
lead" shorthand for a plan. **The user's call (Nov 28): keep assuming the lead** - this is correct, matching how every
plan-made shot already behaves, not a bug to fix. What's left is cosmetic: the reference should appear the moment the
shot is created, not a few seconds later (the debounced autosave round-trip, not a deliberate delay), so it doesn't
read as a stray leftover popping in.
- Files: whatever Frames component computes/renders the reference-row preview (depends on the shared prompt-box
  component above existing first) - trace why it waits on the save round-trip instead of the optimistic local shot
- Depends on: One shared prompt-box/reference-image component
- Wave: 3

### Approve doesn't show feedback while something else is generating (shipped Nov 29)
Resolved - and the real bug was one level deeper than framed: `act()` (`store.ts`) always awaited `flush()` (which
queues behind another action's own pending save, `saveQueue.ts`) *before* applying its `optimistic` update and
rendering, so the whole point of `optimistic` - showing the known outcome at once - never actually happened; it
waited out the same round trip it existed to skip. Fixed by reordering `act()` itself (optimistic + render now run
before the `await flush()`, not after) and giving `frameAct`'s approve/unapprove/reject/unreject their own optimistic
callbacks (clips already had theirs via `clipAct`, so they get the same fix for free). Covered by a new
`e2e/approve-feedback.spec.ts` (artificially slows the save to prove the button doesn't wait on it) and verified
against the existing `generate-all.spec.ts`/`reject.spec.ts`/`save-order.spec.ts` suites.

### Rejected status dot (shipped Nov 28; was built once already and lost)
Resolved: this was in fact built before (3 commits, Nov 23: "give a rejected picture or clip its own red dot", "make
rejected violet, not another red"), but only on a local branch, `frames-studio-cleanup`, branched off well before
main's later Frames restructuring and never merged - the branch itself is now 68 commits stale and not safe to merge
wholesale, but the three rejected-color commits were cleanly reapplied against current `status.ts`/`Media.tsx`/
`tokens.css`/`ShotTimeline.tsx`. A rejected frame or clip now gets its own violet dot (`--st-rejected: #a855f7`),
distinct from failed's red/stale's orange/review's yellow, on the strip, the bin and the shot timeline's legend.
Covered by `e2e/reject.spec.ts` (both a picture and a clip), all 3 tests passing.

### Dropping onto the back half of a frame tile doesn't move it (shipped Nov 29)
Couldn't reproduce the original description under several repro attempts (synthetic drag events at the tile's exact
trailing edge, a full native Chromium mouse-driven drag) - the simple case always worked. Found and closed a real,
related gap instead: the `drop` handler re-resolved its target fresh from the drop event instead of trusting the
element the matching `dragover` had just highlighted, so a drop landing a pixel or two past a tile's edge (onto the
"+" Insert button or the gap) silently did nothing even though the highlight was still showing exactly where it was
going. `reorder.ts`'s drop handler now always uses the currently-highlighted card. New
`e2e/strip-reorder.spec.ts` (fails without the fix, passes with it).

### Duplicate a frame (shipped Nov 29)
"Duplicate" on a shot's ⋯ menu: a full copy right after it, picture included (the user: "copy everything included"),
minus the clip (Animate's generated video is tied to its own take history, not meaningful to clone onto a shot
nothing's been animated for). New route `POST /shots/:shot/duplicate`, service `duplicateShot` (needed its own
trusted route, same reason as the mid/end deletes above: a page save can't carry a new shot's file-backed fields).
Covered by 2 unit tests.

### Recently Deleted for frames (shipped Nov 29)
A deleted shot is kept whole (picture included) for 6 days, frames only for now (the user's answer), restorable from a
"Recently Deleted (N)" button next to References. `deleteShot` (`CardHead.tsx`) now goes through a real server route
(`POST /shots/:shot/delete` → `deleteShotForReal`) instead of just filtering the page's own list - that filtering
never actually kept anything to undo from, since file-backed fields were never trusted from a page save anyway.
`POST /shots/:shot/restore` puts it back. New `web/js/workspace/RecentlyDeleted.tsx`. Covered by 4 unit tests
(including aging out past the retention window).

### Crop locks to the film's aspect ratio (shipped Nov 29)
The crop box's *shape* was already locked to the film's ratio (Nov 1); what wasn't locked was its *resolution* - a
tight zoom saved at whatever tiny native pixel size the dragged box happened to cover (e.g. 320×180 on a small
source), which is also what was tripping the new fal dimension check below. `cropToFrame` (`crop.ts`) now always
draws its output at the film's real frame size (1080×1920 / 1920×1080), scaling the cropped region up or down to
fit, rather than the box's own native size. New `e2e/crop-resolution.spec.ts` (fails without the fix at 320×180,
passes with it at the real resolution).

### Angle name keeps its location part locked
Renaming "Throne room: closer" edits the whole text, so "Throne room:" can be deleted by accident. Show it fixed in
front and let only "closer" be edited; renaming the main location updates every angle. Needs the angle's own part stored
apart from the group's name.
- Files: `shared/types.ts`, `server/services/projects.ts`, `shared/plan-fields.ts`, `web/js/steps/locations.tsx`, `web/js/components/AssetEditor.tsx`, `mcp/tools.ts`
- Depends on: One shared attachment picker
- Ask the user first: the storage change
- Wave: 4

## New film

### New Film dialog does setup, not just naming
Clicking New Film should open a dialog with the full Settings form (name plus every other film setting), reusing that
form rather than a second copy, then load straight into the new film. The Darkroom MCP needs the same path: a tool
that creates and sets up a film with one call, going through the same service function the dialog's submit calls.
- Files: `web/js/films/NewFilmDialog.tsx` (new), wherever Settings' form lives, `server/services/projects.ts`
  (one `createFilm` the dialog and the MCP both call), `mcp/tools.ts`
- Depends on: nothing
- Wave: 3

## Attachments

### One shared prompt-box/reference-image component
Done (Nov 29): every reference chip, on every prompt box (frames, locations, characters, props, animate - they're
all the one `PromptComposer`/`Chip` already), now shows just its own inherited name and, on hover, an ✕ - nothing
else. The one remaining dropdown (a location's chip on a frame, switching it between "Location"/"Change this"/
"Reference") is gone; what a frame starts from and its continuity picture are chips in the box now too (clicking one
opens the same picker that used to sit in a separate control beside the box), instead of two different-looking
controls for the same pictures.
Still open:
Drag to reorder (not the current dropdown-click reordering, which moves things for no reason and can't be aimed).
Dragging an image in, and pasting one, both attach it as a reference. Attaching a picture must never rename it (a
dropped "main field shot" became "Reference 1" - the attach path writes a generic label over the file's real name
instead of leaving it alone).
- HIGH PRIORITY, separately: once a picture exists (mid-update), its references must be removable, addable and
  reorderable the same way - today there's no way to drop a reference from an already-made picture, which blocks
  hand-building a frame or fixing what it was made from. This is why a brand new shot's apparent "attached" lead
  character sheet (Frames: new frame starts blank, below) looks stuck: what the prompt box shows there isn't a
  stored, removable list at all, it's `composeImage`'s live preview of what Generate would send (location, sheet,
  base, continuity pictures), computed fresh from the shot's fields. The real fix is one place these previews and
  any truly-attached extra references (`shot.refs`) render and edit the same way, so there's one component, one drag
  target, one remove gesture, everywhere - not per-page copies that drifted (some got the ✕, some didn't; some kept
  the dropdown, some don't).
- Files: new `web/js/components/studio/ReferenceRow.tsx` (replaces ad hoc versions in `PromptComposer.tsx`,
  `steps/locations.tsx`, `steps/characters.tsx`, `steps/animate.tsx`), `web/js/components/studio/model.ts`,
  server-side attach/rename path in `server/services/images.ts`
- Ask the user first: design pass on the reorder/remove interaction before building (this touches every page)
- Wave: 2

### Small fix works like a chat
Small fix takes typed words only. Let the user type and drop, paste or pick pictures (shown as removable chips), then send;
the fix goes out as the current picture plus their words and pictures. Copy for Gemini includes the same pictures.
- Files: `web/js/components/FrameCard.tsx`, `web/js/components/frameActions.ts`, `server/services/images.ts`, `server/prompts/compose.ts`, `server/routes.ts`, `server/schemas.ts`
- Depends on: One shared attachment picker
- Ask the user first: where the box sits, and whether it keeps a history of fixes tried
- Wave: 3

### Grid angles
"Make angles as a grid" on a setting copies the 3x3 grid prompt, and "Cut out panel N" on an uploaded grid crops it and
sends it to the plate card. Grid angles worked well on the second most recent film.
- Files: `web/js/steps/locations.tsx`, new server crop route
- Ask the user first: a design session before any code
- Wave: later

## Animate

### Model picker as a small dropdown under the prompt box
Move model selection to a small dropdown under the prompt box, the way chat apps do it, rather than its current spot.
- Files: `web/js/steps/animate.tsx`
- Ask the user first: none needed, but confirm nothing else anchors to the current position
- Wave: 3

### Prompt area layout: start/end frame controls below the prompt, Act It Out above
Reorder Animate's prompt area: Act It Out above the prompt box; start-frame and end-frame controls below it.
- Files: `web/js/steps/animate.tsx`
- Wave: 3

### Check "Keep camera still" usage before deciding
Checked (Nov 28): `camLocked` is real and load-bearing, not dead. It's read by `shared/clips.ts` (`routeOf`, picks
Seedance vs. Kling), `server/services/video.ts` (sets the model's camera-fixed param), the plan check
(`plan-checks/shots.ts`, refuses handheld/shake wording when it's true, or a moving `camera` type when it's true),
and the undo history (`store.ts` `UNDO_FIELDS`). This is the checkbox behind "locked off" vs. handheld/shake (6.3 in
the playbook) - don't remove it.
- Wave: n/a (keep as-is)

### Clip duration editable in the UI, per model's real range
The backend already supports this: `/api/health`'s `clipModels` lists a real `durations` array per model (Seedance
Fast: 2-12s; Kling 2.5 (end frame): 5 or 10s; Hero/Acting: 3-15s) - duration isn't hardcoded to 3s on the server, so
this looks like a missing picker, not a backend fix. Add a duration control to Animate's clip card, constrained to
`clipModels[tier].durations`, calling whatever route already accepts `dur` (confirm the UI and the MCP's `set_shot`
go through the same save path).
- Files: `web/js/steps/animate.tsx`, confirm against `server/services/video.ts` and `mcp/tools.ts`
- Depends on: nothing
- Wave: 3

### Validate frame dimensions before sending to fal, with a plain error (shipped Nov 29)
A start/end/middle frame below `MIN_CLIP_FRAME_PX` (300px, `video.ts`) now fails fast with a plain message before
upload, instead of fal's raw error. fal's own docs don't state a per-model minimum for any of today's models (tried
to verify via fal.ai's docs; only Seedance's page was reachable and it states none) - one conservative floor for
every model rather than five guessed numbers; tighten per model if a real failure ever gets through it. Also bumped
the mock image fixtures (`server/providers/mock.ts`, `gemini.ts`) from 320×180 to 640×360 (and the vertical variant
to 360×640), since the old size was itself below this floor and would have broken every test that generates a mock
clip. Covered by a new unit test (`money-paths.test.js`).

### Clips get the same ⋯ menu and crop tool as frames
Reuse Frames' `MoreMenu` and `Crop` components for Animate's clips (the still frames attached to a clip, not the
video itself) instead of rebuilding them.
- Files: `web/js/components/studio/MoreMenu.tsx`, `web/js/components/Crop.tsx`, `web/js/steps/animate.tsx`
- Depends on: One shared prompt-box/reference-image component (touches the same cards)
- Wave: 3

## Edit step

### Edit features not built yet
Transitions, keyframes beyond a start-to-end camera move, speed ramps, captions, dragging tracks to reorder;
undo history that survives a reload. (Filters and presets below are now their own items, asked for by name.)
- Files: `web/js/editor/*`
- Ask the user first: which ones, in what order
- Wave: later

### New clip versions need a path onto the timeline
Regenerating a clip that's already on the Edit timeline gives no way to get the new version there - it should show up
in the clip bin so it can be dragged in, the same as any other clip.
- Files: `web/js/editor/*` (clip bin), `server/services/projects.ts`
- Wave: later

### Waveform must track the clip as cut
Cutting a soundtrack clip leaves the waveform image showing the UNCUT audio, so it no longer matches what's actually
there after the cut.
- Files: `web/js/editor/*` (wherever the waveform image is generated/cached per clip)
- Wave: later

### Raise the volume ceiling (shipped Nov 29)
Raised to 6x (`MAX_VOLUME`, `shared/edit.ts`) - and the real fix was deeper than the Inspector's slider cap: a media
element's own `.volume` tops out at 1 in every browser, so boosting past 1x silently did nothing in the preview
(`preview.ts` clamped to `Math.min(1, ...)`, matching that ceiling) even though ffmpeg's export-side `volume` filter
was already uncapped. Preview audio now routes through a real Web Audio gain stage instead of the element's own
volume, so what plays while editing matches what ships. New `e2e/edit.spec.ts` test proves the saved value is
uncapped and that the element's own `.volume` stays untouched (1) - every bit of control now lives on the gain node.

### Filters: color grading, grain/vignette, basic adjustments - as draggable timeline items
CapCut-style filters (LUTs/color grading, grain, vignette, brightness/contrast/saturation) as items that drag onto
the timeline like a clip, not a per-clip settings panel.
- Files: `web/js/editor/*`, new filter-rendering path (ffmpeg filter graph at export, or canvas/WebGL preview)
- Ask the user first: a design session - this is a new timeline object type, not a small addition
- Wave: later

### Cross-film presets (video/still/audio bundles), CapCut-style
A preset (e.g. a watermark intro with its own sound) made by drag-selecting timeline items, double-click → "Set
preset", then draggable onto any film's timeline afterward. Needs storage outside any one film's project folder.
- Files: `web/js/editor/*`, new `server/services/presets.ts`, a non-project-scoped asset store
- Ask the user first: a design session - where presets live, whether they're editable after creation, versioning
- Wave: later

## Sound

### Lip-sync for spoken lines
Not built. A spike (`docs/spikes/10-12-lipsync.md`, Dec 2, read-only against that film) compared two fal.ai
models for the stylized 3D toy look: `fal-ai/flashtalk` (image+audio → a newly generated video, low fixed
resolution, reinvents the camera framing) against `fal-ai/sync-lipsync` (video+audio → the same video with the
mouth redrawn, same resolution/framing/background). Recommendation: `fal-ai/sync-lipsync` - cheaper, and the only
one of the two that can sit in an edit at all; its own failure mode on a jawless toy is a localized, intermittent
texture glitch right at the mouth, worth a per-shot visual check before approval rather than a blanket
disqualifier. If built: a new explicit, budget-checked MCP tool (never automatic inside `run_sound_pass`), same
shape as `interpolateClip` - never blocking the rest of a shot on failure, and never applied without the user's
review given the glitch risk.
- Files: `server/providers/fal.ts` (new `lipSync()` alongside `interpolate()`), `server/services/editor.ts`,
  `mcp/tools.ts`, `shared/edit.ts` (a derived-asset field, same shape as `interpolated`)
- Depends on: nothing
- Ask the user first: whether the per-shot glitch risk is acceptable before wiring it in at all
- Wave: next

## Post

### Post button needs immediate feedback (shipped Nov 29)
The main Post button already had a busy indicator (`PostBar`'s "Starting…"); it just never showed up in time, same
root cause as Approve above (`act()`'s ordering) - fixed by the same change, nothing Post-specific needed there.
Dismiss and Stop waiting were the real gap: `forget()` (`Status.tsx`) passed `act()` a null key, opting out of busy
tracking entirely, so neither button ever showed any feedback at all, let alone disabled itself. Both now use a real
key and show "Dismissing…"/"Stopping…" while in flight. New `e2e/post-feedback.spec.ts` (fails without the fix).
- Files: `web/js/steps/post.tsx` (or equivalent)
- Depends on: nothing (the server-side double-post race is already fixed separately - see below)
- Wave: 2

## Story and setup

### PDF upload goes through Gemini
Uploading a PDF sends it to Gemini to transcribe (2-3 minutes), and the transcript lands in the script box. Store the PDF
and read its text locally; the script box holds only the script.
- Files: `server/routes.ts` (`/source`), `server/services/images.ts` (`setSource`), `web/js/steps/idea.tsx`
- Depends on: Small fix works like a chat (`routes.ts`, `images.ts`)
- Wave: 4

### Set who's in the last frame
`endChars` (who is in the last frame when it differs from the first, a transformation) can only be cleared, by deleting
a character. Let the user set it in the last-frame editor.
- Files: `web/js/components/AssetEditor.tsx` (last-frame editor), `web/js/workspace/actions.ts`
- Depends on: Last frame gets its own tile on the strip (same editor)
- Wave: later

### A shot's own look and style
A shot's `look` (its light and colour line), `style` (a named entry in the film's styles) and `matte: false` (skip the
colour swap) have no page control.
- Files: `web/js/workspace/SidePanel.tsx`, `web/js/steps/animate.tsx`
- Depends on: Edit the film's design: avoid list, styles, tier models (styles to choose from); Shot switches on Frames
- Wave: later

### Make and unmark look pictures
Nothing on the page can make a look picture (`anchor` on a location) or set a location's `touchUp`: the Characters
"Style" strip has no add, and no page code writes `anchor`. Add "+ Look picture" to that strip and a switch in the
location editor. (`design/restructure.md` item 1.)
- Files: `web/js/steps/look.tsx`, `web/js/workspace/actions.ts`, `web/js/components/AssetEditor.tsx`
- Depends on: Angle name keeps its location part locked (`AssetEditor.tsx`)
- Wave: later

### Edit a character's must-stay list, design, sheet layout and matte
A character's `anchors` (must stay the same in every shot) and `design` show read-only; `sheetLayout: "own"` and the
colour `matte` have no control. (`design/restructure.md` item 2.)
- Files: `web/js/steps/characters.tsx` (editors), `web/js/steps/look.tsx` (the strip), `server/services/projects.ts` (page save), `server/services/plans.ts` (his stays)
- Depends on: nothing
- Wave: later

### Drop plan fields nothing reads
`voices` (the plan-level design field) and a character's `character` description are kept but nothing reads them.
(`voice`, the cast member's casting brief, is no longer one of these: feature 10, Dec 2, gave it a real purpose —
Claude reads it to search `list_voices` before calling `set_character`'s `ttsVoice`.) Remove the rest from the plan
fields (with the plan check refusing them, as for any unknown field) or say in the playbook they aren't used yet.
- Files: `shared/plan-fields.ts`, `server/services/plans.ts`, `docs/claude-playbook.md`
- Depends on: Field-level schemas for Buffer replies and plan.json
- Wave: later

## Housekeeping

### Field-level schemas for Buffer replies and plan.json
Buffer replies and plan.json have no field-level schema; the prompt builder casts its item by kind.
- Files: `server/schemas.ts`, `shared/plan-fields.ts`
- Depends on: Angle name keeps its location part locked
- Wave: later

### act()'s busy-key guard can stick forever, blocking every later action
Found while chasing an unrelated e2e failure (Reject → Undo reject on a Location, `studio-parity.spec.ts`): "Undo
reject" sent no request at all, and nothing else on that editor (Approve, Generate…) worked again either. `act()`
(`store.ts`) adds a key to `state.busy` and runs `optimistic?.()` then `await flush()` *before* its own `try` block;
an exception from either one skips the `finally` that deletes the key, so the UI treats that editor as permanently
busy. Reproduces on main (3724250) with the old chip-based Reject UI too - nothing to do with Reject itself.
- Files: `web/js/store.ts` (`act()`)
- Wave: later

### Test runs leak Neon roles on the dev branch
The account hit Neon's role limit (500/500), failing `test/roles.test.js` and probably slowing everything else
sharing the dev branch. Find what creates a role per run (`server/store/roles.ts`, `ensureRole`) and stop leaking one
every time - reuse it or drop it after the run - then clear out the roles already piled up.
- Files: `server/store/roles.ts`, `test/roles.test.js`
- Wave: later

### Old test film and logs
`projects/_to_delete/edit-test/` (246 MB) and old `projects/*/logs/` (577 MB) can go.
- The user's
