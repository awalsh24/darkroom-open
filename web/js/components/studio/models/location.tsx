// A location as the studio edits it: its picture is a frame (l.still), so making, approving and rejecting go
// through the picture routes, like a key frame's will. Under the picture: its group's angles, then its views (sent
// with every shot here). A look picture (anchor) shows what the style words alone draw, so it has no angles, attached
// pictures, own style or notes.
import { attachChoices, attachFile, attachName, locSheetRefs, sheetRefId, sheetRefParts } from "/shared/attach.js";
import {
  changeReasons,
  groupItems,
  groupRoot,
  isStyleFrameGroup,
  locWaitingText,
  needsPrompt,
  settingsInOrder,
  styleFramesInOrder,
} from "/shared/frames.js";
import { nameOf, shotChars } from "/shared/cast.js";
import { money } from "../../../util.js";
import { P, type PanelTarget } from "../../../store.js";
import { imageRate, ShapeWarn } from "../../picture.js";
import { deleteSetting } from "../../CardHead.js";
import {
  copyFix,
  copyPrompt,
  cropFrame,
  fixFrame,
  frameAct,
  keepPrompt,
  makeFrame,
  moveFrame,
  rejectFrame,
  revertPrompt,
  setStyleRef,
  uploadInto,
} from "../../frameActions.js";
import { frameWorking } from "../../../workspace/status.js";

import { SetMap } from "../../SetMap.js";
import { Dropdown } from "../../../ui/Dropdown.js";
import { pasteFromClipboard } from "../../../workspace/paste.js";
import { closePanel, openFullPage, openPanel, pick } from "../../../workspace/actions.js";
import { setLoc, uploadLocSheetRef } from "../../../steps/frames/Settings.js";
import { viewsGroup } from "./view.js";
import { openView } from "../viewActions.js";
import type { Film, Location, SheetRef } from "../../../../../shared/types.js";
import type { MoreItem } from "../MoreMenu.js";
import type { StudioModel, TileRowModel } from "../model.js";
import type { BulkItem } from "../BulkBar.js";

// Which location this one is an angle of: its group in the row, the strip and the bin. A style frame can only be
// an angle of another style frame, never a real location, and vice versa (isStyleFrameGroup), so the two groups'
// angles never cross.
function AngleOf({ film: p, loc: l }: { film: Film; loc: Location }) {
  const mine = isStyleFrameGroup(p, l);
  const others = p.locations.filter(
    x => !x.anchor && x.id !== l.id && groupRoot(p, x).id !== l.id && isStyleFrameGroup(p, x) === mine,
  );
  const own = "__own";
  return (
    <div className="f studio-angle-of">
      <span>Angle of</span>
      <Dropdown
        label="Angle of"
        value={l.set && others.some(x => x.id === l.set) ? l.set : own}
        onChange={v => setLoc(l.id, { set: v === own ? null : v })}
        options={[
          { value: own, label: mine ? "Its own style frame" : "Its own location" },
          ...others.map((x, i) => ({ value: x.id, label: x.name, divider: i === 0 })),
        ]}
      />
    </div>
  );
}

// Under a location's picture: its group's angles (each opens that location; adding one is the bottom pane's job,
// the same "+ angle" as Locations' own strip), then its views (each opens in the studio) and "+ View".
// open: the view open, if any.
export function locRow(p: Film, l: Location, inPanel: boolean, open: string | null): TileRowModel {
  const isStyle = isStyleFrameGroup(p, l),
    all = isStyle ? styleFramesInOrder(p) : settingsInOrder(p).filter(x => !x.anchor),
    root = groupRoot(p, l),
    go = (to: string) =>
      inPanel ? openPanel({ kind: "loc", id: to }) : pick(isStyle ? "style" : "locations", `loc:${to}`);
  return {
    label: "Angles and views",
    drop: `xref:${l.id}`,
    groups: [
      {
        key: "angles",
        tiles: groupItems(p, all, root).map(x => ({
          key: `loc:${x.id}`,
          file: x.still.file,
          label: x.id === root.id ? "Main" : x.name.replace(`${root.name}: `, ""),
          title: x.id === l.id ? "This picture" : `Open ${x.name}`,
          current: x.id === l.id && !open,
          onOpen: () => (x.id === l.id ? openView("loc", l.id, null) : go(x.id)),
        })),
      },
      viewsGroup(p, "loc", l.id, open),
    ],
  };
}

