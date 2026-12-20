// Rules shared by the server and the page, so both always agree on what a key frame starts from.
// Pure functions over the project object; no I/O.

import type {
  Clip,
  ContinuityKind,
  Film,
  Frame,
  Kind,
  Location,
  MatteCheck,
  Picture,
  RefFile,
  Shot,
  ShotStyle,
  Version,
  View,
} from "./types.js";
import { contSourceId, waitingOn } from "./continuity.js";
import { isMidKind, midIndexOf, midPredecessor } from "./clips.js";

// A picture's other versions, newest first: everything it has had besides the one in use.
export const earlierVersions = (frame: Frame): Version[] => frame.versions.filter(v => v.file !== frame.file).reverse();

export interface BaseOption {
  v: string;
  label: string;
  help: string;
  free?: boolean;
  group?: string;
  thumb?: string | null;
}

const idx = (p: Film, shot: Shot) => p.shots.findIndex(s => String(s.id) === String(shot.id));
export const prevOf = (p: Film, shot: Shot): Shot | null => {
  const i = idx(p, shot);
  return i > 0 ? p.shots[i - 1] : null;
};
export const numberOf = (p: Film, shot: Shot): number => idx(p, shot) + 1;
const locOf = (p: Film, shot: Shot) => p.locations.find(l => l.id === shot.loc);

// new      drawn fresh from the prompt
// zoom     crop of the previous frame, redrawn sharp following the prompt (push-ins)
// prev     previous frame as the base image, changed by the prompt
// prevEnd  the previous shot's own LAST frame as the base image, changed by the prompt (a cut that picks up where the clip ended)
// loc      location still as the base image, changed by the prompt
// copyPrev exactly the previous frame (free, stays linked)
// copyLoc  exactly the location still (free, stays linked)
// shot:<id>     an earlier shot's first frame as the base, changed by the prompt (back to an earlier camera)
// shotEnd:<id>  a shot's own last frame as the base, changed by the prompt (an earlier shot's, or this shot's own:
//               draw the opening from where the clip ends, same camera)
export const refOf = (base?: string | null) => {
  const m = /^(shot|shotEnd):(.+)$/.exec(base || "");
  return m ? { id: m[2], end: m[1] === "shotEnd" } : null;
};
const byId = (p: Film, id: string) => p.shots.find(s => String(s.id) === String(id));
const REUSE: Record<string, string> = { location: "copyLoc", zoom: "zoom", previous: "prev" };
export function baseOf(shot: Pick<Shot, "base" | "reuse">): string {
  if (shot.base) return shot.base;
  return REUSE[shot.reuse || ""] || "new";
}

export function baseFile(p: Film, shot: Shot, base: string = baseOf(shot)): string | null {
  const prev = prevOf(p, shot),
    loc = locOf(p, shot);
  if (["prev", "copyPrev", "zoom"].includes(base)) return (prev && prev.frame && prev.frame.file) || null;
  if (base === "prevEnd") return (prev && prev.endFrame === "own" && endFile(prev)) || null;
  if (["loc", "copyLoc"].includes(base)) return (loc && loc.still && loc.still.file) || null;
  const r = refOf(base),
    s = r && byId(p, r.id);
  if (r && s) return (r.end ? s.endFrame === "own" && endFile(s) : s.frame && s.frame.file) || null;
  return null;
}

// What a base picture is called, for labels and prompts: "shot 5's last frame", "this shot's last frame".
export function baseName(p: Film, shot: Shot, base: string = baseOf(shot)): string {
  const r = refOf(base);
  if (r) {
    const s = byId(p, r.id);
    const who = s && String(s.id) === String(shot.id) ? "this frame's" : `frame ${s ? numberOf(p, s) : "?"}'s`;
    return `${who} ${r.end ? "last frame" : "picture"}`;
  }
  const n = numberOf(p, shot) - 1;
  return base === "prevEnd"
    ? `frame ${n}'s last frame`
    : ["prev", "copyPrev", "zoom"].includes(base)
      ? `frame ${n}'s picture`
      : stillLabel(locOf(p, shot));
}
// "the Boy's room still", but "The other world still", never "the The other world still".
export const stillLabel = (loc?: Location | null): string => {
  const n = (loc && loc.name) || "location";
  return /^the\s/i.test(n) ? `${n} still` : `the ${n} still`;
};

