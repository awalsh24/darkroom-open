// A shot's start frame as the studio edits it: the same editor as a location or a sheet, plus what only a
// frame has (models/frameParts.tsx). Under the picture, the row holds the whole chain: the start
// frame, up to 3 middle frames, then the last frame — each opens in the same studio (state.viewing "kf:<shot
// id>:end" or "kf:<shot id>:mid<n>"), a chain-link icon between tiles links or unlinks one, and "+" inserts a middle
// frame at that point. "+ Last frame" still adds the last frame, as it always has.
import { cameraTravels, MAX_MID_FRAMES } from "/shared/clips.js";
import {
  baseMissing,
  baseOf,
  baseOptions,
  changeReasons,
  isCopy,
  needsPrompt,
  refOf,
  waitingText,
} from "/shared/frames.js";
import { money } from "../../../util.js";
import { edit, render, state } from "../../../store.js";
import { selectShot } from "../../../navigate.js";
import { imageRate, ShapeWarn } from "../../picture.js";
import { deleteShot } from "../../CardHead.js";
import { SecondsField, TierSelect } from "../../ShotFields.js";
import {
  addMidFrame,
  copyFix,
  copyPrompt,
  cropFrame,
  deleteEndFrame,
  deleteMidFrame,
  duplicateShot,
  fixFrame,
  frameAct,
  keepPrompt,
  makeFrame,
  moveFrame,
  rejectFrame,
  revertPrompt,
  setEndFrame,
  setMidLinked,
  setPromptText,
  setStyleRef,
  uploadInto,
} from "../../frameActions.js";
import { pasteFromClipboard } from "../../../workspace/paste.js";
import { frameWorking } from "../../../workspace/status.js";
import { DrawPrevious, FrameControls } from "./frameParts.js";
import { frameRefs } from "./frameRefs.js";
import { ChainRow } from "../ChainRow.js";
import type { Film, Shot } from "../../../../../shared/types.js";
import type { ChainRowModel, StudioModel } from "../model.js";
import type { BulkItem } from "../BulkBar.js";

const NEW_IMAGE = { v: "new", label: "A new image", help: "", free: false };

// The last frame open in the studio, in place of the start frame.
const endKey = (id: string) => `kf:${id}:end`;
export const endOpen = (id: string): boolean => state.viewing === endKey(id);
export function openEnd(id: string, open: boolean) {
  state.viewing = open ? endKey(id) : null;
  render();
}
// The shot whose last frame is open, if any (for pasting).
export const endOpenShot = (): string | null => state.viewing?.match(/^kf:(.*):end$/)?.[1] ?? null;

// A middle frame open in the studio, in place of the start frame.
const midKey = (id: string, index: number) => `kf:${id}:mid${index}`;
export const midOpenIndex = (id: string): number | null => {
  const m = state.viewing?.match(/^kf:(.*):mid(\d+)$/);
  return m && m[1] === id ? Number(m[2]) : null;
};
export function openMid(id: string, index: number | null) {
  state.viewing = index === null ? null : midKey(id, index);
  render();
}
export const midOpenShot = (): string | null => state.viewing?.match(/^kf:(.*):mid\d+$/)?.[1] ?? null;

