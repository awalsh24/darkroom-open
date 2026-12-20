// Checks on each frame: its prompt states what the model would otherwise guess, and it's written in the right order.
import type { ProviderJson } from "../../lib/types.js";
import {
  CAMERA_ANGLE,
  CAMERA_FIXED_BASE,
  CAMERA_POS,
  COMPARED,
  COPY,
  JARGON,
  MOTION_CAMERA,
  MOTION_END,
  OUT_OF_FRAME,
  PLACEMENT,
  SCALE_OBJ,
  SIZE,
  STATE,
  STATEFUL,
  TIERS,
  TRAITS,
  has,
  lower,
  wordCount,
} from "./rules.js";
import { FAL } from "../../config.js";
import { MAIN, charById, shotCharIds } from "../../../shared/cast.js";
import type { Film, Shot } from "../../../shared/types.js";
import { clipSheetGroups } from "../../prompts/compose.js";
import {
  CAMERA_MOVE_TYPES,
  CAMERA_TRAVEL_TYPES,
  cameraTravels,
  hasAction,
  hasEndFrame,
  MAX_MID_FRAMES,
  MAX_SHOT_SECONDS,
  MIN_SHOT_SECONDS,
  modelKey,
  needsClipSheet,
  secondsNeeded,
  spokenOnScreen,
  stripTags,
} from "../../../shared/clips.js";
import { H3MAX_MOVES } from "../camera-path.js";
import type { VideoModel } from "../../config.js";
import type { PlanCheck } from "./context.js";
import { dependsOn, missedReturn } from "../../../shared/continuity.js";
import { refOf } from "../../../shared/frames.js";

// What every check on one frame works from.
interface ShotCheck {
  s: ProviderJson;
  i: number;
  w: string;
  base: string;
  t: string;
  m: string;
  isStill: boolean;
  model: VideoModel | null;
  proven: boolean;
  hasPrompt: boolean;
  hasMotion: boolean;
}

function checkSetup({ s, i, w, base, isStill, model }: ShotCheck, c: PlanCheck) {
  const { add, cardIds, styles } = c;
  if (s.loc && cardIds.has(s.loc)) add(w, "error", `"${s.loc}" is a look card, which no shot can use as its setting`);
  if (!String(s.beat || "").trim()) add(w, "warn", "no story label (beat): any short word or phrase, shown on Story");
  if (s.tier !== undefined && !TIERS.has(s.tier))
    add(w, "error", `tier "${s.tier}" isn't one Darkroom has: use ${[...TIERS].join(", ")}`);
  if (s.style !== undefined) {
    const own = styles[s.style];
    if (!own) add(w, "error", `style "${s.style}" isn't in plan.styles`);
    else if (!isStill && !String(own.motion || "").trim())
      add(w, "error", `style "${s.style}" has no motion line, and this shot moves`);
    // The film decides: right for a dream in the same room, wrong for a frame that must break from the main look.
    for (const [on, what] of [
      [s.loc, "has a setting attached"],
      [base !== "new", "starts from a picture"],
      [!!s.contRef && s.contRef !== "none", "uses a continuity reference"],
    ])
      if (on) add(w, "warn", `styled shot ${what}, which can pull it back to the main look`);
  }
  // contRef: "none", "prev", or "shot:<id>" of an earlier shot (a later one hasn't happened yet).
  const ref = /^shot:(.+)$/.exec(s.contRef || "");
  if (s.contRef && !["none", "prev"].includes(s.contRef) && !ref)
    add(w, "error", `contRef "${s.contRef}" isn't one Darkroom has: use "prev" or "shot:<id>"`);
  if (ref && !c.planShots.slice(0, i).some(x => String(x.id) === ref[1]))
    add(w, "error", `contRef "${s.contRef}" doesn't name an earlier shot`);
  // dur: the same range the Frames/Animate seconds field enforces (web/js/components/ShotFields.tsx) - a plan
  // can't give a shot a length a person could never set by hand on its card.
  if (s.dur !== undefined && (!(Number(s.dur) >= MIN_SHOT_SECONDS) || Number(s.dur) > MAX_SHOT_SECONDS))
    add(w, "error", `dur ${s.dur}s is outside what Darkroom allows (${MIN_SHOT_SECONDS}-${MAX_SHOT_SECONDS}s)`);
  // endFrame: "none", "own", or "shot:<id>" of the very next shot (refOf's chain-link syntax, shared/frames.ts) -
  // the clip lands exactly on that shot's first frame, which only makes sense for the shot right after this one.
  const endRef = /^shot:(.+)$/.exec(s.endFrame || "");
  if (s.endFrame && !["none", "own"].includes(s.endFrame) && !endRef)
    add(w, "error", `endFrame "${s.endFrame}" isn't one Darkroom has: use "none", "own" or "shot:<id>"`);
  else if (endRef) {
    const next = c.planShots[i + 1];
    if (!next || String(next.id) !== endRef[1])
      add(
        w,
        "error",
        `endFrame "${s.endFrame}" must name the shot right after this one${next ? ` (shot:${next.id})` : " - there is none"}`,
      );
  }
  if (s.res !== undefined && !(model && model.resolutions))
    add(w, "error", `${model ? model.label : "this shot"} takes no res`);
  else if (s.res !== undefined && model?.resolutions && !model.resolutions[s.res])
    add(w, "error", `res "${s.res}" isn't available: use ${Object.keys(model?.resolutions || {}).join(" or ")}`);
  if (model && hasEndFrame(s) && !model.endParam)
    add(w, "error", `${model.label} can't take a last frame: route this tier to a model that can`);
  const midCount = (s.mid || []).length;
  if (model && midCount && !model.middleParam)
    add(w, "error", `${model.label} can't take middle frames: route this tier to a model that can`);
  if (midCount > MAX_MID_FRAMES)
    add(w, "error", `${midCount} middle frames, more than the ${MAX_MID_FRAMES} Darkroom allows`);
}

