// The single place where requests to the image and video models are assembled.
// Copy prompt, Generate, Update image and Animate all go through here, so what you copy is what gets sent.
import type { Character, Film, Kind, Location, Prop, SheetRef, Shot, View } from "../../shared/types.js";
import { template } from "./templates.js";
import { shotById, shotIndex } from "../services/projects.js";

import { formatOf } from "../../shared/format.js";
import { FAL, type VideoModel } from "../config.js";
import {
  dialogueAddition,
  isMidKind,
  linkedMid,
  midIndexOf,
  midPredecessor,
  modelKey,
  type ResolvedClipRef,
  resolveClipRef,
} from "../../shared/clips.js";
import { cameraToPrompt, FROZEN_SCENE_LINE } from "./camera-wording.js";
// The last line of every image prompt. Vertical frames also keep the action clear of the app's buttons and captions.
// A character or prop sheet is always 16:9, whatever the film's own format (it's a reference sheet, not a frame).
export const formatLine = (p: Film, kind?: ComposeKind) =>
  (kind === "sheet" || kind === "prop" ? "16:9" : formatOf(p)) === "9:16"
    ? "Format: 9:16 vertical portrait frame for phones. Compose for vertical: keep the subject and the key action in the middle of the frame and the upper two-thirds; the bottom fifth and the right edge will be covered by captions and buttons."
    : "Format: 16:9 widescreen landscape frame.";

import {
  baseOf,
  baseFile,
  baseMissing,
  baseName,
  editsPicture,
  refOf,
  contRef,
  contSource,
  endFile,
  stillLabel,
  pictureStyle,
  motionLine,
  madeViews,
} from "../../shared/frames.js";
import { layoutLine } from "../../shared/layout.js";
import { baseDep } from "../../shared/continuity.js";
import { shotChars, shotCharIds, charLabel, charWho, nameOf, charById } from "../../shared/cast.js";
import { attachFile, sheetRefParts } from "../../shared/attach.js";
export { baseOf, baseFile, baseMissing };

// A picture with its own style (a named one, or its own text): attached pictures give their content, never their look.
const ownStyled = (p: Film, item: ComposeItem) => pictureStyle(p, item) !== null;
// A shot with its own style: attached pictures give their content, never their look.
const OWN_STYLE = "Draw it in this frame's style, not the style of this picture";

export type ComposeKind = Kind | "sheet" | "prop";
export type ComposeItem = Shot | Location | Character | Prop;
export interface Ref {
  file: string | null;
  role: string;
  label: string;
}

// The style frame (December, a Location with styleFrame: true, shared/types.ts) is the authority that defines the
// look, never a consumer of the style reference it's the source of - it skips this regardless of what Film.styleRef
// currently points at.
const isStyleFrame = (item: ComposeItem) => !!(item as Partial<Location>).styleFrame;
const STYLE_REF_ROLE =
  "the style reference. Match its rendering, textures, materials, light and color grading exactly, but not its subject, layout, camera or composition";
// The film's one style reference (the approved style frame, or whatever has since been promoted with "Use as style
// reference"), sent to every kind of request once it exists - unless this picture already follows its own style,
// is the style frame itself, or would be attaching itself to itself. One place, so every kind gets the same wording.
function withStyleRef(p: Film, item: ComposeItem, self: string | null | undefined, out: Ref[]): Ref[] {
  if (
    p.styleRef &&
    p.styleRef !== self &&
    !isStyleFrame(item) &&
    !ownStyled(p, item) &&
    !out.some(r => r.file === p.styleRef)
  )
    out.push({ file: p.styleRef, role: STYLE_REF_ROLE, label: "the style reference image" });
  return out;
}

