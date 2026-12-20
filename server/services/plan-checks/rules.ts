// The wording the plan check looks for, and the limits it holds plans to.
import type { ProviderJson } from "../../lib/types.js";

export const COPY = new Set(["copyPrev", "copyLoc"]);
// Bases whose camera is already fixed by the picture they build on (playbook 4.2): a camera plate's "loc", "prev",
// "prevEnd" and "zoom" (a crop of the previous frame). "shot:<id>"/"shotEnd:<id>" (shared/frames.ts refOf) are
// checked separately since they're a prefix match, not a literal value.
export const CAMERA_FIXED_BASE = new Set(["loc", "prev", "prevEnd", "zoom"]);
// "camera", "move" and "reveal": a plan may set any of these explicitly; nothing
// in Darkroom picks them on its own (shared/clips.ts routeOf).
export const TIERS = new Set(["still", "standard", "hero", "acting", "camera", "move", "reveal"]);
export const wordCount = (t: ProviderJson) =>
  String(t || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
export const MAX_STYLE_WORDS = 12;
export const DESIGN_ITEMS = ["silhouette", "color", "asymmetry", "mark", "contrast", "prop"],
  EXTRA_DESIGN = ["silhouette", "prop"];
// What a motion asks of a model. Each model's entry in config.js says what it's strong and weak at.
export const TRAITS: Record<string, RegExp> = {
  hands: /\b(hands?|fingers?|grabs?|grips?|presses|pushes|picks? up|touch(es)?)\b/,
  faces:
    /\b(smiles?|smiling|grins?|grinning|frowns?|frowning|laughs?|laughing|scowls?|sneers?|cries|crying|expression)\b/,
};
export const has = (t: ProviderJson, re: ProviderJson) => re.test(t);
export const lower = (s: ProviderJson) => String(s || "").toLowerCase();

export const CAMERA_POS =
  /\b(\d+(\.\d+)?\s*(cm|m|km|centimet(er|re)s?|met(er|re)s?|kilomet(er|re)s?)\b|eye level|knee height|waist height|countertop height|clock height|bag height|ground level|two stories|overhead|top-down|from (the|a) (doorway|corner)|at the height of)/;
export const CAMERA_ANGLE =
  /\b(level|tilted|tilt|looking (straight|down|up|along|across|into|at)|side-on|square-on|straight on|top-down|high angle|low angle|faces? the front|facing)/;
export const PLACEMENT =
  /\b(left|right|cent(er|re) of the frame|middle of the frame|lower third|upper third|lower half|upper half|lower-middle|upper-middle)\b/;
export const SIZE =
  /\b(one-(half|third|quarter|fifth|sixth|eighth|tenth|fifteenth)|two-thirds|three-quarters|half|a third|quarter|\d+\s*percent)( of)? the frame('s)?/;
export const SCALE_OBJ =
  /\b(level with|the height of|as tall as|twice the height|taller than|smaller than|narrower than|the size of)\b/;
export const OUT_OF_FRAME =
  /(out of frame|out of the frame|only (his|her|their|the)? ?[\w\s-]{0,40} (are|is) in the frame|nothing (else )?of (him|her|them))/;
export const STATEFUL = /\b(switch|lamp|display|indicator|clock|screen|button)\b/;
// "on" alone is too common ("his finger on it"), so on-states must be phrased: switched on, is on, glows…
export const STATE =
  /\b(off|unlit|lit|glow(s|ing)?|dark|blink(s|ing)?|pressed|raised|switched on|turned on|(is|are) on|on position|lights? up)\b/;
export const COMPARED =
  /compared with (the previous shot's last frame|the previous shot|the location still|this shot's last frame|shot \d+'s (last frame|frame)):/;
export const MOTION_CAMERA = /\b(locked[ -]off|camera|static|fixed camera|held|overhead)\b/;
export const MOTION_END =
  /\b(ends?|until|stays?|remain(s)?|holds?|out of the (left |right |top |bottom )?(edge of the )?frame|lands?|stops?)\b/;

// Words that mean something to Claude and Darkroom but not to Gemini; in a prompt they only confuse it
// (seen once: "Camera plate drawn from words only" leaked into every plate prompt).
export const JARGON =
  /\b(camera plates?|drawn from words only|words only|playbook|plan check|darkroom|claude|set map|motionstyle|contref)\b/i;