export function baseMissing(p: Film, shot: Shot, base: string = baseOf(shot)): string {
  if (["prev", "copyPrev", "zoom"].includes(base) && !baseFile(p, shot, base))
    return `Frame ${numberOf(p, shot) - 1} needs a picture first.`;
  if (base === "prevEnd" && !baseFile(p, shot, base))
    return `Frame ${numberOf(p, shot) - 1} needs its last frame first.`;
  if (["loc", "copyLoc"].includes(base) && !baseFile(p, shot, base))
    return `The ${locOf(p, shot)?.name || "location"} still isn't set yet.`;
  if (refOf(base) && !baseFile(p, shot, base)) {
    const n = baseName(p, shot, base);
    return `${n[0].toUpperCase()}${n.slice(1)} doesn't exist yet.`;
  }
  return "";
}

// "Waiting on shot 8" while a picture this frame builds on or references isn't approved yet; "" when it can be made.
// A copy never waits: it's free and stays linked, so it follows the picture it copies.
export function waitingText(p: Film, shot: Shot): string {
  const w = !isCopy(baseOf(shot)) && waitingOn(p, shot);
  return w ? `Waiting on shot ${numberOf(p, w.shot)}${w.end ? "'s last frame" : ""}` : "";
}

// An angle waits on its main setting's picture being approved, the same way a frame waits on an earlier
// shot's approved picture before continuing its camera: a new angle has to match the real, final place, not a
// draft that might still change.
export function locWaitingText(p: Film, l: Location): string {
  const main = l.set && p.locations.find(x => x.id === l.set);
  return main && main.still.status !== "approved" ? `Waiting on "${main.name}"` : "";
}

export const isCopy = (base?: string | null): boolean => base === "copyPrev" || base === "copyLoc";
export const dependsOnPrevious = (base: string): boolean =>
  ["prev", "prevEnd", "copyPrev", "zoom"].includes(base) || !!refOf(base);
// Bases that are a picture to edit (the model keeps its camera and changes what the prompt says).
export const editsPicture = (base: string): boolean => ["prev", "prevEnd", "loc"].includes(base) || !!refOf(base);

// The picture this frame was built on has changed since (e.g. the previous shot's last frame was redone).
export function baseChanged(p: Film, shot: Shot): boolean {
  const f: Partial<Frame> = shot.frame || {};
  if (!f.file || !f.baseUsed || !f.base || f.base !== baseOf(shot) || isCopy(f.base)) return false;
  const now = baseFile(p, shot, f.base);
  return !!now && now !== f.baseUsed;
}

