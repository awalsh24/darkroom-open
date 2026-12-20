# Feature 12: video-conditioned foley

Plan written before building, for the user to review. **Nothing in this doc has been built.** No code changed, no
film data touched, no money spent while researching it. Scope: a new video-to-audio foley base layer for the
sound pass, a way for Claude to check its own mix without ears, and five unrelated fixes found while reading the
current sound-pass code (feature 10) against what actually happened on that film's first sound pass.

## Why

The first full sound pass on that film (`untitled-film-5`) placed 30 effects; the user rejected all 30. The cause
was the pipeline, not the individual prompts: `generate_sound_effect_draft` calls ElevenLabs text-to-SFX, which
never sees the picture — Claude looked at a few low-res frames and guessed a contact time and a material. Sounds
landed on nothing, one tap stood in for a continuous action, "tiny" materials came back as plastic or metal, every
effect sat at volume 1, and there was no continuous moves layer underneath to keep one-shots from popping out. The
room beds (feature 10) were already good — kept as-is here.

The field has moved to models that watch the video and time themselves to the motion: that's the gap this feature
fills, as a new base layer under the existing effects/room/dialogue layers, not a replacement for any of them.

## 1. Model recommendation

Researched against each model's own current fal/Replicate docs (Dec 2026), not assumed from the brief:

| Model | Endpoint | Price | Max length | Samples/call | Speech protection | License |
|---|---|---|---|---|---|---|
| **Mirelo SFX 2.0** | `mirelo-ai/sfx2.0/video-to-audio` (fal) | **$0.010/s/sample through Dec 13, 2026, then $0.015/s** | 1–600s, clamped to the input video; renders in 10s windows past 10s | `num_samples` 1–4, default 2 | **Yes** — `preserve_speech` (bool, default true); `return_speech` returns the isolated speech track free | Not stated on fal's model page — unverified |
| **MMAudio v2** | `fal-ai/mmaudio-v2` (fal) | $0.001/s flat | 1–30s | 1 only | None | Not stated — unverified |
| Kling video-to-audio | `fal-ai/kling-video/video-to-audio` (fal) | $0.035/video flat | 3–20s, mp4/mov ≤100MB | 1 only | None | Not stated — unverified |
| ThinkSound | listing exists (`fal-ai/thinksound/audio`, ~$0.001/compute-s quoted elsewhere) | **unconfirmed** — its doc pages 404'd on every attempt | unconfirmed | unconfirmed | unconfirmed | unconfirmed |
| HunyuanVideo-Foley | Replicate: `tencent/hunyuanvideo-foley` | third-party rehosts quote ~$0.01–0.10/clip, not the license-holder's own price | unconfirmed | unconfirmed | unconfirmed | **Replicate's own listing says "Research & Non-commercial use only."** |

**Default: Mirelo SFX 2.0.** It's the only one with confirmed speech preservation (so it won't try to generate
new dialogue over a line already on the clip) and multi-sample output (useful for auditioning), at a sane
per-second rate. Its license isn't stated on fal's page — same "check" status several existing `FAL.models`
entries already carry (`server/config.ts`'s own `trainOnOutputs: "check"` pattern) — so it's flagged, not hidden,
and should be read for real before this goes live on a real film.

**Fallback: MMAudio v2.** 10x cheaper, no speech protection and no multi-sample, so it's a fallback for a clip
with no dialogue over it, or when Mirelo is down — not the default, since losing speech protection on a dialogue
scene is exactly the kind of thing this feature exists to avoid.

**Excluded: HunyuanVideo-Foley.** Its primary listing (Replicate, the license-holder) explicitly says
non-commercial research use only. A third-party rehost doesn't change the underlying model's license, so it's
out regardless of its quoted per-clip price.

**Not usable yet: ThinkSound.** Every doc URL tried 404'd. Don't build against a guessed schema — re-check live
before it's ever selected, and only then.

**Kling video-to-audio** stays a known alternative, not a default or fallback: flat per-video pricing makes a
short clip (that film averages ~3.5s/clip) cost the same as one near its 20s cap, and it has no speech
protection either.

**Upload**: fal's own client (`@fal-ai/client`'s `fal.storage.upload`) takes a `File`/`Blob` and returns a CDN URL
— the same shape `server/providers/fal.ts`'s existing `upload()` already does by hand (POST to
`rest.alpha.fal.ai/storage/upload/initiate`, then PUT the bytes). No new upload mechanism needed; `upload()`
already takes any `{ buffer, mime, name }`, so it serves this unchanged.

