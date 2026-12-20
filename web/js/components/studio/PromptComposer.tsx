// The one prompt box for making a picture, from the same family as Story's: the pictures sent with the prompt sit
// along its top like attachments in a chat; the text fills the rest. Hovering it shows a copy button in its top right
// (✓ once copied). Pictures come in by "+ Add a reference", by dropping a file or pasting one, or by dragging a tile from
// the bottom strip (or another picture in the film) onto the box. A chip never opens anything of its own: click
// it and it just opens full screen in the Lightbox, the same as any other picture in the app; "Change" (what a frame
// starts from, its continuity picture) and the caption field live inside that dialog, not on the chip itself.
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from "react";
import { assetUrl, render, state } from "../../store.js";
import { useStore } from "../../react/useFilm.js";
import { FileInput } from "../../react/fields.js";
import { PickerPanel, type Group } from "../Picker.js";
import { openLightbox } from "../../ui/Lightbox.js";
import type { AttachGroup } from "/shared/attach.js";

// A picture in the film dragged onto a prompt box carries its attach id under this type (shared/attach.ts names them).
export const ATTACH_DRAG = "application/x-darkroom-attach";

export interface RefChip {
  key: string; // what removing, captioning or picking for it refers to
  file: string | null; // null: the picture it names isn't made yet
  name: string;
  caption?: string;
  // A frame's chips say what each picture is for, and some can't be removed from the box. The label under
  // the thumbnail is always just its name, inherited from whatever it already is (a location, a character, "Start");
  // tag only overrides that when a shorter word is clearer than the full name. Every chip looks and behaves the same
  // (no per-chip popup, anywhere a prompt box shows pictures): its name below it, on hover an ✕ where it's
  // removable, and a click opens it full screen in the Lightbox - which is also where `pick` and the caption field
  // live, so there's nothing on the chip itself but the picture and its name.
  tag?: string;
  locked?: boolean; // no ✕: it goes by another setting, or by `pick` in the Lightbox
  noCaption?: boolean; // nothing to say what to take from it
  notSent?: string; // kept on the shot but not sent now, and why
  pick?: { groups: Group[]; current: string; label: string; onPick: (v: string) => void }; // "Change" in the Lightbox
}

export interface PromptComposerProps {
  id: string; // unique on the page, e.g. "sheet:main"
  label: string; // what a screen reader calls the text box
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  pinned?: RefChip[]; // attached for you and not removable here (the picture being updated, an angle's location)
  refs: RefChip[];
  onRemoveRef: (key: string) => void;
  onCaption?: (key: string, caption: string) => void;
  captionHint?: string;
  groups: AttachGroup[]; // what "+ Add a reference" offers
  onAddRef: (v: string) => void;
  onUpload: (f: File | undefined) => void;
  onCopy: () => Promise<boolean>;
  copyLabel?: string;
  drop?: string; // a drop zone key: a file dropped on the box is uploaded as a reference (main.tsx)
  focus?: boolean; // put the cursor in the text when this turns true (starting an update)
  canAttach?: boolean; // false: this picture sends no pictures of its own choosing, so there's nothing to add
  children?: ReactNode; // at the foot of the box, under "+ Add a reference" (the style row)
}

const UPLOAD = "__upload";
const COPIED_MS = 1600;

function CopyIcon({ done }: { done: boolean }) {
  return done ? (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M5 12.5l4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
    </svg>
  );
}

function CopyButton({ onCopy, label }: { onCopy: () => Promise<boolean>; label: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    if (!(await onCopy())) return;
    setDone(true);
    setTimeout(() => setDone(false), COPIED_MS);
  };
  return (
    <button
      type="button"
      className={`pc-copy ${done ? "is-done" : ""}`}
      onClick={copy}
      aria-label={done ? "Copied" : label}
      title={done ? "Copied to clipboard" : label}
    >
      <CopyIcon done={done} />
      {done && <span>Copied</span>}
    </button>
  );
}

