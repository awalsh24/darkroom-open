// Any picture, full screen: a ⤢ on a thumbnail or the stage opens it over the page, at its own size, never
// cropped. One dialog, mounted once in App (as ConfirmDialog is); `openLightbox(src)` opens it from anywhere.
// Esc or a click outside closes it. data-modal keeps the strip's ← → keys and the editor's shortcuts from firing
// underneath it, the same way the Walkthrough does.
// A reference chip opens here too, on its own click (no dropdown on the chip itself, ever) - `extra.pick`
// adds a "Change" button that opens the same picker a frame's start/continuity used to open from a separate control,
// and `extra.caption` adds the "what to take from it" field, both inside this one dialog instead of on the page.
import { useEffect, useState, useSyncExternalStore } from "react";
import { PickerPanel, type Group } from "../components/Picker.js";

export interface LightboxPick {
  groups: Group[];
  current: string;
  label: string;
  onPick: (v: string) => void;
}
export interface LightboxExtra {
  pick?: LightboxPick;
  caption?: { value: string; placeholder: string; onChange: (v: string) => void };
}

let openSrc: string | null = null;
let openAlt = "";
let openExtra: LightboxExtra | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

// src: null shows "no picture yet" instead of an image (a reference whose chip has nothing to show, e.g. a frame's
// start before it has one) - still worth opening when extra.pick can set it.
export function openLightbox(src: string | null, alt = "", extra: LightboxExtra | null = null) {
  openSrc = src;
  openAlt = alt;
  openExtra = extra;
  isOpen = true;
  notify();
}
let isOpen = false;
function close() {
  isOpen = false;
  notify();
}

export function Lightbox() {
  const open = useSyncExternalStore(subscribe, () => isOpen);
  const [showPick, setShowPick] = useState(false);
  useEffect(() => {
    if (!open) return;
    setShowPick(false);
    const keys = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener("keydown", keys, true);
    return () => document.removeEventListener("keydown", keys, true);
  }, [open]);
  if (!open) return null;
  const extra = openExtra;
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <div
      className="lightbox-scrim"
      data-modal
      role="dialog"
      aria-modal="true"
      aria-label={openAlt || "Picture"}
      onClick={close}
    >
      <button type="button" className="lightbox-close" onClick={close} aria-label="Close">
        ✕
      </button>
      <div className="lightbox-body" onClick={stop}>
        {openSrc ? (
          <img src={openSrc} alt={openAlt} className="lightbox-img" />
        ) : (
          <div className="lightbox-img lightbox-none">no picture yet</div>
        )}
        {(extra?.pick || extra?.caption) && (
          <div className="lightbox-extra">
            {extra.caption && (
              <input
                className="inp"
                autoFocus
                value={extra.caption.value}
                onChange={e => extra.caption?.onChange(e.target.value)}
                onKeyDown={e => e.key === "Enter" && close()}
                placeholder={extra.caption.placeholder}
                aria-label={`What to take from ${openAlt}`}
              />
            )}
            {extra.pick && (
              <>
                <button type="button" className="btn sm" onClick={() => setShowPick(!showPick)}>
                  Change
                </button>
                {showPick && (
                  <PickerPanel
                    groups={extra.pick.groups}
                    current={extra.pick.current}
                    label={extra.pick.label}
                    onPick={v => {
                      extra.pick?.onPick(v);
                      close();
                    }}
                  />
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// A small ⤢ control that opens a picture full screen, for anywhere a picture shows (the stage, a thumbnail that is
// itself inside a button already — a <span role="button">, not a real <button>, so it's never a button in a button).
// Stops the click reaching whatever the picture itself does (pick a tile, step a version) so both can live on one image.
export function Expand({ src, alt = "" }: { src: string; alt?: string }) {
  const onOpen = (e: { stopPropagation: () => void; preventDefault: () => void }) => {
    e.stopPropagation();
    e.preventDefault();
    openLightbox(src, alt);
  };
  return (
    <span
      role="button"
      tabIndex={0}
      className="pic-expand"
      aria-label="View full screen"
      title="View full screen"
      onClick={onOpen}
      onKeyDown={e => (e.key === "Enter" || e.key === " ") && onOpen(e)}
    >
      ⤢
    </span>
  );
}
