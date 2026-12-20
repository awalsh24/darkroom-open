# Feature 3: In-between keyframes and paths

Plan only (Nov 23, 2026, session 1: middle keyframes and chained frames). No code, no paid calls. Model facts come
from `docs/features/model-research.md`; the one thing the plan hinges on (Kling 4's middle-frame input) was re-read on
its fal page Nov 19.

## Problem and evidence

A clip gets a first frame and at most a last frame; the model guesses the rest. Two controls are wanted: middle
keyframes and drawn paths. They are not equally available:

- **Middle keyframes: yes, today.** Kling 4 image-to-video (already Darkroom's `acting` tier) takes
  `middle_image_urls`: "ordered keyframes between the first and last frames (max 8)", no extra price, 3 to 30 s
  ([fal](https://fal.ai/models/kling/v4/image-to-video/llms.txt)). **There is no timing field.** Position is array
  order only, and the page doesn't say how frames are spaced, so timing can only live in the motion prompt ("by 2 s
  her hand is on the door"). Whether the model honors that is the open spike below.
- **Paths: no good model**, and out of scope for this session. Trajectory control exists only on deprecated Kling
  1.x motion brush (old quality, can't combine with a tail image) and Wan-ATI/Wan-Move (fal pages gone). This stays a
  later, separately planned part of this doc; nothing here blocks on it.

This session plans middle keyframes and the bottom-strip redesign that shows them (chained frames). It replaces the
"Approach" of the Nov 19 draft with firm decisions; see History below for what changed.

## Decisions

**Chained tiles.** Today the bottom strip (`web/js/workspace/ShotTimeline.tsx`) shows one tile per shot — the start
frame only. A shot's last frame exists (`shot.end`, `shot.endFrame`) but only ever appears inside the per-shot studio
panel (`frameRow` in `web/js/components/studio/models/frame.tsx`), which is what "last frames are hidden under their
first frame" means. The strip now shows each shot as a chain: **first → up to 3 middles → last**. A chain-link icon
sits between every pair of adjacent tiles in a shot's chain and toggles whether the tile after it is linked in; a "+"
appears on a link to insert a middle frame there. That "+" is the only new control — no pills, no checkboxes, no
separate reorder UI (insertion position is exactly where the "+" was clicked; there's no drag-reorder of middles).

**What the chain means for Animate.** Decided (the user, Nov 23): unlinking a middle tile drops only that tile — every
other linked middle still goes to Animate, in order. No prefix cut. For the last tile, linking/unlinking is still
binary and still just today's `endFrame` field: linking sets `endFrame: "own"`, unlinking sets `endFrame: "none"`
without touching `shot.end.file` or its versions, so unlinking the last tile means no last frame, and nothing is ever
deleted by unlinking either kind of tile.

**No delete control.** Unlink is the only control a link gets (decided default, since the brief already fixed the
"+" as the one new control): a skipped middle frame stays in the film, grayed, relinkable, never removed outright.
Removing a middle frame's picture entirely isn't a feature here; if that's wanted later it's a new control, not a
reuse of unlink.

**3 is a constant, not a setting.** Decided default: `MAX_MID_FRAMES = 3` lives as one constant in `shared/clips.ts`,
not a per-film or per-shot setting — Kling 4's own cap (`maxMiddle: 8`) already governs the real ceiling per model, so
3 is Darkroom's own product choice and moves by editing one line, not by adding a setting nothing asked for yet.

**Middle frames are full frames.** Each middle frame gets everything a last frame gets today: prompt, Approve,
Reject, Small fix, Generate again, Upload, versions, Copy prompt (same actions as `frameRow`'s last-frame tile).
Up to 3 per shot (Kling 4's own cap is 8; 3 is Darkroom's own ceiling, kept separate from the model's so it can move
without touching the model entry).

**Staged, not guessed.** A middle frame can't be generated until the tile before it (the start frame, or the
previous middle) is **approved** — stricter than today's last frame, which only needs the start frame's file to
exist (`images.ts:145`), not its approval. The reason is the same one that makes plate-then-character work in 4.4:
the prompt is written looking at the real picture, not a guess of what it'll be.

**Timing stays in words.** No seconds field is sent to the model — there is none to send. `shot.mid[i]` keeps an
optional `at?: number` purely as a UI label ("about 2s"); the real timing is whatever the motion prompt says, and the
clip timeline markers say in the UI that spacing is up to the model.

**Routing.** A shot with any middle frame routes to a model with `maxMiddle > 0`. Today that's only Kling 4
(`acting`), so adding a shot's first middle frame sets that shot's own `tier` to `"acting"` (mirroring how clicking
"+ Last frame" today calls `setEndFrame`, not a plan-only field). Confirmed against fal's own schema
(`fal.ai/models/kling/v4/image-to-video/llms.txt`, read Nov 23): only `start_image_url` is required, `middle_image_
urls` and `end_image_url` are each independently optional, so a shot with middle frames and no last frame is a valid
request, not a special case. The model id is `kling/v4/image-to-video` — fal lists no "Kling 4 Flash" or lite variant
of this endpoint (the Flash-has-no-keyframes note in `model-research.md` is about Kling's own native API, a model
Darkroom doesn't call); `FAL_ACTING_MODEL`'s default already points at the right id, and `middleParam` only goes on
that one entry.

**No confirm dialog on the tier switch** (decided, the user: no). The shot card shows its new model and price the
moment the "+" sets `tier: "acting"`, the way a tier change already shows its price today — no interrupting dialog.
The only warning is the existing budget one: if the switch pushes the film over its cap, that's `overBudget`
(`images.ts:158`, `assertBudget` in `video.ts:92`) firing as it already does for any other cost increase, not a new
check invented for this feature.

The plan check refuses a mismatch exactly as it already does for last frames at `plan-checks/shots.ts:74`
(`model && hasEndFrame(s) && !model.endParam`) — the new rule is the same shape for `mid`.

**Claude recommends them.** The plan-writing rules (playbook) and the MCP's `set_shot`/`set_shots` tools get a
recommendation rule: for a shot 4 s or longer with two or more action beats, a pose the story depends on partway
through, or a reveal, Claude adds middle frames when writing the plan. The plan check can't judge "two action beats"
or "a reveal" — that's Claude's and the user's taste, not a regex — so it only catches the cheap, mechanical half of the
omission: **a shot `dur >= 4` with no `mid` entries gets a warning, never a block** (same "flag rarely, never judge"
rule the other checks already follow, e.g. `plan-checks/people.ts:118`).

## Files touched

**shared/** (used by both server and page)
- `shared/types.ts`: `Shot.mid: Frame[]` (new); `Frame` gets an optional `at?: number` (display/motion hint only,
  middle frames only) — kept on `Frame` itself rather than a parallel array so each tile's own data stays with it;
  `Kind` gains `"mid"`; `MotionRequest` gains `mid?: string[]` beside the existing `end?: string | null`
  (`types.ts:110-115`).
- `shared/clips.ts`: `MAX_MID_FRAMES = 3`; `hasMidFrames(shot)`; extend `routeOf`/`modelKey`/`routeNeedsLastFrame`
  (currently `clips.ts:24-36`) so a shot with middle frames only resolves to a route whose model has `maxMiddle > 0`;
  `linkedMid(shot)` returns every middle frame with `chainLinked !== false`, in order (no prefix cut — a skipped
  middle is simply filtered out, the others still send).
- `shared/frames.ts`: generalize `promptChanged`/`needsPrompt`/`changeReasons` (`frames.ts:239-310`, today keyed by
  `kind: Kind` on `shot.frame`/`shot.end`) to also resolve `shot.mid[index]`; add the "waits for the frame before it
  to be approved" gate alongside `waitingText`.
- `shared/plan-fields.ts`: add `"mid"` to `SHOT_PLAN_FIELDS` (`plan-fields.ts:17-46`); update `filmRecord`/
  `followedShot` defaults (`:107-117`) so an un-planned `mid` reads as `[]`, not missing.

**server/**
- `server/config.ts`: `VideoModel` gains `middleParam: string | null` and `maxMiddle: number` (acting: Kling 4,
  `middle_image_urls`, 8); a general `controls` object for later features (`path`, `camera`, `motionRef`; all absent
  now), so adding a model stays one entry. Only the `acting` entry (`config.ts:171-193`) changes.
- `server/services/video.ts`: `buildInput`/`run` (`video.ts:104-166`) upload each linked middle frame in order and
  set `input[m.middleParam]`; refuse with 409 if the model can't take them (mirrors the end-frame check at
  `video.ts:155`); record the sent middle frames on `pending.req` so a resumed clip reuses exactly what was sent.
- `server/services/images.ts`: extend the `kind === "end"` branches (`images.ts:58,71,139,145,149,164,194,214,
  243,245,304,316,336`) to a parallel `kind === "mid"` path, addressed as `"<shotId>:<index>"`; add the
  predecessor-must-be-approved refusal.
- `server/routes.ts`: `pictureKind` (`routes.ts:30`) accepts `"mid"`; the `/frames/:kind/:item/...` routes
  (`routes.ts:208-232`) parse `item` as `"<shotId>:<index>"` for that kind; the compose-for-MCP `put()` loop
  (`routes.ts:354-368`) includes linked `mid` tiles.
- `server/services/plan-checks/shots.ts`: new checks beside the existing end-frame ones (mirror `:74` for routing,
  `:197` for `cameraTravels`): middle frame count ≤ `MAX_MID_FRAMES`; every middle frame has a prompt; the `dur >= 4`
  no-middle-frames warning described above.
- `server/services/projects.ts`: `normalize()` default `mid: []` (beside `endFrame: "none"` at `:178`);
  `checkPageModels` (`:588-602`) gets the `maxMiddle` equivalent of `routeNeedsLastFrame`; the plan-field pass-through
  list at `:718-720` gains `"mid"`.
- `server/prompts/compose.ts`: `composeMotion` (`:455`) builds `req.mid` from the shot's linked middle frames,
  alongside its existing `req.end` from `composeEndFrame` (`:484`).

**mcp/**
- `mcp/tools.ts`: `set_shot`/`set_shots` descriptions (`tools.ts:429`) name `mid` as a recognized field and point at
  the new playbook section, the way `base` already points at 4.4; `mcp/draft.ts` needs no change (it already passes
  any field in `SHOT_PLAN_FIELDS` through).

**web/js/** (UI; sketch only, see below)
- `web/js/workspace/ShotTimeline.tsx`: the chained-tile redesign.
- `web/js/components/studio/models/frame.tsx` (`frameRow`): each middle tile opens the same full editor the last
  frame does today.
- `web/js/components/frameActions.ts`: `addMidFrame`, `removeMidFrame`, `toggleChainLink`, routed through `kind:
  "mid"` the way `setEndFrame`/`endFrameAct` already route through `kind: "end"`.
- `web/js/components/studio/model.ts`: the chain needs an "insert between" and a link toggle that today's
  `TileRowModel`/`TileAdd` (`model.ts:120-139`, one `add` per group, at the end) doesn't have — new shapes, not a
  stretch of the existing ones, so a location's or a view's row isn't affected.

**docs/**
- `docs/claude-playbook.md`: new section under 4 (after 4.3, last frames) for middle frames and the recommend rule;
  a History line.

**tests/**
- Unit cases listed under Tests; `test/layers.test.js` stays green (middle frames are generic, named by no film).

## Data model

```
Shot.mid: Frame[]           // ordered, 0..3; each a full Frame (prompt, versions, approval…) plus:
Frame.at?: number           // seconds hint, middle frames only; shown in the UI, never sent to the model
Frame.chainLinked?: boolean // default true; false = this one tile is held out of the request, others unaffected
```

- `shot.end` / `shot.endFrame` keep their current meaning and fields; `chainLinked` for the last tile *is*
  `endFrame === "own"` — no new field there, just a new place it's shown and toggled. Unlinking the last tile is
  `endFrame: "none"`: no last frame, same as today.
- `MotionRequest.mid?: string[]` — the resolved file list `composeMotion` hands to `video.ts`: every middle frame
  with `chainLinked !== false`, in their stored order (not a prefix — a skipped one is just missing from the list).
- Named `chainLinked`, not `linked`, because `Frame.linked` already means something else today (`"prev" | "loc" |
  null`: which picture a copied frame followed) — reusing it would silently change that field's meaning.
- No migration beyond defaults (`mid: []`, `chainLinked: true` read as the default when absent). Back up the film
  state first (playbook section 9) before any storage change; with film state in Neon, snapshot via
  `npm run films:export`.

## Migration for existing films

Nothing is stored differently for last frames — `shot.end`, `shot.endFrame`, `shot.endPrompt`, `shot.endSource` are
untouched. An older film loads, `endFrame === "own"` shots show their last frame as the final chained tile with its
link already "on" (nothing to approve again, nothing re-sent), and `endFrame === "none"` shots simply have no tile
there yet, same as today — just reachable from the strip now instead of only the studio panel. `mid` defaults to
`[]` on load (`projects.ts` normalize), same pattern as every other film-level default added since Nov 1. No batch
migration script, no data rewrite, no re-approval.

## UI

Follows `design/restructure.md` (bin, timeline, side panel); read it before building. One sentence per change:

- **Bottom strip** (`ShotTimeline.tsx`): a shot's `.tl-shot` becomes a short horizontal chain of tiles (start, each
  linked middle, the end tile if any), each a `Thumbnail` exactly like today's single tile, with a small chain-link
  button between each pair that's filled when linked and open when not, and a "+" that only shows on hover/focus of a
  linked link and inserts a middle frame there (max 3 reached: no "+").
- **Studio panel** (`frameRow`): opening any tile in the chain (start, a middle, or the end) shows that tile's full
  editor; a middle frame's editor is identical in shape to today's last-frame editor, just one of up to three.
- **Clip timeline / Animate**: the clip's markers row shows start/mid/end dots with an optional "about Ns" label from
  `at`, captioned once, in context, that spacing is up to the model, not Darkroom.
- **Minimal clicks** (per the overhaul rule): the "+" opens the new middle frame ready for a prompt, same as "+ Last
  frame" does today; Approve/Reject/Small fix are the same buttons used everywhere else.

## Test plan

- Unit: plan-check cases (middle frame on a model without `maxMiddle`, more than 3, no prompt, the `dur>=4`/no-middle
  warning firing and not firing); `linkedMid` skips only the unlinked tile, keeping the rest in order; predecessor-
  must-be-approved refusal in `images.ts`; `composeMotion` puts `req.mid` in order.
- Mock-provider e2e (`npm run e2e`): add 3 middle frames, approve each in turn, generate — the mock records all 3 in
  `middle_image_urls`, in order; unlink the middle one, generate — the mock receives `[mid0, mid2]`, skipping only the
  unlinked one; relink — nothing was lost, the skipped tile still had its picture the whole time.
- `test/layers.test.js` stays green.
- Real proof: the Nov 19 paid spike (unrun) is still the gate — one shot, start + one middle + end on Kling 4 at
  720p, two takes (with/without the timing sentence), ~$2.51; a 3-middle 12 s take after, for ~$4.40 total — then one
  real film shot, per the brief's "Done when": a multi-keyframe clip hits its poses.

## Risks

- **No timing control** on Kling 4: poses may land at the wrong moment, or blend (a morph). The spike must run before
  slice 4 (UI) is worth building.
- Middle frames each cost an image generation; a 3-middle clip costs 3-4x the frame work of a plain shot.
- Kling 4 is $0.157/s at 720p, $0.235/s at 1080p — a shot that gains a middle frame also gains Kling 4's price over
  whatever cheaper tier it was on. Decided: switch it quietly like `endFrame` does, show the new model and price on
  the shot at once, and only speak up via the existing budget-cap warning if the switch pushes the film over it.
- Middle-image size limits aren't documented on the fal page; assumed to match the start image.
- The chosen model may be deprecated or repriced; capability lives in the model list, so swapping stays a one-entry
  change.
- Layering: the engine must not name a look or a film; middle frames and the chain are generic, covered by
  `test/layers.test.js`.
- Test mode never talks to a provider, so the spike is the only real proof (Nov 10 lesson) — mock e2e checks wiring,
  not whether Kling 4 actually hits the pose.

## Slices (each shippable, each its own branch)

1. **Spike** (above, unrun). Real proof that Kling 4 actually hits a mid-clip pose stays owed separately — mock mode
   never talks to fal, so nothing here substitutes for it. Built anyway, on the user's instruction, on `feat/keyframes`
   off `main`, in mock mode and the Neon dev branch only; one commit per slice below, never pushed or merged.
2. **Capability record** in `config.ts`, plus `video.ts` sending middle frames and `compose.ts` building `req.mid`.
   No UI; drivable through the MCP alone.
3. **Plan fields and checks** (`shared/plan-fields.ts`, `plan-checks/shots.ts`, the MCP tool text, the playbook
   section and its recommend rule).
4. **Chain UI**: `ShotTimeline.tsx` redesign, chain-link toggle, the "+", `frameRow`'s middle-frame editor, clip
   timeline markers.
5. Paths: unchanged from the Nov 19 draft, still a separate, later planning session — not touched here.

## Open questions — resolved Nov 23

All four are answered; recorded here for history, not left open.

1. **Chain-break reading → per-tile skip.** Unlinking drops only that one tile; everything else linked still sends,
   in order. No prefix cut.
2. **Silent tier/price change → yes, quietly.** No confirm dialog; the shot shows its new model and price at once;
   only the existing over-budget warning can speak up, and only if the switch actually crosses the cap.
3. **Unlink vs. delete → unlink only (my recommended default).** The brief already named the "+" as the one new
   control; a delete button would be a second one nothing asked for. A skipped middle frame stays, grayed,
   relinkable.
4. **Hard constant, not a setting → yes (my recommended default).** `MAX_MID_FRAMES = 3` in `shared/clips.ts`. The
   model's own `maxMiddle` already caps what's physically possible per model; 3 is Darkroom's product choice and
   moves by editing one line if that ever needs to change.