// Claude recommends a middle frame for a shot long enough and busy enough to want a mid-clip pose — the plan check
// can only catch the cheap, mechanical half of that (duration), never "two action beats" or "a reveal", so it warns
// rather than blocks (playbook: middle frames).
function checkMidRecommend({ s, w, isStill }: ShotCheck, { add }: PlanCheck) {
  if (!isStill && Number(s.dur || 0) >= 4 && !(s.mid || []).length)
    add(
      w,
      "warn",
      "4s or longer with no middle frame: if it has two action beats, a pose the story depends on partway through, or a reveal, consider adding one",
    );
}

function checkApproved({ s, w, proven }: ShotCheck, { add, approved, approvedEnds, approvedMids }: PlanCheck) {
  if (approved.has(String(s.id)) && !proven && !s.redo)
    add(
      w,
      "error",
      "approved frame: the plan changes its prompt, which marks your picture out of date. Keep the approved prompt, or set redo: true when the picture really must be redone",
    );
  // An approved last frame is proven by its picture too: changing its prompt marks it out of date.
  if (
    approvedEnds.has(String(s.id)) &&
    s.endPrompt !== undefined &&
    approvedEnds.get(String(s.id)) !== s.endPrompt &&
    !s.redo
  )
    add(
      w,
      "error",
      "approved last frame: the plan changes its endPrompt, which marks your picture out of date. Keep the approved wording, or set redo: true",
    );
  // Same guard, per middle frame: the plan can only grow or update them (mergeMidFromPlan), but a prompt change on
  // an already-approved one is still worth Claude's and a person's attention before it happens.
  const mids = approvedMids.get(String(s.id));
  if (mids && !s.redo)
    for (const [i, used] of mids) {
      const said = (s.mid || [])[i]?.prompt;
      if (said !== undefined && said !== used)
        add(
          w,
          "error",
          `approved middle frame ${i + 1}: the plan changes its prompt, which marks your picture out of date. Keep the approved prompt, or set redo: true`,
        );
    }
}

function checkStages({ s, i, w, base, proven, hasPrompt, hasMotion }: ShotCheck, c: PlanCheck) {
  const { project, add, frameOk, endOk, locOk, planShots, styleFrameReady } = c;
  // The style frame (December, playbook 4.6/12) comes before any frame prompt: unlike sheets/locations (a warning
  // only), a frame prompt is the words-only guess this feature exists to stop, so it's a hard error, not a nudge.
  if (hasPrompt && !proven && !styleFrameReady)
    add(
      w,
      "error",
      "frame prompt written before a style frame is approved: build and approve one first (playbook 4.6/12), then write this prompt",
    );
  if (project && hasPrompt && !proven && !frameOk(s.id)) {
    if (s.loc && !locOk(s.loc))
      add(
        w,
        "error",
        `prompt written before the "${s.loc}" setting is approved: leave it out until the user approves the setting and you've looked at it`,
      );
    // A prompt that builds on or references another frame is written now and waits for it (never cut short).
    for (const d of dependsOn(planShots, i))
      if (!(d.end ? endOk(d.id) : frameOk(d.id)))
        add(
          w,
          "warn",
          `waiting on ${c.shotName(d.id)}${d.end ? "'s last frame" : ""}'s approval: reread this prompt against that picture once it's approved`,
        );
  }
  if (project && hasMotion && !frameOk(s.id))
    add(
      w,
      "error",
      "motion written before this frame's picture is approved: leave it out, then write it from the approved picture",
    );
  if (!hasPrompt && !COPY.has(base)) {
    add(w, "warn", "prompt pending: write it now; a prompt that builds on another frame waits for that frame");
  }
}

