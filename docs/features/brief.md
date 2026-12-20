# Darkroom: next five features (brief for Claude Code)

Author: the user · Nov 16, 2026

## Read this first

Darkroom is a production tool for making studio-quality AI animated films, not a toy. Goal for this batch: take it up a level as an AI animation platform. Five features, each planned and built one at a time.

Before planning anything, read `docs/claude-playbook.md` and `prompts/guide.md` (`read_rules`). The rules that matter most for this work:
- **Keep the layers apart.** The engine never names a look, story or film; `test/layers.test.js` enforces this. Every feature here must still be right for a film in a completely different style.
- **No band-aids.** Fix the root cause. If a model can't do something, route to a model that can, or build the capability. Don't paper over it with a prompt rule.
- **The final cut is human.** Nothing here makes edit decisions for the user.
- **Before trusting any provider integration, make one real request.** Test mode never talks to a real provider (lesson from Nov 10).
- **Back up every `project.json`** before changing how films are stored (playbook section 9).

Not in this batch: the 3D scene layer/blockout. It gets its own A/B test on Fetch first.

---

## 1. Data collection (foundation, build first)

**Why:** Darkroom will become an in-house AI animation engine, and that runs on data. Today nothing is measured: the user estimates about 20% of plan prompts need major rewrites, but that's a guess. Every other feature in this batch also needs to report how well it works. Start collecting now.

**Capture, for every picture and clip generation:**
- Inputs: final prompt text as sent, model and parameters, every attached picture with its role, the plan version, the shot/character/location ids, the style in use, cost, and time taken.
- Outcome: approved, rejected, regenerated, small-fixed (with the fix text), take chosen out of N, and how long until he decided.
- Prompt edits the user makes in the app (before/after diff).
- An optional one-click reason on reject or regenerate (e.g. layout wrong, character off-model, motion bad, style off, camera wrong, other + note). It must take one click and never block the flow.
- Approvals of looks, sheets, settings, frames and clips, so a dataset of approved images/clips per style can be exported later.

**Capture, for the product (UI/UX):**
- Page views, time on each step, buttons clicked, common paths, and where he loops back (e.g. Animate → Frames).

**Storage:** Film media currently exists only on this Mac (playbook section 9), and state lives in `project.json` files. Propose a proper store: queryable records for events and generations, object storage for media, and backup that survives losing the laptop. Lay out the options and trade-offs (cost, effort, local-first vs cloud) for the user to pick from; don't decide alone. Migrate existing films without loss and check them against backups.

**Use the data:**
- A simple stats view: approval rate by model/tier/shot type, takes per approved shot, cost per approved second of film, rewrite rate and top reject reasons.
- A dataset export: approved frames + prompts + style, per film or per style. This is the training set for the future style model (a fine-tuned image model/LoRA trained on approved frames, so a look holds without long style text). Building the style model itself is out of scope here; making its data ready is in scope.

**Check:** every provider's terms on using generated outputs to train models, and report back.

**Done when:** every generation after rollout has a complete record; "approval rate by model last month" and "top reject reasons for frames" are each one query; a dataset export works; existing films migrated with nothing lost.

---

## 2. Move things inside a picture (drag and drop, with layers)

**Why:** A frame is often perfect except one thing is in the wrong spot (a ball on the wrong side of a table, a character too far forward). Today the only fix is regenerating, which changes everything else.

**What the user wants:** Generate the picture as usual, click the character or object, drag or scale it, and the rest of the picture stays the same.

**Likely approach (verify):** click → segmentation mask (a Segment-Anything-type model) → lift into its own layer → move/scale → fill the hole it left (inpainting) → a light blend pass so its shadow and light match the new spot. Keep the layers on the frame so the next move is cheap. The result is a new version of the frame (versions are already kept).

**Done when:** on 10 real frames from past films, a character or object can be moved and the picture outside the edited areas is unchanged to the eye; it costs less than a regeneration; it's undoable via versions.

---