// Beside the prompt box: the whole chain — the start frame, up to 3 middle frames, then the last frame (its own, the
// next shot's, or "+ Last frame"). A chain-link icon between tiles links or unlinks the one after it; "+" inserts a
// middle frame there. A still has no clip, so no chain at all.
export function frameRow(p: Film, s: Shot, onEnd: boolean): ChainRowModel {
  const id = String(s.id),
    openMid_ = midOpenIndex(id);
  const start = {
    key: "start",
    file: s.frame.file,
    label: "Start frame",
    current: !onEnd && openMid_ === null,
    onOpen: () => {
      openEnd(id, false);
      openMid(id, null);
    },
  };
  if (s.tier === "still") return { label: "Start frame", tiles: [start], gaps: [] };

  const room = s.mid.length < MAX_MID_FRAMES;
  const addMidAt = (at: number) => () => addMidFrame(id, at).then(() => openMid(id, at));
  const midTiles = s.mid.map((f, i) => ({
    key: `mid${i}`,
    file: f.file,
    label: `Middle frame ${i + 1}`,
    current: openMid_ === i,
    onOpen: () => {
      openEnd(id, false);
      openMid(id, i);
    },
    onDelete: () =>
      deleteMidFrame(id, i).then(() => {
        if (openMid_ === i) openMid(id, null);
        else if (openMid_ !== null && openMid_ > i) openMid(id, openMid_ - 1);
      }),
    deleteTitle: `Delete middle frame ${i + 1} and its pictures`,
  }));
  const midGaps = s.mid.map((f, i) => ({
    key: `link-mid${i}`,
    linked: f.chainLinked !== false,
    onToggleLink: () => setMidLinked(id, i, f.chainLinked === false),
    addTitle: room ? "Add a middle frame here" : undefined,
    onAdd: room ? addMidAt(i) : undefined,
  }));

  // A chain link to another shot (shared/types.ts EndFrameMode): the clip lands on that shot's first frame, by id,
  // not by position - "next" meant literally the shot after this one at the time it was set, but that's just the
  // common case of this same link, made with setEndSource's "Shot N+1" radio (web/js/steps/animate.tsx).
  const endLink = s.endFrame !== "own" ? refOf(s.endFrame) : null,
    linked = endLink && !endLink.end ? p.shots.find(x => String(x.id) === endLink.id) : null,
    linkedN = linked ? p.shots.indexOf(linked) + 1 : 0;
  const last =
    s.endFrame === "own"
      ? [
          {
            key: "end",
            file: s.end.file,
            label: "Last frame",
            current: onEnd,
            onOpen: () => {
              openMid(id, null);
              openEnd(id, true);
            },
            onDelete: () => deleteEndFrame(id).then(() => onEnd && openEnd(id, false)),
            deleteTitle: "Delete the last frame and its pictures",
          },
        ]
      : linked
        ? [
            {
              key: "link",
              file: linked.frame.file,
              label: `Ends on shot ${linkedN}`,
              title: `This clip ends on shot ${linkedN}'s first frame. Open shot ${linkedN}.`,
              current: false,
              onOpen: () => selectShot(linked.id),
            },
          ]
        : [];
  const endAddTitle = cameraTravels(s)
    ? "The camera moves in this shot, so a drawn last frame won't match the clip."
    : "Optional: lands the clip on an exact pose.";
  const addLast = {
    key: "end",
    label: "Last frame",
    title: endAddTitle,
    onClick: () => {
      setEndFrame(s.id, "own");
      openEnd(id, true);
    },
  };

  return {
    label: "This shot's chain",
    drop: s.endFrame === "own" ? `end:${id}` : undefined,
    tiles: [start, ...midTiles, ...last],
    gaps: last.length
      ? [
          ...midGaps,
          {
            key: "link-end",
            linked: s.endFrame === "own" ? true : undefined,
            onToggleLink: s.endFrame === "own" ? () => setEndFrame(id, "none") : undefined,
            addTitle: room ? "Add a middle frame here" : undefined,
            onAdd: room ? addMidAt(s.mid.length) : undefined,
          },
        ]
      : midGaps,
    tail: last.length
      ? undefined
      : {
          addMid: room ? { title: "Add a middle frame here", onClick: addMidAt(s.mid.length) } : undefined,
          addLast,
        },
  };
}

function rename(s: Shot, label: string) {
  edit(
    () => {
      s.label = label;
    },
    { rerender: true },
  );
}

// Why Generate can't run yet, or "".
function frameBlocked(p: Film, s: Shot, base: string, baseMiss: string): string {
  if (baseMiss) return baseMiss;
  const wait = waitingText(p, s);
  if (wait) return wait;
  if (!needsPrompt("kf", s, base)) return "";
  return base === "zoom"
    ? "Describe what the zoomed frame shows, or write the prompt above."
    : "Write the prompt above first.";
}

