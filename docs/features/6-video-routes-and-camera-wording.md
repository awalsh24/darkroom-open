# 6. New video routes and camera wording, from the camera-move test (plan, Nov 30; no code yet)

Source: `docs/spikes/camera-test-results.md` (the real test), `docs/features/4-director-camera-control.md` (camera
field/tier this extends), `shared/clips.ts` `routeOf`, `server/prompts/camera-wording.ts` `cameraToPrompt`.

## Schema findings (read before anything below; two differ from the brief)

Fetched fal's own OpenAPI/llms.txt for all three endpoints (Nov 30) rather than guessing:

1. **`minimax/h3-max/image-to-video`** (for "move"): `image_url` (start), `end_image_url` (end — exists, wire it),
   `duration` (float, 0.92-15, default 5), `resolution` enum `"480P"|"768P"|"1080P"` (uppercase P), `prompt`
   (required), `prompt_expansion_mode` (required-with-default: send `"disabled"` explicitly so Darkroom's exact
   wording reaches the model unchanged). **No bracket-command field, and neither fal page for this endpoint documents
   bracket tokens like `[Pan right]`** (that's Hailuo Video-01 Director, a different model). Camera direction is
   plain prose only, same as every other model. I'm building the bracket wording anyway, since it's free to send as
   plain text and the brief asks for it explicitly, but flagging it as an untested guess the way `camera-path.ts`
   already flags orbit/crane for H3 Max's other endpoint — the user should watch for whether it does anything at all
   before trusting it.
2. **`kling/v4/reference-to-video`** (for "reveal"): `start_image_url`, `end_image_url`, `middle_image_urls` (max 8),
   `image_urls` (max 10, referenced in the prompt as `@Image1`, `@Image2`…), `prompt`, `resolution`
   `"720p"|"1080p"|"4k"`, `aspect_ratio` (default `"16:9"`, `"auto"` adapts to the references — Darkroom should send
   `"auto"` so a 9:16 film isn't forced wide). **There is no multi-shot/cut toggle to turn off.** The only multi-shot
   control is `multi_prompt` (a list of per-shot prompts); leaving it unset and sending one `prompt` is already the
   non-multi-shot path, which is exactly what the test (T1a) used and which still ended on a jump cut. So "turn it
   off" isn't a field to set — there's nothing to turn off. Mitigation is prompt wording only: a fixed tail line
   ("One continuous shot, no cut.") the same way `promptTail` already works for Kling 4's silent-clip line. This is
   a real gap versus what was asked; said plainly here rather than silently building a toggle that doesn't exist.
3. **`kling/v4/image-to-video`** (for mid-frame routing): confirms today's config already has the right field names
   (`start_image_url`, `end_image_url`, `middle_image_urls`, max 8) — `server/config.ts`'s `acting` entry needs no
   fix. No per-keyframe timing field exists (confirmed by the schema, not just assumed): timing stays in the motion
   prompt's words, which playbook 4.3a already says.

## 1. New tier "move" → `minimax/h3-max/image-to-video`

`server/config.ts`: new `FAL.models.move` entry. `startParam: "image_url"`, `endParam: "end_image_url"`,
`middleParam: null`, `cameraControl: "prompt"` with a new per-model wording style (below), `extra: {
prompt_expansion_mode: "disabled" }`, `resolutions: {"480P":0.05,"768P":0.08,"1080P":0.16}` (today's post-promo
rate, Nov 16 on), `defaultRes: "768P"`, `numericDuration: true`, no `stillScene` (unlike the `camera` tier, H3 Max's
image-to-video endpoint doesn't freeze the scene, so a body action is fine here — requirement 6 below).
`shared/types.ts` `Tier` gains `"move"`; `shared/clips.ts` `DEFAULT_ROUTES`/`Routes` gain `move: "move"`; `routeOf`
reads `tier === "move"` straight through, same list as `hero`/`acting`/`camera` — explicit only, never inferred from
`camera.type`, same rule the camera tier already follows.

## 2. New tier "reveal" → `kling/v4/reference-to-video`

`server/config.ts`: new `FAL.models.reveal` entry. `startParam: "start_image_url"`, `endParam: "end_image_url"`,
`middleParam: "middle_image_urls"` (true to the schema, though in practice a shot with mid frames never resolves to
this model — see §3), new field `refsParam: "image_urls"` (max 10) for the flat reference-image list, `extra: {
aspect_ratio: "auto" }`, `resolutions: {"720p":0.157,"1080p":0.235,"4k":0.549}`, `defaultRes: "720p"`,
`numericDuration: true`, `promptTail: "One continuous shot, no cut. Silent clip, no subtitles, no background
music."`, `stripsAudio: true`.

New shot field `clipRefs?: string[]` (`shared/types.ts`), tokens `"char:<id>"`, `"prop:<id>"`, `"loc:<id>"`,
`"shot:<id>"` — a new, purpose-built syntax (not reusing `shared/attach.ts`'s existing `sheet:`/`loc:`/`file:`
convention, since that one can't tell a prop from a character from a frame, and this feature needs to for the
warning in §6 and the `@ImageN` labels). New pure resolver in `shared/clips.ts`: `resolveClipRef(p, ref): { file:
string; label: string; warn?: string } | null` (character → `sheet`, prop → `sheet`, loc → `still.file`, shot →
`frame.file`, the last with `warn: "may copy its pose and props"`). Mirrors `attachChoices`' grouping for the UI's
"+" picker (new `clipRefChoices(p, attached)` next to it in `shared/attach.ts`, same four groups: Characters, Props,
Locations, Frames — but emitting `char:`/`prop:`/`loc:`/`shot:` tokens and labelled accordingly).

`server/prompts/compose.ts` `composeMotion`: when the model has `refsParam` and the shot has `clipRefs`, resolve
them and prepend one preamble sentence Darkroom writes itself — "Reference pictures: @Image1 is Aria's character
sheet. @Image2 is the needle prop sheet." — the same shape `rolesLine` already uses for image prompts, just for the
motion prompt. `MotionRequest` gains `refs?: { file: string; label: string }[]`; `server/services/video.ts`'s `run`
uploads each in order into `input[m.refsParam]`, and the generic `if (req.refs?.length && !m.refsParam) throw` guard
joins the existing end/mid/motion-ref ones.

## 3. Middle keyframes (`mid`) route to Kling 4 image-to-video regardless of tier

`shared/clips.ts` `modelKey`: before reading `routeOf`, check `hasMidFrames(shot)` — if true, return the film's
`acting` route model key outright, whatever `shot.tier` says. `routeOf` itself is untouched (it still reports the
shot's real tier, which the UI needs for the quality switcher's radio state); only `modelKey` (and therefore
`video.plan`/cost and the real clip request) is overridden. `plan-checks/shots.ts` already calls `modelKey(s,
routes)` to find `model`, so the override reaches the plan check for free — the existing "model can't take middle
frames" error naturally stops firing once mid-frame shots resolve to a model that can. No timing field to wire
(confirmed by §schema-findings item 3); nothing else changes.

## 4. Per-model camera wording

`server/config.ts` `VideoModel` gains `cameraWordingStyle?: "plain" | "bracket" | "timeline"` (default plain, i.e.
every existing entry is untouched). `move: "bracket"`, `reveal: "timeline"`. `server/prompts/camera-wording.ts`
`cameraToPrompt(camera, style = "plain", durationS?: number)`:
- `"plain"`: exactly today's output (no behavior change for fast/endframe/hero/acting/motion/camera).
- `"bracket"`: a bracket token (`[Push in]`, `[Pan right]`, `[Orbit left]`, `[Handheld]`, …) in front of the same
  plain sentence — flagged above as unverified for this endpoint.
- `"timeline"`: `"0-{duration}s: {the same plain sentence, lowercased at the start}"`, matching the hand-written
  timeline convention Hero/Acting prompts already use (playbook 6.2). `durationS` comes from the shot's billed
  length, threaded through from `video.ts`/`compose.ts`/`routes.ts`'s `withMeta` (all three already call
  `cameraToPrompt`; each passes its model's style and, for timeline, the shot's duration).
`compose.ts`'s override rule (a one-off typed override always wins outright) is unchanged; it only ever returns the
raw override text, never styled.

## 5. Morph warning — built, calibrated, removed

Built as planned: `server/lib/media.ts` `smallGray`, `server/services/morph-check.ts` `pairSimilarity` and
`morphWarnings`, `shared/clips.ts`'s `MORPH_SIMILARITY_WARN`/`impliesTurn`, a `checkMorph` plan check, and a shot-
card badge. Calibrated against the user's own known-bad pair (shot 33's old first frame vs. its approved last frame,
from the camera-move test) per their instruction before shipping: scored 0.933, correctly above the 0.90 threshold.
But checked against the counter-example they asked for — that same shot's later fix, a redrawn first frame rolled
further away, which should NOT trigger — it scored even MORE similar (0.954). A gradient-based (dHash) alternative
and several grid sizes ranked the two pairs the same wrong way every time: downscaled, neither pair differs much in
overall brightness or texture, only in which way a small, similarly-detailed object faces, which none of these
metrics could tell apart from "this is roughly the same picture." Removed entirely (all of the above) rather than
shipped with a threshold known not to discriminate the one real case tested. The lesson stays in the playbook as
guidance for whoever writes the frames (6.1, "Tested and not added"), not as a system check.

**Later.** A vision-model check instead of a geometric one: give Gemini (which Darkroom already calls for every
picture) the two frames plus the shot's action text, and ask directly whether the subject's pose clearly changes
the way the action says. Closer to how the user would actually judge "did this turn or didn't it" than a pixel score,
and worth trying before another geometric metric — but it's a real Gemini call per check (cost and latency to
weigh), so it wants its own small spike rather than building it straight in.

