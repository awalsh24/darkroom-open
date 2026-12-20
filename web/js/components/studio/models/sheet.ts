// A character sheet or a prop sheet as the studio edits it. Sheets keep their picture in `sheet` and
// `versions` and their approval in `locked`; everything else reads the same as a location's.
import { castOf, MAIN, nameOf } from "/shared/cast.js";
import { attachChoices, attachFile, attachName, sheetRefId, sheetRefParts } from "/shared/attach.js";
import { refsDiff } from "/shared/frames.js";
import { money } from "../../../util.js";
import { act, projectPost, state } from "../../../store.js";
import { imageRate, SheetShapeWarn } from "../../picture.js";
import { copyFix, copyPrompt } from "../../frameActions.js";
import { pasteFromClipboard } from "../../../workspace/paste.js";
import {
  busyKey,
  confirmRemoveCharacter,
  confirmRemoveProp,
  generateSheet,
  lockChar,
  rejectSheet,
  setChar,
  setProp,
  sheetAct,
  sheetGenKey,
  uploadCharacter,
  uploadPropSheet,
  uploadPropSheetRef,
  uploadSheetRef,
} from "../../../steps/characters.js";
import type { Character, Film, Prop, SheetRef } from "../../../../../shared/types.js";
import type { StudioModel, TileRowModel } from "../model.js";
import { viewsGroup } from "./view.js";
import { openView } from "../viewActions.js";
import type { BulkItem } from "../BulkBar.js";

export type SheetKind = "sheet" | "prop";
type Sheet = Character | Prop;

// The sheet prompt has moved on from the version in use, as a frame's own promptChanged.
export function sheetPromptChanged(x: Sheet): boolean {
  if (!x.sheet) return false;
  const made = x.versions.find(v => v.file === x.sheet);
  return made?.prompt != null && made.prompt.trim() !== (x.sheetPrompt || "").trim();
}

const WORD = { sheet: "Character", prop: "Prop" } as const;
const PLACEHOLDER = {
  sheet: "Describe the sheet: who this is, then front, three-quarter, profile, back and face close-ups.",
  prop: "Describe the object: shape, size, materials, colors and the details that must stay the same.",
};
const CAPTION_HINT = {
  sheet: "What it's for, e.g. the same armor, not the person",
  prop: "What it's for, e.g. the toy is a small figure of this character",
};

const sheetUrl = (kind: SheetKind, id: string, what: string) =>
  kind === "prop" ? `/props/${encodeURIComponent(id)}/sheet/${what}` : `/character/${what}`;
const charBody = (kind: SheetKind, id: string, extra: object = {}) =>
  kind === "prop" ? extra : { char: id, ...extra };

// Under a character's sheet: the sheet, then its views (each opens in the studio), then "+ View". open: the view open.
export function charRow(p: Film, id: string, open: string | null): TileRowModel {
  const c = castOf(p).find(x => String(x.id) === id),
    views = viewsGroup(p, "char", id, open);
  return {
    label: "Sheet and views",
    drop: `charview:${id}`,
    groups: [
      {
        ...views,
        tiles: [
          {
            key: "self",
            file: c?.sheet || null,
            label: "Sheet",
            current: !open,
            onOpen: () => openView("char", id, null),
          },
          ...views.tiles,
        ],
      },
    ],
  };
}