**Cost for a film of that size** (33 shots, 29 "night" + 4 "morning", 5 cut from the edit — 28 clips, ~98s of
cut runtime, per-clip default below, `num_samples: 2`): **≈$1.96** before Dec 13, 2026, **≈$2.94** after. At
`num_samples: 1`, about half that. Small next to the per-clip video-generation spend this film already carries
(`server/config.ts`'s `FAL.models` run $0.05–$0.63/clip).

## 2. Per clip, not per scene — and why

The brief asks for a recommendation. Architecturally either is buildable: a per-scene call could reuse exactly
the mechanism room beds already use (`addSfx`'s `kind: "room"` — tied to the scene's first clip, exempt from the
"can't outlast the clip it's tied to" refusal, spanning the whole scene). So this isn't a build-cost question.

**Default to per clip.** Two real reasons, not just "simpler":

- The actual failure on that film was wrong material and wrong timing on **specific contact moments** — exactly
  what sharpens when a model sees one shot's own camera and action, not a jump-cut sequence of several angles of
  the "same" moment pretending to be continuous footage.
- The room bed (already required to run first, step 1 below) already gives scene-level continuity. Per-clip
  foley's only real downside — a seam in ambient texture at a cut — is already covered by the layer underneath
  it. Per-scene would be solving a problem the architecture doesn't have.

Per-scene stays available later, by reusing the room-bed tie trick, once real per-clip takes have been reviewed
and the user wants it — not built now (YAGNI).

## 3. New and changed MCP tools

### `generate_foley_draft` (new)

Mirrors `generate_sound_effect_draft`'s shape:

- **Args**: `film`, a shot key (`id`/`n`, same as the effect tool — refused by name if that shot isn't on the main
  track right now), `materialHint?` (short, optional — "plush bear, wooden floor"; the model watches the video
  for timing, so this is material only, not a motion description), `numSamples?` (1–4, default 2), `model?`
  (`"mirelo"` default, `"mmaudio"` fallback — not model-specific tuning params, just the pick).
- **What it does**: resolves the shot to its current main-track clip (reuses `mainClipForShot`, same refusal
  `addSfx`/`generateDialogueDraft` already give for a shot not in the cut) → renders exactly that clip's kept
  range (`renderWindow`, the same function `render_clip`/`render_frames` already use — it already applies trim
  and speed through `buildRenderArgs`, so "kept range respecting trim and speed" is just rendering the clip's own
  timeline start/end) → strips the audio track (a plain `ffmpeg -an` pass; the model must never hear the room bed
  or dialogue already on that range) → budget-checks `rate * clipSeconds * numSamples` against the film's dollar
  budget (`assertBudget`, the **fal** ledger — not the ElevenLabs character-plan guard `addSfx`/dialogue use; this
  tool never touches that) → uploads the stripped clip (`fal.upload`) → calls the provider → places each returned
  sample as its own `EditItem` (`role: "foley"`, `status: "draft"`, `claudeDraft: true`, tied to the clip at
  offset 0, **`muted: true`**) on free sound tracks.
- **Samples, muted, no picker**: all `numSamples` takes land muted. The user picks one with the mute checkbox
  Inspector's Sound panel already has per item (`web/js/editor/Inspector.tsx:639`) — no new UI. Simpler than a
  picker, and nothing new to build or test.
- **Reply**: the placed items, their position, `rev`, and the real cost recorded (this is real fal spend, logged
  through `recordGeneration` the same way `interpolateClip` already logs RIFE spend — never the $0-always
  ElevenLabs convention `addSfx`/dialogue use).
- **Not auto-run by `run_sound_pass`.** Room beds and dialogue are free (character-plan) and deterministic, so
  automating them was safe. Foley spends real dollars per call; defaulting to automatic, un-asked spend across
  every clip the first time `run_sound_pass` runs doesn't fit this codebase's existing caution (`assertBudget`
  exists precisely to stop a tool from spending without a cap). Stays a loop Claude drives itself, like effects —
  flagged as an easy follow-up once real cost is proven on one film (open question 4).

### `check_sound` (new)

The "let Claude hear its own work" tool. Claude can't listen to audio, so this renders something it *can* read:

- **Args**: `film`, a range (`from`, `to`, same shape as `render_frames`).
- **What it does**: renders the range's real mix (reuses `renderWindow`/`buildRenderArgs`, the same thing
  `render_clip` already produces, so Claude sees exactly what the user would see/hear) → a waveform strip
  (`ffmpeg`'s `showwavespic`) time-aligned under a row of frame thumbnails sampled the same way `render_frames`
  already tiles them, so "loud here but nothing on screen" or "silence under a visible contact" is visible in one
  image → separately, per audio item overlapping the range, a numeric peak/RMS read (`ffmpeg`'s `astats` or
  `volumedetect`) with its role and tie, so "this one's far too loud" shows up as a number next to dialogue's
  number, not as a guess.
- **Reply**: one combined image (frames-over-waveform) plus the per-item level table. No new render path: it's
  the same `buildRenderArgs` output every other check reuses, read a different way.

### Fixes to existing tools (see §5 for the exact lines)

- `generate_dialogue_draft` (and therefore `run_sound_pass`, which calls it): stop refusing a whole scene because
  one of its shots was cut from the edit.
- `set_character`: refuse `ttsVoice` from MCP outright — it's the user's alone, same enforcement class as "approve."
- `render_frames`: an optional way to get a closer look than the fixed ~136px-wide tile today.

## 4. Edit-page UI changes

Kept minimal, built last (§5), and checked in a browser before calling it done (per CLAUDE.md's UI rule):

- Inspector's existing sound panel (`NewSoundPanel`, `web/js/editor/Inspector.tsx:785`) gets a third segmented
  option, **Foley**, next to Effect/Room — enabled only when exactly one main-track clip is selected. Picking it
  swaps the required prompt textarea for an *optional* material-hint textarea plus a samples stepper (1–4,
  default 2).
- New route `POST /api/projects/:id/edit/foley` (`{ clipId, materialHint?, numSamples? }`), mirroring
  `/edit/sfx`'s existing pattern (`claudeDraft: false`) — the user's path and Claude's MCP tool call the same one
  `editor.addFoley()` service function, never two implementations.
- Placed samples need no new picker: the existing per-item mute checkbox is how the user already auditions and picks
  one.
- `check_sound`'s image is Claude-only (an MCP reply), not an Edit-page feature — no UI change there.
- Whatever maps `role` to an icon/color in the sound panel today (a comment at `web/js/editor/contract.ts:36`
  suggests one exists) needs `"foley"` added — not independently verified yet; check at build time.

## 5. Levels and the mix

Read against the real render code (`buildRenderArgs`, `server/services/editor.ts:1815`), not assumed: **today,
only music ducks under voice** (a real `sidechaincompress`, feature 10 step 8), and the final mix gets one
`loudnorm` pass. Every other audio item renders at its own stored `volume`, which defaults to `1` and nothing
ever lowers — confirmed root cause of "every effect sat at volume 1, so creaks were far too loud."

Two changes, not one — they fix different halves of the same problem:

1. **A sane default `volume` at generation time**, set by role when `addSfx`/`generate_foley_draft` places an
   item (e.g. room lower than effect, foley lower still) — a fresh generation starts reasonable instead of at
   full. The user can still override it with the per-item volume control that already exists.
2. **Extend the existing sidechain ducking** (today music-only) to also duck `effect`/`room`/`foley` roles under
   voice when they overlap — the same mechanism, a wider set of roles. This is the one that actually matches "a
   foley base should never come in at full volume" regardless of what its stored volume happens to be, and
   matches the brief's "balanced in the mix" closer than a static default ever could.

Both land in `buildRenderArgs`/placement, not a new filter graph concept — reusing exactly what music's ducking
already proved works (feature 10 found and fixed two real ffmpeg bugs building that; this reuses the fixed
version, not a second one).

## 6. Fixes from this pass

### a. `run_sound_pass` refuses dialogue for shots cut from the edit

**Found, not guessed**: `editor.generateDialogueDraft` (`server/services/editor.ts:1185`) does
`const sceneShots = p.shots.filter(s => s.scene === sceneTag)` — every shot in the **plan** with that scene tag,
cut or not — then at line 1189 throws a 409 for the whole scene the moment any one of them has no matching clip
on the main track. `getSound` (line 751) doesn't have this bug: it only ever walks `itemsOn(t, main.id)`, i.e.
clips actually in the cut. s06/s09/s17/s20/s29 (cut from that film's edit) still carrying their `scene` tag is
exactly what trips this.

**Fix**: filter `sceneShots` down to shots that actually resolve to a main-track clip (the same thing `getSound`
already does), and report any cut shot's lines in the `skipped` list instead of refusing the whole scene. Applies
to `generate_dialogue_draft` directly — `run_sound_pass` just calls it, so fixing the one function fixes both,
and there's no reason a direct call to `generate_dialogue_draft` should behave worse than `run_sound_pass` does.

### b. Claude can set `ttsVoice` today, despite the code's own comment saying it can't

**Found, not guessed**: `shared/types.ts:480`'s own comment says a character's voice is "set only through the
Edit page's Voice tab; never a plan field." But it is one, right now:

- `shared/plan-fields.ts` lists `ttsVoice` in both the top-level `KNOWN.plan` set (line 83) and `KNOWN.cast`
  (line 101).
- `mcp/draft.ts`'s `LEAD` map (line 143) lets `set_character("main", { ttsVoice })` through for the lead, and
  `onlyKnown("cast", …)` lets it through for everyone else.
- `server/services/plans.ts`'s `applyCharacters` (lines 218 and 236) copies `plan.ttsVoice`/`x.ttsVoice` onto the
  **live** character the moment the user clicks Load.

So nothing in code stops Claude calling `set_character` with a voice, publishing, and having it go live the next
time the user loads the plan — exactly the gap the brief asks to close the same way `approve` is already closed: in
code.

**Fix**: drop `ttsVoice` from `KNOWN.plan`, `KNOWN.cast`, and the `LEAD` map, so `set_character` refuses it by
name (the same `onlyKnown`/`DraftError` path every other unknown field already takes) — and delete the two
`if (x.ttsVoice) …` applies in `plans.ts` so even an old plan.json that still carries a stale value from before
this fix can never apply one on Load. `list_voices` is untouched (suggestion only, never a write). The refusal
`generate_dialogue_draft`/`run_sound_pass` already give when a matched speaker has no `ttsVoice` set (naming the
character, line 1209) already does exactly what the brief asks — kept as-is.

### c. `render_frames` tiles are too small to read a mouth or a hand

**Found, not guessed**: `server/lib/contactsheet.ts`'s `sheetLayout` fixes `LONG_SIDE = 240` regardless of the
window. For Darkroom's 9:16 format, `even(240 * 9/16) = 136`px wide — the number in the brief, not a coincidence.

**Fix, two parts**: (1) a `zoom` rectangle (fraction of frame: `{x, y, w, h}`) `render_frames` can pass through to
crop before tiling — the better fix, since the real problem is resolution *on the subject*, not the overall tile
size, and it stays inside today's token/size budget. (2) a smaller, opt-in size bump (`large: true`, maybe 240→360)
for when Claude doesn't yet know which region matters. Both pass through `renderFrames` → `contactSheet` →
`sheetLayout`, which would take the override instead of the hardcoded constant.

### d. `render_frames` timed out once (140s) on the Mac

Checked, not assumed: no explicit timeout exists anywhere in Darkroom's own path for this call — `mcp/bridge.mjs`'s
`fetch` to Darkroom sets no `AbortSignal`/timeout, `mcp/http.ts` builds a fresh stateless transport per call with
no deadline, and `renderWindow`'s `ffmpeg` spawn has no timeout either. So Darkroom itself wouldn't time this out;
it would just take as long as that render takes. That points at the MCP **client's** own default tool-call
timeout, not a Darkroom bug — but that's not provable without reproducing it. Flagged as an open question (§7)
rather than a guessed fix.

## 7. Order of work and testing

1. `server/config.ts`: new `FOLEY` block (Mirelo + MMAudio, id/label/price/billing — same shape `INTERPOLATION`
   already uses). `server/providers/fal.ts`: `videoToAudio()` (upload the stripped clip, submit, poll, return N
   buffers) — reuses `upload()` unchanged; mock-mode branch returns fake buffers, same pattern `mockRun` already
   uses.
2. `shared/edit.ts`: add `"foley"` to `AudioRole`/`AUDIO_ROLES`. `mcp/tools.ts`: add it to `edit_timeline`'s
   `role` enum. Unit tests: extend the existing `normalizeEdit` role tests.
3. `server/services/editor.ts`: `addFoley()` (render → strip audio → budget-check → upload → place, muted,
   tied, per §3). Unit tests (mock mode): placement shape, the shot-not-in-cut refusal, the budget refusal —
   mirrored against `addSfx`'s existing tests.
4. `generate_foley_draft` MCP tool wired in `mcp/tools.ts`; `docs/mcp.md` updated. Integration test in
   `mcp.test.js`, same shape as the existing sound-tool tests, plus a by-name assertion in the "no tool spends
   money [in mock mode]" test this codebase already keeps for every new money-spending tool.
5. `check_sound`: `editor.checkSound()` (waveform + thumbnails + `astats`) and its MCP tool. Pure ffmpeg, no paid
   call, so this can be tested for real, not just in mock mode — image dimensions and stats shape.
6. Fix (a): the `generateDialogueDraft` scene-filter change, with a regression test adding a cut shot to an
   existing scene fixture and asserting it's skipped, not refused.
7. Fix (b): the `ttsVoice` allow-list removal, with a regression test that `set_character` refuses it by name and
   that `publish`/simulated-Load no longer carries a plan's `ttsVoice` onto a live character.
8. Fix (c): the `zoom`/`large` param through `render_frames` → `renderFrames` → `contactSheet` → `sheetLayout`,
   with a tile-dimension test.
9. Fix (d): investigate only — reproduce first (open question 6), no code change planned until then.
10. `docs/claude-playbook.md` §6.4 rewrite (diff below), `docs/mcp.md` and `docs/architecture.md` updated.
11. Edit-page UI (§4): the Foley option in `NewSoundPanel`, the `/edit/foley` route. Built last, after the
    backend is proven — checked by hand in a browser (CLAUDE.md's UI rule), not just by type-check.
12. One real paid call per new provider endpoint (Mirelo, and MMAudio if it's kept as the fallback), each within
    a small stated cap (≤$1), reported to the user before being made — same discipline feature 10 used for its own
    new provider calls. Never against that film or any real film's timeline; against a disposable test film,
    read-only everywhere else.
13. Run only the affected tests while building each step; `npm run check` before every commit; full `npm run e2e`
    once before merge — CLAUDE.md's standing rule.

## 8. Playbook §6.4 rewrite (diff)

```diff
 ### 6.4 Sound and voice (feature 10, Dec 2)

 - **The Sound field** (`Film.sound`, next to the style bible in Film settings, `set_film`): how dense the sound is
   and what it's like ("Intimate, full foley. Hear everything: wood creaks under even a plush step, cloth on every
   move, the room always present."). It is direction for Claude, never pasted into a sound prompt — the sound
   model renders every word literally. `run_sound_pass` refuses to start while it's empty; every sound tool's reply
   echoes it back so it's in front of Claude when writing the next prompt.
-- **The sound-pass order:** read the cut as the user left it (only the kept part of each clip) → lay one room bed per
-  scene (`run_sound_pass`, tied to the scene's first clip) → generate that scene's dialogue, split by speaker
-  (`run_sound_pass`) → spot every clip's kept range with `render_frames` (up to 24fps over windows ≤2.5s for exact
-  contact frames) and write down what each moment needs → generate each effect on its own
-  (`generate_sound_effect_draft`) → place it by frame, never by hand-calculated time (`place_sound_at_frame`: the
-  server measures the sound's own attack offset and ties it) → the mix-by-role (ducking, loudness) is automatic at
-  export. `run_sound_pass` only automates the deterministic half (room beds, dialogue) — spotting and writing an
-  effect prompt needs Claude to actually look at frames, so that stays its own loop with
-  `get_sound`/`render_frames`/`generate_sound_effect_draft`/`place_sound_at_frame`. Claude generates and places
-  everything without asking first; the user reviews afterward.
+- **The sound-pass order (feature 12 adds the base layer, step 3):** read the cut as the user left it (only the kept
+  part of each clip) → (1) lay one room bed per scene (`run_sound_pass`, tied to the scene's first clip) → (2)
+  generate that scene's dialogue, split by speaker (`run_sound_pass`) → (3) a video-conditioned foley base, one
+  call per clip (`generate_foley_draft`): the model watches the clip itself and times its own output, so this
+  needs no frame-spotting first — just a shot and an optional material hint. Samples land muted; pick one with
+  the mute checkbox. → (4) spot what the base layer missed or got wrong: `render_frames` (up to 24fps over
+  windows ≤2.5s for exact contact frames; `zoom` for a close look at a mouth or a hand) and `check_sound` (a
+  waveform lined up with frame thumbnails, plus per-item levels — as close as Claude gets to actually hearing the
+  mix) → (5) targeted one-shots for whatever's still missing (`generate_sound_effect_draft`), placed by frame,
+  never by hand-calculated time (`place_sound_at_frame`) → (6) levels: a role-based default volume at generation
+  time, plus mix-by-role ducking (now effects/room/foley too, not just music) automatic at export. `run_sound_pass`
+  automates steps 1–2 only (deterministic, free); 3 is its own explicit call (real money, a loop Claude drives
+  itself, same as effects); 4–5 need Claude to actually look and listen-by-proxy. Claude generates and places
+  everything without asking first; the user reviews afterward.
 - **Six effect-prompt rules** (`generate_sound_effect_draft`, kind `"effect"`):
   1. Describe what you hear, not what you see. Name the material and the contact, not a tool whose name implies a
      different sound ("light metal clatter, a small metal tool lifted off a metal tray", not "saw").
   2. One sound per prompt. Combine sounds on the timeline.
   3. Duration equals the event, not the clip.
   4. Use sound vocabulary: one-shot, impact, whoosh, close or distant, dry or roomy.
-  5. Match the size on screen. Small objects get small, light, quiet.
+  5. Match the size on screen — but describe the **real, full-size material performed gently**, not a "tiny"
+     version of it. Asking for "tiny metal tools" is what came back as a harsh clink; a real metal tool, touched
+     softly, is what a small toy's prop actually sounds like.
   6. No room tone and no mood words in an effect prompt. The room comes from the bed, mood from music.
   An effect that comes back longer than the clip it's tied to is refused, unless marked `designed: true` (a sound
   meant to span clips). A room bed is the opposite: loops, up to 30s, not held to the length rule.
+- **Foley-base hints** (`generate_foley_draft`, feature 12): a short, optional material list only — "plush bear,
+  wooden floor, porcelain dolls" — never a motion description. The model watches the clip itself for timing; a
+  hint that describes what happens, not what it's made of, is wasted on it.
 - **Ties:** an audio item can be tied to a main-track clip at an offset (`edit_timeline`'s `tie`/`untie` ops).
   Moving, trimming, reordering or rippling that clip moves its tied sounds with it. Splitting a clip keeps the tie
   with whichever piece now contains it. Deleting a clip never deletes its sounds — they stay, untied and marked
   `orphan: true`, so the user notices. Generated lines and effects come tied to their clip by default; room beds and
-  music don't.
+  music don't. A foley base is tied to its one clip the same way an effect is.
 - **Approve, reject, flag:** every audio item has a status — `draft`, `approved` or `rejected`. Claude can flag an
   item with a short reason ("can't tell if this sounds like the right metal") but **can never approve** — that's
   the user's alone, enforced in code, not just by convention. If Claude doubts a sound, it leaves it unapproved and
   flagged rather than silently regenerating. Rejections are recorded the same way a frame or clip rejection is,
   with the prompt and the reason.
+- **Voices are the user's call, enforced in code, the same as approve:** Claude can never set a character's
+  `ttsVoice` — `set_character` refuses it by name. `list_voices` still suggests options; the user sets the voice on
+  the Edit page's Voice tab. `run_sound_pass`/`generate_dialogue_draft` refuse to start on a scene with an unvoiced
+  speaker, naming them, rather than guessing or skipping silently.
```

## 9. Open questions for you

1. Confirm per-clip as the default (§2) — or do you want per-scene foley explored anyway, despite the jump-cut
   risk, since it's buildable by reusing the room-bed tie trick?
2. Mirelo SFX 2.0 as the default despite its commercial license being unstated on fal's own model page — fine to
   go with fal's general marketplace terms (the "check" status several existing models already carry), or do you
   want its specific terms confirmed before it ever touches a real film?
3. `numSamples` default of 2 (Mirelo's own default) — fine, or do you want it lower by default given cost scales
   with it, with Claude able to ask for up to 4 explicitly?
4. Should `run_sound_pass` eventually batch-run foley automatically per clip (like it already does for rooms and
   dialogue), once real cost is proven on one film — or stay a separate Claude-driven loop indefinitely, given
   it's the one step in the pass that spends real fal dollars?
5. The mix fix (§5) is two changes — a role-based default volume at generation time, and extending sidechain
   ducking to effect/room/foley, not just music. Both, or just one?
6. Want the `render_frames` 140s timeout actually reproduced (burn a little real time/compute to get a real error
   message) before concluding it's the MCP client's own timeout and not a Darkroom bug? I didn't reproduce it for
   this plan since it isn't free to try repeatedly.
7. ThinkSound and HunyuanVideo-Foley: fine to drop both from consideration (one unconfirmed, one non-commercial),
   or worth a dedicated doc-reading pass later if Mirelo disappoints in practice?
8. `check_sound`'s reply (§3): an image (frames-over-waveform) plus a per-item level table — enough, or do you
   also want it to hand back a short looped preview file the way `render_clip` already does for you to watch?