export function locationModel(
  p: Film,
  busy: Set<string>,
  id: string,
  { inPanel = false }: { inPanel?: boolean } = {},
): StudioModel | null {
  const l = p.locations.find(x => x.id === id);
  if (!l) return null;
  const f = l.still,
    look = l.anchor,
    isStyle = isStyleFrameGroup(p, l),
    key = `loc:${id}`,
    working = busy.has(key) || f.status === "working",
    target: PanelTarget = { kind: "loc", id };
  const places = isStyle ? styleFramesInOrder(p) : settingsInOrder(p).filter(x => !x.anchor);
  const versions = f.versions.map(v => v.file),
    reasons = working ? [] : changeReasons(p, "loc", l, f),
    promptChanged = reasons.includes("The prompt was changed"),
    otherReasons = reasons.filter(r => r !== "The prompt was changed"),
    locWait = working ? "" : locWaitingText(p, l);
  const isRef = !!f.file && p.styleRef === f.file,
    rejected = !!f.file && f.rejected === f.file;
  // What the prompt box sends: an angle's main location, for you, then its own list.
  const sends = !look && !l.touchUp,
    refs = locSheetRefs(l),
    parts = refs.map(sheetRefParts),
    setRefs = (next: SheetRef[]) => setLoc(id, { sheetRefs: next }),
    main = l.set ? p.locations.find(x => x.id === l.set) : null;
  // A style frame's own picked location, characters and props: shown as pinned references so it's clear what's
  // being attached, the same spot an angle's main setting pins to (server/prompts/compose.ts sends
  // the same pictures to the model).
  const styleLoc = isStyle && l.loc ? p.locations.find(x => x.id === l.loc) : null,
    styleChars = isStyle ? shotChars(p, l) : [],
    styleProps = isStyle ? (l.props || []).flatMap(pid => (p.props || []).filter(x => x.id === pid)) : [];
  const whole: MoreItem[] = [
    ...(inPanel
      ? [{ label: `Open in ${isStyle ? "Style Frame" : "Locations"} page`, onClick: () => openFullPage(target) }]
      : []),
    {
      label: look ? "Delete look picture" : isStyle ? "Delete style frame" : "Delete location",
      danger: true,
      onClick: async () => {
        await deleteSetting(l);
        if (inPanel && !P().locations.some(x => x.id === id)) closePanel();
      },
    },
  ];
  return {
    id: key,
    editorKey: key,
    meta: look
      ? "Look picture"
      : isStyle
        ? `Style frame ${places.indexOf(l) + 1} of ${places.length}`
        : `Location ${places.indexOf(l) + 1} of ${places.length}`,
    title: { name: l.name, fallback: "Unnamed location", renameKey: key, onRename: v => setLoc(id, { name: v }) },
    picture: {
      file: f.file,
      versions: f.file && !versions.includes(f.file) ? [...versions, f.file] : versions,
      status: working ? "working" : f.status === "working" ? "working" : f.status,
      what: "picture",
      label: l.name,
      error: f.error,
      warning: <ShapeWarn frame={f} />,
      onUse: file => frameAct("loc", id, "restore", file),
      onUpload: file => uploadInto("loc", id, file),
      onPaste: () => pasteFromClipboard(target),
      menu: [
        { label: "Crop", onClick: () => cropFrame("loc", id) },
        { label: "Move something in this picture", onClick: () => moveFrame("loc", id) },
        {
          label: isRef ? "Stop using as style reference" : "Use as style reference",
          onClick: () => setStyleRef("loc", id),
        },
        { label: "Remove this picture", onClick: () => frameAct("loc", id, "clear") },
        ...whole,
      ],
      drop: key,
      workingText: `${f.file ? "Making a new version…" : "Generating…"} 10 to 40 seconds.`,
      emptyText: look
        ? "Generate it from the style words, or drop, paste or upload a picture."
        : isStyle
          ? "Generate it from the prompt and the characters, props and location picked below, or drop, paste or upload a picture."
          : "Generate it from the prompt, or drop, paste or upload a picture.",
    },
    row: look ? null : locRow(p, l, inPanel, null),
    pinned: [
      ...(sends && main?.still.file ? [{ key: "main", file: main.still.file, name: main.name }] : []),
      ...(styleLoc?.still.file ? [{ key: `loc:${styleLoc.id}`, file: styleLoc.still.file, name: styleLoc.name }] : []),
      ...styleChars.filter(c => c.sheet).map(c => ({ key: `char:${c.id}`, file: c.sheet as string, name: nameOf(c) })),
      ...styleProps.filter(x => x.sheet).map(x => ({ key: `prop:${x.id}`, file: x.sheet as string, name: x.name })),
    ],
    prompt: {
      label: look ? "Look prompt" : isStyle ? "Style frame prompt" : "Location prompt",
      value: l.prompt || "",
      onChange: v => setLoc(id, { prompt: v }),
      placeholder: isStyle
        ? "Describe the staging, action and light - the attached pictures already show who and where."
        : "Describe the place: what's there, the camera, the light, the time of day.",
    },
    refs: sends
      ? {
          chips: parts.map(r => ({ key: r.id, file: attachFile(p, r.id), name: attachName(p, r.id), caption: r.role })),
          onRemove: k => setRefs(refs.filter(r => sheetRefParts(r).id !== k)),
          onCaption: (k, role) =>
            setRefs(refs.map(r => (sheetRefParts(r).id === k ? (role ? { id: k, role } : k) : r))),
          captionHint: "What to take from it, e.g. the same stove and tiles",
          groups: attachChoices(p, { kind: "loc", id }, [
            ...parts.flatMap(r => attachFile(p, r.id) || []),
            ...(main?.still.file ? [main.still.file] : []),
          ]),
          onAdd: v => {
            if (!parts.some(r => r.id === sheetRefId(v))) setRefs([...refs, sheetRefId(v)]);
          },
          onUpload: file => uploadLocSheetRef(id, file),
          drop: `locref:${id}`,
        }
      : null,
    style: look
      ? null
      : {
          value: { style: l.style, ownStyle: l.ownStyle },
          onChange: v => setLoc(id, v),
          suggestName: `${l.name}'s style`,
        },
    copy: () => copyPrompt("loc", id),
    copyFix: note => copyFix("loc", id, note),
    generate: {
      hasPicture: !!f.file,
      promptChanged,
      reasons: otherReasons,
      blocked: locWait || (needsPrompt("loc", l) ? "Write the prompt above first." : ""),
      waiting: locWait || undefined,
      run: () => makeFrame("loc", id),
      undo: promptChanged ? () => revertPrompt("loc", id) : null,
      keep: f.status === "approved" && (promptChanged || otherReasons.length > 0) ? () => keepPrompt("loc", id) : null,
      price: money(imageRate()),
    },
    update: note => fixFrame("loc", id, note),
    approve: {
      on: f.status === "approved",
      toggle: () => frameAct("loc", id, f.status === "approved" ? "unapprove" : "approve"),
    },
    reject: {
      rejected,
      saved: rejected ? f.rejectReason : null,
      onReject: reason => rejectFrame("loc", id, reason),
      onUnreject: () => frameAct("loc", id, "unreject"),
    },
    notes: look
      ? null
      : {
          summary: isStyle ? "Notes and angle" : "Notes, angle and set map",
          label: isStyle ? "Style frame notes" : "Location notes",
          hint: "used when prompts are written",
          value: l.desc || "",
          onChange: v => setLoc(id, { desc: v }),
          extra: (
            <>
              <AngleOf film={p} loc={l} />
              {!isStyle && <SetMap loc={l} />}
            </>
          ),
        },
  };
}

// A location in its page's "Generate every empty one" and "Approve every one in review".
export const locationBulkItem = (l: Location): BulkItem => ({
  id: `loc:${l.id}`,
  status: l.still.status,
  ready: !needsPrompt("loc", l),
  rejected: !!l.still.file && l.still.rejected === l.still.file,
  make: () => makeFrame("loc", l.id),
  approve: () => frameAct("loc", l.id, "approve"),
});
export const locationWorking = (key: string) => frameWorking("loc")(key.replace(/^loc:/, ""));
