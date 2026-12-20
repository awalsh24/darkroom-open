// Style: the style bible every image follows, the line every clip gets, and named styles a shot (from a plan) or a sheet
// (from its prompt box) uses in place of both. One in use can't be renamed or deleted: it would quietly fall back.
import { useState } from "react";
import { copyText, toast } from "../../util.js";
import { state } from "../../store.js";
import { Button } from "../../ui/Button.js";
import { castOf, nameOf } from "/shared/cast.js";
import type { Film } from "../../../../shared/types.js";
import { newStyleName, type PageProps, type StyleRow } from "./draft.js";

// The standard recipe every character sheet is drawn to (4 turnaround views, 6 face close-ups, grey background):
// read-only and the same for every film, so it's shown once here to copy, not edited per film like the styles below.
function SheetPromptTemplate() {
  const text = state.health?.sheetPromptTemplate;
  if (!text) return null;
  return (
    <section className="fs-sec">
      <h3>Character sheet prompt</h3>
      <p className="note">What every character sheet is drawn to, on top of the character's own description.</p>
      <textarea className="inp" rows={7} value={text} readOnly />
      <div>
        <Button
          variant="ghost"
          onClick={async () => toast((await copyText(text)) ? "Copied." : "Couldn't copy; select it instead.")}
        >
          Copy
        </Button>
      </div>
    </section>
  );
}

// What uses a style: shots by their place on the timeline (counted the way they're shown), then sheets by name.
function usersOf(p: Film, name: string): string[] {
  const shots = p.shots.flatMap((s, i) => (s.style === name ? [i + 1] : []));
  return [
    ...(shots.length ? [`Shot ${shots.join(", ")}`] : []),
    ...castOf(p).flatMap(c => (c.style === name ? [nameOf(c)] : [])),
    ...(p.props || []).flatMap(x => (x.style === name ? [x.name] : [])),
  ];
}

function StyleItem({
  row,
  used,
  rows,
  set,
  remove,
}: {
  row: StyleRow;
  used: string[];
  rows: StyleRow[];
  set: (r: Partial<StyleRow>) => void;
  remove: () => void;
}) {
  const [name, setName] = useState(row.name),
    locked = used.length > 0,
    why = used.join(", ");
  // The name is the key shots use, so it's checked when you finish typing.
  const finish = () => {
    const to = name.trim();
    if (to === row.name) return;
    if (!to || rows.some(r => r !== row && r.name.trim() === to)) {
      setName(row.name);
      toast(to ? `There's already a style called "${to}".` : "A style needs a name.", { error: true });
      return;
    }
    set({ name: to });
  };
  return (
    <li className="fs-style">
      <div className="fs-style-head">
        <input
          className="inp"
          value={name}
          disabled={locked}
          title={locked ? `${why} uses this style` : undefined}
          aria-label="Style name"
          onChange={e => setName(e.target.value)}
          onBlur={finish}
          onKeyDown={e => e.key === "Enter" && e.currentTarget.blur()}
        />
        {locked && <span className="note">{why}</span>}
        <button
          type="button"
          className="fs-x"
          disabled={locked}
          onClick={remove}
          aria-label={`Delete ${row.name}`}
          title={locked ? `${why} uses this style` : "Delete"}
        >
          ✕
        </button>
      </div>
      <textarea
        className="inp"
        rows={3}
        value={row.image || ""}
        placeholder="Image style"
        aria-label={`Image style for ${row.name}`}
        onChange={e => set({ image: e.target.value })}
      />
      <input
        className="inp"
        value={row.motion || ""}
        placeholder="Clip style"
        aria-label={`Clip style for ${row.name}`}
        onChange={e => set({ motion: e.target.value })}
      />
    </li>
  );
}

function ShotStyles({ draft, change, film: p }: PageProps & { film: Film }) {
  const rows = draft.styles,
    setRow = (key: string, r: Partial<StyleRow>) =>
      change({ styles: rows.map(x => (x.key === key ? { ...x, ...r } : x)) }),
    add = () => {
      const name = newStyleName(rows);
      change({ styles: [...rows, { key: `new-${Date.now().toString(36)}`, name, image: "", motion: "" }] });
    };
  return (
    <section className="fs-sec" aria-labelledby="fs-shot-styles">
      <h3 id="fs-shot-styles">Other styles</h3>
      <p className="note">Used instead of the above by the shots and sheets that pick one.</p>
      {rows.length > 0 && (
        <ul className="fs-styles">
          {rows.map(r => (
            <StyleItem
              key={r.key}
              row={r}
              rows={rows}
              used={usersOf(p, r.name)}
              set={x => setRow(r.key, x)}
              remove={() => change({ styles: rows.filter(x => x.key !== r.key) })}
            />
          ))}
        </ul>
      )}
      <div>
        <Button variant="ghost" onClick={add}>
          + Add style
        </Button>
      </div>
    </section>
  );
}

export function Style(props: PageProps & { film: Film }) {
  const { draft, change } = props;
  return (
    <>
      <section className="fs-sec">
        <h3>
          <label htmlFor="fs-image-style">Image style</label>
        </h3>
        <textarea
          className="inp"
          rows={7}
          value={draft.style}
          onChange={e => change({ style: e.target.value })}
          placeholder="Medium, light, color, lens, texture."
          id="fs-image-style"
        />
      </section>
      <section className="fs-sec">
        <h3>
          <label htmlFor="fs-style-limits">Style limits</label>
        </h3>
        <textarea
          className="inp"
          rows={3}
          value={draft.styleLimits}
          onChange={e => change({ styleLimits: e.target.value })}
          placeholder="What a picture can't show on its own, e.g. no mouths move, full-bleed, film grain. Sent in place of the style bible once a style frame is approved."
          id="fs-style-limits"
        />
      </section>
      <section className="fs-sec">
        <h3>
          <label htmlFor="fs-clip-style">Clip style</label>
        </h3>
        <textarea
          className="inp"
          rows={2}
          value={draft.motionStyle}
          onChange={e => change({ motionStyle: e.target.value })}
          placeholder="One line, added to every clip."
          id="fs-clip-style"
        />
      </section>
      <section className="fs-sec">
        <h3>
          <label htmlFor="fs-sound">Sound</label>
        </h3>
        <textarea
          className="inp"
          rows={3}
          value={draft.sound}
          onChange={e => change({ sound: e.target.value })}
          placeholder="How dense the sound is and what it's like. Direction for Claude, never pasted into a sound prompt."
          id="fs-sound"
        />
      </section>
      <SheetPromptTemplate />
      <ShotStyles {...props} />
    </>
  );
}
