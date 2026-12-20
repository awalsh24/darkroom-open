# 4. Director camera control (plan, Nov 19; no code, no paid calls)

## Problem and evidence
Today the camera is a sentence in `shot.motion`. Only `camLocked` is data, and it becomes Seedance's `camera_fixed`
(`server/services/video.ts` `buildInput`). `cameraTravels()` (`shared/clips.ts`) guesses a move by regex over prose.
The playbook (4.3, 6.3) and `prompts/guide.md` say Kling and Seedance can do push, pan and follow from one first
frame, and that a travelling camera gets no drawn last frame. What nobody has measured is how often the requested move
is the move delivered. Feature 1 will tell us (below). The brief may be wrong that new models are needed; the first
measurement could show prompt wording from structured data is already enough for most moves.

## Approach
1. The camera becomes a shot field, `camera`, with real parameters. It is data in the plan, never prose.
2. A pure function `cameraToPrompt(move, model)` renders the move into wording for the model's prompt rules. This is
   the fallback and the default for every model without controls.
3. Each model entry in `server/config.ts` declares what camera control it has (`cameraControl`): `"prompt"` (all today),
   `"commands"` (Hailuo bracket commands), `"path"` (explicit values). Routing sends a camera-move clip to a capable
   model only when the shot asks for it and the film allows the cost; otherwise the prompt fallback runs.
4. Engine stays generic: move types are geometry (dolly, orbit, crane...), never a look, story or film. Per-model
   limits (max duration, still-scene-only) live on the model list.
5. The final cut stays the user's: the camera move is a shot property they pick; nothing here chooses edits or timing
   between clips.