// Reference images, in the order they are attached, with the role the prompt gives each one.
export function refPlan(
  p: Film,
  kind: ComposeKind,
  item: ComposeItem,
  { mode = "new" }: { mode?: string } = {},
): Ref[] {
  const shot = item as Shot,
    place = item as Location;
  if (kind === "end") return composeEndFrame(p, shot).refs; // a last frame is drawn from its shot's first frame
  if (isMidKind(kind)) return composeMidFrame(p, shot, midIndexOf(kind)).refs;
  // A sheet sends what its attach list names (a prop's too: a character's toy figure can itself be a small figure of another character).
  if (kind === "sheet")
    return withStyleRef(p, item, (item as Character).sheet, sheetRefPlan(p, (item as Character).sheetRefs, CHAR_ROLES));
  if (kind === "prop")
    return withStyleRef(p, item, (item as Prop).sheet, sheetRefPlan(p, (item as Prop).sheetRefs, PROP_ROLES));
  if (kind === "loc" && place.anchor) return []; // a look card shows what the words alone produce
  if (kind === "kf" && place.touchUp && madeViews(place.refs).length)
    return madeViews(place.refs).map(r => ({ file: r.file, role: r.caption || "", label: r.caption || "" }));
  if (kind === "loc" && place.touchUp)
    return place.still.file
      ? [{ file: place.still.file, role: "the picture to improve", label: "this card's current picture" }]
      : [];
  const out: Ref[] = [];
  const add = (file: string | null | undefined, role: string, label: string) => {
    if (file && !out.some(r => r.file === file)) out.push({ file, role, label });
  };
  // A key frame or a location in its own style is not sent the film's style reference picture.
  const styled = (kind === "kf" || kind === "loc") && ownStyled(p, item),
    fit = (role: string) => (styled ? `${role}. ${OWN_STYLE}` : role);
  if (kind === "kf") {
    const loc = p.locations.find(l => l.id === shot.loc),
      base = baseOf(shot);
    const continuing = mode === "new" && editsPicture(base) && baseFile(p, shot, base);
    if (continuing)
      add(
        baseFile(p, shot, base),
        styled
          ? `the BASE IMAGE. This shot continues directly from it: keep who and what is in it and where they are, and change what the prompt below describes. ${OWN_STYLE}`
          : "the BASE IMAGE. This shot continues directly from it: keep the same character design, setting, time of day, lighting, colors and drawing style, and change only what the prompt below describes (camera distance, angle, pose, action)",
        baseLabel(p, shot, base),
      );
    // Only the characters this shot shows (shot.chars); shots with nobody in them (an object, an empty room) get
    // no character pictures at all, or the model puts the character in.
    const chars = shotChars(p, shot);
    for (const c of chars)
      if (c.sheet)
        add(
          c.sheet,
          styled
            ? `the character sheet${charWho(p, c)}, only for who this is. ${OWN_STYLE}`
            : shot.insert
              ? insertRole(p, c)
              : continuing && base !== "loc"
                ? `the character sheet${charWho(p, c)}, for the character's identity only. Render the character the way the base image does`
                : `the character sheet${charWho(p, c)}. Draw this exact character: same face, scars, build, proportions and clothing`,
          charLabel(p, c),
        );
    if (!shot.insert) chars.forEach(c => charViews(p, c).forEach(v => add(v.file, fit(v.role), v.label)));
    propRefs(p, shot).forEach(r => add(r.file, fit(r.role), r.label));
    if (!shot.insert && contWanted(p, shot, base)) {
      const cont = contRef(p, shot);
      if (cont) add(cont.file, fit(shot.contRef === "prev" ? CONT_ROLE : STATE_ROLE), cont.label);
    }
    if (loc && loc.still.file) add(loc.still.file, locRole(loc, shot, styled), stillLabel(loc));
    madeViews(loc?.refs).forEach((r, i: number) =>
      add(
        r.file,
        fit(`another view of the ${loc?.name}: ${r.caption || "same location"}. Keep everything consistent with it`),
        `${loc?.name} reference ${i + 1}${r.caption ? ` (${r.caption})` : ""}`,
      ),
    );
    // Reference pictures picked for this frame: another frame or setting, or an upload, each with what to take.
    (shot.refs || []).forEach((r, i: number) =>
      add(
        r.file,
        fit(
          `a reference picture${r.caption ? ` for ${r.caption}` : ""}. Match what it shows for that exactly; take the camera, framing and everything else from the prompt and the other pictures`,
        ),
        `reference ${i + 1}${r.caption ? ` (${r.caption})` : ""}`,
      ),
    );
  } else if (kind === "loc" && place.styleFrame) {
    // A style frame (December v2): built like a real frame, with whichever characters, props and real location
    // Claude picked, so they attach as actual pictures - the whole point of moving this step after Characters and
    // Locations - instead of the style frame re-describing them in its own words.
    const chars = shotChars(p, place);
    for (const c of chars)
      if (c.sheet)
        add(
          c.sheet,
          `the character sheet${charWho(p, c)}. Draw this exact character: same face, scars, build, proportions and clothing`,
          charLabel(p, c),
        );
    chars.forEach(c => charViews(p, c).forEach(v => add(v.file, v.role, v.label)));
    propRefs(p, place).forEach(r => add(r.file, r.role, r.label));
    const loc = place.loc ? p.locations.find(l => l.id === place.loc) : undefined;
    if (loc && loc.still.file)
      add(
        loc.still.file,
        "the approved location still. Keep its architecture, layout, palette and lighting; place people where this prompt says, not where they are in the still",
        stillLabel(loc),
      );
    madeViews(loc?.refs).forEach((r, i: number) =>
      add(
        r.file,
        `another view of the ${loc?.name}: ${r.caption || "same location"}. Keep everything consistent with it`,
        `${loc?.name} reference ${i + 1}${r.caption ? ` (${r.caption})` : ""}`,
      ),
    );
  } else {
    // Another camera on a set (set: "<main setting>"): the main setting's picture is attached so the place matches
    // (drawn from words only, the studio came out as a different room in every angle). The role and the prompt
    // both say the camera is new, so the picture is used for what the place looks like, not for its framing.
    // A reference card (anchor) as the parent is someone else's picture of the idea, not this film's place: only its layout.
    const main = place.set && p.locations.find(l => l.id === place.set);
    if (main && main.still && main.still.file)
      add(main.still.file, main.anchor ? REF_SET_ROLE : SET_ROLE, stillLabel(main));
    // What its prompt box attaches, as a sheet's list; an older film without one sends its views, as before.
    if (place.sheetRefs !== undefined)
      sheetRefPlan(p, place.sheetRefs, LOC_ROLES).forEach(r => add(r.file, r.role, r.label));
    else
      madeViews(place.refs).forEach((r, i: number) =>
        add(
          r.file,
          `an existing view of this same location: ${r.caption || "same place"}. Keep the architecture and layout consistent with it`,
          `${place.name} reference ${i + 1}`,
        ),
      );
  }
  const self = kind === "kf" ? shot.frame.file : place.still.file;
  return withStyleRef(p, item, self, out);
}