export function baseOptions(p: Film, shot: Shot): BaseOption[] {
  const prev = prevOf(p, shot),
    loc = locOf(p, shot),
    n = prev ? numberOf(p, prev) : 0,
    o: BaseOption[] = [];
  o.push({
    v: "new",
    label: "A new image",
    help: "Drawn fresh from the prompt, using your character sheet and the location references.",
  });
  if (prev && prev.endFrame === "own")
    o.push({
      v: "prevEnd",
      label: `Frame ${n}'s last frame, changed by this prompt`,
      help: `Picks up exactly where shot ${n}'s clip ends: its last frame is the base, and this prompt changes the camera angle or what happens next. The character stays where they ended up.`,
    });
  if (prev)
    o.push({
      v: "zoom",
      label: `Zoom in on frame ${n} (push-in)`,
      help: `Crops shot ${n}'s picture where you point, then redraws it sharp following this prompt. Positions are locked by the crop.`,
    });
  if (prev)
    o.push({
      v: "prev",
      label: `Frame ${n}'s picture, changed by this prompt`,
      help: `Uses shot ${n}'s picture as the base and changes only what this prompt describes, like a camera that moved or a new pose.`,
    });
  if (loc)
    o.push({
      v: "loc",
      label: `The ${loc.name} still, changed by this prompt`,
      help: "Uses the location still as the base picture and adds what this prompt describes.",
    });
  if (prev)
    o.push({
      v: "copyPrev",
      label: `Frame ${n}'s picture, unchanged`,
      free: true,
      help: `Exactly the same picture as shot ${n}; the movement happens in the clip. Stays in sync if shot ${n} changes.`,
    });
  if (loc)
    o.push({
      v: "copyLoc",
      label: `The ${loc.name} still, unchanged`,
      free: true,
      help: "This shot opens on exactly the location still. Stays in sync if the still changes.",
    });
  // This shot's own last frame: draw the opening from where the clip ends (same camera, she's earlier in the action).
  if (shot.endFrame === "own")
    o.push({
      v: `shotEnd:${shot.id}`,
      label: "This frame's own last frame, changed by this prompt",
      help: "Draws this shot's opening from its own last frame: the same camera and set, with the character moved to where the action starts.",
    });
  // Any other frame's picture or last frame, wherever it is in the film and whatever its setting.
  p.shots.forEach(s => {
    if (String(s.id) === String(shot.id) || (prev && String(s.id) === String(prev.id))) return;
    const m = numberOf(p, s);
    if (s.frame && s.frame.file)
      o.push({
        v: `shot:${s.id}`,
        group: "Frames",
        thumb: s.frame.file,
        label: `Frame ${m}: ${s.label || ""}`.trim(),
        help: `Frame ${m}'s picture is the base (its camera); this prompt changes what's happening.`,
      });
    if (s.endFrame === "own" && endFile(s))
      o.push({
        v: `shotEnd:${s.id}`,
        group: "Frames",
        thumb: endFile(s),
        label: `Frame ${m}'s last frame: ${s.label || ""}`.trim(),
        help: `Frame ${m}'s camera at the moment its clip ends is the base; this prompt changes what's happening.`,
      });
  });
  // Any other setting: choosing one moves this frame into that setting and starts from its picture.
  realSettings(p).forEach(l => {
    if (l.id === shot.loc || !(l.still && l.still.file)) return;
    o.push({
      v: `set:${l.id}`,
      group: "Settings",
      thumb: l.still.file,
      label: l.name,
      help: `Moves this frame into the "${l.name}" setting: its picture is the base and this prompt adds what's happening.`,
    });
  });
  // Pictures for the basic choices, so every row in the picker shows what it starts from.
  const thumbOf = (v: string) =>
    v === "prevEnd"
      ? endFile(prev)
      : ["prev", "zoom", "copyPrev"].includes(v)
        ? prev && prev.frame && prev.frame.file
        : ["loc", "copyLoc"].includes(v)
          ? loc && loc.still && loc.still.file
          : v === `shotEnd:${shot.id}`
            ? endFile(shot)
            : null;
  for (const x of o)
    if (!x.group) {
      x.group = "Start";
      x.thumb = thumbOf(x.v) || null;
    }
  return o;
}

// A shot's own last frame is a full frame (kind "end"): s.end, made from s.endPrompt.
export const endFile = (s?: Shot | null): string | null => (s && s.end && s.end.file) || null;
// The text a picture is made from: a last frame's is the shot's endPrompt; a middle frame's own prompt lives on
// itself (no sibling item field to hold it, unlike kf/end).
export const promptOf = (kind: Kind, item: Picture): string =>
  (kind === "end"
    ? (item as Shot).endPrompt
    : isMidKind(kind)
      ? (item as Shot).mid[midIndexOf(kind)]?.prompt
      : item.prompt) || "";

// The prompt box no longer matches the prompt that made the current image.
export function promptChanged(item: Picture, frame?: Frame | null, kind: Kind = "kf"): boolean {
  return !!(
    frame &&
    frame.file &&
    !frame.linked &&
    frame.promptUsed != null &&
    frame.promptUsed !== promptOf(kind, item)
  );
}

// A frame drawn from its prompt needs one. Copies reuse a picture; a zoom with a note can work from the note.
export function needsPrompt(
  kind: Kind,
  item: Picture,
  base: string = kind === "kf" ? baseOf(item as Shot) : "new",
): boolean {
  const shot = item as Shot;
  if (kind === "end") return !(shot.endPrompt || "").trim() && !(shot.motion || "").trim();
  if (isMidKind(kind)) return !(shot.mid[midIndexOf(kind)]?.prompt || "").trim() && !(shot.motion || "").trim();
  if (kind === "kf" && (isCopy(base) || (base === "zoom" && (shot.zoomNote || "").trim()))) return false;
  return !(item.prompt || "").trim();
}

