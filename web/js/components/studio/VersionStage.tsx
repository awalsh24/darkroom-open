// The picture being worked on, as large as fits: its versions stepped through with ‹ › on the picture ("2 / 5"),
// and "Use this version" on any version that isn't the one in use. The ← → keys are left to the strip along the
// bottom (useStripKeys), not taken over for versions, so paging through items still works on one with several.
// A file dropped on it is uploaded as a new version (main.tsx reads data-drop). An empty stage offers Upload, Paste
// and, for a view, a picture the film has.
import { useEffect, useState, type ReactNode } from "react";
import { assetUrl } from "../../store.js";
import { FileInput, Spin } from "../../react/fields.js";
import { MoreMenu, type MoreItem } from "./MoreMenu.js";
import { AttachPicker } from "./PromptComposer.js";
import { Expand } from "../../ui/Lightbox.js";
import type { AttachGroup } from "/shared/attach.js";

export type StageStatus = "empty" | "working" | "review" | "approved";

export interface VersionStageProps {
  versions: string[]; // oldest first
  active: string | null; // the version in use
  status: StageStatus;
  onUse: (file: string) => void;
  drop?: string;
  empty: ReactNode; // what an empty stage says
  workingText: string;
  workingNote?: ReactNode; // extra detail under the working spinner (e.g. "Clips take 1 to 5 minutes…")
  blank?: boolean; // show an empty stage whatever exists (a picture being updated)
  label: string;
  id: string; // unique on the page, for the upload input
  onUpload?: (f: File | undefined) => void; // an empty stage offers Upload, and the ⋯ menu offers it as a replacement
  onPaste?: () => void; // the same for Paste (from the clipboard)
  menu?: MoreItem[]; // more for the ⋯ on a stage that has a picture (e.g. Remove)
  choose?: { groups: AttachGroup[]; onPick: (v: string) => void }; // "From the film" on an empty stage
  what?: string; // "sheet", "picture": the word in "Replace the sheet"
  rejected?: boolean; // the version in use was rejected: dimmed and labeled, as on a picture card
  tag?: string; // overrides the built-in ✓ Approved tag with custom text (e.g. "Start frame"), shown whenever a file is on stage
  versionNote?: (file: string, index: number) => ReactNode; // shown by the ‹ › stepper (e.g. a take's cost and model)
}

const isVideo = (file: string) => file.endsWith(".mp4");

export function VersionStage(props: VersionStageProps) {
  const { versions, active, status, onUse, blank } = props;
  const activeAt = active ? versions.indexOf(active) : -1,
    [at, setAt] = useState(activeAt >= 0 ? activeAt : versions.length - 1);
  // A new version (made, uploaded or picked) is shown as soon as it's in use.
  useEffect(() => {
    if (activeAt >= 0) setAt(activeAt);
  }, [activeAt, versions.length]);
  const many = versions.length > 1 && !blank;
  const file = blank ? null : versions[at] || active;
  const working = status === "working",
    upId = `stage-up-${props.id.replace(/[^\w-]/g, "-")}`,
    what = props.what || "picture";
  const pick = () => document.getElementById(upId)?.click();
  const rejectedShown = !!props.rejected && !blank && !!file && file === active;
  const menu: MoreItem[] = [
    ...(props.onUpload ? [{ label: `Replace with an upload`, onClick: pick }] : []),
    ...(props.onPaste ? [{ label: `Replace with a paste`, onClick: props.onPaste }] : []),
    ...(props.menu || []),
  ];
  return (
    <div
      className={`stage ${file ? "has-pic" : "is-empty"} ${rejectedShown ? "is-rejected" : ""}`}
      data-drop={props.drop}
    >
      {file &&
        (isVideo(file) ? (
          <video src={assetUrl(file)} controls loop muted playsInline preload="metadata" />
        ) : (
          <img src={assetUrl(file)} alt={props.label} />
        ))}
      {file && !isVideo(file) && <Expand src={assetUrl(file)} alt={props.label} />}
      {!file && !working && (
        <div className="stage-empty">
          {props.empty}
          {!blank && (props.onUpload || props.onPaste || props.choose) && (
            <div className="stage-add">
              {props.onUpload && (
                <button type="button" className="btn" onClick={pick}>
                  Upload
                </button>
              )}
              {props.onPaste && (
                <button type="button" className="btn" onClick={props.onPaste}>
                  Paste
                </button>
              )}
              {props.choose && (
                <AttachPicker
                  id={`stage-choose-${props.id}`}
                  groups={props.choose.groups}
                  onAdd={props.choose.onPick}
                  upId={upId}
                  label="From the film"
                  title="Choose a picture"
                  className="btn"
                />
              )}
            </div>
          )}
        </div>
      )}
      {file && !blank && !working && menu.length > 0 && (
        <div className="stage-more">
          <MoreMenu label={`More for this ${what}`} items={menu} />
        </div>
      )}
      {props.onUpload && <FileInput id={upId} accept="image/*" onFile={props.onUpload} />}
      {working && (
        <div className="stage-working" role="status">
          <Spin /> {props.workingText}
          {props.workingNote}
        </div>
      )}
      {!blank && file && props.tag && <span className="stage-tag">{props.tag}</span>}
      {!blank && file && !props.tag && status === "approved" && file === active && (
        <span className="stage-tag">✓ Approved</span>
      )}
      {rejectedShown && <span className="stage-tag is-rejected">✕ Rejected</span>}
      {many && (
        <>
          <button
            type="button"
            className="stage-arrow prev"
            onClick={() => setAt(Math.max(0, at - 1))}
            disabled={at <= 0}
            aria-label="Earlier version"
          >
            ‹
          </button>
          <button
            type="button"
            className="stage-arrow next"
            onClick={() => setAt(Math.min(versions.length - 1, at + 1))}
            disabled={at >= versions.length - 1}
            aria-label="Later version"
          >
            ›
          </button>
          <span className="stage-count" aria-live="polite">
            {at + 1} / {versions.length}
            {props.versionNote && file && <span className="stage-count-note">{props.versionNote(file, at)}</span>}
          </span>
        </>
      )}
      {!blank && file && file !== active && !working && (
        <button type="button" className="btn sm stage-use" onClick={() => onUse(file)}>
          Use this version
        </button>
      )}
    </div>
  );
}
