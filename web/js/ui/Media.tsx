// Pictures and the small marks around them. Thumbnails take the film's own shape (9:16 or 16:9) from --ar, so nothing
// assumes one format.
import type { ReactNode } from "react";
import { Expand } from "./Lightbox.js";

interface ThumbnailProps {
  src?: string | null;
  label?: string; // shown when there's no picture
  shape?: "film" | "square";
  className?: string;
  children?: ReactNode; // marks laid over the picture (status, number, in-use badge)
}

export function Thumbnail({ src, label = "Empty", shape = "film", className = "", children }: ThumbnailProps) {
  return (
    <span className={`thumb thumb-${shape} ${src ? "" : "is-empty"} ${className}`}>
      {src ? <img src={src} alt="" loading="lazy" draggable={false} /> : <span className="thumb-label">{label}</span>}
      {src && <Expand src={src} />}
      {children}
    </span>
  );
}

// The one place status colors appear (with error text): green approved, yellow needs review, grey and turning while
// working, red failed, violet rejected (a decision made, not a second error - a hue away from red/orange/yellow/green
// keeps it legible at the dot's small size and under color blindness, rather than relying on shade alone), orange out
// of date, an outline when empty. "changed" is also yellow: an approved picture or clip whose prompt moved
// on since, distinct from "stale" because it's still approved underneath. A still shot's clip needs approving too,
// the same as a real one: review or approved, never its own color.
export type Status = "empty" | "working" | "review" | "approved" | "failed" | "rejected" | "stale" | "changed";
export const STATUS_WORDS: Record<Status, string> = {
  empty: "Empty",
  working: "Working",
  review: "Needs review",
  approved: "Approved",
  failed: "Failed",
  rejected: "Rejected",
  stale: "Out of date",
  changed: "Prompt changed",
};

export function StatusDot({ status, what, id }: { status: Status; what: string; id?: string }) {
  const words = `${what}: ${STATUS_WORDS[status]}`;
  return (
    <span id={id} className={`sdot s-${status}`} title={words} aria-label={words} role="img">
      {status === "working" && (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
          <path d="M12.5 1.5v3h-3" />
        </svg>
      )}
    </span>
  );
}

export function StatusChip({ status, children }: { status: Status; children?: ReactNode }) {
  return (
    <span className={`schip s-${status}`}>
      <StatusDot status={status} what="Status" />
      {children ?? STATUS_WORDS[status]}
    </span>
  );
}

interface ChipProps {
  children: ReactNode;
  image?: string | null;
  onRemove?: () => void;
  removeLabel?: string;
  className?: string;
}

export function Chip({ children, image, onRemove, removeLabel = "Remove", className = "" }: ChipProps) {
  return (
    <span className={`chip2 ${className}`}>
      {image && <img src={image} alt="" loading="lazy" />}
      <span className="chip2-text">{children}</span>
      {onRemove && (
        <button type="button" className="chip2-x" onClick={onRemove} aria-label={removeLabel} title={removeLabel}>
          ✕
        </button>
      )}
    </span>
  );
}
