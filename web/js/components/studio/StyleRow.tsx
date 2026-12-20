// The style row at the foot of a prompt box. Folded, it says which style the picture is drawn in: the film's
// style bible, a named style from Film settings, or custom text for this picture alone. Change opens the exact style
// text that is sent; typing in it makes it custom, Reset goes back to the film's, and "Save as a style" turns the text
// into a named style other pictures can pick. Empty custom text sends no style at all.
import { useState } from "react";
import { toast } from "../../util.js";
import { Action, PlusIcon } from "../../ui/Action.js";
import { Dropdown } from "../../ui/Dropdown.js";
import { useFilm } from "../../react/useFilm.js";
import type { Styled } from "/shared/frames.js";

export interface StyleChoice {
  style: string | null;
  ownStyle: string | null;
}

interface StyleRowProps {
  value: Styled;
  onChange: (v: StyleChoice) => void;
  onSaveAs: (name: string, text: string) => void;
  suggestName: string;
}

const FILM = "__film",
  OWN = "__own";
const FILM_STYLE: StyleChoice = { style: null, ownStyle: null };
const CUSTOM = "Custom for this picture";

function SaveAs({ names, suggest, onSave }: { names: string[]; suggest: string; onSave: (name: string) => void }) {
  const [name, setName] = useState<string | null>(null);
  if (name === null)
    return (
      <Action tone="raised" icon={<PlusIcon />} className="pc-style-saveas" onClick={() => setName(suggest)}>
        Save as a style
      </Action>
    );
  const save = () => {
    const to = name.trim();
    if (!to) return toast("A style needs a name.", { error: true });
    if (names.includes(to)) return toast(`There's already a style called "${to}".`, { error: true });
    onSave(to);
    setName(null);
  };
  return (
    <span className="pc-style-save">
      <input
        className="inp"
        value={name}
        aria-label="New style name"
        autoFocus
        onChange={e => setName(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") setName(null);
        }}
      />
      <Action tone="raised" onClick={save}>
        Save
      </Action>
      <Action onClick={() => setName(null)}>Cancel</Action>
    </span>
  );
}

export function StyleRow({ value, onChange, onSaveAs, suggestName }: StyleRowProps) {
  const film = useFilm(),
    [open, setOpen] = useState(false);
  const styles = film.styles || {},
    names = Object.keys(styles),
    own = typeof value.ownStyle === "string",
    named = !own && value.style && styles[value.style] ? value.style : null,
    text = own ? value.ownStyle || "" : named ? styles[named].image || "" : film.style || "",
    differs = own || !!named;
  const pick = (v: string) =>
    onChange(v === FILM ? FILM_STYLE : v === OWN ? { style: null, ownStyle: text } : { style: v, ownStyle: null });
  return (
    <div className={`pc-style ${differs ? "is-own" : ""}`}>
      <div className="pc-style-row">
        <span className="pc-style-label">Style</span>
        {open ? (
          <Dropdown
            label="Style"
            value={own ? OWN : named || FILM}
            onChange={pick}
            options={[
              { value: FILM, label: "Film style" },
              ...names.map((n, i) => ({ value: n, label: n, divider: i === 0 })),
              { value: OWN, label: CUSTOM, divider: true },
            ]}
          />
        ) : (
          <span className="pc-style-name">{own ? CUSTOM : named || "Film style"}</span>
        )}
        <span className="pc-style-actions">
          {open && differs && <Action onClick={() => onChange(FILM_STYLE)}>Reset</Action>}
          <Action aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Done" : "Change"}
          </Action>
        </span>
      </div>
      {open && (
        <div className="pc-style-body">
          <textarea
            className="inp"
            rows={4}
            value={text}
            aria-label="Style text"
            placeholder="No style is sent with this picture."
            onChange={e => onChange({ style: null, ownStyle: e.target.value })}
          />
          {own && text.trim() !== "" && (
            <SaveAs names={names} suggest={suggestName} onSave={name => onSaveAs(name, text.trim())} />
          )}
        </div>
      )}
    </div>
  );
}
