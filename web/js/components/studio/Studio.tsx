// The studio: the one editor for a picture a film makes, whatever it is. The picture on the left with its
// versions (‹ › on it), its own ⋯ on hover (the only one now) and the row of pictures that go with it
// underneath; on the right the name, one prompt box with the pictures it sends along its top and the style at its
// foot, and under it Approve, Reject, Update this image and Generate. "Update this image" attaches the picture to
// the same box, empties the stage, and the words typed become the change. What it edits comes in as a StudioModel
// (model.ts), one per kind (models/).
import { useEffect, useState } from "react";
import { edit } from "../../store.js";
import { toast } from "../../util.js";
import { Panel } from "../../react/fields.js";
import { ApproveButton } from "../ApproveButton.js";
import { EditableTitle } from "../CardHead.js";
import { RejectBar } from "../RejectBar.js";
import { rejectWithReason } from "../../ui/RejectDialog.js";
import { PromptComposer } from "./PromptComposer.js";
import { StyleRow, type StyleChoice } from "./StyleRow.js";
import { TileRow } from "./TileRow.js";
import { VersionStage } from "./VersionStage.js";
import { generateWording, type StudioModel, type StudioNotes } from "./model.js";

// "Save as a style" from the style row: the text becomes a named style in Film settings, and this picture uses it.
function saveNamedStyle(name: string, image: string, use: (v: StyleChoice) => void) {
  edit(p => {
    p.styles = { ...(p.styles || {}), [name]: { image, motion: "" } };
  });
  use({ style: name, ownStyle: null });
  toast(`Saved "${name}". Find it in Film settings › Style.`);
}

function Notes({ id, notes }: { id: string; notes: StudioNotes }) {
  return (
    <Panel id={`notes:${id}`} className="studio-notes" summary={notes.summary}>
      <label className="f">
        {notes.label} <span className="note">{notes.hint}</span>
        <textarea className="inp" rows={4} value={notes.value} onChange={e => notes.onChange(e.target.value)} />
      </label>
      {notes.extra}
    </Panel>
  );
}

// Above the prompt box: the verdict on what's on stage now — Approve, Reject, and (once rejected) why. Reached
// before you'd have to scroll past the prompt to find it, and before you'd write a new version over it by mistake.
// Nothing to verdict yet (no picture, or mid-update) shows nothing here.
function Verdict({ m, updating }: { m: StudioModel; updating: boolean }) {
  const pic = m.picture,
    working = pic.status === "working",
    rejected = !!m.reject?.rejected;
  if (updating || !pic.file) return null;
  return (
    <>
      {!rejected && (m.approve || m.reject) && (
        <div className="studio-verdict">
          {m.approve && <ApproveButton approved={m.approve.on} onToggle={m.approve.toggle} disabled={working} />}
          {m.reject && !m.approve?.on && (
            <button
              type="button"
              className="btn"
              onClick={() => m.reject && rejectWithReason(m.reject.onReject)}
              disabled={working}
            >
              ✕ Reject
            </button>
          )}
        </div>
      )}
      {m.reject?.rejected && (
        <div className="studio-rejected">
          <RejectBar rejected saved={m.reject.saved} onReject={m.reject.onReject} onUnreject={m.reject.onUnreject} />
        </div>
      )}
    </>
  );
}

// Under the prompt: what you do with the picture. While updating, only Cancel and Update.
function Actions({
  m,
  updating,
  note,
  onStart,
  onCancel,
  onUpdate,
}: {
  m: StudioModel;
  updating: boolean;
  note: string;
  onStart: () => void;
  onCancel: () => void;
  onUpdate: () => void;
}) {
  const g = m.generate,
    pic = m.picture,
    working = pic.status === "working",
    rejected = !!m.reject?.rejected;
  const { label, primary } = generateWording({
    hasPicture: g.hasPicture,
    promptChanged: g.promptChanged,
    rebased: g.reasons.length > 0,
    free: g.free,
  });
  const price = g.free ? "free" : g.price;
  if (updating)
    return (
      <div className="studio-actions">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary studio-go"
          onClick={onUpdate}
          disabled={working || !note.trim()}
          title={note.trim() ? "" : "Type what to change first"}
        >
          Update <span className="cost">{g.price}</span>
        </button>
      </div>
    );
  return (
    <>
      <div className="studio-actions">
        {m.modelPicker}
        {pic.file && (
          <button type="button" className="btn" onClick={onStart} disabled={working}>
            ↻ Update this image
          </button>
        )}
        {g.undo && g.promptChanged && (
          <button type="button" className="btn ghost" onClick={g.undo} disabled={working}>
            Undo prompt changes
          </button>
        )}
        <button
          type="button"
          className={`btn studio-go ${primary || rejected ? "primary" : ""}`}
          onClick={g.run}
          disabled={working || !!g.blocked}
        >
          {label} <span className="cost">{price}</span>
        </button>
      </div>
      {g.blocked && !working && !g.waiting && (
        <p className="note studio-why">
          {g.blocked} {g.blockedFix}
        </p>
      )}
    </>
  );
}