// A character back in a set they've already been in builds on that frame or references it, or Gemini places them
// fresh from the empty setting at the wrong spot and size (seen before: shots 13 and 17).
function checkReturning({ s, i, w, base, proven }: ShotCheck, c: PlanCheck) {
  if (proven || COPY.has(base)) return;
  const miss = missedReturn(c.planShots, i, c.setList, MAIN);
  if (!miss) return;
  const id = miss.shot.id;
  c.add(
    w,
    "error",
    `${miss.chars.map(c.charName).join(" and ")} already in ${c.setName(s.loc)} in ${c.shotName(id)}: build on its frame (base shot:${id}) or reference it (contRef shot:${id})`,
  );
}
function checkJargon({ s, w, proven }: ShotCheck, { add, approvedEnds }: PlanCheck) {
  for (const [f, text] of [
    ["prompt", proven ? "" : s.prompt],
    ["endPrompt", approvedEnds.has(String(s.id)) && approvedEnds.get(String(s.id)) === s.endPrompt ? "" : s.endPrompt],
  ])
    if (JARGON.test(text || ""))
      add(
        w,
        "error",
        `internal term "${(text.match(JARGON) || [])[0]}" in the ${f}, which Gemini reads; say what the picture shows instead`,
      );
}

function checkPrompt({ s, w, base, t, proven, hasPrompt }: ShotCheck, { add }: PlanCheck) {
  if (hasPrompt && !COPY.has(base) && !proven && !s.touchUp) {
    // A base that keeps the camera (4.2) already fixes its position and angle, so only a prompt with nothing to
    // build on ("new") is asked to state them. "loc" still ADDS a character to a picture that doesn't have one, so
    // it alone still needs that character's placement and size; the others (prev, prevEnd, shot:<id>, zoom) are
    // already showing someone at a size and spot the picture itself fixes.
    const cameraFixed = CAMERA_FIXED_BASE.has(base) || !!refOf(base);
    const placementFixed = cameraFixed && base !== "loc";
    if (!cameraFixed) {
      if (!has(t, CAMERA_POS))
        add(
          w,
          "error",
          "no camera position/height (low angle a few cm up, high angle looking down, macro distance, waist/countertop height…)",
        );
      if (!has(t, CAMERA_ANGLE))
        add(
          w,
          "error",
          "no camera angle/tilt (low angle looking up, high angle looking down N degrees, macro close, side-on…)",
        );
    }
    if (!placementFixed && !has(t, PLACEMENT)) add(w, "error", "no left/right or in-frame placement");
    if (!s.noChar) {
      if (s.insert && !has(t, OUT_OF_FRAME))
        add(w, "error", "insert doesn't say what of him is out of frame / only what is in the frame");
      if (!placementFixed && !s.insert && !has(t, SIZE))
        add(w, "error", "full figure without a size as a fraction of the frame");
      // Close-ups are sized by the frame itself ("her face fills the upper two-thirds"); wider shots need an object.
      if (!placementFixed && !s.insert && !/close-up/.test(t) && !has(t, SCALE_OBJ))
        add(w, "error", "full figure without a known-size object to scale against");
    }
    if (has(t, STATEFUL) && !has(t, STATE))
      add(w, "error", "mentions a switch/lamp/display/button but not whether it's on or off");
    // A character drawn into a setting from a new camera keeps the setting picture's viewpoint and comes out the
    // wrong size (the giant legs, the dogleg). Build it on a picture with this camera: a camera plate (base "loc").
    if (s.loc && !s.insert && !s.noChar && base === "new" && !/close-up/.test(t))
      add(
        w,
        "error",
        `places the character in the "${s.loc}" setting from a new camera: make a camera plate for this shot (a setting with set: "${s.loc}") and use base: "loc" on it`,
      );
    // A face close-up with a setting picture keeps the wide shot's composition (a real frame, four tries).
    if (/close-up/.test(t) && /\b(face|eyes)\b/.test(t) && s.loc && !s.insert && base === "new")
      add(
        w,
        "error",
        "face close-up with a setting picture attached: set loc: null and describe the background in words",
      );
    // Showing only part of the body without insert: true attaches the full-body sheet, which gets drawn (the boot shot).
    if (
      !s.insert &&
      !s.noChar &&
      /\bonly (his|her|their|the)( \w+)? (hands?|feet|legs|wrists?|fingers?|boots?|shoes?)\b/.test(t)
    )
      add(w, "error", "shows only part of the body but isn't insert: true");
    if (["loc", "prev", "prevEnd"].includes(base) || /^shot(end)?:/i.test(base)) {
      if (!has(t, COMPARED))
        add(w, "error", `starts from a picture (${base}) but has no "Compared with …:" sentence saying what changes`);
    }
  }
  // A drawn last frame can't move the camera: it comes back as the first frame (a real shot).
  if (s.endFrame === "own" && cameraTravels(s))
    add(
      w,
      "error",
      "drawn last frame on a shot whose camera travels: the image model can't move the camera; drop the last frame and let the clip do the move",
    );
}