## 3. In-between keyframes and paths

**Why:** Today a clip gets a first frame and maybe a last frame, and the model guesses everything between. Complex actions break there.

**What the user wants:**
- **Keyframes in the middle of a shot:** first, one or more middle poses, and last, placed on the clip's timeline.
- **Paths:** draw on the frame where a character or object should travel.

**Likely approach (verify):** find which video models on fal (or elsewhere) accept multiple keyframes and/or drawn trajectories; Moonvalley's Marey advertises trajectory control and keyframing and is on fal. Where a model lacks multi-keyframe support, consider chaining segments (first → middle, middle → last) and joining them, but only if the joins are invisible; otherwise route to a model that supports it. Each middle keyframe is a full frame (approve, small fix, versions), like last frames today. Add model capabilities to the model list in `server/config.js`.

**Done when:** a 3-keyframe clip and a path-guided clip each hit their poses/path on test shots, and the plan check knows the new fields (`shared/plan-fields.js`).

---

## 4. Director camera control

**Why:** This project is heading toward hyper-stylized, hyper-edited films with impressive camera work: pull-ins, pull-outs, orbits, cranes, unusual angles. Today the camera move is a sentence in the motion prompt.

**What the user wants:** pick or draw a camera move per clip with real parameters (type, direction, distance, speed, easing) and get that move.

**Likely approach (verify):** check which models take real camera control (Marey advertises camera control from a single image; check Kling and others). Route camera-move clips to a capable model; generate the motion prompt's camera wording from the chosen move as a fallback for models without controls. The camera is a shot field, not prose. Respect the playbook: a travelling camera gets no drawn last frame.

**Done when:** on test shots, each requested move type comes out as specified most of the time (measure with feature 1's data), and the plan carries the move as data.

---

## 5. Performance capture (act it out)

**Why:** Animation quality on complex actions is the biggest weakness. Text can't direct a body performance; animators act things out. Some models (e.g. Marey's motion transfer and pose transfer) take a reference video and make the character follow it.

**What the user wants:** record themselves acting a shot, without the record → email → download → upload loop.
- **Laptop:** a Record button on the shot that uses the webcam.
- **Phone:** a QR code on the shot opens a capture page on their phone (same Wi-Fi as the Mac; Darkroom runs at localhost:4747), records, and uploads straight to that shot.
- Trim the take, attach it as the shot's motion/pose reference, optionally preview the extracted pose skeleton, and send it to a model that supports motion/pose reference.

**Done when:** from tapping Record on the phone to the reference attached on the shot takes under a minute with no file handling, and test clips follow the recorded timing and pose.

---

## How to run this batch

1. **One feature at a time, in this order:** 1 Data → 2 Move things → 3 Keyframes/paths → 4 Camera → 5 Capture. Data goes first so every later feature is measured from day one. 3, 4 and 5 share a question ("which models support this control?"), so answer it once, at the start of 3, for all three.
2. **Per feature:**
   a. **Research and plan (plan mode, no code).** Read the relevant code and rules, check what models and APIs exist, then write `docs/features/<n>-<name>.md`: what changes, data model, UI, model routing, risks, test plan, migration, and slices. Ask the user's open questions in one batch.
   b. **The user approves the plan.**
   c. **Spike before building** anything that depends on a provider: one real paid request proving the model does what we need. Report cost and result.
   d. **Build in small slices,** each one working end to end, each on its own branch, committed with `npm run check` green and a new test for new engine behavior. Click through the affected pages (e2e) before calling a slice done.
   e. **Tag before merging** (e.g. `pre-feature-2`) so there's a way back.
   f. **Update the playbook** for what changed, and add one History line.
3. **Don't start the next feature** until the current one is merged, used on a real film, and its numbers (from feature 1) look right.
4. **Never restart Darkroom mid-job** (playbook section 9).
5. **When running features in parallel, cap it at 2–3 at once** (each in its own worktree) — more causes CPU contention on one machine that looks like a stuck process.
