# Feature 10: sound and voice, the backend

Plan written before building, on `feature/sound-pass` (branched off `main`). Each numbered section below is one step;
build and test each one before starting the next, commit as it lands. Scope: data, server, providers, MCP tools, the
playbook, export, and the one Film settings field in step 1. Edit page UI is out of scope — anything the page needs
goes through `shared/`, API routes and the MCP, keeping the existing Edit page working.

## Why

Claude's sound pass on that film (`untitled-film-5`) placed 30 effects; the two checked were both wrong — a tiny
hobby saw came back as loud continuous sawing, and clinks for a pickup landed about a second early. Causes, all of
which apply to every effect in that film: one ~4s file per clip with no picture to time against; prompts that name
objects ("saw") instead of sounds, and that bundle several events plus room tone and mood words; a provider call
with no `model_id` (silently on the deprecated v2 sound model) and the loosest `prompt_influence`; no playbook
guidance on sound; 29 of 30 effects with `shotId: null`; and lines that don't match clip timing because only an
over-length line gets a warning today.

## What's already true in the code (checked before writing anything, not assumed)

- **`Character.voice` and the film-level `voices` plan field are already dead code.** They're written through the
  plan pipeline (`shared/plan-fields.ts`) but nothing at runtime reads them — the real voice choice lives on the Edit
  timeline document, `tl.voices[charId] = { id, name }`, set by `editor.setVoice` / `PUT /edit/voices`. This is the
  exact gap `docs/backlog.md`'s "Drop plan fields nothing reads" item names. **Step 3 below is the fix for that
  backlog item — it closes, rather than duplicates it.**
- `Shot.scene` already exists (used today only for the returning-character continuity rule, playbook §3/4.2) — it's
  the natural key for a location's scene-level ambience override in step 2, no new shot field needed.
- `shared/clips.ts`'s `VO_LINE` regex already parses `BEAR: [quietly] Up you get.` correctly — the speaker group
  doesn't allow brackets, but the text-capture group is unconstrained, so brackets land inside the captured text
  untouched. Step 4's work is stripping brackets from the *already-parsed* text wherever it's reused downstream
  (motion prompts, `secondsNeeded`, captions, the plan check), not fixing the parse itself.
- `buildDefault` (`server/services/editor.ts`) makes exactly 1 text + 1 main (video) + 3 named audio tracks
  (Voiceover, Music, Sound effects) today — not "2 picture + 3 sound." Step 8 rewrites this and needs a migration
  for every film that already has those three named tracks.
- `EditItem` has no tie/link field and `Track` has no `role` field — both are new in step 7/8, with
  `normalizeEdit`'s existing guard-and-strip pattern (it already does this for `claudeDraft` and `words`) as the
  template for how to validate them.
- `renderFrames`'s 12fps cap (step 9.4 wants up to 24 over ≤2.5s windows) is duplicated in two places:
  `editor.renderFrames`'s own clamp and the MCP tool schema in `mcp/tools.ts` (`fps: z.number().min(1).max(12)`).
  Both need to change together or the MCP layer truncates it first.