export function Studio({ model: m, inPanel }: { model: StudioModel; inPanel?: boolean }) {
  const [updating, setUpdating] = useState(false),
    [note, setNote] = useState("");
  const cancel = () => {
    setUpdating(false);
    setNote("");
  };
  useEffect(() => {
    if (!updating) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && cancel();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [updating]);
  // Another item picked: start clean.
  useEffect(() => {
    cancel();
  }, [m.id]);

  const pic = m.picture,
    name = m.title.name || m.title.fallback,
    at = pic.file ? pic.versions.indexOf(pic.file) : -1,
    // Why this picture is out of date, all together: the prompt (if it moved on) first, then anything else that
    // changed since it was made - one banner, styled and cleared the same way regardless of which it is.
    staleReasons = m.generate.promptChanged ? ["The prompt was changed", ...m.generate.reasons] : m.generate.reasons;
  const update = async () => {
    if (!note.trim()) return;
    if (await m.update(note.trim())) cancel();
  };
  const rejectedNow = !!m.reject?.rejected,
    refs = m.refs,
    pinned =
      updating && pic.file
        ? [{ key: "original", file: pic.file, name: `Version ${at + 1 || pic.versions.length}` }]
        : m.pinned;
  return (
    <article className={`studio ${inPanel ? "in-panel" : ""}`} aria-label={name} data-editor={m.editorKey}>
      <header className="studio-head">
        <div>
          <span className="studio-meta">{m.meta}</span>
          {m.metaExtra && <span className="studio-meta-extra">{m.metaExtra}</span>}
          {m.title.fixed ? (
            <h3 className="ctitle">{name}</h3>
          ) : (
            <EditableTitle
              name={m.title.name}
              fallback={m.title.fallback}
              renameKey={m.title.renameKey}
              onRename={m.title.onRename}
            />
          )}
        </div>
      </header>
      <div className="studio-pic">
        {m.generate.waiting && !updating && (
          <p className="studio-waiting" role="status">
            <b>Can&rsquo;t be generated yet.</b> {m.generate.waiting} {m.generate.blockedFix}
          </p>
        )}
        <VersionStage
          versions={pic.versions}
          active={pic.file}
          status={pic.status}
          onUse={pic.onUse}
          drop={pic.drop}
          blank={updating}
          label={pic.label}
          id={m.id}
          what={pic.what}
          onUpload={pic.onUpload}
          onPaste={pic.onPaste}
          menu={pic.menu}
          choose={pic.choose}
          rejected={rejectedNow}
          workingText={pic.workingText}
          empty={
            updating ? (
              <span>The new version appears here.</span>
            ) : (
              <span>
                <b>No {pic.what} yet</b>
                <br />
                {pic.emptyText}
              </span>
            )
          }
        />
        {staleReasons.length > 0 && pic.status !== "working" && !updating && (
          <p className="studio-prompt-changed" role="status">
            <b>{staleReasons.join(" · ")}</b> since this {pic.what} was {m.generate.keep ? "approved" : "made"}.
            {!m.generate.keep && " Regenerate to follow it."}
            {m.generate.keep && (
              <button type="button" className="studio-pc-x" aria-label="Keep it as it is now" onClick={m.generate.keep}>
                ✕
              </button>
            )}
          </p>
        )}
        {pic.error && pic.status !== "working" && (
          <div className="card-error" role="alert">
            <b>Last attempt failed.</b> {pic.error}
          </div>
        )}
        {pic.warning}
        {m.row && <TileRow row={m.row} />}
        {!updating && m.controls}
      </div>
      <div className="studio-side">
        <Verdict m={m} updating={updating} />
        <PromptComposer
          id={m.id}
          label={updating ? "What to change" : m.prompt.label}
          value={updating ? note : m.prompt.value}
          onChange={updating ? setNote : m.prompt.onChange}
          placeholder={updating ? "Describe what to change…" : m.prompt.placeholder}
          pinned={pinned}
          refs={refs?.chips || []}
          onRemoveRef={key => refs?.onRemove(key)}
          onCaption={refs ? refs.onCaption : undefined}
          captionHint={refs?.captionHint}
          groups={refs?.groups || []}
          onAddRef={v => refs?.onAdd(v)}
          onUpload={f => refs?.onUpload(f)}
          onCopy={() => (updating ? m.copyFix(note) : m.copy())}
          copyLabel={updating ? "Copy the change for Gemini" : "Copy prompt"}
          drop={refs?.drop}
          focus={updating}
          canAttach={!!refs}
        >
          {!updating && m.style && (
            <StyleRow
              value={m.style.value}
              onChange={m.style.onChange}
              onSaveAs={(name, text) => saveNamedStyle(name, text, m.style!.onChange)}
              suggestName={m.style.suggestName}
            />
          )}
          <Actions
            m={m}
            updating={updating}
            note={note}
            onStart={() => setUpdating(true)}
            onCancel={cancel}
            onUpdate={update}
          />
        </PromptComposer>
        {m.notes && !updating && <Notes id={m.id} notes={m.notes} />}
      </div>
    </article>
  );
}
