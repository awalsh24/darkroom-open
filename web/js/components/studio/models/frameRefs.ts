// A frame's pictures on its prompt box (the "Sent with this frame" list before; simplified since — no more
// per-chip dropdown, no invented category words, and the frame's start and its continuity picture are chips here
// too, not separate controls beside the box). Every chip shows the picture's own name, inherited from whatever it
// already is elsewhere in the film: a location's name, a character's name, "Style reference" (the same word the
// picture itself is toggled with), "Start" for what the frame is drawn from. Start, Continuity and the shot's own
// location are always shown, picture or not, because clicking one is the only way into the list of what it can be —
// the same list that used to open from a button beside the box. Clicking the location chip moves the shot
// to a different location and rebases its picture there, the same as picking a setting from Start's own list
// (pickBase's "set:" entry) — this is just a second door to it, since people expect to change a shot's place from
// the chip that names it, not only from Start. Not every shot needs one at all (a macro, an insert with nothing
// behind it): its ✕ clears it back to no location, the same state a brand new shot starts in. Everything else comes
// off with ✕ too (a character, a prop, an extra reference, a continuity picture that's set); only a location's own
// views and the style reference stay locked, going by another setting entirely (the location strip, the
// style-reference toggle on the picture). Extra references the frame won't send still show, marked.
import { castOf, nameOf, shotCharIds } from "/shared/cast.js";
import { attachChoices, attachFile, sheetRefId } from "/shared/attach.js";
import { baseFile, baseName, baseOf, baseOptions, contRef, numberOf } from "/shared/frames.js";
import { baseGroups, type Choice, type Group } from "../../Picker.js";
import {
  addShotRef,
  pickBase,
  removeShotRef,
  setContRef,
  setShotRefCaption,
  uploadShotRef,
} from "../../frameActions.js";
import { clearShotLocation, toggleCharacter, toggleProp } from "../../../workspace/actions.js";
import type { Film, Location, Shot } from "../../../../../shared/types.js";
import type { RefChip } from "../PromptComposer.js";
import type { StudioRefs } from "../model.js";

interface Sent {
  chip: RefChip;
  remove?: () => void;
}

const hasCont = (s: Shot) => !!s.contRef && s.contRef !== "none";
const cleanLabel = (label: string) => (label || "Picture").replace(/^the |^your /, "").replace(/ still$/, "");

// What this frame starts from: always a chip, picture or not, since clicking it is the only way to choose one.
// baseName() assumes there's a real base picture to name (every other caller only reaches it once baseFile() has
// already found one), so a base with nothing to show yet (a fresh "new image", or one waiting on an earlier shot)
// is named from the picker's own option instead, never from baseName's fallback, which would otherwise just repeat
// whatever this shot's location happens to be called. Its ✕, when there's a picture to clear, resets it to a new
// image, same as every other chip's ✕ clears what it names.
function startChip(p: Film, s: Shot): Sent {
  const file = baseFile(p, s),
    base = baseOf(s),
    options = baseOptions(p, s);
  const name = file ? baseName(p, s, base) : options.find(o => o.v === base)?.label || "A new image";
  return {
    chip: {
      key: "base",
      file,
      name: cleanLabel(name),
      locked: !file,
      noCaption: true,
      pick: {
        groups: baseGroups(options),
        current: base,
        label: "What this picture starts from",
        onPick: v => pickBase(s.id, v),
      },
    },
    remove: file ? () => pickBase(s.id, "new") : undefined,
  };
}

// The choices for this frame's continuity picture, mirroring what the old "Continuity" dropdown offered: none, the
// shot right before, or any earlier one. null: there's no earlier shot to carry anything forward from.
function contPick(p: Film, s: Shot): { current: string; choices: Choice[] } | null {
  const i = p.shots.findIndex(x => String(x.id) === String(s.id));
  if (i <= 0) return null;
  const v = hasCont(s) ? (s.contRef as string) : "none",
    earlier = p.shots
      .slice(0, i)
      .map((x): Choice => ({ v: `shot:${x.id}`, label: `Shot ${numberOf(p, x)}`, thumb: x.frame?.file || null })),
    choices: Choice[] = [
      { v: "none", label: "None" },
      { v: "prev", label: "The shot before", thumb: p.shots[i - 1]?.frame?.file || null },
      ...earlier,
    ];
  if (!choices.some(o => o.v === v)) {
    const other = p.shots.find(x => `shot:${x.id}` === v);
    choices.push({ v, label: other ? `Shot ${numberOf(p, other)} (after this one)` : "A deleted shot" });
  }
  return { current: v, choices };
}

// The moment this frame carries forward, if any. null when there's nothing to offer (the first shot), or when it's
// the same file as the start picture: the engine sends that once, as the base, so it doesn't also get a chip here.
function continuityChip(p: Film, s: Shot, baseF: string | null): Sent | null {
  const pick = contPick(p, s);
  if (!pick) return null;
  const cont = hasCont(s) ? contRef(p, s) : null;
  if (cont && cont.file === baseF) return null;
  const groups: Group[] = [["", pick.choices]];
  return {
    chip: {
      key: "cont",
      file: cont?.file || null,
      name: cont?.label || "No continuity picture yet",
      tag: cont ? undefined : "None yet",
      noCaption: true,
      locked: !cont,
      pick: { groups, current: pick.current, label: "Continuity picture", onPick: v => setContRef(s.id, v) },
    },
    remove: cont ? () => setContRef(s.id, "none") : undefined,
  };
}

