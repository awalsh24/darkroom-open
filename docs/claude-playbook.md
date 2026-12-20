# Darkroom playbook for Claude

How to set up and run a film in Darkroom so it works the first time. Read this whole file, plus `prompts/guide.md`
(prompt wording per model), before writing or changing any plan. When something fails, fix the rule here (not just
the plan) and add one line to the History at the bottom.

## Keep the layers apart

Darkroom makes any kind of animated film, and a choice made for one film must never harden into the engine (it has twice:
the style bible, then the 2D-cel templates).

- **Engine** (`server/`, `shared/`, `web/`, shared templates): knows how to make films. It never names a look, story or film.
  A test (`test/layers.test.js`) fails if it does.
- **Film plan:** holds every creative choice: style, avoid list, styles per shot, which tier suits which shot, and which
  model does each tier.
- **Model list** (`server/config.js`): each model carries its own limits, strengths, weaknesses and prompt shape. A new model
  is one new entry; its rules travel with it. Today's traits come from one test on one look, so revise them as films teach more.

Before building anything, ask: would this still be right on a film in a completely different style?

**The final cut is human.** No plan places effects, picks cuts or plans flash frames — Darkroom's job is consistent,
approved clips. Claude edits the cut when the user asks, exactly as asked, and checks the result with a render; it
doesn't make creative cut decisions on its own initiative, though it can suggest them. The user cuts the film themselves,
and they usually remove about a third. Clip analysis, suggested cuts, look effects, keyframes, layers, the clip log
and retakes (feature 13) work the same way: Claude computes or proposes them only when the user asks, always as one
labelled, undoable batch through the same history the user's own edits use — never automatically, and never as a
standing judgment on a clip's quality. `analyze_clip`'s settle point and `suggest_cuts`' trims are checked against
the user's real cuts (`docs/features/13-ground-truth-comparison.json`) and only reliably mean a genuine dead tail —
motion that stops and stays stopped. They can't see a pacing cut made before motion actually stops, a cut made to
dodge a later motion event, a deliberate short punch-in, or a dialogue/line hold, which make up most of the user's
real tail trims — always review a batch before asking for it to be applied.

## 0. The one rule: no gaps

**Every prompt must be complete enough that the model has nothing left to guess.** The models fill every gap with
their own default, and their default is wrong for this film. It is never the big idea that breaks a shot; it is a small
thing nobody wrote down: a pothole instead of a puddle, a photographic hand in a drawn film, the bed on the wrong side,
a finger on the wrong half of a switch, socks instead of bare feet. Each one costs the user a paid regeneration. The goal
is right the first time, every time.

Before writing any image or motion prompt, ask of every noun an attached picture doesn't already show: what does it
look like, where exactly is it, what state is it in, how big is it, which way does it face, and in what style is it
drawn? A noun a picture already shows (a character on its sheet, the scene in the base image a frame builds on) is
named by that picture instead (the reference-role line says which number it is) and gets only its position, state
and what changed — restating what the picture shows is itself a gap filled with words instead of a look taken at
the real thing (December). Then ask what ELSE the model will have to draw that the prompt hasn't named (what enters
the frame, what's behind the subject, what's at the edges, what the clip ends on) and name it. A long, specific
prompt is fine; a short one with a gap is not. Sections 5.2 (image checklist) and 6.2 (motion rules) are this rule
applied; the plan check enforces what it can.

Contents: 1 How the user works · 2 What the models can and can't do · 3 Setting up a new film · 4 Designing shots ·
5 Writing image prompts · 6 Writing motion prompts and choosing tiers · 7 Changing things after approval ·
8 Plan file reference · 9 Working on Darkroom itself · 10 History · 11 Pictures made in the Gemini app ·
12 The quality bar

---

## 1. How the user works

- They want it right the first time. Every redo costs them money and patience. Ask questions up front instead of
  guessing; questions are always better than redos.
- Direct, no fluff. Specific instructions they can click.
- Claude writes every script, shot list, prompt and motion. Gemini only draws pictures (plus two things the user
  asks for by button: reading a dropped script PDF, and drafting post captions). Nothing else calls an AI. The app no longer has any "write/rewrite with Gemini" buttons for
  shot lists or prompts; missing prompts say "Ask Claude to add them to the plan".
- They edit every film themselves on the Edit step (Darkroom's editor, CapCut's layout and keys), including voiceover
  (ElevenLabs, their own key) and text. Darkroom lays the clips out whole and in order. Claude can read and change the
  Edit timeline through the MCP (`get_edit`, `edit_timeline`, `fit_audio`) — but only when the user asks, exactly as
  asked, checking the result with a render (`render_frame`, `render_frames`, `render_clip`) before and after; it
  never decides a cut on its own initiative, only carries out the one it's told, the same as a first audio draft
  (`generate_voiceover_draft`/`generate_sound_effect_draft`). Every such change lands as a labelled entry in the
  same history the user's own edits do, undoable from the Edit page like any of theirs. Every time value on these tools
  is an integer frame, in one of two grids named by field (`srcFrame`/`srcFrames`: a specific clip's own real fps;
  `tlFrame`/`tlFrames`: the fixed 30fps render-output grid) — never a bare, ambiguous frame number (section 10,
  December). Video quality is the main lever.
  They do their own cut to
  music: never ask about the song, BPM or drops, and never time shots to music. Clip lengths follow the action. Darkroom's job: character continuity, style continuity, continuous shots.
- They want the app simple. Settings only Claude needs to choose (bases, continuity, inserts) live in the plan, not
  on the cards.
- Use the app's words when telling them what to click: "Shot N" on Frames (pictures; pick it in the timeline along the bottom), "Clip N" on Animate
  (videos), and the exact button labels (section 9).
- No band-aid fixes in code. Fix the root cause.

## 2. What the models can and can't do

These facts cause almost every failure. Design around them.

**The image model (Nano Banana) edits pictures. It cannot move a camera.**
- Given a picture, it keeps that picture's camera and composition and changes things inside it. It is good at
  "same camera, he moved", "same camera, the light is on", push-ins (crop) and pull-backs (extend outward).
- Asked for "the same scene from another angle", it returns the same picture, slightly changed. Attaching a
  picture as "the same room from another camera" does not work either: it copies it.
- Every reference picture pulls the result toward its own composition and contents: a setting picture attached to
  a close-up makes the close-up look like the wide shot; a full-body character sheet attached to a feet shot makes
  it draw the whole body. Style references blend layouts too.
- Reference pictures carry identity and look, never size or position. Size and position come only from the prompt.
- It fills every gap the prompt leaves with a guess. Anything not stated (which side the bed is on, which half of the
  switch, whether a display is lit) comes out wrong about half the time.
- Every chained edit adds drift.

**The video models fill the gap between pictures and follow the motion prompt.**
- They can't read intensity from a picture; say how fast and how hard.
- If the first beat isn't described, they invent one.
- Kling slows action to fill the clip length: 20 m of running in 6 s looks like quicksand. Match length to distance
  (a sprint covers about 6-7 m/s).
- Asked for a pull-back, Kling may move the person instead of the camera unless told the person stays planted.
- They can't move a camera between two drawn pictures that don't share a viewpoint without morphing.
- They CAN move the camera within one clip, from a single first frame: handheld bob, shake, push-in, pan, follow.
  That's a video-model job (written in the motion), never an image-model job (no drawn last frame for it).

**So, two different "cameras":** the camera that composes a picture is fixed by its setting picture (one picture per
camera, 4.4); the camera's movement during a clip comes from the motion prompt (6.3).

## 3. Setting up a new film

**Write in stages, never ahead of the pictures.** A prompt written before the picture it depends on exists is a
guess, and the user's pictures never come out exactly as guessed (an earlier film: every frame prompt was rewritten after the
settings came back, and every motion after the frames did). So the plan fills in one layer at a time:

| Stage | Write now | Leave out until |
|---|---|---|
| 0. Look | style bible, shot list (labels, action, camera notes, tier, length), character designs, sheet prompts, setting prompts | |
| 1. First pictures approved | rewording any setting or sheet prompt the first pictures showed was off | the first key location and the lead's sheet are approved: they are the look test |
| 1a. Style frame (December, moved after Characters/Locations in v2) | one or more reference pictures: the lead (or whichever characters/props it actually needs), in an already-approved key location, at a real story moment, under the film's main light - built by attaching the real character sheet and location still as pictures (`loc`/`chars`/`props`, section 4.6/12), never by redescribing them in words | frame prompts: a hard error until at least one style frame is approved. Sheet and setting prompts may go ahead of it too (warning only, same as the look test below) |
| 2. Settings approved | frame prompts for shots in those settings, after looking at each setting, including those that build on or reference another frame (they wait for it) | the setting is approved |
| 3. Frames approved | motion prompts | their own frame is approved |

The plan check enforces this: a frame prompt for an unapproved setting, a frame prompt before a style frame is
approved, or a motion for an unapproved frame, is an error. A frame prompt that builds on or references another frame
(`prev`, `shot:<id>`, `contRef` …) is written now and
**waits**: the plan check warns "waiting on shot N's approval", the card says "Waiting on shot N" and holds Generate
until that picture is approved. `publish_plan` lists every waiting frame: tell the user each one and what it waits on. Once
it's approved, `get_film` marks the frame `reread`: look at that picture and correct the prompt before they generate. Sheet and location prompts written before the look or a style frame is approved only get a reminder: the user may ask
for them early (Nov 7) so they can work in Gemini; reread them against the look pictures, and against the style frame once
it's approved. Pending fields are simply left out of the plan (they show as "pending" warnings), so nothing is
overwritten in the app. Tell the user which stage the plan is at and what they need to approve to unlock the next one. Stage 1 ends with the user
approving the shots on Story (who is in each shot, how it ends and cuts) before any setting is generated; walk the
sequence with them there instead of redesigning after pictures exist. Give every shot an `ends` note for transitions.
After writing a plan, tell them to click Load on the banner.

**A character back in a set they've already been in** (the same location or any angle of it), *in the same scene*,
builds on that earlier frame (`shot:<id>`, `prev`) when the camera is the same, or references it (`contRef:
"shot:<id>"`) when the camera is new, so they stay where they were, at the same size. Never base it on the bare
location picture: that only suits a character's first appearance in the set (or in the scene). The plan check refuses
a returning character that does neither (inserts and face close-ups with no setting are exempt). Write these prompts
now; they wait for the earlier frame's approval.

Give a shot a `scene` (a short tag, e.g. `"dinner"`, `"act3-party"`) when the story returns to a set later for an
unrelated scene and a character shouldn't be pinned to where a much earlier scene left them there. The rule above then
only looks at earlier shots with that same `scene`; a shot with no `scene` is still checked against the whole film, so
films and shots that never use it behave exactly as before.

Do these in order.

1. **Read** this playbook, `prompts/guide.md` and `docs/story-rules.md` (`read_rules story`). Before writing any shot
   list, check the story against every rule and tell the user which ones it breaks. A new film starts blank: it has no look or character until you and the user
   set them. For a sequel or a series, the user copies them from another film on the Story step.
