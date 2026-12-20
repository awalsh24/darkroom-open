// Rules for clips, shared by the server and the page. Pure functions; no I/O.
import type { CameraMoveType, ClipPricing, Film, Frame, Routes, Shot } from "./types.js";
import { castOf, charById, nameOf, shotCharIds } from "./cast.js";

// The camera move types Darkroom has: geometry only, never a look, story or film word. Push/pull are
// scale changes on the same line of sight, which an image model can draw as a last frame; every other type is real
// camera travel, which it can't (doc: "4. Designing shots" 4.3).
export const CAMERA_MOVE_TYPES = new Set<CameraMoveType>([
  "locked",
  "push",
  "pull",
  "pan",
  "tilt",
  "truck",
  "pedestal",
  "orbit",
  "crane",
  "roll",
  "handheld",
]);
export const CAMERA_TRAVEL_TYPES = new Set<CameraMoveType>([
  "pan",
  "tilt",
  "truck",
  "pedestal",
  "orbit",
  "crane",
  "roll",
  "handheld",
]);

// "shot:<id>" (shared/frames.ts refOf's syntax) is checked by prefix, not imported, to avoid a cycle: frames.ts
// already imports from this file.
export const hasEndFrame = (shot: Pick<Shot, "endFrame">): boolean =>
  shot.endFrame === "own" || /^shot:/.test(shot.endFrame || "");

// A shot's length, in seconds: the one range both the Frames/Animate seconds field (ShotFields.tsx) and the plan
// check (plan-checks/shots.ts) enforce, so a plan can't set a shot to a length that could never be set by hand.
export const MIN_SHOT_SECONDS = 1;
export const MAX_SHOT_SECONDS = 15;

// Darkroom's own ceiling on middle frames per shot ("3 is a constant, not a setting" — a model's
// own cap lives on its own entry, below this).
export const MAX_MID_FRAMES = 3;
const MID_KINDS = ["mid0", "mid1", "mid2"] as const;
export type MidKind = (typeof MID_KINDS)[number];
export const isMidKind = (k: unknown): k is MidKind => (MID_KINDS as readonly string[]).includes(k as string);
export const midIndexOf = (k: MidKind): number => MID_KINDS.indexOf(k);
export const midKindAt = (index: number): MidKind => MID_KINDS[index];

export const hasMidFrames = (shot: Pick<Shot, "mid">): boolean => !!shot.mid && shot.mid.length > 0;
// Every middle frame still wired into the clip's chain, in order. Unlinking one only skips it — the rest still send,
// so this is never a prefix cut ("unlinking a tile leaves only that frame out").
export const linkedMid = (shot: Pick<Shot, "mid">): Frame[] => (shot.mid || []).filter(f => f.chainLinked !== false);
// The picture a middle frame is drawn from: the start frame for the first one, the middle frame right before it
// for the rest (it always exists, since a middle frame is only ever added just after the one before it).
export function midPredecessor(shot: Pick<Shot, "frame" | "mid">, index: number): Frame {
  return index === 0 ? shot.frame : shot.mid[index - 1];
}

// A tier says what a shot needs; a route says which model does that job. A film can change any of them with plan.models.
export const DEFAULT_ROUTES: Routes = {
  standard: "fast",
  standardEnd: "endframe",
  hero: "hero",
  acting: "acting",
  camera: "camera",
  move: "move",
  reveal: "reveal",
};

// What is wrong with a film's choice of model per tier, in words; empty when every tier and model exists.
export function routeProblems(models: unknown, known: string[]): string[] {
  if (models == null) return [];
  if (typeof models !== "object" || Array.isArray(models)) return ["models must name a model per tier"];
  const out: string[] = [];
  for (const [tier, key] of Object.entries(models)) {
    if (!(tier in DEFAULT_ROUTES))
      out.push(`tier "${tier}" isn't one a film can route: use ${Object.keys(DEFAULT_ROUTES).join(", ")}`);
    if (!known.includes(String(key))) out.push(`model "${key}" isn't in the model list: use ${known.join(", ")}`);
  }
  return out;
}