- `set_film`/`set_character`/`set_location`/`set_shot` all take a generic `fields: z.record(...)` at the MCP layer —
  real validation happens one layer down, against `shared/plan-fields.ts`'s `KNOWN` sets, at the draft/plan-check
  layer. So every new field in steps 1–2 is a `plan-fields.ts` change (plus a plan-check rule where one's needed),
  not an MCP schema change.
- `fit_audio`'s shape (`{ stretch?, trimSilence?, splitAt?, clipSpeed? }`) already matches what steps 5/7/11 need; no
  shape change there, just more callers.
- The rejection pattern step 10 should reuse already exists: Postgres `outcomes(generation_id, kind, reason, note,
  at, ms_since_ready)` (`docs/features/1-data-collection.md`), written by picture/clip actions today, with reason
  chips in `shared/reject.ts`. A new `kind` (`sound`) on the same table, not a parallel structure.
- No RIFE/interpolation reference exists anywhere yet — step 11 is new from scratch, and `FAL.models` (the
  image-to-video tier/route config) isn't the right home for it: those entries are wired into `shared/clips.ts`'s
  `routeOf`, which interpolation has nothing to do with. It gets its own small config block.

## ElevenLabs API, verified against the live docs (not assumed from the brief's wording)

- **`POST /v1/sound-generation`**: `model_id` enum today is `eleven_text_to_sound_v2` (default) and
  `eleven_text_to_sound_v3` — v3 is a real, current, non-"coming soon" option. `loop`, `duration_seconds`
  (0.5–30), `prompt_influence` (0–1, default 0.3) are documented model-agnostically; nothing says any of the three
  is v2-only. `server/providers/elevenlabs.ts`'s `soundEffect()` sends none of `model_id`/explicit `prompt_influence`
  today and its own logging hardcodes the v2 label — confirms the brief's complaint exactly.
- **`POST /v1/text-to-dialogue/with-timestamps`** is real. `inputs: [{ text, voice_id }]`, up to 10 unique voice
  ids, **2,000 characters total across all `inputs[].text` per request** (not per line) — this is the real number
  step 5's chunking must respect, tighter than the brief's own guess. `model_id` defaults to `eleven_v3`; `eleven_v4`
  exists as a distinct model (see below) but isn't named as an allowed value on this endpoint's own docs page — needs
  a live `GET /v1/models` check (`can_do_text_to_speech`) before assuming v4 works here, not an assumption either way.
  Response: `voice_segments[]` with `voice_id`, `start_time_seconds`, `end_time_seconds`, `character_start_index`,
  `character_end_index`, `dialogue_input_index` (which input line the segment belongs to) — enough to cut the
  returned audio into one file per line and place each under its shot. Character-level timing also comes back in
  `alignment` (no word-level option) — reuse the same character→word grouping `generate_voiceover_draft` already
  does for `words`, rather than inventing a second alignment reducer.
- **`eleven_v4`** exists now (announced as ElevenLabs' newest TTS model, faster and — per their own benchmarks —
  preferred in blind tests over v3; supports dialogue too). Per the brief: default stays `eleven_v3` everywhere;
  before switching anything, check `v4`'s availability on the user's actual plan (a real `GET /v1/models` call with their
  key) and report back — never switch unilaterally.

## 1. Film-level Sound field

- Add `sound?: string` to `Film` (`shared/types.ts`) and to `shared/plan-fields.ts`'s top-level `KNOWN` set, settable
  through `set_film`. Editable in Film settings next to the style bible (small UI addition, in scope as "the one
  Film settings field" the brief carves out).
- Enforcement, in code not just the playbook:
  - A new plan-check rule (home: `plan-checks/film.ts`, alongside the other film-level checks) that the sound pass
    tool (step 9) refuses to run while `film.sound` is empty — checked server-side in the tool handler itself, the
    same place `publish_plan` already refuses on any check error, not just a lint warning.
  - `generate_voiceover_draft`, `generate_sound_effect_draft`, the new dialogue tool (step 5) and the new sound-pass
    tool (step 9) all echo `film.sound` back in their MCP reply, the same way `fit_audio`'s reply already echoes
    state Claude needs for its next call.

## 2. Ambience on locations, with scene overrides

- `Location.ambience?: string` (room tone / background bed), added to `plan-fields.ts`'s `KNOWN.location`, settable
  through `set_location`.
- Scene override: a map on the location, keyed by `shot.scene` — `Location.sceneAmbience?: Record<string, string>`.
  Reusing `shot.scene` (already there, already the thing that distinguishes "same bedroom, night" from "same
  bedroom, morning") avoids a new identity concept; the alternative (a field on the shot itself) would duplicate
  scene identity Darkroom already has. Settable through `set_location` as a plain field (a record is still a
  "field" at the `KNOWN` layer — no new MCP verb needed).
- A shot's resolved ambience = `location.sceneAmbience?.[shot.scene] ?? location.ambience`.

## 3. Voices belong to the character — closes the "drop plan fields nothing reads" backlog item

- Add `Character.ttsVoice?: { id: string; name: string } | null` (distinct name from the existing, dead `voice`
  field, which stays as-is: the casting-brief text Claude searches the voice library with, per the brief). Top-level
  lead gets the same field at the film's top level, matching how `design`/`matte` already split lead-vs-cast.
  **Exact name per the user's addition (so the Edit page can be built against it now): `ttsVoice`, not a Claude-chosen
  name.**
- New route: `POST /api/projects/:id/cast/:charId/voice`, body `{ id, name, owner? }` — sets `ttsVoice` on that cast
  member (or the top-level lead when `charId` is the lead's id). This is the route the Edit page's Voice tab will be
  rebuilt against (separately, by whoever is building that page) — not something this feature wires the current
  Voice tab component to itself. **No `web/js/` page component changes beyond the Film settings Sound field**, per
  the user's addition; the existing Voice tab keeps calling the old `PUT /edit/voices` route unmodified.
- `ttsVoice` becomes the real source of truth; the old route stays working as a compatibility shim —
  `PUT /edit/voices` now writes straight through to `character.ttsVoice` (by matching `charId`) instead of a
  separate `tl.voices` map, and `editor.voices()`/`getEdit()` synthesizes a `tl.voices`-shaped read from
  `ttsVoice` for any code that still expects it. The existing Edit page keeps compiling and working unmodified.
- Migration: on film load, if an old film's stored `tl.voices[charId]` exists and the matching character has no
  `ttsVoice` yet, copy it over once (idempotent, in `editor.getEdit`'s load path, same place other load-time
  normalizations already live).
- `set_character` can set `ttsVoice`. `list_voices` unchanged.
- Update `docs/backlog.md`: remove the "Drop plan fields nothing reads" item (superseded) with a one-line pointer to
  this feature.

## 4. One script, with ElevenLabs v3 audio tags in brackets

- No new field — `shot.vo` keeps its existing convention, now allowed to contain `[tag]` audio direction.
- `spokenLines`'s parse is already bracket-safe (confirmed above). Add `stripTags(text): string` to `shared/clips.ts`
  and call it everywhere a line's *text* (not the raw `vo` field) is reused outside the ElevenLabs call itself:
  `dialogueAddition` (motion prompt), `secondsNeeded`, the Edit page's caption text, and the plan check's dialogue
  warning. The raw bracketed text keeps going to ElevenLabs untouched (dialogue tool, step 5).
- Tests: a line with `[quietly]`/`[sighs]`/multiple tags strips cleanly for each of the four call sites; `(off)`
  parsing and speaker-name matching are unaffected (regression test against the existing `motion-prompting.test.js`
  fixtures).

## 5. Dialogue: one generation per scene, split by speaker — built Dec 2

- New MCP tool `generate_dialogue_draft(film, scene)` (`editor.generateDialogueDraft`): every shot carrying
  `scene` must already be on the main track (refused by name otherwise, same discipline `makeAudioDraft` already
  has for `shotId`); every matched speaker (on-screen or off) must already have `character.ttsVoice` set (refused
  by name otherwise); a line whose speaker doesn't match any cast member (narration) is skipped, not generated,
  and reported back in the reply's `skipped` list rather than silently dropped.
- Provider (`elevenlabs.ts`): `dialogueWithTimestamps(inputs, model)` calling
  `POST /v1/text-to-dialogue/with-timestamps` (verified against the live API reference, Dec 2). `inputs[].text` is
  `spokenLines`' raw text (tags and all — this is the one call that's allowed to see them, per step 4).
  **`chunkDialogue`, in `editor.ts`: chunks at the two real caps** — 2,000 total characters across `inputs[].text`,
  at most 10 unique voice ids per call — a scene that doesn't fit becomes consecutive calls.
- **Simpler than first planned: no master-file concatenation.** Since the end product is one audio asset per
  *line* (never one asset per scene), each chunk's own returned file is cut directly into its lines right after
  that chunk's own call returns (`trimAudioFile`, `server/lib/media.ts` — output-seeked and re-encoded to mp3, not
  a stream copy, so an arbitrary cut point never lands on a bad frame boundary) — there's no single "whole scene"
  file to assemble first.
- Each line's `words` come from slicing the response's shared `alignment` by its own `voice_segment`'s character
  range, through `wordsFromAlignment` (already factored out of `speakWithWords`, now shared by both), shifted so
  the cut clip's own first word starts at 0 rather than wherever it fell in the full combined reply.
- Placement: tied at `{ to: <the shot's main-track clip id>, offset: 0 }`, `role: "voice"`, `status: "draft"`,
  `prompt` holds the raw (tagged) text that was actually sent. Multiple lines under one shot land on different
  free sound tracks automatically (`freeTrack`), rather than overlapping at the same start. A genuine first draft
  only — Claude is expected to check it with `render_frames` and move it with `edit_timeline` afterward, same as
  the brief says; this tool never guesses mouth-timing itself.
- Model: `eleven_v3` (`VOICE.model`'s default), not exposed as a tool parameter yet. Before ever switching to
  `eleven_v4`, call `GET /v1/models` with the user's key, confirm `can_do_text_to_speech` and dialogue support, and
  report back — a one-time research task logged in this doc's History, not a code branch that silently prefers v4.
- One take: this tool never regenerates an existing line's audio on its own; only a fresh call does.

## 6. Sound effects: rebuild the provider call and the tool — built Dec 2

- `elevenlabs.ts` `soundEffect()`: always sends `model_id: "eleven_text_to_sound_v3"` (confirmed real and current,
  above) and takes an explicit `promptInfluence`/`loop` instead of relying on the API's 0.3 default. The old
  v2-labelled generation-record logging now says `eleven_text_to_sound_v3`, the model actually being called.
- **Unified, not duplicated:** feature 8's `generate_sound_effect_draft` used to run its own copy of this logic
  inside `makeAudioDraft`. That branch is gone - `addSfx` (built for the user's `edit/sfx` route, Dec 2, pulled
  forward out of order) is now the one implementation both the route (`claudeDraft` off) and the tool
  (`claudeDraft: true`) call. `makeAudioDraft` is voiceover-only now; its own `AudioDraftRequest` type dropped
  every sfx-only field.
- Two kinds, distinguished by `kind: "effect" | "room"`:
  - **Effect:** `promptInfluence` defaults 0.75 (literal/foley); refused (a 422, not a warning) if it comes back
    longer than the clip it's tied to, unless `designed: true` (a sound meant to span clips) — checked after
    generation (real money was already spent), so a refusal still leaves a failed-generation row, not a silent
    no-op. **Requires a shot** (`id`/`n`) to tie to, at the MCP layer — see the `shotId: null` finding below.
  - **Room:** `loop: true`, defaults to the longest loopable length (30s) unless `durationSeconds` says otherwise,
    `promptInfluence` lower (design, not literalism) — never held to the too-long rule, which is effect-only. Can
    take a shot (ties to it, lining up at its start) or a bare `start`, since it isn't meant to belong to one clip.
- No music generation — the tool has no path to it at all (not a flag to leave off; it simply isn't one of the two
  kinds), matching the brief's "never generated unless I explicitly ask."
- A circuit breaker on the month's ElevenLabs characters (`assertUsageHeadroom`, 90% used refuses further spend)
  used to live only in `makeAudioDraft`, covering voiceover and the old sfx branch together; now shared by
  `addSfx` too, so the user's own page-driven generation gets the same protection Claude's tool calls always had.
- Prompt rules still to land in `docs/claude-playbook.md` (new sound subsection under §6), verbatim from the
  brief's six rules, plus a one-line version in the tool's MCP description.
- **`shotId: null` root cause, found, not guessed:** traced before changing anything, per "no band-aid fixes."
  `generate_sound_effect_draft` never silently defaulted an effect to no shot — the OLD code accepted a call with
  neither `id`/`n` nor `start` and simply appended it to the end of the Sound effects track. 29 of that film's
  30 effects having `shotId: null` means Claude's own session, in that film, called the tool 29 times without
  naming a shot — a usage pattern the tool's own permissiveness allowed, not a Darkroom bug to patch. The real
  fix is exactly what step 5's dialogue tool already does and what this step's `generate_sound_effect_draft`
  rebuild now does too: **refuse an effect with no shot to tie to**, at the MCP layer, before any call is made.
  Once the tool can't be called that way, `shotId: null` (and an untied effect) becomes structurally impossible
  for a new effect, not just discouraged in the playbook. Regression test: `test/mcp.test.js`'s audio-draft
  integration test now asserts this refusal by name.

## 7. Tie: sound that follows its clip — built Dec 2

- `EditItem.tie?: { to: string; offset: number } | null` and `EditItem.orphan?: boolean` already existed (pulled
  forward for `addSfx`); normalizeEdit's guard-and-strip for both already shipped with that work. This step is
  the rest: making a tie actually **do** something when the timeline changes around it.
- `shiftTied(t, toId, delta)` (`shared/edit.ts`, private): every item tied to `toId` moves by exactly `delta` -
  never recomputed from the stored offset (that would snap back an item someone just deliberately dragged). Called
  from inside `rippleMain` (after computing each main item's own new `start`, comparing it against what it was)
  and from `reorderMain` (which has to assign `start` directly, before calling `rippleMain`, just to establish the
  new order `itemsOn`'s own sort depends on - so it needs the identical before/after/shift treatment `rippleMain`
  gives everything else, not a free ride from calling `rippleMain` afterward). `trimEdge` and `splitItem`'s own
  `rippleMain` call cover trimming/splitting for free. Together this is every way a main-track clip's position
  changes today.
- `splitItem`: a tie stays with whichever piece now contains the tied item's own absolute position - checked
  against the new right-hand piece's `start` before `rippleMain` runs (which is already correct at that point: a
  split's right piece starts exactly at the cut time, with nothing left to ripple into that number first).
- `removeItems`: tied items are **never** deleted with their clip - `tie` is cleared and `orphan: true` is set
  instead, so an orphaned sound surfaces as needing attention rather than silently vanishing.
- `tieItem(t, itemId, toId, offset)` / `untieItem(t, itemId)`: the pure functions `edit_timeline`'s new `tie`/
  `untie` ops call. Tying **places** the item at `to.start + offset` (not just labels it with a relationship it
  doesn't occupy) - matches `addSfx`'s own behavior and the tool description's own wording ("ties ... at offset
  seconds from its start"). Refuses (returns `false`, caught by the MCP layer as a 400) rather than writing
  something `normalizeEdit` would just strip on the next save: the item must be audio, and the target must be a
  real item currently on the main track.
- `edit_timeline`'s op enum (`mcp/tools.ts`, was `split|trim|remove|move|reorder|set|transition|freeze`) gains
  `tie {id, to, offset}` and `untie {id}`, dispatched in `applyOps` (`server/services/editor.ts`) to the pure
  functions above - the MCP schema has its own separate zod enum from the TS `EditOp` type, so both needed the
  same two values added.
- **The `move` op's own special case:** moving a tied item directly (not as a side effect of its clip moving) is
  deliberate repositioning - fit_audio's whole job, and exactly what the brief means by "Claude then checks with
  render_frames... and adjusts." `move` now recomputes `tie.offset` from the new position when the moved item has
  one, instead of leaving a stale offset that the next `rippleMain`-driven follow would contradict.
- **Take-swap note, not yet exercised:** "a clip's `id` survives a take swap" (the user's addition) is what keeps a
  tie's `to` valid across one - nothing in this step's own code depends on how take-swapping works, since ties key
  on id alone, but there's no take-swap feature built yet to write a real test against; flagged for whenever one
  lands, not guessed at here.
- Tests cover every case above directly against the pure functions (`test/edit.test.js`), plus the `edit_timeline`
  ops end to end through `applyOps`, including a batch that unties, re-ties and then reorders the tied clip in one
  call (`test/editor.test.js`) - no server/MCP round trip needed to prove the shared rules, matching how
  `splitItem`/`trimEdge` etc. are already tested.

## 8. Free tracks and roles — built Dec 2

- `buildDefault` now makes 1 text + **2 unnamed picture tracks** ("Overlay 1"/"Overlay 2") + 1 main + **3 unnamed
  sound tracks** ("Audio 1"/"Audio 2"/"Audio 3"), all `keep: true` like the named tracks they replace. The film's
  song (if any) lands on the third sound track with `role: "music"` set directly, rather than a hardcoded track id.
- `EditItem.role` (already added earlier for `addSfx`/the dialogue tool) is now set everywhere an audio item gets
  created: `makeAudioDraft` (voiceover) sets `role: "voice"` and `status: "draft"`, which it hadn't been doing.
  `makeAudioDraft`'s own preferred-track lookup (`tr.name === "Voiceover"`) is dropped entirely — dead code the
  moment the migration below runs, since no track is ever named that again after a film's first load.
- Migration: **a real one-time rewrite, not a read-time translation** — step 3's first pass got this wrong, and
  was corrected before this step was even reached (see step 3's note); `migrateTrackRolesOnce` follows the exact
  shape `migrateVoicesOnce` was fixed to use. A film whose timeline still has tracks literally named
  "Voiceover"/"Music"/"Sound effects" gets every item on each track tagged with the matching `role` (unless it
  already has one), the track's `name` cleared to a generic one, and that rewritten document saved once
  (swallowing `EditConflictError` the same way — a race with another reader doing the same migration first, not a
  real conflict). Called from `loadTimeline` right after the voices migration; every load after the first sees a
  document with no legacy-named track left, so it's a genuine no-op from then on.
- Export (`buildRenderArgs`, used by the real export and by `render_frame`/`render_frames`/`render_clip` alike —
  one filter-graph construction, so a Claude check sees the same mix the export would produce): music ducks under
  voice via a real ffmpeg `sidechaincompress` (not a guessed overlap window with manual gain automation), driven
  by `role`, never track name. The final mix gets `loudnorm=I=-14:TP=-1:LRA=11` — **single-pass, not two-pass**:
  a real two-pass measure-then-correct would need a second ffmpeg invocation this render pipeline doesn't run
  yet, so this is flagged as a precision upgrade rather than silently claimed. `loudnorm` is skipped below 3
  seconds of total render length, since `render_frame`/`render_frames`/`render_clip` can ask for windows far
  shorter than that and `loudnorm` needs more than a couple of seconds to measure anything meaningful - found by
  running the real render-check tests against the new filter graph, not guessed at.
- **Two real ffmpeg bugs found and fixed while building this, not just gaps:**
  1. A filter-graph label reused as input to two different filters (the same voice stream feeding both the
     sidechain reference and the final mix) can break this ffmpeg build's filtergraph parser - but only once a
     video chain is *also* present in the same graph (`"Stream specifier 's1'... matches no streams"`, reliably
     reproduced in isolation). Every such reused label now goes through a real `asplit` instead of being
     referenced twice.
  2. `sidechaincompress` has its own EOF handling, unlike `amix`'s `duration=first`, which already pads every
     other stream to the full render length: a short voice line or a music bed shorter than the whole render can
     cut the compressor's *output* short right where its shorter input ends, rather than coasting on silent/at
     rest like the rest of the mix does. Both the sidechain and the main (music) input going into
     `sidechaincompress` are padded with `apad=whole_dur=<total>` first.
  Neither bug was visible from "the render didn't crash" - both were only caught by a test that measured real
  audio levels (`test/editor.test.js`, `"export ducks music under voice..."`): sine tones at two frequencies, a
  band-pass isolation of the music's own band during and after the voice window, and a `loudnorm` measurement
  pass on the already-rendered output confirming it already sits near -14 LUFS integrated.

## 9. The sound pass — built Dec 2

- **Split in two, once it came time to actually build it**: steps 2 (room beds) and 3 (dialogue) are deterministic
  from data already on the film - no creative judgment needed, so `run_sound_pass` really can be one orchestrated
  tool call for those. Spotting and writing an effect prompt (steps 4-5, "a saw lifts here, needs a scrape") is
  not deterministic - it needs Claude to actually look at frames and decide what's happening, which no
  server-side tool can do on its own. `run_sound_pass` automates the first half; effects stay an iterative loop
  Claude drives itself with `get_sound`/`render_frames`/`generate_sound_effect_draft`/`place_sound_at_frame`.
- `get_sound(film)`: `film.sound`, the cut's scenes (consecutive main-track clips sharing a shot's `loc`+`scene`),
  each scene's resolved ambience (scene override if the location has one for it, else its default - step 2), each
  clip's kept range (`start`/`end`), its lines (`spokenLines`, tags and all), and its existing sounds tied to that
  clip (role, status, tie, prompt, flag). Also lists anything `orphan: true` film-wide.
- `run_sound_pass(film)`: refuses up front if `film.sound` is empty. For each scene from `get_sound`: lays one
  room bed (`addSfx`, `kind: "room"`, tied to the scene's first clip, `claudeDraft: true`) unless one's already
  there (checked by role, not regenerated); generates that scene's dialogue (`generateDialogueDraft`) unless every
  line already has a tied voice item. A scene with lines but no `scene` tag can't be targeted by
  `generate_dialogue_draft` (which keys on it) - reported in `skippedDialogue`, not guessed at or silently
  dropped. Returns what it placed, what it couldn't (`dialogueIssues`, `skippedDialogue`), and a fresh `get_sound`
  so Claude can see what's left for effects without a second call. Idempotent: a second run with nothing new to
  do places nothing.
- `render_frames`'s cap raised to **24fps over a window of 2.5s or less** (the exact contact-frame case this step
  needs), 12fps otherwise - changed in both `editor.renderFrames`'s own clamp and the MCP tool's zod schema (the
  two didn't share one constant, so both needed the same change). `MAX_CHECK_FRAMES`/`MAX_CHECK_CLIP_SECONDS`
  untouched.
- `place_sound_at_frame(film, itemId, at, baseRev)`: measures the item's own file for its attack offset
  (`attackOffset`, already built for `addSfx`) and repositions it via the exact same tie-aware `move` op
  `edit_timeline` already has - `start = at - offset`, and a tied item's offset is recomputed to match, the same
  as any other deliberate move (step 7). Claude never hand-calculates a start time for this path, matching the
  brief exactly.
- Setting the first mix by role is already real (step 8's export ducking/loudnorm) - nothing left to do here.
- The `generate_sound_effect_draft` tool, `render_frames`, and `edit_timeline`'s `move`/`tie` ops are the loop
  Claude runs for effects itself; `run_sound_pass` doesn't call them, since it has no picture to look at.

## 10. Approval, rejection and flags — built Dec 2

- `EditItem.status`/`flag`/`prompt` already existed (pulled forward with `tie`/`role`/`orphan` for `addSfx`). This
  step is what actually enforces and records against them.
- `setSoundStatus` (`server/services/editor.ts`): refuses `status: "approved"` from a Claude-originated call
  (`by: "claude"`) before touching anything — enforced in code, not just by the tool description. A rejection
  writes a row to the **existing** `outcomes` table (no parallel table): `kind: "rejected"`, `itemKind: "sound"`,
  `file` (so it correlates to its `generations` row the same way a picture/clip rejection already does), the given
  `reason`. Approval writes no outcome row (matching the picture/clip precedent — only rejections are logged
  there). **No fixed reason list yet**: `shared/reject.ts`'s `REJECT_REASONS` is picture/clip-specific
  (layout/character/style/camera/motion/other) and nothing renders a sound reason chip to constrain to, so any
  short string is accepted as-is for now — adding sound-specific chip ids there is for whoever builds the Edit
  page's sound panel, not guessed at here without a UI to drive it.
- `POST /api/projects/:id/edit/items/:itemId/status`, body `{ status: "approved" | "rejected", reason? }` (exact
  shape per the user's addition) calls `setSoundStatus` with `by: "aidan"` - no `baseRev`, matching
  `saveEditChange`'s own fresh-load-and-retry pattern every other audio write already uses, not `edit_timeline`'s
  explicit-revision one.
- MCP `set_sound_status`: its own schema only ever offers `status: z.enum(["rejected"])` - "approved" isn't a
  value the tool can even send, let alone one `setSoundStatus`'s own runtime guard has to catch (defense in
  depth: both the schema and the service refuse it). Flagging stays `edit_timeline`'s `set` op with
  `fields: { flag: "..." }`, now widened to allow `flag` and `role` (never `status` - that stays `set_sound_status`
  alone, so the one way to approve or reject can't be bypassed through a generic field-setter).

## 11. Lines that run longer than their clip — built Dec 2

- Default fix order unchanged: `fit_audio`'s existing `clipSpeed` still runs first. Interpolation is a second,
  best-effort step layered on top of a slow-down that already happened, not a replacement for it.
- `INTERPOLATION.rife` added to `server/config.ts` as its own block (id `fal-ai/rife/video`, label, price, billing
  unit), separate from `LAYER_MODELS` as planned — it isn't a generation tier and has nothing to do with `routeOf`.
- `interpolate()` added to `server/providers/fal.ts`. It reuses the existing `upload()` + `run()` path unchanged:
  RIFE's real response (`{ video: { url, ... } }`) is the same shape as the existing `FalResult`/`VideoResult`, so
  no new response parsing was needed.
- `EditItem.interpolated?: { file; from; speed } | null` added to `shared/edit.ts`. `normalizeEdit` clears it
  whenever `from` no longer matches the clip's current `file` or `speed` no longer matches the clip's current
  speed — the derived asset goes stale the moment the thing it was derived from changes, same discipline as the
  rest of the file's "recompute, don't trust a stored value" rule.
- `fitAudio`'s `clipSpeed` handling calls a new `interpolateClip()` when the computed speed drops below
  `INTERPOLATE_BELOW_SPEED = 0.9`. It's budget-checked (`assertBudget`) and wrapped in try/catch: a failure sets
  `interpolationError` on the result and the speed change still goes through. Interpolation is a quality
  improvement on top of the slow-down, never a precondition for it — a RIFE outage must not block getting the
  line to fit.
- `buildRenderArgs`'s video-clip source branch substitutes `it.interpolated.file` for `it.file` whenever
  `it.interpolated.from === it.file`. That's the entire render change. The existing
  `setpts=(PTS-STARTPTS)/speed` + `fps=${FPS}` resample chain needed no new filter logic: RIFE's default
  `use_calculated_fps: true` keeps the output's nominal duration equal to the input's while raising frame
  density, so the existing chain already turns the richer source into smooth slow motion once it's reading the
  interpolated file instead of the original.
- Cost recording is an honest estimate, not a measured truth: RIFE bills per compute-second, not per output-second,
  and the response carries no timing field, so `ESTIMATED_COMPUTE_SECONDS_PER_OUTPUT_SECOND = 3` is a documented
  guess used only to size the budget check and the ledger entry (`price * clipLength * 3`).
- Real-call verification (Dec 2, outside mock, one call): a 1s/24fps/24-frame input went in; the real response was
  a 48fps/47-frame file at ~0.979s duration, confirmed with `ffprobe`. New frames were genuinely generated and the
  nominal duration stayed effectively unchanged, which is what let the render path skip any filter changes.
- Derived-asset storage follows the same pattern as a matte-swapped clip (playbook §4.7): original `file` untouched,
  `interpolated` is a sibling pointer used only at render time.

## 12. Spike: fitting the mouth to the voice — run Dec 2 (not a build)

Full write-up: [`docs/spikes/10-12-lipsync.md`](spikes/10-12-lipsync.md). Short version: that film turned out
to have no `ttsVoice`/placed voice audio yet, so the spike generated two short lines itself (read-only, never
written to the film) for BEAR (s02) and RABBIT (s03) — both toys with no articulated jaw, the hardest case for
this. Compared `fal-ai/flashtalk` (image+audio → generated video, $0.02/s) against `fal-ai/sync-lipsync`
(video+audio → same video with the mouth redrawn, ≈$0.012/s; the brief's named "ai-avatar" model no longer
resolves on fal's catalog). Real spend ≈$0.15, well under the $5 cap.

Recommendation: `fal-ai/sync-lipsync`. It preserves the original resolution, framing, and background exactly;
flashtalk regenerates the whole frame at a fixed 448×768 and reinvents the camera framing, making it unusable
intercut with real footage. sync-lipsync's own failure mode on a jawless toy is a localized, intermittent
texture glitch right at the mouth on the frames where it tries to move something — worth a per-shot visual
check before approval, not a blanket disqualifier. Nothing from this spike is wired into the engine, MCP, or
config — a real lip-sync pass would be its own explicit, budget-checked tool, never automatic inside
`run_sound_pass`.

## Testing and safety (applies to every step above)

- Unit tests per step, landed with that step, following the existing `node --test` + mock-mode spawn pattern
  (`DARKROOM_MOCK=1` in a spawned child's `env`, as `mcp.test.js` already does) — no new test harness.
- Mock mode for everything; at most one real call per new provider endpoint (sound-generation v3, dialogue-with-
  timestamps, RIFE, the lip-sync spike), each within its stated cap, each reported to the user before being made where
  this doc calls it out as a real-API check.
- **Never writes to any real film's timeline, that film included.** Steps that need to prove something against
  real film data (step 12) read only; if a step ever needs to write for a test, it works against a copy made first,
  named to the user.
- Run only the affected tests while building each step; `npm run check` before every commit; full `npm run e2e` once
  before this branch merges (CLAUDE.md's standing rule).

## Docs to update when building

- `docs/claude-playbook.md`: new short sound subsection (step 6's prompt rules, the Sound field requirement, the
  ambience/scene-override rule, the tie concept in plain terms the user would read on the Edit page).
- `docs/architecture.md`: the tie/role fields, the free-track default, the new provider calls.
- `docs/mcp.md`: every new tool (`generate_dialogue_draft`, the rebuilt sound-effect tool's new parameters,
  `get_sound`, `run_sound_pass`, `place_sound_at_frame`, the status-setting tool).
- `docs/backlog.md`: remove "Drop plan fields nothing reads" (step 3 closes it).
- The "no tool spends money" test (`mcp.test.js`) extended by name for every new money-spending tool.

## Open items to flag to the user as they're reached (not guessed at here)

- Step 5: whether `eleven_v4` is available on the user's plan and how it compares — a real `GET /v1/models` check, reported
  before any switch, never assumed.
- Step 6: the root cause of `shotId: null` on 29/30 drafts needs tracing in the current `generate_sound_effect_draft`
  placement logic before it's fixed — flagged as its own finding when reached, not patched blind.

## Constraints from the user's Dec 2 addition (binding on every step above)

- Every new `EditItem`/`Film`/`Character` field and every new route above uses the exact names the user gave, because
  the Edit page is being built against them separately, in parallel: `tie: { to, offset } | null`, `orphan`,
  `role`, `status`, `flag: string | null`, `prompt`, `Film.sound`, `Character.ttsVoice`,
  `POST /edit/items/:itemId/status`, `POST /cast/:charId/voice`. Where this plan's earlier drafting (above, before
  the addition landed) used a different name, the exact-name version wins and is what gets built.
- **No `web/js/` page component changes beyond the Film settings Sound field.** Every other backend change in this
  feature must leave the existing Edit page compiling and working unmodified — old routes stay as compatibility
  shims over the new fields (step 3) rather than being removed, and nothing here assumes the new routes/fields are
  wired into any page component yet.
- A clip's `id` survives a take swap — load-bearing for step 7's tie survival, not just a detail.

## Built out of order, Dec 2: the user's own sound-effect route

The user asked for `POST /api/projects/:id/edit/sfx` (`{ text, kind: "effect" | "room", at, tieTo? }`) ahead of the
numbered order above, to unblock the Edit page build they're doing in parallel. Built now rather than deferred: the
`EditItem` fields from this doc's "Constraints" section (`tie`, `orphan`, `role`, `status`, `flag`, `prompt`), the
provider rebuild's model/prompt-influence piece of step 6 (`eleven_text_to_sound_v3`, explicit `prompt_influence`,
`loop`), the attack-offset measurement from step 9.6 (`attackOffset`, `server/lib/media.ts`), and "first free sound
track" placement (plain `freeTrack`, no name preference — step 8's free-track philosophy, without yet needing the
full track-migration/role-as-track-name rewrite). `editor.addSfx` is the user's path to the same generation code the
sound pass will use; `claudeDraft` is left off because they made it, `status` starts `"draft"`, `role` comes from
`kind`. The remaining, not-yet-built pieces of steps 6-9 (the full prompt-rule playbook text, room-bed
scene-crossfade placement, `shotId: null` root-causing, the MCP-side `get_sound`/`run_sound_pass`/
`place_sound_at_frame` tools, approval/rejection) still follow in their original order below.
