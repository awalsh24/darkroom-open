// A shot's last frame as the studio edits it (its own older editor before): drawn from the start frame and a
// few words, which the box shows as pinned pictures. On Frames it opens in place of the start frame, from the row
// beside the prompt box; on Animate it opens in the side panel.
import { cameraTravels } from "/shared/clips.js";
import { changeReasons, needsPrompt } from "/shared/frames.js";
import { money } from "../../../util.js";
import { imageRate, ShapeWarn } from "../../picture.js";
import { deleteShot } from "../../CardHead.js";
import { SecondsField, TierSelect } from "../../ShotFields.js";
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
  setEndFrame,
  setPromptText,
  setStyleRef,
  uploadInto,
} from "../../frameActions.js";
import { pasteFromClipboard } from "../../../workspace/paste.js";
import { closePanel } from "../../../workspace/actions.js";
import { frameRow, openEnd } from "./frame.js";
import { ChainRow } from "../ChainRow.js";
import type { Film } from "../../../../../shared/types.js";
import type { StudioModel } from "../model.js";

const cleanLabel = (label: string) => (label || "Picture").replace(/^the |^your /, "").replace(/ still$/, "");

export function endModel(
  p: Film,
  busy: Set<string>,
  id: string,
  { inPanel = false }: { inPanel?: boolean } = {},
): StudioModel | null {
  const s = p.shots.find(x => String(x.id) === id);
  if (!s) return null;
  const f = s.end,
    n = p.shots.indexOf(s) + 1,
    key = `end:${id}`,
    working = busy.has(key) || f.status === "working";
  const reasons = working ? [] : changeReasons(p, "end", s, f),
    promptChanged = reasons.includes("The prompt was changed"),
    otherReasons = reasons.filter(r => r !== "The prompt was changed"),
    versions = f.versions.map(v => v.file),
    rejected = !!f.file && f.rejected === f.file,
    sent = p.meta?.refsNow?.[key] || [];
  const blocked = !s.frame.file
    ? `Make shot ${n}'s start frame first; the last frame is drawn from it.`
    : needsPrompt("end", s)
      ? "Describe the last frame above first."
      : "";
  const stop = () => {
    setEndFrame(s.id, "none");
    if (inPanel) closePanel();
    else openEnd(id, false);
  };
  const isRef = !!f.file && p.styleRef === f.file;
  return {
    id: key,
    editorKey: key,
    meta: `Shot ${n} of ${p.shots.length}`,
    // Same layout and controls as a regular frame (models/frame.tsx): only the title and the chain differ, and the
    // backend already knows "end" means send it to Animate as the shot's last frame.
    metaExtra: <SecondsField shot={s} n={n} />,
    modelPicker: <TierSelect shot={s} n={n} />,
    title: { name: `Last frame · Shot ${n}`, fallback: "", renameKey: key, onRename: () => {}, fixed: true },
    picture: {
      file: f.file,
      versions: f.file && !versions.includes(f.file) ? [...versions, f.file] : versions,
      status: working ? "working" : f.status,
      what: "last frame",
      label: `Shot ${n}'s last frame`,
      error: f.error,
      warning: (
        <>
          <ShapeWarn frame={f} />
          {cameraTravels(s) && (
            <p className="note">The camera moves in this shot, so a drawn last frame won't match the clip.</p>
          )}
        </>
      ),
      onUse: file => frameAct("end", id, "restore", file),
      onUpload: file => uploadInto("end", id, file),
      onPaste: () => pasteFromClipboard({ kind: "end", id }),
      menu: [
        { label: "Crop", onClick: () => cropFrame("end", id) },
        { label: "Move something in this picture", onClick: () => moveFrame("end", id) },
        {
          label: isRef ? "Stop using as style reference" : "Use as style reference",
          onClick: () => setStyleRef("end", id),
        },
        { label: "Remove this picture", onClick: () => frameAct("end", id, "clear") },
        { label: "Stop using a last frame", onClick: stop },
        { label: "Delete shot", danger: true, onClick: () => deleteShot(s) },
      ],
      drop: key,
      workingText: `${f.file ? "Making a new version…" : "Drawing…"} 10 to 40 seconds.`,
      emptyText: "Draw it from the start frame and a few words, or drop, paste or upload a picture.",
    },
    row: null,
    pinned: sent.map(r => ({ key: r.file, file: r.file, name: cleanLabel(r.label || "") })),
    prompt: {
      label: "Last frame prompt",
      value: s.endPrompt || "",
      onChange: v => setPromptText("end", id, v),
      placeholder: "Where the shot ends: the pose, what changed, the same camera.",
    },
    refs: null,
    style: null,
    controls: inPanel ? undefined : <ChainRow row={frameRow(p, s, true)} />,
    copy: () => copyPrompt("end", id),
    copyFix: note => copyFix("end", id, note),
    generate: {
      hasPicture: !!f.file,
      promptChanged,
      reasons: otherReasons,
      blocked,
      run: () => makeFrame("end", id),
      undo: promptChanged ? () => revertPrompt("end", id) : null,
      keep: f.status === "approved" && (promptChanged || otherReasons.length > 0) ? () => keepPrompt("end", id) : null,
      price: money(imageRate()),
    },
    update: async note => !!(await fixFrame("end", id, note)),
    approve: {
      on: f.status === "approved",
      toggle: () => frameAct("end", id, f.status === "approved" ? "unapprove" : "approve"),
    },
    reject: {
      rejected,
      saved: rejected ? f.rejectReason : null,
      onReject: reason => rejectFrame("end", id, reason),
      onUnreject: () => frameAct("end", id, "unreject"),
    },
    notes: null,
  };
}