// Which route a shot runs on. A still needs none. A Standard shot that must land on a last frame has its own route.
// "camera", "move" and "reveal" are read from shot.tier alone, set only by a plan or the UI's own tier switch — never
// inferred from shot.camera.type or cameraTravels(shot). A move type by itself must never land a shot on one of
// these tiers/models (the decision for camera, kept deliberately explicit since those models cost real money to run;
// the same rule extends to move and reveal).
export function routeOf(shot: Shot): keyof Routes | null {
  if (shot.tier === "still") return null;
  if (
    shot.tier === "hero" ||
    shot.tier === "acting" ||
    shot.tier === "camera" ||
    shot.tier === "move" ||
    shot.tier === "reveal"
  )
    return shot.tier;
  return hasEndFrame(shot) ? "standardEnd" : "standard";
}
// Which model a shot uses. A shot with any middle frame always resolves to the acting route's model, whatever its
// tier says: Kling 4 image-to-video is the one model Darkroom has wired to take middle keyframes, so a
// "move" or "reveal" shot that grows a middle frame generates on Kling 4, same as a "standard" or "hero" one would —
// routeOf itself stays tier-true (the quality switcher's radio state, and the label the UI shows before swapping it
// for "Kling 4 (middle frame)", both still need the real tier).
export function modelKey(shot: Shot, routes: Partial<Routes> = {}): string | null {
  if (shot.tier === "still") return null;
  const merged = { ...DEFAULT_ROUTES, ...routes };
  if (hasMidFrames(shot)) return merged.acting;
  // clipSheet: Kling 4 image-to-video (acting) has no subject/character reference parameter;
  // Kling 4 Reference-to-video (reveal) does, at the same price (server/config.ts), so a clipSheet shot on Acting
  // reroutes there instead. Kling 3 Pro (hero) already takes one natively (elements), so it stays put.
  if (shot.clipSheet && routeOf(shot) === "acting") return merged.reveal;
  const route = routeOf(shot);
  return route && merged[route];
}
// A route whose shots land on a last frame needs a model that takes one.
export const routeNeedsLastFrame = (route: keyof Routes, shots: Shot[]): boolean =>
  route === "standardEnd" || shots.some(s => routeOf(s) === route && hasEndFrame(s));
// A route whose shots carry middle frames needs a model with middleParam set (config.ts).
export const routeNeedsMiddleFrames = (route: keyof Routes, shots: Shot[]): boolean =>
  shots.some(s => routeOf(s) === route && hasMidFrames(s));

const lower = (s: unknown): string => String(s || "").toLowerCase();
// clipSheet: whether a shot's own motion words suggest a side, or a face, the first frame
// doesn't show - a turn/roll/spin, an entrance or reappearance, or a face growing from small to large (push-in,
// walking toward camera). Advice only; the plan check warns, never blocks (shots.ts) - a person's own eye on the real clip
// still decides. Never fires for noChar, inserts or a still (nothing to turn, or nothing moving to turn it).
const TURNS_TO_REVEAL = /\b(turns?|rolls?|spins?|swivels?|pivots?)\b\s+(to|around|away|back|his|her|its|toward)/;
const ENTERS_OR_REAPPEARS =
  /\b(enters?|re-?enters?|reappears?|emerges?|steps? (in|into|out)|comes? (in|out|back)|walks? (in|into|out))\b/;
const APPROACHES_CAMERA =
  /\b(walks?|steps?|moves?|comes?)\s+(toward|closer|nearer)\b|\bpush(es|ing)? in\b|\bcloses? in\b/;