// camera as data: a shot's camera field, checked on its own terms instead of guessed from prose.
function checkCamera({ s, w, m, model }: ShotCheck, { add }: PlanCheck) {
  const cam = s.camera;
  if (cam == null) return;
  if (typeof cam !== "object" || Array.isArray(cam)) {
    add(w, "error", "camera must be an object ({ type, direction, distance, speed, easing, hold }) or null");
    return;
  }
  if (!CAMERA_MOVE_TYPES.has(cam.type)) {
    add(w, "error", `camera.type "${cam.type}" isn't one Darkroom has: use ${[...CAMERA_MOVE_TYPES].join(", ")}`);
    return;
  }
  const moving = cam.type !== "locked";
  // A travelling camera (not push/pull, which are only a scale change) can't also land on a drawn last frame: caught
  // generically once cameraTravels(s) reads this field (checkPrompt, above); this adds the plainer field-level word.
  if (moving && /locked[ -]off/.test(m))
    add(
      w,
      "error",
      `camera.type "${cam.type}" moves but the motion text says "locked off": drop that wording or set camera.type to "locked"`,
    );
  if (moving && s.camLocked)
    add(w, "error", `camera.type "${cam.type}" moves but camLocked is true: set camLocked: false to match`);
  if (CAMERA_TRAVEL_TYPES.has(cam.type) && hasAction(m))
    add(
      w,
      "warn",
      "camera travels and the motion describes a body action too: playbook 6.2 says never combine a camera move with a complex body action",
    );
  // A path-control model (today, H3 Max, server/config.ts "camera" tier) sends the move as a
  // real value, not prose — checked by what the chosen model's own cameraControl/stillScene declares, never a
  // hardcoded model id or tier name, so a second path model later is covered for free.
  if (model?.cameraControl === "path" && moving && !H3MAX_MOVES.has(cam.type))
    add(
      w,
      "error",
      `camera.type "${cam.type}"${cam.direction ? ` ${cam.direction}` : ""} isn't wired for ${model.label}'s path control yet: push, pull, pan, tilt, truck, pedestal or roll (docs/features/4-director-camera-control.md)`,
    );
  if (model?.stillScene && hasAction(m))
    add(
      w,
      "error",
      `${model.label} freezes the whole scene while the camera moves (the paid spike, Nov 25): drop the body action, or switch this shot off its tier`,
    );
}

