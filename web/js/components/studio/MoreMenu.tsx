// The ⋯ menu: the rare actions of an editor (paste, upload, remove, delete) in one place, so the page shows only
// what you use every time. Esc or a click elsewhere closes it.
import { useEffect, useRef, useState } from "react";

export interface MoreItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  danger?: boolean;
}

export function MoreMenu({ label, items }: { label: string; items: MoreItem[] }) {
  const [open, setOpen] = useState(false),
    box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className={`more-menu ${open ? "is-open" : ""}`} ref={box}>
      <button
        type="button"
        className="more-btn"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        ⋯
      </button>
      {open && (
        <div className="more-list" role="menu">
          {items.map(x => (
            <button
              key={x.label}
              type="button"
              role="menuitem"
              className={x.danger ? "is-danger" : undefined}
              disabled={x.disabled}
              title={x.title}
              onClick={() => {
                setOpen(false);
                x.onClick();
              }}
            >
              {x.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