## 6. MCP and plan check

- `shared/clips.ts` `TIERS` (currently in `plan-checks/rules.ts`) gains `"move"`, `"reveal"`.
- `set_shot`/`set_shots` (`mcp/tools.ts`) already pass any field through via `fields` — the tool description's long
  prose needs the two new tiers and `clipRefs` added so Claude knows the shape and the rules, same as the existing
  paragraph does for `camera`/`mid`.
- `plan-checks/shots.ts` `checkCamera`/`checkSetup`: confirm (no code needed — it's already model-driven) that a body
  action on `"move"` is allowed: the existing `model?.stillScene && hasAction(m)` error only fires for a model that
  sets `stillScene: true`, which the `move` config entry (§1) deliberately doesn't. The `camera` tier's existing
  still-scene error is untouched.
- New `checkClipRefs`: each `clipRefs` entry must resolve (`resolveClipRef`) to a file, and that file's owning item
  must be approved/locked (character sheet locked, prop sheet locked, location still approved, shot frame approved)
  — same shape as the existing `checkSetup`'s "setting not approved yet" error. `clipRefs` set on a tier other than
  `"reveal"` is an error (the field only means something to a model with `refsParam`). A `"shot:<id>"` entry is a
  warning, not an error: "may copy its pose and props — prefer a character or prop sheet, or say in the motion
  prompt what to ignore," which doubles as the UI's warning text.

## 7. UI (match the existing shot card and tier switcher; no new screens)

All in `web/js/steps/animate.tsx` unless noted.
- `QUALITIES` gains `["move", "Move (H3 Max)", "whip pans, shakes, hard pushes — camera-led, character still moves"]`
  and `["reveal", "Reveal (Kling 4 + references)", "a pan or push that reveals someone not in the first frame"]`,
  each showing cost/s like the others (`priceFor` already works once `modelKey` knows the tier).
- New `ReferenceStrip` component, shown in `TakeMaker` under the camera line only when `qualityOf(s) === "reveal"`:
  labelled thumbnails per `clipRefs` entry (reusing `resolveClipRef`'s label), a "+" opening `clipRefChoices`' four
  groups, "×" to remove. A `shot:` entry shows the small warning inline. Edits go through the same `setShotText`
  path as any other shot field, so they save and reload like `motion`/`camera` already do.
- Middle-keyframe badge: wherever the quality/model label is shown (`priceFor`'s `label`, used in the quality
  switcher and the `Generate clip` button's cost line), substitute `"Kling 4 (middle frame)"` when
  `hasMidFrames(s)` — one small label function, not a new component.
- The camera line (`TakeMaker`'s `cam-line` input) already shows `cameraToPrompt`'s rendering; once `cameraToPrompt`
  takes a style/duration, the line shown there is already the exact per-model wording — no UI change beyond passing
  the shot's model style through where `cp.cameraWording` is computed (`routes.ts` `withMeta`).
- "Each take shows the model that made it": already true (`Take.label`, shown in `VersionStage`'s `versionNote` in
  `Stage`) — no change needed, confirmed while reading `animate.tsx`.

## 8. Playbook (`docs/claude-playbook.md`)

- 6.1's tier table gains Move and Reveal, cost/s, and when to use each (from the test).
- 6.3 gains the per-route camera wording (bracket/timeline/plain) and the H3 Max bracket caveat.
- A new short note for `clipRefs` near 4.4/6.3 (camera plates already cover "one picture per camera"; this is the
  closest existing section).
- The test's last four bullets (Seedance 2 lost every test; Veo no better than Kling 3 on first+last; a phone
  reference leaked; first+last morphs on near-identical frames) go in as the "what was tried and not added" note,
  with why (cost and quality both lost to what's already in the tier table; the morph case is a lesson for whoever
  writes the frames, not a system check — §5's warning was tried and removed).

## 9. Data

Already generic: `video.ts`'s `recordGeneration` logs `provider: "fal"`, `model: m.id`, `cost`, `billed` seconds and
`params` for every route the same way; `clipRefs`' resolved files join `recRefs` (role "reference picture") the same
way the end frame and motion reference already do. No new table.

## Before any real paid call

One smoke clip per new route at most (two total): tell the user the exact endpoint and the expected cost, wait for their
OK, same as the spike. Tests stay mock-only throughout (`DARKROOM_MOCK=1`); nothing above touches a real fal key.

## Decisions (the user, Nov 30)

1. Keep the H3 Max bracket wording despite it being unverified for this endpoint: the winning test clips used it,
   and it's free to send as plain text. Flagged as unverified in the playbook.
2. Ship "reveal" with the "One continuous shot, no cut." prompt line as the only mitigation, knowing it isn't a real
   toggle. Playbook note added: check the end of every Reveal take and trim in Edit if it still cuts.
3. The morph warning was calibrated against shot 33's real frames before shipping, per his instruction — see §5.
   Result: removed rather than shipped, since it scored the fix as more similar than the break.