// What a sheet's attached picture is for when the list gives no role: by kind of entry (a location's id, "file:", "sheet:").
// prop: a "file:" entry that turns out to be a prop's sheet (attach.ts gives props no id prefix of their own, so
// they arrive the same way any other picture does); falls back to `file` where a context has nothing special to say.
interface SheetRoles {
  loc: string;
  file: string;
  sheet: string;
  prop?: string;
}
const CHAR_ROLES: SheetRoles = {
  loc: "a picture of this character. Keep who this is exactly, and how it is rendered; take the pose and layout from the prompt",
  file: "a reference picture. Match what it shows exactly; take who this character is from the prompt and the other pictures",
  sheet:
    "another character's finished sheet. Keep everything the words say this character shares with it exactly the same",
};
const PROP_ROLES: SheetRoles = {
  loc: "a picture of a place in the film, for this prop only. Keep everything the words say this prop shares with it exactly the same; draw the object alone",
  file: "a reference picture. Match what it shows exactly; take what this prop is from the prompt and the other pictures",
  sheet:
    "a character's finished sheet. Keep everything the words say this prop shares with it exactly the same; draw the object alone, never the character",
};

const LOC_ROLES: SheetRoles = {
  loc: "another place in the film, for this location only. Keep everything the words say this location shares with it; the prompt decides the camera",
  file: "an existing view of this same location. Keep the architecture and layout consistent with it",
  sheet:
    "a character's finished sheet, for this location only. Take only what the words say this location shares with it; draw no one from it",
  prop: "a prop's sheet, for this location only. Draw this exact object placed somewhere sensible in the scene, keeping its design exactly as shown; never draw a character from it",
};

// The pictures a character sheet or a prop sheet attaches, in its list's order, each with its role.
function sheetRefPlan(p: Film, list: SheetRef[] | undefined, roles: SheetRoles): Ref[] {
  return (list || []).flatMap((ref, i) => {
    const { id, role } = sheetRefParts(ref);
    // Any other picture in the film, or an upload, attached on the page — including a prop's sheet: attach.ts
    // gives props no id prefix of their own, so one arrives here the same way any other picture does.
    if (id.startsWith("file:")) {
      const file = attachFile(p, id);
      if (!file) return [];
      const prop = (p.props || []).find(x => x.sheet === file);
      return [
        {
          file,
          role: role || (prop && roles.prop) || roles.file,
          label: prop ? `${prop.name} (prop)` : `reference picture ${i + 1}`,
        },
      ];
    }
    if (id.startsWith("sheet:")) {
      const c = charById(p, id.slice("sheet:".length));
      return c && c.sheet ? [{ file: c.sheet, role: role || roles.sheet, label: `${nameOf(c)}'s sheet` }] : [];
    }
    const l = p.locations.find(x => x.id === id && x.still.file);
    return l ? [{ file: l.still.file as string, role: role || roles.loc, label: stillLabel(l) }] : [];
  });
}
export const REF_SET_ROLE =
  "a reference picture for this place. Take its layout, scale, shapes and materials from it; the prompt decides the light, the colors and who is in it";

export const SET_ROLE =
  "the same place, drawn earlier from a different camera. Use it ONLY for what the place looks like: the walls, objects, materials, colors and light, so everything matches. Do NOT copy its camera, framing or composition: draw the place from the new camera the prompt describes";

// Extra character views (side, back, expressions): identity only, never the pose or framing.
// c: the character (defaults to the lead).
export function charViews(p: Film, c = p.character) {
  const who = charWho(p, c),
    named = who ? `${nameOf(c)} ` : "";
  return madeViews(c.views).map((v, i: number) => ({
    file: v.file,
    role: `another view of the same character${who}${v.caption ? ` (${v.caption})` : ""}, for identity only: same face, build and clothing; take the pose and framing from the prompt, not from this picture`,
    label: `${named}character view ${i + 1}${v.caption ? ` (${v.caption})` : ""}`,
  }));
}