export function frameModel(p: Film, busy: Set<string>, id: string): StudioModel | null {
  const s = p.shots.find(x => String(x.id) === id);
  if (!s) return null;
  const f = s.frame,
    i = p.shots.indexOf(s),
    key = `kf:${id}`,
    working = busy.has(key) || f.status === "working";
  const options = baseOptions(p, s),
    base = baseOf(s),
    cur = options.find(o => o.v === base) || options[0] || NEW_IMAGE,
    copy = isCopy(base),
    reasons = working ? [] : changeReasons(p, "kf", s, f),
    promptChanged = !copy && reasons.includes("The prompt was changed"),
    otherReasons = copy ? reasons : reasons.filter(r => r !== "The prompt was changed"),
    baseMiss = baseMissing(p, s, cur.v),
    // This frame's base or continuity reference isn't generated (or approved) yet - shown as a banner over the
    // empty picture, not just the small "why Generate is blocked" note under the button.
    depWait = baseMiss || waitingText(p, s);
  const versions = f.versions.map(v => v.file),
    isRef = !!f.file && p.styleRef === f.file,
    rejected = !!f.file && f.rejected === f.file,
    reuse = f.status === "empty" ? (s as Shot & { reuseWhy?: string }).reuseWhy : "";
  return {
    id: key,
    editorKey: key,
    meta: `Shot ${i + 1} of ${p.shots.length}`,
    metaExtra: <SecondsField shot={s} n={i + 1} />,
    // At the foot of the prompt box, beside Generate (like a chat app's model picker): which quality tier
    // (and so which clip model, later on Animate) this shot uses.
    modelPicker: <TierSelect shot={s} n={i + 1} />,
    title: { name: s.label || "", fallback: `Shot ${i + 1}`, renameKey: key, onRename: v => rename(s, v) },
    picture: {
      file: f.file,
      versions: f.file && !versions.includes(f.file) ? [...versions, f.file] : versions,
      status: working ? "working" : f.status,
      what: "frame",
      label: `Shot ${i + 1}: ${s.label || "start frame"}`,
      error: f.error,
      warning: (
        <>
          <ShapeWarn frame={f} />
          {reuse && (
            <div className="reuse-hint">
              <b>Suggested start:</b> {reuse}
            </div>
          )}
        </>
      ),
      onUse: file => frameAct("kf", id, "restore", file),
      onUpload: file => uploadInto("kf", id, file),
      onPaste: () => pasteFromClipboard({ kind: "kf", id }),
      menu: [
        { label: "Crop", onClick: () => cropFrame("kf", id) },
        { label: "Move something in this picture", onClick: () => moveFrame("kf", id) },
        {
          label: isRef ? "Stop using as style reference" : "Use as style reference",
          onClick: () => setStyleRef("kf", id),
        },
        { label: "Remove this picture", onClick: () => frameAct("kf", id, "clear") },
        { label: "Duplicate shot", onClick: () => duplicateShot(id) },
        { label: "Delete shot", danger: true, onClick: () => deleteShot(s) },
      ],
      drop: key,
      workingText: `${f.file ? "Making a new version…" : "Generating…"} 10 to 40 seconds.`,
      emptyText: "Generate it from the prompt, or drop, paste or upload a picture.",
    },
    row: null,
    pinned: [],
    prompt: {
      label: "Image prompt",
      value: s.prompt || "",
      onChange: v => setPromptText("kf", id, v),
      placeholder: "Describe the frame: who is where, what they're doing, the camera and the light.",
    },
    refs: frameRefs(p, s),
    style: null,
    controls: (
      <>
        <FrameControls shot={s} zoom={cur.v === "zoom" && !baseMiss} />
        <ChainRow row={frameRow(p, s, false)} />
      </>
    ),
    copy: () => copyPrompt("kf", id),
    copyFix: note => copyFix("kf", id, note),
    generate: {
      hasPicture: !!f.file,
      promptChanged,
      reasons: otherReasons,
      blocked: frameBlocked(p, s, cur.v, baseMiss),
      waiting: depWait || undefined,
      blockedFix: cur.v === "prevEnd" && baseMiss ? <DrawPrevious film={p} shot={s} /> : undefined,
      free: !!cur.free,
      run: () => makeFrame("kf", id),
      undo: promptChanged ? () => revertPrompt("kf", id) : null,
      keep: f.status === "approved" && (promptChanged || otherReasons.length > 0) ? () => keepPrompt("kf", id) : null,
      price: money(imageRate()),
    },
    update: async note => !!(await fixFrame("kf", id, note)),
    approve: {
      on: f.status === "approved",
      toggle: () => frameAct("kf", id, f.status === "approved" ? "unapprove" : "approve"),
    },
    reject: {
      rejected,
      saved: rejected ? f.rejectReason : null,
      onReject: reason => rejectFrame("kf", id, reason),
      onUnreject: () => frameAct("kf", id, "unreject"),
    },
    notes: null,
  };
}

// Every start frame (and every own last frame) in the page's "Generate every empty one" and "Approve every one in
// review". Empty last frames aren't filled in bulk: each is drawn from its start frame once that is right.
export function frameBulkItems(p: Film): BulkItem[] {
  return p.shots.flatMap(s => {
    const id = String(s.id),
      f = s.frame;
    const start: BulkItem = {
      id: `kf:${id}`,
      status: f.status,
      ready: !needsPrompt("kf", s),
      rejected: !!f.file && f.rejected === f.file,
      free: isCopy(baseOf(s)),
      make: () => makeFrame("kf", id),
      approve: () => frameAct("kf", id, "approve"),
    };
    if (s.endFrame !== "own") return [start];
    const e = s.end;
    return [
      start,
      {
        id: `end:${id}`,
        status: e.status,
        ready: false,
        rejected: !!e.file && e.rejected === e.file,
        make: () => makeFrame("end", id),
        approve: () => frameAct("end", id, "approve"),
      },
    ];
  });
}
export const frameBulkWorking = (key: string): boolean => frameWorking("kf")(key.replace(/^kf:/, ""));
