// A small action menu (the Edit bar's ⋯): an icon trigger that opens a list of one-shot actions, not a
// value picker — no ticks, no current selection. Shares Dropdown's list/option look and keyboard shape (↑↓ move,
// Enter or Space picks, Esc or Tab closes, a click outside closes it); see web/js/ui/Dropdown.tsx for the value-
// picking sibling this borrows its CSS from (.dr-dd-list, .dr-dd-opt).
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  hint?: string; // shown as a tooltip, since the list has no room for a second line
  danger?: boolean;
  divider?: boolean; // a thin rule above this one
  disabled?: boolean;
}

interface MenuProps {
  items: MenuItem[];
  label: string; // what a screen reader calls the trigger, e.g. "More"
  trigger?: string; // the trigger's symbol
  className?: string;
}

export function Menu({ items, label, trigger = "⋯", className = "" }: MenuProps) {
  const [open, setOpen] = useState(false),
    [at, setAt] = useState(0);
  const root = useRef<HTMLSpanElement>(null),
    btn = useRef<HTMLButtonElement>(null),
    list = useRef<HTMLUListElement>(null);
  const id = useId();

  const show = () => {
    setAt(0);
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const choose = (i: number) => {
    const it = items[i];
    close();
    if (it && !it.disabled) it.onSelect();
  };

  useLayoutEffect(() => {
    if (open) list.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && close(false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const onListKey = (e: KeyboardEvent) => {
    const enabled = items.map((it, i) => i).filter(i => !items[i].disabled),
      last = items.length - 1,
      move: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: last };
    if (e.key in move) {
      e.preventDefault();
      setAt(Math.min(last, Math.max(0, move[e.key])));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (enabled.includes(at)) choose(at);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // only the menu closes, not the sheet or panel it's in
      close();
    } else if (e.key === "Tab") close(false);
  };

  return (
    <span ref={root} className={`dr-dd dr-menu ${open ? "is-open" : ""} ${className}`}>
      <button
        ref={btn}
        type="button"
        className="icon-btn dr-menu-trigger"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : show())}
      >
        {trigger}
      </button>
      {open && (
        <ul
          ref={list}
          id={id}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          className="dr-dd-list dr-menu-list"
          onKeyDown={onListKey}
        >
          {items.map((it, i) => (
            <li
              key={it.label}
              role="menuitem"
              aria-disabled={it.disabled || undefined}
              title={it.hint}
              className={[
                "dr-dd-opt",
                i === at ? "is-active" : "",
                it.divider ? "has-divider" : "",
                it.danger ? "danger" : "",
                it.disabled ? "is-disabled" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onPointerMove={() => !it.disabled && setAt(i)}
              onClick={() => choose(i)}
            >
              {it.label}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
