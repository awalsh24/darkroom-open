// One picture tile, the same on the Locations and Characters strip and in the References pane on Frames and
// Animate: the picture in the film's shape with its status dot, its name under it, a white outline when it's the one
// picked (or in use on the shot), and on hover a ✕ that deletes it or a ✎ that opens it to change. A tile with a
// picture can be dragged onto a prompt box to send that picture with it.
import { ATTACH_DRAG } from "../components/studio/PromptComposer.js";
import { StatusDot, Thumbnail, type Status } from "../ui/Media.js";

export interface StripItem {
  key: string;
  name: string;
  src?: string | null;
  label?: string; // shown in place of a picture, e.g. "Style"
  mark?: { status: Status; what: string }; // the status dot, read as the button's description
  attach?: string | null; // its attach id (shared/attach.ts): dragging the tile onto a prompt box attaches its picture
  remove?: { label: string; onClick: () => void }; // a ✕ on hover that deletes it (it asks first)
  edit?: { label: string; onClick: () => void }; // a ✎ on hover (and double-click) that opens it to change
  tag?: string; // on the picture: how it's used on the shot ("Location", "Reference")
  title?: string; // the tooltip, when it says more than the name
}

interface Props {
  item: StripItem;
  on: boolean;
  onPick: () => void;
  shape?: "film" | "square";
  markId?: string; // the status dot's id, for the button's description
  pressed?: boolean; // a toggle (in use on the shot) rather than the one picked
}

export function StripTile({ item: it, on, onPick, shape = "film", markId, pressed }: Props) {
  return (
    <div
      className={`tl-shot ${on ? "on" : ""}`}
      draggable={!!it.attach}
      onDragStart={e => {
        if (!it.attach) return;
        e.dataTransfer.setData(ATTACH_DRAG, it.attach);
        e.dataTransfer.effectAllowed = "copy";
      }}
    >
      <button
        type="button"
        className={`tl-pick ${!pressed && on ? "on" : ""}`}
        onClick={onPick}
        onDoubleClick={
          it.edit
            ? e => {
                e.preventDefault();
                it.edit?.onClick();
              }
            : undefined
        }
        aria-current={!pressed && on ? "true" : undefined}
        aria-pressed={pressed ? on : undefined}
        aria-label={it.name}
        aria-describedby={markId}
        title={it.title || it.name}
      >
        <Thumbnail src={it.src || null} label={it.label || "Empty"} shape={shape}>
          {it.tag && <span className="use-tag">{it.tag}</span>}
          {it.mark && <StatusDot id={markId} {...it.mark} />}
        </Thumbnail>
      </button>
      {it.remove && (
        <button
          type="button"
          className="strip-x"
          onClick={it.remove.onClick}
          aria-label={it.remove.label}
          title={it.remove.label}
        >
          ✕
        </button>
      )}
      {it.edit && (
        <button
          type="button"
          className="strip-x strip-edit"
          onClick={it.edit.onClick}
          aria-label={it.edit.label}
          title={it.edit.label}
        >
          ✎
        </button>
      )}
      <span className="strip-name">{it.name}</span>
    </div>
  );
}