export function sheetModel(p: Film, busy: Set<string>, kind: SheetKind, id: string): StudioModel | null {
  const list: Sheet[] = kind === "sheet" ? castOf(p) : p.props || [],
    x = list.find(y => String(y.id) === id);
  if (!x) return null;
  const c = kind === "sheet" ? (x as Character) : null,
    name = x.name || "",
    fallback = c ? nameOf(c) : "Unnamed prop",
    upKey = kind === "sheet" ? busyKey(id) : `prop:${id}`,
    working = busy.has(sheetGenKey(kind, id)) || busy.has(upKey),
    prompt = x.sheetPrompt || "",
    set = (change: Partial<Character & Prop>) => (kind === "sheet" ? setChar(id, change) : setProp(id, change));
  const versions = x.versions.map(v => v.file),
    made = x.versions.find(v => v.file === x.sheet);
  const promptChanged = sheetPromptChanged(x);
  const now = p.meta?.refsNow?.[`${kind}:${id}`],
    refsNote = !x.locked && Array.isArray(x.refsUsed) && now ? refsDiff(x.refsUsed, now) : "";
  const refs = x.sheetRefs || [],
    parts = refs.map(sheetRefParts),
    setRefs = (next: SheetRef[]) => set({ sheetRefs: next });
  const rejected = !!x.sheet && x.rejected === x.sheet;
  const uploadSheet = (f?: File) => (kind === "prop" ? uploadPropSheet(id, f) : uploadCharacter(f, id));
  return {
    id: `${kind}:${id}`,
    editorKey: `${kind === "sheet" ? "char" : "prop"}:${id}`,
    meta: `${WORD[kind]} ${list.indexOf(x) + 1} of ${list.length}`,
    title: {
      name,
      fallback,
      renameKey: `${kind === "sheet" ? "char" : "prop"}:${id}`,
      onRename: v => set({ name: v }),
    },
    picture: {
      file: x.sheet,
      versions: x.sheet && !versions.includes(x.sheet) ? [...versions, x.sheet] : versions,
      status: working ? "working" : !x.sheet ? "empty" : x.locked ? "approved" : "review",
      what: "sheet",
      label: `${name || fallback}'s sheet`,
      error: x.sheetError || null,
      warning: SheetShapeWarn({ file: x.sheet, dims: x.sheetDims }),
      onUse: file => act(upKey, () => projectPost(sheetUrl(kind, id, "use"), charBody(kind, id, { file }))),
      onUpload: uploadSheet,
      onPaste: () => pasteFromClipboard({ kind: kind === "sheet" ? "char" : "prop", id }),
      menu: [
        {
          label: "Remove this sheet",
          onClick: () => act(upKey, () => projectPost(sheetUrl(kind, id, "remove"), charBody(kind, id))),
        },
        ...(kind === "prop"
          ? [{ label: "Delete prop", danger: true, onClick: () => confirmRemoveProp(p, x as Prop) }]
          : id === MAIN
            ? []
            : [{ label: "Delete character", danger: true, onClick: () => confirmRemoveCharacter(p, id) }]),
      ],
      drop: upKey,
      workingText: x.sheet ? "Making a new sheet… 10 to 40 seconds." : "Drawing the sheet… 10 to 40 seconds.",
      emptyText: "Generate it from the prompt, or drop, paste or upload a picture.",
    },
    row: c ? charRow(p, id, null) : null,
    pinned: [],
    prompt: {
      label: "Sheet prompt",
      value: prompt,
      onChange: v => set({ sheetPrompt: v }),
      placeholder: PLACEHOLDER[kind],
    },
    refs: {
      chips: parts.map(r => ({ key: r.id, file: attachFile(p, r.id), name: attachName(p, r.id), caption: r.role })),
      onRemove: key => setRefs(refs.filter(r => sheetRefParts(r).id !== key)),
      onCaption: (key, role) =>
        setRefs(refs.map(r => (sheetRefParts(r).id === key ? (role ? { id: key, role } : key) : r))),
      captionHint: CAPTION_HINT[kind],
      groups: attachChoices(
        p,
        { kind, id },
        parts.flatMap(r => attachFile(p, r.id) || []),
      ),
      onAdd: v => {
        if (!parts.some(r => r.id === sheetRefId(v))) setRefs([...refs, sheetRefId(v)]);
      },
      onUpload: f => (kind === "prop" ? uploadPropSheetRef(id, f) : uploadSheetRef(f, id)),
      drop: kind === "prop" ? `propref:${id}` : `sheetref:${id}`,
    },
    style: {
      value: { style: x.style, ownStyle: x.ownStyle },
      onChange: v => set(v),
      suggestName: `${name || fallback}'s style`,
    },
    copy: () => copyPrompt(kind, id),
    copyFix: note => copyFix(kind, id, note),
    generate: {
      hasPicture: !!x.sheet,
      promptChanged,
      reasons: refsNote ? [refsNote] : [],
      blocked: prompt.trim() ? "" : "Write the prompt above first.",
      run: () => generateSheet(kind, id),
      undo: promptChanged ? () => set({ sheetPrompt: made?.prompt || "" }) : null,
      keep: promptChanged && x.locked ? () => sheetAct(kind, id, "keep") : null,
      price: money(imageRate()),
    },
    update: async note => !!(await generateSheet(kind, id, note)),
    approve: {
      on: !!x.locked,
      toggle: () => (kind === "prop" ? setProp(id, { locked: !x.locked }) : lockChar(id, !x.locked)),
    },
    reject: {
      rejected,
      saved: rejected ? x.rejectReason : null,
      onReject: reason => rejectSheet(kind, id, reason),
      onUnreject: () => sheetAct(kind, id, "unreject"),
    },
    notes: {
      summary: "Notes",
      label: kind === "sheet" ? "Character notes" : "Prop notes",
      hint: "used when prompts are written",
      value: x.desc || "",
      onChange: v => set({ desc: v }),
    },
  };
}

// Every sheet on the Characters page (the cast, then the props) in its "Generate every empty one" and "Approve every one
// in review". Approving a sheet is its lock, set on the page.
export function sheetBulkItems(p: Film): BulkItem[] {
  const item = (kind: SheetKind, x: Sheet): BulkItem => {
    const id = String(x.id);
    return {
      id: `${kind}:${id}`,
      status: !x.sheet ? "empty" : x.locked ? "approved" : "review",
      ready: !!(x.sheetPrompt || "").trim(),
      rejected: !!x.sheet && x.rejected === x.sheet,
      make: () => generateSheet(kind, id),
      approve: () => (kind === "prop" ? setProp(id, { locked: true }) : lockChar(id, true)),
    };
  };
  return [...castOf(p).map(c => item("sheet", c)), ...(p.props || []).map(x => item("prop", x))];
}
export function sheetWorking(key: string) {
  const [kind, id] = key.split(/:(.*)/);
  return state.busy.has(sheetGenKey(kind as SheetKind, id));
}
