// Checks on the plan as a whole: its fields, format, models, plants, styles and style line.
import type { ProviderJson } from "../../lib/types.js";
import { MAX_STYLE_WORDS, wordCount } from "./rules.js";
import { FAL } from "../../config.js";
import { routeProblems } from "../../../shared/clips.js";
import { FORMATS } from "../../../shared/format.js";
import { KNOWN, formatChange, picturesMade } from "../../../shared/plan-fields.js";
import { castPlace, propPlace, settingPlace, type PlanCheck } from "./context.js";

export function checkFields({ plan, add, shotName }: PlanCheck) {
  // A field Darkroom doesn't know is lost on Load, so a typo or a field not built yet stops the plan.
  const unknown = (where: ProviderJson, o: ProviderJson, kind: keyof typeof KNOWN) => {
    for (const k of Object.keys(o || {}))
      if (!KNOWN[kind].has(k))
        add(
          where,
          "error",
          `unknown field "${k}": Darkroom would lose it. Fix the spelling, or add the field to shared/plan-fields.js`,
        );
  };
  unknown("plan", plan, "plan");
  for (const s of plan.shots || []) unknown(shotName(s.id), s, "shot");
  for (const s of plan.shotUpdates || []) unknown(`shotUpdates ${s.id}`, s, "shot");
  for (const l of plan.locations || []) unknown(settingPlace(l), l, "location");
  for (const c of plan.cast || []) unknown(castPlace(c.id), c, "cast");
  for (const x of plan.props || []) unknown(propPlace(x.id), x, "prop");
}

export function checkFormat({ plan, project, add }: PlanCheck) {
  if (plan.format && !FORMATS[plan.format])
    add("format", "error", `format "${plan.format}" isn't one Darkroom has: use ${Object.keys(FORMATS).join(" or ")}`);
  if (project) {
    const change = formatChange(project, plan),
      made = picturesMade(project);
    if (change === "pictures")
      add(
        "format",
        "error",
        `the plan says ${plan.format}, but this film is ${project.format} and already has ${made} picture${made === 1 ? "" : "s"} at that shape. Keep ${project.format}, or change it on the Walkthrough and redo them`,
      );
    if (change === "edited")
      add(
        "format",
        "warn",
        `The user changed the format to ${project.format} in Darkroom; their change stays. Put it in the plan`,
      );
  }
}

export function checkModels({ plan, add }: PlanCheck) {
  // The film's choice of model per tier (plan.models). Models and tiers must exist, or the shot has nothing to run on.
  for (const msg of routeProblems(plan.models || {}, Object.keys(FAL.models))) add("models", "error", msg);
}

export function checkMattes({ plan, add }: PlanCheck) {
  // A color swap needs two real, different colors.
  const HEX = /^#[0-9a-f]{6}$/i;
  const checkMatte = (where: ProviderJson, m: ProviderJson) => {
    if (!m) return;
    if (!m.key) add(where, "error", "matte has no key color");
    else if (!HEX.test(m.key)) add(where, "error", `matte key "${m.key}" isn't a #rrggbb color`);
    if (!m.fill) add(where, "error", "matte has no fill color");
    else if (!HEX.test(m.fill)) add(where, "error", `matte fill "${m.fill}" isn't a #rrggbb color`);
    if (m.key && m.fill && String(m.key).toLowerCase() === String(m.fill).toLowerCase())
      add(where, "error", "matte key and fill are the same color");
    if (m.similarity !== undefined && !(m.similarity > 0 && m.similarity <= 1))
      add(where, "error", "matte similarity must be above 0 and at most 1");
  };
  checkMatte("plan", plan.matte);
  for (const c of plan.cast || []) checkMatte(castPlace(c.id), c.matte);
}

export function checkPlants({ plan, add, shotName }: PlanCheck) {
  // A plant is something shown early that matters later. One with no payoff, or a payoff before it, is a gap in the story.
  const order = (plan.shots || []).map((s: ProviderJson) => String(s.id));
  for (const x of plan.plants || []) {
    const name = `plant "${x.what || "unnamed"}"`,
      from = order.indexOf(String(x.shot)),
      to = order.indexOf(String(x.paidBy));
    if (from < 0) add("plants", "error", `${name} names shot ${x.shot}, which isn't in the plan`);
    if (x.paidBy === undefined) add("plants", "error", `${name} has no payoff shot`);
    else if (to < 0) add("plants", "error", `${name} is paid by shot ${x.paidBy}, which isn't in the plan`);
    else if (from >= 0 && to <= from)
      add(
        "plants",
        "error",
        `${name} is paid by ${shotName(x.paidBy)}, before ${shotName(x.shot)} that plants it: it must be paid by a later shot`,
      );
  }
}

export function checkStyles({ plan, add }: PlanCheck) {
  // A shot's own style has to be complete: text for its pictures, and a short line if it moves.
  for (const [name, st] of Object.entries<ProviderJson>(plan.styles || {})) {
    if (!String((st && st.image) || "").trim()) add(`style "${name}"`, "error", `style "${name}" has no image text`);
    if (wordCount(st && st.motion) > MAX_STYLE_WORDS)
      add(
        `style "${name}"`,
        "error",
        `style "${name}" has a motion line of ${wordCount(st.motion)} words: ${MAX_STYLE_WORDS} words at most`,
      );
  }
}

export function checkMotionStyle({ plan, project, add }: PlanCheck) {
  // A film with approved clips is proven by those clips, so its older, longer text isn't held to these limits.
  const anyClipDone = ((project && project.shots) || []).some(s => s.clip && s.clip.status === "approved");
  if (!anyClipDone && wordCount(plan.motionStyle) > MAX_STYLE_WORDS)
    add(
      "motionStyle",
      "error",
      `motionStyle is ${wordCount(plan.motionStyle)} words: keep it to one short style line, ${MAX_STYLE_WORDS} words at most. The picture carries the look`,
    );

  // Every clip carries the film's look (a real clip: a hand entering the frame came out photographic).
  const moving = (plan.shots || []).filter((s: ProviderJson) => s.tier !== "still" && String(s.motion || "").trim());
  if (moving.length && !String(plan.motionStyle || "").trim())
    add(
      "motionStyle",
      "error",
      "no motionStyle: one sentence with the film's drawing style, added to every clip, so anything that enters the frame is drawn in that style",
    );
}
