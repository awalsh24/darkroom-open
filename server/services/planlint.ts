// Plan checker: every frame and motion prompt Claude writes must state the details that, left out, made the model
// guess wrong (two real films' plans, both since retired). Errors block the plan; warnings are printed for Claude to judge.
// Rules come from the playbook's section on plan checks. Add a rule here whenever a new kind of omission bites.

import type { Film, PlanJson } from "../../shared/types.js";
import { planCheck, type Issue } from "./plan-checks/context.js";
import {
  checkFields,
  checkFormat,
  checkMattes,
  checkModels,
  checkMotionStyle,
  checkPlants,
  checkStyles,
} from "./plan-checks/film.js";
import { checkDesigns, checkSheetNames, checkSheets } from "./plan-checks/people.js";
import {
  checkCameraVariety,
  checkDeleted,
  checkOrder,
  checkPainterly,
  checkPicturesSeen,
  checkRemovedSettings,
  checkSets,
  checkStyleLimits,
} from "./plan-checks/structure.js";
import { checkSettings } from "./plan-checks/settings.js";
import { checkHisEdits } from "./plan-checks/edits.js";
import { checkShots } from "./plan-checks/shots.js";

// project (optional): the live project. A frame you already approved is proven by its picture, so its prompt is not
// checked as long as the plan keeps that exact prompt (changing it would show "prompt changed" on an approved frame).
export function lintPlan(plan: PlanJson, project: Film | null = null): Issue[] {
  const out: Issue[] = [];
  const c = planCheck(plan, project, (where, level, msg) => out.push({ where, level, msg }));
  for (const check of [
    checkFields,
    checkFormat,
    checkModels,
    checkMattes,
    checkPlants,
    checkStyles,
    checkMotionStyle,
    checkSheets,
    checkSheetNames,
    checkDesigns,
    checkDeleted,
    checkOrder,
    checkSets,
    checkRemovedSettings,
    checkStyleLimits,
    checkCameraVariety,
    checkPainterly,
    checkPicturesSeen,
    checkSettings,
    checkHisEdits,
    checkShots,
  ])
    check(c);
  return out;
}
