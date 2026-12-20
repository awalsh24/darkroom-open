// General: the film's name and its frame shape.
import { FORMATS } from "/shared/format.js";
import type { PageProps } from "./draft.js";

export function General({ draft, change, made, current }: PageProps & { made: number; current: string }) {
  return (
    <>
      <section className="fs-sec" aria-labelledby="fs-name">
        <h3 id="fs-name">Name</h3>
        <input
          className="inp fs-title"
          value={draft.title}
          onChange={e => change({ title: e.target.value })}
          placeholder="Untitled film"
          aria-label="Film name"
        />
      </section>
      <section className="fs-sec" aria-labelledby="fs-shape">
        <h3 id="fs-shape">Frame</h3>
        <div className="fs-shapes" role="radiogroup" aria-label="Frame format">
          {Object.entries(FORMATS).map(([k, f]) => (
            <button
              key={k}
              className={`fs-shape ${draft.format === k ? "on" : ""}`}
              role="radio"
              aria-checked={draft.format === k}
              onClick={() => change({ format: k })}
            >
              <span className={`fs-shape-box ${f.h > f.w ? "v" : "h"}`} aria-hidden="true" />
              <b>{f.label}</b>
              <small>{f.note}</small>
            </button>
          ))}
        </div>
        {draft.format !== current && made > 0 && (
          <p className="note">
            The {made} picture{made === 1 ? "" : "s"} already made keep their old shape until you generate them again.
          </p>
        )}
      </section>
    </>
  );
}
