// The prompt box's "+ Add a reference", and anything else a chip opens (what a frame starts from, its continuity
// picture): a searchable list with pictures instead of a long dropdown. Clicking the trigger opens a search box over
// every choice, grouped and filtered as you type. Arrow keys move, Enter picks, Esc closes, clicking outside closes.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { BaseOption } from "/shared/frames.js";
import { assetUrl, render, state } from "../store.js";

export interface Choice {
  v: string;
  label: string;
  help?: string;
  thumb?: string | null;
  free?: boolean;
}
export type Group = [string, Choice[]];

function close() {
  state.refPicker = state.chipPick = null;
  render();
}

export function PickerPanel({
  groups,
  current,
  label,
  placeholder = "Search frames and settings…",
  onPick,
}: {
  groups: Group[];
  current: string | null;
  label: string;
  placeholder?: string;
  onPick: (v: string) => void;
}) {
  const [query, setQuery] = useState(""),
    [hot, setHot] = useState(-1),
    box = useRef<HTMLDivElement>(null);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shows = (o: Choice) => words.every(w => `${o.label} ${o.help || ""}`.toLowerCase().includes(w));
  const visible = groups.flatMap(([, xs]) => xs.filter(shows));
  const hotChoice = words.length ? visible[Math.max(0, hot)] : visible[hot];

  useEffect(() => {
    const outside = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest?.(".picker") && !t.closest?.(".pick-btn") && !t.closest?.("[aria-expanded]")) close();
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, []);
  useEffect(() => {
    box.current?.querySelector(".is-hot")?.scrollIntoView({ block: "nearest" });
  }, [hot]);

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setHot(i => (i + (e.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const pick = hotChoice || visible[0];
      if (pick) onPick(pick.v);
    }
  };
  return (
    <div className="picker" role="dialog" aria-label={label} ref={box} onKeyDown={keys}>
      <input
        className="inp picker-search"
        placeholder={placeholder}
        aria-label="Search"
        autoFocus
        value={query}
        onChange={e => {
          setQuery(e.target.value);
          setHot(-1);
        }}
      />
      <div className="picker-list" role="listbox">
        {groups.map(([g, xs]) => (
          <div className="picker-group" key={g} hidden={!xs.some(shows)}>
            <div className="picker-head">{g}</div>
            {xs.map(o => (
              <button
                key={o.v}
                className={`picker-item ${o.v === current ? "is-cur" : ""} ${o === hotChoice ? "is-hot" : ""}`.trim()}
                role="option"
                hidden={!shows(o)}
                title={o.help || ""}
                onClick={() => onPick(o.v)}
              >
                <span className="pthumb">{o.thumb && <img src={assetUrl(o.thumb)} alt="" loading="lazy" />}</span>
                <span className="plabel">
                  {o.label}
                  {o.free && (
                    <>
                      {" "}
                      <span className="note">free</span>
                    </>
                  )}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <p className="note picker-empty" hidden={visible.length > 0}>
        Nothing matches.
      </p>
    </div>
  );
}

// What this frame starts from, grouped for the picker (opened from the Start chip itself, not a separate
// button — the chip is the one place a frame's pictures live, so changing one of them opens from there too).
export function baseGroups(options: BaseOption[]): Group[] {
  return ["Start", "Frames", "Settings"]
    .map((g): Group => [g, options.filter(o => (o.group || "Start") === g)])
    .filter(([, xs]) => xs.length);
}