// Inserts (a boot, hands on a bag): the sheet is only for what the clothes look like. Full-body pictures
// (other character views, continuity references) are left off, because the model draws whatever figure it is shown.
export const INSERT_ROLE =
  "the character sheet, ONLY for what the character's skin, hands, feet and clothing look like. This shot is an insert: draw only the part of the character the prompt describes, at the size it describes; the rest of the body is out of frame. Never draw the whole figure";
const insertRole = (p: Film, c: Character) =>
  INSERT_ROLE.replace("the character sheet,", `the character sheet${charWho(p, c)},`);

// A continuity reference is sent unless the base picture already is that moment. "prev" keeps its older rule: never
// with a base picture from another shot or a copy.
function contWanted(p: Film, shot: Shot, base: string): boolean {
  if (base === "copyLoc") return false;
  if (shot.contRef === "prev") return !["prev", "prevEnd", "zoom", "copyPrev"].includes(base) && !refOf(base);
  const src = contSource(p, shot),
    i = p.shots.findIndex(s => String(s.id) === String(shot.id)),
    b = baseDep(p.shots, i);
  return !!src && !(b && b.id === String(src.id));
}

// An earlier moment in this set (contRef "shot:<id>"), for where people stand and how big they are.
export const STATE_ROLE =
  "the STATE reference: an earlier moment in this same place. Keep where each character stands in the set, their size against the set and its objects, their pose and what they hold. Do NOT copy its camera, viewpoint, framing or composition; this shot's camera is described in the prompt";

// The previous moment, for story state only. The camera of this shot comes from the prompt.
export const CONT_ROLE =
  "the CONTINUITY reference: the moment just before this shot. Keep the story state it shows: where the character is in the set, which side of each object they are on, their pose, what they hold, and what is open, knocked over, wet or lit. Do NOT copy its camera, viewpoint, framing or composition; this shot's camera is described in the prompt";

// What a shot takes from its location still. Close-ups and inserts take the look only, or the model
// redraws the establishing composition with a hand or a boot pasted in.
function locRole(loc: Location, shot: Shot, styled = false) {
  if (styled) return `the approved ${loc.name} still, only for what is in this place and where. ${OWN_STYLE}`;
  return shot.locUse === "look" || shot.insert
    ? `the approved ${loc.name} still, for this location's look only: its materials, colors, light and set dressing. This camera is somewhere else and much closer; do not copy the still's composition, viewpoint or framing`
    : `the approved ${loc.name} still. Keep its architecture, layout, palette and lighting. If it shows a person, place people where this prompt says, not where they are in the still`;
}
function baseLabel(p: Film, shot: Shot, base: string) {
  return baseName(p, shot, base);
}

// Prop sheets for the props a shot (or a style frame, which reuses this same `props` list) lists: the object's
// design only, never its position.
export function propRefs(p: Film, shot: { props?: string[] }): Ref[] {
  return (shot.props || [])
    .flatMap((id: string) => (p.props || []).filter(x => x.id === id && x.sheet))
    .map(x => ({
      file: x.sheet,
      role: `the prop sheet for the ${x.name}, for its design only. Wherever the ${x.name} appears, draw exactly this object: same shape, proportions, details and colors. Take where it is, its angle and how it is held from the prompt, not from this sheet`,
      label: `${x.name} prop sheet`,
    }));
}

// One identity reference per character/prop clipSheet sends. Prefers a character's own separate
// views over the one 16:9 sheet: that sheet crowds every angle (front, side, back, close-up) into a single flat
// picture, so sending it as both the frontal AND the "other angle" reference teaches a model nothing it couldn't
// already see from one copy. `frontal` is the view captioned "front" (or the first made view, if none is), `refs`
// the rest. A prop has no views at all, and a character with none made yet, so `sheetFellBack` stays true for
// both — the plan check (checkClipSheet, plan-checks/shots.ts) warns when that happens, since the prompt then
// carries no more than it would have without clipSheet at all.
export interface ClipSheetGroup {
  label: string;
  frontal: { file: string; label: string };
  refs: { file: string; label: string }[];
  sheetFellBack: boolean;
}
export function clipSheetGroups(p: Film, shot: Shot): ClipSheetGroup[] {
  if (!shot.clipSheet) return [];
  const chars = [
    ...new Map([...shotChars(p, shot), ...shotChars(p, shot, { end: true })].map(c => [c.id, c])).values(),
  ];
  const charGroups = chars
    .filter(c => c.sheet || madeViews(c.views).length)
    .map((c): ClipSheetGroup => {
      const label = charLabel(p, c),
        made = madeViews(c.views);
      if (!made.length)
        return {
          label,
          frontal: { file: c.sheet as string, label },
          refs: [{ file: c.sheet as string, label }],
          sheetFellBack: true,
        };
      const front = made.find(v => /\bfront\b/i.test(v.caption || "")) || made[0],
        rest = made.filter(v => v !== front);
      return {
        label,
        frontal: { file: front.file, label: `${label} (${front.caption || "front"})` },
        refs: (rest.length ? rest : [front]).map(v => ({ file: v.file, label: `${label} (${v.caption || "view"})` })),
        sheetFellBack: false,
      };
    });
  const propGroups = propRefs(p, shot).map((r): ClipSheetGroup => ({
    label: r.label,
    frontal: { file: r.file as string, label: r.label },
    refs: [{ file: r.file as string, label: r.label }],
    sheetFellBack: true,
  }));
  return [...charGroups, ...propGroups];
}