export function needsClipSheet(shot: Pick<Shot, "motion" | "noChar" | "insert" | "tier">): boolean {
  if (shot.noChar || shot.insert || shot.tier === "still") return false;
  const t = lower(shot.motion);
  return TURNS_TO_REVEAL.test(t) || ENTERS_OR_REAPPEARS.test(t) || APPROACHES_CAMERA.test(t);
}
// Moves the export can fake from one flat picture. Orbits, cranes and tracking shots reveal new angles, so they need video.
const CAMERA = /\b(push(es|ing)? in|pull(s|ing)? (back|out)|dolly|dollies|zoom(s|ing)?|pans?|tilts?)\b/;
const MOVES_3D = /\b(orbits?|orbiting|cranes?|craning|tracks?|tracking|follows?|circles?|rises|rising)\b/;
const STILL =
  /\b(motionless|does not move|doesn't move|do not move|stands still|sits still|stays? still|holds? still|frozen|nothing (else )?moves)\b/;
const ACTION =
  /\b(moves?|drifts?|slides?|breathes?|breathing|walks?|walking|runs?|running|turns?|turning|opens?|snaps? open|reach(es)?|lifts?|raises?|grabs?|steps?|climbs?|punch(es)?|swings?|throws?|blinks?|nods?|smiles?|speaks?|flips?|presses?|pulls? (the|a|his|her)|falls?|jumps?|sits? down|stands? up)\b/;

// Only the camera moves and the subject holds still: the export can do this for free from the key frame.
export function cameraOnly(motion: string): boolean {
  const t = lower(motion);
  const actions = t.replace(new RegExp(STILL.source, "g"), " "); // "does not move" is not an action
  return CAMERA.test(t) && STILL.test(t) && !ACTION.test(actions) && !MOVES_3D.test(t);
}

const TRAVEL =
  /\b(walks?|walking|runs?|running|steps?|climbs?|crosses|crossing|heads?|moves?|drives?|rides?)\b[^.]{0,80}\b(to|toward|towards|into|onto|up to|across to|until)\b/;
const ARRIVE = /\b(reach(es|ing)?|arrives?|ends? (with|on|at|in) (him|her|them|his|her|one|both|the))\b/;

// The character has to end up somewhere specific. Without an end frame the model invents the path.
export function needsDestination(motion: string): boolean {
  const t = lower(motion);
  return !cameraOnly(t) && (TRAVEL.test(t) || ARRIVE.test(t));
}

// The character performs an action (not just the camera moving). Studios animate these pose to pose:
// the key frame is the first pose, a last frame is the end pose, and the model only fills in between.
const BODY =
  /\b(walks?|walking|runs?|running|turns? (around|away|toward|towards|to)|opens?|reach(es|ing)?|lifts?|raises?|grabs?|steps?|climbs?|punch(es|ing)?|kicks?|swings?|throws?|presses?|pulls?|pushes (the|a|open)|falls?|jumps?|sits? down|stands? up|kneels?|picks? up|flips?|strikes?|lunges?)\b/;
export function hasAction(motion: string): boolean {
  const t = lower(motion);
  if (!t.trim() || cameraOnly(t)) return false;
  return BODY.test(t.replace(new RegExp(STILL.source, "g"), " "));
}

// What a clip of this length costs on a model: models bill the next length they offer, at a price per second.
// A model priced by resolution takes the shot's res, else its default.
export function billFor(model: ClipPricing, dur: unknown, res?: string): { billed: number; cost: number } {
  const want = Math.max(1, Math.round(Number(dur) || 5));
  const billed = model.durations.find(d => d >= want) || model.durations[model.durations.length - 1];
  const rate = model.resolutions?.[res || model.defaultRes || ""] || model.perSecond;
  return { billed, cost: Math.round(billed * rate * 1000) / 1000 };
}

// How a shot moves, as one choice: a still held in the export, an animation from the
// key frame, or an animation that must land on an end frame. Stored as tier + endFrame so older projects still work.
export const modeOf = (shot: Shot): "still" | "end" | "animate" =>
  shot.tier === "still" ? "still" : hasEndFrame(shot) ? "end" : "animate";

// The camera itself travels to a new viewpoint during the clip (orbit, swoop, crane, track, pan). Push-ins and
// pull-backs on the same line of sight are only scale changes, which image models can draw; travel is not.
// Judged per sentence that names the camera, so "her chest rises" never counts.
const TRAVEL_VERB =
  /\b(orbits?|orbiting|cranes?|craning|tracks?|tracking|follows?|following|circles?|circling|rises|rising|swoops?|swooping|drops?|dropping|descends?|descending|flies|flying|dolly|dollies|pans?|panning|tilts?|tilting|whips?|sweeps?|arcs?|moves? (around|over|down|up|forward|behind))\b/;
export function cameraTravels(shot?: Shot | null): boolean {
  if (!shot) return false;
  // camera as data is read first; the regex over shot.motion stays only for plans that don't set it.
  if (shot.camera && shot.camera.type) return CAMERA_TRAVEL_TYPES.has(shot.camera.type);
  if (shot.camLocked) return false;
  const sentences = lower(shot.motion).split(/(?<=[.!?])\s+/);
  if (sentences.some(x => /\blocked[ -]off\b/.test(x))) return false;
  return sentences.some(x => /\bcamera\b/.test(x) && TRAVEL_VERB.test(x));
}

// The motion prompt has moved on from what the clip in use was made from, as a frame's own promptChanged.
export const motionChanged = (shot: Shot): boolean =>
  !!(shot.clip.file && shot.clip.motionUsed != null && shot.clip.motionUsed !== (shot.motion || ""));

// ---------- reference pictures for the "reveal" tier ----------
// A clipRefs token resolved to a real picture, for Kling 4 Reference-to-Video's flat image_urls list. A different
// syntax from shared/attach.ts's sheet:/loc:/file: convention on purpose: that one can't tell a prop from a
// character from a frame, and this needs to for the label and the "may copy its pose" warning below.
export interface ResolvedClipRef {
  file: string;
  label: string;
  warn?: string;
}
export function resolveClipRef(p: Film, ref: string): ResolvedClipRef | null {
  const m = /^(char|prop|loc|shot):(.+)$/.exec(ref);
  if (!m) return null;
  const [, kind, id] = m;
  if (kind === "char") {
    const c = charById(p, id);
    return c?.sheet ? { file: c.sheet, label: `${nameOf(c)}'s sheet` } : null;
  }
  if (kind === "prop") {
    const x = (p.props || []).find(y => y.id === id);
    return x?.sheet ? { file: x.sheet, label: `${x.name} (prop)` } : null;
  }
  if (kind === "loc") {
    const l = (p.locations || []).find(y => y.id === id);
    return l?.still.file ? { file: l.still.file, label: l.name } : null;
  }
  const s = (p.shots || []).find(y => String(y.id) === id);
  return s?.frame.file
    ? { file: s.frame.file, label: `shot ${p.shots.indexOf(s) + 1}'s frame`, warn: "may copy its pose and props" }
    : null;
}

// ---------- spoken lines (talking clips) ----------
// A shot's voiceover box already says who speaks and what ("GUARD: "Wait."", or two lines on one shot,
// "A: ... / B: ..." — editor.ts's own voice track reads it the same way). Until now the clip was generated with no
// idea those words were coming, so an on-screen mouth moved at random instead of shaping them. Parsed once here so
// the words a clip gets and the words Edit's voice track shows are always read the same way.
export interface SpokenLine {
  speaker: string; // as written ("EMPEROR", "BEAR")
  charId: string | null; // the cast id it matches, or null (narration, or no match)
  text: string;
  off: boolean; // the speaker was written "(off)": heard here, but not the one on screen
}
const VO_LINE = /^\s*([A-Za-z][\w .'-]{0,40}?)\s*(\(off\))?\s*:\s*["“]?(.+?)["”]?\s*$/i;
// Loosest-first name match, the same rule on both sides: the exact name, else a prefix either way ("Max" matches
// "The Maximus" and vice versa) — a leading "the" never counts.
function matchCast(p: Film, speaker: string): string | null {
  const cast = castOf(p).map(c => ({
      id: c.id,
      name: nameOf(c)
        .toLowerCase()
        .replace(/^the\s+/, ""),
    })),
    s = speaker.toLowerCase().replace(/^the\s+/, "");
  return (cast.find(c => c.name === s) || cast.find(c => c.name.startsWith(s) || s.startsWith(c.name)))?.id ?? null;
}
// One shot's vo field split into its separate lines.
export function spokenLines(p: Film, vo: string): SpokenLine[] {
  const out: SpokenLine[] = [];
  for (const part of String(vo || "").split(/\s+\/\s+/)) {
    const m = VO_LINE.exec(part);
    const text = (m ? m[3] : part).trim();
    if (!text || text === "—" || text === "-") continue;
    const speaker = m ? m[1].trim() : "Narrator";
    out.push({ speaker, charId: m ? matchCast(p, speaker) : null, text, off: !!(m && m[2]) });
  }
  return out;
}
// ElevenLabs v3 audio-direction tags ("BEAR: [quietly] Up you get.") are written straight into vo so
// the dialogue tool can hear them literally — but nothing outside that one call should ever see them: a video
// model asked to draw a talking mouth would try to say the tag itself, and a word count that counts it overstates
// how long the line actually takes to speak. `spokenLines` keeps `text` exactly as written (the dialogue tool
// needs the tags); every other reader strips them first.
export function stripTags(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
// Which of a shot's spoken lines the clip itself should say out loud: the character speaking is in the shot's own
// first-frame cast (shot.chars) and isn't marked "(off)", and the motion prompt doesn't already quote the line —
// never both a typed quote and an added one.
export function spokenOnScreen(p: Film, shot: Shot): SpokenLine[] {
  const chars = shotCharIds(shot),
    said = lower(shot.motion);
  return spokenLines(p, shot.vo).filter(
    l => l.charId && !l.off && chars.includes(l.charId) && !said.includes(lower(stripTags(l.text))),
  );
}
// The sentence(s) added to the motion prompt for those lines ("<name> says: "<line>""), so a talking clip is
// generated with the real words instead of a guessed, unmatched mouth shape.
export function dialogueAddition(p: Film, shot: Shot): string {
  // charId only ever comes from matchCast above, which only returns an id castOf(p) actually has.
  return spokenOnScreen(p, shot)
    .map(l => `${nameOf(charById(p, l.charId)!)} says: "${stripTags(l.text)}"`)
    .join(" ");
}
// How long a line needs at normal speaking pace — close enough for the plan check to catch a line a shot's own
// length can't fit, without pretending to time real speech. Always on the stripped text: a tag is direction, not
// a spoken word.
export const WORDS_PER_SECOND = 2.5;
export function secondsNeeded(text: string): number {
  return (stripTags(text).split(/\s+/).filter(Boolean).length || 0) / WORDS_PER_SECOND;
}
