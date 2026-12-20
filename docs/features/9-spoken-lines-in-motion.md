# Feature 9: spoken lines folded into the motion prompt

Built Nov 30, 2026. No migration, no new Shot field: the whole feature reads the existing free-text `vo` box a
different way at generation time. No film's data touched; proven in mock mode only (`DARKROOM_MOCK=1`).

## What this is

A clip was generated with no idea a voiceover line was coming for it, so an on-screen speaking mouth moved to a
guess instead of the real words — the mouth and the line the user later places on Edit never matched. Now, when a
shot's `vo` has a line spoken by a character who is on screen for this shot (in its own `chars`, not written
`(off)`), `composeMotion` (`server/prompts/compose.ts`) folds it straight into the motion text itself: `<name> says:
"<line>"`. This does not change who places or times the actual voiceover audio — that's still entirely the user's, on
Edit (playbook 1) — it only gives the video model the words so the mouth it draws has something real to shape
itself around.

## Design

**Parsing, shared** (`shared/clips.ts`): a shot's `vo` already had a convention nothing wrote down formally —
`"EMPEROR: "Kneel.""`, or two lines on one shot, `"A: ... / B: ..."` — read until now only by
`server/services/editor.ts`'s own `voiceLines` (the Edit step's voice track). Pulled the regex and the name-matching
out into `spokenLines(p, vo)`, a pure function both places call, plus a new mark: a speaker written `"BEAR (off):
..."` is heard but not the one seen in this shot — a voice from off-screen, another room, a phone. `off` is parsed
the same way everywhere now, so the Edit voice track and the motion prompt never disagree about who's on screen for
a line.

- `spokenLines(p, vo): SpokenLine[]` — `{ speaker, charId, text, off }` per line, matched against `castOf(p)` the
  same loose way `voiceLines` always has (exact name, else a prefix either way, a leading "the" dropped).
- `spokenOnScreen(p, shot): SpokenLine[]` — which of those lines the clip itself should say out loud: `charId`
  resolved, not `off`, that character actually in `shotCharIds(shot)` (the shot's first-frame cast — explicit, the
  same field the plan check and the clip's own character sheets already key off), and the motion prompt doesn't
  already quote it (a case-insensitive substring check against `shot.motion`) — never both a typed quote and an
  added one.
- `dialogueAddition(p, shot): string` — the sentence(s) for those lines, `"<name> says: "<line>""`, name joined
  straight from `nameOf(charById(p, charId))`, one sentence per line, space-joined.
- `secondsNeeded(text)` / `WORDS_PER_SECOND = 2.5` — a line's rough spoken length, for the plan check below.

**Where it lands in the prompt** (`composeMotion`): appended directly onto the hand-written action text (`prompt`),
right after the "ends exactly on the end frame" sentence and before the per-model `look`/camera-wording wrapper
sentences. Not a third wrapper sentence alongside those two: those sit outside the action on purpose (`model.styleFirst`
decides whether they come first or last), but a line of dialogue reads as part of whatever beat the writer already
described, so it travels with `prompt` and lands in the same spot regardless of which model's convention composes
around it — camera-first and timed-beat prompts (Hero, Acting, Move, Reveal) and plain Seedance prose both just get
one more sentence appended to the actual written action, in whichever order that tier already uses it.

**Assumption flagged plainly:** there's no reliable signal for exactly which second within the clip a line is
spoken — the user places and times the real audio only after the clip exists (playbook 1) — so this doesn't try to
stamp a timed beat like `"2-3s: Bear says…"`. It reads as the natural next clause after the described action instead.
Worth revisiting if a real film shows the model guessing the wrong moment to move the mouth.

**Plan check** (`server/services/plan-checks/shots.ts`, `checkDialogue`): for every line `spokenOnScreen` would add,
warn when `secondsNeeded(line.text)` is more than the shot's own `dur` — "BEAR's line ("...") needs about 6.4s to say
at a normal pace; this clip is 2s — make it at least 6.5s." Needs a live `project` to resolve the speaker against (no
project: silently skipped, the same convention `checkClipRefs`' approval check already uses) — this is about the
clip's own generation, not the plan's shape, so it only ever warns, never blocks.

**UI** (`web/js/steps/animate.tsx`, `TakeMaker`): the added line shows right under the prompt box, the same
"Added to this clip: "…"" note the film's style line already gets, computed from the exact same `dialogueAddition`
the server sends — what the user sees is what's sent, no separate preview logic to drift from compose.ts.

**Playbook** (`docs/claude-playbook.md` 4.8, 6.2, History): the "Lines" rule under 4.8 still prefers staging a line
over a cutaway (cheaper, and a matched mouth still isn't a lip-synced one), but no longer tells anyone to hand-copy a
vo line into the motion — the app already does it. 6.2 documents the mechanic and the `(off)` mark; 6.1 and the plan
check's rule already covered durations and tiers, untouched here.

## Testing

Unit tests only (`test/motion-prompting.test.js`), mock mode:
- A spoken line is added when its speaker is in the shot's `chars`; not added when marked `(off)`; not added when
  the speaker isn't actually in this shot's `chars`; not added twice when the motion already quotes it; two lines on
  one shot both land when both speakers are on screen.
- `editor.test.js`'s existing `voiceLines` test (who says each line, from `cast`) still passes unchanged against the
  refactored shared parser — same behavior, one implementation instead of two.
- The plan check: a line over the clip's own length at ~2.5 words/second warns and says how long to make it; a line
  that fits doesn't; no live project to check the speaker against is silently skipped.

No real fal or ElevenLabs call: nothing here spends money. `npm run check` passes; the one pre-existing failure in
the full suite (`sheet-generate.test.js`, an image-size assertion) reproduces identically on main before this
change — unrelated.

## Later, not now

Kling 4 Omni and MiniMax H3 Max's reference-to-video endpoint can both take an audio reference. Once a shot's
ElevenLabs voiceover line is actually generated (feature 8, `generate_voiceover_draft`) *before* its clip, that real
audio file could be sent as a lip-sync reference instead of (or alongside) the words-in-prompt approach here — a
real synced mouth, not just one shaped around the right words. Worth a small paid test once a film has voiceover
generated ahead of its clips: today's order (clip first, voiceover placed after on Edit) would need to flip for that
one shot, which is a bigger workflow change than this feature, not a reason not to try it.