// The set map sentence for a shot, if its camera has been placed on the location's map.
export const shotLayout = (p: Film, shot: Shot, opts?: { him?: boolean }) =>
  layoutLine(
    p.locations.find(l => l.id === shot.loc),
    shot,
    opts,
  );
const withLayout = (p: Film, shot: Shot, body: string, opts?: { him?: boolean }) => {
  const l = shotLayout(p, shot, opts);
  return l ? `${body}\n\n${l}` : body;
};

const rolesLine = (refs: Ref[]) =>
  refs.length
    ? "Reference images, in the order attached: " +
      refs.map((r, i: number) => `(${i + 1}) ${r.role}.`).join(" ") +
      "\n\n"
    : "";
// A scene's own light and color (the red ending), on top of the style bible, for every frame in that scene.
const lookLine = (p: Film, item: Shot) =>
  (item.look || "").trim()
    ? `\n\nThis scene's look, on top of ${ownStyled(p, item) ? "this frame's style" : "the style bible"}: ${item.look.trim()}`
    : "";
// The film's style bible, or the picture's own style in place of it ("" from its prompt box: no style at all).
// December: once a style frame exists (p.styleRef set), the picture carries the look - every OTHER prompt sends
// only p.styleLimits (what a picture can't show on its own), never the full bible. The style frame's own prompt is
// the one exception: it's defining the look, not consuming it, so it always gets the full bible regardless.
function styleLine(p: Film, body: string, item: ComposeItem, what = "frame") {
  const own = pictureStyle(p, item);
  if (own !== null) return own ? `\n\nStyle for this ${what}, follow exactly: ${own}` : "";
  if (p.styleRef && !isStyleFrame(item))
    return p.styleLimits && p.styleLimits.trim()
      ? `\n\nWhat the picture can't show, follow exactly: ${p.styleLimits.trim()}`
      : "";
  return p.style && !body.includes(p.style.trim()) ? `\n\nStyle bible, follow exactly: ${p.style.trim()}` : "";
}

// A shot prompt's "Compared with the previous shot:" sentence (December: the rest of the prompt, the frame it
// builds on already shows, so only this sentence - what changes - ever reaches the base-editing templates).
function changeOf(prompt: string): string {
  const m =
    /Compared with (?:the previous shot's last frame|the previous shot|the location still|this shot's last frame|shot \d+'s (?:last frame|frame)):\s*([\s\S]+)$/i.exec(
      prompt || "",
    );
  return m ? m[1].trim() : "";
}

