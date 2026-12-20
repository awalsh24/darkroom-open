// Renders a shot's camera field (shared/types.ts CameraMove) into wording for a model's prompt rules. Pure; no I/O.
// This is geometry only — never a look, story or film
// word (the one rule, playbook 0) — and it is the fallback and default for every model with cameraControl: "prompt"
// (every model in server/config.ts except H3 Max Camera Controls). An earlier paid research effort kept H3 Max rather than skipping it, but gated it to explicit, manual-or-plan use only (never auto-
// routed by move type, shared/clips.ts routeOf): it sends the move as real values instead (cameraControl: "path",
// server/services/camera-path.ts), so this file's wording never reaches it.
import type { CameraMove, CameraMoveType } from "../../shared/types.js";

const DIR_WORD: Record<string, string> = { left: "to the left", right: "to the right", up: "upward", down: "downward" };
const dir = (d?: string): string => (d ? DIR_WORD[d] || d : "");

// One clause naming the move itself; direction is folded in where the move takes one.
const VERB: Record<CameraMoveType, (direction?: string) => string> = {
  locked: () => "Locked off",
  push: () => "The camera pushes in",
  pull: () => "The camera pulls back",
  pan: d => `The camera pans${d ? ` ${dir(d)}` : ""}`,
  tilt: d => `The camera tilts${d ? ` ${dir(d)}` : ""}`,
  truck: d => `The camera trucks${d ? ` ${dir(d)}` : " sideways"}`,
  pedestal: d => `The camera moves${d ? ` ${dir(d)}` : " up"} on its pedestal`,
  orbit: d => `The camera orbits${d ? ` ${dir(d)}` : ""} around the subject`,
  crane: d => `The camera cranes${d ? ` ${dir(d)}` : " up"}`,
  roll: d => `The camera rolls${d ? ` ${dir(d)}` : ""}`,
  handheld: () => "Handheld camera",
};

const DISTANCE_WORD: Record<string, string> = {
  small: "a small amount",
  medium: "a medium amount",
  large: "a large amount",
};
const SPEED_WORD: Record<string, string> = { slow: "slowly", medium: "at a steady pace", fast: "quickly" };
const EASING_WORD: Record<string, string> = {
  linear: "at a constant rate",
  "ease-in": "starting slow and speeding up",
  "ease-out": "starting fast and slowing down",
  both: "easing in and out smoothly",
};

// The line a "path" model's prompt still needs (a convention from that research, not something its API enforces by
// itself — the one caveat found there): said once, here,
// so it can't drift from what was actually sent.
export const FROZEN_SCENE_LINE = "The entire scene is frozen; hold positions; nothing else moves.";

// MiniMax Video-01 Director's own bracket-command convention (not this feature's H3 Max endpoint, which doesn't
// document bracket tokens at all — the decision was to send it anyway, since it's free as plain text and the
// test's winning takes used it, but it's unverified for "move"'s actual endpoint). Left out: locked (nothing to
// bracket) and handheld (no steady direction to name).
const BRACKET: Partial<Record<CameraMoveType, (direction?: string) => string>> = {
  push: () => "[Push in]",
  pull: () => "[Pull back]",
  pan: d => `[Pan ${d === "left" || d === "right" ? d : "left"}]`,
  tilt: d => `[Tilt ${d === "up" || d === "down" ? d : "up"}]`,
  truck: d => `[Truck ${d === "left" || d === "right" ? d : "left"}]`,
  pedestal: d => `[Pedestal ${d === "up" || d === "down" ? d : "up"}]`,
  orbit: d => `[Orbit ${d === "left" || d === "right" ? d : "left"}]`,
  crane: d => `[Crane ${d === "up" || d === "down" ? d : "up"}]`,
  roll: d => `[Roll ${d === "left" || d === "right" ? d : "left"}]`,
};

// How a model wants the camera field's wording. "plain" is every model's wording from before this existed, so
// adding a style never changes a model that doesn't ask for one. "bracket" ("move", H3 Max): a bracket command in
// front of the same plain sentence. "timeline" ("reveal", Kling 4 Reference): the same sentence as one timed span,
// matching the hand-written 0-1s/1-3s convention Hero and Acting prompts already use (playbook 6.2).
export type CameraWordingStyle = "plain" | "bracket" | "timeline";

function plainSentence(camera: CameraMove): string {
  const verb = (VERB[camera.type] || VERB.locked)(camera.direction);
  const bits = [
    verb,
    camera.distanceM != null ? `${camera.distanceM}m` : camera.distance ? DISTANCE_WORD[camera.distance] : "",
    camera.speed ? SPEED_WORD[camera.speed] : "",
  ]
    .filter(Boolean)
    .join(", ");
  const easing = camera.easing ? `, ${EASING_WORD[camera.easing]}` : "";
  const hold = camera.hold ? ", then holds." : ".";
  return `${bits}${easing}${hold}`;
}

export function cameraToPrompt(
  camera: CameraMove | null | undefined,
  style: CameraWordingStyle = "plain",
  durationS?: number,
): string {
  if (camera && camera.override != null && camera.override.trim()) return camera.override.trim();
  if (!camera || !camera.type || camera.type === "locked") return "Locked off.";
  const sentence = plainSentence(camera);
  if (style === "bracket") {
    const bracket = BRACKET[camera.type]?.(camera.direction);
    return bracket ? `${bracket} ${sentence}` : sentence;
  }
  if (style === "timeline") {
    const span = durationS != null && durationS > 0 ? durationS : 5;
    return `0-${span}s: ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;
  }
  return sentence;
}
