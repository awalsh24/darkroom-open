# North Star brief: getting Darkroom to top-tier animated-anthology level

Written Nov 3, 2026 from a session that read the reference short's teardown, opened the repo, looked at another real film's sheets and
frames, and ran a test load of the next film through the plan loader and plan check. Read this, then CLAUDE.md,
docs/claude-playbook.md (all of it, section 12 especially), prompts/guide.md and docs/backlog.md before changing code.

## The goal

This project posts 20-35 second AI-animated films. The bar is a short that could sit beside a top-tier animated anthology series or
a stylized animated feature: designed characters, a story told in pictures with a setup that pays off, tight cutting, and energy
built in the edit. Every change to Darkroom is judged by one question: does it get the next film closer to that bar,
at a low cost per film (clips for a 30 s film around $4-5 including retakes)?

## The reference short (by an outside studio)

Full teardown (shot list with timings, sampled palette, character spec, pacing, gap analysis):
https://claude.ai/artifact/Pb2cwaGtLCcabLpu5q4ddS. Its rules are in the playbook, section 12. The short version:

- 18 shots in about 28 s. Median shot 1.5 s (range 0.7-3.1 s). Cuts get faster as the film goes.
- Told entirely in pictures. One visual plant (an assassin on screen for 1.5 s, nothing pointing at her) pays off
  later (her stripes on the downed body). The title arrives as an object (a coin). First and last shots mirror.
- About 30% of the runtime is calm right before the violence, so 4 s of action hits hard.
- Look: stylized 3D forms with hand-painted textures, soft multi-tone shading, one warm key light raking through
  windows as hazy god rays, teal-grey shadows to warm near-black (never pure black), depth of field with a dark
  out-of-focus foreground, a sharp subject and a soft hazy background. Only the lead wears a saturated cool color.
- The hero is designed, not dressed: an inverted-triangle silhouette that reads as a black shape, one signature
  color, one asymmetry (robot arm), one costume-story mark (dried blood), tough against soft (blood and a robot arm
  against freckles and sleepy eyes). Expression lives in exaggerated brows and lids.
- Locked cameras almost everywhere. The speed comes from the edit: 1-2-frame flash frames, glitch, impact frames,
  one slow-motion shot.

## Where our films fall short (seen in projects/the-shroud)

- Leads in realistic greys and browns that disappear into grey sets; the lead sheet reads as a stock teen.
- STYLE text asks for flat 2D cel, "natural proportions, understated faces": flat, sullen, nothing to light.
- Frames have one depth plane; that film's frames are busy overhead views with no foreground layer.
- Median shot about 3 s, films about 78 s. The VO explains what the pictures should show.
- That film's prompt asked for flat black with no shading and no highlights; the sheet came back charcoal grey
  with folds, shading and an outline. Prompts alone can't get pure black.

## The next film (story locked, characters and shots still to design)

Working title open. Two buds who've been on a space station a long time play cards in a warm, bright, lived-in rec
room with a huge window behind them. They trash-talk (off-screen VO chatter, two voices, no lip sync). The bet: the
loser takes the next spacewalk. One of them has never won; tonight he finally lays down the ace of spades.

- Plant: during the game, two tiny lights in the window behind them read as stars. They blink.
- Turn: mid-laugh, the chatter stops dead. The window is solid black. Two eyes open huge against the glass: the
  "stars" were its eyes. The creature is a serpentine, eel-like thing darker than dark, all black, no mouth; its only
  feature is two glowing eyes (inspired by the idea of a chosen visual reference, not its look).
- Hit (about 3 s, built in the edit): it lunges; the world flips to a hyper-color 2D impact burst (radial speed
  lines, RGB split, posterized shapes) where the creature reads as a pure black eel silhouette and the men as white
  cut-out shapes grabbing each other's hands; cracks spread across the glass; cards are sucked out.
- Bookend: silence. The same outside shot that opened the film: the station turning. The ace tumbles past the
  camera, the shot pulls back, and the black is coiled around the station, turning it. They lost; it collected.

Open decisions (ask the user, don't guess): burst palette and eye color (options: ice-blue eyes into a magenta/orange
burst; violet into violet/magenta/cyan; pale green into green/magenta/yellow), burst length (about 1 s or about 2 s),
9:16 or 16:9, the two men's names and designs.

## Working rules for this work

- One item at a time, in the order below. Plan mode first: show the plan, wait for the user's OK, then edit.
- Fix root causes. No band-aids, no tolerance hacks.
- Ask before assuming when a choice shapes the result: short questions with 2-3 concrete options.
- After each item: npm test, check the app at localhost:4747, update the playbook (rule + one History line) and
  backlog, commit with a clear message.