// mode: "new" (generate from the prompt and Start from), "edit" (small fix on the current image).
export function composeImage(
  p: Film,
  kind: ComposeKind,
  item: ComposeItem,
  { mode = "new", note = "" }: { mode?: string; note?: string } = {},
) {
  const shot = item as Shot,
    place = item as Location,
    who = item as Character;
  if (mode === "edit") {
    const others = refPlan(p, kind, item, { mode: "edit" });
    const current =
      kind === "kf"
        ? shot.frame.file
        : kind === "end"
          ? endFile(shot)
          : isMidKind(kind)
            ? shot.mid[midIndexOf(kind)]?.file || null
            : kind === "sheet" || kind === "prop"
              ? who.sheet
              : place.still.file;
    const prompt =
      template("image/edit.md", { note }) +
      (others.length
        ? "\n\nThe other attached images are references only: " +
          others.map((r, i: number) => `(${i + 2}) ${r.role}.`).join(" ")
        : "") +
      "\n\n" +
      formatLine(p, kind);
    return { prompt, refs: [{ file: current, role: "the image to edit", label: "the current image" }, ...others] };
  }
  // A touch-up is only its instruction: the style rules can fight the change (for example, they ask for a dark foreground).
  if (["loc", "kf"].includes(kind) && shot.touchUp)
    return { prompt: `${(shot.prompt || "").trim()}\n\n${formatLine(p)}`, refs: refPlan(p, kind, item, { mode }) };
  const refs = refPlan(p, kind, item, { mode });
  // A sheet follows the film's look like any other picture. The plan says who it is; the layout is shared unless it brings its own.
  const sheetText = kind === "sheet" || kind === "prop" ? (who.sheetPrompt || "").trim() : "";
  let body =
    kind === "prop"
      ? template("image/prop-sheet.md", { what: sheetText })
      : kind !== "sheet"
        ? (shot.prompt || "").trim()
        : who.sheetLayout === "own"
          ? sheetText
          : template("image/sheet.md", { who: sheetText });
  if (kind === "kf" && editsPicture(baseOf(shot)) && baseFile(p, shot)) {
    const change = changeOf(body),
      b = baseOf(shot);
    // An empty location still or an earlier picture with the same camera: the camera stays, the character is placed.
    // "continuation" (camera moves, nothing moves relative to the set) is for following on from the previous frame.
    const tpl =
      b === "prevEnd"
        ? "image/cut-from-end.md"
        : refOf(b) || b === "loc"
          ? "image/same-camera.md"
          : "image/continuation.md";
    body = template(tpl, { from: b === "loc" ? "the location still" : baseLabel(p, shot, b), change });
  }
  if (kind === "kf") body = withLayout(p, shot, body);
  return {
    prompt:
      rolesLine(refs) +
      body +
      styleLine(p, body, item, kind === "kf" ? "frame" : kind === "loc" ? "picture" : "sheet") +
      lookLine(p, shot) +
      "\n\n" +
      formatLine(p, kind),
    refs,
  };
}

// A view of a character or a location: drawn from its sheet or picture and a few words ("back view", "the
// reverse angle"), in its style. note: a small fix to the view as it is, as on any picture.
export type ViewOwner = "char" | "loc";
export function composeView(
  p: Film,
  owner: ViewOwner,
  item: Character | Location,
  view: View,
  { note = "" }: { note?: string } = {},
): { prompt: string; refs: Ref[] } {
  const c = item as Character,
    l = item as Location,
    name = owner === "char" ? nameOf(c) : l.name;
  const source: Ref =
    owner === "char"
      ? {
          file: c.sheet,
          role: `the character sheet of ${name}. Keep who this is exactly: face, build, hair, clothing, colors and how they are drawn`,
          label: `${name}'s sheet`,
        }
      : {
          file: l.still.file,
          role: `the picture of ${name}. The same place: keep its architecture, layout, materials, colors and light`,
          label: stillLabel(l),
        };
  if (note.trim())
    return {
      prompt:
        template("image/edit.md", { note: note.trim() }) +
        `\n\nThe other attached image is a reference only: (2) ${source.role}.\n\n` +
        formatLine(p),
      refs: [{ file: view.file, role: "the image to edit", label: "the current view" }, source],
    };
  const body = template(owner === "char" ? "image/char-view.md" : "image/loc-view.md", {
    name,
    view: (view.prompt || "").trim(),
  });
  return {
    prompt: rolesLine([source]) + body + styleLine(p, body, item, "picture") + "\n\n" + formatLine(p),
    refs: [source],
  };
}

// Zoom: image 1 is the crop made in the browser, so positions are locked. Prompt and character sheet still apply.
export function composeZoom(p: Film, shot: Shot) {
  const refs: Ref[] = [
    {
      file: null,
      role: "an enlarged crop of the previous frame. It is soft and pixelated. It fixes the composition: the framing and every object's position, size and outline",
      label: "the crop",
    },
  ];
  for (const c of shotChars(p, shot))
    if (c.sheet)
      refs.push({
        file: c.sheet,
        role: `the character sheet${charWho(p, c)}, for the character's face, build and clothing`,
        label: charLabel(p, c),
      });
  propRefs(p, shot).forEach(r => refs.push(r));
  withStyleRef(p, shot, baseFile(p, shot, "zoom"), refs);
  const body = template("image/zoom.md", { note: shot.zoomNote });
  return { prompt: rolesLine(refs) + body + styleLine(p, body, shot) + "\n\n" + formatLine(p), refs };
}

