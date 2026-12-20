// The overhaul's dropdown: Darkroom's own menu, not the browser's. The trigger reads like a quiet Action with a
// chevron; the list opens under it (over it when there's no room below) on a raised panel, the current choice ticked.
// Keyboard: ↑↓ move, Enter or Space picks, Esc or Tab closes; Home and End jump. A click outside closes it.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface DropdownOption {
  value: string;
  label: string;
  hint?: string; // a short second line, only where it's needed
  divider?: boolean; // a thin rule above this one
}

interface DropdownProps {
  options: DropdownOption[];
  value: string;
  onChange: (value: string) => void;
  label: string; // what a screen reader calls it, e.g. "Style"
  className?: string;
}

const Chevron = () => (
  <svg
    className="dr-dd-chev"
    viewBox="0 0 16 16"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
  >
    <path d="M4.5 6.5 8 10l3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Tick = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
    <path d="M3.5 8.5 6.5 11.5 12.5 5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function Dropdown({ options, value, onChange, label, className = "" }: DropdownProps) {
  const [open, setOpen] = useState(false),
    [at, setAt] = useState(0),
    [up, setUp] = useState(false);
  const root = useRef<HTMLSpanElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    list = useRef<HTMLUListElement>(null);
  const id = useId(),
    current = options.find(o => o.value === value) || options[0];

  const show = () => {
    setAt(Math.max(0, options.indexOf(current)));
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  const choose = (i: number) => {
    const o = options[i];
    if (o && o.value !== value) onChange(o.value);
    close();
  };

  // Open under the trigger, or over it when the list wouldn't fit below.
  useLayoutEffect(() => {
    if (!open || !list.current || !trigger.current) return;
    const below = window.innerHeight - trigger.current.getBoundingClientRect().bottom;
    setUp(below < list.current.offsetHeight + 12);
    list.current.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && close(false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const onListKey = (e: KeyboardEvent) => {
    const last = options.length - 1,
      move: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: last };
    if (e.key in move) {
      e.preventDefault();
      setAt(Math.min(last, Math.max(0, move[e.key])));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(at);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // only the menu closes, not the sheet or panel it's in
      close();
    } else if (e.key === "Tab") close(false);
  };

  return (
    <span ref={root} className={`dr-dd ${open ? "is-open" : ""} ${className}`}>
      <button
        ref={trigger}
        type="button"
        className="dr-dd-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`${label}: ${current?.label || ""}`}
        onClick={() => (open ? close() : show())}
        onKeyDown={e => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            show();
          }
        }}
      >
        <span className="dr-dd-value">{current?.label}</span>
        <Chevron />
      </button>
      {open && (
        <ul
          ref={list}
          id={id}
          role="listbox"
          aria-label={label}
          aria-activedescendant={`${id}-${at}`}
          tabIndex={-1}
          className={`dr-dd-list ${up ? "is-up" : ""}`}
          onKeyDown={onListKey}
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${id}-${i}`}
              role="option"
              aria-selected={o.value === value}
              className={`dr-dd-opt ${i === at ? "is-active" : ""} ${o.divider ? "has-divider" : ""}`}
              onPointerMove={() => setAt(i)}
              onClick={() => choose(i)}
            >
              <span className="dr-dd-tick">{o.value === value && <Tick />}</span>
              <span className="dr-dd-text">
                <span>{o.label}</span>
                {o.hint && <small>{o.hint}</small>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
