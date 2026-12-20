// What the studio needs to edit any picture a film makes: a character sheet, a prop sheet and a location today,
// a frame later. Each kind turns its own data into one StudioModel (models/*.tsx) and Studio.tsx lays every one out the
// same way, so the pages match because they are the same editor, not copies of it.
import type { ReactNode } from "react";
import type { AttachGroup } from "/shared/attach.js";
import type { Styled } from "/shared/frames.js";
import type { RejectReasonSaved } from "../../../../shared/types.js";
import type { MoreItem } from "./MoreMenu.js";
import type { RefChip } from "./PromptComposer.js";
import type { StyleChoice } from "./StyleRow.js";
import type { StageStatus } from "./VersionStage.js";

export interface StudioModel {
  id: string; // unique on the page: "sheet:main", "prop:cup", "loc:kitchen"
  editorKey: string; // data-editor, what tests and the strip point at: "char:main", "prop:cup", "loc:kitchen"
  meta: string; // over the name: "Character 2 of 4", "Location 1 of 5 · Shots 1, 3"
  title: StudioTitle;
  picture: StudioPicture;
  row: TileRowModel | null; // under the picture: views, angles (a frame's own start/last-frame row is in `controls`)
  pinned: RefChip[]; // sent for you, on the prompt box, not removable there (an angle's location, a view's sheet)
  prompt: { label: string; value: string; onChange: (v: string) => void; placeholder: string };
  refs: StudioRefs | null; // null: this kind sends no pictures of its own choosing
  style: StudioStyle | null; // null: drawn in the style bible, always (a look picture)
  copy: () => Promise<boolean>;
  copyFix: (note: string) => Promise<boolean>;
  generate: StudioGenerate;
  update: (note: string) => Promise<boolean>; // "Update this image": the picture as it is, changed by the note
  approve: { on: boolean; toggle: () => void } | null; // null: nothing to approve (a view)
  reject: StudioReject | null;
  notes: StudioNotes | null;
  // Only a frame fills these: the studio stays the one editor, and the other kinds leave them out.
  metaExtra?: ReactNode; // beside the meta line: a shot's seconds
  modelPicker?: ReactNode; // at the foot of the prompt box, beside Generate: a shot's quality tier
  controls?: ReactNode; // after the prompt box: what it starts from, the zoom, continuity, the last frame
}

export interface StudioTitle {
  name: string;
  fallback: string;
  renameKey: string;
  onRename: (v: string) => void;
  fixed?: boolean; // a name that can't be changed (a shot's last frame)
}

export interface StudioPicture {
  file: string | null;
  versions: string[]; // oldest first, the one in use among them
  status: StageStatus;
  what: string; // "sheet", "picture": the word the stage uses
  label: string; // its alt text
  error: string | null; // why the last attempt failed
  warning?: ReactNode; // anything else to know about it (a picture the wrong shape)
  onUse: (file: string) => void;
  onUpload: (f: File | undefined) => void;
  onPaste: () => void;
  // The ⋯ that shows on hover (the only one — it used to share these with a second, always-visible ⋯ above
  // the picture, for actions on the whole item rather than just this picture; now everything lives in one menu):
  // Replace, Remove, Crop… and whatever else the whole item offers (Duplicate, Delete).
  menu: MoreItem[];
  choose?: { groups: AttachGroup[]; onPick: (v: string) => void }; // an empty one can take a picture the film has
  drop: string;
  workingText: string;
  emptyText: string;
}

export interface StudioRefs {
  chips: RefChip[];
  onRemove: (key: string) => void;
  onCaption: (key: string, caption: string) => void;
  captionHint: string;
  groups: AttachGroup[];
  onAdd: (v: string) => void;
  onUpload: (f: File | undefined) => void;
  drop: string;
}

export interface StudioStyle {
  value: Styled;
  onChange: (v: StyleChoice) => void;
  suggestName: string;
}

export interface StudioGenerate {
  hasPicture: boolean;
  promptChanged: boolean; // since the picture in use was made
  reasons: string[]; // what else changed since: shown over the picture, and Regenerate follows it
  blocked: string; // why it can't run yet, said under the button; "" when it can
  waiting?: string; // set: blocked because a reference image it needs isn't generated/approved yet - shown as a
  // banner over the empty picture instead of just the small note under the button (a frame's own base or
  // continuity reference).
  blockedFix?: ReactNode; // beside that line: the button that fixes it ("Draw shot 3's last frame")
  free?: boolean; // it copies a picture as it is: no image model, so "Use this picture" and no price
  run: () => void;
  undo: (() => void) | null; // put back the prompt the picture was made from
  keep: (() => void) | null; // the ✕ on "Prompt changed": stays approved, this prompt is now the approved one
  price: string;
}

export interface StudioReject {
  rejected: boolean;
  saved: RejectReasonSaved | null | undefined;
  onReject: (reason: string) => Promise<unknown>;
  onUnreject: () => void;
}

export interface StudioNotes {
  summary: string; // the fold's title: "Notes", "Notes, angle and set map"
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  extra?: ReactNode; // after the notes: "Angle of", the set map
}

// A tile in the row under the picture: each opens its item in the studio (the sheet, a view, an angle).
export interface Tile {
  key: string;
  file: string | null;
  label: string;
  title?: string;
  current: boolean; // the item open now
  onOpen: () => void;
  // Present only where a tile can be deleted outright (a chain's middle and last frames): the ✕ that shows
  // on hover, removing the frame and its pictures for good - unlike the chain-link's unlink, which only skips it.
  onDelete?: () => void;
  deleteTitle?: string;
}
// "+": a new, empty item of its group, opened at once (every "+" makes a new picture).
export interface TileAdd {
  key: string;
  label: string;
  title: string;
  busy?: boolean;
  onClick: () => void;
}
export interface TileRowModel {
  label: string;
  drop?: string; // a file dropped on the row becomes a new view
  groups: { key: string; tiles: Tile[]; add?: TileAdd }[]; // shown in order with a gap between
}

// A shot's frame chain: first, up to 3 middles, then its last frame, if it has one. gaps[i] sits
// between tiles[i] and tiles[i+1] — one shorter than tiles. A plain Tile can't say whether it's linked in or offer a
// place to add one, so this is its own shape rather than a stretch of TileRowModel's (which locations and views
// still use, untouched).
export interface ChainGap {
  key: string;
  linked?: boolean; // undefined: this gap has no link to toggle (e.g. before a borrowed "ends on shot N" tile)
  onToggleLink?: () => void;
  addTitle?: string; // present: a "+" offers to insert a middle frame exactly here
  onAdd?: () => void;
}
export interface ChainRowModel {
  label: string;
  drop?: string;
  tiles: Tile[];
  gaps: ChainGap[]; // one shorter than tiles: gaps[i] sits before tiles[i + 1]
  // After the last tile, when there's no last-frame tile to hang a gap on: the same two controls a gap would offer.
  tail?: { addMid?: { title: string; onClick: () => void }; addLast?: TileAdd };
}

// The one Generate button's wording (Generate, Generate again, Regenerate…), for the studio and the frame cards.
export function generateWording(g: { hasPicture: boolean; promptChanged: boolean; rebased: boolean; free?: boolean }): {
  label: string;
  primary: boolean;
} {
  const label = !g.hasPicture
    ? g.free
      ? "Use this picture"
      : "Generate"
    : g.promptChanged
      ? "Regenerate with the new prompt"
      : g.rebased
        ? "Regenerate"
        : g.free
          ? "Use this picture again"
          : "Generate again";
  return { label, primary: !g.hasPicture || g.promptChanged || g.rebased };
}
