# The Darkroom MCP

How Claude sets up a film: from Claude Desktop, through a small set of Darkroom tools, without editing code. Every
change is checked by the plan check as it's made, and nothing reaches the film until you click Load.

## Set it up (once)

1. In Terminal, in the darkroom folder: `npm run mcp:install`. It copies a small bridge to
   `~/Library/Application Support/Darkroom/` and adds "darkroom" to Claude Desktop's config (the old config is saved
   beside it as `claude_desktop_config.json.before-darkroom`).
2. Quit Claude Desktop completely (⌘Q) and open it again. "darkroom" shows under + in a new chat.

Darkroom has to be running (`npm start`): the tools are served by it at `/mcp`, and the bridge passes Desktop's messages
there. If it's off, Claude is told "Darkroom isn't running".

Why a bridge: macOS keeps Claude Desktop out of the Downloads folder Darkroom lives in, so Desktop can't start anything
from there (its log, `~/Library/Logs/Claude/mcp-server-darkroom.log`, says `Operation not permitted`). Darkroom,
started from Terminal, can read it. `/mcp` only answers this Mac and refuses any request from a web page.

Claude Code (or anything allowed to read the folder) can instead run the tools directly over stdio: `npm run mcp`.

## What Claude can do

| Tool | What it does |
|---|---|
| `read_rules` | The playbook, the prompt guide and the story rules. Claude reads them first. |
| `list_films`, `get_film` | Every film; one film's characters, locations, style frames and shots with prompts, pictures and approvals, and which frames wait on another frame or are ready to reread. |
| `list_shots` | The shots in timeline order, one short line each: `17 "Ren falls" (id 13) · The Bridge · Ren, Mara · approved: frame, clip` (number, label, id, place, who's in it, and which of frame, last frame and clip are approved). |
| `view_picture` | Looks at a location, frame, last frame or sheet. |
| `frame_preview` | Exactly what Generate would send for one frame (or, with `last: true`, its last frame) of the film as it is now: the full prompt and the pictures in order, each with label, file and role. Says when Generate copies a picture instead; `blocked` gives every reason Generate would refuse now (a picture it needs isn't made, no prompt, the frame is already being made, over the budget cap), from the same checks Generate runs and in its words, the first being the one you would see. |
| `contact_sheet` | One small picture of every frame, tiled in timeline order and labelled by number (`last: true` adds own last frames as `2 END`), with a line saying which have no picture yet. Needs ffmpeg; says so when it's missing. Nothing is written to disk. |
| `query_data` | One read-only SQL SELECT over what Darkroom recorded (generations, outcomes, prompt edits, plan versions, events, the Edit timeline and its history): "approval rate by model last month" in one query. Read-only transaction, 10 s limit, 500 rows; it can't change anything. |
| `get_edit` | The film's Edit step: every track and, by default, one line per item numbered the way the Edit page itself does ("clip 2" means the same thing to you and to Claude). Carries `rev` — give it back as `edit_timeline`'s/`fit_audio`'s `baseRev` so a write based on a stale read is refused instead of silently overwriting a change neither of you has seen. `detail: true` returns the full timeline, media library and voice lines instead. |
| `edit_timeline` | Changes the Edit timeline you asked for, exactly as asked: split, trim, remove, move, reorder (swap/reorder main-track clips), set a field (speed, volume, fades, opacity...), set or clear a transition, or freeze a frame — one batch, all at once or none. Refused if the timeline changed since `baseRev` was read. Every call is a labelled entry in the Edit page's history, undoable like your own edits. Every time field is an integer frame, in one of two grids named by field (feature 13, Dec): `srcFrame` (split/trim/freeze) is a specific clip's own real fps, so a cut lands exactly on a source frame; `tlFrame`/`tlFrames` (move, tie, freeze's hold, fades, a transition's length) is the fixed 30fps render-output grid. Each op's own shape only has the fields it actually uses, so the wrong grid's field name is refused outright, not misread. |
| `render_frame`, `render_frames`, `render_clip` | How Claude actually looks at the cut before and after a change — it can't watch video, so `render_frame` is one still at a timeline frame (`tlFrame`, 30fps) and `render_frames` tiles frames sampled across a range (`fromTlFrame`/`toTlFrame`), each labelled with its own timeline time (up to 60 frames a call; `zoom` crops to a fraction of the frame first and tiles it bigger, for a close look at a mouth or a hand). `render_clip` makes a short, low-res file for you to watch for real, kept at the edit's own media and swept away on a schedule — never exported, never a Final. All three need ffmpeg. |
| `check_sound` | As close as Claude gets to hearing the sound pass's own work (feature 12): one image, frame thumbnails over a waveform of the real mix across a range (`fromTlFrame`/`toTlFrame`), plus a level reading (meanDb/peakDb) for every sound overlapping it, read off its own file at its own volume. Up to 20s a call. Needs ffmpeg. |
| `fit_audio` | Applies an exact fix to line a voiceover (or other audio item) up with a clip, once Claude has looked with `render_frame`/`render_frames` and decided what's needed: stretch (pitch kept), trim silence off either end (`trimSilence.startTlFrames`/`endTlFrames`), split into pieces (`splitAtTlFrames`), or slow the clip itself. All timeline frames, 30fps - audio has no source-frame grid of its own. It only ever applies what it's told — Darkroom has no frame-accurate record of when a clip speaks a line, so this never guesses. |
| `analyze_clip` | Free, local, ffmpeg-only per-frame motion analysis of a source file (feature 13, Dec): the file's own real fps/frame count, a motion curve, the source frame motion settles into a quiet tail at, if any, and any hard cuts or flashes. Every frame field is `srcFrame(s)` - that file's own grid, never the engine's 30fps render grid. Checked against a set of your own real cuts: only a reliable signal for a genuine dead tail, not a general predictor. |
| `suggest_cuts` | Turns `analyze_clip`'s findings into one labelled, undoable `edit_timeline` batch - previews by default (`dryRun: true`); a tail trim applies on `dryRun: false`, a speed change only with `applySpeedChanges: true` too. Same narrow claim as `analyze_clip` - review every item before applying. |
| `record_seen` | Notes what an approved picture really shows, so prompts built on it match: one picture, or a list in `seen` at once. |
| `set_film`, `set_character`, `set_location`, `set_shot`, `set_prop` | One change to the film's draft, answered at once by the plan check (see below). A prop takes `sheetRefs` like a character: the pictures its sheet prompt attaches. |
| `set_shots` | Many shot changes in one call (every last frame, say), made in order and answered with one report. If any one is refused, none is made. |
| `remove_character`, `remove_location`, `remove_shot` | Takes something out of the draft (a shot with pictures needs your yes). |
| `get_draft`, `check_draft` | The draft so far, and the whole plan check on it. |
| `publish_plan` | Writes the plan, only with no errors, and lists the frames waiting on another frame's approval. Darkroom shows the banner; you click Load. |

Shots are named the way you say them: every answer and plan-check message says `shot 17 "Ren falls"` (its number in
the plan, then its label), and `set_shot` and `remove_shot` take `n: 17` as well as an id (`afterN` places a shot after
a number). The number counts the draft's shots, which matches your timeline unless the draft adds, drops or moves a
shot you haven't loaded yet; `get_film`'s `n` is your timeline as it is now.

The draft follows what you do to shots in Darkroom (`mcp/follow.ts`), the way Load will: a shot you delete leaves it, a
shot you add joins it at your place with your fields (and your later edits to it follow until Claude changes that
field), and while your own order stands the draft's shots take it. The next answer says what it took, once, in
`followed`. So no plan brings back a shot you deleted (its id is refused), none removes a shot you added (you delete
it on its card), and a move waits until you've loaded a plan. A new draft shot that had the id your new shot took moves
to a fresh id. `base` and `contRef` still take ids
(`shot:13`), so answers give both: `shot 17 "Ren falls" (id 13)`.

A change answers short, so the real problem isn't buried under reminders: `done` (what changed), `issues` (everything the
plan check says about the item just changed, errors and warnings), `otherErrors` (errors anywhere else in the draft,
since they block publishing), and the whole draft's `errors` and `warnings` counts. Other items' warnings, such as
"prompt pending" on every unwritten shot, stay out; `check_draft` lists everything. A group (`set_shots`, `record_seen` with `seen`) answers the same way, with
`issues` on every item it touched; a number in a group names the shot as the draft stands at that item.

What it can't do, on purpose: edit code or files, delete pictures, or generate pictures or clips. Two exceptions:
`generate_voiceover_draft` and `generate_sound_effect_draft` (feature 8, Nov 24; the effect tool rebuilt in feature
10, Dec 2) call ElevenLabs on your key and place the result as a labelled "Claude's draft" clip on a free sound
track — never the main video track, and refused rather than placed somewhere unrelated if the shot they're asked
to line up under isn't currently in the cut. `generate_sound_effect_draft` always needs a shot to tie to (an
effect with no shot is refused by name, never silently appended); `kind: "room"` loops and doesn't have to be
tied. `list_voices` picks a voice for either tool, but never sets one: a character's real ElevenLabs voice
(`ttsVoice`, as opposed to `voice`, the plain-words casting brief) is yours alone — `set_character` refuses it
by name, the same enforcement class as "approve." And the Edit timeline itself
(feature 9, Dec): `get_edit`, `edit_timeline`, `fit_audio` and the render-check tools above let Claude read and
change your actual cut — but only when you ask, exactly as asked; it never decides a cut on its own initiative,
and every change lands in the same history yours do, undoable from the Edit page. `edit_timeline` also takes `tie`
and `untie` ops (feature 10): tying places an audio item at an offset from a main-track clip and keeps it there
through every move, trim, reorder or split of that clip.