// "Approve the frame before this one first" — a middle frame is staged from the real picture, not a guess of it
// (playbook 4.4's plate-then-character reasoning). "" when it can be made.
export function midWaitingText(shot: Shot, kind: Kind): string {
  if (!isMidKind(kind)) return "";
  const index = midIndexOf(kind),
    pred = midPredecessor(shot, index);
  if (!pred?.file)
    return index === 0
      ? "Make this shot's first frame first; middle frames are drawn from it."
      : `Make middle frame ${index} first; this one is drawn from it.`;
  if (pred.status !== "approved")
    return index === 0
      ? "Approve this shot's first frame first; middle frames are drawn from the real picture."
      : `Approve middle frame ${index} first; this one is drawn from the real picture.`;
  return "";
}

// Continuity reference: a picture of the previous shot, attached so a NEW angle keeps the story state
// (where she is, which side of things, pose, what's open) without copying its camera. Image models can't
// move a camera on a base image, so cuts to a new angle are drawn fresh and only told the state.
// Best source first: the real last frame of the previous clip (nothing invented), then that shot's own
// last frame, then its first frame.
// contRef "prev" points at the shot before; "shot:<id>" at any earlier shot (a returning character on a new camera).
export function contSource(p: Film, shot: Shot): Shot | null {
  const id = contSourceId(p.shots, idx(p, shot));
  return (id && byId(p, id)) || null;
}
export function contRef(p: Film, shot: Shot): { file: string; kind: ContinuityKind; label: string } | null {
  const prev = contSource(p, shot);
  if (!prev) return null;
  const n = numberOf(p, prev),
    c: Partial<Clip> = prev.clip || {},
    lf = c.lastFrame;
  if (c.file && lf && lf.from === c.file && lf.file)
    return { file: lf.file, kind: "clip", label: `clip ${n}, last frame` };
  const end = prev.endFrame === "own" ? endFile(prev) : null;
  if (end) return { file: end, kind: "end", label: `frame ${n}'s last frame` };
  if (prev.frame && prev.frame.file) return { file: prev.frame.file, kind: "first", label: `frame ${n}'s picture` };
  return null;
}
// A better or different continuity picture exists than the one this frame was made with.
export function contChanged(p: Film, shot: Shot): boolean {
  const f: Partial<Frame> = shot.frame || {};
  const prev = contSource(p, shot);
  if (!f.file || !f.contUsed || !prev) return false;
  const c = contRef(p, shot);
  if (prev && prev.clip && prev.clip.file && f.contKind !== "clip") return true; // a clip exists now: its real last frame is better
  return !!c && c.file !== f.contUsed;
}

// Why a picture is out of date, in words, for the banner over it. Empty when nothing changed.
// kind "kf" (shot key frame) or "loc" (location still).
export function changeReasons(p: Film, kind: Kind, item: Picture, frame?: Frame | null): string[] {
  if (!frame || !frame.file) return [];
  const out: string[] = [];
  const shot = item as Shot;
  if (!(kind === "kf" && isCopy(baseOf(shot))) && promptChanged(item, frame, kind)) out.push("The prompt was changed");
  const refs = refsChanged(p, kind, item, frame);
  if (refs) out.push(refs);
  if (kind !== "kf") return out;
  if (baseChanged(p, shot)) {
    const b = frame.base || undefined,
      loc = locOf(p, shot);
    const nm = baseName(p, shot, b);
    out.push(
      b === "loc"
        ? `The "${loc ? loc.name : "location"}" setting picture was changed`
        : `${nm[0].toUpperCase()}${nm.slice(1)} was changed`,
    );
  }
  const prev = contSource(p, shot);
  if (prev && contChanged(p, shot)) {
    const n = numberOf(p, prev);
    const clipIsBetter = prev.clip && prev.clip.file && frame.contKind !== "clip";
    // Once approved, the picture is locked in (playbook 7). A clip finishing elsewhere and becoming a better
    // continuity reference doesn't make THIS approved frame wrong - only the next frame that references the same
    // moment benefits from it - so, unlike the picture it referenced actually changing (below), it's never a
    // reason to flag an approved frame (a past bug: approval was lost the moment an earlier shot's clip rendered).
    if (!(clipIsBetter && frame.status === "approved"))
      out.push(
        clipIsBetter
          ? `Clip ${n} now exists, a better reference for where the character is`
          : `Frame ${n}'s picture was changed`,
      );
  }
  return out;
}

