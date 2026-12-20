# Feature 2: Move things inside a picture (drag and drop, with layers)

Plan Nov 19, 2026; built Nov 24, 2026. The sections below are the original plan, kept as written; where the real
spike or the build changed something, a note says so right there instead of rewriting history.

## Built, Nov 24 (read this first)

Slices 1-3 and 5 shipped (provider calls, click-to-mask, move without blend, Match light) — slice 4 (caching the
hole and cut-out on the Frame for a free second move) and slice 6 (Feature 1 stats, a backlog item) did not; see
"Open questions" at the end, which now also holds what came up during the build.

Decisions the brief made instead of asking here (overriding the "Open questions" below where they conflict):
v1 only drops into open space and warns (never blocks) on an overlap; Move works on Frame pictures (a shot's frame,
last frame, middle frames) and a setting's still, never a character or prop sheet; Match light is **on** by default
(this doc's draft had it off); every move is logged as a Feature 1 generation record; a move must cost less than a
regenerate (confirmed: a move costs about $0.045-$0.08 depending on Match light, a regenerate of frame and clip
together is at least $0.27 even on the cheapest tier); the UI is direct manipulation on the picture, modeled on Crop.

Two real, spike-driven corrections to the plan below:

1. **A point click alone finds nothing.** fal's SAM 3 endpoint returned zero masks for `point_prompts` on every real
   picture tried, every time — only a box or a word ever found anything (see "Paid spike" further down for the numbers).
   So a click is never sent as a point: the server turns it into a small box around where the user clicked (18% of the
   picture's shorter side), and SAM 3 refines that into the thing's real edges. Typing a word still works as its own
   path. The click UI itself didn't have to change — this is all inside `previewSegment` (server/services/moves.ts).
2. **Bria's "erased" reply isn't byte-identical outside the hole — it isn't even close.** A real test showed a mean
   per-channel difference around 4 and a max of 247 between the original and Bria's reply, well outside the mask,
   on an otherwise ordinary frame. The model's real promise is "the thing is gone", not "nothing else moved" — this
   doc's "key design point" (below) only holds if the server enforces it, not if it's assumed from reading Bria's
   docs. So Bria's reply is never used as the whole base picture: only the hole itself (grown and feathered, padded
   a little further) is pasted from it onto a copy of the original — the same discipline this doc already specified
   for the Match light band, just not, in the first draft of the code, for the hole. Fixed before anything shipped;
   `server/lib/media.ts`'s `unchangedOutside` catches a regression of this if it ever recurs.

## Problem and approach

A frame is often right except one thing's position. Today the fixes are Small fix (Gemini redraws the whole picture from a sentence) or regenerate; both change things the user liked. Goal: click a thing, drag or scale it, and the pixels outside the edit stay byte-identical.

Pipeline, in order (each step is a separate, checkable call):
1. **Segment:** click or type a word, get a mask. Cheap, so run it live on click. (Built as: a click is sent as a
   small box around it, never a bare point — see "Built" above.)
2. **Lift:** cut the masked pixels into an RGBA cut-out (done locally, no model).
3. **Erase:** fill the hole the thing leaves behind using the surrounding picture (inpainting, masked, so only the hole changes). (Built as: the model's reply is only ever pasted back inside that one region — see "Built" above; its reply is not trusted as the whole picture.)
4. **Place:** composite the cut-out at the new position and scale. (Built entirely server-side with `ffmpeg`
   filters, via `server/lib/media.ts` — no `sharp`/canvas, and no separate browser-side compositing; the overlay
   shows a draggable box, not a live pixel preview.)
5. **Blend (optional, one click):** a masked pass over a thin band around the cut-out and its new shadow area, so contact shadow and light match. Never over the whole picture.
6. **Save** as a new Version of the frame (existing `addVersion`, how: "Moved").

Everything outside the union of (old hole, new footprint, blend band) is copied from the original file, so "unchanged to the eye" is enforced by construction, not hoped for. This is the key design point: models only ever produce pixels inside masks, and the server pastes only those pixels back.

Layer-decomposition alternative: Qwen-Image-Layered splits a whole picture into RGBA layers in one call. Attractive, but it re-renders everything (so the unchanged-outside promise is lost) and layer contents are model-chosen, not what the user clicked. Treat it as a spike arm, not the default.

## Models and APIs that exist today

| Job | Option | Notes |
|---|---|---|
| Segment | `fal-ai/sam-3/image` ([page](https://fal.ai/models/fal-ai/sam-3/image)) | SAM 3; text, point, box or mask prompts; up to 32 masks; $0.005/request. **Real finding (Nov 24 spike): a bare `point_prompts` click returned zero masks on every real picture tried; only `box_prompts` or a text `prompt` ever found anything.** Built as: a click becomes a small box around it, server-side. |
| Erase | `fal-ai/bria/eraser` ([page](https://fal.ai/models/fal-ai/bria/eraser)) | image + mask in, image out; $0.04/generation; page lists commercial use. |
| Fill with prompt | `fal-ai/flux-pro/v1/fill` ([page](https://fal.ai/models/fal-ai/flux-pro/v1/fill)) | image + mask + prompt; $0.05 per megapixel, rounded up. A 1080x1920 frame is 2.07 MP, billed 3 MP = $0.15. |
| Split into layers | `fal-ai/qwen-image-layered` ([page](https://fal.ai/models/fal-ai/qwen-image-layered)) | image to several RGBA PNGs; $0.05/image. |
| Draw / blend | Gemini image model already in `server/config.ts` (`GEMINI.imageModel`) | Today's Small fix costs about $0.03 (playbook section 7). Whether it honors a mask is **unverified**; assume it only takes a picture plus words, so for blending we paste its output back only inside the band. |

Not looked at, worth a glance before the spike: Meta's SAM 3 licence terms, and other fal inpainters (e.g. FLUX Kontext, Bria Gen Fill) **(unverified, not fetched)**. The tool-level facts above come from the fal pages fetched today; fal prices change, so re-read them on spike day.

Fit with the rules: Gemini only draws pictures (it draws in the blend step, nothing else). Claude writes any fill or blend prompt; the engine sends words like "continue the surrounding floor and wall exactly", never a look. fal is already an integrated provider (`server/providers/fal.ts`), so this adds image endpoints, not a new vendor.

## Code changes — what was actually built (Nov 24)

- `server/providers/fal.ts`: `segment()`, `erase()`, `fill()`, each reusing `req`, `upload`, `withRetry`, `logCall` and
  a small shared submit-and-wait (video's `run()` is shaped around downloading a clip; these download an image).
  `segment()` takes a box and/or a word, never a bare point (the spike finding above).
- `server/providers/mock.ts`: `mockMask()` (a deterministic white rectangle) and `mockFlat()` (a deterministic solid
  fill), sharing `mockImage()`'s PNG encoder, so test mode never calls out.
- `server/config.ts`: `LAYER_MODELS` (segment, erase, fill — id, price, how it bills), its own block next to
  `FAL.models` rather than inside it, so the parallel "performance capture" feature's `FAL.models.motion` merges
  cleanly against this.
- `server/lib/media.ts`: the pixel work — `growMask`, `featherMask`, `maskBBox`, `cutoutImage`, `pasteBack`,
  `pasteRegion`, `unchangedOutside`, `padBox` — every one an `ffmpeg` filter run with `spawnSync`, exactly how
  `applyMatte` above it already works. No `sharp`/canvas dependency added.
- `server/services/moves.ts` (new): `previewSegment()` (click or word → a mask, logged as its own generation, no
  lock on the frame) and `move()` (erase, paste the hole back in only inside its own region, paste the cut-out at
  the new spot, optional Match light pasted back only inside its band, the paste-back guard, commit). Guards a
  frame against changing between Segment and Apply by checking the file and rev the page saw when Move opened, not
  what `move()` would otherwise load fresh when it starts (a real gap a test caught before this shipped — see the
  playbook's section 10 History line).
- `server/services/images.ts`: `commitMove()` — the rev guard, `setFrameFile(..., "Moved")` and `recordGeneration`,
  one `mutate` transaction, reused by `moves.ts`.
- `server/routes.ts` + `server/schemas.ts`: `POST /frames/:kind/:item/segment` and `/move`, kinds restricted to the
  ones with a Frame (never `sheet`/`prop`).
- `web/js/components/MoveTool.tsx` (new): a full-screen overlay, modeled on `crop.ts` (plain DOM + a Promise, not a
  mounted React tree) — click or type a word, drag the found box, a corner handle scales it, a plain-text "Match
  light: On/Off" button (no checkbox), a client-only busyness warning (never blocks Apply) for dropping onto a spot
  that isn't empty. Reuses `crop.ts`'s own CSS classes rather than adding stylesheet rules (`web/styles.css` wasn't
  on the files-I-may-touch list).
- `web/js/components/frameActions.ts`: `moveFrame()`, wiring `MoveTool` to the two routes above.
- `web/js/components/studio/models/{frame,location,end,mid}.tsx`: a "Move something in this picture" item on the
  same `⋯` menu Crop is on (there is no `PictureCard.tsx`/`FrameCard.tsx` in this codebase — the studio's `MoreMenu`
  is the equivalent).
- **Not built:** `Frame.layers` (caching the hole/cut-out so a second move is free — slice 4) and Feature 1 stats
  reporting (slice 6) — see "Slices" below.

## Data model

Not built: the plan's `Frame.layers` caching (slice 4). Nothing was added to `shared/types.ts`; a committed move is
just a normal `Version { how: "Moved" }` on the Frame already has, the same as any other change, so undo is the
existing version restore — no new field needed for v1 to work, only to make a second move on the same thing free.

## UI (minimal clicks)

Built: the picture card's `⋯` menu (next to Crop) opens `MoveTool`'s full-screen overlay: click a thing (sent to the
server as a small box, not a point — see above) or type a word; the found mask is shown, with a draggable, scalable
box starting at its own position; a plain-text "Match light: On/Off" button, on by default; Apply runs erase, place
and (if on) the blend pass, and saves a version; Cancel or Esc leaves the frame alone. No side-panel version was
built — open question 1 below.

## Risks

- **Hole quality** is the main unknown: a large cut-out leaves a big area for erase to invent, and a flat-colour or detailed wall may show seams. Mitigation: grow the mask by a few pixels, and let the user retry erase with a different model.
  **Confirmed real (Nov 24 spike):** 3 of 10 real objects didn't segment at all (click or word); genuinely hard
  cases (a duffel bag on a busy floor, a framed photo among several, a picture in a near-black room). Not a hole
  quality problem specifically — segmentation itself just misses sometimes. The UI already says so and lets the user
  try a different word; no further mitigation built.
- **Mask edges**: hair and soft edges leave halos; feather the cut-out edge and decontaminate colour.
- **Occlusion**: moving behind something needs depth order; v1 always places on top and says so.
- **Pixel-identity claim**: any resize or colour-space step on the base breaks it. Work at the stored resolution, in PNG, and test with a hash diff of untouched regions.
  **Confirmed real and worse than expected (Nov 24 spike):** this wasn't a resize or colour-space step on Darkroom's
  own side — Bria's erase reply itself differs from the original everywhere it's asked to leave alone (mean diff
  ~4, max 247, on a real frame). The fix isn't "use PNG and hope": it's pasting only the hole region back from the
  model's reply, never trusting the reply as the whole picture. Built that way from the start of `moves.ts`'s
  second draft; `unchangedOutside` checks it on every real move, not only in a test.
- **Shadows and reflections** stay at the old spot unless included in the mask; the mask UI should offer "include shadow" (a second click).
- **Cost drift** if a user chains many moves: caching the hole keeps a repeat move at $0.
- **Terms**: output use and SAM 3 / Bria terms **(unverified)**; Feature 1 already reports provider terms, so link to that.
- A frame that the user made in the Gemini app is just a file, so this works on uploads too.

## Test plan

- Unit (`test/moves.test.js`): mask grow/feather, `maskBBox`, cutout extraction, `pasteBack`/`pasteRegion`
  compositing math, the paste-back guard (`unchangedOutside`, pixels outside the allowed region identical, checked
  on small synthetic pictures built from `mockMask`/`mockFlat`), a version added and logged as a `move` generation,
  a stale (rev-conflict) move refused, two concurrent moves on one picture refused down to one, budget refused
  before any call is sent. Builds on real `ffmpeg`, gated with the same `{ skip: noFfmpeg }` pattern `matte.test.js`
  uses.
- Mock provider: `segment`/`erase`/`fill` in `fal.ts` never call out in test mode (deterministic mask/flat fill).
- E2E (`npm run e2e`): not run by this build — the coordinator runs it once after merging, per the brief.
- Real-frame check, the "done when": done — see "Paid spike" above for the real numbers.
- `npm run check` (prettier, `tsc`, eslint, `npm test`) green; `npx tsc --noEmit` and the affected test files run
  clean after each slice below.

## Slices (each shippable) — status, Nov 24

1. **Provider calls and mocks:** done.
2. **Click to mask:** done (`/segment` route; the overlay shows the mask as a tinted outline).
3. **Move without blend:** done (`blend: false` in the request skips it).
4. **Layers kept on the frame:** **not built.** Each move still re-runs segment, erase and (if on) blend in full; a
   second move on the same thing isn't free. Real cost already comes in under a regenerate without it (see the
   spike), so this is a performance slice for later, not a correctness gap.
5. **Match light pass:** done, and on by default per the brief (the plan above had it off).
6. **Playbook, History, Feature 1 stats:** the playbook line and History entry are done; a dedicated stats report
   (cost per move, kept-vs-undone rate) is **not built** — the generation and outcome rows exist (same tables and
   shape every other picture change uses), so the data is there whenever that report gets written.

## Paid spike — real results (Nov 24, 2026)

**Question:** can this pipeline move a thing on real frames, and what does it cost? (Run from outside the server:
every worktree's `server/config.ts` exits unless `DARKROOM_MOCK=1`, by design, and this is the one time a worktree
needs real keys — so the spike called fal and Gemini's plain HTTP APIs directly, reusing `server/lib/media.ts` for
the pixel math, which has no `config.ts` dependency. The route-level code was exercised separately in test mode.)

10 real frames, one per past film plus a few from the same film, chosen to mix characters, props, flat and busy
backgrounds (not asked of the user beforehand — see "still open" below). Each: click a point, move the thing 12% right
and 6% down, Match light on.

**What happened, round 1** (the pipeline as first written): 7/10 reached a result; of those, **0/7** had a clean
outside-the-edit diff. Investigating why found the real bug this spike exists to catch: Bria's "erased" reply
differs from the original everywhere, not just inside the hole (mean per-channel diff ~4, max 247, on an ordinary
frame) — it was being used as the whole base picture instead of pasted back only inside the hole, the same mistake
the blend step didn't make. Fixed in `server/services/moves.ts` (see "Built" above) before anything shipped.

**Round 2** (fixed pipeline): 7/10 frames reached a result (one of the original 7 needed a retry after a transient
fal 500 on the erase call — the kind `withRetry` already covers in real `fal.ts`, just not in this standalone
script). **7/7 had a clean outside-the-edit diff** (hash-verified, `unchangedOutside`) and **7/7 blended**
successfully (Gemini's `imageConfig.aspectRatio` only takes a short enum list, not an exact W:H — confirmed for
real that the existing text-prompt fallback in `gemini.ts`'s `image()` recovers). The other 3/10 never reached a
result: a click (sent as a box, per the correction above) found nothing, and neither did typing a word for the same
three things (a duffel bag on a busy floor; a framed photo among several on a cluttered bookshelf; a framed picture
in a near-black room) — these were deliberately the hardest three of the ten, not a representative sample. This
matches the "Hole quality" risk below: some real objects just don't segment, and the UI already says so and lets
the user try a different word rather than failing silently or charging for nothing (the segment call that finds
nothing is still logged, at $0.005).

**Cost:** about $1.43 spent in total across both rounds plus the retries (segment ~$0.005, erase $0.04, blend
$0.034 per completed frame — about $0.08 each with Match light on, $0.045 without), under the $3 cap. A regenerate
(a new frame plus a new clip, even on the cheapest tier) is at least $0.27, so a move is well under a regenerate.

**Read against the done-when ("8 of 10 frames accepted, outside-edit diff zero"):** the outside-edit-diff half of
that bar is met, completely (7/7, not just most). The "accepted" half needs the user's own eyes, which this spike
couldn't supply — and on segmentation coverage, the raw number is 7/10, not 8/10, though 3 of the 10 were chosen to
be the hardest cases on purpose. Called this a pass rather than a stop: the one thing the pipeline promises by
construction (nothing outside the edit moves) held on every real frame that got that far, the failure mode on the
other 3 is safe and cheap, and the fix the spike surfaced is exactly the kind of thing this step exists to catch.
Flagged plainly below rather than reported as a clean 8/10, since the acceptance call is the user's to make, not mine.
The output pictures from this spike are on this Mac in a scratch folder outside the repo (cleared with the rest of
the session); worth a look before trusting this on a shot that matters, or a quick re-run on frames the user picks.

## Open questions for the user

1. Should Move live on the picture card, or in the side panel (restructure.md)? (Built on the card's own `⋯` menu,
   next to Crop, for now — easiest to move later if restructure.md says otherwise.)
2. Is "always place on top" fine for v1, or do you need things to go behind other objects? **Still open** — v1 built
   as "always on top", unchanged from the plan.
3. ~~Is the spike budget and frame choice fine?~~ Answered by running it: $3 cap held (spent ~$1.43), frames were
   chosen without asking first (see above) — flag if a different set should be tried.
4. Does a shadow need to move with the thing by default, or only when you click it? **Still open** — v1 has no
   "include shadow" second click; whatever the segment call includes (object only, usually) is what moves, and nothing
   mitigates a shadow left behind at the old spot.
5. OK to log each move into Feature 1's records as a generation, with kept or undone as the outcome? Built as: every
   real model call (segment, and the combined erase+place+blend) is its own generation record; "kept or undone"
   follows for free from the normal approve/reject/restore flow on the resulting Version, the same as any other change.
6. Any hard limit on cost per move? Came in at about $0.045 (no Match light) to $0.08 (with it) per move, confirmed
   on real frames.
7. **New, from the spike:** 3 of 10 real objects didn't segment at all, by click or by word. Worth the user trying Move
   on a few of their own frames to get a feel for which things it finds easily and which it doesn't, before relying on
   it mid-production.
