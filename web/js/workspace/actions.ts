// What the Frames and Animate workspace can do: pick the shot, open the side panel, and attach pictures from the bin.
// Everything here edits the film the same way the older pages did (edit() and the existing routes), so nothing new is
// sent to an image or video model.
import { castOf, MAIN, shotCharIds } from "/shared/cast.js";
import { isStyleFrameGroup } from "/shared/frames.js";
import { stepIndex, stepKey } from "/shared/steps.js";
import { edit, P, render, state, type PanelTarget } from "../store.js";
import { go } from "../navigate.js";
import { addShotRef, removeShotRef } from "../components/frameActions.js";
import { toast } from "../util.js";
import type { Film, Location, Shot } from "../../../shared/types.js";

// The shot Frames and Animate show: the one in the address, else the first that still needs work.
export function currentShot(p: Film = P()): Shot | null {
  if (!p.shots.length) return null;
  return (
    p.shots.find(s => String(s.id) === state.shot) ||
    p.shots.find(s => s.frame.status !== "approved" || (s.tier !== "still" && s.clip.status !== "approved")) ||
    p.shots[0]
  );
}

// The item selected on the Locations or Characters page ("loc:<id>", "char:<id>", "prop:<id>", "look").
export function pick(page: string, value: string) {
  state.pick = { ...state.pick, [page]: value };
  state.viewing = null; // another item opens on its own picture, not a view left open
  render();
}

export function openPanel(target: PanelTarget) {
  state.panel = target;
  state.viewing = null;
  render();
}
export function closePanel() {
  state.panel = null;
  render();
}

// The full page for an asset, remembering the way back to this step and shot.
export function openFullPage(target: PanelTarget) {
  const p = P(),
    loc = target.kind === "loc" ? p.locations.find(l => l.id === target.id) : null,
    page = target.kind === "loc" ? (loc && isStyleFrameGroup(p, loc) ? "style" : "locations") : "characters",
    here = stepKey(p.ui.step),
    shot = currentShot(p);
  state.panel = null;
  state.pick = { ...state.pick, [page]: `${target.kind}:${target.id}` };
  go(stepIndex(page), undefined, { back: { step: here, shot: shot ? String(shot.id) : null } });
}

export function goBack() {
  const b = state.back;
  if (!b) return;
  go(stepIndex(b.step), undefined, { shot: b.shot });
}

// ---------- attaching from the bin ----------
// A character is attached to a shot by being in it: its sheet and views go with the shot's frames.
export function toggleCharacter(s: Shot, charId: string) {
  const now = shotCharIds(s),
    next = now.includes(charId) ? now.filter(x => x !== charId) : [...now, charId];
  edit(
    () => {
      s.noChar = next.length === 0;
      // The lead alone is the default, so it's stored as "nobody listed".
      s.chars = next.length === 1 && next[0] === MAIN && castOf(P()).length === 1 ? [] : next;
    },
    { rerender: true },
  );
}

export function toggleProp(s: Shot, propId: string) {
  edit(
    () => {
      s.props = s.props.includes(propId) ? s.props.filter(x => x !== propId) : [...s.props, propId];
    },
    { rerender: true },
  );
}

// A location picture can be a reference on another shot's frame (sent with it), the shot's own location, or the
// picture the frame is drawn from ("Change this picture").
export function toggleLocationRef(s: Shot, l: Location) {
  if (!l.still.file) {
    toast(`"${l.name}" has no picture yet. Make it first.`);
    return openPanel({ kind: "loc", id: l.id });
  }
  if (s.refs.some(r => r.file === l.still.file)) return removeShotRef(s.id, l.still.file);
  addShotRef(s.id, l.still.file);
}

export function setShotLocation(s: Shot, locId: string) {
  edit(
    () => {
      s.loc = locId;
    },
    { rerender: true },
  );
}

// A shot doesn't need a location at all (an insert like a macro on an object, a close-up with nothing behind it):
// the ✕ on the shot's own location chip clears it back to that state, same as a brand new shot starts in.
export function clearShotLocation(s: Shot) {
  edit(
    () => {
      s.loc = "";
    },
    { rerender: true },
  );
}

// ---------- new assets ----------
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}`;

// A new angle of a location: a new picture in the same group, opened in the side panel to describe and make.
export function addAngle(groupId: string) {
  const p = P(),
    head = p.locations.find(l => l.id === groupId);
  if (!head) return;
  const id = newId("angle"),
    group = p.locations.filter(l => l.id === groupId || l.set === groupId),
    after = group[group.length - 1];
  edit(
    () => {
      p.locations.splice(p.locations.indexOf(after) + 1, 0, {
        id,
        name: `${head.name}: new angle`,
        desc: "",
        prompt: "",
        set: groupId,
        still: { file: null, status: "empty", versions: [] },
        refs: [],
      } as unknown as Location);
    },
    { rerender: true },
  );
  return id;
}

export function addLocation() {
  const p = P(),
    id = newId("location");
  edit(
    () => {
      p.locations.push({
        id,
        name: "New location",
        desc: "",
        prompt: "",
        set: null,
        still: { file: null, status: "empty", versions: [] },
        refs: [],
      } as unknown as Location);
    },
    { rerender: true },
  );
  return id;
}

// A new style frame (December v2): a location-shaped reference picture, flagged styleFrame so it stays off the
// Locations step's own list (shared/frames.ts realSettings) and shows on the Style Frame step instead.
export function addStyleFrame() {
  const p = P(),
    id = newId("style");
  edit(
    () => {
      p.locations.push({
        id,
        name: "New style frame",
        desc: "",
        prompt: "",
        set: null,
        styleFrame: true,
        chars: [],
        props: [],
        still: { file: null, status: "empty", versions: [] },
        refs: [],
      } as unknown as Location);
    },
    { rerender: true },
  );
  return id;
}

export function addCharacter() {
  const p = P(),
    id = newId("char");
  edit(
    () => {
      p.cast = [
        ...(p.cast || []),
        { id, name: "New character", desc: "", sheet: null, versions: [], locked: false, anchors: [], views: [] },
      ] as Film["cast"];
    },
    { rerender: true },
  );
  return id;
}