// Reference pictures added or removed since this picture was made (the base and continuity pictures have their own
// reasons above). Needs the server's meta.refsNow and the frame's refsUsed; pictures made before that was recorded
// say nothing.
export function refsChanged(p: Film, kind: Kind, item: Picture, frame: Frame): string {
  const shot = item as Shot;
  const now = p.meta && p.meta.refsNow && p.meta.refsNow[`${kind}:${item.id}`];
  // An approved picture is a deliberate choice: a later change to which pictures Darkroom attaches (plates now get
  // their main setting) doesn't make it out of date.
  if (frame.status === "approved") return "";
  if (!now || !Array.isArray(frame.refsUsed) || (kind === "kf" && isCopy(baseOf(shot)))) return "";
  const skip = new Set<string | null | undefined>([frame.baseUsed, frame.contUsed]);
  if (kind === "kf") {
    skip.add(baseFile(p, shot, baseOf(shot)));
    const c = contRef(p, shot);
    if (c) skip.add(c.file);
  }
  return refsDiff(
    frame.refsUsed.filter(r => !skip.has(r.file)),
    now.filter(r => !skip.has(r.file)),
  );
}

// The pictures now sent against the ones a picture was made with, said in a few words; "" when they're the same.
// Pictures and sheets both say it this way.
export function refsDiff(used: RefFile[], now: RefFile[]): string {
  const added = now.filter(r => !used.some(u => u.file === r.file)),
    removed = used.filter(r => !now.some(u => u.file === r.file));
  if (!added.length && !removed.length) return "";
  const names = (xs: RefFile[]) => xs.map(r => r.label).join(", ");
  return `Reference pictures changed (${[added.length ? `now also sent: ${names(added)}` : "", removed.length ? `no longer sent: ${names(removed)}` : ""].filter(Boolean).join("; ")})`;
}

// A shot's own style, from the film's plan.styles, in place of the film's style bible. null when it uses the film's.
export const shotStyle = (p: Film, shot?: Shot | null): ShotStyle | null =>
  (shot && shot.style && p.styles && p.styles[shot.style]) || null;
// The style a picture is drawn in, in place of the film's style bible: its own text, set in its prompt box,
// else the named style it uses. "" sends no style at all; null means the style bible.
export interface Styled {
  style?: string | null;
  ownStyle?: string | null;
}
export function pictureStyle(p: Film, item?: object | null): string | null {
  const x = (item || {}) as Styled; // a location has neither yet
  if (typeof x.ownStyle === "string") return x.ownStyle.trim();
  const named = x.style && p.styles && p.styles[x.style];
  return named ? String(named.image || "").trim() : null;
}
// The short style line a clip gets: its own style's, else the film's.
export function motionLine(p: Film, shot?: Shot | null): string {
  const own = shotStyle(p, shot);
  return String((own ? own.motion : p.motionStyle) || "").trim();
}

// The finished picture: the color-swapped copy (server/services/matte.js) while it still matches the original, so a
// regenerated or restored picture never shows an old copy. Generation always uses frame.file.
export const finalFile = (frame?: Frame | null): string | null =>
  !frame ? null : frame.matted && frame.matted.from === frame.file ? frame.matted.file : frame.file;
// The clip as the model made it, before any color swap.
export function rawClip(clip: Clip): string | null {
  const take = (clip.takes || []).find(t => t.file === clip.file);
  return (take && take.raw) || clip.file;
}
// What's wrong with a color swap, in words, from its measured check. "" when it looks clear.
const MIN_KEY_PCT = 0.1,
  MAX_LEFT_PCT = 0.5;
export function matteWarning(check?: MatteCheck | null): string {
  if (!check) return "";
  if (check.keyPct < MIN_KEY_PCT)
    return "The key color wasn't found in the original, so nothing was swapped. Check the character was drawn in it.";
  if (check.leftPct > MAX_LEFT_PCT)
    return "Some key color is left after the swap. Raise the matte's similarity, or look for a shaded area.";
  return "";
}

// Look cards are stored with the settings but belong to the Look step: no shot uses one, and nothing attaches one.
export const lookCards = (p: Film): Location[] => (p.locations || []).filter(l => l.anchor);
// Style frames (December v2) are stored with the settings too, but belong to their own step, after Locations: no
// shot uses one as a setting, and none of them ever show on the Locations step's own list. A style frame can have
// angles of its own (groupRoot below), so membership follows the group's root, not just a location's own flag.
export const isStyleFrameGroup = (p: Film, l: Location): boolean => !!l.styleFrame || !!groupRoot(p, l).styleFrame;
export const styleFrameLocs = (p: Film): Location[] =>
  (p.locations || []).filter(l => !l.anchor && isStyleFrameGroup(p, l));
