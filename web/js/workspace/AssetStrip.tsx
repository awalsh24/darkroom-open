// The strip along the bottom of Locations and Characters: every item in groups, the same size and place as the shot
// timeline on Frames and Animate. Click one to work on it, or step through them with ← and →; "+" tiles add one to a group.
// Drag its top edge to make it taller; drag a tile with a picture onto a prompt box to send that picture with it. A tile
// can carry a ✕ (on hover) that deletes what it stands for.
import { Fragment, useId, useLayoutEffect, useRef } from "react";
import { useStripKeys } from "./useStripKeys.js";
import { StripHandle } from "./stripSize.js";
import { StripTile, type StripItem } from "./StripTile.js";
import { ReviewBadge } from "./ReviewBadge.js";
import { state } from "../store.js";

export type { StripItem };
export interface StripGroup {
  label: string;
  items: StripItem[];
  add?: { label: string; onClick: () => void };
}

interface Props {
  label: string;
  groups: StripGroup[];
  selected: string;
  onPick: (key: string) => void;
  shape?: "film" | "square";
}

export function AssetStrip({ label, groups, selected, onPick, shape = "film" }: Props) {
  const row = useRef<HTMLDivElement>(null),
    ids = useId(),
    filtering = !!state.reviewFilter,
    // The badge's count, scoped to this strip: just what's in these groups, not the whole film.
    reviewTotal = groups.reduce((n, g) => n + g.items.filter(it => it.mark?.status === "review").length, 0),
    // "Show only unapproved items": the add tile isn't one, so it goes too; a group left with nothing
    // to review just isn't shown.
    shown = filtering
      ? groups
          .map(g => ({ ...g, items: g.items.filter(it => it.mark?.status === "review"), add: undefined }))
          .filter(g => g.items.length)
      : groups;
  useStripKeys(
    shown.flatMap(g => g.items.map(it => it.key)),
    selected,
    onPick,
  );
  // Keep the selected item in view by scrolling the strip only, never the page.
  useLayoutEffect(() => {
    const strip = row.current,
      on = strip?.querySelector<HTMLElement>(".tl-shot.on");
    if (!strip || !on) return;
    const a = on.offsetLeft - strip.offsetLeft,
      b = a + on.offsetWidth;
    if (a < strip.scrollLeft) strip.scrollLeft = a - 24;
    else if (b > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = b - strip.clientWidth + 24;
  }, [selected]);
  return (
    <nav className="shot-timeline asset-strip" aria-label={label}>
      <StripHandle />
      <ReviewBadge count={reviewTotal} />
      <div className="tl-row" ref={row}>
        {shown.map((g, gi) => (
          <Fragment key={g.label}>
            <div className="strip-group" role="group" aria-label={g.label}>
              <span className="strip-label">{g.label}</span>
              <div className="strip-items">
                {g.items.map((it, ii) => (
                  // The dot's id comes from its place, not its key: a film's ids can hold spaces.
                  <StripTile
                    key={it.key}
                    item={it}
                    on={it.key === selected}
                    onPick={() => onPick(it.key)}
                    shape={shape}
                    markId={it.mark ? `${ids}-${gi}-${ii}` : undefined}
                  />
                ))}
                {g.add && (
                  <button type="button" className={`strip-add thumb-${shape}`} onClick={g.add.onClick}>
                    {g.add.label}
                  </button>
                )}
              </div>
            </div>
          </Fragment>
        ))}
      </div>
    </nav>
  );
}