// The clip request, shaped for the model that makes it (confirmed by blind testing): motion prompt, the film's avoid list (else the
// shared default), start and optional end frame.
// override: a full replacement motion prompt (a retry uses the check's rewrite instead of tacking a fix on the end).
export function composeMotion(p: Film, shot: Shot, { override = "" }: { override?: string } = {}) {
  const end = endFrameFile(p, shot);
  // Only the frames still wired into the chain, in their stored order: no timing field exists to send, so order is
  // the only thing that reaches the model (the motion prompt carries the timing, in words).
  const mid = linkedMid(shot)
    .map(f => f.file)
    .filter((f): f is string => !!f);
  let prompt = (override || shot.motion || "").trim();
  if (end && !/end frame/i.test(prompt)) prompt += " The clip ends exactly on the end frame.";
  // A line this shot's own vo has someone on screen say, in its own words (playbook 6.2): folded into the action
  // text itself, not a separate wrapper sentence like the look or the camera line below, so it reads as part of
  // whatever beat the writer already described instead of floating after it.
  const dialogue = dialogueAddition(p, shot);
  if (dialogue) prompt += (prompt ? " " : "") + dialogue;
  // The film's look, in one sentence, on every clip: video models draw anything that ENTERS the frame (a hand, a
  // person, light) in their own default, photographic style unless told (a real clip: a photo-real hand).
  const look = motionLine(p, shot),
    model: Partial<VideoModel> = FAL.models[modelKey(shot, p.models) || ""] || {};
  // The camera as data, rendered into wording and spliced in camera-first for Kling-style models
  // (styleFirst) or camera-last for Seedance-style ones, matching the playbook's own per-model camera convention.
  // A "path" model (H3 Max) sends the move as real values (buildInput, camera-path.ts), not prose, so the
  // move-specific sentence would be redundant (or wrong) here; it gets the frozen-scene convention that research
  // actually used instead — unless a one-off override was typed in, which still wins outright either way
  // (cameraToPrompt's own rule, kept consistent rather than silently dropped for this one model).
  const camOverride = shot.camera?.override?.trim();
  const camStyle = model.cameraWordingStyle || "plain";
  const camWording = camOverride
    ? cameraToPrompt(shot.camera, camStyle, shot.dur)
    : model.cameraControl === "path"
      ? FROZEN_SCENE_LINE
      : shot.camera
        ? cameraToPrompt(shot.camera, camStyle, shot.dur)
        : "";
  // clipSheet: this shot's own character and prop sheets, for whichever models take an
  // identity reference (clipSheetGroups above). Chars from both the first and last frame, since a clip can
  // reveal someone who only appears partway through.
  const sheetGroups = clipSheetGroups(p, shot);
  // clipRefs ("reveal" only): resolved to real files, and named in a preamble sentence Darkroom writes
  // itself ("Reference pictures: @Image1 is …"), the same shape rolesLine already uses for image prompts — Claude's
  // own motion text never has to know the index a reference will land at. clipSheet's own references ride along on
  // the same list and the same @ImageN wording when this model is "reveal" (it has no separate elements parameter) —
  // every one of a character's own made views, not just the single sheet, deduped by file.
  const refs: ResolvedClipRef[] = model.refsParam
    ? [
        ...new Map(sheetGroups.flatMap(g => [g.frontal, ...g.refs]).map(r => [r.file, r])).values(),
        ...(shot.clipRefs || []).flatMap(r => {
          const found = resolveClipRef(p, r);
          return found ? [found] : [];
        }),
      ]
    : [];
  // elements ("hero" only): Kling 3 Pro's own subject-reference parameter, named @ElementN in the
  // prompt by fal's own convention (never @ImageN, to match how fal's docs tell Kling to read the prompt). One
  // entry per character/prop (its frontal view plus supporting angles), not one per file.
  const elements = model.elementsParam ? sheetGroups : [];
  const refsPreamble = refs.length
    ? "Reference pictures: " +
      refs.map((r, i) => `@Image${i + 1} is ${r.label}${r.warn ? ` (${r.warn})` : ""}.`).join(" ")
    : "";
  const elementsPreamble = elements.length
    ? "Character/prop references: " + elements.map((g, i) => `@Element${i + 1} is ${g.label}.`).join(" ")
    : "";
  const full = [
    refsPreamble,
    elementsPreamble,
    model.styleFirst ? look : "",
    model.styleFirst ? camWording : "",
    prompt,
    model.styleFirst ? "" : camWording,
    model.styleFirst ? "" : look,
    model.promptTail || "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    prompt: full,
    negative: (p.negative || "").trim() || template("video/negative.md"),
    start: shot.frame.file,
    end,
    mid,
    ...(refs.length ? { refs: refs.map(r => ({ file: r.file, label: r.label })) } : {}),
    ...(elements.length ? { elements: elements.map(g => ({ frontal: g.frontal, refs: g.refs })) } : {}),
  };
}

export function endFrameFile(p: Film, shot: Shot) {
  if (shot.endFrame === "own") return endFile(shot);
  // "shot:<id>": the clip lands on that shot's own first frame (refOf's chain-link syntax, folded in from the old
  // position-based "next" - see shared/types.ts EndFrameMode). Resolved by id, so a dangling reference (its target
  // deleted) just has no end frame, the same way a dangling `base` resolves to no base picture.
  const r = refOf(shot.endFrame);
  return (r && !r.end && shotById(p, r.id)?.frame.file) || null;
}