// Every location with a still, for the shot's own location chip's "Change location" picker: picking one
// moves the shot there and rebases its picture on that location's still, the same as pickBase's "set:" entry
// (frameActions.ts), reusing Start's own mechanism rather than inventing a second way to do the same thing.
function locationPick(p: Film, loc: Location): { current: string; choices: Choice[] } {
  const choices = p.locations
    .filter(l => l.still.file)
    .map((l): Choice => ({ v: `set:${l.id}`, label: l.name, thumb: l.still.file }));
  return { current: `set:${loc.id}`, choices };
}

function describe(p: Film, s: Shot, file: string): Sent {
  const ref = s.refs.find(r => r.file === file),
    loc = p.locations.find(l => l.still.file === file);
  if (loc && loc.id === s.loc && !ref) {
    const { current, choices } = locationPick(p, loc);
    return {
      chip: {
        key: `loc:${loc.id}`,
        file,
        name: loc.name,
        noCaption: true,
        pick: { groups: [["", choices]], current, label: "Change location", onPick: v => pickBase(s.id, v) },
      },
      // Not every shot needs a location at all (a macro on an eye, an object with nothing behind it): the ✕ clears
      // it back to that state, same as a brand new shot starts in.
      remove: () => clearShotLocation(s),
    };
  }
  if (ref)
    return {
      chip: { key: file, file, name: loc ? loc.name : "Extra picture", caption: ref.caption || "" },
      remove: () => removeShotRef(s.id, file),
    };
  const c = castOf(p).find(x => x.sheet === file || (x.views || []).some(v => v.file === file));
  if (c)
    return {
      chip: { key: `char:${c.id}:${file}`, file, name: nameOf(c), noCaption: true },
      remove: () => toggleCharacter(s, String(c.id)),
    };
  const prop = (p.props || []).find(x => x.sheet === file);
  if (prop)
    return {
      chip: { key: `prop:${prop.id}`, file, name: prop.name, noCaption: true },
      remove: () => toggleProp(s, prop.id),
    };
  // Attached automatically, not by anything on this shot: the film's or shot's own style-match picture, for color
  // and rendering only (it comes off with "Stop using as style reference" on the picture itself, not here).
  if (p.styleRef && file === p.styleRef)
    return { chip: { key: `style:${file}`, file, name: "Style reference", locked: true, noCaption: true } };
  // One of this shot's location's own extra reference views (its "+ View" list), sent with every shot there.
  const locViewLoc = p.locations.find(l => l.id === s.loc),
    locView = locViewLoc && (locViewLoc.refs || []).find(v => v.file === file);
  if (locViewLoc && locView)
    return {
      chip: {
        key: `locview:${locViewLoc.id}:${file}`,
        file,
        name: locView.caption ? `${locViewLoc.name}: ${locView.caption}` : `${locViewLoc.name} view`,
        locked: true,
        noCaption: true,
      },
    };
  return { chip: { key: `extra:${file}`, file, name: "Extra picture", noCaption: true } };
}

// Every picture the frame sends now besides its start and continuity (handled above, always first), then the extra
// references it keeps but won't send.
function sentList(p: Film, s: Shot, skip: Set<string>): Sent[] {
  const now = p.meta?.refsNow?.[`kf:${s.id}`] || [],
    list = now.filter(r => !skip.has(r.file)).map(r => describe(p, s, r.file));
  for (const r of s.refs)
    if (!skip.has(r.file) && !list.some(x => x.chip.file === r.file)) {
      const x = describe(p, s, r.file);
      list.push({ ...x, chip: { ...x.chip, notSent: "Not sent: this frame copies a picture" } });
    }
  return list;
}

// A picture chosen from the film or dragged onto the box: a character joins the shot, a prop joins as the shot's prop
// (then drawn as exactly that object, on its zoomed and last frames too), anything else is an extra reference.
export function attachToShot(p: Film, s: Shot, v: string) {
  if (v.startsWith("sheet:")) {
    const id = v.slice(6);
    if (!shotCharIds(s).includes(id)) toggleCharacter(s, id);
    return;
  }
  const file = attachFile(p, sheetRefId(v));
  if (!file || s.refs.some(r => r.file === file)) return;
  const prop = (p.props || []).find(x => x.sheet === file);
  if (prop) {
    if (!s.props.includes(prop.id)) toggleProp(s, prop.id);
  } else addShotRef(s.id, file);
}

export function frameRefs(p: Film, s: Shot): StudioRefs {
  const base = startChip(p, s),
    cont = continuityChip(p, s, base.chip.file),
    skip = new Set([base.chip.file, cont?.chip.file].filter((x): x is string => !!x));
  const list = [base, ...(cont ? [cont] : []), ...sentList(p, s, skip)],
    id = String(s.id);
  return {
    chips: list.map(x => x.chip),
    onRemove: key => list.find(x => x.chip.key === key)?.remove?.(),
    onCaption: (file, caption) => setShotRefCaption(id, file, caption),
    captionHint: "What to take from it, e.g. the photo and where it's pinned",
    groups: attachChoices(
      p,
      { kind: "kf", id },
      list.flatMap(x => x.chip.file || []),
    ),
    onAdd: v => attachToShot(p, s, v),
    onUpload: f => uploadShotRef(id, f),
    drop: `shotref:${id}`,
  };
}
