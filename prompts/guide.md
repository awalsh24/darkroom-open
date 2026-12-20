# Darkroom prompting guide

Rules for Claude when writing prompts for a plan.
When a prompt fails, add the lesson to "Known failures" so it never fails the same way twice.

The app adds three things to every image prompt itself, so prompts must not: the reference-image roles
(in the order attached), the full style bible, and the frame format line (9:16 vertical for new films). For video it adds the
film's style line, its avoid list where the model takes one, and the clip length.

## Image prompts (key frames and settings)

Write one dense paragraph of 130 to 200 words. Full sentences, not keyword lists. Setting prompts are the exception:
short plain sentences (playbook, History Oct 31).
Image models follow described scenes far better than tag soup.

Always cover these, in this order:

1. Shot. Shot size, lens feel and angle. Examples: "extreme wide shot, 24mm, low angle from the waterline", "tight close-up, 85mm, eye level".
2. Subject. Who is in frame, where in the frame and how big (fraction of frame height plus a known-size object beside them). When something is already attached as a picture (a character sheet, a continuity reference, the base image itself), name it by its picture - "the rabbit from picture 2" - and state only its position, state and what changed; never re-describe what the picture already shows. In wide shots keep a new subject to one clause so the environment stays the subject.
3. Pose at one frozen instant. A key frame is the FIRST frame of the clip. Describe the starting pose only, never the motion that follows. Name the position of hands, feet, head and gaze.
4. Setting. Concrete materials and objects: "curved white concrete terraces cantilevered over a sandstone cliff", not "a nice house".
5. Light. Source, direction, color and hardness: "hard orange backlight from the eclipse ring low on the horizon, figure fully silhouetted, rim light on the shoulders".
6. Palette. 3 to 5 named colors for this frame.
7. Style. Do NOT restate the style bible; the app appends it (or, once the film has an approved style frame, only the short line of what a picture can't show on its own) to every prompt. Only add style notes specific to this frame (for example "the corona is drawn as jagged ink flares").
8. Composition. Where the subject sits in the frame (thirds, centered, small in the lower third), what fills the negative space, and the depth layers (foreground, midground, background).
9. Exclusions. End with what must not appear: text, captions, watermarks, panel borders, extra people, extra limbs, modern logos.

Reference images: never mention them. The app attaches them and adds one opening line naming each image's role, in the order attached, so the prompt and the attachments always match.

Settings (location plates) have no people unless the shot needs a figure for scale. Describe the place as the establishing shot of that location.

## Motion prompts (video)

The key frame already shows the scene. A motion prompt describes only what MOVES. Describing the scene again
makes the video model redraw it, and that is where suns melt and furniture drifts.

The app adds the film's short style line and picks the model from the shot's tier, so write the prompt for that model
(tested blind Nov 4, docs/north-star-brief.md item 3a):

- Hero and Acting (Kling 3 Pro, Kling 4): timed beats, 100 words at most. Say what the camera does, how the action starts
  from the key frame's pose, then each beat with its timing ("0-1 s: ... 1-2 s: ..."), with speed and force words, and end
  on an exact end state. Fit each action to its slot. The app puts the style line first.
- Acting: name the exact expression ("a small closed-mouth smile"). Kling 4 acts what it's told; Kling 3 gave a big grin
  even when asked for a small one.
- A last frame on Kling: the two pictures fix both ends, so describe the middle: the path, the pacing, and when the camera
  moves or holds.
- Kling 2.5 with a last frame (Standard + last frame): it always runs 5 s. Only for moves that fill those seconds. For a short move use Hero with a last frame at 3 s,
  and spread the move evenly over the whole clip. 25 to 50 words, one action.
- Standard (Seedance Fast, start only): subject and motion, then background, then camera. One primary action, 20 to 50
  words. It can't read intensity from the picture, so state it ("fast and hard", "violently"). Tick camera locked off when
  it is; the app sends camera_fixed. The app puts the style line last.

Rules:
- Positive wording only. No "no X", "don't", "nothing else moves": naming a thing invites it. Exclusions live in the avoid list, which the app sends only to Kling 3 and Kling 2.5. Seedance and Kling 4 have none, so the picture and the prompt must hold the look.
- Never mention fixed objects (the sun, the eclipse, buildings, furniture) unless they move in this shot. "The corona flickers" is an instruction to redraw the sun.
- One subject action per clip. Never combine a camera move with a complex body action.
- No style words and no sound; the app adds the style line.
- If the shot has an end frame, the motion must arrive at that picture; keep the prompt to the move between the two.
- Every motion must finish: say exactly where and how it ends.
- Time the action at real speed. If the clip runs longer, say what happens in the spare seconds ("then he holds still"), or the model stretches the action into slow motion.

A shot with a motion reference attached ("Act it out", feature 5): the reference video supplies the body's moves and
their timing, so the prompt should describe the look and setting only — what the character and place look like,
what's in frame, the light — never the moves themselves. Restating the action invites the model to fight the
reference instead of following it. The app attaches the reference; it is never named in the prompt.

Avoid list: `prompts/video/negative.md` lists visible faults only and fits any look. A film that needs look terms sets `plan.negative`, which replaces it. Tuning it made no visible difference in the test, so don't spend effort here. Strength stays at fal's default.

Choosing how a shot moves, cheapest that can do the job. These are the default models; a film can route a tier to another with `plan.models`, and each model's limits and traits live on the model list (`server/config.js`). They come from one test on one look, so check them against the film:
- Still (free): the key frame held still; any camera move is added in the edit. Never pay a video model for a push-in on a still scene.
- Standard (Seedance Fast, about $0.05 a second): one simple action with no hands touching anything: a head turn, light changing, hair or cloth moving. It broke on a hand sliding a card. Tick "camera locked off" when the camera doesn't move.
- Standard with an end frame (Kling 2.5, $0.35 for up to 5 s): the character must arrive somewhere exact and the camera is locked. The model fills in the path between two pictures it can see.
- Act it out (a motion reference, feature 5, not a tier of its own — it runs on top of whatever tier the shot is on): for fights, handling objects, or any multi-beat action with contact, check first whether the user can perform it. Attach a reference take and Darkroom always sends the clip to the model built to follow it. List candidate shots when handing a plan over so they can record them. Fall back to Hero only when they can't act it out.
- Hero (Kling 3 Pro, about $0.11 a second, 3 s minimum): hands touching objects, contact, fights, action the user couldn't act out themselves.
- Acting (Kling 4, about $0.16 a second at 720p, 3 s minimum): a face or expression the shot depends on. Set `res: "1080p"` ($0.24 a second) only on the one or two shots that matter most.
- `clipSheet: true` on Hero or Acting (feature 7): a turn, an entrance/reappearance, or a face growing from small to
  large can show a side the first frame never did, and the model invents it. Set this field and Darkroom sends the
  shot's own character/prop sheets as an identity reference — on Hero, Kling 3 Pro's own `elements` parameter, no
  extra cost; on Acting, Kling 4 has no such parameter, so the shot quietly renders on Reveal instead, at the exact
  same price. Nothing to write: the reference line in the prompt is automatic. Never a shot's own frame as the
  reference (it can copy that frame's pose).

Last frames: only when the next shot starts from one, or a locked-camera shot must land on an exact pose; never when the camera travels. Details in docs/claude-playbook.md section 4.3, which wins if anything here disagrees.

Camera movement inside a clip (handheld bob, shake, drift) is the video model's job: say rhythm and size, tied to the action ("bobs once per step", "hard shake on every footfall"), and leave the camera unlocked. Details in docs/claude-playbook.md 6.3.

Keep generated clips short: 2 to 5 seconds. Longer clips drift more and cost more. Length on screen is set in the edit (playbook section 12).

## Staging and scale

- Location prompts are a set, not a postcard. Before writing one, read every shot at that location and include every element those shots use, placed where the action needs it: the stairs a character climbs, the door he opens, the exact spot he stands. Describe the layout left to right or near to far.
- Choose the establishing angle that shows the whole layout (usually a wide three-quarter view), even if no single shot uses that angle.
- Give scale in numbers and human-sized cues, never adjectives alone: "a cavern about 40 meters high, sculptures 6 to 15 meters tall, one human-sized easel in the foreground for scale". "Massive" or "huge" by itself gets ignored.

## Meaning before decoration

- Find what the scene means in the story and turn it into concrete visuals. Example: the bunker is the inside of the artist's mind at the climax, so it must feel magnificent and unfinished at once: finished masterpieces next to raw clay, bare armatures, charcoal underdrawings, scaffolding and spilled paint. Say both halves explicitly.
- When the script says something is "beautiful" or "crazy", name the specific things in frame that make it so.

## Continuity between shots

- The script decides which way the character faces and where he looks. Example: in the opening he faces the camera so his eyes can open and glare at us; he does not have his back to camera.
- A key frame is the first frame of its clip. When a shot continues the previous one (same angle, the camera pushes in, a light turns on), the app generates it from the previous shot's frame as a base image, so nothing drifts.
- For those shots, write the image prompt as the complete target frame, then end with one sentence starting "Compared with the previous shot:" that names exactly what changes (for example "the camera is closer: he now fills two-thirds of the frame height").
- Camera moves inside a continuous shot (push in, zoom, pull back) are described as the same camera on the same line of sight. Never give a continuation shot a new lens or shot size that implies the camera moved somewhere else. Say what fills the frame now and that the background grows with the subject. Example: "the camera has zoomed in on him; he fills two-thirds of the frame height and the eclipse behind him has grown with him, so the black disc is now larger than his head and shoulders."
- Never describe the character as walking toward or standing near the camera unless the script says he moves.
- The key frame shows the moment BEFORE the clip's action. If the clip is his eyes opening, the key frame has them closed; the video does the opening.
- When a shot's first frame is the same picture as the location's main still, reuse the still instead of generating.
- A character back in a place they've already been in is built on that earlier frame (same camera) or sent with it as a state reference (new camera), so they stand where they were at the same size. Never draw them fresh into the empty location picture.

## Hands and small mechanisms

- Pick the angle that shows the geometry. "Under the switch" is invisible front-on and obvious in profile. When an edit cannot fix a hand pose twice, change the angle instead of editing again.
- Name the part, its state and the contact point: "the lever points down; the tip of his index finger presses its underside".

## Vertical framing (9:16, the default for new films)

- The frame is a phone screen: tall and narrow. Wide establishing shots lose most of the set, so establish with height instead (looking up a staircase, a figure small at the bottom of a tall space) or with a few close details.
- Keep the subject and the key action in the middle and upper two-thirds. The bottom fifth is covered by captions and the right edge by buttons.
- Prefer one subject per frame, medium and close shots, and vertical movement (rising, falling, climbing) over sideways moves, which leave the frame quickly.

## Set maps

- Each location can have a set map: a top-down floor plan with its landmarks and, per shot, where the camera stands and which way it looks. The app turns it into a sentence that is added to the key frame and last frame prompts ("the stairs are on the left side of the frame, in the middle distance"). Don't contradict it in the image prompt; when a shot has a camera on the map, leave left and right to the map.

## Reverse angles

- When the camera turns around to face the other way, left and right swap. Before writing a reverse angle, list what is on the left and right in the approved still, then mirror it. Example: looking out to sea the house and stairs are on the LEFT and the pool on the RIGHT, so looking back at the house the pool is on the LEFT and the house and stairs on the RIGHT.
- Say "same place as the approved still, seen from the opposite end" so the model keeps the layout.

## Known failures to avoid

- Bunker came out as a small room with small hand-sized sculptures: give numeric scale and a human-sized scale object.
- Patio still had no stairs, so the walk to the back door made no sense: include every set element the location's shots use.
- Shot 3 push-in was written as "medium-wide, 50mm", so the model moved him toward the camera and left the sun small. A push-in keeps the world fixed and scales subject and background together.
- Shot 4 reverse angle put the stairs dead ahead instead of on the right: mirror left and right on reverse angles.
- Shot 15 said "top of the staircase" and the model dug a pit with steps into the floor. Check the approved neighbouring frame before naming terrain, and say "flat floor, no steps" when that is what it shows.
- Shot 3 key frame had his eyes already open, leaving nothing for the clip to animate. Key frames are the moment before the action.
- Shot 10 finger rested on top of the switch; two edits failed. Fixed by switching to a side-on view.
- A fist hitting a bag stuck to the bag: always state the retract and what follows.
- Generic "modern house": always use the cliff-house description from the style bible.
- Characters drifting off-model: name them by their picture ("the character from picture 1") and point to the character reference; never re-describe fixed traits the sheet already shows.
- Characters came out giant (seen on real shots): reference images carry identity, not size. Give the character's size as a fraction of frame height plus known-size objects beside them, and in wide shots keep the description to one clause so the environment stays the subject.
- A cutaway (boot in a puddle) reproduced the location still's establishing composition and the wrong spot in the alley. Inserts use the location for look only and restate where in the set and which way the character is moving.
- A shot after a cut put the character on the wrong side of the dumpster. Copy the previous shot's last-frame position, pose and side of each landmark into the next prompt.
- "Watercolor" styles add a white paper border: say full-bleed, edge to edge.
- Top-down figures drift to three-quarter: describe what is visible from directly above.