// The image for a shot's own end frame: the start frame redrawn at the end of the move.
export function composeEndFrame(p: Film, shot: Shot): { prompt: string; refs: Ref[] } {
  if (shot.touchUp)
    return {
      prompt: `${(shot.endPrompt || "").trim()}\n\n${formatLine(p)}`,
      refs: [{ file: shot.frame.file, role: "the picture to edit", label: "this frame's picture" }],
    };
  // When someone else ends the shot than starts it (the boy steps through and is the man), the start frame keeps the
  // camera and the set but not the character design: that comes from the end character's sheet.
  const swap = shotCharIds(shot, { end: true }).join() !== shotCharIds(shot).join();
  const refs: Ref[] = [
    {
      file: shot.frame.file,
      role: swap
        ? "the START frame of this clip. Draw the END frame of the same continuous shot: same camera, setting, lighting, colors and drawing style. The character changes: draw the character from the character sheet attached below, as the prompt describes, not the one in this frame"
        : "the START frame of this clip. Draw the END frame of the same continuous shot: same character design, setting, lighting, colors and drawing style",
      label: `frame ${shotIndex(p, shot.id) + 1}'s first frame`,
    },
  ];
  const loc = p.locations.find(l => l.id === shot.loc);
  // The last frame shows whoever ends the shot (shot.endChars), which can differ from the start (the boy who becomes the man).
  const chars = shotChars(p, shot, { end: true });
  for (const c of chars)
    if (c.sheet)
      refs.push({
        file: c.sheet,
        role: shot.insert
          ? insertRole(p, c)
          : `the character sheet${charWho(p, c)}, for the character's identity only. Render the character the way the start frame does`,
        label: charLabel(p, c),
      });
  if (!shot.insert) chars.forEach(c => charViews(p, c).forEach(v => refs.push(v)));
  propRefs(p, shot).forEach(r => refs.push(r));
  if (loc && loc.still.file)
    refs.push({
      file: loc.still.file,
      role:
        shot.locUse === "look" || ownStyled(p, shot)
          ? locRole(loc, shot, ownStyled(p, shot))
          : `the approved ${loc.name} still. Keep its architecture and layout`,
      label: stillLabel(loc),
    });
  madeViews(loc?.refs).forEach((r, i: number) =>
    refs.push({
      file: r.file,
      role: `another view of the ${loc?.name}: ${r.caption || "same location"}`,
      label: `${loc?.name} reference ${i + 1}`,
    }),
  );
  withStyleRef(p, shot, shot.frame.file, refs);
  const body = withLayout(p, shot, template("image/end-frame.md", { end: (shot.endPrompt || "").trim() }), {
    him: false,
  });
  return { prompt: rolesLine(refs) + body + styleLine(p, body, shot) + "\n\n" + formatLine(p), refs };
}

// The image for one of a shot's middle frames: the next pose in the chain, staged from the real picture
// right before it, the way a last frame is — no character swap (that's the end frame's own feature), since a middle
// frame shows the same cast as the start.
export function composeMidFrame(p: Film, shot: Shot, index: number): { prompt: string; refs: Ref[] } {
  const pred = midPredecessor(shot, index),
    predFile = pred?.file || null;
  const refs: Ref[] = predFile
    ? [
        {
          file: predFile,
          role: "the picture right before this moment in the same continuous shot. Draw the next pose: same character design, setting, lighting, colors and drawing style",
          label: index === 0 ? `frame ${shotIndex(p, shot.id) + 1}'s first frame` : `this shot's middle frame ${index}`,
        },
      ]
    : [];
  const loc = p.locations.find(l => l.id === shot.loc);
  const chars = shotChars(p, shot);
  for (const c of chars)
    if (c.sheet)
      refs.push({
        file: c.sheet,
        role: shot.insert
          ? insertRole(p, c)
          : `the character sheet${charWho(p, c)}, for the character's identity only. Render the character the way the earlier frame does`,
        label: charLabel(p, c),
      });
  if (!shot.insert) chars.forEach(c => charViews(p, c).forEach(v => refs.push(v)));
  propRefs(p, shot).forEach(r => refs.push(r));
  if (loc && loc.still.file)
    refs.push({
      file: loc.still.file,
      role:
        shot.locUse === "look" || ownStyled(p, shot)
          ? locRole(loc, shot, ownStyled(p, shot))
          : `the approved ${loc.name} still. Keep its architecture and layout`,
      label: stillLabel(loc),
    });
  madeViews(loc?.refs).forEach((r, i: number) =>
    refs.push({
      file: r.file,
      role: `another view of the ${loc?.name}: ${r.caption || "same location"}`,
      label: `${loc?.name} reference ${i + 1}`,
    }),
  );
  withStyleRef(p, shot, predFile, refs);
  const body = withLayout(p, shot, template("image/mid-frame.md", { pose: (shot.mid[index]?.prompt || "").trim() }), {
    him: false,
  });
  return { prompt: rolesLine(refs) + body + styleLine(p, body, shot) + "\n\n" + formatLine(p), refs };
}