function checkMotion({ s, w, m, isStill, model }: ShotCheck, { plan, add, planCast, clipDone }: PlanCheck) {
  if (!isStill) {
    if (!m.trim()) add(w, "warn", "motion pending (written once the frame is approved)");
    else {
      if (!s.camera && !has(m, MOTION_CAMERA))
        add(w, "error", "motion doesn't say what the camera does (locked off, pushes in…), or set the camera field");
      const limit = model && model.maxWords;
      // The swap only works while the model keeps the key color flat, so the motion has to say so.
      const matted =
        s.matte !== false && shotCharIds(s).some(id => (id === MAIN ? plan.matte : planCast.get(id)?.matte));
      if (matted && !/\b(flat|solid)\b/.test(m))
        add(
          w,
          "warn",
          "a color-swapped character moves here: say it stays flat and solid, or the model may shade the key color",
        );
      if (limit && !clipDone(s.id) && wordCount(m) > limit)
        add(
          w,
          "error",
          `motion is ${wordCount(m)} words, over ${limit} words for ${model.label}: keep only what moves`,
        );
      for (const trait of (model && model.weakAt) || [])
        if (TRAITS[trait].test(m)) {
          const better = Object.values(FAL.models)
            .filter(x => x.strongAt.includes(trait))
            .map(x => x.label)
            .join(", ");
          add(w, "warn", `${model?.label} is weak at ${trait}; try: ${better}`);
        }
      // A handheld or shaking camera can't also be locked off.
      // Only when the CAMERA moves: "the grass sways ... back to the camera" is not a handheld shot.
      const handheld =
        /\b(handheld|hand-held)\b/.test(m) ||
        /\bcamera\b[^.;:]{0,60}\b(bobs?|bobbing|shakes?|shaking|shaky|jolts?|sways?|swaying)\b/.test(m);
      if (handheld && (s.camLocked || /locked[ -]off/.test(m)))
        add(
          w,
          "error",
          'handheld/shaking camera but the shot is locked off: set camLocked: false and drop "locked off"',
        );
      if (!has(m, MOTION_END)) add(w, "error", "motion doesn't say how it ends");
      // Something that isn't in the first frame enters it: describe exactly what it looks like, in the film's style.
      if (
        /\b(comes? in|enters?|entering|swings? in|reaches? in|slides? in|walks? in|appears?|pops? in)\b/.test(m) &&
        !/\b(drawn|painted|rendered|animated|animation|style)\b/.test(m)
      )
        add(
          w,
          "error",
          'motion brings something into the frame without describing how it looks in the film\'s style ("a hand drawn in the same style as the picture, with its line, shading, skin and sleeve named")',
        );
      // Naming a thing invites it: "nothing else moves" makes the model move things (playbook 6.2).
      const neg = m.match(/\b(nothing else|don't|do not|never|no longer|without)\b/);
      if (neg) add(w, "error", `motion uses negative wording ("${neg[1]}"); describe what happens instead`);
      const ends = [...m.matchAll(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)s/g)].map(x => Number(x[2]));
      if (ends.length && Math.max(...ends) > (s.dur || 0) + 0.01)
        add(w, "error", `motion timeline runs to ${Math.max(...ends)}s but the clip is ${s.dur}s`);
      if ((s.tier === "hero" || s.tier === "acting") && !ends.length && !/\bthen\b/.test(m))
        add(w, "warn", `${s.tier === "hero" ? "Hero" : "Acting"} clip without a timeline (0-1s: …) or sequence words`);
      // Playbook 6.1: Act it out (a motion reference) is the first choice for multi-beat contact action; Hero
      // without one is the fallback, used only when a person can't act it out themselves. A Hero shot that still reads
      // as multi-beat contact with no reference attached is worth suggesting they record, before they pay for a take
      // only Hero's own guess can produce.
      if (s.tier === "hero" && !s.reference && TRAITS.hands.test(m) && (ends.length >= 2 || /\bthen\b/.test(m)))
        add(
          w,
          "warn",
          'multi-beat contact action on Hero with no motion reference: suggest "Act it out" (playbook 6.1) so the user can record a take',
        );
      // clipSheet: a turn/reveal, an entrance/reappearance or a face growing from small to
      // large can invent a side the first frame never showed (a real shot, a character's face on a head roll).
      // Hero and Acting only - the two tiers that can actually send the sheet (playbook 6.1/6.2).
      if (!s.clipSheet && (s.tier === "hero" || s.tier === "acting") && needsClipSheet(s))
        add(
          w,
          "warn",
          "this shot turns, re-enters or grows a face the first frame doesn't show: set clipSheet: true so the model has the character's other sides (playbook 6.1/6.2)",
        );
    }
  }
}

// clipRefs ("reveal" only): each entry must be one of Darkroom's own tokens, and must already resolve to
// an approved picture — generation doesn't re-check this (compose.ts resolves whatever's there), so the plan check
// is the one place a dangling or unapproved reference gets caught before anyone pays for a clip built on it.
function clipRefApproved(project: Film, ref: string): boolean {
  const m = /^(char|prop|loc|shot):(.+)$/.exec(ref);
  if (!m) return false;
  const [, kind, id] = m;
  if (kind === "char") return !!charById(project, id)?.locked;
  if (kind === "prop") return !!(project.props || []).find(x => x.id === id)?.locked;
  if (kind === "loc") return (project.locations || []).find(l => l.id === id)?.still.status === "approved";
  return (project.shots || []).find(x => String(x.id) === id)?.frame.status === "approved";
}
function checkClipRefs({ s, w }: ShotCheck, { add, project }: PlanCheck) {
  const refs = s.clipRefs;
  if (refs === undefined) return;
  if (!Array.isArray(refs)) {
    add(w, "error", "clipRefs must be a list of strings");
    return;
  }
  if (refs.length && s.tier !== "reveal")
    add(
      w,
      "error",
      'clipRefs is only sent to a model that takes reference pictures: set tier: "reveal", or drop clipRefs',
    );
  for (const ref of refs) {
    const r = String(ref);
    if (!/^(char|prop|loc|shot):.+$/.test(r)) {
      add(
        w,
        "error",
        `clipRefs "${r}" isn't one Darkroom has: use "char:<id>", "prop:<id>", "loc:<id>" or "shot:<id>"`,
      );
      continue;
    }
    if (r.startsWith("shot:"))
      add(
        w,
        "warn",
        `clipRefs "${r}" may copy that shot's pose and props: prefer a character or prop sheet, or say in the motion prompt what to ignore`,
      );
    if (project && !clipRefApproved(project, r))
      add(w, "error", `clipRefs "${r}" doesn't resolve to an approved picture yet`);
  }
}

// clipSheet only does anything on Hero or Acting (the two tiers a model can take it on,
// server/config.ts) - set elsewhere, it's silently never sent, which would read as a bug, not a no-op.
function checkClipSheet({ s, w }: ShotCheck, { add, project }: PlanCheck) {
  if (s.clipSheet && s.tier !== "hero" && s.tier !== "acting")
    add(
      w,
      "error",
      "clipSheet is only sent on Hero or Acting (the tiers that can take it): set tier to one of those, or drop clipSheet",
    );
  // A character or prop with no made views falls back to sending the one 16:9 sheet as both the frontal AND the
  // supporting reference (clipSheetGroups, prompts/compose.ts) - never worse than before clipSheet existed, but
  // never better either, so it's worth flagging which shots are still waiting on real views.
  if (project && s.clipSheet && (s.tier === "hero" || s.tier === "acting")) {
    const fellBack = clipSheetGroups(project, s as unknown as Shot).filter(g => g.sheetFellBack);
    if (fellBack.length)
      add(
        w,
        "warn",
        `clipSheet on ${fellBack.map(g => g.label).join(", ")} has no separate views yet, so it falls back to the one sheet picture as both the frontal and the reference — no worse than without clipSheet, but add views for a real identity reference`,
      );
  }
}

// A line Darkroom adds to the motion (compose.ts's dialogueAddition) can only play for as long as the clip runs.
// About 2.5 words/second is close enough to catch one the shot's own length can't fit, before anyone pays for it.
function checkDialogue({ s, w, isStill }: ShotCheck, { add, project }: PlanCheck) {
  if (isStill || !project) return;
  for (const line of spokenOnScreen(project, s)) {
    const text = stripTags(line.text),
      need = secondsNeeded(line.text);
    if (need > Number(s.dur || 0))
      add(
        w,
        "warn",
        `${line.speaker}'s line ("${text}") needs about ${need.toFixed(1)}s to say at a normal pace; this clip is ${s.dur}s — make it at least ${Math.ceil(need * 2) / 2}s`,
      );
  }
}

export function checkShots(c: PlanCheck) {
  c.planShots.forEach((s: ProviderJson, i: number) => {
    const { approved, routes } = c,
      isStill = s.tier === "still",
      t = lower(s.prompt),
      m = lower(s.motion);
    // A frame copied from its setting (copyLoc / copyPrev) has no prompt: an empty one and a missing one are the same.
    const shot: ShotCheck = {
      s,
      i,
      w: c.shotName(s.id),
      base: s.base || "new",
      t,
      m,
      isStill,
      model: TIERS.has(s.tier) ? FAL.models[modelKey(s, routes) || ""] : null,
      proven: approved.has(String(s.id)) && (approved.get(String(s.id)) || "") === (s.prompt || ""),
      hasPrompt: !!t.trim(),
      hasMotion: !!m.trim() && !isStill,
    };
    checkSetup(shot, c);
    checkApproved(shot, c);
    checkStages(shot, c);
    checkReturning(shot, c);
    checkJargon(shot, c);
    checkPrompt(shot, c);
    checkCamera(shot, c);
    checkClipRefs(shot, c);
    checkClipSheet(shot, c);
    checkMotion(shot, c);
    checkMidRecommend(shot, c);
    checkDialogue(shot, c);
  });
}
