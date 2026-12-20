# Spike: fitting the mouth to the voice

Run 2026-12-02. Read-only against a real finished film — nothing in that film's plan or
timeline was written to. Total real spend: ≈$0.15 (well under the $5 cap): two short ElevenLabs lines, plus
four fal.ai video jobs (two models × two shots).

## What was actually available to test

The brief assumed "existing spoken lines and ElevenLabs audio" on that film. In fact the film has spoken
lines in the plan (BEAR and RABBIT dialogue throughout) but no character has a `ttsVoice` yet and no voice
audio has been generated or placed on its timeline — feature 10's voice work postdates this film's own
sound pass. So this spike generated two short lines itself, read-only, with stock ElevenLabs voices chosen
only to stand in for BEAR and RABBIT (never written to the film's cast):

- **s02** ("02 The bear at the tray"), BEAR: *"You must be the new one."* — voice: George.
- **s03** ("03 The rabbit looks up"), RABBIT: *"She opened me today. I came in a box."* — voice: Jessica.

Both shots were picked because the characters are exactly the hard case this spike needs to surface: the
bear and rabbit are stylized plush toys with an embroidered nose and no articulated jaw at all — there is no
real mouth for a lip-sync model to open.

## The two models compared

- **(a) `fal-ai/flashtalk`** — image + audio → a newly *generated* talking-head video. $0.02/s.
- **(b) `fal-ai/sync-lipsync`** — existing video + audio → the *same* video with the mouth region redrawn.
  $0.70/min (≈$0.012/s) — the sync.so model named in the original brief.

(The brief's other candidate, an "ai-avatar"/MultiTalk-style model, no longer resolves on fal's catalog as
of this spike — likely renamed or retired. FlashTalk is the closest living equivalent: same shape, image +
audio in, generated video out.)

## Results

| | flashtalk (s02) | sync-lipsync (s02) | flashtalk (s03) | sync-lipsync (s03) |
|---|---|---|---|---|
| Output resolution | 448×768 | 1076×1924 (unchanged) | 448×768 | 1088×1920 (unchanged) |
| Output duration | 1.16s | 1.21s | 3.24s | 3.29s |
| Wall time | 268s | 86s | 17s | 157s |
| Cost | ≈$0.023 | ≈$0.014 | ≈$0.065 | ≈$0.038 |

**flashtalk**: regenerates the entire frame from the single source image, every time. Resolution dropped to
a fixed 448×768 — far below the rest of the timeline's clips (1076–1088 × ~1920) — and it re-imagines the
composition rather than continuing the original camera framing: background detail (the tray of tools, the
hospital-bed frame) loses definition, and between frames the snout/nose shape drifts slightly. It never
reaches for a real "mouth opening" on either toy — faces stay closed and still — but the picture quality
drop alone would be visible the moment it's cut next to real footage.

**sync-lipsync**: keeps the original frame pixel-for-pixel where it isn't trying to move anything — same
resolution, same background, same camera framing, confirmed by diffing frames against the untouched source.
On the bear (s02), which has the stillest, most rigid stitched face of the two, it found nothing to
animate and left the face essentially untouched across the whole clip — no damage, but also no visible sync
to speak of. On the rabbit (s03), it did attempt to open a mouth: the first frame shows the seam under the
nose pulling into a faint dark gap, with a texture glitch in the knit scarf directly below it; the middle
frame shows a worse, more visible artifact — a dark warped patch near the ear/jaw hinge where the model
pushed the geometry to fake a jaw it doesn't have. The last frame is clean again. So the damage is real but
localized and intermittent — a flicker right where the viewer's eye goes, on exactly the frames where it
tries hardest, not a constant quality tax across the whole shot like flashtalk's.

## Recommendation

**`fal-ai/sync-lipsync`**, not flashtalk, for this stylized 3D toy look — and go in with eyes open about
its specific failure mode.

- It's the only one of the two that can sit in an edit at all: flashtalk's fixed low-res output and
  reinvented framing make it unusable intercut with the rest of a timeline without an upscale-and-hope step,
  on top of discarding whatever camera move the shot was given.
- It's also cheaper per second (≈$0.012 vs ≈$0.02).
- Its risk is narrower and more predictable: a toy with no jaw gets a transient, localized texture glitch
  right at the mouth on the frames where it tries to move something, not a redraw of the whole picture. That
  means it's worth a per-shot visual check before approval (same discipline as every other generated asset
  in this pipeline), rather than a blanket "don't use it."
- A toy whose face already has some real seam or gap at the mouth (unlike this bear and rabbit) would likely
  fare better — worth retesting on a character built with an actual mouth before ruling this out more
  broadly for lip-sync on dialogue-heavy shots.

This was a spike, not a build: nothing here is wired into the engine, MCP tools, or config. If a lip-sync
pass is wanted for real, it's a new, explicit tool call (never automatic inside `run_sound_pass`), gated the
same way `interpolateClip` is — best-effort, budget-checked, never blocking the rest of the shot.

## Where the outputs are

The generated audio, source-frame uploads, and all four output clips are in this session's scratchpad
(`lipsync-spike/`), not committed to the repo — they're real-call research artifacts, not part of the
build, and the scratchpad is session-local. Ask if you want them pulled somewhere durable before the
session clears.