**The sound pass (feature 10, Dec 2; foley base layer, feature 12, Dec 4).** `get_sound` reads the film's Sound
field, its scenes (consecutive main-track clips sharing a location and scene tag) with each one's resolved
ambience, every clip's kept range and lines, and every sound already placed (role, status, tie, flag).
`generate_dialogue_draft` generates one scene's spoken lines in as few ElevenLabs calls as it takes, split by
speaker, each placed tied under its own shot — every speaker needs a cast member with `ttsVoice` set, or it's
skipped and reported, never guessed; a shot carrying the scene tag that's been cut from the edit is skipped the
same way, never refuses the whole scene. `run_sound_pass` automates the deterministic half of the order in
playbook §6.4 — one room bed per scene, then that scene's dialogue — and is idempotent (a second run with nothing
new to do places nothing); it refuses up front if the Sound field is empty. `generate_foley_draft` sends a shot's
clip (its full source, at its own speed, no audio) to a video-conditioned model and places the result, cut down
to the clip's own kept range, tied the same way an effect is — `numSamples` (1-4, default 1) places that many
takes, every one muted so you can audition them. It spends from the fal dollar budget, a different ledger from
the ElevenLabs character plan the other audio-draft tools use, and it's never run automatically by
`run_sound_pass` since it's the one step in the pass that spends real money. Spotting and writing an effect
prompt, or judging the foley base, stays Claude's own loop (`render_frames`/`check_sound`/
`generate_sound_effect_draft`), since no tool can look at a frame (or hear a mix) and decide what it needs.
`place_sound_at_frame` positions a sound exactly: it measures the sound file's own attack offset and ties it,
so Claude never hand-calculates a start time. `set_sound_status` records a rejection or a flag — it can never
approve (`status: "approved"` isn't a value the tool's own schema offers); that stays yours, on the Edit page.

## Where things live

- The draft: `projects/<film>/_work/draft.json`, started from the film's last `plan.json` and following your shots (`mcp/follow.ts`).
- The published plan: `projects/<film>/plan.json`, loaded by you from the banner.
- The server: `mcp/server.ts` (tools) and `mcp/draft.ts` (the draft and its checks), `mcp/follow.ts` (how it follows the film). The contact sheet's tiling: `server/lib/contactsheet.ts`. Tests: `test/mcp.test.js`, `test/plan-follows.test.js`, `test/contactsheet.test.js`.
