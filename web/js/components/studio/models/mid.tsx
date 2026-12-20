// One of a shot's middle frames as the studio edits it: the same shape as its last frame (end.tsx), just
// staged from the picture right before it instead of always the start frame.
import { changeReasons, midWaitingText, needsPrompt } from "/shared/frames.js";
import { money } from "../../../util.js";
import { imageRate, ShapeWarn } from "../../picture.js";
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
  setPromptText,
  uploadInto,
} from "../../frameActions.js";
import { pasteFromClipboard } from "../../../workspace/paste.js";
import { frameRow } from "./frame.js";
import { ChainRow } from "../ChainRow.js";
import type { Film, Kind } from "../../../../../shared/types.js";
import type { StudioModel } from "../model.js";

const cleanLabel = (label: string) => (label || "Picture").replace(/^the |^your /, "").replace(/ still$/, "");

export function midModel(
  p: Film,
  busy: Set<string>,
  id: string,
  index: number,
  { inPanel = false }: { inPanel?: boolean } = {},
): StudioModel | null {
  const s = p.shots.find(x => String(x.id) === id);
  if (!s) return null;
  const f = s.mid[index];
  if (!f) return null;
  const kind = `mid${index}` as Kind,
    n = p.shots.indexOf(s) + 1,
    key = `${kind}:${id}`,
    working = busy.has(key) || f.status === "working";
  const reasons = working ? [] : changeReasons(p, kind, s, f),
    promptChanged = reasons.includes("The prompt was changed"),
    otherReasons = reasons.filter(r => r !== "The prompt was changed"),
    versions = f.versions.map(v => v.file),
    rejected = !!f.file && f.rejected === f.file,
    sent = p.meta?.refsNow?.[key] || [];
  const wait = midWaitingText(s, kind);
  const blocked = wait || (needsPrompt(kind, s) ? `Describe middle frame ${index + 1} above first.` : "");
  return {
    id: key,
    editorKey: key,
    meta: `Shot ${n} of ${p.shots.length} · Middle frame ${index + 1}`,
    title: {
      name: `Shot ${n}'s middle frame ${index + 1}`,
      fallback: "",
      renameKey: key,
      onRename: () => {},
      fixed: true,
    },
    picture: {
      file: f.file,
      versions: f.file && !versions.includes(f.file) ? [...versions, f.file] : versions,
      status: working ? "working" : f.status,
      what: "middle frame",
      label: `Shot ${n}'s middle frame ${index + 1}`,
      error: f.error,
      warning: <ShapeWarn frame={f} />,
      onUse: file => frameAct(kind, id, "restore", file),
      onUpload: file => uploadInto(kind, id, file),
      onPaste: () => pasteFromClipboard({ kind, id }),
      menu: [
        { label: "Crop", onClick: () => cropFrame(kind, id) },
        { label: "Move something in this picture", onClick: () => moveFrame(kind, id) },
        { label: "Remove this picture", onClick: () => frameAct(kind, id, "clear") },
      ],
      drop: key,
      workingText: `${f.file ? "Making a new version…" : "Drawing…"} 10 to 40 seconds.`,
      emptyText: "Draw it from the picture right before it and a few words, or drop, paste or upload a picture.",
    },
    row: null,
    pinned: sent.map(r => ({ key: r.file, file: r.file, name: cleanLabel(r.label || "") })),
    prompt: {
      label: `Middle frame ${index + 1} prompt`,
      value: f.prompt || "",
      onChange: v => setPromptText(kind, id, v),
      placeholder: "The pose partway through the clip: what's changed since the picture before it.",
    },
    refs: null,
    style: null,
    controls: inPanel ? undefined : <ChainRow row={frameRow(p, s, false)} />,
    copy: () => copyPrompt(kind, id),
    copyFix: note => copyFix(kind, id, note),
    generate: {
      hasPicture: !!f.file,
      promptChanged,
      reasons: otherReasons,
      blocked,
      run: () => makeFrame(kind, id),
      undo: promptChanged ? () => revertPrompt(kind, id) : null,
      keep: f.status === "approved" && (promptChanged || otherReasons.length > 0) ? () => keepPrompt(kind, id) : null,
      price: money(imageRate()),
    },
    update: async note => !!(await fixFrame(kind, id, note)),
    approve: {
      on: f.status === "approved",
      toggle: () => frameAct(kind, id, f.status === "approved" ? "unapprove" : "approve"),
    },
    reject: {
      rejected,
      saved: rejected ? f.rejectReason : null,
      onReject: reason => rejectFrame(kind, id, reason),
      onUnreject: () => frameAct(kind, id, "unreject"),
    },
    notes: null,
  };
}