## Models and APIs that exist today
From `docs/features/model-research.md` (trusted; not re-fetched):
- [MiniMax H3 Max Camera Controls](https://fal.ai/models/minimax/h3-max/camera-controls/api): the only real path API
  (azimuth/elevation/distance keyframes, or 4x4 matrices; truck, pedestal, dolly, pan, tilt, roll presets). $0.05/s
  480p, $0.08/s 768p, $0.16/s 1080p. Scene is frozen, only the camera moves, so it suits still or near-still shots.
- [Hailuo Video-01 Director](https://fal.ai/models/fal-ai/minimax/video-01-director/llms.txt): up to 3 bracket
  commands ([Push in], [Pan left], [Tracking shot]), $0.50 per clip. Page is text-to-video; image-to-video unverified.
- [Kling 4 Reference-to-Video](https://fal.ai/models/kling/v4/reference-to-video/api): copies camera from a reference
  video. Needs a reference clip per move (a library of generic moves we would have to make). fal price unverified.
- Kling 4 I2V (`acting`), Kling 3 Pro (`hero`), Seedance Fast: prompt only.
- Not verified (from the research list): Luma Ray3.2 API controls, Runway Gen-4.5 camera control, Hailuo I2V Director,
  Kling's own API camera control on v3/v4, whether Seedance reference video steers camera.

## Code changes
- `shared/` (types): add `CameraMove` to `Shot`: `{ type, direction, distance, speed, easing, hold }`.
  Types: push, pull, pan, tilt, truck, pedestal, orbit, crane, roll, handheld. `distance` in a unit-free scale
  (small/medium/large plus an optional metres number); `speed` slow/medium/fast; `easing` linear/ease-in/ease-out/both.
  `camLocked` becomes derived: `camera == null || camera.type === "locked"`. Migration keeps the field read-only.
- `shared/clips.ts`: `cameraTravels` reads `shot.camera` first; the regex stays only for old plans (flagged for removal).
- `server/config.ts`: add `cameraControl` and `cameraParam`/builder to `VideoModel`; mark H3 Max Camera Controls as a
  new tier `camera` (path, still-scene only, 480p/768p/1080p price table). No other model entry changes.
- `server/services/video.ts`: `buildInput` calls a per-model camera builder; the image start frame is the same one the
  other tiers use. Cost estimate uses the existing `ClipPricing` table.
- `server/prompts/` new `camera-wording.ts`: `cameraToPrompt`. Wording derives from the Kling rule "camera first, then
  beats" and the guide rule "never combine a camera move with a complex body action" (the plan check enforces it).
- `server/services/plan-checks/shots.ts`: replace the camera regex checks with field checks: move with a drawn last
  frame is an error (existing 4.3 rule, now exact); motion text contradicting the move (e.g. says "locked off") is
  an error; a move type the chosen model cannot do is an error that names a model that can; body action plus path
  camera on the `camera` tier is an error (frozen scene).
- `mcp/server.ts`: shot tool accepts `camera`; plan schema in `server/schemas.ts` validates it.
- Docs: playbook 6.3 gains the field; History line.

## Data model
`plan.json` shot: `camera: { type, direction, distance, speed, easing } | null`. No new table: feature 1's
`generations` record stores the final model input, so the sent camera values and rendered wording are captured. One
new outcome reason chip is already planned in feature 1 ("Camera"); add a second-level split only if the numbers
need it (move wrong vs. move missing vs. subject moved instead of camera).

## UI
- Edit panel of a shot: a Camera control next to the motion box. A type picker (icons), then direction, distance,
  speed and easing as segmented controls. Defaults are sensible so a move is two clicks; "locked off" is the first option.
- A small preview: a top-down diagram of the move (arrow arc for orbit, line for dolly) so values are visible. No
  3D scene; that is outside this batch.
- The rendered prompt wording shows under the control, editable as a one-off override; override is logged.
- Model chip shows when the move routes to the camera tier, with its price versus the default.
- No path drawing in slice 1-2. A free path (drag points on the top-down diagram) is slice 4, if numbers justify it.

## Risks
- A frozen-scene model fits the "pull-in on a still" case only; moves with action (a character running while the
  camera orbits) still depend on Kling prompts. Mitigation: the plan check refuses mixing and says why.
- Image-model continuation (`prev` base) keeps the camera of the picture, so a move across a cut still needs a
  `"next"` end frame plus a short still shot (playbook 4.3). Camera field does not replace that.
- Prompt wording may differ per model and break with model updates; wording lives on the model list.
- Provider surfaces move fast (the research shows deprecated and vanished pages). Pin model ids; guard with one
  real request per model entry before trusting it (brief rule, Nov 10).
- A "hyper-stylized" look might want fast whip moves: models limit speed. `speed: fast` needs the measured outcome.
- Cost: the camera tier is cheap, but a retry loop on Kling 4 is $0.78 per 5 s take at 720p.

## Test plan
- Unit: `cameraToPrompt` golden strings per move and model; `buildInput` per model; plan checks (move vs. last
  frame, move vs. lock, unsupported move); old plans with regex-only camera still load; `layers.test.js` passes
  (no look or film words in the engine).
- e2e (Playwright, test mode): set camera on a shot, see the diagram and wording, regenerate, see the chosen model chip.
- Measurement (the real test, via feature 1): per move type, the share of takes approved without a "camera wrong"
  reason, by model. Done-when target: most takes per move type, on at least 3 test shots in 2 different looks.
- Test mode never talks to a provider, so the spike below is the only real check.

## Slices (each shippable)
1. **Camera as data.** `camera` field, schema, MCP, plan checks, `cameraToPrompt` into the existing models, field
   shown as read-only text in the shot panel. No routing. Ships immediately and starts measurement.
2. **Camera picker UI** with diagram, preview wording, override logging.
3. **Camera tier** (after the paid spike passes): H3 Max Camera Controls in the model list, routing and price display,
   still-scene checks.
4. **Path and keyframes** (only if slice 3's numbers earn it): drag-to-draw path to camera keyframes; optional
   reference-video route (Kling 4 Reference) for moves the path model cannot do.

## Paid spike (run none until approved)
One experiment: same single approved frame from an existing film, six moves (push in, pull out, orbit left, crane up,
pan right, truck left), 5 s each. Arm A: H3 Max Camera Controls at 768p. Arm B: Kling 4 I2V at 720p, camera wording
from `cameraToPrompt`, no end frame.
- Arm A: 6 clips x 5 s x $0.08/s = $2.40.
- Arm B: 6 clips x 5 s x $0.157/s = $4.71.
- Total about $7.11 (plus nothing for storage). If H3 Max only bills fixed lengths, recompute from its API page first.
Score blind, per move: did the camera do the named move (yes/partly/no), did the subject stay still, did the scene
hold its look. The spike decides slice 3. Result and cost are written back to this file.

### Result (run Nov 25, 2026)

**Verification, before any paid call.** H3 Max Camera Controls is not on model-research.md's "Not verified" list
(that list is only: fal price of Kling 4 Reference-to-Video, Kling 3 Motion Control Pro on fal, whether Seedance
reference video controls camera, whether Luma's API exposes every Ray3.2 control, Runway Gen-4.5 camera control,
Hailuo I2V Director, whether Pikaframes/Wan-ATI/Wan-Move moved or vanished, whether Kling's own API still offers
camera control on v3/v4). Re-fetched fal's actual `minimax/h3-max/camera-controls` model/API/llms.txt pages: confirms
`free_camera_preset` (truck_left/right, pedestal_up/down, dolly_in/out, pan_left/right, tilt_up/down, roll_left/right,
s_curve_forward), `camera_trajectory` (ordered azimuth/elevation/distance keyframes), and `camera_poses` (4x4 c2w
matrices) all exist as documented; confirms billing is per second of output with a variable duration (0.92-15s,
default 5 — not a fixed-length model, so no recompute needed); confirms the standard rate in effect from Nov 16, 2026
(fal ran a temporary discount through Nov 15) is exactly $0.05/s 480p, $0.08/s 768p, $0.16/s 1080p as this doc states.
One caveat: "the entire scene is frozen" is the model's suggested default *prompt*, not a hard constraint the API
enforces regardless of what prompt is sent — worth remembering for slice 3's still-scene check (send that prompt
convention; don't assume the API itself refuses body action).

**Setup.** Worktree `spike/h3-max-camera` off main, merged and removed after. Frame: a keyframe from one of the
user's other finished, edited films; not the user's current work in progress, which stayed untouched for this
spike. The frame is a locked-off wide two-shot, soldier mid-stride on a walkway, a seated figure on a throne in the
distance — good depth cues for push/pull/orbit/crane/pan/truck. A standalone script made raw fal queue-API calls
(the same protocol as `server/providers/fal.ts`), reusing the real `cameraToPrompt` (`server/prompts/camera-
wording.ts`) for Arm B's wording, plus one fixed "hold positions; nothing else moves" beat and the Kling 4
`promptTail`. Nothing in `server/` changed; no plan.json/draft.json touched.

**Cost.** Both arms billed by actual output seconds, which ran slightly past the nominal 5s (fal's own "~0.7s
longer" note). H3 Max: 6 clips x 5.1667s x $0.08/s (768p) = $2.48. Kling 4: 6 clips x 5.0417s x $0.157/s (720p) =
$4.75. **Actual total: $7.23** (estimate was $7.11; under the $8 cap).

**Scoring** (watched each clip; one researcher, not a blind panel — flag any close call to the user rather than average
it away):

| Move | Arm | Camera did the move | Subject stayed still | Scene held its look |
|---|---|---|---|---|
| Push in | H3 Max | Yes — strong dolly; preset has no distance control, no mid-range | Partly — mid-stride leg kept moving through the push despite the frozen-scene prompt | Yes |
| Push in | Kling 4 | No — barely perceptible motion over 5s | Partly — stride changed despite an explicit "hold positions" instruction | Yes |
| Pull out | H3 Max | Yes — clean pull-back | Yes | Yes |
| Pull out | Kling 4 | Yes — modest but clear; a new pillar edge enters frame | Partly — slight stride change | Yes |
| Orbit left | H3 Max | Yes — swings to a near-reverse angle (bigger than the requested "medium"; azimuth degrees aren't 1:1 with distance words) | Yes — absolute pose/position unchanged, only the viewpoint moved | Yes |
| Orbit left | Kling 4 | Yes — a comparable swing to a near-reverse angle | Yes | Yes |
| Crane up | H3 Max | Yes, but overshoots — both subjects are pushed entirely out of frame by the clip's end; unusable composition | Can't assess (out of frame) | Partly — consistent look until it ends on an empty wall |
| Crane up | Kling 4 | Yes — a clean raised, angled-down view; both subjects stay framed the whole clip | Yes | Yes — the best single result of the 12 |
| Pan right | H3 Max | Partly — some reframing, direction/amount hard to read with confidence | Yes | Yes |
| Pan right | Kling 4 | No — negligible movement | Yes | Yes |
| Truck left | H3 Max | Yes — a strong lateral sweep to a new angle | Partly — the soldier's apparent orientation changes; could be the camera passing him rather than him moving | Yes |
| Truck left | Kling 4 | Partly — a subtle shift; a new foreground element enters | Yes | Yes |

**Takeaways.** H3 Max's presets are each one fixed-size step, not continuously tunable by `distance`: push, pull,
truck and orbit land as strong, clean moves, but `pedestal_up` badly overshot this composition (slice 3 would need
either its own cap on that preset or a `camera_trajectory` version for crane instead of the preset). Kling 4 via
prompt wording alone was weak on push-in and pan-right (near-zero motion) but strong on crane-up and orbit-left —
inconsistent per move type, which matches this doc's opening question about how often the requested move is the
move delivered. Orbit is the one move both arms delivered reliably and comparably. No clip broke the scene's look;
subject stillness was imperfect on both arms for some moves. This spike does not pick a side on slice 3 — that
decision is the user's, per the open questions below, after they watch the 12 clips themselves.

Clips (named `<arm>-<move>.mp4`, 12 total) and the request manifest are saved locally in a session scratch path on
the machine this spike ran on — not committed to the repo; move or copy them elsewhere to keep them past a routine
cleanup.

## Open questions for the user
1. Which camera moves matter first? Is the list in this brief (push, pull, orbit, crane, pan, truck, roll) right?
2. Is a frozen-scene camera path acceptable for pull-ins and orbits on still moments, or must the character act
   during the move?
3. Spend ceiling for the spike, and one frame from which film to use?
4. Path drawing (slice 4) now or later? Worth building before 2 and 3 are measured?
5. Should distance be in metres (needs scale from the set map) or just small/medium/large?
6. A per-film cost cap on the camera tier, or just show the price?
