# Feature 8: audio drafts from Claude (ElevenLabs voiceover and sound effects via MCP)

Built Nov 24, 2026, on `feature/audio-from-claude`. No migration: audio-draft data is a plain additive field on the
existing Edit timeline's JSON document (`EditItem.claudeDraft`), the same pattern as `Shot.mid`/`Shot.reference`.

## What this is

Until now, Claude's MCP tools could read a film and change its plan, but never generate anything or spend money —
and voiceover (`makeVoice` on Edit's Voice tab) only ever added a take to the library, never placed it. This
feature gives Claude two narrow MCP tools, `generate_voiceover_draft` and `generate_sound_effect_draft`, that call
ElevenLabs (text-to-speech, and text-to-sound-effects) with the user's own key and place the result as a clip on the
film's own **audio** tracks (Voiceover or Sound effects) — never the main video track. Every such clip is tagged
`claudeDraft: true` and shows a "Claude's draft" badge in the timeline, so the user can see at a glance it's a first
take, not a decision. They edit, move or delete it exactly like any other clip. This is the one place these MCP
tools can now generate something and spend money; `mcp/tools.ts`'s own header comment and a test in `mcp.test.js`
say so explicitly, so the old guarantee ("no tool reaches code or spends money") stays true for everything else.

This does not change who cuts the film. Playbook 1 said "Never place or time anything for them" about voiceover and
camera moves together; that line now reads **"Claude may place a labelled first draft of audio on its own tracks
when asked; every video cut and final placement is theirs."** Camera moves are untouched — still entirely the user's, on
the Edit step. Only audio gets the new exception, and only as a removable draft.

## Artlist: skipped

The brief asked whether Artlist (stock music/SFX) could be a second path, gated on two bars: a real API, and terms
that allow this kind of automated use. Checked developer.artlist.io directly: it's titled "Enterprise API," access
runs through "Contact sales" or an existing account manager (OAuth2 client-credentials issued by the account
manager, not public self-serve signup), its General Terms describe browsing/streaming/searching/downloading
**songs** only (no sound-effects mention), and nothing on the site addresses automated selection or placement by an
AI agent. No self-serve signup and no SFX support alone are each enough to fail the bar; both together make it an
easy skip. **Artlist is not used anywhere in this feature.** If the user has an existing Enterprise API relationship
with Artlist, that's a separate future feature to scope with them directly, not something to guess our way into.

## Design

**Provider** (`server/providers/elevenlabs.ts`): added `soundEffect()` alongside the existing `speak()`. Same
account, same key (`VOICE.key`), same `call()` helper (auth, timeouts, error mapping) — just a different endpoint:
`POST /v1/sound-generation` (confirmed against ElevenLabs' own API reference: `text` required, `duration_seconds`
0.5–30 optional — inferred from the text if left out — `prompt_influence` 0–1 optional, default 0.3). Test mode
(`MOCK`) returns the same silence-the-right-length WAV `speak()` already uses, so `npm test`/CI never calls out.

**Config** (`server/config.ts`): `VOICE` gained `sfxMaxChars`, `sfxMinSeconds`, `sfxMaxSeconds` — no new provider
block, since it's the same ElevenLabs account as voiceover.

**Server** (`server/services/editor.ts`): one new function, `makeAudioDraft(projectId, req)`, covers both kinds
(`kind: "voiceover" | "sfx"`). It validates text/voice, calls the provider, saves the asset, adds a `MediaEntry` to
the library (exactly like `makeVoice` already does for plain voiceover takes), then places an `EditItem` on the
matching audio track:
- Track choice: the film's own "Voiceover" or "Sound effects" track by name, falling back to any audio track if a
  film's timeline somehow lacks one (brand-new timelines always have both, from `buildDefault`).
- Position: lines up under the given shot's place on the main track if `shotId` is given (so a line sits where
  that shot plays), else appends after the last item already on that track; an explicit `start` overrides both.
- No overlap: `freeTrack(t, "audio", start, length, [], preferred.id)` — the same general-purpose helper
  `addTrack`/`freeTrack` that already existed for arranging any non-main track (predates feature 7's "drag above
  Main" mechanism, which is for new **picture** overlay tracks and wasn't needed here) — moves a second draft to a
  spare audio track instead of colliding with the first.
- **Never main:** `freeTrack("audio", …)` structurally cannot return the main track (it only ever considers
  non-main tracks of the given kind, and the main track is always `kind: "video"`), and `normalizeEdit` drops any
  item whose type doesn't match its track's kind — so an audio item could never survive being pointed at the main
  track even by a future bug. A one-line assertion in `makeAudioDraft` makes this explicit anyway, because it's the
  one rule this feature must never break.
- Spend: follows the existing voiceover precedent exactly — ElevenLabs is billed against the user's prepaid monthly
  character plan (`eleven.usage()`), not the dollar budget ledger (`addSpend`/`recordGeneration`), so, like
  `makeVoice`, this never touches `p.spent`.

**Shared types** (`shared/edit.ts`): `EditItem` gained one optional field, `claudeDraft?: boolean`. No migration,
no new table — it rides inside the Edit timeline's existing JSON document.

**MCP tools** (`mcp/tools.ts`): `list_voices` (wraps the existing `editor.voices()`), `generate_voiceover_draft`,
`generate_sound_effect_draft`. Shot placement is named by `id` or `n` exactly like `set_shot`, but resolved against
the **live film's** shot list (same numbering as `list_shots`/`get_film`), not the plan draft — placing a clip on
the Edit timeline is unrelated to the plan/draft system entirely.

**UI** (`web/js/editor/Timeline.tsx`, `web/styles/edit.css`): a small "Claude's draft" badge in the clip label when
`claudeDraft` is true. No new control, no checkbox, no pill — it's a read-only tag; the clip is otherwise an
ordinary audio clip the user can drag, trim or delete.

## Camera-control feature (parallel work)

This feature never touched `shared/clips.ts`, `server/prompts/camera-wording.ts`,
`server/services/plan-checks/shots.ts`, or `server/services/video.ts`'s camera builder — no overlap found.

## Testing

Unit tests only (this is server/shared logic plus one UI badge, not a new user flow):
- `test/edit.test.js`: `claudeDraft` survives `normalizeEdit` and the item never lands on the main track.
- `test/editor.test.js`: a voiceover draft lands on the Voiceover track, lined up under its shot, labelled, no
  spend; a sound-effect draft lands on the Sound effects track; two drafts under the same shot land on different
  tracks instead of overlapping; missing text/voice are refused with a clear message.
- `test/mcp.test.js`: the two new tools are listed; the old "no tool reaches code or spends money" guarantee is
  updated to allow exactly these two by name, nothing else.

Real ElevenLabs call: **not run.** `ELEVENLABS_API_KEY` is blank in both this worktree's `.env` and the main
checkout's `.env` — the task's assumption that the key was already there doesn't hold in this environment. See the
open question below.

## Open question for you

The brief said your ElevenLabs key was already in `.env`; it isn't (checked both this worktree and the main
checkout — `ELEVENLABS_API_KEY=` is present but blank, same as `FAL_KEY`). Add it to the main checkout's `.env` and
I'll make one real `sound-generation` call (well under the $3 cap) to prove the integration before you try it live,
the same way the Nov 10 lesson says to. Until then, this is proven in mock mode only.