function Chip({
  chip,
  pinned,
  onRemove,
  onCaption,
  captionHint,
}: {
  chip: RefChip;
  pinned?: boolean;
  onRemove?: () => void;
  onCaption?: (caption: string) => void;
  captionHint?: string;
}) {
  const tip = [chip.caption ? `${chip.name}: ${chip.caption}` : chip.name, chip.notSent].filter(Boolean).join(" · ");
  const view = () =>
    openLightbox(chip.file ? assetUrl(chip.file) : null, chip.name, {
      pick: chip.pick,
      caption: onCaption
        ? { value: chip.caption || "", placeholder: captionHint || "What to take from it", onChange: onCaption }
        : undefined,
    });
  return (
    <span
      className={`pc-chip ${pinned ? "is-pinned" : ""} ${chip.notSent ? "is-not-sent" : ""} ${!chip.file ? "is-unset" : ""}`}
      title={tip}
    >
      <button type="button" className="pc-thumb" onClick={view} aria-label={`View ${chip.name}`}>
        {chip.file ? (
          <img src={assetUrl(chip.file)} alt="" />
        ) : (
          <span className="pc-none" aria-hidden="true">
            +
          </span>
        )}
      </button>
      <span className="pc-tag">{chip.tag || chip.name}</span>
      {onRemove && (
        <button type="button" className="pc-x" onClick={onRemove} aria-label={`Stop sending ${chip.name}`}>
          ✕
        </button>
      )}
    </span>
  );
}

// "+ Add a reference" and the picker it opens: "Upload from your computer…" (the file input upId), then every picture in
// the film. The row under a picture uses it for "+ View" too.
export function AttachPicker({
  id,
  groups,
  onAdd,
  upId,
  label = "+ Add a reference",
  title = "Add a reference",
  className = "pc-add-btn",
}: {
  id: string;
  groups: AttachGroup[];
  onAdd: (v: string) => void;
  upId: string;
  label?: ReactNode;
  title?: string;
  className?: string;
}) {
  const open = useStore().refPicker === id;
  const toggle = () => {
    state.refPicker = open ? null : id;
    render();
  };
  const options: Group[] = [
    ["", [{ v: UPLOAD, label: "Upload from your computer…" }]],
    ...groups.map(([g, xs]): Group => [g, xs.map(x => ({ v: x.v, label: x.label, thumb: x.file }))]),
  ];
  const pick = (v: string) => {
    state.refPicker = null;
    render();
    if (v === UPLOAD) document.getElementById(upId)?.click();
    else onAdd(v);
  };
  return (
    <span className="pc-add">
      <button
        type="button"
        className={className}
        onClick={toggle}
        aria-expanded={open}
        aria-label={typeof label === "string" ? undefined : title}
      >
        {label}
      </button>
      {open && (
        <PickerPanel groups={options} current={null} label={title} placeholder="Search pictures…" onPick={pick} />
      )}
    </span>
  );
}

const draggedAttach = (e: DragEvent) => [...e.dataTransfer.types].includes(ATTACH_DRAG);

export function PromptComposer(props: PromptComposerProps) {
  const { id, label, value, onChange, placeholder, pinned = [], refs, onRemoveRef, onCaption, captionHint } = props;
  const [over, setOver] = useState(false),
    upId = `pc-up-${id.replace(/[^\w-]/g, "-")}`,
    box = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (props.focus) text.current?.focus();
  }, [props.focus]);
  const pastedImage = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith("image/"));
    if (!f) return;
    e.preventDefault();
    props.onUpload(f);
  };
  return (
    <div
      ref={box}
      className={`prompt-composer ${over ? "is-over" : ""} ${props.focus ? "is-updating" : ""}`}
      data-drop={props.drop}
      onDragOver={e => {
        if (!draggedAttach(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={e => {
        if (!box.current?.contains(e.relatedTarget as Node)) setOver(false);
      }}
      onDrop={e => {
        if (!draggedAttach(e)) return;
        e.preventDefault();
        setOver(false);
        const v = e.dataTransfer.getData(ATTACH_DRAG);
        if (v) props.onAddRef(v);
      }}
    >
      <CopyButton onCopy={props.onCopy} label={props.copyLabel || "Copy prompt"} />
      {(pinned.length > 0 || refs.length > 0) && (
        <div className="pc-chips">
          {pinned.map(c => (
            <Chip key={c.key} chip={c} pinned />
          ))}
          {refs.map(r => (
            <Chip
              key={r.key}
              chip={r}
              onRemove={r.locked ? undefined : () => onRemoveRef(r.key)}
              onCaption={onCaption && !r.noCaption ? c => onCaption(r.key, c) : undefined}
              captionHint={captionHint}
            />
          ))}
        </div>
      )}
      <textarea
        ref={text}
        className="pc-text"
        value={value}
        onChange={e => onChange(e.target.value)}
        onPaste={pastedImage}
        placeholder={placeholder}
        aria-label={label}
        spellCheck={false}
      />
      {props.canAttach !== false && (
        <div className="pc-foot">
          <AttachPicker id={id} groups={props.groups} onAdd={props.onAddRef} upId={upId} />
          <FileInput id={upId} accept="image/*" onFile={props.onUpload} />
        </div>
      )}
      {props.children}
    </div>
  );
}