- Before touching server/: check project.json files for frames or clips with status "working" (edits restart it).
- Cleanup deletes nothing without the user's OK on the list. Moving to projects/_to_delete or a branch is fine.

## The work, in order

### 0. Put the original on GitHub (before any change)
- git init; check .gitignore covers .env, node_modules, projects/*/assets/, projects/*/exports/, projects/*/logs/,
  .phone-key, ideas.json, ready-to-post/. Also add: logs/ (top-level API logs, about 1 MB of Buffer responses),
  projects/_to_delete/, _tmp_review/, tools/__pycache__/, *.draft.json.
- Check nothing secret is staged (grep the staged files for keys; .env must not be in it).
- First commit = the code exactly as it is today. Create a private GitHub repo (gh repo create darkroom --private)
  and push. Tag it v1-original.

### 1. Cleanup audit (list first, delete after the user approves)
Find and list, with a one-line reason each: dead code and unused exports, leftovers of the 2D cel look baked into
shared templates, stale docs (retrospective, issue-audit vs backlog: what's still true), legacy paths
(config.js legacyPlan), prompts nobody uses, projects/_to_delete/, the empty _tmp_review/ folder, test files in
ready-to-post/. The playbook is 600 lines: propose what to tighten without losing any rule that came from a real
failure (its History says why each rule exists). Keep prompts/guide.md and the playbook consistent with each other.

### 2. The plan loader keeps every field a film needs
server/services/plans.js: SHOT_PLAN_FIELDS (line ~132) is a whitelist and applyPlan ignores unknown top-level
fields. A test load dropped 24 fields silently: top-level format, styleAnchors, negative, styles, voices, design;
per shot beat, fg, plants, mirrors, hold, fx, trimIn, style; per cast member voice, design, matte. The format came
out 16:9 though the plan said 9:16. Make the loader carry the new fields (as each later item defines them), and
make the plan check flag any field it doesn't know instead of dropping it silently. Done when: a plan with every
new field loads and round-trips, with a test.

### 3. Take the 2D-cel look out of shared templates
- prompts/video/negative.md is sent to every Kling clip and bans "3D render, CGI, blur": it pushes Kling away from
  the painted-3D look and from depth of field. Make the negative per film (plan.negative), with a neutral default.
- prompts/image/edit.md (Small fix) says keep the "linework and halftone style"; compose.js's styleRef role says
  "halftone texture". Make both film-neutral ("the drawing style, textures and color grading").
Done when: no shared template names a specific look.
Wider scope (the user, Nov 3), built only after item 3a: each model gets a prompt built for it (compose.js composeMotion), a
short style anchor replaces the 58-word motionStyle block, length rules per model, and the plan check enforces them,
including the 2D-cel wording left in its "enters the frame" check and message. Exact rules come from the test.

### 3a. Motion prompt test (done Nov 4; results below)
Prove the rules once so they don't change film to film. Nothing in item 3 is edited until this has run, and item 4 waits
for it. One painted-3D test frame made in the Gemini app, a 3 s clip, the same action on every run:

| # | Model | Prompt | Settings |
|---|---|---|---|
| 1 | Kling 3 Pro | today's long prompt + style block | today's avoid list |
| 2 | Kling 3 Pro | short prompt | new avoid list, strength (cfg_scale) 0.5 |
| 3 | Kling 3 Pro | short prompt | new avoid list, strength 0.7 |
| 4 | Kling 3 Pro | short prompt | fal's default avoid list |
| 5 | Kling 4, 720p | short prompt | none available |
| 6 | Kling 4, 1080p | short prompt | none available |
| 7 | Seedance Fast | today's long prompt + style block | none available |
| 8 | Seedance Fast | short prompt | none available |

The user judges each on: the look holds, faces and hands hold, the action reads, the camera obeys. The test settles prompt
length, the avoid list, the strength setting and the Hero model. Kling 4 must look clearly better to justify about
$0.13-$0.37 more per 3 s clip, because that adds up across a film. Prices at Nov 3: confirm on fal before running.

What led here (Nov 3):
- Logs, that film (35 clips): all 15 Seedance clips had no avoid list, because Seedance has none. "3D render, CGI, blur"
  went to all 20 Kling clips.
- Seedance prompts ran a median 130 words against our guide's 20-50; Kling 3 ran 135 words and 7 sentences. The 58-word
  motionStyle is about 45% of a median Seedance prompt. cfg_scale was never set (default 0.5).
- Kling 4 on fal lists no negative prompt or cfg_scale, so the look must hold through the prompt and the picture. It has a
  3-30 s range, up to 8 in-between keyframes and multi-shot prompts. One guide says its audio can't be turned off.
- Agreed across sources: the picture carries the look and the prompt drives motion; each sentence does one job (fal's
  guide suggests 2-5 sentences); describe light and surfaces rather than "cinematic"; describe what you want, not what you
  don't; fit each beat to its time. Not confirmed: Kling's official guide wasn't reachable, and the claim that it warns
  avoid lists can increase errors is second-hand. A suggested 0.7-0.9 strength for stylized work is one third party's.
- Seedance 2.5 costs about $0.47/s at 720p, too much for a $4-5 film. Kling 3's `elements` double its price to $0.224/s.
- Sources: fal.ai/models/fal-ai/kling-video/v3/pro/image-to-video/api, fal.ai/learn/tools/how-to-use-kling-3-0-pro,
  fal.ai/models/kling/v4/image-to-video/llms.txt, fal.ai/models/fal-ai/bytedance/seedance/v1/pro/fast/image-to-video/api,
  fal.ai/models/bytedance/seedance-2.5/us/reference-to-video, kling.ai/blog/ai-image-to-video-workflow-guide,
  runware.ai/docs/models/klingai-video-4-0/guides/prompting, runware.ai/docs/models/klingai-video-4-0/guides/keyframes.

Results (Nov 4, judged blind by the user, one take per setup, $3.14 in all; specs in motion-tests/, run with
tools/compare-motion.mjs). The planned runs with today's prompts were dropped: every run used a prompt written for its model.
- Round 1, per-model prompts: Kling 4 at 1080p was best (natural closed-mouth smile) and Kling 4 at 720p second. All three
  Kling 3 Pro clips looked the same, with fine motion but a huge unnatural grin. Seedance Fast was clearly worst: the
  cards moved against physics, and the face changed.
- Round 2, one identical timed prompt asking for "a small closed-mouth smile": motion looked the same on both models.
  Kling 3 still gave a big grin; Kling 4 at 720p gave a subtle smile with a small nod, and the user chose it.
- What this supports: Kling 4's edge is faces and acting, and it came from the model, not the prompt. The avoid list and
  strength setting made no visible difference on Kling 3, so they aren't worth tuning. The timed prompt gave good motion
  on both Klings. Seedance needs keeping away from hands on objects. Both Kling 4 clips at 3 s cost more ($0.47-$0.71
  against $0.34) and come back with an audio track to mute.
- Watch: both round 2 clips felt slow-motion at 3 s, so timed beats may be stretched to fill the clip. Item 3 and item 8
  must handle this (tighter beats, trimIn).
- Limit: one take per setup. Kling 4 picked three of three against Kling 3's four big grins, a consistent pattern but not proof.
- Budget check, 12 clips at 3 s: 3 acting shots on Kling 4 720p, 5 contact shots on Kling 3 Pro, 4 simple shots on
  Seedance is about $3.67, leaving about $1 for retakes. Kling 4 on all 12 would be about $5.65 before retakes.

### 3b. Keep films, models and the engine separate (done Nov 4)
The rule is at the top of the playbook. New films start blank, each model carries its own rules, plan.models routes tiers per
film, and test/layers.test.js blocks look words in shared code. Apply it to every item below: nothing here is a house
style. Details like the burst, the void matte and the Item 11 pacing numbers are one film's choices or overridable defaults,
never fixed rules in the engine.

### 4. Per-shot style override
compose.js styleLine appends the style bible to every image prompt with "follow exactly"; shot.look only adds on
top. The burst frames need a different style entirely. Add plan.styles ({ burst: "..." }) and shot.style: "burst",
which replaces the bible for that frame (and its motionStyle line, if the shot moves). Done when: Copy prompt for a
burst shot shows the burst style and not the main bible.

### 5. True black: the void matte (built Nov 4)
Built as a general color matte (playbook 4.7), proven on made-up files with real ffmpeg. The user chose to prove it on the film
rather than a separate look test: the first real character frame and clip are the live check.
Image and video models won't hold pure black. Proposal: the creature is drawn in flat chroma green (#00ff00 or a
key color the look test proves), and Darkroom replaces that color with #000000 on approved pictures and on finished
clips (ffmpeg colorkey/chromakey before Edit), per character: cast[].matte = { key, fill, similarity }. The burst
frames draw it black directly. Plus a measured QA check: frames that show the creature must contain true black where
it is. Prove it with a look test (one sheet, one window frame, one 2 s clip) before building the full path. Ask
the user before building if the look test is unclear.

### 10. Character design standard in the plan check
Changed Nov 5: the sheet is only turnarounds, expressions and a silhouette. Hands, props and the height lineup came off it (playbook section 12).
server/services/planlint.js only checks the sheet prompt for front, profile, back and a face close-up. Per section 12:
require a design block per character (silhouette shape, signature color as hex used by no one else, one asymmetry,
one costume-story mark, one tough/soft contrast, signature prop) before the sheet prompt passes, and require the sheet
to show 4 turnaround views, 6 expressions, hands (and any mechanical part), the prop, a black-fill silhouette and a
scale lineup with the cast. A creature gets the same standard where it applies.

### 11. Story and pacing in the plan check (done Nov 4, small version)
Kept: story labels (`beat`, any words) and `plants` at film level, both on the Walkthrough. Dropped as checks, because they describe
the finished cut or a matter of taste: film length, median shot, holds, foreground share, mirrors. The text below is the original.
Note (Nov 4, from the user): a generated clip is coverage, not the finished shot. A 4 s clip cut to 0.5 s gives them many chances to
find the moment, which beats regenerating a 0.5 s clip that misses, so extra length isn't waste and cutting a third isn't a
problem to fix. So: never push generated clips down to their on-screen length. The film length and median-shot targets below
describe the finished cut and must not be enforced on `dur`. A clip's length must still fit its action at real speed: 6 s for
three steps comes out in slow motion. Nothing here may decide the edit. These numbers are defaults a film can change.
Per section 12: every shot has a beat (hook, setup, calm, turn, resolution, bookend); plants: [{ shot, paidBy }] with
every plant paid by a later shot; film 20-35 s; median shot 2 s or less; at most 3 holds over 3 s (hold: true); a
foreground layer (fg) on at least 60% of shots; mirrors: <shot id> for bookends. Show beats and plants in the
Walkthrough.

### 12. Style anchors (the look test step) (done Nov 4, changed)
Built as a Look step before Character: style bible plus look cards made from words alone. Nothing is attached, because attached
pictures pull their people and places into the result. The text below is the original. Next: load the film.
Today one styleRef goes to every picture, frames included, which the playbook forbids after settings. Add a look test
before settings: 3 anchor stills of our own (a 3-layer wide, a medium character shot, a face close-up; never the
reference's frames), attached as look-only to setting and character-sheet prompts, never to frames. The Copy prompt
kit lists them. Also: the plan check's camera-position rule rejects "200 m" (it only accepts cm or meters spelled
out); space exteriors need "m" and "km".

### On hold: Edit (Nov 4)
The user cuts heavily in CapCut (a 70 s export became about 45 s) and makes voiceover and captions there, for $20 a month. Video
quality is the main lever and editing is a nice-to-have, so these wait until quality is where they want it. The goal is still one
place from idea to finished film. When Edit returns:
- The final cut is human. AI makes no edit decisions: no plan places effects or picks cuts, so the planned-fx and trimIn parts of
  item 8 are out. Effects are hand tools only.
- It has to match what CapCut gives them: a consistent editor, AI voiceover, and drag and drop captions.
- Item 9's auto-placement, if built, is only a starting point they move.
- Open notes for then: a clip on a timeline keeps its old file after a redo or a new take; clips felt slow-motion at 3 s in the test.

#### 6. Edit step: effects
shared/edit.js items have constant speed, opacity, fades and a static scale/position. The climax needs: strobe and
flash frames, RGB split, shake, zoom punch (scale over time), and a color flip/invert. Add an fx list per item,
drawn in the preview (web/js/editor/preview.js) and rendered by the export (server/services/editor.js
buildRenderArgs) so preview and export match. Tests in test/edit.test.js.

#### 7. Frame-accurate short items
shared/edit.js MIN_LEN = 0.1 s (3 frames). Impact frames are 1-2 frames: make the minimum one frame (1/30 s) and
keep the frame-grid placement exact.

#### 8. The plan reaches the timeline
editor.js buildDefault places each clip from second 0 for its planned length. A 1.5 s shot cut from a clip billed at
2-3 s needs shot.trimIn (where the used part starts). Planned fx should land on the item. Note the billing floors:
Seedance bills 2 s minimum, Kling 3 Pro 3 s (shared/clips.js billFor), so trimIn is how short shots get their action.

#### 9. Voiceover chatter
shot.vo is one free-text string with no speaker; Edit makes one line at a time with a voice picked by hand. Make vo
a list of lines ({ who, line, at }), give each character a voice (cast[].voice, the lead too), and add one button that
makes every line (ElevenLabs v3 on fal, tags like [laughs] allowed) and places it at its shot on the Voiceover track.
Show who speaks in the Walkthrough (web/js/steps/beats.js renders vo as plain text today).

### Small fixes along the way
- Playbook section 9 says the shell can't show images. Claude can look by staging a file into its workspace (or by
  reading it directly when running on the Mac). Update it.
- Playbook section 9 gives the repo path as ~/mnt/darkroom; it's ~/Downloads/project/darkroom.

### Then: load the film
Stage 1 plan for the space station film in projects/<film>/_work/make_plan.py through tools/plan_io.py, after the
open decisions above are answered and the look test passes.