// Every style frame group's root (the one carrying `styleFrame: true`), not its angles.
export const styleFrameRoots = (p: Film): Location[] => styleFrameLocs(p).filter(l => l.styleFrame);
// Done once at least one style frame is approved - the same bar `styleFrameReady` (plan-checks/context.ts) already
// uses elsewhere to unlock frame prompts, not "every one of them," since a throwaway variant never has to be kept.
export const styleFrameDone = (p: Film): boolean => styleFrameRoots(p).some(l => l.still.status === "approved");
// Real settings exclude a style frame's angles too, not just its flagged root (`!l.styleFrame` alone once missed
// an angle under one, since only the root ever carries the flag).
export const realSettings = (p: Film): Location[] =>
  (p.locations || []).filter(l => !l.anchor && !isStyleFrameGroup(p, l));
// A setting that heads its own group: it has no parent, or its parent is a look card, which the Settings list doesn't show.
export const mainSettings = (p: Film): Location[] =>
  realSettings(p).filter(l => !l.set || !realSettings(p).some(x => x.id === l.set));
// Each main setting with every plate under it, at any depth, in the order the frames use them, so a plate added later
// sits next to its frame (a past bug let frame 10's plate show up at the end instead). The whole set follows frame
// order, the main picture included (the main street picture once sat above frame 1's camera instead). Once the
// cards are arranged by hand, that arrangement wins (ui.settingsOrder); it's only the list, and never changes the shots.
function framesOrder(p: Film): Location[] {
  const all = realSettings(p),
    first = (id: string) => {
      const i = p.shots.findIndex(s => s.loc === id);
      return i < 0 ? Infinity : i;
    };
  const family = (l: Location): Location[] => [l, ...all.filter(x => x.set === l.id).flatMap(family)];
  const groups = mainSettings(p).map(m => family(m).sort((a, b) => first(a.id) - first(b.id)));
  const start = (g: Location[]) => Math.min(...g.map(l => first(l.id)));
  return groups.sort((a, b) => start(a) - start(b)).flat();
}
export function settingsInOrder(p: Film): Location[] {
  const list = framesOrder(p),
    mine = (p.ui && p.ui.settingsOrder) || [];
  const placed = mine.map(id => list.find(l => l.id === id)).filter((l): l is Location => !!l);
  return [...placed, ...list.filter(l => !placed.includes(l))];
}
// Style frames have no shot to order by (framesOrder above), so their order is just the arrangement set by hand
// (ui.styleFrameOrder), same convention as ui.settingsOrder, falling back to array order for ones not yet moved.
export function styleFramesInOrder(p: Film): Location[] {
  const list = styleFrameLocs(p),
    mine = (p.ui && p.ui.styleFrameOrder) || [];
  const placed = mine.map(id => list.find(l => l.id === id)).filter((l): l is Location => !!l);
  return [...placed, ...list.filter(l => !placed.includes(l))];
}
// The list of ids with one moved to just before or after another.
export function moveSetting(ids: string[], id: string, targetId: string, after: boolean): string[] {
  const rest = ids.filter(x => x !== id),
    at = rest.indexOf(targetId) + (after ? 1 : 0);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}
export const lookDone = (p: Film): boolean => lookCards(p).every(l => l.still && l.still.status === "approved");

// A location's group (from the editor): the location it's an angle of, followed up to the top.
export function groupRoot(p: Film, l: Location): Location {
  let at = l;
  for (let i = 0; i < 8 && at.set; i++) {
    const up = p.locations.find(x => x.id === at.set && !x.anchor);
    if (!up) break;
    at = up;
  }
  return at;
}

// A group's pictures: the main one first, then its angles in film order.
export const groupItems = (p: Film, all: Location[], root: Location): Location[] => [
  root,
  ...all.filter(l => l.id !== root.id && groupRoot(p, l).id === root.id),
];

// The views that have a picture: an empty one was just added and is never sent or attached.
export const madeViews = (views: View[] | undefined): (View & { file: string })[] =>
  (views || []).filter((v): v is View & { file: string } => !!v.file);
