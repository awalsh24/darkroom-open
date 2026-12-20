// ▶ Play: plays the film as it stands, from any page's top bar. The server lays every shot out,
// whole and in order, the first time a film's Edit document is read (and keeps it that way until it's cut by
// hand), so there's always a real timeline to play — no separate "no cut yet" renderer to build here. Reuses
// the Edit step's own canvas pipeline (editor/preview.ts), loaded along with the rest of the Edit module only when
// this opens (App.tsx's dynamic import), so no other page pays for it until Play is used.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { sizeOf } from "/shared/format.js";
import { duration, itemsOn, len, mainTrack } from "/shared/edit.js";
import type { Film } from "../../../shared/types.js";
import { S, load, useEditor, useTime } from "../editor/model.js";
import * as pv from "../editor/preview.js";
import { closePlay } from "../store.js";

export function Play({ film }: { film: Film }) {
  const [ready, setReady] = useState(S.pid === film.id && !!S.t);
  useEffect(() => {
    if (ready) return;
    let live = true;
    load(film.id).then(() => live && setReady(true));
    return () => {
      live = false;
    };
    // Deliberately once per mount: this modal is for one film at a time.
  }, []);

  const canvas = useRef<HTMLCanvasElement>(null),
    media = useRef<HTMLDivElement>(null);
  const f = sizeOf(film);
  useLayoutEffect(() => {
    if (!ready || !canvas.current || !media.current) return;
    pv.mount(canvas.current, media.current, { w: f.w, h: f.h });
    pv.seek(0);
    pv.play();
    return () => {
      pv.unmount();
      // Restore the Edit step's own live preview if it's underneath this modal (Play opened from the Edit page
      // itself) — mount() always takes over the one shared canvas, so give it back rather than leave it blank.
      const edCanvas = document.querySelector<HTMLCanvasElement>(".ed-canvas"),
        edMedia = document.querySelector<HTMLDivElement>(".ed-media");
      if (edCanvas && edMedia) pv.mount(edCanvas, edMedia, { w: f.w, h: f.h });
    };
  }, [ready, f.w, f.h]);

  const s = useEditor(),
    time = useTime();
  const main = s.t ? mainTrack(s.t) : null,
    shots = main && s.t ? itemsOn(s.t, main.id) : [],
    total = s.t ? duration(s.t) : 0;
  let curIdx = 0;
  for (let i = 0; i < shots.length; i++) if (shots[i].start <= time + 1e-3) curIdx = i;
  const stepTo = (idx: number) => {
    const it = shots[Math.max(0, Math.min(shots.length - 1, idx))];
    if (it) pv.seek(it.start);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closePlay();
      } else if (e.key === " ") {
        e.preventDefault();
        pv.toggle();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepTo(curIdx - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepTo(curIdx + 1);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [curIdx, shots]);

  return (
    <div className="play-overlay" onMouseDown={e => e.target === e.currentTarget && closePlay()}>
      <div role="dialog" aria-label="Play the film" aria-modal="true" data-modal className="play-card">
        <button type="button" className="play-close" aria-label="Close" onClick={closePlay}>
          ✕
        </button>
        <div className="play-screen" style={{ aspectRatio: `${f.w} / ${f.h}` }}>
          {ready && <canvas ref={canvas} className="play-canvas" />}
        </div>
        {ready && total > 0 && (
          <>
            <div className="play-segs">
              {shots.map((it, i) => (
                <span
                  key={it.id}
                  className={i < curIdx ? "done" : i === curIdx ? "now" : ""}
                  style={{ flex: len(it) }}
                />
              ))}
            </div>
            <div className="play-controls">
              <button
                type="button"
                className="play-step"
                aria-label="Previous shot"
                disabled={curIdx <= 0}
                onClick={() => stepTo(curIdx - 1)}
              >
                ◀
              </button>
              <button
                type="button"
                className="play-toggle"
                aria-label={s.playing ? "Pause" : "Play"}
                onClick={pv.toggle}
              >
                {s.playing ? "❚❚" : "▶"}
              </button>
              <button
                type="button"
                className="play-step"
                aria-label="Next shot"
                disabled={curIdx >= shots.length - 1}
                onClick={() => stepTo(curIdx + 1)}
              >
                ▶
              </button>
            </div>
          </>
        )}
        <div className="ed-media" ref={media} aria-hidden="true" />
      </div>
    </div>
  );
}