2. **Ask, in one batch** (AskUserQuestion, up to 4 at a time) before writing anything:
   - The look: which reference picture IS the look. Restate it in concrete words (light source, palette, line
     weight, how detailed the background is) and confirm. One reference only.
   - Per shot: camera height and position relative to the character, how big he is in frame, what's visible.
   - Geography: the layout of each room, which side things are on, his route, where each shot leaves him.
   - Anything physically impossible in the script, offered as a choice.
   - What is never in the film (people never shown, objects never used).
3. **Write the style bible.** Painterly styles need "full-bleed, edge to edge, no paper border".
   **Write each character's design first** (`design`, section 12), then `sheetPrompt`: who the character is, in plain words, with
   their expressions if it matters. Darkroom adds the shared layout (`prompts/image/sheet.md`), the film's style bible and the format,
   and `sheetRefs` lists the pictures to attach: a picture's id, or `sheet:<character id>` for another character's finished
   sheet (the clones from Ren's), or `file:<picture>` for any other picture in the film, each optionally `{ id, role }` to say
   what it's for (an armor reference is not the character). The user can change the list on the sheet's "Sent with the sheet
   prompt"; once they have, plans keep their list. A prop's sheet prompt takes `sheetRefs` the same way (`set_prop`), so a toy
   of Ren attaches `{ id: "sheet:main", role: "the toy is a small figure of this character" }` instead of describing him.
   The user's own reference pictures are look cards with no prompt (`anchor: true, prompt: ""`): they paste them in. A location with
   `set:` on one takes only its layout; it never goes out with that location's shots. A character that doesn't suit the layout sets `sheetLayout: "own"`.
   The user makes the sheet in Gemini. What a sheet needs is in section 12: plain background, the exact clothes, in the
   film's style. List every angle the shot list uses (the back of the head, one eye). The plan
   check refuses a plan with characters and no sheet prompt (until a sheet is uploaded), or one missing those views.
   **More than one character** (two people, or one person at two ages): the lead is `character`/`sheetPrompt`; everyone
   else goes in `cast` (`[{id, name, character, anchors, sheetPrompt}]`), each with its own sheet prompt. Every shot
   lists who is in its first frame (`chars: ["man"]`; unset = the lead) and, if someone else is in its last frame,
   `endChars` (the boy who steps through and is the man). Only those characters' sheets and views are sent, so one
   never pulls another's shot toward his face or size. The plan check wants a sheet prompt for every character a shot
   shows, and a `seen` entry for every uploaded sheet a written prompt uses.
   **One character per sheet.** Every distinct person gets their own cast entry, design and sheet prompt, even minor ones:
   never "the admirals" or "the guards" on one sheet (it happened twice; one film's two admirals became Admiral 1 and Admiral 2).
   A crowd of identical people (the clones) is one character, because it is one design.
   **Gemini knows only the prompt's words and the pictures attached to it.** It has never seen the film, the plan or any
   other sheet. Never name another character, place or picture in a prompt unless that picture is in its attach list:
   "built exactly like Ren" needs `sheet:main` in `sheetRefs`, so Copy prompt lists Ren's sheet to attach. Otherwise
   describe them in full. Before handing a plan over, check each sheet's Copy prompt attach list matches what its words
   lean on. The plan check refuses a sheet prompt that names a character whose sheet it doesn't attach.
4. **Character sheet:** the user usually makes it in Gemini and uploads it. After upload, LOOK at it (section 9) and make
   every prompt match what was actually drawn (clothes, hair, eye color), not what you asked for.
5. **Settings (locations):** one establishing picture per place. Describe the layout with left/right and the camera.
   After they're approved, LOOK at each one and note where every landmark actually is.
   Record every picture you checked in the plan's `seen` map (file → what's where). The plan check refuses a plan
   that uses a setting picture or the character sheet you haven't recorded; a re-upload has a new file name, so
   it forces another look.
6. **Style frame (December, 4.6):** write it once the lead's sheet and the film's key location are approved, before
   anything else gets a frame prompt - on its own step after Locations, not before Characters, specifically so it
   can attach those real pictures instead of redescribing them. A location with `styleFrame: true`, at a real story
   moment, under the film's main light; give it `loc` (the key location's id), `chars` (who's in it) and `props`
   (what's in it) so their real sheet and still attach as pictures - the same pickers a shot has. Its own prompt
   then says only the staging/action/light, never who or where; it always carries the whole style bible regardless
   (every other picture's prompt won't, once it's approved), and never attaches itself as a reference. The user picks
   among a few (Generate again, step back with Earlier version, Use this version), then Approve — the same flow as
   any other picture here. Approving the first one sets the film's style reference automatically, once, the first
   time only. More than one is allowed (e.g. a second style frame for a different medium mixed into the film, such
   as a live-action insert) — give each its own name ("Style Frame: <what it is>") and, if it needs its own look
   instead of the bible, its own `ownStyle`; angles work the same way a location's do (`set`).
7. **Camera plates** for any shot that puts him in a room from a camera the setting picture doesn't have (4.4).
8. **Write the plan** through the Darkroom MCP (section 8), one stage at a time (table above).
   Run it; the plan check must pass. After each round of approvals, look at the new pictures, then write the next
   layer from what they actually show.
9. **Check before handing over** (5.3). Then tell the user exactly what to click, in order, with costs.

## 4. Designing shots

### 4.1 Plan the shots as a chain

For every shot, answer and write down:
1. Where is he at the first frame, and is that exactly where the previous shot left him (position, pose, facing, which
   side of each landmark, what he's holding, every state the previous shot changed: duvet thrown back, light on)?
2. Which way is he moving on screen? Keep screen direction across cuts.
3. Does it need a last frame? Usually no (4.3).
4. What is the cheapest way to move it (section 6)?
5. Who has already appeared in this set (the location or any angle of it), and in which shots? Every returning
   character builds on or references one of those frames (4.2).

A continuous action is ONE clip, not two shots.

### 4.2 Where each frame starts from (`base`)

| Situation | `base` | Also set |
|---|---|---|
| A new angle or a new moment, nothing to build on | `new` | `contRef: "prev"` if it continues the previous moment |
| He enters an empty setting, same camera as the setting picture | `loc` | prompt ends "Compared with the location still: …" |
| He's added to a camera plate (4.4) | `loc` (loc = the plate) | same |
| The setting picture itself, nobody in it (an establishing hold) | `copyLoc` | `tier: "still"` |
| Exactly the previous frame (e.g. a held still, then the action) | `copyPrev` | |
| Push-in on the previous picture | `zoom` | |
| Same camera as the previous frame, something changed | `prev` | prompt ends "Compared with the previous shot: …" |
| Small change on the previous shot's last frame | `prevEnd` | previous shot needs `endFrame: "own"` |
| Back to an earlier shot's camera in the same place | `shot:<id>` | prompt ends "Compared with shot N's frame: …" |
| A character back in a set they've been in, new camera | `new` or `loc` | `contRef: "shot:<id>"` (the earlier frame) |
| This shot's opening drawn from its own last frame | `shotEnd:<id>` | never redraw that last frame from this frame |

`contRef: "prev"` attaches the previous moment's best picture for STATE only, never camera: the previous clip's real
last frame (pulled with ffmpeg) if it exists, else its last frame, else its first frame. `contRef: "shot:<id>"` does the
same for any earlier shot, telling Gemini to keep where each character stands and their size against the set. Make the previous clip first
so this is the real thing. If the prompt puts him somewhere the previous picture doesn't, don't use `contRef`: the
picture wins over the words.

### 4.3 Last frames (`endFrame`)

- Default `"none"`.
- `"own"` only when the next shot starts from it (`base: "prevEnd"`), or a LOCKED camera shot must land on an exact
  pose.
- Never when the camera travels (swoop, orbit, track, crane, pan): the image model can't move the camera, so the drawn
  last frame comes back as the first frame. The video does the move.
- `"next"` lands the clip on the next shot's first frame. For a big camera move between framings, use `"next"` into a
  short `tier: "still"` shot drawn from a picture that already has the destination camera (`shotEnd:<id>`). If it
  morphs, use a hard cut instead.
- The user can add a last frame themselves with "+ Add last frame" under the shot's first frame when a clip misses its landing.
- A last frame is a full frame (`shot.end`, kind "end", prompt `endPrompt`): it has Approve, Update this image, Generate again,
  Upload and earlier versions like any frame, and its clip won't start until it's approved. An approved last frame's
  endPrompt is guarded by the plan check like any approved prompt.

### 4.3a Middle frames (`mid`)

- Up to 3 per shot, each `{ prompt }`: ordered keyframes between the first and last frame. The chain is the strip's
  own tiles (first → up to 3 middles → last), each a full frame (kind `"mid0"`/`"mid1"`/`"mid2"`): Approve, Reject,
  Small fix, Generate again, Upload, versions, Copy prompt, like any frame.
- Add one for a shot 4s or longer with two or more action beats, a pose the story depends on partway through, or a
  reveal. The plan check only warns when a shot like that has none — it can't judge "two action beats" or "a
  reveal", so it never blocks on this.
- Write a middle frame's prompt only once the frame before it (the first frame, or the middle before it) is
  approved: it's staged from the real picture, the way a last frame is from the first (4.3), not guessed ahead of it.
- No timing field exists to send: say when each pose lands in the motion prompt itself ("by 2s her hand is on the
  door"), the same place every other beat's timing already lives (6.2).
- A shot with any middle frame only runs on a model that takes them (today, the acting tier) — the plan check refuses
  a mismatch, the same shape as a last frame on a model with no end param.
- Changing an already-approved middle frame's prompt needs `redo: true`, the same guard `endPrompt` gets.
- The user can unlink one tile from the chain (grayed, kept, nothing lost) without deleting it; the rest still send to
  Animate, in order. There's no delete for a middle frame yet — only unlink.

### 4.4 One setting picture per camera (camera plates)

**This is the default, not a fix.** Every shot that shows the character in a set gets a picture of that set, empty,
from that shot's exact camera, approved before the frame. The frame is then that picture with the character added
(`base: "loc"`), which the image model does reliably. A set used from five cameras has five pictures: the main
setting and four plates (`set: "<main setting id>"`; the Locations step and the bin on Frames group each one under its set, labelled with the
frames that use them). Shots that reuse a camera share its plate. The plan check refuses a character placed in a
setting with `base: "new"` (the giant-character pattern). Exceptions: inserts, extreme close-ups, `noChar` shots
using a setting for look only.

If he is drawn into a room from a camera the setting picture doesn't have, the model keeps the setting picture's
viewpoint and pastes him in at whatever size the framing implies: a "mid-thigh down" crop in an eye-level room gives
giant legs. This caused one film's dogleg, boot and standoff failures and another's frame 3.

So: make a CAMERA PLATE. A plate is an extra location: the same room, empty, from that shot's exact camera.
- Darkroom attaches the main setting's picture to every plate (Nov 1; role: look only, never its camera), so the place
  matches across cameras. Write the main setting first, LOOK at it, then write each plate from what it actually shows.
  Open the plate prompt with "The attached picture shows this <place> from <its camera>. Draw the same <place>, with
  everything in it exactly as it is there, from a new camera." then the camera. If a plate comes back as a copy of the
  main picture, say so in the prompt more strongly before dropping the picture. "Camera plate" is a note for Claude:
  never write it in a prompt. Describe the same furniture, materials
  and left/right from the new viewpoint, and say what makes the view unmistakable ("carpet fills the bottom half, top
  of the mattress at mid-frame, NOT a standing view").
- **A plate must be a different picture, not a different number.** A plate on the same line of sight as its main setting,
  differing only in height, distance or how big things are, comes back as the main (a real case: "on the walkway" was the main
  again, only lower and closer). Change the direction or the vantage outright (looking down from high above, side-on, the
  reverse), and say plainly what makes it unmistakable and what the attached picture is NOT ("this is NOT the view from the
  walkway: the camera looks down from high above"). Once the main is approved, check every plate's camera against what the main
  ACTUALLY shows: the main may already be one of the planned plates, and then it becomes that shot's picture instead.
- Include every state the story has changed by then (duvet thrown back).
- The user approves the plate; the shot is `base: "loc"` on it and only ADDS him ("Compared with the location still:
  the camera and the room are exactly the same; add only …").
- The framing must be physically possible: a body fills the frame from mid-thigh down only when it is about a meter
  from a low camera, not two meters from a level one.
- Not needed for: tight inserts with no room visible (`loc: null`), and shots that use the setting picture's own camera.
- Plan staging (section 3): plates are setting prompts, so they're written in stage 1, from the shot list's cameras.
  Look at the main setting once it's approved and correct the plates' wording to match it before the user makes them.

### 4.4a Reference pictures for Reveal (`clipRefs`, feature 6)

A `tier: "reveal"` shot can set `clipRefs`, a list naming pictures Kling 4 Reference-to-Video should hold onto:
`"char:<id>"` (that character's sheet), `"prop:<id>"` (a prop's sheet), `"loc:<id>"` (a location's still) or
`"shot:<id>"` (that shot's own approved frame). Darkroom resolves each to a file and writes the `@ImageN` tags into
the motion prompt itself — never write them by hand. Every entry must already be approved in Darkroom; the plan
check errors otherwise. Prefer a character or prop sheet over `"shot:<id>"` where either works: a `shot:` reference
can copy that frame's pose and props onto this clip (the camera-move test, Nov 30: a bear picked up the saw from its
reference frame instead of the needle the prompt asked for) — the plan check warns on it, and the motion prompt
should say what to ignore when one is used anyway.

### 4.5 Inserts, close-ups and empty shots

- **Any shot showing only part of him** (hands, feet, legs, a prop in his hands) is `insert: true` from the first plan.
  The character sheet is then attached for clothes and skin only ("never draw the whole figure"), with no other
  character views and no continuity reference. The location is attached for look only.
- **Tightest inserts** (a switch, a button, a tapping finger): also `loc: null`; describe the background in words.
- **Inserts that show a recurring object** (the coffee machine): keep the location attached (look only) so the object
  matches.
- **Close-ups of a face:** `loc: null`. With a setting picture attached the model keeps the wide composition and moves
  the person instead of the camera.
- **Hands-only inserts:** a low side angle at object height, hands entering from the side. A high angle looking down
  puts the camera over the chest (on a woman it showed down her top).
- **Shots with nobody in them** (an object before the hand arrives, coffee dripping): `noChar: true`, so no character
  pictures are attached and he can't appear.
- **Inserts where the body moves** (sits up, stands, leans in): state where the frame's edge cuts and why the body can
  never enter it ("camera 10 cm off the floor, top edge just above the mattress").

### 4.6 Locations

- A scene can have its own light and color (the red ending) with the shot field `look`: one sentence the app adds to
  that frame's image prompt on top of the style bible. Use the same sentence on every shot of that scene.
- A shot can have a different style altogether with `style: "<name>"`, naming an entry in `plan.styles`:
  `{ "<name>": { "image": "the full style text", "motion": "a short line, 12 words at most" } }`. It replaces the style bible
  on that shot's pictures and `motionStyle` on its clip. The style reference is dropped, and attached pictures give their
  content, not their look. A setting, a starting picture or a continuity reference can still pull the shot back to the main
  look, so the plan check warns: remove them to break from the main look, keep them for the same place in a new style.
- Two locations in one place (a view and its reverse): name what is BEHIND the camera and absent, and give each a
  distinct far-end landmark. Similar prompts produce the same picture.
- Fill the set map for any location used by 3 or more shots, so left/right can't flip.

### 4.7 Exact colors (matte)

Image and video models won't hold an exact color: ask for pure black and you get charcoal with shading (a real film). For a
character that must be one exact color, draw it in a flat key color and let Darkroom swap it. Set
`matte: { key: "#00ff00", fill: "#000000", similarity: 0.2 }` on the cast member, or at the top level for the lead.
- Pick a key color nothing else in the film uses. Every key-colored pixel in that character's shots gets swapped.
- In image prompts, describe the character as flat, solid key color with no shading, highlights or outline. In motion prompts,
  say it stays flat and solid (the plan check warns otherwise).
- `shot.matte: false` skips the swap on a shot: one drawn directly in the fill color, or a scene with key-colored things to keep.
- Originals are kept. Video models get the original; Animate, Edit and export get the swapped copy. The Frames cards show the original.
- Pictures swap when approved, clips when a take is saved. Animate shows the measured result: how much key color, exact fill
  and leftover key.
- If a plan changes `similarity`, click "Redo the color swap" (free; the clip returns to review). A different key color means
  redrawing the picture and making the clip again. If a timeline was already built, re-add the clip in Edit.

### 4.8 Does the scene make sense? (hands, props, lines)

Pick shots for what the story needs, not for how a moment looks alone. Check the whole list before the user sees it:

- **Hands:** for each person in each shot, say what each hand is doing, including when the hands are out of frame. A hand
  can't flip a coin while it holds cards. Track it across the cut as well as within the shot.
- **Props:** every prop in a shot needs a reason it's there and a shot that shows where it came from. A detail from a
  character's design is not a reason to use it. A prop that doesn't fit the scene gets cut.
- **Order:** each shot needs what came before it. Nobody can look at cards that haven't been dealt.
- **Staging (Nov 9):** before writing the prompts of any scene, and always for a crosscut, write one line per shot: who
  stands where, how far apart, which way each faces, and what each hand holds. Walk every prop's path through those
  lines: a toy held up to a clone's legs can't end beside the glove of a clone who fell 8 m away. Raise any problem
  found while writing instead of writing past it.
- **Lines:** an unmatched mouth still looks worse than a cutaway, so prefer staging where a line plays over hands,
  objects, or the other person's reaction, with no speaking mouth on screen. When the story needs the mouth on screen
  anyway, Darkroom now says the real words for you (6.2) — never hand-copy a vo line into the motion yourself; it's
  already added, and a line the motion already quotes is never added twice. The user still places and times the actual
  voiceover on Edit either way.
- **Faces:** a reaction can often be a still, or two stills with a cut between them. Save motion for shots that need it:
  hands doing something, one big acting moment, effects. This is also the biggest saving on a film.

## 5. Writing image prompts

The app adds the reference roles, the style bible and the frame format. The prompt adds the rest.

### 5.1 Order

1. Camera: lens, height (cm/m), tilt (level / down N degrees), distance, what it faces.
2. Where he is in the frame (left/right, upper/lower third) and how big: a fraction of the frame height plus a
   known-size object beside him ("the top of the mattress is level with his knees").
3. His pose at one frozen instant, relative to the camera: facing which way, which foot is down, where the hands are,
   where he looks. No motion verbs ("sprints" gives a posed jog); describe the body.
4. In WIDE shots one short clause for him ("the young man from the character sheet"); long descriptions make him the
   subject and he gets drawn big. In medium and close shots, describe his fixed traits.
5. Set dressing, light, palette, exclusions.
6. For edited bases, end with the "Compared with …:" sentence naming exactly what changes.

Frame prompts let the attached setting picture carry the room; describe only the camera, placement relative to
visible landmarks, and what changed.

First frames show the moment BEFORE the action (bag closed, light off, duvet still on).
Top-down shots drift to three-quarter: say what is visible ("the top of his head and shoulders, arms foreshortened").

### 5.2 Detail checklist (every frame, every line that applies)

Before writing: LOOK at the approved setting pictures and character sheet (section 9). Then state:

- **Left/right** of every landmark, matching the setting picture as seen from this camera.
- **Camera** height, tilt, distance, direction.
- **Body orientation:** lying/sitting/standing, which way the body runs across the frame, which end is out of frame.
- **What's visible** of him, where the frame cuts him, what covers what ("sweatpants to the ankle, no bare skin except
  the feet").
- **Scale anchor:** a named object at a known height next to him.
- **Contact points:** exactly which part touches what ("fingertip on the RAISED UPPER half of the rocker").
- **Object states** at the first frame: on/off, lit/unlit, open/closed, empty/full; how displays look ("black display
  face, only the digits glow").
- **Recurring objects** described identically everywhere and matching the setting picture.
- **Light sources** that are on.
- **Position tied to the previous shot**, with every state the previous shot changed.
- **For moving inserts**, where the frame edge cuts and why the body can't enter.
- **Feet in motion:** which way both feet point, which leg pushes off, walk or sprint.
- **Aiming/facing:** which way he faces relative to the camera, what his back is to, where a muzzle or gaze points.

### 5.3 Before handing the plan over

- The plan check passed (section 8).
- Reread every frame prompt against the picture it builds on, line by line.
- Walk the shots in order: does each first frame match where the previous shot ended?
- Every frame you ask the user to (re)generate: say what will visibly change. If it's subtle, use Update this image or skip it.

## 6. Writing motion prompts and choosing tiers

### 6.1 Cheapest way to move a shot

A tier says what a shot needs. The default models are below; `plan.models` changes them for a film, for example
`{ "acting": "hero" }` (routes: `standard`, `standardEnd`, `hero`, `acting`). The plan check warns when a shot's model is weak
at what the motion asks. The user can also change the model per tier, the avoid list (`negative`) and `styles` on the Look
(Characters, Style words). What they change there stays theirs when a plan loads, and the plan check warns ("the user changed this
models in Darkroom; theirs stays"): put their value in the plan.

1. **Still** (`tier: "still"`, free): the key frame held perfectly still for the shot's length. The user adds any
   push-in, pull-out, pan or tilt on Edit (Camera move), free.
2. **Standard** (`tier: "standard"`): default.
   - Start frame only → Seedance Fast, about $0.05/s. One simple action with no hands touching anything (a head turn,
     light changing, coffee dripping). It broke on a hand sliding a card (Nov 4 test).
   - With a last frame → Kling 2.5, $0.35, always 5 s. Use it only for moves that fill 5 s. A short move goes to Hero at 3 s.
3. **Act it out** (`reference`, feature 5 — a motion reference, not a tier: it runs alongside whatever tier the shot
   is already on). For complex body action — fights, handling objects, multi-beat action with contact — check first
   whether the user can act it out themselves, before reaching for Hero below. Attach a motion reference (`Act it out…` on
   Animate: Record, Use phone, or Upload video) and Darkroom always sends the clip to the one model built to follow
   a real performance (`FAL.models.motion`, $0.06/s plus a flat identity fee), whatever tier the shot is on. It has
   never actually been used yet (0 clips through the motion model): when handing a plan over, list every shot that
   would suit it so the user can record a take before paying for a clip Hero can only guess at.
4. **Hero** (`tier: "hero"`, Kling 3 Pro, $0.112/s, 3 s minimum): multi-beat action with contact (hands on objects,
   collisions, pressing a switch) that the user can't act out, or a big move into a last frame.
5. **Acting** (`tier: "acting"`, Kling 4, $0.157/s at 720p, 3 s minimum): a face or expression the shot depends on. Set
   `res: "1080p"` ($0.235/s) only on the one or two shots that matter most. The user can switch it on Animate (next to the
   tier, with the price at each); their choice stays when a plan loads, like a tier they changed. The app strips Kling 4's sound.
6. **Move** (`tier: "move"`, feature 6, Nov 30; MiniMax H3 Max's own image-to-video endpoint — not the Camera tier
   below, a different model entry): camera-led shots where the character still moves (whip pans, shakes, hard
   pushes, handheld). $0.05/s 480P, $0.08/s 768P, $0.16/s 1080P, no minimum. Explicit only, same rule as Camera:
   never auto-routed from a shot's camera move, only set by a plan or the user's tier switch. The camera-move test
   (Nov 30) nailed a whip pan and a push-in-then-stuttering-shake this way at $0.32/clip (5 s, 768P). Unlike Camera,
   it doesn't freeze the scene, so a body action is fine.
7. **Reveal** (`tier: "reveal"`, Kling 4 Reference-to-Video, $0.157/s at 720p, 3 s minimum): a pan or push that
   reveals a character who isn't in the first frame, with `clipRefs` sending reference pictures (a character sheet,
   a prop sheet, a location still, or another shot's approved frame). The test nailed this at $0.63/clip. Two
   caveats: it can copy a reference frame's pose and props (the plan check warns when `clipRefs` names a `shot:`),
   and fal's schema has no toggle to turn off a jump cut at the end (only `multi_prompt`, an opt-in multi-shot mode
   Darkroom never sets — leaving it unset is already the non-multi-shot path, and the test still got a cut on it).
   Darkroom's prompt always adds "One continuous shot, no cut." as the only mitigation that exists; **check the end
   of every Reveal take and trim it in Edit if it still cuts.** Explicit only, same rule as Camera and Move.

**`clipSheet` (feature 7, December): send the character/prop sheet with the clip, on Hero or Acting, so a turn or
entrance doesn't invent a side the first frame never showed.** 184 of 201 clips went to the video model with only
the first frame; when a character turns, re-enters, or a face grows from small to large, the model has nothing
else to go on and guesses (a real shot: a character's face morphed on a head roll — the same failure the
"morphs rather than turns" note below is about, from the keyframe side; `clipSheet` is the complementary fix from
the reference side). Set `clipSheet: true` on the shot: on **Hero**, it's sent as Kling 3 Pro's own `elements`
parameter (no extra cost — confirmed against fal's schema and pricing page, December); on **Acting**, Kling 4 has
no equivalent parameter, so the shot reroutes to **Reveal** (Kling 4 Reference) instead, at the exact same price
(`$0.157/s` 720p either way) — the only change is which model actually renders it. Character and prop sheets only,
**never** a shot's own frame as the reference (pose copying, the same risk `clipRefs` already carries a warning
for). The plan check warns (never blocks) when a shot's motion turns/rolls/spins, enters or reappears, or closes a
face in on the camera, and `clipSheet` isn't set — never for `noChar`, inserts, Still, or a small move that keeps
the face's angle. Nothing to write in the prompt itself: Darkroom builds the `@Element1`/`@Image1` preamble
automatically, the same way it already does for `clipRefs`.

**Tested and not added (the camera-move test, Nov 30).** Seedance 2 lost every test in the spike at about 3x Move's
or Reveal's cost. Veo 3.1 was no better than Kling 3 (Hero) on a first+last frame pair. A phone clip used as a
camera-motion reference leaked its content into the output (monitor text became streaks) — reference clips aren't
wired up for any tier. None of these three are in the model list; the cost and quality both lost to what's already
above. A fourth lesson is for whoever writes the frames, not a system check (below, "The morph warning, tried and
removed"): **a first+last (or middle) frame pair that shows the subject in nearly the same position morphs rather
than turns** (shot 33: both Kling 3 and Veo painted the new face over the old one onto the old pose instead of
rolling the head through it). When the action turns, rolls or moves the subject, draw the last or middle frame with
the pose actually changed — not the same pose restated in different words.
A 12-clip film should look like 3 Acting, 5 Hero and 4 Standard, about $3.67 before retakes.
Show the user the per-shot cost. Keep generated clips 2-5 s. A clip is coverage for the user's cut, not the finished shot, so don't shorten it to its length
on screen; section 12's pacing describes the finished film. But fit its length to the action at real speed: 6 s for three
steps comes out in slow motion. Inserts can be 1 s on the timeline (billed 2 s minimum).

### 6.2 Motion prompt rules

- The film's `motionStyle` (one short style line, 12 words at most) is added to EVERY clip by the app: first on Kling,
  last on Seedance. The plan must set it; the picture carries the rest of the look. The video model draws anything that isn't in the first frame in its own default, photographic style.
- **Spoken lines, said for real (Nov 30):** when a shot's `vo` has a line spoken by a character who is on screen (in
  the shot's own `chars`, not written `(off)`), the app adds it to the motion prompt itself, folded into the action
  text — `<name> says: "<line>"` — so a talking mouth moves to the real words instead of a guessed, unmatched shape.
  Mark a line `(off)` right after the speaker's name ("BEAR (off): …") when it's heard but the speaker isn't the one
  seen in this shot (a voice from off-screen, another room, a phone) — those are never added. Never hand-copy a vo
  line into the motion yourself: the app already does it at generation time, and a line it finds already quoted there
  is never added twice. The plan check warns when a line needs more time to say (about 2.5 words/second) than the
  shot's own length gives it, and says how long to make it instead.
- Anything that ENTERS the frame (a hand, an arm, a person, a prop, light) is described in full, in the film's
  style: "his pale right hand, drawn in the same style as the picture (name that style's line and shading), the
  short sleeve of his white t-shirt at the wrist". The plan check refuses an entrance with no look.
- Describe only what MOVES (plus anything that enters, above). The picture carries the scene and the look; no style or lighting words, no sound.
- Never leave the first beat to the model: say how the action starts from the first frame's pose.
- Always say what the camera does and how the clip ends. Choose it per shot — low, high, side-on, macro, a move, or
  locked — for what that shot needs; don't default every shot to "Locked off."
- Say where everything that moves ends up, and what is still in frame on the last frame.
- Time each action at real speed. A clip can run longer than its action (it's coverage for the user's cut), but say what happens
  in the spare seconds ("then he holds still"), or the model stretches the action to fill them and it plays in slow motion.
  Untested: the first film shows whether this holds.
- Positive wording only: describe what happens, not what doesn't ("the rest of the frame stays still" not
  "nothing else moves"). Never mention fixed objects that don't move in this shot.
- One subject action per clip; never combine a camera move with a complex body action.
- Speed and force words: "real-time speed", "slowly", "hard". State intensity.
- Pull-backs: "the CAMERA flies backward; he stays planted, feet fixed; he grows smaller only because the camera moves
  away", from a true close-up start frame.
- Per model:
  - Hero and Acting, start frame only: a timeline with timings ("0-1s: … 1-3s: …"), 100 words at most, camera first,
    exact end state. The timeline must not run past the clip length.
  - Acting: name the exact expression ("a small closed-mouth smile").
  - Kling 3 Pro with a last frame: describe only the middle (path, pacing, when the camera moves or holds).
  - Kling 2.5 with a last frame: 25-50 words, one action, spread over the clip.
  - Seedance (Standard, start only): subject + motion, then background, then camera. 20-50 words. State intensity.
- The avoid list reaches only Kling 3 and Kling 2.5: `prompts/video/negative.md`, or `plan.negative`, which replaces it.
- `clipSheet` (6.1): set the field, never write its reference sentence by hand — Darkroom writes the
  `@Element1`/`@Image1` preamble itself, naming each sheet it sends, the same way it already does for `clipRefs`.
  Seedance and Kling 4 have none. It made no visible difference in the test, so leave it short; leave strength at the default.

### 6.3 Camera movement inside a clip (handheld, shake)

Used sparingly, for the two or three shots that earn energy (a real film: the walk behind her head, the running
shot). Set `camLocked: false`, never write "locked off", and describe the move as rhythm and size tied to the action:
- Walking handheld: "Handheld camera following just behind her head at the same distance: it bobs gently up and down
  once per step and sways a little left and right, a soft natural rhythm, the corridor sliding past."
- Running shake: "Handheld camera running just behind him: hard, jolting shake on every footfall, quick small tilts,
  motion blur on the background, the camera never settling."
- Push-in / drift: "The camera drifts slowly forward about a step over the whole clip." Pan: direction and speed.
Seedance and Kling both take camera movement from the motion; Kling 3 (Hero) holds it best with fast action. Never
give a moving-camera shot a drawn last frame (4.3). The plan check refuses handheld/shake with camLocked on.

**The camera field (Nov 24).** Prefer `camera` on the shot over writing the move into `motion` by hand: a shot field
(`{ type, direction, distance, speed, easing, hold }`, null for a static shot), set with `set_shot`/`set_shots` like
any other field. `type` is one of `locked, push, pull, pan, tilt, truck, pedestal, orbit, crane, roll, handheld` —
geometry only, never a look, story or film word. `direction` is `left/right/up/down` where the type takes one;
`distance` is `small/medium/large` (or `distanceM`, a metres number when the set map gives a real scale); `speed` is
`slow/medium/fast`; `easing` is `linear/ease-in/ease-out/both`; `hold` holds at the end position instead of drifting
on. Darkroom renders this into the model's prompt wording itself (`cameraToPrompt`, `server/prompts/camera-wording.ts`)
and shows it on the shot card as one editable line the user can override for a one-off (the override is logged with the
clip's generation). Don't also hand-write the camera sentence in `motion` once `camera` is set — the plan check
accepts the field in place of the text. A travelling type (anything but `locked`, `push` or `pull`, which are only a
scale change) can't have a drawn last frame (4.3): the plan check refuses it, the same rule as handheld/shake above.
There is no picker UI for the move itself (deliberately out of scope, Nov 24): Claude sets type/direction/distance
through the plan, not the user through controls.

**The camera tier (Nov 25).** The paid spike ran (section 10; docs/features/4-director-camera-control.md, "Paid
spike"): MiniMax H3 Max Camera Controls is strong on push/pull/truck/orbit but badly overshoots crane up. The user's
decision: keep it as a tier (`tier: "camera"`), but it is **never auto-routed to** — nothing infers it from a shot's
camera move type, only from `tier` itself, set explicitly by a plan or by the user switching a shot's quality in
Darkroom (`shared/clips.ts` `routeOf`). On `tier: "camera"` the camera field is sent as a real value, not
`cameraToPrompt` wording, and only for a move it actually has wired: `push, pull, pan, tilt, truck, pedestal, roll`
(`orbit`, `crane` and `handheld` need real verification first — the plan check names what's missing rather than
guessing). The scene must stay still: a body action in `motion` on this tier is an error, not just the usual warning
(playbook 6.2) — H3 Max freezes everything but the camera. Suggest `tier: "camera"` only for a shot that's genuinely
a still-scene camera move of a wired kind; don't reach for it reflexively on every camera move. Every other model
still renders the field through `cameraToPrompt` as a prompt fallback, same as `camLocked`.

**Per-route camera wording (feature 6, Nov 30).** `cameraToPrompt` renders the camera field differently per model
(`cameraWordingStyle` on the model's `server/config.ts` entry): `"plain"` (every model from before this existed,
unchanged) is one sentence; `"bracket"` (**Move**, H3 Max) puts a bracket command in front of it, e.g. `"[Pan right]
the camera pans right, a medium amount, at a steady pace."`; `"timeline"` (**Reveal**, Kling 4 Reference) renders it
as one timed span, e.g. `"0-5s: the camera pans right, …"`, matching the hand-written 0-1s/1-3s convention Hero and
Acting prompts already use. **The bracket wording is unverified for Move's actual endpoint** (H3 Max's
image-to-video API, not its separate camera-controls path) — neither its API page nor its llms.txt documents
bracket tokens at all; that's Hailuo Video-01 Director's own convention. The user's call after watching the test clips
(Nov 30): keep it anyway, since the winning whip-pan and stutter-shake takes used it and it costs nothing to send as
plain text. Watch whether it visibly does anything beyond the plain wording.

**The morph warning, tried and removed (feature 6, Nov 30).** Built as a shot-card badge and plan-check warning: a
downscaled-grayscale similarity score between a shot's adjacent approved frames, flagged above 0.90 when the motion
implied a turn. It correctly scored the known bad pair (shot 33's old first frame and its approved last frame:
0.933) — but checked against the counter-example it had to pass (that shot's own later fix, a redrawn first frame
rolled further away, which should NOT trigger), it scored even MORE similar (0.954), not less. A gradient-based
(dHash) alternative and several grid sizes all ranked the two pairs the same wrong way: neither differs much in
overall brightness or texture once downscaled, only in which way a small, similarly-detailed object faces, which no
single similarity number tried here could tell apart from "this is roughly the same picture." Removed rather than
shipped with a threshold known not to work. The lesson itself stays (above, "Tested and not added"): a near-
identical first/last/middle frame pair morphs when the action implies a turn. **Later:** a vision-model check
(Gemini, which Darkroom already calls) given the two frames plus the shot's action, asked directly whether the
subject's pose clearly changes the way the action says — closer to how the user would judge it than a pixel score, and
worth trying before another geometric metric.

### 6.4 Sound and voice (feature 10, Dec 2; foley base layer, feature 12, Dec 4)

- **The Sound field** (`Film.sound`, next to the style bible in Film settings, `set_film`): how dense the sound is
  and what it's like ("Intimate, full foley. Hear everything: wood creaks under even a plush step, cloth on every
  move, the room always present."). It is direction for Claude, never pasted into a sound prompt — the sound
  model renders every word literally. `run_sound_pass` refuses to start while it's empty; every sound tool's reply
  echoes it back so it's in front of Claude when writing the next prompt.
- **The sound-pass order:** read the cut as the user left it (only the kept part of each clip) → (1) lay one room bed
  per scene (`run_sound_pass`, tied to the scene's first clip) → (2) generate that scene's dialogue, split by
  speaker (`run_sound_pass`) → (3) a video-conditioned foley base, one call per clip (`generate_foley_draft`): the
  model watches the clip itself and times its own output, so this needs no frame-spotting first — just a shot and
  an optional short material hint. Every take lands muted; pick one with the mute checkbox. → (4) spot what the
  base layer missed or got wrong: `render_frames` (up to 24fps over windows ≤2.5s for exact contact frames; a
  `zoom` rectangle for a close look at a mouth or a hand) and `check_sound` (frame thumbnails over a waveform of
  the real mix, plus a level reading per sound — as close as Claude gets to actually hearing it) → (5) targeted
  one-shots for whatever's still missing (`generate_sound_effect_draft`), placed by frame, never by
  hand-calculated time (`place_sound_at_frame`: the server measures the sound's own attack offset and ties it) →
  (6) levels: effect, room and foley all start at a sensible volume rather than full (set when they're generated),
  and music and room both duck under voice automatically at export. `run_sound_pass` only automates steps 1–2
  (deterministic, free); step 3 is its own explicit call, since it spends real money (the fal budget, not the
  ElevenLabs character plan) — never auto-run across every clip without being asked. Steps 4–5 need Claude to
  actually look (and listen-by-proxy). Claude generates and places everything without asking first; the user reviews
  afterward.
- **`generate_foley_draft`**: sends a shot's own main-track clip's **full source**, at its own speed, with no
  audio — never just its kept range — to a model that watches it and times its sound to the real motion and
  material contact. The result is then cut down to exactly the clip's own kept range before it's placed, so even
  a very short trim still gives the model enough of the action to work with. `numSamples` (1–4, default 1) asks
  for more than one take in the same call; every take lands muted on its own track — compare them, or delete the
  ones you don't want, with the mute checkbox already in Inspector's sound panel. Default model is Mirelo SFX
  2.0, which preserves speech already in the clip rather than generating new dialogue over it; `"mmaudio"` is a
  cheaper fallback with no speech protection, capped at a 30-second source. **Before this ever reaches a
  published film**, read Mirelo's actual commercial-license terms for real — fal's own model page doesn't state
  one (docs/features/12-video-foley.md §1).
- **Six effect-prompt rules** (`generate_sound_effect_draft`, kind `"effect"`):
  1. Describe what you hear, not what you see. Name the material and the contact, not a tool whose name implies a
     different sound ("light metal clatter, a small metal tool lifted off a metal tray", not "saw").
  2. One sound per prompt. Combine sounds on the timeline.
  3. Duration equals the event, not the clip.
  4. Use sound vocabulary: one-shot, impact, whoosh, close or distant, dry or roomy.
  5. Match the size on screen — but describe the **real, full-size material performed gently**, not a "tiny"
     version of it. Asking for "tiny metal tools" is what came back as a harsh clink; a real metal tool, touched
     softly, is what a small toy's prop actually sounds like.
  6. No room tone and no mood words in an effect prompt. The room comes from the bed, mood from music.
  An effect that comes back longer than the clip it's tied to is refused, unless marked `designed: true` (a sound
  meant to span clips). A room bed is the opposite: loops, up to 30s, not held to the length rule.
  A foley base's own hint (above) follows a different rule: materials only, never a motion description — the
  model already watches the clip for that.
- **Ties:** an audio item can be tied to a main-track clip at an offset (`edit_timeline`'s `tie`/`untie` ops).
  Moving, trimming, reordering or rippling that clip moves its tied sounds with it. Splitting a clip keeps the tie
  with whichever piece now contains it. Deleting a clip never deletes its sounds — they stay, untied and marked
  `orphan: true`, so the user notices. Generated lines, effects and foley takes come tied to their clip by default;
  room beds and music don't.
- **Levels:** effect, room and foley each start at a role-based default volume the moment they're generated
  (never full), so a fresh sound already sits under dialogue instead of needing to be turned down by hand. Music
  and room also duck dynamically under voice at export — a real sidechain compressor, room more lightly than
  music, since room is the one generated-sound role that's a continuous background texture playing under a whole
  scene by design, the same reason music already ducks. Effect and foley are never auto-ducked: Claude places
  those at one specific moment on purpose, and automatic ducking would fight that placement rather than help it.
- **Approve, reject, flag:** every audio item has a status — `draft`, `approved` or `rejected`. Claude can flag an
  item with a short reason ("can't tell if this sounds like the right metal") but **can never approve** — that's
  the user's alone, enforced in code, not just by convention. If Claude doubts a sound, it leaves it unapproved and
  flagged rather than silently regenerating. Rejections are recorded the same way a frame or clip rejection is,
  with the prompt and the reason.
- **Voices are the user's call, enforced in code, the same as approve:** Claude can never set a character's
  `ttsVoice` — `set_character` refuses it by name, whether it's for the lead or the rest of the cast, and it's
  never applied from a published plan either. `list_voices` still suggests options; the user sets the real voice on
  the Edit page's Voice tab. `run_sound_pass`/`generate_dialogue_draft` refuse to start on a scene with an
  unvoiced speaker, naming them, rather than guessing or skipping silently.

## 7. Changing things after approval

- **The user edits the shots on Story themselves.** If they change a shot's action, voiceover, camera, ending, story label, tier, length or setting,
  loading a plan keeps their version, and the plan check quotes it so the draft can match. Shots they add, delete or move stay that way too,
  and the draft follows them by itself: a change's `followed` says what it took. Never re-add a shot they deleted (its id is refused);
  a shot they added can't be removed by a plan (they delete it on its card); while their order stands, moves wait until they load a plan.
- **Never change the prompt of an approved frame or setting** unless the picture itself is wrong. The plan check
  blocks it unless the item has `redo: true`. A changed prompt shows the amber "prompt changed" banner on their picture.
- **Shared descriptions** (a constant used in several prompts): if one approved item uses it, keep that item's
  approved wording in its own constant (e.g. `COFFEE_IN_SETTING`) when the shared one changes.
- **Before asking for any regenerate**, say what will visibly change. Subtle changes → Update this image ($0.03) or skip.
- **When an approved picture is really the end of an action**, promote it to the shot's last frame and build the
  opening from it (`shotEnd:<id>`) rather than regenerating both.
- **How the user changes a picture themselves** (teach these labels):
  - Small tweak: "↻ Update this image", type the change, "Update". Works on approved pictures.
  - Bigger change: edit the prompt box, then "Regenerate with the new prompt" ("Undo prompt changes" reverts).
  - Same prompt, new roll: "Generate again".
  - Made elsewhere: "Copy prompt" (on the prompt box) to paste into Gemini, then drop or paste the picture onto it ("Upload" on an empty picture).

## 8. Plan file reference

The plan lives in `projects/<film>/plan.json`, built only through the **Darkroom MCP** (`mcp/server.ts`, set up in
`docs/mcp.md`; Nov 7). Claude works from Claude Desktop, not by editing code:
- `read_rules` first, then `get_film` and `view_picture` (look at every approved picture a prompt builds on, then
  `record_seen`).
- One change per call: `set_film`, `set_character`, `set_location`, `set_shot`, `set_prop`, `remove_*`. Each goes into the
  film's draft (`_work/draft.json`, started from the last published plan, and following the shots the user added, deleted
  or moved in Darkroom since) and answers at once with what the plan check says about that item. `check_draft` runs the whole check.
- `publish_plan` writes `plan.json` only with zero errors.
- No tool edits code, deletes pictures, generates or spends. Changing Darkroom itself is a separate job in Claude Code.
- Films planned before Nov 7 used `_work/make_plan.py` and `tools/plan_io.py`; those stay as history, and a film's first
  MCP draft starts from its last `plan.json`. Never hand-edit `plan.json`. Darkroom shows a new plan version as a banner
("Claude updated the plan … Load it"); it never applies on its own; frames are kept by shot id (removing an id drops that shot and its pictures).

The plan check (`server/services/planlint.js`) blocks: missing camera position/height and camera angle/tilt (only
when nothing already fixes the camera — a prompt built on a base that keeps it, `loc` on a plate, `prev`, `prevEnd`,
`shot:<id>` or `zoom`, is exempt; only a `base: "new"` prompt is asked to state them), left/right placement and size
fraction/scale object for full figures (exempt the same way, except `loc` still needs them for the character it
newly adds to an empty picture), out-of-frame statement for inserts, on/off state for
switches/lamps/displays/buttons, "Compared with …:" for edited bases, motion camera and ending; motion timelines
longer than the clip; negative wording in motion; changed prompts on approved items; approved settings or the
character sheet missing from `seen`; face close-ups with a setting attached; part-of-body shots that aren't inserts;
drawn last frames on a travelling camera; painterly styles without "full-bleed"; a character placed in a setting
from a new camera without a plate; camera plates for a setting that doesn't exist; a missing or incomplete character
sheet prompt; handheld/shake with the camera locked; frame prompts written before their
setting or base picture is approved, or before a style frame is approved (December, 3/4.6/12); and motion
written before its frame is approved. It catches omissions, not wrong facts: only looking at
the pictures catches a bed on the wrong side. When a new kind of omission causes a bad frame, add a rule there.
It also warns (never blocks, since the camera is the user's taste to set) when more than a third of a film's shots are
both eye-level and locked off, naming them, when a Hero shot reads as multi-beat contact action with no motion
reference attached, suggesting "Act it out" instead (6.1), and when a sheet or setting prompt is written before the
look or a style frame is approved — the user may still ask for these early, so this one only reminds them to reread it.

A field the plan check doesn't know is an error, because Darkroom would lose it. Every field a plan may use is listed in
`shared/plan-fields.js`: a new field goes there first, and that one list carries it through Load and the page's
autosave. The check also refuses a `format` Darkroom doesn't have, or one that differs from a film that already has
pictures.

Top level: `version`, `author`, `title`, `style`, `styleLimits` (December: what an approved style frame still can't
show, a short line the user edits on Film settings — once one is approved, every other prompt gets this
instead of the full `style` bible; see 12), `motionStyle`, `sound` (6.4, never pasted into a sound prompt), `character`,
`characterName`, `sheetPrompt`, `cast`, `locations`,
`shots`, `props`, `seen`, `note`, `shotUpdates`, `removeLocations`, `format` (`"9:16"` or `"16:9"`; applied only
while the film has no pictures, and a format the user set in the app stays theirs), and the film design fields `styleAnchors`,
`negative`, `styles`, `voices`, `design`, `models`, `matte` (the lead's, 4.7), and `plants`: `[{ what, shot, paidBy }]`, something shown
early and the later shot that pays it off. The user can also add, change and delete plants on Story; plants they changed there
stay theirs when a plan loads, and the plan check warns ("the user changed this plants in Darkroom; theirs stays"): put their list in
the plan.
(`{"settings/x.jpg": "bed against the right wall, nightstand left of the head", …}`: every approved picture you
opened and checked the prompts against).

Location fields: `id`, `name`, `desc`, `prompt`, `map` (set map), `set` (a camera plate's main setting, or another
style frame's main one for an angle of it), `anchor` (a look card, section 12),
`styleFrame` (December v2: this one is a style frame, section 12 - any number per film, each its own card), `loc`
(style frame only: an existing location's id, so its still attaches as a reference), `chars`/`noChar` (style frame
only: who it shows, like a shot's), `props` (style frame only: what it shows, like a shot's), `redo`,
`ambience`/`sceneAmbience` (6.4: the location's default room-bed description, and overrides per scene tag).
To delete settings, list their ids in `removeLocations`; the plan check refuses one a shot or plate still uses.

Shot fields:

| Field | Values | Meaning |
|---|---|---|
| `id`, `label`, `action`, `cam` | | identity and notes shown on the card |
| `loc` | location id or `null` | which setting (or plate) it's in; `null` = no setting picture |
| `base` | see 4.2 | what the first frame is drawn from |
| `prompt` | text | the first frame |
| `motion` | text | the clip |
| `tier` | `still` / `standard` / `hero` / `acting` / `camera` | how it moves (6.1); `camera` is explicit only (6.3) |
| `res` | `720p` / `1080p` | Acting shots only; 720p unless the shot matters most (6.1) |
| `dur` | seconds | clip length |
| `endFrame` | `none` / `own` / `next` | last frame (4.3); `endPrompt` for `own` |
| `insert` | bool | part of him only (4.5) |
| `noChar` | bool | nobody in the shot (4.5) |
| `locUse` | `"look"` | setting picture for look only (automatic for inserts) |
| `contRef` | `none` / `prev` / `shot:<id>` | continuity reference (4.2) |
| `props` | ids | prop sheets to attach |
| `chars` | character ids | who is in the first frame (unset = the lead; `noChar` = nobody) |
| `endChars` | character ids | who is in the last frame, when it differs (a transformation) |
| `camLocked` | bool | camera locked off (sent to Seedance) |
| `look` | text | this scene's light and color, added to its image prompt (4.6) |
| `redo` | bool | allowed to change an approved prompt (section 7) |
| `style` | name in `plan.styles` | this shot's own style, in place of the film's (4.6) |
| `matte` | `false` | skip the color swap on this shot (4.7) |
| `beat` | text | this shot's place in the story, in any words; shown on Story, where the user can change it |

Cast fields: `id`, `name`, `character`, `anchors`, `sheetPrompt`, plus design fields `voice`, `design`, `matte`. The lead's `design`
and `matte` go at the top level. `ttsVoice` (6.4: the real ElevenLabs voice id/name, set by `set_character` after
searching `list_voices` against `voice`'s casting brief, or by the user on the Edit page's Voice tab) lives on the
character, never cleared by a plan that omits it — unlike every other design field above.

A full plan's shot is the whole shot: a shot field it leaves out is cleared, unless the user changed it in Darkroom since the
last plan said it (theirs stays). Design fields always clear, except a `beat` or `res` they set on the page. `shotUpdates`
changes only what it lists. A film last loaded before Nov 12 can't tell old leftovers from their edits, so a leftover stays
through every plan until one clears it by saying so (`endChars: []`).

## 9. Working on Darkroom itself

- Paths: repo `~/Downloads/project/darkroom`, UI http://localhost:4747, film assets at
  `http://localhost:4747/projects/<film>/assets/<file>` (settings/, keyframes/, refs/).
- **Git:** a private repo, branch `main`; tag `v1-original` is Darkroom before the
  North Star work. GitHub holds code, prompts, docs and film plans. It does not hold film state, pictures, clips, logs
  or `.env`. Before any commit, check that no key is staged.
- **Where films live (Nov 18):** in the cloud, not on the Mac.
  - Each film's state (shots, prompts, frames, clips), its Edit timeline, its spend and the index of every model call
    are in Neon Postgres, branch `production` (`DATABASE_URL` in `.env`). Darkroom signs in as `darkroom_app`, which can
    read, add and update but never delete, empty, drop or change a table; `DATABASE_URL_READ` (`darkroom_read`) only
    reads. The owner's addresses live in `~/.config/darkroom/owner.env`, used only by `npm run db:migrate` and
    `npm run db:move`. Never edit the database by hand.
  - Pictures, clips and every other film file are in Cloudflare R2 by their sha256 (`blobs/sha256/<hash>`), recorded in
    the `assets` table. `projects/<film>/assets/` is a cache: a missing file is fetched back from R2 on first use. Every
    new file goes to R2 before its save returns; one that can't is retried every 5 minutes (health: `storage.waitingForR2`).
  - Every model call is logged complete: the index row in Postgres (`calls`), the request and reply in R2
    (`calls/<film>/<id>.json.gz`), pictures inside by hash. Logging can never hold up a save (its own queue and
    connection; ones that fail go to `projects/_pending-logs/` and are sent at the next start).
  - To read a film as plain JSON: `npm run films:export -- <folder outside projects/> [film]`.
- **Which database a run uses (Nov 24):** only real Darkroom in the main checkout uses production. Unit tests
  (`npm test`) each run their own in-process Postgres (PGlite), never the network; one test (`test/db-close.test.js`)
  and the role-security test (`test/roles.test.js`) still run against the Neon `dev` branch as real-Postgres checks.
  `npm run mock`, the browser tests and every worktree use the Neon `dev` branch (`DATABASE_URL_DEV`), each run in its
  own schema; a worktree stops at start unless it's in test mode, even with production's address in its `.env`.
- **Verifying a real provider key/call from test mode (Nov 25):** `DARKROOM_REAL_PROVIDER_VERIFY=1`, set alongside
  `DARKROOM_MOCK=1`, makes a provider that opts in (ElevenLabs is the first: `server/providers/elevenlabs.ts`'s own
  `FAKE` constant) place real HTTP calls and spend real money, while the database targeting above is completely
  unaffected — it only ever reads `DARKROOM_MOCK`, never this flag, so test mode still always lands on the dev
  branch. Use this to prove a key authenticates or a real call behaves, without a throwaway local patch.
- **Backups and the way back:** a snapshot of every table goes to R2 each night (`backups/db/`, 30 days; take one now:
  `npm run db:snapshot`). `npm run restore:drill` loads the latest into a scratch schema on `dev` and compares every row
  with production, exactly; run it monthly and after any storage change. `npm run backup:offsite -- <name>` still copies
  every file under `projects/` to R2 and confirms each hash. The way back to files once anything has been written to
  Postgres: `npm run films:export -- <folder>`, then `git checkout pre-cloud` and `films:import` from that folder
  (rehearsed Nov 18: identical).
- **The Mac's media cache:** when the Mac has under 15 GB free, files confirmed in R2 and unused for 7 days can go from
  the Mac. Removal is off until the user says yes (`DARKROOM_CACHE_TRIM=on` in `.env`); until then health only reports
  what it would remove (`storage.cacheTrim`).
- **Old call-log files** (`projects/<film>/logs/` and the global `logs/`, before Nov 18): once `npm run logs:import`
  has verified a file against the database byte for byte and it's 30+ days old, it can be removed (`server/services/logs-trim.ts`).
  A file nothing has imported yet is never touched, no matter its age. Off until the user says yes
  (`DARKROOM_LOGS_TRIM=on` in `.env`); until then health only reports what it would remove (`storage.logsTrim`).
- **Looking at pictures:** on the Mac, Claude opens the file in `projects/<film>/assets/` directly. Elsewhere, stage the
  file into the workspace, or open the asset URL in the browser pane. If nothing works, ask for a screenshot. Always look before writing prompts that build on a picture, and before judging a failure.
- **Server changes restart Darkroom** (anything in `server/`, and bumping BUILD in `server/config.js`). First check
  the films (`get_film`, or an export) for frames or clips with status `"working"` AND posts with status `"posting"`, and tell the user before
  restarting mid-job. Clips resume
  after a restart (`clip.pending`), but images being generated fail.
- **Changing how films are stored:** the running Darkroom restarts on the first save of a server file and re-saves
  every film in the new shape the next time it loads them, before any dry run. So first run
  `npm run backup:offsite -- <date>-<what>` and `npm run db:snapshot` and see both pass, then make the change, then run
  `npm run restore:drill` and check the films against the backup. Films move between stores only with Darkroom stopped.
  A new table or column: add a migration in `server/store/db.ts`, then `npm run db:migrate` (Darkroom refuses to start
  on production until the tables are up to date).
- **Web-only changes** (`web/`, styles) don't restart anything; tell the user to refresh.
- Run `npm test` after changes; add a test for new engine behavior.
- After changing how the page redraws, watch it for a few seconds (count redraws with a MutationObserver) and check
  the scroll stays put.
- Button labels the user sees (a test checks each one still exists in `web/js`; update this list when the UI changes):
  `Generate`, `Generate again`, `Regenerate with the new prompt`, `Undo prompt changes`, `Regenerate`, `✓ Approve`, `✕ Reject`,
  `Upload`, `Use as style reference`,
  `Earlier versions`, `Crop`, `Save crop`, `Copy prompt`, `Make a new take`, `Use this version`, `+ Add last frame`, `Paste image`, `↻ Update this image`,
  `+ Location`, `+ Character`, `Stop using a last frame`, `References`,
  `Act it out…`, `Record`, `Use phone`, `Upload video…`, `Apply trim`, `Copy link`.
  A button already showing `✓ Approved` is the same control, clicked again, to unapprove, shared by Frames,
  Locations, Characters and Animate — there is no separate "Unapprove" button anymore (Nov 25).
- Bigger UI questions or bugs go in `docs/backlog.md`.

## 10. History

One line per month; the rules above are what to follow.

- October: the playbook itself was built from the first films' failures — camera-first
  prompt order, one clip per continuous action, no drawn last frames for a travelling camera (`contRef` built
  instead), no style reference once settings exist, inserts and `loc: null` to stop reference bleed, the detail
  checklist (5.2), camera plates for the giant-legs problem, and the plan check itself all trace to here;
  `clip.pending` saved paid clips from a mid-job restart; cast support let two characters share a film; per-scene
  `look`, per-shot `style`, and the handheld/shake rules (6.3) arrived together; the color matte (4.7), character
  `design` before the sheet, and the Look+Character merge followed; the sheet narrowed to turnarounds and
  expressions only; hand/prop/line continuity (4.8) came out of a dealt-coin mistake; git version control was added
  (private repo, `v1-original` tag); and `shared/plan-fields.js` became the one list a plan can use, after a bug
  silently wiped fields it didn't know.
- November: the North Star quality bar (section 12) set the look-first, design-not-dress, pacing and depth rules; posting
  was hardened (re-encoded copies, a vertical YouTube fallback, real retries); the UI was restructured into
  Story/Characters/Locations/Frames/Animate/Export/Post with Frames and Animate sharing one bin and side panel;
  the Darkroom MCP replaced hand-edited `make_plan.py` with a checked draft/publish workflow; Darkroom moved to
  TypeScript/React (`npm run check`) and films and media moved off the Mac into Neon Postgres and Cloudflare R2 with
  nightly backups and a restore drill; Edit returned as Darkroom's own editor, replacing CapCut; and five features
  shipped: middle frames (`mid`), motion reference ("Act it out"), the geometry-only camera field, Claude-generated
  voiceover and sound effects placed as a labelled draft track, move-something-in-a-picture (Segment + Erase + Match
  light), and the data-cleanup pass (kept/cut per clip, failed-generation rows, plan versions on publish, cost per
  surviving second, automatic log trim); and, after the camera field's own paid spike, the `camera` tier (MiniMax H3
  Max Camera Controls) landed gated to explicit, manual-or-plan use only — never auto-routed by a shot's move type;
  and a stale browser tab's autosave was found able to undo a plan Load and blank prompts, because the only guard
  compared `planVersion` with both sides required truthy (missing a film's very first Load) and "the user edited this"
  was inferred by diffing the film against the last plan snapshot rather than recorded as an event — fixed with a
  general `revision` carried on every save and refused if stale, a real per-field `editedAt` event that a reverted
  value can never earn, and "Load and replace my edits" on the plan banner for when a real edit of theirs is in the
  way; `revision` first bumped on every write and immediately locked the user out of their own single tab (a clip
  finishing or a frame approving in the background bumped it too, so their very next autosave always looked stale) —
  it now bumps only on a page save, a plan Load, or "Use suggestion", the writes that actually touch the fields a
  page save carries; and, from a real camera-move test against six moves and two first+last frame pairs, two more
  explicit-only tiers landed — `move` (MiniMax H3 Max's own image-to-video endpoint, for camera-led shots where the
  character still moves) and `reveal` (Kling 4 Reference-to-Video, with `clipRefs` sending reference pictures) —
  along with per-model camera wording (plain/bracket/timeline); a pixel-similarity morph warning was built,
  calibrated against a real pair, found unable to tell a known-bad frame pair from its own fix, and removed rather
  than shipped broken; Seedance 2, Veo and a camera-motion reference clip were tried in the same test and not added
  (6.1); and a talking clip stopped generating blind to its own voiceover — a shot's spoken line is now folded into
  the motion prompt itself when its speaker is on screen and not marked `(off)`, never duplicated against a line the
  motion already quotes, with a plan check for a line too long for the clip to say at a normal pace (6.2).
- December: Claude was given read and write access to the Edit timeline itself through the MCP (`get_edit`,
  `edit_timeline`, `fit_audio`), not just the audio-draft tracks — but only on request, exactly as asked, never a
  cut decided on its own initiative (section 1). Every write is refused if the timeline changed since it was last
  read (a real revision check the Edit step never had before, the same `rev`-based guard the film document
  already used) and lands a labelled entry in a new, persisted history the user's own edits write to too, so Undo on
  the Edit page walks both in order. `render_frame`/`render_frames`/`render_clip` let Claude actually look at the
  cut before and after a change (it can only view images, not video, so `render_frames` tiles sampled frames
  labelled by timeline time); the two audio-draft tools now refuse rather than silently append when the shot
  they're asked to line up under isn't currently in the cut, and return just the placed item and its position
  instead of echoing the whole media library. `fit_audio` applies an exact fix Claude chooses — it never decides
  one itself, since Darkroom has no frame-accurate record of when a clip actually speaks a line, only the
  words-per-second feasibility estimate the plan check already used (6.2). Feature 10 (sound and voice, Dec 2)
  followed: the Sound field, location ambience with scene overrides, voices moved from the Edit timeline onto each
  character (`ttsVoice`, a real one-time migration off the old `tl.voices` map), ElevenLabs v3 bracket tags, one
  dialogue generation per scene split by speaker, a rebuilt sound-effect provider call with the six prompt rules
  (6.4), ties, free unnamed tracks with roles instead of named ones (another real one-time migration), the sound
  pass itself (`get_sound`/`run_sound_pass`/`place_sound_at_frame`), approve/reject/flag, and
  frame-interpolation (RIFE) for lines slowed past 0.9×. A spike (read-only against a real finished film) compared two fal
  lip-sync models for the stylized-toy look and recommended `fal-ai/sync-lipsync` over a generated-avatar model —
  not wired in; see `docs/backlog.md`. Separately, a diagnosis found Darkroom attaches the right pictures and then
  re-describes in words what they already settle, and its rules pushed every shot toward eye-level, locked-off
  cameras — the plan check now asks a frame prompt for only what its base picture doesn't already fix (camera
  position/angle skipped for `loc`, `prev`, `prevEnd`, `shot:<id>`, `zoom`; placement and size kept only where
  `loc` adds a character to an empty picture), its camera-wording examples lead with non-level options, and it
  warns (never blocks) when more than a third of a film's shots are eye-level and locked off; "Act it out"
  (feature 5, never yet used) became the first choice for multi-beat contact action in 6.1 and the prompt guide,
  with Hero the fallback and a new warning on a Hero shot with no reference. A style frame (feature "style frame",
  December) followed: one approved picture carries the whole film's look (4.6/12), `clipSheet` sends a shot's own
  character/prop sheets as identity references on Hero or Acting clips (6.1/6.2); and Reject, everywhere it
  appears (Frames, Locations, Characters, Animate), now opens a dialog that requires a typed reason before
  anything is marked rejected — Cancel and Esc reject nothing — in place of the click-only reason chips the user kept
  skipping (only 6 rejections in the whole database ever got one). Separately, 0 of 279 frame generations ever
  carried a style picture — the look went only as the style bible's ~3,500 characters, pasted on every frame, and
  templates restated the whole scene under the base image they were attached to. Pictures now carry the look and
  the scene; words carry only placement and change. A new **style frame** (one location flagged `styleFrame: true`,
  on its own step before Characters, section 3/4.6/12) is approved before any frame prompt exists and attaches to
  every sheet, setting and frame as a rendering reference; once it's approved, every other prompt's style text
  shrinks from the full bible to `styleLimits`, a short line of what the picture still can't show. And prompts
  stopped re-describing a picture already attached to them (a target frame, a motion, a frame description):
  `prompts/guide.md` and the known-failure list now say to name pictures by number, never restate what they
  already show. A new `clipSheet` field (feature 7) sends a shot's own character/prop sheets as an identity
  reference on Hero (Kling 3 Pro's own `elements` parameter, no extra cost) and, on Acting (Kling 4, which has no
  such parameter), reroutes the clip to Reveal instead at the exact same price — before this, only the explicit,
  Reveal-only `clipRefs` sent any reference at all, and 184 of 201 clips went to the video model with just the
  first frame, so a turn or entrance had nothing to go on but a guess (a real shot: a character's face
  morphed on a head roll). The plan check warns, never blocks, when a shot's own words turn/roll/spin,
  enter/reappear, or close a face in on the camera with no `clipSheet` set.

  Feature 13 (edit automation, Dec 4-5) began with `analyze_clip` (free, local, ffmpeg-only per-frame motion
  analysis) and `suggest_cuts` (turns it into a labelled, undoable `edit_timeline` batch, previewing by default) —
  then, checked against the user's own real cuts in both finished films (61 clips, `docs/features/
  13-ground-truth-comparison.json`), found the settle-point signal only reliably predicts a genuine dead tail: most
  of their real tail trims are a pacing cut before motion actually stops, a cut dodging a later motion event, or a
  deliberate short punch-in, none of which a motion-magnitude threshold can see. Narrowed the claim rather than
  chase a better threshold — both tools, their descriptions and this entry now say plainly what they don't
  predict. Separately, every generated clip turned out to be native 24fps, never the engine's own fixed 30fps
  render-output grid (`FPS`, `shared/edit.ts`) — so a frame-unit conversion across `edit_timeline`, `get_edit`,
  `render_frame`/`render_frames`/`render_clip`/`check_sound`, `fit_audio` and `place_sound_at_frame` has to carry
  two separate frame grids, never one. Built in sequence: the engine first learned to snap a cut to a clip's own
  exact source frame (no API change yet); a regression baseline was rendered from both real films' ground truth
  against the real pipeline; every tool's argument boundary converted to integer frames in one commit, confirmed
  byte-identical against the baseline; then, so the two grids could never be confused for each other, every frame
  field was renamed by grid (`srcFrame`/`srcFrames` for a clip's own real fps, `tlFrame`/`tlFrames` for the fixed
  30fps render grid) and `edit_timeline`'s ops schema rebuilt as a Zod discriminated union, each op `.strict()`
  with only the fields it actually uses — sending the wrong grid's field for an op is now a schema-level
  "unrecognized key" refusal, not a value mistake to catch downstream. `get_edit`'s view and every reason string
  say "src fN" or "tl fN" explicitly, never a bare frame number. Look effects, keyframes, layers, a clip log and
  retakes are still ahead.

- December v2 (Dec 6): the style frame moved from its own step before Characters to its own step after Locations
  (position 4; sections 3/4.6/12), because the original placement meant it was always written from the style
  bible's words alone - no character sheet or location still existed yet to attach, the exact "attaches the right
  pictures and then re-describes them in words" failure mode feature "style frame" itself was built to fix in every
  *other* prompt a few sessions earlier (above). Moving it after Characters and Locations lets it attach the real
  lead sheet, the real key location's still and any props (`shared/types.ts` `Location.loc`/`chars`/`noChar`/
  `props`, `server/prompts/compose.ts refPlan`) the same way a real frame does. At most one per film (`checkStyleFrame`,
  `structure.ts`) was dropped: any number are allowed, grouped and given angles exactly like locations
  (`groupRoot`/`groupItems`, `shared/frames.ts`), so a film mixing media (a claymation main style, a live-action
  insert) gets one card per style, each named `"Style Frame: <what it is>"`. Approving the first one still sets
  `Film.styleRef` automatically, once - unchanged, confirmed with the user rather than guessed, since several style
  frames approved out of order would otherwise race for it. `get_film` now returns `styleFrames` as its own list,
  separate from `locations`.

## 11. Pictures made in the Gemini app (the user's default for pictures)

- Copy prompt on any card copies the exact prompt Generate would send (style bible and frame format included) and
  shows only what to attach: "Attach nothing" or the pictures in order (Nov 1: the user knows the rest; they use a new
  chat each time and upload the result to the card). Never hand them prompts that skip any of that; if you paste a prompt in chat, end it with the format line.
- Uploads are measured; a card warns when the shape doesn't match the film. Check that warning before writing
  anything built on an uploaded picture.
- Plans never overwrite their in-app edits: the plan check quotes their text; copy it into the draft.
- Internal terms (camera plate, words only, playbook, Darkroom, Claude, set map) never go in a prompt.
- Rename and delete (Nov 1): every setting and frame card has a hover pencil on its name and an ✕ in its corner (empty
  cards go at once, filled ones ask first). Deleted ids are kept in project.removed and plans never bring them back (the
  draft drops them by itself); a name they changed in the app survives later plans.
- Reorder and add (Nov 1): a grip bar on top of every setting and frame card (drag a setting = rearrange the settings list only; it
  never moves frames, Nov 5), and a + on a setting's right edge that adds a setting plus a frame using it. Plans keep their order and their added
  frames (planSnapshot.order); the draft takes their added frames, with their fields, and their order by itself.
- Changing an existing picture (Nov 5): one or two plain sentences saying what changes and that the rest stays exactly the same. Type it in Small fix, then Apply fix,
  or Copy for Gemini, which copies it with the card's current picture to attach. Never a card prompt: Copy prompt adds the style bible, which asks for things like a dark foreground and fights the
  fix. Card prompts are for new pictures; the exception is `touchUp: true`, for any frame or setting that only edits an existing picture: Copy prompt gives just its short instruction and the picture. Remove crops from a card's references once its picture is done, or they go out with its shots.
- Crop (Nov 1): every picture card has Crop: a box locked to the film's frame shape; Save crop keeps the old picture in
  Earlier versions. Use it for grid panels and for junk at a Gemini picture's edge, instead of asking Gemini to fix it.
- Move something in a picture (Nov 24): "Move something in this picture" on a shot's frame, its last or middle frames,
  or a setting's still (never a character or prop sheet) click the thing itself, drag it to a new spot, a corner handle
  scales it. Darkroom finds it (SAM 3), fills the hole it leaves (Bria Eraser) and pastes it back at the new spot — the
  rest of the picture is checked pixel for pixel to be exactly what it was. Match light (on by default) blends the seam
  with one more model call; turn it off to save that cost. A moved picture waits for review like any other change, and
  Earlier versions has the one before it. It costs about $0.045-0.08, well under a regenerate.
- New camera angles on a set (Nov 1, works on Gemini's default model): Gemini can't move the camera on a single attached
  picture; it hands the same view back. What works: attach the main setting picture and ask for ONE 3x3 grid of nine
  numbered angles of that same place (list the nine cameras, one line each). Then cut the wanted panel out of the grid
  yourself (Gemini's "isolate panel N" redraws it wrongly) and give Gemini only that crop with: "Redraw this picture at
  full resolution; keep the camera, framing, objects and colors exactly; remove the number label; extend it upward and
  downward into a 9:16 vertical frame." One grid can cover several plates.
  Each panel you keep gets its own card, with the crop as its only attachment. Never ask Gemini to read one panel out of a grid.


## 12. The quality bar: North Star (Nov 2)

The user's reference for every project film from now on is a chosen visual reference (18 shots, ~28 s). The full
teardown is at https://claude.ai/artifact/Pb2cwaGtLCcabLpu5q4ddS and the build plan in `docs/north-star-brief.md`. These
rules come from it. Until Darkroom enforces them, Claude applies them by hand.

- **Set the look first, with the style bible, and judge it on the first real pictures.** Write the style bible and the clip
  look line first; the first key location and the lead's sheet, made from those words, are the look test. If the look is
  wrong there, change the words and redo only those. Look cards (`anchor: true`) are kept only for the user's own reference
  pictures, pasted in with no prompt: that mechanism stayed closed after a real case where a separate look picture of the
  throne room was the throne room location made twice and never attached to anything downstream, so every sheet was still
  made blind and the user called the whole picture pointless.
  The **style frame** (December, moved after Locations in v2) is a different mechanism, built to fix the actual
  problem that look picture didn't: Darkroom was re-describing the look in ~3,500 words of text pasted onto
  every frame prompt instead of showing it. One or more pictures — the lead (or whichever characters/props it
  needs) in the key location, at a real story moment, under the main light, with that character's sheet, that
  location's still and any props attached as real pictures (not redescribed), under a prompt that only states the
  staging — are approved before any frame prompt exists, then the first one attached to every sheet, setting and
  frame as a rendering reference (match its drawing style, textures, materials, light and color grading; never its
  subject, layout or composition). Once it's approved, every other prompt's style text shrinks to `styleLimits` —
  a short line of what the picture still can't show — instead of the full bible. It's a location with
  `styleFrame: true` (section 4.6), on its own step after Locations - any number per film, each its own card.
- **Design characters, don't dress them.** Before the sheet prompt, write a `design` on each character: `silhouette`, `color`
  (a hex no one else uses), `asymmetry`, `mark` (a costume mark with a story), `contrast` (tough against soft), `prop`. If one
  doesn't apply, say so: `"none, it has no face"`. Extras (`role: "extra"`) need only `silhouette` and `prop`. The user reads the
  design on the Characters step and decides: taste is theirs, and the plan check only catches what's missing. If a character
  really doesn't stand out or fit what they want, say so in one sentence in `design.flag`. It shows in amber and blocks
  nothing. Use it rarely: never on every character, and no automatic judge of style goes in the app. The sheet shows who someone is: 4 turnaround
  views, 6 expressions and one black-fill silhouette, nothing else. No height chart: reference pictures carry identity, never
  size (section 2), and a chart on one film's sheet seems to have made Gemini read a character as 188 cm. Hands, cards and props stay off it: a sheet goes out with every frame, so whatever is on it
  can land in a shot, and one wrong detail means remaking the sheet. Props get their own sheet, only if a shot needs one; hands are
  written into the frames that show them. It must match the film's rendering in the style bible. Was: the cast. Never ask for
  "understated faces": expression lives in exaggerated brows and lids. Extras get one silhouette and one prop each.
- **Pacing,** for reference: these describe the finished cut, which is the user's, and are never enforced on clips: 20-35 s, a median
  shot of about 1.5-2 s, at most 3 holds over 3 s placed right before a change. Withhold the lead's face for the first 2+ shots.
  Mirror the first and last shots when the story allows.
- **Depth in every frame:** state a foreground layer (pole, a head, a shoulder), the sharp subject and the soft hazy
  background in the frame prompt.
- **Energy comes from the edit, not the camera,** and the edit is the user's. Give them clean clips to cut; never plan the edit.
  Choose each shot's camera for what it needs — low, high, side-on, macro, a move, or locked — rather than defaulting
  every shot to eye level, locked off.
- **Story:** tell it in pictures. Beats: hook ~9%, setup with a visual plant ~16%, calm ~30%, turn ~17%, resolution
  with a gift object ~17%, bookend ~8%. Every plant has a payoff shot (`plants` in the plan). Give every shot a short story
  label (`beat`), in any words; Story shows them so the user can read the story's shape. VO only says what pictures can't.
- **QA before the user pays:** setting (haze, one warm key, teal shadows, foreground layer), sheet (black-fill silhouette
  reads, signature color unique, face readable at 1/10 frame), frame (3 depth layers, light matches setting, signature
  traits visible), clip (no face morph, last frame keeps the painted style).

### Example look: North Star

One look, not a house style. Use it only if the user confirms it for this film; every film picks its own (section 3).

stylized 3D forms with hand-painted textures, soft multi-tone shading,
  one low warm key (#fcdeb8) through windows as hazy god rays, teal-grey shadows (#5b7473) falling to warm near-black
  (#1e1614), haze on every wide, depth of field with a dark out-of-focus foreground. Only the lead wears a saturated cool
  color. 2D effects (impact frames, glitch, flame shapes) only at the climax.
