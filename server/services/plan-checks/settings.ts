// Checks on each setting's prompt.
import { CAMERA_ANGLE, CAMERA_POS, JARGON, PLACEMENT, has, lower } from "./rules.js";
import { settingPlace, type PlanCheck } from "./context.js";

export function checkSettings({ plan, add, approvedLocs, lookWaiting, styleFrameReady }: PlanCheck) {
  for (const l of plan.locations || []) {
    const t = lower(l.prompt),
      w = settingPlace(l);
    if (approvedLocs.has(l.id)) {
      if (approvedLocs.get(l.id) !== l.prompt && !l.redo)
        add(
          w,
          "error",
          "approved setting: the plan changes its prompt, which marks your picture out of date. Keep the approved prompt (shared descriptions included), or set redo: true",
        );
      continue;
    }
    if (JARGON.test(l.prompt || ""))
      add(
        w,
        "error",
        `internal term "${(l.prompt.match(JARGON) || [])[0]}" in a prompt Gemini reads; say what the picture shows instead`,
      );
    if (l.touchUp) continue; // improves the picture already on the card, so there's no camera to describe
    if (l.anchor && !t.trim()) continue; // a pasted reference picture (added by hand): nothing is generated from words
    if (!has(t, CAMERA_POS)) add(w, "error", "no camera position/height");
    if (!has(t, CAMERA_ANGLE)) add(w, "error", "no camera angle or tilt");
    if (!has(t, PLACEMENT)) add(w, "error", "no left/right placement of the landmarks");
    if (!l.anchor && !/no people/.test(t)) add(w, "warn", 'doesn\'t say "No people"');
    // Location prompts may be asked for before the look is approved: allowed, with a reminder.
    if (!l.anchor && lookWaiting && t.trim())
      add(
        w,
        "warn",
        "setting prompt written before the look is approved: reread it once the look pictures are approved",
      );
    // The style frame (December, playbook 4.6/12) is never pending for locations either - its own prompt obviously
    // can't wait on itself.
    if (!l.anchor && !l.styleFrame && !styleFrameReady && t.trim())
      add(w, "warn", "setting prompt written before a style frame is approved: reread it once one is approved");
  }
}
